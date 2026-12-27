package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.LigneClient;
import com.reconciliation.entity.EcartBoSummaryEntity;
import com.reconciliation.entity.ReleveManualEntity;
import com.reconciliation.entity.Result8RecEntity;
import com.reconciliation.repository.EcartBoSummaryRepository;
import com.reconciliation.repository.ReleveManualRepository;
import com.reconciliation.repository.Result8RecRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.text.Collator;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Calcul serveur du rapport BO vs Partenaire (envois planifiés) : même résultat que l'écran
 * /rapport-reconciliation-bo-partenaire, dont il reprend la logique :
 * <ul>
 *   <li>rapport-reconciliation-bo-partenaire.component.ts (rebuildTable, aggregatesPourService,
 *       saisiesReleve, lignesClientsEnvoi, dominantTraitementRawValue) ;</li>
 *   <li>utils/releve-totaux.util.ts (écarts Partenaire J+1 / J-1, « Totaux finaux » du relevé) ;</li>
 *   <li>utils/country-codes.util.ts (countriesMatch) et shared/result8rec-audit-display.ts (statut).</li>
 * </ul>
 * Toute évolution du calcul de l'écran doit être reportée ici (et inversement).
 */
@Service
public class RapportBoPartenaireCalculService {

    /** Périmètre du rapport, comme les filtres de l'écran. */
    public record Perimetre(
        String pays,
        String env,
        LocalDate dateDebut,
        LocalDate dateFin,
        List<String> services,
        List<String> clients
    ) {}

    /** Environnement agrégat (anciennement « T-E ») : alias T-E / TE acceptés en lecture. */
    private static final String TOTAL = "TOTAL";

    /** Tri des services et des clients comme l'écran (localeCompare 'fr'). */
    private static final Collator FR = Collator.getInstance(Locale.FRENCH);

    private final Result8RecRepository result8RecRepository;
    private final ReleveManualRepository releveManualRepository;
    private final EcartBoSummaryRepository ecartBoSummaryRepository;

    public RapportBoPartenaireCalculService(
        Result8RecRepository result8RecRepository,
        ReleveManualRepository releveManualRepository,
        EcartBoSummaryRepository ecartBoSummaryRepository
    ) {
        this.result8RecRepository = result8RecRepository;
        this.releveManualRepository = releveManualRepository;
        this.ecartBoSummaryRepository = ecartBoSummaryRepository;
    }

    /** Rapport du périmètre (entreprise courante) : lignes par service, total, détail par opérateur. */
    @Transactional(readOnly = true)
    public RapportBoPartenaireEnvoiRequest calculer(Perimetre p) {
        LocalDate debut = p.dateDebut();
        LocalDate fin = p.dateFin();
        if (debut.isAfter(fin)) {
            LocalDate t = debut;
            debut = fin;
            fin = t;
        }
        List<Result8RecEntity> rapport = result8RecRepository.findForReport(debut.toString(), fin.toString() + "￿", null, null);
        List<ReleveManualEntity> saisies = releveManualRepository.findByDateBetween(debut, fin);
        List<EcartBoSummaryEntity> ecarts = ecartBoSummaryRepository.findByDateTransactionBetween(
            debut.minusDays(1).atStartOfDay(), fin.atTime(23, 59, 59));
        return calculer(p, debut, fin, rapport, saisies, ecarts);
    }

    /** Cœur du calcul, sans accès base (testé unitairement). */
    RapportBoPartenaireEnvoiRequest calculer(
        Perimetre p,
        LocalDate debut,
        LocalDate fin,
        List<Result8RecEntity> rapport,
        List<ReleveManualEntity> saisies,
        List<EcartBoSummaryEntity> ecartsBruts
    ) {
        String start = debut.toString();
        String end = fin.toString();
        String pays = blank(p.pays()) || "ALL".equalsIgnoreCase(p.pays().trim()) ? null : p.pays().trim();
        String envNorm = blank(p.env()) || "ALL".equalsIgnoreCase(p.env().trim()) ? null : normalizeEnv(p.env());
        List<String> clients = nettoyer(p.clients());
        List<String> servicesChoisis = nettoyer(p.services());

        // Périmètre pays / période / ENV, puis filtre Client (code agence).
        List<Result8RecEntity> perimetre = new ArrayList<>();
        for (Result8RecEntity r : rapport) {
            if (!rowMatchesCountry(r, pays)) continue;
            String ymd = releveYmd(r.getDate());
            if (ymd.compareTo(start) < 0 || ymd.compareTo(end) > 0) continue;
            if (envNorm != null && !normalizeEnv(r.getEnv()).equals(envNorm)) continue;
            perimetre.add(r);
        }
        List<Result8RecEntity> filtered = clients.isEmpty() ? perimetre
            : perimetre.stream().filter(r -> clients.stream().anyMatch(c -> strEqual(c, r.getAgency()))).toList();

        // Services du périmètre (triés comme l'écran), puis sélection éventuelle.
        Set<String> tous = new LinkedHashSet<>();
        for (Result8RecEntity r : filtered) {
            if (!blank(r.getService())) tous.add(r.getService().trim());
        }
        List<String> disponibles = new ArrayList<>(tous);
        disponibles.sort(FR);
        List<String> services = servicesChoisis.isEmpty() ? disponibles
            : disponibles.stream().filter(s -> servicesChoisis.stream().anyMatch(c -> c.equals(s))).toList();

        List<EcartBoSummaryEntity> ecarts = clients.isEmpty() ? ecartsBruts
            : ecartsBruts.stream().filter(e -> clients.stream().anyMatch(c -> strEqual(c, e.getAgence()))).toList();

        List<Ligne> lignes = new ArrayList<>();
        Ligne total = new Ligne();
        total.setService("Total");
        double totalDecN = 0, totalDecV = 0;
        for (String service : services) {
            List<Result8RecEntity> serviceLines = filtered.stream()
                .filter(l -> strEqual(l.getService(), service)
                    && (envNorm == null || normalizeEnv(l.getEnv()).equals(envNorm)))
                .toList();
            // Un relevé par (jour, ENV, pays) : lignes OK hors ligne Multiagence des écarts Partenaire.
            Map<String, double[]> releves = new LinkedHashMap<>();
            Map<String, String[]> releveScope = new LinkedHashMap<>();
            for (Result8RecEntity l : serviceLines) {
                String ymd = releveYmd(l.getDate());
                if (!isLigneRapportOk(l) || isLigneEcartsPartenaireMultiagence(l)
                    || ymd.compareTo(start) < 0 || ymd.compareTo(end) > 0) {
                    continue;
                }
                String env = normalizeEnv(l.getEnv());
                String country = l.getCountry() == null ? "" : l.getCountry().trim();
                String key = ymd + "|" + env.toUpperCase(Locale.ROOT) + "|" + country.toUpperCase(Locale.ROOT);
                double[] s = releves.computeIfAbsent(key, k -> new double[2]);
                s[0] += l.getTotalTransactions();
                s[1] += l.getTotalVolume();
                releveScope.putIfAbsent(key, new String[] {ymd, env, country});
            }
            double boN = 0, boV = 0, partN = 0, partV = 0, decN = 0, decV = 0;
            // Détail des décalages (affichage Excel) : J-1 BO, J-1 P, J+1 BO, J+1 P (nombre, volume).
            double[] detail = new double[8];
            for (Map.Entry<String, double[]> e : releves.entrySet()) {
                String[] sc = releveScope.get(e.getKey());
                double[] saisie = clients.isEmpty() ? saisiesReleve(saisies, service, sc[0], sc[1], sc[2]) : new double[6];
                double[] dec = decalageNet(ecarts, sc[0], service, sc[2], sc[1]);
                double[] d = decalageDetail(ecarts, sc[0], service, sc[2], sc[1]);
                for (int i = 0; i < detail.length; i++) detail[i] += d[i];
                // BO = Rapport + Trx traité − Trx annulé ;
                // Partenaire = BO + J+1 BO + J-1 BO − J+1 Partenaire − J-1 Partenaire + Trx remboursé.
                double bN = e.getValue()[0] + saisie[0] - saisie[4];
                double bV = e.getValue()[1] + saisie[1] - saisie[5];
                boN += bN;
                boV += bV;
                partN += bN + dec[0] + saisie[2];
                partV += bV + dec[1] + saisie[3];
                decN += dec[0];
                decV += dec[1];
            }
            Ligne ligne = new Ligne();
            ligne.setService(service);
            ligne.setStatut(statutFromTraitement(dominantTraitement(serviceLines)));
            ligne.setBoNombre(boN);
            ligne.setBoVolume(boV);
            ligne.setPartenaireNombre(partN);
            ligne.setPartenaireVolume(partV);
            ligne.setEcartNombre(boN - partN + decN);
            ligne.setEcartVolume(boV - partV + decV);
            ligne.setTraitement(dominantTraitement(serviceLines));
            ligne.setDecalageJm1BoNombre(detail[0]);
            ligne.setDecalageJm1BoVolume(detail[1]);
            ligne.setDecalageJm1PartenaireNombre(detail[2]);
            ligne.setDecalageJm1PartenaireVolume(detail[3]);
            ligne.setDecalageJp1BoNombre(detail[4]);
            ligne.setDecalageJp1BoVolume(detail[5]);
            ligne.setDecalageJp1PartenaireNombre(detail[6]);
            ligne.setDecalageJp1PartenaireVolume(detail[7]);
            // Même règle que l'écran : volume BO nul → 0 si le partenaire l'est aussi, sinon non calculable.
            ligne.setTauxVolume(boV != 0 ? ligne.getEcartVolume() / boV * 100 : (partV != 0 ? null : 0.0));
            lignes.add(ligne);
            total.setBoNombre(total.getBoNombre() + boN);
            total.setBoVolume(total.getBoVolume() + boV);
            total.setPartenaireNombre(total.getPartenaireNombre() + partN);
            total.setPartenaireVolume(total.getPartenaireVolume() + partV);
            totalDecN += decN;
            totalDecV += decV;
        }
        total.setEcartNombre(total.getBoNombre() - total.getPartenaireNombre() + totalDecN);
        total.setEcartVolume(total.getBoVolume() - total.getPartenaireVolume() + totalDecV);

        RapportBoPartenaireEnvoiRequest req = new RapportBoPartenaireEnvoiRequest();
        req.setPays(pays == null ? "Tous les pays" : pays);
        req.setEnvironnement(envNorm == null ? "ALL" : envNorm);
        req.setDateDebut(start);
        req.setDateFin(end);
        req.setServicesFiltres(new ArrayList<>(servicesChoisis));
        req.setClientsFiltres(new ArrayList<>(clients));
        req.setLignes(lignes);
        req.setTotal(total);
        req.setLignesClients(lignesClients(filtered, services, start, end, ecarts));
        return req;
    }

    /**
     * Détail par opérateur de jeu : client (code agence) × service, lignes OK hors Multiagence, comparé
     * comme une ligne de service filtrée sur ce seul client : Partenaire = BO + J+1 BO + J-1 BO
     * − J+1 Partenaire − J-1 Partenaire de l'agence, relevé par relevé (les saisies du relevé, sans agence, n'y figurent pas).
     */
    private List<LigneClient> lignesClients(List<Result8RecEntity> filtered, List<String> services, String start, String end,
                                            List<EcartBoSummaryEntity> ecarts) {
        // clé client|service → clé relevé (jour|ENV|pays) → [ymd, env, pays] et [nombre, volume]
        Map<String, LigneClient> parCle = new TreeMap<>();
        Map<String, Map<String, double[]>> releves = new LinkedHashMap<>();
        Map<String, String[]> scopes = new LinkedHashMap<>();
        for (Result8RecEntity l : filtered) {
            String client = l.getAgency() == null ? "" : l.getAgency().trim();
            String ymd = releveYmd(l.getDate());
            if (client.isEmpty() || !isLigneRapportOk(l) || isLigneEcartsPartenaireMultiagence(l)
                || ymd.compareTo(start) < 0 || ymd.compareTo(end) > 0
                || services.stream().noneMatch(s -> strEqual(s, l.getService()))) {
                continue;
            }
            String service = l.getService().trim();
            String cle = client.toUpperCase(Locale.ROOT) + "\u001e" + service.toUpperCase(Locale.ROOT);
            parCle.computeIfAbsent(cle, k -> {
                LigneClient n = new LigneClient();
                n.setClient(client);
                n.setService(service);
                return n;
            });
            String env = normalizeEnv(l.getEnv());
            String country = l.getCountry() == null ? "" : l.getCountry().trim();
            String cleReleve = ymd + "|" + env.toUpperCase(Locale.ROOT) + "|" + country.toUpperCase(Locale.ROOT);
            double[] s = releves.computeIfAbsent(cle, k -> new LinkedHashMap<>()).computeIfAbsent(cleReleve, k -> new double[2]);
            s[0] += l.getTotalTransactions();
            s[1] += l.getTotalVolume();
            scopes.putIfAbsent(cleReleve, new String[] {ymd, env, country});
        }
        for (Map.Entry<String, LigneClient> e : parCle.entrySet()) {
            LigneClient lc = e.getValue();
            List<EcartBoSummaryEntity> ecartsClient = ecarts.stream().filter(x -> strEqual(lc.getClient(), x.getAgence())).toList();
            double boN = 0, boV = 0, partN = 0, partV = 0, decN = 0, decV = 0;
            for (Map.Entry<String, double[]> r : releves.get(e.getKey()).entrySet()) {
                String[] sc = scopes.get(r.getKey());
                double[] dec = decalageNet(ecartsClient, sc[0], lc.getService(), sc[2], sc[1]);
                boN += r.getValue()[0];
                boV += r.getValue()[1];
                partN += r.getValue()[0] + dec[0];
                partV += r.getValue()[1] + dec[1];
                decN += dec[0];
                decV += dec[1];
            }
            lc.setNombre(boN);
            lc.setVolume(boV);
            lc.setBoNombre(boN);
            lc.setBoVolume(boV);
            lc.setPartenaireNombre(partN);
            lc.setPartenaireVolume(partV);
            lc.setEcartNombre(boN - partN + decN);
            lc.setEcartVolume(boV - partV + decV);
        }
        List<LigneClient> out = new ArrayList<>(parCle.values());
        out.sort((a, b) -> {
            int c = FR.compare(a.getClient(), b.getClient());
            return c != 0 ? c : FR.compare(a.getService(), b.getService());
        });
        return out;
    }

    // ------------------------------------------------------------------ relevé (releve-totaux.util.ts)

    /** [manualN, manualV, rembourseN, rembourseV, annuleN, annuleV] du relevé. */
    private static double[] saisiesReleve(List<ReleveManualEntity> saisies, String service, String date, String env, String country) {
        double[] out = new double[6];
        String envKey = normalizeEnv(env).toUpperCase(Locale.ROOT);
        for (ReleveManualEntity m : saisies) {
            if (!strEqual(m.getService(), service) || m.getDate() == null || !m.getDate().toString().equals(date)) continue;
            if (!normalizeEnv(m.getEnv()).toUpperCase(Locale.ROOT).equals(envKey)) continue;
            if (!blank(m.getCountry()) && !blank(country) && !strEqual(m.getCountry(), country)
                && !countriesMatch(m.getCountry(), country)) {
                continue;
            }
            out[0] += m.getManualNombre() == null ? 0 : m.getManualNombre();
            out[1] += m.getManualVolume() == null ? 0 : m.getManualVolume();
            out[2] += m.getRembourseNombre() == null ? 0 : m.getRembourseNombre();
            out[3] += m.getRembourseVolume() == null ? 0 : m.getRembourseVolume();
            out[4] += m.getAnnuleNombre() == null ? 0 : m.getAnnuleNombre();
            out[5] += m.getAnnuleVolume() == null ? 0 : m.getAnnuleVolume();
        }
        return out;
    }

    /** Écart « J+1 BO » : lignes typées JP1_BO datées du jour du rapport. */
    static List<EcartBoSummaryEntity> ecartsBoJp1(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        return lignesTypees(ecarts, date, service, country, env, "JP1_BO");
    }

    /** Écart « J-1 BO » : lignes typées JM1_BO datées du jour du rapport. */
    static List<EcartBoSummaryEntity> ecartsBoJm1(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        return lignesTypees(ecarts, date, service, country, env, "JM1_BO");
    }

    /** Écart « J+1 Partenaire » : lignes typées JP1_PARTENAIRE + anciennes lignes Partenaire sans type, du jour du rapport. */
    static List<EcartBoSummaryEntity> ecartsJp1(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        List<EcartBoSummaryEntity> out = new ArrayList<>();
        for (EcartBoSummaryEntity e : lignesDuJour(ecarts, date, service, country, env)) {
            String type = normalizeTypeDecalage(e.getTypeDecalage());
            if ("JP1_PARTENAIRE".equals(type) || (type == null && estPlateformePartenaire(e))) out.add(e);
        }
        return out;
    }

    /** Écart « J-1 Partenaire » : lignes typées JM1_PARTENAIRE du jour + anciennes lignes Partenaire sans type de la veille. */
    static List<EcartBoSummaryEntity> ecartsJm1(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        List<EcartBoSummaryEntity> out = new ArrayList<>(lignesTypees(ecarts, date, service, country, env, "JM1_PARTENAIRE"));
        String veille = LocalDate.parse(date).minusDays(1).toString();
        for (EcartBoSummaryEntity e : lignesDuJour(ecarts, veille, service, country, env)) {
            if (normalizeTypeDecalage(e.getTypeDecalage()) == null && estPlateformePartenaire(e)) out.add(e);
        }
        return out;
    }

    /**
     * Décalages d'un relevé, pour l'affichage : [J-1 BO n, v, J-1 Partenaire n, v, J+1 BO n, v,
     * J+1 Partenaire n, v]. Mêmes lignes que {@link #decalageNet}, qui reste la seule base des écarts.
     */
    static double[] decalageDetail(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        double[] boJm1 = somme(ecartsBoJm1(ecarts, date, service, country, env));
        double[] pJm1 = somme(ecartsJm1(ecarts, date, service, country, env));
        double[] boJp1 = somme(ecartsBoJp1(ecarts, date, service, country, env));
        double[] pJp1 = somme(ecartsJp1(ecarts, date, service, country, env));
        return new double[] {boJm1[0], boJm1[1], pJm1[0], pJm1[1], boJp1[0], boJp1[1], pJp1[0], pJp1[1]};
    }

    /** Décalage net d'un relevé [nombre, volume] : J+1 BO + J-1 BO − J+1 Partenaire − J-1 Partenaire. */
    static double[] decalageNet(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env) {
        double[] boJp1 = somme(ecartsBoJp1(ecarts, date, service, country, env));
        double[] boJm1 = somme(ecartsBoJm1(ecarts, date, service, country, env));
        double[] pJp1 = somme(ecartsJp1(ecarts, date, service, country, env));
        double[] pJm1 = somme(ecartsJm1(ecarts, date, service, country, env));
        return new double[] {
            boJp1[0] + boJm1[0] - pJp1[0] - pJm1[0],
            boJp1[1] + boJm1[1] - pJp1[1] - pJm1[1]
        };
    }

    private static boolean estPlateformePartenaire(EcartBoSummaryEntity e) {
        return e.getEnv() != null && "PARTENAIRE".equals(e.getEnv().trim().toUpperCase(Locale.ROOT));
    }

    private static List<EcartBoSummaryEntity> lignesTypees(List<EcartBoSummaryEntity> ecarts, String date, String service, String country, String env, String type) {
        List<EcartBoSummaryEntity> out = new ArrayList<>();
        for (EcartBoSummaryEntity e : lignesDuJour(ecarts, date, service, country, env)) {
            if (type.equals(normalizeTypeDecalage(e.getTypeDecalage()))) out.add(e);
        }
        return out;
    }

    private static List<EcartBoSummaryEntity> lignesDuJour(List<EcartBoSummaryEntity> ecarts, String ymd, String service, String country, String env) {
        List<EcartBoSummaryEntity> out = new ArrayList<>();
        for (EcartBoSummaryEntity e : ecarts) {
            if (e.getDateTransaction() == null || !e.getDateTransaction().toLocalDate().toString().equals(ymd)) continue;
            if (!strEqual(e.getService(), service)) continue;
            if (!paysCompatible(e.getPays(), country)) continue;
            if (!envCompatible(e.getEnvCode(), env)) continue;
            out.add(e);
        }
        return out;
    }

    private static double[] somme(List<EcartBoSummaryEntity> ecarts) {
        double[] s = new double[2];
        for (EcartBoSummaryEntity e : ecarts) {
            s[0] += e.getNombreTransactions() == null ? 0 : e.getNombreTransactions();
            s[1] += e.getMontantTotal() == null ? 0 : e.getMontantTotal();
        }
        return s;
    }

    private static boolean paysCompatible(String paysEcart, String paysRapport) {
        if (blank(paysEcart) || blank(paysRapport)) return true;
        return strEqual(paysEcart, paysRapport) || countriesMatch(paysEcart, paysRapport);
    }

    /** env_code de l'écart vs ENV du relevé ; code absent, T-E ou TE → TOTAL. */
    private static boolean envCompatible(String envCode, String envReleve) {
        String code = envCode == null ? "" : envCode.trim();
        String cle = normalizeEnv(code);
        return cle.toUpperCase(Locale.ROOT).equals(normalizeEnv(envReleve).toUpperCase(Locale.ROOT));
    }

    static String normalizeTypeDecalage(String v) {
        String t = v == null ? "" : v.trim().toUpperCase(Locale.ROOT);
        return switch (t) {
            case "JM1_BO", "JM1_PARTENAIRE", "JP1_BO", "JP1_PARTENAIRE" -> t;
            default -> null;
        };
    }

    // ------------------------------------------------------------------ lignes du rapport

    private static boolean isLigneRapportOk(Result8RecEntity l) {
        return l.getStatus() != null && "OK".equals(l.getStatus().trim().toUpperCase(Locale.ROOT));
    }

    /** Ligne des écarts Partenaire du rapport : agence « Multiagence » (ou ancien format agence = service). */
    static boolean isLigneEcartsPartenaireMultiagence(Result8RecEntity l) {
        String agency = l.getAgency() == null ? "" : l.getAgency().trim();
        if (agency.isEmpty()) return false;
        return "MULTIAGENCE".equals(agency.toUpperCase(Locale.ROOT)) || strEqual(agency, l.getService());
    }

    private static boolean rowMatchesCountry(Result8RecEntity r, String pays) {
        if (pays == null) return true;
        if (blank(r.getCountry())) return true;
        return countriesMatch(pays, r.getCountry());
    }

    /** ENV du rapport : vide / TOTAL / T-E / TE → « TOTAL », sinon la valeur telle quelle (comme l'écran). */
    static String normalizeEnv(String env) {
        String t = env == null ? "" : env.trim();
        if (t.isEmpty()) return TOTAL;
        String u = t.toUpperCase(Locale.ROOT);
        if (TOTAL.equals(u) || "T-E".equals(u) || "TE".equals(u)) return TOTAL;
        return t;
    }

    private static final Pattern DMY = Pattern.compile("^(\\d{2})[/-](\\d{2})[/-](\\d{4})");

    /** Date en YYYY-MM-DD (ISO, « YYYY-MM-DD HH:mm », dd/MM/yyyy, dd-MM-yyyy). */
    static String releveYmd(String value) {
        if (value == null) return "";
        String v = value.trim();
        if (v.contains("T")) return v.split("T")[0];
        if (v.matches("^\\d{4}-\\d{2}-\\d{2}.*")) return v.split(" ")[0];
        Matcher m = DMY.matcher(v);
        if (m.find()) return m.group(3) + "-" + m.group(2) + "-" + m.group(1);
        return v;
    }

    // ------------------------------------------------------------------ statut (result8rec-audit-display.ts)

    /** Traitement le moins avancé des lignes du service (support > validation > clôture > terminé). */
    static String dominantTraitement(Collection<Result8RecEntity> lignes) {
        String retenu = null;
        for (Result8RecEntity l : lignes) {
            String t = l.getTraitement() == null ? "" : l.getTraitement().trim();
            if (t.isEmpty() || "—".equals(t)) continue;
            if (retenu == null || rang(t) > rang(retenu)) retenu = t;
        }
        return retenu == null ? "" : retenu;
    }

    private static int rang(String traitement) {
        return switch (traitementKind(traitement)) {
            case "support" -> 4;
            case "cdo" -> 3;
            case "group" -> 2;
            case "termine" -> 1;
            default -> 0;
        };
    }

    static String traitementKind(String traitement) {
        String v = traitement == null ? "" : traitement.trim();
        if ("Niveau Group".equals(v)) v = "Niveau GROUP";
        if (v.isEmpty() || "—".equals(v)) return "none";
        String t = Normalizer.normalize(v.toLowerCase(Locale.ROOT), Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        if (t.contains("termine")) return "termine";
        if (t.contains("validation")) return "cdo";
        if (t.contains("cloture")) return "group";
        if (t.contains("support")) return "support";
        if (t.contains("traitement")) return "support";
        if (t.contains("group")) return "group";
        if (t.contains("cdo") || t.contains("responsable")) return "cdo";
        return "none";
    }

    /**
     * Règle d'envoi du rapport : il n'est envoyé que si le traitement de chaque service est
     * « Terminé », c'est-à-dire si son statut est « Validé & clôturé ». Retourne les services qui
     * ne le sont pas encore (liste vide : rapport envoyable). Accepte les libellés envoyés par
     * l'écran (français ou anglais) comme les valeurs brutes calculées par le serveur.
     */
    public static List<String> servicesNonClotures(List<RapportBoPartenaireEnvoiRequest.Ligne> lignes) {
        List<String> out = new ArrayList<>();
        if (lignes == null) return out;
        for (RapportBoPartenaireEnvoiRequest.Ligne l : lignes) {
            if (l == null || estValideEtCloture(l.getTraitement(), l.getStatut())) continue;
            String service = l.getService() == null || l.getService().isBlank() ? "—" : l.getService().trim();
            if (!out.contains(service)) out.add(service);
        }
        return out;
    }

    static boolean estValideEtCloture(String traitement, String statut) {
        if ("termine".equals(traitementKind(traitement))) return true;
        String t = sansAccents(traitement);
        if ("done".equals(t) || "completed".equals(t)) return true;
        String s = sansAccents(statut);
        return "valide & cloture".equals(s) || "validated & closed".equals(s);
    }

    private static String sansAccents(String v) {
        if (v == null) return "";
        return Normalizer.normalize(v.trim().toLowerCase(Locale.ROOT), Normalizer.Form.NFD).replaceAll("\\p{M}", "");
    }

    /** Libellé de la colonne Statut (français, comme l'écran). */
    static String statutFromTraitement(String traitement) {
        return switch (traitementKind(traitement)) {
            case "termine" -> "Validé & clôturé";
            case "support" -> "En cours de traitement";
            case "cdo" -> "En cours de validation";
            case "group" -> "En cours de clôture";
            default -> {
                String v = traitement == null ? "" : traitement.trim();
                if ("Niveau Group".equals(v)) v = "Niveau GROUP";
                yield v.isEmpty() ? "—" : v;
            }
        };
    }

    // ------------------------------------------------------------------ pays (country-codes.util.ts)

    private static final Map<String, String> CODE_TO_NAME = Map.ofEntries(
        Map.entry("CM", "Cameroun"), Map.entry("CI", "Côte d'Ivoire"), Map.entry("SN", "Sénégal"),
        Map.entry("BF", "Burkina Faso"), Map.entry("ML", "Mali"), Map.entry("BJ", "Bénin"),
        Map.entry("NE", "Niger"), Map.entry("TD", "Tchad"), Map.entry("TG", "Togo"),
        Map.entry("GA", "Gabon"), Map.entry("GN", "Guinée"), Map.entry("KE", "Kenya"),
        Map.entry("MZ", "Mozambique"), Map.entry("NG", "Nigeria"), Map.entry("CF", "Centrafrique"),
        Map.entry("CG", "Congo"), Map.entry("CD", "RD Congo"), Map.entry("GQ", "Guinée équatoriale"),
        Map.entry("ST", "São Tomé-et-Príncipe"), Map.entry("AO", "Angola"), Map.entry("GW", "Guinée-Bissau"),
        Map.entry("SL", "Sierra Leone"), Map.entry("LR", "Liberia"), Map.entry("GH", "Ghana"),
        Map.entry("MR", "Mauritanie"), Map.entry("GM", "Gambie"), Map.entry("CV", "Cap-Vert")
    );

    static boolean countriesMatch(String a, String b) {
        String ka = countryMatchKey(a);
        String kb = countryMatchKey(b);
        if (ka == null || kb == null) return ka == null && kb == null;
        return ka.equals(kb);
    }

    private static String countryMatchKey(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        if (trimmed.isEmpty()) return null;
        String upper = trimmed.toUpperCase(Locale.ROOT);
        if (upper.startsWith("CITCH")) return CODE_TO_NAME.get("CI").toLowerCase(Locale.ROOT);
        String fromCode = CODE_TO_NAME.get(upper);
        if (fromCode != null) return fromCode.toLowerCase(Locale.ROOT);
        for (Map.Entry<String, String> e : CODE_TO_NAME.entrySet()) {
            if (e.getKey().equals(upper) || e.getValue().toLowerCase(Locale.ROOT).equals(trimmed.toLowerCase(Locale.ROOT))) {
                return e.getValue().toLowerCase(Locale.ROOT);
            }
        }
        return trimmed.toLowerCase(Locale.ROOT);
    }

    // ------------------------------------------------------------------ utilitaires

    private static boolean strEqual(String a, String b) {
        return (a == null ? "" : a.trim()).equalsIgnoreCase(b == null ? "" : b.trim());
    }

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }

    private static List<String> nettoyer(List<String> valeurs) {
        List<String> out = new ArrayList<>();
        if (valeurs == null) return out;
        for (String v : valeurs) {
            if (v != null && !v.isBlank() && out.stream().noneMatch(o -> o.equalsIgnoreCase(v.trim()))) out.add(v.trim());
        }
        return out;
    }
}

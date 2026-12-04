package com.reconciliation.service.sharepoint;

import com.reconciliation.dto.ReleveBancaireRow;
import com.reconciliation.entity.CompteEntity;
import com.reconciliation.entity.ReleveBancaireEntity;
import com.reconciliation.repository.CompteRepository;
import com.reconciliation.repository.ReleveBancaireRepository;
import com.reconciliation.service.ReleveBancaireImportService;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Synchronisation SharePoint, onglet du groupe banque qui charge des relevés bancaires (ex.
 * {@code OPBANK › GA › Décembre › fichier}). Le fichier est nommé avec le numéro du compte, ou rangé dans
 * un dossier à ce numéro ({@code OPBANK › BF › 101090015544 › Décembre › 03122026.xls}) : ce numéro
 * complète les colonnes absentes du fichier (numéro, nom du compte, banque, pays). Même import que
 * l'écran (lecture, contrôle des champs obligatoires) ; les doublons sont écartés sans question.
 */
@Service
public class SharepointReleveImport {

    /** Bilan du chargement d'un fichier de relevé. */
    public record Resultat(int lues, int chargees, int doublons, String compte, String erreur) {}

    /** Suite de chiffres (et lettres) d'au moins 5 chiffres : candidat numéro de compte. */
    private static final Pattern NUMERO = Pattern.compile("[0-9A-Za-z]*\\d{5,}[0-9A-Za-z]*");

    private final ReleveBancaireImportService importService;
    private final ReleveBancaireRepository releveRepository;
    private final CompteRepository compteRepository;

    public SharepointReleveImport(ReleveBancaireImportService importService, ReleveBancaireRepository releveRepository,
                                  CompteRepository compteRepository) {
        this.importService = importService;
        this.releveRepository = releveRepository;
        this.compteRepository = compteRepository;
    }

    /**
     * Charge un relevé. {@code fichier} : nom du fichier sur le drive (porte le numéro du compte) ;
     * {@code compteDossier} : nom du dossier « numéro de compte » qui contient le fichier, utilisé si le
     * nom du fichier ne porte pas de numéro (null sans ce niveau) ; {@code paysDossier} : pays du dossier, utilisé si ni le fichier ni le compte ne le donnent ;
     * {@code test} : lecture et contrôles seulement, rien n'est enregistré.
     */
    public Resultat importer(MultipartFile contenu, String fichier, String compteDossier, String paysDossier,
                             LocalDate jour, boolean test) throws Exception {
        var lecture = importService.parseFileWithAlerts(contenu);
        List<ReleveBancaireRow> rows = lecture.rows;
        String numero = numeroCompte(fichier, compteDossier, jour);
        CompteEntity compte = numero == null ? null : compteRepository.findByNumeroCompte(numero).orElse(null);
        String nomCompte = compte != null && notBlank(compte.getNomCompte()) ? compte.getNomCompte().trim()
                : numero == null ? null : releveRepository
                        .findFirstByNumeroCompteAndNomCompteIsNotNullOrderByDateComptableDescIdDesc(numero)
                        .map(ReleveBancaireEntity::getNomCompte).orElse(null);
        // Banque : celle du dernier relevé du compte (sinon code propriétaire du compte, à la conversion)
        String banque = numero == null ? null : releveRepository
                .findFirstByNumeroCompteAndBanqueIsNotNullOrderByDateComptableDescIdDesc(numero)
                .map(ReleveBancaireEntity::getBanque).orElse(null);
        String pays = compte != null && notBlank(compte.getPays()) ? compte.getPays().trim() : paysDossier;
        for (ReleveBancaireRow r : rows) {
            if (!notBlank(r.numeroCompte) && numero != null) r.numeroCompte = numero;
            if (!notBlank(r.nomCompte) && nomCompte != null) r.nomCompte = nomCompte;
            if (!notBlank(r.banque) && banque != null) r.banque = banque;
            if (!notBlank(r.pays) && notBlank(pays)) r.pays = pays;
        }
        List<ReleveBancaireEntity> entities = importService.toEntities(rows, fichier);
        List<String> manquants = new ArrayList<>();
        if (entities.stream().anyMatch(e -> !notBlank(e.getNumeroCompte()))) manquants.add("numéro de compte");
        if (entities.stream().anyMatch(e -> !notBlank(e.getNomCompte()))) manquants.add("nom du compte");
        if (entities.stream().anyMatch(e -> !notBlank(e.getBanque()))) manquants.add("banque");
        if (entities.stream().anyMatch(e -> !notBlank(e.getPays()))) manquants.add("pays");
        if (!manquants.isEmpty()) {
            return new Resultat(lecture.totalRead, 0, 0, numero, "Relevé non chargé, valeurs absentes du fichier et "
                    + (numero == null ? "aucun numéro de compte dans le nom du fichier ni dans son dossier"
                            : "inconnues pour le compte " + numero + " (à renseigner dans la fiche du compte)")
                    + " : " + String.join(", ", manquants) + ".");
        }
        Map<Integer, String> doublons = ReleveBancaireImportService.detecterDoublons(entities, releveRepository);
        if (test) return new Resultat(lecture.totalRead, entities.size() - doublons.size(), doublons.size(), numero, null);
        String batchId = java.util.UUID.randomUUID().toString();
        List<ReleveBancaireEntity> nouveaux = new ArrayList<>();
        for (int i = 0; i < entities.size(); i++) {
            if (doublons.containsKey(i)) continue;
            ReleveBancaireEntity e = entities.get(i);
            e.setBatchId(batchId);
            nouveaux.add(e);
        }
        if (!nouveaux.isEmpty()) releveRepository.saveAll(nouveaux);
        return new Resultat(lecture.totalRead, nouveaux.size(), doublons.size(), numero, null);
    }

    /**
     * Numéro de compte porté par le nom du fichier : un numéro connu (compte ou relevé) de préférence,
     * sinon la plus longue suite d'au moins 5 chiffres qui n'est pas la date du fichier.
     */
    String numeroCompte(String fichier, String compteDossier, LocalDate jour) {
        String n = numeroCompte(fichier, jour);
        if (n != null || !notBlank(compteDossier)) return n;
        // Dossier « numéro de compte » (ex. 101090015544, ou « 101090015544 - SGBF ») : son numéro, sinon son nom
        String d = numeroCompte(compteDossier, null);
        return d != null ? d : compteDossier.trim().toUpperCase(Locale.ROOT);
    }

    String numeroCompte(String fichier, LocalDate jour) {
        List<String> candidats = candidatsNumero(fichier, jour);
        if (candidats.isEmpty()) return null;
        for (String c : candidats) {
            if (compteRepository.findByNumeroCompte(c).isPresent()) return c;
        }
        for (String c : candidats) {
            if (releveRepository.findFirstByNumeroCompteAndBanqueIsNotNullOrderByDateComptableDescIdDesc(c).isPresent()) {
                return c;
            }
        }
        return candidats.stream().max(java.util.Comparator.comparingInt(String::length)).orElse(null);
    }

    /** Suites alphanumériques d'au moins 5 chiffres du nom (sans extension), dates du fichier exclues. */
    static List<String> candidatsNumero(String fichier, LocalDate jour) {
        if (fichier == null) return List.of();
        String base = fichier.replaceAll("\\.[^.]+$", "");
        Set<String> dates = new LinkedHashSet<>();
        if (jour != null) {
            for (String f : List.of("yyyyMMdd", "ddMMyyyy", "yyyyMM", "MMyyyy", "ddMMyy")) {
                dates.add(jour.format(DateTimeFormatter.ofPattern(f, Locale.ROOT)));
            }
        }
        Set<String> out = new LinkedHashSet<>();
        Matcher m = NUMERO.matcher(base);
        while (m.find()) {
            String t = m.group().toUpperCase(Locale.ROOT);
            if (dates.contains(t) || estDate(t)) continue;
            out.add(t);
        }
        return new ArrayList<>(out);
    }

    /** AAAAMMJJ ou JJMMAAAA valide (date d'un fichier, pas un compte). */
    private static boolean estDate(String t) {
        if (!t.matches("\\d{8}")) return false;
        return parse(t, "yyyyMMdd").isPresent() && t.startsWith("20") || parse(t, "ddMMyyyy").filter(d -> d.getYear() >= 2000).isPresent();
    }

    private static Optional<LocalDate> parse(String t, String format) {
        try {
            return Optional.of(LocalDate.parse(t, DateTimeFormatter.ofPattern(format.replace("yyyy", "uuuu"))
                    .withResolverStyle(java.time.format.ResolverStyle.STRICT)));
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    private static boolean notBlank(String s) {
        return s != null && !s.isBlank();
    }
}

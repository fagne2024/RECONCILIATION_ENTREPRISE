package com.reconciliation.service;

import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.entity.ReleveBancaireEntity;
import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.repository.OperationBancaireRepository;
import com.reconciliation.repository.ReleveBancaireRepository;
import com.reconciliation.repository.SuiviCompenseOpRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.*;

/**
 * Check des opérations bancaires par type.
 *
 * <ul>
 *   <li>Compensation : chaque opération est comparée aux suivis compense OP sur date, agence
 *       et montant. Une correspondance fournit la banque, la référence et l'ID GLPI (colonne
 *       ID ticket du suivi), qui pourront être reportés sur l'opération via {@link #apply(List)}.
 *       Compensation client (COMPENSATION_CLIENT) : l'agence de l'opération est souvent absente ou
 *       différente du code agence du suivi ; une opération restée sans correspondance sur date + agence
 *       + montant est rapprochée sur date + montant seuls, et l'agence du suivi est récupérée en plus
 *       de la banque, de la référence et de l'ID GLPI.
 *       Opération « code GU » (agence CODEGU, ex. compense fournisseur) : le suivi porte CASHIN et/ou
 *       CASHOUT dans sa colonne agence / service (ex. « CASHINMTNCM,CASHOUTMTNCM1 ») ; une telle opération restée sans correspondance est
 *       rapprochée sur le montant avec ces lignes, quelle que soit leur date (montant opposé préféré, puis
 *       date la plus proche ; même pays si connu).</li>
 *   <li>Autres types (approvisionnement, appro-distributeur…) : simple contrôle de
 *       correspondance avec le relevé bancaire (date et montant), sans validation.</li>
 * </ul>
 *
 * <p>Une ligne de suivi ou de relevé ne sert qu'à une seule opération.</p>
 */
@Service
public class OperationBancaireCheckService {

    @Autowired
    private OperationBancaireRepository operationRepository;
    @Autowired
    private SuiviCompenseOpRepository suiviRepository;
    @Autowired
    private ReleveBancaireRepository releveRepository;
    @Autowired
    private OperationBancaireAuditService auditService;
    @Autowired
    private com.reconciliation.repository.PaysRepository paysRepository;

    /**
     * {@code pays} : code pays de l'opération (nom ramené au code), null si inconnu.
     * {@code agenceRecuperee} : compensation client rapprochée, agence (ou service) de la ligne de
     * suivi, à reporter sur l'opération ; null sinon.
     */
    public record CheckRow(Long operationId, String dateOperation, String agence, Double montant,
                           String typeOperation, String status, String banque, String reference,
                           String idGlpi, String pays, String agenceRecuperee) {}

    /**
     * Ligne de suivi compense OP de la période. {@code status} : MATCH (rapprochée d'une opération
     * de ce check), SANS_OPERATION (aucune opération trouvée) ou DEJA_VALIDE (référence déjà
     * validée par un check précédent : elle n'est plus candidate).
     */
    public record SuiviRow(Long id, String dateOperation, String agence, Double montant, String banque,
                           String reference, String idGlpi, String status, Long operationId, String pays) {}

    /**
     * {@code suiviTotal} / {@code suiviNonRapproches} / {@code suiviRows} : lignes de suivi compense
     * de la période, celles restées sans opération, et leur détail (null hors compensation).
     */
    public record CheckResult(String type, boolean compensation, int total, int matched, int gaps,
                              List<CheckRow> rows, Integer suiviTotal, Integer suiviNonRapproches,
                              List<SuiviRow> suiviRows) {}

    /** Résultat interne du matching compense : lignes d'opérations + lignes du suivi. */
    private record CompenseMatch(List<CheckRow> rows, List<SuiviRow> suiviRows) {}

    /** {@code agence} : agence récupérée du suivi (compensation client uniquement), sinon ignorée. */
    public record ApplyItem(Long operationId, String banque, String reference, String idGlpi, String agence) {}

    /** Vrai pour les types de compensation (même règle de libellé que le frontend). */
    public static boolean isCompensation(String type) {
        return normalize(type).contains("COMPENS");
    }

    /** Vrai pour la compensation client (ex. COMPENSATION_CLIENT, Compense_client). */
    public static boolean isCompensationClient(String type) {
        String n = normalize(type);
        return n.contains("COMPENS") && n.contains("CLIENT");
    }

    public CheckResult check(String type) {
        return check(type, null, null, null);
    }

    public CheckResult check(String type, LocalDate dateDebut, LocalDate dateFin) {
        return check(type, dateDebut, dateFin, null);
    }

    /**
     * Check limité aux opérations dont la date est dans [dateDebut, dateFin] (bornes incluses,
     * null = sans borne). La même plage s'applique aux lignes de suivi compense candidates ;
     * les lignes de relevé restent toutes candidates.
     *
     * <p>{@code allowedPays} : pays visibles de l'utilisateur (codes ; null = tous les pays). Les
     * opérations, lignes de suivi compense et lignes de relevé d'un autre pays (ou sans pays connu)
     * sont écartées : un utilisateur du ML ne voit et ne rapproche que des données du ML.</p>
     */
    public CheckResult check(String type, LocalDate dateDebut, LocalDate dateFin, Collection<String> allowedPays) {
        boolean compensation = isCompensation(type);
        boolean filtreDates = dateDebut != null || dateFin != null;
        Map<String, String> codeParNom = codesParNomPays();
        Set<String> allowed = allowedCodes(allowedPays, codeParNom);
        if (allowed != null && allowed.isEmpty()) {
            // Aucun pays visible : rien à contrôler.
            return compensation
                    ? new CheckResult(type, true, 0, 0, 0, List.of(), 0, 0, List.of())
                    : new CheckResult(type, false, 0, 0, 0, List.of(), null, null, null);
        }
        List<OperationBancaireEntity> allOps = operationRepository.findAll();
        Map<Long, String> paysParOperation = new HashMap<>();
        for (OperationBancaireEntity op : allOps) {
            paysParOperation.put(op.getId(), paysOperation(op, codeParNom));
        }
        List<OperationBancaireEntity> ops = new ArrayList<>();
        for (OperationBancaireEntity op : allOps) {
            // Une opération déjà validée par un check ne réapparaît plus.
            if (type == null || !type.equals(op.getTypeOperation()) || Boolean.TRUE.equals(op.getCheckValide())) {
                continue;
            }
            if (filtreDates && !inRange(op.getDateOperation() == null ? null : op.getDateOperation().toLocalDate(),
                    dateDebut, dateFin)) {
                continue;
            }
            if (!visible(paysParOperation.get(op.getId()), allowed)) {
                continue;
            }
            ops.add(op);
        }
        ops.sort(Comparator.comparing(OperationBancaireEntity::getDateOperation,
                Comparator.nullsLast(Comparator.naturalOrder())));

        if (compensation) {
            CompenseMatch m = checkCompense(ops, allOps, paysParOperation, codeParNom, allowed, dateDebut, dateFin);
            int matched = (int) m.rows().stream().filter(r -> "MATCH".equals(r.status())).count();
            int sansOperation = (int) m.suiviRows().stream().filter(r -> "SANS_OPERATION".equals(r.status())).count();
            return new CheckResult(type, true, m.rows().size(), matched, m.rows().size() - matched, m.rows(),
                    m.suiviRows().size(), sansOperation, m.suiviRows());
        }
        List<CheckRow> rows = checkReleve(ops, paysParOperation, codeParNom, allowed);
        int matched = (int) rows.stream().filter(r -> "MATCH".equals(r.status())).count();
        return new CheckResult(type, false, rows.size(), matched, rows.size() - matched, rows, null, null, null);
    }

    /** Vrai si l'opération est dans un pays visible de l'utilisateur (null = tous les pays). */
    public boolean isPaysVisible(OperationBancaireEntity op, Collection<String> allowedPays) {
        Map<String, String> codeParNom = codesParNomPays();
        return visible(paysOperation(op, codeParNom), allowedCodes(allowedPays, codeParNom));
    }

    /** Correspondance nom de pays normalisé (et code) → code, d'après le référentiel des pays. */
    private Map<String, String> codesParNomPays() {
        Map<String, String> m = new HashMap<>();
        for (com.reconciliation.entity.PaysEntity p : paysRepository.findAll()) {
            if (p.getCode() == null || p.getCode().isBlank()) continue;
            String code = p.getCode().trim().toUpperCase(Locale.ROOT);
            m.put(normalize(code), code);
            if (p.getNom() != null && !p.getNom().isBlank()) m.putIfAbsent(normalize(p.getNom()), code);
        }
        return m;
    }

    /** Code pays d'une valeur (code ou nom) ; valeur en majuscules si absente du référentiel ; null si vide. */
    private static String codePays(String valeur, Map<String, String> codeParNom) {
        if (valeur == null || valeur.isBlank()) return null;
        String n = normalize(valeur);
        // CITCH = CI (Côte d'Ivoire)
        return com.reconciliation.util.PaysAlias.canonique(codeParNom.getOrDefault(n, n));
    }

    private static String paysOperation(OperationBancaireEntity op, Map<String, String> codeParNom) {
        String p = codePays(op.getPays(), codeParNom);
        return p != null ? p : codePays(op.getCodePays(), codeParNom);
    }

    private static Set<String> allowedCodes(Collection<String> allowedPays, Map<String, String> codeParNom) {
        if (allowedPays == null) return null;
        Set<String> s = new HashSet<>();
        for (String p : allowedPays) {
            String c = codePays(p, codeParNom);
            if (c != null) s.add(c);
        }
        return s;
    }

    /** Tous les pays (null) : tout est visible ; sinon le pays doit être connu et autorisé. */
    private static boolean visible(String codePays, Set<String> allowed) {
        return allowed == null || (codePays != null && allowed.contains(codePays));
    }

    /** Date dans [debut, fin] (bornes incluses, null = sans borne) ; une date absente est hors plage. */
    private static boolean inRange(LocalDate d, LocalDate debut, LocalDate fin) {
        if (debut == null && fin == null) return true;
        if (d == null) return false;
        return (debut == null || !d.isBefore(debut)) && (fin == null || !d.isAfter(fin));
    }

    private CompenseMatch checkCompense(List<OperationBancaireEntity> ops, List<OperationBancaireEntity> allOps,
                                        Map<Long, String> paysParOperation, Map<String, String> codeParNom,
                                        Set<String> allowed, LocalDate dateDebut, LocalDate dateFin) {
        // Références déjà validées : la ligne de suivi correspondante ne sert plus à un autre check.
        // Pays par agence (d'après les opérations) : déduit le pays des lignes de suivi qui n'en ont pas.
        Set<String> validatedRefs = new HashSet<>();
        Map<String, String> paysParAgence = new HashMap<>();
        for (OperationBancaireEntity op : allOps) {
            if (Boolean.TRUE.equals(op.getCheckValide()) && op.getReference() != null) {
                validatedRefs.add(op.getReference());
            }
            String pays = paysParOperation.get(op.getId());
            if (pays != null && op.getAgence() != null && !op.getAgence().isBlank()) {
                paysParAgence.putIfAbsent(normalize(op.getAgence()), pays);
            }
        }
        // Lignes de suivi de la période (même plage que les opérations) et des pays visibles, triées par date
        List<SuiviCompenseOpEntity> suivisPeriode = new ArrayList<>();
        Map<SuiviCompenseOpEntity, String> paysParSuivi = new IdentityHashMap<>();
        // Lignes CASH-IN / CASH-OUT de toutes dates : la compense d'une opération « code GU » peut être
        // datée bien avant l'opération (ex. suivi du 09/11, opération du 14/12).
        Map<String, List<SuiviCompenseOpEntity>> suivisCash = new HashMap<>();
        for (SuiviCompenseOpEntity s : suiviRepository.findAll()) {
            if (s.getDateOperation() == null || s.getMontant() == null) continue;
            String pays = codePays(s.getPays(), codeParNom);
            if (pays == null) {
                String agence = SuiviCompenseOpImportService.agenceOuService(s);
                pays = agence == null ? null : paysParAgence.get(normalize(agence));
            }
            if (!visible(pays, allowed)) continue;
            paysParSuivi.put(s, pays);
            if (estCashInOut(SuiviCompenseOpImportService.agenceOuService(s))
                    && (s.getReference() == null || !validatedRefs.contains(s.getReference()))) {
                suivisCash.computeIfAbsent(amount(s.getMontant()), k -> new ArrayList<>()).add(s);
            }
            if (!inRange(s.getDateOperation(), dateDebut, dateFin)) continue;
            suivisPeriode.add(s);
        }
        suivisPeriode.sort(Comparator.comparing(SuiviCompenseOpEntity::getDateOperation)
                .thenComparing(SuiviCompenseOpEntity::getId, Comparator.nullsLast(Comparator.naturalOrder())));

        Map<String, Deque<SuiviCompenseOpEntity>> suivis = new HashMap<>();
        Map<String, Deque<SuiviCompenseOpEntity>> suivisSansAgence = new HashMap<>();
        for (SuiviCompenseOpEntity s : suivisPeriode) {
            if (s.getReference() != null && validatedRefs.contains(s.getReference())) continue;
            // Compense distributeur : code agence ; compense fournisseur : service (colonnes exclusives).
            suivis.computeIfAbsent(key(s.getDateOperation(), SuiviCompenseOpImportService.agenceOuService(s), s.getMontant()),
                    k -> new ArrayDeque<>()).add(s);
            suivisSansAgence.computeIfAbsent(amountKey(s.getDateOperation(), s.getMontant()), k -> new ArrayDeque<>()).add(s);
        }
        Map<SuiviCompenseOpEntity, Long> matchedOps = new IdentityHashMap<>();
        // 1re passe : date + agence + montant pour toutes les opérations.
        Map<OperationBancaireEntity, SuiviCompenseOpEntity> matchParOp = new IdentityHashMap<>();
        for (OperationBancaireEntity op : ops) {
            if (op.getDateOperation() == null || op.getMontant() == null) continue;
            SuiviCompenseOpEntity s = takeUnmatched(
                    suivis.get(key(op.getDateOperation().toLocalDate(), op.getAgence(), op.getMontant())), matchedOps);
            if (s != null) {
                matchedOps.put(s, op.getId());
                matchParOp.put(op, s);
            }
        }
        // 2e passe (compensation client) : date + montant, l'agence étant récupérée du suivi.
        for (OperationBancaireEntity op : ops) {
            if (matchParOp.containsKey(op) || !isCompensationClient(op.getTypeOperation())
                    || op.getDateOperation() == null || op.getMontant() == null) continue;
            SuiviCompenseOpEntity s = takeUnmatched(
                    suivisSansAgence.get(amountKey(op.getDateOperation().toLocalDate(), op.getMontant())), matchedOps);
            if (s != null) {
                matchedOps.put(s, op.getId());
                matchParOp.put(op, s);
            }
        }
        // 3e passe (opérations « code GU ») : montant avec les lignes de suivi CASH-IN / CASH-OUT, toutes dates.
        for (OperationBancaireEntity op : ops) {
            if (matchParOp.containsKey(op) || !estCodeGu(op.getAgence())
                    || op.getDateOperation() == null || op.getMontant() == null) continue;
            SuiviCompenseOpEntity s = takeCashInOut(suivisCash.get(amount(op.getMontant())), matchedOps,
                    op.getMontant(), op.getDateOperation().toLocalDate(), paysParOperation.get(op.getId()), paysParSuivi);
            if (s != null) {
                matchedOps.put(s, op.getId());
                matchParOp.put(op, s);
            }
        }
        List<CheckRow> rows = new ArrayList<>();
        for (OperationBancaireEntity op : ops) {
            SuiviCompenseOpEntity s = matchParOp.get(op);
            String pays = paysParOperation.get(op.getId());
            if (s == null) {
                rows.add(row(op, "ECART", null, null, null, pays));
                continue;
            }
            // Compensation client : l'agence du suivi est toujours proposée (rapprochement avec ou sans agence).
            String agence = isCompensationClient(op.getTypeOperation())
                    ? SuiviCompenseOpImportService.agenceOuService(s) : null;
            rows.add(row(op, "MATCH", s.getBanque(), s.getReference(), s.getIdTicket(), pays, agence));
        }
        List<SuiviRow> suiviRows = new ArrayList<>();
        for (SuiviCompenseOpEntity s : suivisPeriode) {
            String status;
            Long opId = matchedOps.get(s);
            if (opId != null) {
                status = "MATCH";
            } else if (s.getReference() != null && validatedRefs.contains(s.getReference())) {
                status = "DEJA_VALIDE";
            } else {
                status = "SANS_OPERATION";
            }
            suiviRows.add(new SuiviRow(s.getId(), s.getDateOperation().toString(),
                    SuiviCompenseOpImportService.agenceOuService(s), s.getMontant(), s.getBanque(),
                    s.getReference(), s.getIdTicket(), status, opId, paysParSuivi.get(s)));
        }
        return new CompenseMatch(rows, suiviRows);
    }

    private List<CheckRow> checkReleve(List<OperationBancaireEntity> ops, Map<Long, String> paysParOperation,
                                       Map<String, String> codeParNom, Set<String> allowed) {
        Map<String, Deque<ReleveBancaireEntity>> byComptable = new HashMap<>();
        Map<String, Deque<ReleveBancaireEntity>> byValeur = new HashMap<>();
        for (ReleveBancaireEntity r : releveRepository.findAll()) {
            // Seules les lignes de relevé des pays visibles de l'utilisateur sont candidates.
            if (!visible(codePays(r.getPays(), codeParNom), allowed)) continue;
            Double amount = releveAmount(r);
            if (amount == null) continue;
            if (r.getDateComptable() != null) {
                byComptable.computeIfAbsent(amountKey(r.getDateComptable(), amount), k -> new ArrayDeque<>()).add(r);
            }
            if (r.getDateValeur() != null) {
                byValeur.computeIfAbsent(amountKey(r.getDateValeur(), amount), k -> new ArrayDeque<>()).add(r);
            }
        }
        Set<Long> used = new HashSet<>();
        List<CheckRow> rows = new ArrayList<>();
        for (OperationBancaireEntity op : ops) {
            ReleveBancaireEntity match = null;
            if (op.getDateOperation() != null && op.getMontant() != null) {
                LocalDate d = op.getDateOperation().toLocalDate();
                match = takeUnused(byComptable.get(amountKey(d, op.getMontant())), used);
                if (match == null) {
                    match = takeUnused(byValeur.get(amountKey(d, op.getMontant())), used);
                }
            }
            if (match != null) {
                rows.add(row(op, "MATCH", match.getBanque(), null, null, paysParOperation.get(op.getId())));
            } else {
                rows.add(row(op, "ECART", null, null, null, paysParOperation.get(op.getId())));
            }
        }
        return rows;
    }

    /** Première ligne de suivi pas encore rapprochée (une ligne peut figurer dans deux index). */
    private static SuiviCompenseOpEntity takeUnmatched(Deque<SuiviCompenseOpEntity> candidates,
                                                       Map<SuiviCompenseOpEntity, Long> matched) {
        if (candidates == null) return null;
        while (!candidates.isEmpty()) {
            SuiviCompenseOpEntity s = candidates.poll();
            if (!matched.containsKey(s)) return s;
        }
        return null;
    }

    /** Agence « code GU » (CODEGU, Code GU, CODE_GU…). */
    static boolean estCodeGu(String agence) {
        return compact(agence).contains("CODEGU");
    }

    /** Libellé agence / service du suivi contenant CASH-IN et/ou CASH-OUT (CASH IN, Cash_out…). */
    static boolean estCashInOut(String agenceOuService) {
        // Libellé collé possible : « CASHINMTNCM,CASHOUTMTNCM1 » ; séparateurs et casse ignorés.
        String c = compact(agenceOuService);
        return c.contains("CASHIN") || c.contains("CASHOUT");
    }

    private static String compact(String s) {
        return normalize(s).replaceAll("[^A-Z0-9]", "");
    }

    /**
     * Ligne CASH-IN / CASH-OUT pas encore rapprochée, de même montant absolu et de même pays que
     * l'opération quand les deux sont connus. Priorité au montant opposé (+X ↔ −X), puis à la date la
     * plus proche de celle de l'opération (à écart égal, la ligne antérieure).
     */
    private static SuiviCompenseOpEntity takeCashInOut(List<SuiviCompenseOpEntity> candidates,
                                                       Map<SuiviCompenseOpEntity, Long> matched, Double montantOp,
                                                       LocalDate dateOp, String paysOp,
                                                       Map<SuiviCompenseOpEntity, String> paysParSuivi) {
        if (candidates == null) return null;
        SuiviCompenseOpEntity best = null;
        long bestScore = Long.MAX_VALUE;
        for (SuiviCompenseOpEntity s : candidates) {
            if (matched.containsKey(s)) continue;
            String paysSuivi = paysParSuivi.get(s);
            if (paysOp != null && paysSuivi != null && !paysOp.equals(paysSuivi)) continue;
            long jours = java.time.temporal.ChronoUnit.DAYS.between(s.getDateOperation(), dateOp);
            long score = (Math.signum(s.getMontant()) == -Math.signum(montantOp) ? 0 : 1_000_000L)
                    + Math.abs(jours) * 2 + (jours < 0 ? 1 : 0);
            if (score < bestScore) { best = s; bestScore = score; }
        }
        return best;
    }

    private static ReleveBancaireEntity takeUnused(Deque<ReleveBancaireEntity> candidates, Set<Long> used) {
        if (candidates == null) return null;
        while (!candidates.isEmpty()) {
            ReleveBancaireEntity r = candidates.poll();
            if (used.add(r.getId())) return r;
        }
        return null;
    }

    /** Montant du relevé en valeur absolue : montant, sinon débit, sinon crédit. */
    private static Double releveAmount(ReleveBancaireEntity r) {
        Double v = r.getMontant() != null ? r.getMontant()
                : r.getDebit() != null ? r.getDebit() : r.getCredit();
        return v == null ? null : Math.abs(v);
    }

    @Transactional
    public int apply(List<ApplyItem> items) {
        return apply(items, null);
    }

    /** {@code allowedPays} : pays visibles de l'utilisateur (null = tous) ; les autres opérations sont ignorées. */
    @Transactional
    public int apply(List<ApplyItem> items, Collection<String> allowedPays) {
        if (items == null || items.isEmpty()) return 0;
        Map<String, String> codeParNom = codesParNomPays();
        Set<String> allowed = allowedCodes(allowedPays, codeParNom);
        Map<Long, ApplyItem> byId = new LinkedHashMap<>();
        for (ApplyItem item : items) {
            if (item.operationId() != null) byId.put(item.operationId(), item);
        }
        // Seules les opérations de compensation sont concernées par la validation.
        List<OperationBancaireEntity> toUpdate = new ArrayList<>();
        for (OperationBancaireEntity op : operationRepository.findAllById(byId.keySet())) {
            if (!isCompensation(op.getTypeOperation())) continue;
            if (!visible(paysOperation(op, codeParNom), allowed)) continue;
            ApplyItem item = byId.get(op.getId());
            if (notBlank(item.banque())) op.setBo(item.banque());
            if (notBlank(item.reference())) op.setReference(item.reference());
            if (notBlank(item.idGlpi())) op.setIdGlpi(item.idGlpi().trim());
            // L'agence n'est reprise du suivi que pour la compensation client (clé de doublon inchangée).
            boolean agence = isCompensationClient(op.getTypeOperation()) && notBlank(item.agence());
            if (agence) op.setAgence(item.agence().trim());
            op.setCheckValide(true);
            auditService.log(op, OperationBancaireAuditService.CONTROLE_BANQUE,
                    "Contrôle validé" + (notBlank(item.banque()) ? " — banque : " + item.banque() : "")
                            + (notBlank(item.reference()) ? " — référence : " + item.reference() : "")
                            + (notBlank(item.idGlpi()) ? " — ID GLPI : " + item.idGlpi().trim() : "")
                            + (agence ? " — agence : " + item.agence().trim() : ""));
            toUpdate.add(op);
        }
        operationRepository.saveAll(toUpdate);
        return toUpdate.size();
    }

    private static boolean notBlank(String s) {
        return s != null && !s.isBlank();
    }

    private static CheckRow row(OperationBancaireEntity op, String status, String banque, String reference,
                                String idGlpi, String pays) {
        return row(op, status, banque, reference, idGlpi, pays, null);
    }

    private static CheckRow row(OperationBancaireEntity op, String status, String banque, String reference,
                                String idGlpi, String pays, String agenceRecuperee) {
        return new CheckRow(op.getId(),
                op.getDateOperation() == null ? null : op.getDateOperation().toLocalDate().toString(),
                op.getAgence(), op.getMontant(), op.getTypeOperation(), status, banque, reference, idGlpi, pays,
                agenceRecuperee);
    }

    private static String key(LocalDate date, String agence, Double montant) {
        return date + "|" + normalize(agence) + "|" + amount(montant);
    }

    private static String amountKey(LocalDate date, Double montant) {
        return date + "|" + amount(montant);
    }

    private static String amount(Double montant) {
        return BigDecimal.valueOf(Math.abs(montant)).setScale(2, RoundingMode.HALF_UP).toPlainString();
    }

    private static String normalize(String s) {
        if (s == null) return "";
        return java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .trim().replaceAll("\\s+", " ").toUpperCase(Locale.ROOT);
    }
}

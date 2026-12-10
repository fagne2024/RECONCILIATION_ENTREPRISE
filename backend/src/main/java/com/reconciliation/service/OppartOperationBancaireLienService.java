package com.reconciliation.service;

import com.reconciliation.entity.OPPARTEntity;
import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.repository.OPPARTRepository;
import com.reconciliation.repository.OperationBancaireRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Liaison OPPART ↔ opérations bancaires (page Banque). Les correspondances sont calculées à la
 * demande ; l'utilisateur les valide ensuite ({@link #lier}) : les identifiants sont enregistrés
 * sur la ligne OPPART (operations_bancaires_liees) et la ligne passe au statut OK ; les opérations
 * bancaires liées passent elles aussi au statut de réconciliation OK (« Niveau Group »).
 * Une opération bancaire correspond à une ligne OPPART quand :
 * <ul>
 *   <li>le pays est le même (pays ou code pays de l'opération) ;</li>
 *   <li>la date est le même jour (date opération BO, à défaut date opération partenaire) ;</li>
 *   <li>le type est le même : racine du Type_OP (avant « _ ») comparée au type d'opération,
 *       l'un pouvant être l'abréviation de l'autre (APPRO / APPROVISIONNEMENT) ;</li>
 *   <li>l'agence de l'opération est le client OPPART ;</li>
 *   <li>le montant est égal en valeur absolue (au centime près).</li>
 * </ul>
 */
@Service
public class OppartOperationBancaireLienService {

    /** Nombre maximal de lignes OPPART par demande (sélection multiple). */
    public static final int MAX_LIGNES = 500;
    private static final double TOLERANCE_MONTANT = 0.01;
    private static final int LONGUEUR_MIN_ABREVIATION = 4;

    private final OPPARTRepository oppartRepository;
    private final OperationBancaireRepository operationBancaireRepository;
    private final OperationBancaireService operationBancaireService;

    public OppartOperationBancaireLienService(OPPARTRepository oppartRepository,
                                              OperationBancaireRepository operationBancaireRepository,
                                              OperationBancaireService operationBancaireService) {
        this.oppartRepository = oppartRepository;
        this.operationBancaireRepository = operationBancaireRepository;
        this.operationBancaireService = operationBancaireService;
    }

    /**
     * Une ligne OPPART et les opérations bancaires qui lui correspondent : celles trouvées par les
     * critères et celles déjà liées (même si elles ne correspondent plus). {@code idsLiees} = déjà liées.
     */
    public record Correspondance(OPPARTEntity oppart, List<OperationBancaireEntity> operations, List<Long> idsLiees) {}

    /** Demande de liaison : une ligne OPPART et les opérations bancaires à lui lier. */
    public record Lien(Long oppartId, List<Long> operationIds) {}

    /**
     * Lie des opérations bancaires aux lignes OPPART : les identifiants s'ajoutent aux liens existants
     * et la ligne passe au statut OK. Les opérations liées passent au statut de réconciliation OK
     * (« Niveau Group », jamais de rétrogradation d'une opération « Terminé »). Les opérations
     * inexistantes (ou supprimées) sont refusées.
     */
    @Transactional
    public List<OPPARTEntity> lier(List<Lien> liens) {
        if (liens == null || liens.isEmpty()) {
            throw new IllegalArgumentException("Aucune liaison demandée.");
        }
        if (liens.size() > MAX_LIGNES) {
            throw new IllegalArgumentException("Trop de lignes (maximum " + MAX_LIGNES + ").");
        }
        Set<Long> idsOperations = new HashSet<>();
        liens.forEach(l -> {
            if (l == null || l.oppartId() == null || l.operationIds() == null || l.operationIds().isEmpty()) {
                throw new IllegalArgumentException("Chaque liaison doit indiquer la ligne OPPART et au moins une opération.");
            }
            l.operationIds().forEach(id -> { if (id != null) idsOperations.add(id); });
        });
        Set<Long> existantes = new HashSet<>();
        operationBancaireRepository.findAllById(idsOperations).forEach(op -> existantes.add(op.getId()));
        idsOperations.removeAll(existantes);
        if (!idsOperations.isEmpty()) {
            throw new IllegalArgumentException("Opération(s) bancaire(s) introuvable(s) : " + idsOperations);
        }

        List<OPPARTEntity> modifiees = new ArrayList<>();
        for (Lien lien : liens) {
            OPPARTEntity oppart = oppartRepository.findById(lien.oppartId())
                    .orElseThrow(() -> new IllegalArgumentException("Ligne OPPART introuvable : " + lien.oppartId()));
            LinkedHashSet<Long> ids = new LinkedHashSet<>(lireIds(oppart.getOperationsBancairesLiees()));
            lien.operationIds().forEach(id -> { if (id != null) ids.add(id); });
            String valeur = ecrireIds(ids);
            if (valeur.length() > LONGUEUR_MAX_LIENS) {
                throw new IllegalArgumentException("Trop d'opérations liées à la ligne " + lien.oppartId() + ".");
            }
            oppart.setOperationsBancairesLiees(valeur);
            oppart.setStatut(OPPARTEntity.STATUT_OK);
            oppart.setUpdatedAt(LocalDateTime.now());
            modifiees.add(oppartRepository.save(oppart));
            lien.operationIds().forEach(id -> { if (id != null) operationBancaireService.updateReconStatus(id, "OK"); });
        }
        return modifiees;
    }

    /**
     * Retire les liens bancaires d'une ligne. Elle repasse « En cours » sauf si elle reste liée
     * à d'autres lignes OPPART par un token. Les opérations déliées qu'aucune autre ligne OPPART ne
     * lie repassent « En cours » (« Niveau reconciliation ») si elles étaient au « Niveau Group ».
     */
    @Transactional
    public OPPARTEntity delier(Long oppartId) {
        OPPARTEntity oppart = oppartRepository.findById(oppartId)
                .orElseThrow(() -> new IllegalArgumentException("Ligne OPPART introuvable : " + oppartId));
        Set<Long> deliees = new LinkedHashSet<>(lireIds(oppart.getOperationsBancairesLiees()));
        if (!deliees.isEmpty()) {
            oppartRepository.findAutresLignesLiees(oppartId)
                    .forEach(autre -> lireIds(autre.getOperationsBancairesLiees()).forEach(deliees::remove));
            deliees.forEach(id -> operationBancaireService.updateReconStatus(id, "KO"));
        }
        oppart.setOperationsBancairesLiees(null);
        if (oppart.getToken() == null) {
            oppart.setStatut(OPPARTEntity.STATUT_EN_COURS);
        }
        oppart.setUpdatedAt(LocalDateTime.now());
        return oppartRepository.save(oppart);
    }

    /** Taille de la colonne operations_bancaires_liees. */
    static final int LONGUEUR_MAX_LIENS = 1000;

    static List<Long> lireIds(String valeur) {
        List<Long> ids = new ArrayList<>();
        if (valeur == null || valeur.isBlank()) {
            return ids;
        }
        for (String part : valeur.split("[^0-9]+")) {
            if (!part.isEmpty()) {
                try {
                    Long id = Long.valueOf(part);
                    if (!ids.contains(id)) {
                        ids.add(id);
                    }
                } catch (NumberFormatException ignored) {
                    // valeur hors limites : ignorée
                }
            }
        }
        return ids;
    }

    static String ecrireIds(java.util.Collection<Long> ids) {
        return ids.stream().map(String::valueOf).collect(Collectors.joining(","));
    }

    /** Correspondances des lignes demandées, dans l'ordre des identifiants reçus. */
    @Transactional(readOnly = true)
    public List<Correspondance> operationsLiees(List<Long> ids) {
        List<Long> distincts = new ArrayList<>(new LinkedHashSet<>(ids == null ? List.<Long>of() : ids));
        distincts.removeIf(id -> id == null);
        if (distincts.size() > MAX_LIGNES) {
            throw new IllegalArgumentException("Trop de lignes sélectionnées (maximum " + MAX_LIGNES + ").");
        }
        Map<Long, OPPARTEntity> parId = new HashMap<>();
        oppartRepository.findAllById(distincts).forEach(o -> parId.put(o.getId(), o));

        // Opérations déjà liées, chargées en une fois (une opération supprimée depuis n'est plus renvoyée).
        Set<Long> idsDejaLiees = new HashSet<>();
        parId.values().forEach(o -> idsDejaLiees.addAll(lireIds(o.getOperationsBancairesLiees())));
        Map<Long, OperationBancaireEntity> liees = new HashMap<>();
        if (!idsDejaLiees.isEmpty()) {
            operationBancaireRepository.findAllById(idsDejaLiees).forEach(op -> liees.put(op.getId(), op));
        }

        // Une requête par jour concerné, mise en cache : plusieurs lignes du même jour la partagent.
        Map<LocalDate, List<OperationBancaireEntity>> parJour = new HashMap<>();
        List<Correspondance> resultat = new ArrayList<>();
        for (Long id : distincts) {
            OPPARTEntity oppart = parId.get(id);
            if (oppart == null) {
                continue;
            }
            LocalDate jour = jourOppart(oppart);
            List<OperationBancaireEntity> trouvees = new ArrayList<>();
            if (jour != null) {
                List<OperationBancaireEntity> duJour = parJour.computeIfAbsent(jour, j ->
                        operationBancaireRepository.findByDateOperationBetween(
                                j.atStartOfDay(), j.atTime(23, 59, 59, 999_999_999)));
                for (OperationBancaireEntity op : duJour) {
                    if (correspond(oppart, op)) {
                        trouvees.add(op);
                    }
                }
            }
            List<Long> idsLiees = new ArrayList<>();
            for (Long idLiee : lireIds(oppart.getOperationsBancairesLiees())) {
                OperationBancaireEntity op = liees.get(idLiee);
                if (op == null) {
                    continue;
                }
                idsLiees.add(idLiee);
                if (trouvees.stream().noneMatch(t -> idLiee.equals(t.getId()))) {
                    trouvees.add(op);
                }
            }
            trouvees.sort(Comparator.comparing(OperationBancaireEntity::getDateOperation,
                    Comparator.nullsLast(Comparator.naturalOrder())));
            resultat.add(new Correspondance(oppart, trouvees, idsLiees));
        }
        return resultat;
    }

    /** Jour de référence d'une ligne OPPART : date opération BO, à défaut date opération partenaire. */
    static LocalDate jourOppart(OPPARTEntity oppart) {
        LocalDateTime d = oppart.getDateOperation() != null ? oppart.getDateOperation() : oppart.getDateOperationPart();
        return d == null ? null : d.toLocalDate();
    }

    /** Les cinq critères : pays, jour, type, agence (= client OPPART) et montant. */
    static boolean correspond(OPPARTEntity oppart, OperationBancaireEntity op) {
        LocalDate jour = jourOppart(oppart);
        if (jour == null || op.getDateOperation() == null || !jour.equals(op.getDateOperation().toLocalDate())) {
            return false;
        }
        String pays = normaliser(oppart.getPays());
        if (pays.isEmpty() || !(pays.equals(normaliser(op.getPays())) || pays.equals(normaliser(op.getCodePays())))) {
            return false;
        }
        String agence = normaliser(oppart.getClient());
        if (agence.isEmpty() || !agence.equals(normaliser(op.getAgence()))) {
            return false;
        }
        if (!memeType(oppart.getTypeOp(), op.getTypeOperation())) {
            return false;
        }
        return memeMontant(oppart.getMontant(), op.getMontant());
    }

    /** Racine du Type_OP (avant « _ ») et type bancaire : égaux, ou l'un abrège l'autre. */
    static boolean memeType(String typeOp, String typeOperation) {
        String a = normaliser(racine(typeOp));
        String b = normaliser(racine(typeOperation));
        if (a.isEmpty() || b.isEmpty()) {
            return false;
        }
        if (a.equals(b)) {
            return true;
        }
        String court = a.length() <= b.length() ? a : b;
        String long_ = court == a ? b : a;
        return court.length() >= LONGUEUR_MIN_ABREVIATION && long_.startsWith(court);
    }

    static boolean memeMontant(BigDecimal montantOppart, Double montantOperation) {
        if (montantOppart == null || montantOperation == null) {
            return false;
        }
        return Math.abs(Math.abs(montantOppart.doubleValue()) - Math.abs(montantOperation)) <= TOLERANCE_MONTANT;
    }

    private static String racine(String type) {
        if (type == null) {
            return "";
        }
        String v = type.trim();
        int idx = v.indexOf('_');
        return idx > 0 ? v.substring(0, idx) : v;
    }

    /** Majuscules, sans accents ni séparateurs (espaces, tirets, points…). */
    static String normaliser(String valeur) {
        if (valeur == null) {
            return "";
        }
        String n = Normalizer.normalize(valeur, Normalizer.Form.NFD).replaceAll("\\p{M}+", "");
        return n.toUpperCase().replaceAll("[^A-Z0-9]", "");
    }
}

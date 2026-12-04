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
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * Liaison OPPART ↔ opérations bancaires (page Banque), calculée à la demande, sans stockage.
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

    public OppartOperationBancaireLienService(OPPARTRepository oppartRepository,
                                              OperationBancaireRepository operationBancaireRepository) {
        this.oppartRepository = oppartRepository;
        this.operationBancaireRepository = operationBancaireRepository;
    }

    /** Une ligne OPPART et les opérations bancaires qui lui correspondent. */
    public record Correspondance(OPPARTEntity oppart, List<OperationBancaireEntity> operations) {}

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
                trouvees.sort(Comparator.comparing(OperationBancaireEntity::getDateOperation,
                        Comparator.nullsLast(Comparator.naturalOrder())));
            }
            resultat.add(new Correspondance(oppart, trouvees));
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

package com.reconciliation.util;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.reconciliation.dto.ReconciliationResponse;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Écarts de montant « à décider » : la clé est trouvée des deux côtés mais le montant diffère
 * (ex. BO 100 / partenaire 100,1). Après la réconciliation, l'utilisateur choisit pour chacun
 * de le garder en écart ou de l'ajouter aux correspondances.
 *
 * <p>La ligne BO de l'écart porte la colonne technique {@link #COLONNE} (JSON : identifiant,
 * clé, montants, lignes partenaire du groupe). Elle sert uniquement à la décision : elle est
 * retirée de toutes les lignes dès que la décision est appliquée ({@link #appliquerDecision}).
 */
public final class EcartMontant {

    /** Colonne technique posée sur la ligne BO d'un écart de montant (jamais affichée). */
    public static final String COLONNE = "__ECART_MONTANT__";

    /** Colonne lisible du détail de l'écart (posée par la réconciliation). */
    public static final String COLONNE_DETAIL = "Détail écart";

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final TypeReference<Map<String, Object>> TYPE_INFO = new TypeReference<>() {};

    private EcartMontant() {}

    /** Écart dont toutes les différences portent sur le montant. */
    public static boolean estEcartMontant(List<ReconciliationResponse.Difference> differences) {
        if (differences == null || differences.isEmpty()) {
            return false;
        }
        for (ReconciliationResponse.Difference d : differences) {
            if (d == null || !"montant".equalsIgnoreCase(String.valueOf(d.getBoColumn()).trim())) {
                return false;
            }
        }
        return true;
    }

    /**
     * Pose la colonne technique sur la copie BO de l'écart.
     * @param copieBo copie de la ligne BO (modifiée)
     * @param cle valeur de la clé de rapprochement côté BO
     * @param groupePartenaire lignes partenaire trouvées pour la clé (non modifiées)
     */
    public static void annoter(Map<String, String> copieBo, String cle,
                               List<Map<String, String>> groupePartenaire,
                               List<ReconciliationResponse.Difference> differences) {
        if (copieBo == null || groupePartenaire == null || groupePartenaire.isEmpty() || !estEcartMontant(differences)) {
            return;
        }
        ReconciliationResponse.Difference d = differences.get(0);
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("id", UUID.randomUUID().toString().replace("-", "").substring(0, 16));
        info.put("cle", cle == null ? "" : cle);
        info.put("montantBo", d.getBoValue());
        info.put("montantPartenaire", d.getPartnerValue());
        List<Map<String, String>> copies = new ArrayList<>();
        for (Map<String, String> ligne : groupePartenaire) {
            copies.add(new LinkedHashMap<>(ligne));
        }
        info.put("partenaire", copies);
        try {
            copieBo.put(COLONNE, MAPPER.writeValueAsString(info));
        } catch (JsonProcessingException e) {
            // Sans colonne technique, l'écart reste un écart ordinaire (pas de décision possible).
        }
    }

    /** Bilan de l'application d'une décision. */
    public record Bilan(int acceptes, int gardes, int introuvables) {}

    /**
     * Applique la décision à un résultat : les écarts acceptés passent en correspondances (leurs
     * lignes partenaire quittent « uniquement partenaire »), les autres restent des écarts. Dans
     * tous les cas la colonne technique est retirée. Un écart accepté dont les lignes partenaire
     * ne sont plus en « uniquement partenaire » (rapprochées entre-temps) reste un écart.
     */
    public static Bilan appliquerDecision(ReconciliationResponse response, Set<String> acceptes) {
        if (response == null || response.getMismatches() == null) {
            return new Bilan(0, 0, 0);
        }
        List<Map<String, String>> partnerOnly = response.getPartnerOnly() != null
                ? response.getPartnerOnly() : new ArrayList<>();
        // Lignes partenaire restantes, par contenu (une même ligne peut figurer plusieurs fois).
        Map<Map<String, String>, Deque<Integer>> indexPartenaire = new HashMap<>();
        for (int i = 0; i < partnerOnly.size(); i++) {
            indexPartenaire.computeIfAbsent(partnerOnly.get(i), k -> new ArrayDeque<>()).add(i);
        }
        boolean[] retiree = new boolean[partnerOnly.size()];

        List<Map<String, String>> ecartsRestants = new ArrayList<>();
        List<ReconciliationResponse.Match> nouvellesCorrespondances = new ArrayList<>();
        int nbAcceptes = 0;
        int nbGardes = 0;
        int nbIntrouvables = 0;

        for (Map<String, String> ligne : response.getMismatches()) {
            String brut = ligne == null ? null : ligne.get(COLONNE);
            if (brut == null) {
                ecartsRestants.add(ligne);
                continue;
            }
            Map<String, String> sansColonne = new LinkedHashMap<>(ligne);
            sansColonne.remove(COLONNE);
            Map<String, Object> info = lire(brut);
            String id = info == null ? null : String.valueOf(info.get("id"));
            if (info == null || acceptes == null || !acceptes.contains(id)) {
                ecartsRestants.add(sansColonne);
                nbGardes++;
                continue;
            }
            List<Map<String, String>> groupe = lignesPartenaire(info.get("partenaire"));
            List<Integer> positions = reserver(groupe, indexPartenaire);
            if (positions == null) {
                ecartsRestants.add(sansColonne);
                nbIntrouvables++;
                continue;
            }
            List<Map<String, String>> lignesRetenues = new ArrayList<>();
            for (int pos : positions) {
                retiree[pos] = true;
                lignesRetenues.add(partnerOnly.get(pos));
            }
            Map<String, String> bo = new LinkedHashMap<>(sansColonne);
            bo.remove(COLONNE_DETAIL);
            ReconciliationResponse.Match match = new ReconciliationResponse.Match();
            match.setKey(info.get("cle") == null ? null : String.valueOf(info.get("cle")));
            match.setBoData(bo);
            match.setDifferences(new ArrayList<>());
            if (lignesRetenues.size() == 1) {
                match.setPartnerData(lignesRetenues.get(0));
            } else {
                match.setPartnerDataList(lignesRetenues);
                match.setPartnerData(combiner(lignesRetenues));
            }
            nouvellesCorrespondances.add(match);
            nbAcceptes++;
        }

        List<Map<String, String>> partenairesRestants = new ArrayList<>(partnerOnly.size());
        for (int i = 0; i < partnerOnly.size(); i++) {
            if (!retiree[i]) {
                partenairesRestants.add(partnerOnly.get(i));
            }
        }
        List<ReconciliationResponse.Match> matches = response.getMatches() != null
                ? new ArrayList<>(response.getMatches()) : new ArrayList<>();
        matches.addAll(nouvellesCorrespondances);

        response.setMatches(matches);
        response.setMismatches(ecartsRestants);
        response.setPartnerOnly(partenairesRestants);
        response.setTotalMatches(matches.size());
        response.setTotalMismatches(ecartsRestants.size());
        response.setTotalPartnerOnly(partenairesRestants.size());
        return new Bilan(nbAcceptes, nbGardes, nbIntrouvables);
    }

    /** Identifiants des écarts de montant à décider présents dans les lignes. */
    public static List<String> identifiants(Collection<Map<String, String>> lignes) {
        List<String> ids = new ArrayList<>();
        if (lignes == null) {
            return ids;
        }
        for (Map<String, String> ligne : lignes) {
            Map<String, Object> info = ligne == null ? null : lire(ligne.get(COLONNE));
            if (info != null && info.get("id") != null) {
                ids.add(String.valueOf(info.get("id")));
            }
        }
        return ids;
    }

    private static Map<String, Object> lire(String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return MAPPER.readValue(json, TYPE_INFO);
        } catch (JsonProcessingException e) {
            return null;
        }
    }

    private static List<Map<String, String>> lignesPartenaire(Object valeur) {
        List<Map<String, String>> lignes = new ArrayList<>();
        if (!(valeur instanceof List<?> liste)) {
            return lignes;
        }
        for (Object o : liste) {
            if (o instanceof Map<?, ?> m) {
                Map<String, String> ligne = new LinkedHashMap<>();
                m.forEach((k, v) -> ligne.put(String.valueOf(k), v == null ? null : String.valueOf(v)));
                lignes.add(ligne);
            }
        }
        return lignes;
    }

    /** Réserve une position par ligne du groupe ; null si l'une d'elles n'est plus disponible. */
    private static List<Integer> reserver(List<Map<String, String>> groupe, Map<Map<String, String>, Deque<Integer>> index) {
        if (groupe.isEmpty()) {
            return null;
        }
        List<Integer> positions = new ArrayList<>();
        for (Map<String, String> ligne : groupe) {
            Deque<Integer> libres = index.get(ligne);
            if (libres == null || libres.isEmpty()) {
                // Annule les réservations déjà faites pour ce groupe.
                for (int i = 0; i < positions.size(); i++) {
                    index.get(groupe.get(i)).addFirst(positions.get(i));
                }
                return null;
            }
            positions.add(libres.poll());
        }
        return positions;
    }

    private static Map<String, String> combiner(List<Map<String, String>> groupe) {
        Map<String, String> combine = new HashMap<>();
        for (int i = 0; i < groupe.size(); i++) {
            String suffixe = "_PARTNER_" + (i + 1);
            for (Map.Entry<String, String> e : groupe.get(i).entrySet()) {
                combine.put(e.getKey() + suffixe, e.getValue());
            }
        }
        return combine;
    }
}

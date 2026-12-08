package com.reconciliation.util;

import com.reconciliation.dto.ReconciliationResponse;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

class EcartMontantTest {

    private static Map<String, String> ligne(String... kv) {
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) {
            m.put(kv[i], kv[i + 1]);
        }
        return m;
    }

    private static ReconciliationResponse.Difference diffMontant(String bo, String partenaire) {
        ReconciliationResponse.Difference d = new ReconciliationResponse.Difference();
        d.setBoColumn("Montant");
        d.setPartnerColumn("Montant");
        d.setBoValue(bo);
        d.setPartnerValue(partenaire);
        d.setDifferent(true);
        return d;
    }

    /** Ligne BO en écart telle que la réconciliation la produit (détail + colonne technique). */
    private static Map<String, String> ecart(String cle, String montantBo, Map<String, String> partenaire, String montantP) {
        Map<String, String> bo = ligne("ID", cle, "Montant", montantBo, EcartMontant.COLONNE_DETAIL, "Montant BO " + montantBo + " ≠ partenaire " + montantP);
        EcartMontant.annoter(bo, cle, List.of(partenaire), List.of(diffMontant(montantBo, montantP)));
        return bo;
    }

    @Test
    void annoter_seulementPourUnEcartDeMontant() {
        Map<String, String> bo = ligne("ID", "A");
        ReconciliationResponse.Difference autre = diffMontant("1", "2");
        autre.setBoColumn("Statut");
        EcartMontant.annoter(bo, "A", List.of(ligne("ID", "A")), List.of(autre));
        assertThat(bo).doesNotContainKey(EcartMontant.COLONNE);

        EcartMontant.annoter(bo, "A", List.of(ligne("ID", "A")), List.of(diffMontant("100", "100.1")));
        assertThat(bo).containsKey(EcartMontant.COLONNE);
        assertThat(EcartMontant.identifiants(List.of(bo))).hasSize(1);
    }

    @Test
    void decision_accepteEtGarde() {
        Map<String, String> pA = ligne("REF", "A", "Montant", "100.1");
        Map<String, String> pB = ligne("REF", "B", "Montant", "250");
        Map<String, String> pAutre = ligne("REF", "Z", "Montant", "5");
        Map<String, String> eA = ecart("A", "100", pA, "100.1");
        Map<String, String> eB = ecart("B", "200", pB, "250");
        Map<String, String> ecartOrdinaire = ligne("ID", "C", EcartMontant.COLONNE_DETAIL, "Statut BO OK ≠ partenaire KO");

        ReconciliationResponse r = new ReconciliationResponse();
        r.setMatches(new ArrayList<>());
        r.setMismatches(new ArrayList<>(List.of(eA, eB, ecartOrdinaire)));
        // Lignes partenaire remises en « uniquement partenaire » (instances distinctes, même contenu)
        r.setPartnerOnly(new ArrayList<>(List.of(new LinkedHashMap<>(pB), pAutre, new LinkedHashMap<>(pA))));

        String idA = EcartMontant.identifiants(List.of(eA)).get(0);
        EcartMontant.Bilan bilan = EcartMontant.appliquerDecision(r, Set.of(idA));

        assertThat(bilan.acceptes()).isEqualTo(1);
        assertThat(bilan.gardes()).isEqualTo(1);
        assertThat(r.getTotalMatches()).isEqualTo(1);
        ReconciliationResponse.Match m = r.getMatches().get(0);
        assertThat(m.getKey()).isEqualTo("A");
        assertThat(m.getBoData()).doesNotContainKeys(EcartMontant.COLONNE, EcartMontant.COLONNE_DETAIL);
        assertThat(m.getPartnerData()).isEqualTo(pA);

        // B reste un écart, sans colonne technique ; l'écart ordinaire est intact
        assertThat(r.getMismatches()).hasSize(2);
        assertThat(r.getMismatches()).allSatisfy(l -> assertThat(l).doesNotContainKey(EcartMontant.COLONNE));
        assertThat(r.getMismatches().get(0)).containsEntry("ID", "B").containsKey(EcartMontant.COLONNE_DETAIL);
        assertThat(r.getTotalMismatches()).isEqualTo(2);

        // La ligne partenaire de A quitte « uniquement partenaire », les autres restent
        assertThat(r.getPartnerOnly()).containsExactly(pB, pAutre);
        assertThat(r.getTotalPartnerOnly()).isEqualTo(2);
    }

    @Test
    void decision_lignePartenaireDejaRapprochee_resteEnEcart() {
        Map<String, String> pA = ligne("REF", "A", "Montant", "100.1");
        Map<String, String> eA = ecart("A", "100", pA, "100.1");
        ReconciliationResponse r = new ReconciliationResponse();
        r.setMatches(new ArrayList<>());
        r.setMismatches(new ArrayList<>(List.of(eA)));
        r.setPartnerOnly(new ArrayList<>());

        EcartMontant.Bilan bilan = EcartMontant.appliquerDecision(r, Set.copyOf(EcartMontant.identifiants(List.of(eA))));

        assertThat(bilan.introuvables()).isEqualTo(1);
        assertThat(r.getMatches()).isEmpty();
        assertThat(r.getMismatches()).hasSize(1);
        assertThat(r.getMismatches().get(0)).doesNotContainKey(EcartMontant.COLONNE);
    }

    @Test
    void decision_deuxEcartsSurLaMemeLignePartenaire_unSeulAccepte() {
        Map<String, String> p = ligne("REF", "A", "Montant", "100.1");
        Map<String, String> e1 = ecart("A", "100", p, "100.1");
        Map<String, String> e2 = ecart("A", "100", p, "100.1");
        ReconciliationResponse r = new ReconciliationResponse();
        r.setMatches(new ArrayList<>());
        r.setMismatches(new ArrayList<>(List.of(e1, e2)));
        r.setPartnerOnly(new ArrayList<>(List.of(new LinkedHashMap<>(p))));

        EcartMontant.Bilan bilan = EcartMontant.appliquerDecision(r, Set.copyOf(EcartMontant.identifiants(List.of(e1, e2))));

        assertThat(bilan.acceptes()).isEqualTo(1);
        assertThat(bilan.introuvables()).isEqualTo(1);
        assertThat(r.getPartnerOnly()).isEmpty();
    }
}

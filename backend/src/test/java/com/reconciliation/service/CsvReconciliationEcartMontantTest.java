package com.reconciliation.service;

import com.reconciliation.dto.ColumnComparison;
import com.reconciliation.dto.ReconciliationRequest;
import com.reconciliation.dto.ReconciliationResponse;
import com.reconciliation.util.MontantResolver;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * Incohérence : clé trouvée des deux côtés mais montants différents => écart BO
 * (et ligne partenaire en « uniquement partenaire »), jamais une correspondance.
 */
class CsvReconciliationEcartMontantTest {

    private final CsvReconciliationService service = new CsvReconciliationService(
            mock(ConfigurableReconciliationService.class),
            mock(ColumnProcessingService.class),
            mock(ReconciliationProgressService.class));

    private static Map<String, String> ligne(String cle, String... colonnesValeurs) {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("CLE", cle);
        for (int i = 0; i < colonnesValeurs.length; i += 2) {
            m.put(colonnesValeurs[i], colonnesValeurs[i + 1]);
        }
        return m;
    }

    private ReconciliationRequest requete(List<Map<String, String>> bo, List<Map<String, String>> partenaire, String type) {
        ColumnComparison montant = new ColumnComparison();
        montant.setBoColumn(MontantResolver.COLONNE_MONTANT);
        montant.setPartnerColumn(MontantResolver.COLONNE_MONTANT);
        ReconciliationRequest r = new ReconciliationRequest();
        r.setBoFileContent(new ArrayList<>(bo));
        r.setPartnerFileContent(new ArrayList<>(partenaire));
        r.setBoKeyColumn("CLE");
        r.setPartnerKeyColumn("CLE");
        r.setComparisonColumns(List.of(montant));
        r.setReconciliationType(type);
        return r;
    }

    @Test
    void cleTrouveeMontantDifferent_sortEnEcart() {
        ReconciliationResponse res = service.reconcile(requete(
                List.of(ligne("A", "Montant", "1 000,00"), ligne("B", "Montant", "500")),
                List.of(ligne("A", "Montant", "1000"), ligne("B", "Montant", "450")),
                "1-1"));

        assertThat(res.getMatches()).hasSize(1);
        assertThat(res.getMatches().get(0).getKey()).isEqualTo("A");
        assertThat(res.getMismatches()).hasSize(1);
        assertThat(res.getMismatches().get(0).get("CLE")).isEqualTo("B");
        assertThat(res.getMismatches().get(0).get(CsvReconciliationService.COLONNE_DETAIL_ECART))
                .contains("500").contains("450");
        assertThat(res.getPartnerOnly()).extracting(l -> l.get("CLE")).containsExactly("B");
    }

    @Test
    void formatsDifferents_montantDebitCreditCiCo() {
        ReconciliationResponse res = service.reconcile(requete(
                List.of(ligne("A", "Montant", "-200"), ligne("B", "Montant", "300"), ligne("C", "Montant", "50")),
                List.of(
                        ligne("A", "Débit", "200", "Crédit", ""),
                        ligne("B", "MontantCI", "300", "MontantCO", "0"),
                        ligne("C", "debit", "", "credit", "60")),
                "1-1"));

        assertThat(res.getMatches()).extracting(ReconciliationResponse.Match::getKey).containsExactlyInAnyOrder("A", "B");
        assertThat(res.getMismatches()).extracting(l -> l.get("CLE")).containsExactly("C");
    }

    @Test
    void clesEnDouble_privilegieLaLignePartenaireConcordante() {
        ReconciliationResponse res = service.reconcile(requete(
                List.of(ligne("K", "Montant", "100"), ligne("K", "Montant", "200")),
                List.of(ligne("K", "Montant", "200"), ligne("K", "Montant", "100")),
                "1-1"));

        assertThat(res.getMatches()).hasSize(2);
        assertThat(res.getMismatches()).isEmpty();
        assertThat(res.getPartnerOnly()).isEmpty();
    }

    @Test
    void sansColonneMontant_comparaisonIgnoree() {
        ReconciliationResponse res = service.reconcile(requete(
                List.of(ligne("A", "Libelle", "x")),
                List.of(ligne("A", "Montant", "999")),
                "1-1"));

        assertThat(res.getMatches()).hasSize(1);
        assertThat(res.getMismatches()).isEmpty();
    }

    @Test
    void ratio12_montantEgalSommeOuUneLigne_sinonEcart() {
        ReconciliationResponse res = service.reconcile(requete(
                List.of(ligne("S", "Montant", "1000"), ligne("F", "Montant", "1000"), ligne("E", "Montant", "1000")),
                List.of(
                        ligne("S", "Montant", "600"), ligne("S", "Montant", "400"),
                        ligne("F", "Montant", "1000"), ligne("F", "Montant", "10"),
                        ligne("E", "Montant", "700"), ligne("E", "Montant", "200")),
                "1-2"));

        assertThat(res.getMatches()).extracting(ReconciliationResponse.Match::getKey).containsExactlyInAnyOrder("S", "F");
        assertThat(res.getMismatches()).extracting(l -> l.get("CLE")).containsExactly("E");
        assertThat(res.getPartnerOnly()).hasSize(2);
    }
}

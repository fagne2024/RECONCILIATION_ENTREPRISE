package com.reconciliation.service;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class ReconciliationEcartBoLinesServiceTest {

    private final ReconciliationEcartBoLinesService service = new ReconciliationEcartBoLinesService();

    private static Map<String, String> bo(String agence, String env, String montant) {
        return env == null
            ? Map.of("Agence", agence, "Service", "CASHIN", "Pays", "SN", "Date", "2026-12-25", "Montant", montant)
            : Map.of("Agence", agence, "Service", "CASHIN", "Pays", "SN", "Date", "2026-12-25", "Montant", montant, "ENV", env);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> lignes(List<Map<String, String>> boOnly) {
        return (List<Map<String, Object>>) service.buildSummaryLines(boOnly, List.of()).get("lines");
    }

    @Test
    void lesEnvironnementsDuFichierBoDonnentDesLignesDistinctes() {
        List<Map<String, Object>> lignes = lignes(List.of(
            bo("A1", "BET", "100"),
            bo("A1", "bet", "50"),
            bo("A1", "HT", "10")
        ));

        assertThat(lignes).hasSize(2);
        assertThat(lignes).anySatisfy(l -> {
            assertThat(l.get("env")).isEqualTo("BET");
            assertThat(l.get("montant")).isEqualTo(150d);
            assertThat(l.get("nombreTransactions")).isEqualTo(2);
        });
        assertThat(lignes).anySatisfy(l -> assertThat(l.get("env")).isEqualTo("HT"));
    }

    @Test
    void sansColonneEnvOuHorsListeLaLigneNePortePasDEnv() {
        List<Map<String, Object>> lignes = lignes(List.of(bo("A1", null, "100"), bo("A2", "XYZ", "5")));

        assertThat(lignes).hasSize(2).allSatisfy(l -> assertThat(l).doesNotContainKey("env"));
    }

    @Test
    void totalEstRameneAEnvVide() {
        assertThat(lignes(List.of(bo("A1", "T-E", "1"))).get(0).get("env")).isEqualTo("");
    }
}

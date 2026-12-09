package com.reconciliation.service;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TrxboOppartConfigTest {

    @Test
    @DisplayName("Type IMPACT réel des fichiers OPPART reconnu malgré les tirets")
    void impactTypeMatchesRealOppartValue() {
        assertTrue(TrxboOppartConfig.matchesOperationType("IMPACT_COMPTIMPACT-COMPTE-GENERAL", "IMPACT_COMPTE_GENERAL"));
        assertTrue(TrxboOppartConfig.matchesOperationType("frais transaction", "FRAIS_TRANSACTION"));
        assertFalse(TrxboOppartConfig.matchesOperationType("VERSEMENT_COMMISSION", "FRAIS_TRANSACTION"));
        assertFalse(TrxboOppartConfig.matchesOperationType(null, "FRAIS_TRANSACTION"));
        assertFalse(TrxboOppartConfig.matchesOperationType("FRAIS_TRANSACTION", " "));
    }

    @Test
    @DisplayName("Modèles BO associés : liste vide = tout modèle, sinon comparaison sur le nom")
    void boModelAssociation() {
        TrxboOppartConfig defaults = TrxboOppartConfig.defaults();
        assertTrue(defaults.acceptsBoModel("N'importe quel BO", "x"));

        Map<String, Object> raw = new HashMap<>();
        raw.put("boModels", Arrays.asList("TRXBO Cameroun", " TRXBO Gabon "));
        TrxboOppartConfig config = TrxboOppartConfig.fromMap(raw);
        assertTrue(config.acceptsBoModel("trxbo cameroun", "mod_1"));
        assertTrue(config.acceptsBoModel("TRXBO Gabon", null));
        assertFalse(config.acceptsBoModel("USSD BO", "mod_ussd"));
    }

    @Test
    @DisplayName("Colonnes du type d'opération configurables, défaut Type / Type Opération")
    void typeColumnsAreConfigurable() {
        Map<String, String> record = new LinkedHashMap<>();
        record.put("Type Operation", "FRAIS_TRANSACTION");
        record.put("Nature", "VERSEMENT_COMMISSION");

        assertEquals("FRAIS_TRANSACTION", TrxboOppartConfig.defaults().readOperationType(record));

        Map<String, Object> raw = new HashMap<>();
        raw.put("typeColumns", List.of("Nature"));
        assertEquals("VERSEMENT_COMMISSION", TrxboOppartConfig.fromMap(raw).readOperationType(record));

        raw.put("typeColumns", List.of("Absente"));
        assertNull(TrxboOppartConfig.fromMap(raw).readOperationType(record));
    }

    @Test
    @DisplayName("Aller-retour de la configuration (modèles BO, colonnes, compense)")
    void roundTrip() {
        Map<String, Object> operationTypes = new HashMap<>();
        operationTypes.put("compense", "COMPENSATION");
        Map<String, Object> raw = new HashMap<>();
        raw.put("operationTypes", operationTypes);
        raw.put("boModels", List.of("TRXBO CM"));
        raw.put("typeColumns", List.of("Type"));

        TrxboOppartConfig config = TrxboOppartConfig.fromMap(raw);
        assertEquals("COMPENSATION", config.getCompenseLabel());
        assertTrue(config.isCustomized());

        TrxboOppartConfig reloaded = TrxboOppartConfig.fromMap(config.toMap());
        assertEquals(List.of("TRXBO CM"), reloaded.getBoModelNames());
        assertEquals(List.of("Type"), reloaded.getTypeColumns());
        assertEquals("COMPENSATION", reloaded.getCompenseLabel());
        assertEquals("IMPACT_COMPTE_GENERAL", reloaded.getImpactType());
    }

    @Test
    void typeOperationLuAvecLEnTeteDuFichierModele() {
        // Fichier modèle INTOUCH/OPPART.csv : « Type opération » (o minuscule)
        java.util.Map<String, String> record = new java.util.HashMap<>();
        record.put("TOKEN GU", "1796762116092");
        record.put("Type opération", "IMPACT_COMPTE_GENERAL");
        assertEquals("IMPACT_COMPTE_GENERAL", TrxboOppartConfig.defaults().readOperationType(record));
    }
}

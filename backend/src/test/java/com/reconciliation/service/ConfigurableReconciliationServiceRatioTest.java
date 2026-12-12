package com.reconciliation.service;

import com.reconciliation.dto.ReconciliationRequest;
import com.reconciliation.entity.AutoProcessingModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import org.mockito.ArgumentMatchers;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ConfigurableReconciliationServiceRatioTest {

    private ConfigurableReconciliationService serviceWithRatio(String expectedRatio) {
        AutoProcessingService autoProcessingService = mock(AutoProcessingService.class);
        ColumnProcessingRuleService columnProcessingRuleService = mock(ColumnProcessingRuleService.class);
        CalculationRuleService calculationRuleService = mock(CalculationRuleService.class);

        AutoProcessingModel model = new AutoProcessingModel();
        model.setModelId("mod_oppart");
        model.setName("Modèle OPPART");
        model.setFileType(AutoProcessingModel.FileType.PARTNER);
        model.setFilePattern("*OPPART*.csv");
        model.setTemplateFile("OPPART.xls");

        Map<String, Object> parameters = new HashMap<>();
        parameters.put("expectedRatio", expectedRatio);
        parameters.put("tolerance", 0);
        Map<String, Object> reconciliationLogic = new HashMap<>();
        reconciliationLogic.put("type", "SPECIAL_RATIO");
        reconciliationLogic.put("parameters", parameters);
        model.setReconciliationLogic(reconciliationLogic);

        when(autoProcessingService.getAllModels()).thenReturn(new ArrayList<>(Collections.singletonList(model)));
        when(columnProcessingRuleService.getRulesByModelId(anyString())).thenReturn(new ArrayList<>());

        // Les règles de calcul pilotent la détection du modèle par nom de fichier.
        // Le mock reproduit le comportement par défaut du code (repli sur la liste
        // de mots-clés fournie par l'appelant) quand aucune règle n'est configurée.
        when(calculationRuleService.matchesAny(anyString(), anyString(), ArgumentMatchers.<List<String>>any()))
                .thenAnswer(invocation -> {
                    String text = invocation.getArgument(0);
                    List<String> keywords = invocation.getArgument(2);
                    if (text == null || keywords == null) {
                        return false;
                    }
                    String normalized = text.toUpperCase();
                    return keywords.stream()
                            .anyMatch(keyword -> keyword != null && normalized.contains(keyword.toUpperCase()));
                });

        return new ConfigurableReconciliationService(autoProcessingService, columnProcessingRuleService, calculationRuleService);
    }

    private ReconciliationRequest oppartRequest() {
        Map<String, String> partnerRecord = new LinkedHashMap<>();
        partnerRecord.put("numeroTransGU", "1767049337475");
        partnerRecord.put("Agence", "CELCM0001");
        partnerRecord.put("Type", "IMPACT_COMPTE_GENERAL");
        partnerRecord.put("Montant", "226000");

        Map<String, String> boRecord = new LinkedHashMap<>();
        boRecord.put("numeroTransGU", "1767049337475");
        boRecord.put("montant", "226000");

        ReconciliationRequest request = new ReconciliationRequest();
        List<Map<String, String>> partnerContent = new ArrayList<>();
        partnerContent.add(partnerRecord);
        request.setPartnerFileContent(partnerContent);
        List<Map<String, String>> boContent = new ArrayList<>();
        boContent.add(boRecord);
        request.setBoFileContent(boContent);
        return request;
    }

    @Test
    @DisplayName("Ratio configuré 1:3 sur un modèle OPPART détecté par colonnes")
    void configuredRatioIsReadFromModel() {
        assertEquals("1-3", serviceWithRatio("1:3").getConfiguredReconciliationType(oppartRequest()));
    }

    @Test
    @DisplayName("Mode manuel : aucun modèle (ni ratio, ni logique, ni règles de colonnes) même si les colonnes évoquent OPPART")
    void manualModeIgnoresModels() {
        // Cas TRXGUT / OPGUT : le fichier OP porte « Type » + « Montant » et était pris pour OPPART
        // (ratio 1:2) en manuel, d'où 0 correspondance et toutes les clés trouvées en écart.
        ConfigurableReconciliationService service = serviceWithRatio("1:2");
        ReconciliationRequest request = oppartRequest();
        request.setManualMode(true);

        assertNull(service.getConfiguredReconciliationType(request));
        assertNull(service.getPartnerModelId(request));
        assertFalse(service.isTrxboOppartLogic(request));
        assertEquals(ConfigurableReconciliationService.ReconciliationLogicType.STANDARD,
                service.determineReconciliationLogic(request));
    }

    @Test
    @DisplayName("Ratio configuré 1:2 sur un modèle STANDARD")
    void configuredRatioOnStandardModel() {
        assertEquals("1-2", serviceWithRatio("1:2").getConfiguredReconciliationType(oppartRequest()));
    }

    @Test
    @DisplayName("Ratio 1:1 : aucun ratio paramétrable à appliquer")
    void standardRatioIsNotParametric() {
        assertEquals("1-1", serviceWithRatio("1:1").getConfiguredReconciliationType(oppartRequest()));
    }

    @Test
    @DisplayName("Ratio non supporté (2:1) : ignoré avec avertissement")
    void unsupportedRatioIsIgnored() {
        assertNull(serviceWithRatio("2:1").getConfiguredReconciliationType(oppartRequest()));
    }

    /** Service dont le modèle partenaire est associé au seul modèle BO « TRXBO Cameroun ». */
    private ConfigurableReconciliationService serviceWithBoModels(String logicType, AutoProcessingModel boModel) {
        AutoProcessingService autoProcessingService = mock(AutoProcessingService.class);
        AutoProcessingModel partner = new AutoProcessingModel();
        partner.setModelId("mod_oppart");
        partner.setName("Modèle OPPART");
        partner.setFileType(AutoProcessingModel.FileType.PARTNER);

        Map<String, Object> trxboOppart = new HashMap<>();
        trxboOppart.put("boModels", List.of("TRXBO Cameroun"));
        Map<String, Object> parameters = new HashMap<>();
        parameters.put("expectedRatio", "1:2");
        parameters.put("trxboOppart", trxboOppart);
        Map<String, Object> reconciliationLogic = new HashMap<>();
        reconciliationLogic.put("type", logicType);
        reconciliationLogic.put("parameters", parameters);
        partner.setReconciliationLogic(reconciliationLogic);

        when(autoProcessingService.getModelById("mod_oppart")).thenReturn(partner);
        if (boModel != null) {
            when(autoProcessingService.getModelById(boModel.getModelId())).thenReturn(boModel);
        }
        when(autoProcessingService.getAllModels()).thenReturn(new ArrayList<>());
        return new ConfigurableReconciliationService(autoProcessingService,
                mock(ColumnProcessingRuleService.class), mock(CalculationRuleService.class));
    }

    private AutoProcessingModel boModel(String id, String name) {
        AutoProcessingModel model = new AutoProcessingModel();
        model.setModelId(id);
        model.setName(name);
        model.setFileType(AutoProcessingModel.FileType.BO);
        return model;
    }

    private ReconciliationRequest requestFor(String boModelId) {
        ReconciliationRequest request = oppartRequest();
        request.setPartnerModelId("mod_oppart");
        request.setBoModelId(boModelId);
        return request;
    }

    @Test
    @DisplayName("Modèle BO associé par son nom : logique TRXBO/OPPART appliquée")
    void associatedBoModelEnablesSpecialRatio() {
        AutoProcessingModel bo = boModel("mod_trxbo_cm", "TRXBO Cameroun");
        ConfigurableReconciliationService service = serviceWithBoModels("SPECIAL_RATIO", bo);
        ReconciliationRequest request = requestFor("mod_trxbo_cm");
        assertTrue(service.isTrxboOppartLogic(request));
        assertEquals(ConfigurableReconciliationService.ReconciliationLogicType.SPECIAL_RATIO,
                service.determineReconciliationLogic(request));
    }

    @Test
    @DisplayName("Modèle BO non associé : logique standard")
    void otherBoModelFallsBackToStandard() {
        AutoProcessingModel bo = boModel("mod_ussd", "USSD BO");
        ConfigurableReconciliationService service = serviceWithBoModels("SPECIAL_RATIO", bo);
        ReconciliationRequest request = requestFor("mod_ussd");
        assertFalse(service.isTrxboOppartLogic(request));
        assertEquals(ConfigurableReconciliationService.ReconciliationLogicType.STANDARD,
                service.determineReconciliationLogic(request));
    }

    @Test
    @DisplayName("Modèle STANDARD : jamais de logique TRXBO/OPPART, même avec « TRXBO » dans les données")
    void standardModelIsNeverForcedBySpecialContent() {
        AutoProcessingModel bo = boModel("mod_trxbo_cm", "TRXBO Cameroun");
        ConfigurableReconciliationService service = serviceWithBoModels("STANDARD", bo);
        ReconciliationRequest request = requestFor("mod_trxbo_cm");
        request.getBoFileContent().get(0).put("Source", "TRXBO");
        request.getPartnerFileContent().get(0).put("Source", "OPPART");
        assertFalse(service.isTrxboOppartLogic(request));
        assertEquals(ConfigurableReconciliationService.ReconciliationLogicType.STANDARD,
                service.determineReconciliationLogic(request));
    }

    @Test
    @DisplayName("Ratio configuré 1:3 : la logique paramétrique prime sur la détection TRXBO/OPPART")
    void configuredRatioDrivesLogicType() {
        ReconciliationRequest request = oppartRequest();
        assertEquals(
                ConfigurableReconciliationService.ReconciliationLogicType.SPECIAL_RATIO,
                serviceWithRatio("1:3").determineReconciliationLogic(request));
    }
}

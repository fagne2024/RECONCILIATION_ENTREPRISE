package com.reconciliation.dto;

import lombok.Data;
import java.util.List;
import java.util.Map;

@Data
public class ReconciliationRequest {
    private List<Map<String, String>> boFileContent;
    private List<Map<String, String>> partnerFileContent;
    private String boKeyColumn;
    private String partnerKeyColumn;
    private List<ColumnComparison> comparisonColumns;
    
    // Clés supplémentaires pour une réconciliation plus précise (optionnel)
    private List<AdditionalKey> additionalKeys;
    
    // ID du modèle de traitement à utiliser pour les règles de nettoyage
    private String modelId;

    /**
     * Modèle partenaire utilisé (modelId ou id), déclaré par le front : il porte la logique de
     * réconciliation (SPECIAL_RATIO TRXBO/OPPART, ratio, libellés). N'affecte pas les règles de
     * traitement des colonnes, qui gardent leur résolution historique ({@link #modelId} = modèle BO).
     */
    private String partnerModelId;

    /** Modèle BO utilisé (modelId ou id) : vérifié contre les modèles BO associés au modèle partenaire. */
    private String boModelId;

    /**
     * Réconciliation lancée en mode manuel : aucun modèle n'intervient (ni règles de traitement des
     * colonnes, ni logique / ratio / règles de correspondance du modèle partenaire, ni détection par
     * nom de fichier ou par colonnes). Seuls les choix de l'utilisateur (clés, colonnes de
     * comparaison, ratio) comptent. Les modèles restent réservés aux modes assisté et magique.
     */
    private boolean manualMode;

    /** Colonne date BO choisie par l'utilisateur : active le résultat par jour (optionnel). */
    private String boDateColumn;

    /** Colonne date partenaire choisie par l'utilisateur : active le résultat par jour (optionnel). */
    private String partnerDateColumn;
    
    // Filtres BO pour la réconciliation
    private List<BOColumnFilter> boColumnFilters;
    
    // Type de réconciliation (1-1, 1-2, 1-3, 1-4, 1-5)
    private String reconciliationType = "1-1";

    /** Identifiant de session pour le suivi de progression en temps réel (polling frontend). */
    private String progressSessionId;
    
    @Data
    public static class AdditionalKey {
        private String boColumn;
        private String partnerColumn;
    }
    
    @Data
    public static class BOColumnFilter {
        private String modelId;
        private String modelName;
        private String columnName;
        private List<String> selectedValues;
        private String appliedAt;
    }
} 
/**
 * Colonne de comparaison « virtuelle » : le backend compare les montants résolus des deux fichiers
 * (Montant, Débit/Crédit ou MontantCI/MontantCO), en valeur absolue avec une tolérance de 0,01.
 * Une clé trouvée avec un montant différent sort en écart (incohérence).
 */
export const COLONNE_COMPARAISON_MONTANT = '__MONTANT__';

export interface ReconciliationRequest {
    boFileContent: Record<string, string>[];
    partnerFileContent: Record<string, string>[];
    boKeyColumn: string;
    partnerKeyColumn: string;
    // Support pour plusieurs clés de réconciliation
    additionalKeys?: {
        boColumn: string;
        partnerColumn: string;
    }[];
    comparisonColumns: {
        boColumn: string;
        partnerColumn: string;
    }[];
    selectedService?: string;
    
    // ID du modèle de traitement à utiliser pour les règles de nettoyage
    modelId?: string;

    /** Modèle partenaire utilisé : porte la logique de réconciliation (SPECIAL_RATIO TRXBO/OPPART). */
    partnerModelId?: string;

    /** Modèle BO utilisé : la logique TRXBO/OPPART n'est appliquée qu'avec les modèles BO associés. */
    boModelId?: string;

    /** Mode manuel : le backend n'applique aucun modèle (réservés aux modes assisté et magique). */
    manualMode?: boolean;

    /** Colonnes date choisies en manuel : activent le résultat par jour (optionnel). */
    boDateColumn?: string;
    partnerDateColumn?: string;

    // Filtres BO pour la réconciliation
    boColumnFilters?: BOColumnFilter[];
    
    // Type de réconciliation (1-1, 1-2, 1-3, 1-4, 1-5)
    reconciliationType?: string;

    /** Identifiant de session pour le suivi de progression en temps réel. */
    progressSessionId?: string;
}

export interface BOColumnFilter {
    modelId: string;
    modelName: string;
    columnName: string;
    selectedValues: string[];
    appliedAt: string;
} 
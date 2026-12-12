export interface ReconciliationResponse {
    matches: Match[];
    boOnly: Record<string, string>[];
    partnerOnly: Record<string, string>[];
    mismatches: Record<string, string>[];
    totalBoRecords: number;
    totalPartnerRecords: number;
    totalMatches: number;
    totalMismatches: number;
    totalBoOnly: number;
    totalPartnerOnly: number;
    executionTimeMs?: number;
    processedRecords?: number;
    progressPercentage?: number;
    progressSessionId?: string;
    resultsPaginated?: boolean;
    /**
     * Décision déjà prise sur les écarts de montant (pop-up « garder en écart / ajouter aux
     * correspondances ») : évite de reposer la question quand le résultat est republié.
     */
    ecartsMontantTraites?: boolean;
    /**
     * Règles de régularisation configurées sur le modèle partenaire (cas → composants
     * source/signe). Permet de composer le montant à régulariser en certification de solde.
     */
    regularisationRules?: RegularisationRuleConfig[];
    /**
     * Commentaires configurés sur le modèle partenaire (clés: tsop, trxsf, rgfrais, …).
     * Permet d'identifier le type de chaque écart (ex. « TRX SANS FRAIS »).
     */
    configComments?: Record<string, string>;
    /**
     * Configuration trxboOppart complète du modèle partenaire (operationTypes, comments,
     * additionalOperationTypes, regularisationRules, aggregationTypes). Pilote toute la
     * logique des agrégats des écarts.
     */
    trxboOppartConfig?: TrxboOppartConfigResponse;
    /**
     * Résultat par jour (réconciliation manuelle sur plusieurs jours), présent quand une colonne
     * date BO / partenaire a été choisie. Calculé sur toutes les lignes, avant pagination.
     */
    dailySummary?: DailySummaryRow[];
    /**
     * Réconciliation sur plusieurs dates : colonnes date choisies par l'utilisateur (ajoutées
     * côté client). Le résumé par agence / service et le rapport sont alors séparés par jour.
     */
    boDateColumn?: string;
    partnerDateColumn?: string;
}

/** Une ligne du résultat par jour. `day` au format aaaa-mm-jj, null = « Sans date ». */
export interface DailySummaryRow {
    day: string | null;
    boRows: number;
    partnerRows: number;
    matches: number;
    /** Correspondances comptées au jour BO dont une ligne partenaire porte un autre jour. */
    shiftedMatches: number;
    /** BO sans correspondance + clés trouvées mais incohérentes (vue « Écarts BO »). */
    boGaps: number;
    partnerGaps: number;
}

export interface TrxboOppartAggregationTypeConfig {
    kind?: string;
    commentBo?: string;
    commentPartner?: string;
    boLabel?: string;
    partnerLabel?: string;
    boMode?: string;
    partnerMode?: string;
}

export interface TrxboOppartAdditionalTypeConfig {
    label?: string;
    commentBo?: string;
    commentPartner?: string;
}

export interface TrxboOppartConfigResponse {
    /** Noms des modèles BO associés au modèle partenaire (vide = tous). */
    boModels?: string[];
    /** Colonnes du fichier partenaire portant le type d'opération. */
    typeColumns?: string[];
    operationTypes?: Record<string, string>;
    comments?: Record<string, string>;
    additionalOperationTypes?: TrxboOppartAdditionalTypeConfig[];
    regularisationRules?: RegularisationRuleConfig[];
    aggregationTypes?: TrxboOppartAggregationTypeConfig[];
}

export interface RegularisationRuleConfig {
    case?: string;
    components?: RegularisationComponentConfig[];
}

export interface RegularisationComponentConfig {
    source?: string;
    type?: string;
    sign?: string;
    negativeTokens?: string[];
    defaultSign?: string;
    coefficient?: number;
}

export interface Match {
    key: string;
    boData: Record<string, string>;
    partnerData: Record<string, string>; // Pour compatibilité avec l'existant
    partnerDataList?: Record<string, string>[]; // Pour les correspondances multiples
    differences: Difference[];
    reconciliationType?: string; // Type de réconciliation utilisé
}

export interface Difference {
    boColumn: string;
    partnerColumn: string;
    boValue: string;
    partnerValue: string;
    different: boolean;
} 
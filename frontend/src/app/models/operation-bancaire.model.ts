export interface OperationBancaire {
    id?: number;
    pays: string;
    codePays?: string;
    mois?: string;
    dateOperation: string;
    agence: string;
    typeOperation: string;
    nomBeneficiaire?: string;
    compteADebiter?: string;
    montant: number;
    modePaiement?: string;
    reference?: string;
    idGlpi?: string;
    bo?: string;
    banqueCorrigee?: string;
    environnement?: string;
    statut: string;
    operationId?: number; // Lien avec l'opération d'origine
    reconStatus?: 'OK' | 'KO';
    impactApplique?: boolean; // Flag pour savoir si l'impact a déjà été appliqué
    traitement?: string;
    demandeur?: string;
    valideur?: string;
    commentaire?: string;
    lastActionUser?: string;
    lastActionAt?: string;
}

export interface OperationBancaireCreateRequest {
    pays: string;
    codePays?: string;
    mois?: string;
    dateOperation: string;
    agence: string;
    typeOperation: string;
    nomBeneficiaire?: string;
    compteADebiter?: string;
    montant: number;
    modePaiement?: string;
    reference?: string;
    idGlpi?: string;
    bo?: string;
    banqueCorrigee?: string;
    environnement?: string;
    statut: string;
    operationId?: number;
    traitement?: string;
    demandeur?: string;
    valideur?: string;
    commentaire?: string;
}

export interface OperationBancaireUpdateRequest {
    pays?: string;
    codePays?: string;
    mois?: string;
    dateOperation?: string;
    agence?: string;
    typeOperation?: string;
    nomBeneficiaire?: string;
    compteADebiter?: string;
    montant?: number;
    modePaiement?: string;
    reference?: string;
    idGlpi?: string;
    bo?: string;
    banqueCorrigee?: string;
    environnement?: string;
    statut?: string;
    operationId?: number;
    traitement?: string;
    demandeur?: string;
    valideur?: string;
    commentaire?: string;
}

export interface OperationBancaireFilter {
    pays?: string;
    codePays?: string;
    mois?: string;
    agence?: string;
    typeOperation?: string;
    statut?: string;
    dateDebut?: string;
    dateFin?: string;
    reference?: string;
}


/** Ligne d'historique des actions d'une opération bancaire. */
export interface OperationBancaireAudit {
    id: number;
    actionType: string;
    username?: string;
    statutSnapshot?: string;
    traitementSnapshot?: string;
    detail?: string;
    createdAt: string;
}

/** Actions par utilisateur et type d'action (classement « Top des utilisateurs » banque). */
export interface OperationBancaireAuditStat {
    username: string;
    actionType: string;
    count: number;
    /** Somme des montants (valeur absolue) des lignes comptées ; renseigné par /audit-ranking. */
    volume?: number;
    /** Heure (minutes depuis minuit) de la dernière action sur chaque ligne comptée ; renseigné par /audit-ranking. */
    minutes?: number[];
}

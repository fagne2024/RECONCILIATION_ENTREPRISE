export interface SuiviCompenseOp {
  id?: number;
  dateOperation?: string; // yyyy-MM-dd
  codeAgence?: string;
  banque?: string;
  compteBancaire?: string;
  montant?: number;
  modePaiement?: string;
  reference?: string;
  idTicket?: string;
  service?: string;
  reseau?: string;
  /** Pays (fichier, saisie, ou déduit du compte de l'agence / du compte bancaire). */
  pays?: string;
  sourceFilename?: string;
  uploadedAt?: string;
}

/** Type d'opération : détermine le suffixe de la référence générée (CP, AP ou CB). */
export type SuiviCompenseReferenceType = 'COMPENSE' | 'APPRO' | 'CROSS_BORDER';

/** Saisie manuelle : la référence est générée par le serveur. */
export interface SuiviCompenseOpCreateRequest {
  dateOperation: string; // yyyy-MM-dd
  codeAgence?: string;
  banque?: string;
  compteBancaire?: string;
  montant: number;
  modePaiement?: string;
  idTicket?: string;
  service?: string;
  reseau?: string;
  /** Vide : déduit du compte (code agence, puis compte bancaire). */
  pays?: string;
  typeReference: SuiviCompenseReferenceType;
}

/** Modification d'une ligne : référence modifiable (vide = inchangée). */
export interface SuiviCompenseOpUpdateRequest {
  dateOperation: string; // yyyy-MM-dd
  codeAgence?: string;
  banque?: string;
  compteBancaire?: string;
  montant: number;
  modePaiement?: string;
  reference?: string;
  idTicket?: string;
  service?: string;
  reseau?: string;
  pays?: string;
}

export interface SuiviCompenseOpUploadResponse {
  totalRead: number;
  saved: number;
  duplicatesIgnored?: number;
  error?: string;
}

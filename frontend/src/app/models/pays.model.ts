export interface Pays {
  id?: number;
  code: string;
  nom: string;
  /** Décalage GMT (heure normale), facultatif (Configuration › Pays). */
  utcOffset?: number | null;
}

export interface ProfilPays {
  id?: number;
  profil?: {
    id?: number;
    nom?: string;
  };
  pays?: Pays;
}


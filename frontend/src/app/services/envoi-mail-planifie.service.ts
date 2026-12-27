import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

/** Filtres du Rapport BO vs Partenaire envoyé automatiquement. */
export interface EnvoiMailParametres {
  pays: string | null;
  environnement: string | null;
  services: string[];
  clients: string[];
  /** Option « Noms des clients » (Configuration › Codes agences) : codes agence affichés avec leur nom. */
  nomsClients?: boolean | null;
}

export type EnvoiMailFrequence = 'QUOTIDIENNE' | 'HEBDOMADAIRE' | 'MENSUELLE';

export interface EnvoiMailRequest {
  libelle: string;
  typeEnvoi: string;
  actif: boolean;
  frequence: EnvoiMailFrequence;
  heureEnvoi: string;
  joursSemaine: number[];
  jourMois: number | null;
  periode: string;
  destinataires: string[];
  copie: string[];
  /** Groupes de diffusion en À / Cc (identifiants) ; membres lus au moment de l'envoi. */
  groupesDestinataires: number[];
  groupesCopie: number[];
  objet: string;
  message: string;
  parametres: EnvoiMailParametres;
}

export interface EnvoiMailPlanifie extends EnvoiMailRequest {
  id: number;
  prochainEnvoi: string | null;
  dernierEnvoiLe: string | null;
  dernierStatut: EnvoiMailStatut | null;
  dernierMessage: string | null;
  creePar: string | null;
  updatedAt: string | null;
  /** Rapport en attente de clôture de la réconciliation (statut « Validé & clôturé » attendu). */
  attenteDepuis: string | null;
  attenteJour: string | null;
  nbRelances: number;
  prochaineRelance: string | null;
}

/** EN_ATTENTE : rapport non envoyé tant que la réconciliation n'est pas validée et clôturée. */
export type EnvoiMailStatut = 'ENVOYE' | 'VIDE' | 'ERREUR' | 'EN_ATTENTE';

export interface EnvoiMailOptions {
  types: { code: string; libelle: string }[];
  frequences: EnvoiMailFrequence[];
  periodes: string[];
  pays: string[];
  services: string[];
  clients: string[];
  environnements: string[];
}

export interface EnvoiMailHistorique {
  id: number;
  envoiId: number | null;
  libelle: string | null;
  declencheur: 'AUTO' | 'MANUEL' | 'RELANCE';
  utilisateur: string | null;
  dateDebut: string | null;
  dateFin: string | null;
  executeLe: string;
  statut: EnvoiMailStatut;
  nbDestinataires: number;
  message: string | null;
}

export interface EnvoiMailResultat {
  statut: EnvoiMailStatut;
  message: string;
  destinataires: number;
  dateDebut: string | null;
  dateFin: string | null;
}

/** Partenaire du rapport BO vs Partenaire : nom, logo (data URL) et services rattachés. */
export interface PartenaireRapportRequest {
  nom: string;
  services: string[];
  logo: string | null;
}

export interface PartenaireRapport extends PartenaireRapportRequest {
  id: number;
}

/** Groupe de diffusion (ex. « Support », « Réconciliation ») : adresses des membres. */
export interface GroupeMailingRequest {
  nom: string;
  description: string | null;
  membres: string[];
}

export interface GroupeMailing extends GroupeMailingRequest {
  id: number;
}

/** Utilisateur de l'entreprise proposé comme membre d'un groupe. */
export interface UtilisateurMail {
  username: string;
  email: string;
}

/**
 * Configuration › Envois de mails automatiques ↔ `EnvoiMailPlanifieController`,
 * `PartenaireRapportController` (logos des partenaires du rapport) et
 * `GroupeMailingController` (groupes de diffusion).
 */
@Injectable({ providedIn: 'root' })
export class EnvoiMailPlanifieService {
  private readonly baseUrl = '/api/configuration/envois-mails';

  constructor(private http: HttpClient) {}

  lister(): Observable<EnvoiMailPlanifie[]> {
    return this.http.get<EnvoiMailPlanifie[]>(this.baseUrl);
  }

  options(): Observable<EnvoiMailOptions> {
    return this.http.get<EnvoiMailOptions>(`${this.baseUrl}/options`);
  }

  historique(): Observable<EnvoiMailHistorique[]> {
    return this.http.get<EnvoiMailHistorique[]>(`${this.baseUrl}/historique`);
  }

  creer(req: EnvoiMailRequest): Observable<EnvoiMailPlanifie> {
    return this.http.post<EnvoiMailPlanifie>(this.baseUrl, req);
  }

  modifier(id: number, req: EnvoiMailRequest): Observable<EnvoiMailPlanifie> {
    return this.http.put<EnvoiMailPlanifie>(`${this.baseUrl}/${id}`, req);
  }

  supprimer(id: number): Observable<unknown> {
    return this.http.delete(`${this.baseUrl}/${id}`);
  }

  executer(id: number): Observable<EnvoiMailResultat> {
    return this.http.post<EnvoiMailResultat>(`${this.baseUrl}/${id}/executer`, {});
  }

  listerPartenaires(): Observable<PartenaireRapport[]> {
    return this.http.get<PartenaireRapport[]>(`${this.baseUrl}/partenaires`);
  }

  creerPartenaire(req: PartenaireRapportRequest): Observable<PartenaireRapport> {
    return this.http.post<PartenaireRapport>(`${this.baseUrl}/partenaires`, req);
  }

  modifierPartenaire(id: number, req: PartenaireRapportRequest): Observable<PartenaireRapport> {
    return this.http.put<PartenaireRapport>(`${this.baseUrl}/partenaires/${id}`, req);
  }

  supprimerPartenaire(id: number): Observable<unknown> {
    return this.http.delete(`${this.baseUrl}/partenaires/${id}`);
  }

  listerGroupes(): Observable<GroupeMailing[]> {
    return this.http.get<GroupeMailing[]>(`${this.baseUrl}/groupes`);
  }

  utilisateursGroupes(): Observable<UtilisateurMail[]> {
    return this.http.get<UtilisateurMail[]>(`${this.baseUrl}/groupes/utilisateurs`);
  }

  creerGroupe(req: GroupeMailingRequest): Observable<GroupeMailing> {
    return this.http.post<GroupeMailing>(`${this.baseUrl}/groupes`, req);
  }

  modifierGroupe(id: number, req: GroupeMailingRequest): Observable<GroupeMailing> {
    return this.http.put<GroupeMailing>(`${this.baseUrl}/groupes/${id}`, req);
  }

  supprimerGroupe(id: number): Observable<unknown> {
    return this.http.delete(`${this.baseUrl}/groupes/${id}`);
  }
}

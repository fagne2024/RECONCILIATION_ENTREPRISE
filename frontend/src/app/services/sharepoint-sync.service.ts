import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, timer } from 'rxjs';
import { filter, map, retry, switchMap, take } from 'rxjs/operators';

/**
 * Tâche SharePoint exécutée en arrière-plan par le serveur (backend SharepointTaches) : les tests
 * et lancements manuels répondent tout de suite avec la tâche, dont on suit l'état jusqu'au bilan.
 */
export interface SharepointTache<T = unknown> {
  id: string;
  libelle: string;
  etat: 'EN_ATTENTE' | 'EN_COURS' | 'TERMINEE' | 'ERREUR';
  utilisateur: string | null;
  creeLe: string;
  debut: string | null;
  fin: string | null;
  /** Tâches à passer avant celle-ci (file d'attente). */
  devant: number;
  resultat: T | null;
  erreur: string | null;
  statutErreur: number;
}

/** Intervalle de consultation de l'état d'une tâche. */
const SUIVI_TACHE_MS = 3000;

/** Configuration > Synchronisation SharePoint (backend SharepointSyncController). */
export interface SharepointSyncConfig {
  enabled: boolean;
  heuresExecution: string;
  azureTenantId: string | null;
  clientId: string | null;
  clientSecretDefini: boolean;
  lastAutoRunAt: string | null;
  prochainLancement: string | null;
  schedulerActif: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SharepointSyncConfigRequest {
  enabled: boolean;
  heuresExecution: string;
  azureTenantId: string | null;
  clientId: string | null;
  /** Vide : secret inchangé. */
  clientSecret?: string | null;
  effacerSecret?: boolean;
}

export interface SharepointSyncSource {
  id: number;
  libelle: string;
  url: string;
  filePattern: string;
  sheetClient: string | null;
  sheetFournisseur: string | null;
  enabled: boolean;
  lastFileId: string | null;
  lastFileName: string | null;
  /** Index Excel 0-based de la dernière ligne chargée. */
  lastRowClient: number | null;
  lastRowFournisseur: number | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
}

export interface SharepointSyncSourceRequest {
  libelle: string;
  url: string;
  filePattern: string;
  sheetClient: string;
  sheetFournisseur: string;
  enabled: boolean;
}

export interface SharepointSheetReport {
  feuille: string;
  feuilleTrouvee: string | null;
  lignesExaminees: number;
  aCharger: number;
  chargees: number;
  doublons: number;
  horsMois: number;
  incompletes: number;
  curseurReinitialise: boolean;
  erreur: string | null;
}

export interface SharepointSourceReport {
  sourceId: number;
  libelle: string;
  status: string;
  fichier: string | null;
  fichierUrl: string | null;
  fichierModifie: string | null;
  mois: string | null;
  /** Jour antérieur traité (lancement manuel avec date), sinon null. */
  jour?: string | null;
  fichiersTrouves: number;
  feuilles: SharepointSheetReport[];
  message: string;
  test: boolean;
}

export interface SharepointSyncRun {
  id: number;
  sourceId: number | null;
  sourceLibelle: string | null;
  declencheur: string;
  utilisateur: string | null;
  startedAt: string;
  endedAt: string | null;
  fileName: string | null;
  status: string;
  lignesLues: number;
  lignesChargees: number;
  doublons: number;
  horsMois: number;
  message: string | null;
}

/**
 * Onglet de chargement (« OP GU1 » et ses copies) : dossier par pays → fichiers du jour traités par
 * le modèle → opérations bancaires (modèle bancaire) ou dossier surveillé (modèle de réconciliation).
 */
/** Groupe de l'écran : modèles banque (modèle appliqué) ou modèles transaction (fichiers à réconcilier). */
export type SharepointGroupe = 'BANQUE' | 'TRANSACTION';
/** Groupe transaction : fichiers BO (TRXGU1, USSDGU1…) ou fichiers partenaires. */
export type SharepointRoleFichiers = 'BO' | 'PARTENAIRE';

export interface SharepointOpGu1Config {
  id: number;
  libelle: string;
  groupe: SharepointGroupe;
  roleFichiers: SharepointRoleFichiers | null;
  /** Groupe banque : RELEVES = relevés bancaires ; null = opérations bancaires. */
  donnees: 'RELEVES' | null;
  /** Arborescence sous la racine (ex. PAYS/ENV/MOIS) ; null = détection automatique. */
  arborescence: string | null;
  enabled: boolean;
  heuresExecution: string;
  /** Intervalle des relances (pays manquants) en minutes ; null = pas de relance. */
  relanceMinutes: number | null;
  /** Heure de fin des relances (HH:mm) ; null = 18:00. */
  relanceFin: string | null;
  /** Jours antérieurs à J re-vérifiés à chaque exécution (0 = J seulement). */
  rattrapageJours: number;
  /** Mail après chargement aux profils destinataires couvrant le pays. */
  mailActif: boolean;
  /** Profils destinataires (vide = profils « réconciliation banque »). */
  mailProfils: number[];
  folderUrl: string | null;
  /** Dossier cherché dans le site du lien ; null = OPGU1. */
  folderName: string | null;
  filePattern: string | null;
  /** Modèle choisi ; null = modèle OPGU1 trouvé automatiquement. */
  modelId: string | null;
  modelName: string | null;
  modelBancaire: boolean;
  /** BANQUE (opérations bancaires), DOSSIER_SURVEILLE (fichiers partenaires), DRIVE_BO / DRIVE_PARTENAIRE (fichiers lus sur le drive par le Lanceur). */
  destination: 'BANQUE' | 'RELEVES' | 'DOSSIER_SURVEILLE' | 'DRIVE_BO' | 'DRIVE_PARTENAIRE';
  envValue: string | null;
  /** Connexion Microsoft de l'onglet Suivi OP renseignée. */
  connexionPrete: boolean;
  lastAutoRunAt: string | null;
  prochainLancement: string | null;
  /** Jour où tous les pays ont été chargés. */
  completLe: string | null;
  schedulerActif: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SharepointOpGu1ConfigRequest {
  libelle: string;
  groupe?: SharepointGroupe;
  roleFichiers?: SharepointRoleFichiers | null;
  donnees?: 'RELEVES' | null;
  arborescence?: string | null;
  enabled: boolean;
  heuresExecution: string;
  relanceMinutes: number | null;
  relanceFin: string | null;
  /** Jours antérieurs à J re-vérifiés à chaque exécution (0 = J seulement). */
  rattrapageJours: number;
  /** Mail après chargement aux profils destinataires couvrant le pays. */
  mailActif: boolean;
  /** Profils destinataires (vide = profils « réconciliation banque »). */
  mailProfils: number[];
  folderUrl: string | null;
  folderName: string | null;
  filePattern: string | null;
  modelId: string | null;
  envValue: string | null;
}

/** Profil proposé comme destinataire du mail après chargement. */
export interface SharepointOpGu1ProfilOption {
  id: number;
  nom: string;
  /** Codes pays du profil (GNL = tous les pays). */
  pays: string[];
  /** Utilisateurs actifs avec e-mail. */
  destinataires: number;
  /** Profil « réconciliation banque » utilisé quand aucun profil n'est choisi. */
  parDefaut: boolean;
}

export interface SharepointOpGu1ModelOption {
  modelId: string;
  name: string;
  bankModel: boolean;
  parDefaut: boolean;
}

/** Jour chargé d'un pays (ou d'une unité) pour un onglet : empêche de le retraiter. */
export interface SharepointOpGu1Chargement {
  id: number;
  jour: string;
  pays: string;
  fichiers: string | null;
  lignes: number;
  chargeLe: string;
}

export interface SharepointOpGu1FileReport {
  fichier: string;
  fichierUrl: string | null;
  lignesLues: number;
  /** Lignes gardées par le modèle (filtres). */
  lignesRetenues: number;
  chargees: number;
  doublons: number;
  /** Lignes refusées par l'import (pays, montant, date…). */
  rejetees: number;
  erreurs: string[];
  erreur: string | null;
  /** Nom du CSV déposé dans le dossier surveillé (modèle de réconciliation, groupe transaction). */
  depose: string | null;
  /** Groupe transaction : modèle du Lanceur qui reconnaît le nom déposé (null = aucun). */
  modele: string | null;
}

export interface SharepointOpGu1CountryReport {
  dossier: string;
  pays: string;
  /** Date traitée (yyyy-MM-dd) : J ou une date antérieure rattrapée. */
  jour: string;
  /** OK, ERREUR, AUCUN_FICHIER ou DEJA_CHARGE. */
  status: string;
  fichiers: SharepointOpGu1FileReport[];
  message: string | null;
  /** Dates antérieures (rattrapage) toujours sans fichier pour ce pays. */
  joursManquants: string[];
}

export interface SharepointOpGu1RunReport {
  configId: number;
  libelle: string;
  status: string;
  dossier: string | null;
  jour: string;
  modele: string | null;
  destination: string | null;
  pays: SharepointOpGu1CountryReport[];
  message: string;
  test: boolean;
  /** Bilan des mails envoyés (un par pays). */
  notifications: string[];
}

@Injectable({ providedIn: 'root' })
export class SharepointSyncService {
  private readonly apiUrl = '/api/configuration/sharepoint-sync';

  constructor(private http: HttpClient) {}

  getConfig(): Observable<SharepointSyncConfig> {
    return this.http.get<SharepointSyncConfig>(this.apiUrl);
  }

  saveConfig(req: SharepointSyncConfigRequest): Observable<SharepointSyncConfig> {
    return this.http.put<SharepointSyncConfig>(this.apiUrl, req);
  }

  testConnexion(): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.apiUrl}/test-connexion`, {});
  }

  listSources(): Observable<SharepointSyncSource[]> {
    return this.http.get<SharepointSyncSource[]>(`${this.apiUrl}/sources`);
  }

  createSource(req: SharepointSyncSourceRequest): Observable<SharepointSyncSource> {
    return this.http.post<SharepointSyncSource>(`${this.apiUrl}/sources`, req);
  }

  updateSource(id: number, req: SharepointSyncSourceRequest): Observable<SharepointSyncSource> {
    return this.http.put<SharepointSyncSource>(`${this.apiUrl}/sources/${id}`, req);
  }

  deleteSource(id: number): Observable<unknown> {
    return this.http.delete(`${this.apiUrl}/sources/${id}`);
  }

  resetCursor(id: number): Observable<SharepointSyncSource> {
    return this.http.post<SharepointSyncSource>(`${this.apiUrl}/sources/${id}/reset-curseur`, {});
  }

  /** {@code date} (aaaa-mm-jj) = jour antérieur traité (classeur du mois, lignes de ce jour) ; sinon curseur normal. */
  testSource(id: number, date?: string | null): Observable<SharepointSourceReport> {
    const params = date ? { date } : undefined;
    return this.suivre<SharepointSourceReport>(
      this.http.post<SharepointTache>(`${this.apiUrl}/sources/${id}/tester`, {}, { params }));
  }

  runSource(id: number, date?: string | null): Observable<SharepointSourceReport[]> {
    const params = date ? { date } : undefined;
    return this.suivre<SharepointSourceReport[]>(
      this.http.post<SharepointTache>(`${this.apiUrl}/sources/${id}/executer`, {}, { params }));
  }

  runAll(date?: string | null): Observable<SharepointSourceReport[]> {
    const params = date ? { date } : undefined;
    return this.suivre<SharepointSourceReport[]>(
      this.http.post<SharepointTache>(`${this.apiUrl}/executer`, {}, { params }));
  }

  /** Tâches SharePoint récentes de l'entreprise (sans leur bilan). */
  tasks(): Observable<SharepointTache[]> {
    return this.http.get<SharepointTache[]>(`${this.apiUrl}/taches`);
  }

  task<T>(id: string): Observable<SharepointTache<T>> {
    return this.http.get<SharepointTache<T>>(`${this.apiUrl}/taches/${encodeURIComponent(id)}`);
  }

  /**
   * Suit une tâche lancée jusqu'à sa fin et rend son bilan ; un échec est rendu comme une erreur HTTP
   * ({@code error.error} = message), comme avant le passage en arrière-plan. Quitter l'écran arrête
   * le suivi, pas la tâche (son bilan arrive dans l'historique).
   */
  private suivre<T>(lancement: Observable<SharepointTache>): Observable<T> {
    return lancement.pipe(
      switchMap(tache => timer(0, SUIVI_TACHE_MS).pipe(
        switchMap(() => this.task<T>(tache.id).pipe(retry({ count: 3, delay: SUIVI_TACHE_MS }))),
        filter(t => t.etat === 'TERMINEE' || t.etat === 'ERREUR'),
        take(1))),
      map(t => {
        if (t.etat === 'ERREUR') {
          throw new HttpErrorResponse({ status: t.statutErreur || 500, error: { error: t.erreur } });
        }
        return t.resultat as T;
      }));
  }

  history(): Observable<SharepointSyncRun[]> {
    return this.http.get<SharepointSyncRun[]>(`${this.apiUrl}/historique`);
  }

  // ------------------------------------------------------------ Onglets de chargement (OP GU1 et copies)

  opGu1Configs(): Observable<SharepointOpGu1Config[]> {
    return this.http.get<SharepointOpGu1Config[]>(`${this.apiUrl}/opgu1`);
  }

  createOpGu1(req: SharepointOpGu1ConfigRequest): Observable<SharepointOpGu1Config> {
    return this.http.post<SharepointOpGu1Config>(`${this.apiUrl}/opgu1`, req);
  }

  updateOpGu1(id: number, req: SharepointOpGu1ConfigRequest): Observable<SharepointOpGu1Config> {
    return this.http.put<SharepointOpGu1Config>(`${this.apiUrl}/opgu1/${id}`, req);
  }

  /** Crée les onglets par défaut du groupe transaction (TRXGU1, USSDGU1, PARTENAIRE) absents. */
  createTransactionDefaults(): Observable<SharepointOpGu1Config[]> {
    return this.http.post<SharepointOpGu1Config[]>(`${this.apiUrl}/opgu1/transaction-defauts`, {});
  }

  duplicateOpGu1(id: number): Observable<SharepointOpGu1Config> {
    return this.http.post<SharepointOpGu1Config>(`${this.apiUrl}/opgu1/${id}/dupliquer`, {});
  }

  deleteOpGu1(id: number): Observable<unknown> {
    return this.http.delete(`${this.apiUrl}/opgu1/${id}`);
  }

  opGu1Profils(): Observable<SharepointOpGu1ProfilOption[]> {
    return this.http.get<SharepointOpGu1ProfilOption[]>(`${this.apiUrl}/opgu1/profils`);
  }

  opGu1Models(): Observable<SharepointOpGu1ModelOption[]> {
    return this.http.get<SharepointOpGu1ModelOption[]>(`${this.apiUrl}/opgu1/modeles`);
  }

  /** Test à blanc ; {@code date} (aaaa-mm-jj) = jour traité, aujourd'hui par défaut. */
  testOpGu1(id: number, date?: string | null): Observable<SharepointOpGu1RunReport> {
    const params = date ? { date } : undefined;
    return this.suivre<SharepointOpGu1RunReport>(
      this.http.post<SharepointTache>(`${this.apiUrl}/opgu1/${id}/tester`, {}, { params }));
  }

  /** Lancement manuel ; {@code date} (aaaa-mm-jj) = jour traité, aujourd'hui par défaut. */
  runOpGu1(id: number, date?: string | null): Observable<SharepointOpGu1RunReport> {
    const params = date ? { date } : undefined;
    return this.suivre<SharepointOpGu1RunReport>(
      this.http.post<SharepointTache>(`${this.apiUrl}/opgu1/${id}/executer`, {}, { params }));
  }

  opGu1History(id: number): Observable<SharepointSyncRun[]> {
    return this.http.get<SharepointSyncRun[]>(`${this.apiUrl}/opgu1/${id}/historique`);
  }

  /** Jours déjà chargés de l'onglet (marqueurs « déjà chargé »). */
  opGu1Chargements(id: number): Observable<SharepointOpGu1Chargement[]> {
    return this.http.get<SharepointOpGu1Chargement[]>(`${this.apiUrl}/opgu1/${id}/chargements`);
  }

  /** Supprime des marqueurs : ces jours seront retraités au prochain lancement. */
  deleteOpGu1Chargements(id: number, ids: number[]): Observable<{ deleted: number }> {
    return this.http.delete<{ deleted: number }>(`${this.apiUrl}/opgu1/${id}/chargements`,
      { params: { ids: ids.join(',') } });
  }
}

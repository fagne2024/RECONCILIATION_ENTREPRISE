import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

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

/** Onglet OP GU1 : dossier par pays → traitement par le modèle → opérations bancaires. */
export interface SharepointOpGu1Config {
  enabled: boolean;
  heuresExecution: string;
  folderUrl: string | null;
  /** Dossier cherché dans le site du lien ; null = OPGU1. */
  folderName: string | null;
  filePattern: string | null;
  /** Modèle choisi ; null = modèle OPGU1 trouvé automatiquement. */
  modelId: string | null;
  modelName: string | null;
  envValue: string | null;
  /** Connexion Microsoft de l'onglet Suivi OP renseignée. */
  connexionPrete: boolean;
  lastAutoRunAt: string | null;
  prochainLancement: string | null;
  schedulerActif: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SharepointOpGu1ConfigRequest {
  enabled: boolean;
  heuresExecution: string;
  folderUrl: string | null;
  folderName: string | null;
  filePattern: string | null;
  modelId: string | null;
  envValue: string | null;
}

export interface SharepointOpGu1ModelOption {
  modelId: string;
  name: string;
  bankModel: boolean;
  parDefaut: boolean;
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
}

export interface SharepointOpGu1CountryReport {
  dossier: string;
  pays: string;
  /** OK, ERREUR ou AUCUN_FICHIER. */
  status: string;
  fichiers: SharepointOpGu1FileReport[];
  message: string | null;
}

export interface SharepointOpGu1RunReport {
  status: string;
  dossier: string | null;
  jour: string;
  modele: string | null;
  pays: SharepointOpGu1CountryReport[];
  message: string;
  test: boolean;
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

  testSource(id: number): Observable<SharepointSourceReport> {
    return this.http.post<SharepointSourceReport>(`${this.apiUrl}/sources/${id}/tester`, {});
  }

  runSource(id: number): Observable<SharepointSourceReport[]> {
    return this.http.post<SharepointSourceReport[]>(`${this.apiUrl}/sources/${id}/executer`, {});
  }

  runAll(): Observable<SharepointSourceReport[]> {
    return this.http.post<SharepointSourceReport[]>(`${this.apiUrl}/executer`, {});
  }

  history(): Observable<SharepointSyncRun[]> {
    return this.http.get<SharepointSyncRun[]>(`${this.apiUrl}/historique`);
  }

  // ------------------------------------------------------------ Onglet OP GU1

  getOpGu1Config(): Observable<SharepointOpGu1Config> {
    return this.http.get<SharepointOpGu1Config>(`${this.apiUrl}/opgu1`);
  }

  saveOpGu1Config(req: SharepointOpGu1ConfigRequest): Observable<SharepointOpGu1Config> {
    return this.http.put<SharepointOpGu1Config>(`${this.apiUrl}/opgu1`, req);
  }

  opGu1Models(): Observable<SharepointOpGu1ModelOption[]> {
    return this.http.get<SharepointOpGu1ModelOption[]>(`${this.apiUrl}/opgu1/modeles`);
  }

  testOpGu1(): Observable<SharepointOpGu1RunReport> {
    return this.http.post<SharepointOpGu1RunReport>(`${this.apiUrl}/opgu1/tester`, {});
  }

  runOpGu1(): Observable<SharepointOpGu1RunReport> {
    return this.http.post<SharepointOpGu1RunReport>(`${this.apiUrl}/opgu1/executer`, {});
  }

  opGu1History(): Observable<SharepointSyncRun[]> {
    return this.http.get<SharepointSyncRun[]>(`${this.apiUrl}/opgu1/historique`);
  }
}

import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, map } from 'rxjs';

/** Configuration > BigQuery (backend BigQueryConfigController). */
export interface BigQueryConfig {
  enabled: boolean;
  heuresExecution: string;
  projectId: string | null;
  location: string | null;
  serviceAccountEmail: string | null;
  cleDefinie: boolean;
  partnerSubfolder: string;
  maxRows: number;
  dossierPartenaires: string | null;
  /** Dossier des fichiers finaux (dossier surveillé › bigquery). */
  dossierFichiers: string | null;
  lastAutoRunAt: string | null;
  prochainLancement: string | null;
  schedulerActif: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface BigQueryConfigRequest {
  enabled: boolean;
  heuresExecution: string;
  projectId: string | null;
  location: string | null;
  /** Vide : clé inchangée. */
  serviceAccountJson?: string | null;
  effacerCle?: boolean;
  partnerSubfolder: string;
  maxRows: number;
}

/** Destination « drive » d'une requête : onglet « Modèles transaction » et dossiers de rangement. */
export interface BigQueryDriveFields {
  /** Onglet de la synchronisation SharePoint (null : pas de dépôt sur le drive). */
  driveOngletId: number | null;
  drivePays: string | null;
  driveEnv: string | null;
  /** Service (onglet partenaire uniquement). */
  driveService: string | null;
  /** Dépôt automatique après chaque extraction réussie. */
  driveAuto: boolean;
}

export interface BigQueryQuery extends BigQueryDriveFields {
  id: number;
  libelle: string;
  sqlText: string;
  boFilePrefix: string;
  enabled: boolean;
  /** Modèle appliqué au résultat avant la réconciliation (null : fichier brut). */
  modelId: string | null;
}

export interface BigQueryQueryRequest extends BigQueryDriveFields {
  libelle: string;
  sqlText: string;
  boFilePrefix: string;
  enabled: boolean;
  modelId: string | null;
}

/** Modèle (Configuration › Modèles) applicable au résultat d'une requête. */
export interface BigQueryModele {
  id: string;
  nom: string;
  fileType: string | null;
  filePattern: string | null;
}

/** Onglet « Modèles transaction » (TRXGU1, USSDGU1, PARTENAIRE…) où ranger un fichier. */
export interface BigQueryDriveDestination {
  id: number;
  libelle: string;
  roleFichiers: 'BO' | 'PARTENAIRE';
  dossier: string;
  lienRenseigne: boolean;
  niveaux: string[];
}

/** Résultat du dépôt d'une extraction sur le drive. */
export interface BigQueryDriveState {
  driveStatus: 'OK' | 'ERREUR' | null;
  driveChemin: string | null;
  driveUrl: string | null;
  driveMessage: string | null;
}

export interface BigQueryDryRun {
  colonnes: string[];
  octetsLus: number;
  fichierBo: string;
}

export interface BigQueryExtract extends BigQueryDriveState {
  id: number;
  queryId: number | null;
  queryLibelle: string | null;
  dateParam: string | null;
  declencheur: string;
  utilisateur: string | null;
  startedAt: string;
  endedAt: string | null;
  status: string;
  rowCount: number;
  fileName: string | null;
  fileBytes: number | null;
  message: string | null;
  driveAt?: string | null;
  modelId?: string | null;
  modeleNom?: string | null;
  /** Lignes renvoyées par BigQuery (rowCount : lignes du fichier final, après le modèle). */
  lignesExtraites?: number | null;
  traitementMessage?: string | null;
}

/** Extraction prête pour le Lanceur. */
export interface BigQueryReadyExtract extends BigQueryDriveState {
  extractId: number;
  queryId: number;
  libelle: string;
  fileName: string;
  dateParam: string;
  rowCount: number;
  fileBytes: number | null;
  preparedAt: string;
  declencheur: string;
  /** La requête a une destination drive. */
  driveConfigure: boolean;
  /** J, J-1, J-2 (date des opérations par rapport à aujourd'hui). */
  jour: string;
  /** Fichier J-1 : la journée complète à réconcilier. */
  aReconcilier: boolean;
  /** Modèle appliqué au fichier (null : fichier brut). */
  modeleNom: string | null;
  lignesExtraites: number | null;
  traitementMessage: string | null;
}

export interface BigQueryLauncherQuery {
  id: number;
  libelle: string;
  boFilePrefix: string;
  /** La requête a une destination drive. */
  drive: boolean;
}

export interface BigQueryPartnerFile {
  fileName: string;
  size: number;
  lastModified: string;
}

@Injectable({ providedIn: 'root' })
export class BigQueryService {
  private readonly configUrl = '/api/configuration/bigquery';
  private readonly launcherUrl = '/api/reconciliation-launcher/bigquery';

  constructor(private http: HttpClient) {}

  // ----------------------------------------------------------------- Configuration (admin)

  getConfig(): Observable<BigQueryConfig> {
    return this.http.get<BigQueryConfig>(this.configUrl);
  }

  saveConfig(req: BigQueryConfigRequest): Observable<BigQueryConfig> {
    return this.http.put<BigQueryConfig>(this.configUrl, req);
  }

  testConnexion(): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.configUrl}/test-connexion`, {});
  }

  listQueries(): Observable<BigQueryQuery[]> {
    return this.http.get<BigQueryQuery[]>(`${this.configUrl}/requetes`);
  }

  createQuery(req: BigQueryQueryRequest): Observable<BigQueryQuery> {
    return this.http.post<BigQueryQuery>(`${this.configUrl}/requetes`, req);
  }

  updateQuery(id: number, req: BigQueryQueryRequest): Observable<BigQueryQuery> {
    return this.http.put<BigQueryQuery>(`${this.configUrl}/requetes/${id}`, req);
  }

  deleteQuery(id: number): Observable<unknown> {
    return this.http.delete(`${this.configUrl}/requetes/${id}`);
  }

  dryRun(id: number, date: string | null): Observable<BigQueryDryRun> {
    const params = date ? new HttpParams().set('date', date) : undefined;
    return this.http.post<BigQueryDryRun>(`${this.configUrl}/requetes/${id}/verifier`, {}, { params });
  }

  history(): Observable<BigQueryExtract[]> {
    return this.http.get<BigQueryExtract[]>(`${this.configUrl}/historique`);
  }

  /** Modèles applicables au résultat d'une requête (BO d'abord). */
  modeles(): Observable<BigQueryModele[]> {
    return this.http.get<BigQueryModele[]>(`${this.configUrl}/modeles`);
  }

  /** Onglets « Modèles transaction » de la synchronisation SharePoint (destinations drive). */
  driveDestinations(): Observable<BigQueryDriveDestination[]> {
    return this.http.get<BigQueryDriveDestination[]>(`${this.configUrl}/drive-destinations`);
  }

  /** Extraction à l'instant T depuis la configuration (dépôt drive automatique si prévu). */
  configExtractNow(queryId: number, date: string | null): Observable<BigQueryExtract> {
    const params = date ? new HttpParams().set('date', date) : undefined;
    return this.http.post<BigQueryExtract>(`${this.configUrl}/requetes/${queryId}/extraire`, {}, { params });
  }

  /** Données d'une extraction (CSV « ; ») depuis la configuration. */
  configExtractFile(extractId: number): Observable<Blob> {
    return this.http.get(`${this.configUrl}/extractions/${extractId}/fichier`, { responseType: 'blob' });
  }

  /** Dépose (ou redépose) une extraction sur le drive, depuis la configuration. */
  configDepositExtract(extractId: number): Observable<BigQueryExtract> {
    return this.http.post<BigQueryExtract>(`${this.configUrl}/extractions/${extractId}/drive`, {});
  }

  // ----------------------------------------------------------------- Lanceur

  launcherQueries(): Observable<BigQueryLauncherQuery[]> {
    return this.http.get<BigQueryLauncherQuery[]>(`${this.launcherUrl}/requetes`);
  }

  readyExtracts(): Observable<BigQueryReadyExtract[]> {
    return this.http.get<BigQueryReadyExtract[]>(`${this.launcherUrl}/extractions`);
  }

  extractNow(queryId: number, date: string | null): Observable<BigQueryExtract> {
    const params = date ? new HttpParams().set('date', date) : undefined;
    return this.http.post<BigQueryExtract>(`${this.launcherUrl}/requetes/${queryId}/extraire`, {}, { params });
  }

  /** Fichier CSV d'une extraction, prêt à être utilisé comme fichier BO. */
  extractFile(extractId: number, fileName: string): Observable<File> {
    return this.http.get(`${this.launcherUrl}/extractions/${extractId}/fichier`, { responseType: 'blob' })
      .pipe(map(blob => new File([blob], fileName, { type: 'text/csv' })));
  }

  /** Dépose une extraction sur le drive (destination de sa requête), depuis le Lanceur. */
  depositExtract(extractId: number): Observable<BigQueryExtract> {
    return this.http.post<BigQueryExtract>(`${this.launcherUrl}/extractions/${extractId}/drive`, {});
  }

  partnerFiles(): Observable<BigQueryPartnerFile[]> {
    return this.http.get<BigQueryPartnerFile[]>(`${this.launcherUrl}/partenaires`);
  }

  /** Des onglets « Modèles transaction » (TRXGU1, USSDGU1, PARTENAIRE) ont un lien : source « Drive ». */
  driveActif(): Observable<{ actif: boolean }> {
    return this.http.get<{ actif: boolean }>(`/api/reconciliation-launcher/drive/actif`);
  }

  /** Fichiers BO et partenaires du drive pour une date (et un pays), lus directement sur SharePoint. */
  driveListing(date: string, pays?: string | null): Observable<DriveListing> {
    let params = new HttpParams().set('date', date);
    if (pays) params = params.set('pays', pays);
    return this.http.get<DriveListing>(`/api/reconciliation-launcher/drive/fichiers`, { params });
  }

  /** Contenu CSV d'un fichier du drive (dossier daté compilé), sous le nom reconnu par son modèle. */
  driveFile(f: DriveFile): Observable<File> {
    return this.http.get(`/api/reconciliation-launcher/drive/fichiers/${encodeURIComponent(f.jeton)}`, { responseType: 'blob' })
      .pipe(map(blob => new File([blob], f.nomLanceur, { type: 'text/csv' })));
  }

  /** Fichier partenaire (les classeurs Excel sont convertis en CSV par le serveur). */
  partnerFile(fileName: string): Observable<File> {
    const params = new HttpParams().set('nom', fileName);
    const csvName = fileName.replace(/\.xlsx?$/i, '.csv');
    return this.http.get(`${this.launcherUrl}/partenaires/fichier`, { params, responseType: 'blob' })
      .pipe(map(blob => new File([blob], csvName, { type: 'text/csv' })));
  }
}

/** Fichier du drive proposé au Lanceur (onglets « Modèles transaction »). */
export interface DriveFile {
  jeton: string;
  ongletId: number;
  onglet: string;
  role: 'BO' | 'PARTENAIRE';
  pays: string;
  service: string | null;
  env: string | null;
  jour: string;
  fichier: string;
  dossier: boolean;
  nomLanceur: string;
  modele: string | null;
  webUrl: string | null;
}

export interface DriveListing {
  jour: string;
  pays: string | null;
  bo: DriveFile[];
  partenaires: DriveFile[];
  erreurs: string[];
}

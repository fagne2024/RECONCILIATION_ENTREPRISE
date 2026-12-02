import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

/** Onglet « Modèles transaction » où un fichier traité peut être rangé (backend TraitementDriveController). */
export interface DriveDestination {
  id: number;
  libelle: string;
  /** BO (TRXGU1, USSDGU1…) ou PARTENAIRE. */
  roleFichiers: 'BO' | 'PARTENAIRE';
  /** Dossier racine sur le drive (ex. TRXGU1, PARTENAIRE). */
  dossier: string;
  lienRenseigne: boolean;
}

export interface DriveSaveResult {
  chemin: string;
  fichier: string;
  webUrl: string | null;
}

export interface DriveSaveRequest {
  destination: number;
  pays: string;
  service?: string | null;
  env?: string | null;
  /** aaaa-mm-jj */
  date: string;
  file: Blob;
  fileName: string;
}

/** Traitement › « Enregistrer sur le drive » : rangement du fichier final dans l'arborescence SharePoint. */
@Injectable({ providedIn: 'root' })
export class DriveSaveService {
  private readonly url = '/api/traitement/drive';

  constructor(private http: HttpClient) {}

  destinations(): Observable<DriveDestination[]> {
    return this.http.get<DriveDestination[]>(`${this.url}/destinations`);
  }

  save(req: DriveSaveRequest): Observable<DriveSaveResult> {
    const form = new FormData();
    form.append('destination', String(req.destination));
    form.append('pays', req.pays);
    if (req.service) form.append('service', req.service);
    if (req.env) form.append('env', req.env);
    form.append('date', req.date);
    form.append('file', req.file, req.fileName);
    return this.http.post<DriveSaveResult>(`${this.url}/enregistrer`, form);
  }
}

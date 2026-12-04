import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, firstValueFrom } from 'rxjs';

/** Onglet « Modèles transaction » où un fichier traité peut être rangé (backend TraitementDriveController). */
export interface DriveDestination {
  id: number;
  libelle: string;
  /** BO (TRXGU1, USSDGU1…) ou PARTENAIRE. */
  roleFichiers: 'BO' | 'PARTENAIRE';
  /** Dossier racine sur le drive (ex. TRXGU1, PARTENAIRE). */
  dossier: string;
  lienRenseigne: boolean;
  /** Dossiers de l'onglet dans l'ordre, mois compris : PAYS, SERVICE, ENV, MOIS ou DOSSIER:<nom fixe>. */
  niveaux?: string[];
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

/**
 * Enregistrement en cours ou terminé. Il vit dans le service (et non dans le pop-up) : le pop-up
 * peut être masqué ou la page quittée pendant l'envoi, la notification globale prend le relais.
 */
export interface DriveSaveTask {
  id: number;
  fileName: string;
  status: 'running' | 'done' | 'error';
  result: DriveSaveResult | null;
  error: string | null;
  /** Pop-up masqué : la notification globale (app-drive-save-tray) affiche l'avancement et l'issue. */
  background: boolean;
}

/** Traitement › « Enregistrer sur le drive » : rangement du fichier final dans l'arborescence SharePoint. */
@Injectable({ providedIn: 'root' })
export class DriveSaveService {
  private readonly url = '/api/traitement/drive';
  private seq = 0;
  private readonly tasksSubject = new BehaviorSubject<DriveSaveTask[]>([]);
  readonly tasks$ = this.tasksSubject.asObservable();

  constructor(private http: HttpClient) {}

  /**
   * Lance l'enregistrement indépendamment du pop-up : le contenu (export serveur éventuel) puis l'envoi.
   * La tâche reste listée tant qu'elle n'est pas écartée par {@link dismiss}.
   */
  start(req: Omit<DriveSaveRequest, 'file'>, file: () => Promise<Blob> | Blob, defaultError: string): DriveSaveTask {
    const task: DriveSaveTask = {
      id: ++this.seq, fileName: req.fileName, status: 'running', result: null, error: null, background: false
    };
    this.tasksSubject.next([...this.tasksSubject.value, task]);
    (async () => {
      try {
        const blob = await file();
        const result = await firstValueFrom(this.save({ ...req, file: blob }));
        this.patch(task.id, { status: 'done', result });
      } catch (err: any) {
        this.patch(task.id, { status: 'error', error: err?.error?.error || err?.message || defaultError });
      }
    })();
    return task;
  }

  task(id: number): DriveSaveTask | undefined {
    return this.tasksSubject.value.find(t => t.id === id);
  }

  /** Masque le pop-up : l'enregistrement continue et sera notifié globalement. */
  sendToBackground(id: number): void {
    this.patch(id, { background: true });
  }

  /** Écarte la tâche (notification fermée, ou issue déjà vue dans le pop-up). Sans effet sur un envoi en cours. */
  dismiss(id: number): void {
    const t = this.task(id);
    if (t && t.status !== 'running') {
      this.tasksSubject.next(this.tasksSubject.value.filter(x => x.id !== id));
    }
  }

  private patch(id: number, changes: Partial<DriveSaveTask>): void {
    this.tasksSubject.next(this.tasksSubject.value.map(t => (t.id === id ? { ...t, ...changes } : t)));
  }

  destinations(): Observable<DriveDestination[]> {
    return this.http.get<DriveDestination[]>(`${this.url}/destinations`);
  }

  save(req: DriveSaveRequest): Observable<DriveSaveResult> {
    const form = new FormData();
    form.append('destination', String(req.destination));
    if (req.pays) form.append('pays', req.pays);
    if (req.service) form.append('service', req.service);
    if (req.env) form.append('env', req.env);
    form.append('date', req.date);
    form.append('file', req.file, req.fileName);
    return this.http.post<DriveSaveResult>(`${this.url}/enregistrer`, form);
  }
}

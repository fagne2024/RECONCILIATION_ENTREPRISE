import { Injectable, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, Subscription, timer } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { of } from 'rxjs';

export type NotificationNiveau = 'SUCCES' | 'INFO' | 'ALERTE' | 'ERREUR';

/** Notification de l'utilisateur connecté (cloche) ↔ `NotificationController`. */
export interface AppNotification {
  id: number;
  categorie: string;
  niveau: NotificationNiveau;
  titre: string;
  message: string | null;
  lien: string | null;
  creeLe: string;
  lue: boolean;
}

/** Réglage des notifications d'une catégorie d'envoi de mail ↔ `NotificationConfigController`. */
export interface NotificationConfig {
  categorie: string;
  libelle: string;
  description: string;
  attenteDisponible: boolean;
  actif: boolean;
  surSucces: boolean;
  surEchec: boolean;
  surAttente: boolean;
  intervalleRelanceMinutes: number;
  versAdmins: boolean;
  versDeclencheur: boolean;
  utilisateurs: string[];
  modifiePar: string | null;
  updatedAt: string | null;
}

export type NotificationConfigRequest = Pick<NotificationConfig,
  'actif' | 'surSucces' | 'surEchec' | 'surAttente' | 'intervalleRelanceMinutes' | 'versAdmins' | 'versDeclencheur' | 'utilisateurs'>;

/**
 * Notifications de l'application sur les envois de mails : boîte de l'utilisateur
 * (`/api/notifications`) et réglage par catégorie (`/api/configuration/envois-mails/notifications`, ADMIN).
 * Le nombre de non lues est relu toutes les minutes tant qu'un abonné (la cloche) est actif.
 */
@Injectable({ providedIn: 'root' })
export class NotificationService implements OnDestroy {
  private static readonly INTERVALLE_MS = 60_000;
  private readonly baseUrl = '/api/notifications';
  private readonly configUrl = '/api/configuration/envois-mails/notifications';

  private readonly nonLuesSubject = new BehaviorSubject<number>(0);
  readonly nonLues$ = this.nonLuesSubject.asObservable();
  private polling?: Subscription;

  constructor(private http: HttpClient) {}

  ngOnDestroy(): void {
    this.arreterSuivi();
  }

  /** Démarre la relecture périodique du nombre de non lues (idempotent). */
  demarrerSuivi(): void {
    if (this.polling) return;
    this.polling = timer(0, NotificationService.INTERVALLE_MS).pipe(
      switchMap(() => this.http.get<{ nonLues: number }>(`${this.baseUrl}/non-lues`).pipe(catchError(() => of(null))))
    ).subscribe(r => {
      if (r) this.nonLuesSubject.next(r.nonLues || 0);
    });
  }

  arreterSuivi(): void {
    this.polling?.unsubscribe();
    this.polling = undefined;
    this.nonLuesSubject.next(0);
  }

  lister(nonLues = false, limite = 30): Observable<AppNotification[]> {
    return this.http.get<AppNotification[]>(this.baseUrl, { params: { nonLues: String(nonLues), limite: String(limite) } });
  }

  marquerLue(id: number): Observable<unknown> {
    return this.http.post(`${this.baseUrl}/${id}/lue`, {}).pipe(
      tap(() => this.nonLuesSubject.next(Math.max(0, this.nonLuesSubject.value - 1)))
    );
  }

  toutMarquerLu(): Observable<unknown> {
    return this.http.post(`${this.baseUrl}/tout-lu`, {}).pipe(tap(() => this.nonLuesSubject.next(0)));
  }

  configurations(): Observable<NotificationConfig[]> {
    return this.http.get<NotificationConfig[]>(this.configUrl);
  }

  modifierConfiguration(categorie: string, req: NotificationConfigRequest): Observable<NotificationConfig> {
    return this.http.put<NotificationConfig>(`${this.configUrl}/${encodeURIComponent(categorie)}`, req);
  }
}

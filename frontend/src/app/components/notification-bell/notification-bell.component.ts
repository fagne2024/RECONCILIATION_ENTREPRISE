import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, takeUntil } from 'rxjs';
import { AppNotification, NotificationService } from '../../services/notification.service';

/**
 * Cloche de notifications (barre du haut, à droite) : nombre de non lues relu chaque minute,
 * panneau des dernières notifications sur les envois de mails (envoyés, en échec, rapport non
 * envoyé et relances). Un clic marque la notification comme lue et ouvre la page liée.
 */
@Component({
  selector: 'app-notification-bell',
  standalone: true,
  imports: [CommonModule, TranslateModule],
  templateUrl: './notification-bell.component.html',
  styleUrls: ['./notification-bell.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NotificationBellComponent implements OnInit, OnDestroy {
  ouvert = false;
  chargement = false;
  erreur = false;
  nonLuesSeulement = false;
  nonLues = 0;
  notifications: AppNotification[] = [];

  private destroy$ = new Subject<void>();

  constructor(
    private service: NotificationService,
    private router: Router,
    private host: ElementRef<HTMLElement>,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.service.nonLues$.pipe(takeUntil(this.destroy$)).subscribe(n => {
      const nouvelles = n > this.nonLues;
      this.nonLues = n;
      // Panneau ouvert : la liste suit l'arrivée de nouvelles notifications.
      if (nouvelles && this.ouvert) this.charger();
      this.cdr.markForCheck();
    });
    this.service.demarrerSuivi();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.service.arreterSuivi();
  }

  basculer(): void {
    this.ouvert = !this.ouvert;
    if (this.ouvert) this.charger();
    this.cdr.markForCheck();
  }

  fermer(): void {
    if (!this.ouvert) return;
    this.ouvert = false;
    this.cdr.markForCheck();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.fermer();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.ouvert && !this.host.nativeElement.contains(event.target as Node)) this.fermer();
  }

  filtrer(nonLues: boolean): void {
    if (this.nonLuesSeulement === nonLues) return;
    this.nonLuesSeulement = nonLues;
    this.charger();
  }

  charger(): void {
    this.chargement = true;
    this.erreur = false;
    this.cdr.markForCheck();
    this.service.lister(this.nonLuesSeulement, 50).pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.notifications = list || [];
        this.chargement = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.chargement = false;
        this.erreur = true;
        this.cdr.markForCheck();
      }
    });
  }

  ouvrir(n: AppNotification): void {
    if (!n.lue) {
      n.lue = true;
      this.service.marquerLue(n.id).subscribe({ error: () => { n.lue = false; this.cdr.markForCheck(); } });
    }
    if (n.lien) {
      this.fermer();
      this.router.navigateByUrl(n.lien);
    }
    this.cdr.markForCheck();
  }

  toutLu(): void {
    this.service.toutMarquerLu().subscribe({
      next: () => {
        this.notifications.forEach(n => (n.lue = true));
        if (this.nonLuesSeulement) this.notifications = [];
        this.cdr.markForCheck();
      }
    });
  }

  icone(n: AppNotification): string {
    switch (n.niveau) {
      case 'SUCCES': return 'fa-check-circle';
      case 'ERREUR': return 'fa-times-circle';
      case 'ALERTE': return 'fa-hourglass-half';
      default: return 'fa-info-circle';
    }
  }

  trackById(_: number, n: AppNotification): number {
    return n.id;
  }
}

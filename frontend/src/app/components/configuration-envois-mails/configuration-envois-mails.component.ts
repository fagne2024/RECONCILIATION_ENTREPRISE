import { ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, finalize, takeUntil } from 'rxjs';
import {
  EnvoiMailFrequence,
  EnvoiMailHistorique,
  EnvoiMailOptions,
  EnvoiMailPlanifie,
  EnvoiMailPlanifieService,
  EnvoiMailRequest
} from '../../services/envoi-mail-planifie.service';
import { PopupService } from '../../services/popup.service';

/** Formulaire d'édition : adresses saisies en texte libre (virgule, point-virgule ou retour à la ligne). */
interface EnvoiForm {
  id: number | null;
  libelle: string;
  typeEnvoi: string;
  actif: boolean;
  frequence: EnvoiMailFrequence;
  heureEnvoi: string;
  joursSemaine: number[];
  jourMois: number;
  periode: string;
  destinataires: string;
  copie: string;
  objet: string;
  message: string;
  pays: string;
  environnement: string;
  services: string[];
  clients: string[];
}

/**
 * Configuration › Envois de mails automatiques.
 *
 * <p>Envois planifiés des rapports (premier type : Rapport BO vs Partenaire, calculé par le
 * serveur avec les mêmes règles que l'écran) : fréquence, heure, période couverte, destinataires
 * À / Cc, filtres pays / ENV / services / clients, « Envoyer maintenant » et journal des envois.
 * Les mails de compte (mot de passe, activation) ne sont pas concernés.</p>
 */
@Component({
  selector: 'app-configuration-envois-mails',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './configuration-envois-mails.component.html',
  styleUrls: ['../configuration-sharepoint-sync/configuration-sharepoint-sync.component.scss', './configuration-envois-mails.component.scss']
})
export class ConfigurationEnvoisMailsComponent implements OnInit, OnDestroy {

  /** Jours ISO : 1 = lundi … 7 = dimanche. */
  readonly jours = [1, 2, 3, 4, 5, 6, 7];

  envois: EnvoiMailPlanifie[] = [];
  historique: EnvoiMailHistorique[] = [];
  options: EnvoiMailOptions | null = null;
  editing: EnvoiForm | null = null;
  serviceAjout = '';
  clientAjout = '';

  loading = false;
  saving = false;
  busy: string | null = null;

  private destroy$ = new Subject<void>();

  constructor(
    private service: EnvoiMailPlanifieService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant('CFG.envoisMails.' + key, params);
  }

  private errorMessage(err: any): string {
    return err?.error?.error || err?.error?.message || this.t('errUnknown');
  }

  close(): void {
    this.location.back();
  }

  load(): void {
    this.loading = true;
    this.service.lister().pipe(takeUntil(this.destroy$), finalize(() => {
      this.loading = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: list => (this.envois = list || []),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
    this.service.options().pipe(takeUntil(this.destroy$)).subscribe({
      next: o => {
        this.options = o;
        this.cdr.markForCheck();
      },
      error: () => { /* listes de choix facultatives */ }
    });
    this.loadHistorique();
  }

  loadHistorique(): void {
    this.service.historique().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.historique = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* historique facultatif */ }
    });
  }

  get anyBusy(): boolean {
    return this.busy !== null || this.saving;
  }

  // ------------------------------------------------------------ Édition

  nouveau(): void {
    this.editing = {
      id: null,
      libelle: '',
      typeEnvoi: 'RAPPORT_BO_PARTENAIRE',
      actif: true,
      frequence: 'QUOTIDIENNE',
      heureEnvoi: '08:00',
      joursSemaine: [1, 2, 3, 4, 5],
      jourMois: 1,
      periode: 'VEILLE',
      destinataires: '',
      copie: '',
      objet: '',
      message: '',
      pays: '',
      environnement: '',
      services: [],
      clients: []
    };
    this.serviceAjout = '';
    this.clientAjout = '';
  }

  modifier(e: EnvoiMailPlanifie): void {
    this.editing = {
      id: e.id,
      libelle: e.libelle,
      typeEnvoi: e.typeEnvoi,
      actif: e.actif,
      frequence: e.frequence,
      heureEnvoi: e.heureEnvoi,
      joursSemaine: [...(e.joursSemaine || [])],
      jourMois: e.jourMois || 1,
      periode: e.periode,
      destinataires: (e.destinataires || []).join(', '),
      copie: (e.copie || []).join(', '),
      objet: e.objet || '',
      message: e.message || '',
      pays: e.parametres?.pays || '',
      environnement: e.parametres?.environnement || '',
      services: [...(e.parametres?.services || [])],
      clients: [...(e.parametres?.clients || [])]
    };
    this.serviceAjout = '';
    this.clientAjout = '';
  }

  annuler(): void {
    this.editing = null;
  }

  jourCoche(j: number): boolean {
    return !!this.editing?.joursSemaine.includes(j);
  }

  basculerJour(j: number): void {
    if (!this.editing) return;
    if (this.editing.frequence === 'HEBDOMADAIRE') {
      this.editing.joursSemaine = [j];
      return;
    }
    const jours = this.editing.joursSemaine;
    this.editing.joursSemaine = jours.includes(j) ? jours.filter(x => x !== j) : [...jours, j].sort();
  }

  changerFrequence(f: EnvoiMailFrequence): void {
    if (!this.editing) return;
    this.editing.frequence = f;
    if (f === 'HEBDOMADAIRE') {
      this.editing.joursSemaine = [this.editing.joursSemaine[0] || 1];
    } else if (f === 'QUOTIDIENNE' && !this.editing.joursSemaine.length) {
      this.editing.joursSemaine = [1, 2, 3, 4, 5];
    }
  }

  ajouterValeur(liste: 'services' | 'clients'): void {
    if (!this.editing) return;
    const saisie = liste === 'services' ? this.serviceAjout : this.clientAjout;
    const valeurs = decouper(saisie);
    for (const v of valeurs) {
      if (!this.editing[liste].some(x => x.toLowerCase() === v.toLowerCase())) {
        this.editing[liste] = [...this.editing[liste], v];
      }
    }
    if (liste === 'services') this.serviceAjout = ''; else this.clientAjout = '';
  }

  retirerValeur(liste: 'services' | 'clients', v: string): void {
    if (!this.editing) return;
    this.editing[liste] = this.editing[liste].filter(x => x !== v);
  }

  enregistrer(): void {
    if (!this.editing) return;
    // Une valeur saisie sans « Ajouter » compte quand même.
    this.ajouterValeur('services');
    this.ajouterValeur('clients');
    const f = this.editing;
    const req: EnvoiMailRequest = {
      libelle: f.libelle.trim(),
      typeEnvoi: f.typeEnvoi,
      actif: f.actif,
      frequence: f.frequence,
      heureEnvoi: f.heureEnvoi,
      joursSemaine: f.frequence === 'MENSUELLE' ? [] : f.joursSemaine,
      jourMois: f.frequence === 'MENSUELLE' ? Number(f.jourMois) : null,
      periode: f.periode,
      destinataires: decouper(f.destinataires),
      copie: decouper(f.copie),
      objet: f.objet.trim(),
      message: f.message.trim(),
      parametres: {
        pays: f.pays || null,
        environnement: f.environnement || null,
        services: f.services,
        clients: f.clients
      }
    };
    this.saving = true;
    const appel = f.id == null ? this.service.creer(req) : this.service.modifier(f.id, req);
    appel.pipe(takeUntil(this.destroy$), finalize(() => {
      this.saving = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.editing = null;
        this.popupService.showSuccess(this.t('saved'));
        this.load();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async supprimer(e: EnvoiMailPlanifie): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmDelete', { libelle: e.libelle })))) return;
    this.busy = 'del-' + e.id;
    this.service.supprimer(e.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.load(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  basculerActif(e: EnvoiMailPlanifie): void {
    this.busy = 'act-' + e.id;
    const req: EnvoiMailRequest = { ...e, actif: !e.actif };
    this.service.modifier(e.id, req).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.load(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async envoyerMaintenant(e: EnvoiMailPlanifie): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmRunNow', { libelle: e.libelle, dest: e.destinataires.length + (e.copie || []).length })))) return;
    this.busy = 'run-' + e.id;
    this.service.executer(e.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: res => {
        if (res.statut === 'ENVOYE') this.popupService.showSuccess(res.message);
        else if (res.statut === 'VIDE') this.popupService.showWarning(res.message);
        else this.popupService.showError(res.message);
        this.load();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  // ------------------------------------------------------------ Affichage

  libelleType(code: string): string {
    return this.options?.types.find(t => t.code === code)?.libelle || code;
  }

  libelleJour(j: number): string {
    return this.t('day' + j);
  }

  /** « Du lundi au vendredi à 08:00 », « Chaque lundi à 08:00 », « Le 1 du mois à 08:00 ». */
  planning(e: EnvoiMailPlanifie): string {
    if (e.frequence === 'MENSUELLE') {
      return this.t('planMonthly', { jour: e.jourMois, heure: e.heureEnvoi });
    }
    const jours = (e.joursSemaine || []).map(j => this.libelleJour(j));
    if (e.frequence === 'HEBDOMADAIRE') {
      return this.t('planWeekly', { jour: jours[0] || this.libelleJour(1), heure: e.heureEnvoi });
    }
    const tous = (e.joursSemaine || []).length === 7;
    return this.t('planDaily', { jours: tous ? this.t('everyDay') : jours.join(', '), heure: e.heureEnvoi });
  }

  filtres(e: EnvoiMailPlanifie): string {
    const p = e.parametres;
    const morceaux = [p?.pays || this.t('allCountries'), p?.environnement || this.t('allEnvs')];
    if (p?.services?.length) morceaux.push(this.t('servicesCount', { n: p.services.length }));
    if (p?.clients?.length) morceaux.push(this.t('clientsCount', { n: p.clients.length }));
    return morceaux.join(' · ');
  }

  statutClasse(statut: string | null): string {
    return statut === 'ENVOYE' ? 'ok' : statut === 'ERREUR' ? 'ko' : '';
  }
}

function decouper(valeur: string): string[] {
  return (valeur || '').split(/[,;\n\r\t]+/).map(v => v.trim()).filter(v => v.length > 0);
}

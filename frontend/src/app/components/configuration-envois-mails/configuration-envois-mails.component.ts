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
  EnvoiMailRequest,
  GroupeMailing,
  PartenaireRapport,
  UtilisateurMail
} from '../../services/envoi-mail-planifie.service';
import { PopupService } from '../../services/popup.service';
import { NotificationConfig, NotificationService } from '../../services/notification.service';
import { LogoService } from '../../services/logo.service';
import { ACCEPT_LOGO, convertirEnPng, logoAffichableDansRapport, preparerLogoRapport } from '../../utils/logo-rapport.util';

/** Formulaire d'un partenaire du rapport. */
interface PartenaireForm {
  id: number | null;
  nom: string;
  services: string[];
  logo: string | null;
}

/** Formulaire d'un groupe de diffusion. */
interface GroupeForm {
  id: number | null;
  nom: string;
  description: string;
  membres: string[];
}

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
  groupesDestinataires: number[];
  groupesCopie: number[];
  objet: string;
  message: string;
  pays: string;
  environnement: string;
  services: string[];
  clients: string[];
  nomsClients: boolean;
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

  /** Logos du rapport : logo de l'entreprise (Configuration › Logo) et partenaires. */
  logoEntreprise: string | null = null;
  partenaires: PartenaireRapport[] = [];
  partenaireEdite: PartenaireForm | null = null;
  partenaireServiceAjout = '';

  /** Groupes de diffusion et utilisateurs proposés comme membres. */
  groupes: GroupeMailing[] = [];
  utilisateurs: UtilisateurMail[] = [];
  groupeEdite: GroupeForm | null = null;
  membreAjout = '';

  /** Notifications de l'application par catégorie d'envoi de mail. */
  notifConfigs: NotificationConfig[] = [];
  notifModifiees = new Set<string>();
  notifUtilisateurAjout: Record<string, string> = {};
  readonly intervallesRelance = [5, 15, 30, 60, 120, 240, 480, 720, 1440];

  private destroy$ = new Subject<void>();

  constructor(
    private service: EnvoiMailPlanifieService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef,
    private logoService: LogoService,
    private notificationService: NotificationService
  ) {}

  ngOnInit(): void {
    this.load();
    this.logoService.logo$.pipe(takeUntil(this.destroy$)).subscribe(logo => {
      this.logoEntreprise = logo;
      this.cdr.markForCheck();
    });
    this.loadPartenaires();
    this.loadGroupes();
    this.loadNotifications();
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
      groupesDestinataires: [],
      groupesCopie: [],
      objet: '',
      message: '',
      pays: '',
      environnement: '',
      services: [],
      clients: [],
      nomsClients: false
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
      groupesDestinataires: [...(e.groupesDestinataires || [])],
      groupesCopie: [...(e.groupesCopie || [])],
      objet: e.objet || '',
      message: e.message || '',
      pays: e.parametres?.pays || '',
      environnement: e.parametres?.environnement || '',
      services: [...(e.parametres?.services || [])],
      clients: [...(e.parametres?.clients || [])],
      nomsClients: !!e.parametres?.nomsClients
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
      groupesDestinataires: f.groupesDestinataires,
      groupesCopie: f.groupesCopie.filter(id => !f.groupesDestinataires.includes(id)),
      objet: f.objet.trim(),
      message: f.message.trim(),
      parametres: {
        pays: f.pays || null,
        environnement: f.environnement || null,
        services: f.services,
        clients: f.clients,
        nomsClients: f.nomsClients || null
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
    if (!(await this.popupService.showConfirm(this.t('confirmRunNow', { libelle: e.libelle, dest: this.nbDestinataires(e) })))) return;
    this.busy = 'run-' + e.id;
    this.service.executer(e.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: res => {
        if (res.statut === 'ENVOYE') this.popupService.showSuccess(res.message);
        else if (res.statut === 'VIDE' || res.statut === 'EN_ATTENTE') this.popupService.showWarning(res.message);
        else this.popupService.showError(res.message);
        this.load();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  // ------------------------------------------------------------ Logos du rapport

  readonly acceptLogo = ACCEPT_LOGO;

  /** Le logo est-il affichable tel quel dans le rapport (PNG / JPEG / GIF) ? */
  logoAffichableDansRapport(dataUrl: string | null): boolean {
    return logoAffichableDansRapport(dataUrl);
  }

  /** Lit le fichier choisi (toute image) et le convertit en PNG si le rapport ne sait pas l'afficher. */
  private async lireLogo(event: Event): Promise<string | null> {
    const input = event.target as HTMLInputElement;
    const fichier = input.files?.[0];
    input.value = '';
    if (!fichier) return null;
    const res = await preparerLogoRapport(fichier);
    if (res.ok === true) return res.dataUrl;
    const raison = (res as { raison: 'format' | 'taille' | 'illisible' }).raison;
    this.popupService.showWarning(this.t(raison === 'taille' ? 'logoTooBig' : raison === 'format' ? 'logoNotImage' : 'logoUnreadable'));
    return null;
  }

  async changerLogoEntreprise(event: Event): Promise<void> {
    const logo = await this.lireLogo(event);
    if (logo) this.enregistrerLogoEntreprise(logo);
  }

  /** Logo d'entreprise existant dans un format que le rapport n'affiche pas (SVG, WebP…) : le convertit en PNG. */
  async convertirLogoEntreprise(): Promise<void> {
    if (!this.logoEntreprise) return;
    const png = await convertirEnPng(this.logoEntreprise);
    if (png) this.enregistrerLogoEntreprise(png);
    else this.popupService.showWarning(this.t('logoUnreadable'));
  }

  private enregistrerLogoEntreprise(logo: string): void {
    this.busy = 'logo-entreprise';
    this.cdr.markForCheck();
    this.logoService.save(logo).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe(() => this.popupService.showSuccess(this.t('logoSaved')));
  }

  loadPartenaires(): void {
    this.service.listerPartenaires().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.partenaires = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* logos facultatifs */ }
    });
  }

  nouveauPartenaire(): void {
    this.partenaireEdite = { id: null, nom: '', services: [], logo: null };
    this.partenaireServiceAjout = '';
  }

  modifierPartenaire(p: PartenaireRapport): void {
    this.partenaireEdite = { id: p.id, nom: p.nom, services: [...(p.services || [])], logo: p.logo };
    this.partenaireServiceAjout = '';
  }

  annulerPartenaire(): void {
    this.partenaireEdite = null;
  }

  async choisirLogoPartenaire(event: Event): Promise<void> {
    const logo = await this.lireLogo(event);
    if (logo && this.partenaireEdite) {
      this.partenaireEdite.logo = logo;
      this.cdr.markForCheck();
    }
  }

  retirerLogoPartenaire(): void {
    if (this.partenaireEdite) this.partenaireEdite.logo = null;
  }

  ajouterServicePartenaire(): void {
    if (!this.partenaireEdite) return;
    for (const v of decouper(this.partenaireServiceAjout)) {
      if (!this.partenaireEdite.services.some(x => x.toLowerCase() === v.toLowerCase())) {
        this.partenaireEdite.services = [...this.partenaireEdite.services, v];
      }
    }
    this.partenaireServiceAjout = '';
  }

  retirerServicePartenaire(v: string): void {
    if (this.partenaireEdite) this.partenaireEdite.services = this.partenaireEdite.services.filter(x => x !== v);
  }

  enregistrerPartenaire(): void {
    if (!this.partenaireEdite) return;
    this.ajouterServicePartenaire();
    const f = this.partenaireEdite;
    const req = { nom: f.nom.trim(), services: f.services, logo: f.logo };
    this.busy = 'partenaire';
    const appel = f.id == null ? this.service.creerPartenaire(req) : this.service.modifierPartenaire(f.id, req);
    appel.pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.partenaireEdite = null;
        this.popupService.showSuccess(this.t('partnerSaved'));
        this.loadPartenaires();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async supprimerPartenaire(p: PartenaireRapport): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmDeletePartner', { nom: p.nom })))) return;
    this.busy = 'del-partenaire-' + p.id;
    this.service.supprimerPartenaire(p.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.loadPartenaires(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  // ------------------------------------------------------------ Groupes de diffusion

  loadGroupes(): void {
    this.service.listerGroupes().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.groupes = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* groupes facultatifs */ }
    });
    this.service.utilisateursGroupes().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.utilisateurs = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* suggestions facultatives */ }
    });
  }

  nouveauGroupe(): void {
    this.groupeEdite = { id: null, nom: '', description: '', membres: [] };
    this.membreAjout = '';
  }

  modifierGroupe(g: GroupeMailing): void {
    this.groupeEdite = { id: g.id, nom: g.nom, description: g.description || '', membres: [...(g.membres || [])] };
    this.membreAjout = '';
  }

  annulerGroupe(): void {
    this.groupeEdite = null;
  }

  /** Ajoute les adresses saisies ; un nom d'utilisateur connu est remplacé par son adresse. */
  ajouterMembre(): void {
    if (!this.groupeEdite) return;
    for (const v of decouper(this.membreAjout)) {
      const user = this.utilisateurs.find(u => u.username.toLowerCase() === v.toLowerCase());
      const email = (user ? user.email : v).toLowerCase();
      if (!this.groupeEdite.membres.includes(email)) {
        this.groupeEdite.membres = [...this.groupeEdite.membres, email];
      }
    }
    this.membreAjout = '';
  }

  retirerMembre(m: string): void {
    if (this.groupeEdite) this.groupeEdite.membres = this.groupeEdite.membres.filter(x => x !== m);
  }

  /** Nom d'utilisateur d'une adresse membre (vide pour une adresse libre). */
  utilisateurDe(email: string): string {
    return this.utilisateurs.find(u => u.email === email)?.username || '';
  }

  enregistrerGroupe(): void {
    if (!this.groupeEdite) return;
    this.ajouterMembre();
    const f = this.groupeEdite;
    const req = { nom: f.nom.trim(), description: f.description.trim() || null, membres: f.membres };
    this.busy = 'groupe';
    const appel = f.id == null ? this.service.creerGroupe(req) : this.service.modifierGroupe(f.id, req);
    appel.pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.groupeEdite = null;
        this.popupService.showSuccess(this.t('groupSaved'));
        this.loadGroupes();
        this.load();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async supprimerGroupe(g: GroupeMailing): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmDeleteGroup', { nom: g.nom })))) return;
    this.busy = 'del-groupe-' + g.id;
    this.service.supprimerGroupe(g.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.loadGroupes(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  /** Coche / décoche un groupe en À ou en Cc de l'envoi édité (un groupe n'est jamais dans les deux). */
  basculerGroupe(liste: 'groupesDestinataires' | 'groupesCopie', id: number): void {
    if (!this.editing) return;
    const autre = liste === 'groupesDestinataires' ? 'groupesCopie' : 'groupesDestinataires';
    const actuels = this.editing[liste];
    if (actuels.includes(id)) {
      this.editing[liste] = actuels.filter(x => x !== id);
    } else {
      this.editing[liste] = [...actuels, id];
      this.editing[autre] = this.editing[autre].filter(x => x !== id);
    }
  }

  nomsGroupes(ids: number[] | null | undefined): string {
    return (ids || []).map(id => this.groupes.find(g => g.id === id)?.nom).filter(n => !!n).join(', ');
  }

  /** Destinataires effectifs (adresses + membres des groupes, sans doublon). */
  nbDestinataires(e: EnvoiMailPlanifie): number {
    const toutes = new Set<string>([...(e.destinataires || []), ...(e.copie || [])]);
    for (const id of [...(e.groupesDestinataires || []), ...(e.groupesCopie || [])]) {
      for (const m of this.groupes.find(g => g.id === id)?.membres || []) toutes.add(m);
    }
    return toutes.size;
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
    return statut === 'ENVOYE' ? 'ok' : statut === 'ERREUR' ? 'ko' : statut === 'EN_ATTENTE' ? 'warn' : '';
  }

  // ------------------------------------------------------------ Notifications

  loadNotifications(): void {
    this.notificationService.configurations().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.notifConfigs = (list || []).map(c => ({ ...c, utilisateurs: [...(c.utilisateurs || [])] }));
        this.notifModifiees.clear();
        this.cdr.markForCheck();
      },
      error: () => { /* réglage facultatif */ }
    });
  }

  notifModifiee(c: NotificationConfig): void {
    this.notifModifiees.add(c.categorie);
  }

  libelleIntervalle(minutes: number): string {
    return minutes < 60
      ? this.t('notif.minutes', { n: minutes })
      : this.t('notif.hours', { n: minutes / 60 });
  }

  ajouterUtilisateurNotif(c: NotificationConfig): void {
    const saisie = (this.notifUtilisateurAjout[c.categorie] || '').trim();
    if (!saisie) return;
    // Saisie d'un nom d'utilisateur ou de son adresse (suggestions).
    const u = this.utilisateurs.find(x => x.username.toLowerCase() === saisie.toLowerCase()
      || (x.email || '').toLowerCase() === saisie.toLowerCase());
    const nom = u ? u.username : saisie;
    if (!c.utilisateurs.includes(nom)) {
      c.utilisateurs = [...c.utilisateurs, nom];
      this.notifModifiee(c);
    }
    this.notifUtilisateurAjout[c.categorie] = '';
  }

  retirerUtilisateurNotif(c: NotificationConfig, nom: string): void {
    c.utilisateurs = c.utilisateurs.filter(x => x !== nom);
    this.notifModifiee(c);
  }

  enregistrerNotif(c: NotificationConfig): void {
    this.busy = 'notif-' + c.categorie;
    this.notificationService.modifierConfiguration(c.categorie, {
      actif: c.actif,
      surSucces: c.surSucces,
      surEchec: c.surEchec,
      surAttente: c.surAttente,
      intervalleRelanceMinutes: c.intervalleRelanceMinutes,
      versAdmins: c.versAdmins,
      versDeclencheur: c.versDeclencheur,
      utilisateurs: c.utilisateurs
    }).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: maj => {
        const i = this.notifConfigs.findIndex(x => x.categorie === maj.categorie);
        if (i >= 0) this.notifConfigs[i] = { ...maj, utilisateurs: [...(maj.utilisateurs || [])] };
        this.notifModifiees.delete(maj.categorie);
        this.popupService.showSuccess(this.t('notif.saved'));
        // L'intervalle de relance change la prochaine vérification affichée des envois en attente.
        if (maj.attenteDisponible) this.load();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }
}

function decouper(valeur: string): string[] {
  return (valeur || '').split(/[,;\n\r\t]+/).map(v => v.trim()).filter(v => v.length > 0);
}

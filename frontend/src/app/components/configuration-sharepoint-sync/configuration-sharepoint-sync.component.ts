import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { DsPaginationComponent } from '../../shared/ui/pagination/ds-pagination.component';
import { Subject, finalize, takeUntil } from 'rxjs';
import {
  SharepointGroupe,
  SharepointOpGu1Chargement,
  SharepointOpGu1Config,
  SharepointOpGu1ModelOption, SharepointOpGu1ProfilOption,
  SharepointOpGu1RunReport,
  SharepointRoleFichiers,
  SharepointSourceReport,
  SharepointSyncConfig,
  SharepointSyncRun,
  SharepointSyncService,
  SharepointSyncSource,
  SharepointSyncSourceRequest
} from '../../services/sharepoint-sync.service';
import { PopupService } from '../../services/popup.service';

const DEFAULT_SHEET_CLIENT = 'Compense client';
const DEFAULT_SHEET_FOURNISSEUR = 'Compense fournisseur';

/**
 * Configuration > Synchronisation SharePoint.
 *
 * <p>Connexion Microsoft 365 (application Entra ID), heures de lancement du job, liens
 * SharePoint à scanner (dernier fichier du site, feuilles « Compense client » et
 * « Compense fournisseur ») et historique. Les lignes du mois sont chargées dans le suivi
 * des compenses OP (écran Banque), en reprenant après la dernière ligne chargée.</p>
 *
 * <p>Onglets : « Suivi OP » (ci-dessus) puis les onglets de chargement (« OP GU1 » et ses copies) :
 * dossier SharePoint avec un sous-dossier par pays, fichiers Excel du jour traités par le modèle de
 * l'onglet puis chargés dans les opérations bancaires (modèle bancaire, doublons écartés) ou déposés
 * dans le dossier surveillé (modèle de réconciliation). Relances par intervalle tant qu'un pays
 * manque pour la date. La connexion Microsoft est partagée.</p>
 *
 * <p>Deux regroupements : « Modèles banque » (Suivi OP, OP GU1 et copies) et « Modèles transaction »
 * (TRXGU1, USSDGU1 : fichiers BO ; PARTENAIRE : fichiers des services par pays et environnement),
 * copiés dans le dossier surveillé pour la réconciliation du Lanceur.</p>
 */
/** Niveau de dossier configurable sous la racine d'un onglet (le mois est toujours le dernier). */
type ArboNiveau = 'PAYS' | 'SERVICE' | 'ENV' | 'COMPTE';
const ARBO_NIVEAUX: ArboNiveau[] = ['PAYS', 'SERVICE', 'ENV', 'COMPTE'];
/** Préfixe d'un dossier au nom fixe dans l'arborescence (DOSSIER:OPERATIONS). */
const ARBO_DOSSIER = 'DOSSIER:';
/** Caractères refusés dans un nom de dossier SharePoint. */
const ARBO_NOM_INVALIDE = /[\\/:*?"<>|#%]/;

@Component({
  selector: 'app-configuration-sharepoint-sync',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule, DsPaginationComponent],
  templateUrl: './configuration-sharepoint-sync.component.html',
  styleUrls: ['./configuration-sharepoint-sync.component.scss']
})
export class ConfigurationSharepointSyncComponent implements OnInit, OnDestroy {

  private destroy$ = new Subject<void>();

  /** Onglet affiché : Suivi OP, un onglet de chargement (id), un nouvel onglet pas encore enregistré, ou aucun (groupe vide). */
  tab: 'suivi' | 'new' | 'vide' | number = 'suivi';

  /** Regroupement affiché : modèles banque ou modèles transaction. */
  groupe: SharepointGroupe = 'BANQUE';

  /** Création des onglets par défaut du groupe transaction en cours. */
  creatingDefaults = false;

  /** Intervalles de relance proposés (minutes ; null = pas de relance). */
  readonly relanceOptions: (number | null)[] = [null, 15, 30, 60, 120, 180, 240];

  /** Date du jour (onglet « complet aujourd'hui »). */
  readonly today = new Date();

  /** Aujourd'hui au format aaaa-mm-jj (borne du choix de date). */
  readonly todayIso = ConfigurationSharepointSyncComponent.iso(new Date());

  /** Jour traité par « Tester » et « Lancer maintenant » (aaaa-mm-jj ; aujourd'hui par défaut). */
  runDate = this.todayIso;

  private static iso(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** Date choisie envoyée au serveur (null = aujourd'hui). */
  private get chosenDate(): string | null {
    return this.runDate && this.runDate !== this.todayIso ? this.runDate : null;
  }

  config: SharepointSyncConfig | null = null;
  form = { enabled: false, heuresExecution: '08:00', azureTenantId: '', clientId: '', clientSecret: '' };

  sources: SharepointSyncSource[] = [];
  history: SharepointSyncRun[] = [];

  /** Pagination des historiques (le serveur renvoie les 50 dernières exécutions). */
  readonly historyPageSizes = [10, 20, 50];
  historyPage = 1;
  historyPageSize = 10;
  opgu1HistoryPage = 1;
  opgu1HistoryPageSize = 10;

  get historyPageCount(): number {
    return Math.max(1, Math.ceil(this.history.length / this.historyPageSize));
  }

  get pagedHistory(): SharepointSyncRun[] {
    const start = (Math.min(this.historyPage, this.historyPageCount) - 1) * this.historyPageSize;
    return this.history.slice(start, start + this.historyPageSize);
  }

  onHistoryPageSize(size: number): void {
    this.historyPageSize = size;
    this.historyPage = 1;
  }

  get opgu1HistoryPageCount(): number {
    return Math.max(1, Math.ceil(this.opgu1History.length / this.opgu1HistoryPageSize));
  }

  get pagedOpGu1History(): SharepointSyncRun[] {
    const start = (Math.min(this.opgu1HistoryPage, this.opgu1HistoryPageCount) - 1) * this.opgu1HistoryPageSize;
    return this.opgu1History.slice(start, start + this.opgu1HistoryPageSize);
  }

  onOpGu1HistoryPageSize(size: number): void {
    this.opgu1HistoryPageSize = size;
    this.opgu1HistoryPage = 1;
  }

  /** Lien en cours d'édition (id null = nouveau lien). */
  editing: (SharepointSyncSourceRequest & { id: number | null }) | null = null;

  reports: SharepointSourceReport[] = [];

  loading = false;
  savingConfig = false;
  savingSource = false;
  testingConnexion = false;
  /** Action en cours : 'all' ou `${action}-${id}`. */
  busy: string | null = null;

  constructor(
    private service: SharepointSyncService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.load();
    this.loadOpGu1();
  }

  /** Onglet de chargement affiché (existant ou nouveau). */
  get isLoadTab(): boolean {
    return this.tab !== 'suivi' && this.tab !== 'vide';
  }

  /** Onglets de chargement du regroupement affiché. */
  get groupConfigs(): SharepointOpGu1Config[] {
    return this.opgu1Configs.filter(c => (c.groupe || 'BANQUE') === this.groupe);
  }

  /** Onglet affiché du groupe transaction (ou nouvel onglet de ce groupe). */
  get isTransaction(): boolean {
    return this.groupe === 'TRANSACTION';
  }

  countGroup(g: SharepointGroupe): number {
    return this.opgu1Configs.filter(c => (c.groupe || 'BANQUE') === g).length;
  }

  selectGroupe(g: SharepointGroupe): void {
    if (this.groupe === g && this.tab !== 'new') return;
    this.groupe = g;
    if (g === 'BANQUE') {
      this.selectTab('suivi');
      return;
    }
    const first = this.groupConfigs[0];
    this.selectTab(first ? first.id : 'vide');
  }

  selectTab(tab: 'suivi' | 'new' | 'vide' | number): void {
    this.tab = tab;
    this.opgu1Report = null;
    this.opgu1History = [];
    this.opgu1Chargements = [];
    this.chargementsSelection.clear();
    if (tab === 'suivi' || tab === 'vide') return;
    if (tab === 'new') {
      this.opgu1Config = null;
      this.applyOpGu1Form(null);
      return;
    }
    const cfg = this.opgu1Configs.find(c => c.id === tab) || null;
    this.opgu1Config = cfg;
    this.applyOpGu1Form(cfg);
    this.loadOpGu1History();
    this.loadOpGu1Chargements();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant('CFG.sharepoint.' + key, params);
  }

  private errorMessage(err: any): string {
    return err?.error?.error || err?.error?.message || this.t('errUnknown');
  }

  load(): void {
    this.loading = true;
    this.service.getConfig().pipe(takeUntil(this.destroy$), finalize(() => {
      this.loading = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: cfg => this.applyConfig(cfg),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
    this.loadSources();
    this.loadHistory();
  }

  private applyConfig(cfg: SharepointSyncConfig): void {
    this.config = cfg;
    this.form = {
      enabled: cfg.enabled,
      heuresExecution: cfg.heuresExecution || '08:00',
      azureTenantId: cfg.azureTenantId || '',
      clientId: cfg.clientId || '',
      clientSecret: ''
    };
  }

  loadSources(): void {
    this.service.listSources().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.sources = list || [];
        this.cdr.markForCheck();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  loadHistory(): void {
    this.service.history().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.history = list || [];
        this.historyPage = 1;
        this.cdr.markForCheck();
      },
      error: () => { /* historique facultatif */ }
    });
  }

  // ------------------------------------------------------------ Connexion et planning

  saveConfig(): void {
    this.savingConfig = true;
    this.service.saveConfig({
      enabled: this.form.enabled,
      heuresExecution: this.form.heuresExecution,
      azureTenantId: this.form.azureTenantId.trim() || null,
      clientId: this.form.clientId.trim() || null,
      clientSecret: this.form.clientSecret.trim() || null
    }).pipe(takeUntil(this.destroy$), finalize(() => {
      this.savingConfig = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: cfg => {
        this.applyConfig(cfg);
        this.popupService.showSuccess(this.t('configSaved'));
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async clearSecret(): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmClearSecret')))) return;
    this.savingConfig = true;
    this.service.saveConfig({
      enabled: false,
      heuresExecution: this.form.heuresExecution,
      azureTenantId: this.form.azureTenantId.trim() || null,
      clientId: this.form.clientId.trim() || null,
      effacerSecret: true
    }).pipe(takeUntil(this.destroy$), finalize(() => {
      this.savingConfig = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: cfg => this.applyConfig(cfg),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  testConnexion(): void {
    this.testingConnexion = true;
    this.service.testConnexion().pipe(takeUntil(this.destroy$), finalize(() => {
      this.testingConnexion = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: res => this.popupService.showSuccess(res?.message || this.t('connexionOk')),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  // ------------------------------------------------------------ Liens

  newSource(): void {
    this.editing = {
      id: null,
      libelle: '',
      url: '',
      filePattern: '',
      sheetClient: DEFAULT_SHEET_CLIENT,
      sheetFournisseur: DEFAULT_SHEET_FOURNISSEUR,
      enabled: true
    };
  }

  editSource(s: SharepointSyncSource): void {
    this.editing = {
      id: s.id,
      libelle: s.libelle,
      url: s.url,
      filePattern: s.filePattern,
      sheetClient: s.sheetClient || DEFAULT_SHEET_CLIENT,
      sheetFournisseur: s.sheetFournisseur || DEFAULT_SHEET_FOURNISSEUR,
      enabled: s.enabled
    };
  }

  cancelEdit(): void {
    this.editing = null;
  }

  saveSource(): void {
    if (!this.editing) return;
    const { id, ...req } = this.editing;
    this.savingSource = true;
    const call = id == null ? this.service.createSource(req) : this.service.updateSource(id, req);
    call.pipe(takeUntil(this.destroy$), finalize(() => {
      this.savingSource = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.editing = null;
        this.loadSources();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async deleteSource(s: SharepointSyncSource): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmDelete', { libelle: s.libelle })))) return;
    this.busy = 'delete-' + s.id;
    this.service.deleteSource(s.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.loadSources(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async resetCursor(s: SharepointSyncSource): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmReset', { libelle: s.libelle })))) return;
    this.busy = 'reset-' + s.id;
    this.service.resetCursor(s.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.loadSources(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  testSource(s: SharepointSyncSource): void {
    this.busy = 'test-' + s.id;
    this.service.testSource(s.id, this.chosenDate).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: report => this.reports = [report],
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async runSource(s: SharepointSyncSource): Promise<void> {
    if (!(await this.confirmSuiviDate())) return;
    this.busy = 'run-' + s.id;
    this.service.runSource(s.id, this.chosenDate).pipe(takeUntil(this.destroy$), finalize(() => this.afterRun()))
      .subscribe({
        next: reports => this.reports = reports || [],
        error: err => this.popupService.showError(this.errorMessage(err))
      });
  }

  async runAll(): Promise<void> {
    if (!(await this.confirmSuiviDate())) return;
    this.busy = 'all';
    this.service.runAll(this.chosenDate).pipe(takeUntil(this.destroy$), finalize(() => this.afterRun()))
      .subscribe({
        next: reports => this.reports = reports || [],
        error: err => this.popupService.showError(this.errorMessage(err))
      });
  }

  /** Suivi OP sur un jour antérieur : confirmation (classeur du mois, lignes de ce jour, curseur inchangé). */
  private async confirmSuiviDate(): Promise<boolean> {
    const date = this.chosenDate;
    if (!date) return true;
    return this.popupService.showConfirm(this.t('confirmSuiviDate', { date: date.split('-').reverse().join('/') }));
  }

  private afterRun(): void {
    this.busy = null;
    this.loadSources();
    this.loadHistory();
    this.cdr.markForCheck();
  }

  closeReports(): void {
    this.reports = [];
  }

  /** Index Excel 0-based → numéro de ligne affiché dans Excel. */
  excelRow(index: number | null): string {
    return index == null ? '—' : String(index + 1);
  }

  get anyBusy(): boolean {
    return this.busy !== null;
  }

  close(): void {
    this.location.back();
  }

  // ------------------------------------------------------------ Onglets de chargement (OP GU1 et copies)

  opgu1Configs: SharepointOpGu1Config[] = [];
  /** Onglet de chargement affiché (null = nouvel onglet). */
  opgu1Config: SharepointOpGu1Config | null = null;
  opgu1Form = this.emptyOpGu1Form();
  opgu1Models: SharepointOpGu1ModelOption[] = [];
  opgu1Profils: SharepointOpGu1ProfilOption[] = [];
  opgu1History: SharepointSyncRun[] = [];
  opgu1Report: SharepointOpGu1RunReport | null = null;
  opgu1Loaded = false;
  opgu1Saving = false;
  /** Action en cours sur l'onglet affiché. */
  opgu1Busy: 'test' | 'run' | 'dup' | 'delete' | null = null;

  private emptyOpGu1Form(libelle = 'OP GU1') {
    return {
      libelle, roleFichiers: 'BO' as SharepointRoleFichiers, donnees: '' as '' | 'RELEVES',
      arboAuto: true, arboNiveaux: [] as string[], arboNouveauDossier: '', enabled: false, heuresExecution: '08:00', relanceMinutes: null as number | null, relanceFin: '18:00', rattrapageJours: 7,
      mailActif: true, mailProfils: [] as number[],
      folderUrl: '', folderName: '', filePattern: '', modelId: '', envValue: ''
    };
  }

  loadOpGu1(): void {
    this.service.opGu1Configs().pipe(takeUntil(this.destroy$), finalize(() => this.cdr.markForCheck())).subscribe({
      next: list => {
        this.opgu1Configs = list || [];
        this.opgu1Loaded = true;
      },
      error: () => { this.opgu1Loaded = true; /* onglets facultatifs */ }
    });
    this.service.opGu1Profils().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.opgu1Profils = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* liste facultative */ }
    });
    this.service.opGu1Models().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.opgu1Models = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* liste facultative */ }
    });
  }

  /** Nouvel onglet du regroupement affiché : le premier onglet banque s'appelle « OP GU1 ». */
  newOpGu1(): void {
    this.selectTab('new');
    const libelle = this.isTransaction ? this.t('opgu1.newTabName')
      : (this.groupConfigs.length ? this.t('opgu1.newTabName') : 'OP GU1');
    this.opgu1Form = this.emptyOpGu1Form(libelle);
    if (this.isTransaction) this.opgu1Form.mailActif = false;
  }

  /** Crée les onglets TRXGU1, USSDGU1 et PARTENAIRE du groupe transaction. */
  createTransactionDefaults(): void {
    this.creatingDefaults = true;
    this.service.createTransactionDefaults().pipe(takeUntil(this.destroy$), finalize(() => {
      this.creatingDefaults = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: list => {
        (list || []).forEach(c => this.upsertOpGu1(c, false));
        const first = this.groupConfigs[0];
        if (first) this.selectTab(first.id);
        this.popupService.showSuccess(this.t('transaction.defaultsCreated', { n: (list || []).length }));
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  loadOpGu1History(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.service.opGu1History(id).pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        if (this.opgu1Config?.id === id) {
          this.opgu1History = list || [];
          this.opgu1HistoryPage = 1;
        }
        this.cdr.markForCheck();
      },
      error: () => { /* historique facultatif */ }
    });
  }

  // ------------------------------------------------------------ Jours déjà chargés (marqueurs)

  opgu1Chargements: SharepointOpGu1Chargement[] = [];
  chargementsSelection = new Set<number>();
  chargementsBusy = false;
  /** Nombre de jours affichés avant « Afficher plus ». */
  chargementsVisibles = 20;

  get chargementsAffiches(): SharepointOpGu1Chargement[] {
    return this.opgu1Chargements.slice(0, this.chargementsVisibles);
  }

  get tousChargementsAffichesCoches(): boolean {
    const vus = this.chargementsAffiches;
    return vus.length > 0 && vus.every(c => this.chargementsSelection.has(c.id));
  }

  loadOpGu1Chargements(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.service.opGu1Chargements(id).pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        if (this.opgu1Config?.id === id) {
          this.opgu1Chargements = list || [];
          const ids = new Set(this.opgu1Chargements.map(c => c.id));
          this.chargementsSelection.forEach(s => { if (!ids.has(s)) this.chargementsSelection.delete(s); });
        }
        this.cdr.markForCheck();
      },
      error: () => { /* liste facultative */ }
    });
  }

  toggleChargement(id: number, checked: boolean): void {
    if (checked) this.chargementsSelection.add(id); else this.chargementsSelection.delete(id);
  }

  toggleTousChargements(checked: boolean): void {
    this.chargementsAffiches.forEach(c => this.toggleChargement(c.id, checked));
  }

  /** Supprime les marqueurs choisis (ou un seul) après confirmation : ces jours seront retraités. */
  async supprimerChargements(ids?: number[]): Promise<void> {
    const cfg = this.opgu1Config;
    const choix = ids ?? Array.from(this.chargementsSelection);
    if (!cfg || !choix.length) return;
    const lignes = this.opgu1Chargements.filter(c => choix.includes(c.id));
    const detail = lignes.slice(0, 8).map(c => c.jour.split('-').reverse().join('/') + ' ' + c.pays).join(', ')
      + (lignes.length > 8 ? '…' : '');
    if (!(await this.popupService.showConfirm(this.t('opgu1.chargements.confirmDelete', { n: choix.length, detail })))) return;
    this.chargementsBusy = true;
    this.service.deleteOpGu1Chargements(cfg.id, choix).pipe(takeUntil(this.destroy$), finalize(() => {
      this.chargementsBusy = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: res => {
        choix.forEach(id => this.chargementsSelection.delete(id));
        this.popupService.showSuccess(this.t('opgu1.chargements.deleted', { n: res?.deleted ?? choix.length }));
        this.loadOpGu1Chargements();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  private applyOpGu1Form(cfg: SharepointOpGu1Config | null): void {
    if (!cfg) {
      this.opgu1Form = this.emptyOpGu1Form();
      return;
    }
    this.opgu1Form = {
      libelle: cfg.libelle || 'OP GU1',
      roleFichiers: cfg.roleFichiers || 'BO',
      donnees: (cfg.donnees === 'RELEVES' ? 'RELEVES' : '') as '' | 'RELEVES',
      arboAuto: !cfg.arborescence,
      arboNiveaux: (cfg.arborescence || '').split('/').filter(n => !!n),
      arboNouveauDossier: '',
      enabled: cfg.enabled,
      heuresExecution: cfg.heuresExecution || '08:00',
      relanceMinutes: cfg.relanceMinutes ?? null,
      relanceFin: cfg.relanceFin || '18:00',
      rattrapageJours: cfg.rattrapageJours ?? 7,
      mailActif: cfg.mailActif !== false,
      mailProfils: [...(cfg.mailProfils || [])],
      folderUrl: cfg.folderUrl || '',
      folderName: cfg.folderName || '',
      filePattern: cfg.filePattern || '',
      modelId: cfg.modelId || '',
      envValue: cfg.envValue || ''
    };
  }

  /** Remplace (ou ajoute) un onglet dans la liste et l'affiche. */
  private upsertOpGu1(cfg: SharepointOpGu1Config, select: boolean): void {
    const idx = this.opgu1Configs.findIndex(c => c.id === cfg.id);
    if (idx >= 0) this.opgu1Configs[idx] = cfg; else this.opgu1Configs = [...this.opgu1Configs, cfg];
    if (select) this.selectTab(cfg.id);
    else if (this.opgu1Config?.id === cfg.id) this.opgu1Config = cfg;
  }

  /** Modèle trouvé automatiquement (option « par défaut » de la liste). */
  get opgu1DefaultModel(): SharepointOpGu1ModelOption | undefined {
    return this.opgu1Models.find(m => m.parDefaut);
  }

  /** Modèle sélectionné dans le formulaire (ou modèle par défaut). */
  get opgu1SelectedModel(): SharepointOpGu1ModelOption | undefined {
    const id = this.opgu1Form.modelId;
    return id ? this.opgu1Models.find(m => m.modelId === id) : this.opgu1DefaultModel;
  }

  // ------------------------------------------------ Arborescence des dossiers

  readonly arboTous = ARBO_NIVEAUX;

  /** Passe en arborescence configurée : part du rangement par défaut du type d'onglet. */
  toggleArboAuto(auto: boolean): void {
    this.opgu1Form.arboAuto = auto;
    if (!auto && !this.opgu1Form.arboNiveaux.length) this.opgu1Form.arboNiveaux = this.arboParDefaut();
  }

  arboParDefaut(): string[] {
    if (this.isTransaction) return this.opgu1Form.roleFichiers === 'PARTENAIRE' ? ['PAYS', 'SERVICE', 'ENV', 'MOIS'] : ['PAYS', 'ENV', 'MOIS'];
    return this.opgu1Form.donnees === 'RELEVES' ? ['PAYS', 'MOIS'] : ['ENV', 'PAYS', 'MOIS'];
  }

  get arboAbsents(): ArboNiveau[] {
    // Numéro de compte : onglets d'opérations bancaires seulement (pays › compte › mois)
    return ARBO_NIVEAUX.filter(n => !this.opgu1Form.arboNiveaux.includes(n) && (n !== 'COMPTE' || !this.isTransaction));
  }

  /** Nom d'un dossier fixe, null pour un niveau variable (pays, service, environnement, compte, mois). */
  arboDossierFixe(n: string): string | null {
    return n.startsWith(ARBO_DOSSIER) ? n.substring(ARBO_DOSSIER.length) : null;
  }

  /** Ajoute un niveau avant le mois. */
  ajouterNiveau(n: ArboNiveau): void {
    const l = [...this.opgu1Form.arboNiveaux];
    const mois = l.indexOf('MOIS');
    l.splice(mois < 0 ? l.length : mois, 0, n);
    this.opgu1Form.arboNiveaux = l;
  }

  /** Nom saisi pour un nouveau dossier fixe : refusé s'il est vide ou contient un caractère interdit. */
  get arboNomDossierInvalide(): boolean {
    const nom = this.opgu1Form.arboNouveauDossier.trim();
    return !!nom && (nom.length > 100 || ARBO_NOM_INVALIDE.test(nom));
  }

  /** Ajoute un dossier au nom fixe juste avant le fichier ; il se déplace ensuite comme les autres niveaux. */
  ajouterDossierFixe(): void {
    const nom = this.opgu1Form.arboNouveauDossier.trim();
    if (!nom || this.arboNomDossierInvalide) return;
    this.opgu1Form.arboNiveaux = [...this.opgu1Form.arboNiveaux, ARBO_DOSSIER + nom];
    this.opgu1Form.arboNouveauDossier = '';
  }

  retirerNiveau(i: number): void {
    this.opgu1Form.arboNiveaux = this.opgu1Form.arboNiveaux.filter((_, k) => k !== i);
  }

  deplacerNiveau(i: number, sens: -1 | 1): void {
    const l = [...this.opgu1Form.arboNiveaux];
    const j = i + sens;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    this.opgu1Form.arboNiveaux = l;
  }

  /** Onglet partenaire : pays et service obligatoires dans l'arborescence. */
  get arboPartenaireIncomplet(): boolean {
    const f = this.opgu1Form;
    return !f.arboAuto && this.isTransaction && f.roleFichiers === 'PARTENAIRE'
      && !(f.arboNiveaux.includes('PAYS') && f.arboNiveaux.includes('SERVICE'));
  }

  /** Après le mois, seuls des dossiers au nom fixe (le pays, le service et l'environnement viennent avant). */
  get arboApresMoisInvalide(): boolean {
    const l = this.opgu1Form.arboNiveaux;
    const mois = l.indexOf('MOIS');
    return !this.opgu1Form.arboAuto && mois >= 0 && l.slice(mois + 1).some(n => !n.startsWith(ARBO_DOSSIER));
  }

  get arboInvalide(): boolean {
    return this.arboPartenaireIncomplet || this.arboApresMoisInvalide;
  }

  saveOpGu1(): void {
    const f = this.opgu1Form;
    const transaction = this.isTransaction;
    const req = {
      libelle: f.libelle.trim() || (transaction ? f.roleFichiers === 'PARTENAIRE' ? 'PARTENAIRE' : 'TRXGU1' : 'OP GU1'),
      groupe: this.groupe,
      roleFichiers: transaction ? f.roleFichiers : null,
      donnees: transaction || !f.donnees ? null : f.donnees,
      arborescence: f.arboAuto ? null
        : (f.arboNiveaux.includes('MOIS') ? f.arboNiveaux : [...f.arboNiveaux, 'MOIS']).join('/'),
      enabled: f.enabled,
      heuresExecution: f.heuresExecution,
      relanceMinutes: f.relanceMinutes,
      relanceFin: f.relanceMinutes ? (f.relanceFin || null) : null,
      rattrapageJours: Math.max(0, Math.min(31, Math.round(Number(f.rattrapageJours) || 0))),
      mailActif: f.mailActif,
      mailProfils: f.mailProfils,
      folderUrl: f.folderUrl.trim() || null,
      folderName: f.folderName.trim() || null,
      filePattern: f.filePattern.trim() || null,
      modelId: transaction ? null : (f.modelId || null),
      envValue: transaction ? null : (f.envValue.trim() || null)
    };
    const id = this.opgu1Config?.id;
    const call = id == null ? this.service.createOpGu1(req) : this.service.updateOpGu1(id, req);
    this.opgu1Saving = true;
    call.pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Saving = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: cfg => {
        this.upsertOpGu1(cfg, id == null);
        if (id != null) this.applyOpGu1Form(cfg);
        this.popupService.showSuccess(this.t('configSaved'));
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  duplicateOpGu1(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.opgu1Busy = 'dup';
    this.service.duplicateOpGu1(id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: cfg => {
        this.upsertOpGu1(cfg, true);
        this.popupService.showSuccess(this.t('opgu1.duplicated', { libelle: cfg.libelle }));
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async deleteOpGu1(): Promise<void> {
    const cfg = this.opgu1Config;
    if (!cfg) {
      this.selectTab(this.firstTabOfGroup());
      return;
    }
    if (!(await this.popupService.showConfirm(this.t('opgu1.confirmDelete', { libelle: cfg.libelle })))) return;
    this.opgu1Busy = 'delete';
    this.service.deleteOpGu1(cfg.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.opgu1Configs = this.opgu1Configs.filter(c => c.id !== cfg.id);
        this.selectTab(this.firstTabOfGroup());
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  /** Premier onglet du regroupement affiché (Suivi OP pour les modèles banque). */
  private firstTabOfGroup(): 'suivi' | 'vide' | number {
    if (!this.isTransaction) return 'suivi';
    return this.groupConfigs[0]?.id ?? 'vide';
  }

  testOpGu1(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.opgu1Busy = 'test';
    this.service.testOpGu1(id, this.chosenDate).pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: report => this.opgu1Report = report,
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async runOpGu1(): Promise<void> {
    const cfg = this.opgu1Config;
    if (!cfg) return;
    const key = cfg.groupe === 'TRANSACTION' ? 'transaction.confirmRun'
      : cfg.destination === 'DOSSIER_SURVEILLE' ? 'opgu1.confirmRunFolder' : 'opgu1.confirmRun';
    const date = this.chosenDate;
    const message = this.t(key) + (date ? ' ' + this.t('opgu1.confirmDate', { date: date.split('-').reverse().join('/') }) : '');
    if (!(await this.popupService.showConfirm(message))) return;
    this.opgu1Busy = 'run';
    this.service.runOpGu1(cfg.id, date).pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Busy = null;
      this.loadOpGu1History();
      this.loadOpGu1Chargements();
      this.service.opGu1Configs().pipe(takeUntil(this.destroy$)).subscribe({
        next: list => {
          const fresh = (list || []).find(c => c.id === cfg.id);
          if (fresh) this.upsertOpGu1(fresh, false);
          this.cdr.markForCheck();
        },
        error: () => { /* rafraîchissement facultatif */ }
      });
      this.cdr.markForCheck();
    })).subscribe({
      next: report => this.opgu1Report = report,
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  closeOpGu1Report(): void {
    this.opgu1Report = null;
  }

  /** Icône d'un onglet de chargement. */
  tabIcon(c: SharepointOpGu1Config): string {
    if (c.groupe === 'TRANSACTION') return c.roleFichiers === 'PARTENAIRE' ? 'fa-handshake' : 'fa-receipt';
    return c.destination === 'DOSSIER_SURVEILLE' ? 'fa-folder-open' : 'fa-building-columns';
  }

  /** Clé de traduction de la destination des fichiers d'un onglet. */
  destinationLabel(c: SharepointOpGu1Config): string {
    if (c.destination === 'DRIVE_BO') return 'CFG.sharepoint.transaction.destBo';
    if (c.groupe === 'TRANSACTION') return 'CFG.sharepoint.transaction.destPartner';
    if (c.destination === 'RELEVES') return 'CFG.sharepoint.opgu1.destReleves';
    return c.destination === 'DOSSIER_SURVEILLE' ? 'CFG.sharepoint.opgu1.destFolder' : 'CFG.sharepoint.opgu1.destBank';
  }

  /** Libellé d'un intervalle de relance. */
  relanceLabel(m: number | null): string {
    if (!m) return this.t('opgu1.retryNone');
    return m < 60 ? this.t('opgu1.retryMinutes', { n: m }) : this.t('opgu1.retryHours', { n: m / 60 });
  }

  /** Profil destinataire coché : choisi explicitement, ou par défaut quand aucun n'est choisi. */
  isMailProfil(p: SharepointOpGu1ProfilOption): boolean {
    const ids = this.opgu1Form.mailProfils;
    return ids.length ? ids.includes(p.id) : p.parDefaut;
  }

  toggleMailProfil(p: SharepointOpGu1ProfilOption, checked: boolean): void {
    const f = this.opgu1Form;
    // Première modification : on part des profils par défaut affichés cochés
    let ids = f.mailProfils.length ? [...f.mailProfils] : this.opgu1Profils.filter(x => x.parDefaut).map(x => x.id);
    ids = checked ? Array.from(new Set([...ids, p.id])) : ids.filter(id => id !== p.id);
    f.mailProfils = ids;
  }

  /** Dates yyyy-MM-dd affichées jj/MM, séparées par des virgules. */
  joursLabel(jours: string[] | null | undefined): string {
    return (jours || []).map(j => j.length >= 10 ? `${j.slice(8, 10)}/${j.slice(5, 7)}` : j).join(', ');
  }

  /** Libellé du déclencheur d'une exécution. */
  triggerLabel(d: string): string {
    if (d === 'AUTO') return this.t('triggerAuto');
    if (d === 'RELANCE') return this.t('opgu1.triggerRetry');
    return this.t('triggerManual');
  }
}

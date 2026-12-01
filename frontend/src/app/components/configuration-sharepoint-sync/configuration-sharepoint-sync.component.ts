import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, finalize, takeUntil } from 'rxjs';
import {
  SharepointOpGu1Config,
  SharepointOpGu1ModelOption, SharepointOpGu1ProfilOption,
  SharepointOpGu1RunReport,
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
 */
@Component({
  selector: 'app-configuration-sharepoint-sync',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './configuration-sharepoint-sync.component.html',
  styleUrls: ['./configuration-sharepoint-sync.component.scss']
})
export class ConfigurationSharepointSyncComponent implements OnInit, OnDestroy {

  private destroy$ = new Subject<void>();

  /** Onglet affiché : Suivi OP, un onglet de chargement (id) ou un nouvel onglet pas encore enregistré. */
  tab: 'suivi' | 'new' | number = 'suivi';

  /** Intervalles de relance proposés (minutes ; null = pas de relance). */
  readonly relanceOptions: (number | null)[] = [null, 15, 30, 60, 120, 180, 240];

  /** Date du jour (onglet « complet aujourd'hui »). */
  readonly today = new Date();

  config: SharepointSyncConfig | null = null;
  form = { enabled: false, heuresExecution: '08:00', azureTenantId: '', clientId: '', clientSecret: '' };

  sources: SharepointSyncSource[] = [];
  history: SharepointSyncRun[] = [];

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
    return this.tab !== 'suivi';
  }

  selectTab(tab: 'suivi' | 'new' | number): void {
    this.tab = tab;
    this.opgu1Report = null;
    this.opgu1History = [];
    if (tab === 'suivi') return;
    if (tab === 'new') {
      this.opgu1Config = null;
      this.applyOpGu1Form(null);
      return;
    }
    const cfg = this.opgu1Configs.find(c => c.id === tab) || null;
    this.opgu1Config = cfg;
    this.applyOpGu1Form(cfg);
    this.loadOpGu1History();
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
    this.service.testSource(s.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: report => this.reports = [report],
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  runSource(s: SharepointSyncSource): void {
    this.busy = 'run-' + s.id;
    this.service.runSource(s.id).pipe(takeUntil(this.destroy$), finalize(() => this.afterRun()))
      .subscribe({
        next: reports => this.reports = reports || [],
        error: err => this.popupService.showError(this.errorMessage(err))
      });
  }

  runAll(): void {
    this.busy = 'all';
    this.service.runAll().pipe(takeUntil(this.destroy$), finalize(() => this.afterRun()))
      .subscribe({
        next: reports => this.reports = reports || [],
        error: err => this.popupService.showError(this.errorMessage(err))
      });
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
      libelle, enabled: false, heuresExecution: '08:00', relanceMinutes: null as number | null, relanceFin: '18:00', rattrapageJours: 7,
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

  /** Nouvel onglet : le premier s'appelle « OP GU1 ». */
  newOpGu1(): void {
    this.selectTab('new');
    this.opgu1Form = this.emptyOpGu1Form(this.opgu1Configs.length ? this.t('opgu1.newTabName') : 'OP GU1');
  }

  loadOpGu1History(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.service.opGu1History(id).pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        if (this.opgu1Config?.id === id) this.opgu1History = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* historique facultatif */ }
    });
  }

  private applyOpGu1Form(cfg: SharepointOpGu1Config | null): void {
    if (!cfg) {
      this.opgu1Form = this.emptyOpGu1Form();
      return;
    }
    this.opgu1Form = {
      libelle: cfg.libelle || 'OP GU1',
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

  saveOpGu1(): void {
    const f = this.opgu1Form;
    const req = {
      libelle: f.libelle.trim() || 'OP GU1',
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
      modelId: f.modelId || null,
      envValue: f.envValue.trim() || null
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
      this.selectTab(this.opgu1Configs[0]?.id ?? 'suivi');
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
        this.selectTab(this.opgu1Configs[0]?.id ?? 'suivi');
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  testOpGu1(): void {
    const id = this.opgu1Config?.id;
    if (id == null) return;
    this.opgu1Busy = 'test';
    this.service.testOpGu1(id).pipe(takeUntil(this.destroy$), finalize(() => {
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
    const key = cfg.destination === 'DOSSIER_SURVEILLE' ? 'opgu1.confirmRunFolder' : 'opgu1.confirmRun';
    if (!(await this.popupService.showConfirm(this.t(key)))) return;
    this.opgu1Busy = 'run';
    this.service.runOpGu1(cfg.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.opgu1Busy = null;
      this.loadOpGu1History();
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

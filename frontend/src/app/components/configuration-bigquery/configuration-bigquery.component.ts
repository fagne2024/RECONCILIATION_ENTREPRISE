import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, finalize, takeUntil } from 'rxjs';
import {
  BigQueryConfig,
  BigQueryDriveDestination,
  BigQueryDryRun,
  BigQueryExtract,
  BigQueryQuery,
  BigQueryModele,
  BigQueryQueryRequest,
  BigQueryService
} from '../../services/bigquery.service';
import { PopupService } from '../../services/popup.service';

/**
 * Configuration > BigQuery.
 *
 * <p>Compte de service Google (clé JSON), projet, heures de préparation automatique des
 * extractions de la veille, sous-dossier des fichiers partenaires et requêtes dont le résultat
 * sert de fichier BO dans le Lanceur (réconciliation magique). Comme pour la synchronisation
 * SharePoint, une requête peut déposer son résultat sur le drive (onglet « Modèles transaction ») ;
 * chaque extraction se télécharge ou se (re)dépose sur le drive depuis l'historique.</p>
 */
@Component({
  selector: 'app-configuration-bigquery',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './configuration-bigquery.component.html',
  styleUrls: ['../configuration-sharepoint-sync/configuration-sharepoint-sync.component.scss', './configuration-bigquery.component.scss']
})
export class ConfigurationBigqueryComponent implements OnInit, OnDestroy {

  private destroy$ = new Subject<void>();

  config: BigQueryConfig | null = null;
  form = {
    enabled: false,
    heuresExecution: '06:00',
    projectId: '',
    location: '',
    serviceAccountJson: '',
    partnerSubfolder: 'partenaires',
    maxRows: 1000000
  };

  queries: BigQueryQuery[] = [];
  /** Onglets « Modèles transaction » de la synchronisation SharePoint. */
  destinations: BigQueryDriveDestination[] = [];
  history: BigQueryExtract[] = [];
  /** Modèles applicables au résultat d'une requête. */
  modeles: BigQueryModele[] = [];
  editing: (BigQueryQueryRequest & { id: number | null }) | null = null;

  dryRunDate = ConfigurationBigqueryComponent.yesterday();
  dryRunResult: (BigQueryDryRun & { libelle: string }) | null = null;

  loading = false;
  savingConfig = false;
  savingQuery = false;
  testingConnexion = false;
  busy: string | null = null;

  constructor(
    private service: BigQueryService,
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

  private static yesterday(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant('CFG.bigquery.' + key, params);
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
    this.loadQueries();
    this.loadHistory();
    this.service.driveDestinations().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.destinations = list || [];
        this.cdr.markForCheck();
      },
      error: () => { /* destinations drive facultatives */ }
    });
    this.service.modeles().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.modeles = list || [];
        this.cdr.markForCheck();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  private applyConfig(cfg: BigQueryConfig): void {
    this.config = cfg;
    this.form = {
      enabled: cfg.enabled,
      heuresExecution: cfg.heuresExecution || '06:00',
      projectId: cfg.projectId || '',
      location: cfg.location || '',
      serviceAccountJson: '',
      partnerSubfolder: cfg.partnerSubfolder || 'partenaires',
      maxRows: cfg.maxRows || 1000000
    };
  }

  loadQueries(): void {
    this.service.listQueries().pipe(takeUntil(this.destroy$)).subscribe({
      next: list => {
        this.queries = list || [];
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

  onKeyFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      this.form.serviceAccountJson = String(reader.result || '');
      this.cdr.markForCheck();
    };
    reader.readAsText(file);
  }

  saveConfig(): void {
    this.savingConfig = true;
    this.service.saveConfig({
      enabled: this.form.enabled,
      heuresExecution: this.form.heuresExecution,
      projectId: this.form.projectId.trim() || null,
      location: this.form.location.trim() || null,
      serviceAccountJson: this.form.serviceAccountJson.trim() || null,
      partnerSubfolder: this.form.partnerSubfolder,
      maxRows: Number(this.form.maxRows)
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

  async clearKey(): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmClearKey')))) return;
    this.savingConfig = true;
    this.service.saveConfig({
      enabled: false,
      heuresExecution: this.form.heuresExecution,
      projectId: this.form.projectId.trim() || null,
      location: this.form.location.trim() || null,
      effacerCle: true,
      partnerSubfolder: this.form.partnerSubfolder,
      maxRows: Number(this.form.maxRows)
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

  // ------------------------------------------------------------ Requêtes

  newQuery(): void {
    this.editing = {
      id: null,
      libelle: '',
      sqlText: 'SELECT *\nFROM `projet.dataset.transactions`\nWHERE DATE(date_transaction) = @date',
      boFilePrefix: 'TRXBO',
      enabled: true,
      modelId: null,
      driveOngletId: null,
      drivePays: null,
      driveEnv: null,
      driveService: null,
      driveAuto: true
    };
  }

  editQuery(q: BigQueryQuery): void {
    this.editing = {
      id: q.id, libelle: q.libelle, sqlText: q.sqlText, boFilePrefix: q.boFilePrefix, enabled: q.enabled,
      modelId: q.modelId ?? null,
      driveOngletId: q.driveOngletId ?? null,
      drivePays: q.drivePays ?? null,
      driveEnv: q.driveEnv ?? null,
      driveService: q.driveService ?? null,
      driveAuto: q.driveOngletId != null ? !!q.driveAuto : true
    };
  }

  modele(id: string | null | undefined): BigQueryModele | undefined {
    return id ? this.modeles.find(m => m.id === id) : undefined;
  }

  /** Préfixe reconnu par le motif d'un modèle : *TRXGU1*.csv → TRXGU1 (même règle que le serveur). */
  static prefixeDuModele(motif: string | null | undefined): string | null {
    const p = (motif || '').replace(/\.(csv|xlsx?|txt)$/i, '').replace(/[*?]/g, '').replace(/[^A-Za-z0-9_-]/g, '');
    return p ? p.toUpperCase() : null;
  }

  /**
   * Choix du modèle : le nom du fichier suit le modèle (ex. TRXGU1_BQ_aaaammjj.csv) et, sans
   * destination drive, l'onglet « Modèles transaction » du même nom est proposé avec le dépôt
   * automatique (reste à choisir le pays / l'environnement).
   */
  onModeleChange(): void {
    if (!this.editing) return;
    const prefixe = ConfigurationBigqueryComponent.prefixeDuModele(this.modele(this.editing.modelId)?.filePattern);
    if (!prefixe) return;
    this.editing.boFilePrefix = prefixe;
    if (this.editing.driveOngletId == null) {
      const onglet = this.ongletDuModele(prefixe);
      if (onglet) {
        this.editing.driveOngletId = onglet.id;
        this.editing.driveAuto = true;
      }
    }
  }

  /** Onglet BO du drive dont le dossier (ou le libellé) porte le nom du modèle : TRXGU1, USSDGU1… */
  ongletDuModele(prefixe: string): BigQueryDriveDestination | undefined {
    const p = prefixe.toUpperCase();
    return this.destinations.find(d => d.roleFichiers === 'BO'
      && ((d.dossier || '').toUpperCase() === p || (d.libelle || '').toUpperCase() === p));
  }

  /** Sans @date, les extractions J et J-1 renverraient les mêmes lignes. */
  sansParametreDate(sql: string | null | undefined): boolean {
    return !!sql && !/@date\b/i.test(sql);
  }

  destination(id: number | null | undefined): BigQueryDriveDestination | undefined {
    return id == null ? undefined : this.destinations.find(d => d.id === id);
  }

  /** L'onglet choisi range des fichiers partenaires (pays et service obligatoires). */
  get editingPartenaire(): boolean {
    return this.destination(this.editing?.driveOngletId)?.roleFichiers === 'PARTENAIRE';
  }

  /** Destination drive d'une requête, pour le tableau : onglet › pays › service › environnement. */
  driveLabel(q: BigQueryQuery): string | null {
    if (q.driveOngletId == null) return null;
    const d = this.destination(q.driveOngletId);
    return [d?.libelle || '#' + q.driveOngletId, q.drivePays, q.driveService, q.driveEnv].filter(Boolean).join(' › ');
  }

  cancelEdit(): void {
    this.editing = null;
  }

  saveQuery(): void {
    if (!this.editing) return;
    const { id, ...form } = this.editing;
    const clean = (v: string | null) => (v || '').trim() || null;
    const req: BigQueryQueryRequest = {
      ...form,
      drivePays: clean(form.drivePays),
      driveEnv: clean(form.driveEnv),
      driveService: this.editingPartenaire ? clean(form.driveService) : null
    };
    this.savingQuery = true;
    const call = id == null ? this.service.createQuery(req) : this.service.updateQuery(id, req);
    call.pipe(takeUntil(this.destroy$), finalize(() => {
      this.savingQuery = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.editing = null;
        this.loadQueries();
      },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  async deleteQuery(q: BigQueryQuery): Promise<void> {
    if (!(await this.popupService.showConfirm(this.t('confirmDelete', { libelle: q.libelle })))) return;
    this.busy = 'delete-' + q.id;
    this.service.deleteQuery(q.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => this.loadQueries(),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  dryRun(q: BigQueryQuery): void {
    this.busy = 'dry-' + q.id;
    this.service.dryRun(q.id, this.dryRunDate || null).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: res => this.dryRunResult = { ...res, libelle: q.libelle },
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  /** Exécute la requête maintenant pour la date choisie (récupération des données, dépôt drive si prévu). */
  extractNow(q: BigQueryQuery): void {
    this.busy = 'run-' + q.id;
    this.service.configExtractNow(q.id, this.dryRunDate || null).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.loadHistory();
      this.cdr.markForCheck();
    })).subscribe({
      next: e => this.reportExtract(e),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  private reportExtract(e: BigQueryExtract): void {
    if (e.status !== 'OK') {
      this.popupService.showError(e.message || this.t('extractFailed'));
    } else if (e.driveStatus === 'ERREUR') {
      this.popupService.showWarning(this.t('extractDriveKo', { rows: e.rowCount, message: e.driveMessage || '' }));
    } else if (e.driveStatus === 'OK') {
      this.popupService.showSuccess(this.t('extractDriveOk', { rows: e.rowCount, path: e.driveChemin || '' }));
    } else {
      this.popupService.showSuccess(e.message || this.t('extractOk', { rows: e.rowCount, file: e.fileName }));
    }
  }

  /** Télécharge les données d'une extraction (CSV « ; »). */
  downloadExtract(h: BigQueryExtract): void {
    if (!h.fileName) return;
    this.busy = 'dl-' + h.id;
    this.service.configExtractFile(h.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.cdr.markForCheck();
    })).subscribe({
      next: blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = h.fileName || 'extraction.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      error: () => this.popupService.showError(this.t('downloadFailed'))
    });
  }

  /** Dépose (ou redépose) une extraction réussie sur le drive. */
  depositExtract(h: BigQueryExtract): void {
    this.busy = 'drive-' + h.id;
    this.service.configDepositExtract(h.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.busy = null;
      this.loadHistory();
      this.cdr.markForCheck();
    })).subscribe({
      next: e => e.driveStatus === 'OK'
        ? this.popupService.showSuccess(this.t('driveDone', { path: e.driveChemin || '' }))
        : this.popupService.showError(e.driveMessage || this.t('errUnknown')),
      error: err => this.popupService.showError(this.errorMessage(err))
    });
  }

  /** L'extraction peut être déposée : réussie, avec lignes, et sa requête a une destination drive. */
  canDeposit(h: BigQueryExtract): boolean {
    const q = this.queries.find(x => x.id === h.queryId);
    return h.status === 'OK' && !!h.fileName && !!q && q.driveOngletId != null;
  }

  formatBytes(bytes: number | null | undefined): string {
    if (!bytes) return '0 o';
    const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  get anyBusy(): boolean {
    return this.busy !== null;
  }

  close(): void {
    this.location.back();
  }
}

import { Component, EventEmitter, Input, OnDestroy, OnInit, Output, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, firstValueFrom, forkJoin, of } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';
import {
  BigQueryLauncherQuery,
  BigQueryPartnerFile,
  BigQueryReadyExtract,
  BigQueryService,
  DriveFile,
  DriveListing
} from '../../services/bigquery.service';
import { PopupService } from '../../services/popup.service';

interface SelectablePartnerFile extends BigQueryPartnerFile {
  selected: boolean;
}

/** Fichiers du drive d'un pays : BO au choix (un par environnement) et partenaires à cocher. */
interface DriveGroupe {
  pays: string;
  bo: DriveFile[];
  boJeton: string | null;
  partenaires: (DriveFile & { selected: boolean })[];
}

/** Fichiers prêts pour une réconciliation : BO issu de BigQuery + fichiers partenaires du dossier. */
export interface BigQueryLaunchFiles {
  boFile: File | null;
  partnerFiles: File[];
  launch: boolean;
  /** Modèle reconnu par le serveur pour chaque fichier (nom du fichier → nom du modèle), source drive. */
  modelNames?: Record<string, string>;
}

/**
 * Sources automatiques de la réconciliation magique (Lanceur) : BigQuery et SharePoint.
 *
 * <p>Propose les fichiers du drive SharePoint (Modèles transaction : BO TRXGU1, USSDGU1… et
 * partenaires, lus directement pour une date, bruts ou déjà traités), les extractions BigQuery
 * préparées automatiquement (la veille), une extraction à l'instant T pour une date choisie et les
 * fichiers partenaires du dossier surveillé. Masqué sans requête BigQuery ni onglet transaction.</p>
 */
@Component({
  selector: 'app-bigquery-source',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './bigquery-source.component.html',
  styleUrls: ['./bigquery-source.component.scss']
})
export class BigquerySourceComponent implements OnInit, OnDestroy {

  /** Fichiers à placer dans la fenêtre (et lancement immédiat si {@code launch}). */
  @Output() filesReady = new EventEmitter<BigQueryLaunchFiles>();
  /** Date (aaaa-mm-jj) et pays du lien « réconciliation prête » : recherche lancée à l'ouverture. */
  @Input() driveDate: string | null = null;
  @Input() drivePays: string | null = null;
  /**
   * Mode assisté : un seul fichier partenaire à la fois (choix unique) et pas de lancement en un
   * clic ; les fichiers choisis remplissent les emplacements BO / partenaire de l'écran.
   */
  @Input() assisted = false;
  /** Section repliée à l'ouverture (l'utilisateur la déplie au besoin). */
  @Input() replieParDefaut = false;

  private destroy$ = new Subject<void>();

  available = false;
  queries: BigQueryLauncherQuery[] = [];
  extracts: BigQueryReadyExtract[] = [];
  partnerFiles: SelectablePartnerFile[] = [];
  partnerError: string | null = null;
  /** Source « Drive » disponible (onglets Modèles transaction avec un lien). */
  driveActif = false;
  driveJour = BigquerySourceComponent.yesterday();
  drivePaysFiltre = '';
  driveLoading = false;
  driveListing: DriveListing | null = null;
  driveGroupes: DriveGroupe[] = [];
  driveErreur: string | null = null;

  selectedQueryId: number | null = null;
  date = BigquerySourceComponent.yesterday();

  extracting = false;
  loadingFiles = false;
  /** Extraction en cours de dépôt sur le drive. */
  depositing: number | null = null;
  expanded = true;

  constructor(
    private service: BigQueryService,
    private popupService: PopupService,
    private translate: TranslateService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.expanded = !this.replieParDefaut;
    if (this.driveDate) this.driveJour = this.driveDate;
    if (this.drivePays) this.drivePaysFiltre = this.drivePays.toUpperCase();
    this.refresh();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private static yesterday(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant('LNC.bq.' + key, params);
  }

  private errorMessage(err: any): string {
    return err?.error?.error || err?.error?.message || err?.message || this.t('errUnknown');
  }

  refresh(): void {
    forkJoin({
      queries: this.service.launcherQueries().pipe(catchError(() => of([] as BigQueryLauncherQuery[]))),
      extracts: this.service.readyExtracts().pipe(catchError(() => of([] as BigQueryReadyExtract[]))),
      drive: this.service.driveActif().pipe(catchError(() => of({ actif: false })))
    }).pipe(takeUntil(this.destroy$)).subscribe(({ queries, extracts, drive }) => {
      this.queries = queries || [];
      this.extracts = extracts || [];
      const premierAffichage = !this.driveActif && !!drive?.actif;
      this.driveActif = !!drive?.actif;
      this.available = this.queries.length > 0 || this.driveActif;
      if (this.selectedQueryId == null && this.queries.length) this.selectedQueryId = this.queries[0].id;
      if (this.queries.length) this.loadPartnerFiles();
      if (premierAffichage && this.driveDate) this.chercherDrive();
      this.cdr.markForCheck();
    });
  }

  loadPartnerFiles(): void {
    this.service.partnerFiles().pipe(takeUntil(this.destroy$)).subscribe({
      next: files => {
        const since = this.extractDate();
        this.partnerFiles = (files || []).map(f => ({
          ...f,
          // Présélection : fichiers déposés depuis la date des opérations extraites (aucune en
          // mode assisté, où l'utilisateur choisit son unique fichier partenaire)
          selected: !this.assisted && (!since || (f.lastModified || '').slice(0, 10) >= since)
        }));
        this.partnerError = null;
        this.cdr.markForCheck();
      },
      error: err => {
        this.partnerFiles = [];
        this.partnerError = this.errorMessage(err);
        this.cdr.markForCheck();
      }
    });
  }

  /** Date des opérations de l'extraction la plus récente (aaaa-mm-jj). */
  private extractDate(): string | null {
    const dates = this.extracts.map(e => e.dateParam).filter(Boolean).sort();
    return dates.length ? dates[dates.length - 1] : null;
  }

  get selectedPartnerCount(): number {
    return this.partnerFiles.filter(f => f.selected).length;
  }

  toggleAll(value: boolean): void {
    this.partnerFiles.forEach(f => f.selected = value);
  }

  /** Mode assisté : cocher un fichier partenaire décoche les autres (un seul partenaire). */
  choisirPartenaire(f: { selected: boolean }, liste: { selected: boolean }[]): void {
    if (this.assisted && f.selected) {
      liste.forEach(autre => { if (autre !== f) autre.selected = false; });
    }
    this.cdr.markForCheck();
  }

  /** Extraction à l'instant T, puis utilisation comme fichier BO. */
  async extractNow(): Promise<void> {
    if (this.selectedQueryId == null) return;
    this.extracting = true;
    this.cdr.markForCheck();
    try {
      const extract = await firstValueFrom(this.service.extractNow(this.selectedQueryId, this.date || null));
      if (extract.status !== 'OK' || !extract.fileName) {
        this.popupService.showError(extract.message || this.t('extractFailed'));
        return;
      }
      if (!extract.rowCount) {
        this.popupService.showWarning(extract.message || this.t('noRows'));
      }
      if (extract.driveStatus === 'ERREUR') {
        this.popupService.showWarning(this.t('driveDepositKo', { message: extract.driveMessage || '' }));
      }
      this.refresh();
      const file = await firstValueFrom(this.service.extractFile(extract.id, extract.fileName));
      this.filesReady.emit({ boFile: file, partnerFiles: [], launch: false, modelNames: this.modeleDuFichier(file, extract.modeleNom) });
    } catch (err) {
      this.popupService.showError(this.errorMessage(err));
    } finally {
      this.extracting = false;
      this.cdr.markForCheck();
    }
  }

  /** Fichier déjà traité par le modèle de sa requête : ce modèle est utilisé pour la réconciliation. */
  private modeleDuFichier(file: File, modeleNom: string | null | undefined): Record<string, string> | undefined {
    return modeleNom ? { [file.name]: modeleNom } : undefined;
  }

  async useExtract(e: BigQueryReadyExtract, launch = false): Promise<void> {
    this.loadingFiles = true;
    this.cdr.markForCheck();
    try {
      const boFile = await firstValueFrom(this.service.extractFile(e.extractId, e.fileName));
      const modelNames = this.modeleDuFichier(boFile, e.modeleNom);
      const partnerFiles = launch ? await this.downloadSelectedPartners() : [];
      if (launch && !partnerFiles.length) {
        this.popupService.showWarning(this.t('noPartnerSelected'));
        this.filesReady.emit({ boFile, partnerFiles: [], launch: false, modelNames });
        return;
      }
      this.filesReady.emit({ boFile, partnerFiles, launch, modelNames });
    } catch (err) {
      this.popupService.showError(this.errorMessage(err));
    } finally {
      this.loadingFiles = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Dépose l'extraction sur le drive SharePoint (destination de sa requête) : elle est ensuite
   * proposée par la source « Drive » ci-dessus, avec les fichiers partenaires du même pays.
   */
  async depositExtract(e: BigQueryReadyExtract): Promise<void> {
    this.depositing = e.extractId;
    this.cdr.markForCheck();
    try {
      const res = await firstValueFrom(this.service.depositExtract(e.extractId));
      if (res.driveStatus === 'OK') {
        this.popupService.showSuccess(this.t('depositDone', { path: res.driveChemin || '' }));
        if (this.driveActif && e.dateParam) {
          this.driveJour = e.dateParam;
          this.chercherDrive();
        }
      } else {
        this.popupService.showError(res.driveMessage || this.t('errUnknown'));
      }
      this.refresh();
    } catch (err) {
      this.popupService.showError(this.errorMessage(err));
    } finally {
      this.depositing = null;
      this.cdr.markForCheck();
    }
  }

  /** Fichiers du drive pour la date (et le pays) choisis, regroupés par pays. */
  chercherDrive(): void {
    if (!this.driveJour) return;
    this.driveLoading = true;
    this.driveErreur = null;
    this.cdr.markForCheck();
    this.service.driveListing(this.driveJour, this.drivePaysFiltre.trim() || null)
      .pipe(takeUntil(this.destroy$)).subscribe({
        next: listing => {
          this.driveListing = listing;
          this.driveGroupes = BigquerySourceComponent.grouper(listing, this.assisted);
          this.driveLoading = false;
          this.cdr.markForCheck();
        },
        error: err => {
          this.driveListing = null;
          this.driveGroupes = [];
          this.driveErreur = this.errorMessage(err);
          this.driveLoading = false;
          this.cdr.markForCheck();
        }
      });
  }

  private static grouper(listing: DriveListing, unPartenaire = false): DriveGroupe[] {
    const pays = new Map<string, DriveGroupe>();
    const groupe = (code: string) => {
      let g = pays.get(code);
      if (!g) {
        g = { pays: code, bo: [], boJeton: null, partenaires: [] };
        pays.set(code, g);
      }
      return g;
    };
    listing.bo.forEach(f => groupe(f.pays).bo.push(f));
    listing.partenaires.forEach(f => groupe(f.pays).partenaires.push({ ...f, selected: true }));
    const out = [...pays.values()].sort((a, b) => a.pays.localeCompare(b.pays));
    out.forEach(g => BigquerySourceComponent.choisirBo(g, g.bo[0]?.jeton ?? null, unPartenaire));
    return out;
  }

  /**
   * BO choisi ; les partenaires du même environnement (ou sans environnement) sont cochés, ou
   * seulement le premier d'entre eux avec {@code unPartenaire} (mode assisté).
   */
  static choisirBo(g: DriveGroupe, jeton: string | null, unPartenaire = false): void {
    g.boJeton = jeton;
    const env = (g.bo.find(b => b.jeton === jeton)?.env || '').toUpperCase();
    let premier = true;
    g.partenaires.forEach(p => {
      const memeEnv = !env || !p.env || p.env.toUpperCase() === env;
      p.selected = memeEnv && (!unPartenaire || premier);
      if (p.selected) premier = false;
    });
  }

  selectBo(g: DriveGroupe, jeton: string): void {
    BigquerySourceComponent.choisirBo(g, jeton, this.assisted);
    this.cdr.markForCheck();
  }

  partenairesCoches(g: DriveGroupe): number {
    return g.partenaires.filter(p => p.selected).length;
  }

  /** Libellé d'un fichier du drive : onglet, service, environnement. */
  driveTag(f: DriveFile): string {
    return [f.role === 'PARTENAIRE' ? f.service : f.onglet, f.env].filter(Boolean).join(' · ');
  }

  /**
   * Place le BO choisi et les partenaires cochés du pays dans la fenêtre (lus sur le drive, dossiers
   * datés compilés) ; avec {@code launch}, lance la réconciliation.
   */
  async utiliserDrive(g: DriveGroupe, launch: boolean): Promise<void> {
    const bo = g.bo.find(b => b.jeton === g.boJeton) || null;
    const partenaires = g.partenaires.filter(p => p.selected);
    if (launch && (!bo || !partenaires.length)) {
      this.popupService.showWarning(this.t(!bo ? 'driveNoBo' : 'noPartnerSelected'));
      return;
    }
    this.loadingFiles = true;
    this.cdr.markForCheck();
    try {
      const boFile = bo ? await firstValueFrom(this.service.driveFile(bo)) : null;
      const partnerFiles: File[] = [];
      for (const p of partenaires) partnerFiles.push(await firstValueFrom(this.service.driveFile(p)));
      // Le serveur a déjà reconnu le modèle de chaque fichier : la réconciliation magique s'y tient.
      const modelNames: Record<string, string> = {};
      for (const f of [bo, ...partenaires]) {
        if (f?.modele) modelNames[f.nomLanceur] = f.modele;
      }
      this.filesReady.emit({ boFile, partnerFiles, launch, modelNames });
    } catch (err) {
      this.popupService.showError(this.errorMessage(err));
    } finally {
      this.loadingFiles = false;
      this.cdr.markForCheck();
    }
  }

  async addSelectedPartners(): Promise<void> {
    this.loadingFiles = true;
    this.cdr.markForCheck();
    try {
      const partnerFiles = await this.downloadSelectedPartners();
      this.filesReady.emit({ boFile: null, partnerFiles, launch: false });
    } catch (err) {
      this.popupService.showError(this.errorMessage(err));
    } finally {
      this.loadingFiles = false;
      this.cdr.markForCheck();
    }
  }

  private async downloadSelectedPartners(): Promise<File[]> {
    const selected = this.partnerFiles.filter(f => f.selected);
    const files: File[] = [];
    for (const f of selected) {
      files.push(await firstValueFrom(this.service.partnerFile(f.fileName)));
    }
    return files;
  }

  formatSize(size: number | null | undefined): string {
    if (!size) return '0 o';
    if (size < 1024) return `${size} o`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} Ko`;
    return `${(size / 1024 / 1024).toFixed(1)} Mo`;
  }
}

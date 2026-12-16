import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, HostListener, ElementRef, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { skip } from 'rxjs/operators';
import { ReconciliationResponse, Match } from '../../models/reconciliation-response.model';
import { AppStateService } from '../../services/app-state.service';
import { ReconciliationTabsService } from '../../services/reconciliation-tabs.service';
import { EcartBoSummaryService, EcartBoSummaryPrefill, EcartBoSummaryPendingLine } from '../../services/ecart-bo-summary.service';
import { ExportOptimizationService, ExportProgress } from '../../services/export-optimization.service';
import { PopupService } from '../../services/popup.service';
import { SuiviTrxAnnulerRow, SuiviTrxAnnulerService } from '../../services/suivi-trx-a-annuler.service';
import { fixGarbledCharacters } from '../../utils/encoding-fixer';
import { RECONCILIATION_ENV_OPTIONS } from '../../constants/reconciliation-env-options';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ReconciliationSummaryService } from '../../services/reconciliation-summary.service';
import { ResultDayTabsComponent } from '../../shared/result-day-tabs/result-day-tabs.component';
import { filterMatchesByDay, getResultDays, resolveResultDay, resultDayFileSuffix } from '../../utils/result-day.util';
import { ReconciliationService } from '../../services/reconciliation.service';
import { DsPaginationComponent } from '../../shared/ui';
import {
    filterMatchBoDataByMagicPartition,
    filterMatchesByMagicScope,
    describeMagicScope,
    magicScopeSignature,
    resolveMagicPartitionContext,
    MagicPartitionContext
} from '../../utils/magic-partition.util';
import { I18nService } from '../../services/i18n/i18n.service';
import { matchesOperationType, readOperationType, resolveTrxboOppartConfig, ResolvedTrxboOppartConfig } from '../../utils/trxbo-oppart-config.util';

@Component({
  selector: 'app-matches-table',
  standalone: true,
  imports: [TranslateModule, CommonModule, FormsModule, ReactiveFormsModule, DsPaginationComponent, ResultDayTabsComponent],
  templateUrl: './matches-table.component.html',
  styleUrls: ['./matches-table.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class MatchesTableComponent implements OnInit, OnDestroy {
  response: ReconciliationResponse | null = null;
  /** Plusieurs dates : jours disponibles et jour affiché (partagé avec la page des résultats). */
  resultDays: string[] = [];
  selectedResultDay: string | null = null;
  private isLoadingMultiDateMatches = false;
  private loadMatchesGeneration = 0;
  filteredMatches: Match[] = [];
  displayedMatches: Match[] = [];
  private subscription = new Subscription();
  
  // Pagination
  currentPage = 1;
  pageSize = 20;
  totalPages = 1;
  
  // Recherche
  searchKey: string = '';
  
  // Colonnes du tableau
  allColumns: string[] = [];
  displayedColumns: string[] = [];
  boColumns: string[] = [];
  partnerColumns: string[] = [];
  
  // Optimisation : chargement progressif
  isLoading = false;
  loadProgress = 0;
  private searchIndex: Map<string, Set<number>> = new Map(); // Index de recherche pour performance
  private matchSearchTextCache: WeakMap<Match, string> = new WeakMap(); // Texte normalisé par match (repli recherche)
  
  // Affichage BO ou Partenaire
  viewMode: 'BO' | 'PARTNER' = 'BO';
  
  // Sélection de colonnes pour export
  showColumnSelector = false;
  selectedColumnsForExport: { [key: string]: boolean } = {};
  availableColumnsForExport: string[] = [];
  
  // Export
  isExporting = false;
  exportProgress: ExportProgress = {
    current: 0,
    total: 0,
    percentage: 0,
    message: '',
    isComplete: false
  };
  private exportSubscription?: Subscription;
  
  // Menu dropdown
  showExportMenu = false;
  
  /** Signature du dernier résultat traité pour réutiliser le cache sans recharger */
  private lastProcessedSignature: string = '';

  /** Service magique actif (réconciliation magique) — cloisonne l'affichage des correspondances. */
  magicServiceFilterLocked = '';

  // Scroll to top
  showScrollTopBtn = false;

  // Scroll horizontal tableau
  @ViewChild('tableWrapper') tableWrapperRef!: ElementRef<HTMLDivElement>;
  tableScrollLeft = 0;
  tableScrollMax = 0;
  private readonly TABLE_SCROLL_STEP = 300;

  // Popup Suivi TRX à annuler
  showSuiviTrxAnnulerPopup = false;
  suiviTrxSaving = false;
  suiviTrxMatchKey = '';
  suiviTrxBoEditable: Record<string, string> = {};
  suiviTrxPartnerEditable: Record<string, string> = {};
  suiviTrxBoFields = ['Date', 'Agence', 'Service', 'Montant', 'Token', 'Pays', 'ENV', 'Telephone'];
  suiviTrxPartnerFields = ['Transaction ID', 'Date', 'Montant', 'ID Annulation', 'Telephone'];
  readonly envOptions: readonly string[] = RECONCILIATION_ENV_OPTIONS;
  private readonly suiviTrxBoBaseFields = ['Date', 'Agence', 'Service', 'Montant', 'Token', 'Pays', 'ENV', 'Telephone'];
  private readonly suiviTrxPartnerBaseFields = ['Transaction ID', 'Date', 'Montant', 'ID Annulation', 'Telephone'];
  private readonly suiviTrxLabelMap: Record<string, string[]> = {
    'Date': ['Date', 'date', 'DATE', 'jour', 'Jour', 'JOUR', 'dateTransaction', 'DateTransaction', 'Date Operation', 'Date Opération', 'Date Transaction'],
    'Agence': ['Agence', 'agence', 'AGENCY', 'Agency', 'Zone', 'zone', 'Agence zone', 'Agence/Zone', 'Agence BO'],
    'Service': ['Service', 'service', 'SERVICE', 'serv', 'Serv', 'Type Opération', 'Type Operation', 'Type operation', 'type operation', 'Operation', 'Opération', 'Service BO', 'Produit', 'Product'],
    'Montant': ['Montant', 'montant', 'MONTANT', 'Montant TTC', 'Montant HT', 'amount', 'Amount', 'Mnt', 'mnt', 'Valeur', 'valeur'],
    'ID': ['ID', 'Id', 'id', 'IDTransaction', 'ID Transaction', 'Reference', 'Référence', 'Ref', 'ref', 'ID BO', 'Numéro', 'Numero', 'N°'],
    'Pays': ['network_groupe_code', 'Network Groupe Code', 'Pays', 'pays', 'PAYS', 'country', 'Country', 'GRX', 'grx', 'Destination', 'destination', 'Code pays', 'Pays destination'],
    'ENV': ['ENV', 'Env', 'env', 'Environnement', 'environnement', 'Plateforme', 'plateforme', 'Channel', 'canal'],
    'Telephone': ['Telephone', 'Téléphone', 'telephone', 'téléphone', 'Tel', 'TEL', 'Phone', 'phone', 'Numéro Téléphone', 'Numero Telephone', 'Numero telephone', 'MSISDN', 'msisdn', 'telephone_number'],
    'Token': ['Token', 'token', 'TOKEN', 'Jeton', 'jeton'],
    'Transaction ID': ['Transaction ID', 'TransactionId', 'transactionId', 'ID Transaction', 'IDTransaction', 'Numéro Trans GU', 'Numero Trans GU', 'Trans ID', 'Trace ID', 'RRN', 'ID Transaction Partenaire'],
    'ID Annulation': ['ID Annulation', 'IDAnnulation', 'Id Annulation', 'Annulation ID', 'ID Annul', 'ID_ANNULATION', 'ID ANNULATION', 'Numero Annulation', 'Numéro Annulation', 'Reference Annulation', 'Référence Annulation']
  };

  constructor(
    private appStateService: AppStateService,
    private reconciliationTabsService: ReconciliationTabsService,
    private reconciliationSummaryService: ReconciliationSummaryService,
    private reconciliationService: ReconciliationService,
    private router: Router,
    private cdr: ChangeDetectorRef,
    private exportOptimizationService: ExportOptimizationService,
    private popupService: PopupService,
    private ecartBoSummaryService: EcartBoSummaryService,
    private suiviTrxAnnulerService: SuiviTrxAnnulerService,
    private el: ElementRef,
    private translate: TranslateService
  ) {}

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant(key, params);
  }

  @HostListener('scroll', ['$event.target'])
  onHostScroll(target: HTMLElement): void {
    this.showScrollTopBtn = target.scrollTop > 300;
    this.cdr.markForCheck();
  }

  ngOnInit(): void {
    this.syncMagicContextFromAppState();
    this.subscription.add(
      this.appStateService.getReconciliationResults().subscribe((response: ReconciliationResponse | null) => {
        if (!response) {
          this.response = null;
          this.filteredMatches = [];
          this.displayedMatches = [];
          this.resultDays = [];
          this.selectedResultDay = null;
          this.lastProcessedSignature = '';
          this.cdr.markForCheck();
          return;
        }
        this.response = response;
        this.syncResultDays();
        if (this.resultDays.length) {
          // Le cache des onglets est déjà réduit à un jour : on repart de toutes les lignes.
          void this.loadMultiDateMatches(response);
          return;
        }
        const matches = response.matches || [];
        const signature = `${response.totalMatches ?? 0}_${response.totalBoOnly ?? 0}_${response.totalPartnerOnly ?? 0}_${matches.length}_${magicScopeSignature(this.appStateService.getEffectiveMagicDisplayScope())}`;
        const cached = this.reconciliationTabsService.getFilteredMatches();
        const useCache = cached.length > 0 && (
          cached.length === (response.totalMatches ?? 0) ||
          (matches.length > 0 && cached.length === matches.length)
        ) && this.lastProcessedSignature === signature;
        if (useCache && cached.length > 0) {
          this.applyCachedMatches(cached);
          this.lastProcessedSignature = signature;
          return;
        }
        if (matches.length === 0 && cached.length > 0 && (response.totalMatches ?? 0) === cached.length) {
          this.applyCachedMatches(cached);
          this.lastProcessedSignature = signature;
          return;
        }
        this.lastProcessedSignature = signature;
        this.loadMatchesProgressively(matches);
      })
    );

    this.subscription.add(
      this.appStateService.selectedMagicService$.pipe(skip(1)).subscribe(() => {
        this.syncMagicContextFromAppState();
        if (this.response) {
          this.lastProcessedSignature = '';
          this.loadMatchesProgressively(this.response.matches || []);
        }
      })
    );

    // Services cochés dans l'écran Résultats : rechargement cloisonné sur ces services.
    this.subscription.add(
      this.appStateService.magicDisplayScope$.pipe(skip(1)).subscribe(() => {
        if (this.response) {
          this.lastProcessedSignature = '';
          this.loadMatchesProgressively(this.response.matches || []);
        }
      })
    );

    document.addEventListener('click', this.handleDocumentClick.bind(this));
  }

  /** Plusieurs dates : reprend le jour affiché sur la page des résultats, sinon le premier. */
  private syncResultDays(): void {
    this.resultDays = getResultDays(this.response);
    this.selectedResultDay = resolveResultDay(this.resultDays, this.reconciliationSummaryService.selectedDay);
    this.reconciliationSummaryService.selectedDay = this.selectedResultDay;
  }

  selectResultDay(day: string): void {
    this.selectedResultDay = day;
    this.reconciliationSummaryService.selectedDay = day;
    this.currentPage = 1;
    // Chargement en cours : le jour choisi sera appliqué à son arrivée.
    if (!this.isLoadingMultiDateMatches) {
      void this.loadMatchesProgressively(this.response?.matches || []);
    }
    this.cdr.markForCheck();
  }

  /** Plusieurs dates : charge toutes les correspondances (résultat paginé) puis affiche le jour choisi. */
  private async loadMultiDateMatches(response: ReconciliationResponse): Promise<void> {
    let matches = response.matches || [];
    const sessionId = response.progressSessionId || this.reconciliationService.getCurrentJobId();
    if (matches.length === 0 && (response.totalMatches ?? 0) > 0 && sessionId) {
      this.isLoadingMultiDateMatches = true;
      this.isLoading = true;
      this.cdr.markForCheck();
      try {
        matches = (await this.reconciliationService.loadAllDetailResults(sessionId)).matches;
      } catch (error) {
        console.error('[plusieurs dates] Chargement des correspondances impossible :', error);
        this.popupService.showError(this.t('RES.loadingDayDetailsError'));
      }
      // Un autre résultat a été publié entre-temps
      if (this.response !== response) {
        return;
      }
      this.response = { ...response, matches };
    }
    this.isLoadingMultiDateMatches = false;
    await this.loadMatchesProgressively(matches);
  }

  private syncMagicContextFromAppState(): void {
    const service = this.appStateService.getSelectedMagicService();
    const partnerFile = this.appStateService.getSelectedMagicPartnerFile();
    if (service || partnerFile) {
      this.reconciliationTabsService.setMagicViewContext(service, partnerFile);
      if (service) {
        this.magicServiceFilterLocked = service;
      }
    }
  }

  private getMagicPartitionContext(): MagicPartitionContext {
    return resolveMagicPartitionContext({
      appStateService: this.appStateService.getSelectedMagicService(),
      appStatePartnerFile: this.appStateService.getSelectedMagicPartnerFile(),
      tabsContext: this.reconciliationTabsService.getMagicViewContext()
    });
  }

  private scopeMatchesToMagic(matches: Match[]): Match[] {
    // Services cochés : toutes les correspondances de ces services, et elles seules. La source est
    // la réponse magique complète (la liste reçue peut déjà être réduite au seul onglet actif).
    const scope = this.appStateService.getEffectiveMagicDisplayScope();
    if (scope.length) {
      const full = this.appStateService.getMagicFullResponse();
      const source = full?.matches?.length ? full.matches : matches;
      this.magicServiceFilterLocked = describeMagicScope(scope);
      return filterMatchesByMagicScope(source, scope);
    }
    const ctx = this.getMagicPartitionContext();
    if (!ctx.service && !ctx.partnerFile) {
      return matches;
    }
    this.reconciliationTabsService.setMagicViewContext(ctx.service, ctx.partnerFile);
    return filterMatchBoDataByMagicPartition(matches, ctx.service, ctx.partnerFile);
  }

  /** Réutilise les correspondances déjà chargées (ex: retour sur /matches sans nouvelle réconciliation). */
  private applyCachedMatches(cached: Match[]): void {
    this.filteredMatches = this.scopeMatchesToMagic([...cached]);
    this.searchIndex.clear();
    this.buildSearchIndex(this.filteredMatches);
    if (this.filteredMatches.length > 0) {
      this.initializeColumnsOptimized(this.filteredMatches);
    }
    this.applyFilters();
    this.isLoading = false;
    this.loadProgress = 100;
    this.cdr.markForCheck();
  }
  
  /** En dessous de ce seuil : chargement en une fois (pas de chunking). Au-dessus : chunks + index à la fin. */
  private static readonly FAST_PATH_THRESHOLD = 35000;
  private static readonly CHUNK_SIZE = 2500;
  private static readonly YIELD_EVERY_N_CHUNKS = 2;

  private async loadMatchesProgressively(matches: Match[]): Promise<void> {
    const generation = ++this.loadMatchesGeneration;
    this.searchIndex.clear();
    this.isLoading = true;
    this.loadProgress = 0;
    this.cdr.markForCheck();
    
    try {
      let filtered = filterMatchesByDay(this.scopeMatchesToMagic(matches), this.response, this.selectedResultDay);
      if (this.isTRXBOOPPARTReconciliation(filtered)) {
        filtered = filtered.filter(match => {
          if (!match.partnerData) return false;
          const typeOperation = this.getTypeOperation(match.partnerData);
          if (!typeOperation) return false;
          if (matchesOperationType(typeOperation, this.trxboConfig.fees)) return false;
          return matchesOperationType(typeOperation, this.trxboConfig.impact);
        });
      }
      
      const total = filtered.length;
      if (total === 0) {
        this.filteredMatches = [];
        this.applyFilters();
        return;
      }

      if (total <= MatchesTableComponent.FAST_PATH_THRESHOLD) {
        this.filteredMatches = filtered.slice(0);
        this.applyFilters();
        this.cdr.markForCheck();
        requestAnimationFrame(() => {
          if (generation !== this.loadMatchesGeneration) {
            return;
          }
          this.buildSearchIndex(this.filteredMatches);
          if (this.filteredMatches.length > 0) {
            this.initializeColumnsOptimized(this.filteredMatches);
          }
          this.applyFilters();
          this.cdr.markForCheck();
        });
      } else {
        const sampleSize = Math.min(1500, total);
        this.filteredMatches = filtered.slice(0, sampleSize);
        this.loadProgress = 10;
        this.cdr.markForCheck();
        await new Promise<void>(r => setTimeout(r, 0));
        if (generation !== this.loadMatchesGeneration) {
          return;
        }

        const chunkSize = MatchesTableComponent.CHUNK_SIZE;
        for (let i = sampleSize; i < total; i += chunkSize) {
          const chunk = filtered.slice(i, Math.min(i + chunkSize, total));
          this.filteredMatches.push(...chunk);
          this.loadProgress = 10 + Math.round(((this.filteredMatches.length / total) * 85));
          this.cdr.markForCheck();
          const chunkIndex = (i - sampleSize) / chunkSize;
          if (chunkIndex > 0 && chunkIndex % MatchesTableComponent.YIELD_EVERY_N_CHUNKS === 0) {
            await new Promise<void>(r => setTimeout(r, 0));
            if (generation !== this.loadMatchesGeneration) {
              return;
            }
          }
        }
        this.buildSearchIndex(this.filteredMatches);
        if (this.filteredMatches.length > 0) {
          this.initializeColumnsOptimized(this.filteredMatches);
        }
        this.applyFilters();
      }
    } finally {
      if (generation === this.loadMatchesGeneration) {
        this.isLoading = false;
        this.loadProgress = 100;
        if (this.response) {
          this.lastProcessedSignature = `${this.response.totalMatches ?? 0}_${this.response.totalBoOnly ?? 0}_${this.response.totalPartnerOnly ?? 0}_${this.filteredMatches.length}`;
        }
        this.cdr.markForCheck();
        setTimeout(() => this.updateTableScrollState(), 100);
      }
    }
  }
  
  private buildSearchIndex(matches: Match[], startIndex: number = 0): void {
    matches.forEach((match, localIndex) => {
      const globalIndex = startIndex + localIndex;
      const partnerListValues = (match.partnerDataList || []).flatMap(record =>
        record ? Object.values(record) : []
      );
      const searchableText = [
        match.key || '',
        ...Object.values(match.boData || {}),
        ...Object.values(match.partnerData || {}),
        ...partnerListValues
      ].map(val => String(val).toLowerCase()).join(' ');
      
      // Indexer chaque mot
      const words = searchableText.split(/\s+/).filter(w => w.length > 2);
      words.forEach(word => {
        if (!this.searchIndex.has(word)) {
          this.searchIndex.set(word, new Set());
        }
        this.searchIndex.get(word)!.add(globalIndex);
      });
    });
  }
  
  private handleDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.export-menu-container')) {
      this.showExportMenu = false;
      this.cdr.markForCheck();
    }
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
    if (this.exportSubscription) {
      this.exportSubscription.unsubscribe();
    }
    document.removeEventListener('click', this.handleDocumentClick.bind(this));
  }

  private initializeColumnsOptimized(sampleMatches: Match[]): void {
    if (sampleMatches.length === 0) return;
    
    const boKeysSet = new Set<string>();
    const partnerKeysSet = new Set<string>();
    
    // Parcourir l'ensemble des matches fournis pour récupérer toutes les colonnes BO et partenaire
    sampleMatches.forEach(match => {
      // Collecter les clés BO
      if (match.boData) {
        Object.keys(match.boData).forEach(key => boKeysSet.add(key));
      }
      
      // Collecter les clés partenaire depuis partnerData (peut avoir des suffixes _PARTNER_X)
      if (match.partnerData) {
        Object.keys(match.partnerData).forEach(key => {
          // Enlever le suffixe _PARTNER_X pour obtenir la clé de base
          const baseKey = key.replace(/_PARTNER_\d+$/, '');
          partnerKeysSet.add(baseKey);
        });
      }
      
      // Collecter les clés partenaire depuis partnerDataList
      if (match.partnerDataList && match.partnerDataList.length > 0) {
        match.partnerDataList.forEach(partnerRecord => {
          if (partnerRecord) {
            Object.keys(partnerRecord).forEach(key => {
              partnerKeysSet.add(key);
            });
          }
        });
      }
    });
    
    const boKeys = Array.from(boKeysSet);
    const partnerKeys = Array.from(partnerKeysSet);
    
    // Séparer les colonnes BO et Partenaire
    this.boColumns = boKeys.map(key => `BO_${key}`);
    this.partnerColumns = partnerKeys.map(key => `PARTNER_${key}`);
    
    // Créer des colonnes uniques avec préfixes pour l'affichage
    const allKeys = new Set<string>();
    boKeys.forEach(key => allKeys.add(`BO_${key}`));
    partnerKeys.forEach(key => allKeys.add(`PARTNER_${key}`));
    
    this.allColumns = Array.from(allKeys);
    
    // Colonnes disponibles pour l'export (toutes)
    this.availableColumnsForExport = ['Clé', 'Statut', ...this.allColumns.map(col => this.getColumnLabel(col))];
    
    // Initialiser la sélection pour l'export (toutes sélectionnées par défaut)
    this.availableColumnsForExport.forEach(col => {
      this.selectedColumnsForExport[col] = true;
    });
    
    // Afficher les colonnes selon le mode
    this.updateDisplayedColumns();
  }
  
  private updateDisplayedColumns(): void {
    if (this.viewMode === 'BO') {
      // Afficher les 10 premières colonnes BO
      this.displayedColumns = this.boColumns.slice(0, 10);
    } else {
      // Afficher TOUTES les colonnes partenaire
      this.displayedColumns = this.partnerColumns;
    }
  }
  
  toggleViewMode(): void {
    this.viewMode = this.viewMode === 'BO' ? 'PARTNER' : 'BO';
    this.updateDisplayedColumns();
    this.currentPage = 1;
    this.cdr.markForCheck();
  }
  
  setViewMode(mode: 'BO' | 'PARTNER'): void {
    this.viewMode = mode;
    this.updateDisplayedColumns();
    this.currentPage = 1;
    this.cdr.markForCheck();
  }

  onSearch(): void {
    this.currentPage = 1;
    this.applyFilters();
  }

  private applyFilters(): void {
    let filtered = [...this.filteredMatches];

    const terms = this.parseSearchTerms(this.searchKey);
    if (terms.length > 0) {
      // Les termes numériques (montants, téléphones, références) passent par le
      // repli : l'index ne connaît pas les variantes « 1 000,50 » / « 07 12 34 ».
      const canUseIndex = this.searchIndex.size > 0 && terms.every(term =>
        term.normalized.length >= 3 && !/\d/.test(term.normalized)
      );
      let indices: Set<number> | null = null;

      if (canUseIndex) {
        for (const term of terms) {
          const termMatches = new Set<number>();
          this.searchIndex.forEach((termIndices, indexedWord) => {
            if (indexedWord.includes(term.normalized)) {
              termIndices.forEach(index => termMatches.add(index));
            }
          });
          indices = indices === null
            ? termMatches
            : new Set([...indices].filter(index => termMatches.has(index)));
          if (indices.size === 0) {
            break;
          }
        }
      }

      if (indices && indices.size > 0) {
        filtered = filtered.filter((_, index) => indices!.has(index));
      } else {
        // Repli (termes courts, montants/téléphones formatés, index sans résultat) :
        // recherche sur le texte normalisé et compact de chaque ligne.
        filtered = filtered.filter(match => this.matchSearchTerms(match, terms));
      }
    }

    this.displayedMatches = filtered;
    this.totalPages = Math.max(1, Math.ceil(this.displayedMatches.length / this.pageSize));

    // Réinitialiser à la première page si nécessaire
    if (this.currentPage > this.totalPages) {
      this.currentPage = 1;
    }

    this.cdr.markForCheck();
  }

  /**
   * Découpe la saisie en termes (aucune longueur minimale) avec une forme
   * normalisée et une forme compacte : « 07 12 34 » comme « 071234 »,
   * « 1 000,50 » comme « 1000,50 ».
   */
  private parseSearchTerms(raw: string): Array<{ normalized: string; compact: string }> {
    return (raw || '')
      .trim()
      .split(/\s+/)
      .map(term => ({
        normalized: this.normalizeSearchText(term),
        compact: this.compactSearchText(term)
      }))
      .filter(term => term.normalized.length > 0);
  }

  private matchSearchTerms(match: Match, terms: Array<{ normalized: string; compact: string }>): boolean {
    const searchable = this.getMatchSearchText(match);
    return terms.every(term =>
      searchable.includes(term.normalized) ||
      (term.compact.length > 1 && searchable.includes(term.compact))
    );
  }

  /** Texte de recherche (normalisé + compact) mis en cache par match. */
  private getMatchSearchText(match: Match): string {
    const cached = this.matchSearchTextCache.get(match);
    if (cached !== undefined) {
      return cached;
    }
    const text = this.buildMatchSearchText(match);
    this.matchSearchTextCache.set(match, text);
    return text;
  }

  /** Toutes les valeurs du match : BO, Partenaire et lignes partenaires multiples. */
  private buildMatchSearchText(match: Match): string {
    const values: string[] = [];
    const add = (value: any): void => {
      if (value === null || value === undefined) {
        return;
      }
      const text = String(value).trim();
      if (text) {
        values.push(text);
      }
    };

    add(match.key);
    Object.values(match.boData || {}).forEach(add);
    Object.values(match.partnerData || {}).forEach(add);
    (match.partnerDataList || []).forEach(record => {
      Object.values(record || {}).forEach(add);
    });

    const normalized = values.map(value => this.normalizeSearchText(value)).join(' ');
    const compact = values.map(value => this.compactSearchText(value)).filter(Boolean).join(' ');
    return `${normalized} ${compact}`;
  }

  /** Minuscules, sans accents, séparateurs remplacés par des espaces. */
  private normalizeSearchText(value: string): string {
    return fixGarbledCharacters(value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /** Forme compacte (sans séparateurs) : téléphones, montants, références. */
  private compactSearchText(value: string): string {
    return this.normalizeSearchText(value).replace(/\s+/g, '');
  }

  getPagedMatches(): Match[] {
    const start = (this.currentPage - 1) * this.pageSize;
    const end = start + this.pageSize;
    return this.displayedMatches.slice(start, end);
  }

  prevPage(): void {
    if (this.currentPage > 1) {
      this.currentPage--;
      this.cdr.markForCheck();
    }
  }

  nextPage(): void {
    if (this.currentPage < this.totalPages) {
      this.currentPage++;
      this.cdr.markForCheck();
    }
  }

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages) {
      this.currentPage = page;
      this.cdr.markForCheck();
    }
  }

  /**
   * Normalise un nom de colonne pour comparaison tolérante :
   * - corrige l'encodage
   * - met en minuscule
   * - enlève accents, espaces et ponctuation
   */
  private normalizeColumnName(name: string): string {
    const fixed = fixGarbledCharacters(name || '');
    return fixed
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // enlever accents
      .replace(/[^a-z0-9]/g, ''); // garder uniquement lettres/chiffres
  }

  /**
   * Récupère une valeur dans un enregistrement en tolérant :
   * - les problèmes d'encodage (via fixGarbledCharacters)
   * - les variations de libellés (ex: "PARTNER: Station", "Station (PARTNER)", "Numro SIM", etc.)
   */
  private getValueByFlexibleKey(record: Record<string, any> | undefined | null, correctedKey: string): string {
    if (!record) {
      return '';
    }

    // 1) Tentative directe via getOriginalKey (corrige l'encodage simple)
    const originalKey = this.getOriginalKey(record, correctedKey);
    const directValue = record[originalKey];
    if (directValue !== undefined && directValue !== null && String(directValue).trim() !== '') {
      return String(directValue).trim();
    }

    // 2) Fallback très tolérant sur le nom de colonne (gère "PARTNER: Station", "Station (PARTNER)", "Numro SIM", etc.)
    const targetNorm = this.normalizeColumnName(correctedKey);
    if (!targetNorm) {
      return '';
    }

    const keys = Object.keys(record);

    for (const k of keys) {
      const keyNorm = this.normalizeColumnName(k);
      if (!keyNorm) continue;

      if (
        keyNorm === targetNorm ||            // équivalence stricte après normalisation
        keyNorm.includes(targetNorm) ||      // la clé contient la cible (ex: partnerstation contient station)
        targetNorm.includes(keyNorm)         // la cible contient la clé
      ) {
        const v = record[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
    }

    return '';
  }

  getValue(match: Match, column: string): string {
    const [prefix, ...keyParts] = column.split('_');
    const key = keyParts.join('_');
    
    if (prefix === 'BO') {
      return this.getValueByFlexibleKey(match.boData, key);
    } else if (prefix === 'PARTNER') {
      // Essayer d'abord dans partnerData (peut avoir des suffixes _PARTNER_X)
      if (match.partnerData) {
        const partnerData = match.partnerData;

        // 1) Chercher la clé "de base" (ex: Station, Numéro SIM, Code PDA)
        const baseValue = this.getValueByFlexibleKey(partnerData, key);
        if (baseValue) {
          return baseValue;
        }

        // 2) Chercher avec différents suffixes (_PARTNER_X)
        for (let i = 1; i <= 10; i++) {
          const suffixedKey = `${key}_PARTNER_${i}`;
          const suffixedValue = this.getValueByFlexibleKey(partnerData, suffixedKey);
          if (suffixedValue) {
            return suffixedValue;
          }
        }
      }
      
      // Essayer dans partnerDataList
      if (match.partnerDataList && match.partnerDataList.length > 0) {
        // Parcourir tous les enregistrements partenaires et retourner la première valeur non vide
        for (const partnerRecord of match.partnerDataList) {
          if (partnerRecord) {
            const value = this.getValueByFlexibleKey(partnerRecord, key);
            if (value) {
              return value;
            }
          }
        }
      }
      
      return '';
    }
    return '';
  }

  getColumnLabel(column: string): string {
    const [prefix, ...keyParts] = column.split('_');
    return `${prefix}: ${keyParts.join('_')}`;
  }

  trackByMatch = (index: number, match: Match): string => match?.key || String(index);

  trackByIndex = (index: number): number => index;

  trackByValue = (index: number, value: string): string => value;

  hasDifferences(match: Match): boolean {
    return match.differences && match.differences.length > 0 && 
           match.differences.some(diff => diff.different);
  }

  getPageNumbers(): number[] {
    const pages: number[] = [];
    const maxVisible = 5;
    let start = Math.max(1, this.currentPage - Math.floor(maxVisible / 2));
    let end = Math.min(this.totalPages, start + maxVisible - 1);
    
    if (end - start < maxVisible - 1) {
      start = Math.max(1, end - maxVisible + 1);
    }
    
    for (let i = start; i <= end; i++) {
      pages.push(i);
    }
    return pages;
  }

  toggleExportMenu(event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    this.showExportMenu = !this.showExportMenu;
    this.cdr.markForCheck();
    
    if (this.showExportMenu) {
      // Attendre que le DOM soit mis à jour pour positionner le menu
      setTimeout(() => {
        this.positionDropdown();
      }, 10);
    }
  }
  
  private positionDropdown(): void {
    const button = document.querySelector('.export-menu-button') as HTMLElement;
    const dropdown = document.querySelector('.export-menu-dropdown') as HTMLElement;
    
    if (button && dropdown) {
      const rect = button.getBoundingClientRect();
      const viewportMargin = 8;
      const dropdownWidth = dropdown.offsetWidth || 320;
      const spaceBelow = window.innerHeight - rect.bottom - viewportMargin;
      const spaceAbove = rect.top - viewportMargin;
      const openUp = dropdown.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
      const availableHeight = Math.max(180, (openUp ? spaceAbove : spaceBelow) - viewportMargin);
      const dropdownHeight = Math.min(dropdown.offsetHeight, availableHeight);
      const left = Math.min(
        Math.max(viewportMargin, rect.right - dropdownWidth),
        window.innerWidth - dropdownWidth - viewportMargin
      );
      const top = openUp
        ? Math.max(viewportMargin, rect.top - dropdownHeight - viewportMargin)
        : rect.bottom + viewportMargin;

      dropdown.style.position = 'fixed';
      dropdown.style.top = `${top}px`;
      dropdown.style.left = `${left}px`;
      dropdown.style.maxHeight = `${availableHeight}px`;
      dropdown.style.overflowY = 'auto';
    }
  }
  
  openColumnSelector(): void {
    this.showColumnSelector = true;
    this.showExportMenu = false;
    this.cdr.markForCheck();
  }
  
  closeColumnSelector(): void {
    this.showColumnSelector = false;
    this.cdr.markForCheck();
  }
  
  toggleAllColumns(select: boolean): void {
    this.availableColumnsForExport.forEach(col => {
      this.selectedColumnsForExport[col] = select;
    });
  }
  
  get selectedColumnsCount(): number {
    return Object.values(this.selectedColumnsForExport).filter(v => v).length;
  }
  
  /**
   * Construit la liste complète des colonnes (BO + Partenaire) à partir de l'intégralité des matches.
   * Garantit que toutes les colonnes partenaire présentes dans les données sont récupérées pour l'export.
   */
  private buildAllColumnsFromSource(source: Match[]): string[] {
    const boKeysSet = new Set<string>();
    const partnerKeysSet = new Set<string>();
    for (const match of source) {
      if (match.boData) {
        Object.keys(match.boData).forEach(key => boKeysSet.add(key));
      }
      if (match.partnerData) {
        Object.keys(match.partnerData).forEach(key => {
          const baseKey = key.replace(/_PARTNER_\d+$/, '');
          partnerKeysSet.add(baseKey);
        });
      }
      if (match.partnerDataList?.length) {
        match.partnerDataList.forEach(pr => {
          if (pr) Object.keys(pr).forEach(key => partnerKeysSet.add(key));
        });
      }
    }
    const boCols = Array.from(boKeysSet).map(k => `BO_${k}`);
    const partnerCols = Array.from(partnerKeysSet).map(k => `PARTNER_${k}`);
    return [...boCols, ...partnerCols];
  }

  /** @param exportAll si true, exporte toute la liste (filteredMatches), sinon les résultats de la recherche (displayedMatches) */
  async exportResults(exportAll: boolean = false): Promise<void> {
    const source = exportAll ? this.filteredMatches : this.displayedMatches;
    if (source.length === 0) {
      this.popupService.showError(this.t(exportAll ? 'MSG.noDataToExport' : 'MSG.noDataToExportHint'));
      return;
    }

    try {
      this.isExporting = true;
      this.exportProgress = {
        current: 0,
        total: source.length,
        percentage: 0,
        message: this.t('MSG.exportPreparing'),
        isComplete: false
      };
      this.showExportMenu = false;
      this.cdr.markForCheck();

      // Colonnes complètes depuis la source : toutes les colonnes BO et partenaire présentes dans les données
      // Garantit que toutes les colonnes partenaire sont récupérées et exportées avec leurs données
      const allExportColumnKeys = this.buildAllColumnsFromSource(source);
      const allExportColumns = ['Clé', 'Statut', ...allExportColumnKeys.map(c => this.getColumnLabel(c))];
      const selectedCols = allExportColumns.filter(col =>
        !this.availableColumnsForExport.includes(col) || this.selectedColumnsForExport[col]
      );
      const columns = selectedCols;
      const total = source.length;

      const columnKeysForExport = allExportColumnKeys;
      const buildRow = (match: Match): Record<string, unknown> => {
        const row: Record<string, unknown> = {};
        selectedCols.forEach(col => {
          if (col === 'Clé') {
            row[col] = match.key;
          } else if (col === 'Statut') {
            row[col] = this.hasDifferences(match) ? '⚠️ Différences' : '✅ OK';
          } else {
            const columnKey = columnKeysForExport.find(c => this.getColumnLabel(c) === col) ??
              this.allColumns.find(c => this.getColumnLabel(c) === col);
            if (columnKey) {
              row[col] = this.getValue(match, columnKey);
            }
          }
        });
        return row;
      };

      const rows: Record<string, unknown>[] = [];
      const exportChunkSize = 3000;
      if (total <= exportChunkSize) {
        for (let i = 0; i < total; i++) {
          rows.push(buildRow(source[i]));
        }
      } else {
        for (let i = 0; i < total; i += exportChunkSize) {
          const end = Math.min(i + exportChunkSize, total);
          for (let j = i; j < end; j++) {
            rows.push(buildRow(source[j]));
          }
          this.exportProgress = {
            current: rows.length,
            total,
            percentage: Math.round((rows.length / total) * 50),
            message: this.t('MSG.exportPreparingRows', { current: rows.length.toLocaleString(), total: total.toLocaleString() }),
            isComplete: false
          };
          this.cdr.markForCheck();
          await new Promise<void>(r => setTimeout(r, 0));
        }
      }

      const fileName = `correspondances_${this.viewMode}${resultDayFileSuffix(this.selectedResultDay)}_${new Date().toISOString().split('T')[0]}.xlsx`;
      const isLargeDataset = rows.length > 5000;

      // S'abonner à la progression
      if (this.exportSubscription) {
        this.exportSubscription.unsubscribe();
      }

      this.exportSubscription = this.exportOptimizationService.exportProgress$.subscribe(progress => {
        this.exportProgress = progress;
        this.cdr.markForCheck();

        if (progress.isComplete) {
          this.isExporting = false;
          if (progress.message.includes('✅')) {
            this.popupService.showSuccess(this.t('MSG.exportSuccess'));
          } else if (/erreur|error/i.test(progress.message)) {
            this.popupService.showError(this.t('MSG.exportError'));
          }
          this.cdr.markForCheck();
        }
      });

      // Lancer l'export optimisé
      if (isLargeDataset) {
        await this.exportOptimizationService.exportExcelOptimized(rows, columns, fileName, {
          chunkSize: 3000,
          useWebWorker: true,
          enableCompression: true
        });
      } else {
        await this.exportOptimizationService.exportExcelOptimized(rows, columns, fileName, {
          chunkSize: 2000,
          useWebWorker: false
        });
      }

    } catch (error) {
      console.error('Erreur lors de l\'export:', error);
      this.isExporting = false;
      this.popupService.showError(this.t('MSG.exportMatchesError'));
      this.cdr.markForCheck();
    }
  }

  // Calculer le volume total des correspondances
  calculateTotalVolume(): number {
    return this.filteredMatches.reduce((total, match) => {
      // Essayer de trouver le montant/volume dans les données BO
      const boData = match.boData || {};
      const volumeKeys = ['montant', 'Montant', 'MONTANT', 'Volume', 'volume', 'amount', 'Amount'];
      
      for (const key of volumeKeys) {
        const originalKey = this.getOriginalKey(boData, key);
        if (boData[originalKey]) {
          const value = parseFloat(String(boData[originalKey]));
          if (!isNaN(value)) {
            return total + value;
          }
        }
      }
      
      // Essayer dans les données partenaire si pas trouvé dans BO
      const partnerData = match.partnerData || {};
      for (const key of volumeKeys) {
        const originalKey = this.getOriginalKey(partnerData, key);
        if (partnerData[originalKey]) {
          const value = parseFloat(String(partnerData[originalKey]));
          if (!isNaN(value)) {
            return total + value;
          }
        }
      }
      
      return total;
    }, 0);
  }

  private getOriginalKey(record: Record<string, any>, correctedKey: string): string {
    const keys = Object.keys(record);
    return keys.find(key => fixGarbledCharacters(key) === correctedKey) || correctedKey;
  }

  private trxboConfigCache?: { source: unknown; resolved: ResolvedTrxboOppartConfig };

  /** Configuration TRXBO/OPPART du modèle partenaire, renvoyée par le backend avec le résultat. */
  private get trxboConfig(): ResolvedTrxboOppartConfig {
    const source = this.response?.trxboOppartConfig;
    if (!this.trxboConfigCache || this.trxboConfigCache.source !== source) {
      this.trxboConfigCache = { source, resolved: resolveTrxboOppartConfig(source) };
    }
    return this.trxboConfigCache.resolved;
  }

  /**
   * Filtre « une ligne par transaction » TRXBO/OPPART : uniquement quand le backend a appliqué la
   * logique du modèle partenaire (trxboOppartConfig présent) ET que les lignes partenaire exposent
   * directement leur type d'opération. En SPECIAL_RATIO, partnerData est fusionné (_PARTNER_1,
   * _PARTNER_2…) : aucun type direct, pas de filtre (sinon toutes les correspondances seraient masquées).
   */
  private isTRXBOOPPARTReconciliation(matches: Match[]): boolean {
    const config = this.response?.trxboOppartConfig;
    if (!config || Object.keys(config).length === 0 || !matches || matches.length === 0) {
      return false;
    }
    return matches.some(match => {
      const type = this.getTypeOperation(match.partnerData);
      return matchesOperationType(type, this.trxboConfig.impact) || matchesOperationType(type, this.trxboConfig.fees);
    });
  }

  /**
   * Extrait le type d'opération depuis les données partenaire (colonnes configurées sur le modèle)
   */
  private getTypeOperation(partnerData: Record<string, any>): string {
    return readOperationType(partnerData, this.trxboConfig);
  }

  openSuiviTrxAnnuler(match: Match): void {
    this.openSuiviTrxAnnulerPopup(match);
  }

  openSuiviTrxAnnulerPopup(match: Match): void {
    this.suiviTrxMatchKey = match.key || '';
    this.suiviTrxBoFields = this.buildSuiviFields(match, 'bo', this.suiviTrxBoBaseFields);
    this.suiviTrxPartnerFields = this.buildSuiviFields(match, 'partner', this.suiviTrxPartnerBaseFields);
    this.suiviTrxBoEditable = {};
    this.suiviTrxBoFields.forEach(field => {
      this.suiviTrxBoEditable[field] = this.getValueFromMatchForSuivi(match, field, 'bo');
    });
    // Côté BO, le token par défaut est l'ID de la transaction.
    if (!(this.suiviTrxBoEditable['Token'] || '').trim()) {
      this.suiviTrxBoEditable['Token'] = this.getValueFromMatchForSuivi(match, 'ID', 'bo');
    }
    this.suiviTrxPartnerEditable = {};
    this.suiviTrxPartnerFields.forEach(field => {
      let value = this.getValueFromMatchForSuivi(match, field, 'partner');
      // Date / Montant / Téléphone : les libellés partenaires varient d'un
      // fichier à l'autre (voir les modèles) — on détecte la bonne colonne.
      if (this.isDetectablePartnerField(field)) {
        value = this.detectPartnerField(match, field) || value;
      }
      this.suiviTrxPartnerEditable[field] = value;
    });
    this.showSuiviTrxAnnulerPopup = true;
    this.cdr.markForCheck();
  }

  get suiviTrxStatut(): string {
    return (this.suiviTrxPartnerEditable['ID Annulation'] || '').trim() ? 'OK' : 'En cours';
  }

  /**
   * Construit la liste complète des champs à afficher dans le popup :
   * les colonnes métier de référence, puis tous les autres champs réellement
   * présents dans les données BO / Partenaire du match.
   */
  private buildSuiviFields(match: Match, type: 'bo' | 'partner', baseFields: string[]): string[] {
    const records: Record<string, any>[] = [];
    if (type === 'bo') {
      if (match.boData) {
        records.push(match.boData);
      }
    } else {
      if (match.partnerData) {
        records.push(match.partnerData);
      }
      (match.partnerDataList || []).forEach(p => {
        if (p) {
          records.push(p);
        }
      });
    }

    const coveredNorms = new Set<string>();
    // ID n'est plus affiché côté BO : il est remplacé par Token (prérempli avec ID).
    const hiddenFields = type === 'bo' ? ['ID'] : [];
    [...baseFields, ...hiddenFields].forEach(field => {
      (this.suiviTrxLabelMap[field] || [field]).forEach(synonym => {
        const norm = this.normalizeColumnName(synonym);
        if (norm) {
          coveredNorms.add(norm);
        }
      });
    });

    const seen = new Set<string>(coveredNorms);
    const extraFields: string[] = [];
    records.forEach(record => {
      Object.keys(record || {}).forEach(rawKey => {
        const label = (fixGarbledCharacters(rawKey) || '').trim();
        if (!label) {
          return;
        }
        const norm = this.normalizeColumnName(label);
        if (!norm || seen.has(norm)) {
          return;
        }
        seen.add(norm);
        extraFields.push(label);
      });
    });
    extraFields.sort((a, b) => a.localeCompare(b, 'fr'));

    return [...baseFields, ...extraFields];
  }

  closeSuiviTrxAnnulerPopup(): void {
    this.showSuiviTrxAnnulerPopup = false;
    this.cdr.markForCheck();
  }

  saveSuiviTrxAnnuler(): void {
    if (this.suiviTrxSaving) {
      return;
    }
    const boData: Record<string, any> = {};
    this.suiviTrxBoFields.forEach(field => {
      if (this.suiviTrxBoEditable[field] !== undefined) {
        boData[field] = this.suiviTrxBoEditable[field];
      }
    });
    const partnerData: Record<string, any> = {};
    this.suiviTrxPartnerFields.forEach(field => {
      if (this.suiviTrxPartnerEditable[field] !== undefined) {
        partnerData[field] = this.suiviTrxPartnerEditable[field];
      }
    });

    const draftPayload = {
      source: 'matches',
      boData: boData,
      partnerData: partnerData,
      matchKey: this.suiviTrxMatchKey
    };

    this.suiviTrxSaving = true;
    this.cdr.markForCheck();

    this.subscription.add(
      this.suiviTrxAnnulerService.save(this.buildSuiviTrxRow(boData, partnerData, this.suiviTrxMatchKey)).subscribe({
        next: () => {
          this.suiviTrxSaving = false;
          this.showSuiviTrxAnnulerPopup = false;
          this.cdr.markForCheck();
          this.router.navigate(['/suivi-trx-a-annuler']);
        },
        error: (error) => {
          console.error('Erreur lors de l\'enregistrement du suivi TRX à annuler:', error);
          // Repli local pour ne pas perdre la saisie si l'API est indisponible.
          try {
            localStorage.setItem('suiviTrxAnnulerDraft', JSON.stringify(draftPayload));
          } catch (e) {
            console.error('Erreur lors de la sauvegarde du draft suivi TRX à annuler:', e);
          }
          this.suiviTrxSaving = false;
          this.showSuiviTrxAnnulerPopup = false;
          this.cdr.markForCheck();
          this.popupService.showWarning(I18nService.t('TBL.msg.enregistrementEnBaseImpossibleLaLigne'));
          this.router.navigate(['/suivi-trx-a-annuler']);
        }
      })
    );
  }

  /** Convertit la saisie du popup (libellés BO/Partenaire) en ligne persistée. */
  private buildSuiviTrxRow(boData: Record<string, any>, partnerData: Record<string, any>, matchKey: string): SuiviTrxAnnulerRow {
    const bo = (field: string): string => (boData[field] ?? '').toString().trim();
    const partner = (field: string): string => (partnerData[field] ?? '').toString().trim();
    return {
      matchKey: matchKey,
      boDate: bo('Date'),
      boAgence: bo('Agence'),
      boService: bo('Service'),
      boMontant: bo('Montant'),
      boToken: bo('Token'),
      boPays: bo('Pays'),
      boEnv: bo('ENV'),
      boTelephone: bo('Telephone'),
      partnerTransactionId: partner('Transaction ID'),
      partnerDate: partner('Date'),
      partnerMontant: partner('Montant'),
      idAnnulation: partner('ID Annulation'),
      partnerTelephone: partner('Telephone')
    };
  }

  goBack(): void {
    this.router.navigate(['/results']);
  }

  /**
   * Extrait une valeur d'un match par noms de colonnes possibles (agence, service, pays, date).
   * Utilise la même tolérance que l'affichage du tableau ({@link getValueByFlexibleKey}) et parcourt
   * boData, partnerData et partnerDataList (correspondances 1-n).
   */
  private getValueFromMatch(match: Match, possibleKeys: string[]): string {
    const sources: Record<string, any>[] = [];
    if (match.boData) {
      sources.push(match.boData);
    }
    if (match.partnerData) {
      sources.push(match.partnerData);
    }
    if (match.partnerDataList?.length) {
      for (const pr of match.partnerDataList) {
        if (pr) {
          sources.push(pr);
        }
      }
    }
    for (const record of sources) {
      for (const key of possibleKeys) {
        const v = this.getValueByFlexibleKey(record, key);
        if (v) {
          return v;
        }
      }
    }
    return '';
  }

  private isDetectablePartnerField(field: string): field is 'Date' | 'Montant' | 'Telephone' {
    return field === 'Date' || field === 'Montant' || field === 'Telephone';
  }

  /**
   * Détecte la date, le montant ou le téléphone d'un partenaire à partir des
   * autres colonnes du match : les modèles partenaires n'utilisent pas les
   * mêmes libellés ("Transaction Date & Time", "Horodatage", "Sender Msisdn",
   * "Numéro de téléphone de contrepartie", clés suffixées `_PARTNER_n`, ...).
   *
   * La colonne la plus fiable l'emporte (score), sur partnerData puis sur
   * chaque enregistrement de partnerDataList.
   */
  private detectPartnerField(match: Match, field: 'Date' | 'Montant' | 'Telephone'): string {
    const records: Record<string, any>[] = [];
    if (match.partnerData) {
      records.push(match.partnerData);
    }
    (match.partnerDataList || []).forEach(record => {
      if (record) {
        records.push(record);
      }
    });

    let bestValue = '';
    let bestScore = 0;

    records.forEach(record => {
      Object.keys(record || {}).forEach(rawKey => {
        const rawValue = record[rawKey];
        if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
          return;
        }
        const normalizedKey = this.normalizeColumnName(rawKey);
        if (!normalizedKey) {
          return;
        }
        const score = this.partnerFieldScore(field, normalizedKey);
        if (score > bestScore) {
          bestScore = score;
          bestValue = String(rawValue).trim();
        }
      });
    });

    return bestValue;
  }

  /**
   * Score de pertinence d'une colonne partenaire pour un champ donné.
   * 0 = colonne non pertinente ; plus le score est élevé, plus la valeur est fiable.
   */
  private partnerFieldScore(field: 'Date' | 'Montant' | 'Telephone', normalizedKey: string): number {
    switch (field) {
      case 'Date':
        if (this.keyMatchesAny(normalizedKey, ['dateannulation', 'datecreation', 'datemodification', 'dateimport'])) {
          return 0;
        }
        if (this.keyMatchesAny(normalizedKey, ['datetransaction', 'transactiondate'])) return 100;
        if (normalizedKey.includes('horodatage')) return 95;
        if (this.keyMatchesAny(normalizedKey, ['operdate', 'dateoperation', 'operationdate', 'dateop'])) return 90;
        if (this.keyMatchesAny(normalizedKey, ['requestdate', 'completiontime', 'initiationtime', 'postingdate'])) return 85;
        if (normalizedKey === 'date') return 80;
        if (normalizedKey.includes('date') || normalizedKey.includes('time')) return 60;
        if (normalizedKey.includes('jour')) return 40;
        return 0;

      case 'Montant':
        // Les frais, commissions, taxes et soldes ne sont pas le montant de la transaction.
        if (this.keyMatchesAny(normalizedKey, ['fee', 'frais', 'commission', 'tax', 'charge', 'balance', 'solde'])) {
          return 0;
        }
        if (this.keyMatchesAny(normalizedKey, ['transactionamount', 'montanttransaction'])) return 100;
        if (['amount', 'montant', 'mnt', 'valeur'].includes(normalizedKey)) return 95;
        if (this.keyMatchesAny(normalizedKey, ['amount', 'montant', 'valeur'])) return 85;
        if (normalizedKey.includes('paidin')) return 75;
        if (normalizedKey.includes('withdrawn') || normalizedKey.includes('withdrawal')) return 70;
        if (normalizedKey.includes('total')) return 50;
        return 0;

      case 'Telephone':
        if (this.keyMatchesAny(normalizedKey, ['account', 'compte', 'iban', 'wallet', 'transactionid'])) {
          return 0;
        }
        // Émetteur / payeur / initiateur : le client à contacter en priorité.
        if (this.keyMatchesAny(normalizedKey, [
          'payermobilenumber', 'sendermsisdn', 'sendermobilenumber', 'senderphone',
          'payerphone', 'initiatormsisdn', 'initiatormobilenumber', 'initiatorphone'
        ])) return 100;
        // Destinataire / bénéficiaire.
        if (this.keyMatchesAny(normalizedKey, [
          'receivermsisdn', 'receivermobilenumber', 'receiverphonenumber', 'payeemobilenumber',
          'payeemsisdn', 'beneficiaryphone', 'beneficiarymobilenumber'
        ])) return 90;
        if (this.keyMatchesAny(normalizedKey, ['msisdn', 'mobilenumber', 'phonenumber'])) return 85;
        if (['telephone', 'phone', 'mobile', 'tel'].includes(normalizedKey)) return 80;
        if (this.keyMatchesAny(normalizedKey, ['telephone', 'phone', 'gsm'])) return 70;
        if (normalizedKey.includes('oppositeparty')) return 30;
        return 0;
    }
  }

  private keyMatchesAny(normalizedKey: string, tokens: string[]): boolean {
    return tokens.some(token => normalizedKey.includes(token));
  }

  private getValueFromMatchForSuivi(match: Match, label: string, type: 'bo' | 'partner'): string {
    const sources: Record<string, any>[] = [];
    if (type === 'bo') {
      if (match.boData) sources.push(match.boData);
    } else {
      if (match.partnerData) sources.push(match.partnerData);
      if (match.partnerDataList?.length) {
        match.partnerDataList.forEach(p => { if (p) sources.push(p); });
      }
    }
    const keys = this.suiviTrxLabelMap[label] || [label];
    const targetNorm = this.normalizeColumnName(label);
    for (const record of sources) {
      for (const k of keys) {
        if (record[k] !== undefined && record[k] !== null && String(record[k]).trim() !== '') {
          return String(record[k]).trim();
        }
      }
      // Repli sur les clés mal encodées / aux libellés équivalents
      if (targetNorm) {
        for (const rawKey of Object.keys(record)) {
          if (this.normalizeColumnName(rawKey) !== targetNorm) {
            continue;
          }
          const value = record[rawKey];
          if (value !== undefined && value !== null && String(value).trim() !== '') {
            return String(value).trim();
          }
        }
      }
    }
    return '';
  }

  /**
   * Construit les données de préremplissage pour ecart-bo-summary à partir des correspondances affichées.
   * Cloisonnement par service : si plusieurs services distincts sont présents, on produit une
   * ligne par service (montant/nombre agrégés par service). Sinon, une seule ligne globale.
   * Agence : "multiAgence" si plusieurs agences distinctes, sinon l'agence unique.
   */
  getMatchesSummaryForEcartBoSummary(): EcartBoSummaryPrefill | null {
    const matches = this.filteredMatches;
    if (!matches || matches.length === 0) {
      return null;
    }
    const serviceKeys = [
      'Service',
      'service',
      'SERVICE',
      'serv',
      'Serv',
      'Type Opération',
      'Type Operation',
      'Type operation',
      'type operation',
      'Type service',
      'Operation',
      'Opération',
      'Service BO'
    ];
    const agenceKeys = [
      'Agence',
      'agence',
      'AGENCY',
      'Agency',
      'Zone',
      'zone',
      'Agence zone',
      'Agence/Zone',
      'Agence BO',
      'BO agence',
      'BO agence/zone'
    ];
    const paysKeys = [
      'Pays',
      'pays',
      'PAYS',
      'country',
      'Country',
      'GRX',
      'grx',
      'Destination',
      'destination',
      'Code pays',
      'Pays destination',
      'Country code'
    ];
    const dateKeys = ['Date', 'date', 'DATE', 'jour', 'Jour', 'JOUR', 'dateTransaction', 'DateTransaction'];

    // Pré-lecture des valeurs par correspondance (évite de reparcourir plusieurs fois les grands volumes).
    const rows = matches.map(match => ({
      service: this.getValueFromMatch(match, serviceKeys),
      pays: this.getValueFromMatch(match, paysKeys),
      date: this.getValueFromMatch(match, dateKeys),
      volume: this.getMatchVolume(match)
    }));
    const agencies = new Set<string>();
    for (const match of matches) {
      const ag = this.getValueFromMatch(match, agenceKeys);
      if (ag) agencies.add(ag);
    }
    const agence = agencies.size > 1 ? 'multiAgence' : (Array.from(agencies)[0] || '');

    const distinctServices = [...new Set(rows.map(r => (r.service || '').trim()).filter(Boolean))];
    if (distinctServices.length === 0) {
      return null;
    }
    const firstService = distinctServices[0];

    // Cloisonnement par service : quand plusieurs services, ce sont des lignes en attente
    // gérées par saveToEcartBoSummary(). Ici on renvoie la ligne du premier service pour
    // rester rétro-compatible avec un appel unique (cas mono-service).
    const serviceOnly = firstService;
    const serviceRows = rows.filter(r => r.service === serviceOnly);
    const pays = serviceRows.map(r => r.pays).find(Boolean) || '';
    const date = serviceRows.map(r => r.date).find(Boolean) || '';
    const volume = serviceRows.reduce((sum, r) => sum + r.volume, 0);
    const nombre = serviceRows.length;

    if (!pays) {
      return null;
    }

    let dateFormatted = date;
    if (dateFormatted) {
      try {
        const d = new Date(dateFormatted);
        if (!isNaN(d.getTime())) {
          dateFormatted = d.toISOString().split('T')[0];
        }
      } catch {
        dateFormatted = new Date().toISOString().split('T')[0];
      }
    } else {
      dateFormatted = new Date().toISOString().split('T')[0];
    }

    return {
      date: dateFormatted,
      agence,
      service: serviceOnly,
      pays,
      nombre,
      volume
    };
  }

  /** Renvoie les lignes en attente par service (montant + nombre agrégés par service), ou null si données insuffisantes. */
  private buildMatchesPendingLinesByService(): EcartBoSummaryPendingLine[] | null {
    const matches = this.filteredMatches;
    if (!matches || matches.length === 0) {
      return null;
    }
    const serviceKeys = [
      'Service',
      'service',
      'SERVICE',
      'serv',
      'Serv',
      'Type Opération',
      'Type Operation',
      'Type operation',
      'type operation',
      'Type service',
      'Operation',
      'Opération',
      'Service BO'
    ];
    const paysKeys = [
      'Pays',
      'pays',
      'PAYS',
      'country',
      'Country',
      'GRX',
      'grx',
      'Destination',
      'destination',
      'Code pays',
      'Pays destination',
      'Country code'
    ];
    const dateKeys = ['Date', 'date', 'DATE', 'jour', 'Jour', 'JOUR', 'dateTransaction', 'DateTransaction'];

    const rows = matches.map(match => ({
      service: (this.getValueFromMatch(match, serviceKeys) || '').trim(),
      pays: this.getValueFromMatch(match, paysKeys) || '',
      date: this.getValueFromMatch(match, dateKeys) || '',
      volume: this.getMatchVolume(match)
    }));

    const byService = new Map<string, { pays: string; date: string; nombre: number; volume: number }>();
    for (const r of rows) {
      if (!r.service) continue;
      const agg = byService.get(r.service) || { pays: '', date: '', nombre: 0, volume: 0 };
      agg.nombre += 1;
      agg.volume += r.volume;
      if (!agg.pays && r.pays) agg.pays = r.pays;
      if (!agg.date && r.date) agg.date = r.date;
      byService.set(r.service, agg);
    }

    const lines: EcartBoSummaryPendingLine[] = [];
    for (const [service, agg] of byService) {
      if (!agg.pays) continue;
      let dateFormatted = agg.date;
      if (dateFormatted) {
        const d = new Date(dateFormatted);
        if (!isNaN(d.getTime())) {
          dateFormatted = d.toISOString().split('T')[0];
        }
      } else {
        dateFormatted = new Date().toISOString().split('T')[0];
      }
      lines.push({
        agence: 'multiAgence',
        service,
        pays: agg.pays,
        montant: agg.volume,
        date: dateFormatted,
        statut: 'en cours',
        nombreTransactions: agg.nombre
      });
    }
    return lines.length > 0 ? lines : null;
  }

  /** Montant/volume associé à une correspondance (BO puis partenaire). */
  private getMatchVolume(match: Match): number {
    const boData = match.boData || {};
    const volumeKeys = ['montant', 'Montant', 'MONTANT', 'Volume', 'volume', 'amount', 'Amount'];
    for (const key of volumeKeys) {
      const originalKey = this.getOriginalKey(boData, key);
      const raw = boData[originalKey];
      if (raw) {
        const value = parseFloat(String(raw));
        if (!isNaN(value)) return value;
      }
    }
    const partnerData = match.partnerData || {};
    for (const key of volumeKeys) {
      const originalKey = this.getOriginalKey(partnerData, key);
      const raw = partnerData[originalKey];
      if (raw) {
        const value = parseFloat(String(raw));
        if (!isNaN(value)) return value;
      }
    }
    return 0;
  }

  /**
   * Enregistre les données des correspondances pour préremplir ecart-bo-summary, puis navigue vers /ecart-bo-summary.
   * Cloisonnement par service : si plusieurs services sont présents, on enregistre une ligne en attente
   * par service (à valider puis sauvegarder sur la page de destination). Sinon, formulaire prérempli unique.
   */
  saveToEcartBoSummary(): void {
    const matches = this.filteredMatches;
    const serviceKeys = [
      'Service',
      'service',
      'SERVICE',
      'serv',
      'Serv',
      'Type Opération',
      'Type Operation',
      'Type operation',
      'type operation',
      'Type service',
      'Operation',
      'Opération',
      'Service BO'
    ];
    const distinctServices = matches
      ? [...new Set(matches.map(m => this.getValueFromMatch(m, serviceKeys)).map(v => (v || '').trim()).filter(Boolean))]
      : [];
    const multipleServices = distinctServices.length > 1;

    if (multipleServices) {
      const lines = this.buildMatchesPendingLinesByService();
      if (!lines || lines.length === 0) {
        this.popupService.showWarning(this.t('MSG.cannotPrepareServiceCountry'));
        return;
      }
      this.ecartBoSummaryService.setPendingLinesFromEcartBo(lines, 'matches');
      this.popupService.showSuccess(this.t('MSG.linesPerServiceReady', { count: lines.length }));
      this.router.navigate(['/ecart-bo-summary']);
      this.cdr.markForCheck();
      return;
    }

    const prefill = this.getMatchesSummaryForEcartBoSummary();
    if (!prefill) {
      this.popupService.showWarning(this.t('MSG.cannotPrepareAgencyServiceCountry'));
      return;
    }
    this.ecartBoSummaryService.setPrefillFromMatches(prefill, 'matches');
    this.router.navigate(['/ecart-bo-summary']);
    this.cdr.markForCheck();
  }

  scrollToTop(): void {
    this.el.nativeElement.scrollTo({ top: 0, behavior: 'smooth' });
  }

  onTableScroll(event: Event): void {
    const el = event.target as HTMLDivElement;
    this.tableScrollLeft = el.scrollLeft;
    this.tableScrollMax = el.scrollWidth - el.clientWidth;
    this.cdr.markForCheck();
  }

  scrollTableLeft(): void {
    this.tableWrapperRef?.nativeElement.scrollBy({ left: -this.TABLE_SCROLL_STEP, behavior: 'smooth' });
  }

  scrollTableRight(): void {
    this.tableWrapperRef?.nativeElement.scrollBy({ left: this.TABLE_SCROLL_STEP, behavior: 'smooth' });
  }

  private updateTableScrollState(): void {
    const el = this.tableWrapperRef?.nativeElement;
    if (el) {
      this.tableScrollLeft = el.scrollLeft;
      this.tableScrollMax = el.scrollWidth - el.clientWidth;
      this.cdr.markForCheck();
    }
  }
}

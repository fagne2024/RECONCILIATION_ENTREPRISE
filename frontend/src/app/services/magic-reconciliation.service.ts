import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AutoProcessingService, AutoProcessingModel } from './auto-processing.service';
import { ReconciliationService } from './reconciliation.service';
import { AppStateService } from './app-state.service';
import { KeySuggestionService } from './key-suggestion.service';
import {
  BO_CONDITIONAL_KEY_COLUMN,
  BoModelHint,
  PARTNER_CONDITIONAL_KEY_COLUMN,
  PartnerConditionalKeysService
} from './partner-conditional-keys.service';
import { ReconciliationResponse } from '../models/reconciliation-response.model';
import { COLONNE_COMPARAISON_MONTANT } from '../models/reconciliation-request.model';
import { bruteForceReconciliationKeyMatch } from '../utils/reconciliation-key.util';
import { AutoDiscoveryReconciliationService, ReconciliationPlan, ColumnProfile } from './auto-discovery-reconciliation.service';
import { I18nService } from './i18n/i18n.service';

export interface MagicServiceMatch {
  /** Libellé canonique côté partenaire (ex. CASHINOMCI). */
  partnerService: string;
  /** Valeurs distinctes côté BO rattachées à ce service (ex. CASHINOMCIPART2, MYTP_CASHINOMCI). */
  boServices: string[];
}

export interface MagicServiceSummary {
  service: string;
  partnerFileName?: string;
  partnerService?: string;
  boServices?: string;
  boServiceColumn?: string;
  partnerServiceColumn?: string;
  totalMatches: number;
  totalBoOnly: number;
  totalPartnerOnly: number;
  totalBoRecords: number;
  totalPartnerRecords: number;
  jobId?: string;
  /** Modèle partenaire dont la configuration a fourni les clés (absent : clés détectées automatiquement). */
  modelName?: string;
  /** Modèle BO reconnu pour le fichier BO. */
  boModelName?: string;
  /** Colonnes clés réellement envoyées à la réconciliation. */
  boKeyColumn?: string;
  partnerKeyColumn?: string;
  /** Origine des clés : configuration du modèle ou détection automatique. */
  keySource?: 'model' | 'discovery';
  /** Écarts à la configuration (clé non configurée utilisée, clés conditionnelles non appliquées…). */
  keyWarnings?: string[];
  /** Type de service présent seulement chez le partenaire : toutes ses lignes sont des écarts partenaire. */
  partnerOnlyService?: boolean;
}

/** Groupe des lignes partenaire sans valeur de service. */
export const MAGIC_NO_SERVICE_LABEL = 'SANS SERVICE';

export interface MagicPartnerInput {
  fileName: string;
  data: Record<string, string>[];
  /** Nom du modèle déjà reconnu pour ce fichier (ex. listing du drive) : prioritaire sur le motif. */
  modelName?: string | null;
}

/** Options d'une réconciliation magique pour un fichier partenaire. */
export interface MagicRunOptions {
  /** Modèle partenaire reconnu en amont (drive) : prioritaire sur la reconnaissance par motif. */
  partnerModelName?: string | null;
  /** Modèle BO reconnu en amont (drive). */
  boModelName?: string | null;
}

/** Clés résolues pour un couple BO / partenaire, avec leur origine. */
interface MagicKeyResolution {
  boKeyColumn: string;
  partnerKeyColumn: string;
  model?: AutoProcessingModel;
  discoveryPlan?: any;
  warnings: string[];
}

export interface MatchedServiceColumns {
  boColumn: string;
  partnerColumn: string;
  overlapScore: number;
}

export interface MagicReconciliationResult {
  response: ReconciliationResponse;
  mode: 'pattern' | 'discovery' | 'mixed';
  serviceSummaries: MagicServiceSummary[];
  boKeyColumn: string;
  partnerKeyColumn: string;
  boModelName?: string;
  partnerModelName?: string;
  partnerFileNames?: string[];
  warnings?: string[];
}

export interface MagicReconciliationProgress {
  step: string;
  current?: number;
  total?: number;
  percentage?: number;
}

/** Concurrence max pour les réconciliations par service / partenaire. */
const MAGIC_SERVICE_CONCURRENCY = 3;
const MAGIC_PARTNER_CONCURRENCY = 2;

/** Suivi de progression globale quand plusieurs services sont réconciliés en parallèle. */
class MagicMultiServiceProgressTracker {
  private readonly finished = new Set<number>();
  private readonly running = new Map<number, number>();

  constructor(
    private readonly totalServices: number,
    private readonly onProgress?: (p: MagicReconciliationProgress) => void
  ) {}

  report(serviceIndex: number, service: string, step: string, percentage?: number): void {
    const normalizedStep = step.trim();
    const isCompleteStep = percentage === 100 || /termin/i.test(normalizedStep);

    if (isCompleteStep) {
      this.running.delete(serviceIndex);
      this.finished.add(serviceIndex);
    } else if (typeof percentage === 'number') {
      this.running.set(serviceIndex, percentage);
    }

    const slice = this.totalServices > 0 ? 100 / this.totalServices : 100;
    let overall = this.finished.size * slice;
    for (const pct of this.running.values()) {
      overall += (pct / 100) * slice;
    }

    const allDone = this.finished.size >= this.totalServices;
    const rounded = allDone ? 100 : Math.min(99, Math.round(overall));
    const activeCount = this.finished.size + this.running.size;

    this.onProgress?.({
      step: `Service ${serviceIndex}/${this.totalServices} « ${service} » — ${normalizedStep || I18nService.t('ETA.status.inProgress')}`,
      current: Math.min(Math.max(activeCount, this.finished.size), this.totalServices),
      total: this.totalServices,
      percentage: rounded
    });
  }

  reportFinalization(step: string, percentage: number): void {
    this.onProgress?.({
      step,
      current: this.totalServices,
      total: this.totalServices,
      percentage
    });
  }
}
/** Longueur minimale pour un rapprochement par sous-chaîne (évite les faux positifs courts). */
const MIN_SERVICE_PARTIAL_TOKEN_LENGTH = 5;

@Injectable({ providedIn: 'root' })
export class MagicReconciliationService {

  constructor(
    private autoProcessingService: AutoProcessingService,
    private reconciliationService: ReconciliationService,
    private keySuggestionService: KeySuggestionService,
    private partnerConditionalKeysService: PartnerConditionalKeysService,
    private autoDiscoveryService: AutoDiscoveryReconciliationService,
    private appStateService: AppStateService
  ) {}

  async runMultiPartner(
    boFileName: string,
    boData: Record<string, string>[],
    partners: MagicPartnerInput[],
    onProgress?: (p: MagicReconciliationProgress) => void,
    boModelName?: string | null
  ): Promise<MagicReconciliationResult> {
    if (!partners.length) {
      throw new Error(I18nService.t('MSG.msg.aucunFichierPartenaireSelectionne'));
    }
    if (partners.length === 1) {
      const models = await this.loadTraitementModels();
      const single = await this.run(
        boFileName,
        partners[0].fileName,
        boData,
        partners[0].data,
        onProgress,
        models,
        { partnerModelName: partners[0].modelName, boModelName }
      );
      return {
        ...single,
        partnerFileNames: [partners[0].fileName],
        serviceSummaries: single.serviceSummaries.map(s => ({
          ...s,
          partnerFileName: partners[0].fileName
        }))
      };
    }

    const models = await this.loadTraitementModels();
    const merged = this.emptyResponse();
    const allSummaries: MagicServiceSummary[] = [];
    const warnings: string[] = [];
    let lastBoKey = '';
    let lastPartnerKey = '';
    let lastBoModel: string | undefined;
    let lastPartnerModel: string | undefined;
    let usedPattern = false;
    let usedDiscovery = false;

    const partnerResults = await this.runPool(
      partners,
      MAGIC_PARTNER_CONCURRENCY,
      async (partner, i) => {
        onProgress?.({
          step: I18nService.t('MSG.msg.partenaireEnCours', { p0: i + 1, p1: partners.length, p2: partner.fileName }),
          current: i + 1,
          total: partners.length
        });

        try {
          const result = await this.run(
            boFileName,
            partner.fileName,
            boData,
            partner.data,
            sub => onProgress?.({
              step: `[${partner.fileName}] ${sub.step}`,
              percentage: sub.percentage
            }),
            models,
            { partnerModelName: partner.modelName, boModelName }
          );
          return { partner, result, error: null as string | null };
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return { partner, result: null, error: msg };
        }
      }
    );

    if (partners.length > 1) {
      onProgress?.({
        step: I18nService.t('MSG.msg.finalisationMultiPartenaire'),
        current: partners.length,
        total: partners.length,
        percentage: 99
      });
    }

    for (const entry of partnerResults) {
      if (entry.error || !entry.result) {
        warnings.push(`${entry.partner.fileName} : ${entry.error ?? 'erreur inconnue'}`);
        continue;
      }

      const result = entry.result;
      if (result.warnings?.length) {
        warnings.push(...result.warnings.map(w => `${entry.partner.fileName} : ${w}`));
      }
      if (result.mode === 'pattern') {
        usedPattern = true;
      } else {
        usedDiscovery = true;
      }

      this.mergeResponses(
        merged,
        this.tagResponseWithPartnerFile(result.response, entry.partner.fileName)
      );
      allSummaries.push(
        ...result.serviceSummaries.map(s => ({
          ...s,
          partnerFileName: entry.partner.fileName
        }))
      );
      lastBoKey = result.boKeyColumn;
      lastPartnerKey = result.partnerKeyColumn;
      lastBoModel = result.boModelName;
      lastPartnerModel = result.partnerModelName;
    }

    if (!allSummaries.length) {
      throw new Error(
        warnings.length
          ? I18nService.t('MSG.msg.aucuneReconciliationReussie', { p0: warnings.join('\n') })
          : I18nService.t('MSG.msg.aucuneReconciliationReussie2')
      );
    }

    onProgress?.({
      step: I18nService.t('DASH.reconciliationCompleted'),
      current: partners.length,
      total: partners.length,
      percentage: 100
    });

    return {
      response: merged,
      mode: usedPattern && usedDiscovery ? 'mixed' : usedPattern ? 'pattern' : 'discovery',
      serviceSummaries: allSummaries,
      boKeyColumn: lastBoKey,
      partnerKeyColumn: lastPartnerKey,
      boModelName: lastBoModel,
      partnerModelName: lastPartnerModel,
      partnerFileNames: partners.map(p => p.fileName),
      warnings: warnings.length ? warnings : undefined
    };
  }

  async run(
    boFileName: string,
    partnerFileName: string,
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    onProgress?: (p: MagicReconciliationProgress) => void,
    preloadedModels?: AutoProcessingModel[],
    options?: MagicRunOptions
  ): Promise<MagicReconciliationResult> {
    onProgress?.({ step: I18nService.t('MSG.msg.analyseDe', { p0: partnerFileName }) });

    const models = preloadedModels ?? await this.loadTraitementModels();
    // Même choix que le serveur (SharepointOpGu1Service.recognize) : modèle désigné par le drive,
    // sinon motif le plus précis (*MOOVGA* l'emporte sur *MOOV*), jamais le premier de la liste.
    const boModel = this.findModelForFile(models, boFileName, 'bo', options?.boModelName);
    const partnerModel = this.findModelForFile(models, partnerFileName, 'partner', options?.partnerModelName);

    let keyResult: MagicKeyResolution | null = null;
    let mode: 'pattern' | 'discovery' = 'discovery';

    onProgress?.({ step: I18nService.t('MSG.msg.rechercheDesClesPour', { p0: partnerFileName }) });
    if (partnerModel) {
      // Un modèle reconnaît le fichier : sa configuration fait foi. Pas de détection automatique
      // de repli, qui choisirait d'autres colonnes que celles configurées.
      keyResult = this.resolveKeysFromConfiguredModel(partnerModel, boData, partnerData, boModel);
      mode = 'pattern';
    } else {
      onProgress?.({ step: I18nService.t('MSG.msg.detectionAutomatiqueDesClesPour', { p0: partnerFileName }) });
      const discovered = this.discoverKeysFromColumns(boData, partnerData);
      keyResult = discovered
        ? {
          ...discovered,
          warnings: [I18nService.t('MSG.msg.magicAucunModele', {
            p0: discovered.boKeyColumn,
            p1: discovered.partnerKeyColumn
          })]
        }
        : null;
      mode = 'discovery';
    }

    if (!keyResult) {
      throw new Error(
        I18nService.t('MSG.msg.impossibleDeDeterminerLesColonnesCles') +
        I18nService.t('MSG.msg.utilisezLeModeAssistePourConfigurer')
      );
    }

    let processedBo: Record<string, string>[];
    let processedPartner: Record<string, string>[];

    if (keyResult.discoveryPlan) {
      const plan = keyResult.discoveryPlan;
      console.log('[MagicReconciliation] Plan de réconciliation auto-découvert:', {
        mappings: plan.columnMappings.map((m: any) => `${m.a} ↔ ${m.b} (${m.nature}, ${(m.confidence * 100).toFixed(0)}%)`),
        passes: plan.passes.map((p: any) => `${p.name}: ${(p.estimatedMatchRate * 100).toFixed(0)}% estimé`),
        risks: plan.risks,
        estimatedGlobalMatchRate: (plan.estimatedGlobalMatchRate * 100).toFixed(1) + '%',
      });
      if (plan.openQuestions.length) {
        console.warn('[MagicReconciliation] Questions ouvertes:', plan.openQuestions);
      }
      // Appliquer les normalisations du plan découvert aux données
      processedBo = this.applyDiscoveryNormalizations(boData, plan.normalizations, 'A');
      processedPartner = this.applyDiscoveryNormalizations(partnerData, plan.normalizations, 'B');
    } else {
      processedBo = boData;
      processedPartner = partnerData;
    }

    let boKeyColumn = keyResult.boKeyColumn;
    let partnerKeyColumn = keyResult.partnerKeyColumn;
    const foundModel = keyResult.model;
    // Modèle partenaire rattaché à plusieurs modèles BO : configuration du modèle BO utilisé.
    const usedModel = foundModel
      ? this.partnerConditionalKeysService.specializeForBoModel(foundModel, processedBo, boModel)
      : undefined;
    const keyWarnings = [...keyResult.warnings];
    if (usedModel?.reconciliationKeys?.boTreatments) {
      processedBo = this.applyBoTreatments(processedBo, usedModel.reconciliationKeys.boTreatments);
    }

    if (usedModel) {
      const prepared = this.partnerConditionalKeysService.applyModelConditionalKeys(
        processedBo,
        processedPartner,
        usedModel
      );
      if (prepared) {
        processedBo = prepared.boData;
        processedPartner = prepared.partnerData;
        boKeyColumn = prepared.boKeyColumn;
        partnerKeyColumn = prepared.partnerKeyColumn;
      }
      keyWarnings.push(...this.checkKeysAgainstConfig(usedModel, boKeyColumn, partnerKeyColumn, processedBo, processedPartner));
    }
    const uniqueWarnings = [...new Set(keyWarnings)];
    const keyInfo = {
      modelName: usedModel?.name,
      boModelName: boModel?.name,
      boKeyColumn,
      partnerKeyColumn,
      keySource: (usedModel ? 'model' : 'discovery') as 'model' | 'discovery',
      keyWarnings: uniqueWarnings.length ? uniqueWarnings : undefined
    };
    console.log('[MagicReconciliation] Modèle et clés retenus:', { partnerFileName, ...keyInfo });

    const serviceColumns =
      this.findServiceColumnsByHeader(processedBo, processedPartner)
      ?? this.findServiceColumnsByContent(processedBo, processedPartner);
    const serviceMatches = serviceColumns
      ? this.findServiceMatches(processedBo, processedPartner, serviceColumns.boColumn, serviceColumns.partnerColumn)
      : [];

    console.log('[MagicReconciliation] Clés finales:', { boKeyColumn, partnerKeyColumn });
    console.log('[MagicReconciliation] Colonnes service:', { bo: serviceColumns?.boColumn, partner: serviceColumns?.partnerColumn });
    console.log('[MagicReconciliation] Services matchés:', serviceMatches.map(m => m.partnerService));
    console.log('[MagicReconciliation] Échantillon clés BO (5):', processedBo.slice(0,5).map(r => r[boKeyColumn]));
    console.log('[MagicReconciliation] Échantillon clés Partner (5):', processedPartner.slice(0,5).map(r => r[partnerKeyColumn]));

    onProgress?.({
      step: serviceMatches.length > 1
        ? I18nService.t('MSG.msg.reconciliationParServiceCommunsEnCours', { p0: serviceMatches.length })
        : serviceMatches.length === 1
          ? I18nService.t('MSG.msg.reconciliationDuServiceEnCours', { p0: serviceMatches[0].partnerService })
          : I18nService.t('MSG.msg.lancementDeLaReconciliationEnCours'),
      current: 0,
      total: Math.max(serviceMatches.length, 1)
    });

    if (serviceMatches.length >= 1 && serviceColumns) {
      const merged = await this.reconcilePerService(
        processedBo,
        processedPartner,
        serviceMatches,
        serviceColumns.boColumn,
        serviceColumns.partnerColumn,
        boKeyColumn,
        partnerKeyColumn,
        partnerFileName,
        onProgress
      );
      return {
        response: merged.response,
        mode,
        serviceSummaries: merged.summaries.map(s => ({ ...s, ...keyInfo, partnerFileName })),
        boKeyColumn,
        partnerKeyColumn,
        boModelName: boModel?.name,
        partnerModelName: partnerModel?.name,
        warnings: keyInfo.keyWarnings
      };
    }

    if (serviceColumns && serviceMatches.length === 0) {
      throw new Error(
        I18nService.t('MSG.msg.aucunServiceCommunTrouveEntreLes') +
        I18nService.t('MSG.msg.verifiezQueLesColonnesDeService')
      );
    }

    const response = this.tagResponseWithPartnerFile(
      await this.reconcileOnce(
        processedBo,
        processedPartner,
        boKeyColumn,
        partnerKeyColumn,
        (step, percentage) => onProgress?.({
          step,
          current: 1,
          total: 1,
          percentage
        })
      ),
      partnerFileName
    );

    onProgress?.({
      step: I18nService.t('DASH.reconciliationCompleted'),
      current: 1,
      total: 1,
      percentage: 100
    });

    return {
      response,
      mode,
      serviceSummaries: [{
        service: 'Tous',
        partnerFileName,
        totalMatches: response.totalMatches,
        totalBoOnly: response.totalBoOnly,
        totalPartnerOnly: response.totalPartnerOnly,
        totalBoRecords: response.totalBoRecords,
        totalPartnerRecords: response.totalPartnerRecords,
        ...keyInfo
      }],
      boKeyColumn,
      partnerKeyColumn,
      boModelName: boModel?.name,
      partnerModelName: partnerModel?.name,
      warnings: keyInfo.keyWarnings
    };
  }

  private async reconcilePerService(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    serviceMatches: MagicServiceMatch[],
    boServiceCol: string,
    partnerServiceCol: string,
    boKeyColumn: string,
    partnerKeyColumn: string,
    partnerFileName: string,
    onProgress?: (p: MagicReconciliationProgress) => void
  ): Promise<{ response: ReconciliationResponse; summaries: MagicServiceSummary[] }> {
    const summaries: MagicServiceSummary[] = [];
    const merged: ReconciliationResponse = {
      matches: [],
      boOnly: [],
      partnerOnly: [],
      mismatches: [],
      totalBoRecords: 0,
      totalPartnerRecords: 0,
      totalMatches: 0,
      totalMismatches: 0,
      totalBoOnly: 0,
      totalPartnerOnly: 0
    };

    const totalServices = serviceMatches.length;
    const serviceProgress = new MagicMultiServiceProgressTracker(totalServices, onProgress);

    const serviceResults = await this.runPool(
      serviceMatches,
      MAGIC_SERVICE_CONCURRENCY,
      async (match, i) => {
        const service = match.partnerService;
        const serviceIndex = i + 1;
        serviceProgress.report(serviceIndex, service, I18nService.t('MSG.inProgress'));

        const boServiceSet = new Set(match.boServices);
        const boSlice = boData.filter(row => boServiceSet.has((row[boServiceCol] || '').trim()));
        const partnerSlice = partnerData.filter(row =>
          this.serviceValuesMatch((row[partnerServiceCol] || '').trim(), match.partnerService)
        );
        if (!boSlice.length && !partnerSlice.length) {
          serviceProgress.report(serviceIndex, service, I18nService.t('CPT.Aucunedonnée'), 100);
          return null;
        }

        const taggedBo = this.tagRowsForMagic(boSlice, service, partnerFileName);
        const taggedPartner = this.tagRowsForMagic(partnerSlice, service, partnerFileName);

        const result = await this.reconcileOnce(
          taggedBo,
          taggedPartner,
          boKeyColumn,
          partnerKeyColumn,
          (step, percentage) => serviceProgress.report(serviceIndex, service, step, percentage)
        );

        serviceProgress.report(serviceIndex, service, I18nService.t('DASH.reconciliationCompleted'), 100);
        return { match, result };
      }
    );

    serviceProgress.reportFinalization(I18nService.t('MSG.msg.agregationDesResultats'), 99);

    for (const entry of serviceResults) {
      if (!entry) {
        continue;
      }
      const { match, result } = entry;
      const service = match.partnerService;
      summaries.push({
        service,
        partnerFileName,
        partnerService: service,
        boServices: match.boServices.join(', '),
        boServiceColumn: boServiceCol,
        partnerServiceColumn: partnerServiceCol,
        totalMatches: result.totalMatches,
        totalBoOnly: result.totalBoOnly,
        totalPartnerOnly: result.totalPartnerOnly,
        totalBoRecords: result.totalBoRecords,
        totalPartnerRecords: result.totalPartnerRecords,
        jobId: result.progressSessionId
      });
      this.appendReconcileResult(merged, result, service, partnerFileName);
    }

    // Types partenaire sans équivalent BO (ex. ALLOCATE, DELOCATE sur AIRTELGA) : ils étaient
    // ignorés en silence ; ce sont des écarts partenaire, un onglet par type.
    this.appendUnmatchedPartnerServices(
      merged,
      summaries,
      partnerData,
      serviceMatches,
      boServiceCol,
      partnerServiceCol,
      partnerFileName
    );

    serviceProgress.reportFinalization(I18nService.t('DASH.reconciliationCompleted'), 100);

    return { response: merged, summaries };
  }

  /**
   * Lignes partenaire dont le service ne correspond à aucun service BO (même règle de
   * rapprochement que le découpage par service) : ajoutées en écarts partenaire, regroupées par
   * valeur de service. Les lignes sans service forment le groupe « SANS SERVICE ».
   */
  appendUnmatchedPartnerServices(
    merged: ReconciliationResponse,
    summaries: MagicServiceSummary[],
    partnerData: Record<string, string>[],
    serviceMatches: MagicServiceMatch[],
    boServiceCol: string,
    partnerServiceCol: string,
    partnerFileName: string
  ): void {
    const groups = new Map<string, Record<string, string>[]>();
    for (const row of partnerData) {
      const value = (row[partnerServiceCol] || '').trim();
      if (value && serviceMatches.some(m => this.serviceValuesMatch(value, m.partnerService))) {
        continue;
      }
      const label = value || MAGIC_NO_SERVICE_LABEL;
      let bucket = groups.get(label);
      if (!bucket) {
        bucket = [];
        groups.set(label, bucket);
      }
      bucket.push(row);
    }

    const labels = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    for (const service of labels) {
      const rows = groups.get(service)!;
      for (const row of rows) {
        merged.partnerOnly.push({ ...row, _magicService: service, _magicPartnerFile: partnerFileName });
      }
      merged.totalPartnerRecords += rows.length;
      merged.totalPartnerOnly += rows.length;
      summaries.push({
        service,
        partnerFileName,
        partnerService: service,
        boServices: '',
        boServiceColumn: boServiceCol,
        partnerServiceColumn: partnerServiceCol,
        totalMatches: 0,
        totalBoOnly: 0,
        totalPartnerOnly: rows.length,
        totalBoRecords: 0,
        totalPartnerRecords: rows.length,
        partnerOnlyService: true
      });
    }
  }

  /**
   * Ajoute le résultat d'un service au résultat fusionné. Les lignes viennent d'une réponse
   * serveur (objets neufs, propres à ce service) : elles sont marquées sur place, sans copie.
   * Les gros volumes (> 100 000 lignes) faisaient planter le navigateur : chaque ligne
   * existait 3 à 4 fois en mémoire et push(...tableau) dépasse la pile d'appels.
   */
  private appendReconcileResult(
    merged: ReconciliationResponse,
    result: ReconciliationResponse,
    service: string,
    partnerFileName: string
  ): void {
    const tag = (row: Record<string, string> | null | undefined) => {
      if (row) {
        row['_magicService'] = service;
        row['_magicPartnerFile'] = partnerFileName;
      }
    };
    for (const match of result.matches || []) {
      tag(match.boData);
      tag(match.partnerData);
      merged.matches.push(match);
    }
    for (const row of result.boOnly || []) {
      tag(row);
      merged.boOnly.push(row);
    }
    for (const row of result.partnerOnly || []) {
      tag(row);
      merged.partnerOnly.push(row);
    }
    for (const row of result.mismatches || []) {
      tag(row);
      merged.mismatches.push(row);
    }
    merged.totalBoRecords += result.totalBoRecords;
    merged.totalPartnerRecords += result.totalPartnerRecords;
    merged.totalMatches += result.totalMatches;
    merged.totalMismatches += result.totalMismatches;
    merged.totalBoOnly += result.totalBoOnly;
    merged.totalPartnerOnly += result.totalPartnerOnly;
  }

  private async reconcileOnce(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    boKeyColumn: string,
    partnerKeyColumn: string,
    onStep?: (step: string, percentage?: number) => void
  ): Promise<ReconciliationResponse> {
    // Pas de modelId : le backend appliquerait les règles de traitement de ce modèle aux données BO.
    // L'ancien envoi du « dernier modèle modifié » (sans rapport avec les fichiers) retraitait le BO
    // avec les règles d'un modèle quelconque ; les fichiers du Lanceur sont déjà préparés.
    const request: any = {
      boFileContent: boData,
      partnerFileContent: partnerData,
      boKeyColumn,
      partnerKeyColumn,
      // Clé trouvée + montant différent => écart (incohérence)
      comparisonColumns: [{ boColumn: COLONNE_COMPARAISON_MONTANT, partnerColumn: COLONNE_COMPARAISON_MONTANT }],
      boColumnFilters: [],
      // Mode magique : les modèles restent pris en compte côté serveur.
      manualMode: false
    };
    const response = await firstValueFrom(
      this.reconciliationService.reconcileWithLiveProgress(request, onStep)
    );
    return this.hydratePaginatedResponse(response, onStep);
  }

  /**
   * Au-delà de 5 000 lignes de détail, le backend renvoie une réponse « slim » (totaux seuls,
   * tableaux vides, resultsPaginated=true) et garde le détail en cache sous la session.
   * La réconciliation magique fusionne les lignes de chaque service et l'écran /results
   * compte les lignes filtrées par service : sans rechargement, il affichait 0 correspondance
   * et 0 écart alors que les totaux étaient corrects. On recharge donc toutes les pages ici.
   */
  private async hydratePaginatedResponse(
    response: ReconciliationResponse,
    onStep?: (step: string, percentage?: number) => void
  ): Promise<ReconciliationResponse> {
    const sessionId = response.progressSessionId;
    const expectedRows =
      (response.totalMatches ?? 0) +
      (response.totalBoOnly ?? 0) +
      (response.totalPartnerOnly ?? 0) +
      (response.totalMismatches ?? 0);
    const loadedRows =
      (response.matches?.length ?? 0) +
      (response.boOnly?.length ?? 0) +
      (response.partnerOnly?.length ?? 0) +
      (response.mismatches?.length ?? 0);
    if (!sessionId || !response.resultsPaginated || loadedRows > 0 || expectedRows === 0) {
      return response;
    }

    onStep?.(I18nService.t('MSG.msg.agregationDesResultats'), 99);
    const detail = await this.reconciliationService.loadAllDetailResults(sessionId);
    return {
      ...response,
      matches: detail.matches ?? [],
      boOnly: detail.boOnly ?? [],
      partnerOnly: detail.partnerOnly ?? [],
      mismatches: detail.mismatches ?? [],
      resultsPaginated: false
    };
  }

  private loadTraitementModels(): Promise<AutoProcessingModel[]> {
    return this.autoProcessingService.getAllModels(AutoProcessingService.RECONCILIATION_MODULE);
  }

  private async runPool<T, R>(
    items: T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<R>
  ): Promise<R[]> {
    if (!items.length) {
      return [];
    }

    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const poolSize = Math.max(1, Math.min(concurrency, items.length));

    const runWorker = async (): Promise<void> => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) {
          break;
        }
        results[index] = await worker(items[index], index);
      }
    };

    await Promise.all(Array.from({ length: poolSize }, () => runWorker()));
    return results;
  }

  private indexRowsByColumn(
    data: Record<string, string>[],
    column: string
  ): Map<string, Record<string, string>[]> {
    const map = new Map<string, Record<string, string>[]>();
    for (const row of data) {
      const key = (row[column] || '').trim();
      if (!key) {
        continue;
      }
      let bucket = map.get(key);
      if (!bucket) {
        bucket = [];
        map.set(key, bucket);
      }
      bucket.push(row);
    }
    return map;
  }

  private tagRowsForMagic(
    rows: Record<string, string>[],
    service: string,
    partnerFileName: string
  ): Record<string, string>[] {
    if (!rows.length) {
      return rows;
    }
    const tagged = new Array<Record<string, string>>(rows.length);
    for (let i = 0; i < rows.length; i++) {
      tagged[i] = {
        ...rows[i],
        _magicService: service,
        _magicPartnerFile: partnerFileName
      };
    }
    return tagged;
  }

  private sanitizeProgressDetail(detail?: string): string {
    const trimmed = (detail ?? '').trim();
    if (!trimmed || /^en attente$/i.test(trimmed)) {
      return 'En cours...';
    }
    return trimmed.replace(/en attente/gi, 'En cours');
  }

  private buildServiceProgress(
    service: string,
    index: number,
    total: number,
    detail?: string,
    percentage?: number
  ): MagicReconciliationProgress {
    const safeDetail = this.sanitizeProgressDetail(detail);
    return {
      step: `Service ${index}/${total} « ${service} » — ${safeDetail}`,
      current: index,
      total,
      percentage
    };
  }

  /**
   * Détection rapide via en-têtes « service » / « type » identiques ou compatibles.
   */
  private findServiceColumnsByHeader(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[]
  ): MatchedServiceColumns | null {
    const boCol = this.findServiceColumn(boData);
    const partnerCol = this.findServiceColumn(partnerData);
    if (!boCol || !partnerCol) {
      return null;
    }
    const matches = this.findServiceMatches(boData, partnerData, boCol, partnerCol);
    if (!matches.length) {
      return null;
    }
    return { boColumn: boCol, partnerColumn: partnerCol, overlapScore: 1 };
  }

  private modelHasPartnerKeyConfig(model: AutoProcessingModel): boolean {
    const rk = model.reconciliationKeys;
    if (!rk) {
      return false;
    }
    const hasBoModelKeys = (rk.boModels || []).some(
      id => (rk.boModelKeys?.[id] || []).length > 0
    );
    return !!(
      rk.partnerKeys?.length ||
      rk.boKeys?.length ||
      hasBoModelKeys ||
      this.partnerConditionalKeysService.isEnabled(rk.partnerConditionalKeys) ||
      this.partnerConditionalKeysService.isBoConditionalEnabled(rk.boConditionalKeys)
    );
  }

  /**
   * Modèle d'un fichier : celui désigné en amont (drive) s'il existe, sinon celui dont le motif
   * reconnaît le nom de façon la plus précise — même règle que SharepointOpGu1Service.recognize.
   */
  findModelForFile(
    models: AutoProcessingModel[],
    fileName: string,
    side: 'bo' | 'partner',
    preferredName?: string | null
  ): AutoProcessingModel | undefined {
    const sideOk = (m: AutoProcessingModel) => !m.fileType || m.fileType === side || m.fileType === 'both';
    const wanted = (preferredName || '').trim().toLowerCase();
    if (wanted) {
      const named = models.find(m => sideOk(m) && (m.name || '').trim().toLowerCase() === wanted);
      if (named) {
        return named;
      }
    }
    let best: AutoProcessingModel | undefined;
    for (const m of models) {
      if (!sideOk(m) || !this.matchesFilePattern(fileName, m.filePattern)) {
        continue;
      }
      if (!best || this.patternSpecificity(m.filePattern) > this.patternSpecificity(best.filePattern)) {
        best = m;
      }
    }
    return best;
  }

  private patternSpecificity(pattern: string | undefined | null): number {
    return (pattern || '').replace(/[*?]/g, '').length;
  }

  /**
   * Clés du modèle partenaire reconnu. Le modèle fait foi : si ses clés ne se retrouvent pas dans
   * les fichiers, on échoue avec un message explicite plutôt que d'en inventer d'autres.
   */
  private resolveKeysFromConfiguredModel(
    model: AutoProcessingModel,
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    boModelHint?: BoModelHint
  ): MagicKeyResolution {
    if (!this.modelHasPartnerKeyConfig(model)) {
      throw new Error(I18nService.t('MSG.msg.magicModeleSansCles', { p0: model.name }));
    }
    const resolved = this.partnerConditionalKeysService.resolveKeysFromPartnerModel(
      model,
      boData,
      partnerData,
      boModelHint
    );
    if (!resolved) {
      const specialized = this.partnerConditionalKeysService.specializeForBoModel(model, boData, boModelHint);
      const configured = this.configuredKeyColumns(specialized);
      throw new Error(I18nService.t('MSG.msg.magicClesModeleIntrouvables', {
        p0: model.name,
        p1: configured.bo.join(', ') || '—',
        p2: configured.partner.join(', ') || '—'
      }));
    }
    return { ...resolved, model, warnings: [] };
  }

  /** Colonnes clés déclarées par la configuration (hors colonnes de condition). */
  private configuredKeyColumns(model: AutoProcessingModel): { bo: string[]; partner: string[] } {
    const rk = model.reconciliationKeys;
    const bo = new Set<string>();
    const partner = new Set<string>();
    (rk?.boKeys || []).forEach(c => c && bo.add(c));
    for (const id of rk?.boModels || []) {
      (rk?.boModelKeys?.[id] || []).forEach(c => c && bo.add(c));
    }
    (rk?.partnerKeys || []).forEach(c => c && partner.add(c));
    const pc = rk?.partnerConditionalKeys;
    if (this.partnerConditionalKeysService.isEnabled(pc)) {
      if (pc?.defaultKeyColumn) partner.add(pc.defaultKeyColumn);
      for (const r of pc?.rules || []) {
        if (r.keyColumn) partner.add(r.keyColumn);
        if (r.boKeyColumn) bo.add(r.boKeyColumn);
      }
    }
    const bc = rk?.boConditionalKeys;
    if (this.partnerConditionalKeysService.isBoConditionalEnabled(bc)) {
      if (bc?.defaultKeyColumn) bo.add(bc.defaultKeyColumn);
      for (const r of bc?.rules || []) {
        if (r.keyColumn) bo.add(r.keyColumn);
      }
    }
    return { bo: [...bo], partner: [...partner] };
  }

  /**
   * Signale tout écart entre les clés envoyées et la configuration du modèle : colonne de repli
   * (alias générique) au lieu d'une colonne configurée, clés conditionnelles non appliquées.
   */
  private checkKeysAgainstConfig(
    model: AutoProcessingModel,
    boKeyColumn: string,
    partnerKeyColumn: string,
    boData: Record<string, string>[],
    partnerData: Record<string, string>[]
  ): string[] {
    const warnings: string[] = [];
    const rk = model.reconciliationKeys;
    const configured = this.configuredKeyColumns(model);
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const isSynthetic = (c: string) => c === PARTNER_CONDITIONAL_KEY_COLUMN || c === BO_CONDITIONAL_KEY_COLUMN;

    const pc = rk?.partnerConditionalKeys;
    if (this.partnerConditionalKeysService.isEnabled(pc) && partnerKeyColumn !== PARTNER_CONDITIONAL_KEY_COLUMN) {
      warnings.push(I18nService.t('MSG.msg.magicCondPartenaireNonAppliquee', {
        p0: model.name,
        p1: pc?.conditionColumn || '—',
        p2: partnerKeyColumn
      }));
    }
    const bc = rk?.boConditionalKeys;
    if (this.partnerConditionalKeysService.isBoConditionalEnabled(bc) && boKeyColumn !== BO_CONDITIONAL_KEY_COLUMN
      && partnerKeyColumn !== PARTNER_CONDITIONAL_KEY_COLUMN) {
      warnings.push(I18nService.t('MSG.msg.magicCondBoNonAppliquee', {
        p0: model.name,
        p1: bc?.conditionColumn || '—',
        p2: boKeyColumn
      }));
    }
    if (!isSynthetic(partnerKeyColumn) && configured.partner.length
      && !configured.partner.some(c => same(c, partnerKeyColumn))) {
      warnings.push(I18nService.t('MSG.msg.magicClePartenaireHorsConfig', {
        p0: model.name,
        p1: partnerKeyColumn,
        p2: configured.partner.join(', ')
      }));
    }
    if (!isSynthetic(boKeyColumn) && configured.bo.length
      && !configured.bo.some(c => same(c, boKeyColumn))) {
      warnings.push(I18nService.t('MSG.msg.magicCleBoHorsConfig', {
        p0: model.name,
        p1: boKeyColumn,
        p2: configured.bo.join(', ')
      }));
    }
    // Clés vides : lignes qui ne pourront jamais être rapprochées.
    const emptyRate = (rows: Record<string, string>[], col: string) =>
      rows.length ? rows.filter(r => !(r[col] || '').trim()).length / rows.length : 0;
    const boEmpty = emptyRate(boData, boKeyColumn);
    const partnerEmpty = emptyRate(partnerData, partnerKeyColumn);
    if (boEmpty >= 0.01) {
      warnings.push(I18nService.t('MSG.msg.magicCleVide', { p0: 'BO', p1: boKeyColumn, p2: Math.round(boEmpty * 100) }));
    }
    if (partnerEmpty >= 0.01) {
      warnings.push(I18nService.t('MSG.msg.magicCleVide', { p0: 'Partenaire', p1: partnerKeyColumn, p2: Math.round(partnerEmpty * 100) }));
    }
    return warnings;
  }

  private discoverKeysFromColumns(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[]
  ): { boKeyColumn: string; partnerKeyColumn: string; discoveryPlan?: any } | null {
    const boCols = Object.keys(boData[0] || {});
    const partnerCols = Object.keys(partnerData[0] || {});

    console.log('[MagicReconciliation] Colonnes BO:', boCols);
    console.log('[MagicReconciliation] Colonnes Partenaire:', partnerCols);

    const cleBo = boCols.find(c => c.toUpperCase() === 'CLE');
    const clePartner = partnerCols.find(c => c.toUpperCase() === 'CLE');
    if (cleBo && clePartner) {
      console.log('[MagicReconciliation] Clé CLE trouvée:', cleBo, '↔', clePartner);
      return { boKeyColumn: cleBo, partnerKeyColumn: clePartner };
    }

    const analysis = this.keySuggestionService.analyzeAndSuggestKeys(boData, partnerData);
    console.log('[MagicReconciliation] Suggestions key-suggestion:', analysis.suggestions?.slice(0, 5).map(s => `${s.boColumn}↔${s.partnerColumn} (${(s.confidence*100).toFixed(0)}%)`));
    const best = analysis.suggestions?.[0];
    if (best && best.confidence >= 0.5) {
      console.log('[MagicReconciliation] Meilleure suggestion:', best.boColumn, '↔', best.partnerColumn, 'conf=', best.confidence);
      return { boKeyColumn: best.boColumn, partnerKeyColumn: best.partnerColumn };
    }

    const bruteForce = this.bruteForceKeyMatch(boData, partnerData);
    if (bruteForce) {
      console.log('[MagicReconciliation] Brute force:', bruteForce.boKeyColumn, '↔', bruteForce.partnerKeyColumn);
      return { boKeyColumn: bruteForce.boKeyColumn, partnerKeyColumn: bruteForce.partnerKeyColumn };
    }

    console.log('[MagicReconciliation] Tentative auto-discovery...');
    const sampleA = boData.slice(0, 30);
    const sampleB = partnerData.slice(0, 30);
    const profilesA = this.autoDiscoveryService.profile(boData);
    const profilesB = this.autoDiscoveryService.profile(partnerData);
    
    console.log('[MagicReconciliation] Profils BO:', profilesA.map(p => `${p.name}:${p.type}(fill=${(p.fillRate*100).toFixed(0)}%, uniq=${(p.uniqueness*100).toFixed(0)}%)`));
    console.log('[MagicReconciliation] Profils Partenaire:', profilesB.map(p => `${p.name}:${p.type}(fill=${(p.fillRate*100).toFixed(0)}%, uniq=${(p.uniqueness*100).toFixed(0)}%)`));

    const plan = this.autoDiscoveryService.buildPlan(
      'BO',
      'Partenaire',
      profilesA,
      profilesB,
      sampleA,
      sampleB
    );

    console.log('[MagicReconciliation] Mappings découverts:', plan.columnMappings.map(m => `${m.a}↔${m.b} (${m.nature}, ${(m.confidence*100).toFixed(0)}%, justif: ${m.justification})`));
    console.log('[MagicReconciliation] Normalisations:', plan.normalizations.map(n => `${n.file}|${n.column}: ${n.operations.join(', ')}`));
    console.log('[MagicReconciliation] Passes:', plan.passes.map(p => `${p.name} (${(p.estimatedMatchRate*100).toFixed(0)}%), keys: ${p.keys.map(k => `${k.a}↔${k.b}`).join(', ')}, tol: amount=${p.tolerances.amount}, date=${p.tolerances.dateMinutes}min`));
    console.log('[MagicReconciliation] Risques:', plan.risks);
    console.log('[MagicReconciliation] Questions:', plan.openQuestions);
    console.log('[MagicReconciliation] Taux global estimé:', (plan.estimatedGlobalMatchRate*100).toFixed(1)+'%');

    const idMapping = plan.columnMappings.find(m => m.nature === 'id' && m.confidence >= 0.3);
    if (idMapping) {
      console.log('[MagicReconciliation] ID mapping retenu:', idMapping.a, '↔', idMapping.b, 'conf=', idMapping.confidence);
      return { boKeyColumn: idMapping.a, partnerKeyColumn: idMapping.b, discoveryPlan: plan };
    }

    const anyMapping = plan.columnMappings.find(m => m.confidence >= 0.25);
    if (anyMapping) {
      console.log('[MagicReconciliation] Mapping quelconque retenu:', anyMapping.a, '↔', anyMapping.b, 'nature=', anyMapping.nature, 'conf=', anyMapping.confidence);
      return { boKeyColumn: anyMapping.a, partnerKeyColumn: anyMapping.b, discoveryPlan: plan };
    }

    console.warn('[MagicReconciliation] Aucun mapping trouvé, fallback sur première colonne non-vide');
    const fallbackBo = boCols.find(c => {
      // Skip binary garbage columns (XLSX header, control chars, etc.)
      if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(c)) return false;
      if (c.startsWith('PK\x03\x04')) return false; // ZIP/XLSX signature
      if (c.length > 50) return false; // Likely corrupted
      const vals = new Set(boData.slice(0, 100).map(r => (r[c] || '').trim()).filter(Boolean));
      return vals.size > 1;
    });
    const fallbackPartner = partnerCols.find(c => {
      if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(c)) return false;
      if (c.length > 50) return false;
      const vals = new Set(partnerData.slice(0, 100).map(r => (r[c] || '').trim()).filter(Boolean));
      return vals.size > 1;
    });
    console.log('[MagicReconciliation] Fallback keys:', { fallbackBo, fallbackPartner });
    if (fallbackBo && fallbackPartner) {
      return { boKeyColumn: fallbackBo, partnerKeyColumn: fallbackPartner, discoveryPlan: plan };
    }

    // Last resort: use first available columns
    const lastResortBo = boCols.find(c => !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(c) && c.length <= 50);
    const lastResortPartner = partnerCols.find(c => !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(c) && c.length <= 50);
    console.log('[MagicReconciliation] Last resort keys:', { lastResortBo, lastResortPartner });
    if (lastResortBo && lastResortPartner) {
      return { boKeyColumn: lastResortBo, partnerKeyColumn: lastResortPartner, discoveryPlan: plan };
    }

    return null;
  }

  /**
   * Recherche exhaustive partagée avec le mode assisté : exclut les colonnes catégorielles
   * (Service, Statut…) qui ne sont pas des identifiants de transaction.
   */
  private bruteForceKeyMatch(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[]
  ): { boKeyColumn: string; partnerKeyColumn: string } | null {
    return bruteForceReconciliationKeyMatch(boData, partnerData, 0.15);
  }

  /**
   * Repère les colonnes « service » en comparant le contenu entre BO et Partenaire
   * (les en-têtes peuvent différer).
   */
  findServiceColumnsByContent(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[]
  ): MatchedServiceColumns | null {
    if (!boData?.length || !partnerData?.length) {
      return null;
    }

    const boCols = Object.keys(boData[0]);
    const partnerCols = Object.keys(partnerData[0]);
    const boDistinct = this.buildDistinctValueCache(boData, boCols);
    const partnerDistinct = this.buildDistinctValueCache(partnerData, partnerCols);
    let best: MatchedServiceColumns | null = null;

    const scorePair = (boCol: string, partnerCol: string): number => {
      const boValues = boDistinct.get(boCol) ?? [];
      const partnerValues = partnerDistinct.get(partnerCol) ?? [];
      if (boValues.length < 1 || partnerValues.length < 1 || boValues.length > 40 || partnerValues.length > 40) {
        return 0;
      }
      const overlap = this.countServiceOverlap(boValues, partnerValues);
      if (overlap === 0) {
        return 0;
      }
      return overlap / Math.min(boValues.length, partnerValues.length);
    };

    const isServiceLikeHeader = (col: string): boolean => {
      const l = col.toLowerCase();
      return l.includes('service') || l.includes('serv') || l.includes('type') || l.includes('produit');
    };

    const boColsOrdered = [...boCols].sort(
      (a, b) => Number(isServiceLikeHeader(b)) - Number(isServiceLikeHeader(a))
    );
    const partnerColsOrdered = [...partnerCols].sort(
      (a, b) => Number(isServiceLikeHeader(b)) - Number(isServiceLikeHeader(a))
    );

    for (const boCol of boColsOrdered) {
      for (const partnerCol of partnerColsOrdered) {
        const overlapScore = scorePair(boCol, partnerCol);
        if (overlapScore <= 0) {
          continue;
        }
        const headerBonus =
          (isServiceLikeHeader(boCol) ? 0.15 : 0) + (isServiceLikeHeader(partnerCol) ? 0.15 : 0);
        const totalScore = overlapScore + headerBonus;
        if (!best || totalScore > best.overlapScore) {
          best = { boColumn: boCol, partnerColumn: partnerCol, overlapScore: totalScore };
        }
        if (totalScore >= 0.95) {
          return best;
        }
      }
    }

    return best;
  }

  /**
   * Associe chaque service partenaire aux variantes BO correspondantes (égalité ou inclusion).
   * Ex. partenaire CASHINOMCI ↔ BO CASHINOMCIPART2, MYTP_CASHINOMCI, GU2_CASHINOMCIPART_CI.
   */
  findServiceMatches(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    boColumn: string,
    partnerColumn: string
  ): MagicServiceMatch[] {
    const boValues = this.extractDistinctValues(boData, boColumn);
    const partnerValues = this.extractDistinctValues(partnerData, partnerColumn);
    const sortedPartners = [...partnerValues].sort(
      (a, b) => this.normalizeServiceValue(b).length - this.normalizeServiceValue(a).length
    );
    const assignedBo = new Set<string>();
    const matches: MagicServiceMatch[] = [];

    for (const partnerSvc of sortedPartners) {
      const boMatches: string[] = [];
      for (const boSvc of boValues) {
        if (assignedBo.has(boSvc)) {
          continue;
        }
        if (this.serviceValuesMatch(boSvc, partnerSvc)) {
          boMatches.push(boSvc);
          assignedBo.add(boSvc);
        }
      }
      if (boMatches.length) {
        matches.push({ partnerService: partnerSvc, boServices: boMatches.sort() });
      }
    }

    return matches.sort((a, b) => a.partnerService.localeCompare(b.partnerService));
  }

  /** @deprecated Préférer findServiceMatches ; retourne les libellés partenaire reconnus. */
  findCommonServices(
    boData: Record<string, string>[],
    partnerData: Record<string, string>[],
    boColumn: string,
    partnerColumn: string
  ): string[] {
    return this.findServiceMatches(boData, partnerData, boColumn, partnerColumn)
      .map(m => m.partnerService);
  }

  private normalizeServiceValue(value: string): string {
    return (value || '')
      .trim()
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]/g, '');
  }

  private serviceValuesMatch(boValue: string, partnerValue: string): boolean {
    const bo = this.normalizeServiceValue(boValue);
    const partner = this.normalizeServiceValue(partnerValue);
    if (!bo || !partner) {
      return false;
    }
    if (bo === partner) {
      return true;
    }
    if (partner.length >= MIN_SERVICE_PARTIAL_TOKEN_LENGTH && bo.includes(partner)) {
      return true;
    }
    if (bo.length >= MIN_SERVICE_PARTIAL_TOKEN_LENGTH && partner.includes(bo)) {
      return true;
    }
    return false;
  }

  private countServiceOverlap(boValues: string[], partnerValues: string[]): number {
    let overlap = 0;
    for (const bo of boValues) {
      for (const partner of partnerValues) {
        if (this.serviceValuesMatch(bo, partner)) {
          overlap++;
          break;
        }
      }
    }
    return overlap;
  }

  private findServiceColumn(data: Record<string, string>[]): string | null {
    if (!data?.length) {
      return null;
    }
    return Object.keys(data[0]).find(c => {
      const l = c.toLowerCase();
      return l.includes('service') || l.includes('serv') || l.includes('type') || l.includes('produit');
    }) || null;
  }

  private buildDistinctValueCache(
    data: Record<string, string>[],
    columns: string[]
  ): Map<string, string[]> {
    const cache = new Map<string, string[]>();
    for (const column of columns) {
      cache.set(column, this.extractDistinctValues(data, column));
    }
    return cache;
  }

  private extractDistinctValues(data: Record<string, string>[], column: string): string[] {
    return [...new Set(data.map(r => (r[column] || '').trim()).filter(Boolean))].sort();
  }

  private applyBoTreatments(
    boData: Record<string, string>[],
    boTreatments: Record<string, unknown>
  ): Record<string, string>[] {
    let processed = [...boData];
    for (const treatments of Object.values(boTreatments)) {
      if (!Array.isArray(treatments)) {
        continue;
      }
      for (const treatment of treatments as Array<{ type?: string; column?: string; suffix?: string }>) {
        if (treatment?.type === 'removeSuffix' && treatment.column && treatment.suffix) {
          processed = processed.map(row => {
            const copy = { ...row };
            const val = copy[treatment.column!];
            if (typeof val === 'string' && val.endsWith(treatment.suffix!)) {
              copy[treatment.column!] = val.slice(0, -treatment.suffix!.length);
            }
            return copy;
          });
        }
      }
    }
    return processed;
  }

  /**
   * Applique les normalisations du plan d'auto-découverte aux données.
   * Les normalisations sont définies par fichier (A=BO, B=Partenaire) et colonne.
   */
  private applyDiscoveryNormalizations(
    data: Record<string, string>[],
    normalizations: Array<{ file: 'A' | 'B'; column: string; operations: string[] }>,
    fileSide: 'A' | 'B'
  ): Record<string, string>[] {
    if (!normalizations || normalizations.length === 0) return data;

    // Filtrer les normalisations pour ce côté (A=BO, B=Partenaire)
    const relevantNorms = normalizations.filter(n => n.file === fileSide);
    if (relevantNorms.length === 0) return data;

    return data.map(row => {
      const copy = { ...row };
      for (const norm of relevantNorms) {
        const value = copy[norm.column];
        if (value === undefined || value === null) continue;
        let normalized = String(value).trim();
        for (const op of norm.operations) {
          if (!normalized) break;
          if (op === 'trim') normalized = normalized.trim();
          else if (op === 'upper') normalized = normalized.toUpperCase();
          else if (op === 'lower') normalized = normalized.toLowerCase();
          else if (op === 'strip_leading_zeros') normalized = normalized.replace(/^0+(?=.)/, '');
          else if (op === 'remove_non_alnum') normalized = normalized.replace(/[^A-Za-z0-9]/g, '');
          else if (op.startsWith('remove_prefix:')) {
            const prefix = op.slice('remove_prefix:'.length);
            if (normalized.startsWith(prefix)) normalized = normalized.slice(prefix.length);
          }
          else if (op.startsWith('remove_suffix:')) {
            const suffix = op.slice('remove_suffix:'.length);
            if (normalized.endsWith(suffix)) normalized = normalized.slice(0, -suffix.length);
          }
          else if (op === 'to_amount') {
            const num = this.parseAmount(normalized);
            normalized = num != null ? num.toString() : '';
          }
          else if (op === 'abs') {
            if (normalized.startsWith('-')) normalized = normalized.slice(1);
          }
          else if (op === 'decimal_sep_dot') {
            normalized = normalized.replace(/,/g, '.');
          }
          else if (op === 'decimal_sep_comma') {
            normalized = normalized.replace(/\./g, ',');
          }
          else if (op === 'remove_spaces') {
            normalized = normalized.replace(/\s+/g, '');
          }
          // parse_date is handled by backend, skip here
        }
        copy[norm.column] = normalized;
      }
      return copy;
    });
  }

  private parseAmount(value: string): number | null {
    const s = value.replace(/\u00A0/g, '').replace(/\s/g, '');
    if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return parseFloat(s.replace(/\./g, '').replace(',', '.'));
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return parseFloat(s.replace(/,/g, ''));
    const clean = s.replace(/,/g, '.');
    return /^-?\d+(\.\d+)?$/.test(clean) ? parseFloat(clean) : null;
  }

  matchesFilePattern(fileName: string, pattern: string): boolean {
    if (!pattern || !fileName) {
      return false;
    }
    const lowerName = fileName.toLowerCase();
    const lowerPattern = pattern.toLowerCase();
    const acceptedExtensions = ['.csv', '.xls', '.xlsx'];
    const getExtension = (name: string): string => {
      const match = name.match(/\.[^/.]+$/);
      return match ? match[0] : '';
    };
    const fileNameExt = getExtension(lowerName);
    const patternExt = getExtension(lowerPattern);
    const nameNoExt = lowerName.replace(/\.[^/.]+$/, '');
    const patternNoExt = lowerPattern.replace(/\.[^/.]+$/, '');

    if (patternNoExt.includes('*') || patternNoExt.includes('?')) {
      const regexPattern = patternNoExt.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.');
      try {
        if (new RegExp(`^${regexPattern}$`, 'i').test(nameNoExt)) {
          return !patternExt || acceptedExtensions.includes(patternExt) && acceptedExtensions.includes(fileNameExt);
        }
      } catch { /* ignore */ }
      return false;
    }

    if (patternExt && acceptedExtensions.includes(patternExt)) {
      return nameNoExt === patternNoExt && acceptedExtensions.includes(fileNameExt);
    }

    if (nameNoExt === patternNoExt) {
      return true;
    }
    if (nameNoExt.includes(patternNoExt) || patternNoExt.includes(nameNoExt)) {
      return true;
    }
    return nameNoExt.startsWith(patternNoExt);
  }

  private emptyResponse(): ReconciliationResponse {
    return {
      matches: [],
      boOnly: [],
      partnerOnly: [],
      mismatches: [],
      totalBoRecords: 0,
      totalPartnerRecords: 0,
      totalMatches: 0,
      totalMismatches: 0,
      totalBoOnly: 0,
      totalPartnerOnly: 0
    };
  }

  private mergeResponses(target: ReconciliationResponse, source: ReconciliationResponse): void {
    // Pas de push(...tableau) : au-delà de ~100 000 lignes, dépassement de la pile d'appels.
    for (const m of source.matches) target.matches.push(m);
    for (const r of source.boOnly) target.boOnly.push(r);
    for (const r of source.partnerOnly) target.partnerOnly.push(r);
    for (const r of source.mismatches || []) target.mismatches.push(r);
    target.totalBoRecords += source.totalBoRecords;
    target.totalPartnerRecords += source.totalPartnerRecords;
    target.totalMatches += source.totalMatches;
    target.totalMismatches += source.totalMismatches;
    target.totalBoOnly += source.totalBoOnly;
    target.totalPartnerOnly += source.totalPartnerOnly;
    if (!target.regularisationRules && source.regularisationRules) {
      target.regularisationRules = source.regularisationRules;
    }
    if (!target.configComments && source.configComments) {
      target.configComments = source.configComments;
    }
    if (!target.trxboOppartConfig && source.trxboOppartConfig) {
      target.trxboOppartConfig = source.trxboOppartConfig;
    }
  }

  /** Marque sur place le fichier partenaire (lignes propres à ce partenaire, sans copie). */
  private tagResponseWithPartnerFile(
    response: ReconciliationResponse,
    partnerFileName: string
  ): ReconciliationResponse {
    const tag = (row: Record<string, string> | null | undefined) => {
      if (row) {
        row['_magicPartnerFile'] = partnerFileName;
      }
    };
    for (const m of response.matches || []) {
      tag(m.boData);
      tag(m.partnerData);
      m.partnerDataList?.forEach(tag);
    }
    (response.boOnly || []).forEach(tag);
    (response.partnerOnly || []).forEach(tag);
    (response.mismatches || []).forEach(tag);
    return response;
  }
}

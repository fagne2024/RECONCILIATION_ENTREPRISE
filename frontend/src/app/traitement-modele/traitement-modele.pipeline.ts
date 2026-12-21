/**
 * Traitement d'un fichier par un modèle (Configuration › Modèles) : chaîne commune à l'écran
 * Traitement (« Traitement automatique », {@code FileUploadComponent}) et au serveur (extractions
 * BigQuery, script Node {@code serveur/traitement-modele.cli.ts}).
 *
 * <p>Le module ne dépend d'aucun service Angular injecté : l'écran et le serveur obtiennent donc le
 * même fichier final pour les mêmes lignes lues et la même configuration. Les données de
 * configuration (modèle, règles de colonnes, équivalences, colonnes du fichier modèle) sont
 * fournies par l'appelant : l'écran les lit par l'API, le serveur les lit en base.</p>
 *
 * <p>Ordre des étapes (identique à l'écran) : normalisation des en-têtes (équivalences), alias
 * bilingues, service saisi, pré-traitement du modèle, espaces des colonnes clés, règles de
 * colonnes, fusion bilingue, projection sur les colonnes du modèle, montants, colonnes vides,
 * dates, dédoublonnage.</p>
 */
import { AutoProcessingModel, ENV_COLUMN_NAME, PAYS_COLUMN_NAME } from '../services/auto-processing.service';
import {
  ModelPreProcessingService,
  createPreProcessingUsage
} from '../services/model-preprocessing.service';
import { ColumnProcessingRule } from '../models/column-processing-rule.model';
import {
  applyColumnProcessingRulesAsync,
  resolveColumnRulesBatchSize
} from '../utils/column-processing.util';
import {
  ColumnNormalizationPlan,
  ConditionValueMapping,
  ModelColumnEquivalence,
  expandConditionValuesWithMappings,
  listColumnsOutsideModel,
  mergeBuiltInEquivalences,
  normalizeRowsByHeaderSet
} from '../utils/model-column-normalization.util';
import {
  FrenchAliasEntry,
  applyFrenchAliasesToRow,
  buildFrenchAliasEntries,
  findEquivalentHeader,
  getCanonicalFrenchLabel,
  mergeBilingualColumnsInRows,
  resolveCanonicalColumnId
} from '../utils/bilingual-column.util';
import { resolveColumnKeyInRow } from '../utils/row-column.util';
import { stripAllWhitespace } from '../utils/concat.util';
import { isTransactionIdPreserveColumn } from '../utils/text-cell.util';
import {
  detectCompactDateTimeColumns,
  formatOutputDateTime,
  isCompactDateTimeValue,
  isDateColumnName
} from '../utils/date-format.util';
import { I18nService } from '../services/i18n/i18n.service';

type Ligne = Record<string, string>;
type ConfigPreTraitement = AutoProcessingModel['preProcessingConfig'];
type Rendement = () => Promise<void> | void;

// ===================================================================== Normalisation des en-têtes

/**
 * Configuration › Normalisation modèle : les en-têtes équivalents configurés sont renommés avec le
 * nom de la colonne du modèle (un plan par jeu d'en-têtes). {@code equivalences} = équivalences des
 * identifiants du modèle, dans l'ordre de l'API.
 */
export async function normaliserLignesVersModele(
  rows: Ligne[],
  equivalences: readonly ModelColumnEquivalence[],
  templateColumns: readonly string[] = [],
  builtIn?: { equivalences: readonly ModelColumnEquivalence[]; modelColumns: readonly string[] },
  valueMappings?: readonly ConditionValueMapping[] | null,
  yieldFn?: Rendement
): Promise<{ rows: Ligne[]; plan: ColumnNormalizationPlan }> {
  const empty: ColumnNormalizationPlan = { renames: [], missing: [], ignored: [] };
  if (!rows?.length) {
    return { rows, plan: empty };
  }
  let eqs = [...equivalences];
  if (builtIn?.equivalences?.length) {
    eqs = mergeBuiltInEquivalences(eqs, builtIn.equivalences, builtIn.modelColumns);
  }
  if (!eqs.length) {
    return { rows, plan: empty };
  }
  eqs = expandConditionValuesWithMappings(eqs, valueMappings);
  // Un plan par jeu d'en-têtes : des lignes issues de plusieurs fichiers (en-têtes différents)
  // sont toutes normalisées, pas seulement celles qui ressemblent à la première ligne.
  return normalizeRowsByHeaderSet(rows, eqs, templateColumns, { yieldFn });
}

/** Équivalences des modèles demandés (première occurrence d'une colonne gardée), parmi toutes. */
export function equivalencesDesModeles(
  toutes: readonly (ModelColumnEquivalence & { modelId?: string | null })[],
  modelIds: ReadonlyArray<string | null | undefined>
): ModelColumnEquivalence[] {
  const ids = modelIds.filter((id): id is string => !!id);
  const result: ModelColumnEquivalence[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    for (const eq of toutes.filter(e => e.modelId === id)) {
      if (!seen.has(eq.columnName)) {
        seen.add(eq.columnName);
        result.push(eq);
      }
    }
  }
  return result;
}

// ===================================================================== Colonnes d'entrée / alias

/** Colonnes lues par le modèle : pré-traitement + colonnes sources des règles de colonnes. */
export function collecterColonnesEntree(
  service: ModelPreProcessingService,
  model: AutoProcessingModel,
  columnRules: ColumnProcessingRule[]
): string[] {
  const columns = new Set<string>(service.collectInputColumns(model.preProcessingConfig));
  columnRules.forEach(rule => {
    if (rule.sourceColumn) {
      columns.add(rule.sourceColumn);
    }
  });
  return Array.from(columns);
}

/**
 * Colonnes attendues du fichier modèle : liste connue du modèle, sinon colonnes du vrai fichier
 * modèle (dossier surveillé) ; à défaut, colonnes lues par le modèle. Sert à localiser l'en-tête et
 * à fusionner les colonnes bilingues.
 */
export function colonnesAttenduesModele(
  service: ModelPreProcessingService,
  model: AutoProcessingModel,
  columnRules: ColumnProcessingRule[],
  colonnesFichierModele: string[]
): string[] {
  const defaults = service.getDefaultTemplateColumns(model.templateFile, model.filePattern);
  const templateColumns = defaults.length ? defaults : colonnesFichierModele;
  if (templateColumns.length >= 2) {
    return templateColumns;
  }
  const inputColumns = collecterColonnesEntree(service, model, columnRules);
  if (inputColumns.length >= 2) {
    return inputColumns;
  }
  return defaults;
}

/**
 * Enrichissement bilingue uniquement si une colonne source du modèle n'est pas résolue
 * mais qu'un alias FR peut être dérivé d'un en-tête EN déjà présent.
 */
export function besoinEnrichissementColonnes(sampleRow: Ligne, inputColumns: string[]): boolean {
  const headers = Object.keys(sampleRow);
  for (const column of inputColumns) {
    // Colonne du modèle absente sous son nom exact mais présente dans l'autre langue
    // (ex. modèle « Numéro Trans GU », fichier « Num Trans GU ») : on ajoute l'alias.
    if (column && !Object.prototype.hasOwnProperty.call(sampleRow, column)
      && findEquivalentHeader(headers, column)) {
      return true;
    }
    if (!column || resolveColumnKeyInRow(sampleRow, column)) {
      continue;
    }
    if (construireAliasFrancais(Object.keys(sampleRow), [column], sampleRow).length > 0) {
      return true;
    }
  }
  return false;
}

export function construireAliasFrancais(
  headers: string[],
  inputColumns: string[],
  sampleRow: Ligne
): FrenchAliasEntry[] {
  // Alias pilotés par le modèle, dans les deux sens (modèle FR / fichier EN et inverse) :
  // la ligne reçoit la colonne sous le nom exact attendu par les règles et l'export.
  const modelAliases: FrenchAliasEntry[] = [];
  for (const column of inputColumns) {
    if (!column || Object.prototype.hasOwnProperty.call(sampleRow, column)) {
      continue;
    }
    const source = findEquivalentHeader(headers, column);
    if (source) {
      modelAliases.push({ frenchKey: column, sourceKey: source });
    }
  }
  const withModelAliases = (entries: FrenchAliasEntry[]): FrenchAliasEntry[] => {
    const known = new Set(modelAliases.map(a => a.frenchKey));
    return [...modelAliases, ...entries.filter(e => !known.has(e.frenchKey))];
  };

  const allAliases = buildFrenchAliasEntries(headers);
  if (!allAliases.length || !inputColumns.length) {
    return modelAliases;
  }

  const neededFrenchKeys = new Set<string>();
  for (const column of inputColumns) {
    if (!column || resolveColumnKeyInRow(sampleRow, column)) {
      continue;
    }
    const canonicalId = resolveCanonicalColumnId(column);
    const frenchLabel = canonicalId ? getCanonicalFrenchLabel(canonicalId) : null;
    if (frenchLabel) {
      neededFrenchKeys.add(frenchLabel);
    }
  }

  if (!neededFrenchKeys.size) {
    return withModelAliases(allAliases);
  }

  return withModelAliases(allAliases.filter(alias => neededFrenchKeys.has(alias.frenchKey)));
}

export async function enrichirLignesAsync(
  rows: Ligne[],
  inputColumns: string[],
  onProgress?: (done: number, total: number) => void | Promise<void>,
  yieldFn?: Rendement
): Promise<Ligne[]> {
  if (!rows.length) {
    return rows;
  }

  const aliases = construireAliasFrancais(Object.keys(rows[0]), inputColumns, rows[0]);
  if (!aliases.length) {
    return rows;
  }

  if (rows.length <= 8000) {
    for (let i = 0; i < rows.length; i++) {
      applyFrenchAliasesToRow(rows[i], aliases);
    }
    if (onProgress) {
      await onProgress(rows.length, rows.length);
    }
    return rows;
  }

  const batchSize = rows.length > 50000 ? 2000 : 5000;
  for (let start = 0; start < rows.length; start += batchSize) {
    const end = Math.min(start + batchSize, rows.length);
    for (let i = start; i < end; i++) {
      applyFrenchAliasesToRow(rows[i], aliases);
    }
    await onProgress?.(end, rows.length);
    if (end < rows.length) {
      await yieldFn?.();
    }
  }

  if (onProgress) {
    await onProgress(rows.length, rows.length);
  }
  return rows;
}

// ===================================================================== Espaces des colonnes clés

export function colonnesClesSansEspaces(sampleRow: Ligne | undefined): string[] {
  if (!sampleRow) {
    return [];
  }
  const keyPatterns = ['cle', 'key', 'reference', 'referenceid', 'idtransaction', 'reconciliation'];
  const columns: string[] = [];
  for (const col of Object.keys(sampleRow)) {
    const lower = col.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    if (keyPatterns.some(k => lower === k || lower.includes(k)) && !isTransactionIdPreserveColumn(col)) {
      columns.push(col);
    }
  }
  return columns;
}

export function retirerEspacesColonnesClesPlage(
  rows: Ligne[],
  keyColumns: string[],
  start: number,
  end: number
): void {
  for (let i = start; i < end; i++) {
    const row = rows[i];
    for (const col of keyColumns) {
      if (Object.prototype.hasOwnProperty.call(row, col)) {
        row[col] = stripAllWhitespace(row[col]);
      }
    }
  }
}

export function retirerEspacesColonnesCles(rows: Ligne[]): Ligne[] {
  if (!rows.length) {
    return rows;
  }
  const keyColumns = colonnesClesSansEspaces(rows[0]);
  if (!keyColumns.length) {
    return rows;
  }
  retirerEspacesColonnesClesPlage(rows, keyColumns, 0, rows.length);
  return rows;
}

export async function retirerEspacesColonnesClesAsync(rows: Ligne[], yieldFn?: Rendement): Promise<Ligne[]> {
  if (rows.length <= 20000) {
    return retirerEspacesColonnesCles(rows);
  }

  const keyColumns = colonnesClesSansEspaces(rows[0]);
  if (!keyColumns.length) {
    return rows;
  }

  const batchSize = rows.length > 100000 ? 10000 : 5000;
  for (let start = 0; start < rows.length; start += batchSize) {
    const end = Math.min(start + batchSize, rows.length);
    retirerEspacesColonnesClesPlage(rows, keyColumns, start, end);
    await yieldFn?.();
  }
  return rows;
}

// ===================================================================== Dates

/** Date JS convertie en texte, ex. « Tue Jan 06 2026 00:00:00 GMT+0000 (temps universel coordonné) ». */
const JS_DATE_STRING_RE = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT/;

/**
 * Dates du fichier produit au format unique AAAA-MM-JJ HH:MM:SS (ex. 2026-11-19 23:59:59) :
 * colonnes de date et objets/textes Date JS ; tout ce qui suit les secondes est ignoré.
 * Modifie les lignes en place.
 */
export function normaliserDatesJs(rows: Record<string, any>[]): void {
  // Colonnes au format compact AAAAMMJJHHMMSS (ex. 20261212185926) détectées sur les valeurs,
  // même quand leur nom n'est pas reconnu comme une date (ex. « Horodatage », « Created_TS »).
  const compactColumns = new Set(detectCompactDateTimeColumns(
    Object.keys(rows[0] ?? {}),
    (i, col) => rows[i]?.[col],
    rows.length
  ));
  const dateColumns = new Map<string, boolean>();
  const isDateColumn = (key: string) => {
    let v = dateColumns.get(key);
    if (v === undefined) {
      v = isDateColumnName(key) || compactColumns.has(key);
      dateColumns.set(key, v);
    }
    return v;
  };
  for (const row of rows) {
    if (!row) continue;
    for (const key of Object.keys(row)) {
      const value = row[key];
      if (value instanceof Date
        || (typeof value === 'number' && isDateColumn(key) && isCompactDateTimeValue(value))
        || (typeof value === 'string' && (isDateColumn(key)
          || (value.length >= 28 && JS_DATE_STRING_RE.test(value.trim()))))) {
        row[key] = formatOutputDateTime(value);
      }
    }
  }
}

// ===================================================================== Configuration effective

/**
 * Configuration de pré-traitement appliquée hors écran (serveur) : celle du modèle, avec les
 * colonnes ENV / PAYS fixées par l'appelant. Sans valeur, la colonne n'est pas écrite (comme le
 * choix « Aucun » de l'écran) ; une colonne ENV déclarée avec une valeur garde cette valeur.
 */
export function configurationEffectiveServeur(
  model: AutoProcessingModel,
  options: { env?: string | null; pays?: string | null } = {}
): ConfigPreTraitement {
  const base = model.preProcessingConfig;
  const env = (options.env || '').trim() || (base?.envColumn?.enabled ? (base.envColumn.value || '').trim() : '');
  const pays = (options.pays || '').trim().toUpperCase();
  let config: ConfigPreTraitement = base;
  if (base?.envColumn || env) {
    config = { ...(config || {}), envColumn: env ? { enabled: true, value: env } : undefined } as ConfigPreTraitement;
  }
  if (pays) {
    config = { ...(config || {}), paysColumn: { enabled: true, value: pays } } as ConfigPreTraitement;
  } else if (config?.paysColumn?.enabled) {
    config = { ...config, paysColumn: { enabled: false, value: '' } } as ConfigPreTraitement;
  }
  return config;
}

// ===================================================================== Chaîne complète

export interface ContexteTraitementModele {
  model: AutoProcessingModel;
  /** Tous les modèles de l'entreprise (dédoublonnage sur les clés déclarées par les partenaires). */
  allModels: AutoProcessingModel[];
  columnRules: ColumnProcessingRule[];
  /** Colonnes du vrai fichier modèle (dossier surveillé) : projection des colonnes du résultat. */
  templateColumns: string[];
  /** Colonnes attendues à la lecture (fusion des colonnes bilingues). */
  expectedHeaderColumns: string[];
  /** Pré-traitement effectif (ENV / PAYS choisis compris). */
  preProcessingConfig: ConfigPreTraitement;
  service: ModelPreProcessingService;
}

export interface OptionsTraitementModele {
  onProgress?: (message: string, options?: { skipYield?: boolean }) => Promise<void> | void;
  /** Rendre la main (écran) entre deux lots ; absent côté serveur. */
  yieldFn?: Rendement;
  /** Application des règles de colonnes (l'écran passe par un Web Worker au-delà de 15 000 lignes). */
  appliquerRegles?: (
    rows: Ligne[],
    rules: ColumnProcessingRule[],
    onProgress?: (done: number, total: number) => Promise<void>,
    yieldFn?: () => Promise<void>
  ) => Promise<Ligne[]>;
  /** Service saisi par l'utilisateur, écrit sur les lignes lues avant le modèle. */
  injecterService?: (rows: Ligne[]) => void;
  /** Colonnes choisies dans le filtre de colonnes de l'écran (vide = colonnes du modèle). */
  colonnesExport?: string[];
  /** Colonne PAYS / ENV décochée dans le filtre de colonnes de l'écran. */
  colonneDecochee?: (colonne: string) => boolean;
  /**
   * Après la projection : l'écran propose de saisir le service des lignes sans service et relance
   * le traitement si l'utilisateur en saisit un ({@code 'relancer'}).
   */
  apresProjection?: (rows: Ligne[], projectionColumns: string[]) => Promise<'relancer' | void>;
  /** Dédoublonnage choisi à l'écran ; par défaut, sur la clé de réconciliation du modèle. */
  dedoublonner?: (rows: Ligne[]) => { uniqueRows: Ligne[]; duplicatesRemoved: number; dedupColumns: string[] };
}

export type ResultatTraitementModele =
  | {
    etat: 'ok';
    rows: Ligne[];
    columns: string[];
    duplicatesRemoved: number;
    dedupColumns: string[];
    preProcessingResultMessage: string;
    ignoredFiltersMessage: string;
    ignoredColumnsMessage: string;
  }
  | {
    etat: 'echec';
    raison: 'vide-apres-pretraitement' | 'aucun-resultat-regles' | 'aucune-ligne-unique' | 'relancer';
    message?: string;
    ignoredFiltersMessage?: string;
  };

/**
 * Applique le modèle à des lignes déjà lues ET normalisées vers le modèle (en-têtes équivalents).
 * Reprend, dans le même ordre, l'écran Traitement : alias, service saisi, pré-traitement, règles,
 * projection, montants, colonnes vides, dates, dédoublonnage. Les lignes peuvent être modifiées.
 */
export async function traiterLignesModele(
  normalizedRows: Ligne[],
  ctx: ContexteTraitementModele,
  options: OptionsTraitementModele = {}
): Promise<ResultatTraitementModele> {
  const { model, columnRules, service } = ctx;
  const progress = async (message: string, opts?: { skipYield?: boolean }) => {
    await options.onProgress?.(message, opts);
  };

  const inputColumns = collecterColonnesEntree(service, model, columnRules);
  let workingRows = normalizedRows;
  const needsEnrichment = workingRows.length > 0 && besoinEnrichissementColonnes(workingRows[0], inputColumns);

  if (needsEnrichment) {
    workingRows = await enrichirLignesAsync(
      workingRows,
      inputColumns,
      (done, total) => progress(
        I18nService.t('FU.msg.colonnes', { p0: model.name, p1: done.toLocaleString('fr-FR'), p2: total.toLocaleString('fr-FR') })
      ),
      options.yieldFn
    );
  }

  // Relance après saisie du service : il est écrit avant les paramètres du modèle.
  options.injecterService?.(workingRows);

  let preProcessingResultMessage = '';
  let ignoredFiltersMessage = '';
  const effectivePreProcessingConfig = ctx.preProcessingConfig;
  if (service.hasPreProcessing(effectivePreProcessingConfig)) {
    const rowsBeforePreProcessing = workingRows.length;
    const inputRowsBeforePreProcessing = workingRows;
    const preProcessingUsage = createPreProcessingUsage();
    workingRows = await service.applyPreProcessingAsync(
      workingRows,
      effectivePreProcessingConfig,
      {
        batchSize: workingRows.length > 100000
          ? 10000
          : workingRows.length > 20000
            ? 5000
            : workingRows.length,
        onProgress: async (message, done, total) => {
          await progress(
            `${model.name} — ${message} ${done.toLocaleString('fr-FR')} / ${total.toLocaleString('fr-FR')}...`,
            { skipYield: workingRows.length <= 20000 }
          );
        },
        yieldFn: workingRows.length <= 20000 || !options.yieldFn
          ? undefined
          : async () => { await options.yieldFn!(); },
        usage: preProcessingUsage
      }
    );
    workingRows = await retirerEspacesColonnesClesAsync(workingRows, options.yieldFn);
    preProcessingResultMessage = service.buildApplicationResult(
      rowsBeforePreProcessing,
      workingRows.length,
      effectivePreProcessingConfig,
      preProcessingUsage
    );
    ignoredFiltersMessage = service.describeIgnoredRowFilters(preProcessingUsage);

    if (!workingRows.length) {
      const reason = service.describeEmptyRowFilterResult(
        inputRowsBeforePreProcessing,
        effectivePreProcessingConfig
      );
      return { etat: 'echec', raison: 'vide-apres-pretraitement', message: reason, ignoredFiltersMessage };
    }
  }

  await progress(
    I18nService.t('FU.msg.reglesSurLigneS', { p0: model.name, p1: workingRows.length.toLocaleString('fr-FR') }),
    { skipYield: workingRows.length <= 20000 }
  );

  const yieldRegles = workingRows.length <= 20000 || !options.yieldFn
    ? undefined
    : async () => { await options.yieldFn!(); };
  const progressRegles = workingRows.length <= 20000
    ? undefined
    : async (done: number, total: number) => {
      await progress(
        I18nService.t('FU.msg.regles', { p0: model.name, p1: done.toLocaleString('fr-FR'), p2: total.toLocaleString('fr-FR') }),
        { skipYield: true }
      );
    };
  const processed = columnRules.length
    ? options.appliquerRegles
      ? await options.appliquerRegles(workingRows, columnRules, progressRegles, yieldRegles)
      : await applyColumnProcessingRulesAsync(
        workingRows,
        columnRules,
        resolveColumnRulesBatchSize(workingRows.length),
        progressRegles,
        yieldRegles
      )
    : workingRows;

  if (!processed?.length) {
    return { etat: 'echec', raison: 'aucun-resultat-regles' };
  }

  const { rows: mergedRows } = mergeBilingualColumnsInRows(processed, ctx.expectedHeaderColumns);

  // Seules les colonnes du modèle sont conservées : colonnes du vrai fichier modèle et
  // colonnes produites par le modèle (renommages, concaténations, règles). Les autres
  // colonnes du fichier chargé sont ignorées (fichier téléchargé et réconciliation).
  let projectionColumns = options.colonnesExport ?? [];
  let ignoredColumnsMessage = '';
  if (!projectionColumns.length) {
    const templateColumns = ctx.templateColumns;
    if (templateColumns.length) {
      projectionColumns = service.buildAssistedExportColumnCatalog(
        model,
        columnRules,
        templateColumns
      );
      const ignored = listColumnsOutsideModel(Object.keys(mergedRows[0] ?? {}), projectionColumns);
      if (ignored.length) {
        ignoredColumnsMessage = I18nService.t('FU.msg.colonnesHorsModeleIgnorees', { p0: ignored.length, p1: ignored.join(', ') });
        console.info(`[Colonnes du modèle] ${model.name} — ${ignoredColumnsMessage}`);
      }
    }
  }

  // Colonnes PAYS / ENV choisies avant le traitement (facultatives) : conservées même si le
  // modèle ne les déclare pas, sauf si l'utilisateur les a décochées dans le filtre de colonnes.
  if (projectionColumns.length) {
    const choisies = [
      effectivePreProcessingConfig?.paysColumn?.enabled ? PAYS_COLUMN_NAME : '',
      effectivePreProcessingConfig?.envColumn?.enabled ? ENV_COLUMN_NAME : ''
    ];
    for (const col of choisies) {
      if (col && !projectionColumns.includes(col) && !options.colonneDecochee?.(col)) {
        projectionColumns = [...projectionColumns, col];
      }
    }
  }

  let exportRows = mergedRows;
  if (projectionColumns.length) {
    exportRows = service.projectRowsToExportColumns(
      mergedRows,
      projectionColumns,
      columnRules,
      model
    );
  }

  if (options.apresProjection && await options.apresProjection(exportRows, projectionColumns) === 'relancer') {
    return { etat: 'echec', raison: 'relancer' };
  }

  // Montants en notation scientifique / à décimales nulles (« 1.0E7 », « 4000000.0 ») : réécrits
  // en notation simple avant le téléchargement et les résultats, pour tous les modèles.
  exportRows = service.normalizeAmountNotationColumns(exportRows);
  // Montant, Montant CI / CO / brut, Débit, Crédit : « 1,500.00 » → « 1500 » pour tous les modèles.
  exportRows = service.normalizeAmountColumns(exportRows);

  // Modèle banque : les montants (colonnes texte) sont convertis en nombres avant le résultat.
  if (model.bankModel) {
    exportRows = service.normalizeBankAmountColumns(exportRows);
  }

  let { rows: finalExportRows, columns: finalExportColumns } =
    service.dropEmptyColumnsFromRows(
      exportRows,
      projectionColumns.length ? projectionColumns : undefined
    );

  // Dates : toujours au format AAAA-MM-JJ HH:MM:SS dans le fichier produit (jamais « Tue Jan 06 2026 … GMT »).
  normaliserDatesJs(finalExportRows);

  const dedupResult = options.dedoublonner
    ? options.dedoublonner(finalExportRows)
    : service.deduplicateRowsByReconciliationKey(model, finalExportRows, ctx.allModels);
  finalExportRows = dedupResult.uniqueRows;

  if (!finalExportRows.length) {
    return { etat: 'echec', raison: 'aucune-ligne-unique' };
  }

  return {
    etat: 'ok',
    rows: finalExportRows,
    columns: finalExportColumns,
    duplicatesRemoved: dedupResult.duplicatesRemoved,
    dedupColumns: dedupResult.dedupColumns,
    preProcessingResultMessage,
    ignoredFiltersMessage,
    ignoredColumnsMessage
  };
}

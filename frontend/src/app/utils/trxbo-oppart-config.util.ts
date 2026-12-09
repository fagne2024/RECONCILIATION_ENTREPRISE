/** Forme commune à la config du modèle et à celle renvoyée par la réconciliation. */
export interface TrxboOppartConfigLike {
  typeColumns?: string[];
  operationTypes?: Record<string, string | undefined>;
  comments?: Record<string, string | undefined>;
}

/**
 * Configuration TRXBO/OPPART effective côté écrans : celle renvoyée par le backend
 * (`ReconciliationResponse.trxboOppartConfig`, portée par le modèle partenaire) complétée
 * par les valeurs par défaut, alignées sur `TrxboOppartConfig` (backend).
 */
export interface ResolvedTrxboOppartConfig {
  typeColumns: string[];
  impact: string;
  fees: string;
  commission: string;
  comments: {
    tsop: string;
    trxsf: string;
    rgfrais: string;
    trxsvc: string;
    fraisSansCommission: string;
    regcom: string;
    fraisEtCommission: string;
    trxsfTrxsvc: string;
    ecart: string;
    partnerOnly: string;
  };
}

export const DEFAULT_TRXBO_OPPART_TYPE_COLUMNS = ['Type', 'Type Opération', 'Type Operation'];

/** Colonnes de repli historiques des écrans (fichiers ré-encodés, exports). */
const FALLBACK_TYPE_COLUMNS = [
  'Type Op�ration', 'type operation', 'type_operation', 'typeOperation',
  'TYPE_OPERATION', 'TypeOperation', 'Operation', 'operation'
];

const text = (value: unknown, fallback: string): string => {
  const trimmed = (value ?? '').toString().trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

export function resolveTrxboOppartConfig(config?: TrxboOppartConfigLike | null): ResolvedTrxboOppartConfig {
  const operationTypes: Record<string, string | undefined> = config?.operationTypes || {};
  const comments: Record<string, string | undefined> = config?.comments || {};
  const typeColumns = (config?.typeColumns || [])
    .map(column => (column ?? '').toString().trim())
    .filter(column => column.length > 0);
  return {
    typeColumns: typeColumns.length > 0 ? typeColumns : [...DEFAULT_TRXBO_OPPART_TYPE_COLUMNS],
    impact: text(operationTypes['impact'], 'IMPACT_COMPTE_GENERAL'),
    fees: text(operationTypes['fees'], 'FRAIS_TRANSACTION'),
    commission: text(operationTypes['commission'], 'VERSEMENT_COMMISSION'),
    comments: {
      tsop: text(comments['tsop'], 'TSOP'),
      trxsf: text(comments['trxsf'], 'TRXSF'),
      rgfrais: text(comments['rgfrais'], 'RGFRAIS'),
      trxsvc: text(comments['trxsvc'], 'TRXSVC'),
      fraisSansCommission: text(comments['fraisSansCommission'], 'TRXSC'),
      regcom: text(comments['regcom'], 'REGCOM'),
      fraisEtCommission: text(comments['fraisEtCommission'], 'RGFRAIS & REGCOM'),
      trxsfTrxsvc: text(comments['trxsfTrxsvc'], 'TRXSF & TRXSVC'),
      ecart: text(comments['ecart'], 'Ecart'),
      partnerOnly: text(comments['partnerOnly'], 'Ecart')
    }
  };
}

const normalizeOperationType = (value: string): string =>
  value.trim().toUpperCase().replace(/[\s_-]+/g, '_');

/**
 * Le type d'opération lu contient-il le libellé configuré ? Même règle que le backend :
 * les séparateurs sont unifiés, « IMPACT_COMPTIMPACT-COMPTE-GENERAL » (valeur réelle des
 * fichiers OPPART) contient « IMPACT_COMPTE_GENERAL ».
 */
export function matchesOperationType(value: unknown, expectedType: string | undefined | null): boolean {
  if (value === undefined || value === null || !expectedType || expectedType.trim().length === 0) {
    return false;
  }
  return normalizeOperationType(String(value)).includes(normalizeOperationType(expectedType));
}

/** Type d'opération d'une ligne partenaire : colonnes configurées, puis colonnes de repli historiques. */
export function readOperationType(record: Record<string, unknown> | null | undefined, config: ResolvedTrxboOppartConfig): string {
  if (!record) {
    return '';
  }
  const columns = [...config.typeColumns, ...FALLBACK_TYPE_COLUMNS];
  for (const column of columns) {
    const value = record[column];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value);
    }
  }
  // En-têtes des fichiers modèles : « Type opération » correspond à « Type Opération »
  // (casse, accents et séparateurs ignorés, comme côté backend).
  const keys = Object.keys(record);
  for (const column of config.typeColumns) {
    const expected = normalizeColumnName(column);
    const key = keys.find(k => normalizeColumnName(k) === expected);
    const value = key !== undefined ? record[key] : undefined;
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value);
    }
  }
  return '';
}

/** Nom de colonne comparable : minuscules, sans accents, séparateurs unifiés. */
export function normalizeColumnName(column: string): string {
  return (column || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_.-]+/g, ' ')
    .trim();
}

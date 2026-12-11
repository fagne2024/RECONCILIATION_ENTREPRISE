/**
 * Liste ENV commune : rapport de réconciliation, relevé, résumé écarts BO (envCode).
 * TOTAL = agrégat / total entité (anciennement « T-E » ; env_code vide en écart BO).
 */
export const RECONCILIATION_ENV_OPTIONS: readonly string[] = [
  'BET',
  'HT',
  'TOTAL',
  'HUBAO',
  'TOP20',
  'GU3'
];

/** Harmonise vide, TOTAL et les anciens T-E / TE pour comparaisons / API. */
export function normalizeReconciliationReportEnv(env?: string | null): string {
  const t = (env ?? '').trim();
  if (!t) return 'TOTAL';
  const u = t.toUpperCase();
  if (u === 'TOTAL' || u === 'T-E' || u === 'TE') return 'TOTAL';
  return t;
}

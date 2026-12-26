import { EcartBoSummaryPendingLine } from '../services/ecart-bo-summary.service';
import { BILINGUAL_COLUMN_ALIASES, getRecordValueByAliases } from './bilingual-column.util';
import { RECONCILIATION_ENV_OPTIONS } from '../constants/reconciliation-env-options';

/** Colonne ENV ajoutée par le modèle de traitement au fichier BO (ENV_COLUMN_NAME). */
export const ECART_BO_ENV_ALIASES: readonly string[] = ['ENV', 'env', 'Environnement', 'Environment', 'env_code'];

/**
 * Environnement d'une transaction BO lu dans sa colonne ENV, ramené à la liste du résumé :
 * '' pour TOTAL (agrégat, env_code vide), null si la colonne est absente, vide ou hors liste.
 */
export function lireEnvFichierBo(record: Record<string, string> | null | undefined): string | null {
  if (!record) {
    return null;
  }
  const brut = (getRecordValueByAliases(record, ECART_BO_ENV_ALIASES) || '').toString().trim().toUpperCase();
  if (!brut) {
    return null;
  }
  if (brut === 'TOTAL' || brut === 'T-E' || brut === 'TE') {
    return '';
  }
  return RECONCILIATION_ENV_OPTIONS.find(option => option.toUpperCase() === brut) ?? null;
}

type GroupAccumulator = {
  agence: string;
  service: string;
  pays: string;
  date: string;
  env: string | null;
  recordCount: number;
  totalMontant: number;
  multiAgenceRecords?: Record<string, string>[];
};

/**
 * Agrège des enregistrements BO (boOnly + mismatches) en lignes prêtes pour ecart-bo-summary.
 * Les transactions d'environnements différents (colonne ENV) donnent des lignes distinctes.
 */
export function buildEcartBoPendingLinesFromRecords(
  records: Record<string, string>[]
): EcartBoSummaryPendingLine[] {
  const grouped = new Map<string, GroupAccumulator>();

  for (const record of records) {
    const agence = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.agence) || 'Non spécifié';
    const service = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.service) || 'Non spécifié';
    const pays = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.pays) || 'Non spécifié';
    const date = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.date) || '';
    const montantStr = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.montant);
    const montant = montantStr ? parseFloat(String(montantStr).replace(',', '.')) : 0;
    const env = lireEnvFichierBo(record);
    const key = `${agence}|${service}|${pays}|${env ?? '?'}`;
    const isMultiAgence = agence === 'multiAgence';

    let group = grouped.get(key);
    if (!group) {
      group = {
        agence,
        service,
        pays,
        date,
        env,
        recordCount: 0,
        totalMontant: 0,
        ...(isMultiAgence ? { multiAgenceRecords: [] } : {})
      };
      grouped.set(key, group);
    }

    if (isMultiAgence) {
      group.multiAgenceRecords!.push(record);
    } else {
      group.recordCount += 1;
    }
    group.totalMontant += Number.isFinite(montant) ? montant : 0;
    if (!group.date && date) {
      group.date = date;
    }
  }

  const lines: EcartBoSummaryPendingLine[] = [];
  for (const group of grouped.values()) {
    if (group.agence === 'multiAgence' && group.multiAgenceRecords?.length) {
      for (const record of group.multiAgenceRecords) {
        const agence = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.agence) || group.agence;
        const service = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.service) || group.service;
        const pays = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.pays) || group.pays;
        const date = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.date) || group.date;
        const montantStr = getRecordValueByAliases(record, BILINGUAL_COLUMN_ALIASES.montant);
        const montant = montantStr ? parseFloat(String(montantStr).replace(',', '.')) : 0;
        lines.push({
          agence,
          service,
          pays,
          date: date || new Date().toISOString().split('T')[0],
          montant,
          statut: 'EN_COURS',
          nombreTransactions: 1,
          ...(group.env !== null ? { env: group.env } : {})
        });
      }
      continue;
    }

    lines.push({
      agence: group.agence,
      service: group.service,
      pays: group.pays,
      date: group.date || new Date().toISOString().split('T')[0],
      montant: group.totalMontant,
      statut: 'EN_COURS',
      nombreTransactions: group.recordCount,
      ...(group.env !== null ? { env: group.env } : {})
    });
  }

  return lines;
}

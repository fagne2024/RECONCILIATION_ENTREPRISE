import { Match, ReconciliationResponse } from '../models/reconciliation-response.model';
import { parseDay } from './daily-summary.util';

/**
 * Réconciliation manuelle sur plusieurs dates : cloisonnement des résultats par jour, commun à la
 * page des résultats, aux pages Correspondances / Écarts BO / Écarts partenaire et à leurs exports.
 * Un jour vaut aaaa-mm-jj, '' = « sans date », null = pas de cloisonnement (une seule date).
 */
export type ResultDay = string | null;

type Row = Record<string, any>;

export function isMultiDateResponse(response: ReconciliationResponse | null | undefined): boolean {
    return Boolean(response?.boDateColumn && response?.partnerDateColumn);
}

/** Jours du résultat, dans l'ordre du résultat par jour ; vide hors « plusieurs dates ». */
export function getResultDays(response: ReconciliationResponse | null | undefined): string[] {
    return isMultiDateResponse(response) ? (response!.dailySummary || []).map(row => row.day || '') : [];
}

/** Garde le jour déjà choisi s'il existe dans ce résultat, sinon le premier. */
export function resolveResultDay(days: string[], remembered: ResultDay): ResultDay {
    return remembered !== null && days.includes(remembered) ? remembered : (days[0] ?? null);
}

function dayOfRecord(record: Row | undefined, column: string | undefined): string {
    return (record && column && parseDay(record[column])) || '';
}

function filterByDay<T extends Row>(records: T[], column: string | undefined, day: ResultDay): T[] {
    return day === null || !column ? records : records.filter(r => dayOfRecord(r, column) === day);
}

/** Correspondance comptée au jour BO (la ligne partenaire peut être d'un autre jour). */
export function filterMatchesByDay(matches: Match[], response: ReconciliationResponse | null, day: ResultDay): Match[] {
    const column = response?.boDateColumn;
    return day === null || !column ? matches : matches.filter(m => dayOfRecord(m.boData, column) === day);
}

/** Écarts BO du jour (jour lu dans la colonne date BO choisie). */
export function filterBoByDay<T extends Row>(records: T[], response: ReconciliationResponse | null, day: ResultDay): T[] {
    return filterByDay(records, response?.boDateColumn, day);
}

/** Écarts partenaire du jour (jour lu dans la colonne date partenaire choisie). */
export function filterPartnerByDay<T extends Row>(records: T[], response: ReconciliationResponse | null, day: ResultDay): T[] {
    return filterByDay(records, response?.partnerDateColumn, day);
}

/** Partie de nom de fichier d'export rappelant le jour exporté ('' hors « plusieurs dates »). */
export function resultDayFileSuffix(day: ResultDay): string {
    if (day === null) {
        return '';
    }
    return day ? `_jour-${day}` : '_sans-date';
}

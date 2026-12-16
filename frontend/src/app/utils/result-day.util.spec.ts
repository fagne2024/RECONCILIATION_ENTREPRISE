import { Match, ReconciliationResponse } from '../models/reconciliation-response.model';
import {
    filterBoByDay,
    filterMatchesByDay,
    filterPartnerByDay,
    getResultDays,
    resolveResultDay,
    resultDayFileSuffix
} from './result-day.util';

const day = (d: string | null) => ({
    day: d, boRows: 0, partnerRows: 0, matches: 0, shiftedMatches: 0, boGaps: 0, partnerGaps: 0
});
const response = {
    boDateColumn: 'Date BO',
    partnerDateColumn: 'Date P',
    dailySummary: [day('2026-12-10'), day('2026-12-11'), day(null)]
} as unknown as ReconciliationResponse;

describe('cloisonnement des résultats par jour', () => {
    it('liste les jours seulement en réconciliation sur plusieurs dates', () => {
        expect(getResultDays(response)).toEqual(['2026-12-10', '2026-12-11', '']);
        expect(getResultDays({ ...response, boDateColumn: undefined })).toEqual([]);
        expect(getResultDays(null)).toEqual([]);
    });

    it('garde le jour choisi s\'il existe, sinon le premier', () => {
        const days = getResultDays(response);
        expect(resolveResultDay(days, '2026-12-11')).toBe('2026-12-11');
        expect(resolveResultDay(days, '')).toBe('');
        expect(resolveResultDay(days, '2025-01-01')).toBe('2026-12-10');
        expect(resolveResultDay([], '2026-12-11')).toBeNull();
    });

    it('classe une correspondance au jour BO même si le partenaire est d\'un autre jour', () => {
        const matches = [
            { key: 'a', boData: { 'Date BO': '10/12/2026' }, partnerData: { 'Date P': '2026-12-11' } },
            { key: 'b', boData: { 'Date BO': '2026-12-11 08:00:00' }, partnerData: { 'Date P': '2026-12-11' } }
        ] as unknown as Match[];
        expect(filterMatchesByDay(matches, response, '2026-12-10').map(m => m.key)).toEqual(['a']);
        expect(filterMatchesByDay(matches, response, '2026-12-11').map(m => m.key)).toEqual(['b']);
        expect(filterMatchesByDay(matches, response, null)).toBe(matches);
    });

    it('répartit chaque écart dans un seul jour, dates illisibles dans « sans date »', () => {
        const bo = [{ 'Date BO': '2026-12-10' }, { 'Date BO': '11/12/2026' }, { 'Date BO': '' }];
        const partner = [{ 'Date P': '2026-12-11' }, { 'Date P': 'abc' }];
        const days = getResultDays(response);
        expect(days.map(d => filterBoByDay(bo, response, d).length)).toEqual([1, 1, 1]);
        expect(days.map(d => filterPartnerByDay(partner, response, d).length)).toEqual([0, 1, 1]);
    });

    it('rappelle le jour dans le nom du fichier exporté', () => {
        expect(resultDayFileSuffix('2026-12-10')).toBe('_jour-2026-12-10');
        expect(resultDayFileSuffix('')).toBe('_sans-date');
        expect(resultDayFileSuffix(null)).toBe('');
    });
});

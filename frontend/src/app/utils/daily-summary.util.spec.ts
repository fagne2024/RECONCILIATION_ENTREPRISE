import { computeDailySummary, parseDay } from './daily-summary.util';

describe('daily-summary.util', () => {
    it('reconnaît les formats de date usuels', () => {
        expect(parseDay('2026-12-10T08:00:00')).toBe('2026-12-10');
        expect(parseDay('10/12/2026')).toBe('2026-12-10');
        expect(parseDay('10-12-26 10:00')).toBe('2026-12-10');
        expect(parseDay('20261210')).toBe('2026-12-10');
        expect(parseDay('46366')).toBe('2026-12-10');
        expect(parseDay('31/02/2026')).toBeNull();
        expect(parseDay('')).toBeNull();
    });

    it('découpe le résultat par jour (même règle que le serveur)', () => {
        const rows = computeDailySummary({
            matches: [
                { boData: { Date: '10/12/2026 08:15' }, partnerData: { dateOp: '2026-12-10 08:15:02' } },
                { boData: { Date: '10/12/2026 23:59' }, partnerData: { dateOp: '2026-12-11 00:00:04' } },
                { boData: { Date: '11/12/2026' }, partnerData: { dateOp: '2026-12-11' } }
            ],
            boOnly: [{ Date: '11/12/2026' }, { Date: '' }],
            mismatches: [{ Date: '10/12/2026' }],
            partnerOnly: [{ dateOp: '2026-12-12' }]
        }, 'Date', 'dateOp');

        expect(rows.map(r => r.day)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', null]);
        expect(rows[0]).toEqual({
            day: '2026-12-10', boRows: 3, partnerRows: 1, matches: 2, shiftedMatches: 1, boGaps: 1, partnerGaps: 0
        });
        expect(rows[1]).toEqual({
            day: '2026-12-11', boRows: 2, partnerRows: 2, matches: 1, shiftedMatches: 0, boGaps: 1, partnerGaps: 0
        });
        expect(rows[2].partnerGaps).toBe(1);
        expect(rows[3].boGaps).toBe(1);
    });

    it('sans colonne date : aucun résultat par jour', () => {
        expect(computeDailySummary({ matches: [] }, '', undefined)).toEqual([]);
    });
});

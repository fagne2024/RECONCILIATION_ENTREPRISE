import { of } from 'rxjs';
import { DashboardReconciliationService, Result8RecPage } from './dashboard-reconciliation.service';

/**
 * Résumé result8rec sur une longue période : la plage est lue page par page (pageSize / afterId)
 * au lieu d'une requête unique refusée en 413 puis redécoupée.
 */
describe('DashboardReconciliationService.loadResult8RecProgressive', () => {
    const dates = ['2026-11-21', '2026-11-20', '2026-11-19', '2026-11-18', '2026-11-17'];
    /** 3 lignes par date, ids croissants avec la date. */
    const lignes = dates.flatMap((d, i) => [0, 1, 2].map(k => ({ id: (5 - i) * 10 + k, date: d } as any)))
        .sort((a, b) => a.id - b.id);

    function service(taillePage: number) {
        const s = new DashboardReconciliationService({} as any);
        const appels: string[] = [];
        jest.spyOn(s, 'getResult8RecDates').mockReturnValue(of(dates));
        jest.spyOn(s, 'getResult8RecPage').mockImplementation((start: string, end: string, afterId: number) => {
            appels.push(`${start}..${end}@${afterId}`);
            const plage = lignes.filter(l => l.date >= start && l.date <= end && l.id > afterId);
            const rows = plage.slice(0, taillePage);
            const page: Result8RecPage = {
                rows,
                nextAfterId: rows.length < taillePage ? null : rows[rows.length - 1].id
            };
            return of(page);
        });
        return { s, appels };
    }

    it('charge la dernière journée puis le reste de la plage', async () => {
        const { s, appels } = service(100);
        const rows = await s.loadResult8RecProgressive('2026-11-17', '2026-11-21', () => undefined);
        expect(rows).toHaveLength(15);
        expect(appels).toEqual(['2026-11-21..2026-11-21@0', '2026-11-17..2026-11-20@0']);
    });

    it('suit les pages jusqu à la dernière et ne signale la fin qu une fois', async () => {
        const { s, appels } = service(4);
        const lots: boolean[] = [];
        const rows = await s.loadResult8RecProgressive('2026-11-17', '2026-11-21', (_d, _first, complete) => lots.push(complete));
        expect(rows.map(r => r.id).sort((a, b) => a - b)).toEqual(lignes.map(l => l.id));
        expect(appels.filter(a => a.startsWith('2026-11-17..2026-11-20'))).toHaveLength(4); // 12 lignes : 3 pages pleines + 1 vide
        expect(lots[lots.length - 1]).toBe(true);
        expect(lots.filter(c => c)).toHaveLength(1);
    });

    it('partage une même page demandée par deux écrans en même temps', async () => {
        const { s, appels } = service(100);
        await Promise.all([
            s.loadResult8RecProgressive('2026-11-17', '2026-11-21', () => undefined),
            s.loadResult8RecProgressive('2026-11-17', '2026-11-21', () => undefined)
        ]);
        expect(appels).toEqual(['2026-11-21..2026-11-21@0', '2026-11-17..2026-11-20@0']);
    });

    it('accepte un backend sans pagination (tableau complet)', async () => {
        const s = new DashboardReconciliationService({ get: () => of([{ id: 1, date: '2026-11-21' }]) } as any);
        jest.spyOn(s, 'getResult8RecDates').mockReturnValue(of(['2026-11-21']));
        const rows = await s.loadResult8RecProgressive('2026-11-21', '2026-11-21', () => undefined);
        expect(rows).toHaveLength(1);
    });
});

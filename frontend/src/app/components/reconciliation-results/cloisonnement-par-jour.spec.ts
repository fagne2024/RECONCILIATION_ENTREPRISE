// ExcelJS embarque un module ESM que Jest ne lit pas ; aucun fichier n'est réellement écrit ici.
jest.mock('exceljs', () => ({}));
// Les composants sont testés sans leur template : module partagé vide
jest.mock('../../shared/shared.module', () => {
    const { NgModule } = require('@angular/core');
    class SharedModule {}
    NgModule({})(SharedModule);
    return { SharedModule };
});
import { BehaviorSubject } from 'rxjs';
import { ReconciliationResponse } from '../../models/reconciliation-response.model';
import { ReconciliationSummaryService } from '../../services/reconciliation-summary.service';
import { ReconciliationTabsService } from '../../services/reconciliation-tabs.service';
import { EcartBoTableComponent } from '../ecart-bo-table/ecart-bo-table.component';
import { EcartPartnerTableComponent } from '../ecart-partner-table/ecart-partner-table.component';
import { MatchesTableComponent } from '../matches-table/matches-table.component';
import { ReconciliationResultsComponent } from './reconciliation-results.component';

const J1 = '2026-12-10';
const J2 = '2026-12-11';
const bo = (id: string, d: string) => ({ IDBO: id, 'Date BO': d, montant: '10' });
const partner = (id: string, d: string) => ({ IDP: id, 'Date P': d, montant: '10' });
const detail = {
    matches: [
        { key: 'm1', boData: bo('m1', J1), partnerData: partner('m1', J2), differences: [] },
        { key: 'm2', boData: bo('m2', J2), partnerData: partner('m2', J2), differences: [] },
        { key: 'm3', boData: bo('m3', J2), partnerData: partner('m3', J2), differences: [] }
    ],
    boOnly: [bo('b1', J1), bo('b2', J2)],
    mismatches: [bo('x1', J1)],
    partnerOnly: [partner('p1', J1), partner('p2', J2), partner('p3', J2)]
};
const response = {
    ...detail,
    totalMatches: 3, totalBoOnly: 2, totalMismatches: 1, totalPartnerOnly: 3,
    boDateColumn: 'Date BO', partnerDateColumn: 'Date P',
    dailySummary: [{ day: J1 }, { day: J2 }]
} as unknown as ReconciliationResponse;

const wait = () => new Promise(r => setTimeout(r, 60));

/** Crée un composant sans template : seules les dépendances utiles sont simulées. */
function build<T>(type: new (...args: any[]) => T, published: ReconciliationResponse, summary: ReconciliationSummaryService) {
    const exported: { rows: any[]; fileName: string }[] = [];
    const exporter = {
        exportProgress$: new BehaviorSubject({ isComplete: false, message: '', percentage: 0 }),
        exportExcelOptimized: async (rows: any[], _c: string[], fileName: string) => { exported.push({ rows, fileName }); }
    };
    const component: any = Object.create(type.prototype);
    const real: any = new type(...Array(20).fill({}));
    Object.assign(component, real);
    component.appStateService = {
        getReconciliationResults: () => new BehaviorSubject(published),
        selectedMagicService$: new BehaviorSubject(''),
        magicDisplayScope$: new BehaviorSubject([]),
        getSelectedMagicService: () => '',
        getSelectedMagicPartnerFile: () => '',
        getEffectiveMagicDisplayScope: () => []
    };
    component.reconciliationTabsService = new ReconciliationTabsService();
    component.reconciliationSummaryService = summary;
    component.reconciliationService = {
        getCurrentJobId: () => null,
        loadAllDetailResults: jest.fn(async () => detail)
    };
    component.exportOptimizationService = exporter;
    component.cdr = { markForCheck: () => undefined, detectChanges: () => undefined };
    component.translate = { instant: (k: string) => k };
    component.popupService = { showError: jest.fn(), showSuccess: jest.fn(), showWarning: jest.fn() };
    component.loadSuiviIdIndex = () => undefined;
    return { component, exported };
}

describe('réconciliation sur plusieurs dates : cloisonnement par jour', () => {
    let summary: ReconciliationSummaryService;
    beforeEach(() => {
        summary = new ReconciliationSummaryService();
        summary.selectedDay = J2;
    });

    it('Correspondances : jour des résultats, changement de jour et export du jour seul', async () => {
        const { component, exported } = build(MatchesTableComponent, response, summary);
        component.ngOnInit();
        await wait();
        expect(component.displayedMatches.map((m: any) => m.key)).toEqual(['m2', 'm3']);
        component.selectResultDay(J1);
        await wait();
        expect(component.displayedMatches.map((m: any) => m.key)).toEqual(['m1']);
        expect(summary.selectedDay).toBe(J1);
        await component.exportResults(true);
        expect(exported[0].rows.map(r => r['Clé'])).toEqual(['m1']);
        expect(exported[0].fileName).toContain(`_jour-${J1}`);
    });

    it('Correspondances : un résultat paginé est chargé en entier une seule fois', async () => {
        const paged = { ...response, matches: [], progressSessionId: 's1', resultsPaginated: true } as ReconciliationResponse;
        const { component } = build(MatchesTableComponent, paged, summary);
        component.ngOnInit();
        await wait();
        expect(component.displayedMatches.length).toBe(2);
        component.selectResultDay(J1);
        await wait();
        expect(component.displayedMatches.length).toBe(1);
        expect(component.reconciliationService.loadAllDetailResults).toHaveBeenCalledTimes(1);
    });

    it('Écarts BO : incohérences comprises, affichage et export du jour seul', async () => {
        const { component, exported } = build(EcartBoTableComponent, response, summary);
        component.ngOnInit();
        await wait();
        expect(component.displayedBoOnly.map((r: any) => r.IDBO)).toEqual(['b2']);
        component.selectResultDay(J1);
        await wait();
        expect(component.displayedBoOnly.map((r: any) => r.IDBO)).toEqual(['x1', 'b1']);
        await component.exportResults();
        expect(exported[0].rows.map(r => r.IDBO)).toEqual(['x1', 'b1']);
        expect(exported[0].fileName).toContain(`_jour-${J1}`);
    });

    it('Écarts partenaire : affichage et export du jour seul', async () => {
        const { component, exported } = build(EcartPartnerTableComponent, response, summary);
        component.ngOnInit();
        await wait();
        expect(component.displayedPartnerOnly.map((r: any) => r.IDP)).toEqual(['p2', 'p3']);
        component.selectResultDay(J1);
        await wait();
        await component.exportResults();
        expect(exported[0].rows.map(r => r.IDP)).toEqual(['p1']);
        expect(exported[0].fileName).toContain(`_jour-${J1}`);
    });

    it('une seule date : aucune coupure, aucun onglet', async () => {
        const single = { ...response, boDateColumn: undefined, partnerDateColumn: undefined } as ReconciliationResponse;
        const { component } = build(EcartBoTableComponent, single, summary);
        component.ngOnInit();
        await wait();
        expect(component.resultDays).toEqual([]);
        expect(component.displayedBoOnly.length).toBe(3);
    });

    it('page des résultats : les exports et le rapport d\'écarts ne prennent que le jour affiché', async () => {
        const component: any = Object.create(ReconciliationResultsComponent.prototype);
        component.response = response;
        component.selectedResultDay = J2;
        component.isMagicServiceView = () => false;
        const keys = async (tab: string, col: string) => {
            component.activeTab = tab;
            return (await component.prepareDataForExport()).rows.map((r: any) => r[col]);
        };
        expect(await keys('matches', 'Clé')).toEqual(['m2', 'm3']);
        expect(await keys('boOnly', 'IDBO')).toEqual(['b2']);
        expect(await keys('partnerOnly', 'IDP')).toEqual(['p2', 'p3']);
        const report = component.generateEcartReport();
        expect(report.totalEcartBo).toBe(1);
        expect(report.partnerRecords.map((r: any) => r.IDP)).toEqual(['p2', 'p3']);
    });
});

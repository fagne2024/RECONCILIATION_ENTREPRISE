import { of } from 'rxjs';

jest.mock('jspdf', () => ({ jsPDF: jest.fn() }));
jest.mock('html2canvas', () => jest.fn());
jest.mock('xlsx', () => ({}));
import { RapportReconciliationBoPartenaireComponent } from './rapport-reconciliation-bo-partenaire.component';

/**
 * Filtre « Client » (code agence) du rapport BO vs Partenaire : lignes du rapport et écarts J±1
 * restreints aux agences choisies ; saisies manuelles du relevé (sans agence) non comptées.
 */
describe('RapportReconciliationBoPartenaireComponent — filtre Client', () => {
  function creer(): any {
    const stub = {} as any;
    const cdr = { markForCheck: () => undefined, detectChanges: () => undefined } as any;
    const appState = {
      getUsername: () => 'agent',
      hasCheckedAction: () => true,
      getProfileCountryNames: () => [],
      getUserPaysScope: () => null
    } as any;
    const saisies = [
      { date: '2026-12-08', service: 'CASHIN', country: 'Sénégal', env: 'BET',
        manualNombre: 7, manualVolume: 700, rembourseNombre: 0, rembourseVolume: 0 }
    ];
    const dashboard = { getReleveManualTrxRange: () => of(saisies) } as any;
    const translate = { instant: (k: string) => k } as any;
    const c: any = new RapportReconciliationBoPartenaireComponent(
      stub, stub, cdr, appState, stub, dashboard, stub, stub, translate, stub, stub
    );
    c.selectedCountry = 'Sénégal';
    c.dateDebut = '2026-12-08';
    c.dateFin = '2026-12-08';
    c.selectedEnv = 'ALL';
    const ligne = (id: number, service: string, agency: string, n: number, v: number) => ({
      id, date: '2026-12-08', service, country: 'Sénégal', env: 'BET', agency,
      totalTransactions: n, totalVolume: v, status: 'OK', traitement: ''
    });
    c.rawReport = [
      ligne(1, 'CASHIN', 'INTER11998', 10, 1000),
      ligne(2, 'CASHIN', 'GUUSN25573', 5, 500),
      ligne(3, 'CASHOUT', 'GUUSN25573', 2, 200),
      ligne(4, 'CASHIN', 'Multiagence', 1, 100)
    ];
    c.ecartAll = [
      { dateTransaction: '2026-12-08', agence: 'INTER11998', service: 'CASHIN', pays: 'Sénégal', env: 'PARTENAIRE',
        envCode: 'BET', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 1, montantTotal: 50, statut: '' },
      { dateTransaction: '2026-12-08', agence: 'GUUSN25573', service: 'CASHIN', pays: 'Sénégal', env: 'PARTENAIRE',
        envCode: 'BET', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 3, montantTotal: 300, statut: '' }
    ];
    return c;
  }

  it('propose les codes agence du périmètre, sans la ligne Multiagence', () => {
    const c = creer();
    c.rebuildTable();
    expect(c.availableClients).toEqual(['GUUSN25573', 'INTER11998']);
  });

  it('restreint lignes, services et écarts au client choisi', () => {
    const c = creer();
    c.rebuildTable();
    const sansFiltre = c.serviceRows.find((r: any) => r.service === 'CASHIN');

    c.selectedClients = ['INTER11998'];
    c.lastManualFetchKey = '';
    c.rebuildTable();
    expect(c.availableServices).toEqual(['CASHIN']);
    const cashin = c.serviceRows.find((r: any) => r.service === 'CASHIN');
    // BO = 10 (seule la ligne INTER11998, saisies du relevé non comptées)
    expect(cashin.boNombre).toBe(10);
    expect(cashin.boVolume).toBe(1000);
    // Écart J+1 retenu : celui de INTER11998 seulement
    expect(cashin.decalageJp1Nombre).toBe(1);
    expect(cashin.decalageJp1Volume).toBe(50);
    // Sans filtre, le relevé du service entier : rapport 15 + saisie 7
    expect(sansFiltre.boNombre).toBe(22);
  });

  it('détaille chaque opérateur de jeu par service (hors Multiagence)', () => {
    const c = creer();
    c.rebuildTable();
    const ligne = (client: string, service: string, n: number, v: number, pn = n, pv = v) => ({
      client, service, nombre: n, volume: v, boNombre: n, boVolume: v,
      partenaireNombre: pn, partenaireVolume: pv, ecartNombre: 0, ecartVolume: 0
    });
    // Partenaire = BO − J+1 Partenaire de l'agence (3/300 pour GUUSN25573, 1/50 pour INTER11998)
    expect(c.lignesClientsEnvoi).toEqual([
      ligne('GUUSN25573', 'CASHIN', 5, 500, 2, 200),
      ligne('GUUSN25573', 'CASHOUT', 2, 200),
      ligne('INTER11998', 'CASHIN', 10, 1000, 9, 950)
    ]);
    c.selectedServices = ['CASHOUT'];
    c.rebuildTable();
    expect(c.lignesClientsEnvoi).toEqual([ligne('GUUSN25573', 'CASHOUT', 2, 200)]);
  });

  it('compare BO et partenaire par opérateur avec ses écarts J+1 / J-1 BO', () => {
    const c = creer();
    c.ecartAll.push(
      { dateTransaction: '2026-12-08', agence: 'INTER11998', service: 'CASHIN', pays: 'Sénégal', env: 'BO',
        envCode: 'BET', typeDecalage: 'JP1_BO', nombreTransactions: 2, montantTotal: 80, statut: '' },
      { dateTransaction: '2026-12-08', agence: 'INTER11998', service: 'CASHIN', pays: 'Sénégal', env: 'BO',
        envCode: 'BET', typeDecalage: 'JM1_BO', nombreTransactions: 1, montantTotal: 30, statut: '' }
    );
    c.rebuildTable();
    const inter = c.lignesClientsEnvoi.find((l: any) => l.client === 'INTER11998');
    expect(inter.boNombre).toBe(10);
    // Partenaire = BO 10 + J+1 BO 2 + J-1 BO 1 − J+1 Partenaire 1
    expect(inter.partenaireNombre).toBe(12);
    expect(inter.partenaireVolume).toBe(1060);
    // Écart = BO − Partenaire + J+1 BO + J-1 BO − J+1 P − J-1 P (même formule que le détail par service)
    expect(inter.ecartNombre).toBe(0);
    const guu = c.lignesClientsEnvoi.find((l: any) => l.client === 'GUUSN25573' && l.service === 'CASHIN');
    expect(guu.partenaireNombre).toBe(2);
  });

  it('ignore un client choisi qui n’existe plus dans le périmètre', () => {
    const c = creer();
    c.selectedClients = ['INCONNU'];
    c.rebuildTable();
    expect(c.selectedClients).toEqual([]);
    expect(c.serviceRows.length).toBe(2);
  });
});

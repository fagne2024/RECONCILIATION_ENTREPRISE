import { MagicReconciliationService } from './magic-reconciliation.service';
import { PartnerConditionalKeysService } from './partner-conditional-keys.service';
import { AutoProcessingModel } from './auto-processing.service';

/**
 * Réconciliation magique : le modèle reconnu fait foi (même choix que le serveur) et ses clés
 * configurées sont utilisées, sans repli silencieux sur un autre modèle ou une autre colonne.
 */
describe('MagicReconciliationService — modèle et clés configurées', () => {
  const model = (over: Partial<AutoProcessingModel>): AutoProcessingModel =>
    ({ id: over.name, name: 'M', filePattern: '', fileType: 'partner', ...over } as AutoProcessingModel);

  let service: MagicReconciliationService;
  let reconcileRequests: any[];

  beforeEach(() => {
    reconcileRequests = [];
    const reconciliationService: any = {
      reconcileWithLiveProgress: (request: any) => {
        reconcileRequests.push(request);
        const { of } = require('rxjs');
        return of({
          matches: [], boOnly: [], partnerOnly: [], mismatches: [],
          totalBoRecords: request.boFileContent.length,
          totalPartnerRecords: request.partnerFileContent.length,
          totalMatches: 0, totalMismatches: 0, totalBoOnly: 0, totalPartnerOnly: 0
        });
      }
    };
    service = new MagicReconciliationService(
      {} as any,
      reconciliationService,
      { analyzeAndSuggestKeys: () => ({ suggestions: [] }) } as any,
      new PartnerConditionalKeysService(),
      {} as any,
      { getLastEditedModelId: () => 'modele-sans-rapport' } as any
    );
  });

  it('retient le motif le plus précis, comme le serveur (*MOOVGA* plutôt que *MOOV*)', () => {
    const models = [
      model({ name: 'MOOV.csv', filePattern: '*MOOV*.csv' }),
      model({ name: 'MOOVGA.csv', filePattern: '*MOOVGA*.csv' })
    ];
    const found = service.findModelForFile(models, 'MOOVGA_PROD_GA_20261201_moov.csv', 'partner');
    expect(found?.name).toBe('MOOVGA.csv');
  });

  it('privilégie le modèle désigné par le drive', () => {
    const models = [
      model({ name: 'AIRTELGA.csv', filePattern: '*AIRTELGA*.csv' }),
      model({ name: 'RTL.csv', filePattern: '*ZZZ*.csv' })
    ];
    const found = service.findModelForFile(models, 'AIRTELGA_GA_20261201.csv', 'partner', 'RTL.csv');
    expect(found?.name).toBe('RTL.csv');
  });

  it('utilise les clés configurées et n\'envoie pas le « dernier modèle modifié »', async () => {
    const models = [model({
      name: 'AIRTELGA.csv',
      filePattern: '*AIRTELGA*.csv',
      reconciliationKeys: { partnerKeys: ['ID PARTENAIRE'], boKeys: ['ID Partenaire'] } as any
    })];
    const bo = [{ 'ID Partenaire': 'A1', 'Token GU': 'T1' }];
    const partner = [{ 'ID PARTENAIRE': 'A1', 'Token GU': 'T1' }];

    const result = await service.run('TRXGU1_GA.csv', 'AIRTELGA_GA.csv', bo, partner, undefined, models);

    expect(result.boKeyColumn).toBe('ID Partenaire');
    expect(result.partnerKeyColumn).toBe('ID PARTENAIRE');
    expect(result.serviceSummaries[0].modelName).toBe('AIRTELGA.csv');
    expect(result.serviceSummaries[0].keySource).toBe('model');
    expect(reconcileRequests[0].modelId).toBeUndefined();
  });

  it('échoue explicitement quand les clés configurées sont absentes, sans détection de repli', async () => {
    const models = [model({
      name: 'MOOVGA.csv',
      filePattern: '*MOOVGA*.csv',
      reconciliationKeys: { partnerKeys: ['CLE CI'], boKeys: ['CLECI'] } as any
    })];
    const bo = [{ 'Token GU': 'T1' }];
    const partner = [{ 'Token GU': 'T1' }];

    await expect(service.run('TRXGU1_GA.csv', 'MOOVGA_GA.csv', bo, partner, undefined, models))
      .rejects.toThrow();
    expect(reconcileRequests.length).toBe(0);
  });

  it('sort en écart partenaire les types absents du BO (ALLOCATE, DELOCATE, sans service)', async () => {
    const models = [model({
      name: 'AIRTELGA.csv',
      filePattern: '*AIRTELGA*.csv',
      reconciliationKeys: { partnerKeys: ['ID PARTENAIRE'], boKeys: ['ID Partenaire'] } as any
    })];
    const bo = [
      { 'ID Partenaire': 'A1', Service: 'GA CASHIN' },
      { 'ID Partenaire': 'A2', Service: 'GA PAIEMENT' }
    ];
    const partner = [
      { 'ID PARTENAIRE': 'A1', SERVICE: 'GA CASHIN' },
      { 'ID PARTENAIRE': 'A2', SERVICE: 'GA PAIEMENT' },
      { 'ID PARTENAIRE': 'X1', SERVICE: 'ALLOCATE' },
      { 'ID PARTENAIRE': 'X2', SERVICE: 'ALLOCATE' },
      { 'ID PARTENAIRE': 'X3', SERVICE: 'DELOCATE' },
      { 'ID PARTENAIRE': 'X4', SERVICE: '' }
    ];

    const result = await service.run('TRXGU1_GA.csv', 'AIRTELGA_GA.csv', bo, partner, undefined, models);

    // Les services communs restent réconciliés par service, sans les lignes des autres types.
    expect(reconcileRequests.map(r => r.partnerFileContent.length)).toEqual([1, 1]);
    const ids = result.response.partnerOnly.map(r => r['ID PARTENAIRE']).sort();
    expect(ids).toEqual(['X1', 'X2', 'X3', 'X4']);
    expect(result.response.totalPartnerOnly).toBe(4);
    const extra = result.serviceSummaries.filter(s => s.partnerOnlyService);
    expect(extra.map(s => [s.service, s.totalPartnerOnly])).toEqual([
      ['ALLOCATE', 2], ['DELOCATE', 1], ['SANS SERVICE', 1]
    ]);
    expect(result.response.partnerOnly.find(r => r['ID PARTENAIRE'] === 'X3')?._magicService).toBe('DELOCATE');
  });

  it('signale les clés conditionnelles partenaire non appliquées', async () => {
    const models = [model({
      name: 'MOOVGA.csv',
      filePattern: '*MOOVGA*.csv',
      reconciliationKeys: {
        partnerKeys: ['Token GU'],
        boKeys: ['Token GU'],
        partnerConditionalKeys: {
          enabled: true,
          conditionColumn: 'TYPE OPERATION',
          rules: [{ whenValue: 'CASHIN', keyColumn: 'CLE CI', boKeyColumn: 'CLECI' }]
        }
      } as any
    })];
    const bo = [{ 'Token GU': 'T1' }];
    const partner = [{ 'Token GU': 'T1' }];

    const result = await service.run('TRXGU1_GA.csv', 'MOOVGA_GA.csv', bo, partner, undefined, models);

    expect(result.partnerKeyColumn).toBe('Token GU');
    expect(result.warnings?.length).toBeGreaterThan(0);
    expect(result.serviceSummaries[0].keyWarnings?.length).toBeGreaterThan(0);
  });
});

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

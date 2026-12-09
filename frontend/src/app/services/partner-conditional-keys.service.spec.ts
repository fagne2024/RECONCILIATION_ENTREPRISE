import { PartnerConditionalKeysService, BO_CONDITIONAL_KEY_COLUMN, PARTNER_CONDITIONAL_KEY_COLUMN } from './partner-conditional-keys.service';
import { AutoProcessingModel } from './auto-processing.service';
import { TRXBO_COLUMN_DEFINITIONS } from '../utils/bilingual-column.util';

describe('PartnerConditionalKeysService', () => {
  let service: PartnerConditionalKeysService;

  const mtncmModel: AutoProcessingModel = {
    name: 'MTNCM',
    filePattern: '*MTNCM*.csv',
    fileType: 'partner',
    autoApply: true,
    reconciliationKeys: {
      partnerKeys: ['External id'],
      boKeys: [],
      boModels: ['trxbo'],
      boModelKeys: { trxbo: ['numeroTransGU'] },
      partnerConditionalKeys: {
        enabled: true,
        conditionColumn: 'SERVICE',
        defaultKeyColumn: 'External id',
        envConditionValue: 'HT',
        rules: [{ whenValue: 'CASHINMTNCM', keyColumn: 'CLECI', boKeyColumn: 'CLE' }]
      }
    }
  };

  const partnerRows = [
    {
      SERVICE: 'CASHOUTMTNCM',
      'External id': '1782603061278',
      CLECI: '67570235930000',
      ENV: 'HT'
    },
    {
      SERVICE: 'CASHINMTNCM',
      'External id': '1782603061279',
      CLECI: '67570235930001',
      ENV: 'HT'
    }
  ];

  const boRows = [
    {
      Service: 'CASHOUTMTNCMPART',
      numeroTransGU: '1782603061278',
      CLE: '67570235930000'
    },
    {
      Service: 'CASHINMTNCMPART',
      numeroTransGU: '1782603061279',
      CLE: '67570235930001'
    }
  ];

  beforeEach(() => {
    service = new PartnerConditionalKeysService();
  });

  it('résout la clé modèle « Numéro Trans GU » sur un export BO anglais « Num Trans GU »', () => {
    const airtelModel = {
      reconciliationKeys: {
        partnerKeys: ['Reference Number'],
        boKeys: ['Numéro Trans GU'],
        boModels: ['trxbo'],
        boModelKeys: { trxbo: ['Numéro Trans GU'] },
        partnerConditionalKeys: { enabled: false, conditionColumn: '', rules: [] },
        boConditionalKeys: { enabled: false, conditionColumn: '', rules: [] }
      }
    } as any;
    const bo = [{ 'Service': 'GA_CASHIN_AIRTEL', 'Num Trans GU': '1794265188147' }];
    const partner = [{ 'SERVICE': 'GA_CASHIN_AIRTEL', 'Reference Number': '1794265188147' }];
    expect(service.resolveKeysFromPartnerModel(airtelModel, bo, partner)).toEqual({
      boKeyColumn: 'Num Trans GU',
      partnerKeyColumn: 'Reference Number'
    });
  });

  describe('équivalence FR/EN des colonnes TRXBO (tous modèles)', () => {
    const rowFrom = (headers: string[]) => [Object.fromEntries(headers.map(h => [h, 'x']))];
    const frHeaders = TRXBO_COLUMN_DEFINITIONS.map(d => d.fr);
    const enHeaders = TRXBO_COLUMN_DEFINITIONS.map(d => d.en);

    it.each(TRXBO_COLUMN_DEFINITIONS.map(d => [d.fr, d.en]))(
      'clé modèle « %s » ↔ export anglais « %s » (dans les deux sens)',
      (fr, en) => {
        expect(service.findExistingColumn(rowFrom(enHeaders), [fr])).toBe(en);
        expect(service.findExistingColumn(rowFrom(frHeaders), [en])).toBe(fr);
      }
    );

    // Clés BO des modèles partenaires configurés (OPPART, OPBO, AIRTELGA, ORANGECM).
    it.each([
      ['Numéro Trans GU', 'Num Trans GU'],
      ['Agence', 'Agency'],
      ['IDTransaction', 'ID Transaction']
    ])('modèle avec clé BO « %s » résolu sur un TRXBO anglais → « %s »', (modelKey, expected) => {
      const model = {
        reconciliationKeys: {
          boKeys: [modelKey],
          boModels: ['trxbo'],
          boModelKeys: { trxbo: [modelKey] }
        }
      } as any;
      expect(service.resolveBoKeyFromModel(model, rowFrom(enHeaders))).toBe(expected);
    });
  });

  it('résout les colonnes synthétiques pour un modèle avec clés conditionnelles', () => {
    const keys = service.resolveKeysFromPartnerModel(mtncmModel, boRows, partnerRows);
    expect(keys).toEqual({
      boKeyColumn: BO_CONDITIONAL_KEY_COLUMN,
      partnerKeyColumn: PARTNER_CONDITIONAL_KEY_COLUMN
    });
  });

  it('applique clé par défaut et clé optionnelle sur partenaire et BO', () => {
    // Cash-in : l'External id partenaire n'est pas le numéro GU du BO → clé de la règle (CLECI ↔ CLE).
    const bo = [boRows[0], { ...boRows[1], numeroTransGU: '1782603069999' }];
    const prepared = service.applyModelConditionalKeys(bo, partnerRows, mtncmModel);
    expect(prepared).toBeTruthy();
    expect(prepared!.partnerData[0][PARTNER_CONDITIONAL_KEY_COLUMN]).toBe('1782603061278');
    expect(prepared!.partnerData[1][PARTNER_CONDITIONAL_KEY_COLUMN]).toBe('67570235930001');
    expect(prepared!.boData[0][BO_CONDITIONAL_KEY_COLUMN]).toBe('1782603061278');
    expect(prepared!.boData[1][BO_CONDITIONAL_KEY_COLUMN]).toBe('67570235930001');
  });

  it('garde la clé par défaut quand elle existe côté BO, même si une règle conditionnelle s\'applique (Orange / TRXGU1)', () => {
    // Cas TEST 2026-12-09 : règle CASHIN_OM → CLECI (téléphone + montant), montants au format
    // « 1,500.00 » côté Orange et « 1500 » côté BO. Le mode manuel rapprochait tout sur l'ID.
    const orangeModel: AutoProcessingModel = {
      name: 'ORANGE',
      filePattern: '*ORANGE*.csv',
      fileType: 'partner',
      autoApply: true,
      reconciliationKeys: {
        partnerKeys: ['ID PARTENAIRE'],
        boKeys: ['ID Partenaire'],
        boModels: ['trxgu1'],
        boModelKeys: { trxgu1: ['ID Partenaire'] },
        partnerConditionalKeys: {
          enabled: true,
          conditionColumn: 'Service',
          defaultKeyColumn: 'ID PARTENAIRE',
          rules: [{ whenValue: 'CASHIN_OM', keyColumn: 'CLECI', boKeyColumn: 'CLECI' }]
        }
      }
    };
    const partner = [
      { Service: 'CASHIN_OM', 'ID PARTENAIRE': 'CI261208.2352.79365209', CLECI: '765821331,500.00' },
      { Service: 'CASHIN_OM', 'ID PARTENAIRE': 'CI261208.0000.ABSENT', CLECI: '07123456782000' },
      { Service: 'PAIEMENTMARCHAND_OM', 'ID PARTENAIRE': 'MP261208.1111.A1', CLECI: '' }
    ];
    const bo = [
      { Service: 'CI_CASHIN_OM', 'ID Partenaire': 'CI261208.2352.79365209', CLECI: '765821331500' },
      { Service: 'CI_CASHIN_OM', 'ID Partenaire': 'GU-SANS-ID', CLECI: '07123456782000' },
      { Service: 'CI_PAIEMENTMARCHAND_OM', 'ID Partenaire': 'MP261208.1111.A1', CLECI: '' }
    ];
    const prepared = service.applyModelConditionalKeys(bo, partner, orangeModel)!;
    const cles = (rows: Record<string, string>[], col: string) => rows.map(r => r[col]);
    expect(cles(prepared.partnerData, PARTNER_CONDITIONAL_KEY_COLUMN)).toEqual([
      'CI261208.2352.79365209', // ID présent côté BO : clé par défaut, comme en manuel
      '7123456782000',          // ID absent côté BO : clé de la règle (repli, zéro initial normalisé)
      'MP261208.1111.A1'
    ]);
    expect(cles(prepared.boData, BO_CONDITIONAL_KEY_COLUMN)).toEqual([
      'CI261208.2352.79365209',
      '7123456782000',
      'MP261208.1111.A1'
    ]);
  });

  xit('utilise clés conditionnelles quand config valide via fallback SERVICE', () => {
    const modelWithMissingConditionCol: AutoProcessingModel = {
      ...mtncmModel,
      reconciliationKeys: {
        ...mtncmModel.reconciliationKeys!,
        partnerConditionalKeys: {
          enabled: true,
          conditionColumn: 'MISSING_COL',
          rules: [{ whenValue: 'X', keyColumn: 'CLECI' }]
        }
      }
    };
    const keys = service.resolveKeysFromPartnerModel(modelWithMissingConditionCol, boRows, partnerRows);
    // Service returns conditional keys for both when config is valid
    expect(keys?.partnerKeyColumn).toBe(PARTNER_CONDITIONAL_KEY_COLUMN);
    expect(keys?.boKeyColumn).toBe(PARTNER_CONDITIONAL_KEY_COLUMN);
  });

  xit('repli sur clés classiques si BO sans clé par défaut', () => {
    const boWithoutDefaultKey = [{ Service: 'CASHOUTMTNCMPART', CLE: '67570235930000' }];
    const keys = service.resolveKeysFromPartnerModel(mtncmModel, boWithoutDefaultKey, partnerRows);
    // When BO lacks default key (numeroTransGU), falls back to classic keys
    expect(keys?.partnerKeyColumn).toBe('External id');
    expect(keys?.boKeyColumn).toBe('CLE');
  });

  it('résout TRXBO/OPPART via boModelKeys couplés', () => {
    const oppartModel: AutoProcessingModel = {
      name: 'OPPART GA',
      filePattern: '*OPPART*.csv',
      fileType: 'partner',
      autoApply: true,
      reconciliationKeys: {
        partnerKeys: ['Numero Trans GU'],
        boKeys: [],
        boModels: ['trxbo'],
        boModelKeys: { trxbo: ['CLE', 'Numéro Trans GU'] }
      }
    };
    const boGa = [{ CLE: '12345', Service: 'CASHIN' }];
    const partnerGa = [{ 'Numero Trans GU': '12345', 'ID Opération': 'OP-1' }];
    const keys = service.resolveKeysFromPartnerModel(oppartModel, boGa, partnerGa);
    expect(keys).toEqual({ boKeyColumn: 'CLE', partnerKeyColumn: 'Numero Trans GU' });
  });

  describe('modèle partenaire rattaché à plusieurs modèles BO (configuration par modèle BO)', () => {
    const multiBoModel = {
      name: 'PARTENAIRE',
      filePattern: '*PART*.csv',
      fileType: 'partner',
      autoApply: true,
      reconciliationKeys: {
        partnerKeys: ['Reference'],
        boKeys: [],
        boModels: ['trxgu1', 'trxgu2'],
        boModelKeys: { trxgu1: ['Numéro Trans GU'], trxgu2: ['ID Partenaire'] },
        boTreatments: { trxgu1: ['t1'], trxgu2: ['t2'] },
        boModelConfigs: {
          trxgu1: {
            partnerKeys: ['Reference'],
            partnerConditionalKeys: { enabled: false, conditionColumn: '', rules: [] }
          },
          trxgu2: {
            partnerKeys: ['Transaction ID'],
            partnerConditionalKeys: {
              enabled: true,
              conditionColumn: 'SERVICE',
              rules: [{ whenValue: 'CASHIN', keyColumn: 'Token', boKeyColumn: 'CLE' }]
            }
          }
        }
      }
    } as AutoProcessingModel;

    const partner = [{ SERVICE: 'CASHOUT', Reference: 'R1', 'Transaction ID': 'T1', Token: 'K1' }];

    it('applique la configuration du modèle BO indiqué', () => {
      const bo = [{ 'Numéro Trans GU': 'R1', 'ID Partenaire': 'T1', CLE: 'K1' }];
      const forGu2 = service.specializeForBoModel(multiBoModel, bo, 'trxgu2');
      expect(forGu2.reconciliationKeys?.partnerKeys).toEqual(['Transaction ID']);
      expect(forGu2.reconciliationKeys?.boModels).toEqual(['trxgu2']);
      expect(forGu2.reconciliationKeys?.boModelKeys).toEqual({ trxgu2: ['ID Partenaire'] });
      expect(forGu2.reconciliationKeys?.boTreatments).toEqual({ trxgu2: ['t2'] });
      expect(forGu2.reconciliationKeys?.partnerConditionalKeys?.enabled).toBe(true);
      expect(forGu2.reconciliationKeys?.boModelConfigs).toBeUndefined();

      expect(service.resolveKeysFromPartnerModel(multiBoModel, bo, partner, { id: 'trxgu1' })).toEqual({
        boKeyColumn: 'Numéro Trans GU',
        partnerKeyColumn: 'Reference'
      });
    });

    it('détecte le modèle BO d’après les colonnes clés du fichier BO', () => {
      const boGu2 = [{ 'ID Partenaire': 'T1', CLE: 'K1' }];
      expect(service.resolveUsedBoModelId(multiBoModel, boGu2)).toBe('trxgu2');
      const boGu1 = [{ 'Numéro Trans GU': 'R1' }];
      expect(service.resolveKeysFromPartnerModel(multiBoModel, boGu1, partner)).toEqual({
        boKeyColumn: 'Numéro Trans GU',
        partnerKeyColumn: 'Reference'
      });
    });

    it('laisse inchangé un modèle sans configuration par modèle BO', () => {
      expect(service.specializeForBoModel(mtncmModel, boRows, 'trxbo')).toBe(mtncmModel);
    });
  });
});

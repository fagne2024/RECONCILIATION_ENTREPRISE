import { ModelPreProcessingService, createPreProcessingUsage } from './model-preprocessing.service';
import { ModelRowFilter } from './auto-processing.service';

/**
 * Équivalent de la requête USSD GA :
 *   tag = 'sended' OR (tag = 'finished' AND actionDone IS NOT NULL)
 */
describe('ModelPreProcessingService — conditions par valeur des filtres de lignes', () => {
  const service = new ModelPreProcessingService();

  const filter: ModelRowFilter = {
    id: 'f1',
    column: 'STATUT',
    selectedValues: ['sended', 'finished'],
    enabled: true,
    valueConditions: [{ values: ['finished'], column: 'actionDone', operator: 'notEmpty' }]
  };

  const rows = [
    { ID: '1', STATUT: 'sended', actionDone: '' },
    { ID: '2', STATUT: 'finished', actionDone: 'REFUND' },
    { ID: '3', STATUT: 'finished', actionDone: '' },
    { ID: '4', STATUT: 'finished', actionDone: 'NULL' },
    { ID: '5', STATUT: 'initiated', actionDone: 'X' }
  ];

  it('garde sended, et finished seulement si actionDone n\'est pas vide (NULL = vide)', () => {
    expect(service.applyRowFilters(rows, [filter]).map(r => r.ID)).toEqual(['1', '2']);
  });

  it('opérateur « est vide » : sended seulement si actionDone est vide', () => {
    const sendedEmpty: ModelRowFilter = {
      ...filter,
      valueConditions: [{ values: ['sended'], column: 'actionDone', operator: 'empty' }]
    };
    const data = [...rows, { ID: '6', STATUT: 'sended', actionDone: 'X' }];
    expect(service.applyRowFilters(data, [sendedEmpty]).map(r => r.ID)).toEqual(['1', '2', '3', '4']);
  });

  it('opérateurs égal / différent', () => {
    const equals: ModelRowFilter = {
      ...filter,
      valueConditions: [{ values: ['finished'], column: 'actionDone', operator: 'equals', value: 'REFUND' }]
    };
    expect(service.applyRowFilters(rows, [equals]).map(r => r.ID)).toEqual(['1', '2']);
    const notEquals: ModelRowFilter = {
      ...filter,
      valueConditions: [{ values: ['finished'], column: 'actionDone', operator: 'notEquals', value: 'REFUND' }]
    };
    expect(service.applyRowFilters(rows, [notEquals]).map(r => r.ID)).toEqual(['1', '3', '4']);
  });

  it('sans condition, le filtre garde son comportement', () => {
    const plain: ModelRowFilter = { ...filter, valueConditions: undefined };
    expect(service.applyRowFilters(rows, [plain]).map(r => r.ID)).toEqual(['1', '2', '3', '4']);
  });

  it('colonne du filtre absente du fichier : le filtre est ignoré, les autres filtres s\'appliquent', () => {
    const sansStatut = [
      { ID: '1', PAYS: 'SN' },
      { ID: '2', PAYS: 'CI' }
    ];
    const pays: ModelRowFilter = { id: 'f2', column: 'PAYS', selectedValues: ['SN'], enabled: true };
    expect(service.applyRowFilters(sansStatut, [filter, pays]).map(r => r.ID)).toEqual(['1']);
    expect(service.applyRowFilters(sansStatut, [filter]).map(r => r.ID)).toEqual(['1', '2']);
  });

  it('filtre ignoré signalé aussi par le traitement par lots, et jamais quand la colonne existe', async () => {
    const config = { rowFilters: [filter] } as any;
    const gros = Array.from({ length: 8001 }, (_, i) => ({ ID: String(i) }));
    const usage = createPreProcessingUsage();
    const result = await service.applyPreProcessingAsync(gros, config, {
      batchSize: 5000, yieldFn: async () => undefined, usage
    });
    expect(result.length).toBe(8001);
    expect(usage.ignoredFilters.has(filter)).toBe(true);

    const applique = createPreProcessingUsage();
    service.applyRowFilters(rows, [filter], applique);
    expect(applique.ignoredFilters.size).toBe(0);
    expect(service.describeIgnoredRowFilters(applique)).toBe('');
  });

  it('colonne présente avec un autre nom de casse : le filtre s\'applique toujours', () => {
    const minuscules = [
      { ID: '1', statut: 'sended', actionDone: '' },
      { ID: '2', statut: 'initiated', actionDone: '' }
    ];
    expect(service.applyRowFilters(minuscules, [filter]).map(r => r.ID)).toEqual(['1']);
  });
});

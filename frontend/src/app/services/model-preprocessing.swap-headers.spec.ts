import { ModelPreProcessingService, createPreProcessingUsage } from './model-preprocessing.service';
import { ModelFormatAction, ModelPreProcessingConfig } from './auto-processing.service';
import { I18nService } from './i18n/i18n.service';
import { swapKeysPreservingPositions } from '../utils/row-column.util';

/** Formatage automatique « Intervertir deux en-têtes » : les libellés changent de place, pas les données. */
describe('ModelPreProcessingService — intervertir deux en-têtes', () => {
  const service = new ModelPreProcessingService();

  beforeEach(() => {
    jest.spyOn(I18nService, 't').mockImplementation((key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.values(params).join('|')})` : key);
  });
  afterEach(() => jest.restoreAllMocks());

  const swap = (a: string, b: string, extra: Partial<ModelFormatAction> = {}): ModelFormatAction =>
    ({ id: 'format-1', type: 'swapHeaders', enabled: true, columns: [a, b], order: 1, ...extra } as ModelFormatAction);

  const rows = () => [
    { Date: '2026-12-01', 'Montant': '1500', Agence: 'AG1', 'Frais': '25' },
    { Date: '2026-12-02', 'Montant': '3000', Agence: 'AG2', 'Frais': '50' }
  ];

  it('échange les libellés à leur position, les données restent dans leurs colonnes', async () => {
    const out = await service.applyPreProcessingAsync(rows(), { formatActions: [swap('Montant', 'Frais')] } as ModelPreProcessingConfig, {});
    expect(Object.keys(out[0])).toEqual(['Date', 'Frais', 'Agence', 'Montant']);
    expect(Object.values(out[0])).toEqual(['2026-12-01', '1500', 'AG1', '25']);
    expect(out[1]['Frais']).toBe('3000');
    expect(out[1]['Montant']).toBe('50');
  });

  it('même résultat par le traitement synchrone', () => {
    const out = service.applyFormatActions(rows(), [swap('Montant', 'Frais')]);
    expect(Object.keys(out[1])).toEqual(['Date', 'Frais', 'Agence', 'Montant']);
    expect(out[1]['Frais']).toBe('3000');
  });

  it('les actions suivantes lisent le nouvel en-tête', async () => {
    const config = {
      formatActions: [
        swap('Montant', 'Frais'),
        { id: 'format-2', type: 'removeZeroDecimals', enabled: true, columns: ['Frais'], order: 2 } as ModelFormatAction,
        { id: 'format-3', type: 'keepLastDigits', enabled: true, columns: ['Frais'], order: 3, keepLastDigitsCount: 2 } as ModelFormatAction
      ]
    } as ModelPreProcessingConfig;
    const out = await service.applyPreProcessingAsync(rows(), config, {});
    // « Frais » porte désormais les montants (1500 → 2 derniers chiffres = 00).
    expect(out[0]['Frais']).toBe('00');
    expect(out[0]['Montant']).toBe('25');
  });

  it('ne fait rien si un des deux en-têtes est absent ou non choisi', async () => {
    for (const action of [swap('Montant', 'Inconnue'), swap('Montant', ''), swap('Montant', 'Montant')]) {
      const out = await service.applyPreProcessingAsync(rows(), { formatActions: [action] } as ModelPreProcessingConfig, {});
      expect(out[0]).toEqual(rows()[0]);
      expect(Object.keys(out[0])).toEqual(['Date', 'Montant', 'Agence', 'Frais']);
    }
  });

  it('les autres écritures d’un en-tête (copie au nom du modèle) suivent l’inversion', async () => {
    const input = [{ 'téléphone client': '065124699', Montant: '1500', 'Téléphone client': '065124699' }];
    const out = await service.applyPreProcessingAsync(
      input, { formatActions: [swap('Téléphone client', 'Montant')] } as ModelPreProcessingConfig, {});
    const row = out[0] as Record<string, string>;
    const telephones = Object.keys(row).filter(k => k.toLowerCase() === 'téléphone client').map(k => row[k]);
    expect(telephones.length).toBe(2);
    expect(telephones.every(v => v === '1500')).toBe(true);
    expect(row['Montant']).toBe('065124699');
  });

  it('le résumé après traitement mentionne l’inversion', async () => {
    const usage = createPreProcessingUsage();
    const config = { formatActions: [swap('Montant', 'Frais')] } as ModelPreProcessingConfig;
    await service.applyPreProcessingAsync(rows(), config, { usage } as any);
    const text = service.buildApplicationResult(2, 2, config, usage);
    expect(text).toContain('MSG.msg.intervertirEnTetes(Montant|Frais)');
  });

  it('utilitaire : ligne inchangée si une colonne manque', () => {
    const row = { A: '1', B: '2' };
    expect(swapKeysPreservingPositions(row, 'A', 'C')).toBe(row);
    expect(swapKeysPreservingPositions(row, 'A', 'B')).toEqual({ B: '1', A: '2' });
  });
});

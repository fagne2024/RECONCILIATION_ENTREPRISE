import { ModelPreProcessingService } from './model-preprocessing.service';
import { ModelPreProcessingConfig } from './auto-processing.service';

describe('ModelPreProcessingService — montants normalisés au traitement (tous modèles)', () => {
  const service = new ModelPreProcessingService();

  it('normalise Montant, Montant CI / CO / brut, Débit, Crédit et laisse les autres colonnes', () => {
    const out = service.normalizeAmountColumns([{
      'Montant': '1,500.00',
      'Montant CI': '4 000 000,00',
      'Montant CO': '139 474,44',
      'Montant brut': '1.0E7',
      'Débit': '-2,531,000',
      'Crédit': '',
      'Date': '12/05/2026',
      'Telephone': '07 12 34 56',
      'ID PARTENAIRE': 'CI261208.2352.79365209',
      'Devise montant': '1,500.00'
    }]);
    expect(out[0]).toEqual({
      'Montant': '1500',
      'Montant CI': '4000000',
      'Montant CO': '139474.44',
      'Montant brut': '10000000',
      'Débit': '-2531000',
      'Crédit': '',
      'Date': '12/05/2026',
      'Telephone': '07 12 34 56',
      'ID PARTENAIRE': 'CI261208.2352.79365209',
      'Devise montant': '1,500.00'
    });
  });

  it('normalise le montant avant la concaténation (clé CLECI = téléphone + montant), sync et async', async () => {
    const config = {
      columnConcatRules: [{
        id: 'c1', sourceColumns: ['Telephone', 'Montant CI'], targetColumn: 'CLECI', separator: '',
        enabled: true, removeSourceColumns: false
      }]
    } as ModelPreProcessingConfig;
    const rows = () => [{ Telephone: '76582133', 'Montant CI': '1,500.00' }];
    const attendu = { Telephone: '76582133', 'Montant CI': '1500', CLECI: '765821331500' };
    expect((await service.applyPreProcessingAsync(rows(), config))[0]).toEqual(attendu);
    expect(service.applyPreProcessing(rows(), config)[0]).toEqual(attendu);
  });
});

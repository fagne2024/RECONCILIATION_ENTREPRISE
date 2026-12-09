import { scoreFileHeadersAgainstModel, scoreHeaderRowMatch } from './model-header-detection.util';

describe('scoreFileHeadersAgainstModel (rattachement d\'un fichier à son modèle par les en-têtes)', () => {
  const OPPART_TEMPLATE = ['ID Opération', 'Type Opération', 'Montant', 'Solde avant', 'Solde aprés', 'Numéro Trans GU'];

  it('reconnaît un fichier OPPART quel que soit son nom, par ses en-têtes', () => {
    const headers = ['ID Opération', 'Type Opération', 'Montant', 'Solde avant', 'Solde aprés', 'Numéro Trans GU', 'Agent'];
    expect(scoreFileHeadersAgainstModel(headers, OPPART_TEMPLATE)).toBe(1);
  });

  it('refuse un fichier qui ne partage que quelques colonnes génériques', () => {
    const headers = ['Date', 'Montant', 'Référence', 'Statut'];
    expect(scoreFileHeadersAgainstModel(headers, OPPART_TEMPLATE)).toBe(0);
  });

  it('accepte les en-têtes équivalents configurés (Normalisation modèle)', () => {
    const headers = ['Operation ID', 'Type', 'Montant', 'Solde avant', 'Solde aprés', 'Numéro Trans GU'];
    const alternatives = new Map<string, string[]>([
      ['ID Opération', ['Operation ID']],
      ['Type Opération', ['Type']]
    ]);
    expect(scoreFileHeadersAgainstModel(headers, OPPART_TEMPLATE, alternatives)).toBe(1);
  });

  it('ne change pas le score de détection de la ligne d\'en-tête', () => {
    expect(scoreHeaderRowMatch(['Montant', 'Solde avant'], OPPART_TEMPLATE)).toBe(0);
    expect(scoreHeaderRowMatch(OPPART_TEMPLATE, OPPART_TEMPLATE)).toBe(650);
  });
});

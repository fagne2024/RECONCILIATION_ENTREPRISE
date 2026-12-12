import { normaliserEnteteReleve, trouverColonnesReleveManuel } from './releve-manuel-entetes.util';

describe('trouverColonnesReleveManuel', () => {
  it('retient BO_date et BO_montant, pas « BO_date de création » ni « BO_montant TTC »', () => {
    const rows = [[
      'BO_date de création', 'BO_montant TTC', 'BO_Service', 'BO_date', 'BO_montant'
    ]];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 4, service: 2, date: 3 });
  });

  it('préfère BO_montant à une colonne « Montant » placée avant', () => {
    const rows = [['Montant', 'BO_Service', 'BO _ Date', 'BO _ montant']];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 3, service: 1, date: 2 });
  });

  it('accepte « Montant » seul en l\'absence de BO_montant', () => {
    expect(trouverColonnesReleveManuel([['BO_date', 'montant', 'BO_service']]).montant).toBe(1);
  });

  it('ignore la casse, les espaces, tirets, points et accents', () => {
    expect(normaliserEnteteReleve(' BO _ Date ')).toBe('bodate');
    expect(normaliserEnteteReleve('bo-montant')).toBe('bomontant');
    expect(normaliserEnteteReleve('BO.DATE')).toBe('bodate');
    expect(normaliserEnteteReleve('BO_date de création')).toBe('bodatedecreation');
  });

  it('trouve l\'en-tête après un préambule', () => {
    const rows = [['Relevé du 10/12'], [], ['BO_Service', 'BO_date', 'BO_montant'], ['S1', '2026-12-10', 100]];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 2, montant: 2, service: 0, date: 1 });
  });

  it('renvoie -1 pour les colonnes absentes', () => {
    expect(trouverColonnesReleveManuel([['BO_date de création', 'Montant total']]))
      .toEqual({ ligneEntete: 0, montant: -1, service: -1, date: -1 });
  });
});

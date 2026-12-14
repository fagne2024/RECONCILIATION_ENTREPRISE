import { normaliserEnteteReleve, trouverColonnesReleveManuel } from './releve-manuel-entetes.util';

describe('trouverColonnesReleveManuel', () => {
  it('préfère l\'en-tête exact BO_date / BO_montant à « BO_date de création » / « BO_montant TTC »', () => {
    const rows = [[
      'BO_date de création', 'BO_montant TTC', 'BO_Service', 'BO_date', 'BO_montant'
    ]];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 4, service: 2, date: 3 });
  });

  it('retient « BO_date de création » et « BO_Montant » quand il n\'y a pas de BO_date exact', () => {
    const rows = [['Clé', 'BO_PAYS', 'BO_Agence', 'BO_service', 'BO_ID PARTENAIRE', 'BO_TELEPHONE',
      'BO_date de création', 'BO_ETAT', 'BO_TOKEN GU', 'BO_SMS', 'BO_Action faite', 'BO_Montant', 'BO_ENV', 'BO_CLE']];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 11, service: 3, date: 6 });
  });

  it('ignore les caractères invisibles (BOM, espace insécable, zéro-largeur)', () => {
    const rows = [['\ufeffBO_service', 'BO_\u200bMontant', 'BO\u00a0_date']];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 1, service: 0, date: 2 });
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

  it('accepte SERVICE / Date / Montant seuls (fichier sans colonnes BO_)', () => {
    const rows = [['ID PARTENAIRE', 'Telephone envoi', 'Montant', 'Date', 'Telephone recu', 'Statut transaction',
      'Token GU', 'SERVICE', 'PAYS', 'ENV', 'CLE C0', 'CLE CI']];
    expect(trouverColonnesReleveManuel(rows)).toEqual({ ligneEntete: 0, montant: 2, service: 7, date: 3 });
  });

  it('accepte Partenaire_service / Partenaire_date / Partenaire_montant, après BO_', () => {
    expect(trouverColonnesReleveManuel([['Partenaire_montant', 'Partenaire_Service', 'Partenaire_date de transaction']]))
      .toEqual({ ligneEntete: 0, montant: 0, service: 1, date: 2 });
    expect(trouverColonnesReleveManuel([['Service', 'Partenaire_service', 'BO_service', 'B0_montant', 'Date']]))
      .toEqual({ ligneEntete: 0, montant: 3, service: 2, date: 4 });
  });

  it('renvoie -1 pour les colonnes absentes', () => {
    expect(trouverColonnesReleveManuel([['Date de création', 'Montant total']]))
      .toEqual({ ligneEntete: 0, montant: -1, service: -1, date: -1 });
  });
});

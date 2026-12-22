import { libelleCodeAgence, lireCollageCodesAgences } from './code-agence-client.service';

describe('Codes agences — libellé et collage', () => {
  it('affiche « nom (code) » si un nom est configuré, sinon le code', () => {
    const noms = { RN245: 'XBET' };
    expect(libelleCodeAgence('RN245', noms)).toBe('XBET (RN245)');
    expect(libelleCodeAgence(' rn245 ', noms)).toBe('XBET (rn245)');
    expect(libelleCodeAgence('RN999', noms)).toBe('RN999');
    expect(libelleCodeAgence('', noms)).toBe('');
    expect(libelleCodeAgence(null, noms)).toBe('');
    expect(libelleCodeAgence('RN245', null)).toBe('RN245');
  });

  it('lit les lignes collées (tabulation, point-virgule, virgule) et ignore l’en-tête', () => {
    const r = lireCollageCodesAgences('Code agence\tNom client\nRN245\tXBET\n\nRN300;1XBET, Sénégal\nRN400,PREMIER BET\nSEUL\nRN500;');
    expect(r.lignes).toEqual([
      { codeAgence: 'RN245', nomClient: 'XBET' },
      { codeAgence: 'RN300', nomClient: '1XBET, Sénégal' },
      { codeAgence: 'RN400', nomClient: 'PREMIER BET' }
    ]);
    expect(r.invalides).toEqual([6, 7]);
  });
});

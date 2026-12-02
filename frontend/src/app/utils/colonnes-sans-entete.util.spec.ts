import {
  appliquerChoixColonnesSansEntete,
  ChoixColonneSansEntete,
  estColonneSansEntete,
  lettreColonne,
  nommerEntetesVides,
  trouverColonnesSansEntete
} from './colonnes-sans-entete.util';

describe('colonnes sans en-tête', () => {
  it('reconnaît les noms techniques des lecteurs', () => {
    ['', '_1', '__EMPTY', '__EMPTY_3', 'Colonne_6', 'Col7', 'Unnamed: 4'].forEach(c =>
      expect(estColonneSansEntete(c)).toBe(true));
    ['Montant', 'Colonne', 'Référence_1', 'Col 7'].forEach(c =>
      expect(estColonneSansEntete(c)).toBe(false));
  });

  it('donne un nom distinct à chaque en-tête vide', () => {
    expect(nommerEntetesVides(['Date', '', 'Montant', ' '])).toEqual(['Date', 'Colonne_2', 'Montant', 'Colonne_4']);
    expect(nommerEntetesVides(['Colonne_2', ''])).toEqual(['Colonne_2', 'Colonne_2 (2)']);
  });

  it('donne la lettre de colonne Excel', () => {
    expect(lettreColonne(0)).toBe('A');
    expect(lettreColonne(25)).toBe('Z');
    expect(lettreColonne(26)).toBe('AA');
  });

  const lignes = [
    { Date: '01/11', Montant: '100', Reference: 'R1', Colonne_4: '' },
    { Date: '02/11', Montant: '', Reference: 'R2', Colonne_4: '250' },
    { Date: '03/11', Montant: '300', Reference: 'R3', Colonne_4: '999' }
  ];

  it('ne retient que les colonnes sans en-tête renseignées', () => {
    const vides = [{ A: '1', Colonne_2: '' }];
    expect(trouverColonnesSansEntete(vides)).toEqual([]);
    expect(trouverColonnesSansEntete(lignes)).toEqual([
      { cle: 'Colonne_4', position: 3, lignesRenseignees: 2, exemples: ['250', '999'] }
    ]);
  });

  it('nomme la colonne à sa position', () => {
    const choix = new Map<string, ChoixColonneSansEntete>([['Colonne_4', { action: 'nommer', nom: 'Frais' }]]);
    const { lignes: r } = appliquerChoixColonnesSansEntete(lignes, choix);
    expect(Object.keys(r[0])).toEqual(['Date', 'Montant', 'Reference', 'Frais']);
    expect(r[1]['Frais']).toBe('250');
  });

  it('reporte les valeurs sur la colonne choisie quand elle est vide, sans écraser', () => {
    const choix = new Map<string, ChoixColonneSansEntete>([['Colonne_4', { action: 'fusionner', cible: 'Montant' }]]);
    const { lignes: r, conflits } = appliquerChoixColonnesSansEntete(lignes, choix);
    expect(r.map(l => l['Montant'])).toEqual(['100', '250', '300']);
    expect(r.every(l => !('Colonne_4' in l))).toBe(true);
    expect(conflits).toEqual([{ cle: 'Colonne_4', cible: 'Montant', lignes: 1 }]);
  });

  it('ignore ou garde la colonne', () => {
    const ignorer = appliquerChoixColonnesSansEntete(lignes, new Map([['Colonne_4', { action: 'ignorer' } as ChoixColonneSansEntete]]));
    expect(Object.keys(ignorer.lignes[0])).toEqual(['Date', 'Montant', 'Reference']);
    const garder = appliquerChoixColonnesSansEntete(lignes, new Map([['Colonne_4', { action: 'garder' } as ChoixColonneSansEntete]]));
    expect(garder.lignes).toBe(lignes);
  });
});

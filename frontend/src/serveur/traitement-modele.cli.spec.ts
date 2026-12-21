import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ecrireCsv, lireCsv, traiter } from './traitement-modele.cli';

/** Traitement serveur (extractions BigQuery) : même chaîne que l'écran Traitement. */
describe('traitement-modele.cli', () => {
  let dossier: string;

  beforeEach(() => {
    dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'traitement-modele-'));
  });

  afterEach(() => {
    fs.rmSync(dossier, { recursive: true, force: true });
  });

  it('lit le CSV « ; » de l\'extraction et réécrit sans guillemets ni séparateur dans les valeurs', () => {
    const rows = lireCsv('\uFEFFa;b\r\n1;x\r\n\r\n2;y\r\n');
    expect(rows).toEqual([{ a: '1', b: 'x' }, { a: '2', b: 'y' }]);
    expect(ecrireCsv([{ a: 'v;1', b: '"q"' }], ['a', 'b'])).toBe('a;b\nv 1;q\n');
  });

  it('applique le modèle : équivalences, colonnes du modèle, doublons retirés', async () => {
    const entree = path.join(dossier, 'TRXGU1_BQ_20261220.csv');
    fs.writeFileSync(entree, [
      'IDTransaction;numeroTransGU;Montant;Agence;CLE',
      'MP1;111;1000;AG1;x',
      'MP2;222;2000;AG2;y',
      'MP1;111;1000;AG1;x'
    ].join('\n') + '\n', 'utf8');
    const sortie = path.join(dossier, 'final.csv');
    const modele = {
      id: 268,
      modelId: 'mod_trxgu1',
      name: 'Modèle basé sur TRXGU1.csv',
      filePattern: '*TRXGU1*.csv',
      fileType: 'bo',
      templateFile: 'TRXGU1.csv',
      reconciliationKeys: { boKeys: ['Token GU'], partnerKeys: [] },
      preProcessingConfig: {}
    };
    const rapport = await traiter({
      csvEntree: entree,
      csvSortie: sortie,
      rapport: path.join(dossier, 'rapport.json'),
      modelId: 'mod_trxgu1',
      models: [modele],
      columnRules: [],
      equivalences: [
        { modelId: 'mod_trxgu1', columnName: 'ID Partenaire', equivalents: ['IDTransaction'] },
        { modelId: 'mod_trxgu1', columnName: 'Token GU', equivalents: ['numeroTransGU'] }
      ],
      colonnesFichierModele: ['ID Partenaire', 'Montant', 'Agence', 'Token GU'],
      env: null,
      pays: null
    });

    expect(rapport.ok).toBe(true);
    expect(rapport.lignesLues).toBe(3);
    expect(rapport.lignesFinales).toBe(2);
    expect(rapport.doublonsRetires).toBe(1);
    expect(rapport.colonnes).toEqual(expect.arrayContaining(['ID Partenaire', 'Montant', 'Agence', 'Token GU']));
    expect(rapport.colonnes).not.toContain('CLE');
    const final = lireCsv(fs.readFileSync(sortie, 'utf8'));
    expect(final.map(r => r['Token GU'])).toEqual(['111', '222']);
  });

  it('modèle inconnu : erreur explicite', async () => {
    await expect(traiter({
      csvEntree: path.join(dossier, 'x.csv'), csvSortie: '', rapport: '', modelId: 'absent',
      models: [], columnRules: [], equivalences: [], colonnesFichierModele: []
    })).rejects.toThrow('Modèle introuvable');
  });
});

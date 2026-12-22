import { of } from 'rxjs';
import { ConfigurationCodesAgencesComponent } from './configuration-codes-agences.component';
import { CodeAgenceClient } from '../../services/code-agence-client.service';

describe('ConfigurationCodesAgencesComponent — pagination et tri', () => {
  function creer(codes: CodeAgenceClient[]) {
    const service: any = {
      lister: jest.fn(() => of(codes)),
      creer: jest.fn(() => of({}))
    };
    const popup: any = { showError: jest.fn(), showSuccess: jest.fn(), showConfirm: jest.fn() };
    const translate: any = { instant: (k: string) => k };
    const c = new ConfigurationCodesAgencesComponent(service, popup, translate, { back: jest.fn() } as any,
      { markForCheck: jest.fn() } as any);
    c.codes = codes;
    return { c, service };
  }

  const liste = (n: number): CodeAgenceClient[] =>
    Array.from({ length: n }, (_, i) => ({ id: i + 1, codeAgence: `RN${i + 1}`, nomClient: `Client ${n - i}` }));

  it('découpe la liste en pages, tri numérique sur le code', () => {
    const { c } = creer(liste(30));
    c.taille = 10;
    expect(c.pageCount).toBe(3);
    expect(c.codesPage.map(x => x.codeAgence)).toEqual(['RN1', 'RN2', 'RN3', 'RN4', 'RN5', 'RN6', 'RN7', 'RN8', 'RN9', 'RN10']);
    c.changerPage(3);
    expect(c.codesPage.length).toBe(10);
    expect(c.codesPage[9].codeAgence).toBe('RN30');
  });

  it('la recherche revient en page 1 et filtre sur le code ou le nom', () => {
    const { c } = creer(liste(30));
    c.taille = 10;
    c.changerPage(3);
    c.recherche = 'client 3';
    c.onRecherche();
    expect(c.page).toBe(1);
    // Tri par code : « Client 30 » = RN1, « Client 3 » = RN28.
    expect(c.codesFiltres.map(x => x.nomClient)).toEqual(['Client 30', 'Client 3']);
  });

  it('trie par nom, puis en ordre décroissant au second clic', () => {
    const { c } = creer(liste(3));
    c.trier('nom');
    expect(c.codesPage.map(x => x.nomClient)).toEqual(['Client 1', 'Client 2', 'Client 3']);
    c.trier('nom');
    expect(c.codesPage.map(x => x.nomClient)).toEqual(['Client 3', 'Client 2', 'Client 1']);
    expect(c.ariaTri('nom')).toBe('descending');
    expect(c.ariaTri('code')).toBeNull();
  });

  it('après un ajout, affiche la page du nouveau code et le met en évidence', async () => {
    const codes = liste(30);
    const { c, service } = creer(codes);
    c.taille = 10;
    service.lister.mockReturnValue(of([...codes, { id: 99, codeAgence: 'RN25B', nomClient: 'XBET' }]));
    c.nouveau = { codeAgence: 'RN25B', nomClient: 'XBET' };
    await c.ajouter();
    expect(c.page).toBe(3);
    expect(c.codesPage.some(x => c.estDernier(x) && x.codeAgence === 'RN25B')).toBe(true);
  });

  it('compte les clients distincts', () => {
    const { c } = creer([
      { codeAgence: 'RN1', nomClient: 'XBET' },
      { codeAgence: 'RN2', nomClient: 'xbet ' },
      { codeAgence: 'RN3', nomClient: '1XBET' }
    ]);
    expect(c.nombreClients).toBe(2);
  });
});

import { cleDateBanque, trierParDateDesc } from './banque-tri-date.util';

describe('Banque — tri du plus récent au plus ancien', () => {
  it('lit AAAA-MM-JJ, JJ/MM/AAAA, ISO avec heure et Date', () => {
    expect(cleDateBanque('2026-12-17')).toBe(cleDateBanque('17/12/2026'));
    expect(cleDateBanque('2026-12-17T10:30:00')!).toBeGreaterThan(cleDateBanque('2026-12-17')!);
    expect(cleDateBanque(new Date(2026, 11, 17))).toBe(cleDateBanque('2026-12-17'));
    expect(cleDateBanque('')).toBeNull();
    expect(cleDateBanque('n/a')).toBeNull();
  });

  it('date décroissante, puis identifiant décroissant, sans date en fin', () => {
    const rows = [
      { id: 1, d: '2026-12-01' },
      { id: 2, d: '' },
      { id: 3, d: '17/12/2026' },
      { id: 4, d: '2026-12-01' },
      { id: 5, d: new Date(2026, 11, 10) }
    ];
    trierParDateDesc(rows, r => r.d);
    expect(rows.map(r => r.id)).toEqual([3, 5, 4, 1, 2]);
  });

  it('ne compare pas les dates comme du texte (JJ/MM/AAAA de mois différents)', () => {
    const rows = [{ id: 1, d: '31/01/2026' }, { id: 2, d: '01/12/2026' }];
    trierParDateDesc(rows, r => r.d);
    expect(rows.map(r => r.id)).toEqual([2, 1]);
  });

  it('identifiant neutre : l’ordre d’origine est conservé à date égale', () => {
    const keys = ['b', 'a', 'c'];
    const dates: Record<string, string> = { a: '2026-12-02', b: '2026-12-01', c: '2026-12-01' };
    trierParDateDesc(keys, k => dates[k], () => 0);
    expect(keys).toEqual(['a', 'b', 'c']);
  });
});

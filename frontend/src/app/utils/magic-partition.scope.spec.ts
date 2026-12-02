import {
  describeMagicScope,
  filterMatchesByMagicScope,
  filterRecordsByMagicScope,
  magicScopeSignature,
  MagicScopeEntry
} from './magic-partition.util';

/** Cloisonnement des pages Correspondances / Écarts sur les services cochés dans Résultats. */
describe('magic-partition — services cochés', () => {
  const row = (service: string, partnerFile: string, id: string) =>
    ({ _magicService: service, _magicPartnerFile: partnerFile, id });

  const rows = [
    row('CASHINAIRTEL', 'RTLGA.csv', '1'),
    row('CASHOUTAIRTEL', 'RTLGA.csv', '2'),
    row('CASHINMOOV', 'MOOVGA.csv', '3'),
    // Même nom de service dans un autre fichier partenaire : ne doit pas fuir.
    row('CASHINAIRTEL', 'AUTRE.csv', '4')
  ];

  it('scope vide : aucune restriction', () => {
    expect(filterRecordsByMagicScope(rows, []).length).toBe(4);
  });

  it('garde les lignes des services cochés, couple service + fichier partenaire', () => {
    const scope: MagicScopeEntry[] = [
      { service: 'CASHINAIRTEL', partnerFile: 'RTLGA.csv' },
      { service: 'CASHINMOOV', partnerFile: 'MOOVGA.csv' }
    ];
    expect(filterRecordsByMagicScope(rows, scope).map(r => r.id)).toEqual(['1', '3']);
  });

  it('écarte les lignes sans tag dans un jeu magique', () => {
    const scope = [{ service: 'CASHINMOOV', partnerFile: 'MOOVGA.csv' }];
    const mixed = [...rows, { Service: 'CASHINMOOV', id: '5' } as any];
    expect(filterRecordsByMagicScope(mixed, scope).map(r => r.id)).toEqual(['3']);
  });

  it('cloisonne les correspondances sur la ligne BO', () => {
    const matches = rows.map(r => ({ boData: r, partnerData: { id: 'p' + r.id } }));
    const scope = [{ service: 'CASHOUTAIRTEL', partnerFile: 'RTLGA.csv' }];
    expect(filterMatchesByMagicScope(matches, scope).map(m => m.boData.id)).toEqual(['2']);
  });

  it('libellé et signature', () => {
    const scope = [
      { service: 'B', partnerFile: 'f2' },
      { service: 'A', partnerFile: 'f1' }
    ];
    expect(describeMagicScope(scope)).toBe('B, A');
    expect(magicScopeSignature(scope)).toBe(magicScopeSignature([...scope].reverse()));
  });
});

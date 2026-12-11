import {
  estDecalageDeductible,
  releveCorrespondanceDecalage,
  releveMisesAJourCorrespondances,
  releveEcartsBoJm1,
  releveEcartsBoJp1,
  releveEcartsJm1,
  releveEcartsJp1,
  releveSommeEcarts,
  releveTotaux,
  releveVeille,
  releveYmd
} from './releve-totaux.util';

describe('releve-totaux.util', () => {
  const scope = { date: '2026-11-23', service: 'CM_PAIEMENTMARCHAND_OM_TP', country: 'Cameroun', env: 'BET' };

  it('déduit seulement les décalages non liés de la même plateforme', () => {
    const p = { env: 'PARTENAIRE', typeDecalage: 'JP1_PARTENAIRE', token: null, statut: 'EN_COURS' };
    expect(estDecalageDeductible(p, 'PARTENAIRE')).toBe(true);
    expect(estDecalageDeductible({ ...p, typeDecalage: 'JM1_PARTENAIRE' }, 'PARTENAIRE')).toBe(true);
    // Écart lié (correspondance faite) : déjà résolu.
    expect(estDecalageDeductible({ ...p, token: 'LINK-1-2-3', statut: 'OK' }, 'PARTENAIRE')).toBe(false);
    expect(estDecalageDeductible({ ...p, statut: 'OK' }, 'PARTENAIRE')).toBe(false);
    // Décalage Partenaire saisi sur la plateforme BO : ne touche pas la ligne Partenaire.
    expect(estDecalageDeductible({ ...p, env: 'BO', typeDecalage: 'JM1_PARTENAIRE' }, 'PARTENAIRE')).toBe(false);
    // Écart simple (sans type) : pas de déduction.
    expect(estDecalageDeductible({ ...p, typeDecalage: null }, 'PARTENAIRE')).toBe(false);
    // Contrepartie croisée : sur la plateforme Partenaire, le décalage est typé « J+1 BO » / « J-1 BO ».
    expect(estDecalageDeductible({ ...p, typeDecalage: 'JP1_BO' }, 'PARTENAIRE')).toBe(true);
    expect(estDecalageDeductible({ ...p, typeDecalage: 'JM1_BO' }, 'PARTENAIRE')).toBe(true);
    expect(estDecalageDeductible({ ...p, typeDecalage: 'JP1_BO', token: 'LINK-1-2' }, 'PARTENAIRE')).toBe(false);
    const b = { env: 'BO', typeDecalage: 'JM1_BO', token: '', statut: 'EN_COURS' };
    expect(estDecalageDeductible(b, 'BO')).toBe(true);
    expect(estDecalageDeductible({ ...b, typeDecalage: 'JM1_PARTENAIRE' }, 'BO')).toBe(true);
    expect(estDecalageDeductible({ ...b, env: 'PARTENAIRE' }, 'BO')).toBe(false);
  });

  it('normalise les dates et calcule la veille', () => {
    expect(releveYmd('2026-11-23T00:00:00')).toBe('2026-11-23');
    expect(releveYmd('23/11/2026')).toBe('2026-11-23');
    expect(releveVeille('2026-12-01')).toBe('2026-11-30');
  });

  it('retient en J+1 / J-1 les écarts Partenaire du périmètre (pays code ou libellé, env_code vide = TOTAL)', () => {
    const ecarts = [
      { dateTransaction: '2026-11-23T00:00:00', service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'CM', env: 'PARTENAIRE', envCode: 'BET', nombreTransactions: 4, montantTotal: 1000 },
      { dateTransaction: '2026-11-22T00:00:00', service: 'cm_paiementmarchand_om_tp', pays: '', env: 'PARTENAIRE', envCode: 'BET', nombreTransactions: 2, montantTotal: 300 },
      // exclus : plateforme BO, autre ENV, autre pays, autre date
      { dateTransaction: '2026-11-23T00:00:00', service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'CM', env: 'BO', envCode: 'BET', nombreTransactions: 7, montantTotal: 18900 },
      { dateTransaction: '2026-11-23T00:00:00', service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'CM', env: 'PARTENAIRE', envCode: '', nombreTransactions: 9, montantTotal: 9 },
      { dateTransaction: '2026-11-23T00:00:00', service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'GA', env: 'PARTENAIRE', envCode: 'BET', nombreTransactions: 9, montantTotal: 9 },
      { dateTransaction: '2026-11-21T00:00:00', service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'CM', env: 'PARTENAIRE', envCode: 'BET', nombreTransactions: 9, montantTotal: 9 }
    ];
    expect(releveSommeEcarts(releveEcartsJp1(ecarts, scope))).toEqual({ nombre: 4, volume: 1000 });
    expect(releveSommeEcarts(releveEcartsJm1(ecarts, scope))).toEqual({ nombre: 2, volume: 300 });
  });

  it('range les lignes typées (datées du jour du rapport) dans la bonne colonne, sans double compte', () => {
    const base = { service: 'CM_PAIEMENTMARCHAND_OM_TP', pays: 'CM', envCode: 'BET' };
    const ecarts = [
      { ...base, dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JM1_PARTENAIRE', nombreTransactions: 1, montantTotal: 10 },
      { ...base, dateTransaction: '2026-11-23', env: 'PARTENAIRE', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 2, montantTotal: 20 },
      { ...base, dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JM1_BO', nombreTransactions: 3, montantTotal: 30 },
      { ...base, dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JP1_BO', nombreTransactions: 4, montantTotal: 40 },
      // typée datée de la veille : ne compte pas pour le 23 (ni en J-1 « par la date »)
      { ...base, dateTransaction: '2026-11-22', env: 'PARTENAIRE', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 50, montantTotal: 500 },
      // écart BO simple (non typé) : jamais en décalage
      { ...base, dateTransaction: '2026-11-23', env: 'BO', nombreTransactions: 7, montantTotal: 18900 }
    ];
    expect(releveSommeEcarts(releveEcartsJm1(ecarts, scope))).toEqual({ nombre: 1, volume: 10 });
    expect(releveSommeEcarts(releveEcartsJp1(ecarts, scope))).toEqual({ nombre: 2, volume: 20 });
    expect(releveSommeEcarts(releveEcartsBoJm1(ecarts, scope))).toEqual({ nombre: 3, volume: 30 });
    expect(releveSommeEcarts(releveEcartsBoJp1(ecarts, scope))).toEqual({ nombre: 4, volume: 40 });
    // ENV null = tous les ENV (vue agrégée)
    expect(releveSommeEcarts(releveEcartsBoJp1(ecarts, { ...scope, env: null }))).toEqual({ nombre: 4, volume: 40 });
  });

  it('calcule les Totaux finaux du relevé', () => {
    const t = releveTotaux(
      { nombre: 46559, volume: 111889312.6 },
      { manualNombre: 3, manualVolume: 100, annuleNombre: 1, annuleVolume: 50, rembourseNombre: 2, rembourseVolume: 20 },
      { nombre: 4, volume: 1000 },
      { nombre: 2, volume: 300 },
      { nombre: 5, volume: 70 },
      { nombre: 1, volume: 9 }
    );
    // BO = Rapport + traité − annulé
    expect(t.bo.nombre).toBe(46561);
    expect(t.bo.volume).toBeCloseTo(111889362.6, 2);
    // Partenaire = BO + J+1 BO + J-1 BO − J+1 Partenaire − J-1 Partenaire + remboursé
    expect(t.partenaire.nombre).toBe(46561 + 4 + 2 - 5 - 1 + 2);
    expect(t.partenaire.volume).toBeCloseTo(111889362.6 + 1000 + 300 - 70 - 9 + 20, 2);
  });

  it('cas GA_PAIEMENTMARCHAND_AIRTEL du 09/12 : + J±1 BO, − J±1 Partenaire', () => {
    const scope = { date: '2026-12-09', service: 'GA_PAIEMENTMARCHAND_AIRTEL', country: 'GA', env: 'BET' };
    const base = { service: 'GA_PAIEMENTMARCHAND_AIRTEL', pays: 'GA', envCode: 'BET' };
    const ecarts = [
      { ...base, dateTransaction: '2026-12-09', env: 'BO', typeDecalage: 'JM1_PARTENAIRE', nombreTransactions: 2, montantTotal: 6000 },
      { ...base, dateTransaction: '2026-12-09', env: 'PARTENAIRE', typeDecalage: 'JP1_BO', nombreTransactions: 1, montantTotal: 3000 }
    ];
    const t = releveTotaux(
      { nombre: 136974, volume: 414149617 },
      null,
      releveSommeEcarts(releveEcartsBoJp1(ecarts, scope)),
      releveSommeEcarts(releveEcartsBoJm1(ecarts, scope)),
      releveSommeEcarts(releveEcartsJp1(ecarts, scope)),
      releveSommeEcarts(releveEcartsJm1(ecarts, scope))
    );
    expect(t.bo).toEqual({ nombre: 136974, volume: 414149617 });
    // 136 974 + 1 (J+1 BO) − 2 (J-1 Partenaire)
    expect(t.partenaire).toEqual({ nombre: 136973, volume: 414146617 });
  });
});

describe('releveCorrespondanceDecalage', () => {
  const base = { service: 'SVC', pays: 'CM', envCode: 'BET' };
  const scope = { date: '2026-11-23', service: 'SVC', country: 'CM', env: 'BET' };

  it('Partenaire J « J+1 BO » <-> BO J+1 « J-1 Partenaire » ; BO J « J+1 Partenaire » <-> Partenaire J+1 « J-1 BO »', () => {
    const ecarts = [
      { ...base, dateTransaction: '2026-11-23', env: 'PARTENAIRE', typeDecalage: 'JP1_BO', nombreTransactions: 3, montantTotal: 300 },
      { ...base, dateTransaction: '2026-11-24', env: 'BO', typeDecalage: 'JM1_PARTENAIRE', nombreTransactions: 3, montantTotal: 300 },
      { ...base, dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 2, montantTotal: 50 },
      { ...base, dateTransaction: '2026-11-24', env: 'PARTENAIRE', typeDecalage: 'JM1_BO', nombreTransactions: 2, montantTotal: 40 }
    ];
    expect(releveCorrespondanceDecalage(ecarts, scope, 'JP1_BO')?.statut).toBe('parfaite');
    expect(releveCorrespondanceDecalage(ecarts, { ...scope, date: '2026-11-24' }, 'JM1_PARTENAIRE')?.statut).toBe('parfaite');
    const bo = releveCorrespondanceDecalage(ecarts, scope, 'JP1_PARTENAIRE');
    expect(bo?.statut).toBe('ecart');
    expect(bo?.typeContrepartie).toBe('JM1_BO');
    expect(bo?.dateContrepartie).toBe('2026-11-24');
    expect(bo?.contrepartie).toEqual({ nombre: 2, volume: 40 });
    expect(releveCorrespondanceDecalage(ecarts, { ...scope, date: '2026-11-24' }, 'JM1_BO')?.typeContrepartie).toBe('JP1_PARTENAIRE');
  });

  it('absente sans contrepartie, null sans écart des deux côtés', () => {
    const ecarts = [
      { ...base, dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JM1_BO', nombreTransactions: 1, montantTotal: 10 },
      // Ancienne règle J+1 BO <-> J-1 BO : ce n'est plus une contrepartie.
      { ...base, dateTransaction: '2026-11-22', env: 'BO', typeDecalage: 'JP1_BO', nombreTransactions: 1, montantTotal: 10 }
    ];
    expect(releveCorrespondanceDecalage(ecarts, scope, 'JM1_BO')?.statut).toBe('absente');
    expect(releveCorrespondanceDecalage(ecarts, scope, 'JP1_PARTENAIRE')).toBeNull();
  });
});

describe('releveMisesAJourCorrespondances', () => {
  it("passe à OK les lignes typées des deux côtés d'une correspondance parfaite encore en cours", () => {
    const base = { service: 'SVC', pays: 'CM', envCode: 'BET' };
    const scope = { date: '2026-11-23', service: 'SVC', country: 'CM', env: 'BET' };
    const ecarts = [
      { ...base, id: 1, statut: 'EN_COURS', dateTransaction: '2026-11-23', env: 'PARTENAIRE', typeDecalage: 'JP1_BO', nombreTransactions: 3, montantTotal: 300 },
      { ...base, id: 2, statut: 'OK', dateTransaction: '2026-11-24', env: 'BO', typeDecalage: 'JM1_PARTENAIRE', nombreTransactions: 3, montantTotal: 300 },
      { ...base, id: 3, statut: 'EN_COURS', dateTransaction: '2026-11-23', env: 'BO', typeDecalage: 'JP1_PARTENAIRE', nombreTransactions: 1, montantTotal: 5 },
      { ...base, id: 4, statut: 'EN_COURS', dateTransaction: '2026-11-24', env: 'PARTENAIRE', typeDecalage: 'JM1_BO', nombreTransactions: 1, montantTotal: 6 }
    ];
    const c = [
      releveCorrespondanceDecalage(ecarts, scope, 'JP1_BO'),
      releveCorrespondanceDecalage(ecarts, { ...scope, date: '2026-11-24' }, 'JM1_PARTENAIRE'),
      releveCorrespondanceDecalage(ecarts, scope, 'JP1_PARTENAIRE')
    ];
    // ligne 2 déjà OK mais sans token : reçoit aussi le token commun
    expect(releveMisesAJourCorrespondances(c, 1000)).toEqual([
      { id: 1, statut: 'OK', token: 'LINK-1000-1-2' },
      { id: 2, statut: 'OK', token: 'LINK-1000-1-2' }
    ]);
    // token existant réutilisé ; lignes déjà à jour non renvoyées
    const avecToken = ecarts.map(e => (e.id === 2 ? { ...e, token: 'TK-42' } : e.id === 1 ? { ...e, statut: 'OK', token: 'TK-42' } : e));
    expect(releveMisesAJourCorrespondances([releveCorrespondanceDecalage(avecToken, scope, 'JP1_BO')])).toEqual([]);
  });
});

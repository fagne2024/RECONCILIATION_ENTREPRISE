import { ReconciliationResponse } from '../models/reconciliation-response.model';
import {
  COLONNE_DETAIL_ECART,
  COLONNE_ECART_MONTANT,
  appliquerDecisionEcartsMontant,
  contientEcartsMontant,
  extraireEcartsMontant
} from './ecarts-montant.util';
import { normalizeRecordDateFieldsInPlace } from './date-format.util';

/** Ligne BO d'écart telle que le backend la produit. */
function ecart(id: string, cle: string, montantBo: string, partenaire: Record<string, string>, montantP: string,
               extra: Record<string, string> = {}): Record<string, string> {
  return {
    ID: cle,
    Montant: montantBo,
    ...extra,
    [COLONNE_DETAIL_ECART]: `Montant BO ${montantBo} ≠ partenaire ${montantP}`,
    [COLONNE_ECART_MONTANT]: JSON.stringify({ id, cle, montantBo, montantPartenaire: montantP, partenaire: [partenaire] })
  };
}

function reponse(partial: Partial<ReconciliationResponse>): ReconciliationResponse {
  return {
    matches: [], boOnly: [], partnerOnly: [], mismatches: [],
    totalBoRecords: 0, totalPartnerRecords: 0, totalMatches: 0, totalMismatches: 0, totalBoOnly: 0, totalPartnerOnly: 0,
    ...partial
  };
}

describe('écarts de montant à décider', () => {
  const pA = { REF: 'A', Montant: '100.1', Date: '2026-12-01 10:00:00' };
  const pB = { REF: 'B', Montant: '250' };
  const eA = ecart('a1', 'A', '100', pA, '100.1');
  const eB = ecart('b1', 'B', '200', pB, '250');
  const ordinaire = { ID: 'C', [COLONNE_DETAIL_ECART]: 'Statut BO OK ≠ partenaire KO' };

  it('liste les écarts du plus petit au plus grand', () => {
    const items = extraireEcartsMontant([eB, ordinaire, eA]);
    expect(items.map(i => i.id)).toEqual(['a1', 'b1']);
    expect(items[0]).toEqual(expect.objectContaining({ cle: 'A', montantBo: 100, montantPartenaire: 100.1, difference: 0.1 }));
    expect(contientEcartsMontant([ordinaire])).toBe(false);
  });

  it('ajoute les écarts acceptés aux correspondances et garde les autres', () => {
    const r = reponse({
      mismatches: [eA, eB, ordinaire],
      partnerOnly: [{ ...pB }, { REF: 'Z' }, { ...pA }],
      totalMismatches: 3, totalPartnerOnly: 3
    });
    const { response, bilan } = appliquerDecisionEcartsMontant(r, new Set(['a1']));

    expect(bilan).toEqual({ acceptes: 1, gardes: 1, introuvables: 0 });
    expect(response.totalMatches).toBe(1);
    expect(response.matches[0].key).toBe('A');
    expect(response.matches[0].boData).toEqual({ ID: 'A', Montant: '100' });
    expect(response.matches[0].partnerData).toEqual(pA);
    expect(response.mismatches).toHaveLength(2);
    expect(response.mismatches.every(m => !(COLONNE_ECART_MONTANT in m))).toBe(true);
    expect(response.mismatches[0][COLONNE_DETAIL_ECART]).toContain('200');
    expect(response.partnerOnly).toEqual([pB, { REF: 'Z' }]);
    expect(response.totalMismatches).toBe(2);
    expect(response.totalPartnerOnly).toBe(2);
    // La réponse d'origine n'est pas modifiée
    expect(r.mismatches).toHaveLength(3);
  });

  it('retrouve la ligne partenaire même étiquetée (magique) et aux dates déjà normalisées', () => {
    const affichee: Record<string, string> = { ...pA, _magicService: 'WAVE', _magicPartnerFile: 'WAVE.csv' };
    normalizeRecordDateFieldsInPlace(affichee);
    const r = reponse({
      mismatches: [ecart('a1', 'A', '100', pA, '100.1', { _magicService: 'WAVE' })],
      partnerOnly: [affichee]
    });
    const { response, bilan } = appliquerDecisionEcartsMontant(r, new Set(['a1']));
    expect(bilan.acceptes).toBe(1);
    expect(response.partnerOnly).toEqual([]);
    expect(response.matches[0].boData['_magicService']).toBe('WAVE');
    expect(response.matches[0].partnerData).toBe(affichee);
    expect(extraireEcartsMontant(r.mismatches)[0].service).toBe('WAVE');
  });

  it('laisse en écart un écart accepté dont la ligne partenaire a déjà été rapprochée', () => {
    const r = reponse({ mismatches: [eA], partnerOnly: [] });
    const { response, bilan } = appliquerDecisionEcartsMontant(r, new Set(['a1']));
    expect(bilan).toEqual({ acceptes: 0, gardes: 0, introuvables: 1 });
    expect(response.matches).toHaveLength(0);
    expect(response.mismatches[0]).not.toHaveProperty(COLONNE_ECART_MONTANT);
  });

  it('tout garder en écart retire seulement la colonne technique', () => {
    const r = reponse({ mismatches: [eA], partnerOnly: [{ ...pA }], totalMismatches: 1, totalPartnerOnly: 1 });
    const { response, bilan } = appliquerDecisionEcartsMontant(r, new Set());
    expect(bilan.gardes).toBe(1);
    expect(response.mismatches).toEqual([{ ID: 'A', Montant: '100', [COLONNE_DETAIL_ECART]: 'Montant BO 100 ≠ partenaire 100.1' }]);
    expect(response.partnerOnly).toHaveLength(1);
    expect(response.totalMismatches).toBe(1);
  });
});

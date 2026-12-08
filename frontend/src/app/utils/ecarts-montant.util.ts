/**
 * Écarts de montant « à décider » (clé trouvée des deux côtés, montant différent, ex. BO 100 /
 * partenaire 100,1). Le backend pose sur la ligne BO de l'écart la colonne technique
 * {@link COLONNE_ECART_MONTANT} (JSON : id, clé, montants, lignes partenaire du groupe) ; après la
 * réconciliation, l'utilisateur garde chaque écart ou l'ajoute aux correspondances.
 * Même règle que le backend (EcartMontant.appliquerDecision) : la colonne technique est retirée de
 * toutes les lignes une fois la décision appliquée.
 */
import { Match, ReconciliationResponse } from '../models/reconciliation-response.model';
import { normalizeRecordDateFields } from './date-format.util';

export const COLONNE_ECART_MONTANT = '__ECART_MONTANT__';
export const COLONNE_DETAIL_ECART = 'Détail écart';

/** Écart de montant présenté dans le pop-up de décision. */
export interface EcartMontantItem {
  id: string;
  cle: string;
  montantBo: number | null;
  montantPartenaire: number | null;
  /** Différence absolue entre les deux montants (null si l'un d'eux n'est pas lisible). */
  difference: number | null;
  /** Service de la réconciliation magique, s'il y en a un. */
  service?: string;
}

export interface BilanDecisionEcarts {
  acceptes: number;
  gardes: number;
  /** Écarts acceptés dont la ligne partenaire n'était plus disponible : restés en écart. */
  introuvables: number;
}

interface InfoEcart {
  id?: string;
  cle?: string;
  montantBo?: string;
  montantPartenaire?: string;
  partenaire?: Record<string, string>[];
}

function lireInfo(row: Record<string, unknown> | null | undefined): InfoEcart | null {
  const brut = row?.[COLONNE_ECART_MONTANT];
  if (typeof brut !== 'string' || !brut.trim()) {
    return null;
  }
  try {
    const info = JSON.parse(brut) as InfoEcart;
    return info && info.id ? info : null;
  } catch {
    return null;
  }
}

function nombre(valeur: unknown): number | null {
  if (valeur === null || valeur === undefined || valeur === '') {
    return null;
  }
  const n = Number(String(valeur).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Vrai si au moins une ligne porte un écart de montant à décider. */
export function contientEcartsMontant(rows: readonly Record<string, unknown>[] | null | undefined): boolean {
  return (rows || []).some(r => !!lireInfo(r));
}

/** Écarts de montant à décider, triés du plus petit au plus grand écart. */
export function extraireEcartsMontant(rows: readonly Record<string, unknown>[] | null | undefined): EcartMontantItem[] {
  const items: EcartMontantItem[] = [];
  for (const row of rows || []) {
    const info = lireInfo(row);
    if (!info) {
      continue;
    }
    const montantBo = nombre(info.montantBo);
    const montantPartenaire = nombre(info.montantPartenaire);
    const service = (row as Record<string, unknown>)['_magicService'];
    items.push({
      id: String(info.id),
      cle: info.cle ?? '',
      montantBo,
      montantPartenaire,
      difference: montantBo !== null && montantPartenaire !== null
        ? Math.round(Math.abs(montantBo - montantPartenaire) * 1e6) / 1e6
        : null,
      service: typeof service === 'string' && service ? service : undefined
    });
  }
  return items.sort((a, b) => (a.difference ?? Infinity) - (b.difference ?? Infinity));
}

/** Ligne sans la colonne technique. */
export function sansColonneEcart<T extends Record<string, unknown>>(row: T): T {
  if (!row || !(COLONNE_ECART_MONTANT in row)) {
    return row;
  }
  const { [COLONNE_ECART_MONTANT]: _ignored, ...reste } = row as Record<string, unknown>;
  return reste as T;
}

/**
 * Forme comparable d'une ligne partenaire : dates normalisées comme à l'affichage (les lignes
 * de l'écran ont pu l'être sur place), étiquettes de la réconciliation magique ignorées.
 */
function formeComparable(row: Record<string, unknown>): string {
  const normalisee = normalizeRecordDateFields({ ...row });
  const cles = Object.keys(normalisee)
    .filter(k => !k.startsWith('_magic') && k !== COLONNE_ECART_MONTANT)
    .sort();
  return JSON.stringify(cles.map(k => [k, normalisee[k] === null || normalisee[k] === undefined ? '' : String(normalisee[k])]));
}

function combiner(groupe: Record<string, string>[]): Record<string, string> {
  const combine: Record<string, string> = {};
  groupe.forEach((ligne, i) => {
    for (const [k, v] of Object.entries(ligne)) {
      combine[`${k}_PARTNER_${i + 1}`] = v;
    }
  });
  return combine;
}

/**
 * Applique la décision à une réponse complète (lignes chargées) : les écarts acceptés passent en
 * correspondances et leurs lignes partenaire quittent « uniquement partenaire » ; la colonne
 * technique est retirée partout. Retourne une nouvelle réponse (l'originale n'est pas modifiée).
 */
export function appliquerDecisionEcartsMontant(
  response: ReconciliationResponse,
  acceptes: ReadonlySet<string>
): { response: ReconciliationResponse; bilan: BilanDecisionEcarts } {
  const bilan: BilanDecisionEcarts = { acceptes: 0, gardes: 0, introuvables: 0 };
  const mismatches = response.mismatches || [];
  if (!contientEcartsMontant(mismatches)) {
    return { response, bilan };
  }
  const partnerOnly = response.partnerOnly || [];
  const index = new Map<string, number[]>();
  let indexConstruit = false;
  const construireIndex = () => {
    partnerOnly.forEach((row, i) => {
      const forme = formeComparable(row);
      const positions = index.get(forme);
      if (positions) {
        positions.push(i);
      } else {
        index.set(forme, [i]);
      }
    });
    indexConstruit = true;
  };
  const retirees = new Set<number>();
  const ecartsRestants: Record<string, string>[] = [];
  const nouvelles: Match[] = [];

  for (const row of mismatches) {
    const info = lireInfo(row);
    if (!info) {
      ecartsRestants.push(row);
      continue;
    }
    const sansColonne = sansColonneEcart(row);
    if (!acceptes.has(String(info.id))) {
      ecartsRestants.push(sansColonne);
      bilan.gardes++;
      continue;
    }
    if (!indexConstruit) {
      construireIndex();
    }
    const groupe = info.partenaire || [];
    const positions: number[] = [];
    let complet = groupe.length > 0;
    for (const ligne of groupe) {
      const libres = index.get(formeComparable(ligne));
      const pos = libres?.shift();
      if (pos === undefined) {
        complet = false;
        break;
      }
      positions.push(pos);
    }
    if (!complet) {
      // Annule les réservations de ce groupe : la ligne partenaire a été rapprochée ailleurs.
      positions.forEach((pos, i) => index.get(formeComparable(groupe[i]))?.unshift(pos));
      ecartsRestants.push(sansColonne);
      bilan.introuvables++;
      continue;
    }
    positions.forEach(pos => retirees.add(pos));
    const lignes = positions.map(pos => partnerOnly[pos]);
    const { [COLONNE_DETAIL_ECART]: _detail, ...boData } = sansColonne;
    const match: Match = {
      key: info.cle ?? '',
      boData: boData as Record<string, string>,
      partnerData: lignes.length === 1 ? lignes[0] : combiner(lignes),
      differences: []
    };
    if (lignes.length > 1) {
      match.partnerDataList = lignes;
    }
    nouvelles.push(match);
    bilan.acceptes++;
  }

  const partenairesRestants = retirees.size
    ? partnerOnly.filter((_, i) => !retirees.has(i))
    : partnerOnly;
  const total = (valeur: number | undefined, longueur: number) => valeur ?? longueur;
  return {
    bilan,
    response: {
      ...response,
      matches: [...(response.matches || []), ...nouvelles],
      mismatches: ecartsRestants,
      partnerOnly: partenairesRestants,
      totalMatches: total(response.totalMatches, response.matches?.length ?? 0) + bilan.acceptes,
      totalMismatches: Math.max(0, total(response.totalMismatches, mismatches.length) - bilan.acceptes),
      totalPartnerOnly: Math.max(0, total(response.totalPartnerOnly, partnerOnly.length) - retirees.size)
    }
  };
}

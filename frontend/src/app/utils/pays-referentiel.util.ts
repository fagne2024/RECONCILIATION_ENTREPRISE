/**
 * Référentiel des pays de l'entreprise (Configuration › Pays), tenu en mémoire pour les fonctions
 * pures (country-codes.util, timezone-shift.util) qui ne peuvent pas injecter de service.
 *
 * Rempli par PaysService.chargerReferentiel() après la connexion et à chaque modification du
 * référentiel. Les listes codées en dur restent la base : le référentiel les complète (pays ajoutés)
 * et en corrige les libellés ou fuseaux.
 */
export interface PaysReferentielEntree {
  code: string;
  nom: string;
  /** Décalage GMT (heure normale), facultatif. */
  utcOffset?: number | null;
}

let entrees: ReadonlyArray<PaysReferentielEntree> = [];
let version = 0;

/** Remplace le référentiel en mémoire (codes en majuscules, GNL et lignes vides écartés). */
export function definirPaysReferentiel(liste: ReadonlyArray<Partial<PaysReferentielEntree>> | null | undefined): void {
  const vus = new Set<string>();
  const out: PaysReferentielEntree[] = [];
  for (const p of liste || []) {
    const code = String(p?.code ?? '').trim().toUpperCase();
    const nom = String(p?.nom ?? '').trim();
    if (!code || !nom || code === 'GNL' || vus.has(code)) {
      continue;
    }
    vus.add(code);
    const brut = p?.utcOffset;
    const offset = brut === null || brut === undefined || String(brut).trim() === '' ? null : Number(brut);
    out.push({ code, nom, utcOffset: offset !== null && isFinite(offset) ? offset : null });
  }
  entrees = out;
  version++;
}

/** Pays du référentiel (hors GNL), dans l'ordre reçu. */
export function paysReferentiel(): ReadonlyArray<PaysReferentielEntree> {
  return entrees;
}

/** Change à chaque mise à jour du référentiel (invalide les listes dérivées mises en cache). */
export function versionPaysReferentiel(): number {
  return version;
}

/** Entrée du référentiel pour un code (insensible à la casse). */
export function paysReferentielParCode(code: string | null | undefined): PaysReferentielEntree | undefined {
  const c = (code || '').trim().toUpperCase();
  return c ? entrees.find(p => p.code === c) : undefined;
}

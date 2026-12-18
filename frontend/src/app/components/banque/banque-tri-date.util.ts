/**
 * Page Banque : tri des tableaux du plus récent au plus ancien (opérations, relevé bancaire,
 * suivi, réconciliation bancaire).
 *
 * Une même date garde l'ordre d'import le plus récent en premier (identifiant décroissant).
 * Une ligne sans date lisible va en fin de liste.
 */

/**
 * Clé numérique comparable d'une date : AAAA-MM-JJ[ HH:mm[:ss]] et JJ/MM/AAAA[ HH:mm[:ss]] sont
 * lues telles qu'écrites (pas de décalage de fuseau) ; un objet Date ou un horodatage est lu en
 * heure locale, comme l'affiche le tableau. Date illisible : null.
 */
export function cleDateBanque(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : cleDepuisParties(
      value.getFullYear(), value.getMonth() + 1, value.getDate(),
      value.getHours(), value.getMinutes(), value.getSeconds());
  }
  if (typeof value === 'number') {
    return isFinite(value) ? cleDateBanque(new Date(value)) : null;
  }
  const s = String(value).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return cleDepuisParties(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return cleDepuisParties(+m[3], +m[2], +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return null;
}

function cleDepuisParties(a: number, mo: number, j: number, h: number, mi: number, s: number): number | null {
  if (mo < 1 || mo > 12 || j < 1 || j > 31) return null;
  return ((((a * 100 + mo) * 100 + j) * 100 + h) * 100 + mi) * 100 + s;
}

/**
 * Trie `rows` sur place, date la plus récente en premier ; à date égale, identifiant décroissant
 * (dernière ligne importée en premier). Renvoie le même tableau.
 */
export function trierParDateDesc<T>(
  rows: T[],
  dateOf: (row: T) => unknown,
  idOf: (row: T) => number | null | undefined = row => (row as { id?: number } | null)?.id
): T[] {
  if (!rows || rows.length < 2) return rows;
  const cles = new Map<T, { d: number; id: number }>();
  for (const row of rows) {
    cles.set(row, { d: cleDateBanque(dateOf(row)) ?? -Infinity, id: Number(idOf(row) ?? 0) || 0 });
  }
  rows.sort((a, b) => {
    const ka = cles.get(a)!;
    const kb = cles.get(b)!;
    if (ka.d !== kb.d) return kb.d > ka.d ? 1 : -1;
    return kb.id - ka.id;
  });
  return rows;
}

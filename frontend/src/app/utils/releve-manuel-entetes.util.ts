/**
 * Repérage des colonnes des fichiers chargés dans le relevé de service
 * (Trx traité, Trx annulé, Trx remboursé).
 *
 * Seuls comptent les en-têtes exacts BO_date, BO_montant et BO_service (casse, espaces,
 * « _ », « - », « . » et accents ignorés : « BO _ Date », « bo-date », « BO_DATE »…).
 * Un en-tête qui ne fait que commencer pareil (« BO_date de création », « BO_montant TTC »)
 * n'est jamais retenu. « Montant » seul n'est accepté qu'en l'absence de BO_montant.
 */

export interface ColonnesReleveManuel {
  /** Index (0-based) de la ligne d'en-tête dans le fichier. */
  ligneEntete: number;
  montant: number;
  service: number;
  date: number;
}

/** Nombre de lignes examinées pour trouver l'en-tête (préambule éventuel). */
const LIGNES_RECHERCHE_ENTETE = 20;

export function normaliserEnteteReleve(valeur: unknown): string {
  return String(valeur ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[\s_\-.]+/g, '');
}

function indexEntete(entetes: string[], cle: string): number {
  return entetes.indexOf(cle);
}

/**
 * Cherche la ligne d'en-tête (la première qui contient BO_date ou BO_montant) et les
 * colonnes BO_date / BO_montant / BO_service. Index à -1 si une colonne est absente.
 */
export function trouverColonnesReleveManuel(rows: unknown[][]): ColonnesReleveManuel {
  const max = Math.min(rows.length, LIGNES_RECHERCHE_ENTETE);
  let ligneEntete = 0;
  for (let i = 0; i < max; i++) {
    const entetes = (Array.isArray(rows[i]) ? rows[i] : []).map(normaliserEnteteReleve);
    if (entetes.includes('bodate') || entetes.includes('bomontant')) {
      ligneEntete = i;
      break;
    }
  }
  const entetes = (Array.isArray(rows[ligneEntete]) ? rows[ligneEntete] : []).map(normaliserEnteteReleve);
  const boMontant = indexEntete(entetes, 'bomontant');
  return {
    ligneEntete,
    montant: boMontant !== -1 ? boMontant : indexEntete(entetes, 'montant'),
    service: indexEntete(entetes, 'boservice'),
    date: indexEntete(entetes, 'bodate')
  };
}

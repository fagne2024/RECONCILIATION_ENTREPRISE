/**
 * Repérage des colonnes des fichiers chargés dans le relevé de service
 * (Trx traité, Trx annulé, Trx remboursé).
 *
 * Pour chaque colonne (date, montant, service), on cherche dans l'ordre :
 *   1. BO_date / BO_montant / BO_service (aussi « B0_ ») ;
 *   2. Partenaire_date / Partenaire_montant / Partenaire_service (aussi « Partner_ ») ;
 *   3. la colonne simple « Date » / « Montant » / « Service » (en-tête exact seulement).
 * Pour les noms préfixés, un en-tête qui commence par le nom est retenu (« BO_date de
 * création » vaut BO_date, « BO_Montant TTC » vaut BO_montant) ; l'en-tête exact est
 * prioritaire s'il existe. Casse, espaces, « _ », « - », « . », accents et caractères
 * invisibles sont ignorés.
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
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u200b-\u200f\u2060\ufeff\u0000]/g, '')
    .toLowerCase()
    .replace(/[\s_\-.]+/g, '');
}

/** Index de l'en-tête exact, sinon du premier en-tête qui commence par la clé ; -1 sinon. */
function indexEntete(entetes: string[], cle: string): number {
  const exact = entetes.indexOf(cle);
  return exact !== -1 ? exact : entetes.findIndex(e => e.startsWith(cle));
}

/** Préfixes acceptés, par ordre de priorité : fichier BO, puis fichier partenaire. */
const PREFIXES = ['bo', 'b0', 'partenaire', 'partner'];

/**
 * Index de la colonne `nom` (date, montant, service) : BO_nom, puis Partenaire_nom,
 * puis « nom » seul (exact) ; -1 si aucune.
 */
function indexColonne(entetes: string[], nom: string): number {
  for (const prefixe of PREFIXES) {
    const i = indexEntete(entetes, prefixe + nom);
    if (i !== -1) return i;
  }
  return entetes.indexOf(nom);
}

function estLigneEntete(entetes: string[]): boolean {
  return indexColonne(entetes, 'date') !== -1 || indexColonne(entetes, 'montant') !== -1;
}

/**
 * Cherche la ligne d'en-tête (la première qui contient une colonne date ou montant) et les
 * colonnes date / montant / service. Index à -1 si une colonne est absente.
 */
export function trouverColonnesReleveManuel(rows: unknown[][]): ColonnesReleveManuel {
  const max = Math.min(rows.length, LIGNES_RECHERCHE_ENTETE);
  let ligneEntete = 0;
  for (let i = 0; i < max; i++) {
    if (estLigneEntete((Array.isArray(rows[i]) ? rows[i] : []).map(normaliserEnteteReleve))) {
      ligneEntete = i;
      break;
    }
  }
  const entetes = (Array.isArray(rows[ligneEntete]) ? rows[ligneEntete] : []).map(normaliserEnteteReleve);
  return {
    ligneEntete,
    montant: indexColonne(entetes, 'montant'),
    service: indexColonne(entetes, 'service'),
    date: indexColonne(entetes, 'date')
  };
}

/** En-têtes lus (ligne d'en-tête retenue), pour les messages d'erreur. */
export function entetesLusReleve(rows: unknown[][], ligneEntete: number): string {
  const ligne = Array.isArray(rows[ligneEntete]) ? rows[ligneEntete] : [];
  const texte = ligne.map(v => String(v ?? '').trim()).filter(v => v !== '').join(' | ');
  return texte.length > 400 ? texte.slice(0, 400) + '…' : texte;
}

/**
 * Décode un fichier texte (CSV) : UTF-16 si BOM ou octets nuls (« Texte Unicode » d'Excel),
 * UTF-8 sinon, et Windows-1252 si l'UTF-8 n'est pas valide.
 */
export function decoderTexteReleve(buffer: ArrayBuffer): string {
  const o = new Uint8Array(buffer);
  if (o.length >= 2 && o[0] === 0xff && o[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(o.subarray(2));
  }
  if (o.length >= 2 && o[0] === 0xfe && o[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(o.subarray(2));
  }
  // UTF-16 sans BOM : un octet sur deux est nul dans l'en-tête ASCII.
  const debut = o.subarray(0, Math.min(o.length, 200));
  let nulsPairs = 0;
  let nulsImpairs = 0;
  for (let i = 0; i < debut.length; i++) {
    if (debut[i] === 0) { if (i % 2 === 0) { nulsPairs++; } else { nulsImpairs++; } }
  }
  if (debut.length >= 8 && nulsImpairs > debut.length / 4) {
    return new TextDecoder('utf-16le').decode(o);
  }
  if (debut.length >= 8 && nulsPairs > debut.length / 4) {
    return new TextDecoder('utf-16be').decode(o);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(o).replace(/^\ufeff/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(o);
  }
}

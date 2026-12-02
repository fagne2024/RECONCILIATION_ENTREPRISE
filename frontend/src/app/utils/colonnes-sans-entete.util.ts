/**
 * Colonnes sans en-tête dans un fichier chargé (partenaire, BO) : la cellule d'en-tête est vide
 * mais la colonne contient des données. À la lecture, ces colonnes reçoivent un nom technique
 * (« Colonne_6 », « __EMPTY_2 », « _1 », « Col7 »…) ou la clé vide « ». L'utilisateur choisit
 * ensuite, pour chacune, de lui donner un en-tête ou de reporter ses valeurs sur les lignes
 * d'une autre colonne du fichier.
 */

/** Préfixe du nom technique donné à une colonne dont l'en-tête est vide (convention existante). */
export const PREFIXE_COLONNE_SANS_ENTETE = 'Colonne_';

const NOMS_TECHNIQUES = [
  /^$/,
  /^_\d+$/,                      // PapaParse : 2e, 3e… en-tête vide (« _1 », « _2 »)
  /^__EMPTY(_\d+)?$/i,           // SheetJS sheet_to_json
  /^Colonne_\d+$/,               // lecteurs de l'application
  /^Col\d+$/,                    // lecteur CSV rapide (normalizeHeader)
  /^Unnamed:?\s*\d+$/i           // exports pandas
];

/** Vrai si la clé est un nom technique de colonne sans en-tête. */
export function estColonneSansEntete(cle: string): boolean {
  const c = (cle ?? '').trim();
  return NOMS_TECHNIQUES.some(re => re.test(c));
}

/**
 * Donne un nom technique distinct (« Colonne_<n° de colonne> ») aux en-têtes vides d'une ligne
 * d'en-tête Excel : sans cela, toutes les colonnes sans en-tête partagent la clé « » et
 * s'écrasent l'une l'autre à la construction des lignes. Les en-têtes renseignés sont inchangés.
 */
export function nommerEntetesVides(entetes: string[]): string[] {
  const pris = new Set(entetes.map(e => (e ?? '').trim()).filter(Boolean));
  return entetes.map((entete, index) => {
    if ((entete ?? '').trim()) return entete;
    let nom = `${PREFIXE_COLONNE_SANS_ENTETE}${index + 1}`;
    let suffixe = 2;
    while (pris.has(nom)) {
      nom = `${PREFIXE_COLONNE_SANS_ENTETE}${index + 1} (${suffixe++})`;
    }
    pris.add(nom);
    return nom;
  });
}

/** Lettre de colonne Excel (0 → A, 25 → Z, 26 → AA). */
export function lettreColonne(index: number): string {
  let n = index + 1;
  let lettres = '';
  while (n > 0) {
    const reste = (n - 1) % 26;
    lettres = String.fromCharCode(65 + reste) + lettres;
    n = Math.floor((n - 1) / 26);
  }
  return lettres;
}

export interface ColonneSansEntete {
  /** Clé de la colonne dans les lignes lues. */
  cle: string;
  /** Position de la colonne dans le fichier (0 = 1re colonne). */
  position: number;
  /** Nombre de lignes où la colonne est renseignée. */
  lignesRenseignees: number;
  /** Jusqu'à 3 valeurs distinctes, pour aider au choix. */
  exemples: string[];
}

function estRenseigne(valeur: unknown): boolean {
  return valeur !== undefined && valeur !== null && String(valeur).trim() !== '';
}

/** Ordre des colonnes tel que lu dans le fichier (union des clés, dans l'ordre d'apparition). */
export function colonnesDuFichier(lignes: Record<string, unknown>[]): string[] {
  const vues = new Set<string>();
  for (const ligne of lignes) {
    for (const cle of Object.keys(ligne)) vues.add(cle);
  }
  return [...vues];
}

/** Colonnes sans en-tête qui contiennent au moins une valeur. */
export function trouverColonnesSansEntete(lignes: Record<string, unknown>[]): ColonneSansEntete[] {
  if (!lignes?.length) return [];
  const colonnes = colonnesDuFichier(lignes);
  const resultat: ColonneSansEntete[] = [];
  colonnes.forEach((cle, position) => {
    if (!estColonneSansEntete(cle)) return;
    let lignesRenseignees = 0;
    const exemples: string[] = [];
    for (const ligne of lignes) {
      const valeur = ligne[cle];
      if (!estRenseigne(valeur)) continue;
      lignesRenseignees++;
      const texte = String(valeur).trim();
      if (exemples.length < 3 && !exemples.includes(texte)) exemples.push(texte);
    }
    if (lignesRenseignees > 0) {
      resultat.push({ cle, position, lignesRenseignees, exemples });
    }
  });
  return resultat;
}

/** Décision de l'utilisateur pour une colonne sans en-tête. */
export type ChoixColonneSansEntete =
  | { action: 'nommer'; nom: string }
  | { action: 'fusionner'; cible: string }
  | { action: 'ignorer' }
  | { action: 'garder' };

export interface ResultatColonnesSansEntete<T> {
  lignes: T[];
  /** Fusions : lignes où la colonne cible était déjà renseignée (valeur de la cible conservée). */
  conflits: { cle: string; cible: string; lignes: number }[];
}

/**
 * Applique les choix :
 * - « nommer » : la colonne prend le nom saisi, à sa position ;
 * - « fusionner » : sur chaque ligne, la valeur est reportée dans la colonne cible quand celle-ci
 *   est vide (si la cible est déjà renseignée, elle est gardée et la ligne est comptée en conflit),
 *   puis la colonne sans en-tête est retirée ;
 * - « ignorer » : la colonne est retirée ;
 * - « garder » (ou absence de choix) : rien ne change.
 */
export function appliquerChoixColonnesSansEntete<T extends Record<string, any>>(
  lignes: T[],
  choix: Map<string, ChoixColonneSansEntete>
): ResultatColonnesSansEntete<T> {
  const conflits = new Map<string, { cle: string; cible: string; lignes: number }>();
  if (!lignes?.length || !choix.size) return { lignes, conflits: [] };

  const renommages = new Map<string, string>();
  const fusions = new Map<string, string>();
  const retirees = new Set<string>();
  choix.forEach((c, cle) => {
    if (c.action === 'nommer' && c.nom.trim() && c.nom.trim() !== cle) {
      renommages.set(cle, c.nom.trim());
    } else if (c.action === 'fusionner' && c.cible && c.cible !== cle) {
      fusions.set(cle, c.cible);
      retirees.add(cle);
    } else if (c.action === 'ignorer') {
      retirees.add(cle);
    }
  });
  if (!renommages.size && !retirees.size) return { lignes, conflits: [] };

  // Une fusion vers une colonne elle-même renommée vise son nouveau nom.
  const nomFinal = (cle: string) => renommages.get(cle) ?? cle;

  const resultat = lignes.map(ligne => {
    const sortie: Record<string, any> = {};
    for (const cle of Object.keys(ligne)) {
      if (retirees.has(cle)) continue;
      sortie[nomFinal(cle)] = ligne[cle];
    }
    fusions.forEach((cible, cle) => {
      const valeur = ligne[cle];
      if (!estRenseigne(valeur)) return;
      const cibleFinale = nomFinal(cible);
      if (estRenseigne(sortie[cibleFinale])) {
        const id = `${cle}→${cibleFinale}`;
        const conflit = conflits.get(id) ?? { cle, cible: cibleFinale, lignes: 0 };
        conflit.lignes++;
        conflits.set(id, conflit);
        return;
      }
      sortie[cibleFinale] = valeur;
    });
    return sortie as T;
  });
  return { lignes: resultat, conflits: [...conflits.values()] };
}

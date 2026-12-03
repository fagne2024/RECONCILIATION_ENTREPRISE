/**
 * Date compacte sur 8 chiffres vers aaaa-mm-jj : aaaammjj si l'année est plausible en tête,
 * sinon jjmmaaaa (format des fichiers partenaires, ex. 30112026). Null si aucun des deux n'est valide.
 */
export function ecartDateCompacte(chiffres: string): string | null {
  const valide = (a: string, mo: string, j: string): string | null => {
    const an = Number(a), mois = Number(mo), jour = Number(j);
    if (an < 1900 || an > 2100 || mois < 1 || mois > 12 || jour < 1) return null;
    if (jour > new Date(Date.UTC(an, mois, 0)).getUTCDate()) return null;
    return `${a}-${mo}-${j}`;
  };
  return valide(chiffres.slice(0, 4), chiffres.slice(4, 6), chiffres.slice(6, 8))
    ?? valide(chiffres.slice(4, 8), chiffres.slice(2, 4), chiffres.slice(0, 2));
}

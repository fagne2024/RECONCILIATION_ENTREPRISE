import { countryIsoCode } from './country-codes.util';

/**
 * Devise locale de chaque pays (code ISO 3166). Les pays de la zone UEMOA (XOF) et CEMAC (XAF,
 * parité fixe avec le XOF) valent 1 pour 1 ; les autres sont convertis avec le taux paramétré.
 */
const DEVISE_PAR_PAYS: Record<string, string> = {
  SN: 'XOF', CI: 'XOF', BF: 'XOF', ML: 'XOF', BJ: 'XOF', NE: 'XOF', TG: 'XOF', GW: 'XOF',
  CM: 'XAF', GA: 'XAF', TD: 'XAF', CF: 'XAF', CG: 'XAF', GQ: 'XAF',
  GN: 'GNF', KE: 'KES', MZ: 'MZN', NG: 'NGN', CD: 'CDF', ST: 'STN', AO: 'AOA', SL: 'SLE',
  LR: 'LRD', GH: 'GHS', MR: 'MRU', GM: 'GMD', CV: 'CVE'
};

/** Devises à parité fixe avec le XOF (1 pour 1). */
const DEVISES_PARITE_XOF = new Set(['XOF', 'XAF']);

/** Devise d'un pays (code, alias ou nom) ; null si le pays est inconnu. */
export function deviseDuPays(pays: string | null | undefined): string | null {
  const iso = countryIsoCode(pays);
  return iso ? DEVISE_PAR_PAYS[iso] ?? null : null;
}

/**
 * Montant converti en XOF : `taux[devise]` = valeur en XOF d'une unité de la devise
 * (1 GNF = 0,065 XOF → `{ GNF: 0.065 }`). Pays inconnu, XOF / XAF ou devise sans taux :
 * montant inchangé.
 */
export function montantEnXof(
  montant: number,
  pays: string | null | undefined,
  taux: Readonly<Record<string, number>> | null | undefined
): number {
  if (!montant) {
    return montant;
  }
  const devise = deviseDuPays(pays);
  if (!devise || DEVISES_PARITE_XOF.has(devise)) {
    return montant;
  }
  const t = taux?.[devise];
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? montant * t : montant;
}

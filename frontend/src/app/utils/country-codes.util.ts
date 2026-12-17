import { paysReferentiel, paysReferentielParCode } from './pays-referentiel.util';

/** Noms pays alignés sur la table `pays` (init-pays.sql). Complétés par le référentiel (Configuration › Pays). */
const COUNTRY_CODE_TO_NAME: Record<string, string> = {
  CM: 'Cameroun',
  CI: "Côte d'Ivoire",
  SN: 'Sénégal',
  BF: 'Burkina Faso',
  ML: 'Mali',
  BJ: 'Bénin',
  NE: 'Niger',
  TD: 'Tchad',
  TG: 'Togo',
  GA: 'Gabon',
  GN: 'Guinée',
  KE: 'Kenya',
  MZ: 'Mozambique',
  NG: 'Nigeria',
  CF: 'Centrafrique',
  CG: 'Congo',
  CD: 'RD Congo',
  GQ: 'Guinée équatoriale',
  ST: 'São Tomé-et-Príncipe',
  AO: 'Angola',
  GW: 'Guinée-Bissau',
  SL: 'Sierra Leone',
  LR: 'Liberia',
  GH: 'Ghana',
  MR: 'Mauritanie',
  GM: 'Gambie',
  CV: 'Cap-Vert'
};

/** Variantes métier → code ISO (ex. CITCH = CI). */
const COUNTRY_ALIAS_TO_ISO: Record<string, string> = {
  CITCH: 'CI'
};

function resolveIsoCode(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (COUNTRY_CODE_TO_NAME[upper]) {
    return upper;
  }
  if (COUNTRY_ALIAS_TO_ISO[upper]) {
    return COUNTRY_ALIAS_TO_ISO[upper];
  }
  if (upper.startsWith('CITCH')) {
    return 'CI';
  }
  return upper;
}

/** Nom d'un code : liste intégrée, sinon référentiel de l'entreprise (pays ajouté en configuration). */
function nameForIso(iso: string): string | null {
  return COUNTRY_CODE_TO_NAME[iso] ?? paysReferentielParCode(iso)?.nom ?? null;
}

export function countryNameFromCode(code: string | null | undefined): string | null {
  if (!code) {
    return null;
  }
  const iso = resolveIsoCode(code);
  return nameForIso(iso);
}

/** Code ISO d'un pays saisi en code, alias (CITCH) ou nom complet ; null si inconnu. */
export function countryIsoCode(value: string | null | undefined): string | null {
  const trimmed = (value || '').trim();
  if (!trimmed) {
    return null;
  }
  const iso = resolveIsoCode(trimmed);
  if (nameForIso(iso)) {
    return iso;
  }
  const key = countryNameKey(trimmed);
  const found = Object.entries(COUNTRY_CODE_TO_NAME).find(([, name]) => countryNameKey(name) === key);
  if (found) {
    return found[0];
  }
  return paysReferentiel().find(p => countryNameKey(p.nom) === key)?.code ?? null;
}

/** Nom de pays comparable : minuscules, sans accents ni ponctuation (« SENEGAL » = « Sénégal »). */
export function countryNameKey(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Tous les codes pays connus du référentiel. */
export function knownCountryCodes(): string[] {
  const codes = Object.keys(COUNTRY_CODE_TO_NAME);
  for (const p of paysReferentiel()) {
    if (!codes.includes(p.code)) codes.push(p.code);
  }
  return codes;
}

/** Libellé pays affiché : code ISO / alias → nom complet, sinon valeur telle quelle. */
export function countryDisplayLabel(country: string | null | undefined): string {
  if (!country) {
    return '';
  }
  const trimmed = country.trim();
  if (!trimmed) {
    return '';
  }
  return countryNameFromCode(trimmed) || trimmed;
}

export function countryNamesFromCodes(codes: string[] | null | undefined): string[] {
  if (!codes?.length) {
    return [];
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const code of codes) {
    const name = countryNameFromCode(code);
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** Options de filtre pays : libellés complets uniques (GA → Gabon, CITCH → Côte d'Ivoire). */
export function normalizeCountryFilterOptions(countries: (string | null | undefined)[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of countries || []) {
    const label = countryDisplayLabel(raw);
    if (!label) {
      continue;
    }
    const key = countryMatchKey(label);
    if (!key) {
      continue;
    }
    if (!byKey.has(key)) {
      byKey.set(key, label);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.localeCompare(b, 'fr'));
}

/** Filtre pays : true si aucune sélection ou si la ligne correspond à un pays choisi. */
export function matchesCountryFilter(
  rowCountry: string | null | undefined,
  selectedCountries: string[] | null | undefined
): boolean {
  if (!selectedCountries?.length) {
    return true;
  }
  return selectedCountries.some(selected => countriesMatch(rowCountry, selected));
}

/** Compare deux libellés pays (code ISO, nom complet, alias ou variante). */
export function countriesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = countryMatchKey(a);
  const kb = countryMatchKey(b);
  if (!ka || !kb) {
    return !ka && !kb;
  }
  return ka === kb;
}

function countryMatchKey(value: string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (upper === 'CITCH' || upper.startsWith('CITCH')) {
    return COUNTRY_CODE_TO_NAME['CI'].toLowerCase();
  }
  const fromCode = countryNameFromCode(trimmed);
  if (fromCode) {
    return fromCode.toLowerCase();
  }
  for (const [code, name] of Object.entries(COUNTRY_CODE_TO_NAME)) {
    if (code === upper || name.toLowerCase() === trimmed.toLowerCase()) {
      return name.toLowerCase();
    }
  }
  const duReferentiel = paysReferentiel().find(p => p.nom.toLowerCase() === trimmed.toLowerCase());
  if (duReferentiel) {
    return duReferentiel.nom.toLowerCase();
  }
  return trimmed.toLowerCase();
}

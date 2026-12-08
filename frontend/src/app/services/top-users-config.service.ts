import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { catchError, map, tap } from 'rxjs/operators';

/** Niveaux de traitement (alignés sur `resolveTraitementKind`). */
export type TopUserLevel = 'support' | 'group' | 'cdo' | 'termine';

/** Une catégorie (colonne) configurable du bloc « Top des utilisateurs ». */
export interface TopUsersCategoryConfig {
  /** Identifiant stable (slug) unique dans la configuration. */
  id: string;
  /** Titre personnalisé (null/vide = traduction par défaut pour les catégories standard). */
  title: string | null;
  /** Libellé d'action affiché sous chaque nom (null/vide = traduction par défaut). */
  actionLabel: string | null;
  /** Événements d'audit pris en compte (majuscules sans accent) ; vide = tous. */
  events: string[];
  /** Niveaux de traitement pris en compte ; vide = tous. */
  levels: TopUserLevel[];
  /** Afficher (true) ou masquer (false) la catégorie. */
  enabled: boolean;
}

/** Réglages du bloc « Top des utilisateurs » (Étape 8 — Configuration > Top utilisateurs). */
export interface TopUsersConfig {
  /** Afficher la section en tête de « État des réconciliations ». */
  enabled: boolean;
  /** Nombre d'utilisateurs affichés par catégorie (1 à 10). */
  topN: number;
  /** Afficher la variation (delta) par rapport à la période précédente. */
  showDelta: boolean;
  /** Liste ordonnée des catégories. */
  categories: TopUsersCategoryConfig[];
  /** Classement « par points » (services, volume, délai de traitement). */
  points: TopUsersPointsConfig;
}

/**
 * Classement « par points » : chaque critère rapporte au plus son nombre de points, au prorata.
 *  - services (lignes en banque) : part de l'utilisateur dans le total ;
 *  - volume : part de l'utilisateur dans le volume total ;
 *  - délai : fini à `heureDebut` ou avant = tous les points, à `heureFin` ou après = 0,
 *    entre les deux au prorata du temps restant (moyenne sur ses services / lignes).
 */
export interface TopUsersPointsConfig {
  servicesPoints: number;
  volumePoints: number;
  delaiPoints: number;
  /** Début de la plage de traitement (HH:mm). */
  heureDebut: string;
  /** Fin de la plage de traitement (HH:mm), postérieure au début. */
  heureFin: string;
  /**
   * Conversion des volumes en XOF, par devise : valeur en XOF d'une unité (1 GNF = 0,065 XOF →
   * `{ GNF: 0.065 }`). XOF / XAF valent toujours 1 ; une devise sans taux n'est pas convertie.
   */
  tauxXof: Record<string, number>;
}

/** Taux de départ (à corriger par l'administrateur). */
export const DEFAULT_TAUX_XOF: Record<string, number> = { GNF: 0.065 };

/** Taux vers le XOF nettoyés (mêmes règles que le backend). Absent → taux par défaut. */
export function normalizeTauxXof(value: unknown): Record<string, number> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return { ...DEFAULT_TAUX_XOF };
  }
  const propre: Record<string, number> = {};
  for (const [cle, brut] of Object.entries(value as Record<string, unknown>)) {
    const devise = String(cle || '').trim().toUpperCase();
    const taux = Number(brut);
    if (!/^[A-Z]{3}$/.test(devise) || devise === 'XOF' || devise === 'XAF'
      || brut === null || brut === '' || !Number.isFinite(taux) || taux <= 0 || taux > 1_000_000) {
      continue;
    }
    propre[devise] = taux;
  }
  return propre;
}

export const MAX_TOP_USERS_POINTS = 1000;

export const DEFAULT_TOP_USERS_POINTS: TopUsersPointsConfig = {
  servicesPoints: 10,
  volumePoints: 20,
  delaiPoints: 10,
  heureDebut: '07:00',
  heureFin: '15:00',
  tauxXof: { ...DEFAULT_TAUX_XOF }
};

/** Heure « HH:mm » valide, sinon null. */
function normalizeHeure(value: unknown): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) {
    return null;
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** Points d'un critère : entier de 0 à MAX_TOP_USERS_POINTS ; invalide → valeur par défaut. */
function normalizePoints(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(MAX_TOP_USERS_POINTS, Math.max(0, Math.round(n)));
}

/** Normalise la configuration des points (mêmes règles que le backend). */
export function normalizeTopUsersPoints(value: Partial<TopUsersPointsConfig> | null | undefined): TopUsersPointsConfig {
  const raw = value || {};
  const d = DEFAULT_TOP_USERS_POINTS;
  let heureDebut = normalizeHeure(raw.heureDebut) ?? d.heureDebut;
  let heureFin = normalizeHeure(raw.heureFin) ?? d.heureFin;
  if (heureFin <= heureDebut) {
    heureDebut = d.heureDebut;
    heureFin = d.heureFin;
  }
  return {
    servicesPoints: normalizePoints(raw.servicesPoints, d.servicesPoints),
    volumePoints: normalizePoints(raw.volumePoints, d.volumePoints),
    delaiPoints: normalizePoints(raw.delaiPoints, d.delaiPoints),
    heureDebut,
    heureFin,
    tauxXof: normalizeTauxXof((raw as Partial<TopUsersPointsConfig>).tauxXof)
  };
}

export const MIN_TOP_USERS = 1;
export const MAX_TOP_USERS = 10;
export const MAX_TOP_USERS_LABEL = 120;
export const MAX_TOP_USERS_CATEGORIES = 12;

/** Événements d'audit proposés dans l'éditeur (tokens normalisés, sans accent). */
export const KNOWN_AUDIT_EVENTS: string[] = [
  'CREATION',
  'CHANGEMENT_TRAITEMENT',
  'VALIDATION_TERMINE',
  'SAUVEGARDE_RESULTAT',
  'STATUT_OK',
  'CHANGEMENT_STATUT'
];

/** Niveaux de traitement proposés dans l'éditeur. */
export const KNOWN_TOP_USER_LEVELS: TopUserLevel[] = ['support', 'cdo', 'group', 'termine'];

/** Clés i18n des catégories standard (titre / libellé d'action par défaut). */
export const BUILTIN_CATEGORY_KEYS: Record<string, { titleKey: string; actionLabelKey: string }> = {
  agents: { titleKey: 'ETA.topUsers.catAgents', actionLabelKey: 'ETA.topUsers.actCreations' },
  responsables: { titleKey: 'ETA.topUsers.catResponsables', actionLabelKey: 'ETA.topUsers.actModifications' },
  validateurs: { titleKey: 'ETA.topUsers.catValidateurs', actionLabelKey: 'ETA.topUsers.actValidations' }
};

/** Les trois catégories standard (Agents / Responsables / Validateurs). */
export function defaultTopUsersCategories(): TopUsersCategoryConfig[] {
  return [
    { id: 'agents', title: null, actionLabel: null, events: ['CREATION'], levels: ['support', 'cdo'], enabled: true },
    { id: 'responsables', title: null, actionLabel: null, events: ['CHANGEMENT_TRAITEMENT'], levels: ['group'], enabled: true },
    { id: 'validateurs', title: null, actionLabel: null, events: ['VALIDATION_TERMINE'], levels: ['termine'], enabled: true }
  ];
}

export const DEFAULT_TOP_USERS_CONFIG: TopUsersConfig = {
  enabled: true,
  topN: 3,
  showDelta: true,
  categories: defaultTopUsersCategories(),
  points: { ...DEFAULT_TOP_USERS_POINTS }
};

/** Normalise un jeton d'action d'audit : trim, sans accent, en majuscules. */
export function normalizeAuditEventToken(value: unknown): string {
  return String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

/** Nettoie un libellé : trim, vide → null, troncature à la longueur maximale. */
function normalizeLabel(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  const text = String(value).trim();
  if (!text) {
    return null;
  }
  return text.length > MAX_TOP_USERS_LABEL ? text.slice(0, MAX_TOP_USERS_LABEL) : text;
}

/** Slug alphanumérique minuscule (les tirets remplacent les séparateurs). */
function slugify(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Normalise une catégorie reçue de l'API ou saisie. */
function normalizeCategory(raw: Partial<TopUsersCategoryConfig>, index: number): TopUsersCategoryConfig {
  const events = Array.from(new Set(
    (Array.isArray(raw?.events) ? raw!.events : [])
      .map(normalizeAuditEventToken)
      .filter(Boolean)
  ));
  const levels = Array.from(new Set(
    (Array.isArray(raw?.levels) ? raw!.levels : [])
      .map(v => String(v ?? '').trim().toLowerCase())
      .filter((v): v is TopUserLevel => (KNOWN_TOP_USER_LEVELS as string[]).includes(v))
  ));
  return {
    id: slugify(raw?.id) || `cat-${index + 1}`,
    title: normalizeLabel(raw?.title),
    actionLabel: normalizeLabel(raw?.actionLabel),
    events,
    levels,
    enabled: raw?.enabled !== false
  };
}

/** Normalise une configuration reçue de l'API (bornage + valeurs par défaut). */
export function normalizeTopUsersConfig(value: Partial<TopUsersConfig> | null | undefined): TopUsersConfig {
  const raw = value || {};
  const rawTop = Number(raw.topN);
  const topN = Number.isFinite(rawTop)
    ? Math.min(MAX_TOP_USERS, Math.max(MIN_TOP_USERS, Math.round(rawTop)))
    : DEFAULT_TOP_USERS_CONFIG.topN;

  const rawCategories = Array.isArray(raw.categories) ? raw.categories : [];
  const categories = rawCategories
    .slice(0, MAX_TOP_USERS_CATEGORIES)
    .map((c, i) => normalizeCategory(c, i));
  // Unicité des identifiants (suffixe les doublons).
  const used = new Set<string>();
  for (const cat of categories) {
    let id = cat.id;
    while (used.has(id)) {
      id = `${cat.id}-${used.size + 1}`;
    }
    cat.id = id;
    used.add(id);
  }

  return {
    enabled: raw.enabled !== false,
    topN,
    showDelta: raw.showDelta !== false,
    categories: categories.length ? categories : defaultTopUsersCategories(),
    points: normalizeTopUsersPoints(raw.points)
  };
}

/** Copie profonde d'une configuration (pour l'édition locale sans mutation partagée). */
export function cloneTopUsersConfig(config: TopUsersConfig): TopUsersConfig {
  return normalizeTopUsersConfig(JSON.parse(JSON.stringify(config)));
}

@Injectable({ providedIn: 'root' })
export class TopUsersConfigService {

  private readonly apiUrl = '/api/configuration/top-users';
  private readonly configSubject = new BehaviorSubject<TopUsersConfig>(cloneTopUsersConfig(DEFAULT_TOP_USERS_CONFIG));
  private loaded = false;

  /** Configuration courante (reste à jour après chargement / enregistrement). */
  readonly config$ = this.configSubject.asObservable();

  constructor(private http: HttpClient) {}

  /** Valeur courante (sans requête réseau). */
  get current(): TopUsersConfig {
    return this.configSubject.value;
  }

  /**
   * Charge la configuration depuis le backend. La première invocation fait
   * l'appel réseau, les suivantes réutilisent la valeur mémorisée sauf si
   * `force` est vrai.
   */
  load(force = false): Observable<TopUsersConfig> {
    if (this.loaded && !force) {
      return of(this.configSubject.value);
    }
    return this.http.get<Partial<TopUsersConfig>>(this.apiUrl).pipe(
      map(res => normalizeTopUsersConfig(res)),
      tap(config => {
        this.loaded = true;
        this.configSubject.next(config);
      }),
      catchError(() => {
        // Erreur réseau / endpoint indisponible : on conserve les valeurs par défaut.
        this.loaded = true;
        this.configSubject.next(cloneTopUsersConfig(DEFAULT_TOP_USERS_CONFIG));
        return of(this.configSubject.value);
      })
    );
  }

  /** Enregistre la configuration puis met à jour l'état local. */
  save(config: TopUsersConfig): Observable<TopUsersConfig> {
    const payload = normalizeTopUsersConfig(config);
    return this.http.put<Partial<TopUsersConfig>>(this.apiUrl, payload).pipe(
      map(res => normalizeTopUsersConfig(res)),
      tap(saved => {
        this.loaded = true;
        this.configSubject.next(saved);
      })
    );
  }
}

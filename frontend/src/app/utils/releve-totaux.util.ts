import { normalizeReconciliationReportEnv } from '../constants/reconciliation-env-options';
import { countriesMatch } from './country-codes.util';

/**
 * Logique du relevé de service, partagée entre le relevé (/reconciliation-report)
 * et le rapport BO vs Partenaire (/rapport-reconciliation-bo-partenaire) :
 * une seule source pour les écarts Partenaire J+1 / J-1 et les « Totaux finaux ».
 * Toute évolution de la logique du relevé se fait ici.
 */

/**
 * Type de décalage choisi à l'enregistrement sur /ecart-bo-summary. La ligne est alors datée
 * du jour du rapport concerné. Sans type : écart simple (anciennes lignes Partenaire :
 * J+1 = datées du jour du rapport, J-1 = datées de la veille).
 */
export type TypeDecalage = 'JM1_BO' | 'JM1_PARTENAIRE' | 'JP1_BO' | 'JP1_PARTENAIRE';

export const TYPES_DECALAGE: TypeDecalage[] = ['JM1_BO', 'JM1_PARTENAIRE', 'JP1_BO', 'JP1_PARTENAIRE'];

export function normalizeTypeDecalage(v: string | null | undefined): TypeDecalage | undefined {
  const t = (v || '').trim().toUpperCase();
  return (TYPES_DECALAGE as string[]).includes(t) ? (t as TypeDecalage) : undefined;
}

/** Écart du Résumé écarts BO candidat à la déduction d'une ligne d'écarts du rapport. */
export interface EcartDeductible {
  /** Plateforme : BO ou PARTENAIRE. */
  env?: string | null;
  typeDecalage?: string | null;
  token?: string | null;
  statut?: string | null;
}

/**
 * Un écart J+1 / J-1 enregistré se déduit des écarts de la ligne du jour (même date, service,
 * pays et ENV) seulement s'il est :
 * - un décalage (J+1 ou J-1, quel que soit le type) saisi sur la plateforme demandée
 *   (Partenaire déduit les écarts Partenaire, BO les écarts BO). Depuis la contrepartie croisée,
 *   un écart de la plateforme Partenaire est typé « J+1 BO » / « J-1 BO » (la transaction est
 *   vue côté BO le lendemain / la veille) ; les anciennes saisies « J±1 Partenaire » sur la
 *   plateforme Partenaire restent déduites. La contrepartie saisie sur l'autre plateforme ne
 *   déduit jamais (pas de double compte) ;
 * - non résolu : un écart lié (jeton LINK-…, statut OK) est déjà soldé et ne déduit rien.
 */
export function estDecalageDeductible(ecart: EcartDeductible, plateforme: 'BO' | 'PARTENAIRE'): boolean {
  if (!normalizeTypeDecalage(ecart.typeDecalage)) {
    return false;
  }
  if ((ecart.env || '').trim().toUpperCase() !== plateforme) {
    return false;
  }
  if ((ecart.token || '').trim() !== '') {
    return false;
  }
  return (ecart.statut || '').trim().toUpperCase() !== 'OK';
}

/** Ligne du Résumé écarts BO (ecart_bo_summary) utilisée par le relevé. */
export interface ReleveEcartLigne {
  id?: number | null;
  dateTransaction: string;
  service?: string | null;
  pays?: string | null;
  /** Plateforme : BO ou PARTENAIRE. */
  env?: string | null;
  /** Environnement technique (BET, HT…) ; vide ou TOTAL = T-E. */
  envCode?: string | null;
  nombreTransactions?: number | null;
  montantTotal?: number | null;
  typeDecalage?: string | null;
}

/** Périmètre d'un relevé : service + date + pays + ENV. */
export interface ReleveScope {
  /** Date du rapport (toute forme lisible ; normalisée en YYYY-MM-DD). */
  date: string;
  service: string;
  country: string;
  /** ENV du relevé ; null = tous les ENV (vue agrégée). */
  env?: string | null;
}

/** Saisies manuelles du relevé (releve_manual). */
export interface ReleveSaisies {
  manualNombre?: number | null;
  manualVolume?: number | null;
  annuleNombre?: number | null;
  annuleVolume?: number | null;
  rembourseNombre?: number | null;
  rembourseVolume?: number | null;
}

export interface ReleveSomme {
  nombre: number;
  volume: number;
}

export interface ReleveTotaux {
  /** Données du rapport (lignes OK du périmètre). */
  rapport: ReleveSomme;
  /** Écart « J+1 BO » (lignes typées du jour du rapport). */
  boJp1: ReleveSomme;
  /** Écart « J-1 BO » (lignes typées du jour du rapport). */
  boJm1: ReleveSomme;
  /** Écart « J+1 Partenaire » (voir releveEcartsJp1). */
  partenaireJp1: ReleveSomme;
  /** Écart « J-1 Partenaire » (voir releveEcartsJm1). */
  partenaireJm1: ReleveSomme;
  /** BO = Rapport + Trx traité − Trx annulé. */
  bo: ReleveSomme;
  /** Partenaire = BO + J+1 BO + J-1 BO − J+1 Partenaire − J-1 Partenaire + Trx remboursé. */
  partenaire: ReleveSomme;
}

/** Date en YYYY-MM-DD (ISO, « YYYY-MM-DD HH:mm », dd/MM/yyyy, dd-MM-yyyy). */
export function releveYmd(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const value = String(dateStr).trim();
  if (value.includes('T')) {
    return value.split('T')[0];
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.split(' ')[0];
  }
  const dmy = value.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  const dmyDash = value.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (dmyDash) {
    return `${dmyDash[3]}-${dmyDash[2]}-${dmyDash[1]}`;
  }
  const date = new Date(value);
  if (!isNaN(date.getTime())) {
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${m}-${d}`;
  }
  return value;
}

/** Veille calendaire d'une date YYYY-MM-DD (sans décalage UTC). */
export function releveVeille(ymd: string): string {
  const m = releveYmd(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    return ymd;
  }
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function texteEgal(a?: string | null, b?: string | null): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/** Pays de l'écart souvent vide à la sauvegarde : vide = compatible ; sinon même pays (code ou libellé). */
function relevePaysCompatible(paysEcart?: string | null, paysRapport?: string | null): boolean {
  const ep = (paysEcart ?? '').trim();
  const rp = (paysRapport ?? '').trim();
  if (!ep || !rp) {
    return true;
  }
  return texteEgal(ep, rp) || countriesMatch(ep, rp);
}

/** env_code de l'écart vs ENV du relevé ; code absent ou TOTAL → T-E ; ENV du relevé null = tous. */
function releveEnvCompatible(ecart: ReleveEcartLigne, envReleve?: string | null): boolean {
  if (envReleve === null) {
    return true;
  }
  const anyE = ecart as ReleveEcartLigne & { env_code?: string | null };
  const code = String(ecart.envCode ?? anyE.env_code ?? '').trim();
  const ecartKey = !code || code.toUpperCase() === 'TOTAL' ? 'T-E' : code;
  return ecartKey.toUpperCase() === normalizeReconciliationReportEnv(envReleve).toUpperCase();
}

function estPlateformePartenaire(ecart: ReleveEcartLigne): boolean {
  return (ecart.env || '').trim().toUpperCase() === 'PARTENAIRE';
}

/** Lignes du périmètre (service, pays, ENV) datées d'un jour donné. */
function releveLignesDuJour<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope, ymd: string): T[] {
  return (ecarts || []).filter(
    (e) =>
      releveYmd(e.dateTransaction) === ymd &&
      texteEgal(e.service, scope.service) &&
      relevePaysCompatible(e.pays, scope.country) &&
      releveEnvCompatible(e, scope.env)
  );
}

/** Lignes typées du jour du rapport pour un type de décalage donné. */
function releveLignesTypees<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope, type: TypeDecalage): T[] {
  return releveLignesDuJour(ecarts, scope, releveYmd(scope.date)).filter(
    (e) => normalizeTypeDecalage(e.typeDecalage) === type
  );
}

/** Anciennes lignes Partenaire sans type (J±1 déduit de la date). */
function releveLignesPartenaireSansType<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope, ymd: string): T[] {
  return releveLignesDuJour(ecarts, scope, ymd).filter(
    (e) => !normalizeTypeDecalage(e.typeDecalage) && estPlateformePartenaire(e)
  );
}

/**
 * Écart Partenaire J+1 du relevé : lignes « J+1 Partenaire » datées du jour du rapport,
 * plus les anciennes lignes Partenaire sans type datées du jour du rapport.
 */
export function releveEcartsJp1<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope): T[] {
  return [
    ...releveLignesTypees(ecarts, scope, 'JP1_PARTENAIRE'),
    ...releveLignesPartenaireSansType(ecarts, scope, releveYmd(scope.date))
  ];
}

/**
 * Écart Partenaire J-1 du relevé : lignes « J-1 Partenaire » datées du jour du rapport,
 * plus les anciennes lignes Partenaire sans type datées de la veille.
 */
export function releveEcartsJm1<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope): T[] {
  return [
    ...releveLignesTypees(ecarts, scope, 'JM1_PARTENAIRE'),
    ...releveLignesPartenaireSansType(ecarts, scope, releveVeille(releveYmd(scope.date)))
  ];
}

/** Écart BO J+1 : lignes « J+1 BO » datées du jour du rapport. */
export function releveEcartsBoJp1<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope): T[] {
  return releveLignesTypees(ecarts, scope, 'JP1_BO');
}

/** Écart BO J-1 : lignes « J-1 BO » datées du jour du rapport. */
export function releveEcartsBoJm1<T extends ReleveEcartLigne>(ecarts: T[], scope: ReleveScope): T[] {
  return releveLignesTypees(ecarts, scope, 'JM1_BO');
}

export function releveSommeEcarts(ecarts: ReleveEcartLigne[]): ReleveSomme {
  return (ecarts || []).reduce(
    (s, e) => ({
      nombre: s.nombre + Number(e.nombreTransactions || 0),
      volume: s.volume + Number(e.montantTotal || 0)
    }),
    { nombre: 0, volume: 0 }
  );
}

/**
 * « Totaux finaux » du relevé :
 * - BO = Rapport + Trx traité − Trx annulé ;
 * - Partenaire = BO + J+1 BO + J-1 BO − J+1 Partenaire − J-1 Partenaire + Trx remboursé.
 */
export function releveTotaux(
  rapport: ReleveSomme,
  saisies: ReleveSaisies | null | undefined,
  boJp1: ReleveSomme,
  boJm1: ReleveSomme,
  partenaireJp1: ReleveSomme,
  partenaireJm1: ReleveSomme
): ReleveTotaux {
  const s = saisies || {};
  const bo: ReleveSomme = {
    nombre: rapport.nombre + Number(s.manualNombre || 0) - Number(s.annuleNombre || 0),
    volume: rapport.volume + Number(s.manualVolume || 0) - Number(s.annuleVolume || 0)
  };
  const partenaire: ReleveSomme = {
    nombre:
      bo.nombre + boJp1.nombre + boJm1.nombre - partenaireJp1.nombre - partenaireJm1.nombre +
      Number(s.rembourseNombre || 0),
    volume:
      bo.volume + boJp1.volume + boJm1.volume - partenaireJp1.volume - partenaireJm1.volume +
      Number(s.rembourseVolume || 0)
  };
  return { rapport, boJp1, boJm1, partenaireJp1, partenaireJm1, bo, partenaire };
}

/** Statut d'une ligne déjà à OK (OK / ok). */
export function releveStatutOk(statut?: string | null): boolean {
  return (statut || '').trim().toUpperCase() === 'OK';
}

/** Mise à jour d'une ligne typée en correspondance parfaite : statut OK + token commun. */
export interface MiseAJourCorrespondance {
  id: number;
  statut: 'OK';
  token: string;
}

/**
 * Correspondance parfaite : les lignes typées des deux côtés passent à OK et partagent un même
 * token (celui déjà porté par l'une d'elles, sinon un nouveau LINK-…). Ne renvoie que les lignes
 * à modifier ; une ligne n'apparaît qu'une fois même si elle sert à plusieurs correspondances.
 */
export function releveMisesAJourCorrespondances(
  correspondances: Array<CorrespondanceDecalage | null | undefined>,
  maintenant: number = Date.now()
): MiseAJourCorrespondance[] {
  const parId = new Map<number, MiseAJourCorrespondance>();
  const groupesVus = new Set<string>();
  for (const c of correspondances) {
    if (c?.statut !== 'parfaite') continue;
    const lignes = c.lignesTypees.filter(l => l.id != null && l.id > 0) as Array<
      ReleveEcartLigne & { id: number; statut?: string | null; token?: string | null }
    >;
    const ids = [...new Set(lignes.map(l => l.id))].sort((a, b) => a - b);
    const cle = ids.join('-');
    if (ids.length === 0 || groupesVus.has(cle)) continue;
    groupesVus.add(cle);
    const tokens = lignes.map(l => (l.token || '').trim()).filter(t => t.length > 0);
    const token =
      ids.map(id => parId.get(id)?.token).find(t => !!t) ||
      tokens.find(t => !t.startsWith('LINK-')) ||
      tokens[0] ||
      `LINK-${maintenant}-${cle}`;
    for (const l of lignes) {
      if (!releveStatutOk(l.statut) || (l.token || '').trim() !== token) {
        parId.set(l.id, { id: l.id, statut: 'OK', token });
      }
    }
  }
  return [...parId.values()];
}

/** Lendemain calendaire d'une date YYYY-MM-DD (sans décalage UTC). */
export function releveLendemain(ymd: string): string {
  const m = releveYmd(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    return ymd;
  }
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Correspondance d'un décalage :
 * - parfaite : même nombre de transactions ET même volume des deux côtés ;
 * - ecart : la contrepartie existe mais le nombre ou le volume diffère ;
 * - absente : aucune contrepartie enregistrée.
 */
export type StatutCorrespondanceDecalage = 'parfaite' | 'ecart' | 'absente';

export interface CorrespondanceDecalage {
  statut: StatutCorrespondanceDecalage;
  /** Côté évalué (date du rapport). */
  type: TypeDecalage;
  somme: ReleveSomme;
  /** Côté attendu en face : J+1 BO du jour J ↔ J-1 Partenaire du lendemain, J+1 Partenaire ↔ J-1 BO (et inversement). */
  typeContrepartie: TypeDecalage;
  dateContrepartie: string;
  contrepartie: ReleveSomme;
  /** Lignes typées des deux côtés (à passer à OK quand la correspondance est parfaite). */
  lignesTypees: ReleveEcartLigne[];
}

/**
 * Contrepartie croisée : une transaction vue au jour J sur une plateforme n'apparaît sur l'autre
 * plateforme que le lendemain.
 * - Plateforme Partenaire au jour J, type « J+1 BO » <-> plateforme BO au jour J+1, type « J-1 Partenaire ».
 * - Plateforme BO au jour J, type « J+1 Partenaire » <-> plateforme Partenaire au jour J+1, type « J-1 BO ».
 */
const CONTREPARTIE: Record<TypeDecalage, TypeDecalage> = {
  JP1_BO: 'JM1_PARTENAIRE',
  JM1_PARTENAIRE: 'JP1_BO',
  JP1_PARTENAIRE: 'JM1_BO',
  JM1_BO: 'JP1_PARTENAIRE'
};

/** Lignes typées du périmètre au jour du scope (les anciennes lignes sans type n'entrent pas dans la correspondance). */
function releveLignesDuType(ecarts: ReleveEcartLigne[], scope: ReleveScope, type: TypeDecalage): ReleveEcartLigne[] {
  return releveLignesTypees(ecarts, scope, type);
}

function sommeVide(s: ReleveSomme): boolean {
  return s.nombre === 0 && Math.abs(s.volume) < 0.005;
}

/**
 * Correspondance des décalages sur un périmètre (service, pays, ENV) : les écarts J+1 du jour J
 * correspondent aux écarts J-1 du lendemain de l'autre plateforme (voir CONTREPARTIE), avec le
 * même nombre de transactions et le même volume.
 * Renvoie null si aucun des deux côtés n'a d'écart.
 */
export function releveCorrespondanceDecalage(
  ecarts: ReleveEcartLigne[],
  scope: ReleveScope,
  type: TypeDecalage
): CorrespondanceDecalage | null {
  const ymd = releveYmd(scope.date);
  const typeContrepartie = CONTREPARTIE[type];
  const dateContrepartie = type.startsWith('JP1') ? releveLendemain(ymd) : releveVeille(ymd);
  const lignes = releveLignesDuType(ecarts, { ...scope, date: ymd }, type);
  const lignesContrepartie = releveLignesDuType(ecarts, { ...scope, date: dateContrepartie }, typeContrepartie);
  const somme = releveSommeEcarts(lignes);
  const contrepartie = releveSommeEcarts(lignesContrepartie);
  const lignesTypees = [...lignes, ...lignesContrepartie];
  if (sommeVide(somme) && sommeVide(contrepartie)) {
    return null;
  }
  let statut: StatutCorrespondanceDecalage;
  if (sommeVide(contrepartie) || sommeVide(somme)) {
    statut = 'absente';
  } else if (somme.nombre === contrepartie.nombre && Math.abs(somme.volume - contrepartie.volume) < 0.005) {
    statut = 'parfaite';
  } else {
    statut = 'ecart';
  }
  return { statut, type, somme, typeContrepartie, dateContrepartie, contrepartie, lignesTypees };
}

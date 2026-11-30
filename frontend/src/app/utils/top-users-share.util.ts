/**
 * Classement « Top des utilisateurs » (états de réconciliation transactions et banque).
 *
 * Chaque utilisateur reçoit sa part du total de la catégorie, tous pays confondus :
 * 10 services réconciliés sur 100 au total = 10 %. Ce pourcentage donne le rang.
 */
export interface RankedShare {
    username: string;
    count: number;
    /** Part en %, arrondie à 0,1. 0 si le total est nul. */
    sharePct: number;
}

/** Part en % (arrondie à 0,1) de `count` sur `total`. */
export function sharePercent(count: number, total: number): number {
    if (!(total > 0) || !(count > 0)) {
        return 0;
    }
    return Math.round((count / total) * 1000) / 10;
}

/**
 * Classe les utilisateurs par part décroissante du total (puis par nombre, puis par nom).
 * `total` est le total tous pays de la catégorie ; à défaut (0), la somme des comptes.
 */
export function rankByShare(perUser: Map<string, number>, total: number): RankedShare[] {
    const entries = Array.from(perUser.entries()).filter(([, count]) => count > 0);
    const sum = entries.reduce((acc, [, count]) => acc + count, 0);
    const denominator = total > 0 ? total : sum;
    return entries
        .map(([username, count]) => ({
            username,
            count,
            sharePct: sharePercent(count, denominator),
            exact: denominator > 0 ? count / denominator : 0
        }))
        .sort((a, b) => b.exact - a.exact || b.count - a.count || a.username.localeCompare(b.username, 'fr'))
        .map(({ username, count, sharePct }) => ({ username, count, sharePct }));
}

/** Rang « moyenne » : part services, part volume et moyenne des deux. */
export interface RankedAverageShare {
    username: string;
    services: number;
    volume: number;
    /** Part (%) sur le nombre de services, arrondie à 0,1. */
    servicesPct: number;
    /** Part (%) sur le volume, arrondie à 0,1. */
    volumePct: number;
    /** Moyenne des deux parts (%), arrondie à 0,1 : donne le rang. */
    sharePct: number;
    /** Moyenne exacte (non arrondie), pour comparer deux périodes. */
    exactPct: number;
}

/**
 * Classe les utilisateurs par moyenne de leur part en nombre de services et de leur part en
 * volume : (part services + part volume) / 2. Ex. 10 % des services et 30 % du volume = 20 %.
 * Chaque total est le total tous pays de la catégorie ; à défaut (0), la somme des comptes.
 */
export function rankByAverageShare(
    servicesPerUser: Map<string, number>,
    servicesTotal: number,
    volumePerUser: Map<string, number>,
    volumeTotal: number
): RankedAverageShare[] {
    const sumOf = (m: Map<string, number>): number =>
        Array.from(m.values()).reduce((acc, v) => acc + (v > 0 ? v : 0), 0);
    const servicesDen = servicesTotal > 0 ? servicesTotal : sumOf(servicesPerUser);
    const volumeDen = volumeTotal > 0 ? volumeTotal : sumOf(volumePerUser);
    const usernames = new Set<string>([...servicesPerUser.keys(), ...volumePerUser.keys()]);
    const result: RankedAverageShare[] = [];
    usernames.forEach(username => {
        const services = Math.max(0, servicesPerUser.get(username) || 0);
        const volume = Math.max(0, volumePerUser.get(username) || 0);
        if (services <= 0 && volume <= 0) {
            return;
        }
        const sExact = servicesDen > 0 ? services / servicesDen : 0;
        const vExact = volumeDen > 0 ? volume / volumeDen : 0;
        const exactPct = ((sExact + vExact) / 2) * 100;
        result.push({
            username,
            services,
            volume,
            servicesPct: sharePercent(services, servicesDen),
            volumePct: sharePercent(volume, volumeDen),
            sharePct: Math.round(exactPct * 10) / 10,
            exactPct
        });
    });
    return result.sort((a, b) =>
        b.exactPct - a.exactPct
        || b.services - a.services
        || b.volume - a.volume
        || a.username.localeCompare(b.username, 'fr'));
}

/** Réglages du classement « par points » (voir TopUsersPointsConfig). */
export interface PointsRules {
    servicesPoints: number;
    volumePoints: number;
    delaiPoints: number;
    /** HH:mm */
    heureDebut: string;
    /** HH:mm */
    heureFin: string;
}

/** « HH:mm » → minutes depuis minuit (NaN si invalide). */
export function heureToMinutes(hhmm: string): number {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

/** Heure d'un horodatage ISO local (AAAA-MM-JJTHH:mm[:ss]) en minutes depuis minuit, sinon null. */
export function isoToMinutes(iso: string | null | undefined): number | null {
    const m = /T(\d{2}):(\d{2})/.exec(String(iso ?? ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Part (0 à 1) des points de délai pour une fin de traitement à `minute` (minutes depuis minuit) :
 * à l'heure de début ou avant = 1, à l'heure de fin ou après = 0, entre les deux au prorata du temps
 * restant. Ex. plage 07:00–15:00, fini à 08:00 → 7/8 = 0,875.
 */
export function delaiRatio(minute: number, startMin: number, endMin: number): number {
    if (!Number.isFinite(minute) || !Number.isFinite(startMin) || !(endMin > startMin)) {
        return 0;
    }
    if (minute <= startMin) {
        return 1;
    }
    if (minute >= endMin) {
        return 0;
    }
    return (endMin - minute) / (endMin - startMin);
}

/** Rang « par points » : détail par critère et total. */
export interface RankedPoints {
    username: string;
    services: number;
    volume: number;
    servicesPct: number;
    volumePct: number;
    /** Part moyenne des points de délai (%), arrondie à 0,1 ; null si aucune heure connue. */
    delaiPct: number | null;
    /** Heure moyenne de fin (HH:mm) ; null si aucune heure connue. */
    heureMoyenne: string | null;
    servicesPts: number;
    volumePts: number;
    delaiPts: number;
    /** Total arrondi à 0,1 : donne le rang. */
    points: number;
    /** Total exact (non arrondi), pour comparer deux périodes. */
    exactPoints: number;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function minutesToHeure(minutes: number): string {
    const m = Math.round(minutes);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Points maximum atteignables (somme des trois critères). */
export function maxPoints(rules: PointsRules): number {
    return Math.max(0, rules.servicesPoints || 0) + Math.max(0, rules.volumePoints || 0) + Math.max(0, rules.delaiPoints || 0);
}

/**
 * Classe les utilisateurs par points :
 *   points = servicesPoints × part des services + volumePoints × part du volume
 *          + delaiPoints × moyenne des parts de délai de ses services (voir {@link delaiRatio}).
 * Ex. 10 pts services, 20 pts volume, 10 pts délai (07:00–15:00) : 25 % des services, 40 % du
 * volume, fini en moyenne à 09:00 → 2,5 + 8 + 7,5 = 18 points.
 * Chaque total est celui de la catégorie (tous pays) ; à défaut (0), la somme des comptes.
 * `minutesPerUser` : heures de fin (minutes depuis minuit), une par service / ligne.
 */
export function rankByPoints(
    servicesPerUser: Map<string, number>,
    servicesTotal: number,
    volumePerUser: Map<string, number>,
    volumeTotal: number,
    minutesPerUser: Map<string, number[]>,
    rules: PointsRules
): RankedPoints[] {
    const sumOf = (m: Map<string, number>): number =>
        Array.from(m.values()).reduce((acc, v) => acc + (v > 0 ? v : 0), 0);
    const servicesDen = servicesTotal > 0 ? servicesTotal : sumOf(servicesPerUser);
    const volumeDen = volumeTotal > 0 ? volumeTotal : sumOf(volumePerUser);
    const startMin = heureToMinutes(rules.heureDebut);
    const endMin = heureToMinutes(rules.heureFin);
    const sPts = Math.max(0, rules.servicesPoints || 0);
    const vPts = Math.max(0, rules.volumePoints || 0);
    const dPts = Math.max(0, rules.delaiPoints || 0);

    const usernames = new Set<string>([...servicesPerUser.keys(), ...volumePerUser.keys()]);
    const result: RankedPoints[] = [];
    usernames.forEach(username => {
        const services = Math.max(0, servicesPerUser.get(username) || 0);
        const volume = Math.max(0, volumePerUser.get(username) || 0);
        if (services <= 0 && volume <= 0) {
            return;
        }
        const minutes = (minutesPerUser.get(username) || []).filter(m => Number.isFinite(m));
        const sShare = servicesDen > 0 ? services / servicesDen : 0;
        const vShare = volumeDen > 0 ? volume / volumeDen : 0;
        const dShare = minutes.length
            ? minutes.reduce((acc, m) => acc + delaiRatio(m, startMin, endMin), 0) / minutes.length
            : 0;
        const servicesPts = sPts * sShare;
        const volumePts = vPts * vShare;
        const delaiPts = dPts * dShare;
        const exactPoints = servicesPts + volumePts + delaiPts;
        result.push({
            username,
            services,
            volume,
            servicesPct: sharePercent(services, servicesDen),
            volumePct: sharePercent(volume, volumeDen),
            delaiPct: minutes.length ? round1(dShare * 100) : null,
            heureMoyenne: minutes.length ? minutesToHeure(minutes.reduce((a, b) => a + b, 0) / minutes.length) : null,
            servicesPts: round1(servicesPts),
            volumePts: round1(volumePts),
            delaiPts: round1(delaiPts),
            points: round1(exactPoints),
            exactPoints
        });
    });
    return result.sort((a, b) =>
        b.exactPoints - a.exactPoints
        || b.services - a.services
        || b.volume - a.volume
        || a.username.localeCompare(b.username, 'fr'));
}

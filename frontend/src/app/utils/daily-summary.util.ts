import { DailySummaryRow } from '../models/reconciliation-response.model';

/**
 * Résultat par jour d'une réconciliation manuelle sur plusieurs jours — même règle que
 * DailySummaryCalculator côté serveur, utilisée quand le résultat est assemblé dans le navigateur
 * (traitement par lots des gros fichiers).
 *
 * Correspondance comptée au jour BO, « décalée » si une ligne partenaire porte un autre jour.
 * Écarts BO = BO sans correspondance + incohérences ; écarts partenaire = partenaire seul.
 * Date absente ou illisible : jour null (« Sans date »), placé en dernier.
 */

const DATE_AMJ = /^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?:[ T].*)?$/;
const DATE_JMA = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})(?:[ T].*)?$/;

function isoDay(year: number, month: number, day: number): string | null {
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
        return null; // ex. 31/02
    }
    return d.toISOString().slice(0, 10);
}

/** Jour (aaaa-mm-jj) d'une valeur de date, ou null si absente / illisible. */
export function parseDay(raw: unknown): string | null {
    if (raw === null || raw === undefined) {
        return null;
    }
    const s = String(raw).replace(/[  ﻿]/g, ' ').trim();
    if (!s) {
        return null;
    }
    let m = DATE_AMJ.exec(s);
    if (m) {
        return isoDay(+m[1], +m[2], +m[3]);
    }
    m = DATE_JMA.exec(s);
    if (m) {
        const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
        return isoDay(year, +m[2], +m[1]);
    }
    if (/^\d{8}$/.test(s)) {
        return isoDay(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8));
    }
    if (/^\d{5}(?:[.,]\d+)?$/.test(s)) {
        const serial = Math.floor(parseFloat(s.replace(',', '.')));
        if (serial >= 20000 && serial <= 80000) {
            // Numéro de série Excel : jours depuis le 30/12/1899
            return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
        }
    }
    return null;
}

interface MatchLike {
    boData?: Record<string, string>;
    partnerData?: Record<string, string>;
    partnerDataList?: Record<string, string>[];
}

export function computeDailySummary(
    result: {
        matches?: MatchLike[];
        boOnly?: Record<string, string>[];
        mismatches?: Record<string, string>[];
        partnerOnly?: Record<string, string>[];
    },
    boDateColumn?: string,
    partnerDateColumn?: string
): DailySummaryRow[] {
    const hasBo = !!boDateColumn?.trim();
    const hasPartner = !!partnerDateColumn?.trim();
    if (!hasBo && !hasPartner) {
        return [];
    }

    const byDay = new Map<string | null, DailySummaryRow>();
    const row = (day: string | null): DailySummaryRow => {
        let r = byDay.get(day);
        if (!r) {
            r = { day, boRows: 0, partnerRows: 0, matches: 0, shiftedMatches: 0, boGaps: 0, partnerGaps: 0 };
            byDay.set(day, r);
        }
        return r;
    };
    const boDay = (rec?: Record<string, string>) => (hasBo && rec ? parseDay(rec[boDateColumn!]) : null);
    const partnerDay = (rec?: Record<string, string>) =>
        (hasPartner && rec ? parseDay(rec[partnerDateColumn!]) : null);

    for (const match of result.matches || []) {
        const dBo = boDay(match.boData);
        const rBo = row(dBo);
        rBo.boRows++;
        rBo.matches++;
        const partners = match.partnerDataList?.length
            ? match.partnerDataList
            : (match.partnerData ? [match.partnerData] : []);
        let shifted = false;
        for (const p of partners) {
            const dP = partnerDay(p);
            row(dP).partnerRows++;
            if (dBo && dP && dBo !== dP) {
                shifted = true;
            }
        }
        if (shifted) {
            rBo.shiftedMatches++;
        }
    }
    for (const bo of [...(result.boOnly || []), ...(result.mismatches || [])]) {
        const r = row(boDay(bo));
        r.boRows++;
        r.boGaps++;
    }
    for (const p of result.partnerOnly || []) {
        const r = row(partnerDay(p));
        r.partnerRows++;
        r.partnerGaps++;
    }

    return Array.from(byDay.values()).sort((a, b) => {
        if (a.day === b.day) return 0;
        if (a.day === null) return 1;
        if (b.day === null) return -1;
        return a.day < b.day ? -1 : 1;
    });
}

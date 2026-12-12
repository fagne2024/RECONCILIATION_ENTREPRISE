package com.reconciliation.util;

import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Normalisation des codes d'environnement (BET, HT, TOTAL, HUBAO, TOP20, GU3…).
 * « TOTAL » est l'agrégat de tous les environnements ; « T-E » et « TE » en sont les anciens noms.
 */
public final class EnvironnementUtil {

    public static final String TOTAL = "TOTAL";

    private EnvironnementUtil() {
    }

    /** Code normalisé (majuscules) ; T-E / TE → TOTAL ; null si vide. */
    public static String normaliser(String env) {
        if (env == null) return null;
        String e = env.trim().toUpperCase(Locale.ROOT);
        if (e.isEmpty()) return null;
        if ("T-E".equals(e) || "TE".equals(e)) return TOTAL;
        return e;
    }

    /**
     * Environnement d'une ligne du rapport (result8rec, relevé de service) : une valeur vide
     * désigne l'agrégat TOTAL, comme dans les requêtes du rapport.
     */
    public static String normaliserRapport(String env) {
        String e = normaliser(env);
        return e == null ? TOTAL : e;
    }

    /** Ensemble normalisé à partir d'une liste « BET,HT » ; ensemble vide si rien. */
    public static Set<String> lireListe(String valeurs) {
        Set<String> out = new LinkedHashSet<>();
        if (valeurs == null) return out;
        for (String v : valeurs.split("[,;]")) {
            String e = normaliser(v);
            if (e != null) out.add(e);
        }
        return out;
    }

    /** Liste stockée « BET,HT » ; null si vide (= tous les environnements). */
    public static String ecrireListe(Collection<String> valeurs) {
        if (valeurs == null) return null;
        Set<String> out = new LinkedHashSet<>();
        for (String v : valeurs) {
            String e = normaliser(v);
            if (e != null) out.add(e);
        }
        return out.isEmpty() ? null : String.join(",", out);
    }
}

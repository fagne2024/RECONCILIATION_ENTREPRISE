package com.reconciliation.util;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Alias métier des codes pays : « CITCH » (et ses variantes CITCH…) désigne la Côte d'Ivoire, comme « CI ».
 * Les opérations bancaires gardent la valeur importée ; les comparaisons passent par ces méthodes.
 */
public final class PaysAlias {

    private static final String CITCH = "CITCH";
    private static final String CI = "CI";

    private PaysAlias() {
    }

    /** Code canonique (majuscules) : CITCH… → CI ; autre valeur inchangée hors casse ; null si vide. */
    public static String canonique(String pays) {
        if (pays == null || pays.isBlank()) return null;
        String p = pays.trim().toUpperCase(Locale.ROOT);
        return p.startsWith(CITCH) ? CI : p;
    }

    /** Vrai si les deux valeurs désignent le même pays (CI = CITCH). */
    public static boolean memePays(String a, String b) {
        String ca = canonique(a);
        return ca != null && ca.equals(canonique(b));
    }

    /** Vrai si {@code pays} figure parmi {@code autorises} (codes, alias compris). */
    public static boolean contient(Collection<String> autorises, String pays) {
        if (autorises == null || pays == null) return false;
        for (String a : autorises) {
            if (memePays(a, pays)) return true;
        }
        return false;
    }

    /** Valeurs à chercher en base pour ces codes : CI ajoute CITCH (et inversement). */
    public static List<String> avecAlias(Collection<String> codes) {
        Set<String> out = new LinkedHashSet<>();
        if (codes != null) {
            for (String c : codes) {
                if (c == null || c.isBlank()) continue;
                out.add(c.trim());
                if (CI.equals(canonique(c))) {
                    out.add(CI);
                    out.add(CITCH);
                }
            }
        }
        return new ArrayList<>(out);
    }
}

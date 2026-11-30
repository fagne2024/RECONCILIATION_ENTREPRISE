package com.reconciliation.service.sharepoint;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.Collections;
import java.util.List;
import java.util.Set;

/**
 * Relances par intervalle d'un onglet de chargement SharePoint (OP GU1 et copies) : après la
 * première heure de lancement du jour (déjà exécutée), toutes les {@code minutes} minutes jusqu'à
 * l'heure de fin, tant qu'un pays n'est pas chargé pour la date.
 */
public final class RelancePlanning {

    private RelancePlanning() {}

    /** Heure de fin par défaut des relances. */
    public static final LocalTime DEFAULT_FIN = LocalTime.of(18, 0);

    /** Intervalles proposés (minutes). */
    public static final Set<Integer> INTERVALLES = Set.of(15, 30, 60, 120, 180, 240);

    /**
     * Une relance est-elle due à {@code now} ?
     *
     * @param heures   heures de lancement de l'onglet
     * @param minutes  intervalle de relance (null ou ≤ 0 : pas de relance)
     * @param fin      heure après laquelle on ne relance plus (null : {@link #DEFAULT_FIN})
     * @param completLe jour où tous les pays ont été chargés
     * @param last     dernier lancement automatique (créneau ou relance)
     */
    public static boolean retryDue(List<LocalTime> heures, Integer minutes, LocalTime fin, LocalDate completLe,
                                   LocalDateTime last, LocalDateTime now) {
        if (minutes == null || minutes <= 0 || heures == null || heures.isEmpty()) return false;
        LocalDate today = now.toLocalDate();
        LocalTime first = Collections.min(heures);
        LocalTime end = fin == null ? DEFAULT_FIN : fin;
        LocalTime time = now.toLocalTime();
        if (time.isBefore(first) || time.isAfter(end)) return false;
        if (today.equals(completLe)) return false;
        // Le premier lancement du jour est fait par les heures de lancement, pas par une relance
        if (last == null || !last.toLocalDate().equals(today) || last.toLocalTime().isBefore(first)) return false;
        return !now.isBefore(last.plusMinutes(minutes));
    }

    /** Heure de fin saisie (HH:mm) ou null ; IllegalArgumentException si invalide. */
    public static String normalizeFin(String raw) {
        if (raw == null || raw.isBlank()) return null;
        String v = raw.trim();
        if (!v.matches("\\d{1,2}:\\d{2}")) throw new IllegalArgumentException("Heure de fin des relances invalide : " + v);
        String[] p = v.split(":");
        int h = Integer.parseInt(p[0]);
        int m = Integer.parseInt(p[1]);
        if (h > 23 || m > 59) throw new IllegalArgumentException("Heure de fin des relances invalide : " + v);
        return String.format("%02d:%02d", h, m);
    }

    public static LocalTime parseFin(String v) {
        if (v == null || v.isBlank()) return null;
        try {
            return LocalTime.parse(normalizeFin(v));
        } catch (RuntimeException e) {
            return null;
        }
    }
}

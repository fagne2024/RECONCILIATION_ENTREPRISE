package com.reconciliation.service.mail;

import com.reconciliation.entity.EnvoiMailPlanifieEntity;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/**
 * Règles de planification des envois de mails automatiques (sans accès base) :
 * jours d'envoi, créneau dû, prochain envoi et période couverte par le rapport.
 */
public final class PlanificationEnvoi {

    private static final DateTimeFormatter HEURE = DateTimeFormatter.ofPattern("H:mm");

    /** Période du rapport : [début, fin] inclus. */
    public record Periode(LocalDate debut, LocalDate fin) {}

    private PlanificationEnvoi() {
    }

    /** Heure HH:mm (00:00–23:59). */
    public static LocalTime heure(String valeur) {
        try {
            return LocalTime.parse(valeur == null ? "" : valeur.trim(), HEURE);
        } catch (DateTimeParseException e) {
            throw new IllegalArgumentException("Heure d'envoi invalide (format HH:mm attendu) : " + valeur);
        }
    }

    /** Jours ISO 1–7 d'une chaîne « 1,2,3 » ; vide = aucun. */
    public static Set<Integer> jours(String valeur) {
        Set<Integer> out = new TreeSet<>();
        if (valeur == null) return out;
        for (String morceau : valeur.split("[,;\\s]+")) {
            if (morceau.isBlank()) continue;
            try {
                int j = Integer.parseInt(morceau.trim());
                if (j >= 1 && j <= 7) out.add(j);
            } catch (NumberFormatException ignored) {
                // valeur ignorée
            }
        }
        return out;
    }

    /** Vrai si un envoi est prévu ce jour-là. */
    public static boolean jourPrevu(EnvoiMailPlanifieEntity e, LocalDate jour) {
        String frequence = e.getFrequence() == null ? "" : e.getFrequence();
        switch (frequence) {
            case EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE: {
                Set<Integer> jours = jours(e.getJoursSemaine());
                return jours.isEmpty() || jours.contains(jour.getDayOfWeek().getValue());
            }
            case EnvoiMailPlanifieEntity.FREQUENCE_HEBDOMADAIRE: {
                Set<Integer> jours = jours(e.getJoursSemaine());
                int j = jours.isEmpty() ? DayOfWeek.MONDAY.getValue() : jours.iterator().next();
                return jour.getDayOfWeek().getValue() == j;
            }
            case EnvoiMailPlanifieEntity.FREQUENCE_MENSUELLE: {
                int j = e.getJourMois() == null ? 1 : e.getJourMois();
                return jour.getDayOfMonth() == j;
            }
            default:
                return false;
        }
    }

    /**
     * Créneau à exécuter maintenant : celui du jour s'il est prévu, déjà passé et pas encore
     * réservé ({@code dernierCreneau} antérieur). Un créneau manqué la veille n'est pas rattrapé.
     */
    public static LocalDateTime creneauDu(EnvoiMailPlanifieEntity e, LocalDateTime maintenant) {
        LocalDate jour = maintenant.toLocalDate();
        if (!jourPrevu(e, jour)) return null;
        LocalDateTime creneau = jour.atTime(heure(e.getHeureEnvoi()));
        if (maintenant.isBefore(creneau)) return null;
        LocalDateTime dernier = e.getDernierCreneau();
        if (dernier != null && !dernier.isBefore(creneau)) return null;
        return creneau;
    }

    /** Prochain envoi après {@code maintenant} (null si aucun dans l'année). */
    public static LocalDateTime prochainEnvoi(EnvoiMailPlanifieEntity e, LocalDateTime maintenant) {
        LocalTime h = heure(e.getHeureEnvoi());
        for (int i = 0; i <= 366; i++) {
            LocalDate jour = maintenant.toLocalDate().plusDays(i);
            LocalDateTime creneau = jour.atTime(h);
            if (jourPrevu(e, jour) && creneau.isAfter(maintenant)
                && (e.getDernierCreneau() == null || creneau.isAfter(e.getDernierCreneau()))) {
                return creneau;
            }
        }
        return null;
    }

    /** Période couverte par le rapport envoyé le jour {@code jour}. */
    public static Periode periode(String periode, LocalDate jour) {
        String p = periode == null ? "" : periode;
        switch (p) {
            case EnvoiMailPlanifieEntity.PERIODE_JOUR_MEME:
                return new Periode(jour, jour);
            case EnvoiMailPlanifieEntity.PERIODE_VEILLE:
                return new Periode(jour.minusDays(1), jour.minusDays(1));
            case EnvoiMailPlanifieEntity.PERIODE_7_DERNIERS_JOURS:
                return new Periode(jour.minusDays(7), jour.minusDays(1));
            case EnvoiMailPlanifieEntity.PERIODE_SEMAINE_PRECEDENTE: {
                LocalDate lundi = jour.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).minusWeeks(1);
                return new Periode(lundi, lundi.plusDays(6));
            }
            case EnvoiMailPlanifieEntity.PERIODE_MOIS_EN_COURS: {
                LocalDate debut = jour.withDayOfMonth(1);
                // Le 1er du mois, le mois en cours n'a pas encore de journée close : on prend la veille.
                LocalDate fin = jour.getDayOfMonth() == 1 ? jour : jour.minusDays(1);
                return new Periode(debut, fin);
            }
            case EnvoiMailPlanifieEntity.PERIODE_MOIS_PRECEDENT: {
                LocalDate debut = jour.withDayOfMonth(1).minusMonths(1);
                return new Periode(debut, debut.with(TemporalAdjusters.lastDayOfMonth()));
            }
            default:
                throw new IllegalArgumentException("Période inconnue : " + periode);
        }
    }

    public static List<String> frequences() {
        return List.of(EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE, EnvoiMailPlanifieEntity.FREQUENCE_HEBDOMADAIRE,
            EnvoiMailPlanifieEntity.FREQUENCE_MENSUELLE);
    }

    public static List<String> periodes() {
        return new ArrayList<>(List.of(EnvoiMailPlanifieEntity.PERIODE_VEILLE, EnvoiMailPlanifieEntity.PERIODE_JOUR_MEME,
            EnvoiMailPlanifieEntity.PERIODE_7_DERNIERS_JOURS, EnvoiMailPlanifieEntity.PERIODE_SEMAINE_PRECEDENTE,
            EnvoiMailPlanifieEntity.PERIODE_MOIS_EN_COURS, EnvoiMailPlanifieEntity.PERIODE_MOIS_PRECEDENT));
    }
}

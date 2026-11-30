package com.reconciliation.dto;

/**
 * Classement « par points » du « Top des utilisateurs » (Configuration &gt; Top utilisateurs).
 *
 * <p>Chaque critère rapporte au plus son nombre de points, au prorata :</p>
 * <ul>
 *   <li>{@code servicesPoints} : part de l'utilisateur dans le nombre total de services
 *       réconciliés (lignes utiles en banque) ;</li>
 *   <li>{@code volumePoints} : part de l'utilisateur dans le volume total ;</li>
 *   <li>{@code delaiPoints} : rapidité dans la plage {@code heureDebut}–{@code heureFin}
 *       (format HH:mm) : fini à l'heure de début ou avant = tous les points, à l'heure de fin
 *       ou après = 0, entre les deux au prorata du temps restant.</li>
 * </ul>
 */
public record TopUsersPointsDto(
        Integer servicesPoints,
        Integer volumePoints,
        Integer delaiPoints,
        String heureDebut,
        String heureFin) {

    public static final int DEFAULT_SERVICES_POINTS = 10;
    public static final int DEFAULT_VOLUME_POINTS = 20;
    public static final int DEFAULT_DELAI_POINTS = 10;
    public static final String DEFAULT_HEURE_DEBUT = "07:00";
    public static final String DEFAULT_HEURE_FIN = "15:00";

    public static TopUsersPointsDto defaults() {
        return new TopUsersPointsDto(DEFAULT_SERVICES_POINTS, DEFAULT_VOLUME_POINTS, DEFAULT_DELAI_POINTS,
                DEFAULT_HEURE_DEBUT, DEFAULT_HEURE_FIN);
    }
}

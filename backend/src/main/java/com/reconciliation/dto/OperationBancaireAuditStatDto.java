package com.reconciliation.dto;

import java.util.List;

/**
 * Classement « Top des utilisateurs » banque : par utilisateur et type d'action (ou catégorie),
 * nombre (actions ou lignes distinctes) et volume (somme des montants des lignes, en valeur absolue ;
 * renseigné par le classement par lignes utiles, 0 sinon).
 *
 * <p>{@code minutes} : pour chaque ligne comptée, l'heure (en minutes depuis minuit) de la dernière
 * action de l'utilisateur sur cette ligne ; sert au critère « délai » du classement par points.
 * Vide pour les agrégations d'actions.</p>
 */
public record OperationBancaireAuditStatDto(String username, String actionType, long count, double volume,
                                            List<Integer> minutes) {

    public OperationBancaireAuditStatDto(String username, String actionType, long count, double volume) {
        this(username, actionType, count, volume, List.of());
    }

    /** Nombre seul (requêtes JPQL d'agrégation des actions). */
    public OperationBancaireAuditStatDto(String username, String actionType, long count) {
        this(username, actionType, count, 0d, List.of());
    }
}

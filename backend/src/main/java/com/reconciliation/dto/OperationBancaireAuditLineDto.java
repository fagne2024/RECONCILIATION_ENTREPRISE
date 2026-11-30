package com.reconciliation.dto;

import java.time.LocalDateTime;

/**
 * Ligne utile du classement banque : utilisateur, opération traitée, son montant et l'heure de
 * l'action (classement « par points », critère délai ; null si inconnue).
 */
public record OperationBancaireAuditLineDto(String username, Long operationId, Double montant, LocalDateTime actionAt) {

    public OperationBancaireAuditLineDto(String username, Long operationId, Double montant) {
        this(username, operationId, montant, null);
    }
}

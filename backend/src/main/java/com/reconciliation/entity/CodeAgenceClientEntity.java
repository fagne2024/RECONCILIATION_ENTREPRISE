package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Code agence et nom du client qu'il représente (Configuration › Codes agences), ex. RN245 → XBET.
 * Le rapport BO vs Partenaire affiche ces noms à la place des codes quand l'option « Noms des
 * clients » est cochée ; un code sans nom configuré reste affiché tel quel.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "code_agence_client")
@Getter
@Setter
// Suppression logique (V67) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `code_agence_client` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class CodeAgenceClientEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    /** Code agence tel qu'il figure dans les données (comparaison sans casse). */
    @Column(name = "code_agence", nullable = false, length = 100)
    private String codeAgence;

    @Column(name = "nom_client", nullable = false, length = 150)
    private String nomClient;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

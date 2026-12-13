package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Groupe de diffusion (Configuration › Envois de mails automatiques) : un nom (ex. « Support »,
 * « Réconciliation ») et des adresses e-mail, choisies parmi les utilisateurs ou saisies
 * librement. Un envoi planifié peut viser des groupes en À et en Cc ; les membres sont lus au
 * moment de l'envoi.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "groupe_mailing")
@Getter
@Setter
// Suppression logique (V50/V64) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `groupe_mailing` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class GroupeMailingEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "nom", nullable = false, length = 100)
    private String nom;

    @Column(name = "description", length = 255)
    private String description;

    /** Adresses e-mail des membres, séparées par des virgules. */
    @Column(name = "membres", columnDefinition = "TEXT")
    private String membres;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

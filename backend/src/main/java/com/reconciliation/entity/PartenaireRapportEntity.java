package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Partenaire du rapport BO vs Partenaire (Configuration › Envois de mails automatiques) : un nom,
 * un logo et les services qui lui sont rattachés. Le rapport affiche le logo des partenaires dont
 * un service y figure.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "partenaire_rapport")
@Getter
@Setter
// Suppression logique (V50/V61) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `partenaire_rapport` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class PartenaireRapportEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "nom", nullable = false, length = 150)
    private String nom;

    /** Codes service du rapport, séparés par des virgules. */
    @Column(name = "services", columnDefinition = "TEXT")
    private String services;

    /** Logo en data URL (PNG / JPEG / GIF). */
    @Column(name = "logo_data", columnDefinition = "LONGTEXT")
    private String logoData;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

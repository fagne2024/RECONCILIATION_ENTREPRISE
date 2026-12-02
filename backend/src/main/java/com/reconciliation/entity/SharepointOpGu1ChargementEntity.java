package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * Pays chargé pour une date par un onglet de chargement SharePoint (OP GU1 ou copie) : les relances
 * par intervalle ne retraitent pas un pays déjà chargé pour le jour.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "sharepoint_opgu1_chargement")
@Getter
@Setter
public class SharepointOpGu1ChargementEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "config_id", nullable = false)
    private Long configId;

    @Column(name = "jour", nullable = false)
    private LocalDate jour;

    /**
     * Unité chargée : code pays (nom du sous-dossier normalisé) ; pour un onglet partenaire du groupe
     * transaction, pays/service/environnement (ex. {@code GA/AIRTELGA/BET}).
     */
    @Column(name = "pays", nullable = false, length = 150)
    private String pays;

    @Column(name = "fichiers", length = 1000)
    private String fichiers;

    @Column(name = "lignes", nullable = false)
    private Integer lignes = 0;

    @Column(name = "charge_le", nullable = false)
    private LocalDateTime chargeLe;
}

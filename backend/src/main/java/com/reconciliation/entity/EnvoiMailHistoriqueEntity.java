package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDate;
import java.time.LocalDateTime;

/** Exécution d'un envoi de mail automatique (planifiée ou « Envoyer maintenant »). */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "envoi_mail_historique")
@Getter
@Setter
public class EnvoiMailHistoriqueEntity {

    public static final String DECLENCHEUR_AUTO = "AUTO";
    public static final String DECLENCHEUR_MANUEL = "MANUEL";
    /** Nouvelle vérification d'un rapport en attente de clôture. */
    public static final String DECLENCHEUR_RELANCE = "RELANCE";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "envoi_id")
    private Long envoiId;

    @Column(name = "libelle", length = 150)
    private String libelle;

    @Column(name = "declencheur", nullable = false, length = 20)
    private String declencheur;

    @Column(name = "utilisateur", length = 255)
    private String utilisateur;

    @Column(name = "date_debut")
    private LocalDate dateDebut;

    @Column(name = "date_fin")
    private LocalDate dateFin;

    @Column(name = "execute_le", nullable = false)
    private LocalDateTime executeLe;

    @Column(name = "statut", nullable = false, length = 20)
    private String statut;

    @Column(name = "nb_destinataires", nullable = false)
    private Integer nbDestinataires = 0;

    @Column(name = "message", length = 1000)
    private String message;
}

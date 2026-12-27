package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Notification de l'application (cloche) : une ligne par utilisateur destinataire, avec son état
 * lu / non lu. Produite par {@link com.reconciliation.service.NotificationService} à chaque envoi
 * de mail suivi (réussi, en échec, rapport non envoyé), selon Configuration › Envois de mails ›
 * Notifications.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "notification")
@Getter
@Setter
public class NotificationEntity {

    public static final String NIVEAU_SUCCES = "SUCCES";
    public static final String NIVEAU_INFO = "INFO";
    public static final String NIVEAU_ALERTE = "ALERTE";
    public static final String NIVEAU_ERREUR = "ERREUR";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    /** Nom d'utilisateur destinataire. */
    @Column(name = "destinataire", nullable = false, length = 255)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private String destinataire;

    @Column(name = "categorie", nullable = false, length = 50)
    private String categorie;

    @Column(name = "niveau", nullable = false, length = 20)
    private String niveau;

    @Column(name = "titre", nullable = false, length = 200)
    private String titre;

    @Column(name = "message", length = 1000)
    private String message;

    /** Page de l'application à ouvrir (ex. « /configuration/envois-mails »). */
    @Column(name = "lien", length = 300)
    private String lien;

    @Column(name = "cree_le", nullable = false)
    private LocalDateTime creeLe;

    @Column(name = "lu_le")
    private LocalDateTime luLe;
}

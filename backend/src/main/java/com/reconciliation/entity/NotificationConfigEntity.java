package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Réglage des notifications d'une catégorie d'envoi de mail (Configuration › Envois de mails ›
 * Notifications). Sans ligne pour une catégorie, les valeurs par défaut s'appliquent
 * (voir {@link com.reconciliation.service.NotificationService}).
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "notification_config")
@Getter
@Setter
public class NotificationConfigEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "categorie", nullable = false, length = 50)
    private String categorie;

    @Column(name = "actif", nullable = false)
    private Boolean actif = true;

    /** Notifier les envois réussis. */
    @Column(name = "sur_succes", nullable = false)
    private Boolean surSucces = true;

    /** Notifier les envois en échec. */
    @Column(name = "sur_echec", nullable = false)
    private Boolean surEchec = true;

    /** Notifier un rapport non envoyé (réconciliation pas encore validée et clôturée), à chaque relance. */
    @Column(name = "sur_attente", nullable = false)
    private Boolean surAttente = true;

    /** Intervalle entre deux vérifications / relances d'un rapport en attente. */
    @Column(name = "intervalle_relance_minutes", nullable = false)
    private Integer intervalleRelanceMinutes = 60;

    /** Notifier les administrateurs de l'entreprise. */
    @Column(name = "vers_admins", nullable = false)
    private Boolean versAdmins = true;

    /** Notifier l'utilisateur à l'origine de l'envoi (envoi manuel) ou le créateur de l'envoi planifié. */
    @Column(name = "vers_declencheur", nullable = false)
    private Boolean versDeclencheur = true;

    /** Autres utilisateurs notifiés : noms d'utilisateur séparés par des virgules. */
    @Column(name = "utilisateurs", columnDefinition = "TEXT")
    private String utilisateurs;

    @Column(name = "modifie_par", length = 255)
    private String modifiePar;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

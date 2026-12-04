package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Configuration &gt; Synchronisation SharePoint, onglet de chargement (« OP GU1 » et ses copies) :
 * dossier OneDrive / SharePoint (un sous-dossier par pays), modèle de traitement appliqué, heures du
 * job et relances (une ligne par onglet ; plusieurs onglets par entreprise).
 * La connexion Microsoft Graph est celle de l'onglet Suivi OP ({@link SharepointSyncConfigEntity}).
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "sharepoint_opgu1_config")
@Getter
@Setter
// Suppression logique (V50) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `sharepoint_opgu1_config` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class SharepointOpGu1ConfigEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    /** Nom de l'onglet affiché. */
    @Column(name = "libelle", nullable = false, length = 100)
    private String libelle = "OP GU1";

    /** Groupe de l'écran : {@code BANQUE} (modèle appliqué, opérations bancaires) ou {@code TRANSACTION}. */
    @Column(name = "groupe", nullable = false, length = 20)
    private String groupe = "BANQUE";

    /** Groupe banque : données chargées (null ou OPERATIONS = opérations bancaires, RELEVES = relevés bancaires). */
    @Column(name = "donnees", length = 20)
    private String donnees;

    /**
     * Arborescence des dossiers sous la racine, niveaux séparés par « / » et mois en dernier
     * (ex. {@code PAYS/ENV/MOIS}, {@code ENV/PAYS/DOSSIER:OPERATIONS/MOIS}) ; {@code DOSSIER:<nom>} =
     * dossier au nom fixe. Null : détection automatique.
     */
    @Column(name = "arborescence", length = 500)
    private String arborescence;

    /**
     * Groupe TRANSACTION : {@code BO} (dossier › pays › mois › fichier, déposé dans le sous-dossier bo)
     * ou {@code PARTENAIRE} (dossier › pays › service › environnement › mois › fichier, déposé dans le
     * sous-dossier des fichiers partenaires). Null pour le groupe BANQUE.
     */
    @Column(name = "role_fichiers", length = 20)
    private String roleFichiers;

    /** Job automatique actif. */
    @Column(name = "enabled", nullable = false)
    private Boolean enabled = false;

    /** Heures de lancement HH:mm séparées par des virgules. */
    @Column(name = "heures_execution", nullable = false, length = 200)
    private String heuresExecution = "08:00";

    /** Intervalle de relance en minutes (null ou 0 = pas de relance). */
    @Column(name = "relance_minutes")
    private Integer relanceMinutes;

    /** Heure HH:mm après laquelle on ne relance plus (null = 18:00). */
    @Column(name = "relance_fin", length = 5)
    private String relanceFin;

    /** Jours antérieurs à J re-vérifiés à chaque exécution (0 = J seulement). */
    @Column(name = "rattrapage_jours", nullable = false)
    private Integer rattrapageJours = 7;

    /** Mail après chargement aux utilisateurs des profils destinataires couvrant le pays. */
    @Column(name = "mail_actif", nullable = false)
    private Boolean mailActif = true;

    /** Profils destinataires (identifiants séparés par des virgules ; vide = profils « réconciliation banque »). */
    @Column(name = "mail_profils", length = 500)
    private String mailProfils;

    /** Lien du dossier racine (un sous-dossier par pays). */
    @Column(name = "folder_url", length = 2000)
    private String folderUrl;

    /** Nom du dossier recherché dans le site du lien (vide = OPGU1). */
    @Column(name = "folder_name", length = 200)
    private String folderName;

    /** Texte que le nom du fichier doit contenir en plus de la date du jour (facultatif). */
    @Column(name = "file_pattern", length = 200)
    private String filePattern;

    /** Modèle de traitement automatique appliqué (model_id) ; vide = modèle OPGU1. */
    @Column(name = "model_id", length = 255)
    private String modelId;

    /** Valeur de la colonne ENV si le modèle la déclare sans valeur (facultatif). */
    @Column(name = "env_value", length = 50)
    private String envValue;

    /** Dernier lancement automatique (verrou entre instances partageant la base). */
    @Column(name = "last_auto_run_at")
    private LocalDateTime lastAutoRunAt;

    /** Jour où tous les pays ont été chargés (plus de relance ce jour-là). */
    @Column(name = "complet_le")
    private java.time.LocalDate completLe;

    @Column(name = "last_run_at")
    private LocalDateTime lastRunAt;

    @Column(name = "last_status", length = 20)
    private String lastStatus;

    @Column(name = "last_message", length = 2000)
    private String lastMessage;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    @Column(name = "updated_by")
    private String updatedBy;
}

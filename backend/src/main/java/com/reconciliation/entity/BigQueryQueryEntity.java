package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Requête BigQuery dont le résultat sert de fichier BO dans le Lanceur.
 *
 * <p>Le paramètre nommé {@code @date} (type DATE) reçoit la date de la réconciliation
 * (la veille par défaut). Le fichier produit s'appelle {@code <boFilePrefix>_BQ_<aaaammjj>.csv}
 * pour être reconnu par le modèle BO dont le motif contient ce préfixe (ex. *TRXBO*.csv).</p>
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "bigquery_query")
@Getter
@Setter
// Suppression logique (V50) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `bigquery_query` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class BigQueryQueryEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "libelle", nullable = false, length = 150)
    private String libelle;

    @Column(name = "sql_text", nullable = false, columnDefinition = "TEXT")
    private String sqlText;

    @Column(name = "bo_file_prefix", nullable = false, length = 100)
    private String boFilePrefix;

    /**
     * Modèle de traitement appliqué au résultat avant de le ranger pour la réconciliation
     * (identifiant de l'écran : modelId, sinon identifiant base). Null = fichier brut.
     */
    @Column(name = "model_id", length = 255)
    private String modelId;

    @Column(name = "enabled", nullable = false)
    private Boolean enabled = true;

    /** Onglet « Modèles transaction » où déposer le résultat sur le drive (null = pas de dépôt). */
    @Column(name = "drive_onglet_id")
    private Long driveOngletId;

    /** Pays du dossier de dépôt (vide = fichier global, rangé sous l'environnement). */
    @Column(name = "drive_pays", length = 50)
    private String drivePays;

    /** Environnement du dossier de dépôt (BET, HT…), facultatif. */
    @Column(name = "drive_env", length = 50)
    private String driveEnv;

    /** Service du dossier de dépôt (onglet partenaire, ex. AIRTELGA). */
    @Column(name = "drive_service", length = 100)
    private String driveService;

    /** Dépôt automatique sur le drive après chaque extraction réussie. */
    @Column(name = "drive_auto", nullable = false)
    private Boolean driveAuto = false;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

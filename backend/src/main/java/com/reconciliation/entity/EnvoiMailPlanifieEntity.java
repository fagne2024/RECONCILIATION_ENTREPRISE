package com.reconciliation.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

/**
 * Envoi de mail automatique (Configuration › Envois de mails automatiques) : un rapport produit
 * sur une période relative et envoyé selon une fréquence et une heure. Premier type :
 * {@link #TYPE_RAPPORT_BO_PARTENAIRE} ; {@code parametres} (JSON) porte les filtres du type.
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "envoi_mail_planifie")
@Getter
@Setter
// Suppression logique (V50/V60) : la ligne passe à supprime = 1 et reste restaurable depuis la corbeille (CorbeilleType).
@org.hibernate.annotations.SQLDelete(sql = "UPDATE `envoi_mail_planifie` SET supprime = 1, supprime_le = NOW() WHERE id = ?")
@org.hibernate.annotations.SQLRestriction("supprime = 0")
public class EnvoiMailPlanifieEntity {

    public static final String TYPE_RAPPORT_BO_PARTENAIRE = "RAPPORT_BO_PARTENAIRE";

    public static final String FREQUENCE_QUOTIDIENNE = "QUOTIDIENNE";
    public static final String FREQUENCE_HEBDOMADAIRE = "HEBDOMADAIRE";
    public static final String FREQUENCE_MENSUELLE = "MENSUELLE";

    public static final String PERIODE_VEILLE = "VEILLE";
    public static final String PERIODE_JOUR_MEME = "JOUR_MEME";
    public static final String PERIODE_7_DERNIERS_JOURS = "SEPT_DERNIERS_JOURS";
    public static final String PERIODE_SEMAINE_PRECEDENTE = "SEMAINE_PRECEDENTE";
    public static final String PERIODE_MOIS_EN_COURS = "MOIS_EN_COURS";
    public static final String PERIODE_MOIS_PRECEDENT = "MOIS_PRECEDENT";

    public static final String STATUT_ENVOYE = "ENVOYE";
    public static final String STATUT_VIDE = "VIDE";
    public static final String STATUT_ERREUR = "ERREUR";
    /** Rapport non envoyé : réconciliation pas encore « Validé & clôturé » ; revérifié à intervalle régulier. */
    public static final String STATUT_EN_ATTENTE = "EN_ATTENTE";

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

    @Column(name = "type_envoi", nullable = false, length = 50)
    private String typeEnvoi;

    @Column(name = "actif", nullable = false)
    private Boolean actif = true;

    @Column(name = "frequence", nullable = false, length = 20)
    private String frequence;

    /** Heure d'envoi HH:mm (heure du serveur). */
    @Column(name = "heure_envoi", nullable = false, length = 5)
    private String heureEnvoi;

    /** Jours ISO (1 = lundi … 7 = dimanche) séparés par des virgules : quotidien / hebdomadaire. */
    @Column(name = "jours_semaine", length = 20)
    private String joursSemaine;

    /** Jour du mois (1–28) : mensuel. */
    @Column(name = "jour_mois")
    private Integer jourMois;

    @Column(name = "periode", nullable = false, length = 30)
    private String periode;

    /** Adresses À saisies, séparées par des virgules (vide si seuls des groupes sont visés). */
    @Column(name = "destinataires", nullable = false, columnDefinition = "TEXT")
    private String destinataires;

    /** Adresses Cc, séparées par des virgules. */
    @Column(name = "copie", columnDefinition = "TEXT")
    private String copie;

    /** Groupes de diffusion en À : identifiants séparés par des virgules (membres lus à l'envoi). */
    @Column(name = "groupes_destinataires", length = 500)
    private String groupesDestinataires;

    /** Groupes de diffusion en Cc : identifiants séparés par des virgules. */
    @Column(name = "groupes_copie", length = 500)
    private String groupesCopie;

    @Column(name = "objet", length = 200)
    private String objet;

    @Column(name = "message", columnDefinition = "TEXT")
    private String message;

    /** Filtres du type d'envoi (JSON). */
    @Column(name = "parametres", columnDefinition = "TEXT")
    private String parametres;

    /** Dernier créneau réservé (verrou entre instances, jamais renvoyé deux fois). */
    @Column(name = "dernier_creneau")
    private LocalDateTime dernierCreneau;

    @Column(name = "dernier_envoi_le")
    private LocalDateTime dernierEnvoiLe;

    @Column(name = "dernier_statut", length = 20)
    private String dernierStatut;

    @Column(name = "dernier_message", length = 1000)
    private String dernierMessage;

    /** Début de l'attente de clôture (null : aucun rapport en attente). */
    @Column(name = "attente_depuis")
    private LocalDateTime attenteDepuis;

    /** Jour du créneau en attente (base de la période relative du rapport). */
    @Column(name = "attente_jour")
    private java.time.LocalDate attenteJour;

    /** Dernière vérification / relance du rapport en attente (verrou entre instances). */
    @Column(name = "derniere_relance")
    private LocalDateTime derniereRelance;

    @Column(name = "nb_relances", nullable = false)
    private Integer nbRelances = 0;

    @Column(name = "cree_par", length = 255)
    private String creePar;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}

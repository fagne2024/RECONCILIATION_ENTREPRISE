package com.reconciliation.dto;

import lombok.Data;

import java.util.ArrayList;
import java.util.List;

/**
 * Rapport BO vs Partenaire à mettre en forme (modèle A4) et, pour l'envoi, à adresser par e-mail.
 * Les chiffres sont ceux affichés à l'écran pour les filtres choisis (pays, période, ENV, services) ;
 * le HTML est construit côté serveur (valeurs échappées), jamais fourni par le client.
 */
@Data
public class RapportBoPartenaireEnvoiRequest {

    /** Destinataires principaux (obligatoires pour l'envoi). */
    private List<String> destinataires = new ArrayList<>();
    /** Destinataires en copie. */
    private List<String> copie = new ArrayList<>();
    private String objet;
    /** Message d'introduction placé au-dessus du rapport dans le corps du mail. */
    private String message;

    private String pays;
    private String environnement;
    /** Bornes de la période, format yyyy-MM-dd. */
    private String dateDebut;
    private String dateFin;
    /** Services retenus par le filtre (vide = tous les services du périmètre). */
    private List<String> servicesFiltres = new ArrayList<>();
    /** Clients (codes agence) retenus par le filtre (vide = tous les clients). */
    private List<String> clientsFiltres = new ArrayList<>();
    /**
     * Option « Noms des clients » : les codes agence du filtre Client et du détail par opérateur de
     * jeu sont affichés avec le nom configuré (Configuration › Codes agences), ex. « XBET (RN245) ».
     * Null / false = codes agence seuls.
     */
    private Boolean nomsClients;

    private List<Ligne> lignes = new ArrayList<>();
    /** Détail par opérateur de jeu : client (code agence) × service, nombre et volume. */
    private List<LigneClient> lignesClients = new ArrayList<>();
    private Ligne total;

    /** Transactions correspondantes BO (moteur de réconciliation) ; null = non fournie. */
    private Double correspondancesBo;
    /** Écarts BO / Partenaire de l'en-tête (libellé tel qu'affiché) ; vide = « Non renseigné » dans l'Excel. */
    private String ecartsBoEnTete;
    private String ecartsPartenaireEnTete;
    /** Commentaire saisi sur le rapport (onglet « Infos » de l'Excel). */
    private String commentaire;
    private String pointsVigilance;
    private String actionsConvenues;
    private String prochaineReconciliation;

    /**
     * Opérateur de jeu (code agence) × service, comparé comme le détail par service. {@code nombre} /
     * {@code volume} = côté back-office (ancien format : seuls ces deux champs étaient envoyés).
     */
    @Data
    public static class LigneClient {
        private String client;
        private String service;
        private double nombre;
        private double volume;
        /** Null = ancien format : on reprend {@code nombre} / {@code volume}. */
        private Double boNombre;
        private Double boVolume;
        /** Null = ancien format : partenaire = back-office (écart nul). */
        private Double partenaireNombre;
        private Double partenaireVolume;
        private Double ecartNombre;
        private Double ecartVolume;

        public double bo(boolean volume) {
            Double v = volume ? boVolume : boNombre;
            return v != null ? v : (volume ? this.volume : this.nombre);
        }

        public double partenaire(boolean volume) {
            Double v = volume ? partenaireVolume : partenaireNombre;
            return v != null ? v : bo(volume);
        }

        public double ecart(boolean volume) {
            Double v = volume ? ecartVolume : ecartNombre;
            return v != null ? v : bo(volume) - partenaire(volume);
        }
    }

    @Data
    public static class Ligne {
        private String service;
        private String statut;
        private double boNombre;
        private double boVolume;
        private double partenaireNombre;
        private double partenaireVolume;
        private double ecartNombre;
        private double ecartVolume;
        /** Traitement (libellé brut du moteur, ex. « Terminé ») : colonne C de l'Excel. */
        private String traitement;
        /** Décalages J-1 / J+1, côté BO et côté Partenaire (colonnes I à P de l'Excel). */
        private double decalageJm1BoNombre;
        private double decalageJm1BoVolume;
        private double decalageJm1PartenaireNombre;
        private double decalageJm1PartenaireVolume;
        private double decalageJp1BoNombre;
        private double decalageJp1BoVolume;
        private double decalageJp1PartenaireNombre;
        private double decalageJp1PartenaireVolume;
        /** Taux volume (%) calculé par le moteur ; null = non calculable (volume BO nul). */
        private Double tauxVolume;
    }
}

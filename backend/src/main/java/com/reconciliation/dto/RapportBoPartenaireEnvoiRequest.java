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

    private List<Ligne> lignes = new ArrayList<>();
    /** Détail par opérateur de jeu : client (code agence) × service, nombre et volume. */
    private List<LigneClient> lignesClients = new ArrayList<>();
    private Ligne total;

    private String pointsVigilance;
    private String actionsConvenues;
    private String prochaineReconciliation;

    @Data
    public static class LigneClient {
        private String client;
        private String service;
        private double nombre;
        private double volume;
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
    }
}

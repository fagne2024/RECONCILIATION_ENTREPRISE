package com.reconciliation.corbeille;

import com.reconciliation.entity.*;

import java.util.Arrays;
import java.util.List;
import java.util.Optional;

/**
 * Registre des données métier en suppression logique (migration V50).
 *
 * <p>Chaque entité listée ici porte {@code @SQLDelete} (la suppression passe la
 * ligne à {@code supprime = 1}) et {@code @SQLRestriction("supprime = 0")} (la
 * ligne disparaît de toutes les lectures JPA). La corbeille de l'admin lit et
 * restaure ces lignes en SQL natif, toujours cloisonné par {@code entreprise_id}.
 * {@code CorbeilleTypeTest} vérifie que registre et annotations restent alignés.</p>
 *
 * <p>{@code colonnes} : colonnes affichées dans la corbeille pour reconnaître la
 * ligne (jamais de colonne sensible : mot de passe, secret, contenu de fichier).
 * {@code dependances} : lignes parentes restaurées avec la ligne, pour qu'elle ne
 * réapparaisse pas rattachée à un parent invisible. {@code colonneParent} : arbre
 * (nœuds SOP / guides) : restaurer un nœud restaure aussi ses sous-nœuds supprimés.
 * {@code cleUnicite} : clé métier sans contrainte unique en base, vérifiée avant
 * restauration pour ne pas créer de doublon actif.</p>
 */
public enum CorbeilleType {

    // --- Transactions et suivis -------------------------------------------------
    OPERATION("operation", "operation", OperationEntity.class, Groupe.TRANSACTIONS,
            List.of("type_operation", "date_operation", "code_proprietaire", "service", "montant", "pays", "reference"),
            List.of(new Dependance("compte_id", "compte", "id")), null, List.of()),
    OPERATION_BANCAIRE("operation-bancaire", "operation_bancaire", OperationBancaireEntity.class, Groupe.TRANSACTIONS,
            List.of("date_operation", "pays", "agence", "type_operation", "nom_beneficiaire", "montant", "reference")),
    RELEVE_BANCAIRE("releve-bancaire", "releve_bancaire", ReleveBancaireEntity.class, Groupe.TRANSACTIONS,
            List.of("numero_compte", "date_comptable", "libelle", "debit", "credit", "banque", "pays")),
    TRX_SF("trx-sf", "trx_sf", TrxSfEntity.class, Groupe.TRANSACTIONS,
            List.of("id_transaction", "date_transaction", "agence", "service", "montant", "pays", "statut")),
    IMPACT_OP("impact-op", "impact_op", ImpactOPEntity.class, Groupe.TRANSACTIONS,
            List.of("type_operation", "date_operation", "code_proprietaire", "montant", "numero_trans_gu", "statut")),
    OPPART("oppart", "oppart", OPPARTEntity.class, Groupe.TRANSACTIONS,
            List.of("id_transaction", "client", "type_op", "montant", "date_operation", "pays", "statut")),
    ECART_SOLDE("ecart-solde", "ecart_solde", EcartSoldeEntity.class, Groupe.TRANSACTIONS,
            List.of("id_transaction", "date_transaction", "agence", "service", "montant", "pays", "statut")),
    ECART_BO_SUMMARY("ecart-bo", "ecart_bo_summary", EcartBoSummaryEntity.class, Groupe.TRANSACTIONS,
            List.of("date_transaction", "agence", "service", "pays", "nombre_transactions", "montant_total", "statut")),
    AGENCY_SUMMARY("resume-agence", "agency_summary_entity", AgencySummaryEntity.class, Groupe.TRANSACTIONS,
            List.of("date", "agency", "service", "country", "record_count", "total_volume")),
    RESULT8REC("resultat-reco", "result8rec", Result8RecEntity.class, Groupe.TRANSACTIONS,
            List.of("date", "agency", "service", "country", "env", "total_transactions", "total_volume", "status")),
    SUIVI_COMPENSE_OP("suivi-compense-op", "suivi_compense_op", SuiviCompenseOpEntity.class, Groupe.TRANSACTIONS,
            List.of("date_operation", "code_agence", "banque", "montant", "reference", "service", "pays")),
    SUIVI_ECART("suivi-ecart", "suivi_ecart", SuiviEcartEntity.class, Groupe.TRANSACTIONS,
            List.of("date", "agence", "service", "pays", "montant", "token", "statut")),
    SUIVI_TRX_ANNULER("suivi-trx-annuler", "suivi_trx_annuler", SuiviTrxAnnulerEntity.class, Groupe.TRANSACTIONS,
            List.of("bo_date", "bo_agence", "bo_service", "bo_montant", "bo_token", "bo_pays", "statut")),

    // --- Référentiels -----------------------------------------------------------
    COMPTE("compte", "compte", CompteEntity.class, Groupe.REFERENTIELS,
            List.of("numero_compte", "code_proprietaire", "agence", "pays", "type", "categorie", "solde")),
    SERVICE_REFERENCE("service-reference", "service_reference", ServiceReferenceEntity.class, Groupe.REFERENTIELS,
            List.of("code_reco", "code_service", "service_label", "pays", "service_type", "operateur")),
    FRAIS_TRANSACTION("frais", "frais_transaction", FraisTransactionEntity.class, Groupe.REFERENTIELS,
            List.of("service", "agence", "montant_frais", "type_calcul", "pourcentage", "description")),
    COMMISSION("commission", "commission_transaction", CommissionEntity.class, Groupe.REFERENTIELS,
            List.of("service", "agence", "montant_commission", "type_calcul", "pourcentage", "description")),
    PAYS("pays", "pays", PaysEntity.class, Groupe.REFERENTIELS,
            List.of("code", "nom")),
    CODE_AGENCE_CLIENT("code-agence-client", "code_agence_client", CodeAgenceClientEntity.class, Groupe.REFERENTIELS,
            List.of("code_agence", "nom_client"), List.of(), null, List.of("code_agence")),

    // --- Administration ---------------------------------------------------------
    UTILISATEUR("utilisateur", "user", UserEntity.class, Groupe.ADMINISTRATION,
            List.of("username", "email"),
            List.of(new Dependance("profil_id", "profil", "id")), null, List.of()),
    PROFIL("profil", "profil", ProfilEntity.class, Groupe.ADMINISTRATION,
            List.of("nom", "description")),

    // --- Configuration ----------------------------------------------------------
    MODELE("modele", "auto_processing_models", AutoProcessingModel.class, Groupe.CONFIGURATION,
            List.of("name", "model_id", "file_pattern", "file_type")),
    REGLE_CALCUL("regle-calcul", "calculation_rule", CalculationRuleEntity.class, Groupe.CONFIGURATION,
            List.of("code", "libelle", "module", "sous_module", "type")),
    BIGQUERY_REQUETE("bigquery-requete", "bigquery_query", BigQueryQueryEntity.class, Groupe.CONFIGURATION,
            List.of("libelle", "bo_file_prefix")),
    SHAREPOINT_SOURCE("sharepoint-source", "sharepoint_sync_source", SharepointSyncSourceEntity.class, Groupe.CONFIGURATION,
            List.of("libelle", "url", "file_pattern")),
    SHAREPOINT_ONGLET("sharepoint-onglet", "sharepoint_opgu1_config", SharepointOpGu1ConfigEntity.class, Groupe.CONFIGURATION,
            List.of("libelle", "groupe", "folder_name", "file_pattern")),
    ENVOI_MAIL_PLANIFIE("envoi-mail-planifie", "envoi_mail_planifie", EnvoiMailPlanifieEntity.class, Groupe.CONFIGURATION,
            List.of("libelle", "type_envoi", "frequence", "heure_envoi")),
    PARTENAIRE_RAPPORT("partenaire-rapport", "partenaire_rapport", PartenaireRapportEntity.class, Groupe.CONFIGURATION,
            List.of("nom", "services")),
    GROUPE_MAILING("groupe-mailing", "groupe_mailing", GroupeMailingEntity.class, Groupe.CONFIGURATION,
            List.of("nom", "description")),

    // --- Documentation (arbres SOP / guides et leurs documents) -----------------
    SOP_NOEUD("sop-noeud", "sop_node", SopNodeEntity.class, Groupe.DOCUMENTATION,
            List.of("label", "node_id", "route"),
            List.of(new Dependance("parent_id", "sop-noeud", "id")), "parent_id", List.of()),
    SOP_DOCUMENT("sop-document", "sop_document", SopDocumentEntity.class, Groupe.DOCUMENTATION,
            List.of("node_id", "option_type", "file_name"),
            List.of(new Dependance("node_id", "sop-noeud", "node_id")), null, List.of("node_id", "option_type")),
    GUIDE_NOEUD("guide-noeud", "guide_node", GuideNodeEntity.class, Groupe.DOCUMENTATION,
            List.of("label", "node_id", "route"),
            List.of(new Dependance("parent_id", "guide-noeud", "id")), "parent_id", List.of()),
    GUIDE_DOCUMENT("guide-document", "guide_document", GuideDocumentEntity.class, Groupe.DOCUMENTATION,
            List.of("node_id", "option_type", "file_name"),
            List.of(new Dependance("node_id", "guide-noeud", "node_id")), null, List.of("node_id", "option_type"));

    /** Regroupement d'affichage dans la corbeille. */
    public enum Groupe { TRANSACTIONS, REFERENTIELS, ADMINISTRATION, CONFIGURATION, DOCUMENTATION }

    /**
     * Ligne parente : {@code colonne} de cette table référence {@code colonneCible}
     * de la table du type {@code typeCode}.
     */
    public record Dependance(String colonne, String typeCode, String colonneCible) {}

    private final String code;
    private final String table;
    private final Class<?> entite;
    private final Groupe groupe;
    private final List<String> colonnes;
    private final List<Dependance> dependances;
    private final String colonneParent;
    private final List<String> cleUnicite;

    CorbeilleType(String code, String table, Class<?> entite, Groupe groupe, List<String> colonnes) {
        this(code, table, entite, groupe, colonnes, List.of(), null, List.of());
    }

    CorbeilleType(String code, String table, Class<?> entite, Groupe groupe, List<String> colonnes,
                  List<Dependance> dependances, String colonneParent, List<String> cleUnicite) {
        this.code = code;
        this.table = table;
        this.entite = entite;
        this.groupe = groupe;
        this.colonnes = colonnes;
        this.dependances = dependances;
        this.colonneParent = colonneParent;
        this.cleUnicite = cleUnicite;
    }

    public String code() { return code; }
    public String table() { return table; }
    public Class<?> entite() { return entite; }
    public Groupe groupe() { return groupe; }
    public List<String> colonnes() { return colonnes; }
    public List<Dependance> dependances() { return dependances; }
    public String colonneParent() { return colonneParent; }
    public List<String> cleUnicite() { return cleUnicite; }

    public static Optional<CorbeilleType> parCode(String code) {
        if (code == null) return Optional.empty();
        return Arrays.stream(values()).filter(t -> t.code.equals(code)).findFirst();
    }

    public static Optional<CorbeilleType> parEntite(Class<?> classe) {
        if (classe == null) return Optional.empty();
        return Arrays.stream(values()).filter(t -> t.entite.equals(classe)).findFirst();
    }
}

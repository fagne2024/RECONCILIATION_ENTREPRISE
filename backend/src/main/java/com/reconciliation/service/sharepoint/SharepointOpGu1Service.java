package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.AutoProcessingModel;
import com.reconciliation.entity.BigQueryConfigEntity;
import com.reconciliation.entity.ModelColumnEquivalenceEntity;
import com.reconciliation.entity.SharepointOpGu1ChargementEntity;
import com.reconciliation.entity.SharepointOpGu1ConfigEntity;
import com.reconciliation.entity.SharepointSyncConfigEntity;
import com.reconciliation.entity.SharepointSyncRunEntity;
import com.reconciliation.repository.AutoProcessingModelRepository;
import com.reconciliation.repository.BigQueryConfigRepository;
import com.reconciliation.repository.ColumnProcessingRuleRepository;
import com.reconciliation.repository.ModelColumnEquivalenceRepository;
import com.reconciliation.repository.SharepointOpGu1ChargementRepository;
import com.reconciliation.repository.SharepointOpGu1ConfigRepository;
import com.reconciliation.repository.SharepointSyncConfigRepository;
import com.reconciliation.repository.SharepointSyncRunRepository;
import com.reconciliation.service.EntrepriseWatchFolderService;
import com.reconciliation.service.OperationBancaireImportService;
import com.reconciliation.service.OperationBancaireService;
import com.reconciliation.service.bigquery.BigQueryReconciliationService;
import com.reconciliation.tenant.TenantContext;
import com.reconciliation.util.CountryNormalizationUtil;
import com.reconciliation.util.HeuresLancement;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Synchronisation SharePoint, onglets de chargement (« OP GU1 » et ses copies) : dossier OneDrive /
 * SharePoint avec un sous-dossier par pays. Pour chaque pays, les classeurs Excel dont le nom porte
 * la date du jour sont traités par le modèle de l'onglet (voir {@link OpModelPipeline}) puis :
 * <ul>
 *   <li>modèle bancaire : chargés dans les opérations bancaires par l'import habituel, doublons
 *       écartés (comme le refus du pop-up de l'import manuel) ;</li>
 *   <li>autre modèle (réconciliation) : déposés en CSV dans le dossier surveillé de l'entreprise
 *       (sous-dossier partenaires), prêts pour le Lanceur.</li>
 * </ul>
 *
 * <p>Groupe « Modèles transaction » : rien n'est copié. Les onglets décrivent où sont les fichiers sur le
 * drive (BO : {@code TRXGU1 › pays › environnement › mois › fichier daté}, ou {@code TRXGU1 › environnement ›
 * mois › fichier} pour un fichier global tous pays ; l'ancien rangement {@code pays › mois › environnement}
 * reste lu ; partenaires :
 * {@code PARTENAIRE › pays › service › environnement › mois › fichier ou dossier daté}). Le Lanceur les
 * lit directement ({@link #driveListing}, {@link #driveFileCsv}) sous un nom reconnu par leur modèle. Le
 * job d'un onglet BO vérifie, par pays et par date, que le BO et des fichiers partenaires sont présents
 * (réconciliation « prête ») et prévient par mail avec un lien qui ouvre le Lanceur prêt à réconcilier.</p>
 *
 * <p>Un pays chargé pour une date est mémorisé ({@code sharepoint_opgu1_chargement}) : il n'est plus
 * retraité pour cette date. Une exécution du jour J cherche en priorité les données de la veille (J-1 :
 * le chargement du 5 charge les fichiers datés du 4) et remonte les N jours précédents (rattrapage) : les
 * fichiers d'une date antérieure pas encore chargée pour un pays sont traités à leur tour. Les fichiers déjà
 * datés de J sont chargés en plus s'ils existent ; leur absence n'est pas un manque. Le job lance chaque onglet aux heures configurées, puis le relance toutes les
 * N minutes jusqu'à l'heure de fin tant qu'un pays manque ({@link RelancePlanning}). Les créneaux sont
 * réservés par un UPDATE conditionnel sur {@code last_auto_run_at} (une seule instance).</p>
 *
 * <p>Lancements planifiés et manuels passent par la file {@link SharepointTaches} (arrière-plan, un
 * classeur à la fois) ; les fichiers sont téléchargés sur disque et seule leur première feuille est
 * lue, en flux ({@link ClasseurLeger}).</p>
 */
@Service
@Slf4j
public class SharepointOpGu1Service {

    /** Motif reconnaissant le modèle par défaut (nom, motif de fichier ou identifiant). */
    static final String DEFAULT_MODEL_HINT = "opgu1";

    /** Dossier cherché dans le site du lien quand aucun nom n'est configuré. */
    public static final String DEFAULT_FOLDER_NAME = "OPGU1";

    public static final String DEFAULT_LIBELLE = "OP GU1";

    public static final String STATUS_AUCUN_FICHIER = "AUCUN_FICHIER";
    public static final String STATUS_DEJA_CHARGE = "DEJA_CHARGE";

    public static final String DESTINATION_BANQUE = "BANQUE";
    public static final String DESTINATION_DOSSIER = "DOSSIER_SURVEILLE";
    /** Groupe banque, onglet qui charge des relevés bancaires (ex. OPBANK). */
    public static final String DESTINATION_RELEVES = "RELEVES";
    public static final String DONNEES_RELEVES = "RELEVES";

    public static final String DECLENCHEUR_RELANCE = "RELANCE";

    /** Groupes de l'écran. */
    public static final String GROUPE_BANQUE = "BANQUE";
    public static final String GROUPE_TRANSACTION = "TRANSACTION";

    /** Rôle des fichiers d'un onglet du groupe transaction. */
    public static final String ROLE_BO = "BO";
    public static final String ROLE_PARTENAIRE = "PARTENAIRE";

    /** Destination des onglets du groupe transaction : fichiers lus sur le drive par le Lanceur. */
    public static final String DESTINATION_BO = "DRIVE_BO";
    public static final String DESTINATION_PARTENAIRE_DRIVE = "DRIVE_PARTENAIRE";

    /** Durée de validité d'un lien de fichier du drive proposé au Lanceur. */
    private static final java.time.Duration JETON_DUREE = java.time.Duration.ofHours(12);

    /** Onglets créés par défaut dans le groupe transaction : dossier → rôle. */
    static final List<String[]> TRANSACTION_DEFAUTS = List.of(
            new String[]{"TRXGU1", ROLE_BO}, new String[]{"USSDGU1", ROLE_BO}, new String[]{"PARTENAIRE", ROLE_PARTENAIRE});

    /** Rattrapage : jours antérieurs à J re-vérifiés (défaut et maximum). */
    public static final int DEFAULT_RATTRAPAGE = 7;
    public static final int MAX_RATTRAPAGE = 31;

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter HM = DateTimeFormatter.ofPattern("HH:mm");
    private static final DateTimeFormatter DM = DateTimeFormatter.ofPattern("dd/MM");

    private final SharepointOpGu1ConfigRepository configRepository;
    private final SharepointOpGu1ChargementRepository chargementRepository;
    private final SharepointSyncConfigRepository connexionRepository;
    private final SharepointSyncRunRepository runRepository;
    private final AutoProcessingModelRepository modelRepository;
    private final ModelColumnEquivalenceRepository equivalenceRepository;
    private final ColumnProcessingRuleRepository ruleRepository;
    private final SharepointReleveImport releveImport;
    private final OperationBancaireImportService importService;
    private final EntrepriseWatchFolderService watchFolderService;
    private final BigQueryConfigRepository bigQueryConfigRepository;
    private final GraphClient graph;
    private final OpGu1MailNotifier mailNotifier;
    private final SecretCipher cipher;
    private final JdbcTemplate jdbcTemplate;
    private final SharepointTaches taches;
    private final boolean schedulerEnabled;

    /** Attente au plus d'une lecture interactive (Lanceur) quand une synchronisation lit un classeur. */
    private static final java.time.Duration ATTENTE_LECTURE = java.time.Duration.ofMinutes(3);

    /** Fichiers du drive proposés au Lanceur (jeton → élément), pour ne servir que des fichiers listés. */
    private final Map<String, Jeton> jetons = new ConcurrentHashMap<>();

    private record Jeton(Long entrepriseId, GraphClient.DriveChild item, String nom, java.time.Instant expire) {}

    /** Onglets (id de configuration) en file ou en cours de traitement. */
    private final Set<Long> running = ConcurrentHashMap.newKeySet();

    public SharepointOpGu1Service(SharepointOpGu1ConfigRepository configRepository,
                                  SharepointOpGu1ChargementRepository chargementRepository,
                                  SharepointSyncConfigRepository connexionRepository,
                                  SharepointSyncRunRepository runRepository,
                                  AutoProcessingModelRepository modelRepository,
                                  ModelColumnEquivalenceRepository equivalenceRepository,
                                  ColumnProcessingRuleRepository ruleRepository,
                                  OperationBancaireImportService importService,
                                  EntrepriseWatchFolderService watchFolderService,
                                  BigQueryConfigRepository bigQueryConfigRepository,
                                  GraphClient graph,
                                  OpGu1MailNotifier mailNotifier,
                                  SecretCipher cipher,
                                  JdbcTemplate jdbcTemplate,
                                  SharepointTaches taches,
                                  SharepointReleveImport releveImport,
                                  @Value("${sharepoint.sync.scheduler-enabled:true}") boolean schedulerEnabled) {
        this.configRepository = configRepository;
        this.chargementRepository = chargementRepository;
        this.connexionRepository = connexionRepository;
        this.runRepository = runRepository;
        this.modelRepository = modelRepository;
        this.equivalenceRepository = equivalenceRepository;
        this.ruleRepository = ruleRepository;
        this.importService = importService;
        this.watchFolderService = watchFolderService;
        this.bigQueryConfigRepository = bigQueryConfigRepository;
        this.graph = graph;
        this.mailNotifier = mailNotifier;
        this.cipher = cipher;
        this.jdbcTemplate = jdbcTemplate;
        this.taches = taches;
        this.releveImport = releveImport;
        this.schedulerEnabled = schedulerEnabled;
    }

    // ================================================================ DTO

    public record ConfigView(Long id, String libelle, String groupe, String roleFichiers, String donnees,
                             String arborescence, boolean enabled,
                             String heuresExecution,
                             Integer relanceMinutes, String relanceFin, int rattrapageJours,
                             boolean mailActif, List<Long> mailProfils,
                             String folderUrl, String folderName, String filePattern,
                             String modelId, String modelName, boolean modelBancaire, String destination,
                             String envValue, boolean connexionPrete,
                             LocalDateTime lastAutoRunAt, LocalDateTime prochainLancement, LocalDate completLe,
                             boolean schedulerActif, LocalDateTime lastRunAt, String lastStatus, String lastMessage,
                             LocalDateTime updatedAt, String updatedBy) {}

    public record ConfigRequest(String libelle, String groupe, String roleFichiers, String donnees,
                                String arborescence, Boolean enabled,
                                String heuresExecution, Integer relanceMinutes,
                                String relanceFin, Integer rattrapageJours, Boolean mailActif, List<Long> mailProfils,
                                String folderUrl, String folderName, String filePattern,
                                String modelId, String envValue) {}

    /** Modèle proposé dans la liste de l'écran. */
    public record ModelOption(String modelId, String name, boolean bankModel, boolean parDefaut) {}

    /**
     * Bilan d'un fichier d'un sous-dossier pays. {@code modele} : groupe transaction, modèle du Lanceur
     * qui reconnaît le nom du fichier déposé (null si aucun).
     */
    public record FileReport(String fichier, String fichierUrl, int lignesLues, int lignesRetenues, int chargees,
                             int doublons, int rejetees, List<String> erreurs, String erreur, String depose,
                             String modele) {}

    /**
     * Bilan d'un sous-dossier pays pour une date (OK, ERREUR, AUCUN_FICHIER ou DEJA_CHARGE). La ligne de J
     * porte les dates antérieures du rattrapage restées sans fichier ({@code joursManquants}).
     */
    public record CountryReport(String dossier, String pays, String jour, String status, List<FileReport> fichiers,
                                String message, List<String> joursManquants) {}

    /** Bilan d'une exécution (ou d'un test à blanc). */
    public record RunReport(Long configId, String libelle, String status, String dossier, String jour, String modele,
                            String destination, List<CountryReport> pays, String message, boolean test,
                            List<String> notifications) {}

    // ======================================================== Configuration

    public List<ConfigView> list() {
        List<ConfigView> out = new ArrayList<>();
        for (SharepointOpGu1ConfigEntity c : configRepository.findAllByOrderByIdAsc()) out.add(toView(c));
        return out;
    }

    public ConfigView create(ConfigRequest req, String username) {
        return save(new SharepointOpGu1ConfigEntity(), req, username);
    }

    public ConfigView update(Long id, ConfigRequest req, String username) {
        return save(require(id), req, username);
    }

    /** Copie d'un onglet (désactivée, libellé « … (copie) ») pour l'utiliser avec un autre modèle. */
    public ConfigView duplicate(Long id, String username) {
        SharepointOpGu1ConfigEntity src = require(id);
        SharepointOpGu1ConfigEntity c = new SharepointOpGu1ConfigEntity();
        c.setLibelle(limit(src.getLibelle() + " (copie)", 100));
        c.setGroupe(src.getGroupe());
        c.setRoleFichiers(src.getRoleFichiers());
        c.setEnabled(false);
        c.setHeuresExecution(src.getHeuresExecution());
        c.setRelanceMinutes(src.getRelanceMinutes());
        c.setRelanceFin(src.getRelanceFin());
        c.setRattrapageJours(src.getRattrapageJours());
        c.setMailActif(src.getMailActif());
        c.setMailProfils(src.getMailProfils());
        c.setFolderUrl(src.getFolderUrl());
        c.setFolderName(src.getFolderName());
        c.setFilePattern(src.getFilePattern());
        c.setModelId(src.getModelId());
        c.setDonnees(src.getDonnees());
        c.setArborescence(src.getArborescence());
        c.setEnvValue(src.getEnvValue());
        c.setUpdatedAt(LocalDateTime.now());
        c.setUpdatedBy(trimToNull(username));
        return toView(configRepository.save(c));
    }

    public void delete(Long id) {
        SharepointOpGu1ConfigEntity c = require(id);
        if (running.contains(c.getId())) {
            throw new IllegalStateException("Chargement en cours pour cet onglet : réessayez dans quelques instants.");
        }
        configRepository.delete(c);
    }

    private ConfigView save(SharepointOpGu1ConfigEntity c, ConfigRequest req, String username) {
        if (req == null) throw new IllegalArgumentException("Configuration absente.");
        boolean wasEnabled = Boolean.TRUE.equals(c.getEnabled());
        String oldHeures = c.getHeuresExecution();

        // Le groupe est choisi à la création ; il ne change plus ensuite
        String groupe = c.getId() != null ? groupe(c)
                : GROUPE_TRANSACTION.equalsIgnoreCase(trimToNull(req.groupe())) ? GROUPE_TRANSACTION : GROUPE_BANQUE;
        boolean transaction = GROUPE_TRANSACTION.equals(groupe);
        String role = null;
        if (transaction) {
            role = trimToNull(req.roleFichiers()) == null ? ROLE_BO : req.roleFichiers().trim().toUpperCase(Locale.ROOT);
            if (!ROLE_BO.equals(role) && !ROLE_PARTENAIRE.equals(role)) {
                throw new IllegalArgumentException("Rôle des fichiers inconnu : " + req.roleFichiers());
            }
        }
        String libelle = trimToNull(req.libelle());
        if (libelle == null) libelle = transaction ? (ROLE_PARTENAIRE.equals(role) ? "PARTENAIRE" : "TRXGU1") : DEFAULT_LIBELLE;
        if (libelle.length() > 100) throw new IllegalArgumentException("Nom de l'onglet trop long (100 caractères).");
        String heures = HeuresLancement.normalize(req.heuresExecution());
        Integer relance = req.relanceMinutes() == null || req.relanceMinutes() <= 0 ? null : req.relanceMinutes();
        if (relance != null && !RelancePlanning.INTERVALLES.contains(relance)) {
            throw new IllegalArgumentException("Intervalle de relance non proposé : " + relance + " min.");
        }
        String fin = RelancePlanning.normalizeFin(req.relanceFin());
        int rattrapage = req.rattrapageJours() != null ? req.rattrapageJours()
                : c.getRattrapageJours() != null ? c.getRattrapageJours() : DEFAULT_RATTRAPAGE;
        if (rattrapage < 0 || rattrapage > MAX_RATTRAPAGE) {
            throw new IllegalArgumentException("Rattrapage : entre 0 et " + MAX_RATTRAPAGE + " jours.");
        }
        String url = trimToNull(req.folderUrl());
        String pattern = trimToNull(req.filePattern());
        String folderName = trimToNull(req.folderName());
        if (folderName != null && folderName.length() > 200) throw new IllegalArgumentException("Nom du dossier trop long.");
        // Groupe transaction : pas de modèle appliqué (reconnu par le nom du fichier dans le Lanceur)
        String modelId = transaction ? null : trimToNull(req.modelId());
        String env = transaction ? null : trimToNull(req.envValue());
        if (url != null) {
            if (url.length() > 2000) throw new IllegalArgumentException("Lien du dossier trop long.");
            SharepointLink.parseSite(url); // valide l'hôte *.sharepoint.com
        }
        if (pattern != null && pattern.length() > 200) throw new IllegalArgumentException("Motif du nom trop long.");
        if (env != null && env.length() > 50) throw new IllegalArgumentException("Valeur ENV trop longue.");
        String arborescence = normaliserArborescence(req.arborescence(), ROLE_PARTENAIRE.equals(role));
        if (modelId != null && modelRepository.findByModelId(modelId).isEmpty()) {
            throw new IllegalArgumentException("Modèle introuvable : " + modelId);
        }
        // Onglet partenaire : pas de job (les fichiers sont lus par le Lanceur et par le job des onglets BO)
        boolean enabled = Boolean.TRUE.equals(req.enabled()) && !(transaction && ROLE_PARTENAIRE.equals(role));
        if (enabled && url == null) throw new IllegalArgumentException("Renseignez le lien du site ou du dossier avant d'activer le job.");
        if (enabled && !connexionPrete()) {
            throw new IllegalArgumentException("Renseignez la connexion Microsoft (onglet Suivi OP) avant d'activer le job.");
        }
        c.setLibelle(libelle);
        c.setGroupe(groupe);
        c.setRoleFichiers(role);
        c.setDonnees(!transaction && DONNEES_RELEVES.equalsIgnoreCase(trimToNull(req.donnees())) ? DONNEES_RELEVES : null);
        c.setArborescence(arborescence);
        c.setHeuresExecution(heures);
        c.setRelanceMinutes(relance);
        c.setRelanceFin(fin);
        c.setRattrapageJours(rattrapage);
        if (req.mailActif() != null) c.setMailActif(req.mailActif());
        if (req.mailProfils() != null) {
            String ids = OpGu1MailNotifier.formatIds(req.mailProfils());
            if (ids != null && ids.length() > 500) throw new IllegalArgumentException("Trop de profils destinataires.");
            c.setMailProfils(ids);
        }
        c.setFolderUrl(url);
        c.setFilePattern(pattern);
        c.setFolderName(folderName);
        c.setModelId(modelId);
        c.setEnvValue(env);
        c.setEnabled(enabled);
        // Nouveau planning : il s'applique à partir du prochain créneau (pas de rattrapage immédiat)
        if (enabled && (!wasEnabled || !heures.equals(oldHeures))) {
            c.setLastAutoRunAt(LocalDateTime.now());
        }
        c.setUpdatedAt(LocalDateTime.now());
        c.setUpdatedBy(trimToNull(username));
        return toView(configRepository.save(c));
    }

    /** Modèles proposés (modèles bancaires d'abord) ; le modèle OPGU1 trouvé par défaut est marqué. */
    public List<ModelOption> listModels() {
        AutoProcessingModel def = defaultModel();
        List<ModelOption> out = new ArrayList<>();
        for (AutoProcessingModel m : modelRepository.findAll()) {
            out.add(new ModelOption(m.getModelId(), m.getName(), m.isBankModel(),
                    def != null && def.getModelId().equals(m.getModelId())));
        }
        out.sort(Comparator.comparing((ModelOption o) -> !o.bankModel()).thenComparing(ModelOption::name,
                Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER)));
        return out;
    }

    private ConfigView toView(SharepointOpGu1ConfigEntity c) {
        LocalDateTime next = null;
        if (Boolean.TRUE.equals(c.getEnabled())) {
            try {
                next = HeuresLancement.nextSlot(HeuresLancement.parse(c.getHeuresExecution()), LocalDateTime.now(),
                        c.getLastAutoRunAt());
            } catch (IllegalArgumentException ignored) { }
        }
        boolean transaction = isTransaction(c);
        boolean releves = isReleves(c);
        // Relevés : modèle facultatif (appliqué seulement s'il est choisi)
        AutoProcessingModel model = transaction || (releves && trimToNull(c.getModelId()) == null) ? null
                : resolveModelOrNull(c.getModelId());
        boolean bank = !transaction && (model == null || model.isBankModel());
        String destination = transaction ? (isPartenaire(c) ? DESTINATION_PARTENAIRE_DRIVE : DESTINATION_BO)
                : releves ? DESTINATION_RELEVES : bank ? DESTINATION_BANQUE : DESTINATION_DOSSIER;
        return new ConfigView(c.getId(), c.getLibelle(), groupe(c), c.getRoleFichiers(),
                releves ? DONNEES_RELEVES : null, c.getArborescence(), Boolean.TRUE.equals(c.getEnabled()),
                c.getHeuresExecution(),
                c.getRelanceMinutes(), c.getRelanceFin(), rattrapage(c), !Boolean.FALSE.equals(c.getMailActif()),
                OpGu1MailNotifier.parseIds(c.getMailProfils()), c.getFolderUrl(), c.getFolderName(), c.getFilePattern(),
                c.getModelId(), model == null ? null : model.getName(), bank,
                destination, c.getEnvValue(), connexionPrete(),
                c.getLastAutoRunAt(), next, c.getCompletLe(), schedulerEnabled, c.getLastRunAt(), c.getLastStatus(),
                c.getLastMessage(), c.getUpdatedAt(), c.getUpdatedBy());
    }

    static String groupe(SharepointOpGu1ConfigEntity c) {
        return GROUPE_TRANSACTION.equalsIgnoreCase(c.getGroupe()) ? GROUPE_TRANSACTION : GROUPE_BANQUE;
    }

    static boolean isTransaction(SharepointOpGu1ConfigEntity c) {
        return GROUPE_TRANSACTION.equals(groupe(c));
    }

    /** Onglet du groupe banque qui charge des relevés bancaires (ex. OPBANK). */
    static boolean isReleves(SharepointOpGu1ConfigEntity c) {
        return !isTransaction(c) && DONNEES_RELEVES.equalsIgnoreCase(c.getDonnees());
    }

    static boolean isPartenaire(SharepointOpGu1ConfigEntity c) {
        return isTransaction(c) && ROLE_PARTENAIRE.equalsIgnoreCase(c.getRoleFichiers());
    }

    /**
     * Crée les onglets par défaut du groupe transaction absents (TRXGU1, USSDGU1 : fichiers BO ;
     * PARTENAIRE : fichiers partenaires), désactivés, avec le lien du premier onglet qui en a un.
     */
    public List<ConfigView> createTransactionDefaults(String username) {
        List<SharepointOpGu1ConfigEntity> all = configRepository.findAllByOrderByIdAsc();
        String url = all.stream().map(SharepointOpGu1ConfigEntity::getFolderUrl).filter(u -> trimToNull(u) != null)
                .findFirst().orElse(null);
        List<ConfigView> out = new ArrayList<>();
        for (String[] d : TRANSACTION_DEFAUTS) {
            String dossier = d[0];
            boolean existe = all.stream().anyMatch(c -> isTransaction(c)
                    && dossier.equalsIgnoreCase(c.getFolderName() != null ? c.getFolderName() : c.getLibelle()));
            if (existe) continue;
            SharepointOpGu1ConfigEntity c = new SharepointOpGu1ConfigEntity();
            c.setLibelle(dossier);
            c.setGroupe(GROUPE_TRANSACTION);
            c.setRoleFichiers(d[1]);
            c.setEnabled(false);
            c.setFolderUrl(url);
            c.setFolderName(dossier);
            c.setMailActif(false);
            c.setUpdatedAt(LocalDateTime.now());
            c.setUpdatedBy(trimToNull(username));
            out.add(toView(configRepository.save(c)));
        }
        return out;
    }

    // ============================================================ Enregistrement sur le drive

    /** Destination proposée à l'écran Traitement : onglet du groupe transaction. */
    public record DriveDestination(Long id, String libelle, String roleFichiers, String dossier, boolean lienRenseigne,
                                   List<String> niveaux) {}

    /** Fichier enregistré sur le drive. */
    public record DriveSaveResult(String chemin, String fichier, String webUrl) {}

    private static final String[] MOIS_FR = {"Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août",
            "Septembre", "Octobre", "Novembre", "Décembre"};

    /** Pays d'un fichier BO global (rangé {@code TRXGU1 › environnement › mois}, sans dossier pays). */
    static final String PAYS_GLOBAL = "GLOBAL";

    /** Noms de dossier qui désignent un environnement (liste ENV commune), jamais un pays. */
    private static final Set<String> ENVIRONNEMENTS = Set.of("BET", "HT", "T-E", "TE", "TOTAL", "HUBAO", "TOP20", "GU2", "GU3");

    /** Nom de dossier de mois, quelle que soit l'année (Décembre, DECEMBRE, 202612, 2026-12…). */
    static boolean estDossierMois(String name) {
        if (name == null) return false;
        String n = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .toUpperCase(Locale.ROOT);
        if (n.matches(".*(^|\\D)(19|20)\\d{2}[-_ .]?(0[1-9]|1[0-2])(\\D|$).*")) return true;
        for (String m : MOIS_FR) {
            String mm = java.text.Normalizer.normalize(m, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                    .toUpperCase(Locale.ROOT);
            if (n.matches(".*(^|[^A-Z])" + mm + "([^A-Z]|$).*")) return true;
        }
        return false;
    }

    // ------------------------------------------------ Arborescence configurée de l'onglet

    static final String NIVEAU_PAYS = "PAYS";
    static final String NIVEAU_SERVICE = "SERVICE";
    static final String NIVEAU_ENV = "ENV";
    static final String NIVEAU_MOIS = "MOIS";
    /** Dossier de numéro de compte (opérations bancaires : pays › compte › mois) : n'importe quel nom, sans valeur lue. */
    static final String NIVEAU_COMPTE = "COMPTE";

    /** Préfixe d'un niveau « dossier au nom fixe » ({@code DOSSIER:OPERATIONS}). */
    static final String PREFIXE_DOSSIER = "DOSSIER:";

    /** Caractères refusés dans un nom de dossier SharePoint. */
    private static final java.util.regex.Pattern NOM_DOSSIER_INVALIDE = java.util.regex.Pattern.compile(".*[\\\\/:*?\"<>|#%].*");

    /**
     * Arborescence saisie normalisée ({@code PAYS/ENV/DOSSIER:OPERATIONS/MOIS}) ou null (vide : détection
     * automatique). Niveaux séparés par « / » ou « › » : PAYS, SERVICE, ENV, COMPTE (chacun une fois au plus),
     * MOIS (une fois, ajouté en dernier s'il manque) et des dossiers au nom fixe {@code DOSSIER:<nom>},
     * placés n'importe où (seuls ceux-ci peuvent suivre le mois). Onglet partenaire : PAYS et SERVICE
     * obligatoires.
     */
    static String normaliserArborescence(String saisie, boolean partenaire) {
        String s = trimToNull(saisie);
        if (s == null) return null;
        List<String> niveaux = new ArrayList<>();
        for (String brut : s.split("[/›>]+")) {
            String b = brut.trim();
            if (b.isEmpty()) continue;
            if (b.toUpperCase(Locale.ROOT).startsWith(PREFIXE_DOSSIER)) {
                String nom = b.substring(PREFIXE_DOSSIER.length()).trim();
                if (nom.isEmpty()) throw new IllegalArgumentException("Arborescence : nom de dossier fixe vide.");
                if (nom.length() > 100 || NOM_DOSSIER_INVALIDE.matcher(nom).matches()) {
                    throw new IllegalArgumentException("Arborescence : nom de dossier invalide : " + nom
                            + " (100 caractères, sans \\ / : * ? \" < > | # %).");
                }
                niveaux.add(PREFIXE_DOSSIER + nom);
                continue;
            }
            String t = java.text.Normalizer.normalize(b, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                    .toUpperCase(Locale.ROOT);
            if (t.equals("FICHIER") || t.equals("FICHIERS")) continue;
            String n = switch (t.replaceAll("[^A-Z]", "")) {
                case "PAYS", "COUNTRY" -> NIVEAU_PAYS;
                case "SERVICE", "SERVICES" -> NIVEAU_SERVICE;
                case "ENV", "ENVIRONNEMENT", "ENVIRONMENT" -> NIVEAU_ENV;
                case "MOIS", "MONTH" -> NIVEAU_MOIS;
                case "COMPTE", "COMPTES", "NUMEROCOMPTE", "NUMERODECOMPTE", "ACCOUNT" -> NIVEAU_COMPTE;
                default -> throw new IllegalArgumentException("Niveau d'arborescence inconnu : " + b
                        + " (PAYS, SERVICE, ENV, COMPTE, MOIS, ou DOSSIER:<nom> pour un dossier au nom fixe).");
            };
            if (niveaux.contains(n)) throw new IllegalArgumentException("Niveau d'arborescence en double : " + n + ".");
            niveaux.add(n);
        }
        if (!niveaux.contains(NIVEAU_MOIS)) niveaux.add(NIVEAU_MOIS);
        int mois = niveaux.indexOf(NIVEAU_MOIS);
        if (niveaux.subList(mois + 1, niveaux.size()).stream().anyMatch(n -> dossierFixe(n) == null)) {
            throw new IllegalArgumentException("Arborescence : seuls des dossiers au nom fixe peuvent suivre le mois.");
        }
        if (partenaire && (!niveaux.contains(NIVEAU_PAYS) || !niveaux.contains(NIVEAU_SERVICE))) {
            throw new IllegalArgumentException("Arborescence d'un onglet partenaire : PAYS et SERVICE sont obligatoires.");
        }
        String out = String.join("/", niveaux);
        if (out.length() > 500) throw new IllegalArgumentException("Arborescence trop longue (500 caractères).");
        return out;
    }

    /** Nom du dossier d'un niveau « nom fixe », sinon null. */
    static String dossierFixe(String niveau) {
        return niveau != null && niveau.startsWith(PREFIXE_DOSSIER) ? niveau.substring(PREFIXE_DOSSIER.length()) : null;
    }

    /** Même nom de dossier, sans tenir compte de la casse, des accents ni des espaces autour. */
    static boolean memeNom(String a, String b) {
        if (a == null || b == null) return false;
        java.util.function.UnaryOperator<String> n = x -> java.text.Normalizer.normalize(x.trim(),
                java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "").toUpperCase(Locale.ROOT);
        return n.apply(a).equals(n.apply(b));
    }

    /** Tous les niveaux de l'onglet, mois compris (configurés, sinon rangement par défaut). */
    static List<String> niveauxComplets(SharepointOpGu1ConfigEntity c) {
        String a = trimToNull(c.getArborescence());
        if (a != null) return List.of(a.split("/"));
        return isPartenaire(c) ? List.of(NIVEAU_PAYS, NIVEAU_SERVICE, NIVEAU_ENV, NIVEAU_MOIS)
                : List.of(NIVEAU_PAYS, NIVEAU_ENV, NIVEAU_MOIS);
    }

    /** Niveaux configurés avant le mois (ex. [PAYS, ENV]) ; null si l'onglet est en détection automatique. */
    static List<String> niveauxConfigures(SharepointOpGu1ConfigEntity c) {
        if (trimToNull(c.getArborescence()) == null) return null;
        return niveauxRangement(c);
    }

    /** Niveaux avant le mois utilisés pour ranger un fichier (configurés, sinon rangement par défaut). */
    static List<String> niveauxRangement(SharepointOpGu1ConfigEntity c) {
        List<String> n = niveauxComplets(c);
        return List.copyOf(n.subList(0, n.indexOf(NIVEAU_MOIS)));
    }

    /** Dossiers au nom fixe entre le mois et le fichier (vide par défaut). */
    static List<String> dossiersApresMois(SharepointOpGu1ConfigEntity c) {
        List<String> n = niveauxComplets(c);
        return n.subList(n.indexOf(NIVEAU_MOIS) + 1, n.size()).stream().map(SharepointOpGu1Service::dossierFixe).toList();
    }

    /** Dossier d'environnement (BET, HT, TOTAL…) : à la racine d'un onglet BO, il porte les fichiers globaux. */
    static boolean estDossierEnvironnement(String name) {
        return name != null && ENVIRONNEMENTS.contains(name.trim().toUpperCase(Locale.ROOT));
    }

    /** Onglets du groupe transaction (TRXGU1, USSDGU1, PARTENAIRE…) où un fichier traité peut être rangé. */
    public List<DriveDestination> driveDestinations() {
        List<DriveDestination> out = new ArrayList<>();
        for (SharepointOpGu1ConfigEntity c : configRepository.findAllByOrderByIdAsc()) {
            if (!isTransaction(c)) continue;
            out.add(new DriveDestination(c.getId(), c.getLibelle(), isPartenaire(c) ? ROLE_PARTENAIRE : ROLE_BO,
                    c.getFolderName() != null ? c.getFolderName() : c.getLibelle(), c.getFolderUrl() != null,
                    niveauxComplets(c)));
        }
        return out;
    }

    /**
     * Range un fichier traité dans l'arborescence de l'onglet (dossiers créés s'ils manquent), dans
     * l'ordre configuré ({@link #niveauxRangement}). Par défaut, BO : dossier › pays › environnement ›
     * mois › fichier, ou dossier › environnement › mois › fichier sans pays (fichier global, tous pays) ;
     * partenaire : dossier › pays › service › environnement › mois › fichier. Le nom porte la date (ajoutée sinon), pour être repris par la
     * synchronisation. Un fichier de même nom est remplacé. Le contenu est envoyé en flux depuis
     * {@code content} (fichier temporaire de l'appelant).
     */
    public DriveSaveResult saveToDrive(Long configId, String pays, String service, String env, LocalDate date,
                                       String fileName, Path content) {
        SharepointOpGu1ConfigEntity c = require(configId);
        if (!isTransaction(c)) throw new IllegalArgumentException("Cet onglet n'est pas un onglet « Modèles transaction ».");
        if (c.getFolderUrl() == null) throw new IllegalArgumentException("Lien du site ou du dossier non renseigné pour « " + c.getLibelle() + " ».");
        boolean partenaire = isPartenaire(c);
        String environnement = trimToNull(env);
        String code = trimToNull(pays);
        if (code == null && partenaire) throw new IllegalArgumentException("Choisissez le pays.");
        if (code == null && environnement == null) {
            throw new IllegalArgumentException("Choisissez le pays, ou l'environnement pour un fichier global (tous pays).");
        }
        if (code != null) {
            String normalized = CountryNormalizationUtil.normalizeToCode(code);
            code = limit((normalized == null || normalized.isBlank() ? code : normalized).toUpperCase(Locale.ROOT), 50);
        }
        String svc = trimToNull(service);
        if (partenaire && svc == null) throw new IllegalArgumentException("Choisissez le service (ex. AIRTELGA).");
        if (date == null) throw new IllegalArgumentException("Choisissez la date du fichier.");
        if (content == null || sizeOf(content) == 0) throw new IllegalArgumentException("Fichier vide.");
        String nom = driveFileName(fileName, date);
        for (String part : new String[]{svc, environnement}) {
            if (part != null && (part.length() > 100 || part.matches(".*[\\\\/:*?\"<>|#%].*"))) {
                throw new IllegalArgumentException("Nom de dossier invalide : " + part);
            }
        }

        GraphClient.Credentials creds = credentials();
        GraphClient.DriveChild root = graph.resolveFolder(creds, c.getFolderUrl(),
                c.getFolderName() != null ? c.getFolderName() : c.getLibelle());
        if (!root.folder()) throw new IllegalArgumentException("Le lien ne désigne pas un dossier : " + root.name());
        final String codePays = code;
        YearMonth mois = YearMonth.from(date);
        List<String> chemin = new ArrayList<>(List.of(root.name()));
        GraphClient.DriveChild dossier = root;
        // Niveaux de l'onglet dans l'ordre configuré ; un niveau sans valeur (pays d'un fichier global,
        // environnement non choisi) est sauté
        for (String niveau : niveauxRangement(c)) {
            if (NIVEAU_PAYS.equals(niveau) && codePays != null) {
                // Dossier pays : un dossier d'environnement (BET…) n'est jamais pris pour un pays
                dossier = graph.ensureFolder(creds, dossier, codePays, n -> !estDossierEnvironnement(n)
                        && codePays.equalsIgnoreCase(CountryNormalizationUtil.normalizeToCode(n)));
            } else if (NIVEAU_SERVICE.equals(niveau) && svc != null) {
                dossier = graph.ensureFolder(creds, dossier, svc, null);
            } else if (NIVEAU_ENV.equals(niveau) && environnement != null) {
                dossier = graph.ensureFolder(creds, dossier, environnement, null);
            } else if (dossierFixe(niveau) != null) {
                String fixe = dossierFixe(niveau);
                dossier = graph.ensureFolder(creds, dossier, fixe, n -> memeNom(n, fixe));
            } else {
                continue;
            }
            chemin.add(dossier.name());
        }
        dossier = graph.ensureFolder(creds, dossier, MOIS_FR[mois.getMonthValue() - 1], partenaire
                ? n -> SharepointLink.nameHasMonth(n, mois) && !SharepointLink.nameHasDay(n, date)
                : n -> SharepointLink.nameHasMonth(n, mois));
        chemin.add(dossier.name());
        for (String fixe : dossiersApresMois(c)) {
            dossier = graph.ensureFolder(creds, dossier, fixe, n -> memeNom(n, fixe));
            chemin.add(dossier.name());
        }
        GraphClient.DriveChild depose = graph.upload(creds, dossier, nom, content);
        log.info("Fichier traité rangé sur le drive : {}/{}", String.join("/", chemin), nom);
        return new DriveSaveResult(String.join(" › ", chemin), nom, depose.webUrl());
    }

    private static long sizeOf(Path p) {
        try {
            return Files.size(p);
        } catch (java.io.IOException e) {
            return 0;
        }
    }

    /** Nom du fichier sur le drive : caractères sûrs, date ajoutée ({@code _AAAAMMJJ}) si le nom ne la porte pas. */
    static String driveFileName(String fileName, LocalDate date) {
        String name = trimToNull(fileName) == null ? "fichier.csv" : fileName.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|#%]+", "_");
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : ".csv";
        if (!SharepointLink.nameHasDay(base, date)) base = base + "_" + date.format(YMD);
        return limit(base, 180) + ext;
    }

    private static int rattrapage(SharepointOpGu1ConfigEntity c) {
        Integer n = c.getRattrapageJours();
        return n == null ? DEFAULT_RATTRAPAGE : Math.max(0, Math.min(MAX_RATTRAPAGE, n));
    }

    private boolean connexionPrete() {
        return connexionRepository.findFirstByOrderByIdAsc()
                .map(x -> x.getAzureTenantId() != null && x.getClientId() != null && x.getClientSecretEnc() != null)
                .orElse(false);
    }

    // ============================================================ Historique

    public List<SharepointSyncRunEntity> history(Long id) {
        return runRepository.findTop50ByOngletAndConfigIdOrderByStartedAtDescIdDesc(
                SharepointSyncRunEntity.ONGLET_OPGU1, require(id).getId());
    }

    /** Jour chargé (marqueur « déjà chargé ») d'un pays ou d'une unité, pour un onglet. */
    public record ChargementView(Long id, LocalDate jour, String pays, String fichiers, int lignes, LocalDateTime chargeLe) {}

    /** Derniers marqueurs « déjà chargé » de l'onglet (300 au plus), du jour le plus récent au plus ancien. */
    public List<ChargementView> chargements(Long id) {
        SharepointOpGu1ConfigEntity c = require(id);
        return chargementRepository.findTop300ByConfigIdOrderByJourDescPaysAsc(c.getId()).stream()
                .map(l -> new ChargementView(l.getId(), l.getJour(), l.getPays(), l.getFichiers(),
                        l.getLignes() == null ? 0 : l.getLignes(), l.getChargeLe()))
                .toList();
    }

    /**
     * Supprime des marqueurs « déjà chargé » (synchronisation mal passée) : la prochaine exécution, ou
     * un lancement manuel sur la date, retraite ces jours. Les lignes déjà chargées restent en base et
     * seront écartées comme doublons. L'indicateur « complet » de l'onglet est remis à zéro pour que les
     * relances reprennent. Refusé pendant un chargement de l'onglet.
     */
    public int supprimerChargements(Long id, List<Long> ids, String username) {
        SharepointOpGu1ConfigEntity c = require(id);
        if (ids == null || ids.isEmpty()) throw new IllegalArgumentException("Aucun jour chargé sélectionné.");
        if (running.contains(c.getId())) {
            throw new IllegalStateException("Chargement en cours pour cet onglet : réessayez dans quelques instants.");
        }
        List<SharepointOpGu1ChargementEntity> found = chargementRepository.findByConfigIdAndIdIn(c.getId(), ids);
        if (found.isEmpty()) throw new NoSuchElementException("Jours chargés introuvables pour cet onglet.");
        chargementRepository.deleteAll(found);
        if (c.getCompletLe() != null) {
            c.setCompletLe(null);
            configRepository.save(c);
        }
        log.info("Synchronisation SharePoint « {} » : {} marqueur(s) « déjà chargé » supprimé(s) par {} ({})",
                c.getLibelle(), found.size(), username,
                String.join(", ", found.stream().map(l -> l.getJour() + " " + l.getPays()).toList()));
        return found.size();
    }

    // ============================================================ Exécution

    /**
     * Test à blanc en arrière-plan pour une date choisie (null = aujourd'hui), avec le rattrapage
     * avant cette date : fichiers trouvés et lignes retenues par le modèle, rien n'est chargé. Le
     * bilan ({@link RunReport}) est le résultat de la tâche.
     */
    public SharepointTaches.Vue lancerTest(Long id, LocalDate date, String username) {
        LocalDate day = jourChoisi(date);
        SharepointOpGu1ConfigEntity c = require(id);
        GraphClient.Credentials creds = credentials();
        return taches.soumettre("Test « " + c.getLibelle() + " »", username,
                () -> process(c, creds, true, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, null, day));
    }

    /** Date choisie à l'écran : aujourd'hui par défaut, jamais dans le futur. */
    static LocalDate jourChoisi(LocalDate date) {
        LocalDate today = LocalDate.now();
        if (date == null) return today;
        if (date.isAfter(today)) throw new IllegalArgumentException("La date choisie ne peut pas être dans le futur.");
        return date;
    }

    /**
     * Lancement manuel en arrière-plan pour une date choisie (null = aujourd'hui), avec le rattrapage
     * avant cette date ; les pays déjà chargés sont passés. Le bilan ({@link RunReport}) est le
     * résultat de la tâche.
     *
     * @throws IllegalStateException si l'onglet est déjà en file ou en cours de traitement
     */
    public SharepointTaches.Vue lancerExecution(Long id, String username, LocalDate date) {
        LocalDate day = jourChoisi(date);
        SharepointOpGu1ConfigEntity c = require(id);
        if (!running.add(c.getId())) {
            throw new IllegalStateException("Un chargement est déjà en cours pour cet onglet, réessayez dans quelques instants.");
        }
        try {
            GraphClient.Credentials creds = credentials();
            return taches.soumettre("Chargement « " + c.getLibelle() + " »", username, () -> {
                try {
                    return process(c, creds, false, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, username, day);
                } finally {
                    running.remove(c.getId());
                }
            });
        } catch (RuntimeException e) {
            running.remove(c.getId());
            throw e;
        }
    }

    /** Lancement planifié (créneau ou relance) d'un onglet, dans le contexte de son entreprise. */
    void runScheduled(Long configId, boolean relance) {
        if (!running.add(configId)) {
            log.info("Chargement SharePoint (onglet {}) : déjà en cours, créneau ignoré", configId);
            return;
        }
        try {
            SharepointOpGu1ConfigEntity c = configRepository.findById(configId).orElse(null);
            if (c == null) return;
            String declencheur = relance ? DECLENCHEUR_RELANCE : SharepointSyncRunEntity.DECLENCHEUR_AUTO;
            GraphClient.Credentials creds;
            try {
                creds = credentials();
            } catch (RuntimeException e) {
                log.warn("Chargement SharePoint « {} » : {}", c.getLibelle(), e.getMessage());
                saveRun(c, declencheur, "job planifié", LocalDateTime.now(), null,
                        SharepointSyncRunEntity.STATUS_ERREUR, 0, 0, 0, e.getMessage());
                return;
            }
            RunReport r = process(c, creds, false, declencheur, "job planifié", LocalDate.now());
            log.info("Chargement SharePoint « {} »{} : {} — {}", c.getLibelle(), relance ? " (relance)" : "",
                    r.status(), r.message());
        } finally {
            running.remove(configId);
        }
    }

    private RunReport process(SharepointOpGu1ConfigEntity c, GraphClient.Credentials creds, boolean dryRun,
                              String declencheur, String username, LocalDate day) {
        LocalDateTime start = LocalDateTime.now();
        List<CountryReport> countries = new ArrayList<>();
        List<String> notifications = new ArrayList<>();
        String status = SharepointSyncRunEntity.STATUS_OK;
        String message;
        String dossier = null;
        String modelName = null;
        String destination = null;
        boolean transaction = isTransaction(c);
        boolean banque = false;
        try {
            AutoProcessingModel model = null;
            List<OpModelPipeline.Equivalence> equivalences = new ArrayList<>();
            List<OpModelPipeline.RowFilter> filters = List.of();
            Set<String> expected = new LinkedHashSet<>();
            List<AutoProcessingModel> recognizers = List.of();
            if (transaction) {
                // Rien n'est copié : fichiers listés, modèle reconnu par le nom proposé au Lanceur
                destination = isPartenaire(c) ? DESTINATION_PARTENAIRE_DRIVE : DESTINATION_BO;
                recognizers = recognizers(isPartenaire(c));
            } else if (isReleves(c) && trimToNull(c.getModelId()) == null) {
                // Relevés sans modèle : le fichier est lu tel quel par l'import des relevés
                destination = DESTINATION_RELEVES;
                banque = true;
            } else {
            model = resolveModel(c.getModelId());
            modelName = model.getName();
            banque = model.isBankModel() || isReleves(c);
            destination = isReleves(c) ? DESTINATION_RELEVES : model.isBankModel() ? DESTINATION_BANQUE : DESTINATION_DOSSIER;
            Map<String, Object> pre = model.getPreProcessingConfig();
            int rules = ruleRepository.findByAutoProcessingModelIdOrderByRuleOrderAsc(model.getId()).size();
            List<String> unsupported = OpModelPipeline.unsupportedSteps(pre, rules);
            if (!unsupported.isEmpty()) {
                throw new IllegalArgumentException("Le modèle « " + model.getName() + " » utilise des étapes non reprises par "
                        + "le chargement automatique (" + String.join(", ", unsupported) + ") : utilisez le traitement "
                        + "automatique de l'écran pour ce modèle.");
            }
            // Même ordre que l'écran (liste de l'API, triée par nom de colonne)
            for (ModelColumnEquivalenceEntity e : equivalenceRepository.findByModelIdOrderByColumnNameAsc(model.getModelId())) {
                equivalences.add(new OpModelPipeline.Equivalence(e.getColumnName(), e.getEquivalents(), e.getConditions()));
            }
            filters = OpModelPipeline.rowFilters(pre);
            for (OpModelPipeline.Equivalence e : equivalences) {
                expected.add(e.columnName());
                if (e.equivalents() != null) expected.addAll(e.equivalents());
            }
            filters.forEach(f -> expected.add(f.column()));
            }

            if (c.getFolderUrl() == null) throw new IllegalArgumentException("Lien du site ou du dossier non renseigné.");
            GraphClient.DriveChild root = graph.resolveFolder(creds, c.getFolderUrl(),
                    c.getFolderName() != null ? c.getFolderName() : DEFAULT_FOLDER_NAME);
            if (!root.folder()) throw new IllegalArgumentException("Le lien ne désigne pas un dossier : " + root.name());
            dossier = root.name();
            List<GraphClient.DriveChild> subfolders = graph.listChildren(creds, root.driveId(), root.itemId()).stream()
                    .filter(GraphClient.DriveChild::folder)
                    .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER))
                    .toList();
            if (subfolders.isEmpty()) {
                throw new IllegalArgumentException("Aucun sous-dossier pays dans « " + root.name() + " ».");
            }
            // Au moins J-1 : la veille est la date cherchée en priorité (jourCible)
            int rattrapage = Math.max(1, rattrapage(c));
            // Pays déjà chargés de J-N à J (clé jour|pays)
            Map<String, SharepointOpGu1ChargementEntity> loaded = new HashMap<>();
            for (SharepointOpGu1ChargementEntity l
                    : chargementRepository.findByConfigIdAndJourBetween(c.getId(), day.minusDays(rattrapage), day)) {
                loaded.put(loadedKey(l.getJour(), l.getPays()), l);
            }
            Context ctx = new Context(c, creds, model, equivalences, filters, expected, day, rattrapage, dryRun,
                    transaction, root.name(), recognizers, new HashMap<>(), false, new ArrayList<>(), new HashMap<>());
            List<String> niveaux = niveauxConfigures(c);
            if (niveaux != null) {
                for (Unit unit : unitsConfigurees(ctx, root, niveaux, null)) {
                    countries.addAll(processCountry(ctx, unit, loaded));
                }
            } else {
                for (GraphClient.DriveChild folder : subfolders) {
                    for (Unit unit : units(ctx, folder)) {
                        countries.addAll(processCountry(ctx, unit, loaded));
                    }
                }
            }
            if (countries.stream().anyMatch(r -> SharepointSyncRunEntity.STATUS_ERREUR.equals(r.status()))) {
                status = SharepointSyncRunEntity.STATUS_ERREUR;
            }
            if (!dryRun && countries.stream().allMatch(r -> STATUS_DEJA_CHARGE.equals(r.status())
                    || SharepointSyncRunEntity.STATUS_OK.equals(r.status()))) {
                // Seul un lancement du jour arrête les relances (veille chargée pour tous les pays ;
                // J absent n'est pas un manque) : un lancement sur une date passée ne marque rien
                if (day.equals(LocalDate.now())) c.setCompletLe(day);
            }
            message = summary(countries, jourCible(day), dryRun);
            if (!dryRun) {
                if (!transaction) {
                    notifications.addAll(mailNotifier.notify(c, modelName, banque, countries));
                } else if (!isPartenaire(c)) {
                    notifications.addAll(mailNotifier.notifyPret(c, countries));
                }
                if (!notifications.isEmpty()) message = message + " ; " + String.join(" ", notifications);
            }
        } catch (Exception e) {
            status = SharepointSyncRunEntity.STATUS_ERREUR;
            message = e instanceof GraphClient.GraphException || e instanceof IllegalArgumentException
                    ? e.getMessage()
                    : "Erreur inattendue : " + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " (" + e.getMessage() + ")" : "");
            if (!(e instanceof GraphClient.GraphException) && !(e instanceof IllegalArgumentException)) {
                log.error("Chargement SharePoint « {} » : {}", c.getLibelle(), e.getMessage(), e);
            }
        }

        if (!dryRun) {
            c.setLastRunAt(LocalDateTime.now());
            c.setLastStatus(status);
            c.setLastMessage(limit(message, 2000));
            configRepository.save(c);
            boolean somethingNew = countries.stream().anyMatch(r -> SharepointSyncRunEntity.STATUS_OK.equals(r.status())
                    && !r.fichiers().isEmpty());
            // Relance sans nouveauté (fichiers toujours absents) : pas d'entrée d'historique
            if (!DECLENCHEUR_RELANCE.equals(declencheur) || somethingNew
                    || SharepointSyncRunEntity.STATUS_ERREUR.equals(status)) {
                List<String> files = new ArrayList<>();
                countries.stream().filter(r -> !STATUS_DEJA_CHARGE.equals(r.status()))
                        .forEach(r -> r.fichiers().forEach(f -> files.add(f.fichier())));
                List<FileReport> all = countries.stream().filter(r -> !STATUS_DEJA_CHARGE.equals(r.status()))
                        .flatMap(r -> r.fichiers().stream()).toList();
                saveRun(c, declencheur, username, start, files.isEmpty() ? null : String.join(", ", files), status,
                        all.stream().mapToInt(FileReport::lignesRetenues).sum(),
                        all.stream().mapToInt(FileReport::chargees).sum(),
                        all.stream().mapToInt(FileReport::doublons).sum(),
                        message);
            }
        }
        return new RunReport(c.getId(), c.getLibelle(), status, dossier, jourCible(day).toString(), modelName, destination,
                countries, message, dryRun, notifications);
    }

    /** Paramètres communs d'une exécution. */
    private record Context(SharepointOpGu1ConfigEntity config, GraphClient.Credentials creds, AutoProcessingModel model,
                           List<OpModelPipeline.Equivalence> equivalences, List<OpModelPipeline.RowFilter> filters,
                           Set<String> expected, LocalDate day, int rattrapage, boolean dryRun,
                           boolean transaction, String racine, List<AutoProcessingModel> recognizers,
                           Map<String, String> envParFichier, boolean listing, List<Listed> listes,
                           Map<String, List<Listed>> partenaires, Map<String, String> compteParFichier) {
        /** Contexte sans numéro de compte lu dans les dossiers (rempli par {@link #collecter}). */
        Context(SharepointOpGu1ConfigEntity config, GraphClient.Credentials creds, AutoProcessingModel model,
                List<OpModelPipeline.Equivalence> equivalences, List<OpModelPipeline.RowFilter> filters,
                Set<String> expected, LocalDate day, int rattrapage, boolean dryRun,
                boolean transaction, String racine, List<AutoProcessingModel> recognizers,
                Map<String, String> envParFichier, boolean listing, List<Listed> listes,
                Map<String, List<Listed>> partenaires) {
            this(config, creds, model, equivalences, filters, expected, day, rattrapage, dryRun, transaction, racine,
                    recognizers, envParFichier, listing, listes, partenaires, new HashMap<>());
        }
    }

    /** Fichier (ou dossier daté) du drive trouvé pour une date, avec le nom proposé au Lanceur. */
    record Listed(Unit unit, LocalDate jour, GraphClient.DriveChild item, String env, String nomLanceur, String modele) {}

    /**
     * Dossier traité : un pays (groupe banque, onglet BO) ou, pour un onglet partenaire, un
     * environnement d'un service d'un pays ({@code GA › AIRTELGA › BET}).
     *
     * @param cle     clé mémorisée « déjà chargé » (code pays, ou pays/service/environnement)
     * @param libelle libellé du rapport (nom du dossier pays, ou chemin pays / service / environnement)
     */
    record Unit(GraphClient.DriveChild folder, String code, String cle, String libelle, String service, String env,
                List<String> reste) {
        /** Unité de la détection automatique (pas d'arborescence configurée). */
        Unit(GraphClient.DriveChild folder, String code, String cle, String libelle, String service, String env) {
            this(folder, code, cle, libelle, service, env, null);
        }
    }

    /** Valeurs déjà lues en descendant l'arborescence configurée. */
    private record Descente(GraphClient.DriveChild pays, String service, String env, List<String> chemin) {
        Descente avec(GraphClient.DriveChild dossier, String niveau) {
            List<String> c = new ArrayList<>(chemin);
            c.add(dossier.name());
            return new Descente(NIVEAU_PAYS.equals(niveau) ? dossier : pays,
                    NIVEAU_SERVICE.equals(niveau) ? dossier.name().trim() : service,
                    NIVEAU_ENV.equals(niveau) ? dossier.name().trim() : env, c);
        }
    }

    /**
     * Dossiers traités d'un onglet à arborescence configurée, depuis la racine. Une unité s'arrête au
     * pays (les niveaux suivants sont parcourus avec les mois, {@link Unit#reste()}) ; un onglet
     * partenaire, ou sans niveau pays, va jusqu'au dernier niveau avant le mois. Pays facultatif hors
     * partenaire : un dossier d'environnement à la place du pays, ou des fichiers / dossiers de mois au
     * niveau du pays, forment le fichier global (code GLOBAL, pays lus dans le fichier).
     * {@code filtrePays} : seulement ce pays (et les fichiers globaux).
     */
    private List<Unit> unitsConfigurees(Context ctx, GraphClient.DriveChild root, List<String> niveaux, String filtrePays) {
        boolean partenaire = isPartenaire(ctx.config());
        int prefixe = !partenaire && niveaux.contains(NIVEAU_PAYS) ? niveaux.indexOf(NIVEAU_PAYS) + 1 : niveaux.size();
        List<Unit> out = new ArrayList<>();
        descendre(ctx, root, niveaux, prefixe, 0, new Descente(null, null, null, List.of()), filtrePays, out);
        return out;
    }

    private void descendre(Context ctx, GraphClient.DriveChild dossier, List<String> niveaux, int prefixe, int idx,
                           Descente d, String filtrePays, List<Unit> out) {
        if (idx >= prefixe) {
            out.add(uniteConfiguree(ctx, dossier, d, niveaux.subList(idx, niveaux.size())));
            return;
        }
        String niveau = niveaux.get(idx);
        boolean partenaire = isPartenaire(ctx.config());
        boolean paysFacultatif = NIVEAU_PAYS.equals(niveau) && !partenaire;
        String suivant = idx + 1 < niveaux.size() ? niveaux.get(idx + 1) : null;
        String fixe = dossierFixe(niveau);
        List<GraphClient.DriveChild> enfants = graph.listChildren(ctx.creds(), dossier.driveId(), dossier.itemId());
        List<GraphClient.DriveChild> valeurs = new ArrayList<>();
        int sautes = 0;
        boolean contenu = false;
        for (GraphClient.DriveChild e : enfants.stream()
                .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER)).toList()) {
            if (!e.folder()) {
                contenu = true;
                continue;
            }
            if (estDossierMois(e.name()) || estMoisFenetre(ctx, e.name())) {
                contenu = true;
                continue;
            }
            if (paysFacultatif && suivant != null && (NIVEAU_ENV.equals(suivant) ? estDossierEnvironnement(e.name())
                    : memeNom(e.name(), dossierFixe(suivant)))) {
                // Pas de dossier pays : le dossier est le niveau suivant (environnement, dossier fixe)
                // d'un fichier global
                sautes++;
                descendre(ctx, e, niveaux, prefixe, idx + 2, d.avec(e, suivant), filtrePays, out);
                continue;
            }
            if (fixe != null && !memeNom(e.name(), fixe)) continue;
            if (NIVEAU_PAYS.equals(niveau) && filtrePays != null && !filtrePays.equalsIgnoreCase(countryCode(e))) continue;
            valeurs.add(e);
        }
        if (paysFacultatif && (contenu || (valeurs.isEmpty() && sautes == 0 && filtrePays == null))) {
            // Fichiers ou mois au niveau du pays : fichier global. Seuls ses fichiers et dossiers de mois
            // sont lus (les dossiers d'environnement ont leur propre unité, les autres sont des pays).
            out.add(uniteConfiguree(ctx, dossier, d, List.of()));
        } else if (!paysFacultatif && valeurs.isEmpty() && (filtrePays == null || !NIVEAU_PAYS.equals(niveau))) {
            // Niveau sans sous-dossier (ex. service sans environnement) : le dossier est traité lui-même
            out.add(uniteConfiguree(ctx, dossier, d, niveaux.subList(prefixe, niveaux.size())));
        }
        for (GraphClient.DriveChild v : valeurs) {
            descendre(ctx, v, niveaux, prefixe, idx + 1, d.avec(v, niveau), filtrePays, out);
        }
    }

    private Unit uniteConfiguree(Context ctx, GraphClient.DriveChild dossier, Descente d, List<String> reste) {
        boolean partenaire = isPartenaire(ctx.config());
        String code = d.pays() != null ? countryCode(d.pays()) : PAYS_GLOBAL;
        // Clés « déjà chargé » identiques à la détection automatique (GA, GA/BET, GLOBAL/BET, GA/AIRTELGA/BET)
        List<String> cle = new ArrayList<>(List.of(code));
        if (d.service() != null) cle.add(d.service());
        if (d.env() != null) cle.add(partenaire ? d.env() : d.env().toUpperCase(Locale.ROOT));
        String libelle = d.chemin().isEmpty() ? dossier.name() : String.join(" / ", d.chemin());
        if (d.pays() == null && !partenaire) libelle += " (global)";
        return new Unit(dossier, code, limit(String.join("/", cle), 150), libelle, d.service(), d.env(), List.copyOf(reste));
    }

    /** Nom de dossier d'un mois de la période traitée. */
    private static boolean estMoisFenetre(Context ctx, String name) {
        for (int i = ctx.rattrapage(); i >= 0; i--) {
            if (SharepointLink.nameHasMonth(name, YearMonth.from(ctx.day().minusDays(i)))) return true;
        }
        return false;
    }

    /**
     * Arborescence configurée, sous une unité : niveaux restants ({@code reste}, ex. [ENV]) puis mois.
     * Fichiers du dossier et des dossiers des mois de la période ; l'environnement vient du dossier ENV,
     * le numéro de compte du dossier COMPTE ({@code OPBANK › BF › 101090015544 › Décembre}).
     */
    private void collecter(Context ctx, GraphClient.DriveChild dossier, List<String> reste, String env, String compte,
                           Set<YearMonth> months, YearMonth currentMonth, List<LocalDate> datesDossiers,
                           List<GraphClient.DriveChild> candidates, List<String> monthFolders, List<String> otherFolders,
                           String prefixe) {
        boolean envFichier = env != null && !isPartenaire(ctx.config());
        for (GraphClient.DriveChild f : graph.listChildren(ctx.creds(), dossier.driveId(), dossier.itemId())) {
            if (!f.folder()) {
                candidates.add(f);
                if (envFichier) ctx.envParFichier().putIfAbsent(f.itemId(), env);
                if (compte != null) ctx.compteParFichier().putIfAbsent(f.itemId(), compte);
                continue;
            }
            if (datesDossiers.stream().anyMatch(d -> SharepointLink.nameHasDay(f.name(), d))) {
                candidates.add(f); // partenaire : dossier daté, lot de fichiers à compiler
                continue;
            }
            if (months.stream().anyMatch(m -> SharepointLink.nameHasMonth(f.name(), m))) {
                // Dossiers au nom fixe entre le mois et le fichier (ex. Décembre › OPERATIONS)
                List<GraphClient.DriveChild> fins = List.of(f);
                String chemin = f.name();
                for (String fixe : dossiersApresMois(ctx.config())) {
                    List<GraphClient.DriveChild> suite = new ArrayList<>();
                    for (GraphClient.DriveChild x : fins) {
                        graph.listChildren(ctx.creds(), x.driveId(), x.itemId()).stream()
                                .filter(y -> y.folder() && memeNom(y.name(), fixe)).forEach(suite::add);
                    }
                    fins = suite;
                    chemin += "/" + fixe;
                }
                if (SharepointLink.nameHasMonth(f.name(), currentMonth)) monthFolders.add(prefixe + chemin);
                for (GraphClient.DriveChild fin : fins) {
                    for (GraphClient.DriveChild g : graph.listChildren(ctx.creds(), fin.driveId(), fin.itemId())) {
                        candidates.add(g); // dossier daté d'un partenaire : retenu par le filtre des dates
                        if (envFichier && !g.folder()) ctx.envParFichier().putIfAbsent(g.itemId(), env);
                        if (compte != null && !g.folder()) ctx.compteParFichier().putIfAbsent(g.itemId(), compte);
                    }
                }
                continue;
            }
            if (!reste.isEmpty() && !estDossierMois(f.name())
                    && (dossierFixe(reste.get(0)) == null || memeNom(f.name(), dossierFixe(reste.get(0))))) {
                String niveau = reste.get(0);
                collecter(ctx, f, reste.subList(1, reste.size()), NIVEAU_ENV.equals(niveau) ? f.name().trim() : env,
                        NIVEAU_COMPTE.equals(niveau) ? f.name().trim() : compte, months, currentMonth, datesDossiers, candidates, monthFolders, otherFolders, prefixe + f.name() + "/");
            } else {
                otherFolders.add(prefixe + f.name());
            }
        }
    }

    /** Code pays d'un sous-dossier (SN, SENEGAL → SN). */
    private static String countryCode(GraphClient.DriveChild folder) {
        String code = CountryNormalizationUtil.normalizeToCode(folder.name());
        if (code == null || code.isBlank()) code = folder.name().trim().toUpperCase(Locale.ROOT);
        return limit(code, 50);
    }

    /**
     * Dossiers à traiter sous un sous-dossier pays. Onglet partenaire : un par environnement de chaque
     * service (sous-dossiers qui ne sont pas des mois) ; un service sans sous-dossier d'environnement
     * est traité lui-même (environnement vide).
     */
    private List<Unit> units(Context ctx, GraphClient.DriveChild paysFolder) {
        if (ctx.transaction() && !isPartenaire(ctx.config()) && estDossierEnvironnement(paysFolder.name())) {
            // Onglet BO, dossier d'environnement à la racine (TRXGU1 › BET › mois) : fichier global, tous pays
            String env = paysFolder.name().trim();
            return List.of(new Unit(paysFolder, PAYS_GLOBAL, limit(PAYS_GLOBAL + "/" + env.toUpperCase(Locale.ROOT), 150),
                    env + " (global)", null, env));
        }
        if (!ctx.transaction() && estDossierEnvironnement(paysFolder.name())) {
            // Groupe banque (ex. OPGU1 › BET › GA › mois) : un pays par sous-dossier ; le dossier
            // d'environnement lui-même porte les fichiers globaux (OPGU1 › BET › mois, pays dans le fichier)
            String env = paysFolder.name().trim();
            String envCle = env.toUpperCase(Locale.ROOT);
            List<Unit> out = new ArrayList<>();
            // Sous-dossiers pays (un mois hors période, ex. « Octobre », n'est pas un pays)
            List<GraphClient.DriveChild> paysEnv = subfoldersNotMonths(ctx, paysFolder).stream()
                    .filter(f -> !estDossierMois(f.name())).toList();
            // Global seulement s'il a des fichiers ou un dossier de mois (sinon « manquant » chaque jour)
            boolean global = graph.listChildren(ctx.creds(), paysFolder.driveId(), paysFolder.itemId()).stream()
                    .anyMatch(f -> !f.folder() || paysEnv.stream().noneMatch(p -> p.itemId().equals(f.itemId())));
            if (global || paysEnv.isEmpty()) {
                out.add(new Unit(paysFolder, PAYS_GLOBAL, limit(PAYS_GLOBAL + "/" + envCle, 150), env + " (global)", null, env));
            }
            for (GraphClient.DriveChild pays : paysEnv) {
                String code = countryCode(pays);
                out.add(new Unit(pays, code, limit(code + "/" + envCle, 150), env + " / " + pays.name(), null, env));
            }
            return out;
        }
        String code = countryCode(paysFolder);
        if (!ctx.transaction() || !isPartenaire(ctx.config())) {
            return List.of(new Unit(paysFolder, code, code, paysFolder.name(), null, null));
        }
        List<Unit> out = new ArrayList<>();
        for (GraphClient.DriveChild service : subfoldersNotMonths(ctx, paysFolder)) {
            List<GraphClient.DriveChild> envs = subfoldersNotMonths(ctx, service);
            if (envs.isEmpty()) {
                out.add(new Unit(service, code, limit(code + "/" + service.name(), 150),
                        paysFolder.name() + " / " + service.name(), service.name(), null));
                continue;
            }
            for (GraphClient.DriveChild env : envs) {
                out.add(new Unit(env, code, limit(code + "/" + service.name() + "/" + env.name(), 150),
                        paysFolder.name() + " / " + service.name() + " / " + env.name(), service.name(), env.name()));
            }
        }
        if (out.isEmpty()) {
            // Pays sans service : signalé comme un dossier vide
            out.add(new Unit(paysFolder, code, code, paysFolder.name(), null, null));
        }
        return out;
    }

    /** Sous-dossiers qui ne désignent aucun mois de la période traitée (services, environnements). */
    private List<GraphClient.DriveChild> subfoldersNotMonths(Context ctx, GraphClient.DriveChild folder) {
        Set<YearMonth> months = new LinkedHashSet<>();
        for (int i = ctx.rattrapage(); i >= 0; i--) months.add(YearMonth.from(ctx.day().minusDays(i)));
        return graph.listChildren(ctx.creds(), folder.driveId(), folder.itemId()).stream()
                .filter(GraphClient.DriveChild::folder)
                .filter(f -> months.stream().noneMatch(m -> SharepointLink.nameHasMonth(f.name(), m)))
                .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER))
                .toList();
    }

    private static String loadedKey(LocalDate jour, String pays) {
        return jour + "|" + pays;
    }

    /**
     * Traite un sous-dossier pays pour un lancement le jour J. La date cherchée en priorité est la veille
     * (J-1 : le chargement du 5 charge les données du 4) ; les dates du rattrapage avant J-1 encore non
     * chargées sont reprises, et les fichiers déjà datés de J sont chargés en plus s'ils existent (J absent
     * n'est pas un manque). Retourne une ligne par date antérieure traitée (fichiers trouvés), puis la
     * ligne de J-1 (qui liste les dates antérieures sans fichier), puis éventuellement celle de J.
     */
    private List<CountryReport> processCountry(Context ctx, Unit unit,
                                               Map<String, SharepointOpGu1ChargementEntity> loaded) {
        GraphClient.DriveChild folder = unit.folder();
        String code = unit.code();
        LocalDate jour = ctx.day();
        LocalDate today = jourCible(jour);
        List<LocalDate> pastTodo = new ArrayList<>();
        for (int i = ctx.rattrapage(); i >= 2; i--) {
            LocalDate d = jour.minusDays(i);
            if (!loaded.containsKey(loadedKey(d, unit.cle()))) pastTodo.add(d);
        }
        SharepointOpGu1ChargementEntity doneToday = loaded.get(loadedKey(today, unit.cle()));
        SharepointOpGu1ChargementEntity doneJour = loaded.get(loadedKey(jour, unit.cle()));
        if (doneToday != null && doneJour != null && pastTodo.isEmpty()) {
            return List.of(dejaCharge(unit, today, doneToday, List.of()), dejaCharge(unit, jour, doneJour, List.of()));
        }

        List<CountryReport> out = new ArrayList<>();
        List<String> missing = new ArrayList<>();
        try {
            String pattern = ctx.config().getFilePattern();
            Set<YearMonth> months = new LinkedHashSet<>();
            pastTodo.forEach(d -> months.add(YearMonth.from(d)));
            if (doneToday == null) months.add(YearMonth.from(today));
            if (doneJour == null) months.add(YearMonth.from(jour));
            YearMonth currentMonth = YearMonth.from(today);
            // Fichiers du dossier pays et des sous-dossiers des mois concernés (ex. SN/202611/OPGU1_20261130.xlsx)
            List<GraphClient.DriveChild> children = unit.reste() != null ? List.of()
                    : graph.listChildren(ctx.creds(), folder.driveId(), folder.itemId());
            List<GraphClient.DriveChild> candidates = new ArrayList<>(children);
            List<String> monthFolders = new ArrayList<>();
            List<String> otherFolders = new ArrayList<>();
            // Partenaire : un sous-dossier daté (ex. 30-11-2026) est un lot de fichiers à compiler, pas un mois
            boolean dossiersDates = ctx.transaction() && isPartenaire(ctx.config());
            List<LocalDate> fenetre = new ArrayList<>(pastTodo);
            fenetre.add(today);
            fenetre.add(jour);
            if (unit.reste() != null) {
                // Arborescence configurée : niveaux restants puis mois
                collecter(ctx, folder, unit.reste(), unit.env(), null, months, currentMonth,
                        dossiersDates ? fenetre : List.of(), candidates, monthFolders, otherFolders, "");
            }
            for (GraphClient.DriveChild sub : children) {
                if (!sub.folder()) continue;
                if (dossiersDates && fenetre.stream().anyMatch(d -> SharepointLink.nameHasDay(sub.name(), d))) continue;
                if (months.stream().anyMatch(m -> SharepointLink.nameHasMonth(sub.name(), m))) {
                    if (SharepointLink.nameHasMonth(sub.name(), currentMonth)) monthFolders.add(sub.name());
                    List<GraphClient.DriveChild> duMois = graph.listChildren(ctx.creds(), sub.driveId(), sub.itemId());
                    candidates.addAll(duMois);
                    // Fichier global (TRXGU1 › BET › mois › fichier) : l'environnement est le dossier du dessus
                    if (unit.env() != null && !isPartenaire(ctx.config())) {
                        for (GraphClient.DriveChild f : duMois) {
                            if (!f.folder()) ctx.envParFichier().put(f.itemId(), unit.env());
                        }
                    }
                    // Ancien rangement BO (TRXGU1, USSDGU1) et opérations bancaires : pays › mois › environnement
                    // (BET, HT…) › fichier daté. Le nom du sous-dossier est l'environnement des lignes.
                    if (!isPartenaire(ctx.config())) {
                        for (GraphClient.DriveChild env : duMois) {
                            if (!env.folder()) continue;
                            for (GraphClient.DriveChild f : graph.listChildren(ctx.creds(), env.driveId(), env.itemId())) {
                                if (f.folder()) continue;
                                candidates.add(f);
                                ctx.envParFichier().put(f.itemId(), env.name());
                            }
                        }
                    }
                } else if (ctx.transaction() && !isPartenaire(ctx.config()) && unit.env() == null) {
                    // BO : pays › environnement (BET, HT…) › mois › fichier daté
                    boolean moisTrouve = false;
                    for (GraphClient.DriveChild m : graph.listChildren(ctx.creds(), sub.driveId(), sub.itemId())) {
                        if (!m.folder() || months.stream().noneMatch(x -> SharepointLink.nameHasMonth(m.name(), x))) continue;
                        moisTrouve = true;
                        if (SharepointLink.nameHasMonth(m.name(), currentMonth)) monthFolders.add(sub.name() + "/" + m.name());
                        for (GraphClient.DriveChild f : graph.listChildren(ctx.creds(), m.driveId(), m.itemId())) {
                            if (f.folder()) continue;
                            candidates.add(f);
                            ctx.envParFichier().put(f.itemId(), sub.name());
                        }
                    }
                    if (!moisTrouve) otherFolders.add(sub.name());
                } else {
                    otherFolders.add(sub.name());
                }
            }
            if (unit.reste() == null && unit.env() != null && !isPartenaire(ctx.config())) {
                // Fichier global posé directement dans le dossier d'environnement
                for (GraphClient.DriveChild f : children) {
                    if (!f.folder()) ctx.envParFichier().putIfAbsent(f.itemId(), unit.env());
                }
            }
            List<GraphClient.DriveChild> workbooks = candidates.stream()
                    .filter(f -> f.folder() ? dossiersDates && fenetre.stream().anyMatch(d -> SharepointLink.nameHasDay(f.name(), d))
                            : (SharepointLink.isWorkbook(f.name()) || (accepteCsv(ctx) && isCsv(f.name()))))
                    .filter(f -> pattern == null || SharepointLink.normalize(f.name()).contains(SharepointLink.normalize(pattern)))
                    .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER))
                    .toList();

            // Dates antérieures non chargées, de la plus ancienne à la plus récente
            for (LocalDate d : pastTodo) {
                List<GraphClient.DriveChild> files = filesOfDay(workbooks, d);
                if (files.isEmpty()) {
                    missing.add(d.toString());
                    continue;
                }
                out.add(processDay(ctx, unit, d, files));
            }

            // Priorité : la veille (J-1), puis les fichiers déjà datés de J s'il y en a
            out.add(jourPrincipal(ctx, unit, today, doneToday, workbooks, missing, monthFolders, otherFolders,
                    currentMonth, candidates, pattern, dossiersDates));
            if (doneJour != null) {
                out.add(dejaCharge(unit, jour, doneJour, List.of()));
            } else {
                List<GraphClient.DriveChild> duJour = filesOfDay(workbooks, jour);
                if (!duJour.isEmpty()) out.add(processDay(ctx, unit, jour, duJour));
            }
            return out;
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : e.getClass().getSimpleName() + (e.getMessage() != null ? " : " + e.getMessage() : "");
            out.add(new CountryReport(unit.libelle(), code, today.toString(), SharepointSyncRunEntity.STATUS_ERREUR,
                    List.of(), msg, missing));
            return out;
        }
    }

    /** Date cherchée en priorité par un lancement le jour {@code jour} : la veille. */
    static LocalDate jourCible(LocalDate jour) {
        return jour.minusDays(1);
    }

    /** Ligne de la date principale (J-1) : déjà chargée, chargée maintenant ou sans fichier. */
    private CountryReport jourPrincipal(Context ctx, Unit unit, LocalDate today, SharepointOpGu1ChargementEntity doneToday,
                                        List<GraphClient.DriveChild> workbooks, List<String> missing,
                                        List<String> monthFolders, List<String> otherFolders, YearMonth currentMonth,
                                        List<GraphClient.DriveChild> candidates, String pattern, boolean dossiersDates) {
        String code = unit.code();
        if (doneToday != null) {
            return dejaCharge(unit, today, doneToday, missing);
        }
        List<GraphClient.DriveChild> files = filesOfDay(workbooks, today);
        if (files.isEmpty()) {
            String where = !monthFolders.isEmpty()
                    ? " (sous-dossier du mois : " + String.join(", ", monthFolders) + ")"
                    : otherFolders.isEmpty() ? "" : " (aucun sous-dossier du mois " + currentMonth + " parmi : "
                        + String.join(", ", otherFolders.subList(0, Math.min(10, otherFolders.size())))
                        + (otherFolders.size() > 10 ? "…" : "") + ")";
            return new CountryReport(unit.libelle(), code, today.toString(), STATUS_AUCUN_FICHIER, List.of(),
                    "Aucun fichier " + (accepteCsv(ctx) ? "Excel ou CSV" : "Excel")
                            + (dossiersDates ? " ni dossier" : "") + " daté du " + today + (pattern == null ? "" : " contenant « " + pattern + " »")
                            + where + "." + fichiersVus(candidates), missing);
        }
        CountryReport r = processDay(ctx, unit, today, files);
        return new CountryReport(r.dossier(), r.pays(), r.jour(), r.status(), r.fichiers(), r.message(), missing);
    }

    /**
     * Contenu lu (fichiers et sous-dossiers) quand aucun fichier ne convient, pour voir pourquoi :
     * nom sans le filtre, date absente ou dans un format non reconnu, fichier rangé dans un sous-dossier.
     */
    static String fichiersVus(List<GraphClient.DriveChild> candidates) {
        // Les plus récents d'abord : le fichier attendu est en général le dernier déposé
        List<String> noms = candidates.stream()
                .sorted(Comparator.comparing(GraphClient.DriveChild::lastModified,
                        Comparator.nullsLast(Comparator.reverseOrder())))
                .map(c -> limit(c.name(), 80) + (c.folder() ? "/" : ""))
                .distinct().toList();
        if (noms.isEmpty()) return " Dossier vide.";
        int max = 10;
        return " Contenu lu : " + String.join(", ", noms.subList(0, Math.min(max, noms.size())))
                + (noms.size() > max ? " … (" + noms.size() + " éléments)" : "") + ".";
    }

    private static List<GraphClient.DriveChild> filesOfDay(List<GraphClient.DriveChild> workbooks, LocalDate day) {
        return workbooks.stream().filter(f -> SharepointLink.nameHasDay(f.name(), day)).toList();
    }

    private static CountryReport dejaCharge(Unit unit, LocalDate day,
                                            SharepointOpGu1ChargementEntity done, List<String> missing) {
        return new CountryReport(unit.libelle(), unit.code(), day.toString(), STATUS_DEJA_CHARGE, List.of(),
                "Déjà chargé à " + done.getChargeLe().format(HM)
                        + (done.getFichiers() != null ? " (" + done.getFichiers() + ")" : "") + ".", missing);
    }

    /** Traite les fichiers d'un pays pour une date et marque le pays chargé si tout s'est bien passé. */
    private CountryReport processDay(Context ctx, Unit unit, LocalDate day, List<GraphClient.DriveChild> files) {
        if (ctx.transaction()) return transactionDay(ctx, unit, day, files);
        List<FileReport> reports = new ArrayList<>();
        for (GraphClient.DriveChild file : files) {
            reports.add(processFile(ctx, file, unit.code(), day));
        }
        boolean error = reports.stream().anyMatch(r -> r.erreur() != null);
        if (!error && !ctx.dryRun()) markLoaded(ctx, unit.cle(), day, reports);
        return new CountryReport(unit.libelle(), unit.code(), day.toString(),
                error ? SharepointSyncRunEntity.STATUS_ERREUR : SharepointSyncRunEntity.STATUS_OK, reports, null, List.of());
    }

    private void markLoaded(Context ctx, String code, LocalDate day, List<FileReport> reports) {
        SharepointOpGu1ChargementEntity l = new SharepointOpGu1ChargementEntity();
        l.setConfigId(ctx.config().getId());
        l.setJour(day);
        l.setPays(limit(code, 150));
        l.setFichiers(limit(String.join(", ", reports.stream().map(FileReport::fichier).toList()), 1000));
        l.setLignes(reports.stream().mapToInt(FileReport::chargees).sum());
        l.setChargeLe(LocalDateTime.now());
        try {
            chargementRepository.save(l);
        } catch (DataAccessException e) {
            // Déjà marqué par une exécution concurrente (clé unique onglet + jour + pays)
            log.debug("Chargement SharePoint : pays {} déjà marqué pour le {}", code, day);
        }
    }

    private FileReport processFile(Context ctx, GraphClient.DriveChild file, String paysCode, LocalDate day) {
        if (isReleves(ctx.config())) return processReleve(ctx, file, paysCode, day);
        int read = 0;
        int kept = 0;
        try {
            // Un classeur à la fois en mémoire. Toutes les feuilles de même structure sont lues :
            // le fichier OPGU1 global porte une feuille par pays (seule la première était chargée).
            OpModelPipeline.Table table = taches.garde(null, () -> {
                java.nio.file.Path tmp = graph.downloadToTemp(ctx.creds(), file.asFile());
                try {
                    if (isCsv(file.name())) return OpModelPipeline.readCsv(Files.readAllBytes(tmp), ctx.expected());
                    try (ClasseurLeger classeur = ClasseurLeger.ouvrir(tmp, noms -> noms)) {
                        return OpModelPipeline.readAllSheets(classeur.classeur(), ctx.expected());
                    }
                } finally {
                    GraphClient.deleteQuietly(tmp);
                }
            });
            read = table.rows().size();
            table = OpModelPipeline.normalize(table, ctx.equivalences());
            List<Map<String, Object>> rows = filtrerLignes(table, ctx, file);
            kept = rows.size();

            Map<String, Object> pre = ctx.model().getPreProcessingConfig();
            // Fichier rangé dans un sous-dossier d'environnement du mois (pays › mois › BET › fichier) :
            // le nom du sous-dossier prime sur l'ENV du modèle ou de l'onglet.
            String envDossier = OperationBancaireService.normaliserEnvironnement(ctx.envParFichier().get(file.itemId()));
            if (envDossier != null && (ctx.model().isBankModel() || OpModelPipeline.declares(pre, "envColumn"))) {
                OpModelPipeline.setColumn(rows, OpModelPipeline.ENV_COLUMN, envDossier);
            } else if (OpModelPipeline.declares(pre, "envColumn")) {
                String env = OpModelPipeline.declaredValue(pre, "envColumn");
                if (env == null) env = trimToNull(ctx.config().getEnvValue());
                if (env != null) OpModelPipeline.setColumn(rows, OpModelPipeline.ENV_COLUMN, env);
            }
            String libelle = (envDossier != null ? envDossier + " / " : "") + file.name();
            boolean hasPays = table.headers().stream().anyMatch(h -> OpModelPipeline.headerKey(h).equals("pays"));
            if (OpModelPipeline.declares(pre, "paysColumn") || !hasPays) {
                String fixed = OpModelPipeline.declaredValue(pre, "paysColumn");
                // Fichier global (OPGU1 › BET › mois) : le pays vient du fichier, jamais du dossier
                String pays = fixed != null ? fixed.toUpperCase(Locale.ROOT) : PAYS_GLOBAL.equals(paysCode) ? null : paysCode;
                if (pays != null) OpModelPipeline.setColumn(rows, OpModelPipeline.PAYS_COLUMN, pays);
            }
            if (ctx.dryRun() || rows.isEmpty()) {
                return new FileReport(libelle, file.webUrl(), read, kept, 0, 0, 0, List.of(), null, null, null);
            }
            String base = file.name().replaceAll("\\.[^.]+$", "");
            if (!ctx.model().isBankModel()) {
                String name = depositName(ctx.config().getLibelle(), paysCode, day, base);
                Path target = partnerFolder().resolve(name).normalize();
                if (!target.startsWith(partnerFolder())) throw new IllegalStateException("Nom de fichier invalide.");
                Files.createDirectories(target.getParent());
                Files.write(target, OpModelPipeline.toCsv(table.headers(), rows).getBytes(StandardCharsets.UTF_8));
                return new FileReport(libelle, file.webUrl(), read, kept, rows.size(), 0, 0, List.of(), null, name, null);
            }
            byte[] xlsx = OpModelPipeline.toXlsx(OpModelPipeline.toImportRows(rows));
            // Doublons : aucun accepté (ensemble vide) → les lignes déjà en base sont écartées
            OperationBancaireImportService.ImportResult res = importService.importFile(
                    new BytesMultipartFile(base + "-operations.xlsx", xlsx), Set.of());
            List<String> errors = res.errors.size() > 5 ? res.errors.subList(0, 5) : res.errors;
            return new FileReport(libelle, file.webUrl(), read, kept, res.saved, res.duplicatesIgnored,
                    res.errors.size(), new ArrayList<>(errors), null, null, null);
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : "Fichier illisible ou non chargé (" + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " : " + e.getMessage() : "") + ")";
            log.warn("Chargement SharePoint, fichier {} : {}", file.name(), msg);
            return new FileReport(file.name(), file.webUrl(), read, kept, 0, 0, 0, List.of(), msg, null, null);
        }
    }

    /** Filtres du modèle ; un filtre ignoré (colonne absente du fichier) est signalé dans le journal. */
    private List<Map<String, Object>> filtrerLignes(OpModelPipeline.Table table, Context ctx, GraphClient.DriveChild file) {
        List<String> ignores = new ArrayList<>();
        List<Map<String, Object>> rows = OpModelPipeline.applyRowFilters(table.rows(), ctx.filters(), ignores);
        if (!ignores.isEmpty()) {
            log.warn("Chargement SharePoint, fichier {} : filtre(s) de lignes non appliqué(s), colonne(s) absente(s) : {}. "
                    + "Vérifier l'en-tête équivalent dans Configuration > Normalisation modèle.",
                    file.name(), String.join(", ", ignores));
        }
        return rows;
    }

    /**
     * Onglet « relevés » (ex. OPBANK › GA › Décembre › fichier) : le relevé est chargé dans les relevés
     * bancaires. Le numéro du compte porté par le nom du fichier complète le numéro, le nom du compte, la
     * banque (dernier relevé du compte) et le pays. Modèle choisi : appliqué avant l'import ; sinon le
     * fichier est lu tel quel. Doublons écartés.
     */
    private FileReport processReleve(Context ctx, GraphClient.DriveChild file, String paysCode, LocalDate day) {
        try {
            org.springframework.web.multipart.MultipartFile contenu = taches.garde(null, () -> {
                java.nio.file.Path tmp = graph.downloadToTemp(ctx.creds(), file.asFile());
                try {
                    if (ctx.model() == null) return new BytesMultipartFile(file.name(), Files.readAllBytes(tmp));
                    OpModelPipeline.Table table;
                    try (ClasseurLeger classeur = ClasseurLeger.premiereFeuille(tmp)) {
                        table = OpModelPipeline.readFirstSheet(classeur.classeur(), ctx.expected());
                    }
                    table = OpModelPipeline.normalize(table, ctx.equivalences());
                    List<Map<String, Object>> rows = filtrerLignes(table, ctx, file);
                    String base = file.name().replaceAll("\\.[^.]+$", "");
                    return new BytesMultipartFile(base + "-releve.xlsx", OpModelPipeline.toXlsx(rows));
                } finally {
                    GraphClient.deleteQuietly(tmp);
                }
            });
            String pays = PAYS_GLOBAL.equals(paysCode) ? null : paysCode;
            SharepointReleveImport.Resultat r = releveImport.importer(contenu, file.name(),
                    ctx.compteParFichier().get(file.itemId()), pays, day, ctx.dryRun());
            String libelle = file.name() + (r.compte() != null ? " (compte " + r.compte() + ")" : "");
            return new FileReport(libelle, file.webUrl(), r.lues(), r.lues(), r.chargees(), r.doublons(), 0,
                    List.of(), r.erreur(), null, null);
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : "Relevé illisible ou non chargé (" + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " : " + e.getMessage() : "") + ")";
            log.warn("Chargement SharePoint, relevé {} : {}", file.name(), msg);
            return new FileReport(file.name(), file.webUrl(), 0, 0, 0, 0, 0, List.of(), msg, null, null);
        }
    }

    /**
     * Groupe transaction, fichiers d'une date : rien n'est téléchargé ni copié. Chaque fichier (ou dossier
     * daté, compilé à la lecture) est listé sous le nom proposé au Lanceur. Onglet BO : la date est
     * « prête » quand des fichiers partenaires du même pays et de la même date existent ; elle est alors
     * mémorisée (plus de relance, mail envoyé une fois).
     */
    private CountryReport transactionDay(Context ctx, Unit unit, LocalDate day, List<GraphClient.DriveChild> files) {
        boolean partenaire = isPartenaire(ctx.config());
        List<FileReport> reports = new ArrayList<>();
        for (GraphClient.DriveChild file : files) {
            String base = file.folder() ? file.name() : file.name().replaceAll("\\.[^.]+$", "");
            String env = partenaire ? unit.env() : ctx.envParFichier().get(file.itemId());
            String nom = partenaire
                    ? partnerDepositName(unit.service(), unit.env(), unit.code(), day, base)
                    : boDepositName(ctx.racine(), env, unit.code(), day, base);
            AutoProcessingModel reconnu = recognize(ctx.recognizers(), nom);
            String modele = reconnu == null ? null : reconnu.getName();
            ctx.listes().add(new Listed(unit, day, file, env, nom, modele));
            String label = file.folder() ? file.name() + "/ (dossier à compiler)"
                    : (env != null && !partenaire ? env + " / " : "") + file.name();
            reports.add(new FileReport(label, file.webUrl(), 0, 0, 0, 0, 0, List.of(), null, nom, modele));
        }
        if (partenaire || ctx.listing()) {
            return new CountryReport(unit.libelle(), unit.code(), day.toString(), SharepointSyncRunEntity.STATUS_OK,
                    reports, null, List.of());
        }
        List<Listed> partners;
        try {
            // Fichier global : prêt dès qu'un fichier partenaire (de n'importe quel pays) existe
            partners = partnersOf(ctx, PAYS_GLOBAL.equals(unit.code()) ? null : unit.code(), day);
        } catch (RuntimeException e) {
            return new CountryReport(unit.libelle(), unit.code(), day.toString(), SharepointSyncRunEntity.STATUS_ERREUR,
                    reports, "Fichiers partenaires illisibles : " + e.getMessage(), List.of());
        }
        if (partners.isEmpty()) {
            return new CountryReport(unit.libelle(), unit.code(), day.toString(), STATUS_AUCUN_FICHIER, reports,
                    "BO présent, aucun fichier partenaire " + (PAYS_GLOBAL.equals(unit.code()) ? "" : unit.code() + " ") + "du " + day.format(DM)
                            + " : réconciliation pas encore prête.", List.of());
        }
        List<String> services = partners.stream().map(l -> l.unit().service() + (l.env() != null ? "/" + l.env() : ""))
                .distinct().toList();
        String message = "Réconciliation prête : " + partners.size() + " fichier(s) partenaire(s) ("
                + String.join(", ", services.subList(0, Math.min(8, services.size())))
                + (services.size() > 8 ? "…" : "") + ").";
        if (!ctx.dryRun()) markLoaded(ctx, unit.cle(), day, reports);
        return new CountryReport(unit.libelle(), unit.code(), day.toString(), SharepointSyncRunEntity.STATUS_OK,
                reports, message, List.of());
    }

    /** Fichiers partenaires (onglets PARTENAIRE) d'un pays pour une date, lus une fois par exécution. */
    private List<Listed> partnersOf(Context ctx, String pays, LocalDate day) {
        String key = pays + "|" + day;
        List<Listed> cached = ctx.partenaires().get(key);
        if (cached != null) return cached;
        List<Listed> out = new ArrayList<>();
        for (SharepointOpGu1ConfigEntity p : configRepository.findAllByOrderByIdAsc()) {
            if (!isPartenaire(p) || p.getFolderUrl() == null) continue;
            out.addAll(listDay(p, ctx.creds(), day, pays).listes());
        }
        ctx.partenaires().put(key, out);
        return out;
    }

    /** Résultat d'un listage : fichiers trouvés et erreurs (par pays / service). */
    record ListResult(List<Listed> listes, List<String> erreurs, String racine) {}

    /** Fichiers d'un onglet transaction pour une date (tous les pays, ou {@code pays}), sans rien télécharger. */
    ListResult listDay(SharepointOpGu1ConfigEntity c, GraphClient.Credentials creds, LocalDate day, String pays) {
        GraphClient.DriveChild root = graph.resolveFolder(creds, c.getFolderUrl(),
                c.getFolderName() != null ? c.getFolderName() : c.getLibelle());
        if (!root.folder()) throw new IllegalArgumentException("Le lien ne désigne pas un dossier : " + root.name());
        Context ctx = new Context(c, creds, null, List.of(), List.of(), Set.of(), day, 0, true, true, root.name(),
                recognizers(isPartenaire(c)), new HashMap<>(), true, new ArrayList<>(), new HashMap<>());
        List<String> erreurs = new ArrayList<>();
        List<String> niveaux = niveauxConfigures(c);
        if (niveaux != null) {
            List<Unit> units;
            try {
                units = unitsConfigurees(ctx, root, niveaux, pays);
            } catch (RuntimeException e) {
                erreurs.add(root.name() + " : " + e.getMessage());
                units = List.of();
            }
            for (Unit unit : units) {
                for (CountryReport r : processCountry(ctx, unit, Map.of())) {
                    if (SharepointSyncRunEntity.STATUS_ERREUR.equals(r.status())) {
                        erreurs.add(root.name() + " / " + r.dossier() + " : " + r.message());
                    }
                }
            }
            return new ListResult(ctx.listes(), erreurs, root.name());
        }
        for (GraphClient.DriveChild folder : graph.listChildren(creds, root.driveId(), root.itemId())) {
            if (!folder.folder()) continue;
            // Filtre pays : un dossier d'environnement d'un onglet BO (fichier global) vaut pour tous les pays
            boolean global = !isPartenaire(c) && estDossierEnvironnement(folder.name());
            if (pays != null && !global && !pays.equalsIgnoreCase(countryCode(folder))) continue;
            List<Unit> units;
            try {
                units = units(ctx, folder);
            } catch (RuntimeException e) {
                erreurs.add(root.name() + " / " + folder.name() + " : " + e.getMessage());
                continue;
            }
            for (Unit unit : units) {
                for (CountryReport r : processCountry(ctx, unit, Map.of())) {
                    if (SharepointSyncRunEntity.STATUS_ERREUR.equals(r.status())) {
                        erreurs.add(root.name() + " / " + r.dossier() + " : " + r.message());
                    }
                }
            }
        }
        return new ListResult(ctx.listes(), erreurs, root.name());
    }

    // ============================================================ Lanceur : lecture directe du drive

    /** Fichier du drive proposé au Lanceur. {@code jeton} sert à le télécharger (12 h). */
    public record DriveFile(String jeton, Long ongletId, String onglet, String role, String pays, String service,
                            String env, String jour, String fichier, boolean dossier, String nomLanceur,
                            String modele, String webUrl) {}

    public record DriveListing(String jour, String pays, List<DriveFile> bo, List<DriveFile> partenaires,
                               List<String> erreurs) {}

    /** Des onglets « Modèles transaction » avec un lien existent (source « Drive » du Lanceur). */
    public boolean driveActif() {
        return configRepository.findAllByOrderByIdAsc().stream().anyMatch(c -> isTransaction(c) && c.getFolderUrl() != null);
    }

    /** Fichiers BO et partenaires du drive pour une date (et un pays), à réconcilier depuis le Lanceur. */
    public DriveListing driveListing(LocalDate date, String pays) {
        if (date == null) throw new IllegalArgumentException("Choisissez la date.");
        String code = trimToNull(pays) == null ? null : pays.trim().toUpperCase(Locale.ROOT);
        GraphClient.Credentials creds = credentials();
        List<DriveFile> bo = new ArrayList<>();
        List<DriveFile> partners = new ArrayList<>();
        List<String> erreurs = new ArrayList<>();
        purgeJetons();
        Long tenant = TenantContext.get();
        List<GlobalListe> globaux = new ArrayList<>();
        for (SharepointOpGu1ConfigEntity c : configRepository.findAllByOrderByIdAsc()) {
            if (!isTransaction(c) || c.getFolderUrl() == null) continue;
            ListResult r;
            try {
                r = listDay(c, creds, date, code);
            } catch (RuntimeException e) {
                erreurs.add(c.getLibelle() + " : " + e.getMessage());
                continue;
            }
            erreurs.addAll(r.erreurs());
            for (Listed l : duJour(r.listes(), date)) {
                if (!isPartenaire(c) && PAYS_GLOBAL.equals(l.unit().code())) {
                    globaux.add(new GlobalListe(c, l, r.racine()));
                    continue;
                }
                (isPartenaire(c) ? partners : bo).add(driveFile(c, l, l.unit().code(), l.nomLanceur(), date, tenant));
            }
        }
        // Fichier BO global (TRXGU1 › BET › mois) : proposé dans chaque pays qui a des fichiers partenaires
        // (ou le pays filtré), sous un nom qui porte ce pays ; sans partenaire, il reste sous « GLOBAL ».
        List<String> paysPartenaires = code != null ? List.of(code)
                : partners.stream().map(DriveFile::pays).filter(java.util.Objects::nonNull).distinct().sorted().toList();
        for (GlobalListe g : globaux) {
            SharepointOpGu1ConfigEntity c = g.onglet();
            Listed l = g.liste();
            if (paysPartenaires.isEmpty()) {
                bo.add(driveFile(c, l, PAYS_GLOBAL, l.nomLanceur(), date, tenant));
                continue;
            }
            String base = l.item().folder() ? l.item().name() : l.item().name().replaceAll("\\.[^.]+$", "");
            for (String p : paysPartenaires) {
                bo.add(driveFile(c, l, p, boDepositName(g.racine(), l.env(), p, date, base), date, tenant));
            }
        }
        return new DriveListing(date.toString(), code, bo, partners, erreurs);
    }

    /**
     * Fichiers de la date demandée seulement. Le listage reprend la logique de synchronisation, qui
     * cherche aussi la veille (J-1) : sans ce filtre, le Lanceur proposait les fichiers de deux dates.
     */
    static List<Listed> duJour(List<Listed> listes, LocalDate date) {
        return listes.stream().filter(l -> date.equals(l.jour())).toList();
    }

    /** Fichier BO global listé, en attente des pays où le proposer. */
    private record GlobalListe(SharepointOpGu1ConfigEntity onglet, Listed liste, String racine) {}

    /** Fichier listé proposé au Lanceur, avec son jeton de téléchargement. */
    private DriveFile driveFile(SharepointOpGu1ConfigEntity c, Listed l, String pays, String nomLanceur,
                                LocalDate date, Long tenant) {
        String jeton = java.util.UUID.randomUUID().toString();
        jetons.put(jeton, new Jeton(tenant, l.item(), nomLanceur, java.time.Instant.now().plus(JETON_DUREE)));
        return new DriveFile(jeton, c.getId(), c.getLibelle(), isPartenaire(c) ? ROLE_PARTENAIRE : ROLE_BO,
                pays, l.unit().service(), l.env(), date.toString(), l.item().name(), l.item().folder(),
                nomLanceur, l.modele(), l.item().webUrl());
    }

    /** Contenu CSV (« ; ») d'un fichier listé pour le Lanceur ; un dossier daté est compilé. */
    public BigQueryReconciliationService.Download driveFileCsv(String jeton) throws java.io.IOException {
        Jeton j = jeton == null ? null : jetons.get(jeton);
        if (j == null || j.expire().isBefore(java.time.Instant.now())
                || (j.entrepriseId() != null && !j.entrepriseId().equals(TenantContext.get()))) {
            throw new NoSuchElementException("Fichier du drive expiré : relancez la recherche.");
        }
        GraphClient.Credentials creds = credentials();
        String csv;
        if (j.item().folder()) {
            List<GraphClient.DriveChild> parts = graph.listChildren(creds, j.item().driveId(), j.item().itemId()).stream()
                    .filter(f -> !f.folder() && (SharepointLink.isWorkbook(f.name()) || isCsv(f.name())))
                    .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER))
                    .toList();
            if (parts.isEmpty()) throw new IllegalArgumentException("Dossier daté vide : " + j.item().name());
            List<String> csvs = new ArrayList<>();
            for (GraphClient.DriveChild part : parts) csvs.add(toCsv(creds, part));
            csv = compileCsv(csvs);
        } else {
            csv = toCsv(creds, j.item());
        }
        return new BigQueryReconciliationService.Download(j.nom(), csv.getBytes(StandardCharsets.UTF_8));
    }

    private void purgeJetons() {
        java.time.Instant now = java.time.Instant.now();
        jetons.entrySet().removeIf(e -> e.getValue().expire().isBefore(now));
    }

    /**
     * Contenu CSV d'un fichier du drive (classeur : première feuille convertie en CSV « ; »). Lecture
     * interactive (Lanceur) : attend au plus {@link #ATTENTE_LECTURE} qu'une synchronisation libère la
     * mémoire réservée aux classeurs SharePoint.
     */
    private String toCsv(GraphClient.Credentials creds, GraphClient.DriveChild file) throws java.io.IOException {
        try {
            return taches.garde(ATTENTE_LECTURE, () -> {
                Path tmp = graph.downloadToTemp(creds, file.asFile());
                try {
                    if (isCsv(file.name())) {
                        String s = new String(Files.readAllBytes(tmp), StandardCharsets.UTF_8);
                        return s.startsWith("\uFEFF") ? s.substring(1) : s;
                    }
                    try (ClasseurLeger classeur = ClasseurLeger.premiereFeuille(tmp)) {
                        return BigQueryReconciliationService.sheetToCsv(classeur.classeur());
                    }
                } finally {
                    GraphClient.deleteQuietly(tmp);
                }
            });
        } catch (java.io.IOException | RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new java.io.IOException(e.getMessage(), e);
        }
    }

    /**
     * Compile plusieurs CSV en un seul (séparateur « ; ») : la première ligne non vide de chaque
     * fichier est son en-tête ; les colonnes sont alignées par nom (casse et accents ignorés), dans
     * l'ordre de première apparition. Séparateur d'un CSV source : « ; », sinon tabulation, sinon « , ».
     */
    static String compileCsv(List<String> csvs) {
        List<String> headers = new ArrayList<>();
        Map<String, Integer> index = new HashMap<>();
        List<Map<Integer, String>> rows = new ArrayList<>();
        for (String csv : csvs) {
            if (csv == null) continue;
            String[] lines = csv.split("\r?\n");
            String sep = null;
            int[] mapping = null;
            for (String line : lines) {
                if (line.isBlank()) continue;
                if (sep == null) {
                    sep = line.contains(";") ? ";" : line.contains("\t") ? "\t" : ",";
                    String[] cols = line.split(Pattern.quote(sep), -1);
                    mapping = new int[cols.length];
                    for (int i = 0; i < cols.length; i++) {
                        String h = cols[i].trim();
                        String key = SharepointLink.normalize(h);
                        if (key.isEmpty()) key = "#col" + i;
                        Integer at = index.get(key);
                        if (at == null) {
                            at = headers.size();
                            headers.add(h.isEmpty() ? "Colonne " + (i + 1) : h);
                            index.put(key, at);
                        }
                        mapping[i] = at;
                    }
                    continue;
                }
                String[] values = line.split(Pattern.quote(sep), -1);
                Map<Integer, String> row = new HashMap<>();
                for (int i = 0; i < values.length && i < mapping.length; i++) {
                    row.put(mapping[i], values[i].replace(";", " ").trim());
                }
                rows.add(row);
            }
        }
        StringBuilder out = new StringBuilder(String.join(";", headers)).append('\n');
        for (Map<Integer, String> row : rows) {
            for (int i = 0; i < headers.size(); i++) {
                if (i > 0) out.append(';');
                out.append(row.getOrDefault(i, ""));
            }
            out.append('\n');
        }
        return out.toString();
    }

    /**
     * Fichiers CSV retenus en plus des classeurs : groupe transaction et onglets d'opérations (ex. OP GU1 :
     * 04122026.csv à côté de 04122026.xls). Les relevés restent lus depuis les classeurs Excel.
     */
    private static boolean accepteCsv(Context ctx) {
        return ctx.transaction() || !isReleves(ctx.config());
    }

    private static boolean isCsv(String name) {
        return name != null && name.toLowerCase(Locale.ROOT).endsWith(".csv") && !name.startsWith("~$");
    }

    /** Lignes de données d'un CSV (lignes non vides moins l'en-tête). */
    static int dataLines(String csv) {
        int n = 0;
        for (String line : csv.split("\r?\n")) {
            if (!line.isBlank()) n++;
        }
        return Math.max(0, n - 1);
    }

    /**
     * Nom du fichier BO déposé : {@code <dossier>_<env>_<pays>_<AAAAMMJJ>_<fichier>.csv}
     * (ex. TRXGU1_BET_SN_20261130_…), sans environnement si le fichier est posé directement dans le mois.
     */
    static String boDepositName(String racine, String env, String pays, LocalDate day, String base) {
        String raw = safe(racine) + (env == null || env.isBlank() ? "" : "_" + safe(env)) + "_" + safe(pays)
                + "_" + day.format(YMD) + "_" + safe(base);
        return limit(raw, 180) + ".csv";
    }

    /** Nom du fichier partenaire déposé : {@code <service>_<env>_<pays>_<AAAAMMJJ>_<fichier>.csv}. */
    static String partnerDepositName(String service, String env, String pays, LocalDate day, String base) {
        String raw = safe(service) + (env == null || env.isBlank() ? "" : "_" + safe(env)) + "_" + safe(pays)
                + "_" + day.format(YMD) + "_" + safe(base);
        return limit(raw, 180) + ".csv";
    }

    /** Modèles du Lanceur susceptibles de reconnaître les fichiers déposés (BO ou partenaires). */
    private List<AutoProcessingModel> recognizers(boolean partenaire) {
        return modelRepository.findAll().stream()
                .filter(m -> !m.isBankModel() && m.getFilePattern() != null && !m.getFilePattern().isBlank())
                .filter(m -> m.getFileType() == null || m.getFileType() == AutoProcessingModel.FileType.BOTH
                        || m.getFileType() == (partenaire ? AutoProcessingModel.FileType.PARTNER : AutoProcessingModel.FileType.BO))
                .toList();
    }

    /** Modèle dont le motif (ex. {@code *AIRTELGA*.csv}) reconnaît le nom ; le motif le plus précis l'emporte. */
    static AutoProcessingModel recognize(List<AutoProcessingModel> models, String fileName) {
        AutoProcessingModel best = null;
        for (AutoProcessingModel m : models) {
            if (!globMatches(m.getFilePattern(), fileName)) continue;
            if (best == null || specificity(m.getFilePattern()) > specificity(best.getFilePattern())) best = m;
        }
        return best;
    }

    static boolean globMatches(String glob, String name) {
        if (glob == null || name == null) return false;
        StringBuilder re = new StringBuilder();
        for (char ch : glob.trim().toCharArray()) {
            if (ch == '*') re.append(".*");
            else if (ch == '?') re.append('.');
            else re.append(Pattern.quote(String.valueOf(ch)));
        }
        return Pattern.compile(re.toString(), Pattern.CASE_INSENSITIVE).matcher(name).matches();
    }

    private static int specificity(String glob) {
        return glob == null ? 0 : glob.replace("*", "").replace("?", "").length();
    }

    /** Nom du CSV déposé : {@code <onglet>_<pays>_<AAAAMMJJ>_<fichier>.csv}, caractères sûrs uniquement. */
    static String depositName(String libelle, String pays, LocalDate day, String base) {
        String raw = safe(libelle) + "_" + safe(pays) + "_" + day.format(YMD) + "_" + safe(base);
        return limit(raw, 180) + ".csv";
    }

    private static String safe(String s) {
        String v = s == null ? "" : java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "").replaceAll("[^A-Za-z0-9._-]+", "-").replaceAll("^[-.]+|[-.]+$", "");
        return v.isEmpty() ? "x" : v;
    }

    /** Dossier des fichiers partenaires du dossier surveillé (même sous-dossier que la source BigQuery). */
    private Path partnerFolder() {
        Path base = watchFolderService.currentFolder();
        String sub = bigQueryConfigRepository.findFirstByOrderByIdAsc().map(BigQueryConfigEntity::getPartnerSubfolder)
                .map(SharepointOpGu1Service::trimToNull).orElse(null);
        Path dir = base.resolve(sub == null ? "partenaires" : sub).normalize();
        if (!dir.startsWith(base)) throw new IllegalStateException("Sous-dossier partenaires invalide.");
        return dir;
    }

    private static String summary(List<CountryReport> countries, LocalDate day, boolean dryRun) {
        List<String> parts = new ArrayList<>();
        for (CountryReport r : countries) {
            String label = r.dossier() + (r.jour() != null && !r.jour().equals(day.toString())
                    ? " (" + LocalDate.parse(r.jour()).format(DM) + ")" : "");
            String manquants = r.joursManquants() == null || r.joursManquants().isEmpty() ? ""
                    : " — sans fichier : " + String.join(", ",
                        r.joursManquants().stream().map(j -> LocalDate.parse(j).format(DM)).toList());
            if (r.fichiers().isEmpty()) {
                parts.add(label + " : " + (r.message() == null ? "aucun fichier" : r.message()) + manquants);
                continue;
            }
            int kept = r.fichiers().stream().mapToInt(FileReport::lignesRetenues).sum();
            StringBuilder sb = new StringBuilder(label).append(" : ");
            if (dryRun) {
                sb.append(kept).append(" ligne(s) à charger");
            } else {
                sb.append(r.fichiers().stream().mapToInt(FileReport::chargees).sum()).append(" chargée(s)");
                int dup = r.fichiers().stream().mapToInt(FileReport::doublons).sum();
                int rej = r.fichiers().stream().mapToInt(FileReport::rejetees).sum();
                if (dup > 0) sb.append(", ").append(dup).append(" doublon(s) écarté(s)");
                if (rej > 0) sb.append(", ").append(rej).append(" rejetée(s)");
            }
            r.fichiers().stream().filter(f -> f.erreur() != null).forEach(f -> sb.append(" — ").append(f.erreur()));
            if (r.message() != null) sb.append(" — ").append(r.message());
            parts.add(sb.append(manquants).toString());
        }
        return parts.isEmpty() ? "Aucun sous-dossier." : String.join(" ; ", parts);
    }

    private void saveRun(SharepointOpGu1ConfigEntity c, String declencheur, String username, LocalDateTime start,
                         String files, String status, int lues, int chargees, int doublons, String message) {
        SharepointSyncRunEntity run = new SharepointSyncRunEntity();
        run.setOnglet(SharepointSyncRunEntity.ONGLET_OPGU1);
        run.setConfigId(c.getId());
        run.setSourceLibelle(limit(c.getLibelle(), 255));
        run.setDeclencheur(declencheur);
        run.setUtilisateur(limit(username, 255));
        run.setStartedAt(start);
        run.setEndedAt(LocalDateTime.now());
        run.setFileName(limit(files, 500));
        run.setStatus(status);
        run.setLignesLues(lues);
        run.setLignesChargees(chargees);
        run.setDoublons(doublons);
        run.setHorsMois(0);
        run.setMessage(limit(message, 4000));
        runRepository.save(run);
    }

    // ============================================================ Modèle / connexion

    private SharepointOpGu1ConfigEntity require(Long id) {
        if (id == null) throw new NoSuchElementException("Onglet introuvable.");
        return configRepository.findById(id).orElseThrow(() -> new NoSuchElementException("Onglet introuvable."));
    }

    private AutoProcessingModel resolveModel(String modelId) {
        AutoProcessingModel m = resolveModelOrNull(modelId);
        if (m == null) {
            throw new IllegalArgumentException(modelId != null
                    ? "Modèle introuvable : " + modelId
                    : "Aucun modèle OPGU1 trouvé : choisissez le modèle à appliquer.");
        }
        return m;
    }

    private AutoProcessingModel resolveModelOrNull(String modelId) {
        if (modelId != null && !modelId.isBlank()) return modelRepository.findByModelId(modelId).orElse(null);
        return defaultModel();
    }

    /** Modèle dont le nom, le motif de fichier ou l'identifiant contient « OPGU1 » (modèle bancaire d'abord). */
    private AutoProcessingModel defaultModel() {
        return modelRepository.findAll().stream()
                .filter(m -> SharepointLink.normalize(m.getName()).contains(DEFAULT_MODEL_HINT)
                        || SharepointLink.normalize(m.getFilePattern()).contains(DEFAULT_MODEL_HINT)
                        || SharepointLink.normalize(m.getModelId()).contains(DEFAULT_MODEL_HINT))
                .min(Comparator.comparing((AutoProcessingModel m) -> !m.isBankModel())
                        .thenComparing(AutoProcessingModel::getId))
                .orElse(null);
    }

    private GraphClient.Credentials credentials() {
        SharepointSyncConfigEntity c = connexionRepository.findFirstByOrderByIdAsc()
                .orElseThrow(() -> new IllegalArgumentException("Connexion Microsoft non configurée (onglet Suivi OP)."));
        if (c.getClientSecretEnc() == null) {
            throw new IllegalArgumentException("Secret client non renseigné (onglet Suivi OP).");
        }
        return new GraphClient.Credentials(c.getAzureTenantId(), c.getClientId(), cipher.decrypt(c.getClientSecretEnc()));
    }

    // ============================================================ Planification

    /**
     * Chaque minute : lance les onglets dont un créneau horaire est passé, puis les relances dues
     * (pays manquants) selon l'intervalle de chaque onglet.
     */
    @Scheduled(cron = "${sharepoint.sync.check-cron:0 * * * * *}")
    public void tick() {
        if (!schedulerEnabled) return;
        List<Map<String, Object>> rows;
        try {
            rows = jdbcTemplate.queryForList(
                    "SELECT id, entreprise_id, heures_execution, last_auto_run_at, relance_minutes, relance_fin, complet_le "
                            + "FROM sharepoint_opgu1_config WHERE enabled = 1 AND supprime = 0 "
                            // Onglet partenaire du groupe transaction : vérifié par le job des onglets BO
                            + "AND NOT (groupe = 'TRANSACTION' AND COALESCE(role_fichiers, '') = 'PARTENAIRE')");
        } catch (DataAccessException e) {
            log.debug("Chargement SharePoint : lecture de la configuration impossible ({})", e.getMessage());
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        for (Map<String, Object> row : rows) {
            Long id = ((Number) row.get("id")).longValue();
            Long entrepriseId = ((Number) row.get("entreprise_id")).longValue();
            Object lastRaw = row.get("last_auto_run_at");
            LocalDateTime last = toLocalDateTime(lastRaw);
            List<java.time.LocalTime> heures;
            try {
                heures = HeuresLancement.parse((String) row.get("heures_execution"));
            } catch (IllegalArgumentException e) {
                continue;
            }
            LocalDateTime slot = HeuresLancement.dueSlot(heures, now, last);
            boolean relance = false;
            int claimed;
            if (slot != null) {
                claimed = jdbcTemplate.update(
                        "UPDATE sharepoint_opgu1_config SET last_auto_run_at = ? WHERE id = ? AND enabled = 1 AND supprime = 0 "
                                + "AND (last_auto_run_at IS NULL OR last_auto_run_at < ?)",
                        Timestamp.valueOf(now), id, Timestamp.valueOf(slot));
            } else {
                Integer minutes = row.get("relance_minutes") == null ? null : ((Number) row.get("relance_minutes")).intValue();
                LocalDate completLe = toLocalDate(row.get("complet_le"));
                if (!RelancePlanning.retryDue(heures, minutes, RelancePlanning.parseFin((String) row.get("relance_fin")),
                        completLe, last, now)) {
                    continue;
                }
                relance = true;
                // Réservation optimiste : personne n'a relancé depuis notre lecture
                claimed = jdbcTemplate.update(
                        "UPDATE sharepoint_opgu1_config SET last_auto_run_at = ? WHERE id = ? AND enabled = 1 AND supprime = 0 "
                                + "AND last_auto_run_at = ?",
                        Timestamp.valueOf(now), id, Timestamp.valueOf(last));
            }
            if (claimed != 1) continue;
            final boolean isRelance = relance;
            log.info("Chargement SharePoint : {} de l'onglet {} (entreprise {})",
                    isRelance ? "relance" : "lancement planifié " + slot.toLocalTime(), id, entrepriseId);
            try {
                taches.soumettre(entrepriseId, (isRelance ? "Relance" : "Chargement planifié") + " de l'onglet " + id,
                        "job planifié", () -> {
                            runScheduled(id, isRelance);
                            return null;
                        });
            } catch (IllegalStateException e) {
                log.warn("Chargement SharePoint (onglet {}) : {}", id, e.getMessage());
            }
        }
    }

    // ============================================================ Utilitaires

    private static LocalDateTime toLocalDateTime(Object v) {
        if (v == null) return null;
        if (v instanceof LocalDateTime ldt) return ldt;
        if (v instanceof Timestamp ts) return ts.toLocalDateTime();
        if (v instanceof java.util.Date d) return new Timestamp(d.getTime()).toLocalDateTime();
        return null;
    }

    private static LocalDate toLocalDate(Object v) {
        if (v == null) return null;
        if (v instanceof LocalDate d) return d;
        if (v instanceof java.sql.Date d) return d.toLocalDate();
        if (v instanceof LocalDateTime t) return t.toLocalDate();
        return null;
    }

    private static String trimToNull(String v) {
        return v == null || v.isBlank() ? null : v.trim();
    }

    private static String limit(String v, int max) {
        return v == null || v.length() <= max ? v : v.substring(0, max);
    }
}

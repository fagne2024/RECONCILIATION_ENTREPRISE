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
import com.reconciliation.tenant.TenantContext;
import com.reconciliation.util.CountryNormalizationUtil;
import com.reconciliation.util.HeuresLancement;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.usermodel.WorkbookFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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
 * <p>Un pays chargé pour une date est mémorisé ({@code sharepoint_opgu1_chargement}) : il n'est plus
 * retraité pour cette date. Chaque exécution part de J et remonte les N jours précédents (rattrapage) :
 * les fichiers d'une date antérieure pas encore chargée pour un pays sont traités à leur tour. Le job lance chaque onglet aux heures configurées, puis le relance toutes les
 * N minutes jusqu'à l'heure de fin tant qu'un pays manque ({@link RelancePlanning}). Les créneaux sont
 * réservés par un UPDATE conditionnel sur {@code last_auto_run_at} (une seule instance).</p>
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

    public static final String DECLENCHEUR_RELANCE = "RELANCE";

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
    private final OperationBancaireImportService importService;
    private final EntrepriseWatchFolderService watchFolderService;
    private final BigQueryConfigRepository bigQueryConfigRepository;
    private final GraphClient graph;
    private final OpGu1MailNotifier mailNotifier;
    private final SecretCipher cipher;
    private final JdbcTemplate jdbcTemplate;
    private final boolean schedulerEnabled;

    /** Onglets (id de configuration) en cours de traitement. */
    private final Set<Long> running = ConcurrentHashMap.newKeySet();
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "sharepoint-opgu1");
        t.setDaemon(true);
        return t;
    });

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
        this.schedulerEnabled = schedulerEnabled;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    // ================================================================ DTO

    public record ConfigView(Long id, String libelle, boolean enabled, String heuresExecution,
                             Integer relanceMinutes, String relanceFin, int rattrapageJours,
                             boolean mailActif, List<Long> mailProfils,
                             String folderUrl, String folderName, String filePattern,
                             String modelId, String modelName, boolean modelBancaire, String destination,
                             String envValue, boolean connexionPrete,
                             LocalDateTime lastAutoRunAt, LocalDateTime prochainLancement, LocalDate completLe,
                             boolean schedulerActif, LocalDateTime lastRunAt, String lastStatus, String lastMessage,
                             LocalDateTime updatedAt, String updatedBy) {}

    public record ConfigRequest(String libelle, Boolean enabled, String heuresExecution, Integer relanceMinutes,
                                String relanceFin, Integer rattrapageJours, Boolean mailActif, List<Long> mailProfils,
                                String folderUrl, String folderName, String filePattern,
                                String modelId, String envValue) {}

    /** Modèle proposé dans la liste de l'écran. */
    public record ModelOption(String modelId, String name, boolean bankModel, boolean parDefaut) {}

    /** Bilan d'un fichier d'un sous-dossier pays. */
    public record FileReport(String fichier, String fichierUrl, int lignesLues, int lignesRetenues, int chargees,
                             int doublons, int rejetees, List<String> erreurs, String erreur, String depose) {}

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

        String libelle = trimToNull(req.libelle());
        if (libelle == null) libelle = DEFAULT_LIBELLE;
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
        String modelId = trimToNull(req.modelId());
        String env = trimToNull(req.envValue());
        if (url != null) {
            if (url.length() > 2000) throw new IllegalArgumentException("Lien du dossier trop long.");
            SharepointLink.parseSite(url); // valide l'hôte *.sharepoint.com
        }
        if (pattern != null && pattern.length() > 200) throw new IllegalArgumentException("Motif du nom trop long.");
        if (env != null && env.length() > 50) throw new IllegalArgumentException("Valeur ENV trop longue.");
        if (modelId != null && modelRepository.findByModelId(modelId).isEmpty()) {
            throw new IllegalArgumentException("Modèle introuvable : " + modelId);
        }
        boolean enabled = Boolean.TRUE.equals(req.enabled());
        if (enabled && url == null) throw new IllegalArgumentException("Renseignez le lien du site ou du dossier avant d'activer le job.");
        if (enabled && !connexionPrete()) {
            throw new IllegalArgumentException("Renseignez la connexion Microsoft (onglet Suivi OP) avant d'activer le job.");
        }
        c.setLibelle(libelle);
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
        AutoProcessingModel model = resolveModelOrNull(c.getModelId());
        boolean bank = model == null || model.isBankModel();
        return new ConfigView(c.getId(), c.getLibelle(), Boolean.TRUE.equals(c.getEnabled()), c.getHeuresExecution(),
                c.getRelanceMinutes(), c.getRelanceFin(), rattrapage(c), !Boolean.FALSE.equals(c.getMailActif()),
                OpGu1MailNotifier.parseIds(c.getMailProfils()), c.getFolderUrl(), c.getFolderName(), c.getFilePattern(),
                c.getModelId(), model == null ? null : model.getName(), bank,
                bank ? DESTINATION_BANQUE : DESTINATION_DOSSIER, c.getEnvValue(), connexionPrete(),
                c.getLastAutoRunAt(), next, c.getCompletLe(), schedulerEnabled, c.getLastRunAt(), c.getLastStatus(),
                c.getLastMessage(), c.getUpdatedAt(), c.getUpdatedBy());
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

    // ============================================================ Exécution

    /** Test à blanc : fichiers du jour trouvés et lignes retenues par le modèle, sans rien charger. */
    public RunReport test(Long id) {
        SharepointOpGu1ConfigEntity c = require(id);
        return process(c, credentials(), true, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, null, LocalDate.now());
    }

    /**
     * Lancement manuel (les pays déjà chargés aujourd'hui sont passés).
     *
     * @throws IllegalStateException si l'onglet est déjà en cours de traitement
     */
    public RunReport runNow(Long id, String username) {
        SharepointOpGu1ConfigEntity c = require(id);
        if (!running.add(c.getId())) {
            throw new IllegalStateException("Un chargement est déjà en cours pour cet onglet, réessayez dans quelques instants.");
        }
        try {
            return process(c, credentials(), false, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, username, LocalDate.now());
        } finally {
            running.remove(c.getId());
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
        try {
            AutoProcessingModel model = resolveModel(c.getModelId());
            modelName = model.getName();
            destination = model.isBankModel() ? DESTINATION_BANQUE : DESTINATION_DOSSIER;
            Map<String, Object> pre = model.getPreProcessingConfig();
            int rules = ruleRepository.findByAutoProcessingModelIdOrderByRuleOrderAsc(model.getId()).size();
            List<String> unsupported = OpModelPipeline.unsupportedSteps(pre, rules);
            if (!unsupported.isEmpty()) {
                throw new IllegalArgumentException("Le modèle « " + model.getName() + " » utilise des étapes non reprises par "
                        + "le chargement automatique (" + String.join(", ", unsupported) + ") : utilisez le traitement "
                        + "automatique de l'écran pour ce modèle.");
            }
            // Même ordre que l'écran (liste de l'API, triée par nom de colonne)
            List<OpModelPipeline.Equivalence> equivalences = new ArrayList<>();
            for (ModelColumnEquivalenceEntity e : equivalenceRepository.findByModelIdOrderByColumnNameAsc(model.getModelId())) {
                equivalences.add(new OpModelPipeline.Equivalence(e.getColumnName(), e.getEquivalents(), e.getConditions()));
            }
            List<OpModelPipeline.RowFilter> filters = OpModelPipeline.rowFilters(pre);
            Set<String> expected = new LinkedHashSet<>();
            for (OpModelPipeline.Equivalence e : equivalences) {
                expected.add(e.columnName());
                if (e.equivalents() != null) expected.addAll(e.equivalents());
            }
            filters.forEach(f -> expected.add(f.column()));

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
            int rattrapage = rattrapage(c);
            // Pays déjà chargés de J-N à J (clé jour|pays)
            Map<String, SharepointOpGu1ChargementEntity> loaded = new HashMap<>();
            for (SharepointOpGu1ChargementEntity l
                    : chargementRepository.findByConfigIdAndJourBetween(c.getId(), day.minusDays(rattrapage), day)) {
                loaded.put(loadedKey(l.getJour(), l.getPays()), l);
            }
            Context ctx = new Context(c, creds, model, equivalences, filters, expected, day, rattrapage, dryRun);
            for (GraphClient.DriveChild folder : subfolders) {
                countries.addAll(processCountry(ctx, folder, loaded));
            }
            if (countries.stream().anyMatch(r -> SharepointSyncRunEntity.STATUS_ERREUR.equals(r.status()))) {
                status = SharepointSyncRunEntity.STATUS_ERREUR;
            }
            if (!dryRun && countries.stream().allMatch(r -> STATUS_DEJA_CHARGE.equals(r.status())
                    || SharepointSyncRunEntity.STATUS_OK.equals(r.status()))) {
                c.setCompletLe(day);
            }
            message = summary(countries, day, dryRun);
            if (!dryRun) {
                notifications.addAll(mailNotifier.notify(c, modelName, model.isBankModel(), countries));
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
        return new RunReport(c.getId(), c.getLibelle(), status, dossier, day.toString(), modelName, destination,
                countries, message, dryRun, notifications);
    }

    /** Paramètres communs d'une exécution. */
    private record Context(SharepointOpGu1ConfigEntity config, GraphClient.Credentials creds, AutoProcessingModel model,
                           List<OpModelPipeline.Equivalence> equivalences, List<OpModelPipeline.RowFilter> filters,
                           Set<String> expected, LocalDate day, int rattrapage, boolean dryRun) {}

    private static String loadedKey(LocalDate jour, String pays) {
        return jour + "|" + pays;
    }

    /**
     * Traite un sous-dossier pays de J-N à J : chaque date pas encore chargée pour ce pays est cherchée
     * (fichiers du dossier pays et des sous-dossiers des mois concernés). Retourne une ligne par date
     * antérieure traitée (fichiers trouvés) puis la ligne de J, qui liste les dates antérieures sans fichier.
     */
    private List<CountryReport> processCountry(Context ctx, GraphClient.DriveChild folder,
                                               Map<String, SharepointOpGu1ChargementEntity> loaded) {
        String code = CountryNormalizationUtil.normalizeToCode(folder.name());
        if (code == null || code.isBlank()) code = folder.name().trim().toUpperCase(Locale.ROOT);
        code = limit(code, 50);
        LocalDate today = ctx.day();
        List<LocalDate> pastTodo = new ArrayList<>();
        for (int i = ctx.rattrapage(); i >= 1; i--) {
            LocalDate d = today.minusDays(i);
            if (!loaded.containsKey(loadedKey(d, code))) pastTodo.add(d);
        }
        SharepointOpGu1ChargementEntity doneToday = loaded.get(loadedKey(today, code));
        if (doneToday != null && pastTodo.isEmpty()) return List.of(dejaCharge(folder, code, today, doneToday, List.of()));

        List<CountryReport> out = new ArrayList<>();
        List<String> missing = new ArrayList<>();
        try {
            String pattern = ctx.config().getFilePattern();
            Set<YearMonth> months = new LinkedHashSet<>();
            pastTodo.forEach(d -> months.add(YearMonth.from(d)));
            if (doneToday == null) months.add(YearMonth.from(today));
            YearMonth currentMonth = YearMonth.from(today);
            // Fichiers du dossier pays et des sous-dossiers des mois concernés (ex. SN/202611/OPGU1_20261130.xlsx)
            List<GraphClient.DriveChild> children = graph.listChildren(ctx.creds(), folder.driveId(), folder.itemId());
            List<GraphClient.DriveChild> candidates = new ArrayList<>(children);
            List<String> monthFolders = new ArrayList<>();
            List<String> otherFolders = new ArrayList<>();
            for (GraphClient.DriveChild sub : children) {
                if (!sub.folder()) continue;
                if (months.stream().anyMatch(m -> SharepointLink.nameHasMonth(sub.name(), m))) {
                    if (SharepointLink.nameHasMonth(sub.name(), currentMonth)) monthFolders.add(sub.name());
                    candidates.addAll(graph.listChildren(ctx.creds(), sub.driveId(), sub.itemId()));
                } else {
                    otherFolders.add(sub.name());
                }
            }
            List<GraphClient.DriveChild> workbooks = candidates.stream()
                    .filter(f -> !f.folder() && SharepointLink.isWorkbook(f.name()))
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
                out.add(processDay(ctx, folder, code, d, files));
            }

            if (doneToday != null) {
                out.add(dejaCharge(folder, code, today, doneToday, missing));
                return out;
            }
            List<GraphClient.DriveChild> files = filesOfDay(workbooks, today);
            if (files.isEmpty()) {
                String where = !monthFolders.isEmpty()
                        ? " (sous-dossier du mois : " + String.join(", ", monthFolders) + ")"
                        : otherFolders.isEmpty() ? "" : " (aucun sous-dossier du mois " + currentMonth + " parmi : "
                            + String.join(", ", otherFolders.subList(0, Math.min(10, otherFolders.size())))
                            + (otherFolders.size() > 10 ? "…" : "") + ")";
                out.add(new CountryReport(folder.name(), code, today.toString(), STATUS_AUCUN_FICHIER, List.of(),
                        "Aucun fichier Excel daté du " + today + (pattern == null ? "" : " contenant « " + pattern + " »")
                                + where + ".", missing));
                return out;
            }
            CountryReport r = processDay(ctx, folder, code, today, files);
            out.add(new CountryReport(r.dossier(), r.pays(), r.jour(), r.status(), r.fichiers(), r.message(), missing));
            return out;
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : e.getClass().getSimpleName() + (e.getMessage() != null ? " : " + e.getMessage() : "");
            out.add(new CountryReport(folder.name(), code, today.toString(), SharepointSyncRunEntity.STATUS_ERREUR,
                    List.of(), msg, missing));
            return out;
        }
    }

    private static List<GraphClient.DriveChild> filesOfDay(List<GraphClient.DriveChild> workbooks, LocalDate day) {
        return workbooks.stream().filter(f -> SharepointLink.nameHasDay(f.name(), day)).toList();
    }

    private static CountryReport dejaCharge(GraphClient.DriveChild folder, String code, LocalDate day,
                                            SharepointOpGu1ChargementEntity done, List<String> missing) {
        return new CountryReport(folder.name(), code, day.toString(), STATUS_DEJA_CHARGE, List.of(),
                "Déjà chargé à " + done.getChargeLe().format(HM)
                        + (done.getFichiers() != null ? " (" + done.getFichiers() + ")" : "") + ".", missing);
    }

    /** Traite les fichiers d'un pays pour une date et marque le pays chargé si tout s'est bien passé. */
    private CountryReport processDay(Context ctx, GraphClient.DriveChild folder, String code, LocalDate day,
                                     List<GraphClient.DriveChild> files) {
        List<FileReport> reports = new ArrayList<>();
        for (GraphClient.DriveChild file : files) {
            reports.add(processFile(ctx, file, code, day));
        }
        boolean error = reports.stream().anyMatch(r -> r.erreur() != null);
        if (!error && !ctx.dryRun()) markLoaded(ctx, code, day, reports);
        return new CountryReport(folder.name(), code, day.toString(),
                error ? SharepointSyncRunEntity.STATUS_ERREUR : SharepointSyncRunEntity.STATUS_OK, reports, null, List.of());
    }

    private void markLoaded(Context ctx, String code, LocalDate day, List<FileReport> reports) {
        SharepointOpGu1ChargementEntity l = new SharepointOpGu1ChargementEntity();
        l.setConfigId(ctx.config().getId());
        l.setJour(day);
        l.setPays(code);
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
        int read = 0;
        int kept = 0;
        try {
            byte[] content = graph.download(ctx.creds(), file.asFile());
            OpModelPipeline.Table table;
            try (Workbook wb = WorkbookFactory.create(new ByteArrayInputStream(content))) {
                table = OpModelPipeline.readFirstSheet(wb, ctx.expected());
            }
            read = table.rows().size();
            table = OpModelPipeline.normalize(table, ctx.equivalences());
            List<Map<String, Object>> rows = OpModelPipeline.applyRowFilters(table.rows(), ctx.filters());
            kept = rows.size();

            Map<String, Object> pre = ctx.model().getPreProcessingConfig();
            if (OpModelPipeline.declares(pre, "envColumn")) {
                String env = OpModelPipeline.declaredValue(pre, "envColumn");
                if (env == null) env = trimToNull(ctx.config().getEnvValue());
                if (env != null) OpModelPipeline.setColumn(rows, OpModelPipeline.ENV_COLUMN, env);
            }
            boolean hasPays = table.headers().stream().anyMatch(h -> OpModelPipeline.headerKey(h).equals("pays"));
            if (OpModelPipeline.declares(pre, "paysColumn") || !hasPays) {
                String fixed = OpModelPipeline.declaredValue(pre, "paysColumn");
                OpModelPipeline.setColumn(rows, OpModelPipeline.PAYS_COLUMN,
                        fixed != null ? fixed.toUpperCase(Locale.ROOT) : paysCode);
            }
            if (ctx.dryRun() || rows.isEmpty()) {
                return new FileReport(file.name(), file.webUrl(), read, kept, 0, 0, 0, List.of(), null, null);
            }
            String base = file.name().replaceAll("\\.[^.]+$", "");
            if (!ctx.model().isBankModel()) {
                String name = depositName(ctx.config().getLibelle(), paysCode, day, base);
                Path target = partnerFolder().resolve(name).normalize();
                if (!target.startsWith(partnerFolder())) throw new IllegalStateException("Nom de fichier invalide.");
                Files.createDirectories(target.getParent());
                Files.write(target, OpModelPipeline.toCsv(table.headers(), rows).getBytes(StandardCharsets.UTF_8));
                return new FileReport(file.name(), file.webUrl(), read, kept, rows.size(), 0, 0, List.of(), null, name);
            }
            byte[] xlsx = OpModelPipeline.toXlsx(OpModelPipeline.toImportRows(rows));
            // Doublons : aucun accepté (ensemble vide) → les lignes déjà en base sont écartées
            OperationBancaireImportService.ImportResult res = importService.importFile(
                    new BytesMultipartFile(base + "-operations.xlsx", xlsx), Set.of());
            List<String> errors = res.errors.size() > 5 ? res.errors.subList(0, 5) : res.errors;
            return new FileReport(file.name(), file.webUrl(), read, kept, res.saved, res.duplicatesIgnored,
                    res.errors.size(), new ArrayList<>(errors), null, null);
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : "Fichier illisible ou non chargé (" + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " : " + e.getMessage() : "") + ")";
            log.warn("Chargement SharePoint, fichier {} : {}", file.name(), msg);
            return new FileReport(file.name(), file.webUrl(), read, kept, 0, 0, 0, List.of(), msg, null);
        }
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
                            + "FROM sharepoint_opgu1_config WHERE enabled = 1");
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
                        "UPDATE sharepoint_opgu1_config SET last_auto_run_at = ? WHERE id = ? AND enabled = 1 "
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
                        "UPDATE sharepoint_opgu1_config SET last_auto_run_at = ? WHERE id = ? AND enabled = 1 "
                                + "AND last_auto_run_at = ?",
                        Timestamp.valueOf(now), id, Timestamp.valueOf(last));
            }
            if (claimed != 1) continue;
            final boolean isRelance = relance;
            log.info("Chargement SharePoint : {} de l'onglet {} (entreprise {})",
                    isRelance ? "relance" : "lancement planifié " + slot.toLocalTime(), id, entrepriseId);
            executor.submit(() -> {
                try {
                    TenantContext.runAs(entrepriseId, () -> runScheduled(id, isRelance));
                } catch (Exception e) {
                    log.error("Chargement SharePoint (onglet {}) : {}", id, e.getMessage(), e);
                }
            });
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

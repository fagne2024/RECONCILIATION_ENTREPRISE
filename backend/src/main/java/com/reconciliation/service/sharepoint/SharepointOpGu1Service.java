package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.AutoProcessingModel;
import com.reconciliation.entity.ModelColumnEquivalenceEntity;
import com.reconciliation.entity.SharepointOpGu1ConfigEntity;
import com.reconciliation.entity.SharepointSyncConfigEntity;
import com.reconciliation.entity.SharepointSyncRunEntity;
import com.reconciliation.repository.AutoProcessingModelRepository;
import com.reconciliation.repository.ColumnProcessingRuleRepository;
import com.reconciliation.repository.ModelColumnEquivalenceRepository;
import com.reconciliation.repository.SharepointOpGu1ConfigRepository;
import com.reconciliation.repository.SharepointSyncConfigRepository;
import com.reconciliation.repository.SharepointSyncRunRepository;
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
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Synchronisation SharePoint, onglet « OP GU1 » : dossier OneDrive / SharePoint avec un
 * sous-dossier par pays. Pour chaque sous-dossier, les classeurs Excel dont le nom porte la date
 * du jour sont traités par le modèle choisi (OPGU1 par défaut, voir {@link OpModelPipeline}) puis
 * chargés dans les opérations bancaires par l'import habituel ; les lignes déjà présentes en base
 * (doublons) sont écartées, comme le refus du pop-up de l'import manuel.
 *
 * <p>Le job vérifie chaque minute si une heure de lancement est passée ; la colonne
 * {@code last_auto_run_at} est réservée par un UPDATE conditionnel (une seule instance par créneau).</p>
 */
@Service
@Slf4j
public class SharepointOpGu1Service {

    /** Motif reconnaissant le modèle par défaut (nom, motif de fichier ou identifiant). */
    static final String DEFAULT_MODEL_HINT = "opgu1";

    /** Dossier cherché dans le site du lien quand aucun nom n'est configuré. */
    public static final String DEFAULT_FOLDER_NAME = "OPGU1";

    private final SharepointOpGu1ConfigRepository configRepository;
    private final SharepointSyncConfigRepository connexionRepository;
    private final SharepointSyncRunRepository runRepository;
    private final AutoProcessingModelRepository modelRepository;
    private final ModelColumnEquivalenceRepository equivalenceRepository;
    private final ColumnProcessingRuleRepository ruleRepository;
    private final OperationBancaireImportService importService;
    private final GraphClient graph;
    private final SecretCipher cipher;
    private final JdbcTemplate jdbcTemplate;
    private final boolean schedulerEnabled;

    private final Set<Long> running = ConcurrentHashMap.newKeySet();
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "sharepoint-opgu1");
        t.setDaemon(true);
        return t;
    });

    public SharepointOpGu1Service(SharepointOpGu1ConfigRepository configRepository,
                                  SharepointSyncConfigRepository connexionRepository,
                                  SharepointSyncRunRepository runRepository,
                                  AutoProcessingModelRepository modelRepository,
                                  ModelColumnEquivalenceRepository equivalenceRepository,
                                  ColumnProcessingRuleRepository ruleRepository,
                                  OperationBancaireImportService importService,
                                  GraphClient graph,
                                  SecretCipher cipher,
                                  JdbcTemplate jdbcTemplate,
                                  @Value("${sharepoint.sync.scheduler-enabled:true}") boolean schedulerEnabled) {
        this.configRepository = configRepository;
        this.connexionRepository = connexionRepository;
        this.runRepository = runRepository;
        this.modelRepository = modelRepository;
        this.equivalenceRepository = equivalenceRepository;
        this.ruleRepository = ruleRepository;
        this.importService = importService;
        this.graph = graph;
        this.cipher = cipher;
        this.jdbcTemplate = jdbcTemplate;
        this.schedulerEnabled = schedulerEnabled;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    // ================================================================ DTO

    public record ConfigView(boolean enabled, String heuresExecution, String folderUrl, String folderName, String filePattern,
                             String modelId, String modelName, String envValue, boolean connexionPrete,
                             LocalDateTime lastAutoRunAt, LocalDateTime prochainLancement, boolean schedulerActif,
                             LocalDateTime lastRunAt, String lastStatus, String lastMessage,
                             LocalDateTime updatedAt, String updatedBy) {}

    public record ConfigRequest(Boolean enabled, String heuresExecution, String folderUrl, String folderName, String filePattern,
                                String modelId, String envValue) {}

    /** Modèle proposé dans la liste de l'écran. */
    public record ModelOption(String modelId, String name, boolean bankModel, boolean parDefaut) {}

    /** Bilan d'un fichier d'un sous-dossier pays. */
    public record FileReport(String fichier, String fichierUrl, int lignesLues, int lignesRetenues, int chargees,
                             int doublons, int rejetees, List<String> erreurs, String erreur) {}

    /** Bilan d'un sous-dossier pays. */
    public record CountryReport(String dossier, String pays, String status, List<FileReport> fichiers, String message) {}

    /** Bilan d'une exécution (ou d'un test à blanc). */
    public record RunReport(String status, String dossier, String jour, String modele, List<CountryReport> pays,
                            String message, boolean test) {}

    public static final String STATUS_AUCUN_FICHIER = "AUCUN_FICHIER";

    // ======================================================== Configuration

    public ConfigView getConfig() {
        return toView(configRepository.findFirstByOrderByIdAsc().orElseGet(SharepointOpGu1ConfigEntity::new));
    }

    public ConfigView saveConfig(ConfigRequest req, String username) {
        if (req == null) throw new IllegalArgumentException("Configuration absente.");
        SharepointOpGu1ConfigEntity c = configRepository.findFirstByOrderByIdAsc().orElseGet(SharepointOpGu1ConfigEntity::new);
        boolean wasEnabled = Boolean.TRUE.equals(c.getEnabled());
        String oldHeures = c.getHeuresExecution();

        String heures = HeuresLancement.normalize(req.heuresExecution());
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
        c.setHeuresExecution(heures);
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

    /** Modèles proposés (modèles bancaires d'abord) ; le modèle par défaut est marqué. */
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
        return new ConfigView(Boolean.TRUE.equals(c.getEnabled()), c.getHeuresExecution(), c.getFolderUrl(),
                c.getFolderName(), c.getFilePattern(), c.getModelId(), model == null ? null : model.getName(), c.getEnvValue(),
                connexionPrete(), c.getLastAutoRunAt(), next, schedulerEnabled, c.getLastRunAt(), c.getLastStatus(),
                c.getLastMessage(), c.getUpdatedAt(), c.getUpdatedBy());
    }

    private boolean connexionPrete() {
        return connexionRepository.findFirstByOrderByIdAsc()
                .map(x -> x.getAzureTenantId() != null && x.getClientId() != null && x.getClientSecretEnc() != null)
                .orElse(false);
    }

    // ============================================================ Historique

    public List<SharepointSyncRunEntity> history() {
        return runRepository.findTop50ByOngletOrderByStartedAtDescIdDesc(SharepointSyncRunEntity.ONGLET_OPGU1);
    }

    // ============================================================ Exécution

    /** Test à blanc : fichiers du jour trouvés et lignes retenues par le modèle, sans rien charger. */
    public RunReport test() {
        SharepointOpGu1ConfigEntity c = requireConfig();
        return process(c, credentials(), true, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, null, LocalDate.now());
    }

    /**
     * Lancement manuel.
     *
     * @throws IllegalStateException si un traitement est déjà en cours pour l'entreprise
     */
    public RunReport runNow(String username) {
        Long entrepriseId = TenantContext.get();
        if (!running.add(entrepriseId)) {
            throw new IllegalStateException("Un chargement OP GU1 est déjà en cours, réessayez dans quelques instants.");
        }
        try {
            SharepointOpGu1ConfigEntity c = requireConfig();
            return process(c, credentials(), false, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, username, LocalDate.now());
        } finally {
            running.remove(entrepriseId);
        }
    }

    /** Lancement planifié pour l'entreprise courante (thread du job). */
    void runScheduled() {
        Long entrepriseId = TenantContext.get();
        if (!running.add(entrepriseId)) {
            log.info("OP GU1 SharePoint (entreprise {}) : déjà en cours, créneau ignoré", entrepriseId);
            return;
        }
        try {
            SharepointOpGu1ConfigEntity c = configRepository.findFirstByOrderByIdAsc().orElse(null);
            if (c == null) return;
            GraphClient.Credentials creds;
            try {
                creds = credentials();
            } catch (RuntimeException e) {
                log.warn("OP GU1 SharePoint (entreprise {}) : {}", entrepriseId, e.getMessage());
                saveRun(c, SharepointSyncRunEntity.DECLENCHEUR_AUTO, "job planifié", LocalDateTime.now(), null,
                        SharepointSyncRunEntity.STATUS_ERREUR, 0, 0, 0, e.getMessage());
                return;
            }
            RunReport r = process(c, creds, false, SharepointSyncRunEntity.DECLENCHEUR_AUTO, "job planifié", LocalDate.now());
            log.info("OP GU1 SharePoint (entreprise {}) : {} — {}", entrepriseId, r.status(), r.message());
        } finally {
            running.remove(entrepriseId);
        }
    }

    private RunReport process(SharepointOpGu1ConfigEntity c, GraphClient.Credentials creds, boolean dryRun,
                              String declencheur, String username, LocalDate day) {
        LocalDateTime start = LocalDateTime.now();
        List<CountryReport> countries = new ArrayList<>();
        String status = SharepointSyncRunEntity.STATUS_OK;
        String message;
        String dossier = null;
        String modelName = null;
        try {
            AutoProcessingModel model = resolveModel(c.getModelId());
            modelName = model.getName();
            Map<String, Object> pre = model.getPreProcessingConfig();
            int rules = ruleRepository.findByAutoProcessingModelIdOrderByRuleOrderAsc(model.getId()).size();
            List<String> unsupported = OpModelPipeline.unsupportedSteps(pre, rules);
            if (!unsupported.isEmpty()) {
                throw new IllegalArgumentException("Le modèle « " + model.getName() + " » utilise des étapes non reprises par "
                        + "le chargement automatique (" + String.join(", ", unsupported) + ") : utilisez le traitement "
                        + "automatique de l'écran Banque pour ce modèle.");
            }
            List<OpModelPipeline.Equivalence> equivalences = new ArrayList<>();
            for (ModelColumnEquivalenceEntity e : equivalenceRepository.findByModelIdOrderByColumnNameAsc(model.getModelId())) {
                equivalences.add(new OpModelPipeline.Equivalence(e.getColumnName(), e.getEquivalents(), e.getConditions()));
            }
            // Même ordre que l'écran (liste de l'API, triée par nom de colonne)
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
            for (GraphClient.DriveChild folder : subfolders) {
                countries.add(processCountry(c, creds, folder, model, equivalences, filters, expected, day, dryRun));
            }
            if (countries.stream().anyMatch(r -> SharepointSyncRunEntity.STATUS_ERREUR.equals(r.status()))) {
                status = SharepointSyncRunEntity.STATUS_ERREUR;
            }
            message = summary(countries, dryRun);
        } catch (Exception e) {
            status = SharepointSyncRunEntity.STATUS_ERREUR;
            message = e instanceof GraphClient.GraphException || e instanceof IllegalArgumentException
                    ? e.getMessage()
                    : "Erreur inattendue : " + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " (" + e.getMessage() + ")" : "");
            if (!(e instanceof GraphClient.GraphException) && !(e instanceof IllegalArgumentException)) {
                log.error("OP GU1 SharePoint : {}", e.getMessage(), e);
            }
        }

        if (!dryRun) {
            c.setLastRunAt(LocalDateTime.now());
            c.setLastStatus(status);
            c.setLastMessage(limit(message, 2000));
            configRepository.save(c);
            List<String> files = new ArrayList<>();
            countries.forEach(r -> r.fichiers().forEach(f -> files.add(f.fichier())));
            saveRun(c, declencheur, username, start, files.isEmpty() ? null : String.join(", ", files), status,
                    countries.stream().flatMap(r -> r.fichiers().stream()).mapToInt(FileReport::lignesRetenues).sum(),
                    countries.stream().flatMap(r -> r.fichiers().stream()).mapToInt(FileReport::chargees).sum(),
                    countries.stream().flatMap(r -> r.fichiers().stream()).mapToInt(FileReport::doublons).sum(),
                    message);
        }
        return new RunReport(status, dossier, day.toString(), modelName, countries, message, dryRun);
    }

    private CountryReport processCountry(SharepointOpGu1ConfigEntity c, GraphClient.Credentials creds,
                                         GraphClient.DriveChild folder, AutoProcessingModel model,
                                         List<OpModelPipeline.Equivalence> equivalences,
                                         List<OpModelPipeline.RowFilter> filters, Set<String> expected,
                                         LocalDate day, boolean dryRun) {
        String code = CountryNormalizationUtil.normalizeToCode(folder.name());
        if (code == null || code.isBlank()) code = folder.name().trim().toUpperCase(Locale.ROOT);
        List<FileReport> reports = new ArrayList<>();
        try {
            String pattern = c.getFilePattern();
            // Fichiers du dossier pays et de son sous-dossier du mois (ex. SN/202611/OPGU1_20261130.xlsx)
            List<GraphClient.DriveChild> children = graph.listChildren(creds, folder.driveId(), folder.itemId());
            List<GraphClient.DriveChild> candidates = new ArrayList<>(children);
            List<String> monthFolders = new ArrayList<>();
            List<String> otherFolders = new ArrayList<>();
            YearMonth month = YearMonth.from(day);
            for (GraphClient.DriveChild sub : children) {
                if (!sub.folder()) continue;
                if (SharepointLink.nameHasMonth(sub.name(), month)) {
                    monthFolders.add(sub.name());
                    candidates.addAll(graph.listChildren(creds, sub.driveId(), sub.itemId()));
                } else {
                    otherFolders.add(sub.name());
                }
            }
            List<GraphClient.DriveChild> files = candidates.stream()
                    .filter(f -> !f.folder() && SharepointLink.isWorkbook(f.name()))
                    .filter(f -> SharepointLink.nameHasDay(f.name(), day))
                    .filter(f -> pattern == null || SharepointLink.normalize(f.name()).contains(SharepointLink.normalize(pattern)))
                    .sorted(Comparator.comparing(GraphClient.DriveChild::name, String.CASE_INSENSITIVE_ORDER))
                    .toList();
            if (files.isEmpty()) {
                String where = !monthFolders.isEmpty()
                        ? " (sous-dossier du mois : " + String.join(", ", monthFolders) + ")"
                        : otherFolders.isEmpty() ? "" : " (aucun sous-dossier du mois " + month + " parmi : "
                            + String.join(", ", otherFolders.subList(0, Math.min(10, otherFolders.size())))
                            + (otherFolders.size() > 10 ? "…" : "") + ")";
                return new CountryReport(folder.name(), code, STATUS_AUCUN_FICHIER, reports,
                        "Aucun fichier Excel daté du " + day + (pattern == null ? "" : " contenant « " + pattern + " »") + where + ".");
            }
            for (GraphClient.DriveChild file : files) {
                reports.add(processFile(c, creds, file, model, equivalences, filters, expected, code, dryRun));
            }
            boolean error = reports.stream().anyMatch(r -> r.erreur() != null);
            return new CountryReport(folder.name(), code,
                    error ? SharepointSyncRunEntity.STATUS_ERREUR : SharepointSyncRunEntity.STATUS_OK, reports, null);
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : e.getClass().getSimpleName() + (e.getMessage() != null ? " : " + e.getMessage() : "");
            return new CountryReport(folder.name(), code, SharepointSyncRunEntity.STATUS_ERREUR, reports, msg);
        }
    }

    private FileReport processFile(SharepointOpGu1ConfigEntity c, GraphClient.Credentials creds,
                                   GraphClient.DriveChild file, AutoProcessingModel model,
                                   List<OpModelPipeline.Equivalence> equivalences,
                                   List<OpModelPipeline.RowFilter> filters, Set<String> expected,
                                   String paysCode, boolean dryRun) {
        int read = 0;
        int kept = 0;
        try {
            byte[] content = graph.download(creds, file.asFile());
            OpModelPipeline.Table table;
            try (Workbook wb = WorkbookFactory.create(new ByteArrayInputStream(content))) {
                table = OpModelPipeline.readFirstSheet(wb, expected);
            }
            read = table.rows().size();
            table = OpModelPipeline.normalize(table, equivalences);
            List<Map<String, Object>> rows = OpModelPipeline.applyRowFilters(table.rows(), filters);
            kept = rows.size();

            Map<String, Object> pre = model.getPreProcessingConfig();
            if (OpModelPipeline.declares(pre, "envColumn")) {
                String env = OpModelPipeline.declaredValue(pre, "envColumn");
                if (env == null) env = trimToNull(c.getEnvValue());
                if (env != null) OpModelPipeline.setColumn(rows, OpModelPipeline.ENV_COLUMN, env);
            }
            boolean hasPays = table.headers().stream().anyMatch(h -> OpModelPipeline.headerKey(h).equals("pays"));
            if (OpModelPipeline.declares(pre, "paysColumn") || !hasPays) {
                String fixed = OpModelPipeline.declaredValue(pre, "paysColumn");
                OpModelPipeline.setColumn(rows, OpModelPipeline.PAYS_COLUMN,
                        fixed != null ? fixed.toUpperCase(Locale.ROOT) : paysCode);
            }
            if (dryRun || rows.isEmpty()) {
                return new FileReport(file.name(), file.webUrl(), read, kept, 0, 0, 0, List.of(), null);
            }
            byte[] xlsx = OpModelPipeline.toXlsx(OpModelPipeline.toImportRows(rows));
            String base = file.name().replaceAll("\\.[^.]+$", "");
            // Doublons : aucun accepté (ensemble vide) → les lignes déjà en base sont écartées
            OperationBancaireImportService.ImportResult res = importService.importFile(
                    new BytesMultipartFile(base + "-operations.xlsx", xlsx), Set.of());
            List<String> errors = res.errors.size() > 5 ? res.errors.subList(0, 5) : res.errors;
            return new FileReport(file.name(), file.webUrl(), read, kept, res.saved, res.duplicatesIgnored,
                    res.errors.size(), new ArrayList<>(errors), null);
        } catch (Exception e) {
            String msg = e instanceof GraphClient.GraphException ? e.getMessage()
                    : "Fichier illisible ou non chargé (" + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " : " + e.getMessage() : "") + ")";
            log.warn("OP GU1 SharePoint, fichier {} : {}", file.name(), msg);
            return new FileReport(file.name(), file.webUrl(), read, kept, 0, 0, 0, List.of(), msg);
        }
    }

    private static String summary(List<CountryReport> countries, boolean dryRun) {
        List<String> parts = new ArrayList<>();
        for (CountryReport r : countries) {
            if (r.fichiers().isEmpty()) {
                parts.add(r.dossier() + " : " + (r.message() == null ? "aucun fichier" : r.message()));
                continue;
            }
            int kept = r.fichiers().stream().mapToInt(FileReport::lignesRetenues).sum();
            StringBuilder sb = new StringBuilder(r.dossier()).append(" : ");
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
            parts.add(sb.toString());
        }
        return parts.isEmpty() ? "Aucun sous-dossier." : String.join(" ; ", parts);
    }

    private void saveRun(SharepointOpGu1ConfigEntity c, String declencheur, String username, LocalDateTime start,
                         String files, String status, int lues, int chargees, int doublons, String message) {
        SharepointSyncRunEntity run = new SharepointSyncRunEntity();
        run.setOnglet(SharepointSyncRunEntity.ONGLET_OPGU1);
        run.setSourceLibelle("OP GU1");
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

    private SharepointOpGu1ConfigEntity requireConfig() {
        return configRepository.findFirstByOrderByIdAsc()
                .orElseThrow(() -> new IllegalArgumentException("Onglet OP GU1 non configuré : enregistrez d'abord le lien du dossier."));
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

    /** Chaque minute : lance les entreprises dont un créneau horaire est passé et pas encore exécuté. */
    @Scheduled(cron = "${sharepoint.sync.check-cron:0 * * * * *}")
    public void tick() {
        if (!schedulerEnabled) return;
        List<Map<String, Object>> rows;
        try {
            rows = jdbcTemplate.queryForList(
                    "SELECT entreprise_id, heures_execution, last_auto_run_at FROM sharepoint_opgu1_config WHERE enabled = 1");
        } catch (DataAccessException e) {
            log.debug("OP GU1 SharePoint : lecture de la configuration impossible ({})", e.getMessage());
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        for (Map<String, Object> row : rows) {
            Long entrepriseId = ((Number) row.get("entreprise_id")).longValue();
            LocalDateTime last = toLocalDateTime(row.get("last_auto_run_at"));
            LocalDateTime slot;
            try {
                slot = HeuresLancement.dueSlot(HeuresLancement.parse((String) row.get("heures_execution")), now, last);
            } catch (IllegalArgumentException e) {
                continue;
            }
            if (slot == null) continue;
            int claimed = jdbcTemplate.update(
                    "UPDATE sharepoint_opgu1_config SET last_auto_run_at = ? WHERE entreprise_id = ? AND enabled = 1 "
                            + "AND (last_auto_run_at IS NULL OR last_auto_run_at < ?)",
                    Timestamp.valueOf(now), entrepriseId, Timestamp.valueOf(slot));
            if (claimed != 1) continue;
            log.info("OP GU1 SharePoint : lancement planifié {} pour l'entreprise {}", slot.toLocalTime(), entrepriseId);
            executor.submit(() -> {
                try {
                    TenantContext.runAs(entrepriseId, this::runScheduled);
                } catch (Exception e) {
                    log.error("OP GU1 SharePoint (entreprise {}) : {}", entrepriseId, e.getMessage(), e);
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

    private static String trimToNull(String v) {
        return v == null || v.isBlank() ? null : v.trim();
    }

    private static String limit(String v, int max) {
        return v == null || v.length() <= max ? v : v.substring(0, max);
    }
}

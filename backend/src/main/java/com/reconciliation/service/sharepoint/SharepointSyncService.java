package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.SharepointSyncConfigEntity;
import com.reconciliation.entity.SharepointSyncRunEntity;
import com.reconciliation.entity.SharepointSyncSourceEntity;
import com.reconciliation.repository.SharepointSyncConfigRepository;
import com.reconciliation.repository.SharepointSyncRunRepository;
import com.reconciliation.repository.SharepointSyncSourceRepository;
import com.reconciliation.service.SuiviCompenseOpImportService;
import com.reconciliation.service.SuiviCompenseOpSaveService;
import com.reconciliation.tenant.TenantContext;
import com.reconciliation.util.HeuresLancement;
import lombok.extern.slf4j.Slf4j;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Synchronisation SharePoint → suivi des compenses OP (écran Banque).
 *
 * <p>Pour chaque lien configuré : recherche du dernier classeur du site (motif du nom, mois
 * AAAAMM le plus récent), lecture des feuilles « Compense client » et « Compense fournisseur »
 * à partir de la ligne qui suit la dernière ligne chargée, puis enregistrement des lignes du
 * mois du fichier sans doublon ({@link SuiviCompenseOpSaveService}).</p>
 *
 * <p>Le job vérifie chaque minute si une heure de lancement configurée est passée ; la
 * colonne {@code last_auto_run_at} est réservée par un UPDATE conditionnel, de sorte qu'une
 * seule instance (dev / prod sur la même base) lance un créneau donné.</p>
 *
 * <p>Lancements planifiés et manuels passent par la file {@link SharepointTaches} (un classeur à la
 * fois, en arrière-plan) ; seules les feuilles client / fournisseur du classeur sont lues, en flux
 * ({@link ClasseurLeger}).</p>
 */
@Service
@Slf4j
public class SharepointSyncService {

    public static final String DEFAULT_SHEET_CLIENT = "Compense client";
    public static final String DEFAULT_SHEET_FOURNISSEUR = "Compense fournisseur";

    private static final Pattern IDENTIFIANT = Pattern.compile("^[A-Za-z0-9.\\-]{1,100}$");

    private final SharepointSyncConfigRepository configRepository;
    private final SharepointSyncSourceRepository sourceRepository;
    private final SharepointSyncRunRepository runRepository;
    private final SuiviCompenseOpImportService importService;
    private final SuiviCompenseOpSaveService saveService;
    private final GraphClient graph;
    private final SecretCipher cipher;
    private final JdbcTemplate jdbcTemplate;
    private final SharepointTaches taches;
    private final boolean schedulerEnabled;

    /** Entreprises dont une synchronisation est en file ou en cours sur cette instance. */
    private final Set<Long> running = ConcurrentHashMap.newKeySet();

    public SharepointSyncService(SharepointSyncConfigRepository configRepository,
                                 SharepointSyncSourceRepository sourceRepository,
                                 SharepointSyncRunRepository runRepository,
                                 SuiviCompenseOpImportService importService,
                                 SuiviCompenseOpSaveService saveService,
                                 GraphClient graph,
                                 SecretCipher cipher,
                                 JdbcTemplate jdbcTemplate,
                                 SharepointTaches taches,
                                 @Value("${sharepoint.sync.scheduler-enabled:true}") boolean schedulerEnabled) {
        this.configRepository = configRepository;
        this.sourceRepository = sourceRepository;
        this.runRepository = runRepository;
        this.importService = importService;
        this.saveService = saveService;
        this.graph = graph;
        this.cipher = cipher;
        this.jdbcTemplate = jdbcTemplate;
        this.taches = taches;
        this.schedulerEnabled = schedulerEnabled;
    }

    // ================================================================ DTO

    public record ConfigView(boolean enabled, String heuresExecution, String azureTenantId, String clientId,
                             boolean clientSecretDefini, LocalDateTime lastAutoRunAt, LocalDateTime prochainLancement,
                             boolean schedulerActif, LocalDateTime updatedAt, String updatedBy) {}

    public record ConfigRequest(Boolean enabled, String heuresExecution, String azureTenantId, String clientId,
                                String clientSecret, Boolean effacerSecret) {}

    public record SourceRequest(String libelle, String url, String filePattern, String sheetClient,
                                String sheetFournisseur, Boolean enabled) {}

    /** Bilan d'une feuille pour une exécution ou un test. */
    public record SheetReport(String feuille, String feuilleTrouvee, int lignesExaminees, int aCharger,
                              int chargees, int doublons, int horsMois, int incompletes, boolean curseurReinitialise,
                              String erreur) {}

    /** Bilan d'un lien (exécution réelle ou test à blanc). */
    public record SourceReport(Long sourceId, String libelle, String status, String fichier, String fichierUrl,
                               OffsetDateTime fichierModifie, String mois, LocalDate jour, int fichiersTrouves,
                               List<SheetReport> feuilles, String message, boolean test) {}

    // ======================================================== Configuration

    public ConfigView getConfig() {
        return toView(configRepository.findFirstByOrderByIdAsc().orElseGet(SharepointSyncConfigEntity::new));
    }

    public ConfigView saveConfig(ConfigRequest req, String username) {
        if (req == null) throw new IllegalArgumentException("Configuration absente.");
        SharepointSyncConfigEntity c = configRepository.findFirstByOrderByIdAsc().orElseGet(SharepointSyncConfigEntity::new);
        boolean wasEnabled = Boolean.TRUE.equals(c.getEnabled());
        String oldHeures = c.getHeuresExecution();

        String heures = normalizeHeures(req.heuresExecution());
        String tenantId = trimToNull(req.azureTenantId());
        String clientId = trimToNull(req.clientId());
        if (tenantId != null && !IDENTIFIANT.matcher(tenantId).matches()) {
            throw new IllegalArgumentException("ID d'annuaire (tenant) invalide : GUID ou domaine attendu (ex. contoso.onmicrosoft.com).");
        }
        if (clientId != null && !IDENTIFIANT.matcher(clientId).matches()) {
            throw new IllegalArgumentException("ID d'application (client) invalide : GUID attendu.");
        }
        c.setHeuresExecution(heures);
        c.setAzureTenantId(tenantId);
        c.setClientId(clientId);
        if (Boolean.TRUE.equals(req.effacerSecret())) {
            c.setClientSecretEnc(null);
        } else if (req.clientSecret() != null && !req.clientSecret().isBlank()) {
            c.setClientSecretEnc(cipher.encrypt(req.clientSecret().trim()));
        }
        boolean enabled = Boolean.TRUE.equals(req.enabled());
        if (enabled && (tenantId == null || clientId == null || c.getClientSecretEnc() == null)) {
            throw new IllegalArgumentException("Renseignez la connexion Microsoft (annuaire, application, secret) avant d'activer le job.");
        }
        c.setEnabled(enabled);
        // Nouveau planning : il s'applique à partir du prochain créneau (pas de rattrapage immédiat)
        if (enabled && (!wasEnabled || !heures.equals(oldHeures))) {
            c.setLastAutoRunAt(LocalDateTime.now());
        }
        c.setUpdatedAt(LocalDateTime.now());
        c.setUpdatedBy(trimToNull(username));
        return toView(configRepository.save(c));
    }

    /** Vérifie que le compte applicatif obtient un jeton Microsoft. */
    public void testConnexion() {
        graph.checkCredentials(credentials());
    }

    private ConfigView toView(SharepointSyncConfigEntity c) {
        LocalDateTime next = null;
        if (Boolean.TRUE.equals(c.getEnabled())) {
            try {
                next = nextSlot(parseHeures(c.getHeuresExecution()), LocalDateTime.now(), c.getLastAutoRunAt());
            } catch (IllegalArgumentException ignored) { }
        }
        return new ConfigView(Boolean.TRUE.equals(c.getEnabled()), c.getHeuresExecution(), c.getAzureTenantId(),
                c.getClientId(), c.getClientSecretEnc() != null, c.getLastAutoRunAt(), next, schedulerEnabled,
                c.getUpdatedAt(), c.getUpdatedBy());
    }

    // ================================================================ Liens

    public List<SharepointSyncSourceEntity> listSources() {
        return sourceRepository.findAllByOrderByIdAsc();
    }

    public SharepointSyncSourceEntity createSource(SourceRequest req) {
        SharepointSyncSourceEntity s = new SharepointSyncSourceEntity();
        s.setCreatedAt(LocalDateTime.now());
        apply(s, req);
        return sourceRepository.save(s);
    }

    public SharepointSyncSourceEntity updateSource(Long id, SourceRequest req) {
        SharepointSyncSourceEntity s = sourceRepository.findById(id)
                .orElseThrow(() -> new java.util.NoSuchElementException("Lien introuvable."));
        String oldUrl = s.getUrl();
        String oldPattern = s.getFilePattern();
        apply(s, req);
        // Autre site ou autre fichier : le curseur ne s'applique plus
        if (!s.getUrl().equals(oldUrl) || !java.util.Objects.equals(s.getFilePattern(), oldPattern)) {
            clearCursor(s);
        }
        return sourceRepository.save(s);
    }

    public void deleteSource(Long id) {
        SharepointSyncSourceEntity s = sourceRepository.findById(id)
                .orElseThrow(() -> new java.util.NoSuchElementException("Lien introuvable."));
        sourceRepository.delete(s);
    }

    /** Oublie le dernier fichier et les dernières lignes : le prochain scan relit tout (doublons écartés). */
    public SharepointSyncSourceEntity resetCursor(Long id) {
        SharepointSyncSourceEntity s = sourceRepository.findById(id)
                .orElseThrow(() -> new java.util.NoSuchElementException("Lien introuvable."));
        clearCursor(s);
        s.setUpdatedAt(LocalDateTime.now());
        return sourceRepository.save(s);
    }

    private void apply(SharepointSyncSourceEntity s, SourceRequest req) {
        if (req == null) throw new IllegalArgumentException("Lien absent.");
        String libelle = trimToNull(req.libelle());
        String url = trimToNull(req.url());
        String pattern = trimToNull(req.filePattern());
        if (libelle == null) throw new IllegalArgumentException("Le libellé est obligatoire.");
        if (url == null) throw new IllegalArgumentException("Le lien SharePoint est obligatoire.");
        if (pattern == null) throw new IllegalArgumentException("Le motif du nom de fichier est obligatoire (ex. SN_SUIVI_OPS).");
        if (libelle.length() > 150 || url.length() > 2000 || pattern.length() > 200) {
            throw new IllegalArgumentException("Libellé, lien ou motif trop long.");
        }
        SharepointLink.parseSite(url); // valide l'hôte *.sharepoint.com
        s.setLibelle(libelle);
        s.setUrl(url);
        s.setFilePattern(pattern);
        s.setSheetClient(limit(defaultIfBlank(req.sheetClient(), DEFAULT_SHEET_CLIENT), 150));
        s.setSheetFournisseur(limit(defaultIfBlank(req.sheetFournisseur(), DEFAULT_SHEET_FOURNISSEUR), 150));
        s.setEnabled(req.enabled() == null || req.enabled());
        s.setUpdatedAt(LocalDateTime.now());
    }

    private static void clearCursor(SharepointSyncSourceEntity s) {
        s.setLastFileId(null);
        s.setLastFileName(null);
        s.setLastRowClient(null);
        s.setLastRowFournisseur(null);
        s.setLastRowKeyClient(null);
        s.setLastRowKeyFournisseur(null);
    }

    // ============================================================ Historique

    public List<SharepointSyncRunEntity> history() {
        return runRepository.findTop50ByOngletOrderByStartedAtDescIdDesc(SharepointSyncRunEntity.ONGLET_SUIVI_OP);
    }

    // ============================================================ Exécution

    /**
     * Test à blanc d'un lien, en arrière-plan : dernier fichier trouvé et lignes qui seraient
     * chargées, sans rien enregistrer. Le bilan ({@link SourceReport}) est le résultat de la tâche.
     *
     * @param day jour antérieur à traiter (null ou aujourd'hui : fonctionnement normal par curseur)
     */
    public SharepointTaches.Vue lancerTest(Long sourceId, LocalDate day, String username) {
        LocalDate jour = pastDay(day);
        SharepointSyncSourceEntity s = sourceRepository.findById(sourceId)
                .orElseThrow(() -> new java.util.NoSuchElementException("Lien introuvable."));
        GraphClient.Credentials creds = credentials();
        return taches.soumettre("Test « " + s.getLibelle() + " »", username,
                () -> processSource(s, creds, true, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, null, jour));
    }

    /** Jour choisi pour un lancement manuel : null s'il est absent ou s'il s'agit d'aujourd'hui ; jamais dans le futur. */
    static LocalDate pastDay(LocalDate day) {
        if (day == null) return null;
        LocalDate today = LocalDate.now();
        if (day.isAfter(today)) throw new IllegalArgumentException("La date choisie ne peut pas être dans le futur.");
        return day.equals(today) ? null : day;
    }

    /**
     * Lancement manuel en arrière-plan (tous les liens actifs, ou un seul lien même désactivé). Le
     * résultat de la tâche est la liste des bilans ({@link SourceReport}).
     *
     * @param day jour antérieur à traiter : classeur du mois de ce jour, lignes datées de ce jour,
     *            curseur inchangé (null ou aujourd'hui : fonctionnement normal par curseur)
     * @throws IllegalStateException si une synchronisation est déjà en file ou en cours pour l'entreprise
     */
    public SharepointTaches.Vue lancerExecution(Long sourceId, String username, LocalDate day) {
        LocalDate jour = pastDay(day);
        Long entrepriseId = TenantContext.get();
        if (!running.add(entrepriseId)) {
            throw new IllegalStateException("Une synchronisation est déjà en cours, réessayez dans quelques instants.");
        }
        try {
            GraphClient.Credentials creds = credentials();
            List<SharepointSyncSourceEntity> sources = sourceId == null
                    ? sourceRepository.findByEnabledTrueOrderByIdAsc()
                    : List.of(sourceRepository.findById(sourceId)
                            .orElseThrow(() -> new java.util.NoSuchElementException("Lien introuvable.")));
            if (sources.isEmpty()) throw new IllegalArgumentException("Aucun lien actif à synchroniser.");
            String libelle = sourceId == null ? "Synchronisation de tous les liens"
                    : "Synchronisation « " + sources.get(0).getLibelle() + " »";
            return taches.soumettre(libelle, username, () -> {
                try {
                    List<SourceReport> reports = new ArrayList<>();
                    for (SharepointSyncSourceEntity s : sources) {
                        reports.add(processSource(s, creds, false, SharepointSyncRunEntity.DECLENCHEUR_MANUEL, username, jour));
                    }
                    return reports;
                } finally {
                    running.remove(entrepriseId);
                }
            });
        } catch (RuntimeException e) {
            running.remove(entrepriseId);
            throw e;
        }
    }

    /** Lancement planifié pour l'entreprise courante (thread du job). */
    void runScheduled() {
        Long entrepriseId = TenantContext.get();
        if (!running.add(entrepriseId)) {
            log.info("Synchronisation SharePoint (entreprise {}) : déjà en cours, créneau ignoré", entrepriseId);
            return;
        }
        try {
            GraphClient.Credentials creds;
            try {
                creds = credentials();
            } catch (RuntimeException e) {
                log.warn("Synchronisation SharePoint (entreprise {}) : {}", entrepriseId, e.getMessage());
                recordFailure(null, e.getMessage());
                return;
            }
            for (SharepointSyncSourceEntity s : sourceRepository.findByEnabledTrueOrderByIdAsc()) {
                SourceReport r = processSource(s, creds, false, SharepointSyncRunEntity.DECLENCHEUR_AUTO, "job planifié", null);
                log.info("Synchronisation SharePoint (entreprise {}) « {} » : {} — {}", entrepriseId, s.getLibelle(),
                        r.status(), r.message());
            }
        } finally {
            running.remove(entrepriseId);
        }
    }

    private SourceReport processSource(SharepointSyncSourceEntity s, GraphClient.Credentials creds, boolean dryRun,
                                       String declencheur, String username, LocalDate day) {
        LocalDateTime start = LocalDateTime.now();
        List<SheetReport> sheets = new ArrayList<>();
        String fileName = null;
        String fileUrl = null;
        OffsetDateTime fileModified = null;
        String mois = null;
        int found = 0;
        String status = SharepointSyncRunEntity.STATUS_OK;
        String message;
        try {
            SharepointLink.Site site = SharepointLink.parseSite(s.getUrl());
            List<SharepointLink.FileItem> files = graph.searchFiles(creds, site, s.getFilePattern());
            found = (int) files.stream().filter(f -> SharepointLink.matches(f.name(), s.getFilePattern())).count();
            // Toujours le classeur du mois de l'année en cours (ou du mois du jour demandé) : jamais un
            // classeur d'un mois à venir (ex. 202701 en décembre 2026), même s'il existe déjà.
            YearMonth moisCherche = day != null ? YearMonth.from(day) : YearMonth.now();
            SharepointLink.FileItem latest = SharepointLink.latestOfMonth(files, s.getFilePattern(), moisCherche)
                    .orElseThrow(() -> new GraphClient.GraphException("Aucun classeur Excel contenant « "
                            + s.getFilePattern() + " » pour le mois " + moisCherche
                            + " sur le site " + site.host() + site.sitePath() + "."));
            fileName = latest.name();
            fileUrl = latest.webUrl();
            fileModified = latest.lastModified();
            YearMonth month = moisCherche;
            mois = month.toString();
            boolean newFile = !latest.itemId().equals(s.getLastFileId());

            String wantedClient = defaultIfBlank(s.getSheetClient(), DEFAULT_SHEET_CLIENT);
            String wantedFournisseur = defaultIfBlank(s.getSheetFournisseur(), DEFAULT_SHEET_FOURNISSEUR);
            String fichier = latest.name();
            // Un classeur à la fois en mémoire ; seules les deux feuilles utiles sont lues
            sheets.addAll(taches.garde(null, () -> {
                Path tmp = graph.downloadToTemp(creds, latest);
                try (ClasseurLeger classeur = ClasseurLeger.ouvrir(tmp, noms -> {
                    List<String> voulues = new ArrayList<>();
                    String c = chooseSheet(noms, wantedClient);
                    String f = chooseSheet(noms, wantedFournisseur);
                    if (c != null) voulues.add(c);
                    if (f != null) voulues.add(f);
                    return voulues;
                })) {
                    Workbook wb = classeur.classeur();
                    return List.of(processSheet(wb, s, true, newFile, month, day, fichier, dryRun),
                            processSheet(wb, s, false, newFile, month, day, fichier, dryRun));
                } finally {
                    GraphClient.deleteQuietly(tmp);
                }
            }));
            // Jour antérieur : le curseur du lancement normal (dernier fichier, dernières lignes) est conservé.
            if (!dryRun && day == null) {
                s.setLastFileId(latest.itemId());
                s.setLastFileName(latest.name());
            }
            boolean sheetError = sheets.stream().anyMatch(r -> r.erreur() != null);
            if (sheetError) status = SharepointSyncRunEntity.STATUS_ERREUR;
            message = (day == null ? "" : "Jour du " + day.format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy")) + " : ")
                    + summary(sheets, dryRun, day != null);
        } catch (Exception e) {
            status = SharepointSyncRunEntity.STATUS_ERREUR;
            message = e instanceof GraphClient.GraphException || e instanceof IllegalArgumentException
                    ? e.getMessage()
                    : "Erreur inattendue : " + e.getClass().getSimpleName()
                        + (e.getMessage() != null ? " (" + e.getMessage() + ")" : "");
            if (!(e instanceof GraphClient.GraphException)) {
                log.error("Synchronisation SharePoint « {} » : {}", s.getLibelle(), e.getMessage(), e);
            }
        }

        if (!dryRun) {
            s.setLastRunAt(LocalDateTime.now());
            s.setLastStatus(status);
            s.setLastMessage(limit(message, 2000));
            sourceRepository.save(s);

            SharepointSyncRunEntity run = new SharepointSyncRunEntity();
            run.setSourceId(s.getId());
            run.setSourceLibelle(s.getLibelle());
            run.setDeclencheur(declencheur);
            run.setUtilisateur(limit(username, 255));
            run.setStartedAt(start);
            run.setEndedAt(LocalDateTime.now());
            run.setFileName(limit(fileName, 500));
            run.setStatus(status);
            run.setLignesLues(sheets.stream().mapToInt(SheetReport::lignesExaminees).sum());
            run.setLignesChargees(sheets.stream().mapToInt(SheetReport::chargees).sum());
            run.setDoublons(sheets.stream().mapToInt(SheetReport::doublons).sum());
            run.setHorsMois(sheets.stream().mapToInt(SheetReport::horsMois).sum());
            run.setMessage(limit(message, 4000));
            runRepository.save(run);
        }
        return new SourceReport(s.getId(), s.getLibelle(), status, fileName, fileUrl, fileModified, mois, day, found,
                sheets, message, dryRun);
    }

    private SheetReport processSheet(Workbook wb, SharepointSyncSourceEntity s, boolean client, boolean newFile,
                                     YearMonth month, LocalDate day, String fileName, boolean dryRun) {
        String wanted = client ? defaultIfBlank(s.getSheetClient(), DEFAULT_SHEET_CLIENT)
                : defaultIfBlank(s.getSheetFournisseur(), DEFAULT_SHEET_FOURNISSEUR);
        Sheet sheet = findSheet(wb, wanted);
        if (sheet == null) {
            return new SheetReport(wanted, null, 0, 0, 0, 0, 0, 0, false,
                    "Feuille « " + wanted + " » introuvable dans " + fileName + ".");
        }
        Integer cursor = newFile ? null : (client ? s.getLastRowClient() : s.getLastRowFournisseur());
        String cursorKey = newFile ? null : (client ? s.getLastRowKeyClient() : s.getLastRowKeyFournisseur());
        SuiviCompenseOpImportService.SheetParse parse;
        try {
            parse = importService.parseSheet(sheet, -1);
        } catch (IllegalArgumentException e) {
            return new SheetReport(wanted, sheet.getSheetName(), 0, 0, 0, 0, 0, 0, false, e.getMessage());
        }
        SheetCursor.Selection sel = day != null
                ? SheetCursor.selectDay(parse.rows(), day)
                : SheetCursor.select(parse.rows(), cursor, cursorKey, month);
        int saved = 0;
        int duplicates = 0;
        if (!dryRun) {
            if (!sel.toLoad().isEmpty()) {
                SuiviCompenseOpSaveService.SaveResult res = saveService.saveWithoutDuplicates(
                        sel.toLoad(), limit("SharePoint · " + fileName + " · " + sheet.getSheetName(), 255));
                saved = res.saved();
                duplicates = res.duplicatesIgnored();
            }
            if (day != null) {
                // Jour antérieur : curseur inchangé.
            } else if (client) {
                s.setLastRowClient(sel.newCursor());
                s.setLastRowKeyClient(sel.newCursorKey());
            } else {
                s.setLastRowFournisseur(sel.newCursor());
                s.setLastRowKeyFournisseur(sel.newCursorKey());
            }
        }
        return new SheetReport(wanted, sheet.getSheetName(), sel.examined(), sel.toLoad().size(), saved, duplicates,
                sel.horsMois(), sel.incompletes(), sel.cursorReset(), null);
    }

    /** Nom de la feuille retenue parmi {@code names}, selon la même règle que {@link #findSheet}. */
    static String chooseSheet(List<String> names, String wanted) {
        String w = SharepointLink.normalize(wanted);
        if (w.isEmpty()) return null;
        String contains = null;
        for (String name : names) {
            String n = SharepointLink.normalize(name);
            if (n.equals(w)) return name;
            if (contains == null && n.contains(w)) contains = name;
        }
        return contains;
    }

    /** Feuille de même nom (casse, accents et ponctuation ignorés), sinon première feuille qui le contient. */
    static Sheet findSheet(Workbook wb, String wanted) {
        String w = SharepointLink.normalize(wanted);
        if (w.isEmpty()) return null;
        Sheet contains = null;
        for (int i = 0; i < wb.getNumberOfSheets(); i++) {
            Sheet sh = wb.getSheetAt(i);
            String n = SharepointLink.normalize(sh.getSheetName());
            if (n.equals(w)) return sh;
            if (contains == null && n.contains(w)) contains = sh;
        }
        return contains;
    }

    private static String summary(List<SheetReport> sheets, boolean dryRun, boolean jourChoisi) {
        List<String> parts = new ArrayList<>();
        for (SheetReport r : sheets) {
            if (r.erreur() != null) {
                parts.add(r.erreur());
                continue;
            }
            StringBuilder sb = new StringBuilder(r.feuilleTrouvee()).append(" : ");
            if (dryRun) {
                sb.append(r.aCharger()).append(" ligne(s) à charger");
            } else {
                sb.append(r.chargees()).append(" chargée(s)");
                if (r.doublons() > 0) sb.append(", ").append(r.doublons()).append(" doublon(s) ignoré(s)");
            }
            if (r.horsMois() > 0) sb.append(", ").append(r.horsMois()).append(jourChoisi ? " d'un autre jour" : " hors mois");
            if (r.incompletes() > 0) sb.append(", ").append(r.incompletes()).append(jourChoisi ? " incomplète(s)" : " incomplète(s) en attente");
            if (r.curseurReinitialise()) sb.append(" (dernière ligne déplacée : feuille relue)");
            parts.add(sb.toString());
        }
        return String.join(" ; ", parts);
    }

    private void recordFailure(SharepointSyncSourceEntity s, String message) {
        SharepointSyncRunEntity run = new SharepointSyncRunEntity();
        run.setSourceId(s == null ? null : s.getId());
        run.setSourceLibelle(s == null ? null : s.getLibelle());
        run.setDeclencheur(SharepointSyncRunEntity.DECLENCHEUR_AUTO);
        run.setUtilisateur("job planifié");
        run.setStartedAt(LocalDateTime.now());
        run.setEndedAt(LocalDateTime.now());
        run.setStatus(SharepointSyncRunEntity.STATUS_ERREUR);
        run.setMessage(limit(message, 4000));
        runRepository.save(run);
    }

    private GraphClient.Credentials credentials() {
        SharepointSyncConfigEntity c = configRepository.findFirstByOrderByIdAsc()
                .orElseThrow(() -> new IllegalArgumentException("Connexion Microsoft non configurée."));
        if (c.getClientSecretEnc() == null) {
            throw new IllegalArgumentException("Secret client non renseigné.");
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
                    "SELECT entreprise_id, heures_execution, last_auto_run_at FROM sharepoint_sync_config WHERE enabled = 1");
        } catch (DataAccessException e) {
            log.debug("Synchronisation SharePoint : lecture de la configuration impossible ({})", e.getMessage());
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        for (Map<String, Object> row : rows) {
            Long entrepriseId = ((Number) row.get("entreprise_id")).longValue();
            LocalDateTime last = toLocalDateTime(row.get("last_auto_run_at"));
            LocalDateTime slot;
            try {
                slot = dueSlot(parseHeures((String) row.get("heures_execution")), now, last);
            } catch (IllegalArgumentException e) {
                continue;
            }
            if (slot == null) continue;
            // Réservation du créneau : une seule instance (même base) le lance
            int claimed = jdbcTemplate.update(
                    "UPDATE sharepoint_sync_config SET last_auto_run_at = ? WHERE entreprise_id = ? AND enabled = 1 "
                            + "AND (last_auto_run_at IS NULL OR last_auto_run_at < ?)",
                    Timestamp.valueOf(now), entrepriseId, Timestamp.valueOf(slot));
            if (claimed != 1) continue;
            log.info("Synchronisation SharePoint : lancement planifié {} pour l'entreprise {}", slot.toLocalTime(), entrepriseId);
            try {
                taches.soumettre(entrepriseId, "Synchronisation planifiée " + slot.toLocalTime(), "job planifié", () -> {
                    runScheduled();
                    return null;
                });
            } catch (IllegalStateException e) {
                log.warn("Synchronisation SharePoint (entreprise {}) : {}", entrepriseId, e.getMessage());
            }
        }
    }

    static LocalDateTime dueSlot(List<LocalTime> heures, LocalDateTime now, LocalDateTime lastRun) {
        return HeuresLancement.dueSlot(heures, now, lastRun);
    }

    static LocalDateTime nextSlot(List<LocalTime> heures, LocalDateTime now, LocalDateTime lastRun) {
        return HeuresLancement.nextSlot(heures, now, lastRun);
    }

    static String normalizeHeures(String raw) {
        return HeuresLancement.normalize(raw);
    }

    static List<LocalTime> parseHeures(String raw) {
        return HeuresLancement.parse(raw);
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

    private static String defaultIfBlank(String v, String def) {
        return v == null || v.isBlank() ? def : v.trim();
    }

    private static String limit(String v, int max) {
        return v == null || v.length() <= max ? v : v.substring(0, max);
    }
}

package com.reconciliation.controller;

import com.reconciliation.dto.Result8RecBulkSaveResponse;
import com.reconciliation.dto.Result8RecAuditDto;
import com.reconciliation.dto.Result8RecAuditActionStatDto;
import com.reconciliation.dto.Result8RecReportDto;
import com.reconciliation.entity.Result8RecEntity;
import com.reconciliation.repository.Result8RecRepository;
import com.reconciliation.service.PaysFilterService;
import com.reconciliation.service.PerimetrePays;
import com.reconciliation.util.EnvironnementUtil;
import com.reconciliation.service.Result8RecAuditService;
import com.reconciliation.util.CountryNormalizationUtil;
import com.reconciliation.util.RequestContextUtil;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/result8rec")
@CrossOrigin(origins = {"http://localhost:4200", "http://172.214.108.8:4200"})
@RequiredArgsConstructor
@Slf4j
public class Result8RecController {

    @org.springframework.beans.factory.annotation.Autowired
    private com.reconciliation.service.PaysReferentielService paysReferentielService;

    /** Plafond de lignes acceptées sans filtre pays (la protection payload reste active). */
    private static final int MAX_ROWS_WITHOUT_COUNTRY = 5_000;
    private static final int HARD_MAX_ROWS = 8_000;
    /** Taille maximale d'une page de GET /api/result8rec?pageSize=… (chargement par pages). */
    private static final int MAX_PAGE_SIZE = 5_000;

    private final Result8RecRepository repository;
    private final JdbcTemplate jdbcTemplate;
    private final PaysFilterService paysFilterService;
    private final Result8RecAuditService result8RecAuditService;

    /**
     * Détermine le traitement par défaut selon la présence d'écarts
     * - Si écarts > 0 (au moins un écart) : "Niveau Support"
     * - Si pas d'écarts (tous à 0) : "Responsable CDO"
     */
    private String determineDefaultTraitement(Result8RecEntity entity) {
        // Calculer le total des écarts (boOnly + partnerOnly + mismatches)
        // Les types primitifs int ne peuvent pas être null, donc on utilise directement les valeurs
        int totalEcarts = entity.getBoOnly() + entity.getPartnerOnly() + entity.getMismatches();
        
        // Seulement "Niveau Support" si on a AU MOINS un écart
        return totalEcarts > 0 ? "Niveau Support" : "Responsable CDO";
    }

    @PostMapping
    public ResponseEntity<?> save(@RequestBody Result8RecEntity body) {
        Result8RecEntity existing = repository.findFirstByDateAndAgencyAndServiceAndCountryOrderByIdDesc(
                body.getDate(), body.getAgency(), body.getService(), body.getCountry()
        );
        if (existing != null) {
            log.info("❌ Doublon détecté result8rec {}/{}/{}/{}", body.getDate(), body.getAgency(), body.getService(), body.getCountry());
            return ResponseEntity.status(HttpStatus.CONFLICT).body(existing);
        }
        
        // Définir le traitement par défaut si non spécifié
        if (body.getTraitement() == null || body.getTraitement().trim().isEmpty()) {
            body.setTraitement(determineDefaultTraitement(body));
            log.info("🔄 Traitement par défaut défini: {}", body.getTraitement());
        }
        // Définir l'environnement par défaut si non spécifié
        if (body.getEnv() == null || body.getEnv().trim().isEmpty()) {
            body.setEnv("TOTAL");
            log.info("🔄 Env par défaut défini: TOTAL");
        }
        
        // Définir le username depuis le contexte de la requête
        String username = RequestContextUtil.getUsernameFromRequest();
        if (username != null && !username.isEmpty()) {
            body.setUsername(username);
        }
        
        body.setCreatedAt(Instant.now().toString());
        Result8RecEntity saved = repository.save(body);
        log.info("✅ result8rec sauvegardé id={}", saved.getId());
        result8RecAuditService.logCreation(saved, RequestContextUtil.getUsernameFromRequest());
        return ResponseEntity.ok(saved);
    }

    @GetMapping
    public ResponseEntity<?> list(
            @RequestParam(required = false) String startDate,
            @RequestParam(required = false) String endDate,
            @RequestParam(required = false) String country,
            @RequestParam(required = false) String env,
            @RequestParam(required = false) String fields,
            @RequestParam(required = false) Integer pageSize,
            @RequestParam(required = false) Long afterId) {
        // Récupérer le username pour le filtrage par pays
        String username = RequestContextUtil.getUsernameFromRequest();
        
        // Périmètre de l'utilisateur : pays autorisés et environnements autorisés par pays
        final PerimetrePays perimetre = paysFilterService.getPerimetreCourant();
        final List<String> allowedCountries = perimetre.getPaysCodes();
        
        String start = blankToNull(startDate);
        String end = blankToNull(endDate);
        String countryFilter = blankToNull(country);
        String envFilter = normalizeEnvForQuery(env);
        List<String> countryVariants = CountryNormalizationUtil.expandCountryFilterValues(countryFilter);

        log.debug(
            "Result8Rec list user={} country={} env={} periode={}..{} variants={}",
            username, countryFilter, envFilter, start, end, countryVariants
        );

        if (pageSize != null) {
            return ResponseEntity.ok(listPage(start, end, countryVariants, envFilter, perimetre, fields, pageSize, afterId));
        }

        if (countryVariants == null) {
            long rowCount = repository.countForReport(start, end, null, envFilter);
            // Plages multi-jours autorisées (le frontend charge la période en une
            // seule requête au lieu d'une requête par jour, ce qui déclenchait des
            // 429 rate limiting). La protection payload est gardée via le plafond
            // de lignes ; HARD_MAX_ROWS reste le garde-fou ultime sur la réponse.
            if (rowCount > MAX_ROWS_WITHOUT_COUNTRY) {
                log.warn(
                    "Result8Rec refuse sans filtre pays: user={}, periode {}..{}, {} lignes",
                    username, start, end, rowCount
                );
                Map<String, Object> body = new HashMap<>();
                body.put("error", "country_required");
                body.put(
                    "message",
                    "Le parametre country est obligatoire pour cette periode ("
                        + rowCount
                        + " lignes sans filtre pays)."
                );
                body.put("rowCount", rowCount);
                return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(body);
            }
        }

        List<Result8RecEntity> all = repository.findForReport(start, end, countryVariants, envFilter);

        if (all.size() > HARD_MAX_ROWS) {
            log.error(
                "Result8Rec plafond depasse: user={}, country={}, periode {}..{}, {} lignes",
                username, countryFilter, start, end, all.size()
            );
            Map<String, Object> body = new HashMap<>();
            body.put("error", "result_set_too_large");
            body.put(
                "message",
                "Trop de lignes (" + all.size() + "). Precisez country, env ou une periode plus courte."
            );
            body.put("rowCount", all.size());
            return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(body);
        }
        
        // Filtrer par pays autorisés si nécessaire
        if (allowedCountries == null && perimetre.sansRestrictionEnv()) {
            // GNL ou admin : tous les pays
            log.info("🌍 Cloisonnement Result8Rec: Admin/GNL détecté, retour de {} enregistrements", all.size());
            return ResponseEntity.ok(toListResponse(all, fields));
        } else if (perimetre.aucunPays()) {
            // Aucun pays autorisé
            log.info("🌍 Cloisonnement Result8Rec: Aucun pays autorisé pour l'utilisateur {}", username);
            return ResponseEntity.ok(new ArrayList<>());
        } else {
            // Filtrer par pays autorisés
            log.info("🌍 Cloisonnement Result8Rec: Filtrage pour utilisateur {} - Pays autorisés: {}, environnements: {}", username, allowedCountries, perimetre.getEnvsParPays());
            log.info("🌍 Cloisonnement Result8Rec: Total enregistrements avant filtrage: {}", all.size());
            
            List<Result8RecEntity> filtered = all.stream()
                .filter(entity -> {
                    if (entity.getCountry() == null) {
                        log.warn("⚠️ Enregistrement Result8Rec sans pays: {}/{}/{}", entity.getAgency(), entity.getService(), entity.getDate());
                        return false;
                    }
                    // Convertir le nom du pays en code pays si nécessaire
                    boolean included = estVisible(perimetre, entity);
                    if (!included) {
                        log.debug("🚫 Enregistrement Result8Rec exclu: {} / env {} - hors périmètre",
                            entity.getCountry(), entity.getEnv());
                    }
                    return included;
                })
                .collect(Collectors.toList());
            
            log.info("🌍 Cloisonnement Result8Rec: Total enregistrements après filtrage: {}", filtered.size());
            return ResponseEntity.ok(toListResponse(filtered, fields));
        }
    }

    /**
     * Chargement par pages (clé = id croissant) : chaque réponse reste sous {@link #MAX_PAGE_SIZE}
     * lignes, ce qui remplace le refus 413 des longues périodes sans filtre pays.
     * {@code nextAfterId} est null sur la dernière page ; il suit le dernier id lu avant le
     * cloisonnement pays, si bien qu'une page filtrée peut être plus courte sans arrêter la lecture.
     */
    private Map<String, Object> listPage(
            String start,
            String end,
            List<String> countryVariants,
            String envFilter,
            PerimetrePays perimetre,
            String fields,
            int pageSize,
            Long afterId) {
        int size = Math.max(1, Math.min(MAX_PAGE_SIZE, pageSize));
        long apres = afterId == null ? 0L : Math.max(0L, afterId);
        List<Result8RecEntity> page = repository.findForReportPage(
            start, end, countryVariants, envFilter, apres, PageRequest.of(0, size));
        Long next = page.size() < size ? null : page.get(page.size() - 1).getId();
        List<Result8RecEntity> visibles;
        if (perimetre.tousLesPays() && perimetre.sansRestrictionEnv()) {
            visibles = page;
        } else if (perimetre.aucunPays()) {
            visibles = List.of();
            next = null;
        } else {
            visibles = page.stream()
                .filter(e -> estVisible(perimetre, e))
                .collect(Collectors.toList());
        }
        Map<String, Object> body = new HashMap<>();
        body.put("rows", toListResponse(visibles, fields));
        body.put("nextAfterId", next);
        return body;
    }

    private static List<?> toListResponse(List<Result8RecEntity> entities, String fields) {
        if ("slim".equalsIgnoreCase(blankToNull(fields))) {
            return entities.stream().map(Result8RecReportDto::fromEntity).collect(Collectors.toList());
        }
        return entities;
    }

    private static String blankToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String normalizeEnvForQuery(String env) {
        String trimmed = blankToNull(env);
        if (trimmed == null || "ALL".equalsIgnoreCase(trimmed)) {
            return null;
        }
        String upper = trimmed.toUpperCase();
        return "T-E".equals(upper) || "TE".equals(upper) ? "TOTAL" : upper;
    }

    /** Vrai si la ligne (pays + environnement) est dans le périmètre de l'utilisateur. */
    private boolean estVisible(PerimetrePays perimetre, Result8RecEntity e) {
        return e != null && estVisible(perimetre, e.getCountry(), e.getEnv());
    }

    private boolean estVisible(PerimetrePays perimetre, String country, String env) {
        if (perimetre.tousLesPays() && perimetre.sansRestrictionEnv()) {
            return true;
        }
        if (country == null || country.isBlank()) {
            return false;
        }
        return perimetre.autorise(getCountryCode(country), EnvironnementUtil.normaliserRapport(env));
    }

    /**
     * Convertit un nom de pays en code pays pour le filtrage
     */
    private String getCountryCode(String countryName) {
        if (countryName == null || countryName.trim().isEmpty()) {
            return "";
        }
        
        String normalizedName = countryName.trim().toUpperCase();
        
        // Gérer les variantes spéciales comme "CITCH" qui signifie "CI" (Côte d'Ivoire)
        if (normalizedName.equals("CITCH") || normalizedName.startsWith("CITCH")) {
            return "CI";
        }
        
        // Mapping des noms de pays vers leurs codes
        java.util.Map<String, String> countryMap = new java.util.HashMap<>();
        countryMap.put("CAMEROUN", "CM");
        countryMap.put("CAMEROON", "CM");
        countryMap.put("CÔTE D'IVOIRE", "CI");
        countryMap.put("COTE D'IVOIRE", "CI");
        countryMap.put("COTE DIVOIRE", "CI");
        countryMap.put("CÔTE DIVOIRE", "CI");
        countryMap.put("SÉNÉGAL", "SN");
        countryMap.put("SENEGAL", "SN");
        countryMap.put("BURKINA FASO", "BF");
        countryMap.put("BURKINA", "BF");
        countryMap.put("MALI", "ML");
        countryMap.put("BÉNIN", "BJ");
        countryMap.put("BENIN", "BJ");
        countryMap.put("NIGER", "NE");
        countryMap.put("TCHAD", "TD");
        countryMap.put("TOGO", "TG");
        
        // Chercher par nom exact (insensible à la casse)
        for (java.util.Map.Entry<String, String> entry : countryMap.entrySet()) {
            if (entry.getKey().equalsIgnoreCase(normalizedName)) {
                return entry.getValue();
            }
        }
        
        // Chercher par contenu (pour gérer les cas comme "Côte d'Ivoire" dans "Côte d'Ivoire - Abidjan")
        if (normalizedName.contains("COTE") || normalizedName.contains("CÔTE") || normalizedName.contains("IVOIRE")) {
            return "CI";
        }
        if (normalizedName.contains("SENEGAL") || normalizedName.contains("SÉNÉGAL")) {
            return "SN";
        }
        if (normalizedName.contains("CAMEROUN") || normalizedName.contains("CAMEROON")) {
            return "CM";
        }
        if (normalizedName.contains("BURKINA")) {
            return "BF";
        }
        if (normalizedName.contains("MALI")) {
            return "ML";
        }
        if (normalizedName.contains("BENIN") || normalizedName.contains("BÉNIN")) {
            return "BJ";
        }
        if (normalizedName.contains("NIGER")) {
            return "NE";
        }
        if (normalizedName.contains("TCHAD")) {
            return "TD";
        }
        if (normalizedName.contains("TOGO")) {
            return "TG";
        }
        
        // Pays ajouté dans Configuration › Pays : nom reconnu par le référentiel de l'entreprise.
        String depuisReferentiel = paysReferentielService.codePourNom(countryName).orElse(null);
        if (depuisReferentiel != null) {
            return depuisReferentiel;
        }

        // Si c'est déjà un code (2 lettres), le retourner tel quel
        if (normalizedName.length() == 2) {
            return normalizedName;
        }
        
        // Si c'est un code de 4-5 lettres qui commence par un code pays connu, extraire les 2 premières lettres
        if (normalizedName.length() >= 4) {
            String firstTwo = normalizedName.substring(0, 2);
            // Vérifier si c'est un code pays valide
            List<String> validCodes = java.util.Arrays.asList("CM", "CI", "SN", "BF", "ML", "BJ", "NE", "TD", "TG");
            if (validCodes.contains(firstTwo)) {
                return firstTwo;
            }
        }
        
        // Sinon, retourner le nom tel quel pour comparaison (normalisé en majuscules)
        return normalizedName;
    }

    /**
     * Création en masse en une seule requête HTTP (évite le rate-limiting 429 côté reverse-proxy).
     * Une entrée dans {@code results} par ligne reçue, dans le même ordre.
     */
    @PostMapping("/bulk")
    @Transactional
    public ResponseEntity<Result8RecBulkSaveResponse> saveBulk(@RequestBody List<Result8RecEntity> rows) {
        Result8RecBulkSaveResponse response = new Result8RecBulkSaveResponse();
        if (rows == null || rows.isEmpty()) {
            return ResponseEntity.ok(response);
        }

        String username = RequestContextUtil.getUsernameFromRequest();
        int created = 0;
        int conflicts = 0;

        for (Result8RecEntity r : rows) {
            Result8RecEntity existing = repository.findFirstByDateAndAgencyAndServiceAndCountryOrderByIdDesc(
                    r.getDate(), r.getAgency(), r.getService(), r.getCountry());
            if (existing != null) {
                response.results.add(new Result8RecBulkSaveResponse.RowResult("CONFLICT", existing));
                conflicts++;
                continue;
            }

            if (r.getTraitement() == null || r.getTraitement().trim().isEmpty()) {
                r.setTraitement(determineDefaultTraitement(r));
            }
            if (r.getEnv() == null || r.getEnv().trim().isEmpty()) {
                r.setEnv("TOTAL");
            }
            if (username != null && !username.isEmpty()) {
                r.setUsername(username);
            }

            r.setCreatedAt(Instant.now().toString());
            Result8RecEntity saved = repository.save(r);
            result8RecAuditService.logCreation(saved, username);
            response.results.add(new Result8RecBulkSaveResponse.RowResult("CREATED", saved));
            created++;
        }

        log.info("✅ bulk result8rec: {} lignes reçues, {} créées, {} conflits (doublons)", rows.size(), created, conflicts);
        return ResponseEntity.ok(response);
    }

    /**
     * Retourne la liste des pays et services distincts présents dans result8rec,
     * ainsi qu'une map pays -> liste de services, après application éventuelle
     * du cloisonnement par pays.
     */
    /**
     * Dates distinctes du rapport, triées de la plus récente à la plus ancienne,
     * avec le même cloisonnement par pays que {@link #list}.
     */
    @GetMapping("/dates")
    public ResponseEntity<List<String>> listDistinctDates(
            @RequestParam(required = false) String startDate,
            @RequestParam(required = false) String endDate) {
        final PerimetrePays perimetre = paysFilterService.getPerimetreCourant();

        String start = blankToNull(startDate);
        String end = blankToNull(endDate);
        List<Object[]> pairs = repository.findDistinctDateCountryPairsForReport(start, end);

        if (perimetre.tousLesPays() && perimetre.sansRestrictionEnv()) {
            java.util.LinkedHashSet<String> dates = new java.util.LinkedHashSet<>();
            for (Object[] pair : pairs) {
                if (pair[0] != null) {
                    dates.add(pair[0].toString());
                }
            }
            return ResponseEntity.ok(new ArrayList<>(dates));
        }
        if (perimetre.aucunPays()) {
            return ResponseEntity.ok(new ArrayList<>());
        }

        java.util.Map<String, Boolean> dateVisible = new java.util.LinkedHashMap<>();
        for (Object[] pair : pairs) {
            if (pair[0] == null) {
                continue;
            }
            String date = pair[0].toString();
            String countryName = pair[1] != null ? pair[1].toString() : "";
            String envRaw = pair.length > 2 && pair[2] != null ? pair[2].toString() : null;
            boolean allowed = estVisible(perimetre, countryName, envRaw);
            dateVisible.merge(date, allowed, (prev, next) -> prev || next);
        }

        List<String> result = dateVisible.entrySet().stream()
                .filter(java.util.Map.Entry::getValue)
                .map(java.util.Map.Entry::getKey)
                .collect(Collectors.toList());
        return ResponseEntity.ok(result);
    }

    @GetMapping("/filters")
    public ResponseEntity<java.util.Map<String, Object>> getDistinctCountriesAndServices() {
        final PerimetrePays perimetre = paysFilterService.getPerimetreCourant();

        List<Object[]> rows = repository.findDistinctCountryServiceEnvRows();

        java.util.Set<String> countries = new java.util.HashSet<>();
        java.util.Set<String> services = new java.util.HashSet<>();
        java.util.Map<String, java.util.Set<String>> countryServiceMap = new java.util.HashMap<>();
        java.util.Map<String, java.util.Map<String, java.util.Set<String>>> countryEnvServiceMap = new java.util.HashMap<>();

        for (Object[] row : rows) {
            String country = row[0] != null ? row[0].toString().trim() : "";
            String service = row[1] != null ? row[1].toString().trim() : "";
            String envRaw = row[2] != null ? row[2].toString() : "";

            if (country.isEmpty()) {
                continue;
            }
            if (!estVisible(perimetre, country, envRaw)) {
                continue;
            }

            boolean isAgencyLike = !service.isEmpty() && service.toUpperCase().startsWith("AUCAT");
            if (isAgencyLike) {
                service = "";
            }

            countries.add(country);
            if (!service.isEmpty()) {
                services.add(service);
                countryServiceMap
                    .computeIfAbsent(country, k -> new java.util.HashSet<>())
                    .add(service);

                String envKey = envStrictKeyForResult8RecFilters(envRaw);
                countryEnvServiceMap
                    .computeIfAbsent(country, k -> new java.util.HashMap<>())
                    .computeIfAbsent(envKey, k -> new java.util.HashSet<>())
                    .add(service);
            }
        }

        java.util.List<String> countriesList = new java.util.ArrayList<>(countries);
        java.util.List<String> servicesList = new java.util.ArrayList<>(services);
        java.util.Collections.sort(countriesList);
        java.util.Collections.sort(servicesList);

        java.util.Map<String, java.util.List<String>> countryServiceListMap = new java.util.HashMap<>();
        for (java.util.Map.Entry<String, java.util.Set<String>> entry : countryServiceMap.entrySet()) {
            java.util.List<String> svcs = new java.util.ArrayList<>(entry.getValue());
            java.util.Collections.sort(svcs);
            countryServiceListMap.put(entry.getKey(), svcs);
        }

        java.util.Map<String, java.util.Map<String, java.util.List<String>>> countryEnvServiceListMap = new java.util.HashMap<>();
        for (java.util.Map.Entry<String, java.util.Map<String, java.util.Set<String>>> ce : countryEnvServiceMap.entrySet()) {
            java.util.Map<String, java.util.List<String>> inner = new java.util.HashMap<>();
            for (java.util.Map.Entry<String, java.util.Set<String>> ie : ce.getValue().entrySet()) {
                java.util.List<String> sv = new java.util.ArrayList<>(ie.getValue());
                java.util.Collections.sort(sv);
                inner.put(ie.getKey(), sv);
            }
            countryEnvServiceListMap.put(ce.getKey(), inner);
        }

        java.util.Map<String, Object> result = new java.util.HashMap<>();
        result.put("countries", countriesList);
        result.put("services", servicesList);
        result.put("countryServices", countryServiceListMap);
        result.put("countryEnvServices", countryEnvServiceListMap);

        return ResponseEntity.ok(result);
    }

    /** Aligné sur le front (TOTAL = vide, TOTAL ou ancien T-E). */
    private static String envStrictKeyForResult8RecFilters(String env) {
        if (env == null) {
            return "TOTAL";
        }
        String t = env.trim();
        if (t.isEmpty()) {
            return "TOTAL";
        }
        String u = t.toUpperCase();
        if ("TOTAL".equals(u) || "T-E".equals(u) || "TE".equals(u)) {
            return "TOTAL";
        }
        return u;
    }

    @DeleteMapping("/{id:\\d+}")
    public ResponseEntity<Void> delete(@PathVariable Long id) {
        Result8RecEntity cible = repository.findById(id).orElse(null);
        // Hors périmètre (pays / environnement) : traité comme introuvable
        if (cible == null || !estVisible(paysFilterService.getPerimetreCourant(), cible)) return ResponseEntity.notFound().build();
        repository.deleteById(id);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{id:\\d+}/audit-history")
    public ResponseEntity<List<Result8RecAuditDto>> getAuditHistory(@PathVariable Long id) {
        Result8RecEntity cible = repository.findById(id).orElse(null);
        if (cible == null || !estVisible(paysFilterService.getPerimetreCourant(), cible)) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok(result8RecAuditService.listHistory(id));
    }

    /**
     * Agrégat des actions d'audit par utilisateur / type d'action / niveau, pour le
     * « Top 3 des utilisateurs » de l'État des réconciliations.
     *
     * <p>Respecte la période (dates de l'action), le pays, le service et l'ENV stricte,
     * ainsi que le cloisonnement pays de l'utilisateur connecté.</p>
     */
    @GetMapping("/audit-actions-summary")
    public ResponseEntity<List<Result8RecAuditActionStatDto>> auditActionsSummary(
            @RequestParam(required = false) String startDate,
            @RequestParam(required = false) String endDate,
            @RequestParam(required = false) String country,
            @RequestParam(required = false) String service,
            @RequestParam(required = false) String env) {

        LocalDateTime start = parseStartOfDay(startDate, LocalDateTime.of(1970, 1, 1, 0, 0));
        LocalDateTime endExclusive = parseStartOfDay(endDate, LocalDateTime.now()).plusDays(1);

        String serviceFilter = blankToNull(service);
        String envKey = strictEnvKey(env);
        List<String> requestedCountryVariants =
                CountryNormalizationUtil.expandCountryFilterValues(blankToNull(country));

        PerimetrePays allowedCountries = paysFilterService.getPerimetreCourant();

        List<Result8RecAuditActionStatDto> stats = result8RecAuditService.aggregateActionsDansPerimetre(
                start, endExclusive, serviceFilter, envKey, requestedCountryVariants, allowedCountries
        );
        return ResponseEntity.ok(stats);
    }

    /**
     * « Top des utilisateurs » compté en services × jour : actions d'audit rattachées à leur
     * service-jour avec le niveau de traitement actuel de ce service-jour. Mêmes filtres et même
     * cloisonnement pays que {@code /audit-actions-summary}.
     */
    @GetMapping("/audit-service-days")
    public ResponseEntity<List<com.reconciliation.dto.Result8RecServiceDayActionDto>> auditServiceDays(
            @RequestParam(required = false) String startDate,
            @RequestParam(required = false) String endDate,
            @RequestParam(required = false) String country,
            @RequestParam(required = false) String service,
            @RequestParam(required = false) String env) {

        LocalDateTime start = parseStartOfDay(startDate, LocalDateTime.of(1970, 1, 1, 0, 0));
        LocalDateTime endExclusive = parseStartOfDay(endDate, LocalDateTime.now()).plusDays(1);
        List<String> requestedCountryVariants =
                CountryNormalizationUtil.expandCountryFilterValues(blankToNull(country));
        PerimetrePays allowedCountries = paysFilterService.getPerimetreCourant();

        return ResponseEntity.ok(result8RecAuditService.serviceDayActionsDansPerimetre(
                start, endExclusive, blankToNull(service), strictEnvKey(env),
                requestedCountryVariants, allowedCountries
        ));
    }

    /** Date-heure du début de journée pour une date YYYY-MM-DD, ou la valeur par défaut. */
    private static LocalDateTime parseStartOfDay(String isoDate, LocalDateTime fallback) {
        String value = blankToNull(isoDate);
        if (value == null) {
            return fallback;
        }
        try {
            return LocalDate.parse(value.substring(0, 10)).atStartOfDay();
        } catch (Exception e) {
            return fallback;
        }
    }

    /** Clé ENV stricte alignée sur le frontend : ALL/vide → null (pas de filtre), TOTAL/T-E → 'TOTAL'. */
    private static String strictEnvKey(String env) {
        String trimmed = blankToNull(env);
        if (trimmed == null || "ALL".equalsIgnoreCase(trimmed)) {
            return null;
        }
        String upper = trimmed.toUpperCase();
        return "T-E".equals(upper) || "TE".equals(upper) ? "TOTAL" : upper;
    }

    @PutMapping("/{id:\\d+}")
    public ResponseEntity<?> update(@PathVariable Long id, @RequestBody Result8RecEntity body) {
        String username = RequestContextUtil.getUsernameFromRequest();
        PerimetrePays perimetre = paysFilterService.getPerimetreCourant();
        return repository.findById(id)
                .filter(existing -> estVisible(perimetre, existing))
                .map(existing -> ResponseEntity.ok(appliquerMiseAJour(existing, body, username)))
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    /**
     * Mise à jour en masse (même règle que PUT /{id} pour chaque ligne) : remplace N PUT
     * unitaires espacés pour rester sous le rate limiting. Chaque élément porte son {@code id} ;
     * résultat par ligne dans l'ordre reçu : UPDATED (entité enregistrée) ou NOT_FOUND.
     */
    @PutMapping("/bulk")
    @Transactional
    public ResponseEntity<Result8RecBulkSaveResponse> updateBulk(@RequestBody List<Result8RecEntity> rows) {
        Result8RecBulkSaveResponse response = new Result8RecBulkSaveResponse();
        if (rows == null || rows.isEmpty()) {
            return ResponseEntity.ok(response);
        }
        String username = RequestContextUtil.getUsernameFromRequest();
        List<Long> ids = rows.stream().map(Result8RecEntity::getId).filter(java.util.Objects::nonNull).distinct().toList();
        Map<Long, Result8RecEntity> existants = new HashMap<>();
        PerimetrePays perimetre = paysFilterService.getPerimetreCourant();
        repository.findAllById(ids).forEach(e -> {
            if (estVisible(perimetre, e)) existants.put(e.getId(), e);
        });
        int updated = 0;
        for (Result8RecEntity body : rows) {
            Result8RecEntity existing = body.getId() == null ? null : existants.get(body.getId());
            if (existing == null) {
                response.results.add(new Result8RecBulkSaveResponse.RowResult("NOT_FOUND", null));
                continue;
            }
            response.results.add(new Result8RecBulkSaveResponse.RowResult("UPDATED", appliquerMiseAJour(existing, body, username)));
            updated++;
        }
        log.info("✅ bulk update result8rec: {} lignes reçues, {} mises à jour", rows.size(), updated);
        return ResponseEntity.ok(response);
    }

    /** Applique le corps d'un PUT à la ligne existante, journalise l'audit et enregistre. */
    private Result8RecEntity appliquerMiseAJour(Result8RecEntity existing, Result8RecEntity body, String username) {
        Result8RecAuditService.Result8RecSnapshot snapshotBefore =
                Result8RecAuditService.Result8RecSnapshot.fromEntity(existing);

        // Mettre à jour tous les champs modifiables
        if (body.getDate() != null) existing.setDate(body.getDate());
        if (body.getAgency() != null) existing.setAgency(body.getAgency());
        if (body.getService() != null) existing.setService(body.getService());
        if (body.getCountry() != null) existing.setCountry(body.getCountry());
        if (body.getEnv() != null) existing.setEnv(body.getEnv());

        existing.setTotalTransactions(body.getTotalTransactions());
        existing.setTotalVolume(body.getTotalVolume());

        // Mettre à jour les champs de réconciliation
        existing.setMatches(body.getMatches());
        existing.setBoOnly(body.getBoOnly());
        existing.setPartnerOnly(body.getPartnerOnly());
        existing.setMismatches(body.getMismatches());
        existing.setMatchRate(body.getMatchRate());

        if (body.getStatus() != null) existing.setStatus(body.getStatus());
        if (body.getComment() != null) {
            existing.setComment(body.getComment());
        } else {
            log.debug("Commentaire reçu null, conservation de l'existant pour result8rec {}", existing.getId());
        }

        // Définir le traitement par défaut si non spécifié lors de la mise à jour
        if (body.getTraitement() != null && !body.getTraitement().trim().isEmpty()) {
            existing.setTraitement(body.getTraitement());
        } else if (existing.getTraitement() == null || existing.getTraitement().trim().isEmpty()) {
            // Si le traitement n'est pas fourni et qu'il n'existe pas encore, définir la valeur par défaut
            existing.setTraitement(determineDefaultTraitement(existing));
        }

        if (body.getGlpiId() != null) existing.setGlpiId(body.getGlpiId());
        if (body.getEcartDecalageDeduit() != null) existing.setEcartDecalageDeduit(body.getEcartDecalageDeduit());

        // Mettre à jour le username depuis le contexte de la requête
        if (username != null && !username.isEmpty()) {
            existing.setUsername(username);
        }

        try {
            result8RecAuditService.appendFromDiff(snapshotBefore, existing, username);
        } catch (Exception ex) {
            log.warn("⚠️ Journalisation audit ignorée pour result8rec {}: {}", existing.getId(), ex.getMessage());
        }

        Result8RecEntity saved = repository.save(existing);
        log.info("✅ result8rec mis à jour id={} - Date: {}, Agency: {}, Service: {}, Country: {}, Env: {}, Transactions: {}, Volume: {}, Matches: {}, BoOnly: {}, PartnerOnly: {}, Mismatches: {}, MatchRate: {}",
                saved.getId(), saved.getDate(), saved.getAgency(), saved.getService(),
                saved.getCountry(), saved.getEnv(), saved.getTotalTransactions(), saved.getTotalVolume(),
                saved.getMatches(), saved.getBoOnly(), saved.getPartnerOnly(), saved.getMismatches(), saved.getMatchRate());
        return saved;
    }

    @PostMapping("/migrate/add-traitement-column")
    public ResponseEntity<?> addTraitementColumn() {
        try {
            // Vérifier si la colonne existe déjà
            String checkQuery = "SELECT COUNT(*) as count FROM INFORMATION_SCHEMA.COLUMNS " +
                    "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'result8rec' AND COLUMN_NAME = 'traitement'";
            
            Integer count = jdbcTemplate.queryForObject(checkQuery, Integer.class);
            
            if (count == null || count == 0) {
                log.info("🔄 Ajout de la colonne traitement à la table result8rec...");
                
                // Ajouter la colonne traitement après comment
                String alterTableQuery = "ALTER TABLE result8rec ADD COLUMN traitement VARCHAR(255) NULL AFTER comment";
                jdbcTemplate.execute(alterTableQuery);
                
                log.info("✅ Colonne traitement ajoutée avec succès!");
                return ResponseEntity.ok().body("Colonne traitement ajoutée avec succès à la table result8rec");
            } else {
                log.info("✅ Colonne traitement déjà présente dans la table result8rec");
                return ResponseEntity.ok().body("La colonne traitement existe déjà dans la table result8rec");
            }
            
        } catch (Exception e) {
            log.error("❌ Erreur lors de l'ajout de la colonne traitement: " + e.getMessage(), e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Erreur: " + e.getMessage());
        }
    }
}



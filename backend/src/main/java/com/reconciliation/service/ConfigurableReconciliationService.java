package com.reconciliation.service;

import com.reconciliation.dto.ReconciliationRequest;
import com.reconciliation.entity.AutoProcessingModel;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.lang.ref.WeakReference;
import java.util.*;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
public class ConfigurableReconciliationService {

    private final AutoProcessingService autoProcessingService;
    private final ColumnProcessingRuleService columnProcessingRuleService;
    private final CalculationRuleService calculationRuleService;
    
    // Cache par requête (modèle partenaire résolu, logique TRXBO/OPPART) : évite les appels
    // multiples à getAllModels() pour une même réconciliation. Porté par le thread courant.
    private final ThreadLocal<RequestCache> requestCache = new ThreadLocal<>();

    /**
     * Détermine la logique de réconciliation à utiliser basée sur les modèles
     */
    public ReconciliationLogicType determineReconciliationLogic(ReconciliationRequest request) {
        log.info("🔍 Détermination de la logique de réconciliation...");
        
        // 1. Chercher un modèle partenaire qui correspond aux fichiers
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        
        if (partnerModel != null && partnerModel.getReconciliationLogic() != null) {
            Object rawLogicType = partnerModel.getReconciliationLogic().get("type");
            String logicType = rawLogicType == null ? null : String.valueOf(rawLogicType).trim();
            log.info("📋 Logique trouvée dans le modèle {}: {}", partnerModel.getName(), logicType);

            if (logicType != null && !logicType.isEmpty()) {
                switch (logicType.toUpperCase()) {
                    case "SPECIAL_RATIO":
                        if (!this.isTrxboOppartLogic(request)) {
                            log.info("⚠️ Modèle {} en SPECIAL_RATIO mais le modèle BO utilisé n'y est pas associé - logique standard",
                                    partnerModel.getName());
                            return ReconciliationLogicType.STANDARD;
                        }
                        return ReconciliationLogicType.SPECIAL_RATIO;
                    case "STANDARD":
                        return ReconciliationLogicType.STANDARD;
                    case "CUSTOM":
                        return ReconciliationLogicType.CUSTOM;
                    default:
                        log.warn("⚠️ Type de logique inconnu: {}, utilisation de la logique standard", logicType);
                        return ReconciliationLogicType.STANDARD;
                }
            }

            log.warn("⚠️ Modèle {} sans type de logique renseigné - repli sur le ratio configuré", partnerModel.getName());
        }

        // 2. Ratio paramétrable configuré sur le modèle. La logique TRXBO/OPPART n'est plus
        // déduite du contenu des fichiers : elle ne s'applique que via la configuration du modèle.
        String configuredRatio = this.getConfiguredReconciliationType(request);
        if (configuredRatio != null && !"1-1".equals(configuredRatio)) {
            log.info("⚙️ Ratio configuré '{}' sur le modèle {} - logique paramétrique",
                    configuredRatio, partnerModel != null ? partnerModel.getName() : "inconnu");
            return ReconciliationLogicType.SPECIAL_RATIO;
        }

        log.info("✅ Utilisation de la logique standard par défaut");
        return ReconciliationLogicType.STANDARD;
    }

    /**
     * Ratio configuré sur le modèle partenaire correspondant aux fichiers.
     *
     * <p>La configuration est stockée dans {@code reconciliation_logic.parameters.expectedRatio}
     * au format {@code "1:3"} (séparateur deux-points) alors que le type runtime
     * {@code ReconciliationRequest.reconciliationType} utilise le format {@code "1-3"}.
     * Ce reader est mémoïsé comme {@link #findMatchingPartnerModel(ReconciliationRequest)} et
     * doit être appelé AVANT toute libération du contenu de la requête.</p>
     *
     * @return le type runtime normalisé ("1-2" à "1-5") ou null si aucun ratio 1:N supporté
     *         n'est configuré sur le modèle correspondant.
     */
    public String getConfiguredReconciliationType(ReconciliationRequest request) {
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        if (partnerModel == null || partnerModel.getReconciliationLogic() == null) {
            return null;
        }

        Object rawParameters = partnerModel.getReconciliationLogic().get("parameters");
        if (!(rawParameters instanceof Map)) {
            return null;
        }

        Object expectedRatio = ((Map<?, ?>) rawParameters).get("expectedRatio");
        if (expectedRatio == null) {
            return null;
        }

        String normalized = String.valueOf(expectedRatio).trim().replace(':', '-');
        if (!normalized.matches("1-[1-5]")) {
            log.warn("⚠️ Ratio configuré '{}' sur le modèle {} non supporté (1:1 à 1:5 uniquement) - ratio ignoré",
                    expectedRatio, partnerModel.getName());
            return null;
        }

        log.info("⚙️ Ratio configuré sur le modèle {}: {} -> type runtime {}", partnerModel.getName(), expectedRatio, normalized);
        return normalized;
    }

    /**
     * Récupère la configuration métier TRXBO/OPPART (libellés d'opérations et commentaires)
     * portée par le modèle partenaire. Cette configuration prime sur les valeurs par défaut du code.
     * @param request La requête de réconciliation
     * @return La configuration du modèle, ou les valeurs par défaut si le modèle n'en porte aucune
     */
    public TrxboOppartConfig getTrxboOppartConfig(ReconciliationRequest request) {
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        if (partnerModel == null || partnerModel.getReconciliationLogic() == null) {
            return TrxboOppartConfig.defaults();
        }

        Object rawParameters = partnerModel.getReconciliationLogic().get("parameters");
        if (!(rawParameters instanceof Map)) {
            return TrxboOppartConfig.defaults();
        }

        Object rawConfig = ((Map<?, ?>) rawParameters).get(TrxboOppartConfig.CONFIG_KEY);
        if (!(rawConfig instanceof Map)) {
            return TrxboOppartConfig.defaults();
        }

        TrxboOppartConfig config = TrxboOppartConfig.fromMap((Map<String, Object>) rawConfig);
        if (config.isCustomized()) {
            log.info("⚙️ Configuration TRXBO/OPPART du modèle {}: types impact={} frais={} commission={} | commentaires tsop={} trxsf={} rgfrais={} trxsvc={} trxsfTrxsvc={} ecart={} partnerOnly={}",
                    partnerModel.getName(), config.getImpactType(), config.getFeesType(), config.getCommissionType(),
                    config.getCommentTsop(), config.getCommentTrxsf(), config.getCommentRgfrais(),
                    config.getCommentTrxsvc(), config.getCommentTrxsfTrxsvc(), config.getCommentEcart(),
                    config.getCommentPartnerOnly());
        }
        return config;
    }

    /**
     * Récupère le modelId du modèle partenaire correspondant aux fichiers
     * @param request La requête de réconciliation
     * @return Le modelId du modèle partenaire trouvé, ou null si aucun modèle n'est trouvé
     */
    public String getPartnerModelId(ReconciliationRequest request) {
        // Règles de traitement des colonnes côté serveur : résolution historique inchangée
        // (le modèle partenaire déclaré par le front ne sert qu'au choix de la logique).
        AutoProcessingModel partnerModel = findLegacyPartnerModel(request);
        if (partnerModel != null) {
            String modelId = partnerModel.getModelId();
            log.info("🔑 ModelId du modèle partenaire trouvé: {} (modèle: {})", modelId, partnerModel.getName());
            return modelId;
        }
        return null;
    }

    /**
     * Modèle partenaire qui porte la logique de réconciliation : celui déclaré par le front
     * ({@code partnerModelId}) en priorité, sinon la résolution historique (modelId / colonnes).
     */
    private AutoProcessingModel findMatchingPartnerModel(ReconciliationRequest request) {
        if (request.isManualMode()) {
            return null;
        }
        RequestCache cache = this.cacheFor(request);
        if (!cache.partnerModelResolved) {
            AutoProcessingModel declared = this.loadDeclaredPartnerModel(request);
            cache.partnerModel = declared != null ? declared : this.findLegacyPartnerModel(request);
            cache.partnerModelResolved = true;
        }
        return cache.partnerModel;
    }

    /** Résolution historique (modelId explicite puis détection par fichier modèle / colonnes), mise en cache. */
    private AutoProcessingModel findLegacyPartnerModel(ReconciliationRequest request) {
        // Mode manuel : aucun modèle, même si le nom ou les colonnes des fichiers en évoquent un.
        if (request.isManualMode()) {
            return null;
        }
        RequestCache cache = this.cacheFor(request);
        if (!cache.legacyModelResolved) {
            cache.legacyModel = this.resolvePartnerModel(request);
            cache.legacyModelResolved = true;
        }
        return cache.legacyModel;
    }

    private AutoProcessingModel loadDeclaredPartnerModel(ReconciliationRequest request) {
        String partnerModelId = request.getPartnerModelId();
        if (partnerModelId == null || partnerModelId.trim().isEmpty()) {
            return null;
        }
        try {
            AutoProcessingModel model = this.loadModel(partnerModelId);
            if (model != null && model.getFileType() == AutoProcessingModel.FileType.PARTNER) {
                log.info("✅ Modèle partenaire déclaré par la requête: {} (ID: {})", model.getName(), model.getModelId());
                return model;
            }
            log.warn("⚠️ Modèle partenaire déclaré {} introuvable ou non partenaire - résolution automatique", partnerModelId);
        } catch (Exception e) {
            log.warn("⚠️ Impossible de charger le modèle partenaire déclaré {}: {}", partnerModelId, e.getMessage());
        }
        return null;
    }

    /**
     * Cache par requête et par thread. Le service est un singleton partagé par toutes les
     * réconciliations simultanées : un cache en champ d'instance mélangeait les modèles de deux
     * requêtes concurrentes. La requête est tenue par référence faible (pas de rétention mémoire).
     */
    private RequestCache cacheFor(ReconciliationRequest request) {
        RequestCache cache = this.requestCache.get();
        if (cache == null || cache.request.get() != request) {
            cache = new RequestCache(request);
            this.requestCache.set(cache);
        }
        return cache;
    }

    private static final class RequestCache {
        private final WeakReference<ReconciliationRequest> request;
        private boolean partnerModelResolved;
        private AutoProcessingModel partnerModel;
        private boolean legacyModelResolved;
        private AutoProcessingModel legacyModel;
        private Boolean trxboOppartLogic;

        private RequestCache(ReconciliationRequest request) {
            this.request = new WeakReference<>(request);
        }
    }

    /** Charge un modèle par modelId, puis par identifiant technique (le front envoie l'un ou l'autre). */
    private AutoProcessingModel loadModel(String id) {
        if (id == null || id.trim().isEmpty()) {
            return null;
        }
        String trimmed = id.trim();
        AutoProcessingModel model = autoProcessingService.getModelById(trimmed);
        if (model != null) {
            return model;
        }
        for (AutoProcessingModel candidate : autoProcessingService.getAllModels()) {
            if (candidate.getId() != null && trimmed.equals(String.valueOf(candidate.getId()))) {
                return candidate;
            }
        }
        return null;
    }

    private AutoProcessingModel resolvePartnerModel(ReconciliationRequest request) {
        // Si un modelId est explicitement fourni dans la requête, l'utiliser directement
        if (request.getModelId() != null && !request.getModelId().trim().isEmpty()) {
            try {
                AutoProcessingModel explicitModel = this.loadModel(request.getModelId());
                if (explicitModel != null && explicitModel.getFileType() == AutoProcessingModel.FileType.PARTNER) {
                    log.info("✅ Modèle partenaire sélectionné via modelId explicite: {} (ID: {})", explicitModel.getName(), explicitModel.getModelId());
                    return explicitModel;
                }
            } catch (Exception e) {
                log.warn("⚠️ Impossible de charger le modèle explicite {}: {}", request.getModelId(), e.getMessage());
            }
        }
        
        try {
            // Récupérer tous les modèles depuis la base de données (avec cache Spring)
            List<AutoProcessingModel> models = autoProcessingService.getAllModels();
            log.info("📋 {} modèles récupérés depuis la base de données", models.size());
            
            // Récupérer les colonnes partenaires pour la détection
            Set<String> partnerColumns = new HashSet<>();
            if (!request.getPartnerFileContent().isEmpty()) {
                partnerColumns = request.getPartnerFileContent().get(0).keySet();
                log.info("📋 Colonnes partenaires disponibles: {}", partnerColumns);
            }
            
            List<AutoProcessingModel> matchingModels = new ArrayList<>();
            
            for (AutoProcessingModel model : models) {
                if (model.getFileType() == AutoProcessingModel.FileType.PARTNER) {
                    log.info("🔍 Test du modèle partenaire: {} (pattern: {}, template: {})", 
                            model.getName(), model.getFilePattern(), model.getTemplateFile());
                    // Vérifier si le modèle correspond aux fichiers
                    if (matchesFilePattern(request, model)) {
                        matchingModels.add(model);
                        log.info("✅ Modèle partenaire correspondant: {}", model.getName());
                    }
                }
            }
            
            // Si plusieurs modèles correspondent, choisir le plus spécifique ou celui avec des règles
            if (!matchingModels.isEmpty()) {
                // Prioriser les modèles qui ont des règles de traitement
                AutoProcessingModel bestModel = null;
                int maxRules = -1;
                
                for (AutoProcessingModel model : matchingModels) {
                    int ruleCount = 0;
                    try {
                        // OPTIMISATION: Utiliser directement le service de règles au lieu de charger tout le modèle
                        // Cela évite de charger toutes les données du modèle juste pour compter les règles
                        List<com.reconciliation.entity.ColumnProcessingRule> rules = 
                            columnProcessingRuleService.getRulesByModelId(model.getModelId());
                        if (rules != null) {
                            ruleCount = rules.size();
                        }
                    } catch (Exception e) {
                        log.debug("Erreur lors du comptage des règles pour le modèle {}: {}", model.getName(), e.getMessage());
                    }
                    
                    log.info("  - Modèle {}: {} règle(s) de traitement", model.getName(), ruleCount);
                    
                    if (ruleCount > maxRules) {
                        maxRules = ruleCount;
                        bestModel = model;
                    }
                }
                
                if (bestModel != null) {
                    log.info("✅ Modèle partenaire sélectionné: {} ({} règles)", bestModel.getName(), maxRules);
                    return bestModel;
                } else {
                    // Si aucun modèle n'a de règles, prendre le premier
                    log.info("✅ Modèle partenaire sélectionné (premier trouvé): {}", matchingModels.get(0).getName());
                    return matchingModels.get(0);
                }
            }
            
            log.warn("⚠️ Aucun modèle partenaire trouvé pour les fichiers");
            return null;
        } catch (Exception e) {
            log.error("❌ Erreur lors de la récupération des modèles: {}", e.getMessage());
            return null;
        }
    }

    /**
     * Vérifie si les fichiers correspondent au pattern du modèle
     * Détection basée sur les colonnes présentes dans les données
     */
    private boolean matchesFilePattern(ReconciliationRequest request, AutoProcessingModel model) {
        try {
            String filePattern = model.getFilePattern();
            log.info("🔍 Test pattern: '{}' pour le modèle {}", filePattern, model.getName());
            
            // Détection basée sur les colonnes présentes dans les données partenaires
            if (!request.getPartnerFileContent().isEmpty()) {
                Map<String, String> firstPartnerRecord = request.getPartnerFileContent().get(0);
                Set<String> partnerColumns = firstPartnerRecord.keySet();
                
                // Récupérer le templateFile du modèle pour identifier le type de fichier
                String templateFile = model.getTemplateFile();
                if (templateFile != null && !templateFile.isEmpty()) {
                    log.info("  - Template file du modèle: {}", templateFile);
                    
                    // Vérifier si le templateFile correspond aux colonnes présentes
                    // CIMTNCM.xlsx a des colonnes spécifiques comme "External id", "From", "To", etc.
                    if (templateFile.toLowerCase().contains("cimtncm")) {
                        // Vérifier les colonnes spécifiques à CIMTNCM
                        boolean hasExternalId = partnerColumns.contains("External id") || partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("External id"));
                        boolean hasFrom = partnerColumns.contains("From") || partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("From"));
                        boolean hasTo = partnerColumns.contains("To") || partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("To"));
                        
                        if (hasExternalId && hasFrom && hasTo) {
                            log.info("✅ Modèle CIMTNCM détecté par colonnes: External id, From, To");
                            return true;
                        }
                    }
                    
                    // OPPART.xls a des colonnes spécifiques
                    // Mots-clés du nom de fichier pilotés par les règles de calcul (repli code par défaut)
                    if (calculationRuleService.matchesAny(templateFile, "MODELES.TOKENS_OPPART",
                            CalculationRuleService.DEFAULT_TOKENS_OPPART)) {
                        // Le fichier réel peut exposer "Type" (et non "Type Opération") et ne pas
                        // porter de colonne "ID Opération" : on accepte les deux formes.
                        boolean hasIdOperation = partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("ID Opération") || col.equalsIgnoreCase("ID Operation"));
                        boolean hasTypeOperation = partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("Type Opération")
                                || col.equalsIgnoreCase("Type Operation") || col.equalsIgnoreCase("Type"));
                        boolean hasNumeroTransGU = partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("numeroTransGU")
                                || col.equalsIgnoreCase("Numéro Trans GU"));
                        boolean hasAmount = partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("Montant"));

                        if (hasTypeOperation && (hasIdOperation || hasNumeroTransGU || hasAmount)) {
                            log.info("✅ Modèle OPPART détecté par colonnes: type opération={}, clé transaction={}",
                                    hasTypeOperation, hasIdOperation || hasNumeroTransGU);
                            return true;
                        }
                    }
                    
                    // Autres modèles partenaires - vérifier avec le pattern si défini
                    // Si le templateFile ne correspond à aucun pattern connu, vérifier le filePattern
                    if (filePattern != null && !filePattern.isEmpty()) {
                        // Vérifier si le pattern correspond vraiment aux colonnes présentes
                        // Par exemple, si le pattern contient "CIMTNCM" et qu'on a les colonnes CIMTNCM
                        String lowerPattern = filePattern.toLowerCase();
                        if (lowerPattern.contains("cimtncm")) {
                            boolean hasExternalId = partnerColumns.contains("External id") || 
                                                   partnerColumns.stream().anyMatch(col -> col.equalsIgnoreCase("External id"));
                            if (hasExternalId) {
                                log.info("✅ Modèle détecté par pattern et colonnes: {} (pattern: {}, colonne: External id)", model.getName(), filePattern);
                                return true;
                            }
                        }
                        
                        log.info("⚠️ Pattern '{}' du modèle {} ne correspond pas aux colonnes présentes", filePattern, model.getName());
                        return false;
                    }
                    
                    // Si pas de templateFile ni de pattern spécifique, ne pas accepter par défaut
                    log.info("⚠️ Modèle {} n'a ni templateFile spécifique ni pattern vérifiable, ignoré", model.getName());
                    return false;
                }
            }
            
            // Fallback: accepter le modèle si aucun autre critère n'a été vérifié
            return false;
        } catch (Exception e) {
            log.error("❌ Erreur lors de la vérification du pattern: {}", e.getMessage());
            return false;
        }
    }

    /**
     * La logique TRXBO/OPPART (SPECIAL_RATIO) s'applique-t-elle à cette réconciliation ?
     *
     * <p>Décision uniquement portée par la configuration : le modèle partenaire résolu doit être
     * en logique {@code SPECIAL_RATIO} et, si sa configuration liste des modèles BO associés
     * ({@code trxboOppart.boModels}), le modèle BO utilisé doit en faire partie (par son nom).
     * Plus aucune détection par mots-clés « TRXBO » / « OPPART » dans les données.</p>
     */
    public boolean isTrxboOppartLogic(ReconciliationRequest request) {
        RequestCache cache = this.cacheFor(request);
        if (cache.trxboOppartLogic == null) {
            cache.trxboOppartLogic = this.computeTrxboOppartLogic(request);
        }
        return cache.trxboOppartLogic;
    }

    private boolean computeTrxboOppartLogic(ReconciliationRequest request) {
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        if (partnerModel == null || partnerModel.getReconciliationLogic() == null) {
            return false;
        }
        Object rawLogicType = partnerModel.getReconciliationLogic().get("type");
        if (rawLogicType == null || !"SPECIAL_RATIO".equalsIgnoreCase(String.valueOf(rawLogicType).trim())) {
            return false;
        }

        TrxboOppartConfig config = this.getTrxboOppartConfig(request);
        if (config.getBoModelNames().isEmpty()) {
            log.info("⚙️ Logique TRXBO/OPPART portée par le modèle {} (aucun modèle BO associé : tout modèle BO accepté)",
                    partnerModel.getName());
            return true;
        }

        String boModelId = request.getBoModelId();
        AutoProcessingModel boModel = null;
        try {
            boModel = this.loadModel(boModelId);
        } catch (Exception e) {
            log.warn("⚠️ Impossible de charger le modèle BO {}: {}", boModelId, e.getMessage());
        }
        if (boModel == null) {
            // Réconciliation manuelle ou ancien client : le modèle BO n'est pas transmis.
            log.warn("⚠️ Modèle BO non transmis ou introuvable ({}) - association {} non vérifiable, logique du modèle {} appliquée",
                    boModelId, config.getBoModelNames(), partnerModel.getName());
            return true;
        }

        boolean accepted = config.acceptsBoModel(boModel.getName(), boModel.getModelId());
        log.info("⚙️ Modèle BO {} {} au modèle partenaire {} (modèles BO associés : {})",
                boModel.getName(), accepted ? "associé" : "non associé", partnerModel.getName(), config.getBoModelNames());
        return accepted;
    }

    /**
     * Récupère les règles de correspondance configurées
     */
    public List<CorrespondenceRule> getCorrespondenceRules(ReconciliationRequest request) {
        // Utiliser le cache pour éviter les appels multiples
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        
        if (partnerModel != null && partnerModel.getCorrespondenceRules() != null) {
            return parseCorrespondenceRules(partnerModel.getCorrespondenceRules());
        }
        
        // Règles par défaut
        return getDefaultCorrespondenceRules(request);
    }

    /**
     * Parse les règles de correspondance depuis la configuration JSON
     */
    private List<CorrespondenceRule> parseCorrespondenceRules(Map<String, Object> rulesConfig) {
        List<CorrespondenceRule> rules = new ArrayList<>();
        
        if (rulesConfig.containsKey("rules")) {
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> rulesList = (List<Map<String, Object>>) rulesConfig.get("rules");
            
            for (Map<String, Object> ruleConfig : rulesList) {
                CorrespondenceRule rule = new CorrespondenceRule();
                rule.setName((String) ruleConfig.get("name"));
                rule.setCondition((String) ruleConfig.get("condition"));
                rule.setAction((String) ruleConfig.get("action"));
                rule.setDescription((String) ruleConfig.get("description"));
                rules.add(rule);
            }
        }
        
        return rules;
    }

    /**
     * Règles de correspondance par défaut
     */
    private List<CorrespondenceRule> getDefaultCorrespondenceRules(ReconciliationRequest request) {
        List<CorrespondenceRule> rules = new ArrayList<>();
        
        // Détecter si c'est une réconciliation TRXBO/OPPART
        boolean isTRXBOOPPART = isTrxboOppartLogic(request);
        
        if (isTRXBOOPPART) {
            // Le ratio effectif (sélection manuelle ou configuration du modèle) prime sur le 1:2 historique
            int expectedCount = 2;
            String configuredType = getConfiguredReconciliationType(request);
            if (configuredType != null && configuredType.matches("1-[2-5]")) {
                expectedCount = Integer.parseInt(configuredType.substring(2));
            }
            String requestedType = request.getReconciliationType();
            if (requestedType != null && requestedType.matches("1-[2-5]")) {
                expectedCount = Integer.parseInt(requestedType.substring(2));
            }

            // Pour TRXBO/OPPART: une transaction doit correspondre à exactement N opérations
            CorrespondenceRule perfectMatch = new CorrespondenceRule();
            perfectMatch.setName("Correspondance Parfaite TRXBO/OPPART (1:" + expectedCount + ")");
            perfectMatch.setCondition("partnerMatches == " + expectedCount);
            perfectMatch.setAction("MARK_AS_MATCH");
            perfectMatch.setDescription("Une transaction TRXBO correspond à exactement " + expectedCount + " opérations OPPART");
            rules.add(perfectMatch);
            
            // Règle pour 0 correspondance (TSOP)
            CorrespondenceRule noMatch = new CorrespondenceRule();
            noMatch.setName("TRXBO sans correspondance (TSOP)");
            noMatch.setCondition("partnerMatches == 0");
            noMatch.setAction("MARK_AS_BO_ONLY_TSOP");
            noMatch.setDescription("Transaction TRXBO sans correspondance OPPART");
            rules.add(noMatch);
            
            // Règle pour 1 correspondance (TRXSF)
            CorrespondenceRule singleMatch = new CorrespondenceRule();
            singleMatch.setName("TRXBO avec une seule correspondance (TRXSF)");
            singleMatch.setCondition("partnerMatches == 1");
            singleMatch.setAction("MARK_AS_MISMATCH_TRXSF");
            singleMatch.setDescription("Transaction TRXBO avec une seule correspondance OPPART (attendu: " + expectedCount + ")");
            rules.add(singleMatch);
            
            // Règle pour >=3 correspondances (Écart)
            CorrespondenceRule multipleMatch = new CorrespondenceRule();
            multipleMatch.setName("TRXBO avec plusieurs correspondances (Écart)");
            multipleMatch.setCondition("partnerMatches >= " + (expectedCount + 1));
            multipleMatch.setAction("MARK_AS_MISMATCH");
            multipleMatch.setDescription("Transaction TRXBO avec " + (expectedCount + 1) + " ou plus correspondances OPPART (attendu: " + expectedCount + ")");
            rules.add(multipleMatch);
            
            log.info("📋 Règles de correspondance par défaut configurées pour TRXBO/OPPART (1:{})", expectedCount);
        } else {
        // Règle pour correspondance parfaite (1:1 par défaut)
        CorrespondenceRule perfectMatch = new CorrespondenceRule();
        perfectMatch.setName("Correspondance Parfaite (1:1)");
        perfectMatch.setCondition("partnerMatches == 1");
        perfectMatch.setAction("MARK_AS_MATCH");
        perfectMatch.setDescription("Une correspondance exacte entre BO et Partenaire");
        rules.add(perfectMatch);
        
        // Règle pour écarts
        CorrespondenceRule mismatch = new CorrespondenceRule();
        mismatch.setName("Écart");
        mismatch.setCondition("partnerMatches != 1");
        mismatch.setAction("MARK_AS_MISMATCH");
        mismatch.setDescription("Nombre de correspondances différent de 1");
        rules.add(mismatch);
        
        log.info("📋 Règles de correspondance par défaut configurées (1:1)");
        }
        
        return rules;
    }

    /**
     * Récupère les colonnes de comparaison configurées
     */
    public List<ComparisonColumn> getComparisonColumns(ReconciliationRequest request) {
        // Utiliser le cache pour éviter les appels multiples
        AutoProcessingModel partnerModel = findMatchingPartnerModel(request);
        
        if (partnerModel != null && partnerModel.getComparisonColumns() != null) {
            return parseComparisonColumns(partnerModel.getComparisonColumns());
        }
        
        // Colonnes par défaut
        return getDefaultComparisonColumns(request);
    }

    /**
     * Parse les colonnes de comparaison depuis la configuration JSON
     */
    private List<ComparisonColumn> parseComparisonColumns(Map<String, Object> columnsConfig) {
        List<ComparisonColumn> columns = new ArrayList<>();
        
        if (columnsConfig.containsKey("columns")) {
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> columnsList = (List<Map<String, Object>>) columnsConfig.get("columns");
            
            for (Map<String, Object> columnConfig : columnsList) {
                ComparisonColumn column = new ComparisonColumn();
                column.setBoColumn((String) columnConfig.get("boColumn"));
                column.setPartnerColumn((String) columnConfig.get("partnerColumn"));
                column.setTolerance(((Number) columnConfig.get("tolerance")).doubleValue());
                column.setComparisonType((String) columnConfig.get("comparisonType"));
                columns.add(column);
            }
        }
        
        return columns;
    }

    /**
     * Colonnes de comparaison par défaut
     */
    private List<ComparisonColumn> getDefaultComparisonColumns(ReconciliationRequest request) {
        List<ComparisonColumn> columns = new ArrayList<>();
        
        // Trouver les colonnes communes
        Set<String> boColumns = request.getBoFileContent().isEmpty() ? 
            new HashSet<>() : request.getBoFileContent().get(0).keySet();
        Set<String> partnerColumns = request.getPartnerFileContent().isEmpty() ? 
            new HashSet<>() : request.getPartnerFileContent().get(0).keySet();
        
        // Colonnes communes
        Set<String> commonColumns = boColumns.stream()
            .filter(partnerColumns::contains)
            .collect(Collectors.toSet());
        
        for (String columnName : commonColumns) {
            ComparisonColumn column = new ComparisonColumn();
            column.setBoColumn(columnName);
            column.setPartnerColumn(columnName);
            column.setTolerance(0.01); // Tolérance par défaut
            column.setComparisonType("AUTO"); // Détection automatique du type
            columns.add(column);
        }
        
        return columns;
    }

    /**
     * Types de logique de réconciliation
     */
    public enum ReconciliationLogicType {
        STANDARD,      // Logique standard 1:1
        SPECIAL_RATIO, // Logique spéciale (ex: 1:2 pour TRXBO/OPPART)
        CUSTOM         // Logique personnalisée
    }

    /**
     * Règle de correspondance
     */
    public static class CorrespondenceRule {
        private String name;
        private String condition;
        private String action;
        private String description;

        // Getters et setters
        public String getName() { return name; }
        public void setName(String name) { this.name = name; }
        public String getCondition() { return condition; }
        public void setCondition(String condition) { this.condition = condition; }
        public String getAction() { return action; }
        public void setAction(String action) { this.action = action; }
        public String getDescription() { return description; }
        public void setDescription(String description) { this.description = description; }
    }

    /**
     * Colonne de comparaison
     */
    public static class ComparisonColumn {
        private String boColumn;
        private String partnerColumn;
        private double tolerance;
        private String comparisonType;

        // Getters et setters
        public String getBoColumn() { return boColumn; }
        public void setBoColumn(String boColumn) { this.boColumn = boColumn; }
        public String getPartnerColumn() { return partnerColumn; }
        public void setPartnerColumn(String partnerColumn) { this.partnerColumn = partnerColumn; }
        public double getTolerance() { return tolerance; }
        public void setTolerance(double tolerance) { this.tolerance = tolerance; }
        public String getComparisonType() { return comparisonType; }
        public void setComparisonType(String comparisonType) { this.comparisonType = comparisonType; }
    }
}

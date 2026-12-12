package com.reconciliation.service;

import com.reconciliation.entity.ProfilPaysEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.repository.UserRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

@Service
public class PaysFilterService {

    private static final Logger log = LoggerFactory.getLogger(PaysFilterService.class);

    @Autowired
    private UserRepository userRepository;
    
    @Autowired
    private ProfilPaysRepository profilPaysRepository;

    @Autowired
    private com.reconciliation.repository.UserPaysRepository userPaysRepository;
    
    @Autowired
    private PaysRepository paysRepository;

    @Autowired
    private PermissionCheckService permissionCheckService;
    
    /**
     * Récupère les codes de pays autorisés pour un utilisateur
     * Retourne une liste vide si l'utilisateur n'a aucun pays autorisé
     * Retourne null si l'utilisateur a accès à GNL (tous les pays)
     */
    public List<String> getAllowedPaysCodes(String username) {
        try {
            if (username == null || username.isEmpty()) {
                log.debug("PaysFilter: username vide");
                return new ArrayList<>();
            }

            if ("admin".equalsIgnoreCase(username)) {
                log.debug("PaysFilter: admin, tous les pays");
                return null;
            }

            UserEntity user = userRepository.findByUsername(username).orElse(null);
            if (user == null) {
                log.debug("PaysFilter: utilisateur inconnu {}", username);
                return new ArrayList<>();
            }

            if (user.getProfil() != null && user.getProfil().getNom() != null) {
                String profilNom = user.getProfil().getNom().toUpperCase();
                if (profilNom.equals("ADMIN") || profilNom.equals("ADMINISTRATEUR")) {
                    log.debug("PaysFilter: profil admin pour {}", username);
                    return null;
                }
            }

            // Cloisonnement par utilisateur : les pays attribués à l'utilisateur remplacent ceux de son profil
            List<String> paysUtilisateur = new ArrayList<>();
            if (user.getId() != null) {
                for (com.reconciliation.entity.UserPaysEntity up : userPaysRepository.findByUserId(user.getId())) {
                    if (up != null && up.getPays() != null && up.getPays().getCode() != null
                            && !paysUtilisateur.contains(up.getPays().getCode())) {
                        paysUtilisateur.add(up.getPays().getCode());
                    }
                }
            }
            if (!paysUtilisateur.isEmpty()) {
                if (paysUtilisateur.contains("GNL")) {
                    log.debug("PaysFilter: GNL (utilisateur) pour {}", username);
                    return null;
                }
                log.debug("PaysFilter: pays de l'utilisateur {} -> {}", username, paysUtilisateur);
                return paysUtilisateur;
            }

            if (hasGlobalAccessForControleInterneModule(username)) {
                log.debug("PaysFilter: contrôle interne BO vs Partenaire, tous les pays pour {}", username);
                return null;
            }

            // Pas de pays sur l'utilisateur : pays de son profil (GNL = tous les pays)
            java.util.LinkedHashSet<String> codes = new java.util.LinkedHashSet<>();
            if (user.getProfil() != null && user.getProfil().getId() != null) {
                for (ProfilPaysEntity pp : profilPaysRepository.findByProfilId(user.getProfil().getId())) {
                    if (pp != null && pp.getPays() != null && pp.getPays().getCode() != null) codes.add(pp.getPays().getCode());
                }
            }
            if (codes.isEmpty()) {
                log.debug("PaysFilter: aucun pays (profil ni utilisateur) pour {}", username);
                return new ArrayList<>();
            }
            if (codes.contains("GNL")) {
                log.debug("PaysFilter: GNL pour {}", username);
                return null;
            }
            List<String> paysCodes = new ArrayList<>(codes);

            log.debug("PaysFilter: {} -> {}", username, paysCodes);
            return paysCodes;
        } catch (Exception e) {
            log.error("PaysFilter erreur pour {}: {}", username, e.getMessage());
            // En cas d'erreur, retourner une liste vide pour sécurité
            return new ArrayList<>();
        }
    }
    
    /**
     * Périmètre complet de l'utilisateur : pays autorisés ({@link #getAllowedPaysCodes}) et
     * environnements autorisés par pays (colonne {@code user_pays.environnements}).
     * Les administrateurs n'ont aucune restriction ; en cas d'erreur, aucun accès (fail-closed).
     */
    public PerimetrePays getPerimetre(String username) {
        List<String> pays = getAllowedPaysCodes(username);
        if (pays != null && pays.isEmpty()) {
            return PerimetrePays.rien();
        }
        try {
            if ("admin".equalsIgnoreCase(username)) {
                return PerimetrePays.tout();
            }
            UserEntity user = userRepository.findByUsername(username).orElse(null);
            if (user == null || user.getId() == null) {
                return new PerimetrePays(pays, java.util.Map.of());
            }
            if (user.getProfil() != null && user.getProfil().getNom() != null) {
                String profilNom = user.getProfil().getNom().toUpperCase();
                if (profilNom.equals("ADMIN") || profilNom.equals("ADMINISTRATEUR")) {
                    return PerimetrePays.tout();
                }
            }
            java.util.Map<String, java.util.Set<String>> envs = new java.util.LinkedHashMap<>();
            for (com.reconciliation.entity.UserPaysEntity up : userPaysRepository.findByUserId(user.getId())) {
                if (up == null || up.getPays() == null || up.getPays().getCode() == null) continue;
                java.util.Set<String> liste = com.reconciliation.util.EnvironnementUtil.lireListe(up.getEnvironnements());
                if (liste.isEmpty()) continue;
                String code = up.getPays().getCode().trim().toUpperCase();
                envs.computeIfAbsent("GNL".equals(code) ? PerimetrePays.TOUS_PAYS : code, k -> new java.util.LinkedHashSet<>())
                    .addAll(liste);
            }
            return new PerimetrePays(pays, envs);
        } catch (Exception e) {
            log.error("PaysFilter périmètre en erreur pour {}: {}", username, e.getMessage());
            return PerimetrePays.rien();
        }
    }

    /** Périmètre de l'utilisateur de la requête courante (aucun accès sans utilisateur). */
    public PerimetrePays getPerimetreCourant() {
        String username = com.reconciliation.util.RequestContextUtil.getUsernameFromRequest();
        if (username == null || username.isEmpty()) {
            return PerimetrePays.rien();
        }
        return getPerimetre(username);
    }

    /**
     * Vérifie si un utilisateur peut accéder à un pays spécifique
     */
    public boolean canAccessPays(String username, String paysCode) {
        List<String> allowedPays = getAllowedPaysCodes(username);
        
        // null signifie tous les pays (GNL)
        if (allowedPays == null) {
            return true;
        }
        
        // Liste vide signifie aucun accès
        if (allowedPays.isEmpty()) {
            return false;
        }
        
        // CITCH = CI (Côte d'Ivoire)
        return com.reconciliation.util.PaysAlias.contient(allowedPays, paysCode);
    }
    
    /**
     * Récupère les noms de pays autorisés (pour l'affichage)
     */
    public List<String> getAllowedPaysNames(String username) {
        List<String> codes = getAllowedPaysCodes(username);
        
        if (codes == null) {
            return List.of("GNL - Tous les pays");
        }
        
        if (codes.isEmpty()) {
            return new ArrayList<>();
        }
        
        return codes.stream()
            .map(code -> paysRepository.findByCode(code))
            .filter(opt -> opt.isPresent())
            .map(opt -> opt.get().getNom())
            .collect(Collectors.toList());
    }

    /**
     * Écran contrôle interne BO vs Partenaire : accès à tous les pays du rapport
     * (le cloisonnement profil ne s'applique pas sur ce sous-menu).
     */
    private boolean hasGlobalAccessForControleInterneModule(String username) {
        String moduleHeader = com.reconciliation.util.RequestContextUtil.getPermissionModuleFromRequest();
        if (moduleHeader == null || moduleHeader.isBlank()) {
            return false;
        }
        String normalized = moduleHeader
            .trim()
            .toLowerCase()
            .replace('·', ' ')
            .replaceAll("\\s+", " ");
        if (!normalized.contains("controle interne bo vs partenaire")) {
            return false;
        }
        return permissionCheckService.hasSubmenuActionPermission(
            username,
            moduleHeader.trim(),
            "consulter"
        ) || permissionCheckService.canValidateBoPartenaireControleInterne(username);
    }
}


package com.reconciliation.service;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.ProfilPaysEntity;
import com.reconciliation.exception.DuplicateResourceException;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.ProfilRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;

@Service
public class PaysService {

    private static final Pattern CODE_PATTERN = Pattern.compile("^[A-Z0-9_-]{2,10}$");
    
    @Autowired
    private PaysRepository paysRepository;
    
    @Autowired
    private ProfilPaysRepository profilPaysRepository;
    
    @Autowired
    private ProfilRepository profilRepository;

    @Autowired
    private com.reconciliation.repository.UserPaysRepository userPaysRepository;

    @Autowired
    private PaysReferentielService paysReferentielService;
    
    // CRUD pour Pays
    public List<PaysEntity> getAllPays() {
        return paysRepository.findAll();
    }
    
    public Optional<PaysEntity> getPaysById(Long id) {
        return paysRepository.findById(id);
    }
    
    public PaysEntity createPays(PaysEntity pays) {
        if (pays == null) {
            throw new IllegalArgumentException("Le pays est requis.");
        }
        String code = normaliserCode(pays.getCode());
        String nom = validerNom(pays.getNom());
        if (paysRepository.findByCode(code).isPresent()) {
            throw new DuplicateResourceException("Le pays " + code + " existe déjà.");
        }
        Long tenant = com.reconciliation.tenant.TenantContext.get();
        if (tenant != null && paysRepository.countCodeInclusSupprimes(tenant, code) > 0) {
            throw new DuplicateResourceException(
                "Le pays " + code + " est dans la corbeille : restaurez-le depuis Paramètre › Corbeille.");
        }
        PaysEntity entity = new PaysEntity(code, nom);
        entity.setUtcOffset(validerUtcOffset(pays.getUtcOffset()));
        PaysEntity saved = paysRepository.save(entity);
        paysReferentielService.invalider();
        return saved;
    }

    public PaysEntity updatePays(Long id, PaysEntity pays) {
        if (pays == null) {
            throw new IllegalArgumentException("Le pays est requis.");
        }
        PaysEntity paysEntity = paysRepository.findById(id)
            .orElseThrow(() -> new IllegalArgumentException("Pays non trouvé avec l'ID : " + id));
        String code = normaliserCode(pays.getCode());
        if (!code.equals(paysEntity.getCode())) {
            Long tenant = com.reconciliation.tenant.TenantContext.get();
            if (paysRepository.findByCode(code).isPresent()
                || (tenant != null && paysRepository.countCodeInclusSupprimes(tenant, code) > 0)) {
                throw new DuplicateResourceException("Le pays " + code + " existe déjà.");
            }
        }
        paysEntity.setCode(code);
        paysEntity.setNom(validerNom(pays.getNom()));
        paysEntity.setUtcOffset(validerUtcOffset(pays.getUtcOffset()));
        PaysEntity saved = paysRepository.save(paysEntity);
        paysReferentielService.invalider();
        return saved;
    }

    private static String normaliserCode(String brut) {
        String code = brut == null ? "" : brut.trim().toUpperCase(Locale.ROOT);
        if (!CODE_PATTERN.matcher(code).matches()) {
            throw new IllegalArgumentException(
                "Code pays invalide : 2 à 10 caractères (lettres, chiffres, '_' ou '-').");
        }
        return code;
    }

    private static String validerNom(String brut) {
        String nom = brut == null ? "" : brut.trim();
        if (nom.isEmpty() || nom.length() > 100) {
            throw new IllegalArgumentException("Le nom du pays est requis (100 caractères maximum).");
        }
        return nom;
    }

    /** Décalage GMT facultatif, de -12 à +14 heures, au quart d'heure près (ex. 5.75 pour le Népal). */
    static java.math.BigDecimal validerUtcOffset(java.math.BigDecimal offset) {
        if (offset == null) {
            return null;
        }
        if (offset.compareTo(java.math.BigDecimal.valueOf(-12)) < 0 || offset.compareTo(java.math.BigDecimal.valueOf(14)) > 0) {
            throw new IllegalArgumentException("Décalage GMT invalide : entre -12 et +14 heures.");
        }
        java.math.BigDecimal quarts = offset.multiply(java.math.BigDecimal.valueOf(4));
        if (quarts.stripTrailingZeros().scale() > 0) {
            throw new IllegalArgumentException("Décalage GMT invalide : au quart d'heure près (ex. 1, 5.5, 5.75).");
        }
        return offset.setScale(2, java.math.RoundingMode.UNNECESSARY);
    }
    
    /**
     * Suppression logique du pays (V50, restaurable depuis la corbeille). Ses
     * rattachements aux profils (cascade JPA) et aux utilisateurs sont retirés :
     * un rattachement vers un pays invisible casserait le cloisonnement par pays.
     * Après restauration, le pays est à réattribuer.
     */
    @Transactional
    public void deletePays(Long id) {
        userPaysRepository.deleteByPaysId(id);
        paysRepository.deleteById(id);
        paysReferentielService.invalider();
    }
    
    // Gestion des associations Profil-Pays
    @Transactional
    public ProfilPaysEntity associatePaysToProfil(Long profilId, Long paysId) {
        Optional<ProfilEntity> profilOpt = profilRepository.findById(profilId);
        Optional<PaysEntity> paysOpt = paysRepository.findById(paysId);
        
        if (profilOpt.isEmpty() || paysOpt.isEmpty()) {
            throw new RuntimeException("Profil ou Pays non trouvé");
        }
        
        // Vérifier si l'association existe déjà
        if (profilPaysRepository.existsByProfilIdAndPaysId(profilId, paysId)) {
            throw new RuntimeException("Cette association existe déjà");
        }
        
        ProfilPaysEntity profilPays = new ProfilPaysEntity(profilOpt.get(), paysOpt.get());
        return profilPaysRepository.save(profilPays);
    }
    
    @Transactional
    public void disassociatePaysFromProfil(Long profilId, Long paysId) {
        profilPaysRepository.deleteByProfilIdAndPaysId(profilId, paysId);
    }
    
    public List<ProfilPaysEntity> getPaysForProfil(Long profilId) {
        return profilPaysRepository.findByProfilId(profilId);
    }
    
    public List<ProfilPaysEntity> getProfilsForPays(Long paysId) {
        // Les rattachements d'un profil supprimé (corbeille) sont conservés pour sa restauration.
        return profilPaysRepository.findByPaysId(paysId).stream()
            .filter(pp -> pp.getProfil() != null)
            .toList();
    }
    
    @Transactional
    public void setPaysForProfil(Long profilId, List<Long> paysIds) {
        System.out.println("🔄 setPaysForProfil appelé pour profilId: " + profilId + ", paysIds: " + paysIds);
        
        // Vérifier que le profil existe
        Optional<ProfilEntity> profilOpt = profilRepository.findById(profilId);
        if (profilOpt.isEmpty()) {
            System.err.println("❌ Profil non trouvé avec l'ID: " + profilId);
            throw new RuntimeException("Profil non trouvé avec l'ID: " + profilId);
        }
        
        ProfilEntity profil = profilOpt.get();
        System.out.println("✅ Profil trouvé: " + profil.getNom());
        
        // Supprimer toutes les associations existantes
        profilPaysRepository.deleteByProfilId(profilId);
        profilPaysRepository.flush(); // S'assurer que les suppressions sont commitées avant d'ajouter
        System.out.println("🗑️ Anciennes associations supprimées");
        
        // Si la liste est vide, on arrête ici (profil sans pays)
        if (paysIds == null || paysIds.isEmpty()) {
            System.out.println("ℹ️ Aucun pays à associer, profil mis à jour sans pays");
            return;
        }
        
        // Vérifier que tous les pays existent avant de commencer
        List<Long> invalidPaysIds = new ArrayList<>();
        for (Long paysId : paysIds) {
            if (paysId == null) {
                invalidPaysIds.add(null);
                continue;
            }
            if (!paysRepository.existsById(paysId)) {
                invalidPaysIds.add(paysId);
            }
        }
        
        if (!invalidPaysIds.isEmpty()) {
            System.err.println("❌ Pays non trouvés avec les IDs: " + invalidPaysIds);
            throw new RuntimeException("Un ou plusieurs pays n'existent pas avec les IDs: " + invalidPaysIds);
        }
        
        // Ajouter les nouvelles associations
        int addedCount = 0;
        for (Long paysId : paysIds) {
            if (paysId == null) {
                System.err.println("⚠️ Pays ID null ignoré");
                continue;
            }
            
            Optional<PaysEntity> paysOpt = paysRepository.findById(paysId);
            if (paysOpt.isPresent()) {
                try {
                    // Vérifier si l'association existe déjà (au cas où)
                    if (!profilPaysRepository.existsByProfilIdAndPaysId(profilId, paysId)) {
                        ProfilPaysEntity profilPays = new ProfilPaysEntity(profil, paysOpt.get());
                        profilPaysRepository.save(profilPays);
                        addedCount++;
                        System.out.println("✅ Pays associé: " + paysOpt.get().getCode() + " - " + paysOpt.get().getNom());
                    } else {
                        System.out.println("⚠️ Association déjà existante pour pays ID " + paysId + ", ignorée");
                    }
                } catch (Exception e) {
                    System.err.println("❌ Erreur lors de l'association du pays ID " + paysId + ": " + e.getMessage());
                    e.printStackTrace();
                    throw new RuntimeException("Erreur lors de l'association du pays ID " + paysId + ": " + e.getMessage(), e);
                }
            } else {
                System.err.println("⚠️ Pays non trouvé avec l'ID: " + paysId);
                throw new RuntimeException("Pays non trouvé avec l'ID: " + paysId);
            }
        }
        
        if (addedCount == 0 && !paysIds.isEmpty()) {
            throw new RuntimeException("Aucun pays n'a pu être associé au profil");
        }
        
        System.out.println("✅ " + addedCount + " pays associés au profil " + profil.getNom());
    }
    
    // Vérifier si un profil a accès à un pays (ou si c'est GNL)
    public boolean hasAccessToPays(Long profilId, String paysCode) {
        // Si le profil a accès à "GNL", il a accès à tout
        Optional<PaysEntity> gnlPays = paysRepository.findByCode("GNL");
        if (gnlPays.isPresent()) {
            boolean hasGnl = profilPaysRepository.existsByProfilIdAndPaysId(profilId, gnlPays.get().getId());
            if (hasGnl) {
                return true;
            }
        }
        
        // Sinon, vérifier si le profil a accès au pays spécifique
        Optional<PaysEntity> paysOpt = paysRepository.findByCode(paysCode);
        if (paysOpt.isEmpty()) {
            return false;
        }
        
        return profilPaysRepository.existsByProfilIdAndPaysId(profilId, paysOpt.get().getId());
    }
}


package com.reconciliation.service;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.tenant.TenantContext;
import org.springframework.stereotype.Service;

import java.text.Normalizer;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Référentiel des pays de l'entreprise courante (Configuration › Pays), en cache court.
 *
 * <p>Sert de dernier recours aux correspondances nom ↔ code écrites en dur dans les services
 * (rapports, comptes, frais, classements) : un pays ajouté dans la configuration y est reconnu
 * sans modification du code. Le cache est propre à chaque entreprise, vidé à chaque
 * modification du référentiel et rechargé au plus tard après {@link #TTL_MS}.</p>
 */
@Service
public class PaysReferentielService {

    static final long TTL_MS = 60_000L;

    private record Instantane(long chargeLe, Map<String, String> nomParCode, Map<String, String> codeParNom) {}

    private final PaysRepository paysRepository;
    private final Map<Long, Instantane> cache = new ConcurrentHashMap<>();

    public PaysReferentielService(PaysRepository paysRepository) {
        this.paysRepository = paysRepository;
    }

    /** Pays du référentiel de l'entreprise courante (lecture JPA, pays supprimés exclus). */
    public List<PaysEntity> lister() {
        return paysRepository.findAll();
    }

    /** Vide le cache (toutes entreprises) après une création, modification ou suppression. */
    public void invalider() {
        cache.clear();
    }

    /** Nom du pays pour un code du référentiel (insensible à la casse). */
    public Optional<String> nomPourCode(String code) {
        if (code == null || code.isBlank()) {
            return Optional.empty();
        }
        return Optional.ofNullable(instantane().nomParCode().get(code.trim().toUpperCase(Locale.ROOT)));
    }

    /** Code du pays pour un nom du référentiel (casse, accents et ponctuation ignorés). */
    public Optional<String> codePourNom(String nom) {
        String cle = cleNom(nom);
        if (cle.isEmpty()) {
            return Optional.empty();
        }
        return Optional.ofNullable(instantane().codeParNom().get(cle));
    }

    /** Clé de comparaison d'un nom : sans accents, majuscules, lettres et chiffres seulement. */
    static String cleNom(String nom) {
        if (nom == null) {
            return "";
        }
        return Normalizer.normalize(nom.trim(), Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "")
            .toUpperCase(Locale.ROOT)
            .replaceAll("[^A-Z0-9]", "");
    }

    private Instantane instantane() {
        Long tenant = TenantContext.get();
        if (tenant == null || TenantContext.NO_TENANT.equals(tenant)) {
            return new Instantane(0L, Collections.emptyMap(), Collections.emptyMap());
        }
        long maintenant = System.currentTimeMillis();
        Instantane actuel = cache.get(tenant);
        if (actuel != null && maintenant - actuel.chargeLe() < TTL_MS) {
            return actuel;
        }
        Map<String, String> nomParCode = new LinkedHashMap<>();
        Map<String, String> codeParNom = new LinkedHashMap<>();
        try {
            for (PaysEntity p : paysRepository.findAll()) {
                String code = p.getCode() == null ? "" : p.getCode().trim().toUpperCase(Locale.ROOT);
                String nom = p.getNom() == null ? "" : p.getNom().trim();
                if (code.isEmpty() || nom.isEmpty() || "GNL".equals(code)) {
                    continue;
                }
                nomParCode.putIfAbsent(code, nom);
                // Plusieurs codes pour un même nom (CI / CITCH) : le premier (le plus court) l'emporte.
                String cle = cleNom(nom);
                String existant = codeParNom.get(cle);
                if (existant == null || code.length() < existant.length()) {
                    codeParNom.put(cle, code);
                }
            }
        } catch (RuntimeException e) {
            // Référentiel illisible : les correspondances en dur restent seules en vigueur.
            return new Instantane(maintenant, Collections.emptyMap(), Collections.emptyMap());
        }
        Instantane charge = new Instantane(maintenant, Map.copyOf(nomParCode), Map.copyOf(codeParNom));
        cache.put(tenant, charge);
        return charge;
    }
}

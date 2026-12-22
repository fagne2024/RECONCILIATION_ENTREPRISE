package com.reconciliation.service;

import com.reconciliation.entity.CodeAgenceClientEntity;
import com.reconciliation.repository.CodeAgenceClientRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Configuration › Codes agences : nom du client de chaque code agence (ex. RN245 → XBET).
 *
 * <p>Les noms ne modifient aucune donnée : le rapport BO vs Partenaire les affiche à la place des
 * codes quand l'option « Noms des clients » est cochée ({@link #libelle}). Les codes sont comparés
 * sans casse ni espaces autour ; un code sans nom configuré reste affiché tel quel.</p>
 */
@Service
public class CodeAgenceClientService {

    static final int MAX_CODE = 100;
    static final int MAX_NOM = 150;
    static final int MAX_IMPORT = 5000;

    public record CodeAgenceView(Long id, String codeAgence, String nomClient) {}

    public record CodeAgenceRequest(String codeAgence, String nomClient) {}

    /** Bilan d'un import (collage de lignes « code ; nom ») : un code déjà présent est mis à jour. */
    public record ResultatImport(int crees, int modifies, int inchanges) {}

    private final CodeAgenceClientRepository repository;

    public CodeAgenceClientService(CodeAgenceClientRepository repository) {
        this.repository = repository;
    }

    @Transactional(readOnly = true)
    public List<CodeAgenceView> lister() {
        return repository.findAllByOrderByCodeAgenceAsc().stream().map(CodeAgenceClientService::vue).toList();
    }

    @Transactional
    public CodeAgenceView creer(CodeAgenceRequest req) {
        CodeAgenceRequest propre = valider(req);
        verifierUnicite(propre.codeAgence(), null);
        CodeAgenceClientEntity e = new CodeAgenceClientEntity();
        e.setCreatedAt(LocalDateTime.now());
        appliquer(e, propre);
        return vue(repository.save(e));
    }

    @Transactional
    public CodeAgenceView modifier(Long id, CodeAgenceRequest req) {
        CodeAgenceClientEntity e = repository.findById(id)
            .orElseThrow(() -> new NoSuchElementException("Code agence introuvable."));
        CodeAgenceRequest propre = valider(req);
        verifierUnicite(propre.codeAgence(), id);
        appliquer(e, propre);
        return vue(repository.save(e));
    }

    @Transactional
    public void supprimer(Long id) {
        CodeAgenceClientEntity e = repository.findById(id)
            .orElseThrow(() -> new NoSuchElementException("Code agence introuvable."));
        repository.delete(e);
    }

    /**
     * Import en masse : chaque ligne est créée, ou met à jour le nom du code déjà configuré. Une
     * ligne invalide arrête l'import (rien n'est enregistré) avec son numéro dans le message.
     */
    @Transactional
    public ResultatImport importer(List<CodeAgenceRequest> lignes) {
        if (lignes == null || lignes.isEmpty()) {
            throw new IllegalArgumentException("Aucune ligne à importer.");
        }
        if (lignes.size() > MAX_IMPORT) {
            throw new IllegalArgumentException("Trop de lignes (maximum " + MAX_IMPORT + ").");
        }
        // Dernière occurrence d'un code retenue si le collage le répète.
        Map<String, CodeAgenceRequest> parCode = new LinkedHashMap<>();
        for (int i = 0; i < lignes.size(); i++) {
            CodeAgenceRequest propre;
            try {
                propre = valider(lignes.get(i));
            } catch (IllegalArgumentException ex) {
                throw new IllegalArgumentException("Ligne " + (i + 1) + " : " + ex.getMessage());
            }
            parCode.put(cle(propre.codeAgence()), propre);
        }
        Map<String, CodeAgenceClientEntity> existants = new HashMap<>();
        for (CodeAgenceClientEntity e : repository.findAll()) {
            existants.put(cle(e.getCodeAgence()), e);
        }
        int crees = 0;
        int modifies = 0;
        int inchanges = 0;
        List<CodeAgenceClientEntity> aEnregistrer = new ArrayList<>();
        for (Map.Entry<String, CodeAgenceRequest> entree : parCode.entrySet()) {
            CodeAgenceClientEntity e = existants.get(entree.getKey());
            if (e == null) {
                e = new CodeAgenceClientEntity();
                e.setCreatedAt(LocalDateTime.now());
                appliquer(e, entree.getValue());
                crees++;
            } else if (e.getNomClient().equals(entree.getValue().nomClient())) {
                inchanges++;
                continue;
            } else {
                // Code déjà configuré : seul le nom change (le code garde sa saisie d'origine).
                appliquer(e, new CodeAgenceRequest(e.getCodeAgence(), entree.getValue().nomClient()));
                modifies++;
            }
            aEnregistrer.add(e);
        }
        repository.saveAll(aEnregistrer);
        return new ResultatImport(crees, modifies, inchanges);
    }

    /** Nom du client par code agence (clé = code en majuscules, sans espaces autour). */
    @Transactional(readOnly = true)
    public Map<String, String> nomsParCode() {
        Map<String, String> noms = new HashMap<>();
        for (CodeAgenceClientEntity e : repository.findAll()) {
            noms.put(cle(e.getCodeAgence()), e.getNomClient());
        }
        return noms;
    }

    /**
     * Libellé affiché d'un code agence : « XBET (RN245) » si un nom est configuré, sinon le code
     * tel quel (vide ou null inchangé).
     */
    public static String libelle(String code, Map<String, String> noms) {
        if (code == null || code.isBlank() || noms == null || noms.isEmpty()) {
            return code;
        }
        String nom = noms.get(cle(code));
        return nom == null || nom.isBlank() ? code : nom + " (" + code.trim() + ")";
    }

    static String cle(String code) {
        return code == null ? "" : code.trim().toUpperCase(Locale.ROOT);
    }

    private void verifierUnicite(String code, Long idModifie) {
        String cle = cle(code);
        boolean doublon = repository.findAll().stream()
            .anyMatch(e -> cle.equals(cle(e.getCodeAgence())) && !e.getId().equals(idModifie));
        if (doublon) {
            throw new IllegalArgumentException("Le code agence « " + code + " » est déjà configuré.");
        }
    }

    private static CodeAgenceRequest valider(CodeAgenceRequest req) {
        if (req == null) {
            throw new IllegalArgumentException("Ligne vide.");
        }
        String code = req.codeAgence() == null ? "" : req.codeAgence().replaceAll("\\s+", " ").trim();
        String nom = req.nomClient() == null ? "" : req.nomClient().replaceAll("[\\r\\n\\t]+", " ").trim();
        if (code.isEmpty()) {
            throw new IllegalArgumentException("Indiquez le code agence.");
        }
        if (code.length() > MAX_CODE) {
            throw new IllegalArgumentException("Code agence trop long (maximum " + MAX_CODE + " caractères).");
        }
        if (nom.isEmpty()) {
            throw new IllegalArgumentException("Indiquez le nom du client du code « " + code + " ».");
        }
        if (nom.length() > MAX_NOM) {
            throw new IllegalArgumentException("Nom du client trop long (maximum " + MAX_NOM + " caractères).");
        }
        return new CodeAgenceRequest(code, nom);
    }

    private static void appliquer(CodeAgenceClientEntity e, CodeAgenceRequest propre) {
        e.setCodeAgence(propre.codeAgence());
        e.setNomClient(propre.nomClient());
        e.setUpdatedAt(LocalDateTime.now());
    }

    private static CodeAgenceView vue(CodeAgenceClientEntity e) {
        return new CodeAgenceView(e.getId(), e.getCodeAgence(), e.getNomClient());
    }
}

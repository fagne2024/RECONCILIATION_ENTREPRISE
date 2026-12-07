package com.reconciliation.service;

import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.entity.PaysEntity;
import com.reconciliation.entity.ReleveBancaireEntity;
import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.entity.CompteEntity;
import com.reconciliation.repository.CompteRepository;
import com.reconciliation.repository.OperationBancaireRepository;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.util.RequestContextUtil;
import org.springframework.stereotype.Service;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Cloisonnement par pays de la partie Banque (suivi des opérations / compense, relevé bancaire) :
 * un utilisateur limité à un ou plusieurs pays ne voit et ne modifie que les lignes de ces pays.
 *
 * <p>Le pays d'une ligne (code ou nom) est ramené au code du référentiel. Une ligne de suivi sans
 * pays prend, dans l'ordre : le pays du compte (code agence puis compte bancaire, référentiel des
 * comptes, comme à l'import), le code pays du fichier source (« SharePoint · 202611_SN_SUIVI_OPS.xlsx »),
 * celui de son agence d'après les opérations bancaires (comme le pop-up Check), puis celui du nom de banque (« ORABANK TOGO », « ECOBANK ML »). Une ligne de relevé sans
 * pays prend le code en fin du nom de banque. Utilisateur cloisonné : une ligne dont le pays reste inconnu est
 * masquée (fail-closed). Pays de l'utilisateur : {@link PaysFilterService} (null = tous les pays).</p>
 */
@Service
public class BanquePaysScopeService {

    private final PaysFilterService paysFilterService;
    private final PaysRepository paysRepository;
    private final OperationBancaireRepository operationRepository;
    private final CompteRepository compteRepository;

    public BanquePaysScopeService(PaysFilterService paysFilterService, PaysRepository paysRepository,
                                  OperationBancaireRepository operationRepository, CompteRepository compteRepository) {
        this.paysFilterService = paysFilterService;
        this.paysRepository = paysRepository;
        this.operationRepository = operationRepository;
        this.compteRepository = compteRepository;
    }

    /**
     * Périmètre de l'utilisateur de la requête. {@code allowed} null = tous les pays ; vide = aucun.
     * Sans utilisateur identifié : aucun pays (fail-closed).
     */
    public Scope currentScope() {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<String> pays = username == null || username.isBlank()
                ? List.of()
                : paysFilterService.getAllowedPaysCodes(username);
        Map<String, String> codeParNom = codesParNomPays();
        return new Scope(allowedCodes(pays, codeParNom), codeParNom);
    }

    /** Lignes de suivi visibles par l'utilisateur de la requête. */
    public List<SuiviCompenseOpEntity> visibleSuivi(List<SuiviCompenseOpEntity> rows) {
        Scope scope = currentScope();
        if (scope.all()) return rows;
        if (scope.none()) return List.of();
        Deduction d = deduction(rows, scope.codeParNom());
        List<SuiviCompenseOpEntity> out = new ArrayList<>();
        for (SuiviCompenseOpEntity s : rows) {
            if (scope.visible(paysSuivi(s, d))) out.add(s);
        }
        return out;
    }

    /** Ligne de suivi visible par l'utilisateur de la requête. */
    public boolean isSuiviVisible(SuiviCompenseOpEntity s) {
        Scope scope = currentScope();
        if (scope.all()) return true;
        if (scope.none()) return false;
        return scope.visible(paysSuivi(s, deduction(List.of(s), scope.codeParNom())));
    }

    /** Ligne de relevé visible par l'utilisateur de la requête. */
    public boolean isReleveVisible(ReleveBancaireEntity r) {
        Scope scope = currentScope();
        return scope.visible(paysReleve(r.getPays(), r.getBanque(), scope.codeParNom()));
    }

    // ------------------------------------------------------------------ Règles

    /** Référentiels servant à déduire le pays d'une ligne de suivi qui n'en a pas. */
    record Deduction(Map<String, String> codeParNom, Map<String, String> paysParCompte, Map<String, String> paysParAgence) {}

    private Deduction deduction(List<SuiviCompenseOpEntity> rows, Map<String, String> codeParNom) {
        java.util.Set<String> numeros = new HashSet<>();
        for (SuiviCompenseOpEntity s : rows) {
            if (s.getPays() != null && !s.getPays().isBlank()) continue;
            if (s.getCodeAgence() != null && !s.getCodeAgence().isBlank()) numeros.add(s.getCodeAgence().trim());
            if (s.getCompteBancaire() != null && !s.getCompteBancaire().isBlank()) numeros.add(s.getCompteBancaire().trim());
        }
        Map<String, String> paysParCompte = new HashMap<>();
        List<String> list = new ArrayList<>(numeros);
        for (int i = 0; i < list.size(); i += 1000) {
            for (CompteEntity c : compteRepository.findByNumeroCompteIn(list.subList(i, Math.min(i + 1000, list.size())))) {
                String p = codePays(c.getPays(), codeParNom);
                if (p != null && c.getNumeroCompte() != null) paysParCompte.putIfAbsent(normalize(c.getNumeroCompte()), p);
            }
        }
        return new Deduction(codeParNom, paysParCompte, paysParAgence(codeParNom));
    }

    /** Code pays d'une ligne de suivi (voir l'ordre de déduction en tête de classe) ; null si inconnu. */
    static String paysSuivi(SuiviCompenseOpEntity s, Deduction d) {
        String pays = codePays(s.getPays(), d.codeParNom());
        if (pays != null) return pays;
        for (String numero : new String[]{s.getCodeAgence(), s.getCompteBancaire()}) {
            if (numero == null || numero.isBlank()) continue;
            pays = d.paysParCompte().get(normalize(numero));
            if (pays != null) return pays;
        }
        pays = paysDuFichier(s.getSourceFilename(), d.codeParNom());
        if (pays != null) return pays;
        String agence = SuiviCompenseOpImportService.agenceOuService(s);
        pays = agence == null ? null : d.paysParAgence().get(normalize(agence));
        return pays != null ? pays : paysDeLaBanque(s.getBanque(), d.codeParNom());
    }

    /** Code pays isolé dans le nom du fichier source (« 202611_SN_SUIVI_OPS.xlsx » → SN) ; null sinon. */
    static String paysDuFichier(String sourceFilename, Map<String, String> codeParNom) {
        if (sourceFilename == null || sourceFilename.isBlank()) return null;
        Set<String> codes = new HashSet<>(codeParNom.values());
        String base = normalize(sourceFilename).replaceAll("\\.(XLSX|XLSM|XLS|CSV)\\b", " ");
        for (String token : base.split("[^A-Z0-9]+")) {
            if (token.length() == 2 && codes.contains(token)) return token;
        }
        return null;
    }

    /**
     * Pays porté par un nom de banque : nom d'un pays du référentiel (« ORABANK TOGO », « SGB COTE D'IVOIRE »)
     * ou code pays en dernier mot (« ECOBANK ML »). Null sinon (ex. « ECOBANK OPS »).
     */
    static String paysDeLaBanque(String banque, Map<String, String> codeParNom) {
        if (banque == null || banque.isBlank()) return null;
        String b = " " + normalize(banque).replaceAll("[^A-Z0-9]+", " ").trim() + " ";
        Set<String> codes = new HashSet<>(codeParNom.values());
        for (Map.Entry<String, String> e : codeParNom.entrySet()) {
            String nom = e.getKey().replaceAll("[^A-Z0-9]+", " ").trim();
            if (nom.length() > 3 && b.contains(" " + nom + " ")) return e.getValue();
        }
        String[] mots = b.trim().split(" ");
        String dernier = mots[mots.length - 1];
        return dernier.length() == 2 && codes.contains(dernier) ? dernier : null;
    }

    /** Code pays d'une ligne de relevé : sa colonne pays, sinon les 2 derniers caractères du nom de banque. */
    public static String paysReleve(String pays, String banque, Map<String, String> codeParNom) {
        String p = codePays(pays, codeParNom);
        // Code connu ou court : retenu ; nom inconnu du référentiel : le suffixe de la banque le précise.
        if (p != null && (p.length() <= 3 || codeParNom.containsValue(p))) return p;
        String b = banque == null ? "" : banque.trim();
        return b.length() < 2 ? p : codePays(b.substring(b.length() - 2), codeParNom);
    }

    /** Pays par agence d'après les opérations bancaires (déduit le pays des lignes de suivi qui n'en ont pas). */
    private Map<String, String> paysParAgence(Map<String, String> codeParNom) {
        Map<String, String> m = new HashMap<>();
        for (OperationBancaireEntity op : operationRepository.findAll()) {
            if (op.getAgence() == null || op.getAgence().isBlank()) continue;
            String p = codePays(op.getPays(), codeParNom);
            if (p == null) p = codePays(op.getCodePays(), codeParNom);
            if (p != null) m.putIfAbsent(normalize(op.getAgence()), p);
        }
        return m;
    }

    /** Nom de pays normalisé (et code) → code, d'après le référentiel des pays. */
    private Map<String, String> codesParNomPays() {
        Map<String, String> m = new HashMap<>();
        for (PaysEntity p : paysRepository.findAll()) {
            if (p.getCode() == null || p.getCode().isBlank()) continue;
            String code = p.getCode().trim().toUpperCase(Locale.ROOT);
            m.put(normalize(code), code);
            if (p.getNom() != null && !p.getNom().isBlank()) m.putIfAbsent(normalize(p.getNom()), code);
        }
        return m;
    }

    /** Code d'une valeur (code ou nom) ; valeur normalisée si absente du référentiel ; null si vide. */
    static String codePays(String valeur, Map<String, String> codeParNom) {
        if (valeur == null || valeur.isBlank()) return null;
        String n = normalize(valeur);
        // CITCH = CI (Côte d'Ivoire)
        return com.reconciliation.util.PaysAlias.canonique(codeParNom.getOrDefault(n, n));
    }

    static Set<String> allowedCodes(Collection<String> allowedPays, Map<String, String> codeParNom) {
        if (allowedPays == null) return null;
        Set<String> s = new HashSet<>();
        for (String p : allowedPays) {
            String c = codePays(p, codeParNom);
            if (c != null) s.add(c);
        }
        return s;
    }

    static String normalize(String s) {
        return Normalizer.normalize(s.trim(), Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .toUpperCase(Locale.ROOT).replaceAll("\\s+", " ");
    }

    /** Pays visibles ({@code allowed} null = tous) et référentiel nom → code. */
    public record Scope(Set<String> allowed, Map<String, String> codeParNom) {
        public boolean all() { return allowed == null; }
        public boolean none() { return allowed != null && allowed.isEmpty(); }
        /** Tous les pays : tout est visible ; sinon le pays doit être connu et autorisé. */
        public boolean visible(String codePays) {
            return allowed == null || (codePays != null && allowed.contains(codePays));
        }
    }
}

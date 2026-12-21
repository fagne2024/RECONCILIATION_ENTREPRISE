package com.reconciliation.service.bigquery;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.reconciliation.controller.AutoProcessingController;
import com.reconciliation.controller.FileWatcherController;
import com.reconciliation.controller.ModelColumnEquivalenceController;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

/**
 * Traitement d'un fichier par un modèle côté serveur, avec <b>le même code que l'écran
 * Traitement</b> : le script Node {@code traitement-serveur/traitement-modele.js} (assemblé depuis
 * {@code frontend/src/serveur/traitement-modele.cli.ts}, voir {@code npm run build:traitement-serveur}).
 *
 * <p>La configuration transmise au script est celle que l'écran reçoit de l'API, obtenue par les
 * mêmes méthodes : modèles ({@code GET /api/auto-processing/models}), règles de colonnes
 * ({@code GET /api/auto-processing/models/{id}/column-rules}), équivalences
 * ({@code GET /api/configuration/normalisation}) et colonnes du fichier modèle
 * ({@code POST /api/file-watcher/analyze-file}). Doit être appelé dans le contexte de l'entreprise
 * ({@code TenantContext}).</p>
 */
@Service
@Slf4j
public class TraitementModeleServeur {

    static final String SCRIPT_RESSOURCE = "/traitement-serveur/traitement-modele.js";
    private static final List<String> NODE_WINDOWS = List.of(
            "C:\\Program Files\\nodejs\\node.exe", "C:\\Program Files (x86)\\nodejs\\node.exe");

    /** Modèle disponible pour une requête (liste de Configuration › BigQuery). */
    public record ModeleDisponible(String id, String nom, String fileType, String filePattern) {}

    /** Résultat du script : fichier final écrit si {@code ok}. */
    public record Resultat(boolean ok, long lignesLues, long lignesFinales, long doublonsRetires,
                           List<String> colonnes, List<String> messages, String erreur) {}

    private final ObjectProvider<AutoProcessingController> modeles;
    private final ObjectProvider<ModelColumnEquivalenceController> equivalences;
    private final ObjectProvider<FileWatcherController> fichiersModeles;
    private final ObjectMapper objectMapper;
    private final TransactionTemplate lecture;
    private final String nodeConfigure;
    private final long delaiMinutes;
    private final Path dossierTravail;

    private volatile Path script;

    public TraitementModeleServeur(ObjectProvider<AutoProcessingController> modeles,
                                   ObjectProvider<ModelColumnEquivalenceController> equivalences,
                                   ObjectProvider<FileWatcherController> fichiersModeles,
                                   ObjectMapper objectMapper,
                                   PlatformTransactionManager transactionManager,
                                   @Value("${traitement-serveur.node:}") String nodeConfigure,
                                   @Value("${traitement-serveur.delai-minutes:30}") long delaiMinutes,
                                   @Value("${traitement-serveur.dossier:${java.io.tmpdir}/reconciliation-traitement-serveur}") String dossierTravail) {
        this.modeles = modeles;
        this.equivalences = equivalences;
        this.fichiersModeles = fichiersModeles;
        this.objectMapper = objectMapper;
        this.lecture = new TransactionTemplate(transactionManager);
        this.lecture.setReadOnly(true);
        this.nodeConfigure = nodeConfigure == null ? "" : nodeConfigure.trim();
        this.delaiMinutes = delaiMinutes;
        this.dossierTravail = Paths.get(dossierTravail).toAbsolutePath().normalize();
    }

    // ================================================================ Modèles

    /** Modèles de l'entreprise (mêmes données que l'API), BO d'abord. */
    public List<ModeleDisponible> modelesDisponibles() {
        List<ModeleDisponible> out = new ArrayList<>();
        for (JsonNode m : lireModeles()) {
            out.add(new ModeleDisponible(idModele(m), texte(m, "name"), texte(m, "fileType"), texte(m, "filePattern")));
        }
        out.sort((a, b) -> {
            int ta = "PARTNER".equalsIgnoreCase(a.fileType()) ? 1 : 0;
            int tb = "PARTNER".equalsIgnoreCase(b.fileType()) ? 1 : 0;
            return ta != tb ? Integer.compare(ta, tb) : String.valueOf(a.nom()).compareToIgnoreCase(String.valueOf(b.nom()));
        });
        return out;
    }

    public Optional<ModeleDisponible> modele(String id) {
        if (id == null || id.isBlank()) return Optional.empty();
        return modelesDisponibles().stream().filter(m -> id.equals(m.id())).findFirst();
    }

    /** Identifiant du modèle côté écran : modelId (identifiant métier), sinon l'identifiant base. */
    static String idModele(JsonNode m) {
        String modelId = texte(m, "modelId");
        if (modelId != null && !modelId.isBlank()) return modelId;
        JsonNode id = m.get("id");
        return id == null || id.isNull() ? null : id.asText();
    }

    private static String texte(JsonNode n, String champ) {
        JsonNode v = n.get(champ);
        return v == null || v.isNull() ? null : v.asText();
    }

    private List<JsonNode> lireModeles() {
        JsonNode corps = lecture.execute(s -> objectMapper.valueToTree(
                Objects.requireNonNull(modeles.getObject().getAllModels().getBody())));
        List<JsonNode> out = new ArrayList<>();
        JsonNode liste = corps == null ? null : corps.get("models");
        if (liste != null && liste.isArray()) liste.forEach(out::add);
        return out;
    }

    // ================================================================ Traitement

    /**
     * Applique le modèle {@code modelId} au CSV {@code entree} et écrit le fichier final dans
     * {@code sortie} (CSV « ; »). {@code env} / {@code pays} : colonnes ENV / PAYS écrites sur
     * toutes les lignes (facultatives, comme à l'écran).
     */
    public Resultat traiter(String modelId, Path entree, Path sortie, String env, String pays) throws IOException {
        Path node = node();
        Path js = script();
        Files.createDirectories(dossierTravail);
        Path travail = Files.createTempDirectory(dossierTravail, "traitement-");
        try {
            Map<String, Object> donnees = lecture.execute(s -> donnees(modelId));
            Map<String, Object> e = new LinkedHashMap<>(Objects.requireNonNull(donnees));
            Path rapport = travail.resolve("rapport.json");
            e.put("csvEntree", entree.toAbsolutePath().toString());
            e.put("csvSortie", sortie.toAbsolutePath().toString());
            e.put("rapport", rapport.toString());
            e.put("modelId", modelId);
            e.put("env", env);
            e.put("pays", pays);
            Path fichierEntree = travail.resolve("entree.json");
            objectMapper.writeValue(fichierEntree.toFile(), e);

            Path journal = travail.resolve("node.log");
            Process p = new ProcessBuilder(node.toString(), "--max-old-space-size=4096", js.toString(), fichierEntree.toString())
                    .redirectErrorStream(true)
                    .redirectOutput(journal.toFile())
                    .start();
            if (!p.waitFor(delaiMinutes, TimeUnit.MINUTES)) {
                p.destroyForcibly();
                throw new IOException("Traitement par le modèle interrompu après " + delaiMinutes + " minutes.");
            }
            if (!Files.isRegularFile(rapport)) {
                throw new IOException("Le traitement par le modèle n'a pas abouti (code " + p.exitValue() + ") : "
                        + finJournal(journal));
            }
            JsonNode r = objectMapper.readTree(rapport.toFile());
            List<String> colonnes = new ArrayList<>();
            r.path("colonnes").forEach(c -> colonnes.add(c.asText()));
            List<String> messages = new ArrayList<>();
            r.path("messages").forEach(c -> messages.add(c.asText()));
            return new Resultat(r.path("ok").asBoolean(false), r.path("lignesLues").asLong(),
                    r.path("lignesFinales").asLong(), r.path("doublonsRetires").asLong(), colonnes, messages,
                    r.hasNonNull("erreur") ? r.get("erreur").asText() : null);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IOException("Traitement par le modèle interrompu.", ex);
        } finally {
            supprimer(travail);
        }
    }

    /** Configuration du modèle, sous la forme des réponses de l'API au navigateur. */
    private Map<String, Object> donnees(String modelId) {
        Map<String, Object> modelesApi = Objects.requireNonNull(modeles.getObject().getAllModels().getBody());
        Map<String, Object> regles = Objects.requireNonNull(modeles.getObject().getColumnRulesByModelId(modelId).getBody());
        Object equiv = equivalences.getObject().list(null).getBody();

        Map<String, Object> out = new LinkedHashMap<>();
        // Sérialisés ici, dans la transaction de lecture (associations paresseuses).
        out.put("models", objectMapper.valueToTree(modelesApi.getOrDefault("models", List.of())));
        out.put("columnRules", objectMapper.valueToTree(regles.getOrDefault("rules", List.of())));
        out.put("equivalences", objectMapper.valueToTree(equiv == null ? List.of() : equiv));

        String templateFile = null;
        JsonNode liste = objectMapper.valueToTree(modelesApi.getOrDefault("models", List.of()));
        for (JsonNode m : liste) {
            if (modelId.equals(idModele(m))) {
                templateFile = texte(m, "templateFile");
                break;
            }
        }
        out.put("colonnesFichierModele", colonnesFichierModele(templateFile));
        return out;
    }

    /** Colonnes du vrai fichier modèle (dossier surveillé), comme l'écran (vide si absent). */
    private List<String> colonnesFichierModele(String templateFile) {
        if (templateFile == null || templateFile.isBlank()) return List.of();
        try {
            ResponseEntity<Map<String, Object>> r = fichiersModeles.getObject().analyzeFile(Map.of("filePath", templateFile.trim()));
            Object cols = r.getBody() == null ? null : r.getBody().get("columns");
            List<String> out = new ArrayList<>();
            if (r.getStatusCode().is2xxSuccessful() && cols instanceof List<?> l) {
                for (Object c : l) {
                    String s = c == null ? "" : String.valueOf(c).trim();
                    if (!s.isEmpty()) out.add(s);
                }
            }
            return out;
        } catch (RuntimeException ex) {
            log.warn("Colonnes du fichier modèle {} illisibles : {}", templateFile, ex.getMessage());
            return List.of();
        }
    }

    // ================================================================ Node et script

    /** Exécutable Node : propriété {@code traitement-serveur.node}, sinon PATH, sinon dossier standard. */
    Path node() throws IOException {
        if (!nodeConfigure.isEmpty()) {
            Path p = Paths.get(nodeConfigure);
            if (Files.isRegularFile(p)) return p;
            throw new IOException("Node introuvable : " + nodeConfigure + " (propriété traitement-serveur.node).");
        }
        String path = System.getenv("PATH");
        if (path != null) {
            for (String dir : path.split(java.io.File.pathSeparator)) {
                for (String nom : List.of("node.exe", "node")) {
                    try {
                        Path p = Paths.get(dir.trim().replace("\"", ""), nom);
                        if (Files.isRegularFile(p)) return p;
                    } catch (RuntimeException ignored) { }
                }
            }
        }
        for (String s : NODE_WINDOWS) {
            Path p = Paths.get(s);
            if (Files.isRegularFile(p)) return p;
        }
        throw new IOException("Node.js introuvable sur le serveur : installez-le ou renseignez traitement-serveur.node.");
    }

    /** Script extrait du jar dans le dossier de travail (nom = empreinte du contenu). */
    Path script() throws IOException {
        Path s = script;
        if (s != null && Files.isRegularFile(s)) return s;
        synchronized (this) {
            if (script != null && Files.isRegularFile(script)) return script;
            byte[] contenu;
            try (InputStream in = TraitementModeleServeur.class.getResourceAsStream(SCRIPT_RESSOURCE)) {
                if (in == null) throw new IOException("Script de traitement absent du serveur (" + SCRIPT_RESSOURCE + ").");
                contenu = in.readAllBytes();
            }
            Files.createDirectories(dossierTravail);
            Path cible = dossierTravail.resolve("traitement-modele-" + empreinte(contenu) + ".js");
            if (!Files.isRegularFile(cible)) {
                Path tmp = Files.createTempFile(dossierTravail, "script-", ".js");
                Files.write(tmp, contenu);
                Files.move(tmp, cible, StandardCopyOption.REPLACE_EXISTING);
            }
            script = cible;
            return cible;
        }
    }

    private static String empreinte(byte[] contenu) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(contenu)).substring(0, 16);
        } catch (NoSuchAlgorithmException e) {
            return Integer.toHexString(java.util.Arrays.hashCode(contenu));
        }
    }

    private static String finJournal(Path journal) {
        try {
            String t = Files.readString(journal, StandardCharsets.UTF_8).trim();
            return t.length() > 1500 ? "…" + t.substring(t.length() - 1500) : (t.isEmpty() ? "aucun message" : t);
        } catch (IOException e) {
            return "journal illisible";
        }
    }

    private static void supprimer(Path dossier) {
        try (var fichiers = Files.walk(dossier)) {
            fichiers.sorted(java.util.Comparator.reverseOrder()).forEach(f -> {
                try {
                    Files.deleteIfExists(f);
                } catch (IOException ignored) { }
            });
        } catch (IOException ignored) { }
    }
}

package com.reconciliation.service.sharepoint;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.ProxySelector;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Accès à SharePoint Online par Microsoft Graph, avec un compte applicatif Entra ID
 * (flux « client credentials »). L'application doit disposer de la permission
 * d'application {@code Sites.Read.All} (ou {@code Sites.Selected} sur le site) avec
 * consentement administrateur.
 *
 * <p>Seuls {@code login.microsoftonline.com} et {@code graph.microsoft.com} sont appelés ;
 * le téléchargement suit l'URL pré-authentifiée renvoyée par Graph.</p>
 */
@Component
public class GraphClient {

    private static final String LOGIN = "https://login.microsoftonline.com/";
    private static final String GRAPH = "https://graph.microsoft.com/v1.0";
    private static final int MAX_PAGES = 20;

    private final ObjectMapper mapper = new ObjectMapper();
    private final HttpClient http;
    private final long maxDownloadBytes;
    private final Map<String, CachedToken> tokens = new ConcurrentHashMap<>();

    /** Paramètres de connexion (secret en clair, jamais journalisé). */
    public record Credentials(String tenantId, String clientId, String clientSecret) {}

    private record CachedToken(String value, Instant expiresAt) {}

    /** Erreur fonctionnelle renvoyée par Microsoft (message lisible pour l'utilisateur). */
    public static class GraphException extends RuntimeException {
        public GraphException(String message) {
            super(message);
        }
    }

    public GraphClient(@Value("${sharepoint.max-download-mb:150}") long maxDownloadMb) {
        this.maxDownloadBytes = maxDownloadMb * 1024L * 1024L;
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(20))
                .followRedirects(HttpClient.Redirect.NORMAL)
                .proxy(ProxySelector.getDefault())
                .build();
    }

    /** Vérifie les identifiants en demandant un jeton. */
    public void checkCredentials(Credentials c) {
        token(c, true);
    }

    /** Liste les classeurs Excel du site dont le nom contient le motif (toutes les bibliothèques). */
    public List<SharepointLink.FileItem> searchFiles(Credentials c, SharepointLink.Site site, String pattern) {
        String siteRef = site.sitePath().isEmpty()
                ? "/sites/" + site.host()
                : "/sites/" + site.host() + ":" + encodePath(site.sitePath());
        JsonNode siteNode = getJson(c, GRAPH + siteRef + "?$select=id,displayName");
        String siteId = siteNode.path("id").asText(null);
        if (siteId == null) throw new GraphException("Site SharePoint introuvable : " + site.host() + site.sitePath());

        String q = pattern == null || pattern.isBlank() ? ".xlsx" : pattern.trim();
        String query = URLEncoder.encode(q.replace("'", "''"), StandardCharsets.UTF_8).replace("+", "%20");
        List<SharepointLink.FileItem> out = new ArrayList<>();
        for (JsonNode drive : getAll(c, GRAPH + "/sites/" + siteId + "/drives?$select=id,name")) {
            String driveId = drive.path("id").asText();
            String url = GRAPH + "/drives/" + driveId + "/root/search(q='" + query + "')"
                    + "?$select=id,name,lastModifiedDateTime,file,webUrl&$top=200";
            for (JsonNode item : getAll(c, url)) {
                if (!item.has("file")) continue;
                String modified = item.path("lastModifiedDateTime").asText(null);
                out.add(new SharepointLink.FileItem(driveId, item.path("id").asText(), item.path("name").asText(),
                        modified == null ? null : OffsetDateTime.parse(modified), item.path("webUrl").asText(null)));
            }
        }
        return out;
    }

    /** Élément d'un dossier (sous-dossier ou fichier). */
    public record DriveChild(String driveId, String itemId, String name, boolean folder,
                             OffsetDateTime lastModified, String webUrl) {
        public SharepointLink.FileItem asFile() {
            return new SharepointLink.FileItem(driveId, itemId, name, lastModified, webUrl);
        }
    }

    /**
     * Dossier racine de l'onglet OP GU1.
     * <ul>
     *   <li>Lien de partage court ({@code /:f:/...}) : dossier partagé (API {@code /shares}).</li>
     *   <li>Lien d'un dossier d'une bibliothèque (chemin ou paramètre {@code id=}) : ce dossier.</li>
     *   <li>Sinon (page du site comme pour Suivi OP, accueil du site…) : le lien identifie seulement le
     *       site, où l'on cherche le dossier nommé {@code folderName} (racine des bibliothèques, puis
     *       recherche).</li>
     * </ul>
     */
    public DriveChild resolveFolder(Credentials c, String url, String folderName) {
        SharepointLink.Site site = SharepointLink.parseSite(url);
        String folderPath = SharepointLink.folderPath(url);
        if (folderPath == null) {
            // Lien de partage : /shares/u!{base64url}/driveItem
            String shareId = "u!" + java.util.Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(url.trim().getBytes(StandardCharsets.UTF_8));
            JsonNode item = getJson(c, GRAPH + "/shares/" + shareId
                    + "/driveItem?$select=id,name,folder,file,lastModifiedDateTime,webUrl,parentReference");
            String driveId = item.path("parentReference").path("driveId").asText(null);
            if (driveId == null) throw new GraphException("Dossier introuvable pour le lien : " + url);
            return toChild(driveId, item);
        }
        // Le dossier du paramètre id= fixe le site (ex. https://x-my.sharepoint.com/my?id=/personal/...)
        String fromPath = SharepointLink.sitePathOf(folderPath);
        if (fromPath != null && !fromPath.equalsIgnoreCase(site.sitePath())) {
            site = new SharepointLink.Site(site.host(), fromPath);
        }
        String siteRef = site.sitePath().isEmpty()
                ? "/sites/" + site.host()
                : "/sites/" + site.host() + ":" + encodePath(site.sitePath());
        JsonNode siteNode = getJson(c, GRAPH + siteRef + "?$select=id");
        String siteId = siteNode.path("id").asText(null);
        if (siteId == null) throw new GraphException("Site SharePoint introuvable : " + site.host() + site.sitePath());

        List<JsonNode> drives = new ArrayList<>();
        List<String> libraries = new ArrayList<>();
        for (JsonNode drive : getAll(c, GRAPH + "/sites/" + siteId + "/drives?$select=id,name,webUrl")) {
            String drivePath = SharepointLink.comparablePath(SharepointLink.pathOf(drive.path("webUrl").asText("")));
            if (drivePath.isEmpty() || SharepointLink.isSitePage(drivePath)) continue;
            drives.add(drive);
            libraries.add(drive.path("name").asText(""));
        }

        // 1. Lien d'un dossier d'une bibliothèque
        if (!SharepointLink.isSitePage(folderPath)) {
            String wanted = SharepointLink.comparablePath(folderPath);
            for (JsonNode drive : drives) {
                String rawDrivePath = SharepointLink.pathOf(drive.path("webUrl").asText(""));
                String drivePath = SharepointLink.comparablePath(rawDrivePath);
                if (!(wanted.equals(drivePath) || wanted.startsWith(drivePath + "/"))) continue;
                String driveId = drive.path("id").asText();
                String relative = folderPath.substring(Math.min(folderPath.length(), rawDrivePath.length()))
                        .replaceAll("^/+|/+$", "");
                if (relative.isEmpty()) break; // racine de bibliothèque : chercher le dossier nommé dedans
                return toChild(driveId, getJson(c, GRAPH + "/drives/" + driveId + "/root:" + encodePath(relative)
                        + ":?$select=id,name,folder,file,lastModifiedDateTime,webUrl"));
            }
        }

        // 2. Dossier nommé dans le site
        String target = SharepointLink.normalize(folderName);
        if (target.isEmpty()) {
            throw new GraphException("Le lien ne désigne pas un dossier : renseignez le nom du dossier à chercher dans le site.");
        }
        for (JsonNode drive : drives) {
            String driveId = drive.path("id").asText();
            for (JsonNode item : getAll(c, GRAPH + "/drives/" + driveId
                    + "/root/children?$select=id,name,folder,lastModifiedDateTime,webUrl&$top=200")) {
                if (item.has("folder") && SharepointLink.normalize(item.path("name").asText()).equals(target)) {
                    return toChild(driveId, item);
                }
            }
        }
        String query = URLEncoder.encode(folderName.trim().replace("'", "''"), StandardCharsets.UTF_8).replace("+", "%20");
        for (JsonNode drive : drives) {
            String driveId = drive.path("id").asText();
            DriveChild best = null;
            int bestDepth = Integer.MAX_VALUE;
            for (JsonNode item : getAll(c, GRAPH + "/drives/" + driveId + "/root/search(q='" + query + "')"
                    + "?$select=id,name,folder,lastModifiedDateTime,webUrl&$top=200")) {
                if (!item.has("folder") || !SharepointLink.normalize(item.path("name").asText()).equals(target)) continue;
                int depth = item.path("webUrl").asText("").split("/").length;
                if (depth < bestDepth) {
                    best = toChild(driveId, item);
                    bestDepth = depth;
                }
            }
            if (best != null) return best;
        }
        throw new GraphException("Dossier « " + folderName.trim() + " » introuvable dans les bibliothèques du site "
                + site.host() + site.sitePath() + " (" + String.join(", ", libraries) + ").");
    }

    /** Contenu direct d'un dossier (sous-dossiers et fichiers). */
    public List<DriveChild> listChildren(Credentials c, String driveId, String itemId) {
        List<DriveChild> out = new ArrayList<>();
        String url = GRAPH + "/drives/" + driveId + "/items/" + itemId
                + "/children?$select=id,name,folder,file,lastModifiedDateTime,webUrl&$top=200";
        for (JsonNode item : getAll(c, url)) {
            out.add(toChild(driveId, item));
        }
        return out;
    }

    private static DriveChild toChild(String driveId, JsonNode item) {
        String modified = item.path("lastModifiedDateTime").asText(null);
        return new DriveChild(driveId, item.path("id").asText(), item.path("name").asText(),
                item.has("folder"), modified == null ? null : OffsetDateTime.parse(modified),
                item.path("webUrl").asText(null));
    }

    /**
     * Télécharge le contenu d'un fichier dans un fichier temporaire, sans le garder en mémoire.
     * L'appelant supprime le fichier rendu ({@link #deleteQuietly}).
     */
    public Path downloadToTemp(Credentials c, SharepointLink.FileItem file) {
        JsonNode item = getJson(c, GRAPH + "/drives/" + file.driveId() + "/items/" + file.itemId());
        long size = item.path("size").asLong(0);
        if (size > maxDownloadBytes) {
            throw new GraphException("Fichier trop volumineux (" + (size / 1024 / 1024) + " Mo) : " + file.name());
        }
        String downloadUrl = item.path("@microsoft.graph.downloadUrl").asText(null);
        HttpRequest request = downloadUrl != null
                // URL pré-authentifiée et de courte durée : pas d'en-tête Authorization
                ? HttpRequest.newBuilder(URI.create(downloadUrl)).timeout(Duration.ofMinutes(5)).GET().build()
                : authorized(c, GRAPH + "/drives/" + file.driveId() + "/items/" + file.itemId() + "/content")
                        .timeout(Duration.ofMinutes(5)).GET().build();
        Path tmp;
        try {
            tmp = Files.createTempFile("sharepoint-", suffix(file.name()));
        } catch (IOException e) {
            throw new GraphException("Fichier temporaire impossible à créer pour " + file.name() + ".");
        }
        boolean ok = false;
        try {
            HttpResponse<Path> resp = send(request, HttpResponse.BodyHandlers.ofFile(tmp));
            if (resp.statusCode() / 100 != 2) {
                throw new GraphException("Téléchargement impossible de " + file.name() + " (HTTP " + resp.statusCode() + ")");
            }
            if (Files.size(tmp) > maxDownloadBytes) {
                throw new GraphException("Fichier trop volumineux : " + file.name());
            }
            ok = true;
            return tmp;
        } catch (IOException e) {
            throw new GraphException("Lecture du fichier téléchargé impossible : " + file.name());
        } finally {
            if (!ok) deleteQuietly(tmp);
        }
    }

    /** Supprime un fichier temporaire, sans erreur s'il n'existe plus. */
    public static void deleteQuietly(Path p) {
        if (p == null) return;
        try {
            Files.deleteIfExists(p);
        } catch (IOException ignored) { }
    }

    private static String suffix(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        String ext = dot < 0 ? "" : name.substring(dot).toLowerCase(java.util.Locale.ROOT);
        return ext.matches("\\.[a-z0-9]{1,5}") ? ext : ".tmp";
    }

    // ------------------------------------------------------------------ Écriture (Sites.ReadWrite.All)

    /**
     * Sous-dossier {@code name} de {@code parent} : le sous-dossier existant dont le nom est identique
     * (casse, accents et ponctuation ignorés) ou {@code matcher} le reconnaît, sinon il est créé.
     */
    public DriveChild ensureFolder(Credentials c, DriveChild parent, String name,
                                   java.util.function.Predicate<String> matcher) {
        String wanted = SharepointLink.normalize(name);
        for (DriveChild child : listChildren(c, parent.driveId(), parent.itemId())) {
            if (!child.folder()) continue;
            if (SharepointLink.normalize(child.name()).equals(wanted) || (matcher != null && matcher.test(child.name()))) {
                return child;
            }
        }
        String body;
        try {
            body = mapper.writeValueAsString(Map.of("name", name, "folder", Map.of(),
                    "@microsoft.graph.conflictBehavior", "fail"));
        } catch (IOException e) {
            throw new GraphException("Nom de dossier invalide : " + name);
        }
        HttpRequest request = authorized(c, GRAPH + "/drives/" + parent.driveId() + "/items/" + parent.itemId() + "/children")
                .timeout(Duration.ofSeconds(60))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
        HttpResponse<String> resp = send(request, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() == 409) {
            // Créé entre-temps : on le relit
            for (DriveChild child : listChildren(c, parent.driveId(), parent.itemId())) {
                if (child.folder() && SharepointLink.normalize(child.name()).equals(wanted)) return child;
            }
        }
        if (resp.statusCode() / 100 != 2) {
            throw new GraphException("Création du dossier « " + name + " » impossible : " + describeWriteError(resp));
        }
        try {
            return toChild(parent.driveId(), mapper.readTree(resp.body()));
        } catch (IOException e) {
            throw new GraphException("Réponse Microsoft Graph illisible.");
        }
    }

    /** Dépose (ou remplace) le fichier {@code name} dans le dossier {@code folder}, lu depuis {@code content} (envoi en flux). */
    public DriveChild upload(Credentials c, DriveChild folder, String name, Path content) {
        HttpRequest.BodyPublisher body;
        try {
            if (Files.size(content) > 240L * 1024 * 1024) {
                throw new GraphException("Fichier trop volumineux pour le dépôt sur le drive (240 Mo au plus).");
            }
            body = HttpRequest.BodyPublishers.ofFile(content);
        } catch (IOException e) {
            throw new GraphException("Lecture du fichier à déposer impossible : " + name);
        }
        String url = GRAPH + "/drives/" + folder.driveId() + "/items/" + folder.itemId() + ":" + encodePath(name)
                + ":/content?@microsoft.graph.conflictBehavior=replace";
        HttpRequest request = authorized(c, url)
                .timeout(Duration.ofMinutes(10))
                .header("Content-Type", "application/octet-stream")
                .PUT(body)
                .build();
        HttpResponse<String> resp = send(request, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() / 100 != 2) {
            throw new GraphException("Dépôt de « " + name + " » impossible : " + describeWriteError(resp));
        }
        try {
            return toChild(folder.driveId(), mapper.readTree(resp.body()));
        } catch (IOException e) {
            throw new GraphException("Réponse Microsoft Graph illisible.");
        }
    }

    private String describeWriteError(HttpResponse<String> resp) {
        if (resp.statusCode() == 401) tokens.clear();
        if (resp.statusCode() == 403) {
            return "accès en écriture refusé. L'application Entra ID doit avoir la permission Microsoft Graph "
                    + "Sites.ReadWrite.All (ou Sites.Selected avec le droit « write » sur ce site), avec consentement "
                    + "administrateur.";
        }
        return describeError(resp.statusCode(), resp.body());
    }

    // ------------------------------------------------------------------ HTTP

    private List<JsonNode> getAll(Credentials c, String firstUrl) {
        List<JsonNode> out = new ArrayList<>();
        String url = firstUrl;
        for (int page = 0; url != null && page < MAX_PAGES; page++) {
            JsonNode node = getJson(c, url);
            node.path("value").forEach(out::add);
            url = node.path("@odata.nextLink").asText(null);
        }
        return out;
    }

    private JsonNode getJson(Credentials c, String url) {
        HttpRequest request = authorized(c, url).timeout(Duration.ofSeconds(60)).GET().build();
        HttpResponse<String> resp = send(request, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() == 401) {
            tokens.remove(cacheKey(c));
        }
        if (resp.statusCode() / 100 != 2) {
            throw new GraphException(describeError(resp.statusCode(), resp.body()));
        }
        try {
            return mapper.readTree(resp.body());
        } catch (IOException e) {
            throw new GraphException("Réponse Microsoft Graph illisible.");
        }
    }

    private HttpRequest.Builder authorized(Credentials c, String url) {
        return HttpRequest.newBuilder(URI.create(url))
                .header("Authorization", "Bearer " + token(c, false))
                .header("Accept", "application/json");
    }

    private String token(Credentials c, boolean forceRefresh) {
        if (isBlank(c.tenantId()) || isBlank(c.clientId()) || isBlank(c.clientSecret())) {
            throw new GraphException("Connexion Microsoft incomplète : renseignez l'ID d'annuaire, l'ID d'application et le secret client.");
        }
        String key = cacheKey(c);
        CachedToken cached = tokens.get(key);
        if (!forceRefresh && cached != null && Instant.now().isBefore(cached.expiresAt())) {
            return cached.value();
        }
        String form = "client_id=" + enc(c.clientId())
                + "&client_secret=" + enc(c.clientSecret())
                + "&scope=" + enc("https://graph.microsoft.com/.default")
                + "&grant_type=client_credentials";
        HttpRequest request = HttpRequest.newBuilder(URI.create(LOGIN + enc(c.tenantId().trim()) + "/oauth2/v2.0/token"))
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form))
                .build();
        HttpResponse<String> resp = send(request, HttpResponse.BodyHandlers.ofString());
        JsonNode body;
        try {
            body = mapper.readTree(resp.body());
        } catch (IOException e) {
            throw new GraphException("Réponse d'authentification Microsoft illisible (HTTP " + resp.statusCode() + ").");
        }
        if (resp.statusCode() / 100 != 2 || !body.hasNonNull("access_token")) {
            String desc = body.path("error_description").asText(body.path("error").asText("erreur inconnue"));
            int cut = desc.indexOf("\r\n");
            throw new GraphException("Authentification Microsoft refusée : " + (cut > 0 ? desc.substring(0, cut) : desc));
        }
        long expiresIn = body.path("expires_in").asLong(3600);
        CachedToken token = new CachedToken(body.get("access_token").asText(),
                Instant.now().plusSeconds(Math.max(60, expiresIn - 120)));
        tokens.put(key, token);
        return token.value();
    }

    private <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler) {
        try {
            return http.send(request, handler);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new GraphException("Appel Microsoft interrompu.");
        } catch (IOException e) {
            throw new GraphException("Microsoft injoignable depuis le serveur (" + e.getClass().getSimpleName()
                    + (e.getMessage() != null ? " : " + e.getMessage() : "") + "). Vérifiez l'accès Internet / le proxy.");
        }
    }

    private String describeError(int status, String body) {
        String detail = "";
        try {
            JsonNode err = mapper.readTree(body).path("error");
            detail = err.path("message").asText("");
        } catch (Exception ignored) { }
        String prefix = switch (status) {
            case 401 -> "Jeton refusé par Microsoft Graph";
            case 403 -> "Accès refusé par Microsoft Graph : l'application doit avoir la permission Sites.Read.All "
                    + "(ou Sites.Selected sur ce site) avec consentement administrateur";
            case 404 -> "Élément SharePoint introuvable";
            case 429 -> "Microsoft Graph limite les appels (réessayez plus tard)";
            default -> "Erreur Microsoft Graph (HTTP " + status + ")";
        };
        return detail.isBlank() ? prefix + "." : prefix + " : " + detail;
    }

    private static String cacheKey(Credentials c) {
        return c.tenantId() + "|" + c.clientId() + "|" + Integer.toHexString(c.clientSecret().hashCode());
    }

    private static String encodePath(String path) {
        StringBuilder sb = new StringBuilder();
        for (String part : path.split("/")) {
            if (part.isEmpty()) continue;
            sb.append('/').append(URLEncoder.encode(part, StandardCharsets.UTF_8).replace("+", "%20"));
        }
        return sb.toString();
    }

    private static String enc(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8);
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}

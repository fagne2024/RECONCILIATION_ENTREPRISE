package com.reconciliation.service.sharepoint;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.YearMonth;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Lecture d'un lien SharePoint (page, dossier ou fichier) et choix du dernier fichier.
 *
 * <p>Seuls les hôtes {@code *.sharepoint.com} sont acceptés : le lien sert uniquement à
 * identifier le site, interrogé ensuite via Microsoft Graph.</p>
 */
public final class SharepointLink {

    private static final Pattern YEAR_MONTH = Pattern.compile("(?<!\\d)(20\\d{2})[-_.]?(0[1-9]|1[0-2])(?!\\d)");

    private SharepointLink() {}

    /** Hôte et chemin du site (ex. intouchgroup.sharepoint.com + /sites/INTRANETTEST). */
    public record Site(String host, String sitePath) {}

    /** Fichier trouvé sur le site. */
    public record FileItem(String driveId, String itemId, String name, OffsetDateTime lastModified, String webUrl) {}

    /**
     * Extrait le site d'un lien SharePoint : {@code /sites/X} ou {@code /teams/X} ;
     * sans ce préfixe, site racine (chemin vide).
     *
     * @throws IllegalArgumentException si le lien n'est pas un lien https vers *.sharepoint.com
     */
    public static Site parseSite(String url) {
        if (url == null || url.isBlank()) throw new IllegalArgumentException("Lien SharePoint vide.");
        URI uri;
        try {
            uri = URI.create(url.trim());
        } catch (Exception e) {
            throw new IllegalArgumentException("Lien SharePoint invalide : " + url);
        }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !host.endsWith(".sharepoint.com")) {
            throw new IllegalArgumentException("Le lien doit être un lien https vers un site *.sharepoint.com.");
        }
        String path = uri.getRawPath() == null ? "" : URLDecoder.decode(uri.getRawPath(), StandardCharsets.UTF_8);
        String[] parts = path.split("/");
        // Lien de partage court : /:x:/r/sites/X/... ou /:x:/s/X/...
        int i = 1;
        while (i < parts.length && parts[i].startsWith(":") && parts[i].endsWith(":")) i++;
        if (i < parts.length && ("r".equals(parts[i]))) i++;
        if (i + 1 < parts.length && ("sites".equalsIgnoreCase(parts[i]) || "teams".equalsIgnoreCase(parts[i]))) {
            return new Site(host, "/" + parts[i].toLowerCase(Locale.ROOT) + "/" + parts[i + 1]);
        }
        if (i + 1 < parts.length && "s".equals(parts[i])) {
            return new Site(host, "/sites/" + parts[i + 1]);
        }
        // OneDrive professionnel : https://x-my.sharepoint.com/personal/prenom_nom_societe_com/...
        if (i + 1 < parts.length && ("personal".equalsIgnoreCase(parts[i]) || "p".equals(parts[i]))) {
            return new Site(host, "/personal/" + parts[i + 1]);
        }
        return new Site(host, "");
    }

    /**
     * Chemin du dossier (relatif au serveur, décodé) désigné par un lien du navigateur :
     * paramètre {@code id=} des vues « AllItems.aspx », sinon le chemin du lien lui-même sans la
     * page {@code .aspx}. {@code null} pour un lien de partage court ({@code /:f:/...}).
     */
    public static String folderPath(String url) {
        URI uri;
        try {
            uri = URI.create(url.trim());
        } catch (Exception e) {
            throw new IllegalArgumentException("Lien SharePoint invalide : " + url);
        }
        String query = uri.getRawQuery();
        if (query != null) {
            for (String param : query.split("&")) {
                int eq = param.indexOf('=');
                if (eq > 0 && "id".equalsIgnoreCase(param.substring(0, eq))) {
                    String id = URLDecoder.decode(param.substring(eq + 1), StandardCharsets.UTF_8);
                    if (id.startsWith("/")) return trimSlashes(id);
                }
            }
        }
        String path = pathOf(url);
        if (path.startsWith("/:")) return null; // lien de partage : résolu par l'API /shares
        // Retire la page de vue (…/Forms/AllItems.aspx, …/SitePages/x.aspx)
        if (path.toLowerCase(Locale.ROOT).endsWith(".aspx")) {
            path = path.substring(0, path.lastIndexOf('/'));
            if (path.toLowerCase(Locale.ROOT).endsWith("/forms")) path = path.substring(0, path.length() - "/forms".length());
        }
        path = trimSlashes(path);
        return path.isEmpty() ? null : path;
    }

    /**
     * Site désigné par un chemin relatif au serveur ({@code /sites/X/...}, {@code /teams/X/...},
     * {@code /personal/X/...}), sinon {@code null}. Sert pour les liens dont le dossier est dans le
     * paramètre {@code id=} (ex. OneDrive « Mes fichiers » : {@code /my?id=/personal/x/Documents/OPGU1}).
     */
    public static String sitePathOf(String serverRelativePath) {
        if (serverRelativePath == null) return null;
        String[] parts = serverRelativePath.split("/");
        if (parts.length > 2 && ("sites".equalsIgnoreCase(parts[1]) || "teams".equalsIgnoreCase(parts[1])
                || "personal".equalsIgnoreCase(parts[1]))) {
            return "/" + parts[1].toLowerCase(Locale.ROOT) + "/" + parts[2];
        }
        return null;
    }

    /** Lien vers une page du site (bibliothèque « Pages du site »), pas vers un dossier. */
    public static boolean isSitePage(String serverRelativePath) {
        if (serverRelativePath == null) return false;
        String p = serverRelativePath.toLowerCase(Locale.ROOT);
        return p.endsWith("/sitepages") || p.contains("/sitepages/");
    }

    /** Lien de partage court ({@code /:f:/...}, {@code /:x:/...}). */
    public static boolean isShareLink(String url) {
        return pathOf(url).startsWith("/:");
    }

    /** Chemin décodé d'une URL (sans hôte ni paramètres). */
    public static String pathOf(String url) {
        try {
            String raw = URI.create(url.trim()).getRawPath();
            return raw == null ? "" : trimSlashes(URLDecoder.decode(raw.replace("+", "%2B"), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return "";
        }
    }

    /** Chemin comparable : minuscules, sans barre finale. */
    public static String comparablePath(String path) {
        return trimSlashes(path == null ? "" : path).toLowerCase(Locale.ROOT);
    }

    private static String trimSlashes(String s) {
        String t = s.replaceAll("/+$", "");
        return t.startsWith("/") ? t : "/" + t;
    }

    /** Formats de date acceptés dans le nom d'un fichier « du jour ». */
    private static final List<java.time.format.DateTimeFormatter> DAY_FORMATS = List.of(
            java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd"),
            java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd"),
            java.time.format.DateTimeFormatter.ofPattern("yyyy_MM_dd"),
            java.time.format.DateTimeFormatter.ofPattern("yyyy.MM.dd"),
            java.time.format.DateTimeFormatter.ofPattern("ddMMyyyy"),
            java.time.format.DateTimeFormatter.ofPattern("dd-MM-yyyy"),
            java.time.format.DateTimeFormatter.ofPattern("dd_MM_yyyy"),
            java.time.format.DateTimeFormatter.ofPattern("dd.MM.yyyy"));

    /**
     * Le nom porte-t-il la date {@code day} (AAAAMMJJ, AAAA-MM-JJ, JJ-MM-AAAA, avec -, _ ou .) ?
     * La date ne doit pas être collée à d'autres chiffres (20261130 ≠ 202611301).
     */
    public static boolean nameHasDay(String name, java.time.LocalDate day) {
        if (name == null || day == null) return false;
        for (java.time.format.DateTimeFormatter f : DAY_FORMATS) {
            String token = day.format(f);
            int from = 0;
            int at;
            while ((at = name.indexOf(token, from)) >= 0) {
                boolean before = at == 0 || !Character.isDigit(name.charAt(at - 1));
                int end = at + token.length();
                boolean after = end >= name.length() || !Character.isDigit(name.charAt(end));
                if (before && after) return true;
                from = at + 1;
            }
        }
        return false;
    }

    private static final List<List<String>> MONTH_NAMES = List.of(
            List.of("janvier", "january"), List.of("fevrier", "february"), List.of("mars", "march"),
            List.of("avril", "april"), List.of("mai", "may"), List.of("juin", "june"),
            List.of("juillet", "july"), List.of("aout", "august"), List.of("septembre", "september"),
            List.of("octobre", "october"), List.of("novembre", "november"), List.of("decembre", "december"));

    private static final Pattern YEAR = Pattern.compile("(?<!\\d)(20\\d{2})(?!\\d)");

    /**
     * Le nom d'un sous-dossier désigne-t-il le mois {@code ym} ? Formes reconnues : 202611,
     * 2026-11, 11-2026, 112026 (séparateurs - _ . ou espace), « Novembre 2026 », « NOV »,
     * « 11 - Novembre », « 11 ». Une année présente dans le nom doit être celle du mois.
     */
    public static boolean nameHasMonth(String name, YearMonth ym) {
        if (name == null || ym == null) return false;
        String n = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "").toLowerCase(Locale.ROOT).trim();
        String y = Integer.toString(ym.getYear());
        String mm = String.format("%02d", ym.getMonthValue());
        for (String token : List.of(y + mm, y + "-" + mm, y + "_" + mm, y + "." + mm, y + " " + mm,
                mm + "-" + y, mm + "_" + y, mm + "." + y, mm + " " + y, mm + y)) {
            if (hasToken(n, token)) return true;
        }
        Matcher years = YEAR.matcher(n);
        boolean anyYear = false;
        boolean sameYear = false;
        while (years.find()) {
            anyYear = true;
            if (years.group(1).equals(y)) sameYear = true;
        }
        if (anyYear && !sameYear) return false;
        for (String word : n.split("[^a-z]+")) {
            if (word.length() < 3) continue;
            for (int i = 0; i < MONTH_NAMES.size(); i++) {
                final String w = word;
                if (MONTH_NAMES.get(i).stream().anyMatch(m -> m.startsWith(w))) {
                    if (i + 1 == ym.getMonthValue()) return true;
                    break;
                }
            }
        }
        String withoutYear = n.replaceAll("(?<!\\d)20\\d{2}(?!\\d)", " ");
        for (String digits : withoutYear.split("\\D+")) {
            if (!digits.isEmpty() && digits.length() <= 2 && Integer.parseInt(digits) == ym.getMonthValue()) return true;
        }
        return false;
    }

    private static boolean hasToken(String name, String token) {
        int from = 0;
        int at;
        while ((at = name.indexOf(token, from)) >= 0) {
            int end = at + token.length();
            boolean before = at == 0 || !Character.isDigit(name.charAt(at - 1));
            boolean after = end >= name.length() || !Character.isDigit(name.charAt(end));
            if (before && after) return true;
            from = at + 1;
        }
        return false;
    }

    /** Classeur Excel (.xlsx, .xlsm, .xls), hors fichier de verrou Office. */
    public static boolean isWorkbook(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        return !lower.startsWith("~$") && (lower.endsWith(".xlsx") || lower.endsWith(".xlsm") || lower.endsWith(".xls"));
    }

    /** Mois porté par le nom du fichier (ex. 202611_SN_SUIVI_OPS.xlsx → 2026-11), s'il existe. */
    public static Optional<YearMonth> monthFromName(String name) {
        if (name == null) return Optional.empty();
        Matcher m = YEAR_MONTH.matcher(name);
        if (!m.find()) return Optional.empty();
        return Optional.of(YearMonth.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2))));
    }

    /** Le fichier est-il un classeur Excel dont le nom contient le motif (casse et accents ignorés) ? */
    public static boolean matches(String name, String pattern) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        if (!(lower.endsWith(".xlsx") || lower.endsWith(".xlsm"))) return false;
        if (lower.startsWith("~$")) return false; // fichier de verrou Office
        String p = normalize(pattern);
        return p.isEmpty() || normalize(name).contains(p);
    }

    /**
     * Dernier fichier : mois le plus récent dans le nom (AAAAMM), puis dernière modification.
     * Un fichier sans mois dans le nom passe après ceux qui en ont un.
     */
    public static Optional<FileItem> latest(List<FileItem> files, String pattern) {
        Comparator<FileItem> byMonth = Comparator.comparing(
                (FileItem f) -> monthFromName(f.name()).orElse(null),
                Comparator.nullsFirst(Comparator.naturalOrder()));
        Comparator<FileItem> byDate = Comparator.comparing(
                FileItem::lastModified, Comparator.nullsFirst(Comparator.naturalOrder()));
        return files.stream()
                .filter(f -> matches(f.name(), pattern))
                .max(byMonth.thenComparing(byDate));
    }

    /**
     * Classeur d'un mois donné (le mois de l'année en cours pour un lancement du jour) :
     * <ol>
     *   <li>fichier dont le nom porte ce mois (202612, 2026-12, 2026_12), le plus récemment modifié ;</li>
     *   <li>sinon fichier sans mois dans le nom, rangé dans le dossier de l'année puis du mois
     *       (… › 2026 › Décembre › fichier, ou … › 2026-12 › fichier) ;</li>
     *   <li>pour le mois en cours seulement, en dernier recours : fichier sans mois dans le nom et dont
     *       le chemin ne désigne pas une autre année.</li>
     * </ol>
     * Un classeur d'un autre mois ou d'une autre année (ex. 202701 en décembre 2026) n'est jamais pris.
     */
    public static Optional<FileItem> latestOfMonth(List<FileItem> files, String pattern, YearMonth month) {
        Comparator<FileItem> byDate = Comparator.comparing(
                FileItem::lastModified, Comparator.nullsFirst(Comparator.naturalOrder()));
        List<FileItem> candidates = files.stream().filter(f -> matches(f.name(), pattern)).toList();
        Optional<FileItem> named = candidates.stream()
                .filter(f -> month.equals(monthFromName(f.name()).orElse(null)))
                .max(byDate);
        if (named.isPresent()) return named;
        List<FileItem> unnamed = candidates.stream().filter(f -> monthFromName(f.name()).isEmpty()).toList();
        Optional<FileItem> inFolder = unnamed.stream()
                .filter(f -> folderHasMonth(folders(f.webUrl()), month))
                .max(byDate);
        if (inFolder.isPresent() || !month.equals(YearMonth.now())) return inFolder;
        return unnamed.stream()
                .filter(f -> !folderHasOtherYear(folders(f.webUrl()), month.getYear()))
                .max(byDate);
    }

    /** Dossiers du chemin d'un fichier (lien SharePoint décodé), sans le nom du fichier. */
    static List<String> folders(String webUrl) {
        if (webUrl == null || webUrl.isBlank()) return List.of();
        String path;
        try {
            path = URI.create(webUrl.replace(" ", "%20")).getRawPath();
        } catch (IllegalArgumentException e) {
            path = webUrl;
        }
        if (path == null) return List.of();
        path = URLDecoder.decode(path.replace("+", "%2B"), StandardCharsets.UTF_8);
        String[] parts = path.split("/");
        List<String> out = new java.util.ArrayList<>();
        for (int i = 0; i < parts.length - 1; i++) {
            if (!parts[i].isBlank()) out.add(parts[i].trim());
        }
        return out;
    }

    /**
     * Le chemin désigne-t-il le mois : dossier « 2026-12 » / « 202612 » / « Décembre 2026 », ou dossier
     * de l'année (« 2026 ») suivi plus bas d'un dossier du mois (« Décembre », « 12 - Décembre ») ?
     */
    static boolean folderHasMonth(List<String> folders, YearMonth month) {
        String y = Integer.toString(month.getYear());
        boolean yearSeen = false;
        for (String d : folders) {
            Optional<YearMonth> ym = monthFromName(d);
            if (ym.isPresent()) {
                if (ym.get().equals(month)) return true;
                continue;
            }
            boolean hasYear = YEAR.matcher(d).find();
            if (d.equals(y)) {
                yearSeen = true;
            } else if (hasYear) {
                if (nameHasMonth(d, month)) return true;
            } else if (yearSeen && isMonthFolder(d) && nameHasMonth(d, month)) {
                return true;
            }
        }
        return false;
    }

    /** Nom de dossier qui ressemble à un mois (« Décembre », « 12 - Décembre », « 12 »). */
    private static boolean isMonthFolder(String d) {
        String n = java.text.Normalizer.normalize(d, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "").toLowerCase(Locale.ROOT);
        if (n.matches("\\s*\\d{1,2}\\s*")) return true;
        for (String word : n.split("[^a-z]+")) {
            if (word.length() < 3) continue;
            for (List<String> names : MONTH_NAMES) {
                if (names.stream().anyMatch(m -> m.startsWith(word))) return true;
            }
        }
        return false;
    }

    private static boolean folderHasOtherYear(List<String> folders, int year) {
        for (String d : folders) {
            Matcher m = YEAR.matcher(d);
            while (m.find()) {
                if (Integer.parseInt(m.group(1)) != year) return true;
            }
        }
        return false;
    }

    /** Minuscules, sans accents ni ponctuation (comparaison de noms de fichiers et de feuilles). */
    public static String normalize(String s) {
        if (s == null) return "";
        return java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9]", "");
    }
}

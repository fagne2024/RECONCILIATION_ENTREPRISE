package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.EquivalenceCondition;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.CreationHelper;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.text.Normalizer;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Traitement automatique d'un fichier d'opérations par un modèle, côté serveur (onglet OP GU1 de
 * la synchronisation SharePoint). Reproduit, dans le même ordre, ce que fait l'écran Banque >
 * Traitement automatique avant « Charger » :
 * <ol>
 *   <li>lecture de la première feuille (ligne d'en-tête détectée) ;</li>
 *   <li>Normalisation modèle : en-têtes équivalents renommés vers les colonnes du modèle
 *       (premier équivalent présent, cellules vides complétées par les suivants, conditions) ;</li>
 *   <li>filtres de lignes du modèle (valeurs exactes + conditions par valeur) ;</li>
 *   <li>colonnes ENV et PAYS (valeurs fixées par l'onglet / le sous-dossier pays) ;</li>
 *   <li>en-têtes ramenés à ceux de l'import des opérations bancaires (mêmes alias que l'écran
 *       Banque), montants convertis en nombres, puis classeur .xlsx pour l'import.</li>
 * </ol>
 * Les autres étapes de modèle (formats, concaténations, calculs, renommages de valeurs ou de
 * colonnes, doublons entre colonnes, règles de colonnes) ne sont pas reproduites : un modèle qui
 * en utilise est refusé ({@link #unsupportedSteps}) plutôt que de charger un résultat différent.
 */
public final class OpModelPipeline {

    private OpModelPipeline() {}

    public static final String ENV_COLUMN = "ENV";
    public static final String PAYS_COLUMN = "PAYS";

    /** Lignes d'un fichier : en-têtes dans l'ordre + valeurs (String, Double ou LocalDateTime). */
    public record Table(List<String> headers, List<Map<String, Object>> rows) {}

    /** Filtre de lignes du modèle ({@code preProcessingConfig.rowFilters}). */
    public record RowFilter(String column, List<String> selectedValues, List<ValueCondition> valueConditions) {}

    /** Condition d'un filtre : pour les lignes dont la valeur est dans {@code values}. */
    public record ValueCondition(String column, List<String> values, String operator, String value) {}

    /** Équivalence de colonne ({@code model_column_equivalence}). */
    public record Equivalence(String columnName, List<String> equivalents, List<EquivalenceCondition> conditions) {}

    // ================================================================ Lecture

    private static final DataFormatter FORMATTER = new DataFormatter(Locale.FRANCE);

    /**
     * Lit la première feuille. La ligne d'en-tête est, parmi les 20 premières, celle qui contient le
     * plus de colonnes attendues ({@code expectedColumns}) ; à défaut la première ligne non vide.
     */
    public static Table readFirstSheet(Workbook wb, Collection<String> expectedColumns) {
        Sheet sheet = wb.getNumberOfSheets() > 0 ? wb.getSheetAt(0) : null;
        if (sheet == null) return new Table(List.of(), List.of());
        return readSheet(sheet, expectedKeys(expectedColumns)).table();
    }

    /**
     * Lit la première feuille puis les suivantes de même structure (ex. fichier OPGU1 global : une
     * feuille par pays). Une feuille suivante est retenue quand son en-tête reconnaît au moins autant
     * de colonnes attendues que la première (sans colonne attendue : mêmes en-têtes) ; les autres
     * (récapitulatif, tableau croisé…) sont ignorées. Les lignes sont mises bout à bout.
     */
    public static Table readAllSheets(Workbook wb, Collection<String> expectedColumns) {
        if (wb.getNumberOfSheets() == 0) return new Table(List.of(), List.of());
        Set<String> expected = expectedKeys(expectedColumns);
        SheetRead first = readSheet(wb.getSheetAt(0), expected);
        List<String> headers = new ArrayList<>(first.table().headers());
        List<Map<String, Object>> rows = new ArrayList<>(first.table().rows());
        Set<String> firstKeys = new HashSet<>();
        headers.forEach(h -> firstKeys.add(headerKey(h)));
        for (int i = 1; i < wb.getNumberOfSheets(); i++) {
            SheetRead next = readSheet(wb.getSheetAt(i), expected);
            if (next.table().headers().isEmpty()) continue;
            boolean memeStructure;
            if (first.hits() > 0) {
                memeStructure = next.hits() >= first.hits();
            } else {
                Set<String> keys = new HashSet<>();
                next.table().headers().forEach(h -> keys.add(headerKey(h)));
                memeStructure = !firstKeys.isEmpty() && keys.equals(firstKeys);
            }
            if (!memeStructure) continue;
            for (String h : next.table().headers()) {
                if (!headers.contains(h)) headers.add(h);
            }
            rows.addAll(next.table().rows());
        }
        return new Table(headers, rows);
    }

    /**
     * Lit un fichier CSV (ex. 04122026.csv à côté du 04122026.xls). Encodage UTF-8 (BOM accepté),
     * sinon Windows-1252 / ISO-8859-1 ; séparateur de la ligne d'en-tête : « ; », sinon tabulation,
     * sinon « , » (guillemets doubles respectés). La ligne d'en-tête est choisie comme pour un classeur :
     * parmi les 20 premières, celle qui contient le plus de colonnes attendues. Valeurs gardées en texte
     * (montants et dates sont interprétés à l'import).
     */
    public static Table readCsv(byte[] bytes, Collection<String> expectedColumns) {
        String text = decode(bytes);
        if (text.startsWith("﻿")) text = text.substring(1);
        String[] lines = text.split("\r\n|\n|\r", -1);
        Set<String> expected = expectedKeys(expectedColumns);
        int headerRow = -1;
        int firstNonEmpty = -1;
        int best = 0;
        char sep = ';';
        for (int r = 0; r < lines.length && r < 20; r++) {
            if (lines[r].isBlank()) continue;
            char s = separator(lines[r]);
            List<String> cols = splitCsv(lines[r], s);
            long filled = cols.stream().filter(c -> !c.isBlank()).count();
            if (filled >= 2 && firstNonEmpty < 0) {
                firstNonEmpty = r;
                sep = s;
            }
            int hits = 0;
            for (String c : cols) if (expected.contains(headerKey(c.trim()))) hits++;
            if (hits > best) {
                best = hits;
                headerRow = r;
                sep = s;
            }
        }
        if (headerRow < 0) headerRow = firstNonEmpty;
        if (headerRow < 0) return new Table(List.of(), List.of());

        List<String> raw = splitCsv(lines[headerRow], sep);
        Map<Integer, String> names = new LinkedHashMap<>();
        Set<String> used = new HashSet<>();
        for (int i = 0; i < raw.size(); i++) {
            String name = raw.get(i).trim();
            if (name.isEmpty()) continue;
            String unique = name;
            for (int n = 2; !used.add(unique); n++) unique = name + " (" + n + ")";
            names.put(i, unique);
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int r = headerRow + 1; r < lines.length; r++) {
            if (lines[r].isBlank()) continue;
            List<String> values = splitCsv(lines[r], sep);
            Map<String, Object> row = new LinkedHashMap<>();
            boolean any = false;
            for (Map.Entry<Integer, String> col : names.entrySet()) {
                String v = col.getKey() < values.size() ? values.get(col.getKey()).trim() : "";
                if (!v.isEmpty()) any = true;
                row.put(col.getValue(), v);
            }
            if (any) rows.add(row);
        }
        return new Table(new ArrayList<>(names.values()), rows);
    }

    private static String decode(byte[] bytes) {
        try {
            return java.nio.charset.StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                    .decode(java.nio.ByteBuffer.wrap(bytes)).toString();
        } catch (java.nio.charset.CharacterCodingException e) {
            return new String(bytes, java.nio.charset.Charset.forName("windows-1252"));
        }
    }

    private static char separator(String line) {
        return line.indexOf(';') >= 0 ? ';' : line.indexOf('\t') >= 0 ? '\t' : ',';
    }

    /** Découpe une ligne CSV ; un champ entre guillemets peut contenir le séparateur ("" = guillemet). */
    static List<String> splitCsv(String line, char sep) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < line.length(); i++) {
            char ch = line.charAt(i);
            if (quoted) {
                if (ch == '"') {
                    if (i + 1 < line.length() && line.charAt(i + 1) == '"') {
                        cur.append('"');
                        i++;
                    } else {
                        quoted = false;
                    }
                } else {
                    cur.append(ch);
                }
            } else if (ch == '"' && cur.toString().isBlank()) {
                cur.setLength(0);
                quoted = true;
            } else if (ch == sep) {
                out.add(cur.toString());
                cur.setLength(0);
            } else {
                cur.append(ch);
            }
        }
        out.add(cur.toString());
        return out;
    }

    private static Set<String> expectedKeys(Collection<String> expectedColumns) {
        Set<String> expected = new HashSet<>();
        expectedColumns.forEach(c -> expected.add(headerKey(c)));
        return expected;
    }

    /** Feuille lue et nombre de colonnes attendues reconnues dans son en-tête. */
    private record SheetRead(Table table, int hits) {}

    private static SheetRead readSheet(Sheet sheet, Set<String> expected) {
        int headerRow = -1;
        int best = 0;
        int firstNonEmpty = -1;
        int limit = Math.min(sheet.getLastRowNum(), sheet.getFirstRowNum() + 20);
        for (int r = sheet.getFirstRowNum(); r <= limit; r++) {
            Row row = sheet.getRow(r);
            if (row == null) continue;
            int filled = 0;
            int hits = 0;
            for (Cell cell : row) {
                String text = text(cellValue(cell));
                if (text.isBlank()) continue;
                filled++;
                if (expected.contains(headerKey(text))) hits++;
            }
            if (filled >= 2 && firstNonEmpty < 0) firstNonEmpty = r;
            if (hits > best) {
                best = hits;
                headerRow = r;
            }
        }
        if (headerRow < 0) headerRow = firstNonEmpty;
        if (headerRow < 0) return new SheetRead(new Table(List.of(), List.of()), 0);

        Row header = sheet.getRow(headerRow);
        Map<Integer, String> names = new LinkedHashMap<>();
        Set<String> used = new HashSet<>();
        for (Cell cell : header) {
            String name = text(cellValue(cell)).trim();
            if (name.isEmpty()) continue;
            // En-tête en double : suffixe (comme le chargement de l'écran, la première occurrence garde le nom)
            String unique = name;
            for (int n = 2; !used.add(unique); n++) unique = name + " (" + n + ")";
            names.put(cell.getColumnIndex(), unique);
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int r = headerRow + 1; r <= sheet.getLastRowNum(); r++) {
            Row row = sheet.getRow(r);
            if (row == null) continue;
            Map<String, Object> values = new LinkedHashMap<>();
            boolean any = false;
            for (Map.Entry<Integer, String> col : names.entrySet()) {
                Object v = cellValue(row.getCell(col.getKey()));
                if (v != null && !text(v).isBlank()) any = true;
                values.put(col.getValue(), v == null ? "" : v);
            }
            if (any) rows.add(values);
        }
        return new SheetRead(new Table(new ArrayList<>(names.values()), rows), best);
    }

    private static Object cellValue(Cell cell) {
        if (cell == null) return null;
        CellType type = cell.getCellType() == CellType.FORMULA ? cell.getCachedFormulaResultType() : cell.getCellType();
        try {
            return switch (type) {
                case NUMERIC -> DateUtil.isCellDateFormatted(cell)
                        ? cell.getLocalDateTimeCellValue()
                        : (Object) cell.getNumericCellValue();
                case STRING -> cell.getStringCellValue();
                case BOOLEAN -> Boolean.toString(cell.getBooleanCellValue());
                case BLANK, ERROR, _NONE -> "";
                default -> FORMATTER.formatCellValue(cell);
            };
        } catch (RuntimeException e) {
            return FORMATTER.formatCellValue(cell);
        }
    }

    private static final DateTimeFormatter DATE_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    /** Texte d'une valeur, tel que comparé par les filtres et les conditions. */
    public static String text(Object v) {
        if (v == null) return "";
        if (v instanceof Double d) {
            if (d == Math.rint(d) && !Double.isInfinite(d) && Math.abs(d) < 1e15) return Long.toString(d.longValue());
            return java.math.BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
        }
        if (v instanceof LocalDateTime t) return t.format(DATE_TIME);
        return v.toString();
    }

    // ===================================================== Étapes non reproduites

    private static final List<String> UNSUPPORTED_SECTIONS = List.of(
            "formatActions", "columnConcatRules", "columnMathRules", "valueMappings",
            "crossDedupRules", "columnRenameRules");

    /**
     * Étapes du modèle non reproduites côté serveur et actives : la liste vide signifie que le
     * modèle peut être appliqué tel quel.
     */
    public static List<String> unsupportedSteps(Map<String, Object> preProcessingConfig, int columnRules) {
        List<String> out = new ArrayList<>();
        Map<String, Object> cfg = preProcessingConfig == null ? Map.of() : preProcessingConfig;
        for (String section : UNSUPPORTED_SECTIONS) {
            Object v = cfg.get(section);
            if (v instanceof Collection<?> c && c.stream().anyMatch(OpModelPipeline::isEnabled)) out.add(section);
        }
        if (cfg.get("exportColumnFilter") instanceof Map<?, ?> m && Boolean.TRUE.equals(m.get("enabled"))) {
            out.add("exportColumnFilter");
        }
        if (columnRules > 0) out.add("columnProcessingRules");
        return out;
    }

    private static boolean isEnabled(Object item) {
        return !(item instanceof Map<?, ?> m) || !Boolean.FALSE.equals(m.get("enabled"));
    }

    /** Filtres de lignes actifs du modèle. */
    @SuppressWarnings("unchecked")
    public static List<RowFilter> rowFilters(Map<String, Object> preProcessingConfig) {
        List<RowFilter> out = new ArrayList<>();
        Object raw = preProcessingConfig == null ? null : preProcessingConfig.get("rowFilters");
        if (!(raw instanceof Collection<?> list)) return out;
        for (Object o : list) {
            if (!(o instanceof Map<?, ?> f) || !Boolean.TRUE.equals(f.get("enabled"))) continue;
            String column = f.get("column") == null ? "" : f.get("column").toString();
            List<String> values = strings(f.get("selectedValues"));
            if (column.isBlank() || values.isEmpty() || values.contains("__TOUS__")) continue;
            List<ValueCondition> conditions = new ArrayList<>();
            if (f.get("valueConditions") instanceof Collection<?> vcs) {
                for (Object vc : vcs) {
                    if (!(vc instanceof Map<?, ?> m)) continue;
                    conditions.add(new ValueCondition(
                            m.get("column") == null ? "" : m.get("column").toString(),
                            strings(m.get("values")),
                            m.get("operator") == null ? "" : m.get("operator").toString(),
                            m.get("value") == null ? "" : m.get("value").toString()));
                }
            }
            out.add(new RowFilter(column, values, conditions));
        }
        return out;
    }

    /** La colonne PAYS / ENV est-elle déclarée par le modèle ({@code paysColumn.enabled}) ? */
    public static boolean declares(Map<String, Object> preProcessingConfig, String key) {
        Object v = preProcessingConfig == null ? null : preProcessingConfig.get(key);
        return v instanceof Map<?, ?> m && Boolean.TRUE.equals(m.get("enabled"));
    }

    /** Valeur fixée par le modèle pour ENV / PAYS ({@code envColumn.value}), sinon null. */
    public static String declaredValue(Map<String, Object> preProcessingConfig, String key) {
        Object v = preProcessingConfig == null ? null : preProcessingConfig.get(key);
        if (v instanceof Map<?, ?> m && Boolean.TRUE.equals(m.get("enabled")) && m.get("value") != null) {
            String s = m.get("value").toString().trim();
            return s.isEmpty() ? null : s;
        }
        return null;
    }

    private static List<String> strings(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof Collection<?> c) c.forEach(v -> out.add(v == null ? "" : v.toString()));
        return out;
    }

    // ===================================================== Normalisation modèle

    /** Clé d'en-tête : casse, accents et espaces ignorés (identique au frontend). */
    public static String headerKey(String header) {
        if (header == null) return "";
        return Normalizer.normalize(header, Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT)
                .replaceAll("\\s+", "");
    }

    private record Rename(String from, String to, List<String> fillFrom, List<ResolvedCondition> conditions) {}

    private record ResolvedCondition(String column, Set<String> values, String source) {}

    /**
     * Normalisation modèle (port de {@code planColumnNormalization} + {@code renameRowColumns}) :
     * une colonne du modèle absente reçoit le premier de ses équivalents présents ; une cellule vide
     * est complétée par les équivalents suivants ; une condition vérifiée fixe l'équivalent repris.
     * Un en-tête déjà repris par une autre colonne est copié.
     */
    public static Table normalize(Table table, List<Equivalence> equivalences) {
        if (table.rows().isEmpty() || equivalences == null || equivalences.isEmpty()) return table;
        Map<String, String> headerByKey = new LinkedHashMap<>();
        for (String h : table.headers()) headerByKey.putIfAbsent(headerKey(h), h);
        Set<String> defaultKeys = new HashSet<>();
        equivalences.forEach(e -> defaultKeys.add(headerKey(e.columnName())));

        List<Rename> renames = new ArrayList<>();
        List<Rename> copies = new ArrayList<>();
        Set<String> renamedKeys = new HashSet<>();
        List<Object[]> pending = new ArrayList<>();
        for (Equivalence eq : equivalences) {
            String defaultKey = headerKey(eq.columnName());
            if (defaultKey.isEmpty() || headerByKey.containsKey(defaultKey)) continue;
            List<String> found = new ArrayList<>();
            for (String equivalent : eq.equivalents() == null ? List.<String>of() : eq.equivalents()) {
                String key = headerKey(equivalent);
                String header = headerByKey.get(key);
                if (header == null || defaultKeys.contains(key) || found.contains(header)) continue;
                found.add(header);
            }
            if (found.isEmpty()) continue;
            Rename rename = new Rename(found.get(0), eq.columnName(), found.subList(1, found.size()), new ArrayList<>());
            String firstKey = headerKey(found.get(0));
            if (renamedKeys.contains(firstKey)) {
                copies.add(rename);
            } else {
                renamedKeys.add(firstKey);
                renames.add(rename);
            }
            if (eq.conditions() != null && !eq.conditions().isEmpty()) pending.add(new Object[]{rename, eq.conditions(), found});
        }
        for (Object[] p : pending) {
            Rename rename = (Rename) p[0];
            @SuppressWarnings("unchecked") List<EquivalenceCondition> conditions = (List<EquivalenceCondition>) p[1];
            @SuppressWarnings("unchecked") List<String> found = (List<String>) p[2];
            Map<String, String> foundByKey = new HashMap<>();
            found.forEach(h -> foundByKey.put(headerKey(h), h));
            for (EquivalenceCondition c : conditions) {
                String source = foundByKey.get(headerKey(c.source()));
                String columnKey = headerKey(c.column());
                String column = headerByKey.get(columnKey);
                if (column == null) {
                    column = renames.stream().filter(r -> headerKey(r.to()).equals(columnKey))
                            .map(Rename::from).findFirst().orElse(null);
                }
                Set<String> values = new HashSet<>();
                for (String v : c.values() == null ? List.<String>of() : c.values()) {
                    String n = v == null ? "" : v.trim().toLowerCase(Locale.ROOT);
                    if (!n.isEmpty()) values.add(n);
                }
                if (source != null && column != null && !values.isEmpty()) {
                    rename.conditions().add(new ResolvedCondition(column, values, source));
                }
            }
        }
        if (renames.isEmpty() && copies.isEmpty()) return table;

        Map<String, Rename> renameMap = new HashMap<>();
        renames.forEach(r -> renameMap.put(r.from(), r));
        Set<String> merged = new HashSet<>();
        for (Rename r : renames) merged.addAll(r.fillFrom());
        for (Rename r : copies) merged.addAll(r.fillFrom());
        renames.forEach(r -> merged.remove(r.from()));

        List<String> headers = new ArrayList<>();
        for (String h : table.headers()) {
            if (merged.contains(h)) continue;
            Rename r = renameMap.get(h);
            headers.add(r == null ? h : r.to());
        }
        copies.forEach(c -> headers.add(c.to()));

        List<Map<String, Object>> rows = new ArrayList<>(table.rows().size());
        for (Map<String, Object> row : table.rows()) {
            Map<String, Object> next = new LinkedHashMap<>();
            for (Map.Entry<String, Object> cell : row.entrySet()) {
                if (merged.contains(cell.getKey())) continue;
                Rename r = renameMap.get(cell.getKey());
                next.put(r == null ? cell.getKey() : r.to(), r == null ? cell.getValue() : resolve(row, r));
            }
            for (Rename c : copies) next.put(c.to(), resolve(row, c));
            rows.add(next);
        }
        return new Table(headers, rows);
    }

    private static Object resolve(Map<String, Object> row, Rename r) {
        if (!r.conditions().isEmpty()) {
            for (ResolvedCondition c : r.conditions()) {
                if (c.values().contains(text(row.get(c.column())).trim().toLowerCase(Locale.ROOT))) {
                    return Objects.requireNonNullElse(row.get(c.source()), "");
                }
            }
            return "";
        }
        Object value = row.get(r.from());
        if (text(value).isBlank()) {
            for (String source : r.fillFrom()) {
                if (!text(row.get(source)).isBlank()) return row.get(source);
            }
        }
        return value;
    }

    // ===================================================== Filtres de lignes

    /**
     * Lignes conservées par tous les filtres (valeur exacte, comme l'écran). Un filtre dont la colonne
     * n'existe pas dans le fichier (ex. pas de statut transaction) est ignoré pour ce fichier.
     */
    public static List<Map<String, Object>> applyRowFilters(List<Map<String, Object>> rows, List<RowFilter> filters) {
        return applyRowFilters(rows, filters, new ArrayList<>());
    }

    /** Comme ci-dessus ; les colonnes des filtres ignorés sont ajoutées à {@code ignoredColumns}. */
    public static List<Map<String, Object>> applyRowFilters(List<Map<String, Object>> rows, List<RowFilter> filters,
                                                            List<String> ignoredColumns) {
        List<Map<String, Object>> current = rows;
        for (RowFilter f : filters) {
            if (!current.isEmpty() && resolveColumn(current.get(0), f.column()) == null) {
                ignoredColumns.add(f.column());
                continue;
            }
            List<Map<String, Object>> next = new ArrayList<>();
            for (Map<String, Object> row : current) {
                if (matches(row, f)) next.add(row);
            }
            current = next;
        }
        return current;
    }

    private static boolean matches(Map<String, Object> row, RowFilter f) {
        String key = resolveColumn(row, f.column());
        if (key == null) return false;
        String value = text(row.get(key));
        if (!f.selectedValues().contains(value)) return false;
        String trimmed = value.trim();
        for (ValueCondition c : f.valueConditions()) {
            if (c.column().isBlank() || c.values().stream().noneMatch(v -> v.trim().equals(trimmed))) continue;
            String ck = resolveColumn(row, c.column());
            String raw = ck == null ? "" : text(row.get(ck)).trim();
            boolean empty = raw.isEmpty() || raw.equalsIgnoreCase("NULL");
            String expected = c.value() == null ? "" : c.value().trim();
            boolean ok = switch (c.operator()) {
                case "empty" -> empty;
                case "notEmpty" -> !empty;
                case "equals" -> raw.equals(expected);
                case "notEquals" -> !raw.equals(expected);
                default -> true;
            };
            if (!ok) return false;
        }
        return true;
    }

    /** Colonne de la ligne : nom exact, sinon même nom sans casse ni accents. */
    static String resolveColumn(Map<String, Object> row, String column) {
        if (column == null) return null;
        if (row.containsKey(column)) return column;
        String target = columnKey(column);
        for (String key : row.keySet()) {
            if (columnKey(key).equals(target)) return key;
        }
        return null;
    }

    private static String columnKey(String s) {
        return Normalizer.normalize(s.trim(), Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT).replaceAll("\\s+", " ");
    }

    /** Écrit {@code value} dans la colonne {@code column} de chaque ligne (ENV, PAYS). */
    public static void setColumn(List<Map<String, Object>> rows, String column, String value) {
        for (Map<String, Object> row : rows) row.put(column, value);
    }

    // ===================================================== Import des opérations

    /** En-têtes du traitement → en-têtes de l'import des opérations (mêmes alias que l'écran Banque). */
    private static final Map<String, String> IMPORT_ALIASES = Map.ofEntries(
            Map.entry("pays", "Pays"), Map.entry("codepays", "Code Pays"), Map.entry("mois", "Mois"),
            Map.entry("dateoperation", "Date Opération"), Map.entry("date", "Date Opération"),
            Map.entry("agence", "Agence"), Map.entry("typeoperation", "Type Opération"), Map.entry("type", "Type Opération"),
            Map.entry("nombeneficiaire", "Nom Bénéficiaire"), Map.entry("beneficiaire", "Nom Bénéficiaire"),
            Map.entry("compteadebiter", "Compte à débiter"), Map.entry("comptedebiter", "Compte à débiter"),
            Map.entry("numerocompte", "Compte à débiter"), Map.entry("compte", "Compte à débiter"),
            Map.entry("montant", "Montant"), Map.entry("modepaiement", "Mode Paiement"),
            Map.entry("reference", "Référence"), Map.entry("ref", "Référence"), Map.entry("numbordereau", "Référence"),
            Map.entry("numerobordereau", "Référence"), Map.entry("numerotransgu", "Référence"),
            Map.entry("numerotransactiongu", "Référence"),
            Map.entry("idglpi", "ID GLPI"), Map.entry("idticket", "ID GLPI"), Map.entry("ticket", "ID GLPI"),
            Map.entry("banque", "Banque"), Map.entry("banqueappro", "Banque"), Map.entry("bo", "Banque"),
            Map.entry("codeproprietaire", "Agence"), Map.entry("codeagence", "Agence"), Map.entry("groupedereseau", "Pays"),
            Map.entry("statut", "Statut"), Map.entry("status", "Statut"), Map.entry("demandeur", "Demandeur"),
            Map.entry("valideur", "Valideur"), Map.entry("traitement", "Traitement"),
            Map.entry("commentaire", "Commentaire"), Map.entry("comment", "Commentaire"),
            Map.entry("comments", "Commentaire"), Map.entry("remark", "Commentaire"),
            Map.entry("banquecorrigee", "Banque Corrigée"),
            Map.entry("env", "Environnement"), Map.entry("environnement", "Environnement"),
            Map.entry("environment", "Environnement"),
            Map.entry("country", "Pays"), Map.entry("countrycode", "Code Pays"), Map.entry("agency", "Agence"),
            Map.entry("operationtype", "Type Opération"), Map.entry("transactiontype", "Type Opération"),
            Map.entry("amount", "Montant"), Map.entry("operationdate", "Date Opération"),
            Map.entry("transactiondate", "Date Opération"), Map.entry("month", "Mois"),
            Map.entry("beneficiary", "Nom Bénéficiaire"), Map.entry("beneficiaryname", "Nom Bénéficiaire"),
            Map.entry("debitaccount", "Compte à débiter"), Map.entry("accounttodebit", "Compte à débiter"),
            Map.entry("paymentmode", "Mode Paiement"), Map.entry("paymentmethod", "Mode Paiement"),
            Map.entry("ticketid", "ID GLPI"), Map.entry("glpiid", "ID GLPI"),
            Map.entry("correctedbank", "Banque Corrigée"), Map.entry("requester", "Demandeur"),
            Map.entry("approver", "Valideur"), Map.entry("validator", "Valideur"), Map.entry("processing", "Traitement"));

    private static String aliasKey(String header) {
        return Normalizer.normalize(header.replace('�', 'e'), Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
    }

    /**
     * Lignes traitées → en-têtes de l'import (une colonne reprise sous le même en-tête écrase la
     * précédente, ex. PAYS du sous-dossier après « Pays » du fichier), montant converti en nombre.
     */
    public static List<Map<String, Object>> toImportRows(List<Map<String, Object>> rows) {
        List<Map<String, Object>> out = new ArrayList<>(rows.size());
        for (Map<String, Object> row : rows) {
            Map<String, Object> mapped = new LinkedHashMap<>();
            for (Map.Entry<String, Object> cell : row.entrySet()) {
                String header = IMPORT_ALIASES.getOrDefault(aliasKey(cell.getKey()), cell.getKey());
                Object value = cell.getValue();
                if ("Montant".equals(header) && value instanceof String s) {
                    Double parsed = parseAmount(s);
                    if (parsed != null) value = parsed;
                }
                mapped.put(header, value);
            }
            out.add(mapped);
        }
        return out;
    }

    /** Montant texte : « 2,455,108 », « 139 474,44 », « 1.234,56 »… (même règle que l'écran). */
    static Double parseAmount(String raw) {
        String text = raw.replaceAll("[\\s\\u00A0\\u202F']", "").replaceAll("[^0-9.,+\\-]", "");
        if (text.isEmpty()) return null;
        int lastComma = text.lastIndexOf(',');
        int lastDot = text.lastIndexOf('.');
        if (lastComma >= 0 && lastDot >= 0) {
            text = lastComma > lastDot ? text.replace(".", "").replace(',', '.') : text.replace(",", "");
        } else if (lastComma >= 0) {
            text = text.matches("[-+]?\\d{1,3}(,\\d{3})+") ? text.replace(",", "") : text.replace(',', '.');
        } else if (text.matches("[-+]?\\d{1,3}(\\.\\d{3}){2,}")) {
            text = text.replace(".", "");
        }
        try {
            return Double.parseDouble(text);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * CSV « ; » (UTF-8, comme les extractions BigQuery du dossier surveillé) : colonnes du fichier
     * traité puis colonnes ajoutées (ENV, PAYS). « ; », guillemets et retours à la ligne des valeurs
     * sont remplacés par un espace.
     */
    public static String toCsv(List<String> headers, List<Map<String, Object>> rows) {
        LinkedHashSet<String> cols = new LinkedHashSet<>(headers);
        rows.forEach(r -> cols.addAll(r.keySet()));
        StringBuilder sb = new StringBuilder();
        sb.append(String.join(";", cols.stream().map(OpModelPipeline::csvCell).toList())).append('\n');
        for (Map<String, Object> row : rows) {
            boolean first = true;
            for (String col : cols) {
                if (!first) sb.append(';');
                first = false;
                sb.append(csvCell(text(row.get(col))));
            }
            sb.append('\n');
        }
        return sb.toString();
    }

    private static String csvCell(String v) {
        return v == null ? "" : v.replaceAll("[;\"\\r\\n]", " ").trim();
    }

    /** Classeur .xlsx (feuille « Operations ») : dates en cellules date, nombres en cellules numériques. */
    public static byte[] toXlsx(List<Map<String, Object>> rows) throws IOException {
        LinkedHashSet<String> headers = new LinkedHashSet<>();
        rows.forEach(r -> headers.addAll(r.keySet()));
        try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            Sheet sheet = wb.createSheet("Operations");
            CreationHelper helper = wb.getCreationHelper();
            CellStyle dateStyle = wb.createCellStyle();
            dateStyle.setDataFormat(helper.createDataFormat().getFormat("yyyy-mm-dd hh:mm:ss"));
            Row head = sheet.createRow(0);
            int c = 0;
            for (String h : headers) head.createCell(c++).setCellValue(h);
            int r = 1;
            for (Map<String, Object> row : rows) {
                Row line = sheet.createRow(r++);
                c = 0;
                for (String h : headers) {
                    Object v = row.get(h);
                    Cell cell = line.createCell(c++);
                    if (v instanceof Double d) {
                        cell.setCellValue(d);
                    } else if (v instanceof LocalDateTime t) {
                        cell.setCellValue(t);
                        cell.setCellStyle(dateStyle);
                    } else if (v != null) {
                        cell.setCellValue(v.toString());
                    }
                }
            }
            wb.write(out);
            return out.toByteArray();
        }
    }
}

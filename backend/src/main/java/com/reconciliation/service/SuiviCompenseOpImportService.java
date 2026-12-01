package com.reconciliation.service;

import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.util.CsvWorkbookReader;
import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.apache.poi.ss.usermodel.*;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Import et modele du suivi des compenses OP.
 *
 * <p>Les en-tetes sont reconnus par mots-cles (accents, casse, ponctuation et
 * texte entre parentheses ignores) : « Référence (Libellé Transactions) »,
 * « Mode de paiement » ou « Réseau » sont donc acceptes. La ligne d'en-tete est
 * recherchee dans les premieres lignes du fichier, et le separateur des CSV
 * (tabulation, point-virgule ou virgule) est detecte automatiquement.</p>
 */
@Service
public class SuiviCompenseOpImportService {

    /** Colonnes du modele, dans l'ordre d'affichage du tableau. */
    public static final String[] HEADERS = {
            "Date", "Pays", "Code agence", "Banque", "Compte bancaire", "Montant", "Mode de paiement",
            "Référence", "ID ticket", "Service", "Réseau"
    };

    /** Nombre minimum de colonnes reconnues pour considerer une ligne comme l'en-tete. */
    private static final int MIN_HEADER_FIELDS = 4;
    /** Nombre de lignes explorees a la recherche de l'en-tete. */
    private static final int HEADER_SEARCH_ROWS = 20;

    /**
     * Identifiant de l'entité compensée : « Code agence » et « Service » sont facultatifs et exclusifs.
     * Compense distributeur : le code agence est renseigné ; compense fournisseur : c'est le service.
     * Retourne donc le code agence s'il est présent, sinon le service (ou null si aucun des deux).
     */
    public static String agenceOuService(SuiviCompenseOpEntity e) {
        if (e == null) return null;
        String agence = e.getCodeAgence();
        if (agence != null && !agence.isBlank()) return agence;
        String service = e.getService();
        return service != null && !service.isBlank() ? service : null;
    }

    /**
     * Suffixe de référence par type d'opération, aligné sur les références générées pour les
     * opérations (OperationService) : compense = CP, appro = AP, cross-border = CB.
     */
    public static String referenceSuffix(String typeReference) {
        String type = typeReference == null ? "" : typeReference.trim().toUpperCase(Locale.ROOT);
        switch (type) {
            case "APPRO": return "AP";
            case "CROSS_BORDER": return "CB";
            default: return "CP";
        }
    }

    /** Préfixe commun des références d'une agence (ou service) pour un jour et un type : CODE-jjmmaaCP. */
    public static String referencePrefix(String agenceOuService, LocalDate date, String typeReference) {
        return agenceOuService.trim() + "-" + date.format(DateTimeFormatter.ofPattern("ddMMyy"))
                + referenceSuffix(typeReference);
    }

    /**
     * Référence suivante au format CODE-jjmmaa{CP|AP|CB}{n} (ex. GRACE-061126CP1) : n = plus grand
     * numéro déjà utilisé avec ce préfixe + 1, pour ne pas réutiliser un numéro après une suppression.
     */
    public static String nextReference(String agenceOuService, LocalDate date, String typeReference,
                                       Collection<String> existingReferences) {
        String prefix = referencePrefix(agenceOuService, date, typeReference);
        int max = 0;
        if (existingReferences != null) {
            for (String ref : existingReferences) {
                if (ref == null) continue;
                String r = ref.trim();
                if (r.length() <= prefix.length() || !r.regionMatches(true, 0, prefix, 0, prefix.length())) continue;
                String digits = r.substring(prefix.length());
                if (!digits.matches("\\d{1,6}")) continue;
                max = Math.max(max, Integer.parseInt(digits));
            }
        }
        return prefix + (max + 1);
    }

    /** Ligne lue dans une feuille : index (0-based) de la ligne Excel et entité correspondante. */
    public record ParsedRow(int rowIndex, SuiviCompenseOpEntity entity) {}

    /** Résultat de la lecture d'une feuille : index de la ligne d'en-tête et lignes de données non vides. */
    public record SheetParse(int headerRowIndex, List<ParsedRow> rows) {}

    public List<SuiviCompenseOpEntity> parse(MultipartFile file) throws Exception {
        String orig = file.getOriginalFilename();
        String filename = orig != null ? orig.toLowerCase() : "";
        try (InputStream is = file.getInputStream(); Workbook wb = createWorkbook(filename, is)) {
            Sheet sheet = wb.getSheetAt(0);
            List<SuiviCompenseOpEntity> out = new ArrayList<>();
            if (sheet == null) return out;
            for (ParsedRow row : parseSheet(sheet, 0).rows()) out.add(row.entity());
            return out;
        }
    }

    /**
     * Lit une feuille du suivi : recherche de la ligne d'en-tête, puis lecture des lignes situées
     * après {@code fromRowIndex} (exclu ; 0 ou moins = toutes les lignes après l'en-tête).
     *
     * @throws IllegalArgumentException si la ligne d'en-tête est introuvable
     */
    public SheetParse parseSheet(Sheet sheet, int fromRowIndex) {
        int headerIdx = findHeaderRow(sheet);
        if (headerIdx < 0) {
            throw new IllegalArgumentException(
                    "En-têtes introuvables : attendu Date, Code agence, Banque, Compte bancaire, Montant, Mode de paiement, Référence, ID ticket, Service, Réseau");
        }
        Map<String, Integer> idx = mapHeaders(sheet.getRow(headerIdx));
        List<ParsedRow> out = new ArrayList<>();
        for (int r = Math.max(headerIdx, fromRowIndex) + 1; r <= sheet.getLastRowNum(); r++) {
            Row row = sheet.getRow(r);
            if (row == null) continue;
            SuiviCompenseOpEntity e = new SuiviCompenseOpEntity();
            e.setDateOperation(getDate(row, idx.get("date")));
            e.setCodeAgence(getString(row, idx.get("code_agence")));
            e.setBanque(getString(row, idx.get("banque")));
            e.setCompteBancaire(getString(row, idx.get("compte_bancaire")));
            e.setMontant(getDouble(row, idx.get("montant")));
            e.setModePaiement(getString(row, idx.get("mode_paiement")));
            e.setReference(getString(row, idx.get("reference")));
            e.setIdTicket(getString(row, idx.get("id_ticket")));
            e.setService(getString(row, idx.get("service")));
            e.setReseau(getString(row, idx.get("reseau")));
            e.setPays(normalizePays(getString(row, idx.get("pays"))));
            if (isEmpty(e)) continue; // ignorer les lignes vides
            out.add(new ParsedRow(r, e));
        }
        return new SheetParse(headerIdx, out);
    }

    public byte[] generateTemplate() throws Exception {
        try (Workbook wb = new XSSFWorkbook()) {
            Sheet sheet = wb.createSheet("Suivi compense OP");
            Row h = sheet.createRow(0);
            for (int i = 0; i < HEADERS.length; i++) {
                Cell c = h.createCell(i, CellType.STRING);
                c.setCellValue(HEADERS[i]);
                sheet.setColumnWidth(i, 20 * 256);
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            wb.write(bos);
            return bos.toByteArray();
        }
    }

    private static boolean isEmpty(SuiviCompenseOpEntity e) {
        return e.getDateOperation() == null && e.getReference() == null && e.getMontant() == null
                && e.getBanque() == null && e.getIdTicket() == null;
    }

    private static Workbook createWorkbook(String filename, InputStream is) throws Exception {
        if (filename.endsWith(".xlsx") || filename.endsWith(".xlsm")) {
            return new XSSFWorkbook(is);
        } else if (filename.endsWith(".xls")) {
            return new HSSFWorkbook(is);
        } else if (filename.endsWith(".csv") || filename.endsWith(".txt") || filename.endsWith(".tsv")) {
            return CsvWorkbookReader.toWorkbook(is);
        }
        throw new IllegalArgumentException("Format non supporté: " + filename);
    }

    /** Premiere ligne (parmi les premieres) reconnaissant assez de colonnes du suivi. */
    private static int findHeaderRow(Sheet sheet) {
        int last = Math.min(sheet.getLastRowNum(), HEADER_SEARCH_ROWS);
        for (int r = 0; r <= last; r++) {
            Row row = sheet.getRow(r);
            if (row == null) continue;
            Set<String> found = new HashSet<>();
            for (int i = row.getFirstCellNum(); i >= 0 && i < row.getLastCellNum(); i++) {
                Cell c = row.getCell(i);
                if (c == null) continue;
                String field = fieldFor(normalize(c.toString()));
                if (field != null) found.add(field);
            }
            if (found.size() >= MIN_HEADER_FIELDS) return r;
        }
        return -1;
    }

    private static Map<String, Integer> mapHeaders(Row headerRow) {
        Map<String, Integer> map = new HashMap<>();
        if (headerRow == null) return map;
        for (int i = headerRow.getFirstCellNum(); i >= 0 && i < headerRow.getLastCellNum(); i++) {
            Cell c = headerRow.getCell(i);
            if (c == null) continue;
            String field = fieldFor(normalize(c.toString()));
            if (field != null) map.putIfAbsent(field, i);
        }
        return map;
    }

    /** Associe un en-tete normalise (mots separes par des espaces) a un champ du suivi. */
    static String fieldFor(String norm) {
        if (norm.isEmpty()) return null;
        if (norm.equals("pays") || norm.equals("code pays") || norm.equals("country") || norm.equals("country code")) {
            return "pays";
        }
        if (norm.contains("date")) return "date";
        if (norm.contains("agence") || norm.contains("agency")) return "code_agence";
        if (norm.contains("compte") || norm.contains("account")) return "compte_bancaire";
        if (norm.contains("banque") || norm.contains("bank")) return "banque";
        if (norm.contains("montant") || norm.contains("amount")) return "montant";
        if (norm.contains("mode") && norm.contains("paiement")) return "mode_paiement";
        if (norm.contains("payment") && (norm.contains("mode") || norm.contains("method"))) return "mode_paiement";
        if (norm.contains("reference")) return "reference";
        if (norm.contains("ticket")) return "id_ticket";
        if (norm.contains("service")) return "service";
        if (norm.contains("seau") || norm.contains("network")) return "reseau";
        return null;
    }

    /** Pays d'une ligne : majuscules, sans espaces superflus, 50 caractères au plus (null si vide). */
    public static String normalizePays(String raw) {
        if (raw == null) return null;
        String v = raw.replace('\u00A0', ' ').trim().toUpperCase(Locale.ROOT);
        if (v.isEmpty()) return null;
        return v.length() > 50 ? v.substring(0, 50) : v;
    }

    /** Minuscules, sans accents, ponctuation remplacee par des espaces. */
    static String normalize(String s) {
        if (s == null) return "";
        String n = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "");
        return n.toLowerCase().replaceAll("[^a-z0-9]+", " ").trim();
    }

    private static String getString(Row row, Integer col) {
        if (col == null) return null;
        Cell c = row.getCell(col);
        if (c == null) return null;
        String v;
        CellType type = c.getCellType() == CellType.FORMULA ? c.getCachedFormulaResultType() : c.getCellType();
        if (type == CellType.NUMERIC) {
            v = new BigDecimal(c.getNumericCellValue()).stripTrailingZeros().toPlainString();
        } else if (type == CellType.STRING) {
            // Formule : valeur calculée (et non le texte de la formule)
            v = c.getStringCellValue().replace(' ', ' ').trim();
        } else if (type == CellType.BLANK || type == CellType.ERROR) {
            return null;
        } else {
            v = c.toString().replace(' ', ' ').trim();
        }
        return v.isEmpty() ? null : v;
    }

    private static Double getDouble(Row row, Integer col) {
        if (col == null) return null;
        Cell c = row.getCell(col);
        if (c == null) return null;
        if (c.getCellType() == CellType.NUMERIC) return c.getNumericCellValue();
        if (c.getCellType() == CellType.FORMULA) {
            CellType cached = c.getCachedFormulaResultType();
            if (cached == CellType.NUMERIC) return c.getNumericCellValue();
            if (cached != CellType.STRING) return null;
            return parseAmountText(c.getStringCellValue());
        }
        return parseAmountText(c.toString());
    }

    /**
     * Montant saisi en texte : espaces de milliers (y compris insécables), virgule décimale ou
     * séparateurs de milliers « 2,000,000 » / « 2.000.000 » (même règle que l'import des opérations).
     */
    private static Double parseAmountText(String raw) {
        if (raw == null) return null;
        return OperationBancaireImportService.parseAmount(raw.replaceAll("[\\s\\u00A0\\u202F]", ""));
    }

    private static LocalDate getDate(Row row, Integer col) {
        if (col == null) return null;
        Cell c = row.getCell(col);
        if (c == null) return null;
        try {
            CellType type = c.getCellType() == CellType.FORMULA ? c.getCachedFormulaResultType() : c.getCellType();
            if (type == CellType.NUMERIC) {
                // Date Excel, avec ou sans format date reconnu (fichier issu du traitement automatique)
                if (DateUtil.isCellDateFormatted(c)) return c.getLocalDateTimeCellValue().toLocalDate();
                return fromExcelSerial(c.getNumericCellValue());
            }
            return parseDate(type == CellType.STRING ? c.getStringCellValue() : c.toString());
        } catch (Exception ignored) { }
        return null;
    }

    private static final java.util.regex.Pattern DATE_JMA =
            java.util.regex.Pattern.compile("^(\\d{1,2})[/.\\-](\\d{1,2})[/.\\-](\\d{2}|\\d{4})(?:[ T].*)?$");
    private static final java.util.regex.Pattern DATE_AMJ =
            java.util.regex.Pattern.compile("^(\\d{4})[/.\\-](\\d{1,2})[/.\\-](\\d{1,2})(?:[ T].*)?$");

    /**
     * Date saisie en texte : jj/mm/aaaa (ou jj-mm-aa, jj.mm.aaaa), aaaa-mm-jj, aaaammjj, éventuellement suivie
     * d'une heure, ou numéro de série Excel (« 46344 », « 46344.0 »). Espaces insécables ignorés.
     */
    static LocalDate parseDate(String raw) {
        if (raw == null) return null;
        String s = raw.replaceAll("[\u00A0\u202F\uFEFF]", " ").trim();
        if (s.isEmpty()) return null;
        try {
            java.util.regex.Matcher m = DATE_AMJ.matcher(s);
            if (m.matches()) {
                return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
            }
            m = DATE_JMA.matcher(s);
            if (m.matches()) {
                int annee = Integer.parseInt(m.group(3));
                if (m.group(3).length() == 2) annee += 2000;
                return LocalDate.of(annee, Integer.parseInt(m.group(2)), Integer.parseInt(m.group(1)));
            }
            if (s.matches("\\d{8}")) return LocalDate.parse(s, DateTimeFormatter.BASIC_ISO_DATE);
            if (s.matches("\\d{5}(?:[.,]\\d+)?")) return fromExcelSerial(Double.parseDouble(s.replace(',', '.')));
        } catch (Exception ignored) { }
        return null;
    }

    /** Numéro de série Excel (jours depuis le 30/12/1899), limité aux années 1955 à 2119. */
    private static LocalDate fromExcelSerial(double serial) {
        if (serial < 20000 || serial > 80000) return null;
        return LocalDate.of(1899, 12, 30).plusDays((long) Math.floor(serial));
    }
}

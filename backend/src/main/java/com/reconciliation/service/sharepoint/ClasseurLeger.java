package com.reconciliation.service.sharepoint;

import org.apache.poi.EmptyFileException;
import org.apache.poi.ooxml.util.SAXHelper;
import org.apache.poi.openxml4j.exceptions.OpenXML4JException;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.openxml4j.opc.PackageAccess;
import org.apache.poi.poifs.filesystem.FileMagic;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.FormulaError;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.usermodel.WorkbookFactory;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.eventusermodel.ReadOnlySharedStringsTable;
import org.apache.poi.xssf.eventusermodel.XSSFReader;
import org.apache.poi.xssf.model.StylesTable;
import org.apache.poi.xssf.streaming.SXSSFWorkbook;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.XMLReader;
import org.xml.sax.helpers.DefaultHandler;

import javax.xml.parsers.ParserConfigurationException;
import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

/**
 * Lecture économe d'un classeur Excel téléchargé de SharePoint.
 *
 * <p>{@code new XSSFWorkbook(...)} décompresse et construit en mémoire toutes les feuilles du
 * classeur (objets XmlBeans) : un suivi de compense de plusieurs feuilles occupe ainsi plus d'un
 * Go et faisait tomber le serveur en {@code OutOfMemoryError} pendant la synchronisation.</p>
 *
 * <p>Ici, pour un .xlsx / .xlsm, le fichier est ouvert sur disque et seules les feuilles retenues
 * sont lues en flux (SAX) dans un classeur léger (SXSSF sans fenêtre : cellules simples, sans
 * XmlBeans). Les types sont conservés (nombre et son format, date, texte, booléen, erreur ; valeur
 * en cache pour une formule), si bien que les lectures existantes ({@code Sheet} / {@code Cell})
 * restent inchangées. Un .xls est lu par POI depuis le fichier.</p>
 */
public final class ClasseurLeger implements AutoCloseable {

    private final Workbook classeur;

    private ClasseurLeger(Workbook classeur) {
        this.classeur = classeur;
    }

    /** Classeur ne contenant que les feuilles lues. */
    public Workbook classeur() {
        return classeur;
    }

    /** Ne lit que la première feuille. */
    public static ClasseurLeger premiereFeuille(Path fichier) throws IOException {
        return ouvrir(fichier, noms -> noms.isEmpty() ? List.of() : List.of(noms.get(0)));
    }

    /**
     * Ouvre le classeur en ne lisant que les feuilles retenues par {@code choix}, qui reçoit les noms
     * de toutes les feuilles (ordre du classeur) et renvoie ceux à lire.
     */
    public static ClasseurLeger ouvrir(Path fichier, Function<List<String>, Collection<String>> choix) throws IOException {
        FileMagic magie;
        try (InputStream in = new BufferedInputStream(Files.newInputStream(fichier))) {
            magie = FileMagic.valueOf(in);
        } catch (EmptyFileException e) {
            throw new IOException("Fichier Excel vide.", e);
        }
        if (magie == FileMagic.OOXML) {
            return new ClasseurLeger(lireXlsx(fichier, choix));
        }
        // .xls (OLE2) : lecture POI depuis le fichier, en lecture seule
        try {
            return new ClasseurLeger(WorkbookFactory.create(fichier.toFile(), null, true));
        } catch (RuntimeException e) {
            throw new IOException("Fichier Excel illisible : " + e.getMessage(), e);
        }
    }

    @Override
    public void close() throws IOException {
        if (classeur instanceof SXSSFWorkbook s) {
            s.dispose(); // supprime les fichiers temporaires des feuilles
        }
        classeur.close();
    }

    // ------------------------------------------------------------------ .xlsx

    private static Workbook lireXlsx(Path fichier, Function<List<String>, Collection<String>> choix) throws IOException {
        OPCPackage paquet;
        try {
            paquet = OPCPackage.open(fichier.toFile(), PackageAccess.READ);
        } catch (OpenXML4JException | RuntimeException e) {
            throw new IOException("Fichier Excel illisible (format .xlsx attendu) : " + e.getMessage(), e);
        }
        // Fenêtre illimitée : toutes les lignes restent lisibles (getRow, getLastRowNum)
        SXSSFWorkbook cible = new SXSSFWorkbook(null, -1, false, false);
        boolean ok = false;
        try {
            XSSFReader lecteur = new XSSFReader(paquet);
            if (date1904(lecteur)) {
                cible.getXSSFWorkbook().getCTWorkbook().addNewWorkbookPr().setDate1904(true);
            }
            List<String> noms = new ArrayList<>();
            XSSFReader.SheetIterator it = (XSSFReader.SheetIterator) lecteur.getSheetsData();
            while (it.hasNext()) {
                try (InputStream ignored = it.next()) {
                    noms.add(it.getSheetName());
                }
            }
            Set<String> voulues = new HashSet<>(choix.apply(List.copyOf(noms)));
            if (!voulues.isEmpty()) {
                ReadOnlySharedStringsTable chaines = new ReadOnlySharedStringsTable(paquet, false);
                StylesTable styles = lecteur.getStylesTable();
                Map<String, CellStyle> formats = new HashMap<>();
                it = (XSSFReader.SheetIterator) lecteur.getSheetsData();
                while (it.hasNext()) {
                    try (InputStream flux = it.next()) {
                        String nom = it.getSheetName();
                        if (!voulues.contains(nom)) continue;
                        Sheet feuille = cible.createSheet(nom);
                        XMLReader xml = SAXHelper.newXMLReader();
                        xml.setContentHandler(new Copieur(feuille, chaines, styles, formats, cible));
                        xml.parse(new InputSource(flux));
                    }
                }
            }
            ok = true;
            return cible;
        } catch (OpenXML4JException | SAXException | ParserConfigurationException e) {
            throw new IOException("Fichier Excel illisible : " + e.getMessage(), e);
        } finally {
            paquet.revert(); // lecture seule : fermé sans sauvegarde
            if (!ok) {
                cible.dispose();
                cible.close();
            }
        }
    }

    /** Calendrier 1904 déclaré par le classeur (workbookPr/@date1904). */
    private static boolean date1904(XSSFReader lecteur) throws IOException, OpenXML4JException,
            SAXException, ParserConfigurationException {
        boolean[] trouve = {false};
        try (InputStream wb = lecteur.getWorkbookData()) {
            XMLReader xml = SAXHelper.newXMLReader();
            xml.setContentHandler(new DefaultHandler() {
                @Override
                public void startElement(String uri, String localName, String qName, Attributes a) {
                    if ("workbookPr".equals(local(localName, qName))) {
                        String v = a.getValue("date1904");
                        trouve[0] = "1".equals(v) || "true".equalsIgnoreCase(v);
                    }
                }
            });
            xml.parse(new InputSource(wb));
        }
        return trouve[0];
    }

    private static String local(String localName, String qName) {
        if (localName != null && !localName.isEmpty()) return localName;
        int i = qName.indexOf(':');
        return i < 0 ? qName : qName.substring(i + 1);
    }

    /** Recopie les cellules d'une feuille (XML SpreadsheetML) dans la feuille légère. */
    private static final class Copieur extends DefaultHandler {
        private final Sheet feuille;
        private final ReadOnlySharedStringsTable chaines;
        private final StylesTable styles;
        private final Map<String, CellStyle> formats;
        private final Workbook cible;

        private Row ligne;
        private int numLigne = -1;
        private int numColonne = -1;
        private String type;
        private int style = -1;
        private boolean dansValeur;
        private boolean dansTexteEnLigne;
        private final StringBuilder valeur = new StringBuilder();

        Copieur(Sheet feuille, ReadOnlySharedStringsTable chaines, StylesTable styles,
                Map<String, CellStyle> formats, Workbook cible) {
            this.feuille = feuille;
            this.chaines = chaines;
            this.styles = styles;
            this.formats = formats;
            this.cible = cible;
        }

        @Override
        public void startElement(String uri, String localName, String qName, Attributes a) {
            switch (local(localName, qName)) {
                case "row" -> {
                    String r = a.getValue("r");
                    numLigne = r != null ? Integer.parseInt(r) - 1 : numLigne + 1;
                    numColonne = -1;
                    ligne = null;
                }
                case "c" -> {
                    String ref = a.getValue("r");
                    numColonne = ref != null ? new CellReference(ref).getCol() : numColonne + 1;
                    type = a.getValue("t");
                    String s = a.getValue("s");
                    style = s == null ? -1 : Integer.parseInt(s);
                    valeur.setLength(0);
                }
                case "v" -> dansValeur = true;
                case "t" -> {
                    if ("inlineStr".equals(type)) dansTexteEnLigne = true;
                }
                default -> { }
            }
        }

        @Override
        public void characters(char[] ch, int start, int length) {
            if (dansValeur || dansTexteEnLigne) valeur.append(ch, start, length);
        }

        @Override
        public void endElement(String uri, String localName, String qName) {
            switch (local(localName, qName)) {
                case "v" -> dansValeur = false;
                case "t" -> dansTexteEnLigne = false;
                case "c" -> ecrireCellule();
                default -> { }
            }
        }

        private void ecrireCellule() {
            String v = valeur.toString();
            if (v.isEmpty() || numLigne < 0 || numColonne < 0) return;
            if (ligne == null) {
                ligne = feuille.getRow(numLigne);
                if (ligne == null) ligne = feuille.createRow(numLigne);
            }
            Cell cell;
            try {
                if (type == null || "n".equals(type)) {
                    double d = Double.parseDouble(v);
                    cell = ligne.createCell(numColonne);
                    cell.setCellValue(d);
                    CellStyle cs = formatNumerique();
                    if (cs != null) cell.setCellStyle(cs);
                    return;
                }
            } catch (NumberFormatException e) {
                // valeur numérique illisible : gardée en texte
            }
            cell = ligne.createCell(numColonne);
            switch (type == null ? "" : type) {
                case "s" -> cell.setCellValue(chaines.getItemAt(Integer.parseInt(v.trim())).getString());
                case "b" -> cell.setCellValue("1".equals(v.trim()) || "true".equalsIgnoreCase(v.trim()));
                case "e" -> {
                    try {
                        cell.setCellErrorValue(FormulaError.forString(v.trim()).getCode());
                    } catch (IllegalArgumentException e) {
                        cell.setCellValue(v);
                    }
                }
                default -> cell.setCellValue(v); // str (résultat texte d'une formule), inlineStr, d
            }
        }

        /** Style portant le format numérique de la cellule source (dates comprises), null pour « General ». */
        private CellStyle formatNumerique() {
            if (style < 0 || styles == null || style >= styles.getNumCellStyles()) return null;
            XSSFCellStyle source = styles.getStyleAt(style);
            if (source == null) return null;
            String format = source.getDataFormatString();
            if (format == null || format.isEmpty() || "General".equalsIgnoreCase(format)) return null;
            return formats.computeIfAbsent(format, f -> {
                CellStyle cs = cible.createCellStyle();
                cs.setDataFormat(cible.createDataFormat().getFormat(f));
                return cs;
            });
        }
    }
}

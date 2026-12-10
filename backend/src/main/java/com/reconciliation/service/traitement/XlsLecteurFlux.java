package com.reconciliation.service.traitement;

import org.apache.poi.hssf.eventusermodel.FormatTrackingHSSFListener;
import org.apache.poi.hssf.eventusermodel.HSSFEventFactory;
import org.apache.poi.hssf.eventusermodel.HSSFListener;
import org.apache.poi.hssf.eventusermodel.HSSFRequest;
import org.apache.poi.hssf.record.BOFRecord;
import org.apache.poi.hssf.record.BoolErrRecord;
import org.apache.poi.hssf.record.CellValueRecordInterface;
import org.apache.poi.hssf.record.EOFRecord;
import org.apache.poi.hssf.record.FormulaRecord;
import org.apache.poi.hssf.record.LabelRecord;
import org.apache.poi.hssf.record.LabelSSTRecord;
import org.apache.poi.hssf.record.NumberRecord;
import org.apache.poi.hssf.record.RKRecord;
import org.apache.poi.hssf.record.Record;
import org.apache.poi.hssf.record.SSTRecord;
import org.apache.poi.hssf.record.StringRecord;
import org.apache.poi.poifs.filesystem.POIFSFileSystem;
import org.apache.poi.ss.usermodel.FormulaError;

import javax.xml.XMLConstants;
import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamConstants;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * Lecteur en flux des fichiers portant l'extension {@code .xls}.
 *
 * <p>Beaucoup d'exports « .xls » (rapports d'opérateurs, ex. {@code Daily-ChannelUserTransactionReport})
 * ne sont pas de vrais classeurs Excel 97-2003 : le contenu réel est détecté sur les premiers octets.</p>
 * <ul>
 *   <li>classeur binaire Excel 97-2003 (OLE2) : lecture événementielle HSSF de la première feuille,
 *       valeurs formatées comme dans Excel ;</li>
 *   <li>classeur .xlsx renommé (zip) : {@link ExcelLecteurFlux} ;</li>
 *   <li>XML Excel 2003 (SpreadsheetML) : première feuille ;</li>
 *   <li>page HTML contenant un tableau : lignes {@code <tr>} / cellules {@code <td>}, {@code <th>} ;</li>
 *   <li>sinon texte délimité (TAB, ;, , ou |) : {@link CsvLecteurFlux}.</li>
 * </ul>
 */
public final class XlsLecteurFlux {

    private static final int TAILLE_SONDE = 8192;
    private static final byte[] SIGNATURE_OLE2 = {(byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0,
            (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1};

    private XlsLecteurFlux() {
    }

    public static void lire(InputStream source, Consumer<List<String>> consommateur) throws IOException {
        BufferedInputStream entree = new BufferedInputStream(source, TAILLE_SONDE * 2);
        entree.mark(TAILLE_SONDE);
        byte[] sonde = entree.readNBytes(TAILLE_SONDE);
        entree.reset();

        if (commencePar(sonde, SIGNATURE_OLE2)) {
            lireBinaire(entree, consommateur);
            return;
        }
        if (sonde.length >= 2 && sonde[0] == 'P' && sonde[1] == 'K') {
            ExcelLecteurFlux.lire(entree, consommateur);
            return;
        }
        Charset encodage = encodage(sonde);
        String debut = new String(sonde, encodage).replace("\uFEFF", "").stripLeading().toLowerCase(Locale.ROOT);
        Reader texte = new BufferedReader(new InputStreamReader(entree, encodage));
        sauterBom(texte);
        if (debut.contains("urn:schemas-microsoft-com:office:spreadsheet")) {
            lireSpreadsheetMl(texte, consommateur);
        } else if (debut.startsWith("<") && (debut.contains("<table") || debut.contains("<html"))) {
            lireHtml(texte, consommateur);
        } else {
            CsvLecteurFlux.lire(texte, consommateur);
        }
    }

    // ------------------------------------------------------------------
    // Détection
    // ------------------------------------------------------------------

    private static boolean commencePar(byte[] donnees, byte[] prefixe) {
        if (donnees.length < prefixe.length) {
            return false;
        }
        for (int i = 0; i < prefixe.length; i++) {
            if (donnees[i] != prefixe[i]) {
                return false;
            }
        }
        return true;
    }

    /** UTF-16 (BOM ou octets nuls alternés, ex. « Texte Unicode » d'Excel), sinon UTF-8. */
    static Charset encodage(byte[] sonde) {
        if (sonde.length >= 2) {
            int b0 = sonde[0] & 0xFF;
            int b1 = sonde[1] & 0xFF;
            if (b0 == 0xFF && b1 == 0xFE) {
                return StandardCharsets.UTF_16LE;
            }
            if (b0 == 0xFE && b1 == 0xFF) {
                return StandardCharsets.UTF_16BE;
            }
            if (b0 != 0 && b1 == 0) {
                return StandardCharsets.UTF_16LE;
            }
            if (b0 == 0 && b1 != 0) {
                return StandardCharsets.UTF_16BE;
            }
        }
        return StandardCharsets.UTF_8;
    }

    private static void sauterBom(Reader lecteur) throws IOException {
        lecteur.mark(1);
        if (lecteur.read() != '\uFEFF') {
            lecteur.reset();
        }
    }

    // ------------------------------------------------------------------
    // Excel 97-2003 binaire (HSSF événementiel)
    // ------------------------------------------------------------------

    private static void lireBinaire(InputStream entree, Consumer<List<String>> consommateur) throws IOException {
        POIFSFileSystem fs;
        try {
            fs = new POIFSFileSystem(entree);
        } catch (IOException | RuntimeException e) {
            throw new IOException("Fichier Excel illisible (.xls) : " + e.getMessage(), e);
        }
        try (fs) {
            LecteurHssf lecteur = new LecteurHssf(consommateur);
            HSSFRequest requete = new HSSFRequest();
            requete.addListenerForAllRecords(lecteur.formats);
            new HSSFEventFactory().processWorkbookEvents(requete, fs);
            lecteur.terminer();
        } catch (org.apache.poi.hssf.OldExcelFormatException e) {
            throw new IllegalArgumentException("Ce fichier .xls est au format Excel 5.0/95, trop ancien : "
                    + "enregistrez-le au format .xlsx ou CSV.", e);
        } catch (RuntimeException e) {
            if (e instanceof IllegalArgumentException) {
                throw e;
            }
            throw new IOException("Fichier Excel illisible (.xls) : " + e.getMessage(), e);
        }
    }

    /**
     * Assemble les cellules de la première feuille. Dans un .xls, les enregistrements de cellules
     * sont triés par ligne puis par colonne : une ligne est transmise dès que la suivante commence.
     */
    private static final class LecteurHssf implements HSSFListener {
        private final Consumer<List<String>> sortie;
        private final FormatTrackingHSSFListener formats = new FormatTrackingHSSFListener(this);

        private SSTRecord chaines;
        private int feuille = -1;
        private boolean dansPremiereFeuille;
        private int rangeeCourante = -1;
        private List<String> ligne = new ArrayList<>();
        private FormulaRecord formulePendante;

        LecteurHssf(Consumer<List<String>> sortie) {
            this.sortie = sortie;
        }

        @Override
        public void processRecord(Record record) {
            if (record instanceof SSTRecord sst) {
                chaines = sst;
            } else if (record instanceof BOFRecord bof && bof.getType() == BOFRecord.TYPE_WORKSHEET) {
                feuille++;
                dansPremiereFeuille = feuille == 0;
            } else if (record instanceof EOFRecord && dansPremiereFeuille) {
                terminer();
                dansPremiereFeuille = false;
            } else if (!dansPremiereFeuille) {
                // globaux du classeur, autres feuilles : ignorés
            } else if (record instanceof NumberRecord n) {
                poser(n.getRow(), n.getColumn(), formats.formatNumberDateCell(n));
            } else if (record instanceof RKRecord rk) {
                poser(rk.getRow(), rk.getColumn(), nombre(rk.getRKNumber()));
            } else if (record instanceof LabelSSTRecord l) {
                poser(l.getRow(), l.getColumn(), chaines == null ? "" : chaines.getString(l.getSSTIndex()).getString());
            } else if (record instanceof LabelRecord l) {
                poser(l.getRow(), l.getColumn(), l.getValue());
            } else if (record instanceof BoolErrRecord be) {
                poser(be.getRow(), be.getColumn(), be.isBoolean()
                        ? (be.getBooleanValue() ? "TRUE" : "FALSE")
                        : FormulaError.forInt(be.getErrorValue()).getString());
            } else if (record instanceof FormulaRecord f) {
                if (f.hasCachedResultString()) {
                    formulePendante = f;
                } else {
                    poser(f.getRow(), f.getColumn(), formats.formatNumberDateCell(f));
                }
            } else if (record instanceof StringRecord s && formulePendante != null) {
                poser(formulePendante.getRow(), formulePendante.getColumn(), s.getString());
                formulePendante = null;
            }
        }

        private void poser(int rangee, int colonne, String valeur) {
            if (rangee != rangeeCourante) {
                emettre();
                rangeeCourante = rangee;
            }
            while (ligne.size() < colonne) {
                ligne.add("");
            }
            String v = valeur == null ? "" : valeur;
            if (ligne.size() == colonne) {
                ligne.add(v);
            } else {
                ligne.set(colonne, v);
            }
        }

        private void emettre() {
            if (!ligne.isEmpty()) {
                sortie.accept(ligne);
                ligne = new ArrayList<>();
            }
        }

        void terminer() {
            emettre();
        }

        private static String nombre(double valeur) {
            return valeur == Math.rint(valeur) && Math.abs(valeur) < 1e15
                    ? Long.toString((long) valeur)
                    : Double.toString(valeur);
        }
    }

    // ------------------------------------------------------------------
    // XML Excel 2003 (SpreadsheetML)
    // ------------------------------------------------------------------

    private static void lireSpreadsheetMl(Reader texte, Consumer<List<String>> consommateur) throws IOException {
        XMLInputFactory fabrique = XMLInputFactory.newFactory();
        fabrique.setProperty(XMLInputFactory.SUPPORT_DTD, false);
        fabrique.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES, false);
        try {
            fabrique.setProperty(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        } catch (IllegalArgumentException ignore) {
            // propriété non prise en charge par l'implémentation : DTD déjà désactivée
        }
        try {
            XMLStreamReader xml = fabrique.createXMLStreamReader(texte);
            int feuilles = 0;
            List<String> ligne = null;
            StringBuilder donnee = null;
            int colonne = 0;
            while (xml.hasNext()) {
                int evenement = xml.next();
                if (evenement == XMLStreamConstants.START_ELEMENT) {
                    String nom = xml.getLocalName();
                    if ("Worksheet".equals(nom)) {
                        feuilles++;
                    } else if (feuilles == 1 && "Row".equals(nom)) {
                        ligne = new ArrayList<>();
                        colonne = 0;
                    } else if (ligne != null && "Cell".equals(nom)) {
                        String index = attribut(xml, "Index");
                        if (index != null) {
                            colonne = Integer.parseInt(index.trim()) - 1;
                        }
                        while (ligne.size() < colonne) {
                            ligne.add("");
                        }
                    } else if (ligne != null && "Data".equals(nom)) {
                        donnee = new StringBuilder();
                    }
                } else if (evenement == XMLStreamConstants.CHARACTERS || evenement == XMLStreamConstants.CDATA) {
                    if (donnee != null) {
                        donnee.append(xml.getText());
                    }
                } else if (evenement == XMLStreamConstants.END_ELEMENT) {
                    String nom = xml.getLocalName();
                    if ("Data".equals(nom) && donnee != null && ligne != null) {
                        if (ligne.size() == colonne) {
                            ligne.add(donnee.toString());
                        } else {
                            ligne.set(colonne, donnee.toString());
                        }
                        donnee = null;
                    } else if ("Cell".equals(nom) && ligne != null) {
                        colonne++;
                    } else if ("Row".equals(nom) && ligne != null) {
                        if (!ligne.isEmpty()) {
                            consommateur.accept(ligne);
                        }
                        ligne = null;
                    } else if ("Worksheet".equals(nom) && feuilles == 1) {
                        return;
                    }
                }
            }
        } catch (XMLStreamException | NumberFormatException e) {
            throw new IOException("Fichier .xls (XML Excel 2003) illisible : " + e.getMessage(), e);
        }
    }

    private static String attribut(XMLStreamReader xml, String nomLocal) {
        for (int i = 0; i < xml.getAttributeCount(); i++) {
            if (nomLocal.equals(xml.getAttributeLocalName(i))) {
                return xml.getAttributeValue(i);
            }
        }
        return null;
    }

    // ------------------------------------------------------------------
    // HTML (tableau enregistré avec l'extension .xls)
    // ------------------------------------------------------------------

    /**
     * Parcourt le HTML caractère par caractère : seules les balises {@code tr}, {@code td}, {@code th}
     * et {@code br} sont interprétées ; le contenu de {@code script} / {@code style} est ignoré.
     */
    static void lireHtml(Reader texte, Consumer<List<String>> consommateur) throws IOException {
        List<String> ligne = null;
        StringBuilder cellule = null;
        int etendue = 1;
        boolean ignorer = false;
        int c;
        while ((c = texte.read()) != -1) {
            if (c != '<') {
                if (cellule != null && !ignorer) {
                    cellule.append((char) c);
                }
                continue;
            }
            String balise = lireBalise(texte);
            String nom = nomBalise(balise);
            boolean fermante = balise.startsWith("/");
            switch (nom) {
                case "script", "style" -> ignorer = !fermante;
                case "tr" -> {
                    if (cellule != null && ligne != null) {
                        ajouterCellule(ligne, cellule, etendue);
                        cellule = null;
                    }
                    if (ligne != null && !ligne.isEmpty()) {
                        consommateur.accept(ligne);
                    }
                    ligne = fermante ? null : new ArrayList<>();
                }
                case "td", "th" -> {
                    if (cellule != null && ligne != null) {
                        ajouterCellule(ligne, cellule, etendue);
                    }
                    cellule = null;
                    if (!fermante) {
                        if (ligne == null) {
                            ligne = new ArrayList<>();
                        }
                        cellule = new StringBuilder();
                        etendue = colspan(balise);
                    }
                }
                case "br", "p", "div" -> {
                    if (cellule != null && !ignorer && cellule.length() > 0) {
                        cellule.append(' ');
                    }
                }
                case "table" -> {
                    if (fermante) {
                        if (cellule != null && ligne != null) {
                            ajouterCellule(ligne, cellule, etendue);
                        }
                        cellule = null;
                        if (ligne != null && !ligne.isEmpty()) {
                            consommateur.accept(ligne);
                        }
                        ligne = null;
                    }
                }
                default -> {
                    // autre balise : ignorée
                }
            }
        }
        if (cellule != null && ligne != null) {
            ajouterCellule(ligne, cellule, etendue);
        }
        if (ligne != null && !ligne.isEmpty()) {
            consommateur.accept(ligne);
        }
    }

    /** Ajoute la cellule, puis une cellule vide par colonne fusionnée (colspan) pour garder l'alignement. */
    private static void ajouterCellule(List<String> ligne, StringBuilder cellule, int etendue) {
        ligne.add(nettoyerCellule(cellule));
        for (int i = 1; i < etendue; i++) {
            ligne.add("");
        }
    }

    /** Lit le contenu d'une balise jusqu'au {@code >} (hors guillemets), commentaires inclus. */
    private static String lireBalise(Reader texte) throws IOException {
        StringBuilder balise = new StringBuilder();
        char guillemet = 0;
        int c;
        while ((c = texte.read()) != -1) {
            char ch = (char) c;
            if (guillemet != 0) {
                if (ch == guillemet) {
                    guillemet = 0;
                }
            } else if (ch == '"' || ch == '\'') {
                if (!balise.toString().startsWith("!")) {
                    guillemet = ch;
                }
            } else if (ch == '>') {
                String b = balise.toString();
                if (!b.startsWith("!--") || b.endsWith("--")) {
                    return b;
                }
            }
            balise.append(ch);
        }
        return balise.toString();
    }

    private static String nomBalise(String balise) {
        int debut = balise.startsWith("/") ? 1 : 0;
        int fin = debut;
        while (fin < balise.length() && Character.isLetterOrDigit(balise.charAt(fin))) {
            fin++;
        }
        return balise.substring(debut, fin).toLowerCase(Locale.ROOT);
    }

    private static int colspan(String balise) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("colspan\\s*=\\s*[\"']?(\\d+)", java.util.regex.Pattern.CASE_INSENSITIVE)
                .matcher(balise);
        if (m.find()) {
            try {
                return Math.max(1, Math.min(Integer.parseInt(m.group(1)), 1000));
            } catch (NumberFormatException ignore) {
                return 1;
            }
        }
        return 1;
    }

    private static String nettoyerCellule(StringBuilder brut) {
        return decoderEntites(brut.toString()).replace('\u00A0', ' ').replaceAll("\\s+", " ").trim();
    }

    static String decoderEntites(String s) {
        if (s.indexOf('&') < 0) {
            return s;
        }
        StringBuilder sortie = new StringBuilder(s.length());
        int i = 0;
        while (i < s.length()) {
            char ch = s.charAt(i);
            int fin = ch == '&' ? s.indexOf(';', i) : -1;
            if (fin > i && fin - i <= 10) {
                String entite = s.substring(i + 1, fin);
                String remplacement = entite(entite);
                if (remplacement != null) {
                    sortie.append(remplacement);
                    i = fin + 1;
                    continue;
                }
            }
            sortie.append(ch);
            i++;
        }
        return sortie.toString();
    }

    private static String entite(String nom) {
        switch (nom.toLowerCase(Locale.ROOT)) {
            case "amp": return "&";
            case "lt": return "<";
            case "gt": return ">";
            case "quot": return "\"";
            case "apos": return "'";
            case "nbsp": return " ";
            default:
                break;
        }
        try {
            if (nom.startsWith("#x") || nom.startsWith("#X")) {
                return new String(Character.toChars(Integer.parseInt(nom.substring(2), 16)));
            }
            if (nom.startsWith("#")) {
                return new String(Character.toChars(Integer.parseInt(nom.substring(1))));
            }
        } catch (IllegalArgumentException ignore) {
            return null;
        }
        return null;
    }
}

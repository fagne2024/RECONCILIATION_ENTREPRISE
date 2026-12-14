package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import org.apache.poi.ss.usermodel.BorderStyle;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.ComparisonOperator;
import org.apache.poi.ss.usermodel.ConditionalFormattingRule;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.usermodel.PrintSetup;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.SheetConditionalFormatting;
import org.apache.poi.ss.usermodel.VerticalAlignment;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFFormulaEvaluator;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Rapport BO vs Partenaire au format « présentation » (Excel) : onglets Rapport, Synthèse, Infos.
 * Modèle : {@code docs/Rapport-BO-vs-Partenaire-Gabon-20261207-20261213-presentation.xlsx}
 * (dépôt reconciliation-app).
 *
 * <p>Les lignes de service reprennent les chiffres du moteur de réconciliation tels quels (écarts Q / R
 * compris). Les totaux et toute la Synthèse sont des FORMULES Excel, jamais des valeurs calculées ici ;
 * leurs valeurs en cache sont calculées par le moteur de formules de POI à l'écriture, pour les
 * lecteurs qui n'en recalculent pas (aperçu de pièce jointe).</p>
 */
public final class RapportBoPartenaireExcel {

    public static final String ONGLET_RAPPORT = "Rapport";
    public static final String ONGLET_SYNTHESE = "Synthèse";
    public static final String ONGLET_INFOS = "Infos";
    public static final String MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    /** Première ligne de service (1-based, ligne 5 d'Excel). */
    static final int PREMIERE_LIGNE = 5;

    private static final String POLICE = "Arial";
    private static final String FMT_ENTIER = "#,##0;-#,##0;\"-\"";
    private static final String FMT_TAUX = "0.00;-0.00;\"-\"";
    private static final String FMT_POURCENT_SYNTHESE = "0.0000;-0.0000;\"-\"";
    private static final String NON_RENSEIGNE = "Non renseigné";

    private static final String BLEU_MARINE = "1F3864";
    private static final String GRIS_LIGNE = "F2F2F2";
    private static final String BLEU_TOTAL = "D9E1F2";
    private static final String GRIS_TEXTE = "595959";
    private static final String ROUGE_FOND = "FFC7CE";
    private static final String ROUGE_TEXTE = "9C0006";

    private static final String[] EN_TETES = {
        "Type ligne", "Service", "Traitement", "Statut",
        "Transactions BO", "Volume BO", "Partenaire Nombre", "Partenaire Volume",
        "Décalage J-1 BO Nombre", "Décalage J-1 BO Volume", "Décalage J-1 Partenaire Nombre", "Décalage J-1 Partenaire Volume",
        "Décalage J+1 BO Nombre", "Décalage J+1 BO Volume", "Décalage J+1 Partenaire Nombre", "Décalage J+1 Partenaire Volume",
        "Écart Nombre", "Écart Volume", "Taux volume (%)"
    };
    private static final int[] LARGEURS = {11, 30, 12, 19, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 13};

    /** Bandeaux de la ligne 3 : première colonne, dernière colonne (0-based), libellé, couleur. */
    private static final Object[][] BANDEAUX = {
        {0, 3, "Périmètre", BLEU_MARINE},
        {4, 7, "Transactions du jour", "2F5597"},
        {8, 11, "Décalage J-1", "2E75B6"},
        {12, 15, "Décalage J+1", "5B9BD5"},
        {16, 17, "Écart après ajustement J±1", "C00000"},
        {18, 18, "Taux", "7F7F7F"}
    };

    private static final DateTimeFormatter FR = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private final XSSFWorkbook wb = new XSSFWorkbook();
    private final Map<String, XSSFCellStyle> styles = new HashMap<>();

    private RapportBoPartenaireExcel() {
        wb.getFontAt(0).setFontName(POLICE);
    }

    /** Classeur .xlsx du rapport ; {@code utilisateur} est affiché dans l'onglet Infos. */
    public static byte[] generer(RapportBoPartenaireEnvoiRequest req, String utilisateur) {
        RapportBoPartenaireExcel x = new RapportBoPartenaireExcel();
        try (XSSFWorkbook wb = x.wb; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            int ligneTotal = x.ongletRapport(req);
            x.ongletSynthese(req, ligneTotal);
            x.ongletInfos(req, utilisateur);
            XSSFFormulaEvaluator.evaluateAllFormulaCells(wb);
            wb.setForceFormulaRecalculation(true);
            wb.write(out);
            return out.toByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException("Génération Excel du rapport impossible : " + e.getMessage(), e);
        }
    }

    // ------------------------------------------------------------------ onglet Rapport

    /** Renvoie le numéro (1-based) de la ligne de total. */
    private int ongletRapport(RapportBoPartenaireEnvoiRequest req) {
        XSSFSheet sh = wb.createSheet(ONGLET_RAPPORT);
        titre(sh, "Rapport de réconciliation — Transactions BO vs Partenaire", sousTitre(req));

        Row bandeau = sh.createRow(2);
        bandeau.setHeightInPoints(22);
        for (Object[] b : BANDEAUX) {
            int c0 = (int) b[0], c1 = (int) b[1];
            XSSFCellStyle st = style("bandeau-" + b[3], () -> enTete((String) b[3]));
            for (int c = c0; c <= c1; c++) {
                bandeau.createCell(c).setCellStyle(st);
            }
            bandeau.getCell(c0).setCellValue((String) b[2]);
            if (c1 > c0) {
                sh.addMergedRegion(new CellRangeAddress(2, 2, c0, c1));
            }
        }

        Row entetes = sh.createRow(3);
        entetes.setHeightInPoints(44);
        for (int c = 0; c < EN_TETES.length; c++) {
            Cell cell = entetes.createCell(c);
            cell.setCellValue(EN_TETES[c]);
            cell.setCellStyle(style("entete", () -> enTete(BLEU_MARINE)));
        }

        List<Ligne> lignes = req.getLignes() == null ? List.of() : req.getLignes();
        int r = PREMIERE_LIGNE - 1;
        for (int i = 0; i < lignes.size(); i++, r++) {
            Ligne l = lignes.get(i);
            boolean gris = i % 2 == 1;
            Row row = sh.createRow(r);
            texte(row, 0, "Ligne", gris);
            texte(row, 1, l.getService(), gris);
            texte(row, 2, l.getTraitement(), gris);
            texte(row, 3, l.getStatut(), gris);
            double[] v = {
                l.getBoNombre(), l.getBoVolume(), l.getPartenaireNombre(), l.getPartenaireVolume(),
                l.getDecalageJm1BoNombre(), l.getDecalageJm1BoVolume(),
                l.getDecalageJm1PartenaireNombre(), l.getDecalageJm1PartenaireVolume(),
                l.getDecalageJp1BoNombre(), l.getDecalageJp1BoVolume(),
                l.getDecalageJp1PartenaireNombre(), l.getDecalageJp1PartenaireVolume(),
                l.getEcartNombre(), l.getEcartVolume()
            };
            for (int c = 0; c < v.length; c++) {
                Cell cell = row.createCell(4 + c);
                cell.setCellValue(v[c]);
                cell.setCellStyle(nombre(FMT_ENTIER, gris, false));
            }
            Cell taux = row.createCell(18);
            if (l.getTauxVolume() != null) {
                // Arrondi à la précision affichée (2 décimales) : évite « -0.00 » pour un taux infime.
                taux.setCellValue(Math.round(l.getTauxVolume() * 100) / 100.0);
            }
            taux.setCellStyle(nombre(FMT_TAUX, gris, false));
        }
        int derniereService = r; // 1-based : dernière ligne de service
        int ligneTotal = r + 1;   // 1-based

        Row total = sh.createRow(r);
        XSSFCellStyle stTotalTexte = style("total-texte", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, true, BLEU_MARINE));
            remplir(s, BLEU_TOTAL);
            return s;
        });
        XSSFCellStyle stTotalTiret = style("total-tiret", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, true, BLEU_MARINE));
            s.setAlignment(HorizontalAlignment.LEFT);
            s.setWrapText(true);
            remplir(s, BLEU_TOTAL);
            return s;
        });
        String[] libelles = {"Total", "Total", "—", "—"};
        for (int c = 0; c < libelles.length; c++) {
            Cell cell = total.createCell(c);
            cell.setCellValue(libelles[c]);
            cell.setCellStyle(c < 2 ? stTotalTexte : stTotalTiret);
        }
        for (int c = 4; c <= 17; c++) {
            String col = colonne(c);
            Cell cell = total.createCell(c);
            if (lignes.isEmpty()) {
                cell.setCellFormula("0");
            } else {
                cell.setCellFormula("SUM(" + col + PREMIERE_LIGNE + ":" + col + derniereService + ")");
            }
            cell.setCellStyle(nombre(FMT_ENTIER, false, true));
        }
        total.createCell(18).setCellStyle(stTotalTexte);

        // Écarts après ajustement : rouge si ≠ 0, vert si = 0 (services et total).
        SheetConditionalFormatting cf = sh.getSheetConditionalFormatting();
        ConditionalFormattingRule different = cf.createConditionalFormattingRule(ComparisonOperator.NOT_EQUAL, "0");
        fondConditionnel(different, couleur(ROUGE_FOND));
        different.createFontFormatting().setFontColor(couleur(ROUGE_TEXTE));
        different.getFontFormatting().setFontStyle(false, true);
        ConditionalFormattingRule egal = cf.createConditionalFormattingRule(ComparisonOperator.EQUAL, "0");
        egal.createFontFormatting().setFontColor(couleur("548235"));
        cf.addConditionalFormatting(
            new CellRangeAddress[] {CellRangeAddress.valueOf("Q" + PREMIERE_LIGNE + ":R" + ligneTotal)},
            new ConditionalFormattingRule[] {different, egal});

        sh.createFreezePane(2, 4); // volets figés sur C5
        sh.setAutoFilter(CellRangeAddress.valueOf("A4:S" + Math.max(4, derniereService)));
        mettreEnPage(sh, LARGEURS);
        return ligneTotal;
    }

    // ------------------------------------------------------------------ onglet Synthèse

    private void ongletSynthese(RapportBoPartenaireEnvoiRequest req, int t) {
        XSSFSheet sh = wb.createSheet(ONGLET_SYNTHESE);
        titre(sh, "Synthèse de la réconciliation — " + valeur(req.getPays()), sousTitre(req));

        Row entetes = sh.createRow(3);
        entetes.setHeightInPoints(26);
        String[] noms = {"Indicateur", "Valeur", "Commentaire"};
        for (int c = 0; c < noms.length; c++) {
            Cell cell = entetes.createCell(c);
            cell.setCellValue(noms[c]);
            cell.setCellStyle(style("entete", () -> enTete(BLEU_MARINE)));
        }

        int p = PREMIERE_LIGNE;
        int d = Math.max(p, t - 1); // dernière ligne de service
        String services = "Rapport!B" + p + ":B" + d;
        String q = "Rapport!Q" + p + ":Q" + d;
        String r = "Rapport!R" + p + ":R" + d;

        Double correspondances = req.getCorrespondancesBo();
        String commentaireCorresp = correspondances == null ? "Donnée non fournie"
            : correspondances == 0 ? "Valeur 0 telle que fournie par l'export — à vérifier"
            : "Valeur fournie par le moteur de réconciliation";

        // Ligne 5 à 17 : indicateur, formule (ou valeur source), format, commentaire.
        ligneSynthese(sh, 4, "Transactions BO (nombre)", "Rapport!E" + t, FMT_ENTIER, "Total des transactions côté BO");
        ligneSynthese(sh, 5, "Transactions BO (volume)", "Rapport!F" + t, FMT_ENTIER, null);
        Row corresp = ligneSynthese(sh, 6, "Transactions correspondantes BO", null, FMT_ENTIER, commentaireCorresp);
        if (correspondances != null) {
            corresp.getCell(1).setCellValue(correspondances);
        } else {
            corresp.getCell(1).setCellValue(NON_RENSEIGNE);
        }
        ligneSynthese(sh, 7, "Partenaire (nombre)", "Rapport!G" + t, FMT_ENTIER, "Total des transactions côté partenaire");
        ligneSynthese(sh, 8, "Partenaire (volume)", "Rapport!H" + t, FMT_ENTIER, null);
        ligneSynthese(sh, 9, "Écart nombre (ajusté J±1)", "Rapport!Q" + t, FMT_ENTIER,
            "Écart après prise en compte des décalages J-1 / J+1");
        ligneSynthese(sh, 10, "Écart volume (ajusté J±1)", "Rapport!R" + t, FMT_ENTIER,
            "Écart après prise en compte des décalages J-1 / J+1");
        ligneSynthese(sh, 11, "Écart volume en % du volume BO", "IF(B6=0,0,B11/B6*100)", FMT_POURCENT_SYNTHESE,
            "Calculé à partir des valeurs ci-dessus");
        // Services avec un écart en nombre OU en volume = services − services sans aucun écart. Même résultat
        // que SUMPRODUCT(--(((Q<>0)+(R<>0))>0)), mais calculable par tous les moteurs (Excel, LibreOffice,
        // POI : ce dernier n'évalue pas les comparaisons sur une plage hors formule matricielle).
        ligneSynthese(sh, 12, "Services avec écart", "ROWS(" + q + ")-COUNTIFS(" + q + ",0," + r + ",0)", FMT_ENTIER,
            "Services présentant un écart en nombre ou en volume");
        ligneSynthese(sh, 13, "Services total", "COUNTA(" + services + ")", FMT_ENTIER, null);
        Row statut = ligneSynthese(sh, 14, "Statut global", "IF(AND(B10=0,B11=0),\"Conforme\",\"Écart à analyser\")", null, null);
        statut.getCell(0).setCellStyle(style("synth-libelle-gras", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, true, null));
            return s;
        }));
        ligneEnTeteEcarts(sh, 15, "Écarts BO (en-tête)", req.getEcartsBoEnTete());
        ligneEnTeteEcarts(sh, 16, "Écarts Partenaire (en-tête)", req.getEcartsPartenaireEnTete());

        SheetConditionalFormatting cf = sh.getSheetConditionalFormatting();
        ConditionalFormattingRule conforme = cf.createConditionalFormattingRule(ComparisonOperator.EQUAL, "\"Conforme\"");
        fondConditionnel(conforme, couleur("C6EFCE"));
        conforme.createFontFormatting().setFontColor(couleur("006100"));
        conforme.getFontFormatting().setFontStyle(false, true);
        ConditionalFormattingRule ecart = cf.createConditionalFormattingRule(ComparisonOperator.NOT_EQUAL, "\"Conforme\"");
        fondConditionnel(ecart, couleur(ROUGE_FOND));
        ecart.createFontFormatting().setFontColor(couleur(ROUGE_TEXTE));
        ecart.getFontFormatting().setFontStyle(false, true);
        cf.addConditionalFormatting(new CellRangeAddress[] {CellRangeAddress.valueOf("B15")},
            new ConditionalFormattingRule[] {conforme, ecart});

        mettreEnPage(sh, new int[] {34, 22, 62});
    }

    /** Ligne de la Synthèse (index 0-based) ; lignes paires d'Excel (6, 8… 14) sur fond gris. */
    private Row ligneSynthese(XSSFSheet sh, int index, String indicateur, String formule, String format, String commentaire) {
        boolean gris = index % 2 == 1 && index <= 13;
        Row row = sh.createRow(index);
        Cell a = row.createCell(0);
        a.setCellValue(indicateur);
        a.setCellStyle(style("synth-libelle-" + gris, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, null));
            if (gris) remplir(s, GRIS_LIGNE);
            return s;
        }));
        Cell b = row.createCell(1);
        if (formule != null) {
            b.setCellFormula(formule);
        }
        b.setCellStyle(style("synth-valeur-" + format + "-" + gris, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, true, BLEU_MARINE));
            s.setAlignment(HorizontalAlignment.RIGHT);
            if (format != null) s.setDataFormat(wb.createDataFormat().getFormat(format));
            if (gris) remplir(s, GRIS_LIGNE);
            return s;
        }));
        Cell c = row.createCell(2);
        if (commentaire != null) c.setCellValue(commentaire);
        c.setCellStyle(styleCommentaire(gris));
        return row;
    }

    /** « Écarts … (en-tête) » : libellé source, ou « Non renseigné » tant que la source est vide. */
    private void ligneEnTeteEcarts(XSSFSheet sh, int index, String indicateur, String valeurSource) {
        boolean vide = valeurSource == null || valeurSource.isBlank();
        Row row = sh.createRow(index);
        Cell a = row.createCell(0);
        a.setCellValue(indicateur);
        a.setCellStyle(style("synth-libelle-false", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, null));
            return s;
        }));
        Cell b = row.createCell(1);
        b.setCellValue(vide ? NON_RENSEIGNE : valeurSource.trim());
        b.setCellStyle(style("synth-entete-" + vide, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, vide ? "7F7F7F" : null));
            s.setAlignment(HorizontalAlignment.RIGHT);
            return s;
        }));
        Cell c = row.createCell(2);
        if (vide) c.setCellValue("Champ présent dans l'export source sans valeur");
        c.setCellStyle(styleCommentaire(false));
    }

    // ------------------------------------------------------------------ onglet Infos

    private void ongletInfos(RapportBoPartenaireEnvoiRequest req, String utilisateur) {
        XSSFSheet sh = wb.createSheet(ONGLET_INFOS);
        String[] noms = {"Périmètre", "Pays", "Date début", "Date fin", "ENV", "Utilisateur", "Services", "Clients", "Commentaire"};
        List<String> services = req.getServicesFiltres();
        List<String> clients = req.getClientsFiltres();
        String[] valeurs = {
            perimetre(req),
            valeur(req.getPays()),
            valeur(req.getDateDebut()),
            valeur(req.getDateFin()),
            valeur(req.getEnvironnement()),
            valeur(utilisateur),
            services == null || services.isEmpty() ? "Tous (périmètre)" : String.join(", ", services),
            clients == null || clients.isEmpty() ? "Tous" : String.join(", ", clients),
            req.getCommentaire() == null ? "" : req.getCommentaire().trim()
        };
        Row entetes = sh.createRow(0);
        entetes.setHeightInPoints(30);
        Row ligne = sh.createRow(1);
        XSSFCellStyle stValeur = style("infos-valeur", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, null));
            s.setAlignment(HorizontalAlignment.LEFT);
            s.setWrapText(true);
            return s;
        });
        for (int c = 0; c < noms.length; c++) {
            Cell h = entetes.createCell(c);
            h.setCellValue(noms[c]);
            h.setCellStyle(style("entete", () -> enTete(BLEU_MARINE)));
            Cell v = ligne.createCell(c);
            v.setCellValue(valeurs[c]);
            v.setCellStyle(stValeur);
        }
        int[] largeurs = new int[noms.length];
        java.util.Arrays.fill(largeurs, 20);
        largeurs[0] = 52;
        // Largeurs adaptées : une colonne plus longue que 20 s'élargit (au plus 60).
        for (int c = 1; c < noms.length; c++) {
            largeurs[c] = Math.min(60, Math.max(20, valeurs[c].length() + 2));
        }
        mettreEnPage(sh, largeurs);
        sh.getPrintSetup().setLandscape(false);
    }

    // ------------------------------------------------------------------ libellés

    /** « {pays} · Période du {début} au {fin} · ENV : {env} · Source : ReconciliApp ». */
    static String sousTitre(RapportBoPartenaireEnvoiRequest req) {
        return valeur(req.getPays()) + " · Période du " + valeur(req.getDateDebut()) + " au " + valeur(req.getDateFin())
            + " · ENV : " + valeur(req.getEnvironnement()) + " · Source : ReconciliApp";
    }

    /** « Comparaison nombre & volume · Gabon · du 07/12/2026 au 13/12/2026 · tous ENV » (comme l'écran). */
    static String perimetre(RapportBoPartenaireEnvoiRequest req) {
        String env = req.getEnvironnement() == null || req.getEnvironnement().isBlank()
            || "ALL".equalsIgnoreCase(req.getEnvironnement().trim()) ? "tous ENV" : req.getEnvironnement().trim();
        return "Comparaison nombre & volume · " + valeur(req.getPays()) + " · du " + dateFr(req.getDateDebut())
            + " au " + dateFr(req.getDateFin()) + " · " + env;
    }

    private static String dateFr(String ymd) {
        try {
            return LocalDate.parse(ymd).format(FR);
        } catch (Exception e) {
            return valeur(ymd);
        }
    }

    private static String valeur(String s) {
        return s == null || s.isBlank() ? "—" : s.trim();
    }

    /** Lettre de colonne (0-based, A à Z). */
    private static String colonne(int index) {
        return String.valueOf((char) ('A' + index));
    }

    // ------------------------------------------------------------------ mise en forme

    private void titre(XSSFSheet sh, String titre, String sousTitre) {
        Row r1 = sh.createRow(0);
        r1.setHeightInPoints(26);
        Cell t = r1.createCell(0);
        t.setCellValue(titre);
        t.setCellStyle(style("titre", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(15, true, BLEU_MARINE));
            return s;
        }));
        Cell st = sh.createRow(1).createCell(0);
        st.setCellValue(sousTitre);
        st.setCellStyle(style("sous-titre", () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, GRIS_TEXTE));
            return s;
        }));
    }

    private void texte(Row row, int col, String valeur, boolean gris) {
        Cell cell = row.createCell(col);
        cell.setCellValue(valeur == null ? "" : valeur);
        cell.setCellStyle(style("texte-" + gris, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, false, null));
            s.setAlignment(HorizontalAlignment.LEFT);
            s.setWrapText(true);
            if (gris) remplir(s, GRIS_LIGNE);
            return s;
        }));
    }

    private XSSFCellStyle nombre(String format, boolean gris, boolean total) {
        return style("nombre-" + format + "-" + gris + "-" + total, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(10, total, total ? BLEU_MARINE : null));
            s.setAlignment(HorizontalAlignment.RIGHT);
            s.setDataFormat(wb.createDataFormat().getFormat(format));
            if (total) remplir(s, BLEU_TOTAL);
            else if (gris) remplir(s, GRIS_LIGNE);
            return s;
        });
    }

    private XSSFCellStyle styleCommentaire(boolean gris) {
        return style("commentaire-" + gris, () -> {
            XSSFCellStyle s = base();
            s.setFont(police(9, false, GRIS_TEXTE));
            s.setAlignment(HorizontalAlignment.LEFT);
            s.setWrapText(true);
            if (gris) remplir(s, GRIS_LIGNE);
            return s;
        });
    }

    private XSSFCellStyle enTete(String fond) {
        XSSFCellStyle s = base();
        s.setFont(police(10, true, "FFFFFF"));
        s.setAlignment(HorizontalAlignment.CENTER);
        s.setWrapText(true);
        remplir(s, fond);
        s.setBorderBottom(BorderStyle.THIN);
        s.setBottomBorderColor(couleur("FFFFFF"));
        return s;
    }

    private XSSFCellStyle base() {
        XSSFCellStyle s = wb.createCellStyle();
        s.setVerticalAlignment(VerticalAlignment.CENTER);
        return s;
    }

    private XSSFFont police(int taille, boolean gras, String couleur) {
        XSSFFont f = wb.createFont();
        f.setFontName(POLICE);
        f.setFontHeightInPoints((short) taille);
        f.setBold(gras);
        if (couleur != null) f.setColor(couleur(couleur));
        return f;
    }

    private static void remplir(XSSFCellStyle s, String hex) {
        s.setFillForegroundColor(couleur(hex));
        s.setFillPattern(FillPatternType.SOLID_FOREGROUND);
    }

    /** Fond plein d'un format conditionnel (couleur de fond et de motif, lue par tous les tableurs). */
    private static void fondConditionnel(ConditionalFormattingRule regle, XSSFColor c) {
        org.apache.poi.ss.usermodel.PatternFormatting pf = regle.createPatternFormatting();
        pf.setFillBackgroundColor(c);
        pf.setFillForegroundColor(c);
        pf.setFillPattern(org.apache.poi.ss.usermodel.PatternFormatting.SOLID_FOREGROUND);
    }

    private static XSSFColor couleur(String hex) {
        int v = Integer.parseInt(hex, 16);
        return new XSSFColor(new byte[] {(byte) (v >> 16), (byte) (v >> 8), (byte) v}, null);
    }

    private XSSFCellStyle style(String cle, java.util.function.Supplier<XSSFCellStyle> fabrique) {
        return styles.computeIfAbsent(cle, k -> fabrique.get());
    }

    /** Grille masquée, impression paysage ajustée à la largeur, largeurs de colonnes. */
    private static void mettreEnPage(XSSFSheet sh, int[] largeurs) {
        for (int c = 0; c < largeurs.length; c++) {
            sh.setColumnWidth(c, largeurs[c] * 256);
        }
        sh.setDisplayGridlines(false);
        sh.setPrintGridlines(false);
        sh.setFitToPage(true);
        PrintSetup ps = sh.getPrintSetup();
        ps.setLandscape(true);
        ps.setFitWidth((short) 1);
        ps.setFitHeight((short) 0);
    }
}

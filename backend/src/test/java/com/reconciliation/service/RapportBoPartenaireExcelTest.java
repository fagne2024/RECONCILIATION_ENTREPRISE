package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.CellValue;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFFormulaEvaluator;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

/**
 * Rapport BO vs Partenaire au format Excel « présentation ». Jeu de référence : Gabon du 07 au
 * 13/12/2026, ENV ALL, 4 services (fichier docs/Rapport-BO-vs-Partenaire-Gabon-20261207-20261213-presentation.xlsx).
 */
class RapportBoPartenaireExcelTest {

    private XSSFWorkbook wb;
    private XSSFFormulaEvaluator evaluateur;

    /** service, BO n, BO v, P n, P v, J-1 BO n, v, J-1 P n, v, J+1 BO n, v, J+1 P n, v, écart n, v */
    private static final Object[][] REFERENCE = {
        {"GA_CASHIN_AIRTEL", 122993, 1666400541L, 122993, 1666400541L, 0, 0, 1, 15000, 1, 15000, 0, 0, 0, 0},
        {"GA_PAIEMENTMARCHAND_AIRTEL", 791559, 2433648758L, 791559, 2433646858L, 0, 0, 6, 14000, 5, 12000, 0, 0, -1, -100},
        {"GACASHINMOOV", 69731, 716155541L, 69754, 716846944L, 0, 0, 620, 6816372, 655, 7596098, 12, 88323, 0, 0},
        {"GAPAIEMENTMARCHANDMOOV", 414946, 1140558828L, 414974, 1140401446L, 0, 0, 2041, 6243555, 2069, 6086173, 0, 0, 0, 0},
    };

    static RapportBoPartenaireEnvoiRequest requeteReference() {
        RapportBoPartenaireEnvoiRequest req = new RapportBoPartenaireEnvoiRequest();
        req.setPays("Gabon");
        req.setEnvironnement("ALL");
        req.setDateDebut("2026-12-07");
        req.setDateFin("2026-12-13");
        req.setCorrespondancesBo(0.0);
        List<Ligne> lignes = new ArrayList<>();
        for (Object[] r : REFERENCE) {
            Ligne l = new Ligne();
            l.setService((String) r[0]);
            l.setTraitement("Terminé");
            l.setStatut("Validé & clôturé");
            l.setBoNombre(n(r[1]));
            l.setBoVolume(n(r[2]));
            l.setPartenaireNombre(n(r[3]));
            l.setPartenaireVolume(n(r[4]));
            l.setDecalageJm1BoNombre(n(r[5]));
            l.setDecalageJm1BoVolume(n(r[6]));
            l.setDecalageJm1PartenaireNombre(n(r[7]));
            l.setDecalageJm1PartenaireVolume(n(r[8]));
            l.setDecalageJp1BoNombre(n(r[9]));
            l.setDecalageJp1BoVolume(n(r[10]));
            l.setDecalageJp1PartenaireNombre(n(r[11]));
            l.setDecalageJp1PartenaireVolume(n(r[12]));
            l.setEcartNombre(n(r[13]));
            l.setEcartVolume(n(r[14]));
            l.setTauxVolume(l.getEcartVolume() / l.getBoVolume() * 100);
            lignes.add(l);
        }
        req.setLignes(lignes);
        return req;
    }

    private static double n(Object o) {
        return ((Number) o).doubleValue();
    }

    @BeforeEach
    void generer() throws Exception {
        byte[] xlsx = RapportBoPartenaireExcel.generer(requeteReference(), "yamar.ndao");
        wb = new XSSFWorkbook(new ByteArrayInputStream(xlsx));
        evaluateur = wb.getCreationHelper().createFormulaEvaluator();
        evaluateur.clearAllCachedResultValues();
    }

    // ------------------------------------------------------------------ génération

    @Test
    void leFichierSOuvreAvecLesTroisOngletsDansLOrdre() {
        assertThat(wb.getNumberOfSheets()).isEqualTo(3);
        assertThat(wb.getSheetName(0)).isEqualTo("Rapport");
        assertThat(wb.getSheetName(1)).isEqualTo("Synthèse");
        assertThat(wb.getSheetName(2)).isEqualTo("Infos");
    }

    @Test
    void ongletRapportMisEnFormeCommeLeModele() {
        XSSFSheet sh = wb.getSheet("Rapport");
        assertThat(texte(sh, "A1")).isEqualTo("Rapport de réconciliation — Transactions BO vs Partenaire");
        assertThat(texte(sh, "A2"))
            .isEqualTo("Gabon · Période du 2026-12-07 au 2026-12-13 · ENV : ALL · Source : ReconciliApp");
        assertThat(sh.getMergedRegions()).extracting(CellRangeAddress::formatAsString)
            .containsExactlyInAnyOrder("A3:D3", "E3:H3", "I3:L3", "M3:P3", "Q3:R3");
        assertThat(texte(sh, "A3")).isEqualTo("Périmètre");
        assertThat(texte(sh, "Q3")).isEqualTo("Écart après ajustement J±1");
        assertThat(texte(sh, "S3")).isEqualTo("Taux");
        assertThat(texte(sh, "S4")).isEqualTo("Taux volume (%)");
        assertThat(sh.getRow(3).getHeightInPoints()).isEqualTo(44f);
        assertThat(sh.getPaneInformation().getVerticalSplitLeftColumn()).isEqualTo((short) 2);
        assertThat(sh.getPaneInformation().getHorizontalSplitTopRow()).isEqualTo((short) 4);
        assertThat(sh.getCTWorksheet().getAutoFilter().getRef()).isEqualTo("A4:S8");
        assertThat(sh.isDisplayGridlines()).isFalse();
        assertThat(sh.getPrintSetup().getLandscape()).isTrue();
        assertThat(sh.getPrintSetup().getFitWidth()).isEqualTo((short) 1);
        assertThat(sh.getPrintSetup().getFitHeight()).isEqualTo((short) 0);
        assertThat(sh.getSheetConditionalFormatting().getNumConditionalFormattings()).isEqualTo(1);
        // Lignes alternées : 2e service sur fond gris clair, 1er sans fond.
        assertThat(cellule(sh, "B6").getCellStyle().getFillForegroundColorColor()).isNotNull();
        assertThat(cellule(sh, "E5").getCellStyle().getDataFormatString()).isEqualTo("#,##0;-#,##0;\"-\"");
        assertThat(cellule(sh, "S5").getCellStyle().getDataFormatString()).isEqualTo("0.00;-0.00;\"-\"");
        assertThat(((org.apache.poi.xssf.usermodel.XSSFCellStyle) cellule(sh, "E4").getCellStyle()).getFont().getFontName()).isEqualTo("Arial");
    }

    // ------------------------------------------------------------------ cohérence

    @Test
    void lesTotauxDeLaLigne9SontDesFormulesEgalesALaSommeDesServices() {
        XSSFSheet sh = wb.getSheet("Rapport");
        assertThat(texte(sh, "A9")).isEqualTo("Total");
        for (int c = 4; c <= 17; c++) {
            Cell total = sh.getRow(8).getCell(c);
            String col = String.valueOf((char) ('A' + c));
            assertThat(total.getCellType()).as(col + "9").isEqualTo(CellType.FORMULA);
            assertThat(total.getCellFormula()).isEqualTo("SUM(" + col + "5:" + col + "8)");
            double attendu = 0;
            for (Object[] r : REFERENCE) attendu += n(r[c - 3]);
            assertThat(evaluateur.evaluate(total).getNumberValue()).as(col + "9").isEqualTo(attendu);
        }
    }

    @Test
    void laSyntheseNeContientQueDesFormulesVersRapport() {
        XSSFSheet sh = wb.getSheet("Synthèse");
        for (int r = 5; r <= 15; r++) {
            Cell b = cellule(sh, "B" + r);
            if (r == 7) {
                // Transactions correspondantes BO : donnée du moteur, absente de l'onglet Rapport.
                assertThat(b.getCellType()).isEqualTo(CellType.NUMERIC);
            } else {
                assertThat(b.getCellType()).as("B" + r).isEqualTo(CellType.FORMULA);
            }
        }
        assertThat(cellule(sh, "B5").getCellFormula()).isEqualTo("Rapport!E9");
        assertThat(cellule(sh, "B10").getCellFormula()).isEqualTo("Rapport!Q9");
        assertThat(cellule(sh, "B11").getCellFormula()).isEqualTo("Rapport!R9");
        assertThat(cellule(sh, "B13").getCellFormula())
            .isEqualTo("ROWS(Rapport!Q5:Q8)-COUNTIFS(Rapport!Q5:Q8,0,Rapport!R5:R8,0)");
        assertThat(cellule(sh, "B14").getCellFormula()).isEqualTo("COUNTA(Rapport!B5:B8)");
        assertThat(sh.getSheetConditionalFormatting().getNumConditionalFormattings()).isEqualTo(1);
    }

    // ------------------------------------------------------------------ non-régression

    @Test
    void syntheseDuJeuDeReferenceRenvoieLesValeursAttendues() {
        XSSFSheet sh = wb.getSheet("Synthèse");
        assertThat(valeur(sh, "B5")).isEqualTo(1_399_229d);
        assertThat(valeur(sh, "B6")).isEqualTo(5_956_763_668d);
        assertThat(valeur(sh, "B7")).isEqualTo(0d);
        assertThat(valeur(sh, "B8")).isEqualTo(1_399_280d);
        assertThat(valeur(sh, "B9")).isEqualTo(5_957_295_789d);
        assertThat(valeur(sh, "B10")).isEqualTo(-1d);
        assertThat(valeur(sh, "B11")).isEqualTo(-100d);
        assertThat(valeur(sh, "B12")).isCloseTo(-100d / 5_956_763_668d * 100, within(1e-12));
        assertThat(valeur(sh, "B13")).isEqualTo(1d);
        assertThat(valeur(sh, "B14")).isEqualTo(4d);
        assertThat(evaluateur.evaluate(cellule(sh, "B15")).getStringValue()).isEqualTo("Écart à analyser");
        assertThat(texte(sh, "B16")).isEqualTo("Non renseigné");
        assertThat(texte(sh, "B17")).isEqualTo("Non renseigné");
    }

    @Test
    void statutConformeQuandAucunEcart() throws Exception {
        RapportBoPartenaireEnvoiRequest req = requeteReference();
        req.getLignes().get(1).setEcartNombre(0);
        req.getLignes().get(1).setEcartVolume(0);
        req.setEcartsBoEnTete("2 en cours");
        try (XSSFWorkbook w = new XSSFWorkbook(new ByteArrayInputStream(RapportBoPartenaireExcel.generer(req, "x")))) {
            XSSFFormulaEvaluator ev = w.getCreationHelper().createFormulaEvaluator();
            Sheet sh = w.getSheet("Synthèse");
            assertThat(ev.evaluate(sh.getRow(14).getCell(1)).getStringValue()).isEqualTo("Conforme");
            assertThat(ev.evaluate(sh.getRow(12).getCell(1)).getNumberValue()).isEqualTo(0d);
            assertThat(sh.getRow(15).getCell(1).getStringCellValue()).isEqualTo("2 en cours");
        }
    }

    // ------------------------------------------------------------------ rendu

    @Test
    void aucuneCelluleEnErreurApresRecalcul() {
        for (Sheet sh : wb) {
            for (Row row : sh) {
                for (Cell cell : row) {
                    if (cell.getCellType() != CellType.FORMULA) continue;
                    CellValue v = evaluateur.evaluate(cell);
                    assertThat(v.getCellType())
                        .as(sh.getSheetName() + "!" + cell.getAddress() + " = " + cell.getCellFormula())
                        .isNotEqualTo(CellType.ERROR);
                    // Valeur en cache écrite dans le fichier : identique au recalcul.
                    assertThat(cell.getCachedFormulaResultType()).isNotEqualTo(CellType.ERROR);
                }
            }
        }
    }

    @Test
    void ongletInfosRepriseDuPerimetre() {
        XSSFSheet sh = wb.getSheet("Infos");
        assertThat(texte(sh, "A1")).isEqualTo("Périmètre");
        assertThat(texte(sh, "A2")).isEqualTo("Comparaison nombre & volume · Gabon · du 07/12/2026 au 13/12/2026 · tous ENV");
        assertThat(texte(sh, "B2")).isEqualTo("Gabon");
        assertThat(texte(sh, "F2")).isEqualTo("yamar.ndao");
        assertThat(texte(sh, "G2")).isEqualTo("Tous (périmètre)");
        assertThat(texte(sh, "H2")).isEqualTo("Tous");
        assertThat(((org.apache.poi.xssf.usermodel.XSSFCellStyle) cellule(sh, "A1").getCellStyle()).getFont().getBold()).isTrue();
    }

    // ------------------------------------------------------------------ outils

    private static Cell cellule(Sheet sh, String ref) {
        org.apache.poi.ss.util.CellReference cr = new org.apache.poi.ss.util.CellReference(ref);
        return sh.getRow(cr.getRow()).getCell(cr.getCol());
    }

    private static String texte(Sheet sh, String ref) {
        return cellule(sh, ref).getStringCellValue();
    }

    private double valeur(Sheet sh, String ref) {
        Cell c = cellule(sh, ref);
        return c.getCellType() == CellType.FORMULA ? evaluateur.evaluate(c).getNumberValue() : c.getNumericCellValue();
    }
}

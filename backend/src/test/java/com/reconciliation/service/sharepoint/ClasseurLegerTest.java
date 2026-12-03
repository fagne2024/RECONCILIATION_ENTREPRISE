package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.service.SuiviCompenseOpImportService;
import com.reconciliation.service.bigquery.BigQueryReconciliationService;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Lecture légère d'un classeur SharePoint : seules les feuilles retenues sont lues, avec les mêmes
 * valeurs que la lecture complète de POI (dates, montants, formules, textes).
 */
class ClasseurLegerTest {

    private Path fichier;

    @AfterEach
    void nettoyer() throws Exception {
        if (fichier != null) Files.deleteIfExists(fichier);
    }

    /** Classeur proche d'un suivi de compense : une feuille volumineuse inutile, puis client et fournisseur. */
    private Path suivi() throws Exception {
        fichier = Files.createTempFile("classeur-leger-", ".xlsx");
        try (XSSFWorkbook wb = new XSSFWorkbook()) {
            CellStyle date = wb.createCellStyle();
            date.setDataFormat(wb.createDataFormat().getFormat("dd/mm/yyyy"));
            CellStyle montant = wb.createCellStyle();
            montant.setDataFormat(wb.createDataFormat().getFormat("#,##0"));

            Sheet autre = wb.createSheet("Récap");
            for (int r = 0; r < 2000; r++) {
                Row row = autre.createRow(r);
                for (int c = 0; c < 10; c++) row.createCell(c).setCellValue("valeur " + r + "-" + c);
            }
            for (String nom : List.of("COMPENSE CLIENT", "Compense fournisseur")) {
                Sheet s = wb.createSheet(nom);
                s.createRow(0).createCell(0).setCellValue("Suivi des compenses");
                Row h = s.createRow(2);
                String[] entetes = {"Date", "Code agence", "Banque", "Compte bancaire", "Montant", "Mode de paiement",
                        "Référence", "ID ticket", "Service", "Réseau", "Pays"};
                for (int i = 0; i < entetes.length; i++) h.createCell(i).setCellValue(entetes[i]);
                for (int r = 3; r < 40; r++) {
                    Row row = s.createRow(r);
                    Cell d = row.createCell(0);
                    d.setCellValue(LocalDate.of(2026, 12, 1 + (r % 3)));
                    d.setCellStyle(date);
                    row.createCell(1).setCellValue("AG" + r);
                    row.createCell(2).setCellValue("ORABANK");
                    row.createCell(3).setCellValue(141126000000d + r); // compte saisi en nombre
                    Cell m = row.createCell(4);
                    m.setCellFormula((r * 1000) + "+0.5"); // formule : valeur en cache relue
                    m.setCellStyle(montant);
                    row.createCell(5).setCellValue(r % 2 == 0 ? "Virement" : "Espèces");
                    row.createCell(6).setCellValue("REF-" + r);
                    row.createCell(7).setCellValue(2407244000d + r);
                    row.createCell(8).setCellValue("SN_SEND");
                    row.createCell(9).setCellValue(r % 2 == 0);
                    row.createCell(10).setCellValue("sn");
                }
                // ligne incomplète puis lignes vides en fin de feuille
                s.createRow(41).createCell(6).setCellValue("REF-SANS-DATE");
                s.createRow(60).createCell(2);
            }
            wb.getCreationHelper().createFormulaEvaluator().evaluateAll();
            try (OutputStream out = Files.newOutputStream(fichier)) {
                wb.write(out);
            }
        }
        return fichier;
    }

    @Test
    void neLitQueLesFeuillesRetenues() throws Exception {
        Path f = suivi();
        try (ClasseurLeger c = ClasseurLeger.ouvrir(f, noms -> {
            assertThat(noms).containsExactly("Récap", "COMPENSE CLIENT", "Compense fournisseur");
            return List.of(SharepointSyncService.chooseSheet(noms, "Compense client"));
        })) {
            Workbook wb = c.classeur();
            assertThat(wb.getNumberOfSheets()).isEqualTo(1);
            assertThat(wb.getSheetAt(0).getSheetName()).isEqualTo("COMPENSE CLIENT");
            assertThat(SharepointSyncService.findSheet(wb, "Compense client")).isNotNull();
            assertThat(SharepointSyncService.findSheet(wb, "Compense fournisseur")).isNull();
        }
    }

    @Test
    void conserveLesTypesDesCellules() throws Exception {
        Path f = suivi();
        try (ClasseurLeger c = ClasseurLeger.ouvrir(f, noms -> List.of("COMPENSE CLIENT"))) {
            Row row = c.classeur().getSheetAt(0).getRow(3);
            Cell date = row.getCell(0);
            assertThat(date.getCellType()).isEqualTo(CellType.NUMERIC);
            assertThat(DateUtil.isCellDateFormatted(date)).isTrue();
            assertThat(date.getLocalDateTimeCellValue()).isEqualTo(LocalDateTime.of(2026, 12, 1, 0, 0));
            assertThat(row.getCell(4).getNumericCellValue()).isEqualTo(3000.5);
            assertThat(row.getCell(4).getCellStyle().getDataFormatString()).isEqualTo("#,##0");
            assertThat(row.getCell(6).getStringCellValue()).isEqualTo("REF-3");
            assertThat(row.getCell(9).getCellType()).isEqualTo(CellType.BOOLEAN);
            assertThat(c.classeur().getSheetAt(0).getLastRowNum()).isEqualTo(41);
        }
    }

    @Test
    void memesLignesDuSuiviQueLaLectureComplete() throws Exception {
        Path f = suivi();
        SuiviCompenseOpImportService service = new SuiviCompenseOpImportService();
        for (String feuille : List.of("COMPENSE CLIENT", "Compense fournisseur")) {
            List<SuiviCompenseOpImportService.ParsedRow> attendu;
            try (XSSFWorkbook complet = new XSSFWorkbook(f.toFile())) {
                attendu = service.parseSheet(complet.getSheet(feuille), -1).rows();
            }
            List<SuiviCompenseOpImportService.ParsedRow> lu;
            try (ClasseurLeger c = ClasseurLeger.ouvrir(f, noms -> List.of(feuille))) {
                lu = service.parseSheet(c.classeur().getSheet(feuille), -1).rows();
            }
            assertThat(lu).hasSize(attendu.size()).hasSizeGreaterThan(30);
            for (int i = 0; i < attendu.size(); i++) {
                assertThat(lu.get(i).rowIndex()).isEqualTo(attendu.get(i).rowIndex());
                assertThat(champs(lu.get(i).entity())).isEqualTo(champs(attendu.get(i).entity()));
            }
        }
    }

    @Test
    void memeCsvQueLaLectureCompletePourLeLanceur() throws Exception {
        Path f = Files.createTempFile("classeur-leger-csv-", ".xlsx");
        try {
            try (XSSFWorkbook wb = new XSSFWorkbook()) {
                CellStyle date = wb.createCellStyle();
                date.setDataFormat(wb.createDataFormat().getFormat("yyyy-mm-dd hh:mm:ss"));
                Sheet s = wb.createSheet("TRX");
                Row h = s.createRow(0);
                h.createCell(0).setCellValue("Date");
                h.createCell(1).setCellValue("Montant");
                h.createCell(2).setCellValue("Token");
                for (int r = 1; r < 25; r++) {
                    Row row = s.createRow(r);
                    Cell d = row.createCell(0);
                    d.setCellValue(LocalDateTime.of(2026, 12, 2, 10, r));
                    d.setCellStyle(date);
                    row.createCell(1).setCellValue(r * 125.25);
                    row.createCell(2).setCellValue("TK" + r);
                }
                wb.createSheet("Ignorée").createRow(0).createCell(0).setCellValue("x");
                try (OutputStream out = Files.newOutputStream(f)) {
                    wb.write(out);
                }
            }
            String attendu;
            try (XSSFWorkbook complet = new XSSFWorkbook(f.toFile())) {
                attendu = BigQueryReconciliationService.sheetToCsv(complet);
            }
            try (ClasseurLeger c = ClasseurLeger.premiereFeuille(f)) {
                assertThat(c.classeur().getNumberOfSheets()).isEqualTo(1);
                assertThat(BigQueryReconciliationService.sheetToCsv(c.classeur())).isEqualTo(attendu);
            }
        } finally {
            Files.deleteIfExists(f);
        }
    }

    private static List<Object> champs(SuiviCompenseOpEntity e) {
        return java.util.Arrays.asList(e.getDateOperation(), e.getCodeAgence(), e.getBanque(), e.getCompteBancaire(),
                e.getMontant(), e.getModePaiement(), e.getReference(), e.getIdTicket(), e.getService(), e.getReseau(),
                e.getPays());
    }
}

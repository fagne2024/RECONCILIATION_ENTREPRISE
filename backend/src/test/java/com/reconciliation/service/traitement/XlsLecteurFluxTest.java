package com.reconciliation.service.traitement;

import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class XlsLecteurFluxTest {

    private static List<List<String>> lire(byte[] contenu) throws IOException {
        List<List<String>> lignes = new ArrayList<>();
        XlsLecteurFlux.lire(new ByteArrayInputStream(contenu), lignes::add);
        return lignes;
    }

    @Test
    void lisUnVraiClasseurXlsPremiereFeuilleSeulement() throws IOException {
        byte[] xls;
        try (HSSFWorkbook wb = new HSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            var feuille = wb.createSheet("Rapport");
            var entete = feuille.createRow(0);
            entete.createCell(0).setCellValue("Reference");
            entete.createCell(1).setCellValue("Montant");
            entete.createCell(2).setCellValue("Statut");
            var l1 = feuille.createRow(1);
            l1.createCell(0).setCellValue("R1");
            l1.createCell(1).setCellValue(1500);
            l1.createCell(2).setCellValue("OK");
            var l2 = feuille.createRow(2);
            l2.createCell(0).setCellValue("R2");
            l2.createCell(2).setCellValue("KO");
            wb.createSheet("Autre").createRow(0).createCell(0).setCellValue("ignoree");
            wb.write(out);
            xls = out.toByteArray();
        }

        List<List<String>> lignes = lire(xls);

        assertThat(lignes).hasSize(3);
        assertThat(lignes.get(0)).containsExactly("Reference", "Montant", "Statut");
        assertThat(lignes.get(1)).containsExactly("R1", "1500", "OK");
        assertThat(lignes.get(2)).containsExactly("R2", "", "KO");
    }

    @Test
    void lisUnTableauHtmlEnregistreEnXls() throws IOException {
        String html = "<html><head><style>td{color:red}</style></head><body><table>"
                + "<tr><th>Date</th><th>Transfer ID</th><th>Amount</th></tr>"
                + "<tr><td>01/11/2026</td><td>TX&amp;1</td><td>&nbsp;2 500 </td></tr>"
                + "<tr><td colspan=\"2\">Total</td><td>2500</td></tr>"
                + "</table></body></html>";

        List<List<String>> lignes = lire(html.getBytes(StandardCharsets.UTF_8));

        assertThat(lignes).containsExactly(
                List.of("Date", "Transfer ID", "Amount"),
                List.of("01/11/2026", "TX&1", "2 500"),
                List.of("Total", "", "2500"));
    }

    @Test
    void lisUnXmlExcel2003() throws IOException {
        String xml = "<?xml version=\"1.0\"?>\n"
                + "<Workbook xmlns=\"urn:schemas-microsoft-com:office:spreadsheet\" "
                + "xmlns:ss=\"urn:schemas-microsoft-com:office:spreadsheet\">"
                + "<Worksheet ss:Name=\"S1\"><Table>"
                + "<Row><Cell><Data ss:Type=\"String\">A</Data></Cell><Cell><Data ss:Type=\"String\">B</Data></Cell>"
                + "<Cell><Data ss:Type=\"String\">C</Data></Cell></Row>"
                + "<Row><Cell><Data ss:Type=\"String\">x</Data></Cell><Cell ss:Index=\"3\"><Data ss:Type=\"Number\">3</Data></Cell></Row>"
                + "</Table></Worksheet>"
                + "<Worksheet ss:Name=\"S2\"><Table><Row><Cell><Data ss:Type=\"String\">ignoree</Data></Cell></Row></Table></Worksheet>"
                + "</Workbook>";

        List<List<String>> lignes = lire(xml.getBytes(StandardCharsets.UTF_8));

        assertThat(lignes).containsExactly(List.of("A", "B", "C"), List.of("x", "", "3"));
    }

    @Test
    void lisUnTexteTabuleUtf16EnregistreEnXls() throws IOException {
        String tsv = "﻿Ref\tMontant\nR1\t10\n";

        List<List<String>> lignes = new ArrayList<>();
        lire(tsv.getBytes(StandardCharsets.UTF_16LE)).stream()
                .filter(l -> !(l.size() == 1 && l.get(0).isEmpty()))
                .forEach(lignes::add);

        assertThat(lignes).containsExactly(List.of("Ref", "Montant"), List.of("R1", "10"));
    }

    @Test
    void lecteurPourAccepteDesormaisLesXls() {
        assertThat(TraitementLotService.lecteurPour("Daily-Report 1.XLS")).isNotNull();
    }
}

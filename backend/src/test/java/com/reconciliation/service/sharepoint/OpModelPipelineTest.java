package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.EquivalenceCondition;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Onglet OP GU1 : traitement serveur d'un fichier par le modèle (comme l'écran Banque > Traitement). */
class OpModelPipelineTest {

    /** Configuration du modèle OPGU1 en base (filtres Statut et Type Opération, colonnes ENV et PAYS). */
    private static Map<String, Object> opgu1Config() {
        Map<String, Object> statut = new LinkedHashMap<>();
        statut.put("id", "filter-1");
        statut.put("column", "Statut");
        statut.put("selectedValues", List.of("OK", "SUCCESSFUL"));
        statut.put("enabled", true);
        Map<String, Object> type = new LinkedHashMap<>();
        type.put("column", "Type Opération");
        type.put("selectedValues", List.of("APPROVISIONNEMENT_FOURNISSEUR", "COMPENSE"));
        type.put("enabled", true);
        Map<String, Object> cfg = new LinkedHashMap<>();
        cfg.put("rowFilters", List.of(statut, type));
        cfg.put("formatActions", List.of());
        cfg.put("valueMappings", List.of());
        cfg.put("envColumn", Map.of("enabled", true));
        cfg.put("paysColumn", Map.of("enabled", true));
        return cfg;
    }

    private static List<OpModelPipeline.Equivalence> opgu1Equivalences() {
        return List.of(
                new OpModelPipeline.Equivalence("Agence", List.of("Code proprietaire"), List.of()),
                new OpModelPipeline.Equivalence("Banque", List.of("Banque appro"), List.of()),
                new OpModelPipeline.Equivalence("Date Opération", List.of("DATE"), List.of()),
                new OpModelPipeline.Equivalence("Pays", List.of("groupe de réseau", "CODE PAYS ISO"), List.of()),
                new OpModelPipeline.Equivalence("Référence", List.of("Num bordereau"), List.of()),
                new OpModelPipeline.Equivalence("Type Opération", List.of("TYPE SERVICE"), List.of()));
    }

    private static Workbook fichierOpgu1() {
        Workbook wb = new XSSFWorkbook();
        Sheet sh = wb.createSheet("Export");
        sh.createRow(0).createCell(0).setCellValue("Export OPGU1 du 30/11/2026"); // titre avant l'en-tête
        Row h = sh.createRow(2);
        String[] headers = {"Code proprietaire", "Num bordereau", "Banque appro", "TYPE SERVICE", "DATE", "Statut", "Montant", "groupe de réseau"};
        for (int i = 0; i < headers.length; i++) h.createCell(i).setCellValue(headers[i]);
        Object[][] data = {
                {"AG001", "BR-1", "ECOBANK", "COMPENSE", LocalDateTime.of(2026, 11, 30, 9, 15), "OK", 150000d, "SENEGAL"},
                {"AG002", "BR-2", "UBA", "COMPENSE", LocalDateTime.of(2026, 11, 30, 10, 0), "FAILED", 2000d, "SENEGAL"},
                {"AG003", "BR-3", "SGBS", "CASHIN", LocalDateTime.of(2026, 11, 30, 11, 0), "OK", 5000d, "SENEGAL"},
                {"AG004", "BR-4", "", "APPROVISIONNEMENT_FOURNISSEUR", LocalDateTime.of(2026, 11, 30, 12, 0), "SUCCESSFUL", "2,455,108", "SENEGAL"},
        };
        for (int r = 0; r < data.length; r++) {
            Row row = sh.createRow(3 + r);
            for (int c = 0; c < data[r].length; c++) {
                Object v = data[r][c];
                if (v instanceof Double d) row.createCell(c).setCellValue(d);
                else if (v instanceof LocalDateTime t) {
                    var cell = row.createCell(c);
                    cell.setCellValue(t);
                    var style = wb.createCellStyle();
                    style.setDataFormat(wb.getCreationHelper().createDataFormat().getFormat("dd/mm/yyyy hh:mm"));
                    cell.setCellStyle(style);
                } else row.createCell(c).setCellValue(v.toString());
            }
        }
        return wb;
    }

    @Test
    void appliqueLeModeleOpgu1CommeLEcran() throws Exception {
        Map<String, Object> cfg = opgu1Config();
        List<OpModelPipeline.Equivalence> eqs = opgu1Equivalences();
        List<String> expected = new ArrayList<>(List.of("Statut", "Type Opération"));
        eqs.forEach(e -> { expected.add(e.columnName()); expected.addAll(e.equivalents()); });

        OpModelPipeline.Table table;
        try (Workbook wb = fichierOpgu1()) {
            table = OpModelPipeline.readFirstSheet(wb, expected);
        }
        assertThat(table.rows()).hasSize(4);

        table = OpModelPipeline.normalize(table, eqs);
        assertThat(table.headers()).containsExactly("Agence", "Référence", "Banque", "Type Opération",
                "Date Opération", "Statut", "Montant", "Pays");

        List<Map<String, Object>> rows = OpModelPipeline.applyRowFilters(table.rows(), OpModelPipeline.rowFilters(cfg));
        assertThat(rows).extracting(r -> r.get("Référence")).containsExactly("BR-1", "BR-4");

        assertThat(OpModelPipeline.declares(cfg, "paysColumn")).isTrue();
        OpModelPipeline.setColumn(rows, OpModelPipeline.PAYS_COLUMN, "SN");
        List<Map<String, Object>> imp = OpModelPipeline.toImportRows(rows);
        // PAYS (sous-dossier) écrase « Pays » du fichier, comme le chargement de l'écran
        assertThat(imp.get(0)).containsEntry("Pays", "SN").containsEntry("Agence", "AG001")
                .containsEntry("Montant", 150000d).containsEntry("Date Opération", LocalDateTime.of(2026, 11, 30, 9, 15));
        assertThat(imp.get(1)).containsEntry("Montant", 2455108d).containsEntry("Type Opération", "APPROVISIONNEMENT_FOURNISSEUR");

        byte[] xlsx = OpModelPipeline.toXlsx(imp);
        try (Workbook out = new XSSFWorkbook(new ByteArrayInputStream(xlsx))) {
            Row head = out.getSheetAt(0).getRow(0);
            assertThat(head.getCell(0).getStringCellValue()).isEqualTo("Agence");
            assertThat(out.getSheetAt(0).getLastRowNum()).isEqualTo(2);
        }
    }

    @Test
    void equivalentSuivantCompleteLesCellulesVidesEtConditions() {
        Map<String, Object> r1 = new LinkedHashMap<>(Map.of("Login demandeur Appro", "", "UTILISATEUR", "jdoe", "Service", "CASHIN"));
        Map<String, Object> r2 = new LinkedHashMap<>(Map.of("Login demandeur Appro", "asmith", "UTILISATEUR", "x", "Service", "CASHOUT"));
        OpModelPipeline.Table t = new OpModelPipeline.Table(List.of("Login demandeur Appro", "UTILISATEUR", "Service"), List.of(r1, r2));

        OpModelPipeline.Table n = OpModelPipeline.normalize(t,
                List.of(new OpModelPipeline.Equivalence("Demandeur", List.of("Login demandeur Appro", "UTILISATEUR"), List.of())));
        assertThat(n.headers()).containsExactly("Demandeur", "Service");
        assertThat(n.rows()).extracting(r -> r.get("Demandeur")).containsExactly("jdoe", "asmith");

        OpModelPipeline.Table c = OpModelPipeline.normalize(t, List.of(new OpModelPipeline.Equivalence("Demandeur",
                List.of("Login demandeur Appro", "UTILISATEUR"),
                List.of(new EquivalenceCondition("Service", List.of("cashout"), "UTILISATEUR")))));
        // Condition vérifiée → équivalent imposé ; aucune condition vérifiée → vide
        assertThat(c.rows()).extracting(r -> r.get("Demandeur")).containsExactly("", "x");
    }

    @Test
    void etapesNonRepriseesSignalees() {
        Map<String, Object> cfg = new LinkedHashMap<>(opgu1Config());
        assertThat(OpModelPipeline.unsupportedSteps(cfg, 0)).isEmpty();
        cfg.put("formatActions", List.of(Map.of("enabled", true, "columns", List.of("Montant"))));
        cfg.put("valueMappings", List.of(Map.of("enabled", false)));
        assertThat(OpModelPipeline.unsupportedSteps(cfg, 2)).containsExactly("formatActions", "columnProcessingRules");
    }

    @Test
    void dateDuJourDansLeNom() {
        LocalDate d = LocalDate.of(2026, 11, 30);
        assertThat(SharepointLink.nameHasDay("OPGU1_20261130.xlsx", d)).isTrue();
        assertThat(SharepointLink.nameHasDay("OPGU1 2026-11-30.xlsx", d)).isTrue();
        assertThat(SharepointLink.nameHasDay("OPGU1_30-11-2026.xlsx", d)).isTrue();
        assertThat(SharepointLink.nameHasDay("OPGU1_30.11.2026.xlsx", d)).isTrue();
        assertThat(SharepointLink.nameHasDay("OPGU1_20261129.xlsx", d)).isFalse();
        assertThat(SharepointLink.nameHasDay("OPGU1_202611301.xlsx", d)).isFalse();
        assertThat(SharepointLink.isWorkbook("~$OPGU1_20261130.xlsx")).isFalse();
        assertThat(SharepointLink.isWorkbook("OPGU1_20261130.xls")).isTrue();
    }

    @Test
    void cheminDuDossierDepuisLeLien() {
        assertThat(SharepointLink.folderPath("https://intouchgroup.sharepoint.com/sites/INTRANETTEST/Shared%20Documents/Forms/AllItems.aspx"
                + "?id=%2Fsites%2FINTRANETTEST%2FShared%20Documents%2FOPGU1&viewid=abc"))
                .isEqualTo("/sites/INTRANETTEST/Shared Documents/OPGU1");
        assertThat(SharepointLink.folderPath("https://intouchgroup.sharepoint.com/sites/INTRANETTEST/Shared%20Documents/OPGU1"))
                .isEqualTo("/sites/INTRANETTEST/Shared Documents/OPGU1");
        assertThat(SharepointLink.folderPath("https://intouchgroup.sharepoint.com/:f:/s/INTRANETTEST/EaBc123")).isNull();
        assertThat(SharepointLink.parseSite("https://intouchgroup-my.sharepoint.com/personal/jean_dupont_intouchgroup_net/Documents/OPGU1"))
                .isEqualTo(new SharepointLink.Site("intouchgroup-my.sharepoint.com", "/personal/jean_dupont_intouchgroup_net"));
        assertThat(SharepointLink.comparablePath(SharepointLink.pathOf("https://x.sharepoint.com/sites/A/Shared%20Documents/")))
                .isEqualTo("/sites/a/shared documents");
        // OneDrive « Mes fichiers » : le site vient du paramètre id=, pas de /my
        String my = "https://intouchgroup-my.sharepoint.com/my?id=%2Fpersonal%2Fjean_dupont_intouchgroup_net%2FDocuments%2FOPGU1";
        assertThat(SharepointLink.folderPath(my)).isEqualTo("/personal/jean_dupont_intouchgroup_net/Documents/OPGU1");
        assertThat(SharepointLink.sitePathOf(SharepointLink.folderPath(my))).isEqualTo("/personal/jean_dupont_intouchgroup_net");
        // Page du site : refusée (ce n'est pas un dossier)
        assertThat(SharepointLink.isSitePage(SharepointLink.folderPath(
                "https://intouchgroup.sharepoint.com/sites/INTRANETTEST/SitePages/Accueil.aspx"))).isTrue();
        assertThat(SharepointLink.isSitePage("/sites/INTRANETTEST/Shared Documents/OPGU1")).isFalse();
        assertThat(SharepointLink.isShareLink("https://intouchgroup.sharepoint.com/:f:/s/INTRANETTEST/EaBc123")).isTrue();
    }

    @Test
    @SuppressWarnings("unchecked")
    void classeurProduitLuParLImportDesOperations() throws Exception {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("Agence", "AG001");
        row.put("Référence", "BR-1");
        row.put("Banque", "ECOBANK");
        row.put("Type Opération", "COMPENSE");
        row.put("Date Opération", LocalDateTime.of(2026, 11, 30, 9, 15));
        row.put("Statut", "OK");
        row.put("Montant", "150 000");
        row.put("PAYS", "SN");
        // ENV : nom du sous-dossier d'environnement du mois (pays › mois › TE › fichier)
        row.put(OpModelPipeline.ENV_COLUMN, com.reconciliation.service.OperationBancaireService.normaliserEnvironnement(" te "));
        byte[] xlsx = OpModelPipeline.toXlsx(OpModelPipeline.toImportRows(List.of(row)));

        com.reconciliation.repository.OperationBancaireRepository repo =
                mock(com.reconciliation.repository.OperationBancaireRepository.class);
        when(repo.findDedupKeysInclusSupprimees(org.mockito.ArgumentMatchers.any(), anyCollection())).thenReturn(List.of());
        when(repo.findByReferenceIn(anyCollection())).thenReturn(List.of());
        when(repo.saveAll(anyList())).thenAnswer(i -> i.getArgument(0));
        com.reconciliation.service.OperationBancaireImportService service = new com.reconciliation.service.OperationBancaireImportService();
        org.springframework.test.util.ReflectionTestUtils.setField(service, "repository", repo);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "auditService",
                mock(com.reconciliation.service.OperationBancaireAuditService.class));

        var res = service.importFile(new BytesMultipartFile("x-operations.xlsx", xlsx), java.util.Set.of());
        assertThat(res.errors).isEmpty();
        assertThat(res.saved).isEqualTo(1);
        org.mockito.ArgumentCaptor<List<com.reconciliation.entity.OperationBancaireEntity>> captor =
                org.mockito.ArgumentCaptor.forClass(List.class);
        verify(repo).saveAll(captor.capture());
        var op = captor.getValue().get(0);
        assertThat(op.getPays()).isEqualTo("SN");
        assertThat(op.getAgence()).isEqualTo("AG001");
        assertThat(op.getReference()).isEqualTo("BR-1");
        assertThat(op.getBo()).isEqualTo("ECOBANK");
        assertThat(op.getMontant()).isEqualTo(150000d);
        assertThat(op.getDateOperation()).isEqualTo(LocalDateTime.of(2026, 11, 30, 9, 15));
        assertThat(op.getStatut()).isEqualTo("OK");
        assertThat(op.getEnvironnement()).isEqualTo("TOTAL");
    }

    @Test
    void sousDossierDuMois() {
        java.time.YearMonth nov = java.time.YearMonth.of(2026, 11);
        for (String ok : List.of("202611", "2026-11", "11-2026", "11_2026", "112026", "Novembre 2026", "NOVEMBRE",
                "Nov", "11 - Novembre", "11", "novembre-2026", "OPGU1 NOVEMBRE 2026")) {
            assertThat(SharepointLink.nameHasMonth(ok, nov)).as(ok).isTrue();
        }
        for (String ko : List.of("202610", "Octobre 2026", "Novembre 2025", "12", "2026", "Décembre", "202612")) {
            assertThat(SharepointLink.nameHasMonth(ko, nov)).as(ko).isFalse();
        }
        assertThat(SharepointLink.nameHasMonth("Août 2026", java.time.YearMonth.of(2026, 8))).isTrue();
        assertThat(SharepointLink.nameHasMonth("Juin", java.time.YearMonth.of(2026, 6))).isTrue();
        assertThat(SharepointLink.nameHasMonth("Juillet", java.time.YearMonth.of(2026, 7))).isTrue();
    }

    @Test
    void fichierGlobalUneFeuilleParPaysToutesLesFeuillesSontLues() throws Exception {
        Workbook wb = new XSSFWorkbook();
        String[][] feuilles = {{"SN", "2"}, {"GA", "3"}, {"CI", "1"}};
        for (String[] f : feuilles) {
            Sheet s = wb.createSheet(f[0]);
            Row h = s.createRow(0);
            h.createCell(0).setCellValue("Reference");
            h.createCell(1).setCellValue("Montant");
            h.createCell(2).setCellValue("Pays");
            for (int i = 1; i <= Integer.parseInt(f[1]); i++) {
                Row r = s.createRow(i);
                r.createCell(0).setCellValue(f[0] + "-" + i);
                r.createCell(1).setCellValue(100 * i);
                r.createCell(2).setCellValue(f[0]);
            }
        }
        // Récapitulatif : autre structure, ignoré
        Sheet recap = wb.createSheet("Recap");
        Row h = recap.createRow(0);
        h.createCell(0).setCellValue("Total");
        h.createCell(1).setCellValue("Nombre");
        recap.createRow(1).createCell(0).setCellValue(600);

        List<String> expected = List.of("Reference", "Montant", "Pays");
        assertThat(OpModelPipeline.readFirstSheet(wb, expected).rows()).hasSize(2);
        OpModelPipeline.Table all = OpModelPipeline.readAllSheets(wb, expected);
        assertThat(all.headers()).containsExactly("Reference", "Montant", "Pays");
        assertThat(all.rows()).extracting(r -> r.get("Pays"))
                .containsExactly("SN", "SN", "GA", "GA", "GA", "CI");
        wb.close();
    }

    @Test
    void fichierCsvExportOpgu1() {
        String csv = "ID Opération;Type Opération;Montant;Statut;Num bordereau;Date opération;groupe de réseau\r\n"
                + "2939947207;APPROVISIONNEMENT_DISTRIBUTEUR;500;OK;EN0013-041226APR1;2026-12-04 21:50:48.0;SN\r\n"
                + "2939838064;COMPENSE;-5,000,000;OK;null;2026-12-04 18:35:09.0;SN\r\n"
                + "\r\n"
                + "2939855402;APPROVISIONNEMENT_DISTRIBUTEUR;\"5,000,000\";OK;\"APS;ML\";2026-12-04 19:18:42.0;ML\r\n";
        // Export Windows (ISO-8859-1 / Windows-1252)
        byte[] latin = csv.getBytes(java.nio.charset.Charset.forName("windows-1252"));
        OpModelPipeline.Table t = OpModelPipeline.readCsv(latin, List.of("Type Opération", "Statut", "groupe de réseau"));
        assertThat(t.headers()).contains("Type Opération", "groupe de réseau");
        assertThat(t.rows()).hasSize(3);
        assertThat(t.rows()).extracting(r -> r.get("groupe de réseau")).containsExactly("SN", "SN", "ML");
        assertThat(t.rows().get(2).get("Num bordereau")).isEqualTo("APS;ML");
        // UTF-8 avec BOM, séparateur virgule
        byte[] utf8 = "﻿Statut,Montant\nOK,12\n".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        OpModelPipeline.Table u = OpModelPipeline.readCsv(utf8, List.of("Statut"));
        assertThat(u.headers()).containsExactly("Statut", "Montant");
        assertThat(u.rows()).hasSize(1);
    }
}

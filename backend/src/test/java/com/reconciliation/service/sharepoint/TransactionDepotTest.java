package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.AutoProcessingModel;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/** Synchronisation SharePoint, groupe « Modèles transaction » : noms déposés et modèle reconnu. */
class TransactionDepotTest {

    private static final LocalDate JOUR = LocalDate.of(2026, 11, 30);

    private static AutoProcessingModel model(String name, String pattern, AutoProcessingModel.FileType type) {
        AutoProcessingModel m = new AutoProcessingModel();
        m.setName(name);
        m.setFilePattern(pattern);
        m.setFileType(type);
        return m;
    }

    @Test
    void nomsDeposesReconnusParLesModelesDuLanceur() {
        String bo = SharepointOpGu1Service.boDepositName("TRXGU1", "BET", "SN", JOUR, "export 30-11-2026");
        assertEquals("TRXGU1_BET_SN_20261130_export-30-11-2026.csv", bo);
        // Fichier posé directement dans le mois (sans environnement)
        assertEquals("USSDGU1_SN_20261130_x.csv", SharepointOpGu1Service.boDepositName("USSDGU1", null, "SN", JOUR, "x"));

        String part = SharepointOpGu1Service.partnerDepositName("AIRTELGA", "BET", "GA", JOUR, "releve");
        assertEquals("AIRTELGA_BET_GA_20261130_releve.csv", part);
        // Service sans sous-dossier d'environnement
        assertEquals("MOOVGA_GA_20261130_releve.csv",
                SharepointOpGu1Service.partnerDepositName("MOOVGA", null, "GA", JOUR, "releve"));

        AutoProcessingModel trx = model("TRXGU1", "*TRXGU1*.csv", AutoProcessingModel.FileType.BO);
        AutoProcessingModel moov = model("MOOV", "*MOOV*.csv", AutoProcessingModel.FileType.PARTNER);
        AutoProcessingModel moovGa = model("MOOVGA", "*MOOVGA*.csv", AutoProcessingModel.FileType.PARTNER);
        assertSame(trx, SharepointOpGu1Service.recognize(List.of(trx), bo));
        // Le motif le plus précis l'emporte
        assertSame(moovGa, SharepointOpGu1Service.recognize(List.of(moov, moovGa), "MOOVGA_HT_GA_20261130_x.csv"));
        assertNull(SharepointOpGu1Service.recognize(List.of(moovGa), part));
    }

    @Test
    void dossierDateCompileLesFichiersParNomDeColonne() {
        String csv = SharepointOpGu1Service.compileCsv(List.of(
                "Date;Montant;Référence\n30/11/2026;100;A1\n",
                "\nreference,date,montant,Frais\nB2,30/11/2026,200,5\n"));
        assertEquals("Date;Montant;Référence;Frais\n30/11/2026;100;A1;\n30/11/2026;200;B2;5\n", csv);
        assertEquals(2, SharepointOpGu1Service.dataLines(csv));
    }

    @Test
    void nomDuFichierRangeSurLeDrive() {
        assertEquals("TRXGU1_SN_20261130.csv", SharepointOpGu1Service.driveFileName("TRXGU1_SN_20261130.csv", JOUR));
        assertEquals("resultat_20261130.csv", SharepointOpGu1Service.driveFileName("resultat.csv", JOUR));
        assertEquals("AIRTEL_GA_20261130.csv", SharepointOpGu1Service.driveFileName("AIRTEL/GA", JOUR));
    }

    @Test
    void globEtLignes() {
        assertTrue(SharepointOpGu1Service.globMatches("*airtelga*.CSV", "AIRTELGA_BET_GA_20261130_x.csv"));
        assertFalse(SharepointOpGu1Service.globMatches("*AIRTELGA*.csv", "AIRTELGA_x.xlsx"));
        assertTrue(SharepointOpGu1Service.globMatches("TRX?GU1.csv", "TRX.GU1.csv"));
        assertFalse(SharepointOpGu1Service.globMatches("TRX.GU1.csv", "TRXAGU1.csv"));
        assertEquals(2, SharepointOpGu1Service.dataLines("a;b\r\n1;2\n\n3;4\n"));
        assertEquals(0, SharepointOpGu1Service.dataLines(""));
    }

    @Test
    void dossierEnvironnementALaRacineDesigneUnFichierGlobal() {
        // TRXGU1 › BET › Décembre › fichier : fichier global ; TRXGU1 › GA › BET › Décembre : Gabon
        for (String env : List.of("BET", "bet", " HT ", "TOTAL", "T-E", "HUBAO", "TOP20", "GU3")) {
            assertTrue(SharepointOpGu1Service.estDossierEnvironnement(env), env);
        }
        for (String pays : List.of("GA", "SN", "SENEGAL", "Côte d'Ivoire", "Décembre", "")) {
            assertFalse(SharepointOpGu1Service.estDossierEnvironnement(pays), pays);
        }
        assertFalse(SharepointOpGu1Service.estDossierEnvironnement(null));
    }

    @Test
    void dossierDeMoisReconnuQuelleQueSoitLAnnee() {
        for (String m : List.of("Décembre", "DECEMBRE", "Octobre 2026", "202611", "2026-11")) {
            assertTrue(SharepointOpGu1Service.estDossierMois(m), m);
        }
        for (String p : List.of("GA", "SENEGAL", "BET", "AIRTELGA")) {
            assertFalse(SharepointOpGu1Service.estDossierMois(p), p);
        }
    }

    @Test
    void arborescenceNormalisee() {
        assertNull(SharepointOpGu1Service.normaliserArborescence("  ", false));
        assertEquals("PAYS/ENV/MOIS", SharepointOpGu1Service.normaliserArborescence("Pays › Environnement › Mois › Fichier", false));
        assertEquals("ENV/PAYS/MOIS", SharepointOpGu1Service.normaliserArborescence("env/pays", false));
        assertEquals("MOIS", SharepointOpGu1Service.normaliserArborescence("Mois", false));
        assertEquals("PAYS/SERVICE/ENV/MOIS", SharepointOpGu1Service.normaliserArborescence("PAYS/SERVICE/ENV/MOIS", true));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("PAYS/PAYS", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("MOIS/PAYS", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("PAYS/AGENCE", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("PAYS/ENV", true));
        // Dossiers au nom fixe, n'importe où (seuls eux suivent le mois)
        assertEquals("PAYS/ENV/DOSSIER:Opérations 2026/MOIS/DOSSIER:Reçus",
                SharepointOpGu1Service.normaliserArborescence("Pays › Env › dossier: Opérations 2026 › Mois › DOSSIER:Reçus › Fichier", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("MOIS/DOSSIER:", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("DOSSIER:a:b", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("MOIS/ENV", false));
        assertTrue(SharepointOpGu1Service.memeNom(" operations ", "Opérations"));
        // Numéro de compte (opérations bancaires : pays › compte › mois), niveau variable
        assertEquals("PAYS/COMPTE/MOIS", SharepointOpGu1Service.normaliserArborescence("Pays › Numéro compte › Mois › Fichier", false));
        assertEquals("PAYS/COMPTE/MOIS", SharepointOpGu1Service.normaliserArborescence("PAYS/numero de compte", false));
        assertThrows(IllegalArgumentException.class, () -> SharepointOpGu1Service.normaliserArborescence("COMPTE/PAYS/COMPTE", false));
    }

    @Test
    void niveauxDeRangement() {
        com.reconciliation.entity.SharepointOpGu1ConfigEntity c = new com.reconciliation.entity.SharepointOpGu1ConfigEntity();
        c.setGroupe("TRANSACTION");
        c.setRoleFichiers("BO");
        assertEquals(List.of("PAYS", "ENV"), SharepointOpGu1Service.niveauxRangement(c));
        assertNull(SharepointOpGu1Service.niveauxConfigures(c));
        c.setArborescence("ENV/PAYS/MOIS");
        assertEquals(List.of("ENV", "PAYS"), SharepointOpGu1Service.niveauxRangement(c));
        c.setRoleFichiers("PARTENAIRE");
        c.setArborescence(null);
        assertEquals(List.of("PAYS", "SERVICE", "ENV"), SharepointOpGu1Service.niveauxRangement(c));
        assertEquals(List.of(), SharepointOpGu1Service.dossiersApresMois(c));
        c.setArborescence("PAYS/SERVICE/DOSSIER:LOTS/MOIS/DOSSIER:A/DOSSIER:B");
        assertEquals(List.of("PAYS", "SERVICE", "DOSSIER:LOTS"), SharepointOpGu1Service.niveauxRangement(c));
        assertEquals(List.of("A", "B"), SharepointOpGu1Service.dossiersApresMois(c));
    }

    @Test
    void fichiersVusListeLeContenuDuPlusRecentAuPlusAncien() {
        var vieux = new GraphClient.DriveChild("d", "1", "OPBANK_01122026.xlsx", false, java.time.OffsetDateTime.parse("2026-12-01T08:00:00Z"), null);
        var recent = new GraphClient.DriveChild("d", "2", "Releve 03-12-26.xlsx", false, java.time.OffsetDateTime.parse("2026-12-03T08:00:00Z"), null);
        var sousDossier = new GraphClient.DriveChild("d", "3", "BET", true, null, null);
        assertEquals(" Contenu lu : Releve 03-12-26.xlsx, OPBANK_01122026.xlsx, BET/.",
                SharepointOpGu1Service.fichiersVus(List.of(vieux, sousDossier, recent)));
        assertEquals(" Dossier vide.", SharepointOpGu1Service.fichiersVus(List.of()));
    }

    @Test
    void unLancementDuJourChercheEnPrioriteLaVeille() {
        // Synchronisation du 5 : données du 4 ; changement de mois et d'année compris
        assertEquals(LocalDate.of(2026, 12, 4), SharepointOpGu1Service.jourCible(LocalDate.of(2026, 12, 5)));
        assertEquals(LocalDate.of(2026, 11, 30), SharepointOpGu1Service.jourCible(LocalDate.of(2026, 12, 1)));
        assertEquals(LocalDate.of(2026, 12, 31), SharepointOpGu1Service.jourCible(LocalDate.of(2027, 1, 1)));
    }
}

package com.reconciliation.service.sharepoint;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/** Onglet « relevés » (OPBANK) : numéro de compte lu dans le nom du fichier, dates écartées. */
class SharepointReleveImportTest {

    private static final LocalDate JOUR = LocalDate.of(2026, 12, 2);

    @Test
    void numeroDuCompteDansLeNomSansLaDate() {
        assertEquals(List.of("40001234567"),
                SharepointReleveImport.candidatsNumero("40001234567_20261202.xlsx", JOUR));
        assertEquals(List.of("40001234567"),
                SharepointReleveImport.candidatsNumero("Releve BGFI 40001234567 02122026.xls", JOUR));
        // Numéro alphanumérique (ex. RIB) conservé, en majuscules
        assertEquals(List.of("GA0410001234567"),
                SharepointReleveImport.candidatsNumero("ga0410001234567.csv", JOUR));
        // Une autre date du nom n'est pas un compte
        assertEquals(List.of(), SharepointReleveImport.candidatsNumero("releve_20261130.xlsx", JOUR));
        assertEquals(List.of(), SharepointReleveImport.candidatsNumero(null, JOUR));
    }
}

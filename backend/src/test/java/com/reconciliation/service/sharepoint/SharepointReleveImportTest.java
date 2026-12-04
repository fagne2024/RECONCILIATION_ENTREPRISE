package com.reconciliation.service.sharepoint;

import com.reconciliation.repository.CompteRepository;
import com.reconciliation.repository.ReleveBancaireRepository;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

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

    @Test
    void numeroDuCompteLuDansLeDossierQuandLeNomNeLePortePas() {
        var comptes = Mockito.mock(CompteRepository.class);
        var releves = Mockito.mock(ReleveBancaireRepository.class);
        Mockito.when(comptes.findByNumeroCompte(Mockito.anyString())).thenReturn(java.util.Optional.empty());
        Mockito.when(releves.findFirstByNumeroCompteAndBanqueIsNotNullOrderByDateComptableDescIdDesc(Mockito.anyString()))
                .thenReturn(java.util.Optional.empty());
        var imp = new SharepointReleveImport(null, releves, comptes);
        LocalDate jour = LocalDate.of(2026, 12, 3);
        // OPBANK › BF › 101090015544 › DECEMBRE › 03122026.xls
        assertEquals("101090015544", imp.numeroCompte("03122026.xls", "101090015544", jour));
        assertEquals("101090015544", imp.numeroCompte("03122026.xls", "101090015544 - SGBF", jour));
        // Le nom du fichier reste prioritaire
        assertEquals("40001234567", imp.numeroCompte("40001234567_03122026.xls", "101090015544", jour));
        assertNull(imp.numeroCompte("03122026.xls", null, jour));
    }
}

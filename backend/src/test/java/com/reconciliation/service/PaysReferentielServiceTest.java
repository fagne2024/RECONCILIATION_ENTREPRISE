package com.reconciliation.service;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Référentiel des pays (Configuration › Pays) : correspondances nom ↔ code et décalage GMT. */
class PaysReferentielServiceTest {

    @AfterEach
    void nettoyer() {
        TenantContext.clear();
    }

    private static PaysEntity pays(String code, String nom) {
        return new PaysEntity(code, nom);
    }

    private PaysReferentielService serviceAvec(PaysRepository repo) {
        TenantContext.set(1L);
        return new PaysReferentielService(repo);
    }

    @Test
    void paysAjouteReconnuParSonNomSansAccentsNiCasse() {
        PaysRepository repo = mock(PaysRepository.class);
        when(repo.findAll()).thenReturn(List.of(pays("CD", "RD Congo"), pays("SS", "Soudan du Sud")));
        PaysReferentielService service = serviceAvec(repo);

        assertEquals(Optional.of("SS"), service.codePourNom("SOUDAN-DU-SUD"));
        assertEquals(Optional.of("CD"), service.codePourNom(" rd congo "));
        assertEquals(Optional.of("Soudan du Sud"), service.nomPourCode("ss"));
        assertTrue(service.codePourNom("Atlantide").isEmpty());
    }

    @Test
    void deuxCodesPourUnMemeNomLeCodeLePlusCourtGagneEtGnlEstIgnore() {
        PaysRepository repo = mock(PaysRepository.class);
        when(repo.findAll()).thenReturn(List.of(
            pays("CITCH", "Côte d'Ivoire"), pays("CI", "Côte d'Ivoire"), pays("GNL", "GNL - Tous les pays")));
        PaysReferentielService service = serviceAvec(repo);

        assertEquals(Optional.of("CI"), service.codePourNom("COTE D'IVOIRE"));
        assertTrue(service.nomPourCode("GNL").isEmpty());
    }

    @Test
    void cacheReutiliseJusquaInvalidation() {
        PaysRepository repo = mock(PaysRepository.class);
        when(repo.findAll()).thenReturn(List.of(pays("SS", "Soudan du Sud")));
        PaysReferentielService service = serviceAvec(repo);

        service.codePourNom("Soudan du Sud");
        service.nomPourCode("SS");
        verify(repo, times(1)).findAll();

        service.invalider();
        service.nomPourCode("SS");
        verify(repo, times(2)).findAll();
    }

    @Test
    void sansEntrepriseAucuneCorrespondanceNiLecture() {
        PaysRepository repo = mock(PaysRepository.class);
        PaysReferentielService service = new PaysReferentielService(repo);
        TenantContext.set(TenantContext.NO_TENANT);

        assertTrue(service.codePourNom("Soudan du Sud").isEmpty());
        verify(repo, times(0)).findAll();
    }

    @Test
    void decalageGmtFacultatifBorneAuQuartDHeure() {
        assertNull(PaysService.validerUtcOffset(null));
        assertEquals(new BigDecimal("1.00"), PaysService.validerUtcOffset(new BigDecimal("1")));
        assertEquals(new BigDecimal("5.75"), PaysService.validerUtcOffset(new BigDecimal("5.75")));
        assertEquals(new BigDecimal("-3.50"), PaysService.validerUtcOffset(new BigDecimal("-3.5")));
        assertThrows(IllegalArgumentException.class, () -> PaysService.validerUtcOffset(new BigDecimal("15")));
        assertThrows(IllegalArgumentException.class, () -> PaysService.validerUtcOffset(new BigDecimal("-13")));
        assertThrows(IllegalArgumentException.class, () -> PaysService.validerUtcOffset(new BigDecimal("1.3")));
    }
}

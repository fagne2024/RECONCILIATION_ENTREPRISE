package com.reconciliation.service;

import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.repository.OperationBancaireRepository;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.repository.ReleveBancaireRepository;
import com.reconciliation.repository.SuiviCompenseOpRepository;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Check des compensations client : rapprochement du suivi compense sur date + montant quand
 * l'agence de l'opération ne correspond pas, et récupération de l'agence du suivi.
 */
class OperationBancaireCheckServiceCompensationClientTest {

    private OperationBancaireRepository opRepo;
    private SuiviCompenseOpRepository suiviRepo;
    private OperationBancaireCheckService service;

    private void init(List<OperationBancaireEntity> ops, List<SuiviCompenseOpEntity> suivis) {
        opRepo = mock(OperationBancaireRepository.class);
        suiviRepo = mock(SuiviCompenseOpRepository.class);
        PaysRepository paysRepo = mock(PaysRepository.class);
        when(opRepo.findAll()).thenReturn(ops);
        when(suiviRepo.findAll()).thenReturn(suivis);
        when(paysRepo.findAll()).thenReturn(List.of());
        service = new OperationBancaireCheckService();
        ReflectionTestUtils.setField(service, "operationRepository", opRepo);
        ReflectionTestUtils.setField(service, "suiviRepository", suiviRepo);
        ReflectionTestUtils.setField(service, "releveRepository", mock(ReleveBancaireRepository.class));
        ReflectionTestUtils.setField(service, "auditService", mock(OperationBancaireAuditService.class));
        ReflectionTestUtils.setField(service, "paysRepository", paysRepo);
    }

    private static OperationBancaireEntity op(long id, String type, String agence, double montant) {
        OperationBancaireEntity o = new OperationBancaireEntity();
        o.setId(id);
        o.setTypeOperation(type);
        o.setAgence(agence);
        o.setMontant(montant);
        o.setDateOperation(LocalDate.of(2026, 11, 2).atStartOfDay());
        return o;
    }

    private static SuiviCompenseOpEntity suivi(long id, String agence, double montant, String ref) {
        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setId(id);
        s.setCodeAgence(agence);
        s.setMontant(montant);
        s.setDateOperation(LocalDate.of(2026, 11, 2));
        s.setBanque("SGBCI");
        s.setReference(ref);
        s.setIdTicket("GLPI-" + id);
        return s;
    }

    @Test
    void compensationClientEstUneCompensation() {
        assertTrue(OperationBancaireCheckService.isCompensation("COMPENSATION_CLIENT"));
        assertTrue(OperationBancaireCheckService.isCompensationClient("COMPENSATION_CLIENT"));
        assertTrue(OperationBancaireCheckService.isCompensationClient("Compense_client"));
        assertFalse(OperationBancaireCheckService.isCompensationClient("COMPENSE_FOURNISSEUR"));
    }

    @Test
    void compensationClientSansAgenceRapprocheeSurDateEtMontantEtRecupereLAgence() {
        init(List.of(op(1, "COMPENSATION_CLIENT", "N/A", 4000)),
                List.of(suivi(10, "ONUF6873", 4000, "ONUF6873-20261102CP1")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSATION_CLIENT");

        assertTrue(r.compensation());
        assertEquals(1, r.matched());
        OperationBancaireCheckService.CheckRow row = r.rows().get(0);
        assertEquals("MATCH", row.status());
        assertEquals("SGBCI", row.banque());
        assertEquals("ONUF6873-20261102CP1", row.reference());
        assertEquals("ONUF6873", row.agenceRecuperee());
        assertEquals("MATCH", r.suiviRows().get(0).status());
    }

    @Test
    void laCleAvecAgenceRestePrioritaire() {
        // L'opération ONUF a sa ligne exacte ; l'opération N/A prend l'autre ligne de même montant.
        init(List.of(op(1, "COMPENSATION_CLIENT", "N/A", 4000), op(2, "COMPENSATION_CLIENT", "ONUF6873", 4000)),
                List.of(suivi(10, "ONUF6873", 4000, "REF-ONUF"), suivi(11, "ABCD1234", 4000, "REF-ABCD")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSATION_CLIENT");

        assertEquals(2, r.matched());
        OperationBancaireCheckService.CheckRow na = r.rows().stream().filter(x -> x.operationId() == 1).findFirst().orElseThrow();
        OperationBancaireCheckService.CheckRow onuf = r.rows().stream().filter(x -> x.operationId() == 2).findFirst().orElseThrow();
        assertEquals("REF-ONUF", onuf.reference());
        assertEquals("ONUF6873", onuf.agenceRecuperee());
        assertEquals("REF-ABCD", na.reference());
        assertEquals("ABCD1234", na.agenceRecuperee());
    }

    @Test
    void autresCompensationsRestentSurDateAgenceMontant() {
        init(List.of(op(1, "COMPENSE_FOURNISSEUR", "N/A", 4000)),
                List.of(suivi(10, "ONUF6873", 4000, "REF")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals(0, r.matched());
        assertNull(r.rows().get(0).agenceRecuperee());
    }

    @Test
    @SuppressWarnings("unchecked")
    void validationReporteLAgencePourLaCompensationClientSeulement() {
        OperationBancaireEntity client = op(1, "COMPENSATION_CLIENT", "N/A", 4000);
        OperationBancaireEntity fournisseur = op(2, "COMPENSE_FOURNISSEUR", "CODEGU", 5000);
        init(List.of(), List.of());
        when(opRepo.findAllById(anyIterable())).thenReturn(List.of(client, fournisseur));

        int n = service.apply(List.of(
                new OperationBancaireCheckService.ApplyItem(1L, "SGBCI", "REF1", "G1", "ONUF6873"),
                new OperationBancaireCheckService.ApplyItem(2L, "SGBCI", "REF2", "G2", "AUTRE")));

        assertEquals(2, n);
        ArgumentCaptor<List<OperationBancaireEntity>> captor = ArgumentCaptor.forClass(List.class);
        verify(opRepo).saveAll(captor.capture());
        assertEquals("ONUF6873", client.getAgence());
        assertEquals("REF1", client.getReference());
        assertEquals("SGBCI", client.getBo());
        assertTrue(client.getCheckValide());
        assertEquals("CODEGU", fournisseur.getAgence());
    }
}

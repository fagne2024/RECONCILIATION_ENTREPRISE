package com.reconciliation.service;

import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.repository.OperationBancaireRepository;
import com.reconciliation.repository.PaysRepository;
import com.reconciliation.repository.ReleveBancaireRepository;
import com.reconciliation.repository.SuiviCompenseOpRepository;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Check des compenses : une opération d'agence « code GU » est rapprochée d'une ligne de suivi
 * CASH-IN / CASH-OUT sur date + montant (montant opposé préféré), avec banque, référence et ID ticket.
 */
class OperationBancaireCheckServiceCodeGuTest {

    private OperationBancaireCheckService service;

    private void init(List<OperationBancaireEntity> ops, List<SuiviCompenseOpEntity> suivis) {
        OperationBancaireRepository opRepo = mock(OperationBancaireRepository.class);
        SuiviCompenseOpRepository suiviRepo = mock(SuiviCompenseOpRepository.class);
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

    private static OperationBancaireEntity op(long id, String agence, double montant) {
        OperationBancaireEntity o = new OperationBancaireEntity();
        o.setId(id);
        o.setTypeOperation("COMPENSE_FOURNISSEUR");
        o.setAgence(agence);
        o.setMontant(montant);
        o.setDateOperation(LocalDate.of(2026, 12, 14).atStartOfDay());
        return o;
    }

    private static SuiviCompenseOpEntity suivi(long id, String service, double montant, String ref) {
        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setId(id);
        s.setService(service);
        s.setMontant(montant);
        s.setDateOperation(LocalDate.of(2026, 12, 14));
        s.setBanque("AFRILAND");
        s.setReference(ref);
        s.setIdTicket("GLPI-" + id);
        return s;
    }

    @Test
    void reconnaitLesLibellesCodeGuEtCashInOut() {
        assertTrue(OperationBancaireCheckService.estCodeGu("CODEGU"));
        assertTrue(OperationBancaireCheckService.estCodeGu(" Code GU "));
        assertFalse(OperationBancaireCheckService.estCodeGu("ONUF6873"));
        assertTrue(OperationBancaireCheckService.estCashInOut("CASH-IN"));
        assertTrue(OperationBancaireCheckService.estCashInOut("MTN cash out"));
        assertTrue(OperationBancaireCheckService.estCashInOut("Cash_in / Cash_out"));
        assertTrue(OperationBancaireCheckService.estCashInOut("CASHINMTNCM,CASHOUTMTNCM1"));
        assertTrue(OperationBancaireCheckService.estCashInOut("CASHOUTMTNCM1"));
        assertFalse(OperationBancaireCheckService.estCashInOut("MTN CM PAIEMENT MARCHAND"));
        assertTrue(OperationBancaireCheckService.estCashInOut("MTN_CASH_IN"));
        assertFalse(OperationBancaireCheckService.estCashInOut(null));
    }

    @Test
    void codeGuRapprocheDuSuiviCashInAvecLeMontantOppose() {
        init(List.of(op(1, "CODEGU", 29_000_000)),
                List.of(suivi(10, "CASH-OUT", 29_000_000, "REF-MEME-SIGNE"),
                        suivi(11, "CASHINMTNCM,CASHOUTMTNCM1", -29_000_000, "MTNHT-091126AP1")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals(1, r.matched());
        OperationBancaireCheckService.CheckRow row = r.rows().get(0);
        assertEquals("MATCH", row.status());
        assertEquals("MTNHT-091126AP1", row.reference());
        assertEquals("GLPI-11", row.idGlpi());
        assertEquals("AFRILAND", row.banque());
        assertNull(row.agenceRecuperee());
    }

    @Test
    void aDefautDeMontantOpposeLeMemeMontantConvient() {
        init(List.of(op(1, "CODEGU", -29_000_000)),
                List.of(suivi(10, "CASH-IN CASH-OUT", -29_000_000, "REF")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals("REF", r.rows().get(0).reference());
    }

    @Test
    void sansCodeGuOuSansCashLeRapprochementNeSeFaitPas() {
        init(List.of(op(1, "AUTRE", 29_000_000), op(2, "CODEGU", 5_000)),
                List.of(suivi(10, "CASH-IN", -29_000_000, "R1"), suivi(11, "FOURNISSEUR X", -5_000, "R2")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals(0, r.matched());
    }

    @Test
    void chaqueLigneDeSuiviNeSertQuUneFois() {
        init(List.of(op(1, "CODEGU", 29_000_000), op(2, "CODEGU", 29_000_000)),
                List.of(suivi(10, "CASH-IN", -29_000_000, "R1")));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals(1, r.matched());
        assertEquals(1, r.gaps());
    }

    private static SuiviCompenseOpEntity suiviLe(long id, String service, double montant, String ref, LocalDate date) {
        SuiviCompenseOpEntity s = suivi(id, service, montant, ref);
        s.setDateOperation(date);
        return s;
    }

    @Test
    void casReelSuiviDateAvantLOperation() {
        // Opération CODEGU du 14/12 à −29 000 000 ; suivi CASHINMTNCM,CASHOUTMTNCM1 du 09/11 à +29 000 000
        init(List.of(op(1, "CODEGU", -29_000_000)),
                List.of(suiviLe(10, "CASHINMTNCM,CASHOUTMTNCM1", 29_000_000, "MTNHT-091126AP1", LocalDate.of(2026, 11, 9))));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR");

        assertEquals(1, r.matched());
        assertEquals("MTNHT-091126AP1", r.rows().get(0).reference());
        assertEquals("GLPI-10", r.rows().get(0).idGlpi());
        assertEquals("MATCH", r.suiviRows().get(0).status());
        assertEquals(1L, r.suiviRows().get(0).operationId());
    }

    @Test
    void entreDeuxLignesLaDatePlusProcheEstRetenue() {
        init(List.of(op(1, "CODEGU", -29_000_000)),
                List.of(suiviLe(10, "CASHINMTNCM", 29_000_000, "ANCIENNE", LocalDate.of(2026, 9, 1)),
                        suiviLe(11, "CASHOUTMTNCM1", 29_000_000, "PROCHE", LocalDate.of(2026, 11, 9))));

        assertEquals("PROCHE", service.check("COMPENSE_FOURNISSEUR").rows().get(0).reference());
    }

    @Test
    void ligneHorsPeriodeRetenuePourLeCodeGu() {
        init(List.of(op(1, "CODEGU", -29_000_000)),
                List.of(suiviLe(10, "CASHINMTNCM", 29_000_000, "NOV", LocalDate.of(2026, 11, 9))));

        OperationBancaireCheckService.CheckResult r = service.check("COMPENSE_FOURNISSEUR",
                LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31));

        assertEquals("NOV", r.rows().get(0).reference());
    }
}

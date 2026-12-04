package com.reconciliation.service;

import com.reconciliation.entity.OPPARTEntity;
import com.reconciliation.repository.OPPARTRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.*;

/** Contrôle de doublons OPPART à la sauvegarde (lot depuis l'écart partenaire, création unitaire). */
class OPPARTServiceDoublonTest {

    private OPPARTRepository repo;
    private OPPARTService service;

    @BeforeEach
    void setUp() {
        repo = mock(OPPARTRepository.class);
        when(repo.findByNormalizedIdTransactions(anyList())).thenReturn(List.of());
        when(repo.findByNormalizedClientsAndDates(anyList(), any(), any())).thenReturn(List.of());
        when(repo.save(any(OPPARTEntity.class))).thenAnswer(i -> i.getArgument(0));
        service = new OPPARTService();
        ReflectionTestUtils.setField(service, "oppartRepository", repo);
    }

    private static OPPARTEntity ligne(String idTrx, String client, String montant, LocalDateTime date) {
        OPPARTEntity o = new OPPARTEntity();
        o.setIdTransaction(idTrx);
        o.setClient(client);
        o.setTypeOp("Compense_client");
        o.setPays("SN");
        o.setMontant(new BigDecimal(montant));
        o.setDateOperation(date);
        return o;
    }

    @Test
    @SuppressWarnings("unchecked")
    void lotIgnoreLesLignesDejaEnBaseEtRepeteesDansLeLot() {
        LocalDateTime d = LocalDateTime.of(2026, 12, 3, 10, 0);
        // Déjà en base : même ligne, date sans heure et casse / espaces différents
        when(repo.findByNormalizedIdTransactions(anyList()))
                .thenReturn(List.of(ligne("TRX-1", "client a", "1500.00", d.toLocalDate().atStartOfDay())));

        List<OPPARTEntity> lot = new ArrayList<>(List.of(
                ligne(" trx-1 ", "CLIENT A", "1500", d),   // doublon en base
                ligne("TRX-2", "CLIENT B", "200", d),      // nouvelle
                ligne("TRX-2", "CLIENT B", "200", d)));    // répétée dans le lot
        Map<String, Object> res = service.createOPPARTBatch(lot);

        assertThat(res.get("successCount")).isEqualTo(1);
        assertThat(res.get("duplicateCount")).isEqualTo(2);
        assertThat((List<String>) res.get("duplicates"))
                .anyMatch(s -> s.startsWith("Ligne 1 ") && s.contains("ID transaction trx-1"))
                .anyMatch(s -> s.startsWith("Ligne 3 "));
        assertThat(res.get("errorCount")).isEqualTo(0);
        verify(repo, times(1)).save(any(OPPARTEntity.class));
    }

    @Test
    void creationUnitaireRefuseUnDoublon() {
        LocalDateTime d = LocalDateTime.of(2026, 12, 3, 10, 0);
        when(repo.findByNormalizedIdTransactions(anyList())).thenReturn(List.of(ligne("TRX-9", "C", "10", d)));

        assertThatThrownBy(() -> service.createOPPART(ligne("TRX-9", "C", "10", d)))
                .isInstanceOf(OPPARTService.DoublonOppartException.class)
                .hasMessageContaining("TRX-9");
        verify(repo, never()).save(any(OPPARTEntity.class));

        // Même ID transaction mais autre montant : ce n'est pas un doublon
        assertThat(service.createOPPART(ligne("TRX-9", "C", "11", d))).isNotNull();
    }
}

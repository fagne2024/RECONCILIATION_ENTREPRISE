package com.reconciliation.service;

import com.reconciliation.entity.OPPARTEntity;
import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.repository.OPPARTRepository;
import com.reconciliation.repository.OperationBancaireRepository;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Liaison OPPART ↔ opérations bancaires : pays, jour, type, agence (= client) et montant. */
class OppartOperationBancaireLienServiceTest {

    private static OPPARTEntity oppart(long id, String client, String typeOp, String montant,
                                       LocalDateTime date, String pays) {
        OPPARTEntity o = new OPPARTEntity();
        o.setId(id);
        o.setClient(client);
        o.setTypeOp(typeOp);
        o.setMontant(new BigDecimal(montant));
        o.setDateOperation(date);
        o.setPays(pays);
        return o;
    }

    private static OperationBancaireEntity op(long id, String agence, String type, double montant,
                                              LocalDateTime date, String pays, String codePays) {
        OperationBancaireEntity o = new OperationBancaireEntity();
        o.setId(id);
        o.setAgence(agence);
        o.setTypeOperation(type);
        o.setMontant(montant);
        o.setDateOperation(date);
        o.setPays(pays);
        o.setCodePays(codePays);
        return o;
    }

    private static final LocalDateTime JOUR = LocalDateTime.of(2026, 11, 20, 9, 15);

    @Test
    void lesCinqCriteresDoiventCorrespondre() {
        OPPARTEntity o = oppart(1, "Airtel Money", "COMPENSE_BO", "-1500000.000", JOUR, "Côte d'Ivoire");
        // Même jour (autre heure), montant en valeur absolue, pays ou code pays, accents / casse ignorés
        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(10, "AIRTEL MONEY", "Compense", 1_500_000d, JOUR.withHour(17), "COTE D IVOIRE", "CI"))).isTrue();
        assertThat(OppartOperationBancaireLienService.correspond(
                oppart(2, "AIRTEL MONEY", "COMPENSE", "1500000", JOUR, "CI"),
                op(10, "AIRTEL MONEY", "Compense", 1_500_000d, JOUR, "Côte d'Ivoire", "CI"))).isTrue();

        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(11, "AIRTEL MONEY", "Compense", 1_500_000d, JOUR.plusDays(1), "CI", "CI"))).isFalse();
        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(12, "MOOV", "Compense", 1_500_000d, JOUR, "CI", "CI"))).isFalse();
        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(13, "AIRTEL MONEY", "Appro", 1_500_000d, JOUR, "CI", "CI"))).isFalse();
        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(14, "AIRTEL MONEY", "Compense", 1_499_000d, JOUR, "CI", "CI"))).isFalse();
        assertThat(OppartOperationBancaireLienService.correspond(o,
                op(15, "AIRTEL MONEY", "Compense", 1_500_000d, JOUR, "SN", "SN"))).isFalse();
    }

    @Test
    void typeAbregeEtDateDeRepli() {
        assertThat(OppartOperationBancaireLienService.memeType("APPRO_PART", "Approvisionnement")).isTrue();
        assertThat(OppartOperationBancaireLienService.memeType("Régularisation", "REGULARISATION")).isTrue();
        // Abréviation trop courte : refusée
        assertThat(OppartOperationBancaireLienService.memeType("AP", "Approvisionnement")).isFalse();
        assertThat(OppartOperationBancaireLienService.memeType(null, "Compense")).isFalse();

        OPPARTEntity sansDateBo = oppart(3, "X", "Compense", "10", null, "CI");
        sansDateBo.setDateOperationPart(JOUR);
        assertThat(OppartOperationBancaireLienService.jourOppart(sansDateBo)).isEqualTo(JOUR.toLocalDate());
    }

    @Test
    void uneRequeteParJourEtOrdreDesIdentifiants() {
        OPPARTRepository oppartRepo = mock(OPPARTRepository.class);
        OperationBancaireRepository opRepo = mock(OperationBancaireRepository.class);
        OPPARTEntity a = oppart(1, "AG", "Compense", "100", JOUR, "CI");
        OPPARTEntity b = oppart(2, "AG", "Compense", "200", JOUR.withHour(20), "CI");
        when(oppartRepo.findAllById(any())).thenReturn(List.of(a, b));
        when(opRepo.findByDateOperationBetween(any(), any())).thenReturn(List.of(
                op(10, "AG", "Compense", 200d, JOUR, "CI", "CI"),
                op(11, "AG", "Compense", 100d, JOUR, "CI", "CI")));

        var res = new OppartOperationBancaireLienService(oppartRepo, opRepo, mock(OperationBancaireService.class)).operationsLiees(List.of(2L, 1L, 2L, 99L));
        assertThat(res).extracting(c -> c.oppart().getId()).containsExactly(2L, 1L);
        assertThat(res.get(0).operations()).extracting(OperationBancaireEntity::getId).containsExactly(10L);
        assertThat(res.get(1).operations()).extracting(OperationBancaireEntity::getId).containsExactly(11L);
        verify(opRepo, times(1)).findByDateOperationBetween(any(), any());

        assertThatThrownBy(() -> new OppartOperationBancaireLienService(oppartRepo, opRepo, mock(OperationBancaireService.class))
                .operationsLiees(java.util.stream.LongStream.rangeClosed(1, 501).boxed().toList()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void lierEnregistreLesOperationsEtPasseLaLigneOk() {
        OPPARTRepository oppartRepo = mock(OPPARTRepository.class);
        OperationBancaireRepository opRepo = mock(OperationBancaireRepository.class);
        OPPARTEntity a = oppart(1, "AG", "Compense", "100", JOUR, "CI");
        a.setOperationsBancairesLiees("7");
        when(oppartRepo.findById(1L)).thenReturn(java.util.Optional.of(a));
        when(oppartRepo.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(opRepo.findAllById(any())).thenReturn(List.of(
                op(7, "AG", "Compense", 100d, JOUR, "CI", "CI"),
                op(10, "AG", "Compense", 100d, JOUR, "CI", "CI")));
        OperationBancaireService opService = mock(OperationBancaireService.class);
        var service = new OppartOperationBancaireLienService(oppartRepo, opRepo, opService);

        var res = service.lier(List.of(new OppartOperationBancaireLienService.Lien(1L, List.of(10L, 7L))));
        assertThat(res.get(0).getOperationsBancairesLiees()).isEqualTo("7,10");
        assertThat(res.get(0).getStatut()).isEqualTo(OPPARTEntity.STATUT_OK);
        // Les opérations bancaires liées passent au statut de réconciliation OK
        verify(opService).updateReconStatus(10L, "OK");
        verify(opService).updateReconStatus(7L, "OK");

        // Opération inexistante : rien n'est lié
        when(opRepo.findAllById(any())).thenReturn(List.of());
        assertThatThrownBy(() -> service.lier(List.of(new OppartOperationBancaireLienService.Lien(1L, List.of(99L)))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("99");

        // Délier : la ligne repasse En cours, sauf si elle garde un token OPPART ; l'opération 10,
        // encore liée à une autre ligne, reste OK ; l'opération 7 repasse En cours.
        OPPARTEntity autre = oppart(2, "AG", "Compense", "100", JOUR, "CI");
        autre.setOperationsBancairesLiees("10");
        when(oppartRepo.findAutresLignesLiees(1L)).thenReturn(List.of(autre));
        assertThat(service.delier(1L).getStatut()).isEqualTo(OPPARTEntity.STATUT_EN_COURS);
        verify(opService).updateReconStatus(7L, "KO");
        verify(opService, org.mockito.Mockito.never()).updateReconStatus(10L, "KO");
        assertThat(a.getOperationsBancairesLiees()).isNull();
        a.setToken("OPP-X");
        a.setOperationsBancairesLiees("7");
        a.setStatut(OPPARTEntity.STATUT_OK);
        assertThat(service.delier(1L).getStatut()).isEqualTo(OPPARTEntity.STATUT_OK);
    }

    @Test
    void lesOperationsDejaLieesSontRenvoyeesMemeSiEllesNeCorrespondentPlus() {
        OPPARTRepository oppartRepo = mock(OPPARTRepository.class);
        OperationBancaireRepository opRepo = mock(OperationBancaireRepository.class);
        OPPARTEntity a = oppart(1, "AG", "Compense", "100", JOUR, "CI");
        a.setOperationsBancairesLiees("50,404");
        when(oppartRepo.findAllById(any())).thenReturn(List.of(a));
        when(opRepo.findByDateOperationBetween(any(), any())).thenReturn(List.of(
                op(11, "AG", "Compense", 100d, JOUR, "CI", "CI")));
        // 50 liée mais d'un autre jour ; 404 supprimée depuis (non renvoyée)
        when(opRepo.findAllById(any())).thenReturn(List.of(op(50, "AG", "Compense", 100d, JOUR.minusDays(3), "CI", "CI")));

        var c = new OppartOperationBancaireLienService(oppartRepo, opRepo, mock(OperationBancaireService.class)).operationsLiees(List.of(1L)).get(0);
        assertThat(c.operations()).extracting(OperationBancaireEntity::getId).containsExactly(50L, 11L);
        assertThat(c.idsLiees()).containsExactly(50L);
    }

    @Test
    void lectureDesIdentifiantsEtStatutApresRetraitDuToken() {
        assertThat(OppartOperationBancaireLienService.lireIds(" 3, 5,3;x ")).containsExactly(3L, 5L);
        assertThat(OppartOperationBancaireLienService.lireIds(null)).isEmpty();
        OPPARTEntity o = oppart(1, "AG", "Compense", "1", JOUR, "CI");
        assertThat(OPPARTService.statutApresRetraitToken(o)).isEqualTo(OPPARTEntity.STATUT_EN_COURS);
        o.setOperationsBancairesLiees("4");
        assertThat(OPPARTService.statutApresRetraitToken(o)).isEqualTo(OPPARTEntity.STATUT_OK);
    }
}

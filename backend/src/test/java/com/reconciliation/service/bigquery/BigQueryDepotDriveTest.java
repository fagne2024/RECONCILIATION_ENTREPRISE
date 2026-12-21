package com.reconciliation.service.bigquery;

import com.reconciliation.entity.BigQueryQueryEntity;
import com.reconciliation.repository.BigQueryConfigRepository;
import com.reconciliation.repository.BigQueryExtractRepository;
import com.reconciliation.repository.BigQueryQueryRepository;
import com.reconciliation.service.EntrepriseWatchFolderService;
import com.reconciliation.service.bigquery.BigQueryReconciliationService.QueryRequest;
import com.reconciliation.service.sharepoint.SecretCipher;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service.DriveDestination;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Destination « drive » d'une requête BigQuery (onglet « Modèles transaction »). */
class BigQueryDepotDriveTest {

    private static final String SQL = "SELECT * FROM `p.d.t` WHERE DATE(d) = @date";

    private BigQueryReconciliationService service;

    @BeforeEach
    void setUp() {
        BigQueryQueryRepository queries = mock(BigQueryQueryRepository.class);
        when(queries.save(any())).thenAnswer(i -> i.getArgument(0));
        SharepointOpGu1Service drive = mock(SharepointOpGu1Service.class);
        when(drive.driveDestinations()).thenReturn(List.of(
                new DriveDestination(1L, "TRXGU1", "BO", "TRXGU1", true, List.of("PAYS", "ENV", "MOIS")),
                new DriveDestination(2L, "PARTENAIRE", "PARTENAIRE", "PARTENAIRE", true,
                        List.of("PAYS", "SERVICE", "ENV", "MOIS"))));
        service = new BigQueryReconciliationService(mock(BigQueryConfigRepository.class), queries,
                mock(BigQueryExtractRepository.class), mock(BigQueryClient.class), mock(SecretCipher.class),
                mock(EntrepriseWatchFolderService.class), drive, mock(JdbcTemplate.class),
                mock(TraitementModeleServeur.class), false, "target/bq-test");
    }

    private static QueryRequest req(Long onglet, String pays, String env, String svc, Boolean auto) {
        return new QueryRequest("Transactions", SQL, "trxbo", true, onglet, pays, env, svc, auto, null);
    }

    @Test
    void sansOnglet_aucunDepot() {
        BigQueryQueryEntity q = service.createQuery(req(null, "SN", "BET", "X", true));
        assertThat(q.getDriveOngletId()).isNull();
        assertThat(q.getDrivePays()).isNull();
        assertThat(q.getDriveAuto()).isFalse();
    }

    @Test
    void ongletBo_paysEtEnvironnementNormalises_serviceIgnore() {
        BigQueryQueryEntity q = service.createQuery(req(1L, " sn ", "bet", "AIRTELGA", true));
        assertThat(q.getDriveOngletId()).isEqualTo(1L);
        assertThat(q.getDrivePays()).isEqualTo("SN");
        assertThat(q.getDriveEnv()).isEqualTo("BET");
        assertThat(q.getDriveService()).isNull();
        assertThat(q.getDriveAuto()).isTrue();
    }

    @Test
    void ongletBo_fichierGlobalAvecEnvironnementSeul() {
        BigQueryQueryEntity q = service.createQuery(req(1L, null, "BET", null, false));
        assertThat(q.getDrivePays()).isNull();
        assertThat(q.getDriveAuto()).isFalse();
    }

    @Test
    void ongletBo_niPaysNiEnvironnement_refuse() {
        assertThatThrownBy(() -> service.createQuery(req(1L, " ", null, null, true)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void ongletPartenaire_paysEtServiceObligatoires() {
        assertThatThrownBy(() -> service.createQuery(req(2L, "SN", "BET", null, true)))
                .isInstanceOf(IllegalArgumentException.class);
        BigQueryQueryEntity q = service.createQuery(req(2L, "SN", null, "AIRTELGA", true));
        assertThat(q.getDriveService()).isEqualTo("AIRTELGA");
    }

    @Test
    void ongletInconnuOuNomDeDossierInvalide_refuse() {
        assertThatThrownBy(() -> service.createQuery(req(99L, "SN", null, null, true)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.createQuery(req(1L, "SN/CI", null, null, true)))
                .isInstanceOf(IllegalArgumentException.class);
    }
}

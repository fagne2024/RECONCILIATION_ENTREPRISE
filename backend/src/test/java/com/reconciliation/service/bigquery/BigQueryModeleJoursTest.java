package com.reconciliation.service.bigquery;

import com.reconciliation.entity.BigQueryQueryEntity;
import com.reconciliation.repository.BigQueryConfigRepository;
import com.reconciliation.repository.BigQueryExtractRepository;
import com.reconciliation.repository.BigQueryQueryRepository;
import com.reconciliation.service.EntrepriseWatchFolderService;
import com.reconciliation.service.bigquery.BigQueryReconciliationService.QueryRequest;
import com.reconciliation.service.bigquery.TraitementModeleServeur.ModeleDisponible;
import com.reconciliation.service.sharepoint.SecretCipher;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Requête BigQuery reliée à un modèle ; fichiers J / J-1 gardés 3 jours. */
class BigQueryModeleJoursTest {

    private static final String SQL = "SELECT * FROM `p.d.t` WHERE DATE(d) = @date";
    private static final ModeleDisponible TRXGU1 =
            new ModeleDisponible("mod_trxgu1", "Modèle basé sur TRXGU1.csv", "BO", "*TRXGU1*.csv");

    private BigQueryReconciliationService service;

    @BeforeEach
    void setUp() {
        BigQueryQueryRepository queries = mock(BigQueryQueryRepository.class);
        when(queries.save(any())).thenAnswer(i -> i.getArgument(0));
        TraitementModeleServeur traitement = mock(TraitementModeleServeur.class);
        when(traitement.modele(any())).thenReturn(Optional.empty());
        when(traitement.modele("mod_trxgu1")).thenReturn(Optional.of(TRXGU1));
        service = new BigQueryReconciliationService(mock(BigQueryConfigRepository.class), queries,
                mock(BigQueryExtractRepository.class), mock(BigQueryClient.class), mock(SecretCipher.class),
                mock(EntrepriseWatchFolderService.class), mock(SharepointOpGu1Service.class), mock(JdbcTemplate.class),
                traitement, false, "target/bq-test");
    }

    private static QueryRequest req(String prefixe, String modelId) {
        return new QueryRequest("Transactions", SQL, prefixe, true, null, null, null, null, null, modelId);
    }

    @Test
    void modele_sansPrefixe_prefixeTireDuMotif() {
        BigQueryQueryEntity q = service.createQuery(req(null, "mod_trxgu1"));
        assertThat(q.getModelId()).isEqualTo("mod_trxgu1");
        assertThat(q.getBoFilePrefix()).isEqualTo("TRXGU1");
    }

    @Test
    void modele_prefixeHorsMotif_refuse() {
        assertThatThrownBy(() -> service.createQuery(req("TRXBO", "mod_trxgu1")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("TRXGU1");
    }

    @Test
    void modele_inconnu_refuse() {
        assertThatThrownBy(() -> service.createQuery(req("TRXGU1", "inconnu")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Modèle introuvable");
    }

    @Test
    void sansModele_fichierBrut() {
        BigQueryQueryEntity q = service.createQuery(req("trxbo", null));
        assertThat(q.getModelId()).isNull();
        assertThat(q.getBoFilePrefix()).isEqualTo("TRXBO");
    }

    @Test
    void prefixeDuModele_etMotif() {
        assertThat(BigQueryReconciliationService.prefixeDuModele("*TRXGU1*.csv")).isEqualTo("TRXGU1");
        assertThat(BigQueryReconciliationService.prefixeDuModele("*ussdgu1*.xlsx")).isEqualTo("USSDGU1");
        assertThat(BigQueryReconciliationService.prefixeDuModele("*")).isNull();
        assertThat(BigQueryReconciliationService.correspondMotif("TRXGU1_BQ_20261220.csv", "*TRXGU1*.csv")).isTrue();
        assertThat(BigQueryReconciliationService.correspondMotif("trxgu1_bq_20261220.CSV", "*TRXGU1*.csv")).isTrue();
        assertThat(BigQueryReconciliationService.correspondMotif("TRXBO_BQ_20261220.csv", "*TRXGU1*.csv")).isFalse();
    }

    @Test
    void libelleJour() {
        LocalDate j = LocalDate.of(2026, 12, 21);
        assertThat(BigQueryReconciliationService.libelleJour(j, j)).isEqualTo("J");
        assertThat(BigQueryReconciliationService.libelleJour(j.minusDays(1), j)).isEqualTo("J-1");
        assertThat(BigQueryReconciliationService.libelleJour(j.minusDays(2), j)).isEqualTo("J-2");
    }

    @Test
    void purge_garde3Jours_etLesAutresFichiers(@TempDir Path dir) throws Exception {
        LocalDate j = LocalDate.of(2026, 12, 21);
        for (String n : new String[]{"TRXGU1_BQ_20261221.csv", "TRXGU1_BQ_20261220.csv", "TRXGU1_BQ_20261219.csv",
                "TRXGU1_BQ_20261218.csv", "TRXGU1_BQ_20261101.csv", "USSDGU1_BQ_20261101.csv", "autre.csv"}) {
            Files.writeString(dir.resolve(n), "x");
        }
        BigQueryReconciliationService.purgeFolder(dir, "TRXGU1",
                j.minusDays(BigQueryReconciliationService.JOURS_CONSERVES - 1L));
        assertThat(dir.resolve("TRXGU1_BQ_20261221.csv")).exists();
        assertThat(dir.resolve("TRXGU1_BQ_20261220.csv")).exists();
        assertThat(dir.resolve("TRXGU1_BQ_20261219.csv")).exists();
        assertThat(dir.resolve("TRXGU1_BQ_20261218.csv")).doesNotExist();
        assertThat(dir.resolve("TRXGU1_BQ_20261101.csv")).doesNotExist();
        // Fichiers d'une autre requête ou hors format : non touchés.
        assertThat(dir.resolve("USSDGU1_BQ_20261101.csv")).exists();
        assertThat(dir.resolve("autre.csv")).exists();
    }
}

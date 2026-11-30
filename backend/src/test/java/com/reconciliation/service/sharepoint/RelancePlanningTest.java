package com.reconciliation.service.sharepoint;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Relances par intervalle des onglets de chargement SharePoint (pays manquants pour la date). */
class RelancePlanningTest {

    private static final List<LocalTime> HEURES = List.of(LocalTime.of(8, 0));
    private static final LocalDate J = LocalDate.of(2026, 11, 30);

    private static LocalDateTime at(int h, int m) {
        return J.atTime(h, m);
    }

    @Test
    void relanceApresLIntervalleTantQueLeJourNEstPasComplet() {
        // Lancement de 08:00 fait, intervalle 30 min
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(8, 0), at(8, 29))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(8, 0), at(8, 30))).isTrue();
        assertThat(RelancePlanning.retryDue(HEURES, 60, null, null, at(8, 30), at(9, 15))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 60, null, null, at(8, 30), at(9, 30))).isTrue();
    }

    @Test
    void pasDeRelanceSansIntervalleJourCompletOuHorsPlage() {
        assertThat(RelancePlanning.retryDue(HEURES, null, null, null, at(8, 0), at(10, 0))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 0, null, null, at(8, 0), at(10, 0))).isFalse();
        // Tous les pays chargés aujourd'hui
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, J, at(8, 0), at(10, 0))).isFalse();
        // Complet hier : on relance aujourd'hui
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, J.minusDays(1), at(8, 0), at(10, 0))).isTrue();
        // Après l'heure de fin (défaut 18:00, ou réglée)
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(17, 0), at(18, 1))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 30, LocalTime.of(12, 0), null, at(11, 0), at(12, 30))).isFalse();
        // Premier lancement du jour pas encore fait : c'est le rôle des heures de lancement
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(7, 0).minusDays(1), at(10, 0))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(7, 30), at(10, 0))).isFalse();
        assertThat(RelancePlanning.retryDue(HEURES, 30, null, null, at(8, 0), at(7, 59))).isFalse();
    }

    @Test
    void heureDeFin() {
        assertThat(RelancePlanning.normalizeFin("9:05")).isEqualTo("09:05");
        assertThat(RelancePlanning.normalizeFin(" ")).isNull();
        assertThatThrownBy(() -> RelancePlanning.normalizeFin("25:00")).isInstanceOf(IllegalArgumentException.class);
        assertThat(RelancePlanning.parseFin("18:30")).isEqualTo(LocalTime.of(18, 30));
    }

    @Test
    void csvDuDossierSurveilleEtNomDuFichierDepose() {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("Date", LocalDateTime.of(2026, 11, 30, 9, 15));
        row.put("Montant", 1500.5d);
        row.put("Libellé", "a;b \"c\"");
        row.put("PAYS", "SN");
        String csv = OpModelPipeline.toCsv(List.of("Date", "Montant", "Libellé"), List.of(row));
        assertThat(csv).isEqualTo("Date;Montant;Libellé;PAYS\n2026-11-30 09:15:00;1500.5;a b  c;SN\n");

        assertThat(SharepointOpGu1Service.depositName("Réco TRX (copie)", "SN", LocalDate.of(2026, 11, 30), "TRX 30.11"))
                .isEqualTo("Reco-TRX-copie_SN_20261130_TRX-30.11.csv");
        assertThat(SharepointOpGu1Service.depositName("../x", "SN", J, "..\\..\\evil"))
                .doesNotContain("..").doesNotContain("/").doesNotContain("\\");
    }
}

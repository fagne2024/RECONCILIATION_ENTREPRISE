package com.reconciliation.service.mail;

import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.time.LocalDateTime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PlanificationEnvoiTest {

    private static EnvoiMailPlanifieEntity envoi(String frequence, String heure, String jours, Integer jourMois) {
        EnvoiMailPlanifieEntity e = new EnvoiMailPlanifieEntity();
        e.setFrequence(frequence);
        e.setHeureEnvoi(heure);
        e.setJoursSemaine(jours);
        e.setJourMois(jourMois);
        return e;
    }

    // 2026-12-09 est un mercredi
    private static final LocalDateTime MERCREDI_9H = LocalDateTime.of(2026, 12, 9, 9, 0);

    @Test
    void quotidienSelonLesJoursChoisis() {
        EnvoiMailPlanifieEntity e = envoi(EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE, "07:30", "1,2,3,4,5", null);
        assertThat(PlanificationEnvoi.creneauDu(e, MERCREDI_9H)).isEqualTo(LocalDateTime.of(2026, 12, 9, 7, 30));
        // avant l'heure : rien
        assertThat(PlanificationEnvoi.creneauDu(e, LocalDateTime.of(2026, 12, 9, 7, 0))).isNull();
        // samedi non coché
        assertThat(PlanificationEnvoi.creneauDu(e, LocalDateTime.of(2026, 12, 12, 9, 0))).isNull();
        // créneau déjà réservé
        e.setDernierCreneau(LocalDateTime.of(2026, 12, 9, 7, 30, 15));
        assertThat(PlanificationEnvoi.creneauDu(e, MERCREDI_9H)).isNull();
        assertThat(PlanificationEnvoi.prochainEnvoi(e, MERCREDI_9H)).isEqualTo(LocalDateTime.of(2026, 12, 10, 7, 30));
    }

    @Test
    void creationApresLHeureNeDeclenchePasLeJourMeme() {
        EnvoiMailPlanifieEntity e = envoi(EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE, "07:30", "1,2,3,4,5,6,7", null);
        e.setDernierCreneau(MERCREDI_9H.minusMinutes(5));
        assertThat(PlanificationEnvoi.creneauDu(e, MERCREDI_9H)).isNull();
        // heure modifiée à 10:00 après la création : part aujourd'hui
        e.setHeureEnvoi("10:00");
        assertThat(PlanificationEnvoi.creneauDu(e, MERCREDI_9H.plusHours(1))).isEqualTo(LocalDateTime.of(2026, 12, 9, 10, 0));
    }

    @Test
    void hebdomadaireEtMensuel() {
        EnvoiMailPlanifieEntity lundi = envoi(EnvoiMailPlanifieEntity.FREQUENCE_HEBDOMADAIRE, "08:00", "1", null);
        assertThat(PlanificationEnvoi.creneauDu(lundi, MERCREDI_9H)).isNull();
        assertThat(PlanificationEnvoi.prochainEnvoi(lundi, MERCREDI_9H)).isEqualTo(LocalDateTime.of(2026, 12, 14, 8, 0));
        EnvoiMailPlanifieEntity le9 = envoi(EnvoiMailPlanifieEntity.FREQUENCE_MENSUELLE, "08:00", null, 9);
        assertThat(PlanificationEnvoi.creneauDu(le9, MERCREDI_9H)).isEqualTo(LocalDateTime.of(2026, 12, 9, 8, 0));
        assertThat(PlanificationEnvoi.prochainEnvoi(le9, MERCREDI_9H)).isEqualTo(LocalDateTime.of(2027, 1, 9, 8, 0));
    }

    @Test
    void periodes() {
        LocalDate mercredi = MERCREDI_9H.toLocalDate();
        assertThat(PlanificationEnvoi.periode(EnvoiMailPlanifieEntity.PERIODE_VEILLE, mercredi))
            .isEqualTo(new PlanificationEnvoi.Periode(LocalDate.of(2026, 12, 8), LocalDate.of(2026, 12, 8)));
        assertThat(PlanificationEnvoi.periode(EnvoiMailPlanifieEntity.PERIODE_SEMAINE_PRECEDENTE, mercredi))
            .isEqualTo(new PlanificationEnvoi.Periode(LocalDate.of(2026, 11, 30), LocalDate.of(2026, 12, 6)));
        assertThat(PlanificationEnvoi.periode(EnvoiMailPlanifieEntity.PERIODE_7_DERNIERS_JOURS, mercredi))
            .isEqualTo(new PlanificationEnvoi.Periode(LocalDate.of(2026, 12, 2), LocalDate.of(2026, 12, 8)));
        assertThat(PlanificationEnvoi.periode(EnvoiMailPlanifieEntity.PERIODE_MOIS_EN_COURS, mercredi))
            .isEqualTo(new PlanificationEnvoi.Periode(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 8)));
        assertThat(PlanificationEnvoi.periode(EnvoiMailPlanifieEntity.PERIODE_MOIS_PRECEDENT, mercredi))
            .isEqualTo(new PlanificationEnvoi.Periode(LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 30)));
        assertThatThrownBy(() -> PlanificationEnvoi.heure("25:00")).isInstanceOf(IllegalArgumentException.class);
    }
}

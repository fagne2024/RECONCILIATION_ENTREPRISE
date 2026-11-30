package com.reconciliation.service;

import com.reconciliation.dto.TopUsersPointsDto;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** Classement « par points » : bornage des points et de la plage horaire du délai. */
class TopUsersConfigServicePointsTest {

    @Test
    void nullDonneLesValeursParDefaut() {
        assertThat(TopUsersConfigService.sanitizePoints(null)).isEqualTo(TopUsersPointsDto.defaults());
    }

    @Test
    void bornesEtHeuresNormalisees() {
        TopUsersPointsDto p = TopUsersConfigService.sanitizePoints(
                new TopUsersPointsDto(-5, 5000, null, "7:05", "15:30"));
        assertThat(p.servicesPoints()).isZero();
        assertThat(p.volumePoints()).isEqualTo(TopUsersConfigService.MAX_POINTS);
        assertThat(p.delaiPoints()).isEqualTo(TopUsersPointsDto.DEFAULT_DELAI_POINTS);
        assertThat(p.heureDebut()).isEqualTo("07:05");
        assertThat(p.heureFin()).isEqualTo("15:30");
    }

    @Test
    void plageInverseeOuInvalideRepriseParDefaut() {
        TopUsersPointsDto p = TopUsersConfigService.sanitizePoints(
                new TopUsersPointsDto(10, 20, 10, "16:00", "08:00"));
        assertThat(p.heureDebut()).isEqualTo("07:00");
        assertThat(p.heureFin()).isEqualTo("15:00");
        assertThat(TopUsersConfigService.sanitizePoints(
                new TopUsersPointsDto(10, 20, 10, "25:00", "abc")).heureDebut()).isEqualTo("07:00");
    }
}

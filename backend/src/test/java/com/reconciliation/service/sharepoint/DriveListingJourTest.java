package com.reconciliation.service.sharepoint;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Lanceur › source Drive : seuls les fichiers de la date renseignée sont proposés. */
class DriveListingJourTest {

    private static SharepointOpGu1Service.Listed liste(String jour, String nom) {
        return new SharepointOpGu1Service.Listed(null, LocalDate.parse(jour), null, null, nom, null);
    }

    @Test
    void neGardeQueLesFichiersDeLaDateDemandee() {
        List<SharepointOpGu1Service.Listed> listes = List.of(
                liste("2026-12-05", "TRXGU1_SN_05122026"),
                liste("2026-12-06", "TRXGU1_SN_06122026"),
                liste("2026-12-06", "AIRTELGA_06122026"));

        List<SharepointOpGu1Service.Listed> retenus =
                SharepointOpGu1Service.duJour(listes, LocalDate.parse("2026-12-06"));

        assertEquals(List.of("TRXGU1_SN_06122026", "AIRTELGA_06122026"),
                retenus.stream().map(SharepointOpGu1Service.Listed::nomLanceur).toList());
    }
}

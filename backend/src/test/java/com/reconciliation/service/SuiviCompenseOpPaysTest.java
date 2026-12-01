package com.reconciliation.service;

import com.reconciliation.entity.CompteEntity;
import com.reconciliation.entity.SuiviCompenseOpEntity;
import com.reconciliation.repository.CompteRepository;
import com.reconciliation.repository.SuiviCompenseOpRepository;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Pays du suivi compense OP : colonne du fichier, sinon pays du compte (code agence puis compte bancaire). */
class SuiviCompenseOpPaysTest {

    @Test
    void colonnePaysDuFichierLue() throws Exception {
        String content = String.join("\n",
                "Date;Pays;Code agence;Banque;Compte bancaire;Montant;Référence",
                "26/01/2026; sn ;AG1;CBAO;111;1000;R1",
                "27/01/2026;;AG2;CBAO;222;2000;R2");
        List<SuiviCompenseOpEntity> rows = new SuiviCompenseOpImportService().parse(
                new MockMultipartFile("file", "suivi.csv", "text/csv", content.getBytes(StandardCharsets.UTF_8)));
        assertEquals(2, rows.size());
        assertEquals("SN", rows.get(0).getPays());
        assertNull(rows.get(1).getPays());
        // « Mode de paiement » ne doit pas être pris pour la colonne pays
        assertEquals("mode_paiement", SuiviCompenseOpImportService.fieldFor("mode de paiement"));
        assertEquals("pays", SuiviCompenseOpImportService.fieldFor("code pays"));
    }

    @Test
    void paysDeduitDuCompte() {
        CompteRepository comptes = mock(CompteRepository.class);
        when(comptes.findByNumeroCompteIn(any())).thenReturn(List.of(
                new CompteEntity("AG1", 0.0, LocalDateTime.now(), "CM"),
                new CompteEntity("BQ-222", 0.0, LocalDateTime.now(), "ga")));
        SuiviCompenseOpSaveService service = new SuiviCompenseOpSaveService(mock(SuiviCompenseOpRepository.class), comptes);

        SuiviCompenseOpEntity parAgence = row("ag1", "BQ-222", null);
        SuiviCompenseOpEntity parCompte = row("INCONNU", "BQ-222", null);
        SuiviCompenseOpEntity fourni = row("AG1", null, "SN");
        SuiviCompenseOpEntity aucun = row("X", "Y", null);
        service.fillPays(List.of(parAgence, parCompte, fourni, aucun));

        assertEquals("CM", parAgence.getPays());
        assertEquals("GA", parCompte.getPays());
        assertEquals("SN", fourni.getPays());
        assertNull(aucun.getPays());
    }

    private static SuiviCompenseOpEntity row(String agence, String compte, String pays) {
        SuiviCompenseOpEntity e = new SuiviCompenseOpEntity();
        e.setCodeAgence(agence);
        e.setCompteBancaire(compte);
        e.setPays(pays);
        return e;
    }
}

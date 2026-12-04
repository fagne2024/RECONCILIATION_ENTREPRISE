package com.reconciliation.service;

import com.reconciliation.dto.BanqueDossierLieDto;
import com.reconciliation.dto.BanqueDossierLieDto.LigneDetail;
import com.reconciliation.entity.OperationBancaireEntity;
import com.reconciliation.entity.ReleveBancaireEntity;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** Calculs des dossiers liés : montants des lignes, totaux par rôle et synthèse du préfinancement. */
class BanqueDossierLieServiceTest {

    @Test
    void montantReleveDebitSinonCreditSinonMontantEnValeurAbsolue() {
        ReleveBancaireEntity r = new ReleveBancaireEntity();
        r.setDebit(-1500d);
        assertThat(BanqueDossierLieService.montantReleve(r)).isEqualTo(1500d);
        r.setDebit(0d);
        r.setCredit(200d);
        assertThat(BanqueDossierLieService.montantReleve(r)).isEqualTo(200d);
        r.setCredit(null);
        r.setMontant(-30d);
        assertThat(BanqueDossierLieService.montantReleve(r)).isEqualTo(30d);

        OperationBancaireEntity op = new OperationBancaireEntity();
        op.setMontant(-1000d);
        assertThat(BanqueDossierLieService.montantOperation(op)).isEqualTo(1000d);
    }

    @Test
    void syntheseDuPrefinancementAvecRemboursementDuReliquatEtFrais() {
        List<LigneDetail> lignes = List.of(
                ligne("OPERATION", BanqueDossierLieService.APPRO, 1_000_000d),
                ligne("RELEVE", BanqueDossierLieService.APPRO_CONTREPARTIE, 1_000_000d),
                ligne("OPERATION", BanqueDossierLieService.FRAIS_APPRO, 5_000d),
                ligne("OPERATION", BanqueDossierLieService.REMBOURSEMENT, 300_000d),
                ligne("RELEVE", BanqueDossierLieService.REMBOURSEMENT_CONTREPARTIE, 299_000d),
                ligne("RELEVE", BanqueDossierLieService.FRAIS_REMBOURSEMENT, 1_000d),
                // ligne supprimée depuis : ignorée
                ligne("RELEVE", BanqueDossierLieService.AUTRE, null));

        Map<String, Double> totaux = BanqueDossierLieService.totauxParRole(lignes);
        assertThat(totaux).containsEntry(BanqueDossierLieService.APPRO, 1_000_000d)
                .containsEntry(BanqueDossierLieService.AUTRE, 0d);

        BanqueDossierLieDto.Synthese s = BanqueDossierLieService.synthese(totaux);
        assertThat(s.ecartAppro()).isZero();
        assertThat(s.ecartRemboursement()).isEqualTo(1_000d);
        // Total des frais = frais sur le montant utilisé ; différence avec les frais prévus de l'appro
        assertThat(s.totalFrais()).isEqualTo(1_000d);
        assertThat(s.fraisAppro()).isEqualTo(5_000d);
        assertThat(s.ecartFrais()).isEqualTo(4_000d);
        assertThat(s.montantUtilise()).isEqualTo(700_000d);
        // Sans les lignes, le total des frais du remboursement explique l'écart de 1 000
        assertThat(s.ecartRemboursementApresFrais()).isZero();
        assertThat(s.ecartApproApresFrais()).isZero();
    }

    @Test
    void ecartExpliqueParLesFrais_nominalEtFraisFaceAuMontantNet() {
        // Opération au nominal + ligne de frais ; contrepartie = montant − frais
        List<LigneDetail> lignes = List.of(
                ligne("OPERATION", BanqueDossierLieService.APPRO, 1_000_000d),
                ligne("OPERATION", BanqueDossierLieService.FRAIS_APPRO, 5_000d),
                ligne("RELEVE", BanqueDossierLieService.APPRO_CONTREPARTIE, 995_000d));
        BanqueDossierLieDto.Synthese s = BanqueDossierLieService.synthese(
                BanqueDossierLieService.totauxParRole(lignes), lignes);
        assertThat(s.ecartAppro()).isEqualTo(5_000d);
        assertThat(s.ecartApproApresFrais()).isZero();
    }

    @Test
    void ecartExpliqueParLesFrais_montantPlusFraisFaceAuNominal() {
        // Contrepartie = montant + frais, l'opération est au nominal
        List<LigneDetail> lignes = List.of(
                ligne("OPERATION", BanqueDossierLieService.REMBOURSEMENT, 300_000d),
                ligne("RELEVE", BanqueDossierLieService.REMBOURSEMENT_CONTREPARTIE, 301_500d),
                ligne("RELEVE", BanqueDossierLieService.FRAIS_REMBOURSEMENT, 1_500d));
        BanqueDossierLieDto.Synthese s = BanqueDossierLieService.synthese(
                BanqueDossierLieService.totauxParRole(lignes), lignes);
        assertThat(s.ecartRemboursement()).isEqualTo(-1_500d);
        assertThat(s.ecartRemboursementApresFrais()).isZero();
    }

    @Test
    void fraisDesDeuxCotesEtEcartNonExplique() {
        // Frais présents côté opération ET côté relevé, montants égaux : aucun écart
        List<LigneDetail> egaux = List.of(
                ligne("OPERATION", BanqueDossierLieService.APPRO, 1_000d),
                ligne("RELEVE", BanqueDossierLieService.APPRO_CONTREPARTIE, 1_000d),
                ligne("OPERATION", BanqueDossierLieService.FRAIS_APPRO, 10d),
                ligne("RELEVE", BanqueDossierLieService.FRAIS_APPRO, 10d));
        assertThat(BanqueDossierLieService.synthese(BanqueDossierLieService.totauxParRole(egaux), egaux)
                .ecartApproApresFrais()).isZero();

        // Écart supérieur aux frais : seule la part des frais est expliquée
        List<LigneDetail> partiel = List.of(
                ligne("OPERATION", BanqueDossierLieService.APPRO, 1_000d),
                ligne("OPERATION", BanqueDossierLieService.FRAIS_APPRO, 10d),
                ligne("RELEVE", BanqueDossierLieService.APPRO_CONTREPARTIE, 950d));
        BanqueDossierLieDto.Synthese s = BanqueDossierLieService.synthese(
                BanqueDossierLieService.totauxParRole(partiel), partiel);
        assertThat(s.ecartAppro()).isEqualTo(50d);
        assertThat(s.ecartApproApresFrais()).isEqualTo(40d);
    }

    private static LigneDetail ligne(String type, String role, Double montant) {
        return new LigneDetail(type, 1L, role, montant, null, null);
    }
}

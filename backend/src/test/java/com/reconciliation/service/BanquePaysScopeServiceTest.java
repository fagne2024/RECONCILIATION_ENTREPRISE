package com.reconciliation.service;

import com.reconciliation.entity.SuiviCompenseOpEntity;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/** Cloisonnement par pays de la partie Banque : pays d'une ligne de suivi / de relevé et visibilité. */
class BanquePaysScopeServiceTest {

    private static final Map<String, String> REF = Map.of(
            "ML", "ML", "MALI", "ML",
            "SN", "SN", "SENEGAL", "SN",
            "GA", "GA", "GABON", "GA",
            "TG", "TG", "TOGO", "TG",
            "CI", "CI", "COTE D'IVOIRE", "CI");

    private static BanquePaysScopeService.Deduction ded(Map<String, String> comptes, Map<String, String> agences) {
        return new BanquePaysScopeService.Deduction(REF, comptes, agences);
    }

    @Test
    void paysSuivi_colonnePaysEnNomOuEnCode() {
        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setPays("Gabon");
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of(), Map.of()))).isEqualTo("GA");
        s.setPays("sn");
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of(), Map.of()))).isEqualTo("SN");
    }

    @Test
    void paysSuivi_sansPays_deduitDeLAgenceOuDuService() {
        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setCodeAgence("grace ");
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of(), Map.of("GRACE", "ML")))).isEqualTo("ML");

        SuiviCompenseOpEntity service = new SuiviCompenseOpEntity();
        service.setService("AIRTELGA");
        assertThat(BanquePaysScopeService.paysSuivi(service, ded(Map.of(), Map.of("AIRTELGA", "GA")))).isEqualTo("GA");

        SuiviCompenseOpEntity inconnu = new SuiviCompenseOpEntity();
        inconnu.setCodeAgence("XYZ");
        assertThat(BanquePaysScopeService.paysSuivi(inconnu, ded(Map.of(), Map.of()))).isNull();
    }

    @Test
    void paysSuivi_sansPays_compteDuReferentielPuisNomDeBanque() {
        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setCodeAgence("MEETG0010");
        s.setBanque("ORABANK TOGO");
        s.setCompteBancaire("141126204002");
        // Compte bancaire connu du référentiel : prioritaire sur le nom de banque
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of("141126204002", "SN"), Map.of()))).isEqualTo("SN");
        // Sinon le nom de banque
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of(), Map.of()))).isEqualTo("TG");
    }

    @Test
    void paysDuFichier_codePaysDuClasseurSharepoint() {
        assertThat(BanquePaysScopeService.paysDuFichier("SharePoint · 202611_SN_SUIVI_OPS.xlsx · COMPENSE_CLIENT", REF)).isEqualTo("SN");
        assertThat(BanquePaysScopeService.paysDuFichier("202611_ML_SUIVI_OPS.xlsx", REF)).isEqualTo("ML");
        assertThat(BanquePaysScopeService.paysDuFichier("modele-suivi-compense-op (1).xlsx", REF)).isNull();
        assertThat(BanquePaysScopeService.paysDuFichier("SUIVIOP.xlsx", REF)).isNull();

        SuiviCompenseOpEntity s = new SuiviCompenseOpEntity();
        s.setBanque("ECOBANK OPS");
        s.setSourceFilename("SharePoint · 202611_SN_SUIVI_OPS.xlsx · COMPENSE_CLIENT");
        assertThat(BanquePaysScopeService.paysSuivi(s, ded(Map.of(), Map.of()))).isEqualTo("SN");
    }

    @Test
    void paysDeLaBanque_nomDePaysOuCodeEnFin() {
        assertThat(BanquePaysScopeService.paysDeLaBanque("ORABANK TOGO", REF)).isEqualTo("TG");
        assertThat(BanquePaysScopeService.paysDeLaBanque("SGB Côte d'Ivoire", REF)).isEqualTo("CI");
        assertThat(BanquePaysScopeService.paysDeLaBanque("ECOBANK ML", REF)).isEqualTo("ML");
        assertThat(BanquePaysScopeService.paysDeLaBanque("ECOBANK OPS", REF)).isNull();
        assertThat(BanquePaysScopeService.paysDeLaBanque("BANQUE MALIENNE", REF)).isNull();
        assertThat(BanquePaysScopeService.paysDeLaBanque(null, REF)).isNull();
    }

    @Test
    void citchEstRameneACi() {
        assertThat(BanquePaysScopeService.codePays("CITCH", REF)).isEqualTo("CI");
        assertThat(BanquePaysScopeService.allowedCodes(java.util.List.of("CI"), REF)).contains("CI");
        assertThat(BanquePaysScopeService.paysReleve("CITCH", null, REF)).isEqualTo("CI");
    }

    @Test
    void paysReleve_colonnePaysPuisSuffixeDeLaBanque() {
        assertThat(BanquePaysScopeService.paysReleve("ML", "ECOBANK SN", REF)).isEqualTo("ML");
        assertThat(BanquePaysScopeService.paysReleve("Mali", null, REF)).isEqualTo("ML");
        assertThat(BanquePaysScopeService.paysReleve(null, "ECOBANK SN", REF)).isEqualTo("SN");
        // Nom inconnu du référentiel : le suffixe de la banque l'emporte
        assertThat(BanquePaysScopeService.paysReleve("COTE IVOIRE", "SGBCI GA", REF)).isEqualTo("GA");
        assertThat(BanquePaysScopeService.paysReleve(null, null, REF)).isNull();
    }

    @Test
    void scope_tousLesPays_aucunPays_paysInconnuMasque() {
        BanquePaysScopeService.Scope tous = new BanquePaysScopeService.Scope(null, REF);
        assertThat(tous.all()).isTrue();
        assertThat(tous.visible(null)).isTrue();

        BanquePaysScopeService.Scope ml = new BanquePaysScopeService.Scope(
                BanquePaysScopeService.allowedCodes(List.of("Mali"), REF), REF);
        assertThat(ml.allowed()).isEqualTo(Set.of("ML"));
        assertThat(ml.visible("ML")).isTrue();
        assertThat(ml.visible("SN")).isFalse();
        assertThat(ml.visible(null)).isFalse();

        BanquePaysScopeService.Scope aucun = new BanquePaysScopeService.Scope(Set.of(), REF);
        assertThat(aucun.none()).isTrue();
        assertThat(aucun.visible("ML")).isFalse();
    }
}

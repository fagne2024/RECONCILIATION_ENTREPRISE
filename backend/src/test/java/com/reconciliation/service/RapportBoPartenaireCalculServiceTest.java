package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.entity.EcartBoSummaryEntity;
import com.reconciliation.entity.ReleveManualEntity;
import com.reconciliation.entity.Result8RecEntity;
import com.reconciliation.repository.EcartBoSummaryRepository;
import com.reconciliation.repository.ReleveManualRepository;
import com.reconciliation.repository.Result8RecRepository;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * Calcul serveur du rapport BO vs Partenaire : mêmes chiffres que l'écran (voir la spec
 * frontend rapport-reconciliation-bo-partenaire.client-filter.spec.ts, mêmes données).
 */
class RapportBoPartenaireCalculServiceTest {

    private final RapportBoPartenaireCalculService service = new RapportBoPartenaireCalculService(
        mock(Result8RecRepository.class), mock(ReleveManualRepository.class), mock(EcartBoSummaryRepository.class));

    private static final LocalDate JOUR = LocalDate.of(2026, 12, 8);

    private static Result8RecEntity ligne(String service, String agency, int n, double v, String traitement) {
        Result8RecEntity r = new Result8RecEntity();
        r.setDate("2026-12-08");
        r.setService(service);
        r.setCountry("Sénégal");
        r.setEnv("BET");
        r.setAgency(agency);
        r.setTotalTransactions(n);
        r.setTotalVolume(v);
        r.setStatus("OK");
        r.setTraitement(traitement);
        return r;
    }

    private static EcartBoSummaryEntity ecart(String date, String agence, String type, int n, double v) {
        EcartBoSummaryEntity e = new EcartBoSummaryEntity();
        e.setDateTransaction(LocalDate.parse(date).atStartOfDay());
        e.setAgence(agence);
        e.setService("CASHIN");
        e.setPays("SN");
        e.setEnv("PARTENAIRE");
        e.setEnvCode("BET");
        e.setTypeDecalage(type);
        e.setNombreTransactions(n);
        e.setMontantTotal(v);
        e.setStatut("");
        return e;
    }

    private List<Result8RecEntity> rapport() {
        return new ArrayList<>(List.of(
            ligne("CASHIN", "INTER11998", 10, 1000, "En cours de traitement"),
            ligne("CASHIN", "GUUSN25573", 5, 500, "Terminé"),
            ligne("CASHOUT", "GUUSN25573", 2, 200, "Terminé"),
            ligne("CASHIN", "Multiagence", 1, 100, "")));
    }

    private List<ReleveManualEntity> saisies() {
        ReleveManualEntity m = new ReleveManualEntity();
        m.setDate(JOUR);
        m.setService("CASHIN");
        m.setCountry("Sénégal");
        m.setEnv("BET");
        m.setManualNombre(7L);
        m.setManualVolume(700.0);
        return List.of(m);
    }

    private List<EcartBoSummaryEntity> ecarts() {
        return List.of(
            ecart("2026-12-08", "INTER11998", "JP1_BO", 1, 50),
            ecart("2026-12-08", "GUUSN25573", "JP1_BO", 3, 300),
            ecart("2026-12-08", "GUUSN25573", "JM1_BO", 2, 20),
            // lignes J±1 Partenaire (typée J-1, ancienne sans type du jour = J+1) : soustraites
            ecart("2026-12-08", "GUUSN25573", "JM1_PARTENAIRE", 5, 500),
            ecart("2026-12-08", "GUUSN25573", null, 7, 700));
    }

    private RapportBoPartenaireEnvoiRequest calculer(String pays, List<String> services, List<String> clients) {
        return service.calculer(new RapportBoPartenaireCalculService.Perimetre(pays, "ALL", JOUR, JOUR, services, clients),
            JOUR, JOUR, rapport(), saisies(), ecarts());
    }

    private static Ligne ligneService(RapportBoPartenaireEnvoiRequest r, String service) {
        return r.getLignes().stream().filter(l -> l.getService().equals(service)).findFirst().orElseThrow();
    }

    @Test
    void sansFiltreClientLeReleveCompteSaisiesEtEcartsJ1() {
        RapportBoPartenaireEnvoiRequest r = calculer("Sénégal", List.of(), List.of());
        assertThat(r.getLignes()).extracting(Ligne::getService).containsExactly("CASHIN", "CASHOUT");
        Ligne cashin = ligneService(r, "CASHIN");
        // BO = rapport 15 (Multiagence exclue) + saisie 7
        assertThat(cashin.getBoNombre()).isEqualTo(22);
        assertThat(cashin.getBoVolume()).isEqualTo(2200);
        // Partenaire = BO + J+1 BO (1 + 3) + J-1 BO (2) − J+1 Partenaire (7) − J-1 Partenaire (5)
        assertThat(cashin.getPartenaireNombre()).isEqualTo(16);
        assertThat(cashin.getPartenaireVolume()).isEqualTo(2200 + 350 + 20 - 700 - 500);
        // Écart = BO − Partenaire + J+1 BO + J-1 BO − J+1 P − J-1 P = 22 − 16 + 4 + 2 − 7 − 5
        assertThat(cashin.getEcartNombre()).isEqualTo(0);
        // Traitement le moins avancé du service
        assertThat(cashin.getStatut()).isEqualTo("En cours de traitement");
        // Détail des décalages (Excel « présentation ») : mêmes lignes que le décalage net, écart inchangé.
        assertThat(cashin.getDecalageJp1BoNombre()).isEqualTo(4);
        assertThat(cashin.getDecalageJp1BoVolume()).isEqualTo(350);
        assertThat(cashin.getDecalageJm1BoNombre()).isEqualTo(2);
        assertThat(cashin.getDecalageJm1BoVolume()).isEqualTo(20);
        assertThat(cashin.getDecalageJm1PartenaireNombre()).isEqualTo(5);
        assertThat(cashin.getDecalageJm1PartenaireVolume()).isEqualTo(500);
        assertThat(cashin.getDecalageJp1PartenaireNombre()).isEqualTo(7);
        assertThat(cashin.getDecalageJp1PartenaireVolume()).isEqualTo(700);
        assertThat(cashin.getTraitement()).isNotBlank();
        assertThat(cashin.getTauxVolume()).isEqualTo(cashin.getEcartVolume() / cashin.getBoVolume() * 100);
        assertThat(ligneService(r, "CASHOUT").getStatut()).isEqualTo("Validé & clôturé");
        assertThat(r.getTotal().getBoNombre()).isEqualTo(24);
        assertThat(r.getPays()).isEqualTo("Sénégal");
    }

    @Test
    void filtreClientRestreintLignesEtEcartsSansSaisies() {
        RapportBoPartenaireEnvoiRequest r = calculer("SN", List.of(), List.of("INTER11998"));
        assertThat(r.getLignes()).extracting(Ligne::getService).containsExactly("CASHIN");
        Ligne cashin = r.getLignes().get(0);
        assertThat(cashin.getBoNombre()).isEqualTo(10);
        assertThat(cashin.getBoVolume()).isEqualTo(1000);
        assertThat(cashin.getPartenaireNombre()).isEqualTo(11);
        assertThat(r.getClientsFiltres()).containsExactly("INTER11998");
        assertThat(r.getLignesClients()).hasSize(1);
    }

    @Test
    void detailParOperateurHorsMultiagenceEtServicesFiltres() {
        RapportBoPartenaireEnvoiRequest r = calculer(null, List.of(), List.of());
        assertThat(r.getLignesClients()).extracting(l -> l.getClient() + "/" + l.getService() + "/" + (int) l.getNombre())
            .containsExactly("GUUSN25573/CASHIN/5", "GUUSN25573/CASHOUT/2", "INTER11998/CASHIN/10");
        RapportBoPartenaireEnvoiRequest seul = calculer(null, List.of("CASHOUT"), List.of());
        assertThat(seul.getLignes()).extracting(Ligne::getService).containsExactly("CASHOUT");
        assertThat(seul.getLignesClients()).hasSize(1);
    }

    @Test
    void detailParOperateurCompareBoEtPartenaireCommeLeFiltreClient() {
        RapportBoPartenaireEnvoiRequest r = calculer("Sénégal", List.of(), List.of());
        var guu = r.getLignesClients().stream()
            .filter(l -> l.getClient().equals("GUUSN25573") && l.getService().equals("CASHIN")).findFirst().orElseThrow();
        // Partenaire = BO 5 + J+1 BO (3) + J-1 BO (2) − J+1 P (7) − J-1 P (5) de l'agence
        assertThat(guu.getBoNombre()).isEqualTo(5);
        assertThat(guu.getPartenaireNombre()).isEqualTo(-2);
        assertThat(guu.getPartenaireVolume()).isEqualTo(500 + 300 + 20 - 700 - 500);
        assertThat(guu.getEcartNombre()).isEqualTo(0);
        // Même chiffre que la ligne de service filtrée sur ce seul client
        RapportBoPartenaireEnvoiRequest filtre = calculer("Sénégal", List.of("CASHIN"), List.of("GUUSN25573"));
        assertThat(filtre.getLignes().get(0).getPartenaireNombre()).isEqualTo(guu.getPartenaireNombre());
    }

    @Test
    void clientOuPaysAbsentDonneUnRapportVide() {
        assertThat(calculer("Sénégal", List.of(), List.of("INCONNU")).getLignes()).isEmpty();
        assertThat(calculer("Mali", List.of(), List.of()).getLignes()).isEmpty();
    }

    @Test
    void utilitairesAlignesSurLEcran() {
        assertThat(RapportBoPartenaireCalculService.releveYmd("08/12/2026")).isEqualTo("2026-12-08");
        assertThat(RapportBoPartenaireCalculService.releveYmd("2026-12-08T10:00:00")).isEqualTo("2026-12-08");
        assertThat(RapportBoPartenaireCalculService.normalizeEnv("total")).isEqualTo("TOTAL");
        assertThat(RapportBoPartenaireCalculService.normalizeEnv("T-E")).isEqualTo("TOTAL");
        assertThat(RapportBoPartenaireCalculService.countriesMatch("CITCH", "Côte d'Ivoire")).isTrue();
        assertThat(RapportBoPartenaireCalculService.countriesMatch("SN", "sénégal")).isTrue();
        assertThat(RapportBoPartenaireCalculService.statutFromTraitement("")).isEqualTo("—");
        assertThat(RapportBoPartenaireCalculService.statutFromTraitement("Niveau Group")).isEqualTo("En cours de clôture");
    }
}

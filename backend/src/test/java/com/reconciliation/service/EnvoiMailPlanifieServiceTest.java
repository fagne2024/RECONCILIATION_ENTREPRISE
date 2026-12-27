package com.reconciliation.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.entity.EnvoiMailHistoriqueEntity;
import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import com.reconciliation.repository.EnvoiMailHistoriqueRepository;
import com.reconciliation.repository.EnvoiMailPlanifieRepository;
import com.reconciliation.repository.Result8RecRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.EnvoiMailPlanifieService.EnvoiRequest;
import com.reconciliation.service.EnvoiMailPlanifieService.ParametresRapport;
import com.reconciliation.service.EnvoiMailPlanifieService.ResultatExecution;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class EnvoiMailPlanifieServiceTest {

    private final EnvoiMailPlanifieRepository repository = mock(EnvoiMailPlanifieRepository.class);
    private final EnvoiMailHistoriqueRepository historique = mock(EnvoiMailHistoriqueRepository.class);
    private final RapportBoPartenaireCalculService calcul = mock(RapportBoPartenaireCalculService.class);
    private final RapportBoPartenaireMailService mail = mock(RapportBoPartenaireMailService.class);
    private final UserRepository users = mock(UserRepository.class);
    private final GroupeMailingService groupes = mock(GroupeMailingService.class);
    private final NotificationService notifications = mock(NotificationService.class);
    private final EnvoiMailPlanifieService service = new EnvoiMailPlanifieService(repository, historique, calcul, mail,
        mock(Result8RecRepository.class), users, groupes, notifications, mock(JdbcTemplate.class), new ObjectMapper(), false);

    private static EnvoiRequest requete() {
        EnvoiRequest r = new EnvoiRequest();
        r.libelle = "Rapport quotidien Sénégal";
        r.frequence = EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE;
        r.heureEnvoi = "7:30";
        r.joursSemaine = List.of(5, 1, 1);
        r.periode = EnvoiMailPlanifieEntity.PERIODE_VEILLE;
        r.destinataires = List.of("a@x.com; b@x.com");
        r.copie = List.of("B@x.com, c@x.com");
        r.objet = "Rapport\ndu jour";
        r.parametres = new ParametresRapport();
        r.parametres.pays = "SN";
        r.parametres.environnement = "ALL";
        r.parametres.clients = new ArrayList<>(List.of(" INTER11998 ", "", "INTER11998"));
        return r;
    }

    @Test
    void appliqueEtNormaliseLaConfiguration() {
        EnvoiMailPlanifieEntity e = new EnvoiMailPlanifieEntity();
        service.appliquer(e, requete());
        assertThat(e.getTypeEnvoi()).isEqualTo(EnvoiMailPlanifieEntity.TYPE_RAPPORT_BO_PARTENAIRE);
        assertThat(e.getHeureEnvoi()).isEqualTo("07:30");
        assertThat(e.getJoursSemaine()).isEqualTo("1,5");
        assertThat(e.getDestinataires()).isEqualTo("a@x.com,b@x.com");
        assertThat(e.getCopie()).isEqualTo("c@x.com");
        assertThat(e.getObjet()).isEqualTo("Rapport du jour");
        ParametresRapport p = service.lire(e.getParametres());
        assertThat(p.pays).isEqualTo("SN");
        assertThat(p.environnement).isNull();
        assertThat(p.clients).containsExactly("INTER11998");
    }

    @Test
    void refuseUneConfigurationInvalide() {
        EnvoiRequest sansDest = requete();
        sansDest.destinataires = List.of();
        assertThatThrownBy(() -> service.appliquer(new EnvoiMailPlanifieEntity(), sansDest)).hasMessageContaining("destinataire");
        EnvoiRequest hebdo = requete();
        hebdo.frequence = EnvoiMailPlanifieEntity.FREQUENCE_HEBDOMADAIRE;
        assertThatThrownBy(() -> service.appliquer(new EnvoiMailPlanifieEntity(), hebdo)).hasMessageContaining("jour d'envoi");
        EnvoiRequest mensuel = requete();
        mensuel.frequence = EnvoiMailPlanifieEntity.FREQUENCE_MENSUELLE;
        mensuel.jourMois = 31;
        assertThatThrownBy(() -> service.appliquer(new EnvoiMailPlanifieEntity(), mensuel)).hasMessageContaining("1 à 28");
        EnvoiRequest adresse = requete();
        adresse.destinataires = List.of("pas-une-adresse");
        assertThatThrownBy(() -> service.appliquer(new EnvoiMailPlanifieEntity(), adresse)).hasMessageContaining("invalide");
    }

    private EnvoiMailPlanifieEntity envoiEnregistre() {
        EnvoiMailPlanifieEntity e = new EnvoiMailPlanifieEntity();
        service.appliquer(e, requete());
        e.setId(4L);
        e.setCreePar("admin");
        return e;
    }

    @Test
    void executeLaVeilleEtEnvoieLeRapportCalcule() {
        RapportBoPartenaireEnvoiRequest rapport = new RapportBoPartenaireEnvoiRequest();
        Ligne l = new Ligne();
        l.setService("CASHIN");
        l.setTraitement("Terminé");
        rapport.setLignes(List.of(l));
        when(calcul.calculer(any())).thenReturn(rapport);
        when(mail.envoyerSansControle(any(), anyString(), any())).thenReturn(3);
        when(users.findByUsername("admin")).thenReturn(Optional.empty());

        ResultatExecution res = service.executer(envoiEnregistre(), EnvoiMailHistoriqueEntity.DECLENCHEUR_AUTO, null,
            LocalDate.of(2026, 12, 9));

        assertThat(res.statut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_ENVOYE);
        assertThat(res.destinataires()).isEqualTo(3);
        ArgumentCaptor<RapportBoPartenaireCalculService.Perimetre> perimetre =
            ArgumentCaptor.forClass(RapportBoPartenaireCalculService.Perimetre.class);
        verify(calcul).calculer(perimetre.capture());
        assertThat(perimetre.getValue().dateDebut()).isEqualTo(LocalDate.of(2026, 12, 8));
        assertThat(perimetre.getValue().clients()).containsExactly("INTER11998");
        verify(mail).envoyerSansControle(eq(rapport), eq("Envoi automatique"), any());
        assertThat(rapport.getDestinataires()).containsExactly("a@x.com", "b@x.com");
        ArgumentCaptor<EnvoiMailHistoriqueEntity> h = ArgumentCaptor.forClass(EnvoiMailHistoriqueEntity.class);
        verify(historique).save(h.capture());
        assertThat(h.getValue().getStatut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_ENVOYE);
    }

    @Test
    void groupesSeulsEnASontAcceptesEtDeveloppesAlEnvoi() {
        when(groupes.verifier(List.of(7L))).thenReturn(List.of(7L));
        when(groupes.verifier(List.of(7L, 8L))).thenReturn(List.of(7L, 8L));
        when(groupes.adresses(List.of(7L))).thenReturn(List.of("support1@x.com", "c@x.com"));
        when(groupes.adresses(List.of(8L))).thenReturn(List.of("reco@x.com", "support1@x.com"));
        EnvoiRequest r = requete();
        r.destinataires = List.of();
        r.groupesDestinataires = List.of(7L);
        r.groupesCopie = List.of(7L, 8L);
        EnvoiMailPlanifieEntity e = new EnvoiMailPlanifieEntity();
        service.appliquer(e, r);
        assertThat(e.getDestinataires()).isEmpty();
        assertThat(e.getGroupesDestinataires()).isEqualTo("7");
        // Un groupe déjà en À n'est pas repris en Cc.
        assertThat(e.getGroupesCopie()).isEqualTo("8");

        RapportBoPartenaireEnvoiRequest rapport = new RapportBoPartenaireEnvoiRequest();
        Ligne terminee = new Ligne();
        terminee.setTraitement("Terminé");
        rapport.setLignes(List.of(terminee));
        when(calcul.calculer(any())).thenReturn(rapport);
        when(mail.envoyerSansControle(any(), anyString(), any())).thenReturn(3);
        e.setId(5L);
        service.executer(e, EnvoiMailHistoriqueEntity.DECLENCHEUR_AUTO, null, LocalDate.of(2026, 12, 9));
        assertThat(rapport.getDestinataires()).containsExactly("support1@x.com", "c@x.com");
        // Cc saisi (b@x.com, c@x.com) + groupe 8, sans les adresses déjà en À.
        assertThat(rapport.getCopie()).containsExactly("b@x.com", "reco@x.com");
    }

    @Test
    void sansAdresseNiGroupeEnALEnvoiEstRefuse() {
        EnvoiRequest r = requete();
        r.destinataires = List.of();
        assertThatThrownBy(() -> service.appliquer(new EnvoiMailPlanifieEntity(), r)).hasMessageContaining("destinataire ou un groupe");
    }

    @Test
    void rapportVideNEnvoiePasEtErreurJournalisee() {
        when(calcul.calculer(any())).thenReturn(new RapportBoPartenaireEnvoiRequest());
        ResultatExecution vide = service.executer(envoiEnregistre(), EnvoiMailHistoriqueEntity.DECLENCHEUR_AUTO, null,
            LocalDate.of(2026, 12, 9));
        assertThat(vide.statut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_VIDE);
        verify(mail, never()).envoyerSansControle(any(), anyString(), any());

        when(calcul.calculer(any())).thenThrow(new IllegalStateException("SMTP non configuré"));
        EnvoiMailPlanifieEntity e = envoiEnregistre();
        ResultatExecution erreur = service.executer(e, EnvoiMailHistoriqueEntity.DECLENCHEUR_MANUEL, "admin",
            LocalDate.of(2026, 12, 9));
        assertThat(erreur.statut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_ERREUR);
        assertThat(e.getDernierMessage()).isEqualTo("SMTP non configuré");
    }

    @Test
    void rapportNonClotureEnAttentePuisEnvoyeALaRelanceSuivante() {
        when(notifications.intervalleRelanceMinutes(NotificationService.CAT_RAPPORT_BO_PARTENAIRE)).thenReturn(30);
        Ligne l = new Ligne();
        l.setService("CASHIN");
        l.setTraitement("En cours de clôture");
        RapportBoPartenaireEnvoiRequest rapport = new RapportBoPartenaireEnvoiRequest();
        rapport.setLignes(List.of(l));
        when(calcul.calculer(any())).thenReturn(rapport);
        EnvoiMailPlanifieEntity e = envoiEnregistre();
        LocalDate jour = LocalDate.of(2026, 12, 9);

        ResultatExecution attente = service.executer(e, EnvoiMailHistoriqueEntity.DECLENCHEUR_AUTO, null, jour);
        assertThat(attente.statut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_EN_ATTENTE);
        assertThat(attente.message()).contains("CASHIN").contains("30 min");
        assertThat(e.getAttenteDepuis()).isNotNull();
        assertThat(e.getAttenteJour()).isEqualTo(jour);
        verify(mail, never()).envoyerSansControle(any(), anyString(), any());
        verify(notifications).notifier(eq(NotificationService.CAT_RAPPORT_BO_PARTENAIRE),
            eq(NotificationService.Evenement.ATTENTE), anyString(), anyString(), anyString(), eq("admin"));

        // Relance encore en attente : pas de nouvelle ligne de journal, compteur incrémenté.
        service.executer(e, EnvoiMailHistoriqueEntity.DECLENCHEUR_RELANCE, null, jour);
        assertThat(e.getNbRelances()).isEqualTo(1);
        verify(historique, org.mockito.Mockito.times(1)).save(any());

        // Réconciliation clôturée : envoyé à la relance suivante, attente terminée.
        l.setTraitement("Terminé");
        when(mail.envoyerSansControle(any(), anyString(), any())).thenReturn(2);
        ResultatExecution envoye = service.executer(e, EnvoiMailHistoriqueEntity.DECLENCHEUR_RELANCE, null, jour);
        assertThat(envoye.statut()).isEqualTo(EnvoiMailPlanifieEntity.STATUT_ENVOYE);
        assertThat(envoye.message()).contains("clôture");
        assertThat(e.getAttenteDepuis()).isNull();
        verify(notifications).notifier(eq(NotificationService.CAT_RAPPORT_BO_PARTENAIRE),
            eq(NotificationService.Evenement.SUCCES), anyString(), anyString(), anyString(), eq("admin"));
    }
}

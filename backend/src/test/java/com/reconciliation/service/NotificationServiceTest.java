package com.reconciliation.service;

import com.reconciliation.entity.NotificationConfigEntity;
import com.reconciliation.entity.NotificationEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.NotificationConfigRepository;
import com.reconciliation.repository.NotificationRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.NotificationService.ConfigRequest;
import com.reconciliation.service.NotificationService.Evenement;
import com.reconciliation.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class NotificationServiceTest {

    private final NotificationRepository repository = mock(NotificationRepository.class);
    private final NotificationConfigRepository configs = mock(NotificationConfigRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final PlatformTransactionManager tx = mock(PlatformTransactionManager.class);
    private NotificationService service;

    @BeforeEach
    void init() {
        when(tx.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        service = new NotificationService(repository, configs, users, mock(JdbcTemplate.class), tx);
        TenantContext.set(7L);
        when(users.findByEntrepriseId(7L)).thenReturn(List.of(
            user("admin", "ADMIN", true), user("chef", "ADMINISTRATEUR", true), user("agent", "AGENT", true),
            user("ancien", "ADMIN", false), user("autre", "AGENT", true)));
        when(configs.findByCategorie(any())).thenReturn(Optional.empty());
    }

    @AfterEach
    void fin() {
        TenantContext.clear();
    }

    private static UserEntity user(String nom, String profil, boolean actif) {
        UserEntity u = new UserEntity();
        u.setUsername(nom);
        ProfilEntity p = new ProfilEntity();
        p.setNom(profil);
        u.setProfil(p);
        u.setEnabled(actif);
        return u;
    }

    @SuppressWarnings("unchecked")
    private List<NotificationEntity> enregistrees() {
        ArgumentCaptor<List<NotificationEntity>> c = ArgumentCaptor.forClass(List.class);
        verify(repository).saveAll(c.capture());
        return c.getValue();
    }

    @Test
    void parDefautAdministrateursActifsEtDeclencheurNotifies() {
        service.notifier(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, Evenement.ATTENTE, "Rapport non envoyé", "msg", "/x", "agent");
        List<NotificationEntity> n = enregistrees();
        assertThat(n).extracting(NotificationEntity::getDestinataire).containsExactly("admin", "chef", "agent");
        assertThat(n).allSatisfy(x -> assertThat(x.getNiveau()).isEqualTo(NotificationEntity.NIVEAU_ALERTE));
    }

    @Test
    void categorieDesactiveeOuEvenementDecocheNeNotifiePas() {
        NotificationConfigEntity c = new NotificationConfigEntity();
        c.setCategorie(NotificationService.CAT_TICKET);
        c.setSurSucces(false);
        when(configs.findByCategorie(NotificationService.CAT_TICKET)).thenReturn(Optional.of(c));
        service.notifier(NotificationService.CAT_TICKET, Evenement.SUCCES, "t", "m", null, "agent");
        verify(repository, never()).saveAll(anyList());

        c.setSurSucces(true);
        c.setActif(false);
        service.notifier(NotificationService.CAT_TICKET, Evenement.SUCCES, "t", "m", null, "agent");
        verify(repository, never()).saveAll(anyList());
    }

    @Test
    void utilisateursChoisisEtIntervalleValides() {
        ConfigRequest r = new ConfigRequest();
        r.versAdmins = false;
        r.versDeclencheur = false;
        r.utilisateurs = List.of("autre", " autre ");
        r.intervalleRelanceMinutes = 15;
        service.modifierConfig(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, r, "admin");
        ArgumentCaptor<NotificationConfigEntity> c = ArgumentCaptor.forClass(NotificationConfigEntity.class);
        verify(configs).save(c.capture());
        assertThat(c.getValue().getUtilisateurs()).isEqualTo("autre");
        assertThat(c.getValue().getIntervalleRelanceMinutes()).isEqualTo(15);

        r.intervalleRelanceMinutes = 2;
        assertThatThrownBy(() -> service.modifierConfig(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, r, "admin"))
            .hasMessageContaining("Intervalle");
        r.intervalleRelanceMinutes = 15;
        r.utilisateurs = List.of("inconnu");
        assertThatThrownBy(() -> service.modifierConfig(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, r, "admin"))
            .hasMessageContaining("inconnu");
    }

    @Test
    void sansEntrepriseOuErreurAucuneExceptionPourLEnvoi() {
        TenantContext.clear();
        service.notifier(NotificationService.CAT_TICKET, Evenement.ECHEC, "t", "m", null, "agent");
        verify(repository, never()).saveAll(anyList());

        TenantContext.set(7L);
        when(repository.saveAll(anyList())).thenThrow(new IllegalStateException("base indisponible"));
        service.notifier(NotificationService.CAT_TICKET, Evenement.ECHEC, "t", "m", null, "agent");
    }
}

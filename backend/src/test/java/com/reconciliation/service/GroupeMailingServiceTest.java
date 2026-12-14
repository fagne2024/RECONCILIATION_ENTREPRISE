package com.reconciliation.service;

import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import com.reconciliation.entity.GroupeMailingEntity;
import com.reconciliation.repository.EnvoiMailPlanifieRepository;
import com.reconciliation.repository.GroupeMailingRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.GroupeMailingService.GroupeRequest;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class GroupeMailingServiceTest {

    private final GroupeMailingRepository repository = mock(GroupeMailingRepository.class);
    private final EnvoiMailPlanifieRepository envois = mock(EnvoiMailPlanifieRepository.class);
    private final GroupeMailingService service = new GroupeMailingService(repository, envois, mock(UserRepository.class));

    private static GroupeMailingEntity groupe(Long id, String nom, String membres) {
        GroupeMailingEntity g = new GroupeMailingEntity();
        g.setId(id);
        g.setNom(nom);
        g.setMembres(membres);
        return g;
    }

    @Test
    void normaliseLesMembresEtRefuseLesSaisiesInvalides() {
        GroupeMailingEntity e = new GroupeMailingEntity();
        service.appliquer(e, new GroupeRequest("  Support\n", " Équipe N1 ", List.of("A@x.com; b@x.com", "a@x.com")));
        assertThat(e.getNom()).isEqualTo("Support");
        assertThat(e.getDescription()).isEqualTo("Équipe N1");
        assertThat(e.getMembres()).isEqualTo("a@x.com,b@x.com");

        assertThatThrownBy(() -> service.appliquer(new GroupeMailingEntity(), new GroupeRequest(" ", null, List.of("a@x.com"))))
            .hasMessageContaining("nom");
        assertThatThrownBy(() -> service.appliquer(new GroupeMailingEntity(), new GroupeRequest("Support", null, List.of())))
            .hasMessageContaining("au moins un membre");
        assertThatThrownBy(() -> service.appliquer(new GroupeMailingEntity(), new GroupeRequest("Support", null, List.of("pas-une-adresse"))))
            .hasMessageContaining("invalide");
    }

    @Test
    void refuseUnNomDejaPris() {
        when(repository.findAllByOrderByNomAsc()).thenReturn(List.of(groupe(1L, "Support", "a@x.com")));
        assertThatThrownBy(() -> service.appliquer(new GroupeMailingEntity(), new GroupeRequest("support", null, List.of("b@x.com"))))
            .hasMessageContaining("existe déjà");
        // Le groupe lui-même peut garder son nom.
        GroupeMailingEntity meme = groupe(1L, "Support", "a@x.com");
        service.appliquer(meme, new GroupeRequest("Support", null, List.of("b@x.com")));
        assertThat(meme.getMembres()).isEqualTo("b@x.com");
    }

    @Test
    void suppressionRefuseeSiUnEnvoiUtiliseLeGroupe() {
        when(repository.findById(7L)).thenReturn(Optional.of(groupe(7L, "Support", "a@x.com")));
        EnvoiMailPlanifieEntity envoi = new EnvoiMailPlanifieEntity();
        envoi.setLibelle("Rapport quotidien");
        envoi.setGroupesCopie("3,7");
        when(envois.findAllByOrderByLibelleAsc()).thenReturn(List.of(envoi));
        assertThatThrownBy(() -> service.supprimer(7L)).hasMessageContaining("Rapport quotidien");
        verify(repository, never()).delete(any());
    }

    @Test
    void verifieLesGroupesEtDonneLeursAdresses() {
        when(repository.findAllById(any())).thenReturn(List.of(groupe(1L, "Support", "a@x.com,b@x.com"), groupe(2L, "Reco", "b@x.com,c@x.com")));
        assertThat(service.verifier(List.of(2L, 1L, 2L))).containsExactly(2L, 1L);
        assertThat(service.adresses(List.of(1L, 2L))).containsExactly("a@x.com", "b@x.com", "c@x.com");
        assertThatThrownBy(() -> service.verifier(List.of(1L, 9L))).hasMessageContaining("introuvable");
        assertThat(GroupeMailingService.ids(" 3, x ,7")).containsExactly(3L, 7L);
    }

    @Test
    void developpeLesJetonsGroupeEnAdressesDesMembres() {
        when(repository.findAllById(any())).thenReturn(List.of(groupe(1L, "Support", "a@x.com,b@x.com"), groupe(2L, "Reco", "B@x.com,c@x.com")));
        assertThat(service.developper(List.of("z@x.com", "groupe:1", " GROUPE:2 ", "groupe:9", "a@x.com")))
            .containsExactly("z@x.com", "a@x.com", "b@x.com", "c@x.com");
        assertThat(GroupeMailingService.idGroupe("groupe:12")).isEqualTo(12L);
        assertThat(GroupeMailingService.idGroupe("groupe:abc")).isNull();
        assertThat(GroupeMailingService.idGroupe("a@x.com")).isNull();
        assertThat(service.developper(null)).isEmpty();
    }
}

package com.reconciliation.service;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.ProfilPaysEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.entity.UserPaysEntity;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.UserPaysRepository;
import com.reconciliation.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

/** Vue pays d'un utilisateur = pays de son profil + pays qui lui sont attribués (GNL = tous). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PaysFilterUserPaysTest {

    @Mock private UserRepository userRepository;
    @Mock private ProfilPaysRepository profilPaysRepository;
    @Mock private UserPaysRepository userPaysRepository;
    @Mock private com.reconciliation.repository.PaysRepository paysRepository;
    @Mock private PermissionCheckService permissionCheckService;
    @InjectMocks private PaysFilterService service;

    @Test
    void unionProfilEtUtilisateur() {
        user("u1", 1L, 10L);
        when(profilPaysRepository.findByProfilId(10L)).thenReturn(List.of(pp("SN")));
        when(userPaysRepository.findByUserId(1L)).thenReturn(List.of(new UserPaysEntity(1L, pays("CM"))));
        assertEquals(List.of("SN", "CM"), service.getAllowedPaysCodes("u1"));
        assertTrue(service.canAccessPays("u1", "CM"));
        assertFalse(service.canAccessPays("u1", "GA"));
    }

    @Test
    void paysUtilisateurSeulOuGnl() {
        user("u2", 2L, 20L);
        when(profilPaysRepository.findByProfilId(20L)).thenReturn(List.of());
        when(userPaysRepository.findByUserId(2L)).thenReturn(List.of(new UserPaysEntity(2L, pays("GA"))));
        assertEquals(List.of("GA"), service.getAllowedPaysCodes("u2"));

        when(userPaysRepository.findByUserId(2L)).thenReturn(List.of(new UserPaysEntity(2L, pays("GNL"))));
        assertNull(service.getAllowedPaysCodes("u2"));

        when(userPaysRepository.findByUserId(2L)).thenReturn(List.of());
        assertEquals(List.of(), service.getAllowedPaysCodes("u2"));
    }

    private void user(String username, Long id, Long profilId) {
        ProfilEntity p = new ProfilEntity();
        p.setId(profilId);
        p.setNom("Réconciliation banque");
        UserEntity u = new UserEntity();
        u.setId(id);
        u.setUsername(username);
        u.setProfil(p);
        when(userRepository.findByUsername(username)).thenReturn(Optional.of(u));
    }

    private static ProfilPaysEntity pp(String code) {
        ProfilPaysEntity e = new ProfilPaysEntity();
        e.setPays(pays(code));
        return e;
    }

    private static PaysEntity pays(String code) {
        PaysEntity p = new PaysEntity();
        p.setCode(code);
        return p;
    }
}

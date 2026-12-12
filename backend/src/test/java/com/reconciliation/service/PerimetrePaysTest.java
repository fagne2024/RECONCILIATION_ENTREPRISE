package com.reconciliation.service;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.entity.UserPaysEntity;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.UserPaysRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.util.EnvironnementUtil;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

/** Cloisonnement par pays ET par environnement (user_pays.environnements, V63). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PerimetrePaysTest {

    @Mock private UserRepository userRepository;
    @Mock private ProfilPaysRepository profilPaysRepository;
    @Mock private UserPaysRepository userPaysRepository;
    @Mock private com.reconciliation.repository.PaysRepository paysRepository;
    @Mock private PermissionCheckService permissionCheckService;
    @InjectMocks private PaysFilterService service;

    @Test
    void senegalUniquementBet() {
        user("u1", 1L, "Agent");
        when(userPaysRepository.findByUserId(1L)).thenReturn(List.of(up(1L, "SN", "BET")));
        PerimetrePays p = service.getPerimetre("u1");
        assertEquals(List.of("SN"), p.getPaysCodes());
        assertTrue(p.autorise("SN", "BET"));
        assertFalse(p.autorise("SN", "HT"));
        assertFalse(p.autorise("SN", "TOTAL"), "TOTAL agrège tous les env : seulement si coché");
        assertFalse(p.autorise("CI", "BET"));
    }

    @Test
    void coteDIvoireBetHtEtGabonBet() {
        user("u2", 2L, "Agent");
        when(userPaysRepository.findByUserId(2L)).thenReturn(List.of(up(2L, "CI", "BET,HT"), up(2L, "GA", "BET")));
        PerimetrePays p = service.getPerimetre("u2");
        assertTrue(p.autorise("CI", "BET"));
        assertTrue(p.autorise("CI", "HT"));
        assertTrue(p.autorise("CITCH", "HT"), "alias CITCH = CI");
        assertTrue(p.autorise("GA", "BET"));
        assertFalse(p.autorise("GA", "HT"));
        assertFalse(p.autorise("GA", null), "env inconnu masqué si le pays est restreint");
    }

    @Test
    void sansEnvironnementTousLesEnv() {
        user("u3", 3L, "Agent");
        when(userPaysRepository.findByUserId(3L)).thenReturn(List.of(up(3L, "SN", null), up(3L, "GA", "BET")));
        PerimetrePays p = service.getPerimetre("u3");
        assertTrue(p.autorise("SN", "HT"));
        assertTrue(p.autorise("SN", "TOTAL"));
        assertTrue(p.autorise("SN", null));
        assertFalse(p.autorise("GA", "HT"));
    }

    @Test
    void gnlAvecEnvironnements() {
        user("u4", 4L, "Agent");
        when(userPaysRepository.findByUserId(4L)).thenReturn(List.of(up(4L, "GNL", "HT")));
        PerimetrePays p = service.getPerimetre("u4");
        assertTrue(p.tousLesPays());
        assertTrue(p.autorise("ML", "HT"));
        assertFalse(p.autorise("ML", "BET"));
    }

    @Test
    void adminSansRestriction() {
        user("chef", 5L, "ADMIN");
        when(userPaysRepository.findByUserId(5L)).thenReturn(List.of(up(5L, "SN", "BET")));
        PerimetrePays p = service.getPerimetre("chef");
        assertTrue(p.tousLesPays());
        assertTrue(p.sansRestrictionEnv());
    }

    @Test
    void normalisationEnvironnements() {
        assertEquals(Set.of("BET", "HT", "TOTAL"), EnvironnementUtil.lireListe(" bet ; HT,t-e,"));
        assertEquals("BET,HT", EnvironnementUtil.ecrireListe(List.of("bet", "HT", "BET", " ")));
        assertNull(EnvironnementUtil.ecrireListe(List.of()));
        assertEquals("TOTAL", EnvironnementUtil.normaliserRapport(""));
        PerimetrePays p = new PerimetrePays(List.of("SN"), Map.of("SN", Set.of("TOTAL")));
        assertTrue(p.autorise("SN", "T-E"));
    }

    private void user(String username, Long id, String profilNom) {
        ProfilEntity p = new ProfilEntity();
        p.setId(id * 10);
        p.setNom(profilNom);
        UserEntity u = new UserEntity();
        u.setId(id);
        u.setUsername(username);
        u.setProfil(p);
        when(userRepository.findByUsername(username)).thenReturn(Optional.of(u));
        when(profilPaysRepository.findByProfilId(id * 10)).thenReturn(List.of());
    }

    private static UserPaysEntity up(Long userId, String code, String envs) {
        PaysEntity pays = new PaysEntity();
        pays.setCode(code);
        UserPaysEntity e = new UserPaysEntity(userId, pays);
        e.setEnvironnements(envs);
        return e;
    }
}

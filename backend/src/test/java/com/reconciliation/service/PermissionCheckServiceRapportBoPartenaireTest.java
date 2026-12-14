package com.reconciliation.service;

import com.reconciliation.entity.ModuleEntity;
import com.reconciliation.entity.PermissionEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.ProfilPermissionEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.ModuleRepository;
import com.reconciliation.repository.PermissionRepository;
import com.reconciliation.repository.ProfilPermissionRepository;
import com.reconciliation.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;

/**
 * Rapport BO vs Partenaire (/api/rapport-bo-partenaire) : la consultation du sous-menu ouvre
 * l'aperçu et le PDF ; l'envoi par e-mail exige l'action dédiée « envoyer_rapport ».
 */
@ExtendWith(MockitoExtension.class)
class PermissionCheckServiceRapportBoPartenaireTest {

    private static final String SOUS_MENU = "Résultats · Rapport BO vs Partenaire";

    @Mock
    private ProfilPermissionRepository profilPermissionRepository;
    @Mock
    private UserRepository userRepository;
    @Mock
    private ModuleRepository moduleRepository;
    @Mock
    private PermissionRepository permissionRepository;
    @Mock
    private PermissionGeneratorService permissionGeneratorService;

    @InjectMocks
    private PermissionCheckService permissionCheckService;

    private void profil(String... permissions) {
        ProfilEntity profil = new ProfilEntity();
        profil.setId(21L);
        profil.setNom("Agent Rapport");
        UserEntity user = new UserEntity();
        user.setUsername("agent.rapport");
        user.setProfil(profil);
        lenient().when(userRepository.findByUsername("agent.rapport")).thenReturn(Optional.of(user));

        ModuleEntity sousMenu = new ModuleEntity();
        sousMenu.setId(31L);
        sousMenu.setNom(SOUS_MENU);
        lenient().when(moduleRepository.findByNomIgnoreCase(anyString())).thenReturn(null);
        lenient().when(moduleRepository.findByNomIgnoreCase(SOUS_MENU)).thenReturn(sousMenu);

        List<ProfilPermissionEntity> droits = java.util.Arrays.stream(permissions).map(nom -> {
            PermissionEntity p = new PermissionEntity();
            p.setNom(nom);
            ProfilPermissionEntity d = new ProfilPermissionEntity();
            d.setPermission(p);
            return d;
        }).toList();
        lenient().when(profilPermissionRepository.findByProfilIdAndModuleId(21L, 31L)).thenReturn(droits);
    }

    @Test
    void consulterOuvreApercuEtPdfMaisPasLEnvoi() {
        profil("consulter");
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/apercu", "POST")).isTrue();
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/pdf", "POST")).isTrue();
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/excel", "POST")).isTrue();
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/envoyer", "POST")).isFalse();
    }

    @Test
    void envoyerRapportOuvreLEnvoi() {
        profil("consulter", "envoyer_rapport");
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/envoyer", "POST")).isTrue();
    }

    @Test
    void sansDroitSurLeSousMenuToutEstRefuse() {
        profil();
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/apercu", "POST")).isFalse();
        assertThat(permissionCheckService.hasPermissionForApiPath("agent.rapport", "/api/rapport-bo-partenaire/envoyer", "POST")).isFalse();
    }
}

package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.repository.EntrepriseRepository;
import com.reconciliation.repository.UserRepository;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class RapportBoPartenaireMailServiceTest {

    private final EmailService emailService = mock(EmailService.class);
    private final PermissionCheckService permissions = mock(PermissionCheckService.class);
    private final EntrepriseRepository entreprises = mock(EntrepriseRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final RapportBoPartenaireMailService service =
        new RapportBoPartenaireMailService(emailService, permissions, entreprises, users);

    private static Ligne ligne(String service, double bo, double boVol, double part, double partVol, double ecN, double ecV) {
        Ligne l = new Ligne();
        l.setService(service);
        l.setStatut("En validation");
        l.setBoNombre(bo);
        l.setBoVolume(boVol);
        l.setPartenaireNombre(part);
        l.setPartenaireVolume(partVol);
        l.setEcartNombre(ecN);
        l.setEcartVolume(ecV);
        return l;
    }

    private static RapportBoPartenaireEnvoiRequest requete() {
        RapportBoPartenaireEnvoiRequest r = new RapportBoPartenaireEnvoiRequest();
        r.setPays("Sénégal");
        r.setEnvironnement("BET");
        r.setDateDebut("2026-12-08");
        r.setDateFin("2026-12-08");
        r.setLignes(List.of(
            ligne("CASHIN_WAVE_GU3", 791, 6_484_003, 791, 6_484_003, 0, 0),
            ligne("<script>alert(1)</script>", 13, 48_600, 12, 46_100, 1, 2_500)
        ));
        r.setPointsVigilance("Ligne 1\nLigne 2 & co");
        r.setDestinataires(List.of("a@exemple.com; b@exemple.com"));
        r.setCopie(List.of("c@exemple.com", "A@exemple.com"));
        r.setObjet("Rapport\r\nBcc: pirate@exemple.com");
        return r;
    }

    @Test
    void htmlEchappeLesValeursEtCalculeLesTotaux() {
        String html = service.construireHtml(requete(), "agent", true);
        assertThat(html).doesNotContain("<script>").contains("&lt;script&gt;");
        assertThat(html).contains("Ligne 1<br/>Ligne 2 &amp; co");
        assertThat(html).contains("RBP-SENEGAL-20261208-BET");
        assertThat(html).contains("08/12/2026");
        // Total recalculé (pas de total fourni) : 804 transactions BO, écart 1 / 2 500.
        assertThat(html).contains("804").contains("2 500");
        assertThat(html).contains("1 service(s) sur 2 présentent un écart");
    }

    @Test
    void formatsFrancais() {
        assertThat(RapportBoPartenaireMailService.nombre(7_858_553)).isEqualTo("7 858 553");
        assertThat(RapportBoPartenaireMailService.nombre(1234.5)).isEqualTo("1 234,50");
        assertThat(RapportBoPartenaireMailService.nombre(-2500)).isEqualTo("-2 500");
        assertThat(RapportBoPartenaireMailService.nettoyerObjet("A\r\nBcc: x@y.z")).isEqualTo("A Bcc: x@y.z");
    }

    @Test
    void adressesValideesEtDedoublonnees() {
        assertThat(RapportBoPartenaireMailService.adressesValides(List.of("a@x.com; B@x.com, a@x.com"), "destinataire"))
            .containsExactly("a@x.com", "b@x.com");
        assertThatThrownBy(() -> RapportBoPartenaireMailService.adressesValides(List.of("pas-une-adresse"), "copie"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("pas-une-adresse");
    }

    @Test
    void pdfA4Genere() {
        byte[] pdf = service.pdf(requete(), "agent");
        assertThat(new String(pdf, 0, 5, StandardCharsets.ISO_8859_1)).isEqualTo("%PDF-");
        assertThat(pdf.length).isGreaterThan(1000);
    }

    @Test
    void envoiRefuseSansDroitDedie() {
        when(permissions.hasSubmenuActionPermission("agent", RapportBoPartenaireMailService.MODULE_ACCES, "envoyer_rapport"))
            .thenReturn(false);
        assertThatThrownBy(() -> service.envoyer(requete(), "agent"))
            .isInstanceOf(ControleInterneAccessDeniedException.class);
        verify(emailService, never()).sendHtmlEmailWithAttachment(
            anyList(), anyList(), any(), anyString(), anyString(), anyString(), anyString(), any(), anyString());
    }

    @Test
    void envoiAvecCopieSansDoublonEtObjetNettoye() {
        when(permissions.hasSubmenuActionPermission("agent", RapportBoPartenaireMailService.MODULE_ACCES, "envoyer_rapport"))
            .thenReturn(true);
        when(users.findByUsername("agent")).thenReturn(Optional.empty());
        int n = service.envoyer(requete(), "agent");
        assertThat(n).isEqualTo(3);
        verify(emailService).sendHtmlEmailWithAttachment(
            eq(List.of("a@exemple.com", "b@exemple.com")),
            eq(List.of("c@exemple.com")),
            eq(null),
            eq("Rapport Bcc: pirate@exemple.com"),
            anyString(), anyString(),
            eq("RBP-SENEGAL-20261208-BET.pdf"),
            any(), eq("application/pdf"));
    }
}

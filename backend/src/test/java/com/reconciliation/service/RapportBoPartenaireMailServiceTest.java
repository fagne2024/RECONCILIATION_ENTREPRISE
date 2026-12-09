package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.entity.EntrepriseBrandingEntity;
import com.reconciliation.repository.EntrepriseBrandingRepository;
import com.reconciliation.repository.EntrepriseRepository;
import com.reconciliation.tenant.TenantContext;
import com.reconciliation.repository.UserRepository;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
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
    private final EntrepriseBrandingRepository branding = mock(EntrepriseBrandingRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final RapportBoPartenaireMailService service =
        new RapportBoPartenaireMailService(emailService, permissions, entreprises, branding, users);

    /** PNG 1×1 transparent. */
    private static final String PNG_1X1 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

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

    private static RapportBoPartenaireEnvoiRequest.LigneClient client(String client, String service, double n, double v) {
        RapportBoPartenaireEnvoiRequest.LigneClient l = new RapportBoPartenaireEnvoiRequest.LigneClient();
        l.setClient(client);
        l.setService(service);
        l.setNombre(n);
        l.setVolume(v);
        return l;
    }

    @Test
    void detailParOperateurDeJeu() {
        RapportBoPartenaireEnvoiRequest r = requete();
        assertThat(service.construireHtml(r, "agent", false)).doesNotContain("Détail par opérateur de jeu");

        r.setLignesClients(List.of(
            client("INTER11998", "CASHOUT", 4, 400),
            client("GUUSN25573", "CASHIN", 5, 500),
            client("INTER11998", "CASHIN", 10, 1_000)
        ));
        r.setProchaineReconciliation("15/12/2026");
        String html = service.construireHtml(r, "agent", false);
        assertThat(html).contains("3. Détail par opérateur de jeu").contains("5. Suivi et validation")
            .contains("4. Points de vigilance");
        // Trié par opérateur : GUUSN25573 avant INTER11998 ; sous-total pour INTER11998 (2 services).
        assertThat(html.indexOf("GUUSN25573")).isLessThan(html.indexOf("INTER11998"));
        assertThat(html).contains("Sous-total INTER11998").doesNotContain("Sous-total GUUSN25573");
        assertThat(html).contains("Total (2 opérateur(s))").contains("1 900");
    }

    @Test
    void clientsFiltresAffiches() {
        RapportBoPartenaireEnvoiRequest r = requete();
        assertThat(service.construireHtml(r, "agent", false)).doesNotContain("Clients (codes agence)");
        r.setClientsFiltres(List.of("INTER11998", "GUUSN25573"));
        assertThat(service.construireHtml(r, "agent", false))
            .contains("Clients (codes agence)").contains("INTER11998, GUUSN25573");
    }

    @Test
    void sectionsVidesNonAffichees() {
        RapportBoPartenaireEnvoiRequest r = requete();
        r.setPointsVigilance("  ");
        String html = service.construireHtml(r, "agent", false);
        assertThat(html).doesNotContain("Points de vigilance").doesNotContain("Suivi et validation");
        assertThat(html).contains("Pour le partenaire");

        r.setProchaineReconciliation("15/12/2026");
        html = service.construireHtml(r, "agent", false);
        // Points de vigilance absents : « Suivi et validation » prend le numéro 3.
        assertThat(html).contains("3. Suivi et validation").contains("Prochaine réconciliation")
            .doesNotContain("Actions convenues");
    }

    @Test
    void logosApplicationEtEntreprise() {
        EntrepriseBrandingEntity b = new EntrepriseBrandingEntity();
        b.setEntrepriseId(7L);
        b.setLogoData("data:image/png;base64," + PNG_1X1);
        when(branding.findById(7L)).thenReturn(Optional.of(b));
        TenantContext.runAs(7L, () -> {
            String apercu = service.construireHtml(requete(), "agent", false);
            assertThat(apercu).contains("alt=\"ReconciliApp\"").contains("data:image/png;base64," + PNG_1X1);
            String mail = service.construireHtml(requete(), "agent", true);
            assertThat(mail).contains("src=\"cid:logo-reconciliapp\"").contains("src=\"cid:logo-entreprise\"");
        });
        // Sans logo d'entreprise : pas d'image en bas de page.
        assertThat(service.construireHtml(requete(), "agent", false)).doesNotContain("cid:logo-entreprise")
            .doesNotContain(PNG_1X1);
    }

    @Test
    void logoEntrepriseDecode() {
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("data:image/png;base64," + PNG_1X1).type()).isEqualTo("image/png");
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("data:image/jpg;base64," + PNG_1X1).type()).isEqualTo("image/jpeg");
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("data:image/svg+xml;base64,"
            + Base64.getEncoder().encodeToString("<svg/>".getBytes(StandardCharsets.UTF_8)))).isNull();
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("https://exemple.com/logo.png")).isNull();
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("data:image/png;base64,@@@")).isNull();
        assertThat(RapportBoPartenaireMailService.decoderDataUrl(null)).isNull();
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
            anyList(), anyList(), any(), anyString(), anyString(), anyString(), anyList(), anyString(), any(), anyString());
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
            anyList(),
            eq("RBP-SENEGAL-20261208-BET.pdf"),
            any(), eq("application/pdf"));
    }
}

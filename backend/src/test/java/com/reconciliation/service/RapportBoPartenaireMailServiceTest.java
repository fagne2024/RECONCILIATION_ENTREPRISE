package com.reconciliation.service;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.entity.EntrepriseBrandingEntity;
import com.reconciliation.entity.EntrepriseEntity;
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
    private final PartenaireRapportService partenaires = mock(PartenaireRapportService.class);
    private final RapportBoPartenaireMailService service =
        new RapportBoPartenaireMailService(emailService, permissions, entreprises, branding, users, partenaires, null, null);

    /** PNG 1×1 transparent. */
    private static final String PNG_1X1 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    private static Ligne ligne(String service, double bo, double boVol, double part, double partVol, double ecN, double ecV) {
        Ligne l = new Ligne();
        l.setService(service);
        l.setStatut("Validé & clôturé");
        l.setTraitement("Terminé");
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
        // Trié par opérateur : GUUSN25573 avant INTER11998 ; chaque opérateur en en-tête (avec ses
        // totaux), ses services en retrait en dessous.
        assertThat(html).contains("Opérateur de jeu / Service");
        int guu = html.indexOf(">GUUSN25573<");
        int inter = html.indexOf(">INTER11998<");
        assertThat(guu).isPositive().isLessThan(inter);
        assertThat(html.indexOf(">CASHIN<", inter)).isLessThan(html.indexOf(">CASHOUT<", inter));
        // Ancien format (nombre / volume seuls) : partenaire = BO, écart nul ; INTER11998 = 14 / 1 400.
        assertThat(html.substring(inter, html.indexOf("</tr>", inter))).contains("1\u00a0400").contains(">14<");
        assertThat(html).contains("Total (2 opérateur(s))").contains("1\u00a0900");
    }

    @Test
    void detailParOperateurCompareBoEtPartenaire() {
        RapportBoPartenaireEnvoiRequest r = requete();
        RapportBoPartenaireEnvoiRequest.LigneClient l = client("INTER11998", "CASHIN", 10, 1_000);
        l.setBoNombre(10.0);
        l.setBoVolume(1_000.0);
        l.setPartenaireNombre(9.0);
        l.setPartenaireVolume(987_654.0);
        l.setEcartNombre(1.0);
        l.setEcartVolume(-123_456.0);
        r.setLignesClients(List.of(l));
        String html = service.construireHtml(r, "agent", false);
        assertThat(html).contains("987\u00a0654").contains("-123\u00a0456");
        // Séparateurs entre InTouch, Partenaire et Écart (en-têtes et cellules).
        assertThat(html).contains("border-left:2px solid #ffffff").doesNotContain("border-left:2px solid #8fb9ac");
        // Le côté back-office est libellé « InTouch » dans tout le rapport.
        assertThat(html).contains(">InTouch</th>").contains("Transactions InTouch").contains("Volume InTouch")
            .contains(">Partenaires</th>").contains("Transactions partenaires").contains("Observations :")
            .doesNotContain(">Partenaire</th>").doesNotContain("Conclusion :")
            .doesNotContainIgnoringCase("back-office").doesNotContain("Transactions BO").doesNotContain("Volume BO");
    }

    @Test
    void enTeteAvecEntrepriseEtSyntheseSurUneLigne() {
        EntrepriseEntity e = new EntrepriseEntity();
        e.setNom("InTouch");
        when(entreprises.findById(7L)).thenReturn(Optional.of(e));
        TenantContext.runAs(7L, () -> {
            String html = service.construireHtml(requete(), "agent", false);
            assertThat(html.indexOf("InTouch")).isLessThan(html.indexOf("Rapport de réconciliation</h1>"));
            assertThat(html).contains("Pour InTouch");
        });
        String html = service.construireHtml(requete(), "agent", false);
        int kpi = html.indexOf("Transactions partenaires</div>");
        assertThat(html.substring(html.lastIndexOf("<div", kpi), kpi)).contains("white-space:nowrap");
    }

    @Test
    void logosDesPartenairesDesServices() {
        RapportBoPartenaireMailService.Image logo = RapportBoPartenaireMailService.decoderDataUrl("data:image/png;base64," + PNG_1X1);
        when(partenaires.partenairesDesServices(anyList())).thenReturn(List.of(
            new PartenaireRapportService.PartenaireRapport("Wave", logo),
            new PartenaireRapportService.PartenaireRapport("Orange", null)));
        TenantContext.runAs(7L, () -> {
            String apercu = service.construireHtml(requete(), "agent", false);
            assertThat(apercu).contains("Pour Wave / Orange").contains("alt=\"Wave\"").doesNotContain("alt=\"Orange\"");
            String mail = service.construireHtml(requete(), "agent", true);
            assertThat(mail).contains("src=\"cid:logo-partenaire-0\"");
        });
        // Sans entreprise (hors contexte) : aucun partenaire recherché.
        assertThat(service.construireHtml(requete(), "agent", false)).contains("Pour le partenaire");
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
    void logoBmpOuTiffConvertiEnPng() throws Exception {
        java.awt.image.BufferedImage img = new java.awt.image.BufferedImage(1200, 600, java.awt.image.BufferedImage.TYPE_INT_RGB);
        for (String format : List.of("bmp", "tiff")) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            assertThat(javax.imageio.ImageIO.write(img, format, out)).isTrue();
            String dataUrl = "data:image/" + format + ";base64," + Base64.getEncoder().encodeToString(out.toByteArray());

            RapportBoPartenaireMailService.Image logo = RapportBoPartenaireMailService.decoderDataUrl(dataUrl);
            assertThat(logo).isNotNull();
            assertThat(logo.type()).isEqualTo("image/png");
            java.awt.image.BufferedImage relu = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(logo.donnees()));
            assertThat(relu.getWidth()).isEqualTo(800);
            assertThat(relu.getHeight()).isEqualTo(400);
            assertThat(RapportBoPartenaireMailService.normaliserDataUrl(dataUrl)).startsWith("data:image/png;base64,");
        }
        // Type annoncé faux mais contenu PNG lisible : accepté (converti).
        assertThat(RapportBoPartenaireMailService.decoderDataUrl("data:application/octet-stream;base64," + PNG_1X1).type())
            .isEqualTo("image/png");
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
        verify(emailService, never()).sendHtmlEmailWithAttachments(
            anyList(), anyList(), any(), anyString(), anyString(), anyString(), anyList(), anyList());
    }

    @Test
    void envoiRefuseTantQueLaReconciliationNEstPasValideeEtCloturee() {
        when(permissions.hasSubmenuActionPermission("agent", RapportBoPartenaireMailService.MODULE_ACCES, "envoyer_rapport"))
            .thenReturn(true);
        when(users.findByUsername("agent")).thenReturn(Optional.empty());
        RapportBoPartenaireEnvoiRequest r = requete();
        r.getLignes().get(1).setTraitement("En cours de validation");
        r.getLignes().get(1).setStatut("En cours de validation");
        assertThatThrownBy(() -> service.envoyer(r, "agent"))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("Validé & clôturé")
            .hasMessageContaining("<script>alert(1)</script>");
        // Même règle pour les envois automatiques.
        assertThatThrownBy(() -> service.envoyerSansControle(r, "Envoi automatique", null))
            .isInstanceOf(IllegalArgumentException.class);
        verify(emailService, never()).sendHtmlEmailWithAttachments(
            anyList(), anyList(), any(), anyString(), anyString(), anyString(), anyList(), anyList());
    }

    @Test
    void libellesDeLEcranEnAnglaisSontReconnus() {
        Ligne done = new Ligne();
        done.setService("A");
        done.setTraitement("Done");
        done.setStatut("Validated & closed");
        Ligne enCours = new Ligne();
        enCours.setService("B");
        enCours.setTraitement("Under closing");
        enCours.setStatut("Under closing");
        Ligne sansTraitement = new Ligne();
        sansTraitement.setService("C");
        assertThat(RapportBoPartenaireCalculService.servicesNonClotures(List.of(done, enCours, sansTraitement)))
            .containsExactly("B", "C");
    }

    @Test
    void envoiAvecCopieSansDoublonEtObjetNettoye() {
        when(permissions.hasSubmenuActionPermission("agent", RapportBoPartenaireMailService.MODULE_ACCES, "envoyer_rapport"))
            .thenReturn(true);
        when(users.findByUsername("agent")).thenReturn(Optional.empty());
        int n = service.envoyer(requete(), "agent");
        assertThat(n).isEqualTo(3);
        @SuppressWarnings("unchecked")
        org.mockito.ArgumentCaptor<List<EmailService.PieceJointe>> pj = org.mockito.ArgumentCaptor.forClass(List.class);
        verify(emailService).sendHtmlEmailWithAttachments(
            eq(List.of("a@exemple.com", "b@exemple.com")),
            eq(List.of("c@exemple.com")),
            eq(null),
            eq("Rapport Bcc: pirate@exemple.com"),
            anyString(), anyString(),
            anyList(),
            pj.capture());
        // PDF + Excel joints, sous le même nom de rapport.
        assertThat(pj.getValue()).extracting(EmailService.PieceJointe::nom)
            .containsExactly("RBP-SENEGAL-20261208-BET.pdf", "RBP-SENEGAL-20261208-BET.xlsx");
        assertThat(pj.getValue()).extracting(EmailService.PieceJointe::contentType)
            .containsExactly("application/pdf", RapportBoPartenaireExcel.MIME);
        assertThat(pj.getValue()).allSatisfy(p -> assertThat(p.data()).isNotEmpty());
    }

    @Test
    void nomsClientsRemplacentLesCodesAgenceSiOptionCochee() {
        CodeAgenceClientService codes = mock(CodeAgenceClientService.class);
        when(codes.nomsParCode()).thenReturn(java.util.Map.of("RN245", "XBET"));
        RapportBoPartenaireMailService avecNoms =
            new RapportBoPartenaireMailService(emailService, permissions, entreprises, branding, users, partenaires, null, codes);

        RapportBoPartenaireEnvoiRequest r = requete();
        r.setClientsFiltres(new java.util.ArrayList<>(List.of("rn245", "INCONNU")));
        r.setLignesClients(new java.util.ArrayList<>(List.of(client("RN245", "CASHIN", 2, 200), client("INCONNU", "CASHIN", 1, 100))));
        r.setNomsClients(true);
        avecNoms.appliquerNomsClients(r);
        assertThat(r.getClientsFiltres()).containsExactly("XBET (rn245)", "INCONNU");
        assertThat(r.getLignesClients()).extracting(RapportBoPartenaireEnvoiRequest.LigneClient::getClient)
            .containsExactly("XBET (RN245)", "INCONNU");
        // Appliqué deux fois (envoyer → envoyerSansControle) : libellé inchangé.
        avecNoms.appliquerNomsClients(r);
        assertThat(r.getLignesClients().get(0).getClient()).isEqualTo("XBET (RN245)");

        String html = avecNoms.construireHtml(r, "agent", false);
        assertThat(html).contains("XBET (RN245)");

        RapportBoPartenaireEnvoiRequest sansOption = requete();
        sansOption.setLignesClients(new java.util.ArrayList<>(List.of(client("RN245", "CASHIN", 2, 200))));
        avecNoms.appliquerNomsClients(sansOption);
        assertThat(sansOption.getLignesClients().get(0).getClient()).isEqualTo("RN245");
    }
}

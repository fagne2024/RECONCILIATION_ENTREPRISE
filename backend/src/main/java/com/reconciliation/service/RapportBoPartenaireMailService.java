package com.reconciliation.service;

import com.openhtmltopdf.pdfboxout.PdfRendererBuilder;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.LigneClient;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.repository.EntrepriseBrandingRepository;
import com.reconciliation.repository.EntrepriseRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.PartenaireRapportService.PartenaireRapport;
import com.reconciliation.tenant.TenantContext;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import javax.imageio.ImageIO;

/**
 * Rapport BO vs Partenaire au format du modèle A4 « Rapport de réconciliation » : aperçu HTML,
 * PDF et envoi par e-mail (corps HTML + PDF joint) à plusieurs destinataires avec copie.
 * Le HTML est construit ici à partir des données filtrées de l'écran ; toutes les valeurs sont
 * échappées (le client ne fournit jamais de HTML).
 */
@Service
public class RapportBoPartenaireMailService {

    private static final Logger log = LoggerFactory.getLogger(RapportBoPartenaireMailService.class);

    public static final String MODULE_ACCES = "Résultats · Rapport BO vs Partenaire";
    public static final String ACTION_ENVOYER = "envoyer_rapport";

    private static final int MAX_DESTINATAIRES = 50;
    private static final int MAX_LIGNES = 2000;
    private static final int MAX_LIGNES_CLIENTS = 5000;
    private static final int MAX_TEXTE = 5000;
    private static final int MAX_OBJET = 200;

    private static final DateTimeFormatter FR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final DateTimeFormatter FR_DATE_HEURE = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm");

    // Palette du modèle A4.
    private static final String INK = "#2f3b45";
    private static final String MUTED = "#6b7780";
    private static final String LINE = "#dfe6e3";
    private static final String SOFT = "#f4f8f6";
    private static final String ACCENT = "#4f8a7b";
    private static final String ACCENT_2 = "#8fb9ac";
    private static final String OK = "#3f7d6a";
    private static final String KO = "#b5473a";
    private static final String FONT = "'Segoe UI','Helvetica Neue',Arial,sans-serif";
    /** Séparateur vertical entre les blocs InTouch / Partenaires / Écart des tableaux comparatifs : blanc. */
    private static final String SEP = "border-left:2px solid #ffffff;";

    private final EmailService emailService;
    private final PermissionCheckService permissionCheckService;
    private final EntrepriseRepository entrepriseRepository;
    private final EntrepriseBrandingRepository brandingRepository;
    private final UserRepository userRepository;
    private final PartenaireRapportService partenaireRapportService;
    /** Groupes de diffusion (« groupe:<id> » dans À / Cc) ; null dans les tests unitaires. */
    private final GroupeMailingService groupes;
    /** Noms des clients par code agence (option « Noms des clients ») ; null dans les tests unitaires. */
    private final CodeAgenceClientService codesAgences;

    /** Notifications de l'application (envois manuels) ; null dans les tests unitaires. */
    private NotificationService notifications;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setNotifications(NotificationService notifications) {
        this.notifications = notifications;
    }

    /** Logo de l'application (icône « flèches circulaires » de ReconciliApp), lu une fois. */
    private volatile Image logoApplication;

    /** Image intégrée au rapport (data URL pour l'aperçu / le PDF, pièce inline « cid: » pour le mail). */
    public record Image(byte[] donnees, String type) {
        String dataUrl() {
            return "data:" + type + ";base64," + Base64.getEncoder().encodeToString(donnees);
        }
    }

    static final String CID_LOGO_APP = "logo-reconciliapp";
    static final String CID_LOGO_ENTREPRISE = "logo-entreprise";
    static final String CID_LOGO_PARTENAIRE = "logo-partenaire-";
    /** Logos de partenaires affichés au plus dans le bloc de signature. */
    private static final int MAX_LOGOS_PARTENAIRES = 6;
    /** Formats lus par openhtmltopdf et affichés par tous les clients mail (pas de SVG / WebP). */
    private static final Set<String> TYPES_IMAGE = Set.of("image/png", "image/jpeg", "image/jpg", "image/gif");
    private static final int MAX_LOGO_OCTETS = 2 * 1024 * 1024;
    /** Image source acceptée avant conversion en PNG (BMP, TIFF…). */
    private static final int MAX_LOGO_SOURCE_OCTETS = 20 * 1024 * 1024;
    /** Plus grand côté d'un logo converti. */
    private static final int COTE_MAX_LOGO = 800;

    public RapportBoPartenaireMailService(
        EmailService emailService,
        PermissionCheckService permissionCheckService,
        EntrepriseRepository entrepriseRepository,
        EntrepriseBrandingRepository brandingRepository,
        UserRepository userRepository,
        PartenaireRapportService partenaireRapportService,
        GroupeMailingService groupes,
        CodeAgenceClientService codesAgences
    ) {
        this.emailService = emailService;
        this.permissionCheckService = permissionCheckService;
        this.entrepriseRepository = entrepriseRepository;
        this.brandingRepository = brandingRepository;
        this.userRepository = userRepository;
        this.partenaireRapportService = partenaireRapportService;
        this.groupes = groupes;
        this.codesAgences = codesAgences;
    }

    /** Aperçu (page HTML complète, identique au corps du mail sans message d'introduction). */
    public String apercu(RapportBoPartenaireEnvoiRequest req, String username) {
        validerContenu(req);
        appliquerNomsClients(req);
        return construireHtml(req, username, false);
    }

    /** PDF A4 du rapport. */
    public byte[] pdf(RapportBoPartenaireEnvoiRequest req, String username) {
        validerContenu(req);
        appliquerNomsClients(req);
        return rendrePdf(construireHtml(req, username, false));
    }

    public String nomFichierPdf(RapportBoPartenaireEnvoiRequest req) {
        return reference(req) + ".pdf";
    }

    /** Rapport au format Excel « présentation » (Rapport, Synthèse, Infos), téléchargé depuis l'écran. */
    public byte[] excel(RapportBoPartenaireEnvoiRequest req, String username) {
        validerContenu(req);
        appliquerNomsClients(req);
        return RapportBoPartenaireExcel.generer(req, username);
    }

    public String nomFichierExcel(RapportBoPartenaireEnvoiRequest req) {
        return reference(req) + ".xlsx";
    }

    /** Envoie le rapport : corps HTML + PDF et Excel joints. Retourne le nombre de destinataires (À + Cc). */
    public int envoyer(RapportBoPartenaireEnvoiRequest req, String username) {
        if (!permissionCheckService.hasSubmenuActionPermission(username, MODULE_ACCES, ACTION_ENVOYER)) {
            throw new ControleInterneAccessDeniedException(
                "Vous n'avez pas la permission « " + ACTION_ENVOYER + " » pour le Rapport BO vs Partenaire.");
        }
        String replyTo = userRepository.findByUsername(username)
            .map(u -> u.getEmail())
            .filter(e -> e != null && !e.isBlank())
            .orElse(null);
        // Rapport non clôturé : refus direct à l'écran, ce n'est pas un échec d'envoi à notifier.
        verifierCloture(req);
        int n;
        try {
            n = envoyerSansControle(req, username, replyTo);
        } catch (RuntimeException e) {
            if (notifications != null && !(e instanceof IllegalArgumentException)) {
                notifications.notifier(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, NotificationService.Evenement.ECHEC,
                    "Rapport BO vs Partenaire non envoyé – " + perimetre(req),
                    "Envoi manuel par " + username + " en échec : " + e.getMessage(),
                    "/rapport-reconciliation-bo-partenaire", username);
            }
            throw e;
        }
        if (notifications != null) {
            notifications.notifier(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, NotificationService.Evenement.SUCCES,
                "Rapport BO vs Partenaire envoyé – " + perimetre(req),
                "Envoi manuel par " + username + " à " + n + " destinataire(s).",
                "/rapport-reconciliation-bo-partenaire", username);
        }
        return n;
    }

    /**
     * Le rapport n'est envoyé que si la réconciliation est terminée : chaque service doit avoir
     * le statut « Validé & clôturé ». Lève une {@link IllegalArgumentException} sinon.
     */
    static void verifierCloture(RapportBoPartenaireEnvoiRequest req) {
        if (req == null || req.getLignes() == null) return;
        List<String> enCours = RapportBoPartenaireCalculService.servicesNonClotures(req.getLignes());
        if (!enCours.isEmpty()) {
            throw new IllegalArgumentException(messageNonCloture(enCours));
        }
    }

    /** Message « rapport non envoyé » : services pas encore validés et clôturés (10 au plus cités). */
    public static String messageNonCloture(List<String> enCours) {
        String liste = String.join(", ", enCours.subList(0, Math.min(10, enCours.size())))
            + (enCours.size() > 10 ? " (+" + (enCours.size() - 10) + ")" : "");
        return "Le rapport n'est envoyé que lorsque la réconciliation est terminée (statut « Validé & clôturé »). "
            + enCours.size() + " service(s) pas encore validé(s) et clôturé(s) : " + liste + ".";
    }

    /**
     * Envoi sans contrôle de permission : réservé aux envois planifiés (Configuration › Envois de
     * mails automatiques, configurés par un administrateur). {@code emetteur} est le libellé affiché
     * dans « Établi par » ; {@code replyTo} peut être null.
     */
    public int envoyerSansControle(RapportBoPartenaireEnvoiRequest req, String emetteur, String replyTo) {
        validerContenu(req);
        verifierCloture(req);
        appliquerNomsClients(req);
        List<String> a = adressesValides(developper(req.getDestinataires()), "destinataire");
        List<String> cc = adressesValides(developper(req.getCopie()), "copie");
        cc.removeIf(a::contains);
        if (a.isEmpty()) {
            throw new IllegalArgumentException("Indiquez au moins un destinataire.");
        }
        if (a.size() + cc.size() > MAX_DESTINATAIRES) {
            throw new IllegalArgumentException("Trop de destinataires (maximum " + MAX_DESTINATAIRES + ").");
        }
        String objet = nettoyerObjet(req.getObjet());
        if (objet.isEmpty()) {
            objet = "Rapport de réconciliation – " + perimetre(req);
        }

        Image logoEntreprise = logoEntreprise();
        List<PartenaireRapport> partenaires = partenaires(req);
        String html = construireHtml(req, emetteur, true, logoEntreprise, partenaires);
        byte[] pdf = rendrePdf(construireHtml(req, emetteur, false, logoEntreprise, partenaires));
        byte[] excel = RapportBoPartenaireExcel.generer(req, emetteur);
        List<EmailService.ImageIntegree> images = new ArrayList<>();
        Image logoApp = logoApplication();
        if (logoApp != null) {
            images.add(new EmailService.ImageIntegree(CID_LOGO_APP, logoApp.donnees(), logoApp.type()));
        }
        if (logoEntreprise != null) {
            images.add(new EmailService.ImageIntegree(CID_LOGO_ENTREPRISE, logoEntreprise.donnees(), logoEntreprise.type()));
        }
        int n = 0;
        for (PartenaireRapport partenaire : partenaires) {
            if (partenaire.logo() != null && n < MAX_LOGOS_PARTENAIRES) {
                images.add(new EmailService.ImageIntegree(CID_LOGO_PARTENAIRE + n, partenaire.logo().donnees(), partenaire.logo().type()));
                n++;
            }
        }
        // Pièces jointes : le PDF du rapport et le même rapport au format Excel.
        emailService.sendHtmlEmailWithAttachments(
            a, cc, replyTo, objet, html, texteBrut(req), images, List.of(
                new EmailService.PieceJointe(nomFichierPdf(req), pdf, "application/pdf"),
                new EmailService.PieceJointe(nomFichierExcel(req), excel, RapportBoPartenaireExcel.MIME)));
        log.info("Rapport BO vs Partenaire envoyé par {} ({}) : À={} Cc={}", emetteur, reference(req), a, cc);
        return a.size() + cc.size();
    }

    // ------------------------------------------------------------------ validation

    private void validerContenu(RapportBoPartenaireEnvoiRequest req) {
        if (req == null) {
            throw new IllegalArgumentException("Rapport vide.");
        }
        if (req.getLignes() == null || req.getLignes().isEmpty()) {
            throw new IllegalArgumentException("Aucune ligne de rapport pour les filtres choisis.");
        }
        if (req.getLignes().size() > MAX_LIGNES
            || (req.getLignesClients() != null && req.getLignesClients().size() > MAX_LIGNES_CLIENTS)) {
            throw new IllegalArgumentException("Rapport trop volumineux (maximum " + MAX_LIGNES + " lignes par service, "
                + MAX_LIGNES_CLIENTS + " lignes par opérateur).");
        }
        for (String texte : new String[] {
            req.getMessage(), req.getPointsVigilance(), req.getActionsConvenues(), req.getProchaineReconciliation()
        }) {
            if (texte != null && texte.length() > MAX_TEXTE) {
                throw new IllegalArgumentException("Texte trop long (maximum " + MAX_TEXTE + " caractères).");
            }
        }
    }

    /** Remplace les groupes de diffusion choisis par les adresses de leurs membres. */
    private List<String> developper(List<String> brutes) {
        return groupes == null || brutes == null ? brutes : groupes.developper(brutes);
    }

    static List<String> adressesValides(List<String> brutes, String libelle) {
        Set<String> uniques = new LinkedHashSet<>();
        for (String brute : brutes == null ? List.<String>of() : brutes) {
            if (brute == null) {
                continue;
            }
            for (String morceau : brute.split("[,;\\s]+")) {
                String adresse = morceau.trim();
                if (adresse.isEmpty()) {
                    continue;
                }
                try {
                    InternetAddress ia = new InternetAddress(adresse, true);
                    ia.validate();
                    if (!adresse.contains("@") || adresse.indexOf('@') == adresse.length() - 1) {
                        throw new AddressException(adresse);
                    }
                    uniques.add(ia.getAddress().toLowerCase(Locale.ROOT));
                } catch (AddressException e) {
                    throw new IllegalArgumentException("Adresse e-mail invalide (" + libelle + ") : " + adresse);
                }
            }
        }
        return new ArrayList<>(uniques);
    }

    static String nettoyerObjet(String objet) {
        String o = objet == null ? "" : objet.replaceAll("[\\r\\n\\t]+", " ").trim();
        return o.length() > MAX_OBJET ? o.substring(0, MAX_OBJET) : o;
    }

    /**
     * Option « Noms des clients » : remplace, dans la requête, les codes agence du filtre Client et
     * du détail par opérateur de jeu par leur libellé (« XBET (RN245) »), avant tout rendu (HTML,
     * PDF, Excel, objet du mail). Un code sans nom configuré reste tel quel ; un libellé déjà
     * appliqué n'est pas retouché (il ne correspond à aucun code).
     */
    void appliquerNomsClients(RapportBoPartenaireEnvoiRequest req) {
        if (req == null || !Boolean.TRUE.equals(req.getNomsClients()) || codesAgences == null) {
            return;
        }
        Map<String, String> noms = codesAgences.nomsParCode();
        if (noms.isEmpty()) {
            return;
        }
        if (req.getClientsFiltres() != null) {
            req.setClientsFiltres(new ArrayList<>(req.getClientsFiltres().stream()
                .map(c -> CodeAgenceClientService.libelle(c, noms)).toList()));
        }
        if (req.getLignesClients() != null) {
            for (LigneClient l : req.getLignesClients()) {
                if (l != null) {
                    l.setClient(CodeAgenceClientService.libelle(l.getClient(), noms));
                }
            }
        }
    }

    // ------------------------------------------------------------------ rendu

    String construireHtml(RapportBoPartenaireEnvoiRequest req, String username, boolean pourMail) {
        return construireHtml(req, username, pourMail, logoEntreprise(), partenaires(req));
    }

    /**
     * @param pourMail corps du mail (images en « cid: », message d'introduction) ; sinon aperçu / PDF
     *                 (images en data URL).
     */
    String construireHtml(RapportBoPartenaireEnvoiRequest req, String username, boolean pourMail, Image logoEntreprise,
                          List<PartenaireRapport> partenaires) {
        Image logoApp = logoApplication();
        String srcLogoApp = logoApp == null ? null : (pourMail ? "cid:" + CID_LOGO_APP : logoApp.dataUrl());
        String srcLogoEntreprise = logoEntreprise == null ? null
            : (pourMail ? "cid:" + CID_LOGO_ENTREPRISE : logoEntreprise.dataUrl());
        List<Ligne> lignes = req.getLignes();
        Ligne total = req.getTotal() != null ? req.getTotal() : somme(lignes);
        String entreprise = nomEntreprise();
        String emetteur = username == null || username.isBlank() ? "—" : username;
        LocalDateTime maintenant = LocalDateTime.now();

        StringBuilder h = new StringBuilder(16_000);
        h.append("<!DOCTYPE html>\n<html lang=\"fr\" xmlns=\"http://www.w3.org/1999/xhtml\"><head>")
            .append("<meta charset=\"utf-8\"/><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/>")
            .append("<title>").append(esc("Rapport de réconciliation – " + perimetre(req))).append("</title>")
            .append("<style>")
            .append("@page { size: A4; margin: 14mm 14mm 16mm 14mm; }")
            .append("body { margin:0; background:#ffffff; }")
            .append(".saut { page-break-before: always; }")
            .append("tr { page-break-inside: avoid; }")
            .append("table.detail { -fs-table-paginate: paginate; }")
            .append("</style></head>")
            .append("<body style=\"margin:0;padding:0;background:#ffffff;font-family:").append(FONT)
            .append(";color:").append(INK).append(";font-size:13px;line-height:1.45;\">");

        if (pourMail) {
            // Enveloppe centrée pour les clients mail ; le PDF n'en a pas (un tableau placé dans une
            // cellule ne se coupe pas entre deux pages).
            h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;\"><tr><td align=\"center\">")
                .append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"max-width:760px;border-collapse:collapse;\">")
                .append("<tr><td align=\"left\" style=\"padding:16px 18px;text-align:left;\">");
        } else {
            h.append("<div style=\"text-align:left;\">");
        }

        if (pourMail && req.getMessage() != null && !req.getMessage().isBlank()) {
            h.append("<div style=\"margin:0 0 18px;font-size:13px;\">").append(multiligne(req.getMessage())).append("</div>");
        }

        // En-tête : ReconciliApp à gauche, l'entreprise (nom + logo) en face, à droite.
        h.append("<div style=\"border-top:5px solid ").append(ACCENT_2).append(";padding-top:18px;\">")
            .append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;\"><tr>")
            .append("<td style=\"width:32px;height:32px;vertical-align:middle;\">")
            .append(srcLogoApp != null
                ? "<img src=\"" + srcLogoApp + "\" width=\"32\" height=\"32\" alt=\"ReconciliApp\" style=\"display:block;width:32px;height:32px;border:0;\"/>"
                : "")
            .append("</td>")
            .append("<td style=\"padding-left:9px;color:").append(ACCENT).append(";font-weight:bold;font-size:15px;vertical-align:middle;white-space:nowrap;\">ReconciliApp</td>")
            .append("<td align=\"right\" style=\"text-align:right;vertical-align:middle;padding-left:12px;color:").append(INK)
            .append(";font-weight:bold;font-size:15px;\">").append(esc(entreprise)).append("</td>")
            .append("<td align=\"right\" style=\"width:1px;vertical-align:middle;padding-left:").append(srcLogoEntreprise != null ? "10" : "0").append("px;\">")
            .append(srcLogoEntreprise != null
                ? "<img src=\"" + srcLogoEntreprise + "\" height=\"36\" alt=\"" + esc(entreprise)
                    + "\" style=\"display:block;height:36px;width:auto;max-width:160px;border:0;\"/>"
                : "")
            .append("</td>")
            .append("</tr></table>")
            .append("<h1 style=\"font-size:26px;font-weight:600;margin:14px 0 2px;color:").append(INK).append(";\">Rapport de réconciliation</h1>")
            .append("<div style=\"color:").append(MUTED).append(";font-size:14px;margin-bottom:12px;\">Comparatif des transactions : InTouch et partenaires</div>")
            .append("</div>");

        // Métadonnées (2 colonnes)
        String[][] meta = {
            {"Pays", valeurOuTiret(req.getPays())},
            {"Environnement", libelleEnv(req.getEnvironnement())},
            {"Période", periode(req)},
            {"Date d'émission", maintenant.format(FR_DATE_HEURE)},
            {"Référence", reference(req)},
            {"Émis par", emetteur},
        };
        h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background:")
            .append(SOFT).append(";border-collapse:collapse;margin-bottom:6px;\">");
        for (int i = 0; i < meta.length; i += 2) {
            h.append("<tr>");
            for (int j = i; j < i + 2; j++) {
                h.append("<td width=\"50%\" style=\"padding:8px 16px;vertical-align:top;\">")
                    .append("<div style=\"font-size:11px;color:").append(MUTED).append(";text-transform:uppercase;letter-spacing:1px;\">")
                    .append(esc(meta[j][0])).append("</div><div style=\"font-weight:600;\">").append(esc(meta[j][1])).append("</div></td>");
            }
            h.append("</tr>");
        }
        ligneFiltre(h, Boolean.TRUE.equals(req.getNomsClients()) ? "Clients" : "Clients (codes agence)", req.getClientsFiltres());
        ligneFiltre(h, "Services filtrés", req.getServicesFiltres());
        h.append("</table>");

        // 1. Synthèse
        titre(h, "1. Synthèse", false);
        h.append("<p style=\"margin:0 0 8px;\">Ce rapport présente la correspondance entre les transactions enregistrées de notre côté (InTouch) et celles relevées par les partenaires, pour la période indiquée. Il compare le <strong>nombre</strong> d'opérations et le <strong>volume</strong> en montant.</p>");
        boolean sansEcart = total.getEcartNombre() == 0 && Math.abs(total.getEcartVolume()) < 0.005;
        h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"6\" style=\"margin:10px 0 12px;\"><tr>");
        kpi(h, "Transactions InTouch", nombre(total.getBoNombre()), INK);
        kpi(h, "Transactions partenaires", nombre(total.getPartenaireNombre()), INK);
        kpi(h, "Volume InTouch", nombre(total.getBoVolume()), INK);
        kpi(h, "Écart global", tauxEcart(total), sansEcart ? OK : KO);
        h.append("</tr></table>");
        h.append("<div style=\"background:#fbfaf5;border-left:3px solid ").append(ACCENT_2)
            .append(";padding:9px 13px;margin:10px 0;\"><strong>Observations :</strong> ")
            .append(esc(conclusion(lignes, total, sansEcart))).append("</div>");

        // 2. Détail par service
        titre(h, "2. Détail par service", false);
        h.append("<p style=\"margin:0 0 8px;color:").append(MUTED)
            .append(";\">Pour chaque service : le nombre et le volume côté InTouch, côté partenaires, puis l'écart constaté (décalages J-1 / J+1 pris en compte).</p>");
        String th = styleEnTete();
        h.append(ouvertureTableauDetail())
            .append("<thead><tr>")
            .append("<th rowspan=\"2\" style=\"").append(th).append("text-align:left;\">Service</th>")
            .append(enTetesComparaison(th))
            .append("</tr></thead><tbody>");
        for (Ligne l : lignes) {
            ligneTableau(h, l, false);
        }
        ligneTableau(h, total, true);
        h.append("</tbody></table>");
        h.append("<p style=\"font-size:11px;color:").append(MUTED).append(";margin:6px 0 0;\">Taux d'écart global : ")
            .append(esc(tauxEcart(total))).append(". Montants exprimés dans la devise de référence de la période.</p>");

        // 3. Détail par opérateur de jeu (clients = codes agence)
        int numero = 3;
        boolean saut = true; // la première section facultative ouvre une nouvelle page à l'impression
        List<LigneClient> clients = req.getLignesClients() == null ? List.of() : req.getLignesClients();
        if (!clients.isEmpty()) {
            titre(h, numero++ + ". Détail par opérateur de jeu", false);
            detailOperateurs(h, clients);
            saut = false;
        }

        // Sections facultatives : affichées seulement si renseignées à l'envoi (numérotation continue).
        if (renseigne(req.getPointsVigilance())) {
            titre(h, numero++ + ". Points de vigilance", saut);
            saut = false;
            paragraphe(h, req.getPointsVigilance());
        }
        boolean actions = renseigne(req.getActionsConvenues());
        boolean prochaine = renseigne(req.getProchaineReconciliation());
        if (actions || prochaine) {
            titre(h, numero + ". Suivi et validation", saut);
            if (actions) {
                h.append("<h3 style=\"font-size:14px;font-weight:600;margin:12px 0 4px;\">Actions convenues</h3>");
                paragraphe(h, req.getActionsConvenues());
            }
            if (prochaine) {
                h.append("<h3 style=\"font-size:14px;font-weight:600;margin:12px 0 4px;\">Prochaine réconciliation</h3>");
                paragraphe(h, req.getProchaineReconciliation());
            }
        }

        // Bas de page : signatures, avec le logo de l'entreprise connectée au-dessus de « Pour <entreprise> »
        // et ceux des partenaires des services du rapport au-dessus de « Pour <partenaire(s)> ».
        List<PartenaireRapport> parts = partenaires == null ? List.of() : partenaires;
        String nomsPartenaires = String.join(" / ", parts.stream().map(PartenaireRapport::nom).toList());
        h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"margin-top:18px;border-collapse:collapse;page-break-inside:avoid;\"><tr>");
        for (int i = 0; i < 2; i++) {
            String partie = i == 0 ? "Pour " + entreprise
                : nomsPartenaires.isEmpty() ? "Pour le partenaire" : "Pour " + nomsPartenaires;
            h.append("<td width=\"50%\" style=\"vertical-align:bottom;padding-right:12px;\">");
            h.append("<div style=\"height:46px;\">");
            if (i == 0 && srcLogoEntreprise != null) {
                h.append("<img src=\"").append(srcLogoEntreprise).append("\" height=\"42\" alt=\"").append(esc(entreprise))
                    .append("\" style=\"display:block;height:42px;width:auto;max-width:200px;border:0;\"/>");
            }
            if (i == 1) {
                logosPartenaires(h, parts, pourMail);
            }
            h.append("</div>");
            h.append("<div style=\"border-top:1px solid ").append(LINE).append(";padding-top:7px;font-size:12px;color:").append(MUTED)
                .append(";height:46px;\">").append(esc(partie))
                .append("<br/><span style=\"color:#9aa5ab;font-style:italic;\">Nom, fonction, date et signature</span></div></td>");
        }
        h.append("</tr></table>");

        if (pourMail) {
            h.append("<p style=\"margin:22px 0 0;font-size:11px;color:").append(MUTED)
                .append(";\">Rapport généré depuis ReconciliApp par ").append(esc(emetteur))
                .append(" le ").append(esc(maintenant.format(FR_DATE_HEURE)))
                .append(". La version PDF (A4) est jointe à ce message.</p>");
        }
        h.append(pourMail ? "</td></tr></table></td></tr></table>" : "</div>");
        h.append("</body></html>");
        return h.toString();
    }

    /**
     * Ouverture des tableaux « Détail par service » et « Détail par opérateur de jeu » : mêmes
     * largeurs de colonnes (libellé 25 %, six colonnes chiffrées de 12,5 %) pour que leurs
     * séparateurs InTouch / Partenaire / Écart tombent au même endroit.
     */
    private static String ouvertureTableauDetail() {
        StringBuilder h = new StringBuilder("<table class=\"detail\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\"")
            .append(" style=\"border-collapse:collapse;font-size:12px;table-layout:fixed;width:100%;word-wrap:break-word;\"><colgroup>")
            .append("<col width=\"25%\" style=\"width:25%;\"/>");
        for (int i = 0; i < 6; i++) {
            h.append("<col width=\"12.5%\" style=\"width:12.5%;\"/>");
        }
        return h.append("</colgroup>").toString();
    }

    /** En-têtes des tableaux (Service, InTouch, Partenaire, Écart, Nombre, Volume…) : gras, plus grands que le corps (12px). */
    private static String styleEnTete() {
        return "background:" + SOFT + ";color:" + INK + ";font-weight:bold;padding:6px;border-bottom:1px solid " + LINE
            + ";font-size:13px;white-space:nowrap;";
    }

    /**
     * En-têtes « InTouch | Partenaires | Écart » (Nombre / Volume) : fin de la première ligne
     * d'en-tête puis seconde ligne, avec un séparateur vertical devant chaque bloc.
     */
    private static String enTetesComparaison(String th) {
        StringBuilder h = new StringBuilder();
        for (String bloc : new String[] {"InTouch", "Partenaires", "Écart"}) {
            h.append("<th colspan=\"2\" style=\"").append(th).append(SEP).append("text-align:center;\">").append(esc(bloc)).append("</th>");
        }
        h.append("</tr><tr>");
        for (int i = 0; i < 3; i++) {
            h.append("<th style=\"").append(th).append(SEP).append("text-align:right;\">Nombre</th>")
                .append("<th style=\"").append(th).append("text-align:right;\">Volume</th>");
        }
        return h.toString();
    }

    /** Cellules « BO | Partenaire | Écart » (nombre, volume) d'une ligne, séparateur devant chaque bloc. */
    private static void cellulesComparaison(StringBuilder h, String base, double boN, double boV, double partN, double partV,
                                            double ecartN, double ecartV) {
        String num = base + "text-align:right;white-space:nowrap;";
        h.append("<td style=\"").append(num).append(SEP).append("\">").append(nombre(boN)).append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(boV)).append("</td>")
            .append("<td style=\"").append(num).append(SEP).append("\">").append(nombre(partN)).append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(partV)).append("</td>");
        boolean premier = true;
        for (double ecart : new double[] {ecartN, ecartV}) {
            boolean nul = Math.abs(ecart) < 0.005;
            h.append("<td style=\"").append(num).append(premier ? SEP : "").append(nul ? "" : "color:" + KO + ";").append("\">")
                .append(nombre(ecart)).append("</td>");
            premier = false;
        }
    }

    /**
     * Détail par opérateur de jeu : une ligne d'en-tête par opérateur (code agence, en gras, avec ses
     * totaux), ses services en retrait en dessous, puis le total général ; même comparaison
     * InTouch / partenaire / écart que le détail par service.
     */
    private void detailOperateurs(StringBuilder h, List<LigneClient> clients) {
        h.append("<p style=\"margin:0 0 8px;color:").append(MUTED)
            .append(";\">Pour chaque opérateur de jeu (code agence) puis pour chacun de ses services : le nombre et le volume")
            .append(" côté InTouch, côté partenaires, puis l'écart (décalages J-1 / J+1 de l'agence pris en compte ;")
            .append(" les saisies manuelles du relevé, sans agence, n'y figurent pas).</p>");
        String th = styleEnTete();
        h.append(ouvertureTableauDetail())
            .append("<thead><tr>")
            .append("<th rowspan=\"2\" style=\"").append(th).append("text-align:left;white-space:normal;\">Opérateur de jeu / Service</th>")
            .append(enTetesComparaison(th))
            .append("</tr></thead><tbody>");
        List<LigneClient> tries = new ArrayList<>(clients);
        tries.sort((a, b) -> {
            int c = valeurOuTiret(a.getClient()).compareToIgnoreCase(valeurOuTiret(b.getClient()));
            return c != 0 ? c : valeurOuTiret(a.getService()).compareToIgnoreCase(valeurOuTiret(b.getService()));
        });
        String base = "padding:6px;border-bottom:1px solid " + LINE + ";vertical-align:middle;";
        String enTeteOperateur = base + "font-weight:600;background:#fafcfb;";
        double[] total = new double[6];
        int operateurs = 0;
        int i = 0;
        while (i < tries.size()) {
            String client = valeurOuTiret(tries.get(i).getClient());
            int debut = i;
            double[] sousTotal = new double[6];
            while (i < tries.size() && valeurOuTiret(tries.get(i).getClient()).equalsIgnoreCase(client)) {
                ajouter(sousTotal, tries.get(i));
                i++;
            }
            operateurs++;
            h.append("<tr><td style=\"").append(enTeteOperateur).append("\">").append(esc(client)).append("</td>");
            cellulesComparaison(h, enTeteOperateur, sousTotal[0], sousTotal[1], sousTotal[2], sousTotal[3], sousTotal[4], sousTotal[5]);
            h.append("</tr>");
            for (int j = debut; j < i; j++) {
                LigneClient l = tries.get(j);
                h.append("<tr><td style=\"").append(base).append("padding-left:22px;color:").append(MUTED).append(";\">")
                    .append(esc(valeurOuTiret(l.getService()))).append("</td>");
                cellulesComparaison(h, base, l.bo(false), l.bo(true), l.partenaire(false), l.partenaire(true), l.ecart(false), l.ecart(true));
                h.append("</tr>");
            }
            for (int k = 0; k < total.length; k++) {
                total[k] += sousTotal[k];
            }
        }
        String styleTotal = base + "font-weight:600;background:" + SOFT + ";";
        h.append("<tr><td style=\"").append(styleTotal).append("\">Total (").append(operateurs).append(" opérateur(s))</td>");
        cellulesComparaison(h, styleTotal, total[0], total[1], total[2], total[3], total[4], total[5]);
        h.append("</tr></tbody></table>");
    }

    private static void ajouter(double[] cumul, LigneClient l) {
        cumul[0] += l.bo(false);
        cumul[1] += l.bo(true);
        cumul[2] += l.partenaire(false);
        cumul[3] += l.partenaire(true);
        cumul[4] += l.ecart(false);
        cumul[5] += l.ecart(true);
    }

    private void ligneFiltre(StringBuilder h, String libelle, List<String> valeurs) {
        if (valeurs == null || valeurs.isEmpty()) {
            return;
        }
        h.append("<tr><td colspan=\"2\" style=\"padding:8px 16px;\"><div style=\"font-size:11px;color:").append(MUTED)
            .append(";text-transform:uppercase;letter-spacing:1px;\">").append(esc(libelle)).append("</div><div style=\"font-weight:600;\">")
            .append(esc(String.join(", ", valeurs))).append("</div></td></tr>");
    }

    private void titre(StringBuilder h, String texte, boolean saut) {
        h.append("<h2").append(saut ? " class=\"saut\"" : "").append(" style=\"font-size:17px;font-weight:600;color:").append(ACCENT)
            .append(";margin:20px 0 8px;padding-bottom:5px;border-bottom:1px solid ").append(LINE).append(";\">")
            .append(esc(texte)).append("</h2>");
    }

    /**
     * Indicateur de la synthèse : libellé et montant chacun sur une seule ligne (jamais de retour à
     * la ligne, ni dans le mail ni dans le PDF), pour que les quatre montants restent alignés.
     */
    private void kpi(StringBuilder h, String libelle, String valeur, String couleur) {
        h.append("<td width=\"25%\" style=\"background:").append(SOFT).append(";padding:10px;vertical-align:top;white-space:nowrap;\">")
            .append("<div style=\"font-size:11px;line-height:15px;height:15px;color:").append(MUTED).append(";white-space:nowrap;\">")
            .append(esc(libelle)).append("</div><div style=\"font-size:17px;line-height:24px;font-weight:600;margin-top:4px;white-space:nowrap;color:")
            .append(couleur).append(";\">").append(esc(valeur)).append("</div></td>");
    }

    private void ligneTableau(StringBuilder h, Ligne l, boolean estTotal) {
        String base = "padding:6px;border-bottom:1px solid " + LINE + ";vertical-align:middle;"
            + (estTotal ? "font-weight:600;background:" + SOFT + ";" : "");
        h.append("<tr>")
            .append("<td style=\"").append(base).append("\">").append(esc(estTotal ? "Total" : valeurOuTiret(l.getService()))).append("</td>");
        cellulesComparaison(h, base, l.getBoNombre(), l.getBoVolume(), l.getPartenaireNombre(), l.getPartenaireVolume(),
            l.getEcartNombre(), l.getEcartVolume());
        h.append("</tr>");
    }

    private static boolean renseigne(String texte) {
        return texte != null && !texte.isBlank();
    }

    private void paragraphe(StringBuilder h, String texte) {
        h.append("<p style=\"margin:0 0 8px;\">").append(multiligne(texte)).append("</p>");
    }

    // ------------------------------------------------------------------ logos

    /** Logos des partenaires, côte à côte (cid: dans le mail, data URL pour l'aperçu / le PDF). */
    private static void logosPartenaires(StringBuilder h, List<PartenaireRapport> partenaires, boolean pourMail) {
        List<String> cellules = new ArrayList<>();
        int n = 0;
        for (PartenaireRapport p : partenaires) {
            if (p.logo() == null || n >= MAX_LOGOS_PARTENAIRES) {
                continue;
            }
            String src = pourMail ? "cid:" + CID_LOGO_PARTENAIRE + n : p.logo().dataUrl();
            cellules.add("<td style=\"vertical-align:bottom;padding-right:10px;\"><img src=\"" + src + "\" height=\"42\" alt=\""
                + esc(p.nom()) + "\" style=\"display:block;height:42px;width:auto;max-width:140px;border:0;\"/></td>");
            n++;
        }
        if (!cellules.isEmpty()) {
            h.append("<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;\"><tr>")
                .append(String.join("", cellules)).append("</tr></table>");
        }
    }

    /** Partenaires (nom, logo) des services du rapport ; vide si non configurés ou en cas d'erreur. */
    List<PartenaireRapport> partenaires(RapportBoPartenaireEnvoiRequest req) {
        if (partenaireRapportService == null || req == null || req.getLignes() == null) {
            return List.of();
        }
        try {
            Long id = TenantContext.get();
            if (id == null || id <= 0) {
                return List.of();
            }
            return partenaireRapportService.partenairesDesServices(req.getLignes().stream().map(Ligne::getService).toList());
        } catch (Exception e) {
            log.debug("Partenaires du rapport indisponibles : {}", e.getMessage());
            return List.of();
        }
    }

    Image logoApplication() {
        Image logo = logoApplication;
        if (logo == null) {
            try (InputStream in = getClass().getResourceAsStream("/rapport/logo-reconciliapp.png")) {
                if (in != null) {
                    logo = new Image(in.readAllBytes(), "image/png");
                    logoApplication = logo;
                }
            } catch (IOException e) {
                log.warn("Logo ReconciliApp illisible : {}", e.getMessage());
            }
        }
        return logo;
    }

    /** Logo de l'entreprise connectée (Configuration › Logo), s'il est dans un format affichable. */
    Image logoEntreprise() {
        try {
            Long id = TenantContext.get();
            if (id == null || id <= 0) {
                return null;
            }
            return brandingRepository.findById(id)
                .map(b -> decoderDataUrl(b.getLogoData()))
                .orElse(null);
        } catch (Exception e) {
            log.debug("Logo d'entreprise indisponible : {}", e.getMessage());
            return null;
        }
    }

    /**
     * « data:image/…;base64,… » → image affichable dans le mail et le PDF. PNG, JPEG et GIF de 2 Mo au plus
     * sont gardés tels quels ; les autres formats que Java sait lire (BMP, TIFF, WBMP…) sont convertis en PNG.
     * Null si absent, non base64, trop gros ou illisible (SVG, WebP, HEIC : à convertir côté navigateur).
     */
    static Image decoderDataUrl(String dataUrl) {
        if (dataUrl == null) {
            return null;
        }
        String v = dataUrl.trim();
        int virgule = v.indexOf(',');
        if (!v.regionMatches(true, 0, "data:", 0, 5) || virgule < 0) {
            return null;
        }
        String entete = v.substring(5, virgule).toLowerCase(Locale.ROOT);
        if (!entete.endsWith(";base64")) {
            return null;
        }
        int pointVirgule = entete.indexOf(';');
        String type = entete.substring(0, pointVirgule).trim();
        // Base64 de 20 Mo ≈ 27 M caractères : refus avant de décoder.
        if (v.length() - virgule > MAX_LOGO_SOURCE_OCTETS / 3 * 4 + 8) {
            return null;
        }
        byte[] octets;
        try {
            octets = Base64.getMimeDecoder().decode(v.substring(virgule + 1));
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (octets.length == 0) {
            return null;
        }
        if (TYPES_IMAGE.contains(type) && octets.length <= MAX_LOGO_OCTETS) {
            return new Image(octets, "image/jpg".equals(type) ? "image/jpeg" : type);
        }
        byte[] png = convertirEnPng(octets);
        return png == null || png.length > MAX_LOGO_OCTETS ? null : new Image(png, "image/png");
    }

    /** Data URL normalisée pour le stockage : convertie en PNG si besoin ; null si l'image est illisible. */
    static String normaliserDataUrl(String dataUrl) {
        Image image = decoderDataUrl(dataUrl);
        return image == null ? null : "data:" + image.type() + ";base64," + Base64.getEncoder().encodeToString(image.donnees());
    }

    /** Relit l'image avec ImageIO (réduite à 800 px au plus) et la réécrit en PNG ; null si illisible. */
    static byte[] convertirEnPng(byte[] octets) {
        try {
            BufferedImage source = ImageIO.read(new ByteArrayInputStream(octets));
            if (source == null || source.getWidth() <= 0 || source.getHeight() <= 0) {
                return null;
            }
            double ratio = Math.min(1d, (double) COTE_MAX_LOGO / Math.max(source.getWidth(), source.getHeight()));
            int l = Math.max(1, (int) Math.round(source.getWidth() * ratio));
            int h = Math.max(1, (int) Math.round(source.getHeight() * ratio));
            BufferedImage cible = new BufferedImage(l, h, BufferedImage.TYPE_INT_ARGB);
            Graphics2D g = cible.createGraphics();
            try {
                g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
                g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
                g.drawImage(source, 0, 0, l, h, null);
            } finally {
                g.dispose();
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            return ImageIO.write(cible, "png", out) ? out.toByteArray() : null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    static String conclusion(List<Ligne> lignes, Ligne total, boolean sansEcart) {
        if (sansEcart) {
            return "sur la période, les nombres et les volumes sont identiques des deux côtés. Aucun écart n'est à traiter à ce stade.";
        }
        long avecEcart = lignes.stream()
            .filter(l -> l.getEcartNombre() != 0 || Math.abs(l.getEcartVolume()) >= 0.005)
            .count();
        return avecEcart + " service(s) sur " + lignes.size() + " présentent un écart, pour un total de "
            + nombre(total.getEcartNombre()) + " transaction(s) et un volume de " + nombre(total.getEcartVolume())
            + ". Ces écarts sont à analyser et à traiter.";
    }

    private String texteBrut(RapportBoPartenaireEnvoiRequest req) {
        Ligne total = req.getTotal() != null ? req.getTotal() : somme(req.getLignes());
        StringBuilder t = new StringBuilder();
        if (req.getMessage() != null && !req.getMessage().isBlank()) {
            t.append(req.getMessage().trim()).append("\n\n");
        }
        t.append("Rapport de réconciliation – ").append(perimetre(req)).append("\n")
            .append("Transactions InTouch : ").append(nombre(total.getBoNombre()))
            .append(" | Partenaires : ").append(nombre(total.getPartenaireNombre()))
            .append(" | Volume InTouch : ").append(nombre(total.getBoVolume()))
            .append(" | Écart global : ").append(tauxEcart(total)).append("\n\n")
            .append("Le rapport complet est dans la version HTML de ce message et dans le PDF joint.");
        return t.toString();
    }

    private byte[] rendrePdf(String html) {
        try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            PdfRendererBuilder builder = new PdfRendererBuilder();
            builder.useFastMode();
            for (String[] police : new String[][] {
                {"C:/Windows/Fonts/segoeui.ttf", "Segoe UI"},
                {"C:/Windows/Fonts/segoeuib.ttf", "Segoe UI"},
                {"C:/Windows/Fonts/arial.ttf", "Arial"},
                {"C:/Windows/Fonts/arialbd.ttf", "Arial"},
            }) {
                File f = new File(police[0]);
                if (f.isFile()) {
                    boolean gras = police[0].endsWith("b.ttf") || police[0].endsWith("bd.ttf");
                    builder.useFont(f, police[1], gras ? 700 : 400,
                        com.openhtmltopdf.outputdevice.helper.BaseRendererBuilder.FontStyle.NORMAL, true);
                }
            }
            builder.withHtmlContent(html, null);
            builder.toStream(out);
            builder.run();
            return out.toByteArray();
        } catch (Exception e) {
            throw new IllegalStateException("Impossible de générer le PDF du rapport : " + e.getMessage(), e);
        }
    }

    // ------------------------------------------------------------------ libellés

    private String nomEntreprise() {
        try {
            Long id = TenantContext.get();
            if (id != null && id > 0) {
                return entrepriseRepository.findById(id)
                    .map(e -> e.getNom())
                    .filter(n -> n != null && !n.isBlank())
                    .orElse("l'entreprise");
            }
        } catch (Exception e) {
            log.debug("Nom d'entreprise indisponible : {}", e.getMessage());
        }
        return "l'entreprise";
    }

    static String perimetre(RapportBoPartenaireEnvoiRequest req) {
        return valeurOuTiret(req.getPays()) + " – " + periode(req) + " – " + libelleEnv(req.getEnvironnement());
    }

    static String periode(RapportBoPartenaireEnvoiRequest req) {
        String d0 = dateFr(req.getDateDebut());
        String d1 = dateFr(req.getDateFin());
        if (d0.isEmpty() && d1.isEmpty()) {
            return "—";
        }
        if (d1.isEmpty() || d0.equals(d1)) {
            return d0.isEmpty() ? d1 : d0;
        }
        return (d0.isEmpty() ? "…" : d0) + " – " + d1;
    }

    static String reference(RapportBoPartenaireEnvoiRequest req) {
        String pays = slug(req.getPays(), "PAYS");
        String d0 = compacte(req.getDateDebut());
        String d1 = compacte(req.getDateFin());
        String env = slug(libelleEnv(req.getEnvironnement()), "ENV");
        return "RBP-" + pays + "-" + d0 + (!d1.isEmpty() && !d1.equals(d0) ? "-" + d1 : "") + "-" + env;
    }

    static String libelleEnv(String env) {
        if (env == null || env.isBlank() || "ALL".equalsIgnoreCase(env.trim())) {
            return "Tous les ENV";
        }
        return env.trim();
    }

    private static String dateFr(String ymd) {
        if (ymd == null || ymd.isBlank()) {
            return "";
        }
        try {
            return LocalDate.parse(ymd.trim().substring(0, Math.min(10, ymd.trim().length()))).format(FR_DATE);
        } catch (DateTimeParseException e) {
            return ymd.trim();
        }
    }

    private static String compacte(String ymd) {
        return ymd == null ? "" : ymd.replaceAll("[^0-9]", "");
    }

    private static String slug(String s, String defaut) {
        String v = s == null ? "" : java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
            .replaceAll("\\p{M}", "").replaceAll("[^A-Za-z0-9]+", "-").replaceAll("(^-|-$)", "").toUpperCase(Locale.ROOT);
        return v.isEmpty() ? defaut : v;
    }

    private static String valeurOuTiret(String s) {
        return s == null || s.isBlank() ? "—" : s.trim();
    }

    static String tauxEcart(Ligne total) {
        double base = Math.abs(total.getBoVolume());
        if (base < 0.005) {
            return Math.abs(total.getEcartVolume()) < 0.005 ? "0,0 %" : "—";
        }
        double taux = Math.abs(total.getEcartVolume()) / base * 100.0;
        if (taux > 0 && taux < 0.005) {
            return "< 0,01 %";
        }
        // Petit \u00e9cart r\u00e9el : assez de d\u00e9cimales pour ne pas afficher \u00ab 0,0 % \u00bb.
        String format = taux > 0 && taux < 0.1 ? "%.2f %%" : "%.1f %%";
        return String.format(Locale.FRANCE, format, taux).replace('\u202f', ' ').replace('\u00a0', ' ');
    }

    /** « 1 234 567 » ou « 1 234,5 » (espace insécable, lisible dans tous les clients mail et dans le PDF). */
    static String nombre(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            return "—";
        }
        boolean entier = Math.abs(v - Math.rint(v)) < 0.005;
        String brut = entier
            ? String.format(Locale.ROOT, "%,d", Math.round(v))
            : String.format(Locale.ROOT, "%,.2f", v);
        // Locale.ROOT : « , » milliers et « . » décimales → format français.
        return brut.replace(",", "\u00a0").replace('.', ',');
    }

    private static Ligne somme(List<Ligne> lignes) {
        Ligne t = new Ligne();
        for (Ligne l : lignes) {
            t.setBoNombre(t.getBoNombre() + l.getBoNombre());
            t.setBoVolume(t.getBoVolume() + l.getBoVolume());
            t.setPartenaireNombre(t.getPartenaireNombre() + l.getPartenaireNombre());
            t.setPartenaireVolume(t.getPartenaireVolume() + l.getPartenaireVolume());
            t.setEcartNombre(t.getEcartNombre() + l.getEcartNombre());
            t.setEcartVolume(t.getEcartVolume() + l.getEcartVolume());
        }
        return t;
    }

    static String esc(String s) {
        if (s == null) {
            return "";
        }
        StringBuilder b = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '&' -> b.append("&amp;");
                case '<' -> b.append("&lt;");
                case '>' -> b.append("&gt;");
                case '"' -> b.append("&quot;");
                case '\'' -> b.append("&#39;");
                default -> {
                    // Caractères de contrôle interdits en XML (le PDF est rendu en XHTML).
                    if (c < 0x20 && c != '\n' && c != '\r' && c != '\t') {
                        continue;
                    }
                    b.append(c);
                }
            }
        }
        return b.toString();
    }

    private static String multiligne(String s) {
        return esc(s.trim()).replace("\r\n", "\n").replace("\n", "<br/>");
    }
}

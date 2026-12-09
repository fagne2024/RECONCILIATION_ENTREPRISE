package com.reconciliation.service;

import com.openhtmltopdf.pdfboxout.PdfRendererBuilder;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.Ligne;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest.LigneClient;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.repository.EntrepriseBrandingRepository;
import com.reconciliation.repository.EntrepriseRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.tenant.TenantContext;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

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
import java.util.Set;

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

    private final EmailService emailService;
    private final PermissionCheckService permissionCheckService;
    private final EntrepriseRepository entrepriseRepository;
    private final EntrepriseBrandingRepository brandingRepository;
    private final UserRepository userRepository;

    /** Logo de l'application (icône « flèches circulaires » de ReconciliApp), lu une fois. */
    private volatile Image logoApplication;

    /** Image intégrée au rapport (data URL pour l'aperçu / le PDF, pièce inline « cid: » pour le mail). */
    record Image(byte[] donnees, String type) {
        String dataUrl() {
            return "data:" + type + ";base64," + Base64.getEncoder().encodeToString(donnees);
        }
    }

    static final String CID_LOGO_APP = "logo-reconciliapp";
    static final String CID_LOGO_ENTREPRISE = "logo-entreprise";
    /** Formats lus par openhtmltopdf et affichés par tous les clients mail (pas de SVG / WebP). */
    private static final Set<String> TYPES_IMAGE = Set.of("image/png", "image/jpeg", "image/jpg", "image/gif");
    private static final int MAX_LOGO_OCTETS = 2 * 1024 * 1024;

    public RapportBoPartenaireMailService(
        EmailService emailService,
        PermissionCheckService permissionCheckService,
        EntrepriseRepository entrepriseRepository,
        EntrepriseBrandingRepository brandingRepository,
        UserRepository userRepository
    ) {
        this.emailService = emailService;
        this.permissionCheckService = permissionCheckService;
        this.entrepriseRepository = entrepriseRepository;
        this.brandingRepository = brandingRepository;
        this.userRepository = userRepository;
    }

    /** Aperçu (page HTML complète, identique au corps du mail sans message d'introduction). */
    public String apercu(RapportBoPartenaireEnvoiRequest req, String username) {
        validerContenu(req);
        return construireHtml(req, username, false);
    }

    /** PDF A4 du rapport. */
    public byte[] pdf(RapportBoPartenaireEnvoiRequest req, String username) {
        validerContenu(req);
        return rendrePdf(construireHtml(req, username, false));
    }

    public String nomFichierPdf(RapportBoPartenaireEnvoiRequest req) {
        return reference(req) + ".pdf";
    }

    /** Envoie le rapport : corps HTML + PDF joint. Retourne le nombre de destinataires (À + Cc). */
    public int envoyer(RapportBoPartenaireEnvoiRequest req, String username) {
        if (!permissionCheckService.hasSubmenuActionPermission(username, MODULE_ACCES, ACTION_ENVOYER)) {
            throw new ControleInterneAccessDeniedException(
                "Vous n'avez pas la permission « " + ACTION_ENVOYER + " » pour le Rapport BO vs Partenaire.");
        }
        String replyTo = userRepository.findByUsername(username)
            .map(u -> u.getEmail())
            .filter(e -> e != null && !e.isBlank())
            .orElse(null);
        return envoyerSansControle(req, username, replyTo);
    }

    /**
     * Envoi sans contrôle de permission : réservé aux envois planifiés (Configuration › Envois de
     * mails automatiques, configurés par un administrateur). {@code emetteur} est le libellé affiché
     * dans « Établi par » ; {@code replyTo} peut être null.
     */
    public int envoyerSansControle(RapportBoPartenaireEnvoiRequest req, String emetteur, String replyTo) {
        validerContenu(req);
        List<String> a = adressesValides(req.getDestinataires(), "destinataire");
        List<String> cc = adressesValides(req.getCopie(), "copie");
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
        String html = construireHtml(req, emetteur, true, logoEntreprise);
        byte[] pdf = rendrePdf(construireHtml(req, emetteur, false, logoEntreprise));
        List<EmailService.ImageIntegree> images = new ArrayList<>();
        Image logoApp = logoApplication();
        if (logoApp != null) {
            images.add(new EmailService.ImageIntegree(CID_LOGO_APP, logoApp.donnees(), logoApp.type()));
        }
        if (logoEntreprise != null) {
            images.add(new EmailService.ImageIntegree(CID_LOGO_ENTREPRISE, logoEntreprise.donnees(), logoEntreprise.type()));
        }
        emailService.sendHtmlEmailWithAttachment(
            a, cc, replyTo, objet, html, texteBrut(req), images, nomFichierPdf(req), pdf, "application/pdf");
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

    // ------------------------------------------------------------------ rendu

    String construireHtml(RapportBoPartenaireEnvoiRequest req, String username, boolean pourMail) {
        return construireHtml(req, username, pourMail, logoEntreprise());
    }

    /**
     * @param pourMail corps du mail (images en « cid: », message d'introduction) ; sinon aperçu / PDF
     *                 (images en data URL).
     */
    String construireHtml(RapportBoPartenaireEnvoiRequest req, String username, boolean pourMail, Image logoEntreprise) {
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

        // En-tête
        h.append("<div style=\"border-top:5px solid ").append(ACCENT_2).append(";padding-top:18px;\">")
            .append("<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;\"><tr>")
            .append("<td style=\"width:32px;height:32px;vertical-align:middle;\">")
            .append(srcLogoApp != null
                ? "<img src=\"" + srcLogoApp + "\" width=\"32\" height=\"32\" alt=\"ReconciliApp\" style=\"display:block;width:32px;height:32px;border:0;\"/>"
                : "")
            .append("</td>")
            .append("<td style=\"padding-left:9px;color:").append(ACCENT).append(";font-weight:bold;font-size:15px;vertical-align:middle;\">ReconciliApp</td>")
            .append("</tr></table>")
            .append("<h1 style=\"font-size:26px;font-weight:600;margin:14px 0 2px;color:").append(INK).append(";\">Rapport de réconciliation</h1>")
            .append("<div style=\"color:").append(MUTED).append(";font-size:14px;margin-bottom:12px;\">Comparatif des transactions : back-office et partenaire</div>")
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
        ligneFiltre(h, "Clients (codes agence)", req.getClientsFiltres());
        ligneFiltre(h, "Services filtrés", req.getServicesFiltres());
        h.append("</table>");

        // 1. Synthèse
        titre(h, "1. Synthèse", false);
        h.append("<p style=\"margin:0 0 8px;\">Ce rapport présente la correspondance entre les transactions enregistrées de notre côté (back-office) et celles relevées par le partenaire, pour la période indiquée. Il compare le <strong>nombre</strong> d'opérations et le <strong>volume</strong> en montant.</p>");
        boolean sansEcart = total.getEcartNombre() == 0 && Math.abs(total.getEcartVolume()) < 0.005;
        h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"6\" style=\"margin:10px 0 12px;\"><tr>");
        kpi(h, "Transactions BO", nombre(total.getBoNombre()), INK);
        kpi(h, "Transactions partenaire", nombre(total.getPartenaireNombre()), INK);
        kpi(h, "Volume BO", nombre(total.getBoVolume()), INK);
        kpi(h, "Écart global", tauxEcart(total), sansEcart ? OK : KO);
        h.append("</tr></table>");
        h.append("<div style=\"background:#fbfaf5;border-left:3px solid ").append(ACCENT_2)
            .append(";padding:9px 13px;margin:10px 0;\"><strong>Conclusion :</strong> ")
            .append(esc(conclusion(lignes, total, sansEcart))).append("</div>");

        // 2. Détail par service
        titre(h, "2. Détail par service", false);
        h.append("<p style=\"margin:0 0 8px;color:").append(MUTED)
            .append(";\">Pour chaque service : le nombre et le volume côté back-office, côté partenaire, puis l'écart constaté (décalages J-1 / J+1 pris en compte).</p>");
        String th = "background:" + SOFT + ";color:" + MUTED + ";font-weight:600;padding:6px;border-bottom:1px solid " + LINE + ";font-size:11px;";
        h.append("<table class=\"detail\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;font-size:12px;\">")
            .append("<thead><tr>")
            .append("<th rowspan=\"2\" style=\"").append(th).append("text-align:left;\">Service</th>")
            .append("<th rowspan=\"2\" style=\"").append(th).append("text-align:left;\">Statut</th>")
            .append("<th colspan=\"2\" style=\"").append(th).append("text-align:right;\">Back-office</th>")
            .append("<th colspan=\"2\" style=\"").append(th).append("text-align:right;\">Partenaire</th>")
            .append("<th colspan=\"2\" style=\"").append(th).append("text-align:right;\">Écart</th>")
            .append("</tr><tr>");
        for (int i = 0; i < 3; i++) {
            h.append("<th style=\"").append(th).append("text-align:right;\">Nombre</th>")
                .append("<th style=\"").append(th).append("text-align:right;\">Volume</th>");
        }
        h.append("</tr></thead><tbody>");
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

        // Bas de page : signatures, avec le logo de l'entreprise connectée au-dessus de « Pour <entreprise> ».
        h.append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"margin-top:18px;border-collapse:collapse;page-break-inside:avoid;\"><tr>");
        for (int i = 0; i < 2; i++) {
            String partie = i == 0 ? "Pour " + entreprise : "Pour le partenaire";
            h.append("<td width=\"50%\" style=\"vertical-align:bottom;padding-right:12px;\">");
            h.append("<div style=\"height:46px;\">");
            if (i == 0 && srcLogoEntreprise != null) {
                h.append("<img src=\"").append(srcLogoEntreprise).append("\" height=\"42\" alt=\"").append(esc(entreprise))
                    .append("\" style=\"display:block;height:42px;width:auto;max-width:200px;border:0;\"/>");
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
     * Une ligne par opérateur (code agence) et service ; l'opérateur est en gras sur sa première ligne,
     * sous-total quand il a plusieurs services, total général en fin de tableau.
     */
    private void detailOperateurs(StringBuilder h, List<LigneClient> clients) {
        h.append("<p style=\"margin:0 0 8px;color:").append(MUTED)
            .append(";\">Pour chaque opérateur de jeu (code agence) : les services utilisés, le nombre de transactions et le volume")
            .append(" côté back-office (lignes du rapport, hors saisies manuelles du relevé).</p>");
        String th = "background:" + SOFT + ";color:" + MUTED + ";font-weight:600;padding:6px;border-bottom:1px solid " + LINE + ";font-size:11px;";
        h.append("<table class=\"detail\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;font-size:12px;\">")
            .append("<thead><tr>")
            .append("<th style=\"").append(th).append("text-align:left;\">Opérateur de jeu</th>")
            .append("<th style=\"").append(th).append("text-align:left;\">Service</th>")
            .append("<th style=\"").append(th).append("text-align:right;\">Nombre</th>")
            .append("<th style=\"").append(th).append("text-align:right;\">Volume</th>")
            .append("</tr></thead><tbody>");
        List<LigneClient> tries = new ArrayList<>(clients);
        tries.sort((a, b) -> {
            int c = valeurOuTiret(a.getClient()).compareToIgnoreCase(valeurOuTiret(b.getClient()));
            return c != 0 ? c : valeurOuTiret(a.getService()).compareToIgnoreCase(valeurOuTiret(b.getService()));
        });
        String base = "padding:6px;border-bottom:1px solid " + LINE + ";vertical-align:middle;";
        String num = base + "text-align:right;white-space:nowrap;";
        String sousTotal = "font-weight:600;color:" + MUTED + ";";
        double totalNombre = 0;
        double totalVolume = 0;
        int i = 0;
        while (i < tries.size()) {
            String client = valeurOuTiret(tries.get(i).getClient());
            int debut = i;
            double nombre = 0;
            double volume = 0;
            while (i < tries.size() && valeurOuTiret(tries.get(i).getClient()).equalsIgnoreCase(client)) {
                LigneClient l = tries.get(i);
                h.append("<tr>")
                    // Code répété sur chaque ligne (lisible même si le groupe est coupé entre deux pages).
                    .append("<td style=\"").append(base).append(i == debut ? "font-weight:600;" : "color:" + MUTED + ";").append("\">")
                    .append(esc(client)).append("</td>")
                    .append("<td style=\"").append(base).append("\">").append(esc(valeurOuTiret(l.getService()))).append("</td>")
                    .append("<td style=\"").append(num).append("\">").append(nombre(l.getNombre())).append("</td>")
                    .append("<td style=\"").append(num).append("\">").append(nombre(l.getVolume())).append("</td>")
                    .append("</tr>");
                nombre += l.getNombre();
                volume += l.getVolume();
                i++;
            }
            if (i - debut > 1) {
                h.append("<tr>")
                    .append("<td style=\"").append(base).append("\"></td>")
                    .append("<td style=\"").append(base).append(sousTotal).append("\">Sous-total ").append(esc(client)).append("</td>")
                    .append("<td style=\"").append(num).append(sousTotal).append("\">").append(nombre(nombre)).append("</td>")
                    .append("<td style=\"").append(num).append(sousTotal).append("\">").append(nombre(volume)).append("</td>")
                    .append("</tr>");
            }
            totalNombre += nombre;
            totalVolume += volume;
        }
        String total = base + "font-weight:600;background:" + SOFT + ";";
        h.append("<tr>")
            .append("<td colspan=\"2\" style=\"").append(total).append("\">Total (")
            .append(tries.stream().map(l -> valeurOuTiret(l.getClient()).toUpperCase(Locale.ROOT)).distinct().count())
            .append(" opérateur(s))</td>")
            .append("<td style=\"").append(total).append("text-align:right;white-space:nowrap;\">").append(nombre(totalNombre)).append("</td>")
            .append("<td style=\"").append(total).append("text-align:right;white-space:nowrap;\">").append(nombre(totalVolume)).append("</td>")
            .append("</tr></tbody></table>");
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

    private void kpi(StringBuilder h, String libelle, String valeur, String couleur) {
        h.append("<td width=\"25%\" style=\"background:").append(SOFT).append(";padding:10px 12px;vertical-align:top;\">")
            .append("<div style=\"font-size:10px;color:").append(MUTED).append(";text-transform:uppercase;letter-spacing:1px;\">")
            .append(esc(libelle)).append("</div><div style=\"font-size:18px;font-weight:600;margin-top:3px;color:")
            .append(couleur).append(";\">").append(esc(valeur)).append("</div></td>");
    }

    private void ligneTableau(StringBuilder h, Ligne l, boolean estTotal) {
        String base = "padding:6px;border-bottom:1px solid " + LINE + ";vertical-align:middle;"
            + (estTotal ? "font-weight:600;background:" + SOFT + ";" : "");
        String num = base + "text-align:right;white-space:nowrap;";
        h.append("<tr>")
            .append("<td style=\"").append(base).append("\">").append(esc(estTotal ? "Total" : valeurOuTiret(l.getService()))).append("</td>")
            .append("<td style=\"").append(base).append("\">");
        if (!estTotal && l.getStatut() != null && !l.getStatut().isBlank()) {
            h.append("<span style=\"display:inline-block;padding:1px 8px;border-radius:99px;font-size:10px;background:#f5f0e1;color:#8a6d1f;\">")
                .append(esc(l.getStatut())).append("</span>");
        }
        h.append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(l.getBoNombre())).append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(l.getBoVolume())).append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(l.getPartenaireNombre())).append("</td>")
            .append("<td style=\"").append(num).append("\">").append(nombre(l.getPartenaireVolume())).append("</td>");
        for (double ecart : new double[] {l.getEcartNombre(), l.getEcartVolume()}) {
            boolean nul = Math.abs(ecart) < 0.005;
            h.append("<td style=\"").append(num).append(nul ? "" : "color:" + KO + ";").append("\">").append(nombre(ecart)).append("</td>");
        }
        h.append("</tr>");
    }

    private static boolean renseigne(String texte) {
        return texte != null && !texte.isBlank();
    }

    private void paragraphe(StringBuilder h, String texte) {
        h.append("<p style=\"margin:0 0 8px;\">").append(multiligne(texte)).append("</p>");
    }

    // ------------------------------------------------------------------ logos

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

    /** « data:image/png;base64,… » → image ; null si absent, non base64, trop gros ou format non pris en charge. */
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
        String type = entete.substring(0, entete.length() - ";base64".length()).trim();
        if (!TYPES_IMAGE.contains(type)) {
            return null;
        }
        try {
            byte[] octets = Base64.getMimeDecoder().decode(v.substring(virgule + 1));
            if (octets.length == 0 || octets.length > MAX_LOGO_OCTETS) {
                return null;
            }
            return new Image(octets, "image/jpg".equals(type) ? "image/jpeg" : type);
        } catch (IllegalArgumentException e) {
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
            .append("Transactions BO : ").append(nombre(total.getBoNombre()))
            .append(" | Partenaire : ").append(nombre(total.getPartenaireNombre()))
            .append(" | Volume BO : ").append(nombre(total.getBoVolume()))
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

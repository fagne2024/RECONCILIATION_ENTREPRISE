package com.reconciliation.service;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class EmailService {

    @Autowired
    private JavaMailSender mailSender;

    @Value("${spring.mail.username:}")
    private String fromEmail;

    @Value("${spring.mail.host:}")
    private String mailHost;

    @Value("${app.url:http://localhost:4200}")
    private String appUrl;

    /**
     * Notifications de l'application sur les mails envoyés (cloche) : null dans les tests unitaires.
     * Les mails de compte (mot de passe, activation) ne sont pas suivis.
     */
    @Autowired(required = false)
    @Lazy
    private NotificationService notifications;

    /**
     * Exécute l'envoi et produit la notification de la catégorie (réussi / échec). L'exception
     * d'envoi est relancée telle quelle : l'appelant garde son traitement d'erreur.
     */
    private void suivre(String categorie, String subject, List<String> to, List<String> cc, Runnable envoi) {
        try {
            envoi.run();
        } catch (RuntimeException e) {
            if (notifications != null) {
                notifications.notifier(categorie, NotificationService.Evenement.ECHEC,
                    "Échec d'envoi : " + (subject == null ? "" : subject),
                    (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage())
                        + " — Destinataires : " + destinatairesTexte(to, cc),
                    null, null);
            }
            throw e;
        }
        if (notifications != null) {
            notifications.notifier(categorie, NotificationService.Evenement.SUCCES,
                "Mail envoyé : " + (subject == null ? "" : subject),
                "Destinataires : " + destinatairesTexte(to, cc), null, null);
        }
    }

    private static String destinatairesTexte(List<String> to, List<String> cc) {
        String a = to == null ? "" : String.join(", ", to);
        return cc == null || cc.isEmpty() ? a : a + " | Cc : " + String.join(", ", cc);
    }

    public String getLoginUrl() {
        String base = appUrl != null ? appUrl.trim() : "http://localhost:4200";
        if (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/login?returnUrl=%2Freconciliation-launcher";
    }

    public String getResetUrl(String token) {
        String base = appUrl != null ? appUrl.trim() : "http://localhost:4200";
        if (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/reset-password?token=" + token;
    }

    /**
     * URL de la page d'activation d'un compte entreprise (jeton à usage unique).
     */
    public String getActivationUrl(String token) {
        String base = appUrl != null ? appUrl.trim() : "http://localhost:4200";
        if (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/activate?token=" + token;
    }

    /** URL d'une page de l'application (ex. « /banque »). */
    public String getPageUrl(String path) {
        String base = appUrl != null ? appUrl.trim() : "http://localhost:4200";
        if (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + (path == null ? "" : path);
    }

    /**
     * Notification automatique (ex. chargement SharePoint terminé). Lève une exception si l'e-mail
     * n'a pas pu partir (SMTP absent ou en erreur).
     */
    public void sendNotificationEmail(List<String> to, String subject, String body) {
        suivre(NotificationService.CAT_SHAREPOINT, subject, to, List.of(), () -> envoyerNotification(to, subject, body));
    }

    private void envoyerNotification(List<String> to, String subject, String body) {
        if (fromEmail == null || fromEmail.trim().isEmpty()) {
            printToConsole(String.join(", ", to), subject, body);
            throw new IllegalStateException("SMTP non configuré (spring.mail.username vide) : copie imprimée dans la console du backend.");
        }
        SimpleMailMessage message = new SimpleMailMessage();
        message.setFrom(fromEmail);
        message.setTo(to.toArray(String[]::new));
        message.setSubject(subject);
        message.setText(body);
        mailSender.send(message);
    }

    /**
     * Envoie un e-mail de contrôle interne BO vs Partenaire (commentaire + accès application).
     */
    public void sendControleInterneCommentEmail(
        String to,
        String subject,
        String body
    ) {
        suivre(NotificationService.CAT_CONTROLE_INTERNE, subject, List.of(to), List.of(),
            () -> envoyerControleInterne(to, subject, body));
    }

    private void envoyerControleInterne(String to, String subject, String body) {
        try {
            sendOrPrintConsole(to, subject, body, "contrôle interne");
            System.out.println("✅ E-mail contrôle interne envoyé à : " + to);
        } catch (Exception e) {
            System.err.println("❌ Erreur envoi e-mail contrôle interne à " + to + " : " + e.getMessage());
            throw new RuntimeException("Erreur lors de l'envoi de l'e-mail : " + e.getMessage(), e);
        }
    }

    /**
     * Relance quotidienne d'une réconciliation bloquée (commentaire de la page « État des réconciliations »).
     * Lève une exception si l'e-mail n'a pas pu partir (SMTP absent ou en erreur).
     */
    public void sendRecoBlockingReminderEmail(List<String> to, List<String> cc, String subject, String body) {
        suivre(NotificationService.CAT_RELANCE_RECO_BLOQUEE, subject, to, cc,
            () -> envoyerRelanceReco(to, cc, subject, body));
    }

    private void envoyerRelanceReco(List<String> to, List<String> cc, String subject, String body) {
        if (fromEmail == null || fromEmail.trim().isEmpty()) {
            String recipients = String.join(", ", to) + (cc.isEmpty() ? "" : " | Cc : " + String.join(", ", cc));
            printToConsole(recipients, subject, body);
            throw new IllegalStateException(
                "SMTP non configure (spring.mail.username vide) : email de relance réconciliation"
                    + " non envoye — copie imprimee dans la console du backend.");
        }
        SimpleMailMessage message = new SimpleMailMessage();
        message.setFrom(fromEmail);
        message.setTo(to.toArray(String[]::new));
        if (!cc.isEmpty()) {
            message.setCc(cc.toArray(String[]::new));
        }
        message.setSubject(subject);
        message.setText(body);
        mailSender.send(message);
    }

    /** Image affichée dans le corps HTML via {@code <img src="cid:contentId">} (logos). */
    public record ImageIntegree(String contentId, byte[] data, String contentType) {}

    /** Pièce jointe d'un e-mail (ex. rapport PDF, rapport Excel). */
    public record PieceJointe(String nom, byte[] data, String contentType) {}

    /**
     * E-mail HTML (avec version texte), images intégrées et une pièce jointe, à plusieurs
     * destinataires avec copie (ex. rapport BO vs Partenaire + PDF). Lève une exception si
     * l'e-mail n'a pas pu partir.
     */
    public void sendHtmlEmailWithAttachment(
        List<String> to,
        List<String> cc,
        String replyTo,
        String subject,
        String html,
        String plainText,
        List<ImageIntegree> inlineImages,
        String attachmentName,
        byte[] attachment,
        String attachmentContentType
    ) {
        sendHtmlEmailWithAttachments(to, cc, replyTo, subject, html, plainText, inlineImages,
            List.of(new PieceJointe(attachmentName, attachment, attachmentContentType)));
    }

    /**
     * Comme {@link #sendHtmlEmailWithAttachment}, avec plusieurs pièces jointes (ex. rapport BO vs
     * Partenaire : PDF + Excel). Les pièces vides sont ignorées.
     */
    public void sendHtmlEmailWithAttachments(
        List<String> to,
        List<String> cc,
        String replyTo,
        String subject,
        String html,
        String plainText,
        List<ImageIntegree> inlineImages,
        List<PieceJointe> piecesJointes
    ) {
        if (fromEmail == null || fromEmail.trim().isEmpty()) {
            String recipients = String.join(", ", to) + (cc.isEmpty() ? "" : " | Cc : " + String.join(", ", cc));
            printToConsole(recipients, subject, plainText);
            throw new IllegalStateException(
                "SMTP non configuré (spring.mail.username vide) : e-mail non envoyé — copie imprimée dans la console du backend.");
        }
        try {
            jakarta.mail.internet.MimeMessage message = mailSender.createMimeMessage();
            org.springframework.mail.javamail.MimeMessageHelper helper =
                new org.springframework.mail.javamail.MimeMessageHelper(message, true, "UTF-8");
            helper.setFrom(fromEmail);
            helper.setTo(to.toArray(String[]::new));
            if (!cc.isEmpty()) {
                helper.setCc(cc.toArray(String[]::new));
            }
            if (replyTo != null && !replyTo.isBlank()) {
                helper.setReplyTo(replyTo);
            }
            helper.setSubject(subject);
            helper.setText(plainText, html);
            if (inlineImages != null) {
                for (ImageIntegree image : inlineImages) {
                    helper.addInline(
                        image.contentId(),
                        new org.springframework.core.io.ByteArrayResource(image.data()),
                        image.contentType());
                }
            }
            if (piecesJointes != null) {
                for (PieceJointe pj : piecesJointes) {
                    if (pj != null && pj.data() != null && pj.data().length > 0) {
                        helper.addAttachment(
                            pj.nom(),
                            new org.springframework.core.io.ByteArrayResource(pj.data()),
                            pj.contentType());
                    }
                }
            }
            mailSender.send(message);
        } catch (jakarta.mail.MessagingException e) {
            throw new IllegalStateException("Erreur lors de la préparation de l'e-mail : " + e.getMessage(), e);
        }
    }

    /**
     * Alerte « volume par client » (nombre de transactions anormal sur un numéro).
     * Lève une exception si l'e-mail n'a pas pu partir (SMTP absent ou en erreur).
     */
    public void sendClientVolumeAlertEmail(List<String> to, List<String> cc, String subject, String body) {
        suivre(NotificationService.CAT_ALERTE_VOLUME_CLIENT, subject, to, cc,
            () -> envoyerTexteAvecCopie(to, cc, subject, body));
    }

    /** Mail de ticket (écrans de rapport et de banque) : même format que l'alerte volume par client. */
    public void sendTicketEmail(List<String> to, List<String> cc, String subject, String body) {
        suivre(NotificationService.CAT_TICKET, subject, to, cc, () -> envoyerTexteAvecCopie(to, cc, subject, body));
    }

    private void envoyerTexteAvecCopie(List<String> to, List<String> cc, String subject, String body) {
        if (fromEmail == null || fromEmail.trim().isEmpty()) {
            String recipients = String.join(", ", to) + (cc.isEmpty() ? "" : " | Cc : " + String.join(", ", cc));
            printToConsole(recipients, subject, body);
            throw new IllegalStateException(
                "SMTP non configure (spring.mail.username vide) : alerte volume par client"
                    + " non envoyee — copie imprimee dans la console du backend.");
        }
        SimpleMailMessage message = new SimpleMailMessage();
        message.setFrom(fromEmail);
        message.setTo(to.toArray(String[]::new));
        if (!cc.isEmpty()) {
            message.setCc(cc.toArray(String[]::new));
        }
        message.setSubject(subject);
        message.setText(body);
        mailSender.send(message);
    }

    /**
     * Envoie un email avec le mot de passe généré lors de la création d'un utilisateur
     */
    public void sendPasswordEmail(String to, String username, String password) {
        String subject = "Bienvenue - Votre compte a été créé";
        String body = String.format(
            "Bonjour %s,\n\n" +
            "Votre compte a été créé avec succès.\n\n" +
            "Voici vos identifiants de connexion :\n" +
            "Nom d'utilisateur : %s\n" +
            "Mot de passe : %s\n\n" +
            "Vous pouvez vous connecter à l'application en suivant ce lien :\n" +
            "%s\n\n" +
            "Nous vous recommandons de changer votre mot de passe après votre première connexion.\n\n" +
            "Cordialement,\n" +
            "L'équipe de réconciliation",
            username, username, password, getLoginUrl()
        );
        try {
            sendOrPrintConsole(to, subject, body, "création de compte");
        } catch (Exception e) {
            System.err.println("❌ Erreur lors de l'envoi de l'email à " + to + " : " + e.getMessage());
            throw new RuntimeException("Erreur lors de l'envoi de l'email : " + e.getMessage(), e);
        }
    }

    /**
     * Envoie un email avec le nouveau mot de passe lors d'une réinitialisation administrée
     */
    public void sendPasswordResetEmail(String to, String username, String newPassword) {
        String subject = "Réinitialisation de votre mot de passe";
        String body = String.format(
            "Bonjour %s,\n\n" +
            "Votre mot de passe a été réinitialisé par un administrateur.\n\n" +
            "Voici vos nouveaux identifiants de connexion :\n" +
            "Nom d'utilisateur : %s\n" +
            "Nouveau mot de passe : %s\n\n" +
            "Vous pouvez vous connecter à l'application en suivant ce lien :\n" +
            "%s\n\n" +
            "Nous vous recommandons de changer votre mot de passe après votre prochaine connexion.\n\n" +
            "Cordialement,\n" +
            "L'équipe de réconciliation",
            username, username, newPassword, getLoginUrl()
        );
        try {
            sendOrPrintConsole(to, subject, body, "réinitialisation de mot de passe (admin)");
        } catch (Exception e) {
            System.err.println("❌ Erreur lors de l'envoi de l'email de réinitialisation à " + to + " : " + e.getMessage());
            throw new RuntimeException("Erreur lors de l'envoi de l'email de réinitialisation : " + e.getMessage(), e);
        }
    }

    /**
     * Envoie le lien d'activation d'un compte entreprise (jeton à usage unique,
     * valable 72 h). Aucun mot de passe n'est transmis : le destinataire choisit
     * lui-même le sien via ce lien.
     */
    public void sendActivationEmail(String to, String username, String activationUrl, String entrepriseNom) {
        String subject = "Activation de votre compte - " + (entrepriseNom != null ? entrepriseNom : "ReconciliApp");
        String body = String.format(
            "Bonjour %s,\n\n" +
            "Un compte administrateur a été créé pour vous%s.\n\n" +
            "Cliquez sur le lien ci-dessous pour choisir votre mot de passe et activer votre compte " +
            "(lien valable 72 heures, à usage unique) :\n" +
            "%s\n\n" +
            "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.\n\n" +
            "Cordialement,\n" +
            "L'équipe de réconciliation",
            username,
            (entrepriseNom != null && !entrepriseNom.isBlank() ? " au sein de « " + entrepriseNom + " »" : ""),
            activationUrl
        );
        try {
            sendOrPrintConsole(to, subject, body, "activation de compte");
        } catch (Exception e) {
            System.err.println("❌ Erreur lors de l'envoi de l'email d'activation à " + to + " : " + e.getMessage());
            throw new RuntimeException("Erreur lors de l'envoi de l'email d'activation : " + e.getMessage(), e);
        }
    }

    /**
     * Envoie un email avec un lien de réinitialisation (jeton à usage unique)
     */
    public void sendPasswordResetLinkEmail(String to, String username, String resetUrl) {
        String subject = "Réinitialisation de votre mot de passe";
        String body = String.format(
            "Bonjour %s,\n\n" +
            "Une demande de réinitialisation de mot de passe a été faite pour votre compte (%s).\n\n" +
            "Cliquez sur le lien ci-dessous pour choisir un nouveau mot de passe (valable 15 minutes) :\n" +
            "%s\n\n" +
            "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe actuel reste valable.\n\n" +
            "Cordialement,\n" +
            "L'équipe de réconciliation",
            username, username, resetUrl
        );
        try {
            sendOrPrintConsole(to, subject, body, "réinitialisation de mot de passe (lien)");
        } catch (Exception e) {
            System.err.println("❌ Erreur lors de l'envoi de l'email de réinitialisation à " + to + " : " + e.getMessage());
            throw new RuntimeException("Erreur lors de l'envoi de l'email de réinitialisation : " + e.getMessage(), e);
        }
    }

    // ------------------------------------------------------------------
    // Envoi
    // ------------------------------------------------------------------

    /**
     * Envoie l'email par SMTP. Si SMTP n'est pas configure (spring.mail.username
     * vide, cas du local sans MAIL_USERNAME/MAIL_PASSWORD), le contenu complet
     * de l'email est imprime dans la console du backend puis une exception est
     * levee : l'appelant sait que l'email n'a PAS ete envoye, mais le contenu
     * (dont les mots de passe temporaires) reste accessible dans le terminal.
     */
    private void sendOrPrintConsole(String to, String subject, String body, String contexte) {
        if (fromEmail == null || fromEmail.trim().isEmpty()) {
            printToConsole(to, subject, body);
            throw new IllegalStateException(
                "SMTP non configure (spring.mail.username vide) : email de " + contexte
                    + " non envoye — copie imprimee dans la console du backend.");
        }
        SimpleMailMessage message = new SimpleMailMessage();
        message.setFrom(fromEmail);
        message.setTo(to);
        message.setSubject(subject);
        message.setText(body);
        mailSender.send(message);
    }

    /**
     * Copie console d'un email non envoye (dev/local sans SMTP).
     */
    private void printToConsole(String to, String subject, String body) {
        System.out.println();
        System.out.println("================================================================");
        System.out.println(" ⚠️  EMAIL NON ENVOYE (SMTP non configure) — copie console");
        System.out.println(" A          : " + to);
        System.out.println(" Objet      : " + subject);
        System.out.println("------------------------------------------------");
        System.out.println(body);
        System.out.println("================================================================");
        System.out.flush();
    }
}

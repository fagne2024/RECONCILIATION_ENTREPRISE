package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.ProfilPaysEntity;
import com.reconciliation.entity.SharepointOpGu1ConfigEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.ProfilRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.EmailService;
import com.reconciliation.tenant.TenantContext;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.text.Normalizer;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Mail envoyé après un chargement d'un onglet SharePoint (OP GU1 et copies) : un mail par pays ayant
 * reçu de nouvelles lignes, aux utilisateurs actifs (avec e-mail) dont le profil fait partie des profils
 * destinataires de l'onglet et dont la vue pays couvre ce pays : pays attribués à l'utilisateur s'il en a
 * (cloisonnement), sinon pays du profil (GNL = tous les pays).
 *
 * <p>Sans profil choisi, les profils dont le nom contient « réconciliation » et « banque » sont utilisés.</p>
 */
@Service
@Slf4j
public class OpGu1MailNotifier {

    private static final DateTimeFormatter DMY = DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final DateTimeFormatter DMY_HM = DateTimeFormatter.ofPattern("dd/MM/yyyy à HH:mm");
    /** Code pays donnant accès à tous les pays. */
    static final String TOUS_PAYS = "GNL";

    private final ProfilRepository profilRepository;
    private final ProfilPaysRepository profilPaysRepository;
    private final UserRepository userRepository;
    private final com.reconciliation.repository.UserPaysRepository userPaysRepository;
    private final EmailService emailService;

    public OpGu1MailNotifier(ProfilRepository profilRepository, ProfilPaysRepository profilPaysRepository,
                             UserRepository userRepository,
                             com.reconciliation.repository.UserPaysRepository userPaysRepository,
                             EmailService emailService) {
        this.profilRepository = profilRepository;
        this.profilPaysRepository = profilPaysRepository;
        this.userRepository = userRepository;
        this.userPaysRepository = userPaysRepository;
        this.emailService = emailService;
    }

    /** Profil proposé à l'écran : pays couverts, nombre d'utilisateurs joignables, choisi par défaut. */
    public record ProfilOption(Long id, String nom, List<String> pays, int destinataires, boolean parDefaut) {}

    public List<ProfilOption> profils() {
        List<ProfilOption> out = new ArrayList<>();
        for (ProfilEntity p : profilRepository.findAll()) {
            out.add(new ProfilOption(p.getId(), p.getNom(), paysOf(p.getId()), emails(p.getId()).size(),
                    isDefaultProfil(p.getNom())));
        }
        out.sort(Comparator.comparing((ProfilOption o) -> !o.parDefaut())
                .thenComparing(ProfilOption::nom, Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER)));
        return out;
    }

    /** Profil « réconciliation banque » (nom sans accents ni casse). */
    static boolean isDefaultProfil(String nom) {
        String n = norm(nom);
        return n.contains("reconcil") && (n.contains("banque") || n.contains("bank"));
    }

    /** Identifiants des profils destinataires enregistrés ({@code "3,7"}) ; vide = profils par défaut. */
    public static List<Long> parseIds(String raw) {
        List<Long> ids = new ArrayList<>();
        if (raw == null) return ids;
        for (String part : raw.split("[,;\\s]+")) {
            if (part.isBlank()) continue;
            try {
                ids.add(Long.parseLong(part.trim()));
            } catch (NumberFormatException ignored) { }
        }
        return ids;
    }

    public static String formatIds(Collection<Long> ids) {
        if (ids == null || ids.isEmpty()) return null;
        return String.join(",", new LinkedHashSet<>(ids).stream().filter(Objects::nonNull).map(String::valueOf).toList());
    }

    /**
     * Envoie les mails d'une exécution (hors test) et retourne une ligne de bilan par pays notifié.
     * Une erreur d'envoi est reportée dans le bilan sans interrompre le chargement.
     */
    public List<String> notify(SharepointOpGu1ConfigEntity c, String modele, boolean banque,
                               List<SharepointOpGu1Service.CountryReport> countries) {
        List<String> bilan = new ArrayList<>();
        if (!Boolean.TRUE.equals(c.getMailActif())) return bilan;
        Map<String, List<SharepointOpGu1Service.CountryReport>> parPays = new LinkedHashMap<>();
        for (SharepointOpGu1Service.CountryReport r : countries) {
            if (!"OK".equals(r.status()) || written(r) <= 0) continue;
            parPays.computeIfAbsent(r.pays(), k -> new ArrayList<>()).add(r);
        }
        if (parPays.isEmpty()) return bilan;

        List<ProfilEntity> profils = destinataires(c);
        for (Map.Entry<String, List<SharepointOpGu1Service.CountryReport>> e : parPays.entrySet()) {
            String pays = e.getKey();
            Set<String> to = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
            for (ProfilEntity p : profils) {
                boolean profilCouvre = covers(paysOf(p.getId()), pays);
                for (UserEntity u : users(p.getId())) {
                    // Vue pays de l'utilisateur : ses pays s'il en a (cloisonnement), sinon ceux du profil
                    List<String> propres = userPays(u.getId());
                    if (propres.isEmpty() ? profilCouvre : covers(propres, pays)) to.add(u.getEmail().trim());
                }
            }
            if (to.isEmpty()) {
                bilan.add("Mail " + pays + " : aucun destinataire (profil réconciliation banque sans utilisateur pour ce pays).");
                continue;
            }
            try {
                emailService.sendNotificationEmail(new ArrayList<>(to), subject(c, pays, e.getValue()),
                        body(c, modele, banque, pays, e.getValue(), LocalDateTime.now(), emailService.getPageUrl(banque ? "/banque" : "/reconciliation-launcher")));
                bilan.add("Mail " + pays + " envoyé à " + to.size() + " destinataire(s).");
            } catch (RuntimeException ex) {
                log.warn("Chargement SharePoint « {} » : mail {} non envoyé : {}", c.getLibelle(), pays, ex.getMessage());
                bilan.add("Mail " + pays + " non envoyé : " + ex.getMessage());
            }
        }
        return bilan;
    }

    /**
     * Modèles transaction (onglet BO) : un mail par pays dont la réconciliation est prête (BO et fichiers
     * partenaires présents sur le drive), avec un lien qui ouvre le Lanceur sur ces fichiers.
     */
    public List<String> notifyPret(SharepointOpGu1ConfigEntity c, List<SharepointOpGu1Service.CountryReport> countries) {
        List<String> bilan = new ArrayList<>();
        if (!Boolean.TRUE.equals(c.getMailActif())) return bilan;
        Map<String, List<SharepointOpGu1Service.CountryReport>> parPays = new LinkedHashMap<>();
        for (SharepointOpGu1Service.CountryReport r : countries) {
            if (!"OK".equals(r.status()) || r.fichiers().isEmpty()) continue;
            parPays.computeIfAbsent(r.pays(), k -> new ArrayList<>()).add(r);
        }
        if (parPays.isEmpty()) return bilan;
        List<ProfilEntity> profils = destinataires(c);
        for (Map.Entry<String, List<SharepointOpGu1Service.CountryReport>> e : parPays.entrySet()) {
            String pays = e.getKey();
            Set<String> to = recipients(profils, pays);
            if (to.isEmpty()) {
                bilan.add("Mail " + pays + " : aucun destinataire (profils réconciliation sans utilisateur pour ce pays).");
                continue;
            }
            List<String> jours = e.getValue().stream().map(SharepointOpGu1Service.CountryReport::jour).distinct().sorted().toList();
            StringBuilder body = new StringBuilder("Bonjour,\n\n");
            body.append("Les fichiers ").append(c.getLibelle()).append(" et partenaires du pays ").append(pays)
                    .append(" sont présents sur le drive : la réconciliation est prête.\n\n");
            for (SharepointOpGu1Service.CountryReport r : e.getValue()) {
                String jour = LocalDate.parse(r.jour()).format(DMY);
                body.append("- ").append(jour).append(" : ")
                        .append(String.join(", ", r.fichiers().stream().map(SharepointOpGu1Service.FileReport::fichier).toList()))
                        .append(r.message() != null ? " — " + r.message() : "").append('\n')
                        .append("  Réconcilier : ")
                        .append(emailService.getPageUrl("/reconciliation-launcher?drive=" + r.jour() + "&pays=" + pays
                                + "&bo=" + c.getId()))
                        .append('\n');
            }
            body.append("\nLe lien ouvre le Lanceur avec ces fichiers : un clic sur « Réconcilier » lance la réconciliation.")
                    .append("\n\nMessage automatique envoyé par ReconciliApp, merci de ne pas y répondre.\n");
            String subject = "[ReconciliApp] " + c.getLibelle() + " – " + pays + " : réconciliation prête ("
                    + String.join(", ", jours.stream().map(j -> LocalDate.parse(j).format(DMY)).toList()) + ")";
            try {
                emailService.sendNotificationEmail(new ArrayList<>(to), subject, body.toString());
                bilan.add("Mail " + pays + " envoyé à " + to.size() + " destinataire(s).");
            } catch (RuntimeException ex) {
                log.warn("Réconciliation prête « {} » : mail {} non envoyé : {}", c.getLibelle(), pays, ex.getMessage());
                bilan.add("Mail " + pays + " non envoyé : " + ex.getMessage());
            }
        }
        return bilan;
    }

    /** Adresses des utilisateurs des profils qui voient le pays (pays propres de l'utilisateur, sinon ceux du profil). */
    private Set<String> recipients(List<ProfilEntity> profils, String pays) {
        Set<String> to = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        for (ProfilEntity p : profils) {
            boolean profilCouvre = covers(paysOf(p.getId()), pays);
            for (UserEntity u : users(p.getId())) {
                List<String> propres = userPays(u.getId());
                if (propres.isEmpty() ? profilCouvre : covers(propres, pays)) to.add(u.getEmail().trim());
            }
        }
        return to;
    }

    /**
     * Profils destinataires de l'onglet : choisis, sinon « réconciliation banque » (groupe banque) ou
     * tout profil « réconciliation » (groupe transaction).
     */
    private List<ProfilEntity> destinataires(SharepointOpGu1ConfigEntity c) {
        List<Long> ids = parseIds(c.getMailProfils());
        List<ProfilEntity> all = profilRepository.findAll();
        if (ids.isEmpty() && SharepointOpGu1Service.isTransaction(c)) {
            return all.stream().filter(p -> norm(p.getNom()).contains("reconcil")).toList();
        }
        if (ids.isEmpty()) return all.stream().filter(p -> isDefaultProfil(p.getNom())).toList();
        return all.stream().filter(p -> ids.contains(p.getId())).toList();
    }

    /** Le profil couvre le pays : pays explicitement attribué, ou GNL (tous les pays). */
    static boolean covers(List<String> paysDuProfil, String pays) {
        if (pays == null) return false;
        for (String p : paysDuProfil) {
            if (p.equalsIgnoreCase(pays) || TOUS_PAYS.equalsIgnoreCase(p)) return true;
        }
        return false;
    }

    private List<String> paysOf(Long profilId) {
        List<String> out = new ArrayList<>();
        for (ProfilPaysEntity pp : profilPaysRepository.findByProfilId(profilId)) {
            if (pp.getPays() != null && pp.getPays().getCode() != null) out.add(pp.getPays().getCode().trim().toUpperCase(Locale.ROOT));
        }
        Collections.sort(out);
        return out;
    }

    /** E-mails des utilisateurs actifs du profil, de l'entreprise courante. */
    private List<String> emails(Long profilId) {
        return users(profilId).stream().map(u -> u.getEmail().trim()).toList();
    }

    /** Utilisateurs actifs avec e-mail du profil, de l'entreprise courante. */
    private List<UserEntity> users(Long profilId) {
        Long tenant = TenantContext.get();
        List<UserEntity> out = new ArrayList<>();
        for (UserEntity u : userRepository.findByProfilId(profilId)) {
            if (!Boolean.TRUE.equals(u.getEnabled())) continue;
            if (tenant != null && u.getEntrepriseId() != null && !tenant.equals(u.getEntrepriseId())) continue;
            String mail = u.getEmail() == null ? "" : u.getEmail().trim();
            if (mail.contains("@")) out.add(u);
        }
        return out;
    }

    private List<String> userPays(Long userId) {
        if (userId == null) return List.of();
        List<String> out = new ArrayList<>();
        for (com.reconciliation.entity.UserPaysEntity up : userPaysRepository.findByUserId(userId)) {
            if (up.getPays() != null && up.getPays().getCode() != null) out.add(up.getPays().getCode().trim().toUpperCase(Locale.ROOT));
        }
        return out;
    }

    private static int written(SharepointOpGu1Service.CountryReport r) {
        return r.fichiers().stream().mapToInt(SharepointOpGu1Service.FileReport::chargees).sum();
    }

    static String subject(SharepointOpGu1ConfigEntity c, String pays,
                          List<SharepointOpGu1Service.CountryReport> rows) {
        String jours = String.join(", ", rows.stream().map(r -> LocalDate.parse(r.jour()).format(DMY)).distinct().toList());
        return "[ReconciliApp] " + c.getLibelle() + " – " + pays + " : opérations chargées (" + jours + ")";
    }

    static String body(SharepointOpGu1ConfigEntity c, String modele, boolean banque, String pays,
                       List<SharepointOpGu1Service.CountryReport> rows, LocalDateTime at, String url) {
        StringBuilder sb = new StringBuilder("Bonjour,\n\n");
        sb.append("Le chargement « ").append(c.getLibelle()).append(" » du ").append(at.format(DMY_HM))
                .append(" a traité les fichiers du pays ").append(pays)
                .append(banque ? " : les opérations ont été chargées dans les opérations bancaires."
                        : " : les fichiers traités ont été déposés dans le dossier surveillé, prêts pour la réconciliation.")
                .append("\n\n");
        int total = 0;
        for (SharepointOpGu1Service.CountryReport r : rows) {
            for (SharepointOpGu1Service.FileReport f : r.fichiers()) {
                if (f.erreur() != null) continue;
                total += f.chargees();
                sb.append("- ").append(LocalDate.parse(r.jour()).format(DMY)).append(" : ").append(f.fichier())
                        .append(" — ").append(f.chargees()).append(banque ? " opération(s) chargée(s)" : " ligne(s) écrite(s)");
                if (banque && f.doublons() > 0) sb.append(", ").append(f.doublons()).append(" doublon(s) écarté(s)");
                if (banque && f.rejetees() > 0) sb.append(", ").append(f.rejetees()).append(" rejetée(s)");
                sb.append('\n');
            }
        }
        sb.append("\nTotal : ").append(total).append(banque ? " opération(s) chargée(s)." : " ligne(s) écrite(s).");
        if (modele != null) sb.append("\nModèle appliqué : ").append(modele).append('.');
        sb.append("\n\nAccès : ").append(url)
                .append("\n\nMessage automatique envoyé par ReconciliApp, merci de ne pas y répondre.\n");
        return sb.toString();
    }

    private static String norm(String s) {
        if (s == null) return "";
        return Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT);
    }
}

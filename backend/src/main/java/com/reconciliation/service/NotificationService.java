package com.reconciliation.service;

import com.reconciliation.entity.NotificationConfigEntity;
import com.reconciliation.entity.NotificationEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.NotificationConfigRepository;
import com.reconciliation.repository.NotificationRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.tenant.TenantContext;
import com.reconciliation.util.AdminRoleUtil;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.Objects;
import java.util.Set;

/**
 * Notifications de l'application (cloche) sur les envois de mails.
 *
 * <p>Chaque envoi suivi (rapport BO vs Partenaire, contrôle interne, relances, alertes, tickets,
 * SharePoint) appelle {@link #notifier} avec sa catégorie et l'événement (réussi, échec, rapport
 * non envoyé). Le réglage de la catégorie (Configuration › Envois de mails › Notifications) décide
 * si une notification est créée et pour qui : administrateurs de l'entreprise, utilisateur à
 * l'origine de l'envoi, autres utilisateurs choisis. Les mails de compte (mot de passe,
 * activation) ne sont pas suivis.</p>
 *
 * <p>Une notification ne doit jamais faire échouer l'envoi qui la produit : toute erreur est
 * journalisée et ignorée, et l'écriture se fait dans sa propre transaction (une notification
 * d'échec survit à l'annulation de la transaction appelante).</p>
 */
@Service
public class NotificationService {

    private static final Logger log = LoggerFactory.getLogger(NotificationService.class);

    public static final String CAT_RAPPORT_BO_PARTENAIRE = "RAPPORT_BO_PARTENAIRE";
    public static final String CAT_CONTROLE_INTERNE = "CONTROLE_INTERNE";
    public static final String CAT_RELANCE_RECO_BLOQUEE = "RELANCE_RECO_BLOQUEE";
    public static final String CAT_ALERTE_VOLUME_CLIENT = "ALERTE_VOLUME_CLIENT";
    public static final String CAT_TICKET = "TICKET";
    public static final String CAT_SHAREPOINT = "SHAREPOINT";

    /** Bornes de l'intervalle de relance d'un rapport en attente. */
    public static final int RELANCE_MIN_MINUTES = 5;
    public static final int RELANCE_MAX_MINUTES = 24 * 60;
    static final int MAX_UTILISATEURS = 50;
    private static final int MAX_LISTE = 100;
    /** Conservation des notifications. */
    private static final int CONSERVATION_JOURS = 90;

    public enum Evenement { SUCCES, ECHEC, ATTENTE }

    /**
     * Catégorie d'envoi de mail. {@code attente} : la catégorie connaît l'état « rapport non envoyé,
     * relancé à intervalle régulier ». Les valeurs par défaut s'appliquent sans réglage enregistré.
     */
    public record Categorie(String code, String libelle, String description, boolean attente, boolean versAdminsParDefaut) {}

    public static final List<Categorie> CATEGORIES = List.of(
        new Categorie(CAT_RAPPORT_BO_PARTENAIRE, "Rapport BO vs Partenaire",
            "Envois manuels depuis l'écran et envois automatiques planifiés.", true, true),
        new Categorie(CAT_CONTROLE_INTERNE, "Commentaires et contrôle interne",
            "Mails de commentaires (contrôle interne BO vs Partenaire, rapports, banque, soldes).", false, false),
        new Categorie(CAT_RELANCE_RECO_BLOQUEE, "Relances des réconciliations bloquées",
            "Relances quotidiennes de l'état des réconciliations.", false, true),
        new Categorie(CAT_ALERTE_VOLUME_CLIENT, "Alertes volume par client",
            "Alertes sur un nombre de transactions anormal.", false, true),
        new Categorie(CAT_TICKET, "Tickets",
            "Mails de ticket envoyés depuis les écrans de rapport et de banque.", false, false),
        new Categorie(CAT_SHAREPOINT, "Chargements SharePoint",
            "Mails de fin de chargement des fichiers SharePoint.", false, true)
    );

    /** Réglage d'une catégorie, valeurs par défaut comprises. */
    public record ConfigView(
        String categorie,
        String libelle,
        String description,
        boolean attenteDisponible,
        boolean actif,
        boolean surSucces,
        boolean surEchec,
        boolean surAttente,
        int intervalleRelanceMinutes,
        boolean versAdmins,
        boolean versDeclencheur,
        List<String> utilisateurs,
        String modifiePar,
        LocalDateTime updatedAt
    ) {}

    public static class ConfigRequest {
        public Boolean actif;
        public Boolean surSucces;
        public Boolean surEchec;
        public Boolean surAttente;
        public Integer intervalleRelanceMinutes;
        public Boolean versAdmins;
        public Boolean versDeclencheur;
        public List<String> utilisateurs;
    }

    public record NotificationView(
        Long id, String categorie, String niveau, String titre, String message, String lien,
        LocalDateTime creeLe, boolean lue) {}

    private final NotificationRepository repository;
    private final NotificationConfigRepository configRepository;
    private final UserRepository userRepository;
    private final JdbcTemplate jdbcTemplate;
    private final TransactionTemplate nouvelleTransaction;

    public NotificationService(
        NotificationRepository repository,
        NotificationConfigRepository configRepository,
        UserRepository userRepository,
        JdbcTemplate jdbcTemplate,
        PlatformTransactionManager transactionManager
    ) {
        this.repository = repository;
        this.configRepository = configRepository;
        this.userRepository = userRepository;
        this.jdbcTemplate = jdbcTemplate;
        this.nouvelleTransaction = new TransactionTemplate(transactionManager);
        this.nouvelleTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    // ------------------------------------------------------------------ production

    /**
     * Crée la notification de l'événement pour les destinataires réglés sur la catégorie.
     * {@code declencheur} : utilisateur à l'origine de l'envoi (null = utilisateur de la requête
     * HTTP en cours, s'il y en a un). Ne lève jamais d'exception.
     */
    public void notifier(String categorie, Evenement evenement, String titre, String message, String lien, String declencheur) {
        try {
            if (!TenantContext.isSet() || categorie(categorie) == null) {
                return;
            }
            ConfigView c = config(categorie);
            if (!c.actif()) return;
            boolean voulu = switch (evenement) {
                case SUCCES -> c.surSucces();
                case ECHEC -> c.surEchec();
                case ATTENTE -> c.surAttente();
            };
            if (!voulu) return;
            String origine = declencheur != null ? declencheur : utilisateurCourant();
            Set<String> destinataires = destinataires(c, origine);
            if (destinataires.isEmpty()) return;
            String niveau = switch (evenement) {
                case SUCCES -> NotificationEntity.NIVEAU_SUCCES;
                case ECHEC -> NotificationEntity.NIVEAU_ERREUR;
                case ATTENTE -> NotificationEntity.NIVEAU_ALERTE;
            };
            LocalDateTime maintenant = LocalDateTime.now();
            List<NotificationEntity> lignes = new ArrayList<>();
            for (String d : destinataires) {
                NotificationEntity n = new NotificationEntity();
                n.setDestinataire(d);
                n.setCategorie(categorie);
                n.setNiveau(niveau);
                n.setTitre(couper(titre == null || titre.isBlank() ? categorie(categorie).libelle() : titre, 200));
                n.setMessage(message == null || message.isBlank() ? null : couper(message, 1000));
                n.setLien(lien == null || lien.isBlank() ? null : couper(lien, 300));
                n.setCreeLe(maintenant);
                lignes.add(n);
            }
            nouvelleTransaction.executeWithoutResult(s -> repository.saveAll(lignes));
        } catch (RuntimeException ex) {
            log.warn("Notification « {} » ({}) non enregistrée : {}", categorie, evenement, ex.getMessage());
        }
    }

    /** Destinataires effectifs : noms d'utilisateur actifs de l'entreprise courante. */
    Set<String> destinataires(ConfigView c, String declencheur) {
        Long entreprise = TenantContext.get();
        List<UserEntity> users = userRepository.findByEntrepriseId(entreprise);
        Set<String> actifs = new LinkedHashSet<>();
        for (UserEntity u : users) {
            if (u.getUsername() != null && !Boolean.FALSE.equals(u.getEnabled())) actifs.add(u.getUsername());
        }
        Set<String> out = new LinkedHashSet<>();
        if (c.versAdmins()) {
            for (UserEntity u : users) {
                if (AdminRoleUtil.isAdminUser(u) && actifs.contains(u.getUsername())) out.add(u.getUsername());
            }
        }
        if (c.versDeclencheur() && declencheur != null && actifs.contains(declencheur)) out.add(declencheur);
        for (String u : c.utilisateurs()) {
            if (actifs.contains(u)) out.add(u);
        }
        return out;
    }

    private static String utilisateurCourant() {
        Authentication a = SecurityContextHolder.getContext().getAuthentication();
        if (a == null || !a.isAuthenticated() || a instanceof AnonymousAuthenticationToken) return null;
        return a.getName();
    }

    // ------------------------------------------------------------------ boîte de l'utilisateur

    public List<NotificationView> lister(String username, boolean nonLuesSeulement, Integer limite) {
        int n = limite == null ? 30 : Math.max(1, Math.min(MAX_LISTE, limite));
        List<NotificationEntity> lignes = nonLuesSeulement
            ? repository.findByDestinataireAndLuLeIsNullOrderByCreeLeDesc(username, PageRequest.of(0, n))
            : repository.findByDestinataireOrderByCreeLeDesc(username, PageRequest.of(0, n));
        return lignes.stream().map(NotificationService::vue).toList();
    }

    public long nonLues(String username) {
        return repository.countByDestinataireAndLuLeIsNull(username);
    }

    public void marquerLue(Long id, String username) {
        NotificationEntity n = repository.findByIdAndDestinataire(id, username)
            .orElseThrow(() -> new NoSuchElementException("Notification introuvable : " + id));
        if (n.getLuLe() == null) {
            n.setLuLe(LocalDateTime.now());
            repository.save(n);
        }
    }

    public int toutMarquerLu(String username) {
        return repository.marquerToutLu(username, LocalDateTime.now());
    }

    private static NotificationView vue(NotificationEntity n) {
        return new NotificationView(n.getId(), n.getCategorie(), n.getNiveau(), n.getTitre(), n.getMessage(),
            n.getLien(), n.getCreeLe(), n.getLuLe() != null);
    }

    // ------------------------------------------------------------------ configuration

    public List<ConfigView> configurations() {
        return CATEGORIES.stream().map(c -> config(c.code())).toList();
    }

    public ConfigView config(String code) {
        Categorie cat = categorie(code);
        if (cat == null) throw new IllegalArgumentException("Catégorie de notification inconnue : " + code);
        NotificationConfigEntity e = configRepository.findByCategorie(code).orElse(null);
        if (e == null) {
            return new ConfigView(cat.code(), cat.libelle(), cat.description(), cat.attente(),
                true, true, true, cat.attente(), 60, cat.versAdminsParDefaut(), true, List.of(), null, null);
        }
        return new ConfigView(cat.code(), cat.libelle(), cat.description(), cat.attente(),
            Boolean.TRUE.equals(e.getActif()), Boolean.TRUE.equals(e.getSurSucces()), Boolean.TRUE.equals(e.getSurEchec()),
            cat.attente() && Boolean.TRUE.equals(e.getSurAttente()), intervalle(e.getIntervalleRelanceMinutes()),
            Boolean.TRUE.equals(e.getVersAdmins()), Boolean.TRUE.equals(e.getVersDeclencheur()),
            decouper(e.getUtilisateurs()), e.getModifiePar(), e.getUpdatedAt());
    }

    public ConfigView modifierConfig(String code, ConfigRequest req, String utilisateur) {
        Categorie cat = categorie(code);
        if (cat == null) throw new IllegalArgumentException("Catégorie de notification inconnue : " + code);
        if (req == null) throw new IllegalArgumentException("Requête vide.");
        ConfigView actuel = config(code);
        Integer minutes = req.intervalleRelanceMinutes == null ? actuel.intervalleRelanceMinutes() : req.intervalleRelanceMinutes;
        if (minutes < RELANCE_MIN_MINUTES || minutes > RELANCE_MAX_MINUTES) {
            throw new IllegalArgumentException("Intervalle de relance invalide (" + RELANCE_MIN_MINUTES + " à "
                + RELANCE_MAX_MINUTES + " minutes).");
        }
        List<String> utilisateurs = actuel.utilisateurs();
        if (req.utilisateurs != null) {
            Set<String> connus = new LinkedHashSet<>();
            for (UserEntity u : userRepository.findByEntrepriseId(TenantContext.get())) {
                if (u.getUsername() != null) connus.add(u.getUsername());
            }
            Set<String> choisis = new LinkedHashSet<>();
            for (String u : req.utilisateurs) {
                if (u == null || u.isBlank()) continue;
                String nom = u.trim();
                if (!connus.contains(nom)) throw new IllegalArgumentException("Utilisateur inconnu : " + nom);
                choisis.add(nom);
            }
            if (choisis.size() > MAX_UTILISATEURS) {
                throw new IllegalArgumentException("Trop d'utilisateurs (maximum " + MAX_UTILISATEURS + ").");
            }
            utilisateurs = new ArrayList<>(choisis);
        }
        NotificationConfigEntity e = configRepository.findByCategorie(code).orElseGet(() -> {
            NotificationConfigEntity n = new NotificationConfigEntity();
            n.setCategorie(code);
            return n;
        });
        e.setActif(req.actif == null ? actuel.actif() : req.actif);
        e.setSurSucces(req.surSucces == null ? actuel.surSucces() : req.surSucces);
        e.setSurEchec(req.surEchec == null ? actuel.surEchec() : req.surEchec);
        e.setSurAttente(cat.attente() && (req.surAttente == null ? actuel.surAttente() : req.surAttente));
        e.setIntervalleRelanceMinutes(minutes);
        e.setVersAdmins(req.versAdmins == null ? actuel.versAdmins() : req.versAdmins);
        e.setVersDeclencheur(req.versDeclencheur == null ? actuel.versDeclencheur() : req.versDeclencheur);
        e.setUtilisateurs(utilisateurs.isEmpty() ? null : String.join(",", utilisateurs));
        e.setModifiePar(utilisateur);
        e.setUpdatedAt(LocalDateTime.now());
        configRepository.save(e);
        return config(code);
    }

    /** Intervalle de vérification / relance d'un rapport en attente, pour la catégorie. */
    public int intervalleRelanceMinutes(String code) {
        try {
            return config(code).intervalleRelanceMinutes();
        } catch (RuntimeException ex) {
            return 60;
        }
    }

    static Categorie categorie(String code) {
        return CATEGORIES.stream().filter(c -> c.code().equals(code)).findFirst().orElse(null);
    }

    private static int intervalle(Integer minutes) {
        if (minutes == null) return 60;
        return Math.max(RELANCE_MIN_MINUTES, Math.min(RELANCE_MAX_MINUTES, minutes));
    }

    // ------------------------------------------------------------------ purge

    /** Chaque nuit : supprime les notifications de plus de {@value #CONSERVATION_JOURS} jours (toutes entreprises). */
    @Scheduled(cron = "${notification.purge-cron:0 30 3 * * *}")
    public void purger() {
        try {
            int n = jdbcTemplate.update("DELETE FROM notification WHERE cree_le < ?",
                Timestamp.valueOf(LocalDateTime.now().minusDays(CONSERVATION_JOURS)));
            if (n > 0) log.info("Notifications : {} notification(s) de plus de {} jours supprimée(s)", n, CONSERVATION_JOURS);
        } catch (DataAccessException ex) {
            log.debug("Purge des notifications impossible ({})", ex.getMessage());
        }
    }

    // ------------------------------------------------------------------ utilitaires

    private static List<String> decouper(String valeur) {
        if (valeur == null || valeur.isBlank()) return List.of();
        return Arrays.stream(valeur.split(",")).map(String::trim).filter(s -> !s.isEmpty()).distinct().toList();
    }

    private static String couper(String s, int max) {
        String v = Objects.requireNonNullElse(s, "").replaceAll("[\\r\\n\\t]+", " ").trim();
        return v.length() > max ? v.substring(0, max - 1) + "…" : v;
    }

}

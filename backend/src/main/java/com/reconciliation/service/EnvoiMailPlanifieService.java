package com.reconciliation.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.entity.EnvoiMailHistoriqueEntity;
import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import com.reconciliation.repository.EnvoiMailHistoriqueRepository;
import com.reconciliation.repository.EnvoiMailPlanifieRepository;
import com.reconciliation.repository.Result8RecRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.mail.PlanificationEnvoi;
import com.reconciliation.service.mail.PlanificationEnvoi.Periode;
import com.reconciliation.tenant.TenantContext;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.sql.Timestamp;
import java.text.Collator;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Configuration › Envois de mails automatiques : envois planifiés de rapports (premier type :
 * Rapport BO vs Partenaire, calculé côté serveur par {@link RapportBoPartenaireCalculService} et
 * envoyé par {@link RapportBoPartenaireMailService}). Une tâche planifiée parcourt chaque minute
 * les envois actifs de toutes les entreprises, réserve le créneau dû (UPDATE conditionnel, une
 * seule instance l'obtient) puis exécute l'envoi dans le contexte de l'entreprise.
 * Les mails de compte (mot de passe, activation) ne passent pas par ici.
 */
@Service
public class EnvoiMailPlanifieService {

    private static final Logger log = LoggerFactory.getLogger(EnvoiMailPlanifieService.class);

    static final int MAX_LIBELLE = 150;
    static final int MAX_MESSAGE = 5000;
    static final int MAX_DESTINATAIRES = 50;
    static final int MAX_FILTRES = 200;
    private static final String EMETTEUR_AUTO = "Envoi automatique";
    private static final String LIEN_CONFIGURATION = "/configuration/envois-mails";
    private static final java.time.format.DateTimeFormatter FR_DATE = java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final java.time.format.DateTimeFormatter FR_DATE_HEURE =
        java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm");

    /** Filtres du Rapport BO vs Partenaire (colonne {@code parametres}, JSON). */
    public static class ParametresRapport {
        public String pays;
        public String environnement;
        public List<String> services = new ArrayList<>();
        public List<String> clients = new ArrayList<>();
        /** Option « Noms des clients » (Configuration › Codes agences) ; null = codes agence seuls. */
        public Boolean nomsClients;
    }

    /** Création / modification d'un envoi. */
    public static class EnvoiRequest {
        public String libelle;
        public String typeEnvoi;
        public Boolean actif;
        public String frequence;
        public String heureEnvoi;
        public List<Integer> joursSemaine;
        public Integer jourMois;
        public String periode;
        public List<String> destinataires;
        public List<String> copie;
        /** Groupes de diffusion en À / Cc (identifiants). */
        public List<Long> groupesDestinataires;
        public List<Long> groupesCopie;
        public String objet;
        public String message;
        public ParametresRapport parametres;
    }

    public record EnvoiView(
        Long id,
        String libelle,
        String typeEnvoi,
        boolean actif,
        String frequence,
        String heureEnvoi,
        List<Integer> joursSemaine,
        Integer jourMois,
        String periode,
        List<String> destinataires,
        List<String> copie,
        List<Long> groupesDestinataires,
        List<Long> groupesCopie,
        String objet,
        String message,
        ParametresRapport parametres,
        LocalDateTime prochainEnvoi,
        LocalDateTime dernierEnvoiLe,
        String dernierStatut,
        String dernierMessage,
        String creePar,
        LocalDateTime updatedAt,
        /** Rapport en attente de clôture de la réconciliation (null : aucun). */
        LocalDateTime attenteDepuis,
        LocalDate attenteJour,
        int nbRelances,
        LocalDateTime prochaineRelance
    ) {}

    public record TypeEnvoi(String code, String libelle) {}

    public record Options(
        List<TypeEnvoi> types,
        List<String> frequences,
        List<String> periodes,
        List<String> pays,
        List<String> services,
        List<String> clients,
        List<String> environnements
    ) {}

    public record ResultatExecution(String statut, String message, int destinataires, LocalDate dateDebut, LocalDate dateFin) {}

    private final EnvoiMailPlanifieRepository repository;
    private final EnvoiMailHistoriqueRepository historiqueRepository;
    private final RapportBoPartenaireCalculService calculService;
    private final RapportBoPartenaireMailService mailService;
    private final Result8RecRepository result8RecRepository;
    private final UserRepository userRepository;
    private final GroupeMailingService groupeService;
    private final NotificationService notifications;
    private final JdbcTemplate jdbcTemplate;
    private final ObjectMapper objectMapper;
    private final boolean schedulerEnabled;
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "envoi-mail-planifie");
        t.setDaemon(true);
        return t;
    });

    public EnvoiMailPlanifieService(
        EnvoiMailPlanifieRepository repository,
        EnvoiMailHistoriqueRepository historiqueRepository,
        RapportBoPartenaireCalculService calculService,
        RapportBoPartenaireMailService mailService,
        Result8RecRepository result8RecRepository,
        UserRepository userRepository,
        GroupeMailingService groupeService,
        NotificationService notifications,
        JdbcTemplate jdbcTemplate,
        ObjectMapper objectMapper,
        @Value("${mail.planifie.scheduler-enabled:true}") boolean schedulerEnabled
    ) {
        this.repository = repository;
        this.historiqueRepository = historiqueRepository;
        this.calculService = calculService;
        this.mailService = mailService;
        this.result8RecRepository = result8RecRepository;
        this.userRepository = userRepository;
        this.groupeService = groupeService;
        this.notifications = notifications;
        this.jdbcTemplate = jdbcTemplate;
        this.objectMapper = objectMapper;
        this.schedulerEnabled = schedulerEnabled;
    }

    @PreDestroy
    void arreter() {
        executor.shutdownNow();
    }

    // ------------------------------------------------------------------ configuration

    public List<EnvoiView> lister() {
        LocalDateTime maintenant = LocalDateTime.now();
        return repository.findAllByOrderByLibelleAsc().stream().map(e -> vue(e, maintenant)).toList();
    }

    public List<EnvoiMailHistoriqueEntity> historique() {
        return historiqueRepository.findTop50ByOrderByExecuteLeDesc();
    }

    public Options options() {
        Collator fr = Collator.getInstance(Locale.FRENCH);
        Set<String> pays = new TreeSet<>(fr);
        Set<String> services = new TreeSet<>(fr);
        Set<String> envs = new TreeSet<>(fr);
        for (Object[] row : result8RecRepository.findDistinctCountryServiceEnvRows()) {
            if (row[0] != null && !row[0].toString().isBlank()) pays.add(row[0].toString().trim());
            if (row.length > 1 && row[1] != null && !row[1].toString().isBlank()) services.add(row[1].toString().trim());
            if (row.length > 2) envs.add(RapportBoPartenaireCalculService.normalizeEnv(row[2] == null ? null : row[2].toString()));
        }
        Set<String> clients = new TreeSet<>(fr);
        clients.addAll(result8RecRepository.findDistinctAgenciesSince(LocalDate.now().minusDays(90).toString()));
        clients.removeIf(c -> "MULTIAGENCE".equalsIgnoreCase(c));
        return new Options(
            List.of(new TypeEnvoi(EnvoiMailPlanifieEntity.TYPE_RAPPORT_BO_PARTENAIRE, "Rapport BO vs Partenaire")),
            PlanificationEnvoi.frequences(),
            PlanificationEnvoi.periodes(),
            new ArrayList<>(pays),
            new ArrayList<>(services),
            new ArrayList<>(clients),
            new ArrayList<>(envs)
        );
    }

    public EnvoiView creer(EnvoiRequest req, String utilisateur) {
        EnvoiMailPlanifieEntity e = new EnvoiMailPlanifieEntity();
        appliquer(e, req);
        LocalDateTime maintenant = LocalDateTime.now();
        // Un créneau déjà passé aujourd'hui ne part pas à la création : premier envoi au prochain créneau.
        e.setDernierCreneau(maintenant);
        e.setCreePar(utilisateur);
        e.setCreatedAt(maintenant);
        e.setUpdatedAt(maintenant);
        return vue(repository.save(e), maintenant);
    }

    public EnvoiView modifier(Long id, EnvoiRequest req) {
        EnvoiMailPlanifieEntity e = trouver(id);
        appliquer(e, req);
        LocalDateTime maintenant = LocalDateTime.now();
        e.setDernierCreneau(maintenant);
        e.setUpdatedAt(maintenant);
        return vue(repository.save(e), maintenant);
    }

    public void supprimer(Long id) {
        repository.delete(trouver(id));
    }

    /** « Envoyer maintenant » : exécute l'envoi tout de suite (sans toucher au planning). */
    public ResultatExecution executerMaintenant(Long id, String utilisateur) {
        return executer(trouver(id), EnvoiMailHistoriqueEntity.DECLENCHEUR_MANUEL, utilisateur, LocalDate.now());
    }

    private EnvoiMailPlanifieEntity trouver(Long id) {
        return repository.findById(id).orElseThrow(() -> new NoSuchElementException("Envoi introuvable : " + id));
    }

    void appliquer(EnvoiMailPlanifieEntity e, EnvoiRequest req) {
        if (req == null) throw new IllegalArgumentException("Requête vide.");
        String libelle = texte(req.libelle);
        if (libelle.isEmpty()) throw new IllegalArgumentException("Indiquez un libellé.");
        if (libelle.length() > MAX_LIBELLE) throw new IllegalArgumentException("Libellé trop long (maximum " + MAX_LIBELLE + ").");
        String type = texte(req.typeEnvoi).isEmpty() ? EnvoiMailPlanifieEntity.TYPE_RAPPORT_BO_PARTENAIRE : texte(req.typeEnvoi);
        if (!EnvoiMailPlanifieEntity.TYPE_RAPPORT_BO_PARTENAIRE.equals(type)) {
            throw new IllegalArgumentException("Type d'envoi inconnu : " + type);
        }
        String frequence = texte(req.frequence);
        if (!PlanificationEnvoi.frequences().contains(frequence)) throw new IllegalArgumentException("Fréquence inconnue : " + frequence);
        String heure = PlanificationEnvoi.heure(req.heureEnvoi).toString();
        String periode = texte(req.periode);
        if (!PlanificationEnvoi.periodes().contains(periode)) throw new IllegalArgumentException("Période inconnue : " + periode);

        Set<Integer> jours = new TreeSet<>();
        for (Integer j : req.joursSemaine == null ? List.<Integer>of() : req.joursSemaine) {
            if (j == null || j < 1 || j > 7) throw new IllegalArgumentException("Jour de semaine invalide : " + j);
            jours.add(j);
        }
        Integer jourMois = null;
        switch (frequence) {
            case EnvoiMailPlanifieEntity.FREQUENCE_QUOTIDIENNE -> {
                if (jours.isEmpty()) throw new IllegalArgumentException("Choisissez au moins un jour d'envoi.");
            }
            case EnvoiMailPlanifieEntity.FREQUENCE_HEBDOMADAIRE -> {
                if (jours.size() != 1) throw new IllegalArgumentException("Choisissez le jour d'envoi de la semaine.");
            }
            default -> {
                jourMois = req.jourMois;
                if (jourMois == null || jourMois < 1 || jourMois > 28) {
                    throw new IllegalArgumentException("Jour du mois invalide (1 à 28).");
                }
                jours.clear();
            }
        }

        List<String> a = RapportBoPartenaireMailService.adressesValides(req.destinataires, "destinataire");
        List<String> cc = RapportBoPartenaireMailService.adressesValides(req.copie, "copie");
        cc.removeIf(a::contains);
        List<Long> groupesA = groupeService.verifier(req.groupesDestinataires);
        List<Long> groupesCc = new ArrayList<>(groupeService.verifier(req.groupesCopie));
        groupesCc.removeIf(groupesA::contains);
        if (a.isEmpty() && groupesA.isEmpty()) throw new IllegalArgumentException("Indiquez au moins un destinataire ou un groupe.");
        // Même plafond qu'à l'envoi, groupes développés.
        Destinataires total = destinataires(a, cc, groupesA, groupesCc);
        if (total.a().isEmpty()) throw new IllegalArgumentException("Les groupes choisis en « À » n'ont aucun membre.");
        if (total.a().size() + total.cc().size() > MAX_DESTINATAIRES) {
            throw new IllegalArgumentException("Trop de destinataires, groupes compris (maximum " + MAX_DESTINATAIRES + ").");
        }
        String message = req.message == null ? "" : req.message.trim();
        if (message.length() > MAX_MESSAGE) throw new IllegalArgumentException("Message trop long (maximum " + MAX_MESSAGE + ").");

        ParametresRapport p = req.parametres == null ? new ParametresRapport() : req.parametres;
        ParametresRapport propre = new ParametresRapport();
        propre.pays = texte(p.pays).isEmpty() || "ALL".equalsIgnoreCase(texte(p.pays)) ? null : texte(p.pays);
        propre.environnement = texte(p.environnement).isEmpty() || "ALL".equalsIgnoreCase(texte(p.environnement))
            ? null : texte(p.environnement);
        propre.services = listePropre(p.services);
        propre.clients = listePropre(p.clients);
        propre.nomsClients = Boolean.TRUE.equals(p.nomsClients) ? Boolean.TRUE : null;

        e.setLibelle(libelle);
        e.setTypeEnvoi(type);
        e.setActif(req.actif == null || req.actif);
        if (!Boolean.TRUE.equals(e.getActif())) {
            terminerAttente(e);
        }
        e.setFrequence(frequence);
        e.setHeureEnvoi(heure);
        e.setJoursSemaine(jours.isEmpty() ? null : String.join(",", jours.stream().map(String::valueOf).toList()));
        e.setJourMois(jourMois);
        e.setPeriode(periode);
        e.setDestinataires(String.join(",", a));
        e.setCopie(cc.isEmpty() ? null : String.join(",", cc));
        e.setGroupesDestinataires(GroupeMailingService.joindre(groupesA));
        e.setGroupesCopie(GroupeMailingService.joindre(groupesCc));
        e.setObjet(RapportBoPartenaireMailService.nettoyerObjet(req.objet));
        e.setMessage(message.isEmpty() ? null : message);
        e.setParametres(ecrire(propre));
    }

    // ------------------------------------------------------------------ exécution

    /**
     * Exécute un envoi pour le jour {@code jour} (période relative) et journalise le résultat.
     *
     * <p>Le rapport n'est envoyé que si la réconciliation est terminée : chaque service doit être
     * « Validé & clôturé ». Sinon l'envoi planifié passe en attente ({@code attente_depuis},
     * {@code attente_jour}) : {@link #tick()} le revérifie à l'intervalle réglé dans les
     * notifications (catégorie Rapport BO vs Partenaire), l'envoie dès la clôture et notifie à
     * chaque vérification restée sans envoi. Un créneau suivant remplace l'attente en cours.</p>
     */
    ResultatExecution executer(EnvoiMailPlanifieEntity e, String declencheur, String utilisateur, LocalDate jour) {
        LocalDateTime debut = LocalDateTime.now();
        boolean manuel = EnvoiMailHistoriqueEntity.DECLENCHEUR_MANUEL.equals(declencheur);
        boolean relance = EnvoiMailHistoriqueEntity.DECLENCHEUR_RELANCE.equals(declencheur);
        LocalDateTime attenteAvant = e.getAttenteDepuis();
        // Nouveau créneau automatique alors qu'un rapport précédent attend encore : il est abandonné.
        if (!manuel && !relance && attenteAvant != null && e.getAttenteJour() != null && !e.getAttenteJour().equals(jour)) {
            notifier(e, NotificationService.Evenement.ECHEC, "Rapport abandonné : " + e.getLibelle(),
                "Le rapport du créneau du " + e.getAttenteJour().format(FR_DATE) + " n'a pas été envoyé : la réconciliation "
                    + "n'a pas été validée et clôturée avant le créneau suivant (en attente depuis le "
                    + attenteAvant.format(FR_DATE_HEURE) + ").", null);
            terminerAttente(e);
            attenteAvant = null;
        }
        int intervalle = notifications == null ? 60
            : notifications.intervalleRelanceMinutes(NotificationService.CAT_RAPPORT_BO_PARTENAIRE);
        Periode periode = null;
        String statut;
        String message;
        int nb = 0;
        try {
            periode = PlanificationEnvoi.periode(e.getPeriode(), jour);
            ParametresRapport p = lire(e.getParametres());
            RapportBoPartenaireEnvoiRequest req = calculService.calculer(new RapportBoPartenaireCalculService.Perimetre(
                p.pays, p.environnement, periode.debut(), periode.fin(), p.services, p.clients));
            req.setNomsClients(p.nomsClients);
            List<String> enCours = req.getLignes() == null ? List.of()
                : RapportBoPartenaireCalculService.servicesNonClotures(req.getLignes());
            if (req.getLignes() == null || req.getLignes().isEmpty()) {
                statut = EnvoiMailPlanifieEntity.STATUT_VIDE;
                message = "Aucune donnée de rapport sur la période : rien n'a été envoyé.";
            } else if (!enCours.isEmpty()) {
                statut = EnvoiMailPlanifieEntity.STATUT_EN_ATTENTE;
                message = "Rapport non envoyé. " + RapportBoPartenaireMailService.messageNonCloture(enCours)
                    + (manuel ? "" : " Nouvelle vérification dans " + intervalle + " min.");
            } else {
                // Membres des groupes lus maintenant : une modification du groupe vaut pour cet envoi.
                Destinataires dest = destinataires(decouper(e.getDestinataires()), decouper(e.getCopie()),
                    GroupeMailingService.ids(e.getGroupesDestinataires()), GroupeMailingService.ids(e.getGroupesCopie()));
                req.setDestinataires(dest.a());
                req.setCopie(dest.cc());
                req.setObjet(e.getObjet());
                req.setMessage(e.getMessage());
                String replyTo = e.getCreePar() == null ? null : userRepository.findByUsername(e.getCreePar())
                    .map(u -> u.getEmail())
                    .filter(m -> m != null && !m.isBlank())
                    .orElse(null);
                String emetteur = manuel && utilisateur != null ? utilisateur : EMETTEUR_AUTO;
                nb = mailService.envoyerSansControle(req, emetteur, replyTo);
                statut = EnvoiMailPlanifieEntity.STATUT_ENVOYE;
                message = "Rapport envoyé à " + nb + " destinataire(s)."
                    + (attenteAvant != null && !manuel ? " Envoyé à la clôture de la réconciliation (en attente depuis le "
                        + attenteAvant.format(FR_DATE_HEURE) + ")." : "");
            }
        } catch (RuntimeException ex) {
            log.warn("Envoi de mail automatique « {} » (id {}) en échec : {}", e.getLibelle(), e.getId(), ex.getMessage());
            statut = EnvoiMailPlanifieEntity.STATUT_ERREUR;
            message = ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage();
            if (relance) message += " Nouvelle tentative dans " + intervalle + " min.";
        }
        message = message.length() > 1000 ? message.substring(0, 1000) : message;

        // État d'attente de clôture.
        if (EnvoiMailPlanifieEntity.STATUT_EN_ATTENTE.equals(statut) && !manuel) {
            if (e.getAttenteDepuis() == null || !jour.equals(e.getAttenteJour())) {
                e.setAttenteDepuis(debut);
                e.setNbRelances(0);
            } else {
                e.setNbRelances((e.getNbRelances() == null ? 0 : e.getNbRelances()) + 1);
            }
            e.setAttenteJour(jour);
            e.setDerniereRelance(debut);
        } else if (EnvoiMailPlanifieEntity.STATUT_ERREUR.equals(statut) && relance) {
            // Erreur pendant l'attente (SMTP…) : l'attente continue, nouvelle tentative à l'intervalle suivant.
            e.setDerniereRelance(debut);
            e.setNbRelances((e.getNbRelances() == null ? 0 : e.getNbRelances()) + 1);
        } else if (!manuel || (EnvoiMailPlanifieEntity.STATUT_ENVOYE.equals(statut) && jour.equals(e.getAttenteJour()))) {
            terminerAttente(e);
        }

        e.setDernierEnvoiLe(debut);
        e.setDernierStatut(statut);
        e.setDernierMessage(message);
        repository.save(e);

        // Journal : les vérifications répétées d'un rapport toujours en attente n'y sont pas reprises.
        boolean journaliser = !(relance && (EnvoiMailPlanifieEntity.STATUT_EN_ATTENTE.equals(statut)
            || EnvoiMailPlanifieEntity.STATUT_ERREUR.equals(statut)));
        LocalDate dateDebut = periode == null ? null : periode.debut();
        LocalDate dateFin = periode == null ? null : periode.fin();
        if (journaliser) {
            EnvoiMailHistoriqueEntity h = new EnvoiMailHistoriqueEntity();
            h.setEnvoiId(e.getId());
            h.setLibelle(e.getLibelle());
            h.setDeclencheur(declencheur);
            h.setUtilisateur(utilisateur);
            h.setDateDebut(dateDebut);
            h.setDateFin(dateFin);
            h.setExecuteLe(debut);
            h.setStatut(statut);
            h.setNbDestinataires(nb);
            h.setMessage(message);
            historiqueRepository.save(h);
        }
        log.info("Envoi de mail automatique « {} » ({}) : {} – {}", e.getLibelle(), declencheur, statut, message);

        String periodeTexte = periode == null ? "" : " – " + periode.debut().format(FR_DATE)
            + (periode.fin().equals(periode.debut()) ? "" : " au " + periode.fin().format(FR_DATE));
        switch (statut) {
            case EnvoiMailPlanifieEntity.STATUT_ENVOYE -> notifier(e, NotificationService.Evenement.SUCCES,
                "Rapport envoyé : " + e.getLibelle() + periodeTexte, message, manuel ? utilisateur : null);
            case EnvoiMailPlanifieEntity.STATUT_EN_ATTENTE -> {
                // Envoi manuel refusé : l'administrateur voit déjà la raison à l'écran.
                if (!manuel) {
                    notifier(e, NotificationService.Evenement.ATTENTE, "Rapport non envoyé : " + e.getLibelle() + periodeTexte
                        + (e.getNbRelances() != null && e.getNbRelances() > 0 ? " (relance " + e.getNbRelances() + ")" : ""),
                        message, null);
                }
            }
            case EnvoiMailPlanifieEntity.STATUT_VIDE -> notifier(e, NotificationService.Evenement.ECHEC,
                "Rapport non envoyé (aucune donnée) : " + e.getLibelle() + periodeTexte, message, manuel ? utilisateur : null);
            default -> notifier(e, NotificationService.Evenement.ECHEC,
                "Échec de l'envoi : " + e.getLibelle() + periodeTexte, message, manuel ? utilisateur : null);
        }
        return new ResultatExecution(statut, message, nb, dateDebut, dateFin);
    }

    private void notifier(EnvoiMailPlanifieEntity e, NotificationService.Evenement ev, String titre, String message, String utilisateur) {
        if (notifications == null) return;
        notifications.notifier(NotificationService.CAT_RAPPORT_BO_PARTENAIRE, ev, titre, message, LIEN_CONFIGURATION,
            utilisateur != null ? utilisateur : e.getCreePar());
    }

    private static void terminerAttente(EnvoiMailPlanifieEntity e) {
        e.setAttenteDepuis(null);
        e.setAttenteJour(null);
        e.setDerniereRelance(null);
        e.setNbRelances(0);
    }

    /**
     * Chaque minute : réserve et lance les créneaux dus, toutes entreprises confondues, puis les
     * nouvelles vérifications des rapports en attente de clôture dont l'intervalle est écoulé.
     */
    @Scheduled(cron = "${mail.planifie.check-cron:15 * * * * *}")
    public void tick() {
        if (!schedulerEnabled) return;
        List<Map<String, Object>> rows;
        try {
            rows = jdbcTemplate.queryForList(
                "SELECT id, entreprise_id, frequence, heure_envoi, jours_semaine, jour_mois, dernier_creneau, "
                    + "attente_depuis, attente_jour, derniere_relance "
                    + "FROM envoi_mail_planifie WHERE actif = 1 AND supprime = 0");
        } catch (DataAccessException ex) {
            log.debug("Envois de mails automatiques : lecture impossible ({})", ex.getMessage());
            return;
        }
        LocalDateTime maintenant = LocalDateTime.now();
        Map<Long, Integer> intervalles = new java.util.HashMap<>();
        for (Map<String, Object> row : rows) {
            Long id = ((Number) row.get("id")).longValue();
            Long entrepriseId = ((Number) row.get("entreprise_id")).longValue();
            EnvoiMailPlanifieEntity plan = new EnvoiMailPlanifieEntity();
            plan.setFrequence((String) row.get("frequence"));
            plan.setHeureEnvoi((String) row.get("heure_envoi"));
            plan.setJoursSemaine((String) row.get("jours_semaine"));
            plan.setJourMois(row.get("jour_mois") == null ? null : ((Number) row.get("jour_mois")).intValue());
            plan.setDernierCreneau(versDateHeure(row.get("dernier_creneau")));
            LocalDateTime creneau;
            try {
                creneau = PlanificationEnvoi.creneauDu(plan, maintenant);
            } catch (IllegalArgumentException ex) {
                creneau = null;
            }
            if (creneau != null) {
                int reserve = jdbcTemplate.update(
                    "UPDATE envoi_mail_planifie SET dernier_creneau = ? WHERE id = ? AND entreprise_id = ? AND actif = 1 "
                        + "AND supprime = 0 AND (dernier_creneau IS NULL OR dernier_creneau < ?)",
                    Timestamp.valueOf(maintenant), id, entrepriseId, Timestamp.valueOf(creneau));
                if (reserve == 1) {
                    lancer(id, entrepriseId, EnvoiMailHistoriqueEntity.DECLENCHEUR_AUTO, creneau.toLocalDate());
                }
                continue;
            }
            // Rapport en attente de clôture : nouvelle vérification une fois l'intervalle écoulé.
            if (row.get("attente_depuis") == null || row.get("attente_jour") == null) continue;
            int minutes = intervalles.computeIfAbsent(entrepriseId, eid -> {
                try {
                    return TenantContext.callAs(eid,
                        () -> notifications.intervalleRelanceMinutes(NotificationService.CAT_RAPPORT_BO_PARTENAIRE));
                } catch (RuntimeException ex) {
                    return 60;
                }
            });
            LocalDateTime seuil = maintenant.minusMinutes(minutes);
            LocalDateTime derniere = versDateHeure(row.get("derniere_relance"));
            if (derniere != null && derniere.isAfter(seuil)) continue;
            int reserve = jdbcTemplate.update(
                "UPDATE envoi_mail_planifie SET derniere_relance = ? WHERE id = ? AND entreprise_id = ? AND actif = 1 "
                    + "AND supprime = 0 AND attente_depuis IS NOT NULL AND (derniere_relance IS NULL OR derniere_relance <= ?)",
                Timestamp.valueOf(maintenant), id, entrepriseId, Timestamp.valueOf(seuil));
            if (reserve != 1) continue;
            lancer(id, entrepriseId, EnvoiMailHistoriqueEntity.DECLENCHEUR_RELANCE, versDate(row.get("attente_jour")));
        }
    }

    private void lancer(Long id, Long entrepriseId, String declencheur, LocalDate jour) {
        executor.submit(() -> {
            try {
                TenantContext.runAs(entrepriseId, () -> repository.findById(id).ifPresent(e -> {
                    // L'attente a pu se terminer entre la lecture et l'exécution (envoi manuel, désactivation).
                    if (EnvoiMailHistoriqueEntity.DECLENCHEUR_RELANCE.equals(declencheur) && e.getAttenteDepuis() == null) return;
                    executer(e, declencheur, null, jour);
                }));
            } catch (RuntimeException ex) {
                log.error("Envoi de mail automatique {} (entreprise {}) interrompu", id, entrepriseId, ex);
            }
        });
    }

    // ------------------------------------------------------------------ utilitaires

    private EnvoiView vue(EnvoiMailPlanifieEntity e, LocalDateTime maintenant) {
        LocalDateTime prochain = null;
        if (Boolean.TRUE.equals(e.getActif())) {
            try {
                prochain = PlanificationEnvoi.prochainEnvoi(e, maintenant);
            } catch (IllegalArgumentException ignored) {
                // heure invalide : pas de prochain envoi
            }
        }
        return new EnvoiView(
            e.getId(), e.getLibelle(), e.getTypeEnvoi(), Boolean.TRUE.equals(e.getActif()), e.getFrequence(),
            e.getHeureEnvoi(), new ArrayList<>(PlanificationEnvoi.jours(e.getJoursSemaine())), e.getJourMois(),
            e.getPeriode(), decouper(e.getDestinataires()), decouper(e.getCopie()),
            GroupeMailingService.ids(e.getGroupesDestinataires()), GroupeMailingService.ids(e.getGroupesCopie()),
            e.getObjet(), e.getMessage(),
            lire(e.getParametres()), prochain, e.getDernierEnvoiLe(), e.getDernierStatut(), e.getDernierMessage(),
            e.getCreePar(), e.getUpdatedAt(),
            e.getAttenteDepuis(), e.getAttenteJour(), e.getNbRelances() == null ? 0 : e.getNbRelances(),
            prochaineRelance(e));
    }

    private LocalDateTime prochaineRelance(EnvoiMailPlanifieEntity e) {
        if (e.getAttenteDepuis() == null || !Boolean.TRUE.equals(e.getActif())) return null;
        int minutes = notifications == null ? 60
            : notifications.intervalleRelanceMinutes(NotificationService.CAT_RAPPORT_BO_PARTENAIRE);
        LocalDateTime base = e.getDerniereRelance() != null ? e.getDerniereRelance() : e.getAttenteDepuis();
        return base.plusMinutes(minutes);
    }

    /** Destinataires effectifs : adresses saisies + membres des groupes, sans doublon (À prioritaire sur Cc). */
    record Destinataires(List<String> a, List<String> cc) {}

    Destinataires destinataires(List<String> a, List<String> cc, List<Long> groupesA, List<Long> groupesCc) {
        Set<String> to = new LinkedHashSet<>(a);
        to.addAll(groupeService.adresses(groupesA));
        Set<String> copie = new LinkedHashSet<>(cc);
        copie.addAll(groupeService.adresses(groupesCc));
        copie.removeAll(to);
        return new Destinataires(new ArrayList<>(to), new ArrayList<>(copie));
    }

    ParametresRapport lire(String json) {
        if (json == null || json.isBlank()) return new ParametresRapport();
        try {
            ParametresRapport p = objectMapper.readValue(json, ParametresRapport.class);
            if (p.services == null) p.services = new ArrayList<>();
            if (p.clients == null) p.clients = new ArrayList<>();
            return p;
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Paramètres d'envoi illisibles.");
        }
    }

    private String ecrire(ParametresRapport p) {
        try {
            return objectMapper.writeValueAsString(p);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Paramètres d'envoi non enregistrables.");
        }
    }

    private static List<String> decouper(String valeur) {
        if (valeur == null || valeur.isBlank()) return new ArrayList<>();
        return new ArrayList<>(Arrays.stream(valeur.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList());
    }

    private static List<String> listePropre(List<String> valeurs) {
        Set<String> out = new LinkedHashSet<>();
        for (String v : valeurs == null ? List.<String>of() : valeurs) {
            if (v != null && !v.isBlank()) out.add(v.trim());
        }
        if (out.size() > MAX_FILTRES) throw new IllegalArgumentException("Trop de valeurs de filtre (maximum " + MAX_FILTRES + ").");
        return new ArrayList<>(out);
    }

    private static String texte(String s) {
        return s == null ? "" : s.trim();
    }

    private static LocalDate versDate(Object valeur) {
        if (valeur == null) return null;
        if (valeur instanceof java.sql.Date d) return d.toLocalDate();
        if (valeur instanceof LocalDate ld) return ld;
        if (valeur instanceof Timestamp ts) return ts.toLocalDateTime().toLocalDate();
        return LocalDate.parse(valeur.toString().substring(0, 10));
    }

    private static LocalDateTime versDateHeure(Object valeur) {
        if (valeur == null) return null;
        if (valeur instanceof Timestamp ts) return ts.toLocalDateTime();
        if (valeur instanceof LocalDateTime ldt) return ldt;
        return LocalDateTime.parse(valeur.toString().replace(' ', 'T'));
    }
}

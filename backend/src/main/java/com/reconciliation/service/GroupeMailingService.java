package com.reconciliation.service;

import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import com.reconciliation.entity.GroupeMailingEntity;
import com.reconciliation.repository.EnvoiMailPlanifieRepository;
import com.reconciliation.repository.GroupeMailingRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.tenant.TenantContext;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.text.Collator;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Groupes de diffusion (Configuration › Envois de mails automatiques) : un nom et des adresses
 * e-mail (utilisateurs de l'entreprise ou adresses libres). Les envois planifiés visent des
 * groupes en À / Cc ; {@link #adresses(Collection)} donne les membres au moment de l'envoi.
 */
@Service
public class GroupeMailingService {

    static final int MAX_NOM = 100;
    static final int MAX_DESCRIPTION = 255;
    static final int MAX_MEMBRES = 50;

    public record GroupeView(Long id, String nom, String description, List<String> membres) {}

    public record GroupeRequest(String nom, String description, List<String> membres) {}

    /** Utilisateur proposé comme membre (compte actif avec une adresse e-mail). */
    public record UtilisateurMail(String username, String email) {}

    private final GroupeMailingRepository repository;
    private final EnvoiMailPlanifieRepository envoiRepository;
    private final UserRepository userRepository;

    public GroupeMailingService(GroupeMailingRepository repository, EnvoiMailPlanifieRepository envoiRepository,
                                UserRepository userRepository) {
        this.repository = repository;
        this.envoiRepository = envoiRepository;
        this.userRepository = userRepository;
    }

    @Transactional(readOnly = true)
    public List<GroupeView> lister() {
        return repository.findAllByOrderByNomAsc().stream().map(GroupeMailingService::vue).toList();
    }

    /** Utilisateurs actifs de l'entreprise courante ayant une adresse e-mail, par nom d'utilisateur. */
    @Transactional(readOnly = true)
    public List<UtilisateurMail> utilisateurs() {
        if (!TenantContext.isSet() || TenantContext.NO_TENANT.equals(TenantContext.get())) {
            return List.of();
        }
        Collator fr = Collator.getInstance(Locale.FRENCH);
        return userRepository.findByEntrepriseId(TenantContext.get()).stream()
            .filter(u -> !Boolean.FALSE.equals(u.getEnabled()))
            .filter(u -> u.getEmail() != null && !u.getEmail().isBlank())
            .map(u -> new UtilisateurMail(u.getUsername(), u.getEmail().trim().toLowerCase(Locale.ROOT)))
            .sorted(Comparator.comparing(UtilisateurMail::username, fr))
            .toList();
    }

    @Transactional
    public GroupeView creer(GroupeRequest req) {
        GroupeMailingEntity e = new GroupeMailingEntity();
        e.setCreatedAt(LocalDateTime.now());
        appliquer(e, req);
        return vue(repository.save(e));
    }

    @Transactional
    public GroupeView modifier(Long id, GroupeRequest req) {
        GroupeMailingEntity e = trouver(id);
        appliquer(e, req);
        return vue(repository.save(e));
    }

    /** Refusé tant qu'un envoi planifié utilise le groupe (il perdrait des destinataires sans le dire). */
    @Transactional
    public void supprimer(Long id) {
        GroupeMailingEntity e = trouver(id);
        List<String> utilisateurs = envoiRepository.findAllByOrderByLibelleAsc().stream()
            .filter(envoi -> ids(envoi.getGroupesDestinataires()).contains(id) || ids(envoi.getGroupesCopie()).contains(id))
            .map(EnvoiMailPlanifieEntity::getLibelle)
            .toList();
        if (!utilisateurs.isEmpty()) {
            throw new IllegalArgumentException("Le groupe « " + e.getNom() + " » est utilisé par : "
                + String.join(", ", utilisateurs) + ". Retirez-le de ces envois avant de le supprimer.");
        }
        repository.delete(e);
    }

    /**
     * Vérifie que les groupes existent dans l'entreprise courante et renvoie leurs identifiants
     * sans doublon, dans l'ordre reçu.
     */
    @Transactional(readOnly = true)
    public List<Long> verifier(Collection<Long> ids) {
        Set<Long> uniques = new LinkedHashSet<>();
        for (Long id : ids == null ? List.<Long>of() : ids) {
            if (id != null) uniques.add(id);
        }
        if (uniques.isEmpty()) return List.of();
        Map<Long, GroupeMailingEntity> trouves = parId(uniques);
        for (Long id : uniques) {
            if (!trouves.containsKey(id)) throw new IllegalArgumentException("Groupe de diffusion introuvable : " + id);
        }
        return new ArrayList<>(uniques);
    }

    /** Adresses des membres des groupes (sans doublon) ; un groupe supprimé entre-temps est ignoré. */
    @Transactional(readOnly = true)
    public List<String> adresses(Collection<Long> ids) {
        Set<String> out = new LinkedHashSet<>();
        if (ids == null || ids.isEmpty()) return new ArrayList<>(out);
        Map<Long, GroupeMailingEntity> trouves = parId(ids);
        for (Long id : ids) {
            GroupeMailingEntity g = trouves.get(id);
            if (g != null) out.addAll(decouper(g.getMembres()));
        }
        return new ArrayList<>(out);
    }

    /**
     * Préfixe d'un groupe de diffusion placé dans une liste de destinataires (« groupe:12 ») :
     * les écrans d'envoi (ticket, rapport, contrôle interne, relances, niveaux de validation)
     * transmettent les groupes choisis sous cette forme, à côté des adresses saisies.
     */
    public static final String PREFIXE_GROUPE = "groupe:";

    /** Identifiant du groupe si l'entrée est un jeton « groupe:<id> », sinon null. */
    public static Long idGroupe(String entree) {
        if (entree == null) return null;
        String v = entree.trim();
        if (!v.regionMatches(true, 0, PREFIXE_GROUPE, 0, PREFIXE_GROUPE.length())) return null;
        try {
            return Long.parseLong(v.substring(PREFIXE_GROUPE.length()).trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Remplace les jetons « groupe:<id> » par les adresses des membres (lues maintenant : une
     * modification du groupe vaut pour tous les envois qui l'utilisent). Les autres entrées sont
     * gardées telles quelles, dans l'ordre ; un groupe supprimé ou d'une autre entreprise est ignoré.
     * Les doublons (casse ignorée) sont retirés.
     */
    @Transactional(readOnly = true)
    public List<String> developper(Collection<String> entrees) {
        List<String> out = new ArrayList<>();
        if (entrees == null || entrees.isEmpty()) return out;
        List<Long> ids = entrees.stream().map(GroupeMailingService::idGroupe).filter(id -> id != null).toList();
        Map<Long, GroupeMailingEntity> trouves = ids.isEmpty() ? Map.of() : parId(ids);
        Set<String> vus = new java.util.HashSet<>();
        for (String entree : entrees) {
            if (entree == null || entree.isBlank()) continue;
            Long id = idGroupe(entree);
            List<String> adresses;
            if (id != null) {
                GroupeMailingEntity g = trouves.get(id);
                adresses = g == null ? List.of() : decouper(g.getMembres());
            } else {
                adresses = List.of(entree.trim());
            }
            for (String a : adresses) {
                if (vus.add(a.toLowerCase(Locale.ROOT))) out.add(a);
            }
        }
        return out;
    }

    /** Noms des groupes, dans l'ordre des identifiants (un groupe supprimé est ignoré). */
    @Transactional(readOnly = true)
    public List<String> noms(Collection<Long> ids) {
        if (ids == null || ids.isEmpty()) return List.of();
        Map<Long, GroupeMailingEntity> trouves = parId(ids);
        return ids.stream().map(trouves::get).filter(g -> g != null).map(GroupeMailingEntity::getNom).toList();
    }

    private Map<Long, GroupeMailingEntity> parId(Collection<Long> ids) {
        return repository.findAllById(ids).stream().collect(Collectors.toMap(GroupeMailingEntity::getId, Function.identity()));
    }

    private GroupeMailingEntity trouver(Long id) {
        return repository.findById(id).orElseThrow(() -> new NoSuchElementException("Groupe de diffusion introuvable."));
    }

    void appliquer(GroupeMailingEntity e, GroupeRequest req) {
        if (req == null) throw new IllegalArgumentException("Groupe vide.");
        String nom = req.nom() == null ? "" : req.nom().replaceAll("[\\r\\n\\t]+", " ").trim();
        if (nom.isEmpty()) throw new IllegalArgumentException("Indiquez le nom du groupe.");
        if (nom.length() > MAX_NOM) throw new IllegalArgumentException("Nom trop long (maximum " + MAX_NOM + " caractères).");
        boolean doublon = repository.findAllByOrderByNomAsc().stream()
            .anyMatch(g -> !g.getId().equals(e.getId()) && g.getNom().equalsIgnoreCase(nom));
        if (doublon) throw new IllegalArgumentException("Un groupe « " + nom + " » existe déjà.");
        String description = req.description() == null ? "" : req.description().replaceAll("[\\r\\n\\t]+", " ").trim();
        if (description.length() > MAX_DESCRIPTION) {
            throw new IllegalArgumentException("Description trop longue (maximum " + MAX_DESCRIPTION + " caractères).");
        }
        List<String> membres = RapportBoPartenaireMailService.adressesValides(req.membres(), "membre du groupe");
        if (membres.isEmpty()) throw new IllegalArgumentException("Ajoutez au moins un membre au groupe.");
        if (membres.size() > MAX_MEMBRES) throw new IllegalArgumentException("Trop de membres (maximum " + MAX_MEMBRES + ").");
        e.setNom(nom);
        e.setDescription(description.isEmpty() ? null : description);
        e.setMembres(String.join(",", membres));
        e.setUpdatedAt(LocalDateTime.now());
    }

    /** Identifiants séparés par des virgules (colonnes groupes_destinataires / groupes_copie). */
    static List<Long> ids(String valeur) {
        if (valeur == null || valeur.isBlank()) return new ArrayList<>();
        List<Long> out = new ArrayList<>();
        for (String s : valeur.split(",")) {
            try {
                if (!s.isBlank()) out.add(Long.parseLong(s.trim()));
            } catch (NumberFormatException ignored) {
                // valeur corrompue : ignorée
            }
        }
        return out;
    }

    static String joindre(List<Long> ids) {
        return ids == null || ids.isEmpty() ? null : ids.stream().map(String::valueOf).collect(Collectors.joining(","));
    }

    private static List<String> decouper(String valeur) {
        if (valeur == null || valeur.isBlank()) return new ArrayList<>();
        return new ArrayList<>(Arrays.stream(valeur.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList());
    }

    private static GroupeView vue(GroupeMailingEntity e) {
        return new GroupeView(e.getId(), e.getNom(), e.getDescription(), decouper(e.getMembres()));
    }
}

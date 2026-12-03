package com.reconciliation.service.sharepoint;

import com.reconciliation.tenant.TenantContext;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

/**
 * Tâches SharePoint en arrière-plan (synchronisation Suivi OP, onglets de chargement OP GU1 et
 * copies, lancements manuels comme planifiés).
 *
 * <p>Toutes passent par une seule file, exécutée par un seul thread : un classeur SharePoint est
 * lu à la fois, quel que soit le nombre d'onglets, d'entreprises ou d'administrateurs qui lancent
 * des synchronisations. Les lancements manuels répondent tout de suite avec l'identifiant de la
 * tâche ; l'écran suit son état ({@link #vue}) et récupère le bilan à la fin. Une requête HTTP
 * ne reste donc plus bloquée plusieurs minutes et la mémoire du serveur reste bornée.</p>
 *
 * <p>{@link #garde} borne aussi les lectures interactives (fichier du drive ouvert depuis le
 * Lanceur) : un seul classeur SharePoint en mémoire à la fois.</p>
 */
@Component
@Slf4j
public class SharepointTaches {

    public static final String EN_ATTENTE = "EN_ATTENTE";
    public static final String EN_COURS = "EN_COURS";
    public static final String TERMINEE = "TERMINEE";
    public static final String ERREUR = "ERREUR";

    /** Tâches en attente au plus (au-delà, un lancement est refusé). */
    static final int FILE_MAX = 30;
    /** Durée pendant laquelle le bilan d'une tâche terminée reste consultable. */
    static final Duration CONSERVATION = Duration.ofHours(6);

    /** État d'une tâche, renvoyé à l'écran. {@code devant} : tâches à passer avant elle. */
    public record Vue(String id, String libelle, String etat, String utilisateur, LocalDateTime creeLe,
                      LocalDateTime debut, LocalDateTime fin, int devant, Object resultat, String erreur,
                      int statutErreur) {}

    private static final class Tache {
        final String id = UUID.randomUUID().toString();
        final long ordre;
        final Long entrepriseId;
        final String libelle;
        final String utilisateur;
        final LocalDateTime creeLe = LocalDateTime.now();
        volatile String etat = EN_ATTENTE;
        volatile LocalDateTime debut;
        volatile LocalDateTime fin;
        volatile Object resultat;
        volatile String erreur;
        volatile int statutErreur;

        Tache(long ordre, Long entrepriseId, String libelle, String utilisateur) {
            this.ordre = ordre;
            this.entrepriseId = entrepriseId;
            this.libelle = libelle;
            this.utilisateur = utilisateur;
        }
    }

    private final AtomicLong compteur = new AtomicLong();
    private final Map<String, Tache> taches = new ConcurrentHashMap<>();
    private final ThreadPoolExecutor executor = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
            new LinkedBlockingQueue<>(FILE_MAX), r -> {
                Thread t = new Thread(r, "sharepoint-taches");
                t.setDaemon(true);
                return t;
            });
    /** Un seul classeur SharePoint en mémoire à la fois (tâches et lectures interactives). */
    private final Semaphore memoire = new Semaphore(1, true);

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    /**
     * Met une tâche en file pour l'entreprise courante.
     *
     * @throws IllegalStateException si la file est pleine
     */
    public Vue soumettre(String libelle, String utilisateur, Supplier<?> action) {
        return soumettre(TenantContext.get(), libelle, utilisateur, action);
    }

    /**
     * Met une tâche en file pour une entreprise (job planifié) ; l'action s'exécute dans le contexte
     * de cette entreprise.
     *
     * @throws IllegalStateException si la file est pleine
     */
    public Vue soumettre(Long entrepriseId, String libelle, String utilisateur, Supplier<?> action) {
        purger();
        Tache t = new Tache(compteur.incrementAndGet(), entrepriseId, libelle, utilisateur);
        taches.put(t.id, t);
        try {
            executor.execute(() -> executer(t, action));
        } catch (RejectedExecutionException e) {
            taches.remove(t.id);
            throw new IllegalStateException("Trop de synchronisations SharePoint en attente ("
                    + FILE_MAX + ") : réessayez plus tard.");
        }
        return vue(t);
    }

    private void executer(Tache t, Supplier<?> action) {
        t.debut = LocalDateTime.now();
        t.etat = EN_COURS;
        try {
            Object r = TenantContext.callAs(t.entrepriseId, action::get);
            t.resultat = r;
            t.etat = TERMINEE;
        } catch (NoSuchElementException e) {
            echec(t, 404, e.getMessage());
        } catch (IllegalArgumentException | GraphClient.GraphException e) {
            echec(t, 400, e.getMessage());
        } catch (IllegalStateException e) {
            echec(t, 409, e.getMessage());
        } catch (OutOfMemoryError e) {
            // Les objets de la tâche sont libérés en sortant : le serveur continue de répondre
            log.error("Tâche SharePoint « {} » : mémoire insuffisante", t.libelle, e);
            echec(t, 500, "Mémoire insuffisante pour traiter ce classeur SharePoint.");
        } catch (RuntimeException e) {
            log.error("Tâche SharePoint « {} » : {}", t.libelle, e.getMessage(), e);
            echec(t, 500, "Erreur inattendue : " + e.getClass().getSimpleName()
                    + (e.getMessage() != null ? " (" + e.getMessage() + ")" : ""));
        } finally {
            t.fin = LocalDateTime.now();
        }
    }

    private static void echec(Tache t, int statut, String message) {
        t.erreur = message;
        t.statutErreur = statut;
        t.etat = ERREUR;
    }

    /**
     * État d'une tâche de l'entreprise courante.
     *
     * @throws NoSuchElementException si elle n'existe pas (ou plus), ou appartient à une autre entreprise
     */
    public Vue vue(String id) {
        Tache t = id == null ? null : taches.get(id);
        if (t == null || !java.util.Objects.equals(t.entrepriseId, TenantContext.get())) {
            throw new NoSuchElementException("Tâche introuvable ou expirée.");
        }
        return vue(t);
    }

    /** Tâches récentes de l'entreprise courante (en cours et en attente d'abord), sans leur bilan. */
    public List<Vue> liste() {
        purger();
        Long tenant = TenantContext.get();
        return taches.values().stream()
                .filter(t -> java.util.Objects.equals(t.entrepriseId, tenant))
                .sorted(Comparator.comparing((Tache t) -> t.fin != null).thenComparing(t -> -t.ordre))
                .limit(30)
                .map(t -> {
                    Vue v = vue(t);
                    return new Vue(v.id(), v.libelle(), v.etat(), v.utilisateur(), v.creeLe(), v.debut(), v.fin(),
                            v.devant(), null, v.erreur(), v.statutErreur());
                })
                .toList();
    }

    private Vue vue(Tache t) {
        int devant = 0;
        if (EN_ATTENTE.equals(t.etat)) {
            for (Tache o : taches.values()) {
                if (o.ordre < t.ordre && (EN_ATTENTE.equals(o.etat) || EN_COURS.equals(o.etat))) devant++;
            }
        }
        return new Vue(t.id, t.libelle, t.etat, t.utilisateur, t.creeLe, t.debut, t.fin, devant,
                t.resultat, t.erreur, t.statutErreur);
    }

    private void purger() {
        LocalDateTime limite = LocalDateTime.now().minus(CONSERVATION);
        taches.values().removeIf(t -> t.fin != null && t.fin.isBefore(limite));
    }

    /**
     * Exécute {@code action} quand aucun autre classeur SharePoint n'est en mémoire.
     *
     * @param attenteMax attente au plus (null : sans limite, pour les tâches de la file)
     * @throws IllegalStateException si l'attente dépasse {@code attenteMax}
     */
    public <T> T garde(Duration attenteMax, Callable<T> action) throws Exception {
        boolean obtenu;
        try {
            if (attenteMax == null) {
                memoire.acquire();
                obtenu = true;
            } else {
                obtenu = memoire.tryAcquire(attenteMax.toMillis(), TimeUnit.MILLISECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Lecture SharePoint interrompue.");
        }
        if (!obtenu) {
            throw new IllegalStateException("Une synchronisation SharePoint lit déjà un classeur : réessayez dans quelques minutes.");
        }
        try {
            return action.call();
        } finally {
            memoire.release();
        }
    }
}

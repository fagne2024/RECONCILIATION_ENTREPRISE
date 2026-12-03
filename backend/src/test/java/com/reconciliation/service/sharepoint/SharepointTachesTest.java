package com.reconciliation.service.sharepoint;

import com.reconciliation.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.NoSuchElementException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** File des tâches SharePoint : arrière-plan, une tâche à la fois, bilan par entreprise. */
class SharepointTachesTest {

    private final SharepointTaches taches = new SharepointTaches();

    @AfterEach
    void fermer() {
        taches.shutdown();
    }

    private SharepointTaches.Vue attendre(Long entreprise, String id) throws InterruptedException {
        for (int i = 0; i < 200; i++) {
            SharepointTaches.Vue v = TenantContext.callAs(entreprise, () -> taches.vue(id));
            if (v.fin() != null) return v;
            Thread.sleep(25);
        }
        throw new AssertionError("Tâche non terminée");
    }

    @Test
    void executeEnArrierePlanDansLeContexteDeLEntreprise() throws Exception {
        AtomicLong tenantVu = new AtomicLong();
        SharepointTaches.Vue v = taches.soumettre(7L, "test", "admin", () -> {
            tenantVu.set(TenantContext.get());
            return "bilan";
        });
        assertThat(v.etat()).isIn(SharepointTaches.EN_ATTENTE, SharepointTaches.EN_COURS, SharepointTaches.TERMINEE);

        SharepointTaches.Vue fin = attendre(7L, v.id());
        assertThat(fin.etat()).isEqualTo(SharepointTaches.TERMINEE);
        assertThat(fin.resultat()).isEqualTo("bilan");
        assertThat(tenantVu.get()).isEqualTo(7L);
    }

    @Test
    void uneSeuleTacheALaFois() throws Exception {
        CountDownLatch libere = new CountDownLatch(1);
        AtomicInteger enCours = new AtomicInteger();
        AtomicInteger max = new AtomicInteger();
        SharepointTaches.Vue premiere = taches.soumettre(1L, "1", "a", () -> {
            max.accumulateAndGet(enCours.incrementAndGet(), Math::max);
            try {
                libere.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException ignored) { }
            enCours.decrementAndGet();
            return null;
        });
        SharepointTaches.Vue seconde = taches.soumettre(1L, "2", "a", () -> {
            max.accumulateAndGet(enCours.incrementAndGet(), Math::max);
            enCours.decrementAndGet();
            return null;
        });
        Thread.sleep(100);
        SharepointTaches.Vue attente = TenantContext.callAs(1L, () -> taches.vue(seconde.id()));
        assertThat(attente.etat()).isEqualTo(SharepointTaches.EN_ATTENTE);
        assertThat(attente.devant()).isEqualTo(1);

        libere.countDown();
        attendre(1L, premiere.id());
        assertThat(attendre(1L, seconde.id()).etat()).isEqualTo(SharepointTaches.TERMINEE);
        assertThat(max.get()).isEqualTo(1);
    }

    @Test
    void erreurFonctionnelleRenduePourLEcran() throws Exception {
        SharepointTaches.Vue v = taches.soumettre(1L, "x", "a", () -> {
            throw new IllegalArgumentException("Aucun lien actif à synchroniser.");
        });
        SharepointTaches.Vue fin = attendre(1L, v.id());
        assertThat(fin.etat()).isEqualTo(SharepointTaches.ERREUR);
        assertThat(fin.statutErreur()).isEqualTo(400);
        assertThat(fin.erreur()).isEqualTo("Aucun lien actif à synchroniser.");
    }

    @Test
    void tacheInvisiblePourUneAutreEntreprise() throws Exception {
        SharepointTaches.Vue v = taches.soumettre(1L, "x", "a", () -> "secret");
        attendre(1L, v.id());
        assertThatThrownBy(() -> TenantContext.callAs(2L, () -> taches.vue(v.id())))
                .isInstanceOf(NoSuchElementException.class);
        assertThat(TenantContext.callAs(2L, taches::liste)).isEmpty();
        assertThat(TenantContext.callAs(1L, taches::liste)).singleElement()
                .satisfies(t -> assertThat(t.resultat()).isNull()); // la liste ne porte pas les bilans
    }

    @Test
    void gardeRefuseApresLAttenteMaximale() throws Exception {
        CountDownLatch dedans = new CountDownLatch(1);
        CountDownLatch libere = new CountDownLatch(1);
        Thread occupant = new Thread(() -> {
            try {
                taches.garde(null, () -> {
                    dedans.countDown();
                    libere.await(5, TimeUnit.SECONDS);
                    return null;
                });
            } catch (Exception ignored) { }
        });
        occupant.start();
        assertThat(dedans.await(2, TimeUnit.SECONDS)).isTrue();
        assertThatThrownBy(() -> taches.garde(Duration.ofMillis(50), () -> "x"))
                .isInstanceOf(IllegalStateException.class);
        libere.countDown();
        occupant.join(2000);
        assertThat(taches.garde(Duration.ofSeconds(1), () -> "ok")).isEqualTo("ok");
    }
}

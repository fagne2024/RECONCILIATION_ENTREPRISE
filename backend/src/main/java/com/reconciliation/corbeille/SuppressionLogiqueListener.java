package com.reconciliation.corbeille;

import jakarta.annotation.PostConstruct;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.hibernate.event.service.spi.EventListenerRegistry;
import org.hibernate.event.spi.EventType;
import org.hibernate.event.spi.PostDeleteEvent;
import org.hibernate.event.spi.PostDeleteEventListener;
import org.hibernate.persister.entity.EntityPersister;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

import java.sql.PreparedStatement;
import java.util.Optional;

/**
 * Complète la suppression logique d'une entité du registre {@link CorbeilleType} :
 * l'instruction {@code @SQLDelete} pose {@code supprime = 1} et {@code supprime_le},
 * cet écouteur renseigne {@code supprime_par} (l'utilisateur de la requête, sinon
 * « systeme »), que {@code @SQLDelete} ne peut pas lier.
 *
 * <p>Exécuté sur la connexion et dans la transaction de la suppression, sans
 * déclencher de flush.</p>
 */
@Component
public class SuppressionLogiqueListener implements PostDeleteEventListener {

    static final String AUTEUR_SYSTEME = "systeme";

    private final EntityManagerFactory entityManagerFactory;

    public SuppressionLogiqueListener(EntityManagerFactory entityManagerFactory) {
        this.entityManagerFactory = entityManagerFactory;
    }

    @PostConstruct
    void enregistrer() {
        SessionFactoryImplementor sessionFactory = entityManagerFactory.unwrap(SessionFactoryImplementor.class);
        sessionFactory.getServiceRegistry()
                .getService(EventListenerRegistry.class)
                .appendListeners(EventType.POST_DELETE, this);
    }

    @Override
    public void onPostDelete(PostDeleteEvent event) {
        Optional<CorbeilleType> type = CorbeilleType.parEntite(event.getPersister().getMappedClass());
        if (type.isEmpty() || !(event.getId() instanceof Number id)) {
            return;
        }
        String sql = "UPDATE `" + type.get().table() + "` SET supprime_par = ? WHERE id = ?";
        String auteur = auteurCourant();
        event.getSession().doWork(connection -> {
            try (PreparedStatement ps = connection.prepareStatement(sql)) {
                ps.setString(1, auteur);
                ps.setLong(2, id.longValue());
                ps.executeUpdate();
            }
        });
    }

    @Override
    public boolean requiresPostCommitHandling(EntityPersister persister) {
        return false;
    }

    public static String auteurCourant() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        String nom = auth != null && auth.isAuthenticated() ? auth.getName() : null;
        if (nom == null || nom.isBlank() || "anonymousUser".equals(nom)) {
            return AUTEUR_SYSTEME;
        }
        return nom.length() > 100 ? nom.substring(0, 100) : nom;
    }
}

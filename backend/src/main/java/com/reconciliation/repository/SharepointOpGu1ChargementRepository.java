package com.reconciliation.repository;

import com.reconciliation.entity.SharepointOpGu1ChargementEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.time.LocalDate;
import java.util.List;

public interface SharepointOpGu1ChargementRepository extends JpaRepository<SharepointOpGu1ChargementEntity, Long> {
    /** Pays déjà chargés par un onglet pour un jour. */
    List<SharepointOpGu1ChargementEntity> findByConfigIdAndJour(Long configId, LocalDate jour);

    /** Pays déjà chargés par un onglet sur une période (J-N à J). */
    List<SharepointOpGu1ChargementEntity> findByConfigIdAndJourBetween(Long configId, LocalDate debut, LocalDate fin);

    /** Derniers jours chargés d'un onglet (écran de configuration, suppression par l'admin). */
    List<SharepointOpGu1ChargementEntity> findTop300ByConfigIdOrderByJourDescPaysAsc(Long configId);

    /** Marqueurs choisis, limités à l'onglet (et à l'entreprise courante par le tenant). */
    List<SharepointOpGu1ChargementEntity> findByConfigIdAndIdIn(Long configId, java.util.Collection<Long> ids);
}

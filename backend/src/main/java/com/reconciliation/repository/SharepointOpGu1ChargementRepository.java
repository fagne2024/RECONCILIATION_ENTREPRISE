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
}

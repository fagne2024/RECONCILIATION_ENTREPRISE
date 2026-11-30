package com.reconciliation.repository;

import com.reconciliation.entity.SharepointOpGu1ConfigEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface SharepointOpGu1ConfigRepository extends JpaRepository<SharepointOpGu1ConfigEntity, Long> {
    /** Configuration de l'entreprise courante (filtrée par le tenant Hibernate). */
    Optional<SharepointOpGu1ConfigEntity> findFirstByOrderByIdAsc();

    /** Onglets de l'entreprise courante, dans l'ordre de création. */
    List<SharepointOpGu1ConfigEntity> findAllByOrderByIdAsc();
}

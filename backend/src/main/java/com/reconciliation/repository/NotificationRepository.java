package com.reconciliation.repository;

import com.reconciliation.entity.NotificationEntity;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface NotificationRepository extends JpaRepository<NotificationEntity, Long> {

    List<NotificationEntity> findByDestinataireOrderByCreeLeDesc(String destinataire, Pageable page);

    List<NotificationEntity> findByDestinataireAndLuLeIsNullOrderByCreeLeDesc(String destinataire, Pageable page);

    long countByDestinataireAndLuLeIsNull(String destinataire);

    Optional<NotificationEntity> findByIdAndDestinataire(Long id, String destinataire);

    @Modifying
    @Transactional
    @Query("UPDATE NotificationEntity n SET n.luLe = :le WHERE n.destinataire = :destinataire AND n.luLe IS NULL")
    int marquerToutLu(@Param("destinataire") String destinataire, @Param("le") LocalDateTime le);
}

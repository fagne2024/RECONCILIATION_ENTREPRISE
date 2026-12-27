package com.reconciliation.repository;

import com.reconciliation.entity.NotificationConfigEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface NotificationConfigRepository extends JpaRepository<NotificationConfigEntity, Long> {

    Optional<NotificationConfigEntity> findByCategorie(String categorie);
}

package com.reconciliation.repository;

import com.reconciliation.entity.SharepointSyncRunEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface SharepointSyncRunRepository extends JpaRepository<SharepointSyncRunEntity, Long> {
    List<SharepointSyncRunEntity> findTop50ByOrderByStartedAtDescIdDesc();

    /** 50 dernières exécutions d'un onglet (SUIVI_OP ou OPGU1). */
    List<SharepointSyncRunEntity> findTop50ByOngletOrderByStartedAtDescIdDesc(String onglet);

    /** 50 dernières exécutions d'un onglet de chargement (OP GU1 ou copie). */
    List<SharepointSyncRunEntity> findTop50ByOngletAndConfigIdOrderByStartedAtDescIdDesc(String onglet, Long configId);
}

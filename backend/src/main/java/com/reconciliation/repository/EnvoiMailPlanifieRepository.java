package com.reconciliation.repository;

import com.reconciliation.entity.EnvoiMailPlanifieEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface EnvoiMailPlanifieRepository extends JpaRepository<EnvoiMailPlanifieEntity, Long> {

    List<EnvoiMailPlanifieEntity> findAllByOrderByLibelleAsc();
}

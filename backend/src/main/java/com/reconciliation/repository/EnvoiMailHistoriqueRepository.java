package com.reconciliation.repository;

import com.reconciliation.entity.EnvoiMailHistoriqueEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface EnvoiMailHistoriqueRepository extends JpaRepository<EnvoiMailHistoriqueEntity, Long> {

    List<EnvoiMailHistoriqueEntity> findTop50ByOrderByExecuteLeDesc();
}

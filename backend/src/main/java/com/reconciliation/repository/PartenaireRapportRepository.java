package com.reconciliation.repository;

import com.reconciliation.entity.PartenaireRapportEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface PartenaireRapportRepository extends JpaRepository<PartenaireRapportEntity, Long> {

    List<PartenaireRapportEntity> findAllByOrderByNomAsc();
}

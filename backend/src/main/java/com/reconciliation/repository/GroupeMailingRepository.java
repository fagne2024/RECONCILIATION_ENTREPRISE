package com.reconciliation.repository;

import com.reconciliation.entity.GroupeMailingEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface GroupeMailingRepository extends JpaRepository<GroupeMailingEntity, Long> {

    List<GroupeMailingEntity> findAllByOrderByNomAsc();
}

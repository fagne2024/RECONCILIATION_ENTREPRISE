package com.reconciliation.repository;

import com.reconciliation.entity.CodeAgenceClientEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface CodeAgenceClientRepository extends JpaRepository<CodeAgenceClientEntity, Long> {

    List<CodeAgenceClientEntity> findAllByOrderByCodeAgenceAsc();
}

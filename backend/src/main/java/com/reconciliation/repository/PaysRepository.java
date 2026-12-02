package com.reconciliation.repository;

import com.reconciliation.entity.PaysEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import java.util.Optional;

@Repository
public interface PaysRepository extends JpaRepository<PaysEntity, Long> {
    Optional<PaysEntity> findByCode(String code);

    /** Code déjà pris, pays supprimés (corbeille, V50) compris. Requête native : l'entreprise est explicite. */
    @Query(value = "SELECT COUNT(*) FROM pays WHERE entreprise_id = :tenantId AND code = :code", nativeQuery = true)
    long countCodeInclusSupprimes(@Param("tenantId") Long tenantId, @Param("code") String code);
    Optional<PaysEntity> findByNom(String nom);
}


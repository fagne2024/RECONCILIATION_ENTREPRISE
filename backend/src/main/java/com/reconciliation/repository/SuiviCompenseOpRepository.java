package com.reconciliation.repository;

import com.reconciliation.entity.SuiviCompenseOpEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.repository.query.Param;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface SuiviCompenseOpRepository extends JpaRepository<SuiviCompenseOpEntity, Long> {
    List<SuiviCompenseOpEntity> findAllByOrderByDateOperationDescIdDesc();

    List<SuiviCompenseOpEntity> findByDedupKeyIn(java.util.Collection<String> dedupKeys);

    /**
     * Clés de dédoublonnage déjà connues, lignes supprimées (corbeille, V50)
     * comprises : un réimport les considère comme des doublons au lieu de les
     * recréer. Requête native : l'entreprise est explicite.
     */
    @Query(value = "SELECT dedup_key FROM suivi_compense_op WHERE entreprise_id = :tenantId AND dedup_key IN (:keys)", nativeQuery = true)
    List<String> findDedupKeysInclusSupprimees(@Param("tenantId") Long tenantId, @Param("keys") java.util.Collection<String> keys);

    /** Lignes dont la référence figure dans la liste (contrôle de doublon à l'import). */
    List<SuiviCompenseOpEntity> findByReferenceIn(java.util.Collection<String> references);

    /** Lignes dont la référence commence par le préfixe (numérotation des références générées). */
    List<SuiviCompenseOpEntity> findByReferenceStartingWith(String prefix);
}

package com.reconciliation.repository;

import com.reconciliation.entity.AutoProcessingModel;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface AutoProcessingModelRepository extends JpaRepository<AutoProcessingModel, Long> {
    
    Optional<AutoProcessingModel> findByModelId(String modelId);
    
    Optional<AutoProcessingModel> findByName(String name);
    
    boolean existsByModelId(String modelId);
    
    boolean existsByName(String name);
    
    // Charger tous les modèles avec leurs règles en une seule requête (optimisation N+1)
    @Query("SELECT DISTINCT m FROM AutoProcessingModel m LEFT JOIN FETCH m.columnProcessingRules ORDER BY m.id")
    List<AutoProcessingModel> findAllWithRules();

    /**
     * Suppression logique d'un modèle (V50) sans passer par l'EntityManager : un
     * remove() propagerait la suppression (cascade + orphanRemoval) aux règles de
     * colonnes, qui doivent rester en base pour la restauration depuis la corbeille.
     * Requête native : l'entreprise est explicite.
     */
    @Modifying
    @Query(value = "UPDATE auto_processing_models SET supprime = 1, supprime_le = NOW(), supprime_par = :auteur"
            + " WHERE id = :id AND entreprise_id = :tenantId AND supprime = 0", nativeQuery = true)
    int supprimerLogiquement(@Param("id") Long id, @Param("tenantId") Long tenantId, @Param("auteur") String auteur);
}

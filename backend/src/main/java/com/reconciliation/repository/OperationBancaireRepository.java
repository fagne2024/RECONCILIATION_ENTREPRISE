package com.reconciliation.repository;

import com.reconciliation.entity.OperationBancaireEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

@Repository
public interface OperationBancaireRepository extends JpaRepository<OperationBancaireEntity, Long> {
    
    // Récupérer toutes les opérations bancaires triées par date décroissante
    @Query("SELECT o FROM OperationBancaireEntity o ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findAllOrderByDateOperationDesc();
    
    // Récupérer les opérations bancaires par pays
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.pays = :pays ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByPaysOrderByDateOperationDesc(@Param("pays") String pays);
    
    // Récupérer les opérations bancaires par plusieurs pays
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.pays IN :paysCodes ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByPaysInOrderByDateOperationDesc(@Param("paysCodes") List<String> paysCodes);
    
    // Récupérer les opérations bancaires par agence
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.agence = :agence ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByAgenceOrderByDateOperationDesc(@Param("agence") String agence);
    
    // Récupérer les opérations bancaires par statut
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.statut = :statut ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByStatutOrderByDateOperationDesc(@Param("statut") String statut);
    
    // Récupérer les opérations bancaires par type d'opération
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.typeOperation = :typeOperation ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByTypeOperationOrderByDateOperationDesc(@Param("typeOperation") String typeOperation);
    
    // Récupérer les opérations bancaires par plage de dates
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.dateOperation BETWEEN :dateDebut AND :dateFin ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByDateOperationBetween(@Param("dateDebut") LocalDateTime dateDebut, 
                                                             @Param("dateFin") LocalDateTime dateFin);
    
    // Récupérer les opérations bancaires par référence
    Optional<OperationBancaireEntity> findByReference(String reference);
    
    // Récupérer les opérations bancaires par ID d'opération liée
    @Query("SELECT o FROM OperationBancaireEntity o WHERE o.operationId = :operationId ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findByOperationId(@Param("operationId") Long operationId);
    
    // Filtrer les opérations bancaires avec plusieurs critères
    @Query("SELECT o FROM OperationBancaireEntity o WHERE " +
           "(:pays IS NULL OR o.pays = :pays) AND " +
           "(:codePays IS NULL OR o.codePays = :codePays) AND " +
           "(:mois IS NULL OR o.mois = :mois) AND " +
           "(:agence IS NULL OR o.agence = :agence) AND " +
           "(:typeOperation IS NULL OR o.typeOperation = :typeOperation) AND " +
           "(:statut IS NULL OR o.statut = :statut) AND " +
           "(:dateDebut IS NULL OR o.dateOperation >= :dateDebut) AND " +
           "(:dateFin IS NULL OR o.dateOperation <= :dateFin) AND " +
           "(:reference IS NULL OR o.reference LIKE %:reference%) " +
           "ORDER BY o.dateOperation DESC")
    List<OperationBancaireEntity> findFilteredOperationsOrderByDateOperationDesc(
            @Param("pays") String pays,
            @Param("codePays") String codePays,
            @Param("mois") String mois,
            @Param("agence") String agence,
            @Param("typeOperation") String typeOperation,
            @Param("statut") String statut,
            @Param("dateDebut") LocalDateTime dateDebut,
            @Param("dateFin") LocalDateTime dateFin,
            @Param("reference") String reference);
    
    // Récupérer les pays distincts
    @Query("SELECT DISTINCT o.pays FROM OperationBancaireEntity o WHERE o.pays IS NOT NULL ORDER BY o.pays")
    List<String> findDistinctPays();
    
    // Récupérer les agences distinctes
    @Query("SELECT DISTINCT o.agence FROM OperationBancaireEntity o WHERE o.agence IS NOT NULL ORDER BY o.agence")
    List<String> findDistinctAgences();
    
    // Récupérer les types d'opération distincts
    @Query("SELECT DISTINCT o.typeOperation FROM OperationBancaireEntity o WHERE o.typeOperation IS NOT NULL ORDER BY o.typeOperation")
    List<String> findDistinctTypesOperation();

    // Banques (colonne bo) distinctes, pour la liste de la colonne « banque corrigée »
    @Query("SELECT DISTINCT o.bo FROM OperationBancaireEntity o WHERE o.bo IS NOT NULL AND o.bo <> '' ORDER BY o.bo")
    List<String> findDistinctBo();

    // Banques (colonne bo) distinctes d'un pays donné
    // Valeurs en majuscules : nom du pays et/ou code pays (pays ou codePays de l'opération)
    @Query("SELECT DISTINCT o.bo FROM OperationBancaireEntity o WHERE o.bo IS NOT NULL AND o.bo <> '' AND (UPPER(o.pays) IN :values OR UPPER(o.codePays) IN :values) ORDER BY o.bo")
    List<String> findDistinctBoByPays(@Param("values") java.util.Collection<String> values);
    
    // Récupérer les statuts distincts
    @Query("SELECT DISTINCT o.statut FROM OperationBancaireEntity o WHERE o.statut IS NOT NULL ORDER BY o.statut")
    List<String> findDistinctStatuts();
// Compter les opérations par agence, date et préfixe de référence
    @Query("SELECT COUNT(o) FROM OperationBancaireEntity o WHERE o.agence = :agence " +
            "AND CAST(o.dateOperation AS DATE) = :date " +
            "AND o.reference LIKE :prefix%")
    long countByAgenceAndDateOperationStartingWithAndReferenceStartingWith(
            @Param("agence") String agence,
            @Param("date") String date,
            @Param("prefix") String prefix);
    /**
     * References deja enregistrees commencant par ce prefixe (compteur des references generees).
     */
    List<OperationBancaireEntity> findByReferenceStartingWith(String prefix);

    List<OperationBancaireEntity> findByDedupKeyIn(java.util.Collection<String> dedupKeys);

    /**
     * Clés de dédoublonnage déjà connues, lignes supprimées (corbeille, V50)
     * comprises : un réimport les considère comme des doublons au lieu de les
     * recréer. Requête native : l'entreprise est explicite.
     */
    @Query(value = "SELECT dedup_key FROM operation_bancaire WHERE entreprise_id = :tenantId AND dedup_key IN (:keys)", nativeQuery = true)
    List<String> findDedupKeysInclusSupprimees(@Param("tenantId") Long tenantId, @Param("keys") java.util.Collection<String> keys);

    /** Opérations dont la référence figure dans la liste (contrôle de doublon à l'import). */
    List<OperationBancaireEntity> findByReferenceIn(java.util.Collection<String> references);
}

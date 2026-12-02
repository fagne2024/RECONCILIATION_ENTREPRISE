package com.reconciliation.repository;

import com.reconciliation.entity.CompteEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface CompteRepository extends JpaRepository<CompteEntity, Long> {
    
    Optional<CompteEntity> findByNumeroCompte(String numeroCompte);

    /**
     * Restaure le compte supprimé (corbeille, V50) qui porte ce numéro. Sert aux
     * créations automatiques de comptes (import d'opérations, résumés agences) :
     * le numéro reste pris par la ligne supprimée, la recréer échouerait.
     * Requête native : l'entreprise est explicite.
     */
    @Modifying
    @Query(value = "UPDATE compte SET supprime = 0, supprime_le = NULL, supprime_par = NULL"
            + " WHERE entreprise_id = :tenantId AND numero_compte = :numeroCompte AND supprime = 1", nativeQuery = true)
    int restaurerParNumero(@Param("tenantId") Long tenantId, @Param("numeroCompte") String numeroCompte);

    /** Comptes de numéros donnés (déduction du pays des lignes du suivi compense OP). */
    List<CompteEntity> findByNumeroCompteIn(Collection<String> numeros);
    
    List<CompteEntity> findByPays(String pays);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.pays IN :paysCodes")
    List<CompteEntity> findByPaysIn(@Param("paysCodes") List<String> paysCodes);
    
    List<CompteEntity> findByCodeProprietaire(String codeProprietaire);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.solde > :soldeMin")
    List<CompteEntity> findBySoldeSuperieurA(@Param("soldeMin") Double soldeMin);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.dateDerniereMaj >= :dateDebut")
    List<CompteEntity> findByDateDerniereMajApres(@Param("dateDebut") String dateDebut);
    
    @Query("SELECT DISTINCT c.pays FROM CompteEntity c WHERE c.pays IS NOT NULL AND c.pays != '' ORDER BY c.pays")
    List<String> findDistinctPays();
    
    @Query("SELECT DISTINCT c.codeProprietaire FROM CompteEntity c WHERE c.codeProprietaire IS NOT NULL AND c.codeProprietaire != '' ORDER BY c.codeProprietaire")
    List<String> findDistinctCodeProprietaire();
    
    /**
     * Récupère les comptes qui commencent par une agence spécifique
     */
    @Query("SELECT c FROM CompteEntity c WHERE c.numeroCompte LIKE CONCAT(:agency, '_%') ORDER BY c.numeroCompte")
    List<CompteEntity> findByAgency(@Param("agency") String agency);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.numeroCompte LIKE CONCAT(:agency, '_%') AND c.pays IN :paysCodes ORDER BY c.numeroCompte")
    List<CompteEntity> findByAgencyAndPaysIn(@Param("agency") String agency, @Param("paysCodes") List<String> paysCodes);
    
    /**
     * Récupère les comptes qui contiennent un service spécifique
     */
    @Query("SELECT c FROM CompteEntity c WHERE c.numeroCompte = :service ORDER BY c.numeroCompte")
    List<CompteEntity> findByService(@Param("service") String service);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.numeroCompte = :service AND c.pays IN :paysCodes ORDER BY c.numeroCompte")
    List<CompteEntity> findByServiceAndPaysIn(@Param("service") String service, @Param("paysCodes") List<String> paysCodes);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.codeProprietaire = :codeProprietaire AND c.pays IN :paysCodes")
    List<CompteEntity> findByCodeProprietaireAndPaysIn(@Param("codeProprietaire") String codeProprietaire, @Param("paysCodes") List<String> paysCodes);
    
    @Query("SELECT c FROM CompteEntity c WHERE c.solde > :soldeMin AND c.pays IN :paysCodes")
    List<CompteEntity> findBySoldeSuperieurAAndPaysIn(@Param("soldeMin") Double soldeMin, @Param("paysCodes") List<String> paysCodes);
    
    @Query("SELECT c FROM CompteEntity c WHERE LOWER(c.categorie) IN :categories")
    List<CompteEntity> findByCategorieInIgnoreCase(@Param("categories") Collection<String> categories);

    boolean existsByNumeroCompte(String numeroCompte);
} 
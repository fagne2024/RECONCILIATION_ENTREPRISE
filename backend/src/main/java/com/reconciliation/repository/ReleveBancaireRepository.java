package com.reconciliation.repository;

import com.reconciliation.entity.ReleveBancaireEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.repository.query.Param;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;

@Repository
public interface ReleveBancaireRepository extends JpaRepository<ReleveBancaireEntity, Long> {

    /** Dernier relevé d'un compte avec une banque (complète un relevé chargé depuis SharePoint). */
    java.util.Optional<ReleveBancaireEntity> findFirstByNumeroCompteAndBanqueIsNotNullOrderByDateComptableDescIdDesc(String numeroCompte);

    /** Dernier relevé d'un compte avec un nom de compte. */
    java.util.Optional<ReleveBancaireEntity> findFirstByNumeroCompteAndNomCompteIsNotNullOrderByDateComptableDescIdDesc(String numeroCompte);
    List<ReleveBancaireEntity> findByNumeroCompteAndDateComptableAndDateValeurAndLibelle(
            String numeroCompte,
            LocalDate dateComptable,
            LocalDate dateValeur,
            String libelle
    );

    List<ReleveBancaireEntity> findByDedupKeyIn(Set<String> dedupKeys);

    /**
     * Clés de dédoublonnage déjà connues, lignes supprimées (corbeille, V50)
     * comprises : un réimport les considère comme des doublons au lieu de les
     * recréer. Requête native : l'entreprise est explicite.
     */
    @Query(value = "SELECT dedup_key FROM releve_bancaire WHERE entreprise_id = :tenantId AND dedup_key IN (:keys)", nativeQuery = true)
    List<String> findDedupKeysInclusSupprimees(@Param("tenantId") Long tenantId, @Param("keys") java.util.Collection<String> keys);

    /** Libellés déjà enregistrés (contrôle de doublon sur le libellé à l'import). */
    @org.springframework.data.jpa.repository.Query("SELECT r.libelle FROM ReleveBancaireEntity r WHERE r.libelle IS NOT NULL")
    List<String> findAllLibelles();

    /** Combinaisons distinctes pays / banque / numéro / nom de compte déjà enregistrées (pop-up d'import). */
    @org.springframework.data.jpa.repository.Query("SELECT DISTINCT r.pays, r.banque, r.numeroCompte, r.nomCompte FROM ReleveBancaireEntity r")
    List<Object[]> findDistinctComptes();
}



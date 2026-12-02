package com.reconciliation.repository;

import com.reconciliation.entity.UserEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.data.repository.query.Param;
import java.util.Optional;
import java.util.List;

public interface UserRepository extends JpaRepository<UserEntity, Long> {
    Optional<UserEntity> findByUsername(String username);

    @Query("SELECT u.entrepriseId FROM UserEntity u WHERE u.username = :username")
    Optional<Long> findEntrepriseIdByUsername(@Param("username") String username);

    @Query("SELECT u.entrepriseId FROM UserEntity u WHERE u.email = :email")
    Optional<Long> findEntrepriseIdByEmail(@Param("email") String email);

    Optional<UserEntity> findByEmail(String email);
    List<UserEntity> findByProfilId(Long profilId);
    Optional<UserEntity> findFirstByEntrepriseIdIsNull();
    List<UserEntity> findByEntrepriseId(Long entrepriseId);

    /**
     * Suppression PHYSIQUE, réservée à l'annulation d'une création qui n'a pas
     * abouti (e-mail du mot de passe non envoyé) : une suppression logique
     * laisserait l'identifiant pris par un compte fantôme dans la corbeille.
     */
    @Modifying
    @Transactional
    @Query(value = "DELETE FROM `user` WHERE id = :id AND entreprise_id = :tenantId", nativeQuery = true)
    int supprimerDefinitivement(@Param("id") Long id, @Param("tenantId") Long tenantId);
}

package com.reconciliation.repository;

import com.reconciliation.entity.UserPaysEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

public interface UserPaysRepository extends JpaRepository<UserPaysEntity, Long> {

    /** Pays attribués directement à un utilisateur. */
    List<UserPaysEntity> findByUserId(Long userId);

    @Modifying
    @Transactional
    void deleteByUserId(Long userId);

    /** Retire un pays de tous les utilisateurs (suppression du pays). */
    @Modifying
    @Transactional
    void deleteByPaysId(Long paysId);
}

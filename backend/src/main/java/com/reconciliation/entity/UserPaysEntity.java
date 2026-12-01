package com.reconciliation.entity;

import jakarta.persistence.*;

/**
 * Pays visibles par un utilisateur en plus de ceux de son profil (vue pays = union des deux ;
 * GNL = tous les pays).
 */
@Entity
@EntityListeners(com.reconciliation.tenant.TenantGuardEntityListener.class)
@Table(name = "user_pays", uniqueConstraints = {
        @UniqueConstraint(name = "uk_user_pays", columnNames = {"user_id", "pays_id"})
})
public class UserPaysEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Entreprise proprietaire (isolation multi-entreprise, colonne technique). */
    @org.hibernate.annotations.TenantId
    @Column(name = "entreprise_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnore
    private Long entrepriseId;

    @Column(name = "user_id", nullable = false)
    private Long userId;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "pays_id", nullable = false)
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties({"profilPays"})
    private PaysEntity pays;

    public UserPaysEntity() {}

    public UserPaysEntity(Long userId, PaysEntity pays) {
        this.userId = userId;
        this.pays = pays;
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public Long getEntrepriseId() { return entrepriseId; }
    public void setEntrepriseId(Long entrepriseId) { this.entrepriseId = entrepriseId; }
    public Long getUserId() { return userId; }
    public void setUserId(Long userId) { this.userId = userId; }
    public PaysEntity getPays() { return pays; }
    public void setPays(PaysEntity pays) { this.pays = pays; }
}

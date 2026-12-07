package com.reconciliation.corbeille;

import com.reconciliation.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.cache.CacheManager;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

/**
 * SQL natif de la corbeille sur H2 (mode MySQL) : cloisonnement par entreprise,
 * liste, recherche, restauration avec parents et sous-nœuds, conflit de clé.
 */
class CorbeilleServiceTest {

    private static final long ENTREPRISE = 7L;
    private static final long AUTRE_ENTREPRISE = 8L;

    private JdbcTemplate jdbc;
    private CorbeilleService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        DriverManagerDataSource ds = new DriverManagerDataSource(
                "jdbc:h2:mem:corbeille_" + UUID.randomUUID() + ";MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1");
        jdbc = new JdbcTemplate(ds);
        // Une table minimale par type, avec les colonnes que la corbeille utilise.
        for (CorbeilleType type : CorbeilleType.values()) {
            Set<String> colonnes = new LinkedHashSet<>(type.colonnes());
            type.dependances().forEach(d -> colonnes.add(d.colonne()));
            colonnes.addAll(type.cleUnicite());
            if (type.colonneParent() != null) colonnes.add(type.colonneParent());
            StringBuilder ddl = new StringBuilder("CREATE TABLE `" + type.table() + "` (id BIGINT PRIMARY KEY, "
                    + "entreprise_id BIGINT NOT NULL, supprime TINYINT NOT NULL DEFAULT 0, "
                    + "supprime_le TIMESTAMP NULL, supprime_par VARCHAR(100) NULL");
            for (String c : colonnes) {
                ddl.append(", `").append(c).append("` ").append(estReferenceId(type, c) ? "BIGINT" : "VARCHAR(255)");
            }
            jdbc.execute(ddl.append(")").toString());
        }
        service = new CorbeilleService(jdbc, (ObjectProvider<CacheManager>) mock(ObjectProvider.class));
        TenantContext.set(ENTREPRISE);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
    }

    private static boolean estReferenceId(CorbeilleType type, String colonne) {
        return colonne.equals(type.colonneParent())
                || type.dependances().stream().anyMatch(d -> d.colonne().equals(colonne) && d.colonneCible().equals("id"));
    }

    private void compte(long id, long entreprise, boolean supprime, String numero) {
        jdbc.update("INSERT INTO compte (id, entreprise_id, supprime, supprime_le, supprime_par, numero_compte) VALUES (?, ?, ?, ?, ?, ?)",
                id, entreprise, supprime ? 1 : 0, supprime ? java.sql.Timestamp.valueOf("2026-12-01 10:00:00") : null,
                supprime ? "alice" : null, numero);
    }

    private void operation(long id, long entreprise, boolean supprime, Long compteId, String quand) {
        jdbc.update("INSERT INTO operation (id, entreprise_id, supprime, supprime_le, supprime_par, compte_id, reference) VALUES (?, ?, ?, ?, ?, ?, ?)",
                id, entreprise, supprime ? 1 : 0, supprime ? java.sql.Timestamp.valueOf(quand) : null,
                supprime ? "bob" : null, compteId, "REF-" + id);
    }

    private void noeud(long id, Long parentId, boolean supprime) {
        jdbc.update("INSERT INTO sop_node (id, entreprise_id, supprime, parent_id, node_id, label) VALUES (?, ?, ?, ?, ?, ?)",
                id, ENTREPRISE, supprime ? 1 : 0, parentId, "n" + id, "Nœud " + id);
    }

    private int supprime(String table, long id) {
        return jdbc.queryForObject("SELECT supprime FROM `" + table + "` WHERE id = ?", Integer.class, id);
    }

    @Test
    void listeUniquementLesLignesSupprimeesDeLEntrepriseLesPlusRecentesDabord() {
        operation(1, ENTREPRISE, true, null, "2026-12-01 08:00:00");
        operation(2, ENTREPRISE, true, null, "2026-12-02 08:00:00");
        operation(3, ENTREPRISE, false, null, null);
        operation(4, AUTRE_ENTREPRISE, true, null, "2026-12-02 09:00:00");

        CorbeilleService.PageCorbeille page = service.liste(CorbeilleType.OPERATION, 0, 50, null);

        assertThat(page.total()).isEqualTo(2);
        assertThat(page.lignes()).extracting(CorbeilleService.LigneSupprimee::id).containsExactly(2L, 1L);
        assertThat(page.lignes().get(0).supprimePar()).isEqualTo("bob");
        assertThat(page.lignes().get(0).supprimeLe()).startsWith("2026-12-02T08:00");
        assertThat(page.lignes().get(0).valeurs()).containsEntry("reference", "REF-2");
    }

    @Test
    void rechercheSurLesColonnesAffichees() {
        operation(1, ENTREPRISE, true, null, "2026-12-01 08:00:00");
        operation(2, ENTREPRISE, true, null, "2026-12-02 08:00:00");

        CorbeilleService.PageCorbeille page = service.liste(CorbeilleType.OPERATION, 0, 50, "REF-1");

        assertThat(page.lignes()).extracting(CorbeilleService.LigneSupprimee::id).containsExactly(1L);
    }

    @Test
    void resumeCompteLesLignesSupprimeesParType() {
        operation(1, ENTREPRISE, true, null, "2026-12-01 08:00:00");
        operation(2, AUTRE_ENTREPRISE, true, null, "2026-12-01 08:00:00");
        compte(1, ENTREPRISE, false, "C1");

        Map<String, Long> nombres = new HashMap<>();
        service.resume().forEach(r -> nombres.put(r.code(), r.nombre()));

        assertThat(nombres).hasSize(CorbeilleType.values().length);
        assertThat(nombres).containsEntry("operation", 1L).containsEntry("compte", 0L);
    }

    @Test
    void restaurerUneOperationRestaureAussiSonCompteSupprime() {
        compte(10, ENTREPRISE, true, "C10");
        operation(1, ENTREPRISE, true, 10L, "2026-12-01 08:00:00");

        int restaurees = service.restaurer(CorbeilleType.OPERATION, List.of(1L));

        assertThat(restaurees).isEqualTo(2);
        assertThat(supprime("operation", 1)).isZero();
        assertThat(supprime("compte", 10)).isZero();
        assertThat(jdbc.queryForObject("SELECT supprime_par FROM compte WHERE id = 10", String.class)).isNull();
    }

    @Test
    void unNoeudRevientAvecSesAncetresEtSesSousNoeudsMaisPasSesFreres() {
        noeud(1, null, true);   // racine supprimée
        noeud(2, 1L, true);     // nœud restauré
        noeud(3, 2L, true);     // sous-nœud
        noeud(4, 3L, true);     // petit sous-nœud
        noeud(5, 1L, true);     // frère

        int restaurees = service.restaurer(CorbeilleType.SOP_NOEUD, List.of(2L));

        assertThat(restaurees).isEqualTo(4);
        assertThat(supprime("sop_node", 1)).isZero();
        assertThat(supprime("sop_node", 3)).isZero();
        assertThat(supprime("sop_node", 4)).isZero();
        assertThat(supprime("sop_node", 5)).isEqualTo(1);
    }

    @Test
    void restaurationRefuseeSiUnDocumentActifALaMemeCle() {
        jdbc.update("INSERT INTO sop_document (id, entreprise_id, supprime, node_id, option_type, file_name) VALUES (1, ?, 1, 'n1', 'PDF', 'ancien.pdf')", ENTREPRISE);
        jdbc.update("INSERT INTO sop_document (id, entreprise_id, supprime, node_id, option_type, file_name) VALUES (2, ?, 0, 'n1', 'PDF', 'nouveau.pdf')", ENTREPRISE);

        assertThatThrownBy(() -> service.restaurer(CorbeilleType.SOP_DOCUMENT, List.of(1L)))
                .isInstanceOf(CorbeilleService.ConflitRestaurationException.class);
        assertThat(supprime("sop_document", 1)).isEqualTo(1);
    }

    @Test
    void uneLigneDUneAutreEntrepriseNEstNiRestaureeNiSonParent() {
        compte(10, AUTRE_ENTREPRISE, true, "C10");
        operation(1, AUTRE_ENTREPRISE, true, 10L, "2026-12-01 08:00:00");

        assertThat(service.restaurer(CorbeilleType.OPERATION, List.of(1L))).isZero();
        assertThat(supprime("operation", 1)).isEqualTo(1);
        assertThat(supprime("compte", 10)).isEqualTo(1);
    }

    @Test
    void leParentDUneAutreEntrepriseNEstPasRestaure() {
        compte(10, AUTRE_ENTREPRISE, true, "C10");
        operation(1, ENTREPRISE, true, 10L, "2026-12-01 08:00:00");

        assertThat(service.restaurer(CorbeilleType.OPERATION, List.of(1L))).isEqualTo(1);
        assertThat(supprime("compte", 10)).isEqualTo(1);
    }

    @Test
    void sansEntrepriseCouranteRienNEstAccessible() {
        TenantContext.clear();
        assertThatThrownBy(() -> service.resume()).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> service.restaurer(CorbeilleType.OPERATION, List.of(1L))).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void demandeVideRefusee() {
        assertThatThrownBy(() -> service.restaurer(CorbeilleType.OPERATION, List.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // --- Suppression définitive -------------------------------------------------

    private long nombre(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM `" + table + "`", Long.class);
    }

    @Test
    void supprimeDefinitivementSeulementLesLignesDeLaCorbeilleDeLEntreprise() {
        operation(1, ENTREPRISE, true, null, "2026-12-01 10:00:00");
        operation(2, ENTREPRISE, false, null, "2026-12-01 10:00:00");      // active : intouchable
        operation(3, AUTRE_ENTREPRISE, true, null, "2026-12-01 10:00:00"); // autre entreprise

        int n = service.supprimerDefinitivement(CorbeilleType.OPERATION, List.of(1L, 2L, 3L), false, "admin");

        assertThat(n).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT id FROM operation ORDER BY id", Long.class)).containsExactly(2L, 3L);
    }

    @Test
    void viderSupprimeToutLeTypeDeLEntreprise() {
        operation(1, ENTREPRISE, true, null, "2026-12-01 10:00:00");
        operation(2, ENTREPRISE, true, null, "2026-12-01 10:00:00");
        operation(3, ENTREPRISE, false, null, "2026-12-01 10:00:00");
        operation(4, AUTRE_ENTREPRISE, true, null, "2026-12-01 10:00:00");

        assertThat(service.supprimerDefinitivement(CorbeilleType.OPERATION, null, true, "admin")).isEqualTo(2);
        assertThat(jdbc.queryForList("SELECT id FROM operation ORDER BY id", Long.class)).containsExactly(3L, 4L);
    }

    @Test
    void arbreSupprimeLesSousNoeudsDAbord() {
        jdbc.execute("ALTER TABLE sop_node ADD CONSTRAINT fk_parent FOREIGN KEY (parent_id) REFERENCES sop_node (id)");
        noeud(1, null, true);
        noeud(2, 1L, true);
        noeud(3, 2L, true);

        assertThat(service.supprimerDefinitivement(CorbeilleType.SOP_NOEUD, List.of(1L), false, "admin")).isEqualTo(3);
        assertThat(nombre("sop_node")).isZero();
    }

    @Test
    void refuseToutSiUneLigneEstEncoreReferencee() {
        jdbc.execute("ALTER TABLE operation ADD CONSTRAINT fk_compte FOREIGN KEY (compte_id) REFERENCES compte (id)");
        compte(10, ENTREPRISE, true, "C-10");
        compte(11, ENTREPRISE, true, "C-11");
        operation(1, ENTREPRISE, false, 10L, "2026-12-01 10:00:00");

        assertThatThrownBy(() -> service.supprimerDefinitivement(CorbeilleType.COMPTE, List.of(11L, 10L), false, "admin"))
                .isInstanceOf(CorbeilleService.ConflitSuppressionException.class)
                .hasMessageContaining("d'autres données utilisent encore");
    }

    @Test
    void refuseUneDemandeVide() {
        assertThatThrownBy(() -> service.supprimerDefinitivement(CorbeilleType.OPERATION, List.of(), false, "admin"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}

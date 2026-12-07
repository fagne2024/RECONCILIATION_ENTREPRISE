package com.reconciliation.corbeille;

import com.reconciliation.tenant.TenantContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Corbeille de l'entreprise : liste et restauration des données métier en
 * suppression logique ({@link CorbeilleType}).
 *
 * <p>Les lignes supprimées sont invisibles pour JPA ({@code @SQLRestriction}) :
 * tout passe ici en SQL natif. Les noms de table et de colonne viennent
 * exclusivement du registre (jamais de la requête HTTP) ; les valeurs sont liées.
 * Chaque requête porte {@code entreprise_id = <entreprise courante>} : le filtre
 * multi-entreprise d'Hibernate ne s'applique pas au SQL natif.</p>
 */
@Service
public class CorbeilleService {

    private static final Logger log = LoggerFactory.getLogger(CorbeilleService.class);

    static final int TAILLE_PAGE_MAX = 200;
    static final int RESTAURATION_MAX = 1000;

    private final JdbcTemplate jdbcTemplate;
    private final ObjectProvider<CacheManager> cacheManager;

    public CorbeilleService(JdbcTemplate jdbcTemplate, ObjectProvider<CacheManager> cacheManager) {
        this.jdbcTemplate = jdbcTemplate;
        this.cacheManager = cacheManager;
    }

    /** Résumé d'un type : code, groupe, colonnes affichées et nombre de lignes supprimées. */
    public record TypeResume(String code, String groupe, List<String> colonnes, long nombre) {}

    /** Ligne de la corbeille : identifiant, date et auteur de suppression, colonnes d'identification. */
    public record LigneSupprimee(long id, String supprimeLe, String supprimePar, Map<String, Object> valeurs) {}

    public record PageCorbeille(String type, List<String> colonnes, long total, int page, int taille,
                                List<LigneSupprimee> lignes) {}

    /** Suppression définitive refusée : d'autres données référencent encore la ligne. */
    public static class ConflitSuppressionException extends RuntimeException {
        public ConflitSuppressionException(String message) { super(message); }
    }

    /** Restauration refusée : une ligne active porte déjà la même clé métier. */
    public static class ConflitRestaurationException extends RuntimeException {
        public ConflitRestaurationException(String message) { super(message); }
    }

    public List<TypeResume> resume() {
        Long entrepriseId = entrepriseCourante();
        List<TypeResume> resultat = new ArrayList<>();
        for (CorbeilleType type : CorbeilleType.values()) {
            Long nombre = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM `" + type.table() + "` WHERE entreprise_id = ? AND supprime = 1",
                    Long.class, entrepriseId);
            resultat.add(new TypeResume(type.code(), type.groupe().name(), type.colonnes(), nombre == null ? 0 : nombre));
        }
        return resultat;
    }

    public PageCorbeille liste(CorbeilleType type, int page, int taille, String recherche) {
        Long entrepriseId = entrepriseCourante();
        int pageSure = Math.max(page, 0);
        int tailleSure = Math.min(Math.max(taille, 1), TAILLE_PAGE_MAX);

        StringBuilder where = new StringBuilder(" WHERE entreprise_id = ? AND supprime = 1");
        List<Object> params = new ArrayList<>();
        params.add(entrepriseId);
        String motif = recherche == null ? "" : recherche.trim();
        if (!motif.isEmpty()) {
            String like = "%" + motif.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
            List<String> champs = new ArrayList<>(type.colonnes());
            champs.add("supprime_par");
            where.append(" AND (")
                 .append(champs.stream().map(c -> "CAST(`" + c + "` AS CHAR(1000)) LIKE ?").collect(Collectors.joining(" OR ")))
                 .append(")");
            champs.forEach(c -> params.add(like));
        }

        String from = " FROM `" + type.table() + "`" + where;
        Long total = jdbcTemplate.queryForObject("SELECT COUNT(*)" + from, Long.class, params.toArray());

        String colonnes = type.colonnes().stream().map(c -> "`" + c + "`").collect(Collectors.joining(", "));
        List<Object> paramsPage = new ArrayList<>(params);
        paramsPage.add(tailleSure);
        paramsPage.add((long) pageSure * tailleSure);
        List<LigneSupprimee> lignes = jdbcTemplate.query(
                "SELECT id, supprime_le, supprime_par, " + colonnes + from
                        + " ORDER BY supprime_le DESC, id DESC LIMIT ? OFFSET ?",
                (rs, i) -> {
                    Map<String, Object> valeurs = new LinkedHashMap<>();
                    for (String c : type.colonnes()) {
                        valeurs.put(c, versJson(rs.getObject(c)));
                    }
                    Object le = versJson(rs.getObject("supprime_le"));
                    return new LigneSupprimee(rs.getLong("id"), le == null ? null : le.toString(),
                            rs.getString("supprime_par"), valeurs);
                },
                paramsPage.toArray());

        return new PageCorbeille(type.code(), type.colonnes(), total == null ? 0 : total, pageSure, tailleSure, lignes);
    }

    /**
     * Restaure les lignes demandées, avec leurs parents supprimés (compte d'une
     * opération, profil d'un utilisateur, nœud d'un document…) et, pour un arbre,
     * les sous-nœuds supprimés. Tout ou rien : un conflit annule la restauration.
     *
     * @return nombre total de lignes restaurées (dépendances comprises)
     */
    @Transactional
    public int restaurer(CorbeilleType type, List<Long> ids) {
        Long entrepriseId = entrepriseCourante();
        Set<Long> demandes = ids == null ? Set.of() : new LinkedHashSet<>(ids);
        demandes.remove(null);
        if (demandes.isEmpty()) {
            throw new IllegalArgumentException("Aucune ligne à restaurer.");
        }
        if (demandes.size() > RESTAURATION_MAX) {
            throw new IllegalArgumentException("Au plus " + RESTAURATION_MAX + " lignes par restauration.");
        }
        Set<String> visites = new HashSet<>();
        int restaurees = 0;
        for (Long id : demandes) {
            restaurees += restaurerLigne(type, id, entrepriseId, visites, true);
        }
        if (restaurees > 0) {
            viderCaches();
            log.info("Corbeille : {} ligne(s) restaurée(s) depuis {} (entreprise {}, {} demandée(s))",
                    restaurees, type.code(), entrepriseId, demandes.size());
        }
        return restaurees;
    }

    private int restaurerLigne(CorbeilleType type, Long id, Long entrepriseId, Set<String> visites, boolean avecDescendants) {
        if (!visites.add(type.code() + ":" + id)) {
            return 0;
        }
        Set<String> utiles = new LinkedHashSet<>();
        type.dependances().forEach(d -> utiles.add(d.colonne()));
        utiles.addAll(type.cleUnicite());
        String select = utiles.isEmpty() ? "id"
                : "id, " + utiles.stream().map(c -> "`" + c + "`").collect(Collectors.joining(", "));
        List<Map<String, Object>> lignes = jdbcTemplate.queryForList(
                "SELECT " + select + " FROM `" + type.table() + "` WHERE id = ? AND entreprise_id = ? AND supprime = 1",
                id, entrepriseId);
        if (lignes.isEmpty()) {
            return 0;
        }
        Map<String, Object> ligne = lignes.get(0);
        verifierUnicite(type, ligne, entrepriseId);

        int restaurees = jdbcTemplate.update(
                "UPDATE `" + type.table() + "` SET supprime = 0, supprime_le = NULL, supprime_par = NULL"
                        + " WHERE id = ? AND entreprise_id = ? AND supprime = 1",
                id, entrepriseId);

        // Parents supprimés : sans eux la ligne restaurée pointerait vers une ligne invisible.
        for (CorbeilleType.Dependance dependance : type.dependances()) {
            Object valeur = ligne.get(dependance.colonne());
            if (valeur == null) continue;
            CorbeilleType cible = CorbeilleType.parCode(dependance.typeCode()).orElseThrow();
            List<Long> parents = jdbcTemplate.queryForList(
                    "SELECT id FROM `" + cible.table() + "` WHERE `" + dependance.colonneCible() + "` = ?"
                            + " AND entreprise_id = ? AND supprime = 1",
                    Long.class, valeur, entrepriseId);
            for (Long parentId : parents) {
                restaurees += restaurerLigne(cible, parentId, entrepriseId, visites, false);
            }
        }

        // Arbre : un nœud revient avec ses sous-nœuds supprimés.
        if (avecDescendants && type.colonneParent() != null) {
            List<Long> enfants = jdbcTemplate.queryForList(
                    "SELECT id FROM `" + type.table() + "` WHERE `" + type.colonneParent() + "` = ?"
                            + " AND entreprise_id = ? AND supprime = 1",
                    Long.class, id, entrepriseId);
            for (Long enfantId : enfants) {
                restaurees += restaurerLigne(type, enfantId, entrepriseId, visites, true);
            }
        }
        return restaurees;
    }

    /**
     * Supprime définitivement des lignes de la corbeille (DELETE physique, irréversible). Seules les
     * lignes déjà supprimées ({@code supprime = 1}) de l'entreprise courante sont concernées. Arbre
     * (nœuds SOP / guides) : les sous-nœuds supprimés partent avec le nœud, du plus profond au plus haut.
     * Tout ou rien : si une autre donnée référence encore une ligne (clé étrangère), rien n'est supprimé.
     *
     * @param ids  lignes demandées ; ignoré si {@code tout}
     * @param tout toutes les lignes supprimées de ce type (« Vider »)
     * @return nombre de lignes supprimées définitivement
     */
    @Transactional
    public int supprimerDefinitivement(CorbeilleType type, List<Long> ids, boolean tout, String auteur) {
        Long entrepriseId = entrepriseCourante();
        List<Long> cibles;
        if (tout) {
            cibles = jdbcTemplate.queryForList(
                    "SELECT id FROM `" + type.table() + "` WHERE entreprise_id = ? AND supprime = 1",
                    Long.class, entrepriseId);
        } else {
            Set<Long> demandes = ids == null ? new LinkedHashSet<>() : new LinkedHashSet<>(ids);
            demandes.remove(null);
            if (demandes.isEmpty()) {
                throw new IllegalArgumentException("Aucune ligne à supprimer.");
            }
            if (demandes.size() > RESTAURATION_MAX) {
                throw new IllegalArgumentException("Au plus " + RESTAURATION_MAX + " lignes par suppression.");
            }
            cibles = new ArrayList<>(demandes);
        }
        if (cibles.isEmpty()) return 0;

        int supprimees;
        try {
            supprimees = type.colonneParent() != null
                    ? supprimerArbre(type, cibles, entrepriseId)
                    : supprimerParLots(type, cibles, entrepriseId);
        } catch (org.springframework.dao.DataIntegrityViolationException e) {
            throw new ConflitSuppressionException(
                    "Suppression définitive impossible : d'autres données utilisent encore "
                            + (cibles.size() > 1 ? "une de ces lignes" : "cette ligne")
                            + " (ex. opérations rattachées à un compte, utilisateurs d'un profil)."
                            + " Supprimez-les d'abord ou laissez la ligne dans la corbeille.");
        }
        if (supprimees > 0) {
            log.info("Corbeille : {} ligne(s) de {} supprimée(s) définitivement par {} (entreprise {}{})",
                    supprimees, type.code(), auteur, entrepriseId, tout ? ", corbeille vidée" : "");
        }
        return supprimees;
    }

    private int supprimerParLots(CorbeilleType type, List<Long> ids, Long entrepriseId) {
        int supprimees = 0;
        for (int i = 0; i < ids.size(); i += 500) {
            List<Long> lot = ids.subList(i, Math.min(i + 500, ids.size()));
            String marques = lot.stream().map(x -> "?").collect(Collectors.joining(", "));
            List<Object> params = new ArrayList<>(lot);
            params.add(entrepriseId);
            supprimees += jdbcTemplate.update(
                    "DELETE FROM `" + type.table() + "` WHERE id IN (" + marques + ") AND entreprise_id = ? AND supprime = 1",
                    params.toArray());
        }
        return supprimees;
    }

    /** Arbre : chaque nœud après ses sous-nœuds supprimés (la clé étrangère parent_id l'exige). */
    private int supprimerArbre(CorbeilleType type, List<Long> ids, Long entrepriseId) {
        List<Long> ordre = new ArrayList<>();
        Set<Long> vus = new HashSet<>();
        for (Long id : ids) {
            descendantsDabord(type, id, entrepriseId, vus, ordre);
        }
        int supprimees = 0;
        for (Long id : ordre) {
            supprimees += jdbcTemplate.update(
                    "DELETE FROM `" + type.table() + "` WHERE id = ? AND entreprise_id = ? AND supprime = 1",
                    id, entrepriseId);
        }
        return supprimees;
    }

    private void descendantsDabord(CorbeilleType type, Long id, Long entrepriseId, Set<Long> vus, List<Long> ordre) {
        if (!vus.add(id)) return;
        List<Long> enfants = jdbcTemplate.queryForList(
                "SELECT id FROM `" + type.table() + "` WHERE `" + type.colonneParent() + "` = ?"
                        + " AND entreprise_id = ? AND supprime = 1",
                Long.class, id, entrepriseId);
        for (Long enfant : enfants) {
            descendantsDabord(type, enfant, entrepriseId, vus, ordre);
        }
        ordre.add(id);
    }

    private void verifierUnicite(CorbeilleType type, Map<String, Object> ligne, Long entrepriseId) {
        if (type.cleUnicite().isEmpty()) return;
        List<Object> params = new ArrayList<>();
        params.add(entrepriseId);
        StringBuilder sql = new StringBuilder("SELECT COUNT(*) FROM `" + type.table() + "` WHERE entreprise_id = ? AND supprime = 0");
        for (String c : type.cleUnicite()) {
            Object valeur = ligne.get(c);
            if (valeur == null) {
                sql.append(" AND `").append(c).append("` IS NULL");
            } else {
                sql.append(" AND `").append(c).append("` = ?");
                params.add(valeur);
            }
        }
        Long actives = jdbcTemplate.queryForObject(sql.toString(), Long.class, params.toArray());
        if (actives != null && actives > 0) {
            String cle = type.cleUnicite().stream().map(c -> c + " = " + ligne.get(c)).collect(Collectors.joining(", "));
            throw new ConflitRestaurationException(
                    "Restauration impossible : une ligne active existe déjà avec la même clé (" + cle
                            + "). Supprimez-la ou modifiez-la avant de restaurer.");
        }
    }

    private void viderCaches() {
        CacheManager manager = cacheManager.getIfAvailable();
        if (manager == null) return;
        for (String nom : manager.getCacheNames()) {
            Cache cache = manager.getCache(nom);
            if (cache != null) cache.clear();
        }
    }

    private static Long entrepriseCourante() {
        if (!TenantContext.isSet()) {
            throw new IllegalStateException("Aucun contexte entreprise pour la corbeille.");
        }
        return TenantContext.get();
    }

    /** Dates en texte ISO (Jackson sérialiserait un Timestamp en millisecondes), binaires écartés. */
    static Object versJson(Object valeur) {
        if (valeur instanceof java.sql.Timestamp ts) return ts.toLocalDateTime().toString();
        if (valeur instanceof java.sql.Date d) return d.toLocalDate().toString();
        if (valeur instanceof java.sql.Time t) return t.toLocalTime().toString();
        if (valeur instanceof java.time.temporal.TemporalAccessor ta) return ta.toString();
        if (valeur instanceof byte[]) return null;
        return valeur;
    }
}

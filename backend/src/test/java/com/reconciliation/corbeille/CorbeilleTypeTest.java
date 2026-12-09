package com.reconciliation.corbeille;

import jakarta.persistence.Entity;
import org.hibernate.annotations.SQLDelete;
import org.hibernate.annotations.SQLRestriction;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.core.type.filter.AnnotationTypeFilter;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Garde-fou du registre de la corbeille : entités annotées, migration V50 et
 * colonnes affichées doivent rester alignés (une colonne inconnue ferait échouer
 * la corbeille en SQL à l'exécution).
 */
class CorbeilleTypeTest {

    private static final Map<String, StringBuilder> SCHEMA = new HashMap<>();
    private static String v50;

    @BeforeAll
    static void lireMigrations() throws Exception {
        Resource[] fichiers = new PathMatchingResourcePatternResolver().getResources("classpath:db/migration/*.sql");
        Pattern create = Pattern.compile("CREATE TABLE `([a-z0-9_]+)` \\((.*?)\\) ENGINE", Pattern.DOTALL);
        Pattern alter = Pattern.compile("ALTER TABLE `?([a-z0-9_]+)`?(.*?);", Pattern.DOTALL);
        for (Resource fichier : fichiers) {
            String sql = new String(fichier.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            String nom = Objects.requireNonNull(fichier.getFilename());
            if (nom.startsWith("V50__")) {
                v50 = sql;
            } else if (numeroMigration(nom) > 50) {
                // Tables créées après V50 : leurs colonnes de suppression logique sont ajoutées
                // par la migration qui les crée (ALTER TABLE … ADD COLUMN `supprime`).
                postV50.append(sql).append('\n');
            }
            for (Pattern p : List.of(create, alter)) {
                Matcher m = p.matcher(sql);
                while (m.find()) {
                    SCHEMA.computeIfAbsent(m.group(1), k -> new StringBuilder()).append(m.group(2)).append('\n');
                }
            }
        }
        assertThat(v50).as("migration V50 de suppression logique").isNotNull();
    }

    private static final StringBuilder postV50 = new StringBuilder();

    private static int numeroMigration(String nom) {
        Matcher m = Pattern.compile("^V(\\d+)__").matcher(nom);
        return m.find() ? Integer.parseInt(m.group(1)) : -1;
    }

    @Test
    void chaqueTypeEstUneEntiteEnSuppressionLogiqueSurSaTable() {
        for (CorbeilleType type : CorbeilleType.values()) {
            SQLDelete delete = type.entite().getAnnotation(SQLDelete.class);
            SQLRestriction restriction = type.entite().getAnnotation(SQLRestriction.class);
            assertThat(delete).as("@SQLDelete sur %s", type.entite().getSimpleName()).isNotNull();
            assertThat(delete.sql())
                    .isEqualTo("UPDATE `" + type.table() + "` SET supprime = 1, supprime_le = NOW() WHERE id = ?");
            assertThat(restriction).as("@SQLRestriction sur %s", type.entite().getSimpleName()).isNotNull();
            assertThat(restriction.value()).isEqualTo("supprime = 0");
        }
    }

    @Test
    void touteEntiteEnSuppressionLogiqueEstDansLaCorbeille() throws Exception {
        ClassPathScanningCandidateComponentProvider scanner = new ClassPathScanningCandidateComponentProvider(false);
        scanner.addIncludeFilter(new AnnotationTypeFilter(Entity.class));
        Set<Class<?>> annotees = new HashSet<>();
        for (BeanDefinition bd : scanner.findCandidateComponents("com.reconciliation.entity")) {
            Class<?> classe = Class.forName(bd.getBeanClassName());
            if (classe.isAnnotationPresent(SQLDelete.class) || classe.isAnnotationPresent(SQLRestriction.class)) {
                annotees.add(classe);
            }
        }
        Set<Class<?>> registre = new HashSet<>();
        for (CorbeilleType type : CorbeilleType.values()) registre.add(type.entite());
        assertThat(annotees).containsExactlyInAnyOrderElementsOf(registre);
    }

    @Test
    void lesMigrationsV50EtSuivantesCouvrentExactementLesTablesDuRegistre() {
        Set<String> migrees = new HashSet<>();
        Matcher m = Pattern.compile("ALTER TABLE `([a-z0-9_]+)`\\s+ADD COLUMN `supprime`").matcher(v50 + postV50);
        while (m.find()) migrees.add(m.group(1));
        Set<String> tables = new HashSet<>();
        for (CorbeilleType type : CorbeilleType.values()) tables.add(type.table());
        assertThat(migrees).containsExactlyInAnyOrderElementsOf(tables);
    }

    @Test
    void codesUniquesEtDependancesResolues() {
        Set<String> codes = new HashSet<>();
        for (CorbeilleType type : CorbeilleType.values()) {
            assertThat(codes.add(type.code())).as("code en double : %s", type.code()).isTrue();
            assertThat(CorbeilleType.parCode(type.code())).contains(type);
            for (CorbeilleType.Dependance d : type.dependances()) {
                assertThat(CorbeilleType.parCode(d.typeCode())).as("dépendance %s de %s", d.typeCode(), type).isPresent();
            }
        }
    }

    @Test
    void toutesLesColonnesUtiliseesExistentDansLeSchema() {
        for (CorbeilleType type : CorbeilleType.values()) {
            Set<String> colonnes = new LinkedHashSet<>(type.colonnes());
            type.dependances().forEach(d -> colonnes.add(d.colonne()));
            colonnes.addAll(type.cleUnicite());
            if (type.colonneParent() != null) colonnes.add(type.colonneParent());
            colonnes.addAll(List.of("id", "entreprise_id", "supprime", "supprime_le", "supprime_par"));
            for (String colonne : colonnes) {
                assertThat(existe(type.table(), colonne)).as("colonne %s.%s", type.table(), colonne).isTrue();
            }
            for (CorbeilleType.Dependance d : type.dependances()) {
                CorbeilleType cible = CorbeilleType.parCode(d.typeCode()).orElseThrow();
                assertThat(existe(cible.table(), d.colonneCible())).as("colonne cible %s.%s", cible.table(), d.colonneCible()).isTrue();
            }
        }
    }

    @Test
    void aucuneColonneSensibleAffichee() {
        Set<String> interdites = Set.of("password", "secret_2fa", "file_content", "extracted_text", "sql_text", "token");
        for (CorbeilleType type : CorbeilleType.values()) {
            if (type == CorbeilleType.SUIVI_ECART) continue; // « token » = référence de transaction métier
            assertThat(type.colonnes()).as("colonnes de %s", type).doesNotContainAnyElementsOf(interdites);
        }
    }

    private static boolean existe(String table, String colonne) {
        StringBuilder ddl = SCHEMA.get(table);
        if (ddl == null) return false;
        return Pattern.compile("(`" + colonne + "`|\\b" + colonne + "\\b)").matcher(ddl).find();
    }
}

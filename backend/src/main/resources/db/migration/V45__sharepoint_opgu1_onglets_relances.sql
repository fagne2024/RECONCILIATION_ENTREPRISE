-- =====================================================================
-- V45 : synchronisation SharePoint, onglets de chargement multiples et
-- relances par intervalle.
--
-- * sharepoint_opgu1_config : plusieurs lignes par entreprise (un onglet
--   par ligne : OP GU1 et ses copies, chacune avec son modèle). Modèle
--   bancaire → opérations bancaires ; autre modèle → fichier traité déposé
--   dans le dossier surveillé (sous-dossier partenaires).
-- * Relances : toutes les `relance_minutes` minutes après la première heure
--   de lancement du jour et jusqu'à `relance_fin`, pour les pays pas encore
--   chargés à la date (`sharepoint_opgu1_chargement`). `complet_le` = jour où
--   tous les pays sont chargés (plus de relance ce jour-là).
-- * sharepoint_sync_run.config_id : historique propre à chaque onglet.
-- =====================================================================

ALTER TABLE `sharepoint_opgu1_config`
  ADD KEY `idx_sharepoint_opgu1_config_tenant` (`entreprise_id`);
ALTER TABLE `sharepoint_opgu1_config`
  DROP INDEX `uk_sharepoint_opgu1_config_tenant`;

ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `libelle` VARCHAR(100) NOT NULL DEFAULT 'OP GU1' AFTER `entreprise_id`,
  ADD COLUMN `relance_minutes` INT NULL AFTER `heures_execution`,
  ADD COLUMN `relance_fin` VARCHAR(5) NULL AFTER `relance_minutes`,
  ADD COLUMN `complet_le` DATE NULL AFTER `last_auto_run_at`;

CREATE TABLE `sharepoint_opgu1_chargement` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `config_id` BIGINT NOT NULL,
  `jour` DATE NOT NULL,
  `pays` VARCHAR(50) NOT NULL,
  `fichiers` VARCHAR(1000) NULL,
  `lignes` INT NOT NULL DEFAULT 0,
  `charge_le` DATETIME(6) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_sharepoint_opgu1_chargement` (`config_id`, `jour`, `pays`),
  KEY `idx_sharepoint_opgu1_chargement_tenant` (`entreprise_id`),
  CONSTRAINT `fk_sharepoint_opgu1_chargement_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`),
  CONSTRAINT `fk_sharepoint_opgu1_chargement_config` FOREIGN KEY (`config_id`) REFERENCES `sharepoint_opgu1_config` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `sharepoint_sync_run`
  ADD COLUMN `config_id` BIGINT NULL;

-- Historique OP GU1 existant : rattaché à l'unique onglet de l'entreprise
UPDATE `sharepoint_sync_run` r
  JOIN `sharepoint_opgu1_config` c ON c.`entreprise_id` = r.`entreprise_id`
  SET r.`config_id` = c.`id`
  WHERE r.`onglet` = 'OPGU1';

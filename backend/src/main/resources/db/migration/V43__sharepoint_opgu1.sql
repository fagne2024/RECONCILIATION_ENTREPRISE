-- =====================================================================
-- V43 : synchronisation SharePoint, onglet « OP GU1 ».
--
-- Un dossier OneDrive / SharePoint contient un sous-dossier par pays. À
-- chaque heure de lancement, le job prend dans chaque sous-dossier le
-- classeur Excel dont le nom porte la date du jour, lui applique le modèle
-- de traitement automatique choisi (OPGU1 par défaut) et charge le résultat
-- dans les opérations bancaires (doublons écartés). Une ligne par entreprise.
--
-- L'historique réutilise sharepoint_sync_run, distingué par la colonne
-- `onglet` (SUIVI_OP pour l'existant, OPGU1 pour ce nouvel onglet).
-- =====================================================================

CREATE TABLE `sharepoint_opgu1_config` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `enabled` BIT(1) NOT NULL DEFAULT b'0',
  `heures_execution` VARCHAR(200) NOT NULL DEFAULT '08:00',
  `folder_url` VARCHAR(2000) NULL,
  `file_pattern` VARCHAR(200) NULL,
  `model_id` VARCHAR(255) NULL,
  `env_value` VARCHAR(50) NULL,
  `last_auto_run_at` DATETIME(6) NULL,
  `last_run_at` DATETIME(6) NULL,
  `last_status` VARCHAR(20) NULL,
  `last_message` VARCHAR(2000) NULL,
  `updated_at` DATETIME(6) NULL,
  `updated_by` VARCHAR(255) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_sharepoint_opgu1_config_tenant` (`entreprise_id`),
  CONSTRAINT `fk_sharepoint_opgu1_config_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `sharepoint_sync_run`
  ADD COLUMN `onglet` VARCHAR(20) NOT NULL DEFAULT 'SUIVI_OP';

-- =====================================================================
-- V57 : dépôt des extractions BigQuery sur le drive SharePoint.
--
-- Comme les onglets de la synchronisation SharePoint, une requête BigQuery
-- peut ranger son résultat dans l'arborescence d'un onglet « Modèles
-- transaction » (TRXGU1, USSDGU1, PARTENAIRE) : pays, environnement et
-- service fixés sur la requête. Le dépôt est automatique après chaque
-- extraction réussie (drive_auto) ou lancé à la main depuis l'historique
-- ou le Lanceur. Le fichier déposé est ensuite proposé par la source
-- « Drive » du Lanceur pour la réconciliation.
-- =====================================================================

ALTER TABLE `bigquery_query`
  ADD COLUMN `drive_onglet_id` BIGINT NULL AFTER `enabled`,
  ADD COLUMN `drive_pays` VARCHAR(50) NULL AFTER `drive_onglet_id`,
  ADD COLUMN `drive_env` VARCHAR(50) NULL AFTER `drive_pays`,
  ADD COLUMN `drive_service` VARCHAR(100) NULL AFTER `drive_env`,
  ADD COLUMN `drive_auto` BIT(1) NOT NULL DEFAULT b'0' AFTER `drive_service`;

ALTER TABLE `bigquery_extract`
  ADD COLUMN `drive_status` VARCHAR(20) NULL AFTER `message`,
  ADD COLUMN `drive_at` DATETIME(6) NULL AFTER `drive_status`,
  ADD COLUMN `drive_chemin` VARCHAR(1000) NULL AFTER `drive_at`,
  ADD COLUMN `drive_url` VARCHAR(2000) NULL AFTER `drive_chemin`,
  ADD COLUMN `drive_message` VARCHAR(2000) NULL AFTER `drive_url`;

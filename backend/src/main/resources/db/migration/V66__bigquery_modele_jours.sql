-- =====================================================================
-- V66 : extractions BigQuery traitées par un modèle, J-1 et J.
--
-- Une requête est reliée à un modèle de traitement (Configuration ›
-- Modèles, ex. TRXGU1) : après l'extraction, le fichier est transformé par
-- ce modèle (même code que l'écran Traitement) et c'est ce fichier final
-- qui est rangé dans <dossier surveillé>\bigquery pour la réconciliation.
-- La préparation automatique extrait J-1 (réconciliation) et J
-- (vérifications) ; les fichiers des 3 derniers jours sont gardés.
-- =====================================================================

ALTER TABLE `bigquery_query`
  ADD COLUMN `model_id` VARCHAR(255) NULL AFTER `bo_file_prefix`;

ALTER TABLE `bigquery_extract`
  ADD COLUMN `model_id` VARCHAR(255) NULL AFTER `query_libelle`,
  ADD COLUMN `modele_nom` VARCHAR(255) NULL AFTER `model_id`,
  ADD COLUMN `lignes_extraites` BIGINT NULL AFTER `row_count`,
  ADD COLUMN `traitement_message` VARCHAR(4000) NULL AFTER `message`;

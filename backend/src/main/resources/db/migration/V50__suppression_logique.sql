-- =====================================================================
-- V50 : suppression logique des données métier, restaurables par l'admin.
--
-- Supprimer une donnée métier ne l'efface plus de la base : la ligne passe
-- à supprime = 1 (avec la date et l'auteur de la suppression) et disparaît
-- de la plateforme (@SQLDelete / @SQLRestriction sur l'entité). L'admin de
-- l'entreprise la retrouve dans Paramètre › Corbeille et peut la restaurer
-- (supprime = 0).
--
-- Une ligne supprimée garde ses clés d'unicité : un réimport la considère
-- comme un doublon (elle n'est pas recréée) ; il faut la restaurer.
--
-- Hors périmètre (suppression physique conservée) : jetons, sessions, logs,
-- audits, verrous, jobs, résultats recalculés, tables de liaison, lots de
-- traitement, soldes de clôture et certifications (upsert par clé).
--
-- Ajout de colonnes en fin de table : ALGORITHM=INSTANT sous MySQL 8.
-- L'index (entreprise_id, supprime) sert la liste de la corbeille.
-- =====================================================================

ALTER TABLE `operation`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_operation_supprime` ON `operation` (`entreprise_id`, `supprime`);

ALTER TABLE `operation_bancaire`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_operation_bancaire_supprime` ON `operation_bancaire` (`entreprise_id`, `supprime`);

ALTER TABLE `releve_bancaire`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_releve_bancaire_supprime` ON `releve_bancaire` (`entreprise_id`, `supprime`);

ALTER TABLE `trx_sf`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_trx_sf_supprime` ON `trx_sf` (`entreprise_id`, `supprime`);

ALTER TABLE `impact_op`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_impact_op_supprime` ON `impact_op` (`entreprise_id`, `supprime`);

ALTER TABLE `oppart`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_oppart_supprime` ON `oppart` (`entreprise_id`, `supprime`);

ALTER TABLE `frais_transaction`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_frais_transaction_supprime` ON `frais_transaction` (`entreprise_id`, `supprime`);

ALTER TABLE `commission_transaction`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_commission_transaction_supprime` ON `commission_transaction` (`entreprise_id`, `supprime`);

ALTER TABLE `ecart_solde`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_ecart_solde_supprime` ON `ecart_solde` (`entreprise_id`, `supprime`);

ALTER TABLE `ecart_bo_summary`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_ecart_bo_summary_supprime` ON `ecart_bo_summary` (`entreprise_id`, `supprime`);

ALTER TABLE `agency_summary_entity`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_agency_summary_entity_supprime` ON `agency_summary_entity` (`entreprise_id`, `supprime`);

ALTER TABLE `result8rec`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_result8rec_supprime` ON `result8rec` (`entreprise_id`, `supprime`);

ALTER TABLE `suivi_compense_op`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_suivi_compense_op_supprime` ON `suivi_compense_op` (`entreprise_id`, `supprime`);

ALTER TABLE `suivi_ecart`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_suivi_ecart_supprime` ON `suivi_ecart` (`entreprise_id`, `supprime`);

ALTER TABLE `suivi_trx_annuler`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_suivi_trx_annuler_supprime` ON `suivi_trx_annuler` (`entreprise_id`, `supprime`);

ALTER TABLE `compte`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_compte_supprime` ON `compte` (`entreprise_id`, `supprime`);

ALTER TABLE `service_reference`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_service_reference_supprime` ON `service_reference` (`entreprise_id`, `supprime`);

ALTER TABLE `calculation_rule`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_calculation_rule_supprime` ON `calculation_rule` (`entreprise_id`, `supprime`);

ALTER TABLE `auto_processing_models`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_auto_processing_models_supprime` ON `auto_processing_models` (`entreprise_id`, `supprime`);

ALTER TABLE `pays`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_pays_supprime` ON `pays` (`entreprise_id`, `supprime`);

ALTER TABLE `profil`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_profil_supprime` ON `profil` (`entreprise_id`, `supprime`);

ALTER TABLE `user`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_user_supprime` ON `user` (`entreprise_id`, `supprime`);

ALTER TABLE `guide_node`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_guide_node_supprime` ON `guide_node` (`entreprise_id`, `supprime`);

ALTER TABLE `guide_document`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_guide_document_supprime` ON `guide_document` (`entreprise_id`, `supprime`);

ALTER TABLE `sop_node`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_sop_node_supprime` ON `sop_node` (`entreprise_id`, `supprime`);

ALTER TABLE `sop_document`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_sop_document_supprime` ON `sop_document` (`entreprise_id`, `supprime`);

ALTER TABLE `bigquery_query`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_bigquery_query_supprime` ON `bigquery_query` (`entreprise_id`, `supprime`);

ALTER TABLE `sharepoint_sync_source`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_sharepoint_sync_source_supprime` ON `sharepoint_sync_source` (`entreprise_id`, `supprime`);

ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_sharepoint_opgu1_config_supprime` ON `sharepoint_opgu1_config` (`entreprise_id`, `supprime`);

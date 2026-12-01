-- Onglets de chargement SharePoint : mail après chargement aux utilisateurs des profils destinataires
-- couvrant le pays (vide = profils « réconciliation banque »).
ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `mail_actif` TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN `mail_profils` VARCHAR(500) NULL;

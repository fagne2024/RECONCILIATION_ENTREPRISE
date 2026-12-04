-- =====================================================================
-- V53 : donnees chargees par un onglet du groupe banque (Synchronisation
-- SharePoint).
--
-- NULL / OPERATIONS = operations bancaires (comportement existant) ;
-- RELEVES = releves bancaires (ex. OPBANK › GA › Decembre › fichier nomme
-- avec le numero du compte, qui complete pays, nom du compte et banque).
-- =====================================================================

ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `donnees` VARCHAR(20) NULL AFTER `groupe`;

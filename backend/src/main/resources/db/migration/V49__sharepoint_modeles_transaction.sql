-- =====================================================================
-- V49 : synchronisation SharePoint, regroupement « Modèles transaction ».
--
-- Les onglets de chargement (sharepoint_opgu1_config) sont rangés en deux
-- groupes à l'écran :
-- * BANQUE (existant) : OP GU1 et ses copies, traités par leur modèle puis
--   chargés dans les opérations bancaires ou le dossier surveillé ;
-- * TRANSACTION : fichiers à réconcilier, copiés tels quels (convertis en
--   CSV) dans le dossier surveillé pour le Lanceur, où le modèle est reconnu
--   par le nom du fichier :
--     - role_fichiers = BO : dossier TRXGU1 / USSDGU1 › pays › mois › fichier
--       daté, déposé dans le sous-dossier « bo » ;
--     - role_fichiers = PARTENAIRE : dossier PARTENAIRE › pays › service
--       (AIRTELGA, MOOVGA…) › environnement (BET, HT…) › mois › fichier daté,
--       déposé dans le sous-dossier des fichiers partenaires.
--
-- sharepoint_opgu1_chargement.pays porte alors l'unité chargée
-- (ex. « GA/AIRTELGA/BET ») : la colonne est élargie.
-- =====================================================================

ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `groupe` VARCHAR(20) NOT NULL DEFAULT 'BANQUE' AFTER `libelle`,
  ADD COLUMN `role_fichiers` VARCHAR(20) NULL AFTER `groupe`;

ALTER TABLE `sharepoint_opgu1_chargement`
  MODIFY COLUMN `pays` VARCHAR(150) NOT NULL;

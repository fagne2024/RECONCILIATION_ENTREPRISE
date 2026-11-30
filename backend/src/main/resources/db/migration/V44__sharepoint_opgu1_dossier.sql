-- =====================================================================
-- V44 : synchronisation SharePoint, onglet « OP GU1 » : nom du dossier
-- recherché dans le site du lien (défaut OPGU1). Le lien peut ainsi être
-- celui d'une page du site (comme pour Suivi OP) ; arborescence attendue :
-- <dossier>/<pays>/<mois>/<fichier daté du jour>.
-- =====================================================================

ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `folder_name` VARCHAR(200) NULL AFTER `folder_url`;

-- Arborescence SharePoint : dossiers au nom fixe (DOSSIER:<nom>) ajoutés aux niveaux, colonne élargie.
ALTER TABLE sharepoint_opgu1_config MODIFY COLUMN arborescence VARCHAR(500) NULL;

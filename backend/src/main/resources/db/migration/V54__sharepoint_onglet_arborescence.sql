-- Synchronisation SharePoint : arborescence des dossiers de l'onglet (niveaux sous la racine, mois en dernier),
-- ex. PAYS/ENV/MOIS (OPGU1 › GA › BET › Décembre › fichier). NULL = détection automatique.
ALTER TABLE sharepoint_opgu1_config ADD COLUMN arborescence VARCHAR(100) NULL AFTER donnees;

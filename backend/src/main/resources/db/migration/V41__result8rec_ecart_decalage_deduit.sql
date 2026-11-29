-- Nombre d'écarts Partenaire J-1 / J+1 enregistrés déjà soustraits de la ligne Multiagence
-- (contrôle NOK du rapport). Permet de mettre à jour la ligne sauvegardée sans double déduction.
ALTER TABLE result8rec ADD COLUMN ecart_decalage_deduit INT NULL;

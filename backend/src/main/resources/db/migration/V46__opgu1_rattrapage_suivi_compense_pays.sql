-- Onglets de chargement SharePoint : nombre de jours antérieurs re-vérifiés à chaque exécution
-- (on part de J et on remonte jusqu'à J-N pour les pays non encore chargés).
ALTER TABLE `sharepoint_opgu1_config`
  ADD COLUMN `rattrapage_jours` INT NOT NULL DEFAULT 7;

-- Suivi compense OP (Banque) : pays de la ligne (colonne « Pays » du fichier, saisie,
-- ou déduit du compte : code agence puis compte bancaire).
ALTER TABLE `suivi_compense_op`
  ADD COLUMN `pays` VARCHAR(50) NULL,
  ADD INDEX `idx_suivi_compense_op_pays` (`entreprise_id`, `pays`);

UPDATE `suivi_compense_op` s
  JOIN `compte` c ON c.entreprise_id = s.entreprise_id AND c.numero_compte = s.code_agence
   SET s.pays = LEFT(UPPER(TRIM(c.pays)), 50)
 WHERE s.pays IS NULL AND s.code_agence IS NOT NULL AND TRIM(c.pays) <> '';

UPDATE `suivi_compense_op` s
  JOIN `compte` c ON c.entreprise_id = s.entreprise_id AND c.numero_compte = s.compte_bancaire
   SET s.pays = LEFT(UPPER(TRIM(c.pays)), 50)
 WHERE s.pays IS NULL AND s.compte_bancaire IS NOT NULL AND TRIM(c.pays) <> '';

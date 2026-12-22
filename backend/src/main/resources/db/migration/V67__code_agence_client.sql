-- V67 : codes agence et nom du client (Configuration › Codes agences).
--
-- Un code agence (ex. RN245) porte le nom du client qu'il représente (ex. XBET). Le rapport
-- BO vs Partenaire peut afficher ces noms à la place des codes (option « Noms des clients » de
-- l'écran et des envois de mails automatiques) ; un code sans nom configuré reste affiché tel quel.
-- Les fichiers et les données enregistrées ne sont pas modifiés.

CREATE TABLE `code_agence_client` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `code_agence` VARCHAR(100) NOT NULL,
  `nom_client` VARCHAR(150) NOT NULL,
  `created_at` DATETIME(6) NULL,
  `updated_at` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_code_agence_client_code` (`entreprise_id`, `code_agence`),
  CONSTRAINT `fk_code_agence_client_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Suppression logique (même schéma que V50) : restaurable depuis Paramètre › Corbeille. Pas de clé
-- unique sur le code : une ligne supprimée garde son code ; l'unicité est vérifiée par le service
-- et à la restauration (CorbeilleType.cleUnicite).
ALTER TABLE `code_agence_client`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_code_agence_client_supprime` ON `code_agence_client` (`entreprise_id`, `supprime`);

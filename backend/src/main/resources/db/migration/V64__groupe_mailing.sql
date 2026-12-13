-- V64 : groupes de diffusion (Configuration › Envois de mails automatiques).
--
-- Un groupe (ex. « Support », « Réconciliation ») regroupe des adresses e-mail, choisies parmi
-- les utilisateurs de l'entreprise ou saisies librement (`membres`, séparées par des virgules).
-- Un envoi planifié peut viser des groupes en À et en Cc (`groupes_destinataires`,
-- `groupes_copie` : identifiants séparés par des virgules) : les membres sont lus au moment de
-- l'envoi, une modification du groupe vaut donc pour tous les envois qui l'utilisent.

CREATE TABLE `groupe_mailing` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `nom` VARCHAR(100) NOT NULL,
  `description` VARCHAR(255) NULL,
  `membres` TEXT NULL,
  `created_at` DATETIME(6) NULL,
  `updated_at` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_groupe_mailing_tenant` (`entreprise_id`),
  CONSTRAINT `fk_groupe_mailing_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Suppression logique (même schéma que V50) : restaurable depuis Paramètre › Corbeille.
ALTER TABLE `groupe_mailing`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_groupe_mailing_supprime` ON `groupe_mailing` (`entreprise_id`, `supprime`);

-- Groupes visés par un envoi planifié (À / Cc).
ALTER TABLE `envoi_mail_planifie`
  ADD COLUMN `groupes_destinataires` VARCHAR(500) NULL,
  ADD COLUMN `groupes_copie` VARCHAR(500) NULL;

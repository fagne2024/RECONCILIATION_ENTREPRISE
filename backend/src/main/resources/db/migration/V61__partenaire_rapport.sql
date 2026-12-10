-- V61 : partenaires du rapport BO vs Partenaire (Configuration › Envois de mails automatiques).
--
-- Un partenaire regroupe des services (codes du rapport, séparés par des virgules) et porte son
-- logo (data URL PNG / JPEG / GIF). Le rapport affiche le logo et le nom des partenaires dont
-- un service figure dans le rapport (bloc de signature « Pour le partenaire »).

CREATE TABLE `partenaire_rapport` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `nom` VARCHAR(150) NOT NULL,
  `services` TEXT NULL,
  `logo_data` LONGTEXT NULL,
  `created_at` DATETIME(6) NULL,
  `updated_at` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_partenaire_rapport_tenant` (`entreprise_id`),
  CONSTRAINT `fk_partenaire_rapport_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Suppression logique (même schéma que V50) : restaurable depuis Paramètre › Corbeille.
ALTER TABLE `partenaire_rapport`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_partenaire_rapport_supprime` ON `partenaire_rapport` (`entreprise_id`, `supprime`);

-- V60 : envois de mails automatiques (Configuration › Envois de mails automatiques).
--
-- Un envoi planifié produit un rapport (premier type : Rapport BO vs Partenaire) sur une période
-- relative (veille, semaine ou mois précédent…) et l'envoie aux destinataires À / Cc à
-- l'heure et selon la fréquence choisies (un rapport sans ligne n'est pas envoyé, l'exécution
-- est seulement journalisée). `dernier_creneau` sert de verrou : une seule
-- instance réserve un créneau (UPDATE conditionnel) avant d'envoyer.
-- Les mails de compte (mot de passe, activation) ne sont pas concernés.

CREATE TABLE `envoi_mail_planifie` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `libelle` VARCHAR(150) NOT NULL,
  `type_envoi` VARCHAR(50) NOT NULL,
  `actif` BIT(1) NOT NULL DEFAULT b'1',
  `frequence` VARCHAR(20) NOT NULL,
  `heure_envoi` VARCHAR(5) NOT NULL,
  `jours_semaine` VARCHAR(20) NULL,
  `jour_mois` INT NULL,
  `periode` VARCHAR(30) NOT NULL,
  `destinataires` TEXT NOT NULL,
  `copie` TEXT NULL,
  `objet` VARCHAR(200) NULL,
  `message` TEXT NULL,
  `parametres` TEXT NULL,
  `dernier_creneau` DATETIME(6) NULL,
  `dernier_envoi_le` DATETIME(6) NULL,
  `dernier_statut` VARCHAR(20) NULL,
  `dernier_message` VARCHAR(1000) NULL,
  `cree_par` VARCHAR(255) NULL,
  `created_at` DATETIME(6) NULL,
  `updated_at` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_envoi_mail_planifie_tenant` (`entreprise_id`),
  CONSTRAINT `fk_envoi_mail_planifie_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Suppression logique (même schéma que V50) : restaurable depuis Paramètre › Corbeille.
ALTER TABLE `envoi_mail_planifie`
  ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `supprime_le` DATETIME NULL,
  ADD COLUMN `supprime_par` VARCHAR(100) NULL;
CREATE INDEX `idx_envoi_mail_planifie_supprime` ON `envoi_mail_planifie` (`entreprise_id`, `supprime`);

-- Journal des exécutions (automatiques ou « Envoyer maintenant »).
CREATE TABLE `envoi_mail_historique` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `envoi_id` BIGINT NULL,
  `libelle` VARCHAR(150) NULL,
  `declencheur` VARCHAR(20) NOT NULL,
  `utilisateur` VARCHAR(255) NULL,
  `date_debut` DATE NULL,
  `date_fin` DATE NULL,
  `execute_le` DATETIME(6) NOT NULL,
  `statut` VARCHAR(20) NOT NULL,
  `nb_destinataires` INT NOT NULL DEFAULT 0,
  `message` VARCHAR(1000) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_envoi_mail_historique_tenant_date` (`entreprise_id`, `execute_le`),
  CONSTRAINT `fk_envoi_mail_historique_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

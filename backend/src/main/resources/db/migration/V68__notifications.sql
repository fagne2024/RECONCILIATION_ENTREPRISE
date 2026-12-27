-- V68 : notifications de l'application (cloche) sur les envois de mails.
--
-- `notification` : une ligne par utilisateur destinataire (état lu / non lu propre à chacun).
-- Données techniques (comme envoi_mail_historique) : pas de suppression logique, les
-- notifications anciennes sont purgées par l'application.
--
-- `notification_config` : réglage par catégorie d'envoi de mail (rapport BO vs Partenaire,
-- contrôle interne, relances…) : notifications actives ou non, événements notifiés (envoi
-- réussi, échec, rapport non envoyé), intervalle des relances et destinataires.
-- Sans ligne pour une catégorie, les valeurs par défaut de l'application s'appliquent.
--
-- `envoi_mail_planifie` : un rapport dont tous les services ne sont pas « Validé & clôturé »
-- n'est pas envoyé. L'envoi passe « en attente » (attente_depuis, attente_jour = jour du
-- créneau) et le serveur revérifie à intervalle régulier (derniere_relance) : il l'envoie dès
-- que la réconciliation est clôturée, et notifie à chaque relance tant qu'elle ne l'est pas.

CREATE TABLE `notification` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `destinataire` VARCHAR(255) NOT NULL,
  `categorie` VARCHAR(50) NOT NULL,
  `niveau` VARCHAR(20) NOT NULL,
  `titre` VARCHAR(200) NOT NULL,
  `message` VARCHAR(1000) NULL,
  `lien` VARCHAR(300) NULL,
  `cree_le` DATETIME(6) NOT NULL,
  `lu_le` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notification_destinataire` (`entreprise_id`, `destinataire`, `lu_le`),
  KEY `idx_notification_cree_le` (`entreprise_id`, `cree_le`),
  CONSTRAINT `fk_notification_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `notification_config` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `categorie` VARCHAR(50) NOT NULL,
  `actif` TINYINT(1) NOT NULL DEFAULT 1,
  `sur_succes` TINYINT(1) NOT NULL DEFAULT 1,
  `sur_echec` TINYINT(1) NOT NULL DEFAULT 1,
  `sur_attente` TINYINT(1) NOT NULL DEFAULT 1,
  `intervalle_relance_minutes` INT NOT NULL DEFAULT 60,
  `vers_admins` TINYINT(1) NOT NULL DEFAULT 1,
  `vers_declencheur` TINYINT(1) NOT NULL DEFAULT 1,
  `utilisateurs` TEXT NULL,
  `modifie_par` VARCHAR(255) NULL,
  `updated_at` DATETIME(6) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_notification_config_categorie` (`entreprise_id`, `categorie`),
  CONSTRAINT `fk_notification_config_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE `envoi_mail_planifie`
  ADD COLUMN `attente_depuis` DATETIME(6) NULL,
  ADD COLUMN `attente_jour` DATE NULL,
  ADD COLUMN `derniere_relance` DATETIME(6) NULL,
  ADD COLUMN `nb_relances` INT NOT NULL DEFAULT 0;

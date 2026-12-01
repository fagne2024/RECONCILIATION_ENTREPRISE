-- Vue pays par utilisateur, en plus des pays de son profil (union ; GNL = tous les pays).
CREATE TABLE `user_pays` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `entreprise_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `pays_id` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_pays` (`user_id`, `pays_id`),
  KEY `idx_user_pays_entreprise` (`entreprise_id`),
  KEY `idx_user_pays_pays` (`pays_id`),
  CONSTRAINT `fk_user_pays_entreprise` FOREIGN KEY (`entreprise_id`) REFERENCES `entreprise` (`id`),
  CONSTRAINT `fk_user_pays_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_pays_pays` FOREIGN KEY (`pays_id`) REFERENCES `pays` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

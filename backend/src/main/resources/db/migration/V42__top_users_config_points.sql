-- =====================================================================
-- V42 : classement « par points » du « Top des utilisateurs »
--
-- Configuration > Top utilisateurs : nombre de points attribués au nombre
-- de services (lignes en banque), au volume et au délai de traitement,
-- plus la plage horaire (heure de début / heure de fin) du délai.
-- Stockée sérialisée en JSON ; NULL => valeurs par défaut du backend
-- (services 10, volume 20, délai 10, de 07:00 à 15:00).
-- =====================================================================

ALTER TABLE `top_users_config`
  ADD COLUMN `points_json` TEXT NULL;

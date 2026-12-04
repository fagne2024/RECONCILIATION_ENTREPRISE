-- =====================================================================
-- V52 : nom du compte.
--
-- Libelle saisi dans Gestion des comptes (page Comptes et tableau des
-- comptes de banque de l'ecran Banque). Facultatif : NULL = non renseigne.
-- =====================================================================

ALTER TABLE `compte`
  ADD COLUMN `nom_compte` VARCHAR(255) NULL AFTER `numero_compte`;

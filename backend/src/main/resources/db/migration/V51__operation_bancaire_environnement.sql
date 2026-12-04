-- =====================================================================
-- V51 : environnement sur les operations bancaires.
--
-- Colonne choisie dans le tableau Operations (liste ENV commune :
-- BET, HT, T-E, HUBAO, TOP20, GU3). Facultative : NULL = non renseigne.
-- =====================================================================

ALTER TABLE `operation_bancaire`
  ADD COLUMN `environnement` VARCHAR(50) NULL AFTER `banque_corrigee`;

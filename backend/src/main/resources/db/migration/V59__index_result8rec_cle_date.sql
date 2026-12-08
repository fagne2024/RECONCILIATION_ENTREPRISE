-- V59 : index de result8rec sur la clé métier (date, pays, service, agence).
--
-- La table n'avait que l'index entreprise_id (+ supprime) : le contrôle de doublon fait à
-- chaque création (POST /api/result8rec et /bulk) et les lectures par période du rapport
-- et de l'état des réconciliations parcouraient toute la table de l'entreprise.
-- Colonnes VARCHAR(255) utf8mb4 : index sur préfixes (dates « AAAA-MM-JJ » sur 10 caractères)
-- pour rester sous la limite de 3 072 octets d'InnoDB.
CREATE INDEX `idx_result8rec_cle_date`
    ON `result8rec` (`entreprise_id`, `date`(10), `country`(40), `service`(100), `agency`(100));

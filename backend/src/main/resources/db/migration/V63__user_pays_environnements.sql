-- Cloisonnement par pays ET par environnement : pour chaque pays attribué à un utilisateur,
-- liste des environnements autorisés (codes séparés par des virgules, ex. « BET,HT »).
-- NULL ou vide = tous les environnements du pays (comportement antérieur inchangé).
ALTER TABLE user_pays ADD COLUMN environnements VARCHAR(255) NULL;

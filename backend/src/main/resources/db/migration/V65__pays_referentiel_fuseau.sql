-- Référentiel des pays (Configuration › Pays) : fuseau horaire et pays proposés par défaut.
--
-- 1. Colonne utc_offset : décalage GMT du pays (heure normale), facultatif. Il alimente la liste
--    « Décalage horaire » des modèles et du traitement (heure de référence : Sénégal, GMT+0).
-- 2. Les pays jusque-là proposés en dur avant un traitement sont ajoutés au référentiel de chaque
--    entreprise s'ils n'y sont pas (une ligne supprimée compte : la clé unique entreprise_id + code
--    la garde, elle reste restaurable depuis la corbeille).
-- 3. Les noms enregistrés avec des accents perdus (« S??n??gal ») sont réparés.

ALTER TABLE pays ADD COLUMN utc_offset DECIMAL(4,2) NULL;

INSERT INTO pays (code, nom, entreprise_id, utc_offset)
SELECT d.code, d.nom, e.id, d.utc_offset
FROM entreprise e
CROSS JOIN (
    SELECT 'SN' AS code, 'Sénégal' AS nom, 0 AS utc_offset
    UNION ALL SELECT 'CI', 'Côte d''Ivoire', 0
    UNION ALL SELECT 'CITCH', 'Côte d''Ivoire', 0
    UNION ALL SELECT 'GN', 'Guinée-Conakry', 0
    UNION ALL SELECT 'CM', 'Cameroun', 1
    UNION ALL SELECT 'GA', 'Gabon', 1
    UNION ALL SELECT 'ML', 'Mali', 0
    UNION ALL SELECT 'BF', 'Burkina Faso', 0
    UNION ALL SELECT 'KE', 'Kenya', 3
    UNION ALL SELECT 'TZ', 'Tanzanie', 3
    UNION ALL SELECT 'UG', 'Ouganda', 3
    UNION ALL SELECT 'MR', 'Mauritanie', 0
    UNION ALL SELECT 'GM', 'Gambie', 0
) d
WHERE NOT EXISTS (
    SELECT 1 FROM pays p WHERE p.entreprise_id = e.id AND p.code = d.code
);

-- Fuseau des pays déjà présents (connus de l'ancienne liste « Décalage horaire »).
UPDATE pays SET utc_offset = 0 WHERE utc_offset IS NULL AND code IN ('SN', 'CI', 'CITCH', 'GN', 'ML', 'BF', 'TG', 'MR', 'GM');
UPDATE pays SET utc_offset = 1 WHERE utc_offset IS NULL AND code IN ('CM', 'GA', 'CG', 'CD', 'TD', 'CF', 'GQ', 'BJ', 'NE', 'NG');
UPDATE pays SET utc_offset = 2 WHERE utc_offset IS NULL AND code IN ('RW', 'BI', 'ZM', 'MZ');
UPDATE pays SET utc_offset = 3 WHERE utc_offset IS NULL AND code IN ('KE', 'UG', 'TZ', 'MG');

-- Noms aux accents perdus.
UPDATE pays SET nom = 'Sénégal' WHERE code = 'SN' AND nom LIKE '%?%';
UPDATE pays SET nom = 'Côte d''Ivoire' WHERE code IN ('CI', 'CITCH') AND nom LIKE '%?%';
UPDATE pays SET nom = 'Bénin' WHERE code = 'BJ' AND nom LIKE '%?%';
UPDATE pays SET nom = 'Guinée' WHERE code = 'GN' AND nom LIKE '%?%';

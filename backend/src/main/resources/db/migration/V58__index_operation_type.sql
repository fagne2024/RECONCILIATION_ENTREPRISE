-- Page Banque : les opérations générales sont lues par type (GET /api/operations?types=...)
-- au lieu de toute la table ; index pour ce filtre (le discriminant entreprise_id est toujours ajouté).
CREATE INDEX idx_operation_type ON operation (entreprise_id, type_operation);

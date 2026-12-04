-- OPPART : opérations bancaires liées depuis la pop-up « Opérations bancaires liées » (identifiants séparés par des virgules).
ALTER TABLE oppart ADD COLUMN operations_bancaires_liees VARCHAR(1000) NULL AFTER token;

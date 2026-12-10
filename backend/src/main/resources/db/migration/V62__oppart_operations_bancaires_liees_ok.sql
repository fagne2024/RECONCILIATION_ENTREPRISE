-- V62 : les opérations bancaires déjà liées à une ligne OPPART (page /oppart) passent au statut de
-- réconciliation OK (« Niveau Group »), comme le fait désormais la liaison
-- (OppartOperationBancaireLienService.lier). Une opération « Terminé » n'est jamais rétrogradée.
UPDATE operation_bancaire ob
JOIN oppart o
  ON o.entreprise_id = ob.entreprise_id
 AND o.supprime = 0
 AND FIND_IN_SET(ob.id, REPLACE(o.operations_bancaires_liees, ' ', '')) > 0
SET ob.traitement = 'Niveau Group',
    ob.recon_status = 'OK'
WHERE ob.supprime = 0
  AND (ob.traitement IS NULL OR ob.traitement NOT IN ('Terminé', 'Niveau Group'));

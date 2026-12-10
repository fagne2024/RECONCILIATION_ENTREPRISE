/**
 * Statuts d'opération bancaire équivalents à « OK » : valeurs brutes reprises
 * des fichiers importés (« 1 », « true », « Successful »…). Elles sont affichées,
 * filtrées et exportées comme « OK ».
 */
const STATUTS_EQUIVALENTS_OK = new Set(['ok', '1', 'true', 'successful', 'success']);

export const STATUT_OPERATION_OK = 'OK';

/** Renvoie « OK » pour un statut équivalent, sinon le statut tel quel. */
export function normaliserStatutOperation<T extends string | null | undefined>(statut: T): T | string {
  if (statut == null) return statut;
  const brut = String(statut).trim();
  return STATUTS_EQUIVALENTS_OK.has(brut.toLowerCase()) ? STATUT_OPERATION_OK : statut;
}

/** Applique {@link normaliserStatutOperation} au champ `statut` d'une opération. */
export function normaliserStatutDansOperation<T extends { statut?: string | null }>(op: T): T {
  if (!op || op.statut == null) return op;
  const statut = normaliserStatutOperation(op.statut);
  return statut === op.statut ? op : { ...op, statut };
}

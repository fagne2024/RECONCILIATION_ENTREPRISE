import { normaliserStatutDansOperation, normaliserStatutOperation } from './statut-operation.util';

describe('normaliserStatutOperation', () => {
  it('affiche OK pour 1, true, Successful (casse et espaces ignorés)', () => {
    ['1', 'true', 'TRUE', 'Successful', ' successful ', 'Success', 'ok'].forEach(v =>
      expect(normaliserStatutOperation(v)).toBe('OK'));
  });

  it('laisse les autres statuts inchangés', () => {
    ['Validée', 'En attente', 'Rejetée', 'En cours', '0', 'false', 'Failed', ''].forEach(v =>
      expect(normaliserStatutOperation(v)).toBe(v));
    expect(normaliserStatutOperation(null)).toBeNull();
    expect(normaliserStatutOperation(undefined)).toBeUndefined();
  });

  it('normalise le champ statut d\'une opération sans toucher au reste', () => {
    const op = { id: 3, statut: 'Successful', montant: 10 };
    expect(normaliserStatutDansOperation(op)).toEqual({ id: 3, statut: 'OK', montant: 10 });
    const autre = { id: 4, statut: 'Validée' };
    expect(normaliserStatutDansOperation(autre)).toBe(autre);
  });
});

import {
  detectCompactDateTimeColumns,
  formatOutputDateTime,
  formatSpreadsheetDateValue,
  isCompactDateTimeValue
} from './date-format.util';

describe('Dates compactes AAAAMMJJHHMMSS (ex. 20261212185926)', () => {
  it('reconnaît une date compacte valide, en texte ou en nombre', () => {
    expect(isCompactDateTimeValue('20261212185926')).toBe(true);
    expect(isCompactDateTimeValue(20261212185926)).toBe(true);
    expect(isCompactDateTimeValue(' 20261212185926.0 ')).toBe(true);
    expect(isCompactDateTimeValue('="20261212185926"')).toBe(true);
  });

  it('refuse les dates impossibles et les autres longueurs', () => {
    expect(isCompactDateTimeValue('20260231120000')).toBe(false); // 31 février
    expect(isCompactDateTimeValue('20261212245926')).toBe(false); // 24 h
    expect(isCompactDateTimeValue('99991212185926')).toBe(false); // année hors plage
    expect(isCompactDateTimeValue('2026121218592')).toBe(false);
    expect(isCompactDateTimeValue('20261212')).toBe(false);
    expect(isCompactDateTimeValue('')).toBe(false);
    expect(isCompactDateTimeValue(null)).toBe(false);
  });

  it('normalise vers le format du fichier produit AAAA-MM-JJ HH:MM:SS', () => {
    expect(formatOutputDateTime('20261212185926')).toBe('2026-12-12 18:59:26');
    expect(formatOutputDateTime(20261212185926)).toBe('2026-12-12 18:59:26');
    expect(formatOutputDateTime('12345678901234')).toBe('12345678901234');
  });

  it('normalise vers le format d\'affichage JJ/MM/AAAA HH:MM:SS', () => {
    expect(formatSpreadsheetDateValue('20261212185926')).toBe('12/12/2026 18:59:26');
    expect(formatSpreadsheetDateValue('20261212000000')).toBe('12/12/2026');
  });

  it('détecte les colonnes de date compacte sans toucher les identifiants de 14 chiffres', () => {
    const rows = [
      { 'Date opération': '20261212185926', Horodatage: '20261212190000', Reference: '20261212185926', Montant: '1500' },
      { 'Date opération': '20261213080102', Horodatage: '', Reference: '20261213080102', Montant: '200' },
      { 'Date opération': '20261214235959', Horodatage: '20261214000001', Reference: '20261214235959', Montant: '300' }
    ];
    const cols = detectCompactDateTimeColumns(Object.keys(rows[0]), (i, c) => (rows[i] as any)[c], rows.length);
    expect(cols).toEqual(['Date opération', 'Horodatage']);
  });

  it('ignore une colonne de date dont les valeurs sont déjà lisibles', () => {
    const rows = [{ Date: '2026-12-12 18:59:26' }, { Date: '12/12/2026' }];
    expect(detectCompactDateTimeColumns(['Date'], (i, c) => (rows[i] as any)[c], rows.length)).toEqual([]);
  });
});

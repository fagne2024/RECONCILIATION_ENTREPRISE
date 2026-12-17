// ExcelJS (ESM via uuid) n'est pas chargeable sous Jest et ne sert pas aux exports CSV testés.
jest.mock('exceljs', () => ({}));

import { TextEncoder } from 'util';
import { ExportOptimizationService } from './export-optimization.service';
import { parseCsvWithHeaderPlan } from '../utils/fast-csv-reader.util';
import { isDateTimeText, unwrapExcelTextDateTime } from '../utils/text-cell.util';

// jsdom ne fournit pas TextEncoder (utilisé par l'export CSV par lots).
(globalThis as any).TextEncoder = (globalThis as any).TextEncoder ?? TextEncoder;

/**
 * Export CSV de Traitement : une date + heure (ex. après décalage horaire) est écrite en
 * ="…" pour qu'Excel l'affiche avec ses secondes, et se relit comme date dans l'application.
 */
describe('Export CSV — dates + heure en texte Excel', () => {
  const rows = [
    { ID: 'MP261217.0000.C56067', Date: '2026-12-17 00:00:11.0', Montant: '4500' },
    { ID: 'DLG6E3UNEC', Date: '17/12/2026 00:00:08', Montant: '1000' },
    { ID: 'X', Date: '2026-12-17', Montant: '200' }
  ];

  const lireCsv = async (blob: Blob): Promise<string> =>
    new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^﻿/, ''));
      reader.readAsText(blob);
    });

  it('export rapide : date + heure en ="…", date seule et autres valeurs inchangées', async () => {
    const service = new ExportOptimizationService();
    let blob: Blob | null = null;
    (service as any).downloadFile = (b: Blob) => { blob = b; };

    service.exportQuick(rows, ['ID', 'Date', 'Montant'], 'r.csv', 'csv', undefined, true);

    const lignes = (await lireCsv(blob!)).split('\r\n');
    expect(lignes[1]).toBe('MP261217.0000.C56067;"=""2026-12-17 00:00:11.0""";4500');
    expect(lignes[2]).toBe('DLG6E3UNEC;"=""17/12/2026 00:00:08""";1000');
    expect(lignes[3]).toBe('X;2026-12-17;200');
  });

  it('export par lots : même écriture avec csvDatesEnTexte', async () => {
    const service = new ExportOptimizationService();
    let blob: Blob | null = null;
    (service as any).downloadFile = (b: Blob) => { blob = b; };

    await service.exportCSVOptimized(rows, ['ID', 'Date'], 'r.csv', {
      csvDatesEnTexte: true,
      yieldFn: async () => undefined
    });

    const lignes = (await lireCsv(blob!)).split('\r\n');
    expect(lignes[1]).toBe('MP261217.0000.C56067;"=""2026-12-17 00:00:11.0"""');
  });

  it('sans l’option, la date reste écrite telle quelle', async () => {
    const service = new ExportOptimizationService();
    let blob: Blob | null = null;
    (service as any).downloadFile = (b: Blob) => { blob = b; };

    service.exportQuick(rows, ['ID', 'Date'], 'r.csv', 'csv');

    const lignes = (await lireCsv(blob!)).split('\r\n');
    expect(lignes[1]).toBe('MP261217.0000.C56067;2026-12-17 00:00:11.0');
  });

  it('le CSV exporté se relit avec la date d’origine', async () => {
    const service = new ExportOptimizationService();
    let blob: Blob | null = null;
    (service as any).downloadFile = (b: Blob) => { blob = b; };
    service.exportQuick(rows, ['ID', 'Date', 'Montant'], 'r.csv', 'csv', undefined, true);

    const table = parseCsvWithHeaderPlan(await lireCsv(blob!));
    expect(table.rows[0]['Date']).toBe('2026-12-17 00:00:11.0');
    expect(table.rows[1]['Date']).toBe('17/12/2026 00:00:08');
  });

  it('unwrapExcelTextDateTime ne retire ="…" que pour une date + heure', () => {
    expect(unwrapExcelTextDateTime('="2026-12-17 00:00:11.0"')).toBe('2026-12-17 00:00:11.0');
    expect(unwrapExcelTextDateTime('="077768627"')).toBe('="077768627"');
    expect(unwrapExcelTextDateTime('2026-12-17 00:00:11')).toBe('2026-12-17 00:00:11');
    expect(isDateTimeText('2026-12-17')).toBe(false);
  });
});

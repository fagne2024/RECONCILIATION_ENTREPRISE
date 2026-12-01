import * as XLSX from 'xlsx';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import { classeurAFeuillePerdue, declarerFormatsManquants, lireClasseurExcel } from './xlsx-lecture-sure.util';

// jsdom ne fournit pas TextEncoder / TextDecoder (disponibles dans les navigateurs).
Object.assign(globalThis, { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder });

const OPTIONS_GROS_FICHIER: XLSX.ParsingOptions = {
  type: 'array', cellDates: true, cellNF: false, cellText: false, sheetStubs: false,
  dense: true, cellStyles: false, cellHTML: false, cellFormula: false, raw: true, codepage: 65001
};

/** Classeur dont la date porte le format intégré 58 non déclaré (cas des exports WPS / PM OM). */
function classeurFormat58(): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet([
    ['TRANSFER_DATE', 'TRANSFER_ID', 'TRANSFER_AMOUNT'],
    [46353, 'OM261127.0000.10392149', 500]
  ]);
  ws['A2'].z = 'm/d/yy';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'TH_57308596_ (4)');
  const cfb = XLSX.CFB.read(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), { type: 'array' });
  const index = (cfb.FullPaths as string[]).findIndex(p => /\/xl\/styles\.xml$/i.test(p));
  const entree = cfb.FileIndex[index];
  const xml = new TextDecoder().decode(entree.content).replace(/numFmtId="14"/g, 'numFmtId="58"');
  entree.content = new TextEncoder().encode(xml);
  entree.size = entree.content.length;
  return new Uint8Array(XLSX.CFB.write(cfb, { fileType: 'zip', type: 'array' }));
}

describe('Lecture Excel sûre (format de nombre intégré non déclaré)', () => {
  it('XLSX.read seul perd la feuille ; lireClasseurExcel la relit avec la date', () => {
    const data = classeurFormat58();
    expect(classeurAFeuillePerdue(XLSX.read(data, OPTIONS_GROS_FICHIER))).toBe(true);

    const wb = lireClasseurExcel(data, OPTIONS_GROS_FICHIER);
    expect(classeurAFeuillePerdue(wb)).toBe(false);
    const grid = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
    expect(grid.length).toBe(2);
    expect(grid[1][0] instanceof Date).toBe(true);
    expect((grid[1][0] as Date).toISOString().slice(0, 10)).toBe('2026-11-27');
    expect(grid[1][1]).toBe('OM261127.0000.10392149');
  });

  it('déclare seulement les formats utilisés, inconnus et non déclarés', () => {
    const xml = '<styleSheet><numFmts count="1"><numFmt numFmtId="176" formatCode="0.0"/></numFmts>'
      + '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="176"/><xf numFmtId="58"/></cellXfs></styleSheet>';
    const corrige = declarerFormatsManquants(xml)!;
    expect(corrige).toContain('<numFmts count="2"><numFmt numFmtId="58" formatCode="m/d/yy"/>');
    expect(declarerFormatsManquants(corrige)).toBeNull();
    expect(declarerFormatsManquants('<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>')).toBeNull();
  });
});

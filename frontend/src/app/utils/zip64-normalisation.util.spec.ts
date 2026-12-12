import * as XLSX from 'xlsx';
import { normaliserZip64PourSheetJs } from './zip64-normalisation.util';
import { lireClasseurExcel } from './xlsx-lecture-sure.util';

/** Classeur xlsx minimal (zip classique) produit par SheetJS. */
function classeurDeTest(): Uint8Array {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Ref', 'Montant'], ['A1', 1500], ['A2', -20.5]]), 'Feuille1');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

/**
 * Simule un export ZIP64 « en streaming » : tailles des en-têtes locaux à 0xFFFFFFFF,
 * vraies tailles uniquement dans le répertoire central.
 */
function versEnTetesLocauxZip64(source: Uint8Array): Uint8Array {
  const octets = new Uint8Array(source);
  const dv = new DataView(octets.buffer);
  for (let i = 0; i + 30 <= octets.length; i++) {
    if (dv.getUint32(i, true) === 0x04034b50) {
      dv.setUint32(i + 18, 0xffffffff, true);
      dv.setUint32(i + 22, 0xffffffff, true);
    }
  }
  return octets;
}

describe('normaliserZip64PourSheetJs', () => {
  it('reproduit l\'erreur SheetJS sans normalisation', () => {
    const zip64 = versEnTetesLocauxZip64(classeurDeTest());
    expect(() => XLSX.read(zip64, { type: 'array' })).toThrow(/Bad compressed size: \d+ != 4294967295/);
  });

  it('rend lisible un classeur aux en-têtes locaux ZIP64', () => {
    const zip64 = versEnTetesLocauxZip64(classeurDeTest());
    const wb = XLSX.read(normaliserZip64PourSheetJs(zip64), { type: 'array' });
    expect(XLSX.utils.sheet_to_json(wb.Sheets['Feuille1'], { header: 1 })).toEqual([
      ['Ref', 'Montant'], ['A1', 1500], ['A2', -20.5]
    ]);
  });

  it('est appliquée par lireClasseurExcel (ArrayBuffer)', () => {
    const zip64 = versEnTetesLocauxZip64(classeurDeTest());
    const wb = lireClasseurExcel(zip64.buffer, { type: 'array' });
    expect(wb.SheetNames).toEqual(['Feuille1']);
    expect(XLSX.utils.sheet_to_json(wb.Sheets['Feuille1'])).toHaveLength(2);
  });

  it('ne copie pas un zip classique ni un fichier non zip', () => {
    const classique = classeurDeTest();
    expect(normaliserZip64PourSheetJs(classique)).toBe(classique);
    const csv = Uint8Array.from([0x61, 0x3b, 0x62, 0x0a, 0x31, 0x3b, 0x32, 0x0a]);
    expect(normaliserZip64PourSheetJs(csv)).toBe(csv);
  });
});

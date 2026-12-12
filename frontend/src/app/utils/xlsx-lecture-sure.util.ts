import * as XLSX from 'xlsx';
import { normaliserZip64PourSheetJs } from './zip64-normalisation.util';

/**
 * Lecture Excel robuste aux formats de nombre intégrés inconnus de SheetJS 0.18.5.
 *
 * Certains exports (WPS, Excel asiatique…) appliquent aux dates un format intégré non déclaré
 * dans styles.xml (ex. numFmtId 58). Avec `cellDates: true`, SheetJS plante sur la première
 * cellule concernée (`fmt_is_date(undefined)`) et ABANDONNE LA FEUILLE EN SILENCE : le classeur
 * annonce la feuille mais ne la contient pas → « Aucune donnée lisible ».
 * Dans ce cas, les formats manquants sont déclarés dans styles.xml (équivalents Excel :
 * 27–31, 50–58, 71–72 = date courte…) et le fichier est relu.
 */

/** Formats intégrés connus de SheetJS (table par défaut). */
const FORMATS_CONNUS = new Set([0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  37, 38, 39, 40, 45, 46, 47, 48, 49, 56]);

/** Équivalents retenus par Excel pour les formats intégrés régionaux / implicites. */
const FORMATS_EQUIVALENTS: Record<number, string> = {
  5: '#,##0 ;(#,##0)', 6: '#,##0 ;[Red](#,##0)', 7: '#,##0.00;(#,##0.00)', 8: '#,##0.00;[Red](#,##0.00)',
  27: 'm/d/yy', 28: 'm/d/yy', 29: 'm/d/yy', 30: 'm/d/yy', 31: 'm/d/yy',
  32: 'h:mm:ss', 33: 'h:mm:ss', 34: 'h:mm:ss', 35: 'h:mm:ss', 36: 'm/d/yy',
  50: 'm/d/yy', 51: 'm/d/yy', 52: 'm/d/yy', 53: 'm/d/yy', 54: 'm/d/yy',
  55: 'm/d/yy', 57: 'm/d/yy', 58: 'm/d/yy',
  59: '0', 60: '0.00', 61: '#,##0', 62: '#,##0.00',
  67: '0%', 68: '0.00%', 69: '# ?/?', 70: '# ??/??', 71: 'm/d/yy', 72: 'm/d/yy',
  73: 'd-mmm-yy', 74: 'd-mmm', 75: 'mmm-yy', 76: 'h:mm', 77: 'h:mm:ss', 78: 'm/d/yy h:mm',
  79: 'mm:ss', 80: '[h]:mm:ss', 81: 'mmss.0'
};

/** Vrai si une feuille annoncée par le classeur n'a pas pu être lue. */
export function classeurAFeuillePerdue(workbook: XLSX.WorkBook | undefined): boolean {
  const sheets = workbook?.Sheets;
  return !!sheets && (workbook!.SheetNames || []).some(name => !sheets[name]);
}

/**
 * Déclare dans styles.xml les formats de nombre utilisés mais ni déclarés ni connus.
 * Retourne le styles.xml corrigé, ou null s'il n'y a rien à corriger.
 */
export function declarerFormatsManquants(stylesXml: string): string | null {
  const declares = new Set<number>();
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*\bnumFmtId="(\d+)"/g)) {
    declares.add(Number(m[1]));
  }
  const manquants = new Set<number>();
  for (const m of stylesXml.matchAll(/<xf\b[^>]*\bnumFmtId="(\d+)"/g)) {
    const id = Number(m[1]);
    if (!declares.has(id) && !FORMATS_CONNUS.has(id)) {
      manquants.add(id);
    }
  }
  if (!manquants.size) {
    return null;
  }
  const ajouts = [...manquants]
    .sort((a, b) => a - b)
    .map(id => `<numFmt numFmtId="${id}" formatCode="${echapperAttribut(FORMATS_EQUIVALENTS[id] ?? 'General')}"/>`)
    .join('');

  if (/<numFmts\b[^>]*\/>/.test(stylesXml)) {
    return stylesXml.replace(/<numFmts\b[^>]*\/>/, `<numFmts count="${manquants.size}">${ajouts}</numFmts>`);
  }
  if (/<numFmts\b[^>]*>/.test(stylesXml)) {
    return stylesXml.replace(/<numFmts\b([^>]*)>/, (_m, attrs: string) => {
      const sansCount = attrs.replace(/\s*count="\d+"/, '');
      return `<numFmts${sansCount} count="${declares.size + manquants.size}">${ajouts}`;
    });
  }
  // Pas de bloc numFmts : il doit être le premier enfant de <styleSheet>.
  return stylesXml.replace(/<styleSheet\b[^>]*>/, m => `${m}<numFmts count="${manquants.size}">${ajouts}</numFmts>`);
}

function echapperAttribut(valeur: string): string {
  return valeur.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Corrige styles.xml dans le paquet xlsx ; null si non applicable (pas un zip, rien à corriger). */
export function reparerFormatsNombreXlsx(data: Uint8Array | ArrayBuffer): Uint8Array | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  // Signature zip « PK » : seuls les .xlsx / .xlsm sont concernés.
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return null;
  }
  const cfb = XLSX.CFB.read(bytes, { type: 'array' });
  const index = (cfb.FullPaths as string[]).findIndex(p => /\/xl\/styles\.xml$/i.test(p));
  const entree = index >= 0 ? cfb.FileIndex[index] : null;
  if (!entree?.content) {
    return null;
  }
  const corrige = declarerFormatsManquants(new TextDecoder('utf-8').decode(entree.content));
  if (corrige === null) {
    return null;
  }
  entree.content = new TextEncoder().encode(corrige);
  entree.size = entree.content.length;
  const sortie = XLSX.CFB.write(cfb, { fileType: 'zip', type: 'array' });
  return sortie instanceof Uint8Array ? sortie : new Uint8Array(sortie);
}

/**
 * XLSX.read, avec relecture après correction des formats de nombre si une feuille a été
 * perdue (voir en tête de fichier). Sans feuille perdue, identique à XLSX.read.
 */
export function lireClasseurExcel(data: Uint8Array | ArrayBuffer, options: XLSX.ParsingOptions): XLSX.WorkBook {
  // Paquets ZIP64 (« Bad compressed size: … != 4294967295 ») : en-têtes réécrits pour SheetJS.
  data = normaliserZip64PourSheetJs(data);
  const workbook = XLSX.read(data, options);
  if (!classeurAFeuillePerdue(workbook)) {
    return workbook;
  }
  try {
    const repare = reparerFormatsNombreXlsx(data);
    if (!repare) {
      return workbook;
    }
    const relu = XLSX.read(repare, { ...options, type: 'array' });
    console.warn('[Excel] Feuille illisible (format de nombre non déclaré) : relue après correction des formats.');
    return relu;
  } catch (error) {
    console.warn('[Excel] Correction des formats de nombre impossible', error);
    return workbook;
  }
}

/**
 * Logos du rapport BO vs Partenaire : le mail et le PDF n'affichent que PNG, JPEG et GIF.
 * Toute autre image (SVG, WebP, AVIF, BMP, ICO…) est convertie en PNG par le navigateur ;
 * ce qu'il ne sait pas décoder (TIFF, HEIC selon le navigateur) est envoyé tel quel et
 * converti par le serveur quand il le peut (BMP, TIFF).
 */
export const TYPES_LOGO_RAPPORT = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif'];
/** Taille maximale d'un logo enregistré. */
export const MAX_LOGO_OCTETS = 2 * 1024 * 1024;
/** Taille maximale du fichier choisi, avant conversion. */
export const MAX_LOGO_SOURCE_OCTETS = 20 * 1024 * 1024;
/** Plus grand côté d'un logo converti (largement assez pour 42 px de haut à l'écran ou à l'impression). */
const COTE_MAX = 800;

export const EXTENSIONS_IMAGE = /\.(png|jpe?g|jfif|pjpeg|pjp|gif|bmp|dib|svg|svgz|webp|ico|cur|tiff?|avif|heic|heif|jxl|apng)$/i;

/** Attribut accept des champs de fichier : toutes les images, y compris celles sans type MIME connu. */
export const ACCEPT_LOGO = 'image/*,.bmp,.tif,.tiff,.ico,.heic,.heif,.svg,.webp,.avif,.jxl';

export type ResultatLogo =
  | { ok: true; dataUrl: string }
  | { ok: false; raison: 'format' | 'taille' | 'illisible' };

export function typeDataUrl(dataUrl: string | null | undefined): string {
  const v = dataUrl || '';
  if (!v.startsWith('data:')) return '';
  const fin = v.search(/[;,]/);
  return (fin < 0 ? '' : v.slice(5, fin)).toLowerCase();
}

/** Le logo s'affiche-t-il tel quel dans le rapport ? */
export function logoAffichableDansRapport(dataUrl: string | null | undefined): boolean {
  return TYPES_LOGO_RAPPORT.includes(typeDataUrl(dataUrl));
}

export function estFichierImage(fichier: File): boolean {
  return fichier.type ? fichier.type.toLowerCase().startsWith('image/') : EXTENSIONS_IMAGE.test(fichier.name);
}

function lireDataUrl(fichier: Blob): Promise<string | null> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(fichier);
  });
}

function chargerImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Taille en octets du contenu d'une data URL base64. */
export function octetsDataUrl(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
}

/** Redessine l'image en PNG (JPEG en dernier recours si le PNG dépasse 2 Mo) ; null si le navigateur ne la décode pas. */
export async function convertirEnPng(src: string): Promise<string | null> {
  const img = await chargerImage(src);
  if (!img) return null;
  // Un SVG sans dimensions intrinsèques peut annoncer 0 × 0 : on lui donne une taille par défaut.
  let l = img.naturalWidth || img.width || 300;
  let h = img.naturalHeight || img.height || 150;
  const ratio = Math.min(1, COTE_MAX / Math.max(l, h));
  l = Math.max(1, Math.round(l * ratio));
  h = Math.max(1, Math.round(h * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = l;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  try {
    ctx.drawImage(img, 0, 0, l, h);
    const png = canvas.toDataURL('image/png');
    if (png.startsWith('data:image/png') && octetsDataUrl(png) <= MAX_LOGO_OCTETS) return png;
    // Fond blanc pour le JPEG (pas de transparence).
    const fond = document.createElement('canvas');
    fond.width = l;
    fond.height = h;
    const c2 = fond.getContext('2d');
    if (!c2) return null;
    c2.fillStyle = '#ffffff';
    c2.fillRect(0, 0, l, h);
    c2.drawImage(img, 0, 0, l, h);
    const jpeg = fond.toDataURL('image/jpeg', 0.9);
    return octetsDataUrl(jpeg) <= MAX_LOGO_OCTETS ? jpeg : null;
  } catch {
    return null;
  }
}

/**
 * Prépare un logo pour le rapport à partir d'un fichier de n'importe quel format d'image.
 * PNG / JPEG / GIF de 2 Mo au plus : gardés tels quels ; sinon conversion en PNG.
 */
export async function preparerLogoRapport(fichier: File): Promise<ResultatLogo> {
  if (!estFichierImage(fichier)) return { ok: false, raison: 'format' };
  if (fichier.size > MAX_LOGO_SOURCE_OCTETS) return { ok: false, raison: 'taille' };
  const original = await lireDataUrl(fichier);
  if (!original) return { ok: false, raison: 'illisible' };
  if (logoAffichableDansRapport(original) && fichier.size <= MAX_LOGO_OCTETS) {
    return { ok: true, dataUrl: original };
  }
  const png = await convertirEnPng(original);
  if (png) return { ok: true, dataUrl: png };
  // Format inconnu du navigateur (TIFF, HEIC…) : le serveur tente la conversion.
  if (fichier.size <= MAX_LOGO_OCTETS) {
    return { ok: true, dataUrl: original.replace(/^data:[^;,]*/, 'data:' + (fichier.type || typeSelonExtension(fichier.name))) };
  }
  return { ok: false, raison: 'illisible' };
}

function typeSelonExtension(nom: string): string {
  const ext = (nom.split('.').pop() || '').toLowerCase();
  if (ext === 'tif' || ext === 'tiff') return 'image/tiff';
  if (ext === 'heic' || ext === 'heif') return 'image/' + ext;
  if (ext === 'bmp' || ext === 'dib') return 'image/bmp';
  return 'application/octet-stream';
}

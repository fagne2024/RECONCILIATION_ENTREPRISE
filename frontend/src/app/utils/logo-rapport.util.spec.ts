import { estFichierImage, logoAffichableDansRapport, octetsDataUrl, preparerLogoRapport, typeDataUrl } from './logo-rapport.util';

describe('logo-rapport.util', () => {
  it('reconnaît les formats affichés tels quels par le rapport', () => {
    expect(logoAffichableDansRapport('data:image/png;base64,AAAA')).toBe(true);
    expect(logoAffichableDansRapport('data:image/jpeg;base64,AAAA')).toBe(true);
    expect(logoAffichableDansRapport('data:image/svg+xml;base64,AAAA')).toBe(false);
    expect(logoAffichableDansRapport('data:image/webp;base64,AAAA')).toBe(false);
    expect(logoAffichableDansRapport(null)).toBe(false);
    expect(typeDataUrl('data:image/PNG;base64,AAAA')).toBe('image/png');
  });

  it('accepte toute image, même sans type MIME', () => {
    expect(estFichierImage(new File(['x'], 'logo.webp', { type: 'image/webp' }))).toBe(true);
    expect(estFichierImage(new File(['x'], 'logo.heic'))).toBe(true);
    expect(estFichierImage(new File(['x'], 'logo.tif'))).toBe(true);
    expect(estFichierImage(new File(['x'], 'notes.txt', { type: 'text/plain' }))).toBe(false);
  });

  it('garde un PNG léger tel quel et refuse un fichier qui n’est pas une image', async () => {
    const png = await preparerLogoRapport(new File([new Uint8Array([137, 80, 78, 71])], 'logo.png', { type: 'image/png' }));
    expect(png.ok && png.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(await preparerLogoRapport(new File(['x'], 'a.txt', { type: 'text/plain' }))).toEqual({ ok: false, raison: 'format' });
  });

  it('calcule la taille décodée d’une data URL', () => {
    expect(octetsDataUrl('data:image/png;base64,QUJD')).toBe(3);
    expect(octetsDataUrl('data:image/png;base64,QUI=')).toBe(2);
  });
});

/**
 * Normalisation des paquets .xlsx au format ZIP64 pour SheetJS 0.18.5.
 *
 * Certains générateurs (exports de plateformes, bibliothèques en streaming, Java/.NET…)
 * écrivent les fichiers .xlsx en ZIP64 : les tailles des en-têtes locaux valent 0xFFFFFFFF
 * et les vraies tailles sont dans le champ extra ZIP64 (0x0001). SheetJS ne lit pas ce champ
 * et échoue avec « Bad compressed size: 12104759 != 4294967295 ».
 *
 * Tant que les tailles et offsets réels tiennent sur 32 bits (fichiers < 4 Go, toujours le
 * cas dans le navigateur), on réécrit les valeurs 32 bits des en-têtes (fin de répertoire
 * central, répertoire central, en-têtes locaux) : le fichier devient lisible par SheetJS.
 * Les champs extra ZIP64 sont laissés en place (ignorés par SheetJS).
 */

const SENTINELLE_32 = 0xffffffff;
const SENTINELLE_16 = 0xffff;
const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOCATEUR_EOCD64 = 0x07064b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const EXTRA_ZIP64 = 0x0001;

function lire64(dv: DataView, pos: number): number {
  return dv.getUint32(pos, true) + dv.getUint32(pos + 4, true) * 0x100000000;
}

function tient32(valeur: number): boolean {
  return Number.isFinite(valeur) && valeur >= 0 && valeur < SENTINELLE_32;
}

/** Cherche la fin de répertoire central (EOCD) en partant de la fin du fichier. */
function trouverEocd(dv: DataView): number {
  const min = Math.max(0, dv.byteLength - 22 - 0xffff);
  for (let i = dv.byteLength - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) {
      return i;
    }
  }
  return -1;
}

/** Lit le champ extra ZIP64 d'une entrée : seules les valeurs sentinelles y figurent, dans cet ordre. */
function lireExtraZip64(
  dv: DataView, debut: number, longueur: number,
  besoins: { usz: boolean; csz: boolean; offset: boolean }
): { usz?: number; csz?: number; offset?: number } | null {
  const fin = debut + longueur;
  let p = debut;
  while (p + 4 <= fin) {
    const type = dv.getUint16(p, true);
    const taille = dv.getUint16(p + 2, true);
    if (type === EXTRA_ZIP64) {
      const res: { usz?: number; csz?: number; offset?: number } = {};
      let q = p + 4;
      const finChamp = Math.min(p + 4 + taille, fin);
      if (besoins.usz && q + 8 <= finChamp) { res.usz = lire64(dv, q); q += 8; }
      if (besoins.csz && q + 8 <= finChamp) { res.csz = lire64(dv, q); q += 8; }
      if (besoins.offset && q + 8 <= finChamp) { res.offset = lire64(dv, q); }
      return res;
    }
    p += 4 + taille;
  }
  return null;
}

/**
 * Retourne une copie corrigée si le paquet zip utilise des en-têtes ZIP64 que SheetJS ne sait
 * pas lire, sinon les données d'origine (aucune copie). Ne lève jamais : en cas de structure
 * inattendue, les données d'origine sont rendues telles quelles.
 */
export function normaliserZip64PourSheetJs<T extends Uint8Array | ArrayBuffer>(data: T): T | Uint8Array {
  try {
    const octets = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (octets.length < 22 || octets[0] !== 0x50 || octets[1] !== 0x4b) {
      return data;
    }
    const corrige = normaliser(octets);
    return corrige ?? data;
  } catch {
    return data;
  }
}

function normaliser(source: Uint8Array): Uint8Array | null {
  const dvSource = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const eocd = trouverEocd(dvSource);
  if (eocd < 0) {
    return null;
  }

  // Copie paresseuse : on ne duplique le fichier qu'à la première écriture nécessaire.
  let sortie: Uint8Array | null = null;
  let dv = dvSource;
  const ecrire32 = (pos: number, valeur: number) => {
    if (!sortie) {
      sortie = new Uint8Array(source);
      dv = new DataView(sortie.buffer, sortie.byteOffset, sortie.byteLength);
    }
    dv.setUint32(pos, valeur, true);
  };
  const ecrire16 = (pos: number, valeur: number) => {
    if (!sortie) {
      sortie = new Uint8Array(source);
      dv = new DataView(sortie.buffer, sortie.byteOffset, sortie.byteLength);
    }
    dv.setUint16(pos, valeur, true);
  };

  let nbEntrees = dvSource.getUint16(eocd + 10, true);
  let debutCd = dvSource.getUint32(eocd + 16, true);

  // Fin de répertoire central ZIP64 : reporter les valeurs réelles dans l'EOCD classique.
  if (nbEntrees === SENTINELLE_16 || debutCd === SENTINELLE_32
      || dvSource.getUint16(eocd + 8, true) === SENTINELLE_16
      || dvSource.getUint32(eocd + 12, true) === SENTINELLE_32) {
    const locateur = eocd - 20;
    if (locateur < 0 || dvSource.getUint32(locateur, true) !== SIG_LOCATEUR_EOCD64) {
      return null;
    }
    const eocd64 = lire64(dvSource, locateur + 8);
    if (!tient32(eocd64) || eocd64 + 56 > source.length || dvSource.getUint32(eocd64, true) !== SIG_EOCD64) {
      return null;
    }
    const total = lire64(dvSource, eocd64 + 32);
    const tailleCd = lire64(dvSource, eocd64 + 40);
    const offsetCd = lire64(dvSource, eocd64 + 48);
    if (total >= SENTINELLE_16 || !tient32(tailleCd) || !tient32(offsetCd)) {
      return null;
    }
    ecrire16(eocd + 8, total);
    ecrire16(eocd + 10, total);
    ecrire32(eocd + 12, tailleCd);
    ecrire32(eocd + 16, offsetCd);
    nbEntrees = total;
    debutCd = offsetCd;
  }

  let p = debutCd;
  for (let i = 0; i < nbEntrees; i++) {
    if (p + 46 > source.length || dv.getUint32(p, true) !== SIG_CD) {
      return sortie;
    }
    const flagsCd = dv.getUint16(p + 8, true);
    const crc = dv.getUint32(p + 16, true);
    let csz = dv.getUint32(p + 20, true);
    let usz = dv.getUint32(p + 24, true);
    const longNom = dv.getUint16(p + 28, true);
    const longExtra = dv.getUint16(p + 30, true);
    const longComment = dv.getUint16(p + 32, true);
    let offset = dv.getUint32(p + 42, true);

    if (csz === SENTINELLE_32 || usz === SENTINELLE_32 || offset === SENTINELLE_32) {
      const z64 = lireExtraZip64(dv, p + 46 + longNom, longExtra, {
        usz: usz === SENTINELLE_32, csz: csz === SENTINELLE_32, offset: offset === SENTINELLE_32
      });
      if (!z64) {
        return sortie;
      }
      if (z64.usz !== undefined) { usz = z64.usz; }
      if (z64.csz !== undefined) { csz = z64.csz; }
      if (z64.offset !== undefined) { offset = z64.offset; }
      if (!tient32(csz) || !tient32(usz) || !tient32(offset)) {
        return sortie; // fichier réellement > 4 Go : non récupérable ici
      }
      ecrire32(p + 20, csz);
      ecrire32(p + 24, usz);
      ecrire32(p + 42, offset);
    }

    // En-tête local : tailles sentinelles et/ou descripteur de données ZIP64 (tailles sur 8 octets).
    if (offset + 30 <= source.length && dv.getUint32(offset, true) === SIG_LOCAL) {
      const flagsLocal = dv.getUint16(offset + 6, true);
      const cszLocal = dv.getUint32(offset + 18, true);
      const uszLocal = dv.getUint32(offset + 22, true);
      const localZip64 = cszLocal === SENTINELLE_32 || uszLocal === SENTINELLE_32;
      if (localZip64 || ((flagsLocal & 8) && (flagsCd & 8) && aExtraZip64Local(dv, offset))) {
        if (flagsLocal & 8) {
          // Le descripteur ZIP64 n'est pas lisible par SheetJS : on s'en passe, les valeurs
          // du répertoire central sont reportées dans l'en-tête local.
          ecrire16(offset + 6, flagsLocal & ~8);
          ecrire32(offset + 14, crc);
        }
        ecrire32(offset + 18, csz);
        ecrire32(offset + 22, usz);
      }
    }

    p += 46 + longNom + longExtra + longComment;
  }
  return sortie;
}

function aExtraZip64Local(dv: DataView, offset: number): boolean {
  const longNom = dv.getUint16(offset + 26, true);
  const longExtra = dv.getUint16(offset + 28, true);
  let p = offset + 30 + longNom;
  const fin = Math.min(p + longExtra, dv.byteLength);
  while (p + 4 <= fin) {
    if (dv.getUint16(p, true) === EXTRA_ZIP64) {
      return true;
    }
    p += 4 + dv.getUint16(p + 2, true);
  }
  return false;
}

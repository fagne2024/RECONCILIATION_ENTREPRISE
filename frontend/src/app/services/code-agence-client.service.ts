import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

/** Code agence et nom du client qu'il représente (ex. RN245 → XBET). */
export interface CodeAgenceClient {
  id?: number;
  codeAgence: string;
  nomClient: string;
}

/** Bilan d'un collage de lignes « code ; nom ». */
export interface ResultatImportCodesAgences {
  crees: number;
  modifies: number;
  inchanges: number;
}

/** Configuration › Codes agences ↔ `CodeAgenceClientController` (/api/configuration/codes-agences). */
@Injectable({ providedIn: 'root' })
export class CodeAgenceClientService {
  private readonly baseUrl = '/api/configuration/codes-agences';

  constructor(private http: HttpClient) {}

  lister(): Observable<CodeAgenceClient[]> {
    return this.http.get<CodeAgenceClient[]>(this.baseUrl);
  }

  creer(c: CodeAgenceClient): Observable<CodeAgenceClient> {
    return this.http.post<CodeAgenceClient>(this.baseUrl, c);
  }

  modifier(id: number, c: CodeAgenceClient): Observable<CodeAgenceClient> {
    return this.http.put<CodeAgenceClient>(`${this.baseUrl}/${id}`, c);
  }

  supprimer(id: number): Observable<unknown> {
    return this.http.delete(`${this.baseUrl}/${id}`);
  }

  importer(lignes: CodeAgenceClient[]): Observable<ResultatImportCodesAgences> {
    return this.http.post<ResultatImportCodesAgences>(`${this.baseUrl}/lot`, lignes);
  }
}

/**
 * Libellé affiché d'un code agence : « XBET (RN245) » si un nom est configuré (clé = code en
 * majuscules), sinon le code tel quel. Même règle que `CodeAgenceClientService.libelle` du serveur.
 */
export function libelleCodeAgence(code: string | null | undefined, noms: Record<string, string> | null | undefined): string {
  const brut = code ?? '';
  if (!brut.trim() || !noms) return brut;
  const nom = noms[brut.trim().toUpperCase()];
  return nom && nom.trim() ? `${nom} (${brut.trim()})` : brut;
}

/**
 * Lignes collées depuis Excel ou un fichier texte : « code ; nom », « code<TAB>nom » ou
 * « code,nom ». Les lignes vides sont ignorées ; une ligne d'en-tête (« code … ; nom … ») aussi.
 * Une ligne sans séparateur est renvoyée dans `invalides` (numéro de ligne, à partir de 1).
 */
export function lireCollageCodesAgences(texte: string): { lignes: CodeAgenceClient[]; invalides: number[] } {
  const lignes: CodeAgenceClient[] = [];
  const invalides: number[] = [];
  (texte || '').split(/\r?\n/).forEach((brute, i) => {
    const ligne = brute.trim();
    if (!ligne) return;
    const sep = ligne.includes('\t') ? '\t' : ligne.includes(';') ? ';' : ',';
    const pos = ligne.indexOf(sep);
    if (pos <= 0) {
      invalides.push(i + 1);
      return;
    }
    const codeAgence = ligne.slice(0, pos).trim().replace(/^"|"$/g, '');
    const nomClient = ligne.slice(pos + 1).trim().replace(/^"|"$/g, '');
    if (i === 0 && /code/i.test(codeAgence) && /(nom|client)/i.test(nomClient)) return;
    if (!codeAgence || !nomClient) {
      invalides.push(i + 1);
      return;
    }
    lignes.push({ codeAgence, nomClient });
  });
  return { lignes, invalides };
}

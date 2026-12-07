import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

/** Groupe d'affichage d'un type de donnée dans la corbeille. */
export type CorbeilleGroupe = 'TRANSACTIONS' | 'REFERENTIELS' | 'ADMINISTRATION' | 'CONFIGURATION' | 'DOCUMENTATION';

/** Type de donnée en suppression logique et nombre de lignes supprimées. */
export interface CorbeilleTypeResume {
  code: string;
  groupe: CorbeilleGroupe;
  colonnes: string[];
  nombre: number;
}

export interface CorbeilleLigne {
  id: number;
  supprimeLe: string | null;
  supprimePar: string | null;
  valeurs: Record<string, unknown>;
}

export interface CorbeillePage {
  type: string;
  colonnes: string[];
  total: number;
  page: number;
  taille: number;
  lignes: CorbeilleLigne[];
}

/** Corbeille de l'entreprise (CorbeilleController) : données supprimées et restauration. */
@Injectable({ providedIn: 'root' })
export class CorbeilleService {
  private readonly apiUrl = '/api/corbeille';

  constructor(private http: HttpClient) {}

  resume(): Observable<CorbeilleTypeResume[]> {
    return this.http.get<CorbeilleTypeResume[]>(this.apiUrl);
  }

  liste(type: string, page: number, taille: number, recherche?: string): Observable<CorbeillePage> {
    let params = new HttpParams().set('page', page).set('taille', taille);
    if (recherche && recherche.trim()) {
      params = params.set('recherche', recherche.trim());
    }
    return this.http.get<CorbeillePage>(`${this.apiUrl}/${encodeURIComponent(type)}`, { params });
  }

  /** Restaure les lignes (et leurs parents supprimés) ; renvoie le nombre total de lignes restaurées. */
  restaurer(type: string, ids: number[]): Observable<{ restaurees: number }> {
    return this.http.post<{ restaurees: number }>(`${this.apiUrl}/${encodeURIComponent(type)}/restaurer`, { ids });
  }

  /** Supprime définitivement (irréversible) les lignes, ou tout le type si {@code tout}. */
  supprimerDefinitivement(type: string, ids: number[], tout = false): Observable<{ supprimees: number }> {
    return this.http.post<{ supprimees: number }>(
      `${this.apiUrl}/${encodeURIComponent(type)}/supprimer-definitivement`, { ids, tout });
  }
}

import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

/** Groupe de diffusion (Configuration › Envois de mails automatiques › Groupes de diffusion). */
export interface GroupeDiffusion {
  id: number;
  nom: string;
  description: string | null;
  membres: string[];
}

/** Préfixe d'un groupe dans une liste de destinataires : « groupe:12 » (développé par le serveur à l'envoi). */
export const PREFIXE_GROUPE = 'groupe:';

/** Liste de destinataires séparée en adresses saisies et groupes choisis. */
export interface DestinatairesSepares {
  adresses: string[];
  groupes: number[];
}

/**
 * Groupes de diffusion en lecture (GET /api/groupes-mailing, ouvert à tous les utilisateurs de
 * l'entreprise) et outils pour les listes de destinataires : un groupe choisi en À / Cc est
 * transmis sous la forme « groupe:<id> » à côté des adresses ; le serveur le remplace par les
 * membres au moment de l'envoi (une modification du groupe vaut donc partout où il est utilisé).
 */
@Injectable({ providedIn: 'root' })
export class GroupesMailingService {
  private cache: GroupeDiffusion[] | null = null;
  private cacheLe = 0;
  private enCours: Promise<GroupeDiffusion[]> | null = null;
  private static readonly DUREE_CACHE_MS = 60_000;

  constructor(private http: HttpClient) {}

  /** Groupes de l'entreprise (mis en cache une minute ; liste vide si indisponible). */
  async lister(forcer = false): Promise<GroupeDiffusion[]> {
    if (!forcer && this.cache && Date.now() - this.cacheLe < GroupesMailingService.DUREE_CACHE_MS) {
      return this.cache;
    }
    if (!this.enCours) {
      this.enCours = firstValueFrom(this.http.get<GroupeDiffusion[]>('/api/groupes-mailing'))
        .then(liste => {
          this.cache = Array.isArray(liste) ? liste : [];
          this.cacheLe = Date.now();
          return this.cache;
        })
        .catch(() => this.cache || [])
        .finally(() => { this.enCours = null; });
    }
    return this.enCours;
  }

  /** Groupes déjà chargés (synchrone, pour l'affichage). */
  get groupesCharges(): GroupeDiffusion[] {
    return this.cache || [];
  }

  static jeton(id: number): string {
    return PREFIXE_GROUPE + id;
  }

  /** Identifiant du groupe si l'entrée est « groupe:<id> », sinon null. */
  static idGroupe(entree: string | null | undefined): number | null {
    const v = (entree || '').trim();
    if (v.toLowerCase().indexOf(PREFIXE_GROUPE) !== 0) return null;
    const id = Number(v.substring(PREFIXE_GROUPE.length).trim());
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  /** Sépare une liste mêlant adresses et « groupe:<id> ». */
  static separer(liste: Array<string | null | undefined> | null | undefined): DestinatairesSepares {
    const adresses: string[] = [];
    const groupes: number[] = [];
    (liste || []).forEach(e => {
      const id = GroupesMailingService.idGroupe(e);
      if (id != null) {
        if (!groupes.includes(id)) groupes.push(id);
      } else if ((e || '').trim()) {
        adresses.push((e || '').trim());
      }
    });
    return { adresses, groupes };
  }

  /** Réunit adresses et groupes en une seule liste (format attendu par le serveur). */
  static joindre(adresses: string[], groupes: number[]): string[] {
    return [...(adresses || []), ...(groupes || []).map(id => GroupesMailingService.jeton(id))];
  }

  /** Nom d'un groupe chargé (ou « groupe #id » s'il n'existe plus). */
  nom(id: number): string {
    return this.groupesCharges.find(g => g.id === id)?.nom || `groupe #${id}`;
  }

  /** Libellé lisible d'une liste : adresses + noms des groupes. */
  libelle(liste: string[] | null | undefined): string {
    const { adresses, groupes } = GroupesMailingService.separer(liste);
    return [...groupes.map(id => this.nom(id)), ...adresses].join(', ');
  }
}

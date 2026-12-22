import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

/** Ligne du rapport A4 (chiffres affichés à l'écran pour un service). */
export interface RapportBoPartenaireLigne {
  service: string;
  statut: string;
  boNombre: number;
  boVolume: number;
  partenaireNombre: number;
  partenaireVolume: number;
  ecartNombre: number;
  ecartVolume: number;
  /** Colonnes de l'Excel « présentation » (facultatives : absentes = 0 / vide). */
  traitement?: string;
  decalageJm1BoNombre?: number;
  decalageJm1BoVolume?: number;
  decalageJm1PartenaireNombre?: number;
  decalageJm1PartenaireVolume?: number;
  decalageJp1BoNombre?: number;
  decalageJp1BoVolume?: number;
  decalageJp1PartenaireNombre?: number;
  decalageJp1PartenaireVolume?: number;
  tauxVolume?: number | null;
}

/**
 * Détail par opérateur de jeu : un client (code agence) × un service, comparé comme le détail par
 * service (back-office, partenaire, écart). `nombre` / `volume` = côté back-office.
 */
export interface RapportBoPartenaireLigneClient {
  client: string;
  service: string;
  nombre: number;
  volume: number;
  boNombre: number;
  boVolume: number;
  partenaireNombre: number;
  partenaireVolume: number;
  ecartNombre: number;
  ecartVolume: number;
}

/**
 * Données du rapport BO vs Partenaire (modèle A4) : le serveur construit le HTML et le PDF
 * à partir de ces seules données (aucun HTML n'est envoyé).
 */
export interface RapportBoPartenaireEnvoi {
  destinataires: string[];
  copie: string[];
  objet: string;
  message: string;
  pays: string;
  environnement: string;
  dateDebut: string;
  dateFin: string;
  servicesFiltres: string[];
  /** Codes agence (clients) retenus par le filtre (vide = tous). */
  clientsFiltres: string[];
  /**
   * Option « Noms des clients » : le serveur affiche les codes agence avec le nom configuré
   * (Configuration › Codes agences), ex. « XBET (RN245) ».
   */
  nomsClients?: boolean;
  lignes: RapportBoPartenaireLigne[];
  /** Détail par opérateur de jeu (clients), section 3 du rapport. */
  lignesClients: RapportBoPartenaireLigneClient[];
  total: RapportBoPartenaireLigne;
  /** Transactions correspondantes BO, écarts de l'en-tête et commentaire (Excel « présentation »). */
  correspondancesBo?: number | null;
  ecartsBoEnTete?: string;
  ecartsPartenaireEnTete?: string;
  commentaire?: string;
  pointsVigilance: string;
  actionsConvenues: string;
  prochaineReconciliation: string;
}

/** Rapport BO vs Partenaire ↔ `RapportBoPartenaireController` (/api/rapport-bo-partenaire). */
@Injectable({ providedIn: 'root' })
export class RapportBoPartenaireMailService {
  private readonly baseUrl = '/api/rapport-bo-partenaire';

  constructor(private http: HttpClient) {}

  apercu(payload: RapportBoPartenaireEnvoi): Observable<string> {
    return this.http.post(`${this.baseUrl}/apercu`, payload, { responseType: 'text' });
  }

  pdf(payload: RapportBoPartenaireEnvoi): Observable<Blob> {
    return this.http.post(`${this.baseUrl}/pdf`, payload, { responseType: 'blob' });
  }

  /** Rapport Excel « présentation » (onglets Rapport, Synthèse, Infos ; totaux en formules). */
  excel(payload: RapportBoPartenaireEnvoi): Observable<Blob> {
    return this.http.post(`${this.baseUrl}/excel`, payload, { responseType: 'blob' });
  }

  /** Nom du client par code agence (clé = code en majuscules), avec les droits du rapport. */
  nomsClients(): Observable<Record<string, string>> {
    return this.http.get<Record<string, string>>(`${this.baseUrl}/noms-clients`);
  }

  envoyer(payload: RapportBoPartenaireEnvoi): Observable<{ message: string; destinataires: number }> {
    return this.http.post<{ message: string; destinataires: number }>(`${this.baseUrl}/envoyer`, payload);
  }
}

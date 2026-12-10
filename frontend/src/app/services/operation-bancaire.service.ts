import { DecisionDoublons, DoublonImportLigne } from '../models/releve-bancaire.model';
import { appendDecisionDoublons } from './releve-bancaire.service';
import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { normaliserStatutDansOperation, normaliserStatutOperation } from '../utils/statut-operation.util';
import { postFormWithProgress } from '../utils/upload-with-progress.util';
import { 
    OperationBancaire, 
    OperationBancaireCreateRequest, 
    OperationBancaireUpdateRequest, 
    OperationBancaireFilter,
    OperationBancaireAudit,
    OperationBancaireAuditStat
} from '../models/operation-bancaire.model';

/** Statuts « 1 », « true », « Successful » affichés « OK » (voir statut-operation.util). */
const normaliserListe = map((ops: OperationBancaire[]) => (ops || []).map(normaliserStatutDansOperation));
const normaliserUne = map((op: OperationBancaire) => normaliserStatutDansOperation(op));

export interface OperationCheckRow {
    operationId: number;
    dateOperation: string;
    agence: string;
    montant: number;
    typeOperation: string;
    status: 'MATCH' | 'ECART';
    banque?: string;
    reference?: string;
    /** Compensation : ID GLPI (colonne ID ticket du suivi compense OP rapproché). */
    idGlpi?: string;
    /** Code pays de l'opération (le backend ne renvoie que les pays visibles de l'utilisateur). */
    pays?: string | null;
    /** Compensation client rapprochée : agence du suivi compense, reportée sur l'opération à la validation. */
    agenceRecuperee?: string | null;
}

export interface OperationCheckResult {
    type: string;
    compensation: boolean;
    total: number;
    matched: number;
    gaps: number;
    rows: OperationCheckRow[];
    /** Compensation : lignes de suivi compense sur la période / restées sans opération. */
    suiviTotal?: number | null;
    suiviNonRapproches?: number | null;
    /** Compensation : détail des lignes de suivi compense de la période. */
    suiviRows?: OperationCheckSuiviRow[] | null;
}

export interface OperationCheckSuiviRow {
    id: number;
    dateOperation: string;
    agence: string;
    montant: number;
    banque?: string;
    reference?: string;
    idGlpi?: string;
    status: 'MATCH' | 'SANS_OPERATION' | 'DEJA_VALIDE';
    operationId?: number | null;
    /** Code pays de la ligne (saisi, sinon déduit de l'agence). */
    pays?: string | null;
}

/** Réponse de l'import d'opérations (doublonsEnAttente : rien n'est enregistré, décision attendue). */
export interface OperationUploadResponse {
  totalRead: number;
  saved: number;
  errors: string[];
  duplicatesIgnored?: number;
  doublonsEnAttente?: boolean;
  doublons?: DoublonImportLigne[];
}

@Injectable({
    providedIn: 'root'
})
export class OperationBancaireService {
    private apiUrl = '/api/operations-bancaires';

    constructor(private http: HttpClient) {}

    private buildContextHeaders(moduleContext?: string): HttpHeaders | undefined {
        return moduleContext ? new HttpHeaders({ 'X-Permission-Module': moduleContext }) : undefined;
    }

    // Récupérer toutes les opérations bancaires
    getAllOperationsBancaires(moduleContext?: string): Observable<OperationBancaire[]> {
        return this.http.get<OperationBancaire[]>(this.apiUrl, { headers: this.buildContextHeaders(moduleContext) }).pipe(normaliserListe);
    }

    // Récupérer une opération bancaire par ID
    getOperationBancaireById(id: number): Observable<OperationBancaire> {
        return this.http.get<OperationBancaire>(`${this.apiUrl}/${id}`).pipe(normaliserUne);
    }

    // Récupérer les opérations bancaires par pays
    getOperationsBancairesByPays(pays: string): Observable<OperationBancaire[]> {
        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/pays/${pays}`).pipe(normaliserListe);
    }

    // Récupérer les opérations bancaires par agence
    getOperationsBancairesByAgence(agence: string): Observable<OperationBancaire[]> {
        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/agence/${agence}`).pipe(normaliserListe);
    }

    // Récupérer les opérations bancaires par statut
    getOperationsBancairesByStatut(statut: string): Observable<OperationBancaire[]> {
        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/statut/${statut}`).pipe(normaliserListe);
    }

    // Récupérer les opérations bancaires par plage de dates
    getOperationsBancairesByDateRange(dateDebut: string, dateFin: string): Observable<OperationBancaire[]> {
        const params = new HttpParams()
            .set('dateDebut', dateDebut)
            .set('dateFin', dateFin);
        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/date-range`, { params }).pipe(normaliserListe);
    }

    // Créer une nouvelle opération bancaire
    createOperationBancaire(operation: OperationBancaireCreateRequest): Observable<OperationBancaire> {
        return this.http.post<OperationBancaire>(this.apiUrl, operation).pipe(normaliserUne);
    }

    // Mettre à jour une opération bancaire
    updateOperationBancaire(id: number, operation: OperationBancaireUpdateRequest): Observable<OperationBancaire> {
        return this.http.put<OperationBancaire>(`${this.apiUrl}/${id}`, operation).pipe(normaliserUne);
    }

    // Mettre à jour en lot le statut des opérations bancaires
    bulkUpdateStatut(ids: number[], statut: string): Observable<number> {
        return this.http.put<number>(`${this.apiUrl}/bulk-statut`, { ids, statut });
    }

    // Top des utilisateurs : actions par utilisateur et type sur la période (dates incluses)
    getAuditSummary(start: string, end: string): Observable<OperationBancaireAuditStat[]> {
        return this.http.get<OperationBancaireAuditStat[]>(`${this.apiUrl}/audit-summary`, { params: { start, end } });
    }

    /**
     * Top des utilisateurs par lignes utiles : actionType = catégorie ('agents' : lignes importées
     * réconciliées OK, 'rapprochement' : lignes validées, 'clotures' : lignes clôturées).
     */
    getAuditRanking(start: string, end: string): Observable<OperationBancaireAuditStat[]> {
        return this.http.get<OperationBancaireAuditStat[]>(`${this.apiUrl}/audit-ranking`, { params: { start, end } });
    }

    /** Notification e-mail de la réconciliation bancaire (OK, validée ou clôturée). */
    sendReconciliationEmail(payload: {
        evenement: 'OK' | 'VALIDE' | 'CLOTURE';
        pays: string;
        banque: string;
        nombre: number;
        details: string;
        destinataires: string[];
        copie: string[];
    }): Observable<{ envoyes: number; total: number }> {
        return this.http.post<{ envoyes: number; total: number }>(`${this.apiUrl}/send-reconciliation-email`, payload);
    }

    // Clôture en lot : traitement « Niveau Group » → « Terminé » (statut inchangé)
    bulkCloturer(ids: number[]): Observable<number> {
        return this.http.put<number>(`${this.apiUrl}/bulk-cloture`, { ids });
    }

    // Historique des actions (utilisateur, date, détail) d'une opération
    getAuditHistory(id: number): Observable<OperationBancaireAudit[]> {
        return this.http.get<OperationBancaireAudit[]>(`${this.apiUrl}/${id}/audit-history`).pipe(
            map(list => (list || []).map(a => a.statutSnapshot == null
                ? a
                : { ...a, statutSnapshot: normaliserStatutOperation(a.statutSnapshot) as string }))
        );
    }

    // Supprimer une opération bancaire
    deleteOperationBancaire(id: number): Observable<boolean> {
        return this.http.delete<boolean>(`${this.apiUrl}/${id}`);
    }

    // Importer des opérations bancaires depuis un fichier (Excel/CSV)
    /** Import avec pourcentage d'envoi (pop-up de progression). */
  uploadWithProgress(file: File, onProgress?: (percent: number) => void, decision?: DecisionDoublons): Promise<OperationUploadResponse> {
    const form = new FormData();
    form.append('file', file);
    appendDecisionDoublons(form, decision);
    return postFormWithProgress<OperationUploadResponse>(this.http, this.apiUrl + '/upload', form, onProgress);
  }

  /** Check d'un type d'opération (compensation : suivi compense ; autres : relevé). */
  check(type: string, dateDebut?: string, dateFin?: string): Observable<OperationCheckResult> {
    // Plage de dates optionnelle (yyyy-MM-dd, bornes incluses) sur la date de l'opération
    const params: Record<string, string> = { type };
    if (dateDebut) params['dateDebut'] = dateDebut;
    if (dateFin) params['dateFin'] = dateFin;
    return this.http.get<OperationCheckResult>(`${this.apiUrl}/check`, { params });
  }

  /** Validation des seules correspondances de compensation : banque et référence reportées (et agence en compensation client). */
  applyCheck(items: { operationId: number; banque?: string; reference?: string; idGlpi?: string; agence?: string | null }[]): Observable<{ updated: number }> {
    return this.http.post<{ updated: number }>(`${this.apiUrl}/check/apply`, items);
  }

  upload(file: File, decision?: DecisionDoublons): Observable<OperationUploadResponse> {
    const form = new FormData();
    form.append('file', file);
    appendDecisionDoublons(form, decision);
    return this.http.post<OperationUploadResponse>(`${this.apiUrl}/upload`, form);
  }

  updateReconStatus(id: number, status: 'OK' | 'KO'): Observable<any> {
    return this.http.put(`${this.apiUrl}/${id}/recon-status?status=${encodeURIComponent(status)}`, {});
  }

    // Télécharger le modèle Excel à utiliser pour l'import
    downloadTemplate(): Observable<Blob> {
        return this.http.get(`${this.apiUrl}/template`, { responseType: 'blob' });
    }

    // Filtrer les opérations bancaires avec des paramètres
    filterOperationsBancaires(filter: OperationBancaireFilter): Observable<OperationBancaire[]> {
        let params = new HttpParams();
        
        if (filter.pays) {
            params = params.set('pays', filter.pays);
        }
        if (filter.codePays) {
            params = params.set('codePays', filter.codePays);
        }
        if (filter.mois) {
            params = params.set('mois', filter.mois);
        }
        if (filter.agence) {
            params = params.set('agence', filter.agence);
        }
        if (filter.typeOperation) {
            params = params.set('typeOperation', filter.typeOperation);
        }
        if (filter.statut) {
            params = params.set('statut', filter.statut);
        }
        if (filter.dateDebut) {
            params = params.set('dateDebut', filter.dateDebut);
        }
        if (filter.dateFin) {
            params = params.set('dateFin', filter.dateFin);
        }
        if (filter.reference) {
            params = params.set('reference', filter.reference);
        }

        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/filter`, { params }).pipe(normaliserListe);
    }

    // Récupérer les opérations bancaires récentes
    getRecentOperationsBancaires(limit: number = 10): Observable<OperationBancaire[]> {
        return this.http.get<OperationBancaire[]>(`${this.apiUrl}/recent?limit=${limit}`).pipe(normaliserListe);
    }

    // Récupérer la liste des pays uniques
    getDistinctPays(): Observable<string[]> {
        return this.http.get<string[]>(`${this.apiUrl}/pays/list`);
    }

    // Récupérer la liste des agences uniques
    getDistinctAgences(): Observable<string[]> {
        return this.http.get<string[]>(`${this.apiUrl}/agence/list`);
    }

    // Récupérer la liste des types d'opération uniques
    getDistinctTypesOperation(): Observable<string[]> {
        return this.http.get<string[]>(`${this.apiUrl}/type-operation/list`);
    }

    // Récupérer les banques (colonne bo) déjà présentes sur les opérations
    getDistinctBanques(paysValues: string[]): Observable<string[]> {
        return this.http.get<string[]>(`${this.apiUrl}/bo/list`, { params: { pays: paysValues } });
    }
}


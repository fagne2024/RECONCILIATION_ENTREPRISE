import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import {
  ConditionValueMapping,
  ColumnNormalizationPlan,
  ModelColumnEquivalence
} from '../utils/model-column-normalization.util';
import { equivalencesDesModeles, normaliserLignesVersModele } from '../traitement-modele/traitement-modele.pipeline';

/**
 * Configuration > Normalisation modèle : en-têtes équivalents des colonnes par défaut.
 * Sert à l'écran de configuration et, au chargement des fichiers (traitement,
 * réconciliation), à renommer les en-têtes équivalents avec les noms par défaut.
 */
@Injectable({ providedIn: 'root' })
export class ModelNormalizationService {

  private readonly apiUrl = '/api/configuration/normalisation';

  /** Toutes les équivalences de l'entreprise, chargées une fois (invalidées à l'enregistrement). */
  private allCache: Promise<ModelColumnEquivalence[]> | null = null;
  /** Date de chargement du cache : au-delà de CACHE_TTL_MS, les équivalences sont relues. */
  private allCacheAt = 0;
  /**
   * Durée de vie courte : un traitement lit les équivalences plusieurs fois en quelques
   * secondes, mais une modification faite depuis un autre onglet ou un autre compte doit
   * être prise en compte au traitement suivant (sinon colonnes non renommées, lignes filtrées).
   */
  private static readonly CACHE_TTL_MS = 15000;

  constructor(private http: HttpClient) {}

  list(modelId?: string): Observable<ModelColumnEquivalence[]> {
    const url = modelId ? `${this.apiUrl}?modelId=${encodeURIComponent(modelId)}` : this.apiUrl;
    return this.http.get<ModelColumnEquivalence[]>(url);
  }

  /** Remplace les équivalences d'un modèle (les colonnes sans équivalent sont supprimées). */
  replaceForModel(modelId: string, items: ModelColumnEquivalence[]): Observable<ModelColumnEquivalence[]> {
    const body = items.map(i => ({ columnName: i.columnName, equivalents: i.equivalents, conditions: i.conditions || [] }));
    return this.http
      .put<ModelColumnEquivalence[]>(`${this.apiUrl}/models/${encodeURIComponent(modelId)}`, body)
      .pipe(tap(() => this.invalidate()));
  }

  invalidate(): void {
    this.allCache = null;
  }

  /**
   * Équivalences des modèles demandés (dans l'ordre des modèles). Ne bloque jamais un
   * traitement : en cas d'erreur réseau ou de droits, renvoie une liste vide.
   */
  async getForModels(modelIds: ReadonlyArray<string | null | undefined>): Promise<ModelColumnEquivalence[]> {
    const ids = modelIds.filter((id): id is string => !!id);
    if (!ids.length) {
      return [];
    }
    if (!this.allCache || Date.now() - this.allCacheAt > ModelNormalizationService.CACHE_TTL_MS) {
      this.allCacheAt = Date.now();
      this.allCache = firstValueFrom(this.list()).catch(() => {
        this.allCache = null;
        return [];
      });
    }
    return equivalencesDesModeles(await this.allCache, ids);
  }

  /**
   * Contrôle les colonnes d'un fichier chargé : si une colonne par défaut des modèles est
   * absente, l'en-tête équivalent configuré est renommé avec le nom par défaut (jamais copié).
   * `templateColumns` : colonnes du vrai fichier modèle ; un équivalent qui en fait partie est
   * une erreur de configuration, ignorée et signalée (sinon la colonne disparaîtrait).
   */
  async normalizeRows(
    rows: Record<string, string>[],
    modelIds: ReadonlyArray<string | null | undefined>,
    yieldFn?: () => Promise<void> | void,
    templateColumns: readonly string[] = [],
    builtIn?: { equivalences: readonly ModelColumnEquivalence[]; modelColumns: readonly string[] },
    /** Renommages de valeurs du modèle : une condition reconnaît aussi la valeur d'origine. */
    valueMappings?: readonly ConditionValueMapping[] | null
  ): Promise<{ rows: Record<string, string>[]; plan: ColumnNormalizationPlan }> {
    if (!rows?.length) {
      return { rows, plan: { renames: [], missing: [], ignored: [] } };
    }
    // Même normalisation que le traitement serveur (traitement-modele.pipeline.ts).
    return normaliserLignesVersModele(rows, await this.getForModels(modelIds), templateColumns, builtIn, valueMappings, yieldFn);
  }
}

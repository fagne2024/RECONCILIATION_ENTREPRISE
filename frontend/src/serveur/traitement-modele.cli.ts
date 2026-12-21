/**
 * Traitement serveur d'un fichier par un modèle (extractions BigQuery) : même chaîne que l'écran
 * Traitement ({@link traiterLignesModele}), exécutée par Node.
 *
 * Assemblé par {@code npm run build:traitement-serveur} dans
 * {@code backend/src/main/resources/traitement-serveur/traitement-modele.js} (les modules Angular
 * y sont remplacés par des bouchons : seul le code des modèles est utilisé).
 *
 * Usage : {@code node traitement-modele.js <entree.json>}. Le fichier d'entrée (écrit par le backend,
 * {@code TraitementModeleServeur}) contient les chemins et la configuration lue en base, sous la
 * même forme que les réponses de l'API au navigateur :
 * <pre>
 * { csvEntree, csvSortie, rapport, modelId, models: [...], columnRules: [...],
 *   equivalences: [...], colonnesFichierModele: [...], env, pays }
 * </pre>
 * Le rapport JSON écrit à la fin : {@code { ok, lignesLues, lignesFinales, doublonsRetires,
 * colonnes, messages, erreur }}. Code de sortie 0 si le fichier final est écrit, 2 sinon.
 */
import * as fs from 'fs';
import { I18nService } from '../app/services/i18n/i18n.service';
import { ModelPreProcessingService } from '../app/services/model-preprocessing.service';
import { AutoProcessingModel, normaliserModeleApi } from '../app/services/auto-processing.service';
import { ColumnProcessingRule } from '../app/models/column-processing-rule.model';
import { BANK_BUILT_IN_EQUIVALENCES, describeColumnNormalization } from '../app/utils/model-column-normalization.util';
import {
  colonnesAttenduesModele,
  configurationEffectiveServeur,
  equivalencesDesModeles,
  normaliserLignesVersModele,
  traiterLignesModele
} from '../app/traitement-modele/traitement-modele.pipeline';
import fr from '../assets/i18n/fr.json';

interface Entree {
  csvEntree: string;
  csvSortie: string;
  rapport: string;
  modelId: string;
  models: any[];
  columnRules: ColumnProcessingRule[];
  equivalences: any[];
  colonnesFichierModele: string[];
  env?: string | null;
  pays?: string | null;
}

interface Rapport {
  ok: boolean;
  lignesLues: number;
  lignesFinales: number;
  doublonsRetires: number;
  colonnes: string[];
  messages: string[];
  erreur?: string;
}

// --------------------------------------------------------------------------- Traductions

/** Messages en français (langue de référence), comme ngx-translate : {{param}} remplacé. */
function installerTraductions(): void {
  const chercher = (cle: string): unknown =>
    cle.split('.').reduce<any>((o, k) => (o && typeof o === 'object' ? o[k] : undefined), fr);
  const instant = (cle: string, params?: Record<string, unknown>): string => {
    const brut = chercher(cle);
    if (typeof brut !== 'string') {
      return cle;
    }
    return brut.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => {
      const v = params?.[p];
      return v === undefined || v === null ? '' : String(v);
    });
  };
  (I18nService as any).instance = { translate: { instant } };
}

// --------------------------------------------------------------------------- CSV

/** CSV écrit par l'extraction BigQuery : « ; » sans guillemets (repli tabulation / virgule). */
export function lireCsv(texte: string): Record<string, string>[] {
  const contenu = texte.charCodeAt(0) === 0xfeff ? texte.slice(1) : texte;
  const lignes = contenu.split(/\r?\n/);
  const entete = lignes[0] ?? '';
  const sep = entete.includes(';') ? ';' : entete.includes('\t') ? '\t' : ',';
  const colonnes = entete.split(sep).map(c => c.trim());
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lignes.length; i++) {
    const ligne = lignes[i];
    if (!ligne.trim()) {
      continue;
    }
    const valeurs = ligne.split(sep);
    const row: Record<string, string> = {};
    for (let c = 0; c < colonnes.length; c++) {
      if (colonnes[c]) {
        row[colonnes[c]] = (valeurs[c] ?? '').trim();
      }
    }
    rows.push(row);
  }
  return rows;
}

/** Même format que l'extraction : lu tel quel par le Lanceur (pas de guillemets, pas de BOM). */
export function ecrireCsv(rows: Record<string, unknown>[], colonnes: string[]): string {
  const propre = (v: unknown) => (v === undefined || v === null ? '' : String(v)).replace(/[;"\r\n]/g, ' ').trim();
  const out: string[] = [colonnes.map(propre).join(';')];
  for (const row of rows) {
    out.push(colonnes.map(c => propre(row[c])).join(';'));
  }
  return out.join('\n') + '\n';
}

// --------------------------------------------------------------------------- Traitement

export async function traiter(entree: Entree): Promise<Rapport> {
  const messages: string[] = [];
  const service = new ModelPreProcessingService();
  const models: AutoProcessingModel[] = (entree.models || []).map(normaliserModeleApi);
  const model = models.find(m => m.id === entree.modelId || m.modelId === entree.modelId
    || String(m.dbId ?? '') === String(entree.modelId));
  if (!model) {
    throw new Error(`Modèle introuvable : ${entree.modelId}`);
  }
  const columnRules = entree.columnRules || [];
  const colonnesFichierModele = (entree.colonnesFichierModele || []).map(c => String(c).trim()).filter(Boolean);

  const lues = lireCsv(fs.readFileSync(entree.csvEntree, 'utf8'));
  const rapport: Rapport = { ok: false, lignesLues: lues.length, lignesFinales: 0, doublonsRetires: 0, colonnes: [], messages };
  if (!lues.length) {
    rapport.erreur = 'Aucune ligne dans l\'extraction.';
    return rapport;
  }

  // Normalisation modèle (équivalences), comme l'écran pour un fichier unique.
  const expectedHeaderColumns = colonnesAttenduesModele(service, model, columnRules, colonnesFichierModele);
  const bankModelColumns = model.bankModel
    ? Array.from(new Set([...expectedHeaderColumns, ...colonnesFichierModele]))
    : [];
  const normalisation = await normaliserLignesVersModele(
    lues,
    equivalencesDesModeles(entree.equivalences || [], [model.modelId, model.id]),
    colonnesFichierModele,
    model.bankModel ? { equivalences: BANK_BUILT_IN_EQUIVALENCES, modelColumns: bankModelColumns } : undefined,
    model.preProcessingConfig?.valueMappings
  );
  const messageNormalisation = describeColumnNormalization(normalisation.plan);
  if (messageNormalisation) {
    messages.push(messageNormalisation);
  }

  const resultat = await traiterLignesModele(normalisation.rows, {
    model,
    allModels: models,
    columnRules,
    templateColumns: colonnesFichierModele,
    expectedHeaderColumns,
    preProcessingConfig: configurationEffectiveServeur(model, { env: entree.env, pays: entree.pays }),
    service
  });

  if (resultat.etat === 'echec') {
    const raisons: Record<string, string> = {
      'vide-apres-pretraitement': I18nService.t('FU.msg.aucuneLigneRestanteApresPreTraitement'),
      'aucun-resultat-regles': I18nService.t('FU.msg.aucunResultatApresApplicationDesRegles'),
      'aucune-ligne-unique': I18nService.t('FU.msg.aucuneLigneUniqueApresDeduplication')
    };
    rapport.erreur = [raisons[resultat.raison] ?? resultat.raison, resultat.message, resultat.ignoredFiltersMessage]
      .filter(Boolean).join(' ');
    return rapport;
  }

  for (const m of [resultat.ignoredFiltersMessage, resultat.ignoredColumnsMessage, resultat.preProcessingResultMessage]) {
    if (m) messages.push(m);
  }
  if (resultat.duplicatesRemoved > 0) {
    messages.push(I18nService.t('FU.msg.doublonSRetireS', { p0: model.name, p1: resultat.duplicatesRemoved.toLocaleString('fr-FR') })
      + (resultat.dedupColumns.length ? I18nService.t('FU.msg.cle', { p0: resultat.dedupColumns.join(', ') }) : ''));
  }
  const colonnes = resultat.columns.length ? resultat.columns : Object.keys(resultat.rows[0] ?? {});
  fs.writeFileSync(entree.csvSortie, ecrireCsv(resultat.rows, colonnes), 'utf8');
  rapport.ok = true;
  rapport.lignesFinales = resultat.rows.length;
  rapport.doublonsRetires = resultat.duplicatesRemoved;
  rapport.colonnes = colonnes;
  return rapport;
}

async function main(): Promise<void> {
  const chemin = process.argv[2];
  if (!chemin) {
    console.error('Usage : node traitement-modele.js <entree.json>');
    process.exit(64);
  }
  installerTraductions();
  // Les journaux de diagnostic de l'écran (console.info / console.error) ne vont pas dans le rapport.
  const entree: Entree = JSON.parse(fs.readFileSync(chemin, 'utf8'));
  let rapport: Rapport;
  try {
    rapport = await traiter(entree);
  } catch (e: any) {
    rapport = { ok: false, lignesLues: 0, lignesFinales: 0, doublonsRetires: 0, colonnes: [], messages: [], erreur: e?.message || String(e) };
  }
  fs.writeFileSync(entree.rapport, JSON.stringify(rapport), 'utf8');
  process.exit(rapport.ok ? 0 : 2);
}

if (require.main === module) {
  void main();
}

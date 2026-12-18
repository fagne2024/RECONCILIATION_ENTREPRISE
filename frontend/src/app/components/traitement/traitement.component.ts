import { removeSpecialStrings } from '../../utils/special-string-removal.util';
import { Component, OnInit, ChangeDetectorRef, AfterViewInit, ViewChild, ViewContainerRef, TemplateRef, inject, OnDestroy } from '@angular/core';
import { convertPdfFiles, isPdfFile } from '../../utils/pdf-table-extractor.util';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { RowCollection } from '../../traitement/row-collection';
import { rattacherLignesDebordantes } from '../../utils/lignes-debordantes.util';
import { applyExtraction as extraireValeur, defaultExtractionColumnName, ExtractionType } from '../../utils/column-extraction.util';
import { TranslateService } from '@ngx-translate/core';
import { FormBuilder, FormGroup, FormControl } from '@angular/forms';
import { MatSelect, MatSelectChange } from '@angular/material/select';
import { FieldTypeDetectionService, ColumnAnalysis } from '../../services/field-type-detection.service';
import { DataProcessingService } from '../../services/data-processing.service';
import { TraitementLotService, TraitementLotResume, TraitementLigne, TraitementOperation, TraitementConditionDedoublonnage, OperateurCondition } from '../../services/traitement-lot.service';
import { remplitConditionDedoublonnage, OPERATEURS_CONDITION } from '../../utils/cross-dedup.util';
import { TraitementFeuillesService } from '../../services/traitement-feuilles.service';
import { ExportOptimizationService, ExportProgress } from '../../services/export-optimization.service';
import { fixGarbledCharacters } from '../../utils/encoding-fixer';
import { readCsvFileUltraFast, parseCsvWithHeaderPlan, CsvParsedTable, CsvRowRange } from '../../utils/fast-csv-reader.util';
import {
  findGdjHeaderLineIndexInCsvLines,
  looksLikeGdjReportPreamble,
  looksLikeGdjTransactionalHeader
} from '../../utils/model-header-detection.util';
import { buildConcatenatedValue, joinSideBySide } from '../../utils/concat.util';
import { chooseBatchHeaderSet } from '../../utils/bilingual-column.util';
import { alignRowsToHeaders } from '../../utils/row-column.util';
import {
  preserveLeadingZeroString,
  finalizeTextPreserveColumnValue,
  formatCellForCsvExport,
  keepCharactersFromString,
  finalizeRemoveCharactersCell,
  applyRemoveCharactersWithLeadingZero,
  LeadingZeroMode,
  isMsisdnPreserveColumn,
  isLeadingZeroNumericString
} from '../../utils/text-cell.util';
import { renameKeyPreservingOrder, normalizeColumnKey, swapKeysPreservingPositions } from '../../utils/row-column.util';
import { resolveCanonicalColumnId } from '../../utils/bilingual-column.util';
import { ModelNormalizationService } from '../../services/model-normalization.service';
import {
  ColumnRename,
  describeColumnNormalization,
  expandConditionValuesWithMappings,
  mergedSourceHeaders,
  ModelColumnEquivalence,
  resolveRenameValue,
  normalizeHeaderKey,
  planColumnNormalization,
  renameRowColumns
} from '../../utils/model-column-normalization.util';
import { AutoProcessingService, AutoProcessingModel } from '../../services/auto-processing.service';
import * as Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { lireClasseurExcel } from '../../utils/xlsx-lecture-sure.util';
import { I18nService } from '../../services/i18n/i18n.service';

/** Détail d'un fichier CSV du lot : ce qui a été détecté pour lui. */
interface CsvBatchFileInfo {
  name: string;
  delimiter: string;
  headerLine: number;
  dataStartLine: number;
  rowCount: number;
  headerSource: CsvParsedTable['headerSource'];
}

/** Lot CSV finalisé : en-têtes et lignes communs, identiques entre aperçu et confirmation. */
interface CsvBatchResult {
  headers: string[];
  rows: Record<string, string>[];
  files: CsvBatchFileInfo[];
}
import * as ExcelJS from 'exceljs';
import * as JSZip from 'jszip';
import { saveAs } from 'file-saver';
import { DriveSaveFile } from '../drive-save-dialog/drive-save-dialog.component';
import { HttpErrorResponse } from '@angular/common/http';
import { ExcelConversionService } from '../../services/excel-conversion.service';
import { ConfigurationCalculService } from '../../services/configuration-calcul.service';
import { getTimezoneShiftCountries, resolveTimezoneShiftHours, shiftDateTimeValue } from '../../utils/timezone-shift.util';

export interface ProcessingPopupState {
  visible: boolean;
  status: 'running' | 'success' | 'warning' | 'error';
  progress: number;
  step: string;
  currentFile: number;
  totalFiles: number;
  message: string;
  summary: string;
  errors: string[];
  elapsed: string;
  /** Taille totale de la sélection, en Mo (affichage). */
  tailleMo: string;
  /** Mode de traitement retenu : navigateur ou serveur. */
  mode: string;
}

/** Un filtre de la section « Filtrer les lignes » en traitement serveur. */
interface FiltreServeur {
  id: number;
  colonne: string;
  /** Valeurs distinctes de la colonne dans le lot, avec leur nombre de lignes. */
  valeurs: { valeur: string; nb: number }[];
  /** Valeurs cochées (lignes conservées). */
  selection: string[];
  recherche: string;
  chargement: boolean;
  tronque: boolean;
  erreur: string;
}

import { PopupService } from '../../services/popup.service';
import { firstValueFrom } from 'rxjs';
import { PaysService, PAYS_TRAITEMENT_PAR_DEFAUT } from '../../services/pays.service';
import { ENV_COLUMN_NAME, ENV_COLUMN_OPTIONS, PAYS_COLUMN_NAME } from '../../services/auto-processing.service';
import { countryIsoCode } from '../../utils/country-codes.util';
import { detectCompactDateTimeColumns, formatCompactDateTime, isCompactDateTimeValue } from '../../utils/date-format.util';
import { ModelCondition, rowMatchesModelConditions } from '../../utils/model-conditions.util';
/** Renommage de valeurs dans /traitement (même forme que ModelColumnValueMapping des modèles). */
interface TraitementValueRename {
  id: number;
  column: string;
  fromValue: string;
  /** Renomme les cellules vides de la colonne (fromValue ignoré). */
  fromEmpty: boolean;
  toValue: string;
  conditions?: ModelCondition[];
}

@Component({
  selector: 'app-traitement',
  templateUrl: './traitement.component.html',
  styleUrls: ['./traitement.component.scss']
})
export class TraitementComponent implements OnInit, AfterViewInit, OnDestroy {
  readonly LOCAL_STORAGE_KEY = 'traitement_data';
  readonly LOCAL_STORAGE_COLUMN_ORDER_KEY = 'traitement_column_order';
  selectedFiles: File[] = [];
  /** Sauvegarde périodique de l'état dans le localStorage, arrêtée à la destruction du composant. */
  private sauvegardeEtatTimer?: ReturnType<typeof setInterval>;
  // Lignes stockées de façon compacte (voir traitement/row-collection.ts). Les setters acceptent
  // un tableau d'objets ou une collection ; les mutations passent par mutateEach / setAt.
  private _combinedRows = new RowCollection();
  get combinedRows(): RowCollection { return this._combinedRows; }
  set combinedRows(value: any) { this._combinedRows = RowCollection.from(value); }
  columns: string[] = [];
  dedupCols: string[] = [];
  // Dédoublonnage croisé : valeurs de la colonne A comparées à celles de la colonne B
  crossDedupColA = '';
  crossDedupColB = '';
  // Côté sur lequel les lignes en doublon sont supprimées (un seul côté, l'autre est conservé)
  crossDedupCote: 'A' | 'B' = 'A';
  // Condition optionnelle sur une autre colonne : seules les lignes qui la remplissent
  // participent au dédoublonnage (les autres sont conservées telles quelles).
  dedupCondCol = '';
  dedupCondOp: OperateurCondition = 'EGAL';
  dedupCondValeurs = '';
  // Liste des valeurs de la colonne de condition (opérateurs EGAL / DIFFERENT)
  dedupCondValeursDispo: string[] = [];
  dedupCondSelection: string[] = [];
  dedupCondRecherche = '';
  dedupCondTronque = false;
  dedupCondChargement = false;
  private readonly maxValeursCondition = 2000;
  formatOptions: any = {
    removeCharacters: false,
    removeSpecialStrings: false,
    removeNumbers: false,
    removeIndicatif: false,
    removeDecimals: false,
    keepLastDigits: false,
    removeZeroDecimals: false,
    compactDate: false,
    removeSpaces: false,
    swapHeaders: false
  };
  /** « Intervertir deux en-têtes » : en-têtes A et B choisis. */
  swapHeaderA = '';
  swapHeaderB = '';
  /**
   * « Renommer des valeurs » : correspondances valeur actuelle → nouveau libellé, comme la rubrique
   * « Renommer les valeurs de colonnes » du traitement automatique (modèles).
   */
  valueRenames: TraitementValueRename[] = [];
  private nextValueRenameId = 1;
  /** Valeurs distinctes proposées par colonne (calculées à la demande, vidées à chaque modification). */
  private valueRenameSuggestionsCache = new Map<string, string[]>();
  readonly valueRenameSuggestionsMax = 2000;
  extractCol: string = '';
  extractType: string = '';
  extractCount: number = 1;
  extractKey: string = '';
  extractStart: number = 1;
  selectedCols: string[] = [];
  successMsg: any = {};
  errorMsg: any = {};
  selectedDateFormat: string = 'yyyy-MM-dd';
  exportTypeCol: string = '';
  exportTypeValues: string[] = [];
  exportTypeSelected: string[] = [];
  exportTypeFormat: 'csv' | 'xls' | 'xlsx' = 'xlsx';
  private _allRows = new RowCollection();
  get allRows(): RowCollection { return this._allRows; }
  set allRows(value: any) { this._allRows = RowCollection.from(value); }
  allColumns: string[] = [];
  private _originalRows = new RowCollection(); // Ajout pour garder toutes les données d'origine
  get originalRows(): RowCollection { return this._originalRows; }
  set originalRows(value: any) { this._originalRows = RowCollection.from(value); }
  // Ajout d'un flag pour savoir si une sélection a été appliquée
  selectionApplied: boolean = false;

  // --- FILTRAGE DYNAMIQUE ---
  selectedFilterColumn: string = '';
  filterValues: string[] = [];
  selectedFilterValues: string[] = [];
  filteredRows: any[] = [];
  filterApplied: boolean = false;

  // --- FILTRES MULTIPLES ---
  multipleFilters: Array<{
    id: string;
    column: string;
    values: string[];
    selectedValues: string[];
    filterValues: string[];
    filteredFilterValues: string[];
    enabled: boolean;
  }> = [];
  nextFilterId: number = 1;

  // --- CONTRÔLES DE RECHERCHE POUR COHÉRENCE AVEC LES FILTRES ---
  filterValueSearchCtrl = new FormControl('');
  filteredFilterValues: string[] = [];
  @ViewChild('filterValueSelect') filterValueSelect!: MatSelect;

  // --- CONCATÉNATION DE COLONNES (MULTI) ---
  concatCols: string[] = [];
  concatNewCol: string = '';
  concatSeparator: string = '';
  /** Fusion côte à côte dans la 1re colonne choisie (en-tête conservé, autres colonnes retirées). */
  concatMergeIntoFirst = false;
  /** Après concaténation dans une nouvelle colonne, les colonnes sources sont retirées. */
  concatRemoveSources = true;
  concatOrderMode: boolean = false;

  // --- RENOMMAGE D'EN-TÊTES ---
  renameSourceCol: string = '';
  renameNewName: string = '';

  exportTypePrefix: string = '';
  exportTypeSuffix: string = '';
  exportTypeCustomSuffix: string = '';
  exportTypeDescription: string = '';

  // --- EXPORT PAR DATE ---
  exportDateCol: string = '';
  exportDatePeriod: 'day' | 'week' | 'month' | 'hour' | 'timerange' = 'day';
  exportDateFormat: 'csv' | 'xls' | 'xlsx' = 'xlsx';
  exportDatePrefix: string = 'export';
  exportTimeRangeMinutes: number = 60;
  detectedPeriods: Array<{ label: string; count: number; key: string }> = [];

  // --- GESTION DES CARACTÈRES ---
  removeCharMode: 'remove' | 'keep' = 'remove';
  removeCharPosition: 'start' | 'end' | 'specific' = 'start';
  removeCharCount: number = 1;
  removeCharLeadingZeroMode: LeadingZeroMode = 'none';
  removeCharSpecificPosition: number = 1;

  // --- SUPPRESSION DE CARACTÈRES SPÉCIAUX ---
  specialStringToRemove: string = '';
  specialStringRemovalMode: 'all' | 'start' | 'end' = 'all';

  // --- SUPPRESSION D'INDICATIF ---
  indicatifType: 'international' | 'national' | 'custom' = 'international';
  customIndicatif: string = '+33';
  indicatifLength: number = 2;

  // --- GARDER N DERNIERS DIGITS ---
  keepLastDigitsCount: number = 3;

  // --- SUPPRESSION DE DÉCIMALES ---
  decimalSeparator: ',' | '.' = ',';
  keepTrailingZeros: boolean = false;

  // --- SUPPRESSION .0 SUR LES DATES ---
  // Pas de propriétés supplémentaires nécessaires pour cette option

  // --- SUPPRESSION D'ESPACES ---
  removeSpacesType: 'all' | 'leading' | 'trailing' | 'multiple' = 'all';

  // --- SUPPRESSION DE CARACTÈRES SPÉCIFIQUES ---
  specificCharactersToRemove: string = '';
  removeSpecificCharactersCaseSensitive: boolean = true;
  
  // --- INSERTION DE CARACTÈRES ---
  charactersToInsert: string = '';
  insertPosition: 'start' | 'end' | 'specific' = 'start';
  insertSpecificPosition: number = 1;
  
  // --- PROPRIÉTÉS POUR LE FILTRAGE PAR VALEUR EXACTE ---
  filterByExactValue: boolean = false;
  exactValueToFilter: string = '';
  exactValueColumn: string = '';

  // --- DÉTECTION AUTOMATIQUE DE SÉPARATEUR CSV ---
  detectedDelimiter: string = ';';
  delimiterDetectionEnabled: boolean = true;
  csvPreviewData: any[] = [];
  csvPreviewColumns: string[] = [];
  showCsvPreview: boolean = false;
  csvContentToProcess: string = '';

  // --- DÉTECTION AUTOMATIQUE DES TYPES DE CHAMPS ---
  fieldTypeAnalysis: ColumnAnalysis[] = [];
  showFieldTypeAnalysis: boolean = false;
  autoFormattingEnabled: boolean = true;
  formattingRecommendations: any[] = [];
  csvFileToProcess: File | null = null;

  // --- DÉTECTION FICHIERS GDJ (LA GABONAISE DES JEUX) ---
  isGdjFile: boolean = false;
  gdjHeaderRowIndex: number = -1;

  // --- FLAG POUR IMPORT DEPUIS PRÉVISUALISATION ---
  /** Indique si l'import a été confirmé depuis la prévisualisation CSV.
   *  Si true, les filtres automatiques spécifiques aux modèles (Orange Money, GDJ) ne sont pas appliqués. */
  private isImportFromPreview: boolean = false;

  // --- PARAMÉTRAGE OPTIONNEL DES LIGNES CSV (après chargement) ---
  /** Paramétrage manuel activé : ligne d'en-tête et première ligne de données (1-based, lignes brutes). */
  csvRowRangeEnabled: boolean = false;
  csvHeaderLineInput: number | null = null;
  csvDataLineInput: number | null = null;
  csvRowRangeError: string = '';
  /** Valeurs détectées automatiquement, affichées comme repère. */
  csvAutoHeaderLine: number | null = null;
  csvAutoDataLine: number | null = null;
  /** Premières lignes brutes du fichier, numérotées. */
  csvRawPreviewLines: { n: number; text: string }[] = [];
  /** Paramétrage appliqué au traitement ; null = détection automatique. */
  csvRowRange: CsvRowRange | null = null;
  /** Détail par fichier du lot affiché dans l'aperçu. */
  csvBatchFiles: CsvBatchFileInfo[] = [];
  csvPreviewRowCount: number = 0;
  private csvRenderSeq: number = 0;

  // --- COMPARAISON DES COLONNES AVEC UN MODÈLE ---
  modelList: AutoProcessingModel[] = [];
  selectedModelId: string = '';
  /** Colonnes cibles du modèle sélectionné. */
  modelColumns: string[] = [];
  /** En-têtes équivalents configurés pour le modèle sélectionné (clé normalisée → équivalents). */
  private modelColumnEquivalents = new Map<string, Set<string>>();
  /** Équivalences brutes du modèle sélectionné (Configuration > Normalisation modèle). */
  private modelEquivalenceList: ModelColumnEquivalence[] = [];
  modelColumnsLoading: boolean = false;
  /** Colonne du modèle -> colonne du traitement liée ('' = non liée). */
  modelLinks: Record<string, string> = {};
  modelLinkMessage: string = '';
  /** Vrai si l'utilisateur a choisi le modèle à la main : la détection automatique ne le remplace plus. */
  modelChosenManually: boolean = false;
  modelDetectionMessage: string = '';

  // --- EN-TÊTES MULTILINGUES (plusieurs fichiers) ---
  /** Fichiers dont les en-têtes sont en plusieurs langues : la langue retenue est imposée. */
  multiLanguageHeaders: boolean = false;
  batchHeaderLanguage: 'fr' | 'en' = 'fr';

  /** Nombre de fichiers CSV sélectionnés. */
  get csvSelectedCount(): number {
    return this.selectedFiles.filter(f => this.isCsvTextExtension(f.name)).length;
  }

  // --- PAGINATION ET AFFICHAGE ---
  currentPage: number = 1;
  rowsPerPage: number = 100;
  maxDisplayedRows: number = 1000;
  showAllRows: boolean = false;
  displayedRows: any[] = [];

  // --- RÉORGANISATION DES COLONNES ---
  isColumnReorderMode: boolean = false;
  reorderedColumns: string[] = [];
  draggedColumn: string | null = null;
  dragOverColumn: string | null = null;

  // --- INDICATEURS DE PROGRESSION ---
  isProcessing: boolean = false;
  processingProgress: number = 0;
  processingMessage: string = '';
  totalFilesToProcess: number = 0;
  currentFileIndex: number = 0;
  fileProcessStats: { name: string; rows: number; status: 'succès' | 'erreur'; errorMsg?: string }[] = [];

  // Optimisations pour gros fichiers
  private worker: Worker | null = null;
  private processingQueue: any[] = [];
  private isProcessingQueue: boolean = false;
  private chunkSize: number = 5000; // Taille optimisée pour 50k lignes
  private maxConcurrentChunks: number = 4;
  private activeChunks: number = 0;

  // Sélection de colonnes par option de formatage
  formatSelections: { [key: string]: string[] } = {
    removeCharacters: [],
    removeSpecialStrings: [],
    removeNumbers: [],
    removeIndicatif: [],
    removeDecimals: [],
    keepLastDigits: [],
    removeZeroDecimals: [],
    compactDate: [],
    removeSpaces: []
  };

  // --- DÉCALAGE HORAIRE (colonne date + heure) ---
  /** Pays du décalage horaire : liste intégrée + pays du référentiel ayant un décalage GMT. */
  get timezoneCountries() {
    return getTimezoneShiftCountries();
  }
  /** Code pays choisi, ou 'custom' pour saisir le décalage à la main. */
  timezoneCountry = '';
  /** false (défaut) : heure du Sénégal → heure du pays ; true : heure du pays → heure du Sénégal. */
  timezoneToReference = false;
  timezoneCustomHours = 0;
  timezoneColumns: string[] = [];
  /** Décalages déjà appliqués par colonne (alerte contre une double application). */
  timezoneApplied: Record<string, number> = {};

  // --- SÉPARATION DES FEUILLES EXCEL ---
  readonly sheetSplitDefaultHeader: string[] = [
    'N°',
    'Date',
    'Heure',
    'Référence',
    'Service',
    'Paiement',
    'Statut',
    'Mode',
    'N° de Compte',
    'Wallet',
    'N° Pseudo',
    'N° de Compte',
    'Wallet',
    'Débit',
    'Crédit',
    'Compte: 657376636',
    'Sous-réseau'
  ];
  sheetSplitHeaderText: string = this.sheetSplitDefaultHeader.join('; ');
  sheetSplitApplyHeaderFromSecondSheet: boolean = true;
  sheetSplitFile: File | null = null;
  sheetSplitIsProcessing: boolean = false;
  sheetSplitConversionInProgress: boolean = false;
  sheetSplitConversionMessage: string = '';
  sheetSplitProgress: string = '';
  sheetSplitConversionProgress: number = 0; // Pourcentage de progression (0-100)
  sheetSplitConversionElapsedTime: number = 0; // Temps écoulé en secondes
  sheetSplitConversionProgressInterval: any = null; // Intervalle pour mettre à jour la progression
  sheetSplitResults: Array<{ sheetName: string; rows: number; fileName: string }> = [];
  sheetSplitColumnWidths: number[] = [8, 12, 10, 15, 12, 12, 10, 8, 15, 10, 12, 15, 10, 12, 12, 20, 15];
  sheetSplitZipName: string = '';
  /** Affiché quand la conversion .xls en navigateur échoue, pour proposer la macro Excel. */
  showSheetSplitExcelFallbackHelp: boolean = false;
  /** Retour visuel après la copie du code VBA. */
  sheetSplitVbaCopied: boolean = false;
  private sheetSplitVbaCopyTimeout: any = null;

  /** Macro VBA de secours pour séparer les feuilles dans Excel (en-tête 17 colonnes). */
  readonly SHEET_SPLIT_VBA_MACRO = `Sub SeparerFeuillesEnteteComplet()
    Dim ws As Worksheet
    Dim cheminOriginal As String
    Dim classeurOriginal As Workbook
    Dim i As Integer
    Dim entetePersonnalise As Variant
    
    ' Définir l'en-tête personnalisé avec 17 colonnes
    entetePersonnalise = Array("N°", "Date", "Heure", "Référence", "Service", "Paiement", "Statut", "Mode", _
                              "N° de Compte", "Wallet", "N° Pseudo", "N° de Compte", "Wallet", "Débit", "Crédit", _
                              "Compte: 657376636", "Sous-réseau")
    
    ' Sauvegarder la référence au classeur original
    Set classeurOriginal = ThisWorkbook
    cheminOriginal = classeurOriginal.Path
    
    ' Désactiver les alertes pour éviter les interruptions
    Application.DisplayAlerts = False
    
    ' Traiter chaque feuille une par une
    For i = 1 To classeurOriginal.Worksheets.Count
        Set ws = classeurOriginal.Worksheets(i)
        
        ' Copier la feuille (cela crée automatiquement un nouveau classeur)
        ws.Copy
        
        If i > 1 Then
            ' Insérer une ligne au début pour l'en-tête
            ActiveSheet.Rows("1:1").Insert Shift:=xlDown
            
            ' Ajouter l'en-tête personnalisé
            Dim j As Integer
            For j = 0 To UBound(entetePersonnalise)
                ActiveSheet.Cells(1, j + 1).Value = entetePersonnalise(j)
            Next j
            
            ' Formater l'en-tête
            With ActiveSheet.Range("A1:Q1")
                .Font.Bold = True
                .Interior.Color = RGB(200, 200, 200) ' Gris clair
                .HorizontalAlignment = xlCenter
            End With
        End If
        
        ' Ajuster la largeur des colonnes avec des largeurs spécifiques pour 17 colonnes
        With ActiveSheet
            .Columns("A").ColumnWidth = 8   ' N°
            .Columns("B").ColumnWidth = 12  ' Date
            .Columns("C").ColumnWidth = 10  ' Heure
            .Columns("D").ColumnWidth = 15  ' Référence
            .Columns("E").ColumnWidth = 12  ' Service
            .Columns("F").ColumnWidth = 12  ' Paiement
            .Columns("G").ColumnWidth = 10  ' Statut
            .Columns("H").ColumnWidth = 8   ' Mode
            .Columns("I").ColumnWidth = 15  ' N° de Compte
            .Columns("J").ColumnWidth = 10  ' Wallet
            .Columns("K").ColumnWidth = 12  ' N° Pseudo
            .Columns("L").ColumnWidth = 15  ' N° de Compte
            .Columns("M").ColumnWidth = 10  ' Wallet
            .Columns("N").ColumnWidth = 12  ' Débit
            .Columns("O").ColumnWidth = 12  ' Crédit
            .Columns("P").ColumnWidth = 20  ' Compte: 657376636
            .Columns("Q").ColumnWidth = 15  ' Sous-réseau
        End With
        
        ' Sauvegarder et fermer le nouveau classeur
        ActiveWorkbook.SaveAs cheminOriginal & "\\" & ws.Name & ".xlsx"
        ActiveWorkbook.Close SaveChanges:=False
        
        ' Réactiver le classeur original
        classeurOriginal.Activate
    Next i
    
    ' Réactiver les alertes
    Application.DisplayAlerts = True
    
    MsgBox "Séparation terminée ! La première feuille reste intacte, les autres ont reçu l'en-tête personnalisé avec 17 colonnes."
End Sub`;

  // --- PROPRIÉTÉS POUR TOTAL ENERGIE ---
  totalEnergieFile1: File | null = null; // Premier fichier avec Code PDA, Station, Numéro SIM
  totalEnergieFile2: File | null = null; // Deuxième fichier avec N° de compte
  totalEnergieData1: any[] = []; // Données du premier fichier
  totalEnergieData2: any[] = []; // Données du deuxième fichier
  totalEnergieColumns1: string[] = []; // Colonnes du premier fichier
  totalEnergieColumns2: string[] = []; // Colonnes du deuxième fichier
  totalEnergieMergedData: any[] = []; // Données fusionnées
  totalEnergieMergedColumns: string[] = []; // Colonnes fusionnées
  totalEnergieIsProcessing: boolean = false;
  totalEnergieProgress: string = '';

  // Comparaison BO Agence / PARTNER Station (Total Energie)
  totalEnergieCompareFile: File | null = null;
  totalEnergieCompareData: any[] = [];
  totalEnergieCompareColumns: string[] = [];
  totalEnergieCompareResult: any[] = [];
  totalEnergieCompareResultColumns: string[] = [];
  totalEnergieCompareIsProcessing: boolean = false;
  totalEnergieCompareProgress: string = '';
  totalEnergieCompareSummary: Array<{ station: string; agenceBo: string; count: number }> = []; // Récapitulatif groupé par station avec agence BO

  // --- FUSION MULTI-FICHIERS CSV AVEC EXTRACTION DATE/ID DU NOM ---
  multiMergeFiles: File[] = []; // Fichiers à fusionner
  multiMergePrefix: string = 'MOOVGA_'; // Préfixe à retirer du nom (ex: MOOVGA_)
  multiMergeIdColumnName: string = 'Jour'; // Nom de la colonne d'identifiant
  multiMergeRecursive: boolean = true; // Recherche récursive (simulée via sélection multiple)
  multiMergeDelimiter: string = ';'; // Séparateur CSV
  multiMergeData: any[] = []; // Données fusionnées
  multiMergeColumns: string[] = []; // Colonnes fusionnées
  multiMergeIsProcessing: boolean = false;
  multiMergeProgress: string = '';
  multiMergeStats: { file: string; id: string; rows: number }[] = []; // Stats par fichier

  // --- COMPILATION EN-TÊTES DIFFÉRENTS (2 fichiers avec des en-têtes différents) ---
  compileHeadersFile1: File | null = null; // Fichier 1 : fournit les en-têtes à conserver
  compileHeadersFiles2: Array<{ file: File; path: string; rows: number }> = []; // Fichier(s) 2 : un fichier, plusieurs fichiers ou un dossier
  compileHeadersData1: any[] = []; // Données du premier fichier
  compileHeadersData2: any[] = []; // Données du deuxième fichier
  compileHeadersCols1: string[] = []; // En-têtes du premier fichier
  compileHeadersCols2: string[] = []; // En-têtes du deuxième fichier
  compileHeadersRetained: string[] = []; // En-têtes conservés (sélection fichier 1)
  compileHeadersMapping: { [source: string]: string } = {}; // Colonne fichier 2 -> en-tête retenu ('' = ignorer)
  compileHeadersResult: any[] = []; // Résultat compilé
  compileHeadersResultColumns: string[] = []; // En-têtes du résultat
  compileHeadersIsProcessing: boolean = false;
  compileHeadersProgress: string = '';

  /**
   * Au-delà de ce volume (somme des fichiers sélectionnés), le traitement passe par le serveur (lots en base) ;
   * en dessous, il reste dans le navigateur comme avant.
   */
  readonly SEUIL_TRAITEMENT_SERVEUR_OCTETS = 30 * 1024 * 1024;
  /** Au-delà de cette taille, la séparation des feuilles passe par le serveur ; en dessous, par le navigateur. */
  readonly SEUIL_SEPARATION_SERVEUR_OCTETS = 30 * 1024 * 1024;
  private traitementFeuillesService = inject(TraitementFeuillesService);
  readonly SERVER_PAGE_SIZE = 200;
  serverLot: TraitementLotResume | null = null;
  serverOriginLotId: number | null = null;
  serverRows: TraitementLigne[] = [];
  serverColumns: string[] = [];
  serverPage = 1;
  serverBusy = false;
  serverOp = {
    dedoublonnerSur: [] as string[],
    colonnesNombre: [] as string[],
    colonnesDate: [] as string[],
    formatDate: 'yyyy-MM-dd'
  };
  /** Section « Filtrer les lignes » du traitement serveur : valeurs lues côté serveur. */
  serverFiltres: FiltreServeur[] = [];
  private prochainFiltreServeur = 1;

  constructor(
    private cd: ChangeDetectorRef,
    private traitementLotService: TraitementLotService,
    private fb: FormBuilder,
    private fieldTypeDetectionService: FieldTypeDetectionService,
    public dataProcessingService: DataProcessingService,
    private exportOptimizationService: ExportOptimizationService,
    private excelConversionService: ExcelConversionService,
    private translate: TranslateService,
    private configurationCalculService: ConfigurationCalculService,
    private autoProcessingService: AutoProcessingService,
    private modelNormalizationService: ModelNormalizationService,
    private popupService: PopupService,
    private paysService: PaysService
  ) {}

  private t(key: string, params?: any): string {
    return this.translate.instant(key, params) as string;
  }

  private showSuccess(key: string, msg: string) {
    this.errorMsg[key] = '';
    this.successMsg[key] = msg;
  }
  private showError(key: string, msg: string) {
    // Un échec remplace le succès précédent de la même section, et reste lisible assez longtemps.
    this.successMsg[key] = '';
    this.errorMsg[key] = msg;
    setTimeout(() => {
      if (this.errorMsg[key] === msg) {
        this.errorMsg[key] = '';
      }
    }, 10000);
  }

  /**
   * Fichiers volumineux traités côté serveur : les lignes ne sont pas dans le navigateur, donc les
   * sections qui travaillent en mémoire ne peuvent rien modifier. On le dit explicitement au lieu
   * d'afficher un faux succès.
   */
  private bloqueSiServeur(key: string): boolean {
    if (!this.serverLot) {
      return false;
    }
    this.showError(key, this.t('TRT.msg.serverModeUnsupported'));
    return true;
  }

  /**
   * Découpe les fichiers en lots (« ticks ») selon le volume : un lot ne dépasse pas
   * `maxBytes` ni `maxFiles` fichiers. Un fichier seul plus gros que `maxBytes` forme son propre lot.
   */
  private planFileBatches(files: File[], maxBytes = 150 * 1024 * 1024, maxFiles = 3): File[][] {
    const batches: File[][] = [];
    let current: File[] = [];
    let currentBytes = 0;
    for (const file of files) {
      if (current.length > 0 && (current.length >= maxFiles || currentBytes + file.size > maxBytes)) {
        batches.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(file);
      currentBytes += file.size;
    }
    if (current.length > 0) {
      batches.push(current);
    }
    return batches;
  }

  /** Cède la main à la boucle d'événements entre deux lots (rafraîchissement de l'écran). */
  private yieldTick(): Promise<void> {
    return new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  /** État du pop-up de suivi du traitement (affiché pendant et après processFiles). */
  processingPopup: ProcessingPopupState = {
    visible: false, status: 'running', progress: 0, step: '', currentFile: 0,
    totalFiles: 0, message: '', summary: '', errors: [], elapsed: '0.0 s', tailleMo: '0,00 Mo', mode: ''
  };
  private processingStartedAt = 0;
  /** Fausses lignes (suite d'une cellule passée à la ligne) rattachées à la ligne précédente. */
  private lignesDebordantesRattachees = 0;

  /**
   * Rattache à la ligne précédente les lignes « débordantes » du dernier fichier lu
   * (lignes `debut` à la fin) : ex. suite d'une DESCRIPTION passée à la ligne.
   */
  private reparerLignesDebordantes(debut: number, nomFichier: string): void {
    const total = this.allRows.length - debut;
    if (total < 3) {
      return;
    }
    const { rows, fusions } = rattacherLignesDebordantes({
      length: total,
      at: (i: number) => this.allRows.at(debut + i)
    });
    if (!rows || !fusions) {
      return;
    }
    this.allRows = [...this.allRows.slice(0, debut), ...rows];
    this.lignesDebordantesRattachees += fusions;
    console.info(`[Traitement] ${nomFichier} : ${fusions} ligne(s) débordante(s) rattachée(s) à la ligne précédente`);
  }

  // Le pop-up est rattaché à l'overlay CDK (racine du document) : il reste centré et au-dessus de la page,
  // quels que soient les conteneurs de mise en page parents.
  private overlay = inject(Overlay);
  private procPopupRef: OverlayRef | null = null;
  @ViewChild('procPopupAnchor', { read: ViewContainerRef }) private procPopupAnchor?: ViewContainerRef;
  @ViewChild('procPopupTpl') private procPopupTpl?: TemplateRef<unknown>;

  private openProcessingPopup(totalFiles: number): void {
    this.processingStartedAt = Date.now();
    const octets = this.selectedFiles.reduce((somme, f) => somme + f.size, 0);
    this.processingPopup = {
      visible: true, status: 'running', progress: 0, step: 'Préparation du traitement',
      currentFile: 0, totalFiles, message: '', summary: '', errors: [], elapsed: '0.0 s',
      tailleMo: `${(octets / (1024 * 1024)).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Mo`,
      mode: this.traitementCoteServeur()
        ? `Serveur (fichiers > ${this.SEUIL_TRAITEMENT_SERVEUR_OCTETS / (1024 * 1024)} Mo, lots en base)`
        : 'Navigateur (traitement local)'
    };
    this.afficherPopupOverlay();
    this.cd.detectChanges();
  }

  private afficherPopupOverlay(): void {
    if (this.procPopupRef || !this.procPopupAnchor || !this.procPopupTpl) {
      return;
    }
    this.procPopupRef = this.overlay.create({
      positionStrategy: this.overlay.position().global().centerHorizontally().centerVertically(),
      hasBackdrop: false,
      panelClass: 'proc-popup-pane'
    });
    this.procPopupRef.attach(new TemplatePortal(this.procPopupTpl, this.procPopupAnchor));
  }

  private retirerPopupOverlay(): void {
    this.procPopupRef?.dispose();
    this.procPopupRef = null;
  }

  ngOnDestroy(): void {
    this.retirerPopupOverlay();
    // Sans cet arrêt, l'instance quittée continuait d'écrire son état dans le localStorage.
    if (this.sauvegardeEtatTimer) {
      clearInterval(this.sauvegardeEtatTimer);
      this.sauvegardeEtatTimer = undefined;
    }
  }

  private updateProcessingPopup(patch: Partial<ProcessingPopupState>): void {
    this.processingPopup = {
      ...this.processingPopup,
      ...patch,
      elapsed: `${((Date.now() - this.processingStartedAt) / 1000).toFixed(1)} s`
    };
    this.cd.detectChanges();
  }

  private finishProcessingPopup(status: ProcessingPopupState['status'], summary: string, errors: string[]): void {
    this.processingPopup = {
      ...this.processingPopup,
      status,
      progress: 100,
      step: status === 'error' ? 'Traitement interrompu' : 'Traitement terminé',
      summary,
      errors,
      elapsed: `${((Date.now() - this.processingStartedAt) / 1000).toFixed(1)} s`
    };
    this.cd.detectChanges();
  }

  closeProcessingPopup(): void {
    this.processingPopup = { ...this.processingPopup, visible: false };
    this.retirerPopupOverlay();
  }

  /** Fichiers ou étapes en échec, affichés de façon persistante (contrairement à showError). */
  get failedFileStats(): { name: string; errorMsg?: string }[] {
    return this.fileProcessStats.filter(s => s.status === 'erreur');
  }

  /**
   * Ajoute des lignes sans `push(...rows)` : la syntaxe spread passe chaque élément en argument
   * et dépasse la limite de la pile d'appels (RangeError) dès quelques dizaines de milliers de lignes.
   */
  private appendRows(target: { push: (...items: any[]) => unknown }, rows: any[]): void {
    for (let i = 0; i < rows.length; i++) {
      target.push(rows[i]);
    }
  }

  /**
   * Transforme une erreur de traitement en message explicite pour l'utilisateur
   * (cause, fichier concerné, pistes de résolution) au lieu d'un échec générique.
   */
  private describeProcessingError(error: unknown, fileName: string, fileSizeMB: number): string {
    const raw = error instanceof Error ? error.message : String(error ?? '');
    const name = (error as any)?.name ?? '';
    const where = `« ${fileName} » (${fileSizeMB.toFixed(1)} Mo)`;
    const isMemoryError =
      error instanceof RangeError ||
      /Maximum call stack|Invalid (string|array) length|Array buffer allocation|out of memory|allocation failed/i.test(raw);
    if (isMemoryError) {
      return I18nService.t('TRT.msg.fichierTropVolumineuxPourEtreAssemble', { p0: where }) +
        I18nService.t('TRT.msg.solutionsDecoupezLeFichierEnPlusieurs') +
        I18nService.t('TRT.msg.detailTechnique', { p0: raw || name });
    }
    if (name === 'NotReadableError') {
      return I18nService.t('TRT.msg.impossibleDeLireLeFichierIl', { p0: where });
    }
    return I18nService.t('TRT.msg.fichier', { p0: where, p1: raw || 'erreur inconnue' });
  }

  triggerFileInput() {
    const fileInput = document.getElementById('fileInput') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  }

  async onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files) {
      const files = Array.from(input.files);
      input.value = '';
      this.addFiles(await this.convertirPdfSelectionnes(files));
    }
    if (await this.demanderPaysFichier()) {
      this.processFiles();
    }
  }

  async onDrop(event: DragEvent) {
    event.preventDefault();
    const dropped = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
    this.removeDragOverStyle();
    if (dropped.length) {
      this.addFiles(await this.convertirPdfSelectionnes(dropped));
    }
    if (await this.demanderPaysFichier()) {
      this.processFiles();
    }
  }

  // ----- Colonnes PAYS et ENV : demandées (facultatives) avant chaque traitement -----
  /** Code pays du traitement en cours ('' = pas de colonne PAYS ajoutée). */
  paysTraitement = '';
  /** Environnement du traitement en cours ('' = pas de colonne ENV ajoutée). */
  envTraitement = '';
  /** Pays connus (code → libellé « CI — Côte d'Ivoire ») pour la liste déroulante. */
  private paysConnus: { code: string; libelle: string }[] | null = null;

  /**
   * Avant chaque traitement : pays puis environnement, tous deux facultatifs. Le choix est écrit
   * sur chaque ligne du fichier final (colonnes PAYS et ENV) ; « Passer » ou fermer le pop-up
   * continue le traitement sans ajouter la colonne.
   */
  private async demanderPaysFichier(): Promise<boolean> {
    if (!this.selectedFiles.length || this.showCsvPreview) {
      return true;
    }
    if (this.paysConnus === null) {
      let liste: { code: string; nom: string }[];
      try {
        liste = await firstValueFrom(this.paysService.getPaysTraitement());
      } catch {
        liste = PAYS_TRAITEMENT_PAR_DEFAUT.map(p => ({ ...p }));
      }
      this.paysConnus = liste.map(p => ({ code: p.code, libelle: p.nom ? `${p.code} — ${p.nom}` : p.code }));
    }

    // 1) Pays (facultatif)
    const passerPays = this.t('TRT.paysPasser');
    const titre = this.t('TRT.paysTitre');
    const message = this.t('TRT.paysDemande', { p0: PAYS_COLUMN_NAME, p1: passerPays });
    for (;;) {
      const precedent = this.paysConnus.find(p => p.code === this.paysTraitement)?.libelle || '';
      // Liste déroulante des pays ; saisie du code si la liste n'est pas disponible (droits).
      const saisie = this.paysConnus.length
        ? await this.popupService.showSelectInput(message, titre, [passerPays, ...this.paysConnus.map(p => p.libelle)], precedent || passerPays)
        : await this.popupService.showAutocompleteInput(message, titre, [passerPays], this.paysTraitement || '');
      const valeur = (saisie ?? '').trim();
      if (saisie === null || !valeur || valeur === passerPays) {
        this.paysTraitement = '';
        break;
      }
      const connu = this.paysConnus.find(p => p.libelle === valeur);
      const code = connu ? connu.code : (countryIsoCode(valeur) || valeur.toUpperCase());
      if (/^[A-Z0-9]{2,10}$/.test(code)) {
        this.paysTraitement = code;
        break;
      }
      await this.popupService.showWarning(this.t('TRT.paysInvalide', { p0: valeur || '—' }), titre);
    }

    // 2) Environnement (facultatif)
    const passerEnv = this.t('TRT.envPasser');
    const env = await this.popupService.showSelectInput(
      this.t('TRT.envDemande', { p0: ENV_COLUMN_NAME, p1: passerEnv }),
      this.t('TRT.envTitre'),
      [passerEnv, ...ENV_COLUMN_OPTIONS],
      this.envTraitement || passerEnv
    );
    this.envTraitement = env && env.trim() !== passerEnv ? env.trim() : '';
    return true;
  }

  /** Colonnes constantes choisies avant le traitement (PAYS, ENV). */
  private colonnesConstantesTraitement(): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.paysTraitement) out[PAYS_COLUMN_NAME] = this.paysTraitement;
    if (this.envTraitement) out[ENV_COLUMN_NAME] = this.envTraitement;
    return out;
  }

  /**
   * Au chargement : les colonnes de date au format compact AAAAMMJJHHMMSS (ex. 20261212185926)
   * sont détectées et converties en « AAAA-MM-JJ HH:MM:SS » (même résultat que l'action
   * « Date compacte » du formatage). Renvoie le message à ajouter au compte rendu du chargement.
   */
  private convertirDatesCompactesAuChargement(): string {
    if (!this.allRows.length || !this.allColumns.length) {
      return '';
    }
    const colonnes = detectCompactDateTimeColumns(
      this.allColumns,
      (i, col) => this.allRows.at(i)?.[col],
      this.allRows.length
    );
    if (!colonnes.length) {
      return '';
    }
    this.allRows.mutateEach(row => {
      for (const col of colonnes) {
        if (isCompactDateTimeValue(row[col])) row[col] = formatCompactDateTime(row[col]);
      }
    });
    console.info(`[Dates compactes] colonnes converties au chargement : ${colonnes.join(', ')}`);
    return ' ' + I18nService.t('TRT.msg.datesCompactesDetectees', { p0: colonnes.join(', ') });
  }

  /** Écrit le pays et l'environnement choisis sur toutes les lignes chargées (navigateur). */
  private appliquerColonnePays(): void {
    const constantes = Object.entries(this.colonnesConstantesTraitement());
    if (!constantes.length || !this.allRows.length) {
      return;
    }
    this.allRows.mutateEach(row => {
      for (const [col, val] of constantes) row[col] = val;
    });
    const manquantes = constantes.map(([col]) => col).filter(col => !this.allColumns.includes(col));
    if (manquantes.length) {
      this.allColumns = [...this.allColumns, ...manquantes];
    }
  }

  /** PDF : le tableau est extrait et remplacé par un CSV, qui suit ensuite le circuit normal. */
  private async convertirPdfSelectionnes(files: File[]): Promise<File[]> {
    if (!files.some(f => isPdfFile(f))) {
      return files;
    }
    const result = await convertPdfFiles(files);
    if (result.errors.length) {
      this.showError('upload', result.errors.join(' '));
    }
    return result.files;
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
    this.addDragOverStyle();
  }

  /** Vrai si la sélection dépasse le seuil : le traitement se fait alors sur le serveur. */
  traitementCoteServeur(): boolean {
    const total = this.selectedFiles.reduce((somme, f) => somme + f.size, 0);
    return total > this.SEUIL_TRAITEMENT_SERVEUR_OCTETS;
  }

  addFiles(fileList: ArrayLike<File>) {
    const nouveaux: File[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (file && !this.selectedFiles.some(f => f.name === file.name && f.size === file.size)) {
        this.selectedFiles.push(file);
        nouveaux.push(file);
      }
    }
    // Le mode se décide sur le total final de la sélection, pas fichier par fichier : sinon les premiers
    // CSV seraient lus entièrement dans le navigateur (aperçu) avant que le total ne dépasse le seuil.
    if (this.traitementCoteServeur()) {
      // Aperçu éventuellement ouvert pour un fichier de la sélection : on le ferme sans vider la sélection
      // (cancelCsvPreview() vide aussi les fichiers sélectionnés).
      if (this.showCsvPreview) {
        this.showCsvPreview = false;
        this.viderDonneesEnMemoire();
      }
      return;
    }
    // Aperçu CSV/TSV uniquement en mode navigateur.
    for (const file of nouveaux) {
      if (this.isCsvTextExtension(file.name)) {
        this.previewCsvFile(file);
      }
    }
  }

  // Méthode pour prévisualiser un fichier CSV
  async previewCsvFile(file: File) {
    const reader = new FileReader();
    reader.onload = async (e: any) => {
      try {
        const csv = e.target.result;
        
        // Stocker le contenu pour le traitement ultérieur
        this.csvContentToProcess = csv;
        this.csvFileToProcess = file;
        
        // Détection automatique du séparateur
        this.detectedDelimiter = this.detectCsvDelimiter(csv);
        
        // Prévisualiser les données (même calcul que la confirmation)
        await this.renderCsvPreview();

        this.cd.detectChanges();
      } catch (error) {
        this.showError('upload', this.t('TRT.msg.csvPreviewError'));
      }
    };
    reader.readAsText(file, 'UTF-8');
  }

  addDragOverStyle() {
    const uploadArea = document.querySelector('.upload-area');
    if (uploadArea) {
      uploadArea.classList.add('dragover');
    }
  }

  removeDragOverStyle() {
    const uploadArea = document.querySelector('.upload-area');
    if (uploadArea) {
      uploadArea.classList.remove('dragover');
    }
  }

  async processFiles() {
    // Si une prévisualisation CSV est en cours, ne pas traiter automatiquement
    if (this.showCsvPreview) {
      return;
    }
    
    // Données du traitement précédent libérées avant tout nouveau traitement
    this.viderDonneesEnMemoire();

    // Seuls de vrais fichiers sont traités : un élément d'une autre nature (ancienne sélection
    // restaurée, etc.) faisait échouer l'envoi avec « parameter 2 is not of type 'Blob' ».
    this.selectedFiles = this.selectedFiles.filter(f => f instanceof Blob);
    if (!this.selectedFiles.length) {
      return;
    }

    if (this.traitementCoteServeur()) {
      await this.processFilesOnServer();
      return;
    }

    // Vérifier la taille totale des fichiers
    const totalSize = this.selectedFiles.reduce((sum, file) => sum + file.size, 0);
    const totalSizeMB = totalSize / (1024 * 1024);
    const isLargeUpload = totalSizeMB > 100; // Plus de 100MB
    

    this.isProcessing = true;
    this.processingProgress = 0;
    this.openProcessingPopup(this.selectedFiles.length);
    this.processingMessage = isLargeUpload ? this.t('TRT.msg.initOptimized') : this.t('TRT.msg.initUltraFast');
    
    this.combinedRows = [];
    this.columns = [];
    this.allRows = [];
    this.allColumns = [];
    this.originalRows = [];
    
    // Réinitialiser les paramètres d'affichage
    this.currentPage = 1;
    this.showAllRows = false;
    this.displayedRows = [];
    
    let totalRows = 0;
    this.lignesDebordantesRattachees = 0;
    this.totalFilesToProcess = this.selectedFiles.length;
    this.currentFileIndex = 0;
    this.fileProcessStats = [];
    const startTime = Date.now();
    
    try {
      // Traitement par lots (« ticks ») : on rend la main au navigateur entre chaque lot
      // pour ne pas figer l'écran sur de gros volumes.
      const batches = this.planFileBatches(this.selectedFiles);
      const batchStarts = new Set<File>(batches.map(b => b[0]));
      let tick = 0;
      for (const file of this.selectedFiles) {
        if (batchStarts.has(file)) {
          tick++;
          if (tick > 1) {
            await this.yieldTick();
          }
        }
        this.currentFileIndex++;
        this.processingMessage = I18nService.t('TRT.msg.traitementDuFichierLot', { p0: isLargeUpload ? I18nService.t('TRT.msg.optimise') : 'ultra-rapide', p1: this.currentFileIndex, p2: this.totalFilesToProcess, p3: file.name, p4: tick, p5: batches.length });
        this.updateProcessingPopup({ currentFile: this.currentFileIndex, step: `Lecture de ${file.name}`, progress: ((this.currentFileIndex - 1) / this.totalFilesToProcess) * 70, message: '' });
        this.processingProgress = (this.currentFileIndex - 1) / this.totalFilesToProcess * 100;
        
        const fileName = file.name.toLowerCase();
        const fileSizeMB = (file.size / 1024 / 1024).toFixed(2);
        
        let beforeRows = this.allRows.length;
        try {
          // Gestion mémoire pour gros fichiers
          if (isLargeUpload && this.allRows.length > 500000) {
            this.processingMessage = this.t('TRT.msg.memoryOptimization');
            await this.optimizeMemoryUsage();
          }
          if (this.isCsvTextExtension(fileName)) {
            await this.readCsvFileOptimized(file);
          } else if (this.isExcelExtension(fileName)) {
            // Pour les très gros fichiers Excel, utiliser une méthode alternative
            const fileSizeMBNum = file.size / (1024 * 1024);
            if (fileSizeMBNum > 100) {
              await this.readExcelFileAlternative(file);
            } else {
              await this.readExcelFileOptimized(file);
            }
          } else if (this.isAcceptedFile(fileName)) {
            // Extension autorisée mais non gérée explicitement : tenter lecture Excel si extension Excel connue, sinon CSV
            if (this.isExcelExtension(fileName)) {
              const fileSizeMBNum = file.size / (1024 * 1024);
              if (fileSizeMBNum > 100) {
                await this.readExcelFileAlternative(file);
              } else {
                await this.readExcelFileOptimized(file);
              }
            } else {
              await this.readCsvFileOptimized(file);
            }
          } else {
            const formats = this.acceptedFileExtensions.join(', ');
            this.showError('upload', this.t('TRT.msg.acceptedExtensionsDynamic', { formats }) || this.t('TRT.msg.acceptedExtensions'));
            this.fileProcessStats.push({ name: file.name, rows: 0, status: 'erreur', errorMsg: this.t('TRT.msg.unsupportedFormatShort') });
            continue;
          }
          
          this.reparerLignesDebordantes(beforeRows, file.name);
          let afterRows = this.allRows.length;
          let fileRows = afterRows - beforeRows;
          totalRows += fileRows;
          this.fileProcessStats.push({ name: file.name, rows: fileRows, status: 'succès' });
          
        } catch (fileError) {
          this.fileProcessStats.push({
            name: file.name,
            rows: 0,
            status: 'erreur',
            errorMsg: this.describeProcessingError(fileError, file.name, file.size / (1024 * 1024))
          });
        }
        
        // Mettre à jour la progression
        this.processingProgress = this.currentFileIndex / this.totalFilesToProcess * 100;
        this.updateProcessingPopup({ progress: (this.currentFileIndex / this.totalFilesToProcess) * 70, message: I18nService.t('TRT.msg.lignesChargees', { p0: this.allRows.length.toLocaleString() }) });
        
        // Pause pour gros uploads
        if (isLargeUpload && this.currentFileIndex < this.totalFilesToProcess) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      
      // Colonnes communes à tous les fichiers : une seule langue (EN ou FR) choisie par le
      // système, les lignes de chaque fichier étant empilées sous ces colonnes.
      if (this.allRows.length && this.fileProcessStats.length > 1) {
        const keySet = new Set<string>();
        this.allRows.forEach((row) => {
          for (const key of Object.keys(row)) {
            keySet.add(key);
          }
        });
        const batchHeaders = chooseBatchHeaderSet([...keySet]);
        // Reste une RowCollection : les étapes suivantes utilisent clone() et setAt().
        this.allRows = RowCollection.from(
          alignRowsToHeaders(this.allRows.toArray() as Record<string, string>[], batchHeaders) as any[]
        );
      }

      // Fusion optimisée des colonnes
      this.updateProcessingPopup({ step: I18nService.t('TRT.msg.alignementEtFusionDesColonnes'), progress: 75, message: I18nService.t('TRT.msg.lignes', { p0: this.allRows.length.toLocaleString() }) });
      await this.yieldTick();
      this.processingMessage = this.t('TRT.msg.mergeOptimized', { mode: isLargeUpload ? this.t('TRT.msg.mergeModeOptimized') : this.t('TRT.msg.mergeModeUltraFast') });
      this.allColumns = await this.mergeColumnsOptimized();
      
      // Normalisation optimisée des données
      this.updateProcessingPopup({ step: I18nService.t('TRT.msg.normalisationDesDonnees'), progress: 85, message: '' });
      await this.yieldTick();
      this.processingMessage = I18nService.t('TRT.msg.normalisationDesDonnees2', { p0: isLargeUpload ? I18nService.t('TRT.msg.mergeModeOptimized') : 'ultra-rapide' });
      await this.normalizeDataOptimized();
      this.appliquerColonnePays();
      const messageDatesCompactes = this.convertirDatesCompactesAuChargement();
      
      // Finalisation
      this.updateProcessingPopup({ step: I18nService.t('TRT.msg.preparationDeLAffichage'), progress: 95, message: '' });
      await this.yieldTick();
      this.processingMessage = this.t('TRT.msg.finalizing');
      this.combinedRows = this.allRows.clone();
      this.columns = [...this.allColumns];
      this.originalRows = this.allRows.clone();
      this.applyConfiguredEquivalences();
      
      // Optimiser l'affichage pour les gros fichiers
      this.optimizeForLargeFiles();
      
      // Mettre à jour l'affichage
      this.updateDisplayedRows();
      this.updatePagination();
      
      this.isProcessing = false;
      this.processingProgress = 100;
      
      const totalProcessed = this.allRows.length;
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(1);
      
      this.showSuccess('upload', I18nService.t('TRT.msg.traitementTermineLignesTraiteesEnS', { p0: isLargeUpload ? I18nService.t('TRT.msg.optimise') : 'ultra-rapide', p1: totalProcessed.toLocaleString(), p2: processingTime }) + messageDatesCompactes);
      const failedStats = this.failedFileStats;
      const status: ProcessingPopupState['status'] =
        totalProcessed === 0 ? 'error' : failedStats.length > 0 ? 'warning' : 'success';
      this.finishProcessingPopup(
        status,
        totalProcessed === 0
          ? I18nService.t('TRT.msg.aucuneLigneNAPuEtre')
          : I18nService.t('TRT.msg.lignesTraiteesEnSFichierS', { p0: totalProcessed.toLocaleString(), p1: processingTime, p2: this.totalFilesToProcess })
            + (this.lignesDebordantesRattachees
              ? ' ' + I18nService.t('TRT.msg.lignesDebordantesRattachees', { p0: this.lignesDebordantesRattachees })
              : ''),
        failedStats.map(f => `${f.name} : ${f.errorMsg ?? I18nService.t('COMMON.errors.unknown')}`)
      );
      
    } catch (error) {
      this.isProcessing = false;
      const totalMB = totalSize / (1024 * 1024);
      const detail = this.describeProcessingError(
        error,
        this.selectedFiles.map(f => f.name).join(', '),
        totalMB
      );
      console.error('[traitement] Échec du traitement global', error);
      this.fileProcessStats.push({ name: 'Traitement global', rows: 0, status: 'erreur', errorMsg: detail });
      this.showError('upload', this.t('TRT.msg.ultraFastProcessingError'));
      this.finishProcessingPopup(
        'error',
        I18nService.t('TRT.msg.leTraitementAEteInterrompuAucune'),
        this.failedFileStats.map(f => `${f.name} : ${f.errorMsg ?? I18nService.t('COMMON.errors.unknown')}`)
      );
    }
  }

  // ------------------------------------------------------------------
  // Traitement serveur (lots)
  // ------------------------------------------------------------------

  /** Envoie les fichiers au serveur un par un, puis affiche la première page de lignes. */
  private async processFilesOnServer(): Promise<void> {
    const files = this.selectedFiles.slice();
    const debut = Date.now();
    this.isProcessing = true;
    this.fileProcessStats = [];
    this.serverLot = null;
    this.serverRows = [];
    this.serverColumns = [];
    this.viderDonneesEnMemoire();
    this.serverPage = 1;
    this.openProcessingPopup(files.length);

    try {
      const lotId = await this.traitementLotService.creerLot();
      this.serverOriginLotId = lotId;

      for (let i = 0; i < files.length; i++) {
        const fichier = files[i];
        const partDebut = (i / files.length) * 80;
        const partFichier = 80 / files.length;
        this.updateProcessingPopup({
          currentFile: i + 1,
          step: I18nService.t('TRT.msg.envoiAuServeur', { p0: fichier.name }),
          progress: partDebut,
          message: ''
        });
        let dernierPct = -1;
        try {
          await this.traitementLotService.ajouterFichier(lotId, fichier, pct => {
            // Un seul rafraîchissement par pourcentage : les événements d'envoi sont très fréquents.
            if (pct === dernierPct) {
              return;
            }
            dernierPct = pct;
            this.updateProcessingPopup({
              progress: partDebut + (pct / 100) * partFichier,
              message: `Envoi : ${pct} %`
            });
          });
          this.fileProcessStats.push({ name: fichier.name, rows: 0, status: 'succès' });
        } catch (err) {
          this.fileProcessStats.push({ name: fichier.name, rows: 0, status: 'erreur', errorMsg: this.messageErreurServeur(err) });
        }
      }

      this.updateProcessingPopup({ step: I18nService.t('TRT.msg.lectureDuResumeDuLot'), progress: 90, message: '' });
      let resume = await this.traitementLotService.resume(lotId);
      if (!resume.nbLignes) {
        throw new Error(I18nService.t('TRT.msg.aucuneLigneNAPuEtre2'));
      }
      const constantes = this.colonnesConstantesTraitement();
      if (Object.keys(constantes).length) {
        // Colonnes PAYS / ENV ajoutées côté serveur : nouveau lot identique + les colonnes constantes.
        const detail = Object.entries(constantes).map(([c, v]) => `${c} = ${v}`).join(', ');
        this.updateProcessingPopup({ step: this.t('TRT.colonnesConstantesAjoutees', { p0: detail }), progress: 93, message: '' });
        const op = await this.traitementLotService.operer(lotId, { colonnesConstantes: constantes });
        this.serverOriginLotId = op.nouveauLotId;
        resume = await this.traitementLotService.resume(op.nouveauLotId);
      }
      this.appliquerLot(resume);
      await this.chargerPageServeur(1);

      const echecs = this.failedFileStats;
      const secondes = ((Date.now() - debut) / 1000).toFixed(1);
      this.finishProcessingPopup(
        echecs.length ? 'warning' : 'success',
        I18nService.t('TRT.msg.lignesStockeesEnSFichierS', { p0: resume.nbLignes.toLocaleString(), p1: secondes, p2: resume.nbFichiers }),
        echecs.map(f => `${f.name} : ${f.errorMsg ?? I18nService.t('COMMON.errors.unknown')}`)
      );
    } catch (err) {
      const echecs = this.failedFileStats.map(f => `${f.name} : ${f.errorMsg ?? 'erreur inconnue'}`);
      this.finishProcessingPopup('error', I18nService.t('TRT.msg.leTraitementAEteInterrompu'), [...echecs, this.messageErreurServeur(err)]);
    } finally {
      this.isProcessing = false;
    }
  }

  /** Applique un résumé de lot à l'écran (colonnes = union des colonnes des fichiers). */
  private appliquerLot(resume: TraitementLotResume): void {
    this.serverLot = resume;
    const colonnes: string[] = [];
    for (const fichier of resume.fichiers) {
      for (const col of fichier.colonnes) {
        if (!colonnes.includes(col)) {
          colonnes.push(col);
        }
      }
    }
    this.serverColumns = colonnes;
    this.columns = colonnes;
  }

  /** Charge une page de lignes depuis le serveur (numéros de ligne contigus à partir de 1). */
  async chargerPageServeur(page: number): Promise<void> {
    if (!this.serverLot) {
      return;
    }
    const pageMax = this.serverPageCount;
    const cible = Math.min(Math.max(1, page), pageMax);
    const apres = (cible - 1) * this.SERVER_PAGE_SIZE;
    const reponse = await this.traitementLotService.lignes(this.serverLot.lotId, apres, this.SERVER_PAGE_SIZE);
    this.serverRows = reponse.lignes;
    this.serverPage = cible;
    this.cd.detectChanges();
  }

  get serverPageCount(): number {
    return this.serverLot ? Math.max(1, Math.ceil(this.serverLot.nbLignes / this.SERVER_PAGE_SIZE)) : 1;
  }

  async pageSuivanteServeur(): Promise<void> {
    if (this.serverPage < this.serverPageCount) {
      await this.chargerPageServeur(this.serverPage + 1);
    }
  }

  async pagePrecedenteServeur(): Promise<void> {
    if (this.serverPage > 1) {
      await this.chargerPageServeur(this.serverPage - 1);
    }
  }

  /** Dédoublonnage et conversions : crée un nouveau lot côté serveur. */
  async appliquerOperationServeur(): Promise<void> {
    await this.executerOperationServeur({
      filtres: [],
      dedoublonnerSur: this.serverOp.dedoublonnerSur,
      colonnesNombre: this.serverOp.colonnesNombre,
      colonnesDate: this.serverOp.colonnesDate,
      formatDate: this.serverOp.formatDate
    }, 'upload');
  }

  ajouterFiltreServeur(): void {
    this.serverFiltres = [...this.serverFiltres, {
      id: this.prochainFiltreServeur++, colonne: '', valeurs: [], selection: [], recherche: '',
      chargement: false, tronque: false, erreur: ''
    }];
  }

  supprimerFiltreServeur(filtre: FiltreServeur): void {
    this.serverFiltres = this.serverFiltres.filter(f => f !== filtre);
  }

  /** Colonne choisie : charge ses valeurs distinctes (avec nombre de lignes) depuis le serveur. */
  async onColonneFiltreServeur(filtre: FiltreServeur): Promise<void> {
    filtre.valeurs = [];
    filtre.selection = [];
    filtre.recherche = '';
    filtre.tronque = false;
    filtre.erreur = '';
    if (!filtre.colonne || !this.serverLot) {
      return;
    }
    const colonne = filtre.colonne;
    filtre.chargement = true;
    try {
      const r = await this.traitementLotService.valeurs(this.serverLot.lotId, colonne);
      if (filtre.colonne === colonne) {
        filtre.valeurs = r.valeurs;
        filtre.tronque = r.tronque;
      }
    } catch (err) {
      filtre.erreur = this.messageErreurServeur(err);
    } finally {
      filtre.chargement = false;
      this.cd.detectChanges();
    }
  }

  valeursAffichees(filtre: FiltreServeur): { valeur: string; nb: number }[] {
    const q = filtre.recherche.trim().toLowerCase();
    return q ? filtre.valeurs.filter(v => v.valeur.toLowerCase().includes(q)) : filtre.valeurs;
  }

  basculerValeurFiltreServeur(filtre: FiltreServeur, valeur: string, coche: boolean): void {
    const sel = new Set(filtre.selection);
    if (coche) sel.add(valeur); else sel.delete(valeur);
    filtre.selection = [...sel];
  }

  /** Coche (ou décoche) toutes les valeurs affichées par la recherche. */
  toutCocherFiltreServeur(filtre: FiltreServeur, coche: boolean): void {
    const sel = new Set(filtre.selection);
    for (const v of this.valeursAffichees(filtre)) {
      if (coche) sel.add(v.valeur); else sel.delete(v.valeur);
    }
    filtre.selection = [...sel];
  }

  get filtresServeurPrets(): boolean {
    return this.serverFiltres.some(f => f.colonne && f.selection.length > 0);
  }

  /** Garde les lignes dont chaque colonne filtrée vaut une des valeurs cochées (nouveau lot). */
  async appliquerFiltresServeur(): Promise<void> {
    const filtres = this.serverFiltres
      .filter(f => f.colonne && f.selection.length > 0)
      .map(f => ({ colonne: f.colonne, valeurs: f.selection }));
    if (!filtres.length) {
      return;
    }
    const ok = await this.executerOperationServeur({ filtres }, 'filter');
    if (ok) {
      this.serverFiltres = [];
    }
  }

  /** Annule les opérations serveur : retour au lot d'origine (fichiers tels que chargés). */
  async reinitialiserFiltreServeur(): Promise<void> {
    if (!this.serverLot || this.serverBusy || !this.serverOriginLotId) {
      return;
    }
    const courant = this.serverLot.lotId;
    this.serverFiltres = [];
    if (courant === this.serverOriginLotId) {
      return;
    }
    this.serverBusy = true;
    try {
      const resume = await this.traitementLotService.resume(this.serverOriginLotId);
      this.appliquerLot(resume);
      await this.chargerPageServeur(1);
      await this.traitementLotService.supprimer(courant).catch(() => undefined);
      this.showSuccess('filter', this.t('TRT.msg.serverFilterReset'));
    } catch (err) {
      this.showError('filter', this.messageErreurServeur(err));
    } finally {
      this.serverBusy = false;
    }
  }

  private async executerOperationServeur(operation: TraitementOperation, cible: 'upload' | 'filter' | 'dedup'): Promise<boolean> {
    if (!this.serverLot || this.serverBusy) {
      return false;
    }
    const precedent = this.serverLot.lotId;
    this.serverBusy = true;
    try {
      const res = await this.traitementLotService.operer(precedent, operation);
      const resume = await this.traitementLotService.resume(res.nouveauLotId);
      this.appliquerLot(resume);
      await this.chargerPageServeur(1);
      // Le lot intermédiaire n'est plus utile ; le lot d'origine est conservé pour recommencer.
      if (precedent !== this.serverOriginLotId) {
        await this.traitementLotService.supprimer(precedent).catch(() => undefined);
      }
      const aucunChangement = res.lignesSorties === res.lignesEntree;
      this.showSuccess(cible,
        I18nService.t(aucunChangement ? 'TRT.msg.srvOpAucuneLigneRetiree' : 'TRT.msg.srvOpAppliquee', {
          p0: res.lignesSorties.toLocaleString(), p1: res.lignesEntree.toLocaleString(),
          p2: res.doublonsSupprimes.toLocaleString(), p3: res.lignesFiltrees.toLocaleString()
        }));
      return true;
    } catch (err) {
      this.showError(cible, this.messageErreurServeur(err));
      return false;
    } finally {
      this.serverBusy = false;
    }
  }

  /** Fichier proposé dans le pop-up « Enregistrer sur le drive » (null = fermé). */
  driveSaveFichiers: DriveSaveFile[] | null = null;

  /** Nom du modèle sélectionné (aide à proposer la destination sur le drive). */
  private get selectedModelName(): string | null {
    return this.modelList.find(m => this.modelKey(m) === this.selectedModelId)?.name ?? null;
  }

  /** « Enregistrer sur le drive » : fichier final affiché (lignes combinées). */
  ouvrirEnregistrementDrive(): void {
    if (!this.combinedRows.length) return;
    const nom = (this.exportFileName || '').trim() || 'resultat.csv';
    this.driveSaveFichiers = [{
      name: /\.[a-z0-9]+$/i.test(nom) ? nom : nom + '.csv',
      modelName: this.selectedModelName,
      rows: this.combinedRows.toArray() as Record<string, unknown>[],
      columns: [...this.columns],
      headerLabels: this.exportHeaderLabels()
    }];
  }

  /** « Enregistrer sur le drive » : lot serveur complet, exporté en CSV par le serveur. */
  ouvrirEnregistrementDriveServeur(): void {
    const lot = this.serverLot;
    if (!lot) return;
    const base = (this.exportFileName || '').trim().replace(/\.(csv|xlsx|xls)$/i, '') || 'resultat';
    const url = this.traitementLotService.urlExport(lot.lotId, 'csv', base);
    this.driveSaveFichiers = [{
      name: `${base}.csv`,
      modelName: this.selectedModelName,
      blob: async () => {
        const resp = await fetch(url, { credentials: 'include' });
        if (!resp.ok) throw new Error(I18nService.t('DRV.errExport'));
        return resp.blob();
      }
    }];
  }

  /** Télécharge le lot complet (CSV ou XLSX) : le navigateur ouvre l'URL d'export directement. */
  exporterServeur(format: 'csv' | 'xlsx'): void {
    if (!this.serverLot) {
      return;
    }
    const base = (this.exportFileName || '').trim().replace(/\.(csv|xlsx|xls)$/i, '') || 'resultat';
    const lien = document.createElement('a');
    lien.href = this.traitementLotService.urlExport(this.serverLot.lotId, format, base);
    lien.download = `${base}.${format}`;
    document.body.appendChild(lien);
    lien.click();
    lien.remove();
    this.showSuccess('export', I18nService.t('TRT.msg.telechargementDeLance', { p0: base, p1: format }));
  }

  /** Bouton « Nouveau traitement » de la section serveur : même réinitialisation que l'en-tête. */
  nouveauTraitementServeur(): void {
    this.newTraitement();
  }

  /** Lots serveur en cours : supprimés en arrière-plan, puis état serveur de l'écran vidé. */
  /**
   * Libère les données du traitement précédent (lignes en mémoire, aperçu et texte CSV, pages serveur)
   * avant de lancer un nouveau traitement, pour que le navigateur ne garde pas deux jeux de données.
   */
  private viderDonneesEnMemoire(): void {
    this.allRows = [];
    this.allColumns = [];
    this.originalRows = [];
    this.combinedRows = [];
    this.filteredRows = [];
    this.displayedRows = [];
    this.csvPreviewData = [];
    this.csvPreviewColumns = [];
    this.csvRawPreviewLines = [];
    this.csvContentToProcess = '';
    this.csvFileToProcess = null;
    this.serverRows = [];
    this.serverColumns = [];
  }

  private reinitialiserEtatServeur(): void {
    const ids = new Set<number>();
    if (this.serverOriginLotId) ids.add(this.serverOriginLotId);
    if (this.serverLot) ids.add(this.serverLot.lotId);
    for (const id of ids) {
      void this.traitementLotService.supprimer(id).catch(() => undefined);
    }
    this.serverLot = null;
    this.serverOriginLotId = null;
    this.serverRows = [];
    this.serverColumns = [];
    this.serverPage = 1;
    this.serverOp = {
      dedoublonnerSur: [], colonnesNombre: [], colonnesDate: [], formatDate: 'yyyy-MM-dd'
    };
    this.serverFiltres = [];
    this.dedupCondCol = '';
    this.dedupCondValeurs = '';
    this.dedupCondSelection = [];
    this.dedupCondValeursDispo = [];
    this.columns = [];
    this.selectedFiles = [];
    this.fileProcessStats = [];
    this.retirerPopupOverlay();
    this.processingPopup = { ...this.processingPopup, visible: false };
  }

  private messageErreurServeur(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const corps = err.error as { message?: string } | null;
      if (corps?.message) return corps.message;
      if (err.status === 413) return I18nService.t('TRT.msg.fichierTropVolumineuxPourLeServeur');
      return I18nService.t('TRT.msg.erreurServeur', { p0: err.status || 'réseau' });
    }
    return err instanceof Error ? err.message : I18nService.t('SV.unknownError');
  }

  // Méthodes optimisées pour le traitement ultra-rapide
  private async readCsvFileOptimized(file: File): Promise<void> {
    const isLargeFile = file.size > 512 * 1024;
    const parsed = await readCsvFileUltraFast(file, {
      stripAirtelPreamble: true,
      // Chaque ligne est rangée dans le stockage compact dès qu'elle est lue (pas de tableau
      // d'objets intermédiaire pour tout le fichier).
      onRow: (row) => {
        this.allRows.push(row);
      },
      onProgress: (processed, total) => {
        if (isLargeFile && processed % 2500 === 0) {
          this.processingProgress = Math.min(95, (processed / total) * 100);
          this.processingMessage = I18nService.t('TRT.msg.traitementCsvLignes', { p0: processed.toLocaleString(), p1: total.toLocaleString() });
          this.updateProcessingPopup({ message: I18nService.t('TRT.msg.lignesLuesStockees', { p0: processed.toLocaleString(), p1: this.allRows.length.toLocaleString() }) });
        }
      },
      // setTimeout uniquement : requestAnimationFrame ne se déclenche pas dans un onglet en arrière-plan.
      yieldFn: () => new Promise<void>(resolve => setTimeout(resolve, 0))
    });

    for (let i = 0; i < parsed.rows.length; i++) {
      this.allRows.push(parsed.rows[i]);
    }

  }
  
  // Méthode optimisée pour détecter le délimiteur
  private detectDelimiter(line: string): string {
    const delimiters = [';', ',', '\t', '|'];
    const scores: { [key: string]: number } = {};
    
    // Optimisation : analyser seulement les premiers caractères pour les gros fichiers
    const sampleLine = line.length > 1000 ? line.substring(0, 1000) : line;
    
    delimiters.forEach(delimiter => {
      const parts = sampleLine.split(delimiter);
      scores[delimiter] = parts.length;
    });
    
    // Retourner le délimiteur qui donne le plus de colonnes
    const bestDelimiter = Object.keys(scores).reduce((a, b) => scores[a] > scores[b] ? a : b);
    
    // Validation supplémentaire pour les gros fichiers
    if (line.length > 1000) {
    }
    
    return bestDelimiter;
  }

  // Nouvelle méthode pour détecter les en-têtes dans les fichiers Excel
  private detectExcelHeaders(jsonData: any[][]): { headerRowIndex: number; headerRow: string[] } {
    
    // Mots-clés pour identifier les en-têtes
    const headerKeywords = [
      'N°', 'Date', 'Heure', 'Référence', 'Service', 'Paiement', 'Application :', 'Statut', 'Généré le :', 'Mode',
      'Compte', 'Wallet', 'Pseudo', 'Débit', 'Crédit', 'Montant', 'Commissions',
      'Opération', 'Agent', 'Correspondant', 'Sous-réseau', 'Transaction'
    ];
    
    let bestHeaderRowIndex = 0;
    let bestScore = 0;
    let bestHeaderRow: string[] = [];
    
    // Analyser plus de lignes pour trouver le meilleur candidat (optimisé pour gros fichiers)
    const maxRowsToCheck = Math.min(jsonData.length > 100000 ? 50 : 200, jsonData.length);
    
    // Détection spécifique GDJ (LA GABONAISE DES JEUX) : préambule de 5 lignes ignoré
    for (let i = 0; i < maxRowsToCheck; i++) {
      const row = jsonData[i] as any[];
      if (!row || row.length === 0) continue;
      const rowStrings = row.map((cell: any) => {
        if (cell === null || cell === undefined) return '';
        return String(cell).trim();
      });
      if (looksLikeGdjTransactionalHeader(rowStrings)) {
        return { headerRowIndex: i, headerRow: rowStrings };
      }
    }
    
    
    let emptyRowCount = 0;
    let consecutiveEmptyRows = 0;
    
    for (let i = 0; i < maxRowsToCheck; i++) {
      try {
        const row = jsonData[i] as any[];
        if (!row || row.length === 0) {
          emptyRowCount++;
          consecutiveEmptyRows++;
          continue;
        }
      
      // Réinitialiser le compteur de lignes vides consécutives
      consecutiveEmptyRows = 0;
      
      // Convertir la ligne en chaînes et nettoyer
      const rowStrings = row.map((cell: any) => {
        if (cell === null || cell === undefined) return '';
        return fixGarbledCharacters(String(cell).trim());
      });
      
      
      // Ignorer les lignes qui sont clairement des en-têtes de document
      const documentHeaders = [
        'Relevé de vos opérations', 'Application :', 'Compte Orange Money :', 'Début de Période :', 
        'Fin de Période :', 'Réseau :', 'Cameroon', 'Transactions réussies',
        'Wallet commission', 'Total', 'Total activités',
        'Account Holder:', 'Short Code:', 'Time Period:', 'Date of Report:'
      ];
      const nonEmptyCells = rowStrings.filter(cell => cell !== '').length;
      // Ne pas confondre une ligne d'en-tête de données (plusieurs colonnes, ex. « Application : »)
      // avec une ligne de métadonnées du relevé Orange Money.
      const isDocumentHeader = nonEmptyCells < 5 && documentHeaders.some(header => 
        rowStrings.some(cell => cell.includes(header))
      );
      
      if (isDocumentHeader) {
        continue;
      }
      
      // Ignorer les lignes qui contiennent principalement des données numériques (pas des en-têtes)
      const numericCells = rowStrings.filter(cell => {
        if (cell === '') return false;
        return !isNaN(Number(cell)) && cell.length > 0;
      });
      
      if (numericCells.length > rowStrings.filter(cell => cell !== '').length * 0.7) {
        continue;
      }
      
      // Log pour voir toutes les lignes analysées
      
      // Afficher aussi les lignes suivantes pour voir la structure
      if (i < maxRowsToCheck - 1) {
        const nextRow = jsonData[i + 1] as any[];
        if (nextRow && nextRow.length > 0) {
          const nextRowStrings = nextRow.map((cell: any) => {
            if (cell === null || cell === undefined) return '';
            return String(cell).trim();
          });
        }
      }
      
      // Calculer le score pour cette ligne
      let score = 0;
      let hasNumberColumn = false;
      let nonEmptyColumns = 0;
      let hasHeaderKeywords = false;
      let keywordMatches = 0;
      
      for (let j = 0; j < rowStrings.length; j++) {
        const cell = rowStrings[j];
        if (cell === '') continue;
        
        nonEmptyColumns++;
        
        // Vérifier si c'est une colonne "N°"
        if (cell.startsWith('N°') || cell === 'N' || cell.includes('N°')) {
          hasNumberColumn = true;
          score += 25; // Bonus important pour "N°"
        }
        
        // Vérifier les mots-clés d'en-tête
        for (const keyword of headerKeywords) {
          if (cell.toLowerCase().includes(keyword.toLowerCase())) {
            score += 8;
            hasHeaderKeywords = true;
            keywordMatches++;
          }
        }
        
        // Bonus spécial pour les lignes avec plusieurs colonnes "N°"
        if (cell.includes('N°')) {
          score += 5; // Bonus supplémentaire pour chaque colonne "N°"
        }
        
        // Bonus pour les colonnes qui ressemblent à des en-têtes
        if (cell.length > 0 && cell.length < 50 && 
            (cell.includes(' ') || cell.includes('(') || cell.includes(')') || 
             cell.includes(':') || cell.includes('-') || cell.includes('_'))) {
          score += 3;
        }
        
        // Bonus pour les colonnes avec des caractères spéciaux (typiques des en-têtes)
        if (cell.includes('é') || cell.includes('è') || cell.includes('à') || 
            cell.includes('ç') || cell.includes('ù') || cell.includes('ô')) {
          score += 4;
        }
      }
      
              // Bonus pour avoir une colonne "N°" et plusieurs colonnes non vides
        if (hasNumberColumn && nonEmptyColumns >= 3) {
          score += 30;
        }
      
      // Bonus pour avoir des mots-clés d'en-tête
      if (hasHeaderKeywords && nonEmptyColumns >= 2) {
        score += 15;
      }
      
      // Bonus pour avoir plusieurs mots-clés
      if (keywordMatches >= 3) {
        score += 20;
      }
      
      // Score de base pour les lignes avec plusieurs colonnes non vides
      if (nonEmptyColumns >= 3) {
        score += 8;
      }
      
      // Pénalité réduite pour les lignes avec peu de colonnes non vides
      if (nonEmptyColumns < 2) {
        score -= 3; // Réduit encore plus
      }
      
        
        // Log spécial pour les lignes avec beaucoup de colonnes non vides
        if (nonEmptyColumns >= 5) {
        }
        
        if (score > bestScore) {
          bestScore = score;
          bestHeaderRowIndex = i;
          bestHeaderRow = [...rowStrings];
        }
        
                // Continuer l'analyse même après avoir trouvé un en-tête valide
        if (score > 0) {
        }
        
      } catch (error) {
        continue;
      }
    }
    
    
    // Fallback : si aucun en-tête valide n'est trouvé, utiliser la première ligne non vide
    if (bestScore <= 0) {
      for (let i = 0; i < jsonData.length; i++) {
        const row = jsonData[i] as any[];
        if (row && row.length > 0) {
          const rowStrings = row.map((cell: any) => {
            if (cell === null || cell === undefined) return '';
            return String(cell).trim();
          });
          
          const nonEmptyCount = rowStrings.filter(cell => cell !== '').length;
          if (nonEmptyCount >= 2) {
            return {
              headerRowIndex: i,
              headerRow: rowStrings
            };
          }
        }
      }
    }
    
    return {
      headerRowIndex: bestHeaderRowIndex,
      headerRow: bestHeaderRow
    };
  }

    // Méthode pour corriger les caractères spéciaux dans les en-têtes Excel
    private fixExcelColumnNames(columns: string[]): string[] {
      return columns.map((col: string) => {
        if (!col) return col;
        
        // Corrections spécifiques pour les fichiers Excel
        let corrected = col;
        
        // Corriger "Opration" -> "Opération"
        if (corrected.includes('Opration')) {
          corrected = corrected.replace(/Opration/g, 'Opération');
        }
        
        // Corriger "Montant (XAF)" -> "Montant (XAF)"
        if (corrected.includes('Montant') && corrected.includes('XAF')) {
          corrected = corrected.replace(/Montant\s*\(XAF\)/g, 'Montant (XAF)');
        }
        
        // Corriger "Commissions (XAF)" -> "Commissions (XAF)"
        if (corrected.includes('Commissions') && corrected.includes('XAF')) {
          corrected = corrected.replace(/Commissions\s*\(XAF\)/g, 'Commissions (XAF)');
        }
        
        // Corriger "N° de Compte" -> "N° de Compte"
        if (corrected.includes('N°') && corrected.includes('Compte')) {
          corrected = corrected.replace(/N°\s*de\s*Compte/g, 'N° de Compte');
        }
        
        // Corriger "N° Pseudo" -> "N° Pseudo"
        if (corrected.includes('N°') && corrected.includes('Pseudo')) {
          corrected = corrected.replace(/N°\s*Pseudo/g, 'N° Pseudo');
        }
        
        return corrected;
    });
  }

  /**
   * Feuille à afficher : celle qui contient le plus de cellules. Un classeur issu d'une
   * macro de fusion commence souvent par une feuille de journal (nom de fichier, « Réussite »,
   * plage fusionnée) ; les données sont dans une autre feuille. Le contenu n'est ni filtré
   * ni modifié. À égalité, la première feuille est conservée.
   */
  private pickDataSheetName(workbook: XLSX.WorkBook): string {
    let best = workbook.SheetNames[0];
    let bestCells = -1;
    for (const name of workbook.SheetNames) {
      const ref = workbook.Sheets[name]?.['!ref'];
      if (!ref) continue;
      const r = XLSX.utils.decode_range(ref);
      const cells = (r.e.r - r.s.r + 1) * (r.e.c - r.s.c + 1);
      if (cells > bestCells) {
        best = name;
        bestCells = cells;
      }
    }
    return best;
  }

  private async readExcelFileOptimized(file: File): Promise<void> {
    try {
      // Afficher un indicateur de progression pour les fichiers volumineux
      const fileSizeMB = file.size / (1024 * 1024);
      if (fileSizeMB > 5) {
      }

      
      // Options optimisées pour les fichiers volumineux jusqu'à 700k lignes
      const options: XLSX.ParsingOptions = {
        cellDates: true,
        cellNF: false,
        cellText: false,
        sheetStubs: false,
        // Suppression de la limite pour supporter 700k lignes
        sheetRows: undefined, // Pas de limite pour 700k lignes
        // Optimisations pour très gros fichiers
        dense: true, // Mode dense pour économiser la mémoire
        codepage: 65001, // UTF-8
      };

      const workbook = await this.readExcelFile(file, options);
      const sheetName = this.pickDataSheetName(workbook);
      const worksheet = workbook.Sheets[sheetName];
      
      // Vérifier si la feuille est vide avant de continuer
      if (!worksheet || !worksheet['!ref']) {
        return;
      }
      
      // Conversion optimisée en tableau de tableaux pour analyse
      const jsonData = XLSX.utils.sheet_to_json(worksheet, { 
        header: 1,
        defval: '', // Valeur par défaut pour les cellules vides
        raw: false // Convertir les dates en strings
      }) as any[][];
      
      if (!jsonData || jsonData.length === 0) {
        return;
      }
      
      
      // Détecter les en-têtes avec une méthode optimisée
      const headerDetection = this.detectExcelHeaders(jsonData);
      const headers = headerDetection.headerRow;
      const headerRowIndex = headerDetection.headerRowIndex;
      
      
      // Vérifier si des en-têtes valides ont été trouvés
      if (!headers || headers.length === 0 || headers.every(h => !h || h.trim() === '')) {
        // Essayer de trouver la première ligne avec des données (limité pour performance)
        const maxSearchRows = Math.min(200, jsonData.length);
        for (let i = 0; i < maxSearchRows; i++) {
          const row = jsonData[i] as any[];
          if (row && row.length > 0) {
            const rowStrings = row.map((cell: any) => {
              if (cell === null || cell === undefined) return '';
              return String(cell).trim();
            });
            
            const nonEmptyCount = rowStrings.filter(cell => cell !== '').length;
            if (nonEmptyCount >= 2) {
              const fallbackHeaders = rowStrings.map((h, idx) => h || `Col${idx + 1}`);
              const correctedHeaders = this.fixExcelColumnNames(fallbackHeaders);
              
              // Créer les lignes de données avec traitement par chunks pour les gros fichiers
              const rows: any[] = [];
              const totalDataRows = jsonData.length - i - 1;
              const isLargeFile = totalDataRows > 100000; // Plus de 100k lignes
              const isVeryLargeFile = totalDataRows > 500000; // Plus de 500k lignes
              const chunkSize = isVeryLargeFile ? 20000 : isLargeFile ? 10000 : 5000; // Chunks optimisés pour 700k
              
              for (let j = i + 1; j < jsonData.length; j += chunkSize) {
                const endIndex = Math.min(j + chunkSize, jsonData.length);
                
                for (let k = j; k < endIndex; k++) {
                  const rowData = jsonData[k] as any[];
                  if (!rowData || rowData.length === 0) continue;
                  
                  const row: any = {};
                  correctedHeaders.forEach((header: string, index: number) => {
                    const value = rowData[index];
                    row[header] = value !== undefined && value !== null ? value : '';
                  });
                  rows.push(row);
                }
                
                // Log de progression pour gros fichiers
                if (fileSizeMB > 5 && j % (chunkSize * 10) === i + 1) {
                  const progress = ((j - i - 1) / (jsonData.length - i - 1) * 100).toFixed(1);
                }
              }
              
              
              // Mettre à jour les propriétés du composant
              this.appendRows(this.allRows, rows);
              this.allColumns = [...correctedHeaders];
              this.columns = [...correctedHeaders];
              
              
              return;
            }
          }
        }
        
        return;
      }
      
      // Corriger les caractères spéciaux dans les en-têtes
      const correctedHeaders = this.fixExcelColumnNames(headers);
      
      // Créer les lignes de données en commençant après la ligne d'en-tête
      const totalDataRows = jsonData.length - headerRowIndex - 1;
      const isLargeFile = totalDataRows > 100000; // Plus de 100k lignes
      const isVeryLargeFile = totalDataRows > 500000; // Plus de 500k lignes
      const chunkSize = isVeryLargeFile ? 15000 : isLargeFile ? 10000 : 5000; // Chunks optimisés pour 700k
      
      
      // Mise à jour de la progression pour gros fichiers
      let processedRows = 0;
      const updateProgress = () => {
        if (isLargeFile) {
          this.processingProgress = Math.min(95, (processedRows / totalDataRows) * 100);
          this.processingMessage = I18nService.t('TRT.msg.traitementExcelLignes', { p0: processedRows.toLocaleString(), p1: totalDataRows.toLocaleString() });
        }
      };
      
      // Traitement optimisé par chunks pour Excel
      for (let i = headerRowIndex + 1; i < jsonData.length; i += chunkSize) {
        const chunkEnd = Math.min(i + chunkSize, jsonData.length);
        const chunkRows: any[] = [];
        
        for (let j = i; j < chunkEnd; j++) {
          const rowData = jsonData[j] as any[];
          if (!rowData || rowData.length === 0) continue;
          
          const row: any = {};
          correctedHeaders.forEach((header: string, index: number) => {
            const value = rowData[index];
            row[header] = value !== undefined && value !== null ? value : '';
          });
          chunkRows.push(row);
        }
        
        // Ajouter le chunk aux données
        this.appendRows(this.allRows, chunkRows);
        processedRows += chunkRows.length;
        
        // Mettre à jour la progression pour gros fichiers
        if (isLargeFile) {
          updateProgress();
        }
        
        // Permettre à l'interface de respirer (plus fréquent pour gros fichiers)
        const yieldInterval = isLargeFile ? chunkSize : chunkSize * 5;
        if (i % yieldInterval === 0) {
          await new Promise(resolve => setTimeout(resolve, isLargeFile ? 0 : 1));
        }
      }
      
      
      // Mettre à jour les propriétés du composant
      this.allColumns = [...correctedHeaders];
      this.columns = [...correctedHeaders];
      
      // Détection automatique des types de champs
      this.performFieldTypeAnalysis();
      
    } catch (error) {
      throw error;
    }
  }

  private async mergeColumnsOptimized(): Promise<string[]> {
    const allColsSet = new Set<string>();
    // Parcours direct de la collection : pas de tableau intermédiaire par tranche.
    this.allRows.forEach(row => {
      Object.keys(row).forEach(col => allColsSet.add(col));
    });
    return Array.from(allColsSet);
  }

  private async normalizeDataOptimized(): Promise<void> {
    const colonnes = this.allColumns;
    // Seules les lignes incomplètes sont réécrites : la plupart des lignes ont déjà toutes les colonnes,
    // les recopier toutes doublait le travail sur les gros volumes.
    for (let i = 0; i < this.allRows.length; i++) {
      const row = this.allRows.at(i);
      if (colonnes.every(col => row[col] !== undefined)) {
        continue;
      }
      const newRow: any = {};
      for (const col of colonnes) {
        newRow[col] = row[col] !== undefined ? row[col] : '';
      }
      this.allRows.setAt(i, newRow);
    }
  }

  // Méthode utilitaire pour créer un délai
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Méthode d'optimisation mémoire pour gros fichiers
  private async optimizeMemoryUsage(): Promise<void> {
    try {
      
      // Forcer le garbage collection si disponible
      if ('gc' in window && typeof (window as any).gc === 'function') {
        (window as any).gc();
      }
      
      // Nettoyer les références temporaires
      this.displayedRows = [];
      
      // Les lignes sont déjà stockées de façon compacte (RowCollection) : pas de copie en objets
      // ici, une copie complète doublerait le pic mémoire au moment où il faut le réduire.
      
      // Pause pour permettre au navigateur de libérer la mémoire
      await new Promise(resolve => setTimeout(resolve, 100));
      
    } catch (error) {
    }
  }

  // Méthode optimisée pour traiter les données en arrière-plan sans bloquer l'interface
  private async processDataInBackground<T>(
    data: T[], 
    processor: (chunk: T[]) => void, 
    chunkSize: number = 5000, // Chunks plus grands pour optimiser
    progressCallback?: (progress: number) => void
  ): Promise<void> {
    const totalChunks = Math.ceil(data.length / chunkSize);
    let processedChunks = 0;

    // Traitement par chunks optimisé
    for (let i = 0; i < data.length; i += chunkSize) {
      const chunk = data.slice(i, i + chunkSize);
      
      // Traiter le chunk immédiatement
      processor(chunk);
      processedChunks++;
      
      // Mettre à jour la progression
      if (progressCallback) {
        const progress = (processedChunks / totalChunks) * 100;
        progressCallback(progress);
      }
      
      // Céder le contrôle moins fréquemment pour optimiser la vitesse
      if (processedChunks % 10 === 0) { // Tous les 10 chunks
        await new Promise<void>((resolve) => {
          if ('requestIdleCallback' in window) {
            (window as any).requestIdleCallback(() => resolve(), { timeout: 10 });
          } else {
            setTimeout(resolve, 0);
          }
        });
      }
    }
  }

  /**
   * Méthode alternative pour lire les fichiers Excel très volumineux
   * Utilise une approche de lecture par chunks pour éviter les erreurs de mémoire
   */
  private async readExcelFileAlternative(file: File): Promise<void> {
    const fileSizeMB = file.size / (1024 * 1024);
    
    this.processingMessage = I18nService.t('TRT.msg.traitementFichierTresVolumineuxMb', { p0: fileSizeMB.toFixed(1) });
    
    // Pour les fichiers > 200MB, utiliser une approche de streaming
    if (fileSizeMB > 200) {
      await this.readExcelFileStreaming(file);
      return;
    }
    
    try {
      // Lire le fichier par chunks pour éviter les problèmes de mémoire
      const arrayBuffer = await this.readFileAsArrayBuffer(file);
      const data = new Uint8Array(arrayBuffer);
      
      // Options ultra-restrictives pour les très gros fichiers
      const options: XLSX.ParsingOptions = {
        type: 'array',
        cellDates: false,
        cellNF: false,
        cellText: false,
        sheetStubs: false,
        // Lire toutes les lignes (attention mémoire sur fichiers énormes)
        sheetRows: undefined,
        // Désactiver tout ce qui n'est pas essentiel
        bookSheets: false,
        bookProps: false,
        bookVBA: false,
        cellStyles: false,
        cellHTML: false,
        cellFormula: false
      };

      const workbook = lireClasseurExcel(data, options);
      
      if (!workbook.Sheets || workbook.SheetNames.length === 0) {
        throw new Error(this.t('TRT.msg.noAccessibleSheet'));
      }

      // Traiter seulement la première feuille pour éviter les problèmes de mémoire
      const firstSheetName = this.pickDataSheetName(workbook);
      const worksheet = workbook.Sheets[firstSheetName];
      
      if (!worksheet) {
        throw new Error(I18nService.t('TRT.msg.impossibleDeLireLaPremiereFeuille'));
      }


      // Lecture sans limitation de plage
      const jsonData = XLSX.utils.sheet_to_json(worksheet, { 
        header: 1,
        defval: '',
        raw: true
      }) as any[][];

      if (!jsonData || jsonData.length === 0) {
        throw new Error(I18nService.t('TRT.msg.aucuneDonneeTrouveeDansLaPremiere'));
      }


      // Détecter les en-têtes
      const headerDetection = this.detectExcelHeaders(jsonData);
      const headers = headerDetection.headerRow;
      const headerRowIndex = headerDetection.headerRowIndex;

      let rows: any[] = [];
      
      if (!headers || headers.length === 0 || headers.every(h => !h || h.trim() === '')) {
        // Fallback: utiliser la première ligne comme en-têtes
        const fallbackHeaders = jsonData[0]?.map((h, idx) => h || `Col${idx + 1}`) || [];
        const correctedHeaders = this.fixExcelColumnNames(fallbackHeaders);
        
        // Créer les lignes de données
        const maxRows = jsonData.length;
        for (let i = 1; i < maxRows; i++) {
          const rowData = jsonData[i] as any[];
          if (!rowData || rowData.length === 0) continue;
          
          const row: any = {};
          correctedHeaders.forEach((header: string, index: number) => {
            const value = rowData[index];
            row[header] = value !== undefined && value !== null ? value : '';
          });
          rows.push(row);
        }
      } else {
        // Utiliser les en-têtes détectés
        const correctedHeaders = headers.map(header => this.fixExcelColumnNames([header])[0]);
        
        const maxRows = jsonData.length;
        for (let i = headerRowIndex + 1; i < maxRows; i++) {
          const rowData = jsonData[i] as any[];
          if (!rowData || rowData.length === 0) continue;
          
          const row: any = {};
          correctedHeaders.forEach((header: string, index: number) => {
            const value = rowData[index];
            row[header] = value !== undefined && value !== null ? value : '';
          });
          rows.push(row);
        }
      }

      // Ajouter les lignes au composant
      this.appendRows(this.allRows, rows);
      
      // Mettre à jour les colonnes
      const newColumns = await this.mergeColumnsOptimized();
      this.allColumns = newColumns;
      
    } catch (error) {
      
      // Erreur propagée telle quelle : processFiles la traduit en message explicite (fichier concerné + cause).
      
      throw error;
    }
  }

  /**
   * Méthode de streaming pour les fichiers Excel extrêmement volumineux (>200MB)
   * Utilise une approche de lecture par petits chunks
   */
  private async readExcelFileStreaming(file: File): Promise<void> {
    const fileSizeMB = file.size / (1024 * 1024);
    // Pas de lecture partielle silencieuse : un import tronqué fausserait la réconciliation.
    throw new Error(
      I18nService.t('TRT.msg.fichierExcelMoAuDelaDe', { p0: file.name, p1: fileSizeMB.toFixed(1) }) +
      I18nService.t('TRT.msg.ouvrezLeDansExcelEnregistrezLe')
    );
  }

  /**
   * Lit un fichier comme ArrayBuffer de manière asynchrone
   */
  private readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target?.result as ArrayBuffer);
      reader.onerror = (e) => reject(e);
      reader.readAsArrayBuffer(file);
    });
  }

  // Nouvelle méthode asynchrone pour lire les fichiers Excel
  async readExcelFileAsync(file: File) {
    try {
      const workbook = await this.readExcelFile(file);
      let header: string[] | undefined = undefined;
      
      for (let i = 0; i < workbook.SheetNames.length; i++) {
        try {
          const sheetName = workbook.SheetNames[i];
          this.processingMessage = I18nService.t('TRT.msg.traitementDeLaFeuille', { p0: sheetName });
          await this.delay(10);
          
          const worksheet = workbook.Sheets[sheetName];
          let rows: any[];
          
          if (i === 0) {
            // Première feuille : extraire l'en-tête
            rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
            if (rows.length > 0) {
              header = Object.keys(rows[0]);
            }
          } else {
            // Autres feuilles : lire sans en-tête et mapper avec l'en-tête de la première feuille
            const rawRows = XLSX.utils.sheet_to_json(worksheet, { defval: '', header: 1 });
            
            if (header && rawRows.length > 0) {
              rows = rawRows.map((row: any) => {
                const mappedRow: any = {};
                header!.forEach((colName, index) => {
                  mappedRow[colName] = row[index] || '';
                });
                return mappedRow;
              });
            } else {
              rows = [];
            }
          }
          
          
          if (rows.length > 0) {
            try {
              
              // Traitement en arrière-plan avec chunks très petits
              await this.processDataInBackground(
                rows,
                (chunk) => {
                  this.combinedRows.push(...chunk);
                  this.allRows.push(...chunk);
                },
                50, // Chunks très petits pour éviter le blocage
                (progress) => {
                  this.processingMessage = I18nService.t('TRT.msg.traitementDeLaFeuille2', { p0: sheetName, p1: Math.round(progress) });
                }
              );
              
              const rowCols = header ? header : Object.keys(rows[0]);
              
              for (const col of rowCols) {
                if (!this.columns.includes(col)) {
                  this.columns.push(col);
                }
                if (!this.allColumns.includes(col)) {
                  this.allColumns.push(col);
                }
              }
              
            } catch (addError) {
              this.showError('upload', I18nService.t('TRT.msg.erreurLorsDuTraitementDeLa', { p0: sheetName, p1: addError }));
            }
          }
        } catch (sheetError) {
          this.showError('upload', I18nService.t('TRT.msg.erreurLorsDuTraitementDeLa', { p0: workbook.SheetNames[i], p1: sheetError }));
          // Continuer avec les autres feuilles
        }
      }
    } catch (e) {
      this.showError('upload', this.t('TRT.msg.excelReadError'));
      throw e;
    }
  }

  // Méthode améliorée pour détecter automatiquement les séparateurs CSV
  detectCsvDelimiter(csvContent: string): string {
    const lines = csvContent.split(/\r?\n/).filter(line => line.trim().length > 0);
    if (lines.length === 0) return ';';

    const firstLine = lines[0];
    const secondLine = lines.length > 1 ? lines[1] : '';
    
    // Séparateurs à tester
    const delimiters = [',', ';', '\t', '|', ':'];
    const delimiterScores: { [key: string]: number } = {};
    
    // Analyser la première ligne pour chaque séparateur
    delimiters.forEach(delimiter => {
      const fields = firstLine.split(delimiter);
      delimiterScores[delimiter] = fields.length;
    });
    
    // Si on a une deuxième ligne, comparer la cohérence
    if (secondLine) {
      delimiters.forEach(delimiter => {
        const fields1 = firstLine.split(delimiter);
        const fields2 = secondLine.split(delimiter);
        
        // Bonus pour la cohérence entre les lignes
        if (Math.abs(fields1.length - fields2.length) <= 1) {
          delimiterScores[delimiter] += 10;
        }
      });
    }
    
    // Trouver le séparateur avec le meilleur score
    let bestDelimiter = ';';
    let bestScore = 0;
    
    Object.entries(delimiterScores).forEach(([delimiter, score]) => {
      if (score > bestScore) {
        bestScore = score;
        bestDelimiter = delimiter;
      }
    });
    
    
    return bestDelimiter;
  }

  // Méthode pour prévisualiser les données CSV
  async previewCsvData(csvContent: string, delimiter: string): Promise<{ columns: string[], data: any[], hasHeader: boolean }> {
    return new Promise((resolve, reject) => {
      // Détecter les fichiers GDJ (LA GABONAISE DES JEUX) : préambule de 5 lignes ignoré
      const gdjDetection = this.detectGdjFile(csvContent, delimiter);
      this.isGdjFile = gdjDetection.isGdj;
      this.gdjHeaderRowIndex = gdjDetection.headerRowIndex;

      if (gdjDetection.isGdj) {
        Papa.parse(csvContent, {
          header: false,
          delimiter,
          skipEmptyLines: true,
          complete: (results) => {
            const rawRows = results.data as any[];

            if (rawRows.length > gdjDetection.headerRowIndex) {
              const headerRow = gdjDetection.headerRow;
              const columns = headerRow.map((col, index) => col || `Col${index + 1}`);

              const dataRows = rawRows.slice(gdjDetection.headerRowIndex + 1, gdjDetection.headerRowIndex + 11);
              const data = dataRows.map((row: any[]) => {
                const obj: any = {};
                columns.forEach((col, idx) => {
                  obj[col] = row[idx] || '';
                });
                return obj;
              });

              resolve({ columns, data, hasHeader: true });
            } else {
              resolve({ columns: [], data: [], hasHeader: false });
            }
          },
          error: (error: any) => {
            reject(error);
          }
        });
        return;
      }

      // Traitement normal pour les autres fichiers
      Papa.parse(csvContent, {
        delimiter,
        skipEmptyLines: true,
        complete: (results) => {
          const rows = results.data as any[];
          if (rows.length === 0) {
            resolve({ columns: [], data: [], hasHeader: false });
            return;
          }
          
          // Essayer avec header d'abord
          Papa.parse(csvContent, {
            header: true,
            delimiter,
            skipEmptyLines: true,
            complete: (headerResults) => {
              const headerRows = headerResults.data as any[];
              const firstRow = headerRows[0] || {};
              const allKeys = Object.keys(firstRow);
              
              // Vérifier si ça ressemble à un header valide
              const looksLikeHeader = allKeys.length > 1 && 
                !allKeys.some(k => k.toLowerCase().startsWith('field')) &&
                allKeys.some(k => k.trim().length > 0);
              
              if (looksLikeHeader) {
                // Avec header
                const columns = allKeys.map((key, index) => key || `Col${index + 1}`);
                const data = headerRows.slice(0, 10); // Limiter à 10 lignes pour la prévisualisation
                resolve({ columns, data, hasHeader: true });
              } else {
                // Sans header
                const firstRow = rows[0];
                const columns = firstRow.map((val: any, index: number) => 
                  val ? val.toString() : `Col${index + 1}`
                );
                const data = rows.slice(0, 10); // Limiter à 10 lignes pour la prévisualisation
                resolve({ columns, data, hasHeader: false });
              }
            },
                         error: (error: any) => {
               reject(error);
             }
           });
         },
         error: (error: any) => {
           reject(error);
         }
      });
    });
  }

  async readCsvFile(file: File) {
    return new Promise<void>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async (e: any) => {
        try {
          const csv = e.target.result;
          
          // Détection automatique du séparateur
          this.detectedDelimiter = this.detectCsvDelimiter(csv);
          
          // Prévisualiser les données
          try {
            const preview = await this.previewCsvData(csv, this.detectedDelimiter);
            this.csvPreviewColumns = preview.columns;
            this.csvPreviewData = preview.data;
            this.showCsvPreview = true;
          } catch (previewError) {
          }
          
                      // On tente d'abord avec header: true
            Papa.parse(csv, {
              header: true,
              delimiter: this.detectedDelimiter,
              skipEmptyLines: true,
            complete: async (results) => {
              try {
                let rows = results.data as any[];
                
                // Si les colonnes sont nommées field1, field2... ou qu'il n'y a qu'une seule colonne, on relit sans header
                const firstRow = rows[0] || {};
                const allKeys = Object.keys(firstRow);
                const looksLikeNoHeader = allKeys.length <= 1 || allKeys.some(k => k.toLowerCase().startsWith('field'));
                
                if (looksLikeNoHeader) {
                  Papa.parse(csv, {
                    header: false,
                    delimiter: this.detectedDelimiter, // Utiliser le séparateur détecté
                    skipEmptyLines: true,
                    complete: async (res2) => {
                      try {
                        const rawRows = res2.data as any[];
                        
                        if (rawRows.length > 1) {
                          const headerRow = rawRows[0];
                          const dataRows = rawRows.slice(1);
                          const colNames = headerRow.map((v: any, i: number) => v ? v.toString() : 'Col' + (i+1));
                          
                          
                          // Traitement en arrière-plan avec chunks très petits
                          await this.processDataInBackground(
                            dataRows,
                            (chunk) => {
                              const rowsWithHeader = chunk.map((row: any[]) => {
                                const obj: any = {};
                                colNames.forEach((col: string, idx: number) => {
                                  obj[col] = row[idx];
                                });
                                return obj;
                              });
                              
                              this.combinedRows.push(...rowsWithHeader);
                              this.allRows.push(...rowsWithHeader);
                            },
                            50, // Chunks très petits pour éviter le blocage
                            (progress) => {
                              this.processingMessage = `Traitement CSV: ${Math.round(progress)}%`;
                            }
                          );
                          
                          for (const col of colNames) {
                            if (!this.columns.includes(col)) this.columns.push(col);
                            if (!this.allColumns.includes(col)) this.allColumns.push(col);
                          }
                          
                        }
                        this.cd.detectChanges();
                        resolve();
                      } catch (error) {
                        reject(error);
                      }
                    },
                    error: (err) => {
                      this.showError('upload', this.t('TRT.msg.csvReadError'));
                      reject(err);
                    }
                  });
                  return;
                }
                
                // Cas normal avec header
                if (rows.length > 0) {
                  
                  // Traitement en arrière-plan avec chunks très petits
                  await this.processDataInBackground(
                    rows,
                    (chunk) => {
                      this.combinedRows.push(...chunk);
                      this.allRows.push(...chunk);
                    },
                    50, // Chunks très petits pour éviter le blocage
                    (progress) => {
                      this.processingMessage = `Traitement CSV: ${Math.round(progress)}%`;
                    }
                  );
                  
                  const rowCols = Object.keys(rows[0]);
                  for (const col of rowCols) {
                    if (!this.columns.includes(col)) {
                      this.columns.push(col);
                    }
                    if (!this.allColumns.includes(col)) {
                      this.allColumns.push(col);
                    }
                  }
                  
                }
                this.cd.detectChanges();
                resolve();
              } catch (error) {
                reject(error);
              }
            },
            error: (err) => {
              this.showError('upload', this.t('TRT.msg.csvReadError'));
              reject(err);
            }
          });
        } catch (error) {
          reject(error);
        }
      };
      reader.onerror = () => {
        this.showError('upload', this.t('TRT.msg.fileReadError'));
        reject();
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  updateDisplayedRows() {
    
    // Si une sélection est appliquée, afficher seulement les colonnes sélectionnées
    if (this.selectionApplied && this.selectedCols.length > 0) {
      this.combinedRows = this.allRows.map(row => {
        const newRow: any = {};
        for (const col of this.selectedCols) {
          newRow[col] = row[col];
        }
        return newRow;
      });
      this.columns = [...this.selectedCols];
    } else {
      // Si pas de sélection appliquée, afficher toutes les colonnes
      // Ne pas réinitialiser combinedRows si des modifications ont été appliquées
      const hasExistingData = this.combinedRows.length > 0;
      const hasSameRowCount = this.combinedRows.length === this.allRows.length;
      
      if (!hasExistingData || !hasSameRowCount) {
        this.combinedRows = this.allRows.clone();
        this.columns = [...this.allColumns];
      } else {
      }
    }
    
    // Réinitialiser la pagination pour le premier chargement
    this.currentPage = 1;
    this.showAllRows = false;
    
    // Optimisation automatique pour les gros fichiers
    this.optimizeForLargeFiles();
    
    // Mettre à jour l'affichage paginé
    this.updatePagination();
    
    // Forcer la détection de changement avec un délai pour s'assurer que le DOM est prêt
    setTimeout(() => {
      this.cd.detectChanges();
      // Forcer un second rafraîchissement pour s'assurer que tout est bien affiché
      setTimeout(() => {
        this.cd.detectChanges();
      }, 100);
    }, 50);
  }

  updatePagination() {
    // S'assurer que la pagination est correctement initialisée
    if (this.currentPage > this.totalPages) {
      this.currentPage = 1;
    }
    this.updateDisplayedRowsForPage();
    
    // Forcer la détection de changement
    this.cd.detectChanges();
  }

  updateDisplayedRowsForPage() {
    
    if (this.showAllRows || this.combinedRows.length <= this.maxDisplayedRows) {
      this.displayedRows = this.combinedRows.slice();
    } else {
      const startIndex = (this.currentPage - 1) * this.rowsPerPage;
      const endIndex = startIndex + this.rowsPerPage;
      this.displayedRows = this.combinedRows.slice(startIndex, endIndex);
    }
    
    // Forcer la détection de changement avec un délai pour s'assurer que le DOM est prêt
    setTimeout(() => {
      this.cd.detectChanges();
      // Forcer un second rafraîchissement pour s'assurer que tout est bien affiché
      setTimeout(() => {
        this.cd.detectChanges();
      }, 100);
    }, 50);
  }

  get totalPages(): number {
    if (this.showAllRows || this.combinedRows.length <= this.maxDisplayedRows) {
      return 1;
    }
    return Math.ceil(this.combinedRows.length / this.rowsPerPage);
  }

  get startRow(): number {
    if (this.showAllRows || this.combinedRows.length <= this.maxDisplayedRows) {
      return 1;
    }
    return (this.currentPage - 1) * this.rowsPerPage + 1;
  }

  get endRow(): number {
    if (this.showAllRows || this.combinedRows.length <= this.maxDisplayedRows) {
      return this.combinedRows.length;
    }
    return Math.min(this.currentPage * this.rowsPerPage, this.combinedRows.length);
  }

  onPageChange(page: number) {
    this.currentPage = page;
    this.updateDisplayedRowsForPage();
  }

  onRowsPerPageChange() {
    this.currentPage = 1;
    this.updateDisplayedRowsForPage();
  }

  toggleShowAllRows() {
    this.showAllRows = !this.showAllRows;
    this.updateDisplayedRowsForPage();
  }

  getPageNumbers(): number[] {
    const pages: number[] = [];
    const totalPages = this.totalPages;
    const currentPage = this.currentPage;
    
    // Toujours afficher la première page
    pages.push(1);
    
    // Ajouter les pages autour de la page courante
    const start = Math.max(2, currentPage - 2);
    const end = Math.min(totalPages - 1, currentPage + 2);
    
    if (start > 2) {
      pages.push(-1); // Indicateur de pages manquantes
    }
    
    for (let i = start; i <= end; i++) {
      if (i > 1 && i < totalPages) {
        pages.push(i);
      }
    }
    
    if (end < totalPages - 1) {
      pages.push(-1); // Indicateur de pages manquantes
    }
    
    // Toujours afficher la dernière page
    if (totalPages > 1) {
      pages.push(totalPages);
    }
    
    return pages;
  }

  // Méthode pour optimiser les performances d'affichage
  optimizeForLargeFiles() {
    if (this.combinedRows.length > 50000) {
      // Pour les très gros fichiers, réduire automatiquement le nombre de lignes par page
      if (this.rowsPerPage > 200) {
        this.rowsPerPage = 200;
        this.showSuccess('performance', this.t('TRT.msg.performanceOptimized'));
      }
      
      // Désactiver l'option "Afficher toutes les lignes" pour les très gros fichiers
      if (this.showAllRows) {
        this.showAllRows = false;
        this.updateDisplayedRowsForPage();
        this.showSuccess('performance', this.t('TRT.msg.performanceDisplayOptimized'));
      }
    }
  }

  // Méthode pour obtenir des statistiques sur le fichier
  getFileStats() {
    return {
      totalRows: this.combinedRows.length,
      totalColumns: this.columns.length,
      fileSize: this.estimateFileSize(),
      isLargeFile: this.combinedRows.length > 100000,
      isVeryLargeFile: this.combinedRows.length > 500000
    };
  }

  // Estimation de la taille du fichier en mémoire
  private estimateFileSize(): string {
    if (this.combinedRows.length === 0) return '0 MB';
    
    // Estimation approximative : chaque ligne ≈ 1KB
    const estimatedSizeMB = (this.combinedRows.length * 1024) / (1024 * 1024);
    
    if (estimatedSizeMB > 1024) {
      return `${(estimatedSizeMB / 1024).toFixed(1)} GB`;
    } else {
      return `${estimatedSizeMB.toFixed(1)} MB`;
    }
  }

  onDedupColChange(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.checked) {
      if (!this.dedupCols.includes(input.value)) {
        this.dedupCols.push(input.value);
      }
    } else {
      this.dedupCols = this.dedupCols.filter(col => col !== input.value);
    }
  }

  async deduplicate() {
    try {
      if (this.dedupCols.length === 0) {
        this.showError('dedup', this.t('TRT.msg.selectAtLeastOneColumn'));
        return;
      }
      if (this.serverLot) {
        // Gros fichier : le dédoublonnage est fait en base, sur toutes les lignes du lot
        await this.executerOperationServeur({
          dedoublonnerSur: [...this.dedupCols],
          conditionDedoublonnage: this.conditionDedoublonnage()
        }, 'dedup');
        return;
      }
      const totalBefore = this.combinedRows.length;
      const seen = new Set<string>();
      const removedIndexes = new Set<number>();
      const eligible = this.filtreConditionDedup();
      const deduped = this.combinedRows.filter((row, index) => {
        if (!eligible(row)) return true;
        const parts = this.dedupCols.map(col => (row[col] ?? '').toString().trim().toLowerCase());
        // Colonnes toutes vides : pas un doublon (ex. Wave api_payout sans identifiant de session API)
        if (parts.every(p => p === '')) {
          return true;
        }
        const key = parts.join('||');
        if (seen.has(key)) {
          removedIndexes.add(index);
          return false;
        }
        seen.add(key);
        return true;
      });
      if (removedIndexes.size === 0) {
        this.showSuccess('dedup', this.translate.instant('TRT.msg.dedupNone', { columns: this.dedupCols.join(', ') }));
        return;
      }
      // Garder allRows aligné (mêmes index), sinon un rafraîchissement de l'affichage restaure les doublons
      if (this.allRows.length === totalBefore) {
        this.allRows = this.allRows.filter((_row, index) => !removedIndexes.has(index));
      }
      this.combinedRows = deduped;
      this.currentPage = 1;
      this.updatePagination();
      this.showSuccess('dedup', this.translate.instant('TRT.msg.dedupRemoved', {
        count: removedIndexes.size.toLocaleString(),
        remaining: deduped.length.toLocaleString()
      }));
    } catch (e) {
      this.showError('dedup', this.t('TRT.msg.duplicateRemovalError'));
    }
  }

  /**
   * Dédoublonnage croisé entre deux colonnes : toute valeur présente à la fois dans la
   * colonne A et dans la colonne B entraîne la suppression des lignes qui la portent,
   * côté A comme côté B. Les valeurs vides sont ignorées.
   */
  async deduplicateAcrossColumns() {
    try {
      const colA = this.crossDedupColA;
      const colB = this.crossDedupColB;
      if (!colA || !colB) return;
      if (colA === colB) {
        this.showError('dedup', this.t('TRT.msg.crossDedupSameColumn'));
        return;
      }
      if (this.serverLot) {
        await this.executerOperationServeur({
          dedoublonnerEntre: [colA, colB],
          supprimerCote: this.crossDedupCote,
          conditionDedoublonnage: this.conditionDedoublonnage()
        }, 'dedup');
        return;
      }
      const eligible = this.filtreConditionDedup();

      const normalize = (value: any) => (value ?? '').toString().trim().toLowerCase();
      const valuesA = new Set<string>();
      const valuesB = new Set<string>();
      this.combinedRows.forEach((row) => {
        if (!eligible(row)) return;
        const a = normalize(row[colA]);
        const b = normalize(row[colB]);
        if (a) valuesA.add(a);
        if (b) valuesB.add(b);
      });

      // Seul le côté choisi est supprimé : sa valeur est cherchée dans l'autre colonne
      const surB = this.crossDedupCote === 'B';
      const colSupprimee = surB ? colB : colA;
      const autreCote = surB ? valuesA : valuesB;
      const isDuplicate = (row: any) => {
        if (!eligible(row)) return false;
        const v = normalize(row[colSupprimee]);
        return v !== '' && autreCote.has(v);
      };

      const totalBefore = this.combinedRows.length;
      const removedIndexes = new Set<number>();
      const kept = this.combinedRows.filter((row, index) => {
        if (isDuplicate(row)) {
          removedIndexes.add(index);
          return false;
        }
        return true;
      });

      if (removedIndexes.size === 0) {
        this.showSuccess('dedup', this.t('TRT.msg.crossDedupNone'));
        return;
      }

      // Garder allRows aligné (mêmes index) pour que la suppression survive à un rafraîchissement de l'affichage
      if (this.allRows.length === totalBefore) {
        this.allRows = this.allRows.filter((_row, index) => !removedIndexes.has(index));
      }
      this.combinedRows = kept;
      this.currentPage = 1;
      this.updatePagination();
      this.showSuccess('dedup', this.translate.instant('TRT.msg.crossDedupRemoved', {
        count: removedIndexes.size.toLocaleString(), colonne: colSupprimee
      }));
    } catch (e) {
      this.showError('dedup', this.t('TRT.msg.duplicateRemovalError'));
    }
  }

  /** Opérateurs de la condition de dédoublonnage ; VIDE / NON_VIDE n'utilisent pas de valeur. */
  readonly dedupCondOperateurs: OperateurCondition[] = OPERATEURS_CONDITION;

  dedupCondAvecValeurs(): boolean {
    return this.dedupCondOp !== 'VIDE' && this.dedupCondOp !== 'NON_VIDE';
  }

  /** EGAL / DIFFERENT : choix dans la liste des valeurs de la colonne ; CONTIENT : saisie libre. */
  dedupCondAvecListe(): boolean {
    return this.dedupCondOp === 'EGAL' || this.dedupCondOp === 'DIFFERENT';
  }

  /** Colonne de condition choisie : charge ses valeurs distinctes (lot serveur ou lignes en mémoire). */
  async onDedupCondColChange(): Promise<void> {
    this.dedupCondSelection = [];
    this.dedupCondValeursDispo = [];
    this.dedupCondRecherche = '';
    this.dedupCondTronque = false;
    const colonne = this.dedupCondCol;
    if (!colonne) return;
    const max = this.maxValeursCondition;
    this.dedupCondChargement = true;
    try {
      if (this.serverLot) {
        const res = await this.traitementLotService.valeursDistinctes(this.serverLot.lotId, colonne, max);
        if (colonne !== this.dedupCondCol) return;
        this.dedupCondValeursDispo = res.valeurs;
        this.dedupCondTronque = res.tronque;
      } else {
        const vues = new Map<string, string>();
        this.combinedRows.forEach((row: any) => {
          const texte = (row[colonne] ?? '').toString().trim();
          const cle = texte.toLowerCase();
          if (vues.has(cle)) return;
          if (vues.size >= max) { this.dedupCondTronque = true; return; }
          vues.set(cle, texte);
        });
        this.dedupCondValeursDispo = Array.from(vues.values())
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      }
    } catch (err) {
      this.showError('dedup', this.messageErreurServeur(err));
    } finally {
      this.dedupCondChargement = false;
    }
  }

  dedupCondValeursFiltrees(): string[] {
    const q = this.dedupCondRecherche.trim().toLowerCase();
    return q ? this.dedupCondValeursDispo.filter(v => v.toLowerCase().includes(q)) : this.dedupCondValeursDispo;
  }

  toggleDedupCondValeur(valeur: string, coche: boolean): void {
    this.dedupCondSelection = coche
      ? [...this.dedupCondSelection.filter(v => v !== valeur), valeur]
      : this.dedupCondSelection.filter(v => v !== valeur);
  }

  /** Coche (ou décoche) toutes les valeurs visibles après recherche. */
  toutCocherDedupCond(coche: boolean): void {
    const visibles = this.dedupCondValeursFiltrees();
    const reste = this.dedupCondSelection.filter(v => !visibles.includes(v));
    this.dedupCondSelection = coche ? [...reste, ...visibles] : reste;
  }

  /** Condition saisie, ou null si aucune colonne n'est choisie. */
  private conditionDedoublonnage(): TraitementConditionDedoublonnage | null {
    if (!this.dedupCondCol) return null;
    let valeurs: string[] = [];
    if (this.dedupCondAvecListe()) {
      valeurs = [...this.dedupCondSelection];
    } else if (this.dedupCondAvecValeurs()) {
      valeurs = this.dedupCondValeurs.split(';').map(v => v.trim()).filter(v => v !== '');
    }
    return { colonne: this.dedupCondCol, operateur: this.dedupCondOp, valeurs };
  }

  /** Même règle que TraitementTransformations.remplitCondition côté serveur. */
  private filtreConditionDedup(): (row: any) => boolean {
    const cond = this.conditionDedoublonnage();
    if (!cond) return () => true;
    return (row: any) => remplitConditionDedoublonnage(row, cond);
  }

  hasFormattingOption(): boolean {
    return this.formatOptions.removeCharacters || this.formatOptions.removeNumbers || this.formatOptions.removeIndicatif || this.formatOptions.removeDecimals || this.formatOptions.keepLastDigits || this.formatOptions.removeZeroDecimals || this.formatOptions.compactDate || this.formatOptions.removeSpaces;
  }

  hasHeaderFormattingOption(): boolean {
    return false; // Plus d'options d'en-têtes
  }

  applyHeaderFormatting() {
    this.showError('format', this.t('TRT.msg.noHeaderFormatOption'));
  }

  applyColumnRename() {
    if (this.bloqueSiServeur('columnRename')) return;
    const sourceColumn = this.renameSourceCol?.trim();
    const newName = this.renameNewName?.trim();

    if (!sourceColumn || !newName) {
      this.showError('columnRename', this.t('TRT.msg.selectColumnToRename'));
      return;
    }

    if (sourceColumn === newName) {
      this.showError('columnRename', this.t('TRT.msg.renameDifferentName'));
      return;
    }

    if (!this.columns.includes(sourceColumn)) {
      this.showError('columnRename', I18nService.t('TRT.msg.laColonneEstIntrouvable', { p0: sourceColumn }));
      return;
    }

    if (this.columns.includes(newName)) {
      this.showError('columnRename', I18nService.t('TRT.msg.laColonneExisteDeja', { p0: newName }));
      return;
    }

    try {
      this.renameColumnInDataset(sourceColumn, newName);
      this.renameSourceCol = '';
      this.renameNewName = '';
      this.updateDisplayedRows();
      this.showSuccess('columnRename', I18nService.t('TRT.msg.enTeteRenomme', { p0: sourceColumn, p1: newName }));
    } catch (e) {
      this.showError('columnRename', this.t('TRT.msg.renameError'));
    }
  }

  /**
   * « Intervertir deux en-têtes » : l'en-tête A prend la place de B et inversement, les données
   * restent dans leurs colonnes. Les colonnes choisies dans les autres sections suivent leurs
   * données, comme pour un renommage.
   */
  applySwapHeaders(): void {
    if (this.bloqueSiServeur('swapHeaders')) return;
    const columnA = this.swapHeaderA?.trim();
    const columnB = this.swapHeaderB?.trim();
    if (!columnA || !columnB || columnA === columnB) {
      this.showError('swapHeaders', this.t('APM.swapHeadersIncomplete'));
      return;
    }
    const missing = [columnA, columnB].find(col => !this.columns.includes(col));
    if (missing) {
      this.showError('swapHeaders', I18nService.t('TRT.msg.laColonneEstIntrouvable', { p0: missing }));
      return;
    }
    try {
      this.remapColumnsInDataset(
        row => swapKeysPreservingPositions(row, columnA, columnB),
        col => col === columnA ? columnB : col === columnB ? columnA : col
      );
      this.swapHeaderA = '';
      this.swapHeaderB = '';
      this.updateDisplayedRows();
      this.showSuccess('swapHeaders', I18nService.t('MSG.msg.intervertirEnTetes', { p0: columnA, p1: columnB }));
    } catch (e) {
      this.showError('swapHeaders', this.t('TRT.msg.renameError'));
    }
  }

  addValueRename(): void {
    if (!this.valueRenames.length) {
      this.valueRenameSuggestionsCache.clear();
    }
    this.valueRenames.push({
      id: this.nextValueRenameId++,
      column: '',
      fromValue: '',
      fromEmpty: false,
      toValue: '',
      conditions: []
    });
  }

  /** Recalcule les valeurs proposées d'une colonne (les données ont pu changer depuis). */
  refreshValueRenameSuggestions(column: string): void {
    this.valueRenameSuggestionsCache.delete((column || '').trim());
  }

  removeValueRename(index: number): void {
    this.valueRenames.splice(index, 1);
  }

  trackValueRename(_index: number, mapping: TraitementValueRename): number {
    return mapping.id;
  }

  /** Valeurs distinctes d'une colonne (liste de suggestions, plafonnée). */
  valueRenameSuggestions = (column: string): string[] => {
    const col = (column || '').trim();
    if (!col || !this.columns.includes(col)) {
      return [];
    }
    const cached = this.valueRenameSuggestionsCache.get(col);
    if (cached) {
      return cached;
    }
    const distinct = new Set<string>();
    this.combinedRows.forEach(row => {
      if (distinct.size >= this.valueRenameSuggestionsMax) return;
      const value = row[col];
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        distinct.add(String(value));
      }
    });
    const values = Array.from(distinct).sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
    this.valueRenameSuggestionsCache.set(col, values);
    return values;
  };

  private isValueRenameComplete(mapping: TraitementValueRename): boolean {
    return !!mapping.column && this.columns.includes(mapping.column)
      && (mapping.fromEmpty || (mapping.fromValue ?? '') !== '');
  }

  /**
   * Applique les renommages dans l'ordre, ligne par ligne, comme le traitement automatique :
   * correspondance exacte de la valeur actuelle (ou cellule vide si « Valeur vide »), puis
   * conditions sur les autres colonnes (toutes remplies).
   */
  applyValueRenames(): void {
    if (this.bloqueSiServeur('valueRename')) return;
    const actifs = this.valueRenames.filter(mapping => this.isValueRenameComplete(mapping));
    if (!actifs.length) {
      this.showError('valueRename', this.t('TRT.msg.renommageValeursIncomplet'));
      return;
    }
    const renommerLigne = (row: Record<string, any>): number => {
      let changes = 0;
      for (const mapping of actifs) {
        const col = mapping.column;
        if (!(col in row) && !mapping.fromEmpty) continue;
        const raw = row[col];
        const current = raw === undefined || raw === null ? '' : String(raw);
        const matches = mapping.fromEmpty ? current.trim() === '' : current === mapping.fromValue;
        if (!matches || !rowMatchesModelConditions(row, mapping.conditions)) continue;
        const target = mapping.toValue ?? '';
        if (target !== current) {
          row[col] = target;
          changes++;
        }
      }
      return changes;
    };
    try {
      let renommees = 0;
      this.combinedRows.mutateEach(row => {
        renommees += renommerLigne(row);
      });
      // Même logique que les autres options de formatage : allRows suit tant qu'aucune sélection de colonnes n'est appliquée.
      if (!this.selectionApplied) {
        this.allRows.mutateEach(row => {
          renommerLigne(row);
        });
      }
      this.valueRenameSuggestionsCache.clear();
      this.updateDisplayedRows();
      if (renommees > 0) {
        this.showSuccess('valueRename', I18nService.t('TRT.msg.valeursRenommees', { p0: renommees.toLocaleString('fr-FR') }));
      } else {
        this.showError('valueRename', this.t('TRT.msg.aucuneValeurRenommee'));
      }
    } catch (e) {
      this.showError('valueRename', this.t('TRT.msg.renameError'));
    }
  }

  private renameColumnInDataset(sourceColumn: string, newName: string): void {
    this.remapColumnsInDataset(
      row => this.renameRowColumnKey(row, sourceColumn, newName),
      col => col === sourceColumn ? newName : col
    );
  }

  /** Applique un changement d'en-têtes aux lignes et à toutes les colonnes référencées par la page. */
  private remapColumnsInDataset(
    mapRow: (row: Record<string, any>) => Record<string, any>,
    mapName: (column: string) => string
  ): void {
    const renameRows = (rows: any[]) => rows.map(row => mapRow(row));

    this.originalRows = renameRows(this.originalRows.toArray());
    this.allRows = renameRows(this.allRows.toArray());
    this.combinedRows = renameRows(this.combinedRows.toArray());
    if (this.filteredRows?.length) {
      this.filteredRows = renameRows(this.filteredRows);
    }

    const renameInList = (cols: string[]) => cols.map(mapName);
    this.allColumns = renameInList(this.allColumns);
    this.columns = renameInList(this.columns);
    this.dedupCols = renameInList(this.dedupCols);
    this.crossDedupColA = this.crossDedupColA ? mapName(this.crossDedupColA) : this.crossDedupColA;
    this.crossDedupColB = this.crossDedupColB ? mapName(this.crossDedupColB) : this.crossDedupColB;
    this.selectedCols = renameInList(this.selectedCols);
    this.concatCols = renameInList(this.concatCols);

    this.extractCol = this.extractCol ? mapName(this.extractCol) : this.extractCol;
    this.exportTypeCol = this.exportTypeCol ? mapName(this.exportTypeCol) : this.exportTypeCol;
    this.exportDateCol = this.exportDateCol ? mapName(this.exportDateCol) : this.exportDateCol;
    this.selectedFilterColumn = this.selectedFilterColumn ? mapName(this.selectedFilterColumn) : this.selectedFilterColumn;

    this.multipleFilters.forEach(filter => {
      filter.column = filter.column ? mapName(filter.column) : filter.column;
    });

    Object.keys(this.formatSelections).forEach(key => {
      this.formatSelections[key] = renameInList(this.formatSelections[key] || []);
    });
  }

  private renameRowColumnKey(row: Record<string, any>, sourceColumn: string, newName: string): Record<string, any> {
    if (!row || !Object.prototype.hasOwnProperty.call(row, sourceColumn)) {
      return row;
    }

    return renameKeyPreservingOrder(row, sourceColumn, newName);
  }

  applyFormatting() {
    if (this.formatOptions.removeCharacters) {
      this.applyRemoveCharactersFormatting();
    }
    if (this.formatOptions.removeNumbers) {
      this.applyRemoveNumbersFormatting();
    }
    if (this.formatOptions.removeIndicatif) {
      this.applyRemoveIndicatifFormatting();
    }
    if (this.formatOptions.removeDecimals) {
      this.applyRemoveDecimalsFormatting();
    }
    if (this.formatOptions.keepLastDigits) {
      this.applyKeepLastDigitsFormatting();
    }
    if (this.formatOptions.removeZeroDecimals) {
      this.applyRemoveZeroDecimalsFormatting();
    }
    if (this.formatOptions.compactDate) {
      this.applyCompactDateFormatting();
    }
    if (this.formatOptions.removeSpaces) {
      this.applyRemoveSpacesFormatting();
    }
  }

  // Méthode simple qui ne fait rien
  private normalizeColumnHeaders() {
    // Ne fait rien - les colonnes restent inchangées
  }

  // Méthode simple qui retourne la valeur sans modification
  private fixSpecialCharacters(text: string): string {
    return text;
  }

  // Méthode simple qui retourne la valeur sans modification
  private removeAccents(text: string): string {
    return text;
  }

  // Méthode simple qui retourne la valeur sans modification
  private standardizeHeader(text: string): string {
    return text;
  }

  // Méthode simple qui retourne la valeur sans modification
  private normalizeHeader(text: string): string {
    return text;
  }

  applyExtraction() {
    if (this.bloqueSiServeur('extract')) return;
    try {
      if (!this.extractCol || !this.extractType) return;
      // Utilise la clé personnalisée si fournie, sinon nom par défaut
      const newCol = this.extractKey?.trim() ? this.extractKey.trim() : this.getExtractionColName();
      // Même extraction que les règles de traitement des colonnes des modèles.
      const spec = { type: this.extractType as ExtractionType, start: this.extractStart || 1, count: this.extractCount || 1 };
      this.combinedRows.mutateEach((row) => {
        const value = row[this.extractCol];
        row[newCol] = typeof value === 'string' ? extraireValeur(value, spec) : '';
      });
      // Ajoute la colonne extraite en première position si pas déjà présente
      if (!this.columns.includes(newCol)) {
        this.columns = [newCol, ...this.columns];
      } else {
        this.columns = [newCol, ...this.columns.filter(c => c !== newCol)];
      }
      this.showSuccess('extract', this.t('TRT.msg.extractionSuccess'));
    } catch (e) {
      this.showError('extract', this.t('TRT.msg.extractionError'));
    }
  }

  getExtractionColName(): string {
    return defaultExtractionColumnName(this.extractCol, {
      type: this.extractType as ExtractionType,
      start: this.extractStart || 1,
      count: this.extractCount
    });
  }

  resetExtraction() {
    this.extractCol = '';
    this.extractType = '';
    this.extractKey = '';
    this.extractStart = 1;
    this.extractCount = 1;
    this.successMsg.extract = '';
    this.errorMsg.extract = '';
  }

  onSelectColChange(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.checked) {
      if (!this.selectedCols.includes(input.value)) {
        this.selectedCols.push(input.value);
      }
    } else {
      this.selectedCols = this.selectedCols.filter(col => col !== input.value);
    }
  }

  applyColumnSelection() {
    try {
      if (this.selectedCols.length === 0) {
        // Si aucune colonne n'est sélectionnée, sélectionner toutes les colonnes actuellement affichées
        this.selectedCols = [...this.columns];
      }
      this.selectionApplied = true;
      this.updateDisplayedRows();
      this.autoShowPreviewSection(); // Afficher automatiquement la section d'aperçu
      this.showSuccess('select', this.t('TRT.msg.columnSelectionApplied'));
    } catch (e) {
      this.showError('select', this.t('TRT.msg.columnSelectionError'));
    }
  }

  resetColumnSelection() {
    // Garder les colonnes actuellement affichées comme sélectionnées
    this.selectedCols = [...this.columns];
    this.selectionApplied = false;
    this.updateDisplayedRows();
    this.showSuccess('select', this.t('TRT.msg.selectionReset'));
  }

  onFilterColumnChange() {
    if (this.selectedFilterColumn) {
      // Extraire les valeurs uniques de la colonne sélectionnée (comportement normal)
      
      // Vérifier si la colonne existe dans les données
      if (this.allRows.length > 0) {
        const firstRow = this.allRows.at(0);
      }
      
      // Extraire toutes les valeurs uniques de la colonne sélectionnée depuis allRows (données originales)
      const uniqueValues = Array.from(new Set(this.allRows.map(row => row[this.selectedFilterColumn])));
      
      this.filterValues = uniqueValues;
      this.filteredFilterValues = this.filterValues.slice();
      this.selectedFilterValues = [];
    } else {
      this.filterValues = [];
      this.filteredFilterValues = [];
      this.selectedFilterValues = [];
    }
  }

  selectAllFilterValues() {
    // Si "Tous" est sélectionné, sélectionner toutes les valeurs
    if (this.selectedFilterValues.includes('__TOUS__')) {
      this.selectedFilterValues = ['__TOUS__', ...this.filteredFilterValues];
    } else {
      // Retirer "Tous" si d'autres valeurs sont sélectionnées
      this.selectedFilterValues = this.selectedFilterValues.filter(val => val !== '__TOUS__');
    }
  }

  applyFilter() {
    if (this.selectedFilterColumn && this.selectedFilterValues && this.selectedFilterValues.length > 0) {
      // Si "Tous" est sélectionné, ne pas filtrer (garder toutes les lignes)
      if (this.selectedFilterValues.includes('__TOUS__')) {
        this.filteredRows = [...this.originalRows];
        this.allRows = this.originalRows.clone();
        this.combinedRows = this.originalRows.clone();
        this.filterApplied = true;
        this.showSuccess('filter', I18nService.t('TRT.msg.aucunFiltreAppliqueToutesLesLignes', { p0: this.combinedRows.length }));
      } else {
        // Filtrage normal basé sur les valeurs sélectionnées
        this.filteredRows = this.originalRows.filter(row => this.selectedFilterValues.includes(row[this.selectedFilterColumn]));
        this.allRows = [...this.filteredRows];
        this.combinedRows = [...this.filteredRows];
        this.filterApplied = true;
        this.showSuccess('filter', I18nService.t('TRT.msg.filtreAppliqueSurLignes', { p0: this.selectedFilterColumn, p1: this.selectedFilterValues.join(', '), p2: this.combinedRows.length }));
      }
      this.updateDisplayedRows();
      this.autoShowPreviewSection(); // Afficher automatiquement la section d'aperçu
    }
  }

  resetFilter() {
    this.selectedFilterColumn = '';
    this.selectedFilterValues = [];
    this.filterValues = [];
    this.filteredFilterValues = [];
    this.filterApplied = false;
    this.allRows = this.originalRows.clone();
    this.combinedRows = this.originalRows.clone();
    this.updateDisplayedRows();
  }

  // --- MÉTHODES POUR FILTRES MULTIPLES ---

  addNewFilter() {
    const newFilter = {
      id: `filter_${this.nextFilterId++}`,
      column: '',
      values: [],
      selectedValues: [],
      filterValues: [],
      filteredFilterValues: [],
      enabled: true
    };
    this.multipleFilters.push(newFilter);
    this.showSuccess('filter', this.t('TRT.msg.filterAdded'));
  }

  removeFilter(filterId: string) {
    this.multipleFilters = this.multipleFilters.filter(f => f.id !== filterId);
    this.applyMultipleFilters();
    this.showSuccess('filter', this.t('TRT.msg.filterRemoved'));
  }

  onMultipleFilterColumnChange(filter: any) {
    if (filter.column) {
      // Extraire les valeurs uniques de la colonne sélectionnée
      const uniqueValues = Array.from(new Set(this.allRows.map(row => row[filter.column])));
      filter.values = uniqueValues;
      filter.filteredFilterValues = filter.values.slice();
      filter.selectedValues = [];
    } else {
      filter.values = [];
      filter.filteredFilterValues = [];
      filter.selectedValues = [];
    }
  }

  selectAllMultipleFilterValues(filter: any) {
    if (filter.selectedValues.includes('__TOUS__')) {
      filter.selectedValues = ['__TOUS__', ...filter.filteredFilterValues];
    } else {
      filter.selectedValues = filter.selectedValues.filter(val => val !== '__TOUS__');
    }
  }

  applyMultipleFilters() {
    if (this.multipleFilters.length === 0) {
      // Aucun filtre, restaurer toutes les données
      this.allRows = this.originalRows.clone();
      this.combinedRows = this.originalRows.clone();
      this.filterApplied = false;
      this.updateDisplayedRows();
      return;
    }

    // Appliquer tous les filtres actifs
    let filteredData = [...this.originalRows];
    const appliedFilters: string[] = [];

    for (const filter of this.multipleFilters) {
      if (filter.enabled && filter.column && filter.selectedValues.length > 0) {
        if (filter.selectedValues.includes('__TOUS__')) {
          // "Tous" sélectionné, pas de filtrage pour cette colonne
          continue;
        }

        filteredData = filteredData.filter(row => 
          filter.selectedValues.includes(row[filter.column])
        );
        appliedFilters.push(`${filter.column}: ${filter.selectedValues.join(', ')}`);
      }
    }

    this.allRows = filteredData;
    this.combinedRows = filteredData;
    this.filterApplied = appliedFilters.length > 0;
    
    if (this.filterApplied) {
      this.showSuccess('filter', I18nService.t('TRT.msg.filtresAppliquesLignes', { p0: appliedFilters.join(' | '), p1: this.combinedRows.length }));
    } else {
      this.showSuccess('filter', this.t('TRT.msg.noActiveFilter'));
    }
    
    this.updateDisplayedRows();
    this.autoShowPreviewSection();
  }

  resetAllFilters() {
    this.selectedFilterColumn = '';
    this.selectedFilterValues = [];
    this.filterValues = [];
    this.filteredFilterValues = [];
    this.multipleFilters = [];
    this.nextFilterId = 1;
    this.filterApplied = false;
    this.allRows = this.originalRows.clone();
    this.combinedRows = this.originalRows.clone();
    this.updateDisplayedRows();
    this.showSuccess('filter', this.t('TRT.msg.allFiltersReset'));
  }

  trackByFilterId(index: number, filter: any): string {
    return filter.id;
  }

  readExcelFile(file: File, customOptions?: XLSX.ParsingOptions): Promise<XLSX.WorkBook> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        try {
          const data = new Uint8Array(e.target.result);
          // Options par défaut pour les fichiers .xls, fusionnées avec les options personnalisées
          const defaultOptions: XLSX.ParsingOptions = {
            type: 'array',
            cellDates: true,
            cellNF: false,
            cellText: false
          };
          const options = { ...defaultOptions, ...customOptions };
          const workbook = lireClasseurExcel(data, options);
          resolve(workbook);
        } catch (error) {
          reject(error);
        }
      };
      reader.onerror = (error) => {
        reject(error);
      };
      reader.readAsArrayBuffer(file);
    });
  }

  // Propriété pour le nom du fichier d'export
  exportFileName: string = 'resultat.csv';
  
  // Propriétés pour l'export optimisé
  isExporting: boolean = false;
  exportProgress: ExportProgress = {
    current: 0,
    total: 0,
    percentage: 0,
    message: '',
    isComplete: false
  };

  // Propriétés pour l'affichage/masquage des sections
  showSections = {
    autoTreatment: false,
    selectCols: false,
    extract: false,
    filter: false,
    columnRename: false,
    valueRename: false,
    concat: false,
    exportByType: false,
    exportByDate: false,
    dedup: false,
    format: false,
    sheetSplit: false,
    totalEnergie: false,
    compileHeaders: false,
    multiMerge: false,
    preview: false  // Aperçu des données combinées masqué par défaut
  };

  // Propriété pour vérifier si toutes les sections sont visibles
  get allSectionsVisible(): boolean {
    return Object.values(this.showSections).every(visible => visible);
  }
  
  get sheetSplitHeaderColumns(): string[] {
    return this.sheetSplitHeaderText
      .split(';')
      .map(col => col.trim())
      .filter(col => col.length > 0);
  }

  exportCSV() {
    try {
      if (this.combinedRows.length === 0) return;
      
      this.isExporting = true;
      this.exportProgress = {
        current: 0,
        total: this.combinedRows.length,
        percentage: 0,
        message: this.t('RES.dlg.optimizedExportStartCsv'),
        isComplete: false
      };
      
      // En-tête GRX exporté sous le libellé PAYS : seules les étiquettes changent, les valeurs
      // sont lues sous GRX (renommer les colonnes lues donnait une colonne PAYS vide).
      const exportColumns = [...this.columns];
      const headerLabels = this.exportHeaderLabels();
      
      // Utiliser le nom personnalisé ou le nom par défaut
      const fileName = this.exportFileName.trim() || 'resultat.csv';
      const finalFileName = fileName.endsWith('.csv') ? fileName : fileName + '.csv';
      
      // Déterminer la stratégie d'export basée sur la taille des données
      const isLargeDataset = this.combinedRows.length > 10000;
      
      if (isLargeDataset) {
        // Export optimisé avec Web Worker pour gros volumes
        this.exportOptimizationService.exportCSVOptimized(
          this.combinedRows.toArray(),
          exportColumns,
          finalFileName,
          {
            chunkSize: 5000,
            // Désactivation du Web Worker pour éviter les erreurs d'export sur très gros fichiers
            useWebWorker: false,
            enableCompression: true,
            headerLabels,
            // Dates + heure en texte : Excel les afficherait « jj/mm/aaaa hh:mm », sans les secondes.
            csvDatesEnTexte: true
          }
        );
        
        // S'abonner à la progression
        this.exportOptimizationService.exportProgress$.subscribe(progress => {
          this.exportProgress = progress;
          if (progress.isComplete) {
            this.isExporting = false;
            if (progress.message.includes('✅')) {
              this.showSuccess('export', I18nService.t('TRT.msg.exportCsvReussi', { p0: finalFileName }));
            } else {
              this.showError('export', I18nService.t('TRT.msg.erreurLorsDeLExportCsv'));
            }
          }
        });
      } else {
        // Export rapide pour petits volumes
        this.exportOptimizationService.exportQuick(
          this.combinedRows.toArray(),
          exportColumns,
          finalFileName,
          'csv',
          headerLabels,
          true
        );
        
        this.isExporting = false;
        this.showSuccess('export', I18nService.t('TRT.msg.exportCsvReussi', { p0: finalFileName }));
      }
    } catch (e) {
      this.isExporting = false;
      this.showError('export', I18nService.t('TRT.msg.erreurLorsDeLExportCsv'));
    }
  }

  exportXLS() {
    this.exportExcel('xls');
  }

  /** Libellés d'en-tête de l'export : la colonne GRX (code pays) sort sous le nom PAYS. */
  private exportHeaderLabels(): Record<string, string> {
    return this.columns.includes('GRX') && !this.columns.includes('PAYS') ? { GRX: 'PAYS' } : {};
  }

  exportXLSX() {
    this.exportExcel('xlsx');
  }

  private exportExcel(format: 'xls' | 'xlsx') {
    try {
      if (this.combinedRows.length === 0) return;
      
      this.isExporting = true;
      this.exportProgress = {
        current: 0,
        total: this.combinedRows.length,
        percentage: 0,
        message: this.t('RES.dlg.optimizedExportStartFormat', { format: format.toUpperCase() }),
        isComplete: false
      };
      
      // En-tête GRX exporté sous le libellé PAYS : seules les étiquettes changent, les valeurs
      // sont lues sous GRX (renommer les colonnes lues donnait une colonne PAYS vide).
      const exportColumns = [...this.columns];
      const headerLabels = this.exportHeaderLabels();
      
      // Utiliser le nom personnalisé ou le nom par défaut
      const fileName = this.exportFileName.trim() || `resultat.${format}`;
      const finalFileName = fileName.endsWith(`.${format}`) ? fileName : fileName + `.${format}`;
      
      // Déterminer la stratégie d'export basée sur la taille des données
      const isLargeDataset = this.combinedRows.length > 5000;
      
      if (isLargeDataset) {
        // Export optimisé avec Web Worker pour gros volumes
        this.exportOptimizationService.exportExcelOptimized(
          this.combinedRows.toArray(),
          exportColumns,
          finalFileName,
          {
            chunkSize: 3000,
            useWebWorker: true,
            enableCompression: true,
            format: format,
            headerLabels
          }
        );
        
        // S'abonner à la progression
        this.exportOptimizationService.exportProgress$.subscribe(progress => {
          this.exportProgress = progress;
          if (progress.isComplete) {
            this.isExporting = false;
            if (progress.message.includes('✅')) {
              this.showSuccess('export', I18nService.t('TRT.msg.exportReussi', { p0: format.toUpperCase(), p1: finalFileName }));
            } else {
              this.showError('export', I18nService.t('TRT.msg.erreurLorsDeLExport', { p0: format.toUpperCase() }));
            }
          }
        });
      } else {
        // Export rapide pour petits volumes
        this.exportOptimizationService.exportQuick(
          this.combinedRows.toArray(),
          exportColumns,
          finalFileName,
          format,
          headerLabels
        );
        
        this.isExporting = false;
        this.showSuccess('export', I18nService.t('TRT.msg.exportReussi', { p0: format.toUpperCase(), p1: finalFileName }));
      }
    } catch (e) {
      this.isExporting = false;
      this.showError('export', I18nService.t('TRT.msg.erreurLorsDeLExport', { p0: format.toUpperCase() }));
    }
  }

  // Méthode pour basculer l'affichage d'une section
  toggleSection(sectionName: keyof typeof this.showSections) {
    this.showSections[sectionName] = !this.showSections[sectionName];
  }

  // --- CATALOGUE DES OUTILS (cartes de l'étape 2) ---
  readonly toolFilters: Array<'all' | 'clean' | 'merge' | 'split' | 'partner'> = ['all', 'clean', 'merge', 'split', 'partner'];
  toolFilter: 'all' | 'clean' | 'merge' | 'split' | 'partner' = 'all';
  toolSearch = '';
  readonly toolCards: Array<{
    key: 'autoTreatment' | 'multiMerge' | 'compileHeaders' | 'sheetSplit' | 'totalEnergie';
    cat: 'clean' | 'merge' | 'split' | 'partner';
    icon: string;
    titleKey: string;
    formats: string[];
  }> = [
    { key: 'autoTreatment', cat: 'clean', icon: 'fa-magic', titleKey: 'TRT.TraitementAutomatique', formats: ['CSV', 'TSV', 'XLSX'] },
    { key: 'multiMerge', cat: 'merge', icon: 'fa-layer-group', titleKey: 'TRT.FusionMultiFichiersCSV', formats: ['CSV'] },
    { key: 'compileHeaders', cat: 'merge', icon: 'fa-columns', titleKey: 'TRT.CompilationEn-tetesDifferents', formats: ['CSV', 'XLS', 'XLSX'] },
    { key: 'sheetSplit', cat: 'split', icon: 'fa-clone', titleKey: 'TRT.SeparationDesFeuillesExcel', formats: ['XLS', 'XLSX'] },
    { key: 'totalEnergie', cat: 'partner', icon: 'fa-bolt', titleKey: 'TRT.TotalEnergie', formats: ['CSV', 'XLS', 'XLSX'] }
  ];

  get visibleToolCards() {
    const q = (this.toolSearch || '').trim().toLowerCase();
    return this.toolCards.filter(tool => {
      if (this.toolFilter !== 'all' && tool.cat !== this.toolFilter) return false;
      if (!q) return true;
      const texte = `${this.t(tool.titleKey)} ${this.t('TRT.outils.desc.' + tool.key)} ${tool.formats.join(' ')}`.toLowerCase();
      return texte.includes(q);
    });
  }

  // --- OPÉRATIONS SUR LE FICHIER CHARGÉ (cartes de l'étape 3) ---
  readonly opGroups: Array<'inspect' | 'transform' | 'export'> = ['inspect', 'transform', 'export'];
  readonly opCards: Array<{
    key: 'preview' | 'selectCols' | 'extract' | 'filter' | 'columnRename' | 'valueRename' | 'concat' | 'format' | 'dedup' | 'exportByType' | 'exportByDate';
    group: 'inspect' | 'transform' | 'export';
    icon: string;
    titleKey: string;
  }> = [
    { key: 'preview', group: 'inspect', icon: 'fa-table', titleKey: 'TRT.ApercuDesDonneesCombinees' },
    { key: 'selectCols', group: 'transform', icon: 'fa-columns', titleKey: 'TRT.SelectionDesColonnesAConserver' },
    { key: 'extract', group: 'transform', icon: 'fa-search', titleKey: 'TRT.ExtractionDeDonnees' },
    { key: 'filter', group: 'transform', icon: 'fa-filter', titleKey: 'TRT.FiltrerLesLignes' },
    { key: 'columnRename', group: 'transform', icon: 'fa-i-cursor', titleKey: 'TRT.RenommerUnEn-tete' },
    { key: 'valueRename', group: 'transform', icon: 'fa-exchange-alt', titleKey: 'TRT.RenommerDesValeurs' },
    { key: 'concat', group: 'transform', icon: 'fa-link', titleKey: 'TRT.ConcatenerPlusieursColonnes' },
    { key: 'format', group: 'transform', icon: 'fa-magic', titleKey: 'TRT.FormatageAutomatique' },
    { key: 'dedup', group: 'transform', icon: 'fa-copy', titleKey: 'TRT.SuppressionDeDoublons' },
    { key: 'exportByType', group: 'export', icon: 'fa-file-export', titleKey: 'TRT.ExportParType' },
    { key: 'exportByDate', group: 'export', icon: 'fa-calendar-alt', titleKey: 'TRT.ExportParDate' }
  ];

  /** Mêmes conditions d'affichage que les sections correspondantes du template. */
  private isOpAvailable(key: string): boolean {
    const nbCols = this.columns.length;
    const nbRows = this.combinedRows.length;
    switch (key) {
      case 'preview': return nbRows > 0;
      case 'selectCols': return this.allColumns.length > 0;
      case 'filter': return nbCols > 0 && !this.serverLot;
      case 'valueRename': return nbCols > 0 && !this.serverLot;
      case 'concat': return nbCols > 1;
      case 'exportByType':
      case 'exportByDate': return nbCols > 0 && nbRows > 0;
      default: return nbCols > 0;
    }
  }

  availableOps(group: 'inspect' | 'transform' | 'export') {
    return this.opCards.filter(op => op.group === group && this.isOpAvailable(op.key));
  }

  get hasAvailableOps(): boolean {
    return this.opCards.some(op => this.isOpAvailable(op.key));
  }

  get selectedFileNames(): string {
    return this.selectedFiles.map(f => f.name).join(', ');
  }

  /** Ouvre (ou ferme) une opération depuis sa carte et fait défiler la page jusqu'à elle. */
  openOp(key: 'preview' | 'selectCols' | 'extract' | 'filter' | 'columnRename' | 'valueRename' | 'concat' | 'format' | 'dedup' | 'exportByType' | 'exportByDate'): void {
    const ouvrir = !this.showSections[key];
    this.showSections[key] = ouvrir;
    if (!ouvrir) return;
    setTimeout(() => {
      document.getElementById('trt-op-' + key)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /** Ouvre (ou ferme) un outil depuis sa carte et fait défiler la page jusqu'à lui. */
  openTool(key: 'autoTreatment' | 'multiMerge' | 'compileHeaders' | 'sheetSplit' | 'totalEnergie'): void {
    const ouvrir = !this.showSections[key];
    this.showSections[key] = ouvrir;
    if (!ouvrir) return;
    setTimeout(() => {
      document.getElementById('trt-tool-' + key)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /** Rafraîchit la page /traitement pendant le traitement automatique embarqué. */
  onAutoTreatmentProgress(_message: string): void {
    this.cd.detectChanges();
  }

  // Méthode pour afficher automatiquement la section d'aperçu quand des données sont disponibles
  private autoShowPreviewSection() {
    if (this.combinedRows.length > 0 && !this.showSections.preview) {
      // Afficher automatiquement la section d'aperçu si elle n'est pas déjà visible
      this.showSections.preview = true;
    }
  }

  // Méthode pour basculer l'affichage de toutes les sections
  toggleAllSections() {
    const shouldShow = !this.allSectionsVisible;
    Object.keys(this.showSections).forEach(key => {
      this.showSections[key as keyof typeof this.showSections] = shouldShow;
    });
  }

  // --- MÉTHODES POUR TOTAL ENERGIE ---
  async onTotalEnergieFile1Selected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.totalEnergieFile1 = input.files[0];
      this.totalEnergieProgress = `Fichier 1 sélectionné : ${this.totalEnergieFile1.name}`;
      this.successMsg.totalEnergie = '';
      this.errorMsg.totalEnergie = '';
      
      try {
        await this.loadTotalEnergieFile1();
        this.showSuccess('totalEnergie', I18nService.t('TRT.msg.fichier1ChargeLignesDetectees', { p0: this.totalEnergieData1.length }));
      } catch (error) {
        const message = error instanceof Error ? error.message : this.t('RES.dlg.loadFile1Error');
        this.showError('totalEnergie', message);
      }
    }
  }

  async onTotalEnergieFile2Selected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.totalEnergieFile2 = input.files[0];
      this.totalEnergieProgress = `Fichier 2 sélectionné : ${this.totalEnergieFile2.name}`;
      this.successMsg.totalEnergie = '';
      this.errorMsg.totalEnergie = '';
      
      try {
        await this.loadTotalEnergieFile2();
        this.showSuccess('totalEnergie', I18nService.t('TRT.msg.fichier2ChargeLignesDetectees', { p0: this.totalEnergieData2.length }));
      } catch (error) {
        const message = error instanceof Error ? error.message : this.t('RES.dlg.loadFile2Error');
        this.showError('totalEnergie', message);
      }
    }
  }

  async loadTotalEnergieFile1() {
    if (!this.totalEnergieFile1) return;

    const file = this.totalEnergieFile1;
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith('.xls') || fileName.endsWith('.xlsx');
    const isCsv = fileName.endsWith('.csv');

    if (!isExcel && !isCsv) {
      throw new Error(this.t('TRT.msg.unsupportedFileFormat'));
    }

    if (isExcel) {
      const buffer = await file.arrayBuffer();
      const workbook = lireClasseurExcel(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      this.totalEnergieData1 = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    } else {
      const text = await file.text();
      const result = Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        delimiter: this.detectedDelimiter || ';'
      });
      this.totalEnergieData1 = result.data as any[];
    }

    if (this.totalEnergieData1.length === 0) {
      throw new Error(this.t('TRT.msg.emptyFile'));
    }

    // Normaliser les clés en minuscules et détecter les colonnes
    this.totalEnergieData1 = this.totalEnergieData1.map(row => {
      const normalized: any = {};
      Object.keys(row).forEach(k => {
        normalized[String(k).trim()] = row[k];
      });
      return normalized;
    });

    this.totalEnergieColumns1 = Object.keys(this.totalEnergieData1[0] || {});
    
    // Vérifier que les colonnes requises existent
    const requiredCols = ['Code PDA', 'Station', 'Numéro SIM'];
    const normalizedCols = this.totalEnergieColumns1.map(col => col.trim());
    const missingCols = requiredCols.filter(reqCol => 
      !normalizedCols.some(col => col.toLowerCase() === reqCol.toLowerCase())
    );

    if (missingCols.length > 0) {
      throw new Error(I18nService.t('TRT.msg.colonnesManquantesDansLeFichier1', { p0: missingCols.join(', '), p1: this.totalEnergieColumns1.join(', ') }));
    }
  }

  async loadTotalEnergieFile2() {
    if (!this.totalEnergieFile2) return;

    const file = this.totalEnergieFile2;
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith('.xls') || fileName.endsWith('.xlsx');
    const isCsv = fileName.endsWith('.csv');

    if (!isExcel && !isCsv) {
      throw new Error(this.t('TRT.msg.unsupportedFileFormat'));
    }

    if (isExcel) {
      const buffer = await file.arrayBuffer();
      const workbook = lireClasseurExcel(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      this.totalEnergieData2 = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    } else {
      const text = await file.text();
      const result = Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        delimiter: this.detectedDelimiter || ';'
      });
      this.totalEnergieData2 = result.data as any[];
    }

    if (this.totalEnergieData2.length === 0) {
      throw new Error(this.t('TRT.msg.emptyFile'));
    }

    // Normaliser les clés et détecter les colonnes
    this.totalEnergieData2 = this.totalEnergieData2.map(row => {
      const normalized: any = {};
      Object.keys(row).forEach(k => {
        normalized[String(k).trim()] = row[k];
      });
      return normalized;
    });

    this.totalEnergieColumns2 = Object.keys(this.totalEnergieData2[0] || {});
    
    // Vérifier que la colonne "N° de compte" existe
    const normalizedCols = this.totalEnergieColumns2.map(col => col.trim());
    const hasAccountCol = normalizedCols.some(col => 
      col.toLowerCase().includes('n°') && col.toLowerCase().includes('compte') ||
      col.toLowerCase().includes('numero') && col.toLowerCase().includes('compte') ||
      col.toLowerCase() === 'n° de compte'
    );

    if (!hasAccountCol) {
      throw new Error(I18nService.t('TRT.msg.colonneNDeCompteNonTrouvee', { p0: this.totalEnergieColumns2.join(', ') }));
    }
  }

  async processTotalEnergieFiles() {
    if (!this.totalEnergieFile1 || !this.totalEnergieFile2) {
      this.showError('totalEnergie', this.t('TRT.msg.selectBothFiles'));
      return;
    }

    if (this.totalEnergieData1.length === 0 || this.totalEnergieData2.length === 0) {
      this.showError('totalEnergie', this.t('TRT.msg.loadBothFilesFirst'));
      return;
    }

    this.totalEnergieIsProcessing = true;
    this.totalEnergieProgress = this.t('TRT.msg.processingInProgress');

    try {
      // Trouver la colonne "N° de compte" dans le fichier 2
      const accountCol = this.totalEnergieColumns2.find(col => {
        const normalized = col.trim().toLowerCase();
        return normalized.includes('n°') && normalized.includes('compte') ||
               normalized.includes('numero') && normalized.includes('compte') ||
               normalized === 'n° de compte';
      });

      if (!accountCol) {
        throw new Error(this.t('TRT.msg.accountColumnMissing2'));
      }

      // Trouver la colonne "Numéro SIM" dans le fichier 1
      const simCol = this.totalEnergieColumns1.find(col => {
        const normalized = col.trim().toLowerCase();
        return normalized.includes('numéro') && normalized.includes('sim') ||
               normalized.includes('numero') && normalized.includes('sim') ||
               normalized === 'numéro sim';
      });

      if (!simCol) {
        throw new Error(this.t('TRT.msg.simColumnMissing1'));
      }

      // Créer un index du fichier 1 par Numéro SIM (tableau pour gérer les doublons)
      const file1Index: { [key: string]: any[] } = {};
      this.totalEnergieData1.forEach(row => {
        const simNumber = String(row[simCol] || '').trim();
        if (simNumber) {
          // Garder toutes les lignes avec le même Numéro SIM (doublons autorisés)
          if (!file1Index[simNumber]) {
            file1Index[simNumber] = [];
          }
          file1Index[simNumber].push(row);
        }
      });

      // Fusionner les données
      this.totalEnergieMergedData = [];
      this.totalEnergieMergedColumns = [...this.totalEnergieColumns2];

      // Ajouter les colonnes du fichier 1 qui ne sont pas déjà présentes
      this.totalEnergieColumns1.forEach(col => {
        if (!this.totalEnergieMergedColumns.includes(col)) {
          this.totalEnergieMergedColumns.push(col);
        }
      });

      let matchCount = 0;
      let totalRowsCreated = 0;
      
      // Parcourir toutes les lignes du fichier 2 (même sans correspondance)
      this.totalEnergieData2.forEach(row => {
        const accountNumber = String(row[accountCol] || '').trim();
        const matchedRows = file1Index[accountNumber] || [];

        if (matchedRows.length > 0) {
          // Si correspondance(s) trouvée(s), créer une ligne pour chaque correspondance
          matchedRows.forEach(matchedRow => {
            const mergedRow: any = { ...row };
            this.totalEnergieColumns1.forEach(col => {
              mergedRow[col] = matchedRow[col] || '';
            });
            this.totalEnergieMergedData.push(mergedRow);
            totalRowsCreated++;
          });
          matchCount++;
        } else {
          // Si aucune correspondance, garder la ligne du fichier 2 avec colonnes du fichier 1 vides
          const mergedRow: any = { ...row };
          this.totalEnergieColumns1.forEach(col => {
            mergedRow[col] = '';
          });
          this.totalEnergieMergedData.push(mergedRow);
          totalRowsCreated++;
        }
      });

      this.totalEnergieProgress = `Traitement terminé : ${matchCount} lignes avec correspondance(s) sur ${this.totalEnergieData2.length} lignes du fichier 2. Total : ${totalRowsCreated} lignes créées`;
      this.showSuccess('totalEnergie', I18nService.t('TRT.msg.fusionReussieLignesCreeesAvecCorresponda', { p0: totalRowsCreated, p1: matchCount, p2: this.totalEnergieData2.length - matchCount }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.unknownProcessingError');
      this.showError('totalEnergie', message);
    } finally {
      this.totalEnergieIsProcessing = false;
    }
  }

  async exportTotalEnergieResult() {
    if (this.totalEnergieMergedData.length === 0) {
      this.showError('totalEnergie', this.t('TRT.msg.noDataToExportFirst'));
      return;
    }

    try {
      this.totalEnergieIsProcessing = true;
      this.totalEnergieProgress = this.t('TRT.msg.exportInProgress');

      const worksheet = XLSX.utils.json_to_sheet(this.totalEnergieMergedData);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Résultat');

      const fileName = `total_energie_resultat_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(workbook, fileName);

      this.totalEnergieProgress = this.t('TRT.msg.exportDone');
      this.showSuccess('totalEnergie', I18nService.t('TRT.msg.fichierExporte', { p0: fileName }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.exportError');
      this.showError('totalEnergie', message);
    } finally {
      this.totalEnergieIsProcessing = false;
    }
  }

  resetTotalEnergieSelection() {
    this.totalEnergieFile1 = null;
    this.totalEnergieFile2 = null;
    this.totalEnergieData1 = [];
    this.totalEnergieData2 = [];
    this.totalEnergieColumns1 = [];
    this.totalEnergieColumns2 = [];
    this.totalEnergieMergedData = [];
    this.totalEnergieMergedColumns = [];
    this.totalEnergieProgress = '';
    this.successMsg.totalEnergie = '';
    this.errorMsg.totalEnergie = '';

    const input1 = document.getElementById('totalEnergieFile1Input') as HTMLInputElement | null;
    const input2 = document.getElementById('totalEnergieFile2Input') as HTMLInputElement | null;
    if (input1) input1.value = '';
    if (input2) input2.value = '';
  }

  // --- COMPILATION EN-TÊTES DIFFÉRENTS (2 fichiers avec des en-têtes différents) ---

  async onCompileHeadersFile1Selected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.compileHeadersFile1 = input.files[0];
      this.compileHeadersProgress = `Fichier 1 sélectionné : ${this.compileHeadersFile1.name}`;
      this.successMsg.compileHeaders = '';
      this.errorMsg.compileHeaders = '';
      try {
        await this.loadCompileHeadersFile1();
        this.compileHeadersRetained = [...this.compileHeadersCols1];
        this.showSuccess('compileHeaders', I18nService.t('TRT.msg.fichier1ChargeLignesEnTetes', { p0: this.compileHeadersData1.length, p1: this.compileHeadersCols1.length }));
      } catch (error) {
        const message = error instanceof Error ? error.message : this.t('RES.dlg.loadFile1Error');
        this.showError('compileHeaders', message);
      }
    }
  }

  /** Fichier(s) 2 choisis un par un (un seul ou plusieurs) : ajoutés à la liste déjà chargée. */
  async onCompileHeadersFile2Selected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    input.value = '';
    await this.ajouterCompileHeadersFiles2(files.map(f => ({ file: f, path: f.name })), false);
  }

  /** Dossier choisi (sous-dossiers compris) : tous ses fichiers CSV/XLS/XLSX sont ajoutés. */
  async onCompileHeadersFolder2Selected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    input.value = '';
    await this.ajouterCompileHeadersFiles2(
      files.map(f => ({ file: f, path: (f as any).webkitRelativePath || f.name })), true);
  }

  private static estFichierCompilable(nom: string): boolean {
    return /\.(csv|xls|xlsx)$/i.test(nom) && !/^~\$/.test(nom);
  }

  /**
   * Ajoute des fichiers à compiler. Les fichiers d'un dossier qui ne sont pas CSV/XLS/XLSX ou qui
   * sont vides sont ignorés (signalés) ; un fichier déjà présent (même chemin et même taille) n'est pas repris.
   */
  private async ajouterCompileHeadersFiles2(entrees: Array<{ file: File; path: string }>, depuisDossier: boolean) {
    if (!entrees.length) return;
    this.successMsg.compileHeaders = '';
    this.errorMsg.compileHeaders = '';
    const ignores: string[] = [];
    const candidats = entrees.filter(e => {
      if (TraitementComponent.estFichierCompilable(e.file.name)) return true;
      ignores.push(e.path);
      return false;
    }).sort((a, b) => a.path.localeCompare(b.path));
    if (!candidats.length) {
      this.showError('compileHeaders', depuisDossier
        ? this.t('TRT.msg.compileHeadersDossierVide')
        : this.t('TRT.msg.unsupportedFileFormat'));
      return;
    }
    this.compileHeadersIsProcessing = true;
    let ajoutes = 0;
    try {
      for (const e of candidats) {
        if (this.compileHeadersFiles2.some(x => x.path === e.path && x.file.size === e.file.size)) continue;
        this.compileHeadersProgress = this.t('TRT.msg.compileHeadersLecture', { p0: e.path });
        try {
          const rows = await this.readCompileHeadersFile(e.file);
          this.compileHeadersFiles2.push({ file: e.file, path: e.path, rows: rows.length });
          for (const row of rows) this.compileHeadersData2.push(row); // pas de spread : gros fichiers
          ajoutes++;
        } catch (err) {
          ignores.push(`${e.path} (${err instanceof Error ? err.message : err})`);
        }
      }
      this.recalculerCompileHeadersCols2();
      this.compileHeadersProgress = '';
      if (ajoutes) {
        this.showSuccess('compileHeaders', I18nService.t('TRT.msg.fichier2ChargeLignesColonnesAssociez',
          { p0: this.compileHeadersData2.length, p1: this.compileHeadersCols2.length })
          + ' ' + this.t('TRT.msg.compileHeadersNbFichiers', { p0: this.compileHeadersFiles2.length }));
      }
      if (ignores.length) {
        this.showError('compileHeaders', this.t('TRT.msg.compileHeadersFichiersIgnores', { p0: ignores.length, p1: ignores.slice(0, 10).join(', ') + (ignores.length > 10 ? '…' : '') }));
      }
    } finally {
      this.compileHeadersIsProcessing = false;
    }
  }

  /** Retire un fichier 2 de la liste et relit les autres. */
  async removeCompileHeadersFile2(index: number) {
    const restants = this.compileHeadersFiles2.filter((_, i) => i !== index);
    this.compileHeadersFiles2 = [];
    this.compileHeadersData2 = [];
    this.compileHeadersResult = [];
    this.compileHeadersResultColumns = [];
    this.successMsg.compileHeaders = '';
    this.errorMsg.compileHeaders = '';
    if (restants.length) {
      await this.ajouterCompileHeadersFiles2(restants.map(r => ({ file: r.file, path: r.path })), false);
    } else {
      this.recalculerCompileHeadersCols2();
    }
  }

  /** Colonnes des fichiers 2 : union dans l'ordre d'apparition ; les associations déjà faites sont conservées. */
  private recalculerCompileHeadersCols2() {
    const cols: string[] = [];
    const vues = new Set<string>();
    for (const row of this.compileHeadersData2) {
      for (const k of Object.keys(row)) {
        if (!vues.has(k)) { vues.add(k); cols.push(k); }
      }
    }
    this.compileHeadersCols2 = cols;
    const precedent = this.compileHeadersMapping;
    this.compileHeadersMapping = {};
    cols.forEach(col => {
      this.compileHeadersMapping[col] = col in precedent
        ? precedent[col]
        : (this.compileHeadersRetained.length > 0 ? this.findCompileHeadersRetainedFor(col) : '');
    });
  }

  private async readCompileHeadersFile(file: File): Promise<any[]> {
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith('.xls') || fileName.endsWith('.xlsx');
    const isCsv = fileName.endsWith('.csv');

    if (!isExcel && !isCsv) {
      throw new Error(this.t('TRT.msg.unsupportedFileFormat'));
    }

    let rows: any[];
    if (isExcel) {
      const buffer = await file.arrayBuffer();
      const workbook = lireClasseurExcel(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    } else {
      const text = await file.text();
      const result = Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        delimiter: this.detectedDelimiter || ';'
      });
      rows = result.data as any[];
    }

    if (rows.length === 0) {
      throw new Error(this.t('TRT.msg.emptyFile'));
    }

    return rows.map(row => {
      const normalized: any = {};
      Object.keys(row).forEach(k => {
        normalized[String(k).trim()] = row[k];
      });
      return normalized;
    });
  }

  async loadCompileHeadersFile1() {
    if (!this.compileHeadersFile1) return;
    this.compileHeadersData1 = await this.readCompileHeadersFile(this.compileHeadersFile1);
    this.compileHeadersCols1 = Object.keys(this.compileHeadersData1[0] || {});
  }

  private normalizeCompileHeadersName(name: string): string {
    return String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  private findCompileHeadersRetainedFor(col: string): string {
    const normalized = this.normalizeCompileHeadersName(col);
    return this.compileHeadersRetained.find(r => this.normalizeCompileHeadersName(r) === normalized) || '';
  }

  onCompileHeadersToggleRetained(col: string, checked: boolean) {
    if (checked) {
      if (!this.compileHeadersRetained.includes(col)) {
        this.compileHeadersRetained.push(col);
      }
    } else {
      this.compileHeadersRetained = this.compileHeadersRetained.filter(c => c !== col);
    }
    this.compileHeadersCols2.forEach(col2 => {
      const current = this.compileHeadersMapping[col2] || '';
      if (current && !this.compileHeadersRetained.includes(current)) {
        this.compileHeadersMapping[col2] = this.findCompileHeadersRetainedFor(col2);
      }
    });
  }

  onCompileHeadersCheckAll() {
    this.compileHeadersRetained = [...this.compileHeadersCols1];
    this.compileHeadersCols2.forEach(col2 => {
      this.compileHeadersMapping[col2] = this.findCompileHeadersRetainedFor(col2);
    });
  }

  onCompileHeadersUncheckAll() {
    this.compileHeadersRetained = [];
    this.compileHeadersCols2.forEach(col2 => {
      this.compileHeadersMapping[col2] = '';
    });
  }

  onCompileHeadersMappingChange(col2: string, event: Event) {
    const select = event.target as HTMLSelectElement;
    this.compileHeadersMapping[col2] = select.value;
  }

  /**
   * Charge le résultat d'un traitement annexe (compilation d'en-têtes, fusion multi-fichiers)
   * comme jeu de données principal, pour que les sections communes (filtrer les lignes,
   * doublons, formatage, export…) s'appliquent dessus. Remplace les données déjà chargées.
   */
  private chargerResultatDansTraitement(rows: any[], columns: string[]): void {
    if (!rows.length || !columns.length) {
      return;
    }
    if (this.serverLot) {
      this.reinitialiserEtatServeur();
    }
    this.showCsvPreview = false;
    this.allColumns = [...columns];
    this.allRows = rows;
    this.originalRows = this.allRows.clone();
    this.combinedRows = this.allRows.clone();
    this.columns = [...columns];
    this.filteredRows = [];
    this.filterApplied = false;
    this.selectedFilterColumn = '';
    this.selectedFilterValues = [];
    this.filterValues = [];
    this.filteredFilterValues = [];
    this.multipleFilters = [];
    this.selectionApplied = false;
    this.selectedCols = [...columns];
    this.isColumnReorderMode = false;
    this.reorderedColumns = [...columns];
    this.dedupCols = [];
    this.crossDedupColA = '';
    this.crossDedupColB = '';
    this.timezoneApplied = {};
    this.currentPage = 1;
    this.optimizeForLargeFiles();
    this.updateDisplayedRows();
    this.updatePagination();
    this.autoShowPreviewSection();
    this.cd.detectChanges();
  }

  async processCompileHeaders() {
    if (this.compileHeadersRetained.length === 0) {
      this.showError('compileHeaders', this.t('TRT.msg.selectHeaderToKeep'));
      return;
    }
    if (this.compileHeadersData2.length === 0) {
      this.showError('compileHeaders', this.t('TRT.msg.file2RequiredToCompile'));
      return;
    }

    this.compileHeadersIsProcessing = true;
    this.compileHeadersProgress = this.t('TRT.msg.compilationInProgress');
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const retained = [...this.compileHeadersRetained];
      this.compileHeadersResultColumns = [...retained];

      const file1Rows: any[] = this.compileHeadersData1.map(row => {
        const out: any = {};
        retained.forEach(col => {
          out[col] = row[col] !== undefined && row[col] !== null ? row[col] : '';
        });
        return out;
      });

      const file2Rows: any[] = this.compileHeadersData2.map(row => {
        const out: any = {};
        retained.forEach(col => { out[col] = ''; });
        this.compileHeadersCols2.forEach(col2 => {
          const target = this.compileHeadersMapping[col2] || '';
          if (!target) return;
          const value = row[col2];
          if (value !== undefined && value !== null && String(value) !== '') {
            const existing = out[target];
            out[target] = existing === '' ? value : `${existing} | ${value}`;
          }
        });
        return out;
      });

      this.compileHeadersResult = [...file1Rows, ...file2Rows];
      this.compileHeadersProgress = `Compilation terminée : ${file1Rows.length} ligne(s) du fichier 1 + ${file2Rows.length} ligne(s) du fichier 2 (${this.compileHeadersFiles2.length} fichier(s)) = ${this.compileHeadersResult.length} ligne(s).`;
      this.chargerResultatDansTraitement(this.compileHeadersResult, this.compileHeadersResultColumns);
      this.compileHeadersProgress += ' ' + this.t('TRT.msg.resultLoadedInTraitement');
      this.showSuccess('compileHeaders', this.compileHeadersProgress);
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.compileError');
      this.showError('compileHeaders', message);
    } finally {
      this.compileHeadersIsProcessing = false;
    }
  }

  async exportCompileHeadersResult() {
    if (this.compileHeadersResult.length === 0) {
      this.showError('compileHeaders', I18nService.t('TRT.msg.aucuneDonneeAExporterVeuillezD'));
      return;
    }
    try {
      this.compileHeadersIsProcessing = true;
      this.compileHeadersProgress = I18nService.t('TRT.MultiMergeExporting');
      const worksheet = XLSX.utils.json_to_sheet(this.compileHeadersResult);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Résultat');
      const fileName = `compilation_entetes_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(workbook, fileName);
      this.compileHeadersProgress = 'Export terminé';
      this.showSuccess('compileHeaders', I18nService.t('TRT.msg.fichierExporte', { p0: fileName }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.exportError');
      this.showError('compileHeaders', message);
    } finally {
      this.compileHeadersIsProcessing = false;
    }
  }

  resetCompileHeadersSelection() {
    this.compileHeadersFile1 = null;
    this.compileHeadersFiles2 = [];
    this.compileHeadersData1 = [];
    this.compileHeadersData2 = [];
    this.compileHeadersCols1 = [];
    this.compileHeadersCols2 = [];
    this.compileHeadersRetained = [];
    this.compileHeadersMapping = {};
    this.compileHeadersResult = [];
    this.compileHeadersResultColumns = [];
    this.compileHeadersProgress = '';
    this.successMsg.compileHeaders = '';
    this.errorMsg.compileHeaders = '';

    const input1 = document.getElementById('compileHeadersFile1Input') as HTMLInputElement | null;
    const input2 = document.getElementById('compileHeadersFile2Input') as HTMLInputElement | null;
    const dossier2 = document.getElementById('compileHeadersFolder2Input') as HTMLInputElement | null;
    if (input1) input1.value = '';
    if (input2) input2.value = '';
    if (dossier2) dossier2.value = '';
  }

  // --- FUSION MULTI-FICHIERS CSV AVEC EXTRACTION DATE/ID DU NOM ---
  onMultiMergeFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      for (let i = 0; i < input.files.length; i++) {
        const file = input.files[i];
        if (!this.multiMergeFiles.some(f => f.name === file.name && f.size === file.size)) {
          this.multiMergeFiles.push(file);
        }
      }
      this.multiMergeProgress = `${this.multiMergeFiles.length} fichier(s) sélectionné(s)`;
      this.successMsg.multiMerge = '';
      this.errorMsg.multiMerge = '';
      input.value = '';
    }
  }

  removeMultiMergeFile(index: number) {
    this.multiMergeFiles.splice(index, 1);
    this.multiMergeProgress = `${this.multiMergeFiles.length} fichier(s) sélectionné(s)`;
  }

  resetMultiMergeSelection() {
    this.multiMergeFiles = [];
    this.multiMergeData = [];
    this.multiMergeColumns = [];
    this.multiMergeStats = [];
    this.multiMergeProgress = '';
    this.successMsg.multiMerge = '';
    this.errorMsg.multiMerge = '';
    const input = document.getElementById('multiMergeFilesInput') as HTMLInputElement | null;
    if (input) input.value = '';
  }

  /**
   * Sélection de dossier avec recherche récursive de fichiers CSV
   * Utilise webkitdirectory (supporté par la plupart des navigateurs)
   */
  onMultiMergeFolderSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.multiMergeProgress = `Analyse du dossier... ${input.files.length} fichier(s) trouvé(s)`;
      
      // Filtrer seulement les fichiers CSV correspondants au préfixe
      const prefix = this.multiMergePrefix || 'MOOVGA_';
      const csvFiles: File[] = [];
      
      for (let i = 0; i < input.files.length; i++) {
        const file = input.files[i];
        // Vérifier si c'est un fichier CSV et correspond au pattern
        const fileName = file.name.toLowerCase();
        if (fileName.endsWith('.csv') && fileName.startsWith(prefix.toLowerCase()) && !this.isMultiMergeExcluded(file.name)) {
          // Éviter les doublons
          if (!this.multiMergeFiles.some(f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
            if (!csvFiles.some(f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
              csvFiles.push(file);
            }
          }
        }
      }
      
      // Ajouter les fichiers trouvés
      this.multiMergeFiles.push(...csvFiles);
      this.multiMergeProgress = `${csvFiles.length} fichier(s) CSV correspondant(s) au préfixe "${prefix}" trouvé(s) sur ${input.files.length} fichier(s) total(s)`;
      this.successMsg.multiMerge = '';
      this.errorMsg.multiMerge = '';
      input.value = '';
    }
  }

  /**
   * Sélection de dossier via File System Access API (navigateurs modernes)
   * Plus performant pour les très gros dossiers
   */
  async selectFolderWithFileSystemAPI() {
    try {
      // @ts-ignore - File System Access API
      if (!('showDirectoryPicker' in window)) {
        this.showError('multiMerge', I18nService.t('TRT.msg.fileSystemAccessApiNonSupporte'));
        return;
      }

      this.multiMergeProgress = 'Sélection du dossier...';
      
      // @ts-ignore
      const directoryHandle = await (window as any).showDirectoryPicker({
        mode: 'read'
      });

      this.multiMergeProgress = 'Analyse récursive du dossier en cours...';
      
      const prefix = this.multiMergePrefix || 'MOOVGA_';
      const csvFiles: File[] = [];
      let totalFiles = 0;

      // Fonction récursive pour parcourir le dossier
      const processDirectory = async (dirHandle: any, path: string = '') => {
        for await (const [name, handle] of dirHandle.entries()) {
          const fullPath = path ? `${path}/${name}` : name;
          
          if (handle.kind === 'file') {
            totalFiles++;
            const fileName = name.toLowerCase();
            if (fileName.endsWith('.csv') && fileName.startsWith(prefix.toLowerCase()) && !this.isMultiMergeExcluded(name)) {
              try {
                const file = await handle.getFile();
                const customFile = new File([file], file.name, { 
                  type: file.type,
                  lastModified: file.lastModified 
                });
                (customFile as any).webkitRelativePath = fullPath;
                csvFiles.push(customFile);
              } catch (e) {
                console.warn(`Impossible de lire ${fullPath}:`, e);
              }
            }
          } else if (handle.kind === 'directory') {
            await processDirectory(handle, fullPath);
          }
        }
      };

      await processDirectory(directoryHandle);
      
      // Éviter les doublons
      for (const file of csvFiles) {
        if (!this.multiMergeFiles.some(f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
          this.multiMergeFiles.push(file);
        }
      }
      
      this.multiMergeProgress = `${csvFiles.length} fichier(s) CSV correspondant(s) au préfixe "${prefix}" trouvé(s) sur ${totalFiles} fichier(s) total(s)`;
      this.successMsg.multiMerge = '';
      this.errorMsg.multiMerge = '';
      
    } catch (error: any) {
      if (error.name === 'AbortError') {
        return; // Annulation utilisateur
      }
      this.showError('multiMerge', I18nService.t('TRT.msg.erreurLorsDeLaSelectionDu', { p0: error.message }));
    }
  }

  // --- FUSION MULTI-FICHIERS : traitement, fusion et export ---

  /**
   * Fichier consolidé exclu de la fusion (équivalent du filtre PowerShell
   * `Where-Object { $_.Name -ne "MOOVGA_complet.csv" }`).
   */
  private readonly multiMergeExcludedFileName = 'moovga_complet.csv';

  private readonly TRAITEMENT_EXTENSIONS_RULE_CODE = 'TRAITEMENT.EXTENSIONS_FICHIERS';
  private readonly DEFAULT_TRAITEMENT_EXTENSIONS = ['.csv', '.txt', '.tsv', '.xls', '.xlsx'];

  private traitementExtensions: string[] = [...this.DEFAULT_TRAITEMENT_EXTENSIONS];

  get acceptedFileExtensions(): string[] {
    return this.traitementExtensions && this.traitementExtensions.length > 0
      ? this.traitementExtensions
      : [...this.DEFAULT_TRAITEMENT_EXTENSIONS];
  }

  get acceptedFileAcceptAttr(): string {
    const extensions = this.acceptedFileExtensions;
    const mimeTypes = [
      'text/csv',
      'text/plain',
      'text/tab-separated-values',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel.sheet.macroEnabled.12',
      'application/vnd.ms-excel.sheet.binary.macroEnabled.12'
    ];
    // PDF : accepté en plus, son tableau est converti en CSV à la sélection
    return [...extensions, '.pdf', 'application/pdf', ...mimeTypes].join(',');
  }

  private loadTraitementExtensions(): void {
    try {
      if (!this.configurationCalculService) {
        return;
      }
      const rule = this.configurationCalculService.getActiveRule(this.TRAITEMENT_EXTENSIONS_RULE_CODE);
      if (rule && rule.valeurs) {
        const parsed = this.configurationCalculService.parseValues(rule.valeurs);
        const normalized = parsed
          .map(v => (v || '').toString().trim().toLowerCase())
          .filter(v => v.length > 0)
          .map(v => (v.startsWith('.') ? v : `.${v}`));
        if (normalized.length > 0) {
          this.traitementExtensions = Array.from(new Set(normalized));
          return;
        }
      }
      const list = this.configurationCalculService.getList(this.TRAITEMENT_EXTENSIONS_RULE_CODE, this.DEFAULT_TRAITEMENT_EXTENSIONS);
      if (list && list.length > 0) {
        const normalized = list
          .map(v => (v || '').toString().trim().toLowerCase())
          .filter(v => v.length > 0)
          .map(v => (v.startsWith('.') ? v : `.${v}`));
        if (normalized.length > 0) {
          this.traitementExtensions = Array.from(new Set(normalized));
          return;
        }
      }
      this.traitementExtensions = [...this.DEFAULT_TRAITEMENT_EXTENSIONS];
    } catch {
      this.traitementExtensions = [...this.DEFAULT_TRAITEMENT_EXTENSIONS];
    }
  }

  private isAcceptedFile(fileName: string): boolean {
    const lower = (fileName || '').toLowerCase();
    return this.acceptedFileExtensions.some(ext => lower.endsWith(ext));
  }

  private isExcelExtension(fileName: string): boolean {
    const lower = (fileName || '').toLowerCase();
    return lower.endsWith('.xls') || lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || lower.endsWith('.xlsb') || lower.endsWith('.xlt') || lower.endsWith('.xltx') || lower.endsWith('.xltm');
  }

  private isCsvTextExtension(fileName: string): boolean {
    const lower = (fileName || '').toLowerCase();
    return lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv');
  }

  /**
   * Total des lignes fusionnées.
   * Les templates Angular ne supportent pas les fonctions fléchées : l'expression
   * `multiMergeStats.reduce(...)` doit passer par une méthode du composant.
   */
  getMultiMergeTotalRows(): number {
    return this.multiMergeStats.reduce((sum, stat) => sum + (stat.rows || 0), 0);
  }

  /**
   * Extrait l'identifiant du nom de fichier en retirant le préfixe configuré.
   * Ex: MOOVGA_20260101.csv -> 20260101
   */
  private extractMultiMergeId(fileName: string): string {
    const prefix = this.multiMergePrefix || '';
    const baseName = fileName.replace(/\.[^.]+$/, '');
    if (prefix && baseName.toLowerCase().startsWith(prefix.toLowerCase())) {
      return baseName.slice(prefix.length);
    }
    return baseName;
  }

  /**
   * Séparateur effectif : la valeur `\t` du <select> est convertie en tabulation.
   */
  private getMultiMergeDelimiter(): string {
    const delimiter = this.multiMergeDelimiter || ';';
    return delimiter === '\\t' ? '\t' : delimiter;
  }

  /**
   * Vrai si le fichier doit être ignoré par la fusion.
   */
  private isMultiMergeExcluded(fileName: string): boolean {
    return fileName.toLowerCase() === this.multiMergeExcludedFileName;
  }

  /**
   * Lecture d'un fichier CSV de la fusion (streaming PapaParse, sans charger
   * tout le fichier en mémoire d'un bloc).
   */
  private readMultiMergeFile(file: File): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
    const delimiter = this.getMultiMergeDelimiter();

    return new Promise((resolve, reject) => {
      let headers: string[] | null = null;
      const rows: Record<string, string>[] = [];

      Papa.parse<string[]>(file, {
        skipEmptyLines: true,
        delimiter,
        worker: false,
        step: (results: Papa.ParseStepResult<string[]>) => {
          const cells = (results.data as string[]).map(cell => (cell === null || cell === undefined ? '' : String(cell)));

          // Ignore les lignes vides
          if (!cells.some(cell => cell.trim().length > 0)) {
            return;
          }

          // La première ligne non vide est l'en-tête
          if (!headers) {
            headers = cells.map((header, index) => header.trim() || `Col${index + 1}`);
            return;
          }

          const row: Record<string, string> = {};
          headers.forEach((header, index) => {
            row[header] = cells[index] ?? '';
          });
          rows.push(row);
        },
        complete: () => resolve({ headers: headers || [], rows }),
        error: (error: Error) => reject(error)
      });
    });
  }

  /**
   * Fusionne tous les fichiers sélectionnés en un seul jeu de données.
   * Pour chaque fichier, l'identifiant extrait du nom est ajouté à chaque ligne.
   */
  async processMultiMergeFiles() {
    if (this.multiMergeFiles.length === 0) {
      this.showError('multiMerge', this.t('TRT.MultiMergeNoFile'));
      return;
    }

    this.multiMergeIsProcessing = true;
    this.multiMergeProgress = this.t('TRT.MultiMergeStart');
    this.multiMergeStats = [];
    this.multiMergeData = [];
    this.multiMergeColumns = [];
    this.successMsg.multiMerge = '';
    this.errorMsg.multiMerge = '';

    const idColumn = (this.multiMergeIdColumnName || 'Jour').trim() || 'Jour';
    const columns: string[] = [idColumn];
    const knownColumns = new Set<string>([idColumn]);
    const merged: any[] = [];
    const stats: { file: string; id: string; rows: number }[] = [];

    this.multiMergeColumns = columns;
    this.multiMergeData = merged;

    try {
      // Tri alphabétique (équivalent au `Sort-Object Name` du script PowerShell)
      const files = [...this.multiMergeFiles].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      );

      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        const id = this.extractMultiMergeId(file.name);

        this.multiMergeProgress = `${this.t('TRT.MultiMergeProcessing')} ${file.name} (${index + 1}/${files.length})`;

        const { headers, rows } = await this.readMultiMergeFile(file);

        // Union ordonnée des colonnes de tous les fichiers
        headers.forEach(header => {
          if (!knownColumns.has(header)) {
            knownColumns.add(header);
            columns.push(header);
          }
        });

        // Ajout de la colonne d'identifiant sur chaque ligne
        rows.forEach(rawRow => {
          const row: any = { [idColumn]: id };
          Object.keys(rawRow).forEach(key => {
            row[key] = rawRow[key];
          });
          row[idColumn] = id;
          merged.push(row);
        });

        stats.push({ file: file.name, id, rows: rows.length });
        this.multiMergeStats = [...stats];
      }

      this.multiMergeProgress = this.t('TRT.MultiMergeDone', {
        files: stats.length,
        rows: merged.length
      });
      this.chargerResultatDansTraitement(merged, columns);
      this.multiMergeProgress += ' ' + this.t('TRT.msg.resultLoadedInTraitement');
      this.showSuccess('multiMerge', this.multiMergeProgress);
    } catch (error: any) {
      this.multiMergeProgress = '';
      this.showError('multiMerge', `${this.t('TRT.MultiMergeError')} ${error?.message || error}`);
    } finally {
      this.multiMergeIsProcessing = false;
    }
  }

  /**
   * Nom de fichier pour les exports de la fusion multi-fichiers.
   */
  private buildMultiMergeFileName(extension: 'xlsx' | 'csv'): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `MOOVGA_FUSION_${stamp}.${extension}`;
  }

  /**
   * Export Excel du résultat de la fusion.
   * Au-delà de 10 000 lignes on passe par l'export chunké (memory-safe) ;
   * en dessous, l'export rapide suffit.
   */
  async exportMultiMergeResult() {
    if (this.multiMergeData.length === 0) {
      this.showError('multiMerge', this.t('TRT.MultiMergeNoResult'));
      return;
    }

    this.multiMergeIsProcessing = true;
    this.multiMergeProgress = this.t('TRT.MultiMergeExporting');

    try {
      const fileName = this.buildMultiMergeFileName('xlsx');
      const rows = this.multiMergeData;
      const columns = this.multiMergeColumns;

      if (rows.length > 10000) {
        await this.exportOptimizationService.exportExcelOptimized(rows, columns, fileName, {
          chunkSize: rows.length > 100000 ? 5000 : 3000,
          useWebWorker: true,
          enableCompression: true,
          format: 'xlsx',
          onProgress: (progress: ExportProgress) => {
            this.multiMergeProgress = progress.message;
          }
        });
      } else {
        this.exportOptimizationService.exportQuick(rows, columns, fileName, 'xlsx');
      }

      this.multiMergeProgress = this.t('TRT.MultiMergeExportDone');
      this.showSuccess('multiMerge', this.t('TRT.MultiMergeExported', { file: fileName }));
    } catch (error: any) {
      this.multiMergeProgress = '';
      this.showError('multiMerge', `${this.t('TRT.MultiMergeError')} ${error?.message || error}`);
    } finally {
      this.multiMergeIsProcessing = false;
    }
  }

  /**
   * Export CSV du résultat de la fusion.
   * Chemin dédié pour les gros volumes (> 50 000 lignes) : écriture par chunks
   * sans concaténer de méga-chaîne, donc beaucoup plus rapide et moins gourmand.
   */
  async exportMultiMergeResultCSV() {
    if (this.multiMergeData.length === 0) {
      this.showError('multiMerge', this.t('TRT.MultiMergeNoResult'));
      return;
    }

    this.multiMergeIsProcessing = true;
    this.multiMergeProgress = this.t('TRT.MultiMergeExporting');

    try {
      const fileName = this.buildMultiMergeFileName('csv');
      const rows = this.multiMergeData;
      const columns = this.multiMergeColumns;

      await this.exportOptimizationService.exportCSVOptimized(rows, columns, fileName, {
        chunkSize: rows.length > 50000 ? 5000 : rows.length > 20000 ? 2000 : 1000,
        useWebWorker: false,
        enableCompression: true,
        onProgress: (progress: ExportProgress) => {
          this.multiMergeProgress = progress.message;
        }
      });

      this.multiMergeProgress = this.t('TRT.MultiMergeExportDone');
      this.showSuccess('multiMerge', this.t('TRT.MultiMergeExported', { file: fileName }));
    } catch (error: any) {
      this.multiMergeProgress = '';
      this.showError('multiMerge', `${this.t('TRT.MultiMergeError')} ${error?.message || error}`);
    } finally {
      this.multiMergeIsProcessing = false;
    }
  }
  // --- COMPARAISON BO AGENCE / PARTNER STATION (TOTAL ENERGIE) ---
  async onTotalEnergieCompareFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.totalEnergieCompareFile = input.files[0];
      this.totalEnergieCompareProgress = `Fichier sélectionné : ${this.totalEnergieCompareFile.name}`;
      this.totalEnergieCompareResult = [];
      this.totalEnergieCompareResultColumns = [];
      this.successMsg.totalEnergieCompare = '';
      this.errorMsg.totalEnergieCompare = '';
      try {
        await this.loadTotalEnergieCompareFile();
        this.showSuccess('totalEnergieCompare', I18nService.t('TRT.msg.fichierChargeLignesCliquezSurComparer', { p0: this.totalEnergieCompareData.length }));
      } catch (error) {
        const message = error instanceof Error ? error.message : this.t('RES.dlg.loadFileError');
        this.showError('totalEnergieCompare', message);
      }
    }
  }

  async loadTotalEnergieCompareFile() {
    if (!this.totalEnergieCompareFile) return;
    const file = this.totalEnergieCompareFile;
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith('.xls') || fileName.endsWith('.xlsx');
    const isCsv = fileName.endsWith('.csv');
    if (!isExcel && !isCsv) {
      throw new Error(this.t('TRT.msg.unsupportedFormatCsv'));
    }
    if (isExcel) {
      const buffer = await file.arrayBuffer();
      const workbook = lireClasseurExcel(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      this.totalEnergieCompareData = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    } else {
      const text = await file.text();
      const result = Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        delimiter: this.detectedDelimiter || ';'
      });
      this.totalEnergieCompareData = result.data as any[];
    }
    if (this.totalEnergieCompareData.length === 0) {
      throw new Error(this.t('TRT.msg.emptyFile'));
    }
    this.totalEnergieCompareData = this.totalEnergieCompareData.map((row: any) => {
      const normalized: any = {};
      Object.keys(row).forEach(k => {
        normalized[String(k).trim()] = row[k];
      });
      return normalized;
    });
    this.totalEnergieCompareColumns = Object.keys(this.totalEnergieCompareData[0] || {});
    const normalizedCols = this.totalEnergieCompareColumns.map(col => col.trim().toLowerCase());
    const hasBoAgence = normalizedCols.some(c =>
      (c.includes('bo') && c.includes('agence')) || c === 'bo: agence' || c === 'bo:agence' || c === 'bo_agence'
    );
    const hasPartnerStation = normalizedCols.some(c =>
      (c.includes('partner') && c.includes('station')) || (c.includes('partenaire') && c.includes('station')) ||
      c === 'partner: station' || c === 'partner:station' || c === 'partenaire_station'
    );
    if (!hasBoAgence) {
      throw new Error(I18nService.t('TRT.msg.colonneBoAgenceNonTrouveeColonnes', { p0: this.totalEnergieCompareColumns.join(', ') }));
    }
    if (!hasPartnerStation) {
      throw new Error(I18nService.t('TRT.msg.colonnePartnerStationNonTrouveeColonnes', { p0: this.totalEnergieCompareColumns.join(', ') }));
    }
  }

  processTotalEnergieCompare() {
    if (this.totalEnergieCompareData.length === 0) {
      this.showError('totalEnergieCompare', this.t('TRT.msg.loadFileFirst'));
      return;
    }
    this.totalEnergieCompareIsProcessing = true;
    this.successMsg.totalEnergieCompare = '';
    this.errorMsg.totalEnergieCompare = '';
    try {
      const colBoAgence = this.totalEnergieCompareColumns.find(c => {
        const n = c.trim().toLowerCase().replace(/\s+/g, ' ');
        return n === 'bo: agence' || n === 'bo:agence' || n === 'bo_agence' || (n.includes('bo') && n.includes('agence'));
      });
      const colPartnerStation = this.totalEnergieCompareColumns.find(c => {
        const n = c.trim().toLowerCase().replace(/\s+/g, ' ');
        return n === 'partner: station' || n === 'partner:station' || n === 'partenaire_station' ||
          (n.includes('partner') && n.includes('station')) || (n.includes('partenaire') && n.includes('station'));
      });
      if (!colBoAgence || !colPartnerStation) {
        throw new Error(this.t('TRT.msg.boAgencyColumnsMissing'));
      }
      const COMMENTAIRE_KEY = 'Commentaire';
      this.totalEnergieCompareResult = this.totalEnergieCompareData.map((row: any) => {
        const agence = String(row[colBoAgence] ?? '').trim();
        const station = String(row[colPartnerStation] ?? '').trim();
        const commentaire =
          agence === station
            ? 'OK'
            : `Trx à annuler sur '${agence}' et à créer sur '${station}'`;
        return { ...row, [COMMENTAIRE_KEY]: commentaire };
      });
      this.totalEnergieCompareResultColumns = [...this.totalEnergieCompareColumns];
      if (!this.totalEnergieCompareResultColumns.includes(COMMENTAIRE_KEY)) {
        this.totalEnergieCompareResultColumns.push(COMMENTAIRE_KEY);
      }
      const okCount = this.totalEnergieCompareResult.filter(r => r[COMMENTAIRE_KEY] === 'OK').length;
      const diffCount = this.totalEnergieCompareResult.length - okCount;
      
      // Calculer le récapitulatif groupé par station pour les commentaires non OK
      const summaryMap: { [station: string]: { count: number; agences: Set<string> } } = {};
      const partnerStationCol = colPartnerStation; // Garder référence pour le scope
      const boAgenceCol = colBoAgence; // Garder référence pour le scope
      
      this.totalEnergieCompareResult.forEach((row: any) => {
        if (row[COMMENTAIRE_KEY] !== 'OK') {
          const station = String(row[partnerStationCol] ?? '').trim() || '(vide)';
          const agence = String(row[boAgenceCol] ?? '').trim() || '(vide)';
          
          if (!summaryMap[station]) {
            summaryMap[station] = { count: 0, agences: new Set<string>() };
          }
          summaryMap[station].count++;
          if (agence) {
            summaryMap[station].agences.add(agence);
          }
        }
      });
      
      // Convertir en tableau et trier par nombre décroissant
      this.totalEnergieCompareSummary = Object.keys(summaryMap)
        .map(station => ({
          station,
          agenceBo: Array.from(summaryMap[station].agences).join(', ') || '(vide)',
          count: summaryMap[station].count
        }))
        .sort((a, b) => b.count - a.count);
      
      this.totalEnergieCompareProgress = `Comparaison terminée : ${okCount} OK, ${diffCount} à traiter.`;
      this.showSuccess('totalEnergieCompare', I18nService.t('TRT.msg.comparaisonTermineeLignesOkAvecEcart', { p0: this.totalEnergieCompareResult.length, p1: okCount, p2: diffCount }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.compareError');
      this.showError('totalEnergieCompare', message);
    } finally {
      this.totalEnergieCompareIsProcessing = false;
    }
  }

  async exportTotalEnergieCompareResult() {
    if (this.totalEnergieCompareResult.length === 0) {
      this.showError('totalEnergieCompare', this.t('TRT.msg.noDataToExportCompare'));
      return;
    }
    try {
      this.totalEnergieCompareIsProcessing = true;
      const worksheet = XLSX.utils.json_to_sheet(this.totalEnergieCompareResult);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Comparaison');
      const fileName = `total_energie_comparaison_bo_partner_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(workbook, fileName);
      this.showSuccess('totalEnergieCompare', I18nService.t('TRT.msg.fichierExporte', { p0: fileName }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.exportError');
      this.showError('totalEnergieCompare', message);
    } finally {
      this.totalEnergieCompareIsProcessing = false;
    }
  }

  getTotalEnergieCompareSummaryTotal(): number {
    return this.totalEnergieCompareSummary.reduce((sum, item) => sum + item.count, 0);
  }

  getSummarySeverityClass(count: number): string {
    const total = this.getTotalEnergieCompareSummaryTotal();
    if (total === 0) return 'severity-low';
    const percentage = (count / total) * 100;
    if (percentage >= 30 || count >= 50) return 'severity-high';
    if (percentage >= 10 || count >= 20) return 'severity-medium';
    return 'severity-low';
  }

  getSummarySeverityPercentage(count: number): number {
    const total = this.getTotalEnergieCompareSummaryTotal();
    if (total === 0) return 0;
    return Math.round((count / total) * 100);
  }

  async exportTotalEnergieCompareSummary() {
    if (this.totalEnergieCompareSummary.length === 0) {
      this.showError('totalEnergieCompare', this.t('TRT.msg.noSummaryToExport'));
      return;
    }
    try {
      this.totalEnergieCompareIsProcessing = true;
      
      // Préparer les données pour l'export avec le total
      const exportData = this.totalEnergieCompareSummary.map(item => ({
        'Station (PARTNER)': item.station,
        'Agence BO': item.agenceBo,
        'Nombre de commentaires non OK': item.count
      }));
      
      // Ajouter la ligne de total
      exportData.push({
        'Station (PARTNER)': 'TOTAL',
        'Agence BO': '',
        'Nombre de commentaires non OK': this.getTotalEnergieCompareSummaryTotal()
      });
      
      const worksheet = XLSX.utils.json_to_sheet(exportData);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Récapitulatif');
      
      const fileName = `total_energie_recap_stations_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(workbook, fileName);
      
      this.showSuccess('totalEnergieCompare', I18nService.t('TRT.msg.recapitulatifExporte', { p0: fileName }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.exportRecapError');
      this.showError('totalEnergieCompare', message);
    } finally {
      this.totalEnergieCompareIsProcessing = false;
    }
  }

  resetTotalEnergieCompareSelection() {
    this.totalEnergieCompareFile = null;
    this.totalEnergieCompareData = [];
    this.totalEnergieCompareColumns = [];
    this.totalEnergieCompareResult = [];
    this.totalEnergieCompareResultColumns = [];
    this.totalEnergieCompareSummary = [];
    this.totalEnergieCompareProgress = '';
    this.successMsg.totalEnergieCompare = '';
    this.errorMsg.totalEnergieCompare = '';
    const input = document.getElementById('totalEnergieCompareFileInput') as HTMLInputElement | null;
    if (input) input.value = '';
  }

  // --- MÉTHODES DE SÉPARATION DES FEUILLES EXCEL ---
  onSheetSplitFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.sheetSplitFile = input.files[0];
      this.sheetSplitResults = [];
      this.sheetSplitZipName = '';
      this.sheetSplitProgress = `${this.sheetSplitFile.name} sélectionné (${(this.sheetSplitFile.size / (1024 * 1024)).toFixed(2)} MB)`;
      this.successMsg.sheetSplit = '';
      this.errorMsg.sheetSplit = '';
      this.showSheetSplitExcelFallbackHelp = false;
    }
  }

  resetSheetSplitSelection() {
    this.sheetSplitFile = null;
    this.showSheetSplitExcelFallbackHelp = false;
    this.sheetSplitResults = [];
    this.sheetSplitZipName = '';
    this.sheetSplitProgress = '';

    const input = document.getElementById('sheetSplitInput') as HTMLInputElement | null;
    if (input) {
      input.value = '';
    }
  }

  /** Copie la macro VBA dans le presse-papiers (fallback pour les navigateurs non sécurisés). */
  async copySheetSplitVbaMacro(): Promise<void> {
    let copied = false;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(this.SHEET_SPLIT_VBA_MACRO);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      copied = this.copyTextToClipboardFallback(this.SHEET_SPLIT_VBA_MACRO);
    }

    if (!copied) {
      this.showError('sheetSplit', this.t('TRT.CodeCopieErreur'));
      return;
    }

    this.sheetSplitVbaCopied = true;
    if (this.sheetSplitVbaCopyTimeout) {
      clearTimeout(this.sheetSplitVbaCopyTimeout);
    }
    this.sheetSplitVbaCopyTimeout = setTimeout(() => {
      this.sheetSplitVbaCopied = false;
      this.sheetSplitVbaCopyTimeout = null;
      this.cd.markForCheck();
    }, 2500);
    this.cd.markForCheck();
  }

  private copyTextToClipboardFallback(text: string): boolean {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.setAttribute('readonly', '');
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);

    let copied = false;
    try {
      copied = document.execCommand('copy');
    } finally {
      document.body.removeChild(textarea);
    }
    return copied;
  }

  /** Télécharge la macro sous forme de module VBA importable dans Excel. */
  downloadSheetSplitVbaMacro(): void {
    const content = `Attribute VB_Name = "Module1"\r\n`
      + this.SHEET_SPLIT_VBA_MACRO.replace(/\r?\n/g, '\r\n');

    // Encodage proche de Windows-1252, attendu par l'éditeur VBA d'Excel.
    const bytes = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) {
      const code = content.charCodeAt(i);
      bytes[i] = code <= 0xff ? code : 0x3f;
    }

    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    saveAs(blob, 'SeparerFeuillesEnteteComplet.bas');
  }

  /** Séparation des feuilles par le serveur (zip renvoyé). Met le navigateur à l'écart des gros classeurs. */
  private async splitExcelSheetsServeur(fichier: File): Promise<void> {
    this.sheetSplitIsProcessing = true;
    this.sheetSplitProgress = 'Envoi du classeur au serveur…';
    this.sheetSplitResults = [];
    this.sheetSplitZipName = '';
    this.showSheetSplitExcelFallbackHelp = false;
    try {
      const { blob, nombreFeuilles } = await this.traitementFeuillesService.separer(
        fichier,
        this.sheetSplitHeaderColumns,
        this.sheetSplitApplyHeaderFromSecondSheet,
        this.sheetSplitColumnWidths,
        pct => {
          this.sheetSplitProgress = pct < 100
            ? `Envoi du classeur au serveur : ${pct} %`
            : 'Envoi terminé, séparation des feuilles par le serveur…';
        }
      );
      const zipName = `${this.getBaseFileName(fichier.name)}_feuilles_sep.zip`;
      this.sheetSplitZipName = zipName;
      saveAs(blob, zipName);
      this.sheetSplitProgress = this.t('TRT.msg.splitDone');
      this.showSuccess('sheetSplit', I18nService.t('TRT.msg.separationTermineeFichiersGeneres', { p0: nombreFeuilles, p1: zipName }));
    } catch (error) {
      this.showError('sheetSplit', this.messageErreurServeur(error));
    } finally {
      this.sheetSplitIsProcessing = false;
    }
  }

  async splitExcelSheets() {
    if (!this.sheetSplitFile) {
      this.showError('sheetSplit', this.t('TRT.msg.selectExcelFile'));
      return;
    }
    if (this.sheetSplitFile.size > this.SEUIL_SEPARATION_SERVEUR_OCTETS) {
      await this.splitExcelSheetsServeur(this.sheetSplitFile);
      return;
    }

    this.sheetSplitIsProcessing = true;
    this.sheetSplitProgress = this.t('TRT.msg.loadingWorkbook');
    this.sheetSplitResults = [];
    this.sheetSplitZipName = '';
    this.showSheetSplitExcelFallbackHelp = false;

    try {
      let sourceFile: File = this.sheetSplitFile;

      if (this.isLegacyXlsFile(this.sheetSplitFile)) {
        this.sheetSplitConversionMessage = this.t('TRT.msg.xlsConversionInProgress');
        this.sheetSplitConversionInProgress = true;
        sourceFile = await this.convertLegacyXls(this.sheetSplitFile);
        this.sheetSplitConversionInProgress = false;
        this.sheetSplitConversionMessage = '';
      }

      const buffer = await sourceFile.arrayBuffer();
      const workbook = await this.loadExcelWorkbook(buffer, sourceFile.name);

      if (!workbook.worksheets || workbook.worksheets.length === 0) {
        throw new Error(this.t('TRT.msg.noSheetInWorkbook'));
      }

      const header = this.sheetSplitHeaderColumns;
      const zip = new JSZip();
      const sheetResults: Array<{ sheetName: string; rows: number; fileName: string }> = [];

      for (let index = 0; index < workbook.worksheets.length; index++) {
        const worksheet = workbook.worksheets[index];
        const sheetName = worksheet?.name || `Feuille_${index + 1}`;
        this.sheetSplitProgress = `Traitement de "${sheetName}" (${index + 1}/${workbook.worksheets.length})`;

        const clonedWorkbook = new ExcelJS.Workbook();
        const clonedSheet = clonedWorkbook.addWorksheet(sheetName);

        worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
          const values = Array.isArray(row.values) ? [...row.values] : row.values;
          clonedSheet.getRow(rowNumber).values = values;
          clonedSheet.getRow(rowNumber).commit();
        });

        if (this.sheetSplitApplyHeaderFromSecondSheet && index > 0 && header.length > 0) {
          clonedSheet.spliceRows(1, 0, header);
          this.applySheetSplitHeaderStyle(clonedSheet.getRow(1));
        }

        this.applySheetSplitColumnWidths(clonedSheet);

        const safeSheetName = this.sanitizeFileName(sheetName) || `Feuille_${index + 1}`;
        const fileName = `${safeSheetName}.xlsx`;
        const sheetBuffer = await clonedWorkbook.xlsx.writeBuffer();

        zip.file(fileName, sheetBuffer);
        sheetResults.push({
          sheetName,
          rows: this.getSheetSplitRowCount(worksheet),
          fileName
        });
      }

      const zipName = `${this.getBaseFileName(sourceFile.name)}_feuilles_sep.zip`;
      this.sheetSplitZipName = zipName;
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      saveAs(zipBlob, zipName);

      this.sheetSplitResults = sheetResults;
      this.sheetSplitProgress = this.t('TRT.msg.splitDone');
      this.showSheetSplitExcelFallbackHelp = false;
      this.showSuccess('sheetSplit', I18nService.t('TRT.msg.separationTermineeFichiersGeneres', { p0: sheetResults.length, p1: zipName }));
    } catch (error) {
      const message = error instanceof Error ? error.message : this.t('RES.dlg.splitSheetsUnknownError');
      this.showError('sheetSplit', message);
    } finally {
      this.sheetSplitIsProcessing = false;
      this.sheetSplitConversionInProgress = false;
      this.sheetSplitConversionMessage = '';
      
      // Nettoyer l'intervalle si toujours actif
      if (this.sheetSplitConversionProgressInterval) {
        clearInterval(this.sheetSplitConversionProgressInterval);
        this.sheetSplitConversionProgressInterval = null;
      }
      this.sheetSplitConversionProgress = 0;
      this.sheetSplitConversionElapsedTime = 0;
    }
  }

  private applySheetSplitHeaderStyle(row: ExcelJS.Row) {
    row.font = { bold: true, color: { argb: 'FF000000' } };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFC8C8C8' }
    };
    row.alignment = { horizontal: 'center', vertical: 'middle' };
  }

  private applySheetSplitColumnWidths(worksheet: ExcelJS.Worksheet) {
    this.sheetSplitColumnWidths.forEach((width, index) => {
      const column = worksheet.getColumn(index + 1);
      column.width = width;
    });
  }

  private getSheetSplitRowCount(worksheet: ExcelJS.Worksheet): number {
    const actualRows = (worksheet as any).actualRowCount;
    if (typeof actualRows === 'number' && actualRows > 0) {
      return actualRows;
    }
    return worksheet.rowCount || 0;
  }

  private sanitizeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '_').trim();
  }

  private getBaseFileName(fileName: string): string {
    return fileName.replace(/\.[^.]+$/, '');
  }

  private isLegacyXlsFile(file: File | null): boolean {
    if (!file) {
      return false;
    }
    return file.name.toLowerCase().endsWith('.xls');
  }

  /**
   * Conversion XLS → XLSX dans le navigateur (fallback quand le serveur est inaccessible).
   * Les très gros .xls ou certains formats peuvent provoquer RangeError dans SheetJS ; dans ce cas on échoue proprement.
   */
  private async convertLegacyXlsInBrowser(file: File): Promise<File> {
    try {
      const buffer = await file.arrayBuffer();
      const workbook = await this.loadExcelWorkbook(buffer, file.name);
      const xlsxBuffer = await workbook.xlsx.writeBuffer();
      return new File([xlsxBuffer], `${this.getBaseFileName(file.name)}_converted.xlsx`, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
    } catch (e) {
      const isRangeError = e instanceof RangeError || (e && (e as Error).message?.includes('Invalid array length'));
      if (isRangeError) {
        throw new Error('BROWSER_XLS_TOO_LARGE_OR_UNSUPPORTED');
      }
      throw e;
    }
  }

  private async convertLegacyXls(file: File): Promise<File> {
    return new Promise<File>((resolve, reject) => {
      const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
      this.sheetSplitProgress = `Préparation de la conversion (${sizeMB} MB)...`;
      
      // Initialiser la progression
      this.sheetSplitConversionProgress = 0;
      this.sheetSplitConversionElapsedTime = 0;
      const startTime = Date.now();
      
      // Démarrer l'intervalle de mise à jour de la progression
      this.sheetSplitConversionProgressInterval = setInterval(() => {
        this.sheetSplitConversionElapsedTime = Math.floor((Date.now() - startTime) / 1000);
        
        // Estimation de progression optimisée basée sur la taille du fichier
        // Avec les optimisations backend (streaming), la conversion est plus rapide
        // Estimation réaliste : ~1-1.5s par MB pour les petits, ~0.7-1s pour les moyens, ~0.6-0.8s pour les gros
        const fileSizeMB = parseFloat(sizeMB);
        let estimatedDuration;
        
        if (fileSizeMB < 50) {
          // Petits fichiers : ~1.5s par MB
          estimatedDuration = Math.max(30, fileSizeMB * 1.5);
        } else if (fileSizeMB < 150) {
          // Fichiers moyens : ~1s par MB
          estimatedDuration = Math.max(60, fileSizeMB * 1.0);
        } else {
          // Gros fichiers (181 MB) : ~0.7s par MB (grâce au streaming)
          // Pour 181 MB = ~127 secondes = ~2 minutes
          estimatedDuration = Math.max(120, fileSizeMB * 0.7);
        }
        
        // Limite à 98% pour laisser de la marge, mais permet d'aller plus loin
        const rawProgress = (this.sheetSplitConversionElapsedTime / estimatedDuration) * 100;
        // Progression non-linéaire : plus lente au début, accélère vers la fin
        const adjustedProgress = rawProgress < 50 
          ? rawProgress * 0.7  // Ralentir les premiers 50%
          : 35 + (rawProgress - 50) * 1.3; // Accélérer les derniers 50%
        
        const estimatedProgress = Math.min(98, Math.max(0, adjustedProgress));
        this.sheetSplitConversionProgress = Math.floor(estimatedProgress);
        
        // Mettre à jour le message avec le temps écoulé et estimation restante
        const minutes = Math.floor(this.sheetSplitConversionElapsedTime / 60);
        const seconds = this.sheetSplitConversionElapsedTime % 60;
        const timeStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
        
        const remainingSeconds = Math.max(0, Math.ceil(estimatedDuration - this.sheetSplitConversionElapsedTime));
        const remainingMinutes = Math.floor(remainingSeconds / 60);
        const remainingSecs = remainingSeconds % 60;
        const remainingStr = remainingMinutes > 0 
          ? `${remainingMinutes}m ${remainingSecs}s` 
          : `${remainingSecs}s`;
        
        this.sheetSplitConversionMessage = I18nService.t('TRT.msg.conversionXlsXlsxEnCoursEcoule', { p0: timeStr, p1: minutes > 0 ? 's' : '', p2: remainingStr, p3: remainingMinutes > 0 ? 's' : '' });
        
        this.cd.detectChanges();
      }, 500); // Mise à jour toutes les 500ms
      
      this.excelConversionService.convertXlsToXlsx(file).subscribe({
        next: blob => {
          // Arrêter l'intervalle
          if (this.sheetSplitConversionProgressInterval) {
            clearInterval(this.sheetSplitConversionProgressInterval);
            this.sheetSplitConversionProgressInterval = null;
          }
          
          // Mettre la progression à 100%
          this.sheetSplitConversionProgress = 100;
          const convertedFile = new File([blob], `${this.getBaseFileName(file.name)}_converted.xlsx`, {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          });
          this.sheetSplitProgress = this.t('TRT.msg.conversionDoneResume');
          this.sheetSplitConversionMessage = this.t('TRT.msg.conversionDone');
          this.cd.detectChanges();
          
          // Petit délai pour afficher le 100% avant de continuer
          setTimeout(() => {
            resolve(convertedFile);
          }, 500);
        },
        error: err => {
          // Arrêter l'intervalle en cas d'erreur
          if (this.sheetSplitConversionProgressInterval) {
            clearInterval(this.sheetSplitConversionProgressInterval);
            this.sheetSplitConversionProgressInterval = null;
          }
          
          const isConnectionError = err instanceof HttpErrorResponse && (err.status === 0 || err.status === 504);
          if (isConnectionError) {
            this.sheetSplitProgress = this.t('TRT.msg.serverUnavailableLocal');
            this.sheetSplitConversionMessage = this.t('TRT.msg.browserConversion');
            this.sheetSplitConversionProgress = 50;
            this.cd.detectChanges();
            this.convertLegacyXlsInBrowser(file).then(converted => {
              this.sheetSplitConversionProgress = 100;
              this.sheetSplitProgress = this.t('TRT.msg.localConversionDoneResume');
              this.sheetSplitConversionMessage = this.t('TRT.msg.conversionDone');
              this.cd.detectChanges();
              setTimeout(() => resolve(converted), 300);
            }).catch(fallbackErr => {
              const isUnsupported = fallbackErr instanceof Error && fallbackErr.message === 'BROWSER_XLS_TOO_LARGE_OR_UNSUPPORTED';
              const msg = isUnsupported
                ? this.t('TRT.msg.xlsCannotConvertInBrowser')
                : this.t('TRT.msg.serverUnavailableNoConversion');
              this.showSheetSplitExcelFallbackHelp = isUnsupported;
              this.showError('sheetSplit', msg);
              this.sheetSplitConversionInProgress = false;
              this.sheetSplitConversionMessage = '';
              this.sheetSplitConversionProgress = 0;
              this.sheetSplitConversionElapsedTime = 0;
              reject(fallbackErr);
            });
            return;
          }
          const message = this.t('TRT.msg.xlsToXlsxConversionError');
          this.showError('sheetSplit', message);
          this.sheetSplitConversionInProgress = false;
          this.sheetSplitConversionMessage = '';
          this.sheetSplitConversionProgress = 0;
          this.sheetSplitConversionElapsedTime = 0;
          reject(err);
        }
      });
    });
  }

  private async loadExcelWorkbook(buffer: ArrayBuffer, fileName: string): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    const lowerName = fileName.toLowerCase();

    if (lowerName.endsWith('.xls')) {
      const data = new Uint8Array(buffer);
      const parsed = lireClasseurExcel(data, {
        type: 'array',
        cellDates: true,
        raw: true
      });

      parsed.SheetNames.forEach(sheetName => {
        const targetSheet = workbook.addWorksheet(sheetName);
        const sheet = parsed.Sheets[sheetName];
        const rows: any[][] = XLSX.utils.sheet_to_json(sheet, {
          header: 1,
          raw: true
        });

        rows.forEach(rowValues => {
          targetSheet.addRow(rowValues);
        });
      });

      return workbook;
    }

    await workbook.xlsx.load(buffer);
    return workbook;
  }

  convertColumnsToNumber() {
    try {
      for (const col of this.formatOptions.numberColumns) {
        this.combinedRows.mutateEach((row) => {
          if (row[col] !== undefined && row[col] !== null) {
            const num = parseFloat(row[col].toString().replace(/\s/g, '').replace(',', '.'));
            row[col] = isNaN(num) ? row[col] : num;
          }
        });
      }
      this.showSuccess('number', this.t('TRT.msg.toNumberSuccess'));
    } catch (e) {
      this.showError('number', this.t('TRT.msg.toNumberError'));
    }
  }

  convertColumnsToDate() {
    try {
      for (const col of this.formatOptions.dateColumns) {
        this.combinedRows.mutateEach((row) => {
          if (row[col]) {
            let val = row[col].toString();
            if (val.endsWith('.0')) {
              val = val.slice(0, -2);
            }
            const d = new Date(val);
            if (!isNaN(d.getTime())) {
              row[col] = this.formatDate(d, this.formatOptions.dateFormat);
            }
          }
        });
      }
      this.showSuccess('date', this.t('TRT.msg.dateFormatSuccess'));
    } catch (e) {
      this.showError('date', this.t('TRT.msg.dateFormatError'));
    }
  }

  formatDate(date: Date, format: string): string {
    // Prise en charge de yyyy-MM-dd, dd/MM/yyyy, HH:mm:ss, etc. Sans .0 final
    const yyyy = date.getFullYear();
    const MM = ('0' + (date.getMonth() + 1)).slice(-2);
    const dd = ('0' + date.getDate()).slice(-2);
    const HH = ('0' + date.getHours()).slice(-2);
    const mm = ('0' + date.getMinutes()).slice(-2);
    const ss = ('0' + date.getSeconds()).slice(-2);
    let result = format
      .replace('yyyy', yyyy.toString())
      .replace('MM', MM)
      .replace('dd', dd)
      .replace('HH', HH)
      .replace('mm', mm)
      .replace('ss', ss);
    // Supprime le .0 final si présent et non demandé
    if (result.endsWith('.0') && !format.includes('.0')) {
      result = result.slice(0, -2);
    }
    return result;
  }

  onDateFormatChange() {
    if (this.selectedDateFormat !== 'custom') {
      this.formatOptions.dateFormat = this.selectedDateFormat;
    }
  }

  /** Ferme le panneau après un choix (les multi-select Material restent ouverts par défaut). */
  closeMatSelectPanelAfterSelection(event: MatSelectChange): void {
    setTimeout(() => event.source.close(), 0);
  }

  onExportTypeColChange() {
    this.exportTypeSelected = [];
    if (!this.exportTypeCol) {
      this.exportTypeValues = [];
      return;
    }
    const valuesSet = new Set<string>();
    this.combinedRows.forEach((row) => {
      valuesSet.add(row[this.exportTypeCol] ?? '');
    });
    this.exportTypeValues = Array.from(valuesSet);
  }

  onExportTypeValueChange(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.checked) {
      if (!this.exportTypeSelected.includes(input.value)) {
        this.exportTypeSelected.push(input.value);
      }
    } else {
      this.exportTypeSelected = this.exportTypeSelected.filter(v => v !== input.value);
    }
  }

  selectAllExportTypes() {
    this.exportTypeSelected = [...this.exportTypeValues];
  }

  deselectAllExportTypes() {
    this.exportTypeSelected = [];
  }

  onExportTypeSuffixChange() {
    // Réinitialiser le suffixe personnalisé si on change d'option
    if (this.exportTypeSuffix !== 'CUSTOM') {
      this.exportTypeCustomSuffix = '';
    }
  }

  exportByType() {
    if (this.bloqueSiServeur('exportType')) return;
    try {
      if (!this.exportTypeCol || this.exportTypeSelected.length === 0) return;
      let exported = 0;
      for (const type of this.exportTypeSelected) {
        const filteredRows = this.combinedRows.filter(row => (row[this.exportTypeCol] ?? '') === type);
        if (filteredRows.length === 0) continue;
        const safeType = (type || 'vide').replace(/[^a-zA-Z0-9_-]/g, '_');
        let sufixe = '';
        if (this.exportTypeSuffix === 'CUSTOM' && this.exportTypeCustomSuffix) {
          sufixe = this.exportTypeCustomSuffix.replace(/[^a-zA-Z0-9_-]/g, '_');
        } else if (this.exportTypeSuffix && this.exportTypeSuffix !== 'CUSTOM') {
          sufixe = this.exportTypeSuffix.replace(/[^a-zA-Z0-9_-]/g, '_');
        }
        const prefixe = this.exportTypePrefix ? this.exportTypePrefix.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
        const description = this.exportTypeDescription ? this.exportTypeDescription.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
        let baseFileName = '';
        if (prefixe) baseFileName = prefixe + '_';
        baseFileName += safeType;
        if (sufixe) baseFileName += `_` + sufixe;
        if (description) baseFileName += `_` + description;

        const fileNameCsv = `${baseFileName}.csv`;
        const fileNameXls = `${baseFileName}.xls`;
        const fileNameXlsx = `${baseFileName}.xlsx`;

        if (this.exportTypeFormat === 'csv') {
          this.exportPeriodAsCSV(filteredRows, fileNameCsv);
        } else if (this.exportTypeFormat === 'xls') {
          this.exportPeriodAsXLS(filteredRows, fileNameXls);
        } else if (this.exportTypeFormat === 'xlsx') {
          this.exportPeriodAsXLSX(filteredRows, fileNameXlsx);
        } else {
          throw new Error(I18nService.t('TRT.msg.formatDExportNonSupporte', { p0: this.exportTypeFormat }));
        }
        exported++;
      }
      if (exported > 0) {
        this.showSuccess('exportType', I18nService.t('TRT.msg.exportParTypeReussiFichierS', { p0: exported }));
      } else {
        this.showError('exportType', this.t('TRT.msg.noDataForSelectedTypes'));
      }
    } catch (e) {
      this.showError('exportType', I18nService.t('TRT.msg.erreurLorsDeLExportPar'));
    }
  }

  convertColumnsToAmount() {
    try {
      for (const col of this.formatOptions.amountColumns) {
        this.combinedRows.mutateEach((row) => {
          if (row[col] !== undefined && row[col] !== null) {
            const num = parseFloat(row[col].toString().replace(/\s/g, '').replace(',', '.'));
            row[col] = isNaN(num) ? row[col] : num;
          }
        });
      }
      this.showSuccess('amount', this.t('TRT.msg.toAmountSuccess'));
    } catch (e) {
      this.showError('amount', this.t('TRT.msg.toAmountError'));
    }
  }

  onConcatMergeIntoFirstChange(): void {
    // Côte à côte : un espace par défaut (ex. « 19/11/2026 23:53 »).
    if (this.concatMergeIntoFirst && !this.concatSeparator) {
      this.concatSeparator = ' ';
    }
  }

  get canApplyConcat(): boolean {
    return this.concatMergeIntoFirst ? this.concatCols.length >= 2 : !!this.concatCols.length && !!this.concatNewCol;
  }

  /**
   * Fusion côte à côte dans la première colonne choisie : son en-tête est conservé, elle reçoit
   * les valeurs des colonnes choisies séparées par le séparateur, les autres colonnes sont retirées.
   * Ex. Date (19/11/2026) + Heure (23:53) → Date = « 19/11/2026 23:53 ».
   */
  private applyConcatMergeIntoFirst(): void {
    const [target, ...others] = this.concatCols;
    const separator = this.concatSeparator || ' ';
    const removed = new Set(others);
    this.originalRows = this.originalRows.map(row => {
      const newRow: any = {};
      for (const key of Object.keys(row)) {
        if (key === target) {
          newRow[key] = joinSideBySide(this.concatCols.map(col => row[col]), separator);
        } else if (!removed.has(key)) {
          newRow[key] = row[key];
        }
      }
      return newRow;
    });
    const keep = (list: string[]) => list.filter(c => !removed.has(c));
    this.allColumns = keep(this.allColumns);
    this.columns = keep(this.columns);
    this.reorderedColumns = keep(this.reorderedColumns);
    this.selectedCols = keep(this.selectedCols);
    if (this.filterApplied && this.selectedFilterColumn && !removed.has(this.selectedFilterColumn)
      && this.selectedFilterValues?.length) {
      this.applyFilter();
    } else {
      this.allRows = this.originalRows.clone();
      this.combinedRows = this.originalRows.clone();
      this.updateDisplayedRows();
    }
    this.showSuccess('concat', I18nService.t('TRT.msg.colonnesFusionneesDans', { p0: others.join(', '), p1: target }));
    this.concatCols = [target];
  }

  applyConcat() {
    if (this.bloqueSiServeur('concat')) return;
    if (!this.canApplyConcat) return;
    if (this.concatMergeIntoFirst) {
      try {
        this.applyConcatMergeIntoFirst();
      } catch (e) {
        this.showError('concat', this.t('TRT.msg.concatError'));
      }
      return;
    }
    try {
      // Colonnes sources retirées du résultat (seule la colonne concaténée reste), sauf option décochée.
      const removed = new Set(this.concatRemoveSources ? this.concatCols.filter(c => c !== this.concatNewCol) : []);
      // Appliquer la concaténation sur toutes les données d'origine
      this.originalRows = this.originalRows.map(row => {
        const newRow = { ...row };
        // Utiliser l'ordre des colonnes tel qu'il est dans concatCols
        newRow[this.concatNewCol] = buildConcatenatedValue(
          this.concatCols.map(col => row[col]),
          this.concatSeparator ?? ''
        );
        removed.forEach(col => delete newRow[col]);
        return newRow;
      });
      if (removed.size) {
        const keep = (list: string[]) => list.filter(c => !removed.has(c));
        this.allColumns = keep(this.allColumns);
        this.columns = keep(this.columns);
        this.reorderedColumns = keep(this.reorderedColumns);
        this.selectedCols = keep(this.selectedCols);
        if (removed.has(this.selectedFilterColumn)) {
          this.filterApplied = false;
        }
      }
      // Mettre à jour la liste des colonnes si besoin
      if (!this.allColumns.includes(this.concatNewCol)) {
        this.allColumns = [this.concatNewCol, ...this.allColumns];
      }
      if (!this.columns.includes(this.concatNewCol)) {
        this.columns = [this.concatNewCol, ...this.columns];
      }
      // Si une sélection de colonnes est active, ajouter la nouvelle colonne à la sélection
      if (this.selectionApplied && this.selectedCols.length > 0 && !this.selectedCols.includes(this.concatNewCol)) {
        this.selectedCols = [this.concatNewCol, ...this.selectedCols];
      }
      // Réappliquer le filtre si actif, sinon tout afficher
      if (this.filterApplied && this.selectedFilterColumn && this.selectedFilterValues && this.selectedFilterValues.length > 0 && this.selectedFilterValues.includes(this.selectedFilterValues[0])) {
        this.applyFilter();
      } else {
        this.allRows = this.originalRows.clone();
        this.combinedRows = this.originalRows.clone();
        this.updateDisplayedRows();
      }
      this.showSuccess('concat', I18nService.t('TRT.msg.colonneCreeeParConcatenation', { p0: this.concatNewCol })
        + (removed.size ? ' ' + I18nService.t('TRT.msg.colonnesSourcesRetirees', { p0: [...removed].join(', ') }) : ''));
      if (removed.size) {
        this.concatCols = [];
      }
    } catch (e) {
      this.showError('concat', this.t('TRT.msg.concatError'));
    }
  }

  // Méthodes pour gérer l'ordre des colonnes dans la concaténation
  toggleConcatOrderMode() {
    this.concatOrderMode = !this.concatOrderMode;
  }

  moveConcatColumnUp(index: number) {
    if (index > 0 && index < this.concatCols.length) {
      const temp = this.concatCols[index];
      this.concatCols[index] = this.concatCols[index - 1];
      this.concatCols[index - 1] = temp;
    }
  }

  moveConcatColumnDown(index: number) {
    if (index >= 0 && index < this.concatCols.length - 1) {
      const temp = this.concatCols[index];
      this.concatCols[index] = this.concatCols[index + 1];
      this.concatCols[index + 1] = temp;
    }
  }

  removeConcatColumn(index: number) {
    if (index >= 0 && index < this.concatCols.length) {
      this.concatCols.splice(index, 1);
    }
  }

  addConcatColumn(column: string) {
    if (!this.concatCols.includes(column)) {
      this.concatCols.push(column);
    }
  }

  getAvailableColumnsForConcat(): string[] {
    return this.columns.filter(col => !this.concatCols.includes(col));
  }

  // Méthodes pour le dropdown d'ordre
  onConcatColumnOrderChange(event: any, index: number) {
    const newIndex = parseInt(event.target.value);
    if (newIndex !== index && newIndex >= 0 && newIndex < this.concatCols.length) {
      // Déplacer la colonne à la nouvelle position
      const column = this.concatCols[index];
      this.concatCols.splice(index, 1);
      this.concatCols.splice(newIndex, 0, column);
    }
  }

  getConcatColumnOrderOptions(): number[] {
    return Array.from({ length: this.concatCols.length }, (_, i) => i + 1);
  }

















  private transformCharactersValue(value: string): string {
    return applyRemoveCharactersWithLeadingZero(
      value,
      this.removeCharLeadingZeroMode,
      text => this.cutCharactersValue(text)
    );
  }

  private cutCharactersValue(text: string): string {
    const count = Math.max(1, Number(this.removeCharCount) || 1);
    const specificPosition = Math.max(1, Number(this.removeCharSpecificPosition) || 1);

    if (this.removeCharMode === 'keep') {
      return keepCharactersFromString(
        text,
        this.removeCharPosition,
        count,
        specificPosition
      );
    }

    switch (this.removeCharPosition) {
      case 'start':
        if (text.length >= count) {
          return text.substring(count);
        }
        return text;
      case 'end':
        if (text.length >= count) {
          return text.substring(0, text.length - count);
        }
        return text;
      case 'specific': {
        const pos = specificPosition - 1;
        if (pos >= 0 && pos < text.length && pos + count <= text.length) {
          return text.substring(0, pos) + text.substring(pos + count);
        }
        return text;
      }
      default:
        return text;
    }
  }

  private finalizeRemovedCharactersCell(columnName: string, value: string): string {
    return finalizeRemoveCharactersCell(columnName, value, {
      removeCharMode: this.removeCharMode,
      removeCharCount: this.removeCharCount,
      leadingZeroMode: this.removeCharLeadingZeroMode
    });
  }

  onRemoveCharModeChange(): void {
    // Position spécifique supportée en mode conserver et supprimer.
  }

  applyRemoveCharactersFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeCharacters'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    // Vérifier les paramètres de suppression / conservation
    if (!this.removeCharPosition) {
      this.showError('format', this.t('TRT.msg.selectPosition'));
      return;
    }

    const charCount = Number(this.removeCharCount) || 0;
    if (charCount <= 0) {
      const message = this.removeCharMode === 'keep'
        ? this.t('TRT.msg.keepCharsCount')
        : this.t('TRT.msg.removeCharsCount');
      this.showError('format', message);
      return;
    }

    if (this.removeCharPosition === 'specific') {
      const specificPosition = Number(this.removeCharSpecificPosition) || 0;
      if (specificPosition <= 0) {
        this.showError('format', this.t('TRT.msg.validPosition'));
        return;
      }
    }



    try {
      let processedCells = 0;
      let totalCells = 0;
      
      const actionLabel = this.removeCharMode === 'keep' ? 'Conservation' : 'Suppression';
      const sideLabel = this.removeCharPosition === 'start'
        ? 'gauche'
        : this.removeCharPosition === 'end'
          ? 'droite'
          : `position ${this.removeCharSpecificPosition}`;


      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeCharacters'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            let value = preserveLeadingZeroString(row[col]);
            const originalValue = value;
            
            // Vérifier que la chaîne a une longueur suffisante
            if (value.length === 0) {
      return;
    }
            
            value = this.finalizeRemovedCharactersCell(col, this.transformCharactersValue(value));
            
            if (value !== originalValue) {
              processedCells++;
            }
            
            row[col] = value;
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeCharacters'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]);
              
              // Vérifier que la chaîne a une longueur suffisante
              if (value.length === 0) {
                return;
              }
              
              value = this.finalizeRemovedCharactersCell(col, this.transformCharactersValue(value));
              
              row[col] = value;
            }
          });
        });
      }


      const actionText = this.removeCharMode === 'keep'
        ? `Conservation de ${this.removeCharCount} caractère(s)`
        : this.t('TRT.msg.removeCharsLabel');
      this.showSuccess('format', I18nService.t('TRT.msg.appliqueeSurColonneSModifications', { p0: actionText, p1: this.formatSelections['removeCharacters'].length, p2: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeCharsError'));
    }
  }

  applyRemoveSpecialStringsFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeSpecialStrings'] || this.formatSelections['removeSpecialStrings'].length === 0) {
      this.showError('format', this.t('TRT.msg.selectColumnToProcess'));
      return;
    }

    if (!this.specialStringToRemove || this.specialStringToRemove.trim() === '') {
      this.showError('format', this.t('TRT.msg.specifyStringToRemove'));
      return;
    }

    if (!this.specialStringRemovalMode) {
      this.showError('format', this.t('TRT.msg.selectRemoveMode'));
      return;
    }

    try {
      let processedCells = 0;
      let totalCells = 0;
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeSpecialStrings'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            let value = preserveLeadingZeroString(row[col]);
            const originalValue = value;
            
            // Vérifier que la chaîne n'est pas vide
            if (value.length === 0) {
              return;
            }
            
            // Chaînes séparées par des virgules (ex. « _CM, _CI, _BF »), selon le mode
            value = removeSpecialStrings(value, this.specialStringToRemove, this.specialStringRemovalMode);
            
            if (value !== originalValue) {
              processedCells++;
            }
            
            row[col] = value;
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeSpecialStrings'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]);
              
              // Vérifier que la chaîne n'est pas vide
              if (value.length === 0) {
                return;
              }
              
              // Chaînes séparées par des virgules (ex. « _CM, _CI, _BF »), selon le mode
              value = removeSpecialStrings(value, this.specialStringToRemove, this.specialStringRemovalMode);
              
              row[col] = value;
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDeCaracteresSpeciauxAppliquee', { p0: this.formatSelections['removeSpecialStrings'].length, p1: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeSpecialCharsError') + error.message);
    }
  }

  applyRemoveNumbersFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeNumbers'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    try {
      let processedCells = 0;
      let totalCells = 0;
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeNumbers'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            let value = preserveLeadingZeroString(row[col]);
            const originalValue = value;
            
            // Vérifier que la chaîne a une longueur suffisante
            if (value.length === 0) {
              return;
            }
            
            // Supprimer tous les chiffres (0-9)
            value = value.replace(/\d/g, '');
            
            if (value !== originalValue) {
                processedCells++;
              }
              
            row[col] = value;
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeNumbers'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]);
              
              // Vérifier que la chaîne a une longueur suffisante
              if (value.length === 0) {
                return;
              }
              
              // Supprimer tous les chiffres (0-9)
              value = value.replace(/\d/g, '');
              
              row[col] = value;
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDeNombresAppliqueeSurColonne', { p0: this.formatSelections['removeNumbers'].length, p1: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeNumbersError'));
    }
  }

  applyRemoveIndicatifFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeIndicatif'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    try {
      let processedCells = 0;
      let totalCells = 0;
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeIndicatif'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            // Convertir en chaîne si ce n'est pas déjà le cas
            let value = String(row[col]).trim();
            const originalValue = value;
            
            // Vérifier que la chaîne a une longueur suffisante
            if (value.length === 0) {
      return;
    }

            let modified = false;

            switch (this.indicatifType) {
              case 'international':
                // Supprimer les indicatifs internationaux courants
                // Format: +XX ou +XXX ou +XXXX
                const internationalPattern = /^\+(\d{1,4})\s*/;
                if (internationalPattern.test(value)) {
                  value = value.replace(internationalPattern, '');
                  modified = true;
                }
                break;

              case 'national':
                // Supprimer les indicatifs nationaux français
                // Format: 0X XX XX XX XX ou 0XXXXXXXXX
                const nationalPattern = /^0\d\s*\d{2}\s*\d{2}\s*\d{2}\s*\d{2}$/;
                if (nationalPattern.test(value.replace(/\s/g, ''))) {
                  // Supprimer le premier chiffre (0) et reformater
                  const cleanNumber = value.replace(/\s/g, '').substring(1);
                  value = cleanNumber.replace(/(\d{2})(?=\d)/g, '$1 ');
                  modified = true;
                }
                break;

              case 'custom':
                // Supprimer un indicatif personnalisé
                if (this.customIndicatif && value.startsWith(this.customIndicatif)) {
                  value = value.substring(this.customIndicatif.length).trim();
                  modified = true;
                }
                break;
            }
            
            if (modified) {
              processedCells++;
            }
            
            row[col] = value;
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeIndicatif'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]).trim();
              
              // Vérifier que la chaîne a une longueur suffisante
              if (value.length === 0) {
                return;
              }

              switch (this.indicatifType) {
                case 'international':
                  // Supprimer les indicatifs internationaux courants
                  const internationalPattern = /^\+(\d{1,4})\s*/;
                  if (internationalPattern.test(value)) {
                    value = value.replace(internationalPattern, '');
                  }
                  break;

                case 'national':
                  // Supprimer les indicatifs nationaux français
                  const nationalPattern = /^0\d\s*\d{2}\s*\d{2}\s*\d{2}\s*\d{2}$/;
                  if (nationalPattern.test(value.replace(/\s/g, ''))) {
                    // Supprimer le premier chiffre (0) et reformater
                    const cleanNumber = value.replace(/\s/g, '').substring(1);
                    value = cleanNumber.replace(/(\d{2})(?=\d)/g, '$1 ');
                  }
                  break;

                case 'custom':
                  // Supprimer un indicatif personnalisé
                  if (this.customIndicatif && value.startsWith(this.customIndicatif)) {
                    value = value.substring(this.customIndicatif.length).trim();
                  }
                  break;
              }
              
              row[col] = value;
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDIndicatifAppliqueeSurColonne', { p0: this.formatSelections['removeIndicatif'].length, p1: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeIndicatifError'));
    }
  }

  applyRemoveDecimalsFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeDecimals'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    try {
      let processedCells = 0;
      let totalCells = 0;
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeDecimals'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            // Convertir en chaîne si ce n'est pas déjà le cas
            let value = String(row[col]).trim();
            const originalValue = value;
            
            // Vérifier que la chaîne a une longueur suffisante
            if (value.length === 0) {
              return;
            }

            let modified = false;

            // Détecter et supprimer les décimales selon le séparateur choisi
            if (this.decimalSeparator === ',') {
              // Format français : 3 000,00 ou 3000,00 - gère les séparateurs de milliers (espaces)
              // Pattern: nombre avec espaces possibles + virgule + décimales
              const frenchPattern = /^([\d\s]+)\s*,\s*(\d+)\s*$/;
              const match = value.match(frenchPattern);
              if (match) {
                let integerPart = match[1];
                const decimalPart = match[2];
                
                // Nettoyer la partie entière en supprimant les espaces (séparateurs de milliers)
                integerPart = integerPart.replace(/\s/g, '');
                
                // Si on garde les zéros de fin et que la partie décimale n'est pas que des zéros
                if (this.keepTrailingZeros && !/^0+$/.test(decimalPart)) {
                  // Garder le nombre tel quel
                  return;
                }
                
                // Supprimer la partie décimale et retourner la partie entière nettoyée
                value = integerPart;
                modified = true;
              } else {
              }
            } else {
              // Format anglais : 3,000.00 ou 3000.00 - gère les séparateurs de milliers (virgules)
              // Pattern: nombre avec virgules possibles + point + décimales
              const englishPattern = /^([\d,]+)\s*\.\s*(\d+)\s*$/;
              const match = value.match(englishPattern);
              if (match) {
                let integerPart = match[1];
                const decimalPart = match[2];
                
                // Nettoyer la partie entière en supprimant les virgules (séparateurs de milliers)
                integerPart = integerPart.replace(/,/g, '');
                
                // Si on garde les zéros de fin et que la partie décimale n'est pas que des zéros
                if (this.keepTrailingZeros && !/^0+$/.test(decimalPart)) {
                  // Garder le nombre tel quel
                  return;
                }
                
                // Supprimer la partie décimale et retourner la partie entière nettoyée
                value = integerPart;
                modified = true;
              } else {
              }
            }
            
            if (modified) {
              processedCells++;
            }
            
            row[col] = value;
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeDecimals'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]).trim();
              
              // Vérifier que la chaîne a une longueur suffisante
              if (value.length === 0) {
                return;
              }

              // Détecter et supprimer les décimales selon le séparateur choisi
              if (this.decimalSeparator === ',') {
                // Format français : 3 000,00 ou 3000,00 - gère les séparateurs de milliers (espaces)
                // Pattern: nombre avec espaces possibles + virgule + décimales
                const frenchPattern = /^([\d\s]+)\s*,\s*(\d+)\s*$/;
                const match = value.match(frenchPattern);
                if (match) {
                  let integerPart = match[1];
                  const decimalPart = match[2];
                  
                  // Nettoyer la partie entière en supprimant les espaces (séparateurs de milliers)
                  integerPart = integerPart.replace(/\s/g, '');
                  
                  // Si on garde les zéros de fin et que la partie décimale n'est pas que des zéros
                  if (this.keepTrailingZeros && !/^0+$/.test(decimalPart)) {
                    // Garder le nombre tel quel
                    return;
                  }
                  
                  // Supprimer la partie décimale et retourner la partie entière nettoyée
                  value = integerPart;
                }
              } else {
                // Format anglais : 3,000.00 ou 3000.00 - gère les séparateurs de milliers (virgules)
                // Pattern: nombre avec virgules possibles + point + décimales
                const englishPattern = /^([\d,]+)\s*\.\s*(\d+)\s*$/;
                const match = value.match(englishPattern);
                if (match) {
                  let integerPart = match[1];
                  const decimalPart = match[2];
                  
                  // Nettoyer la partie entière en supprimant les virgules (séparateurs de milliers)
                  integerPart = integerPart.replace(/,/g, '');
                  
                  // Si on garde les zéros de fin et que la partie décimale n'est pas que des zéros
                  if (this.keepTrailingZeros && !/^0+$/.test(decimalPart)) {
                    // Garder le nombre tel quel
                    return;
                  }
                  
                  // Supprimer la partie décimale et retourner la partie entière nettoyée
                  value = integerPart;
                }
              }
              
              row[col] = value;
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDeDecimalesAppliqueeSurColonn', { p0: this.formatSelections['removeDecimals'].length, p1: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeDecimalsError'));
    }
  }

  /**
   * Applique le formatage pour garder les N derniers digits
   */
  applyKeepLastDigitsFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['keepLastDigits'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    if (this.keepLastDigitsCount <= 0) {
      this.showError('format', this.t('TRT.msg.keepDigitsCount'));
      return;
    }

    try {
      let processedCells = 0;
      let totalCells = 0;
      
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['keepLastDigits'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            // Convertir en chaîne si ce n'est pas déjà le cas
            let value = String(row[col]).trim();
            const originalValue = value;
            
            // Vérifier que la chaîne a une longueur suffisante
            if (value.length === 0) {
              return;
            }

            // Extraire seulement les digits (nombres)
            const digitsOnly = value.replace(/\D/g, '');
            
            if (digitsOnly.length === 0) {
              // Aucun digit trouvé, garder la valeur originale
              return;
            }

            // Garder les N derniers digits
            if (digitsOnly.length >= this.keepLastDigitsCount) {
              value = digitsOnly.slice(-this.keepLastDigitsCount);
              row[col] = value;
              processedCells++;
              
              if (rowIndex < 5) { // Log pour les 5 premières lignes
              }
            } else {
              // Si moins de digits que demandé, garder tous les digits disponibles
              value = digitsOnly;
              row[col] = value;
              processedCells++;
              
              if (rowIndex < 5) { // Log pour les 5 premières lignes
              }
            }
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['keepLastDigits'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]).trim();
              
              // Vérifier que la chaîne a une longueur suffisante
              if (value.length === 0) {
                return;
              }

              // Extraire seulement les digits (nombres)
              const digitsOnly = value.replace(/\D/g, '');
              
              if (digitsOnly.length === 0) {
                // Aucun digit trouvé, garder la valeur originale
                return;
              }

              // Garder les N derniers digits
              if (digitsOnly.length >= this.keepLastDigitsCount) {
                value = digitsOnly.slice(-this.keepLastDigitsCount);
                row[col] = value;
              } else {
                // Si moins de digits que demandé, garder tous les digits disponibles
                value = digitsOnly;
                row[col] = value;
              }
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.formatageGarderDerniersDigitsAppliqueSur', { p0: this.keepLastDigitsCount, p1: this.formatSelections['keepLastDigits'].length, p2: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.digitsFormatError'));
    }
  }

  /**
   * Applique le formatage pour supprimer .0 sur les dates
   */
  applyRemoveZeroDecimalsFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeZeroDecimals'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    try {
      let totalCells = 0;
      let processedCells = 0;
      
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeZeroDecimals'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            // Convertir en chaîne si ce n'est pas déjà le cas
            let value = String(row[col]).trim();
            const originalValue = value;
            
            // Supprimer .0 à la fin de la chaîne
            if (value.endsWith('.0')) {
              value = value.slice(0, -2);
              row[col] = value;
              processedCells++;
              
              if (rowIndex < 5) { // Log pour les 5 premières lignes
              }
            }
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeZeroDecimals'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]).trim();
              
              // Supprimer .0 à la fin de la chaîne
              if (value.endsWith('.0')) {
                value = value.slice(0, -2);
                row[col] = value;
              }
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDes0SurLesDates', { p0: this.formatSelections['removeZeroDecimals'].length, p1: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeDotZeroError'));
    }
  }

  /**
   * Date compacte AAAAMMJJHHMMSS (ex. 20261124220323) → « AAAA-MM-JJ HH:MM:SS »
   * (équivalent de la formule Excel TEXTE(STXT(…);"aaaa-mm-jj hh:mm:ss")).
   */
  applyCompactDateFormatting() {
    if (this.bloqueSiServeur('format')) return;
    const colonnes = this.formatSelections['compactDate'];
    if (!colonnes.length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }
    try {
      let modifiees = 0;
      const convertir = (row: any, compter: boolean) => {
        for (const col of colonnes) {
          const avant = row[col];
          if (avant === undefined || avant === null || avant === '') continue;
          const apres = formatCompactDateTime(avant);
          if (apres !== avant) {
            row[col] = apres;
            if (compter) modifiees++;
          }
        }
      };
      this.combinedRows.mutateEach(row => convertir(row, true));
      if (!this.selectionApplied) {
        this.allRows.mutateEach(row => convertir(row, false));
      }
      this.showSuccess('format', I18nService.t('TRT.msg.dateCompacteAppliquee', { p0: colonnes.length, p1: modifiees }));
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.dateCompacteErreur'));
    }
  }

  /** Décalage (en heures) correspondant au pays / à la saisie courante. */
  get timezoneShiftHours(): number {
    if (this.timezoneCountry === 'custom') {
      const h = Number(this.timezoneCustomHours);
      return isFinite(h) ? h : 0;
    }
    return resolveTimezoneShiftHours(this.timezoneCountry, this.timezoneToReference);
  }

  /** Colonnes sélectionnées déjà décalées pendant ce traitement. */
  get timezoneAlreadyShiftedColumns(): string[] {
    return this.timezoneColumns.filter(col => this.timezoneApplied[col] !== undefined);
  }

  formatShiftHours(hours: number): string {
    return `${hours > 0 ? '+' : ''}${hours} h`;
  }

  /**
   * Décale les colonnes date + heure sélectionnées (ex. Cameroun → Sénégal : −1 h).
   * Le format de chaque valeur est conservé ; les valeurs sans heure restent inchangées.
   */
  applyTimezoneShift() {
    if (this.bloqueSiServeur('timezone')) return;
    if (!this.timezoneColumns.length) {
      this.showError('timezone', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }
    const hours = this.timezoneShiftHours;
    if (!hours) {
      this.showError('timezone', this.t('TRT.DecalageHoraireNul'));
      return;
    }

    try {
      const cols = [...this.timezoneColumns];
      let changed = 0;
      let ignored = 0;
      const shiftRow = (row: any, count: boolean) => {
        for (const col of cols) {
          const v = row[col];
          if (v === undefined || v === null || v === '') continue;
          const r = shiftDateTimeValue(v, hours);
          if (r.changed) {
            row[col] = r.value;
            if (count) changed++;
          } else if (count) {
            ignored++;
          }
        }
      };
      // combinedRows et allRows sont deux stockages distincts : les deux doivent être décalés.
      this.combinedRows.mutateEach(row => shiftRow(row, true));
      if (!this.selectionApplied) {
        this.allRows.mutateEach(row => shiftRow(row, false));
      }
      for (const col of cols) {
        this.timezoneApplied[col] = (this.timezoneApplied[col] || 0) + hours;
      }

      this.showSuccess('timezone', this.t('TRT.DecalageHoraireSucces', {
        hours: this.formatShiftHours(hours),
        columns: cols.length,
        changed,
        ignored
      }));
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('timezone', this.t('TRT.DecalageHoraireErreur'));
    }
  }

  /**
   * Applique le formatage pour supprimer les espaces
   */
  applyRemoveSpacesFormatting() {
    if (this.bloqueSiServeur('format')) return;
    if (!this.formatSelections['removeSpaces'].length) {
      this.showError('format', this.t('TRT.msg.selectAtLeastOneColumn'));
      return;
    }

    try {
      let totalCells = 0;
      let processedCells = 0;
      
      
      // Traiter les données affichées (combinedRows)
      this.combinedRows.mutateEach((row, rowIndex) => {
        this.formatSelections['removeSpaces'].forEach(col => {
          totalCells++;
          if (row[col] !== undefined && row[col] !== null) {
            let value = preserveLeadingZeroString(row[col]);
            const originalValue = value;
            
            // Appliquer la suppression d'espaces selon le type choisi
            switch (this.removeSpacesType) {
              case 'all':
                value = value.replace(/\s/g, '');
                break;
              case 'leading':
                value = value.replace(/^\s+/, '');
                break;
              case 'trailing':
                value = value.replace(/\s+$/, '');
                break;
              case 'multiple':
                value = value.replace(/\s+/g, ' ');
                break;
            }
            
            if (value !== originalValue) {
              row[col] = value;
              processedCells++;
              
              if (rowIndex < 5) { // Log pour les 5 premières lignes
              }
            }
          }
        });
      });

      // Mettre à jour aussi allRows si la sélection n'est pas appliquée
      if (!this.selectionApplied) {
        this.allRows.mutateEach((row, rowIndex) => {
          this.formatSelections['removeSpaces'].forEach(col => {
            if (row[col] !== undefined && row[col] !== null) {
              // Convertir en chaîne si ce n'est pas déjà le cas
              let value = String(row[col]);
              
              // Appliquer la suppression d'espaces selon le type choisi
              switch (this.removeSpacesType) {
                case 'all':
                  value = value.replace(/\s/g, '');
                  break;
                case 'leading':
                  value = value.replace(/^\s+/, '');
                  break;
                case 'trailing':
                  value = value.replace(/\s+$/, '');
                  break;
                case 'multiple':
                  value = value.replace(/\s+/g, ' ');
                  break;
              }
              
              row[col] = value;
            }
          });
        });
      }


      this.showSuccess('format', I18nService.t('TRT.msg.suppressionDesEspacesAppliqueeSurColonne', { p0: this.removeSpacesType, p1: this.formatSelections['removeSpaces'].length, p2: processedCells }));
      
      // Forcer la mise à jour de l'affichage
      this.updateDisplayedRowsForPage();
      this.cd.detectChanges();
    } catch (error) {
      this.showError('format', this.t('TRT.msg.removeSpacesError'));
    }
  }

  ngOnInit() {
    // Charger les extensions configurées
    this.loadTraitementExtensions();
    void this.loadModelList();
    try {
      this.configurationCalculService.loadRules().subscribe({
        next: () => {
          this.loadTraitementExtensions();
          this.cd.detectChanges();
        },
        error: () => {
          this.loadTraitementExtensions();
          this.cd.detectChanges();
        }
      });
    } catch {
      // ignore
    }
    
    // Initialiser l'affichage au démarrage
    this.currentPage = 1;
    this.showAllRows = false;
    this.displayedRows = [];
    this.combinedRows = [];
    this.columns = [];
    
    // Configurer le listener de recherche pour les filtres
    this.filterValueSearchCtrl.valueChanges.subscribe((search: string | null) => {
      const s = (search || '').toLowerCase();
      this.filteredFilterValues = this.filterValues.filter(val => 
        (val || '').toString().toLowerCase().includes(s)
      );
    });
    
    // Optimiser l'affichage initial
    this.optimizeInitialDisplay();
    
    // Forcer la détection de changement
    this.cd.detectChanges();
    
    // Restaurer l'état si présent
    const saved = localStorage.getItem(this.LOCAL_STORAGE_KEY);
    if (saved) {
      const data = JSON.parse(saved);
      // Anciennes sauvegardes : la sélection y figurait sous forme { name, size }, inutilisable.
      delete data.selectedFiles;
      Object.assign(this, data);
      this.updateDisplayedRows();
    }
    // Appliquer l'ordre des colonnes sauvegardé si disponible
    if (this.columns && this.columns.length) {
      this.applySavedColumnOrderFromStorage();
    }
  }

  ngAfterViewInit() {
    // Forcer le recalcul du layout et la détection de changement après affichage
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      this.cd.detectChanges();
    }, 100);
    
    // Sauvegarder l'état seulement pour les petits fichiers (éviter le quota localStorage)
    const save = () => {
      try {
        // Vérifier la taille des données avant de sauvegarder
        // La sélection de fichiers n'est pas sauvegardée : un File ne se restaure pas, et un objet
        // { name, size } restauré dans selectedFiles faisait échouer l'envoi (FormData.append).
        const dataToSave = {
          columns: this.columns,
          dedupCols: this.dedupCols,
          formatOptions: this.formatOptions,
          extractCol: this.extractCol,
          extractType: this.extractType,
          extractCount: this.extractCount,
          extractKey: this.extractKey,
          extractStart: this.extractStart,
          selectedCols: this.selectedCols,
          successMsg: this.successMsg,
          errorMsg: this.errorMsg,
          selectedDateFormat: this.selectedDateFormat,
          exportTypeCol: this.exportTypeCol,
          exportTypeValues: this.exportTypeValues,
          exportTypeSelected: this.exportTypeSelected,
          allColumns: this.allColumns,
          selectionApplied: this.selectionApplied,
          selectedFilterColumn: this.selectedFilterColumn,
          filterValues: this.filterValues,
          selectedFilterValues: this.selectedFilterValues,
          filterApplied: this.filterApplied,
          concatCols: this.concatCols,
          concatNewCol: this.concatNewCol,
          concatSeparator: this.concatSeparator,
          exportTypePrefix: this.exportTypePrefix,
          exportTypeSuffix: this.exportTypeSuffix,
          exportTypeCustomSuffix: this.exportTypeCustomSuffix,
          exportTypeDescription: this.exportTypeDescription,
          removeCharMode: this.removeCharMode,
          removeCharPosition: this.removeCharPosition,
          removeCharCount: this.removeCharCount,
          removeCharSpecificPosition: this.removeCharSpecificPosition,
          removeCharLeadingZeroMode: this.removeCharLeadingZeroMode,
          specialStringToRemove: this.specialStringToRemove,
          specialStringRemovalMode: this.specialStringRemovalMode,
          specificCharactersToRemove: this.specificCharactersToRemove,
          removeSpecificCharactersCaseSensitive: this.removeSpecificCharactersCaseSensitive,
          removeSpacesType: this.removeSpacesType,
          currentPage: this.currentPage,
          rowsPerPage: this.rowsPerPage,
          maxDisplayedRows: this.maxDisplayedRows,
          showAllRows: this.showAllRows
        };
        
        // Ne pas sauvegarder les données volumineuses (allRows, combinedRows, etc.)
        const dataString = JSON.stringify(dataToSave);
        
        // Vérifier si la taille est raisonnable (< 1MB)
        if (dataString.length < 1024 * 1024) {
          localStorage.setItem(this.LOCAL_STORAGE_KEY, dataString);
        } else {
          // Nettoyer l'ancienne sauvegarde si elle existe
          localStorage.removeItem(this.LOCAL_STORAGE_KEY);
        }
      } catch (error) {
        // Nettoyer en cas d'erreur
        localStorage.removeItem(this.LOCAL_STORAGE_KEY);
      }
    };
    
    // Sauvegarder seulement pour les petits fichiers
    if (this.allRows.length < 10000) { // Seulement pour les fichiers < 10k lignes
      this.sauvegardeEtatTimer = setInterval(save, 5000); // Sauvegarde moins fréquente
    }
  }

  // Méthode pour optimiser l'affichage initial
  private optimizeInitialDisplay() {
    // S'assurer que les éléments sont correctement dimensionnés
    setTimeout(() => {
      this.cd.detectChanges();
      // Forcer un second rafraîchissement pour s'assurer que tout est bien affiché
      setTimeout(() => {
        this.cd.detectChanges();
      }, 100);
    }, 50);
  }

  newTraitement() {
    // Vider les données serveur (lots, lignes, opérations, popup) puis toutes les données locales
    this.reinitialiserEtatServeur();
    this.viderDonneesEnMemoire();
    this.selectedFiles = [];
    this.combinedRows = [];
    this.columns = [];
    this.dedupCols = [];
    this.crossDedupColA = '';
    this.crossDedupColB = '';
    this.timezoneApplied = {};
    this.formatOptions = {
      trimSpaces: false,
      toLowerCase: false,
      toUpperCase: false,
      normalizeDates: false,
      normalizeNumbers: false,
      amountColumns: [],
      numberColumns: [],
      dateColumns: [],
      dateFormat: 'yyyy-MM-dd',
      removeSeparators: false,
      dotToComma: false,
      removeDashesAndCommas: false,
      absoluteValue: false,
      removeCharacters: false,
      removeSpecificCharacters: false,
      cleanAmounts: false
    };
    this.extractCol = '';
    this.extractType = '';
    this.extractCount = 1;
    this.extractKey = '';
    this.extractStart = 1;
    this.selectedCols = [];
    this.successMsg = {};
    this.errorMsg = {};
    this.selectedDateFormat = 'yyyy-MM-dd';
    this.exportTypeCol = '';
    this.exportTypeValues = [];
    this.exportTypeSelected = [];
    this.allRows = [];
    this.allColumns = [];
    this.originalRows = [];
    this.selectionApplied = false;
    this.selectedFilterColumn = '';
    this.filterValues = [];
    this.selectedFilterValues = [];
    this.filteredRows = [];
    this.filterApplied = false;
    this.concatCols = [];
    this.concatNewCol = '';
    this.concatSeparator = '';
    this.exportTypePrefix = '';
    this.exportTypeSuffix = '';
    this.exportTypeCustomSuffix = '';
    this.exportTypeDescription = '';
    this.removeCharMode = 'remove';
    this.removeCharPosition = 'start';
    this.removeCharCount = 1;
    this.removeCharSpecificPosition = 1;
    this.removeCharLeadingZeroMode = 'none';
    this.specialStringToRemove = '';
    this.specialStringRemovalMode = 'all';
    this.specificCharactersToRemove = '';
    this.removeSpecificCharactersCaseSensitive = true;
    this.removeSpacesType = 'all';
    this.currentPage = 1;
    this.rowsPerPage = 100;
    this.maxDisplayedRows = 1000;
    this.showAllRows = false;
    this.displayedRows = [];
    this.isGdjFile = false;
    this.gdjHeaderRowIndex = -1;
    localStorage.removeItem(this.LOCAL_STORAGE_KEY);
    this.updateDisplayedRows();
  }

  toggleSelectAllCols(event: Event) {
    const target = event.target as HTMLInputElement;
    if (target.checked) {
      this.selectedCols = [...this.allColumns];
    } else {
      this.selectedCols = [];
    }
  }

  // --- MÉTHODES POUR LA RÉORGANISATION DES COLONNES ---
  
  toggleColumnReorderMode() {
    this.isColumnReorderMode = !this.isColumnReorderMode;
    if (this.isColumnReorderMode) {
      this.reorderedColumns = [...this.columns];
    }
  }

  getDisplayColumns(): string[] {
    return this.isColumnReorderMode ? this.reorderedColumns : this.columns;
  }

  onColumnDragStart(event: DragEvent, column: string) {
    if (!this.isColumnReorderMode) return;
    this.draggedColumn = column;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', column);
    }
  }

  onColumnDragOver(event: DragEvent, column: string) {
    if (!this.isColumnReorderMode || !this.draggedColumn) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'move';
    this.dragOverColumn = column;
  }

  onColumnDrop(event: DragEvent, targetColumn: string) {
    if (!this.isColumnReorderMode || !this.draggedColumn) return;
    event.preventDefault();
    
    if (this.draggedColumn !== targetColumn) {
      const draggedIndex = this.reorderedColumns.indexOf(this.draggedColumn);
      const targetIndex = this.reorderedColumns.indexOf(targetColumn);
      
      // Réorganiser les colonnes
      const newColumns = [...this.reorderedColumns];
      newColumns.splice(draggedIndex, 1);
      newColumns.splice(targetIndex, 0, this.draggedColumn);
      
      this.reorderedColumns = newColumns;
    }
    
    this.draggedColumn = null;
    this.dragOverColumn = null;
  }

  onColumnDragEnd() {
    this.draggedColumn = null;
    this.dragOverColumn = null;
  }

  applyColumnReorder() {
    if (this.isColumnReorderMode) {
      this.columns = [...this.reorderedColumns];
      this.isColumnReorderMode = false;
      this.showSuccess('reorder', this.t('TRT.msg.columnOrderApplied'));
      this.saveColumnOrderToStorage();
    }
  }

  cancelColumnReorder() {
    this.isColumnReorderMode = false;
    this.reorderedColumns = [...this.columns];
    this.draggedColumn = null;
    this.dragOverColumn = null;
  }

  resetColumnOrder() {
    // Supprimer l'ordre personnalisé et rétablir l'ordre par défaut détecté
    try {
      localStorage.removeItem(this.LOCAL_STORAGE_COLUMN_ORDER_KEY);
    } catch {}
    if (this.allColumns && this.allColumns.length) {
      this.columns = [...this.allColumns];
      if (this.isColumnReorderMode) {
        this.reorderedColumns = [...this.columns];
      }
      this.updateDisplayedRows();
      this.showSuccess('reorder', this.t('TRT.msg.columnOrderReset'));
    }
  }

  private saveColumnOrderToStorage() {
    try {
      const dataString = JSON.stringify(this.columns || []);
      if (dataString.length < 200_000) {
        localStorage.setItem(this.LOCAL_STORAGE_COLUMN_ORDER_KEY, dataString);
      }
    } catch (e) {
      // best-effort
    }
  }

  private applySavedColumnOrderFromStorage() {
    try {
      const str = localStorage.getItem(this.LOCAL_STORAGE_COLUMN_ORDER_KEY);
      if (!str) return;
      const savedOrder: string[] = JSON.parse(str) || [];
      if (!Array.isArray(savedOrder) || !this.columns || this.columns.length === 0) return;
      // Conserver uniquement les colonnes présentes et dans l'ordre sauvegardé, puis ajouter les colonnes manquantes à la fin
      const set = new Set(this.columns);
      const ordered = savedOrder.filter(c => set.has(c));
      const missing = this.columns.filter(c => !ordered.includes(c));
      const newOrder = [...ordered, ...missing];
      if (newOrder.length === this.columns.length) {
        this.columns = newOrder;
        if (this.isColumnReorderMode) {
          this.reorderedColumns = [...this.columns];
        }
      }
    } catch (e) {
      // ignore storage parse errors
    }
  }

  moveColumnUp(column: string) {
    if (!this.isColumnReorderMode) return;
    
    const index = this.reorderedColumns.indexOf(column);
    if (index > 0) {
      const newColumns = [...this.reorderedColumns];
      [newColumns[index], newColumns[index - 1]] = [newColumns[index - 1], newColumns[index]];
      this.reorderedColumns = newColumns;
    }
  }

  moveColumnDown(column: string) {
    if (!this.isColumnReorderMode) return;
    
    const index = this.reorderedColumns.indexOf(column);
    if (index < this.reorderedColumns.length - 1) {
      const newColumns = [...this.reorderedColumns];
      [newColumns[index], newColumns[index + 1]] = [newColumns[index + 1], newColumns[index]];
      this.reorderedColumns = newColumns;
    }
  }

  isColumnDragging(column: string): boolean {
    return this.draggedColumn === column;
  }

  isColumnDragOver(column: string): boolean {
    return this.dragOverColumn === column && this.draggedColumn !== column;
  }

  // Méthodes pour la prévisualisation CSV
  async confirmCsvImport() {
    if (!this.csvContentToProcess || !this.csvFileToProcess) {
      this.showError('upload', this.t('TRT.msg.noCsvToProcess'));
      return;
    }

    try {
      // Activer le flag pour indiquer que l'import vient de la prévisualisation
      // Cela désactive les filtres automatiques spécifiques aux modèles (Orange Money, GDJ)
      this.isImportFromPreview = true;
      
      this.isProcessing = true;
      this.processingMessage = this.t('TRT.msg.csvProcessingConfirmed');
      
      // Réinitialiser les données existantes
      this.combinedRows = [];
      this.columns = [];
      this.allRows = [];
      this.allColumns = [];
      this.originalRows = [];
      
      // Réinitialiser les paramètres d'affichage
      this.currentPage = 1;
      this.showAllRows = false;
      this.displayedRows = [];
      
      // Même calcul que l'aperçu : le résultat est identique à ce qui a été prévisualisé
      const csvFiles = this.selectedFiles.filter(f => this.isCsvTextExtension(f.name));
      const batch = await this.buildCsvBatch(
        csvFiles.length ? csvFiles : [this.csvFileToProcess as File]
      );
      await this.pushCsvBatchRows(batch);
      // Pays / environnement choisis avant l'aperçu : colonnes ajoutées au fichier final
      this.appliquerColonnePays();
      const messageDatesCompactes = this.convertirDatesCompactesAuChargement();
      
      // Finaliser le traitement : le résultat reprend l'en-tête et les lignes de l'aperçu.
      // Les états d'affichage hérités (sélection de colonnes, réorganisation) sont réinitialisés,
      // sinon le tableau et l'export pourraient garder d'anciennes colonnes.
      this.combinedRows = this.allRows.clone();
      this.columns = [...this.allColumns];
      this.originalRows = this.allRows.clone();
      this.selectionApplied = false;
      this.selectedCols = [...this.allColumns];
      this.isColumnReorderMode = false;
      this.reorderedColumns = [...this.allColumns];
      this.currentPage = 1;
      this.applyConfiguredEquivalences();

      // Optimiser l'affichage pour les gros fichiers
      this.optimizeForLargeFiles();

      // Mettre à jour l'affichage
      this.updateDisplayedRows();
      this.updatePagination();

      // Masquer la prévisualisation
      this.showCsvPreview = false;
      this.isProcessing = false;
      
      const totalProcessed = this.allRows.length;
      
      this.showSuccess('upload', I18nService.t('TRT.msg.fichierCsvTraiteAvecSuccesLignes', { p0: totalProcessed }) + messageDatesCompactes);
      
      // Nettoyer les données temporaires
      this.csvContentToProcess = '';
      this.csvFileToProcess = null;
      this.csvPreviewData = [];
      this.csvPreviewColumns = [];
      // Réinitialiser le flag d'import depuis prévisualisation
      this.isImportFromPreview = false;
      
    } catch (error) {
      this.isProcessing = false;
      // Réinitialiser le flag d'import depuis prévisualisation en cas d'erreur
      this.isImportFromPreview = false;
      this.showError('upload', this.t('TRT.msg.csvProcessingError'));
    }
  }

  /**
   * Lit les fichiers CSV avec le même paramétrage (lignes et langue) et renvoie les en-têtes
   * et les lignes finales. L'aperçu et la confirmation utilisent cette même fonction, donc
   * le résultat est identique à ce qui a été prévisualisé.
   */
  private async buildCsvBatch(files: File[]): Promise<CsvBatchResult> {
    const parsed: { name: string; table: CsvParsedTable }[] = [];
    for (const file of files) {
      const text = await file.text();
      const table = parseCsvWithHeaderPlan(text, { stripAirtelPreamble: true }, this.csvRowRange);
      // Suite d'une cellule passée à la ligne (ex. DESCRIPTION) : rattachée à la ligne précédente.
      const reparation = rattacherLignesDebordantes({ length: table.rows.length, at: i => table.rows[i] });
      if (reparation.rows) {
        table.rows = reparation.rows as Record<string, string>[];
      }
      parsed.push({ name: file.name, table });
    }

    const infos: CsvBatchFileInfo[] = parsed.map(p => ({
      name: p.name,
      delimiter: p.table.delimiter,
      headerLine: p.table.headerLine,
      dataStartLine: p.table.dataStartLine,
      rowCount: p.table.rows.length,
      headerSource: p.table.headerSource
    }));

    if (parsed.length <= 1) {
      return { headers: parsed[0]?.table.headers ?? [], rows: parsed[0]?.table.rows ?? [], files: infos };
    }

    // Plusieurs fichiers : un seul jeu d'en-têtes, langue imposée si la case est cochée.
    const keySet = new Set<string>();
    parsed.forEach(p => p.table.headers.forEach(h => keySet.add(h)));
    const headers = this.multiLanguageHeaders
      ? chooseBatchHeaderSet([...keySet], this.batchHeaderLanguage)
      : chooseBatchHeaderSet([...keySet]);

    const rows: Record<string, string>[] = [];
    for (const p of parsed) {
      for (const row of alignRowsToHeaders(p.table.rows, headers)) {
        rows.push(row);
      }
    }
    return { headers, rows, files: infos };
  }

  /** Ajoute les lignes d'un lot aux données de traitement, par blocs pour ne pas bloquer l'écran. */
  private async pushCsvBatchRows(batch: CsvBatchResult): Promise<void> {
    this.allColumns = [...batch.headers];
    this.columns = [...batch.headers];
    const chunkSize = 5000;
    for (let i = 0; i < batch.rows.length; i += chunkSize) {
      const chunk = batch.rows.slice(i, i + chunkSize) as any[];
      this.allRows.push(...chunk);
      this.combinedRows.push(...chunk);
      const done = Math.min(batch.rows.length, i + chunk.length);
      this.processingMessage = `Traitement CSV: ${Math.round((done / batch.rows.length) * 100)}%`;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  /**
   * Affiche l'aperçu : lot calculé comme à la confirmation, détail par fichier,
   * lignes brutes numérotées du dernier fichier chargé.
   */
  private async renderCsvPreview(): Promise<void> {
    const seq = ++this.csvRenderSeq;
    const csvFiles = this.selectedFiles.filter(f => this.isCsvTextExtension(f.name));
    const batch = await this.buildCsvBatch(
      csvFiles.length ? csvFiles : (this.csvFileToProcess ? [this.csvFileToProcess] : [])
    );
    if (seq !== this.csvRenderSeq) {
      return; // un aperçu plus récent a été lancé entre-temps
    }

    const sample = this.csvContentToProcess.slice(0, 200000);
    const auto = parseCsvWithHeaderPlan(sample, { stripAirtelPreamble: true }, null);
    this.csvAutoHeaderLine = auto.headerLine;
    this.csvAutoDataLine = auto.dataStartLine;
    this.csvRawPreviewLines = sample.split(/\r?\n/).slice(0, 30).map((text, i) => ({ n: i + 1, text }));

    this.csvBatchFiles = batch.files;
    this.detectedDelimiter = batch.files.length
      ? batch.files[batch.files.length - 1].delimiter
      : this.detectedDelimiter;
    this.csvPreviewColumns = batch.headers;
    this.csvPreviewData = batch.rows.slice(0, 10);
    this.csvPreviewRowCount = batch.rows.length;
    this.autoDetectModelFromFiles();
    this.showCsvPreview = true;
  }

  /** Liste des modèles (page Modèles) proposés pour la comparaison. */
  async loadModelList(): Promise<void> {
    try {
      this.modelList = await this.autoProcessingService.getModels();
    } catch {
      this.modelList = [];
    }
    this.autoDetectModelFromFiles();
  }

  /**
   * Détection automatique : le modèle dont le filePattern correspond au nom d'un fichier chargé
   * est sélectionné. Un pattern générique « * » n'est retenu qu'en dernier recours.
   * Sans correspondance, l'utilisateur choisit le modèle dans la liste.
   */
  private autoDetectModelFromFiles(): void {
    if (this.modelChosenManually || !this.modelList.length || !this.selectedFiles.length) {
      return;
    }
    const fileMatches = (m: AutoProcessingModel) =>
      this.selectedFiles.some(f => this.autoProcessingService.matchesFilePattern(f.name, m.filePattern));
    const isGeneric = (m: AutoProcessingModel) => (m.filePattern || '').trim() === '*';
    const found =
      this.modelList.find(m => !isGeneric(m) && fileMatches(m)) ??
      this.modelList.find(m => isGeneric(m) && fileMatches(m));

    if (!found) {
      this.modelDetectionMessage = I18nService.t('TRT.msg.aucunModeleDetectePourCesFichiers');
      return;
    }
    this.modelDetectionMessage = I18nService.t('TRT.msg.modeleDetecteAutomatiquement', { p0: found.name });
    if (this.modelKey(found) !== this.selectedModelId) {
      void this.onModelSelected(this.modelKey(found));
    }
  }

  /** Choix manuel dans la liste : prime sur la détection automatique. */
  onModelSelectedManually(modelId: string): void {
    this.modelChosenManually = !!modelId;
    this.modelDetectionMessage = modelId ? I18nService.t('TRT.msg.modeleChoisiManuellement') : '';
    void this.onModelSelected(modelId);
  }

  modelKey(model: AutoProcessingModel): string {
    return model.modelId || model.id || '';
  }

  /** Colonnes actuellement affichées : résultat si traité, sinon aperçu. */
  get comparisonDisplayColumns(): string[] {
    return this.columns.length ? this.columns : this.csvPreviewColumns;
  }

  /** Colonnes du traitement qui ne sont liées à aucune colonne du modèle. */
  get unlinkedDisplayColumns(): string[] {
    const linked = new Set(Object.values(this.modelLinks).filter(Boolean));
    return this.comparisonDisplayColumns.filter(c => !linked.has(c));
  }

  async onModelSelected(modelId: string): Promise<void> {
    this.selectedModelId = modelId;
    this.modelLinks = {};
    this.modelLinkMessage = '';
    this.modelColumns = [];
    this.modelEquivalenceList = [];
    this.modelColumnEquivalents = new Map();
    if (!modelId) {
      return;
    }
    this.modelColumnsLoading = true;
    try {
      const [columns, equivalences] = await Promise.all([
        this.autoProcessingService.getTargetColumns(modelId),
        this.modelNormalizationService.getForModels([modelId])
      ]);
      this.modelColumns = columns;
      // Conditions écrites avec les valeurs renommées par le modèle (ex. CASHIN_OM) : la valeur
      // d'origine du fichier (ex. « Cash in ») est aussi reconnue.
      const model = this.modelList.find(m => this.modelKey(m) === modelId);
      this.modelEquivalenceList = expandConditionValuesWithMappings(equivalences, model?.preProcessingConfig?.valueMappings);
      this.modelColumnEquivalents = new Map(equivalences.map(eq => [
        normalizeHeaderKey(eq.columnName),
        new Set((eq.equivalents || []).map(normalizeHeaderKey))
      ]));
      this.resetModelLinks();
      if (this.combinedRows.length) {
        this.applyConfiguredEquivalences();
      }
    } catch {
      this.modelLinkMessage = I18nService.t('TRT.msg.colonnesDuModeleIndisponibles');
    } finally {
      this.modelColumnsLoading = false;
      this.cd.detectChanges();
    }
  }

  /**
   * Propose les liens : même nom normalisé, puis en-tête équivalent configuré
   * (Configuration > Normalisation modèle), puis même concept (ex. Transfer ID / Transaction ID).
   */
  resetModelLinks(): void {
    const displayCols = this.comparisonDisplayColumns;
    const used = new Set<string>();
    const links: Record<string, string> = {};
    for (const modelCol of this.modelColumns) {
      const modelKey = normalizeColumnKey(modelCol);
      const modelId = resolveCanonicalColumnId(modelCol);
      const equivalents = this.modelColumnEquivalents.get(normalizeHeaderKey(modelCol));
      const free = displayCols.filter(c => !used.has(c));
      const match =
        free.find(c => normalizeColumnKey(c) === modelKey) ??
        free.find(c => !!equivalents?.has(normalizeHeaderKey(c))) ??
        free.find(c => !!modelId && resolveCanonicalColumnId(c) === modelId);
      links[modelCol] = match ?? '';
      if (match) {
        used.add(match);
      }
    }
    this.modelLinks = links;
    this.modelLinkMessage = '';
  }

  /** Une colonne du traitement ne peut être liée qu'à une seule colonne du modèle. */
  onModelLinkChange(modelCol: string, displayCol: string): void {
    if (displayCol) {
      for (const other of Object.keys(this.modelLinks)) {
        if (other !== modelCol && this.modelLinks[other] === displayCol) {
          this.modelLinks[other] = '';
        }
      }
    }
    this.modelLinks[modelCol] = displayCol;
  }

  /**
   * Renomme les colonnes liées du traitement avec le nom de la colonne du modèle.
   * Le tableau de résultat et l'export prennent alors les noms du modèle.
   */
  applyModelLinks(): void {
    if (!this.combinedRows.length) {
      this.modelLinkMessage = I18nService.t('TRT.msg.confirmezDAbordLImportPour');
      return;
    }
    // colonne du traitement -> nom de la colonne du modèle
    const rename = new Map<string, string>();
    for (const [modelCol, displayCol] of Object.entries(this.modelLinks)) {
      if (displayCol && !rename.has(displayCol)) {
        rename.set(displayCol, modelCol);
      }
    }
    if (!rename.size) {
      this.modelLinkMessage = I18nService.t('TRT.msg.aucunLienAAppliquer');
      return;
    }
    const unlinked = new Set(this.allColumns.filter(c => !rename.has(c)));
    const clash = [...rename.values()].find(name => unlinked.has(name));
    if (clash) {
      this.modelLinkMessage = I18nService.t('TRT.msg.impossibleExisteDejaDansLeTraitement', { p0: clash });
      return;
    }
    this.renameTreatmentColumns(rename);
    this.modelLinkMessage = I18nService.t('TRT.msg.colonneSRenommeeSSelonLe', { p0: rename.size });
  }

  /**
   * Configuration > Normalisation modèle, écran Traitement : dès que le fichier est importé et le
   * modèle connu, chaque en-tête équivalent configuré est renommé avec la colonne d'origine.
   * Le tableau, les traitements suivants et l'export portent alors la colonne d'origine.
   */
  private applyConfiguredEquivalences(): void {
    if (!this.modelEquivalenceList.length || !this.combinedRows.length || !this.allColumns.length) {
      return;
    }
    const plan = planColumnNormalization(this.allColumns, this.modelEquivalenceList, this.modelColumns);
    // Un même en-tête équivalent de plusieurs colonnes : copie pour les colonnes suivantes
    // (avant fusion et renommage, tant que les en-têtes d'origine sont présents).
    this.addCopiedEquivalentColumns(plan.copies || []);
    // Plusieurs équivalents présents (ex. A et B) : B complète les cellules vides de A, puis disparaît.
    this.mergeEquivalentColumns(plan.renames, plan.copies || []);
    if (plan.renames.length) {
      this.renameTreatmentColumns(new Map(plan.renames.map(r => [r.from, r.to])));
    }
    const message = describeColumnNormalization({ ...plan, missing: [] });
    if (message) {
      this.modelLinkMessage = message;
    }
  }

  /**
   * Fusion des équivalents secondaires (`fillFrom`) dans l'équivalent retenu, avant renommage :
   * chaque cellule vide de `from` reçoit la première valeur non vide des autres équivalents,
   * qui sont ensuite retirés des lignes et des listes de colonnes.
   */
  private addCopiedEquivalentColumns(copies: readonly ColumnRename[]): void {
    if (!copies.length) {
      return;
    }
    const addCopies = (row: any) => {
      const next = { ...row };
      for (const copy of copies) {
        next[copy.to] = resolveRenameValue(row, copy);
      }
      return next;
    };
    const append = (list: string[]) => [...list, ...copies.map(c => c.to).filter(to => !list.includes(to))];
    this.allRows = this.allRows.map(addCopies);
    this.combinedRows = this.combinedRows.map(addCopies);
    this.originalRows = this.originalRows.map(addCopies);
    this.allColumns = append(this.allColumns);
    this.columns = append(this.columns);
    this.reorderedColumns = append(this.reorderedColumns);
    if (this.selectedCols.length) {
      this.selectedCols = append(this.selectedCols);
    }
  }

  private mergeEquivalentColumns(renames: readonly ColumnRename[], copies: readonly ColumnRename[] = []): void {
    const merges = renames.filter(r => r.fillFrom?.length);
    // Sources des copies déjà lues : celles qui ne sont pas renommées disparaissent aussi.
    const sources = mergedSourceHeaders(merges, copies);
    renames.forEach(r => sources.delete(r.from));
    if (!merges.length && !sources.size) {
      return;
    }
    // Renommage identité : seule la fusion est appliquée ici, le renommage suit.
    const fillMap = new Map(merges.map(r => [r.from, { from: r.from, to: r.from, fillFrom: r.fillFrom, conditions: r.conditions }]));
    const mergeRow = (row: any) => renameRowColumns(row, fillMap, sources);
    const dropSources = (list: string[]) => list.filter(c => !sources.has(c));

    this.allRows = this.allRows.map(mergeRow);
    this.combinedRows = this.combinedRows.map(mergeRow);
    this.originalRows = this.originalRows.map(mergeRow);
    this.allColumns = dropSources(this.allColumns);
    this.columns = dropSources(this.columns);
    this.reorderedColumns = dropSources(this.reorderedColumns);
    this.selectedCols = dropSources(this.selectedCols);
  }

  /** Renomme des colonnes (ancien nom → nouveau) dans les lignes et toutes les listes de colonnes. */
  private renameTreatmentColumns(rename: ReadonlyMap<string, string>): void {
    const renameKey = (key: string) => rename.get(key) ?? key;
    const renameRow = (row: any) => {
      const out: any = {};
      for (const key of Object.keys(row)) {
        out[renameKey(key)] = row[key];
      }
      return out;
    };
    const renameList = (list: string[]) => list.map(renameKey);

    this.allRows = this.allRows.map(renameRow);
    this.combinedRows = this.combinedRows.map(renameRow);
    this.originalRows = this.originalRows.map(renameRow);
    this.allColumns = renameList(this.allColumns);
    this.columns = renameList(this.columns);
    this.reorderedColumns = renameList(this.reorderedColumns);
    this.selectedCols = renameList(this.selectedCols);

    this.updateDisplayedRows();
    this.updatePagination();
    this.resetModelLinks();
  }

  /** Changement de la case « plusieurs langues » ou de la langue : l'aperçu est recalculé. */
  onBatchLanguageChanged(): void {
    void this.renderCsvPreview();
  }

  /** Active ou désactive le paramétrage manuel ; l'activation pré-remplit avec la détection. */
  toggleCsvRowRange(enabled: boolean): void {
    this.csvRowRangeEnabled = enabled;
    this.csvRowRangeError = '';
    if (enabled) {
      this.csvHeaderLineInput = this.csvAutoHeaderLine;
      this.csvDataLineInput = this.csvAutoDataLine;
    } else {
      this.resetCsvRowRange();
    }
  }

  onCsvRowRangeInput(field: 'header' | 'data', raw: string): void {
    const n = parseInt(raw, 10);
    const value = Number.isFinite(n) && n >= 1 ? n : null;
    if (field === 'header') {
      this.csvHeaderLineInput = value;
    } else {
      this.csvDataLineInput = value;
    }
  }

  /** Applique la ligne d'en-tête et la première ligne de données choisies, puis rafraîchit l'aperçu. */
  applyCsvRowRange(): void {
    const header = this.csvHeaderLineInput;
    const data = this.csvDataLineInput;
    if (header === null || data === null) {
      this.csvRowRangeError = I18nService.t('TRT.msg.indiquezLaLigneDEnTete');
      return;
    }
    if (data <= header) {
      this.csvRowRangeError = I18nService.t('TRT.msg.laPremiereLigneDeDonneesDoit');
      return;
    }
    this.csvRowRangeError = '';
    this.csvRowRange = { headerLine: header, dataStartLine: data };
    this.renderCsvPreview();
  }

  /** Revient à la détection automatique de l'en-tête et des données. */
  resetCsvRowRange(): void {
    this.csvRowRange = null;
    this.csvHeaderLineInput = null;
    this.csvDataLineInput = null;
    this.csvRowRangeError = '';
    if (this.csvContentToProcess && this.showCsvPreview) {
      this.renderCsvPreview();
    }
  }

  cancelCsvPreview() {
    // Annuler la prévisualisation et réinitialiser
    this.csvRowRange = null;
    this.csvRowRangeEnabled = false;
    this.csvHeaderLineInput = null;
    this.csvDataLineInput = null;
    this.csvRowRangeError = '';
    this.csvRawPreviewLines = [];
    this.csvBatchFiles = [];
    this.csvPreviewRowCount = 0;
    this.modelChosenManually = false;
    this.modelDetectionMessage = '';
    this.showCsvPreview = false;
    this.csvPreviewData = [];
    this.csvPreviewColumns = [];
    this.csvContentToProcess = '';
    this.csvFileToProcess = null;
    this.selectedFiles = [];
    this.detectedDelimiter = ';';
    this.isGdjFile = false;
    this.gdjHeaderRowIndex = -1;
    // Réinitialiser le flag d'import depuis prévisualisation
    this.isImportFromPreview = false;
  }

  escapeRegExp(string: string): string {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Méthode pour détecter les fichiers GDJ (LA GABONAISE DES JEUX) et trouver la ligne d'en-tête
  private detectGdjFile(csvContent: string, delimiter: string): { isGdj: boolean; headerRowIndex: number; headerRow: string[] } {
    const lines = csvContent.split(/\r?\n/).filter((line: string) => line.trim().length > 0);
    let seenPreamble = false;
    let headerRowIndex = -1;
    let headerRow: string[] = [];

    const scanLimit = Math.min(20, lines.length);
    for (let i = 0; i < scanLimit; i++) {
      const columns = lines[i].split(delimiter).map((col: string) => col.trim());

      if (!seenPreamble && looksLikeGdjReportPreamble(columns)) {
        seenPreamble = true;
        continue;
      }

      if (seenPreamble && looksLikeGdjTransactionalHeader(columns)) {
        headerRowIndex = i;
        headerRow = columns;
        break;
      }
    }

    // Fallback : chercher l'en-tête GDJ directement même sans préambule détecté
    if (headerRowIndex === -1) {
      const idx = findGdjHeaderLineIndexInCsvLines(lines, delimiter, 20);
      if (idx !== null) {
        headerRowIndex = idx;
        headerRow = lines[idx].split(delimiter).map((col: string) => col.trim());
      }
    }

    return { isGdj: headerRowIndex !== -1, headerRowIndex, headerRow };
  }

  /**
   * Effectue l'analyse automatique des types de champs
   */
  private performFieldTypeAnalysis(): void {
    try {
      
      if (this.allRows.length === 0) {
        return;
      }

      // Sécurité: désactiver l'analyse automatique pour les fichiers extrêmement volumineux
      const MAX_ANALYSIS_ROWS = 100000;
      if (this.allRows.length > MAX_ANALYSIS_ROWS) {
        return;
      }

      // Analyser toutes les colonnes
      this.fieldTypeAnalysis = this.fieldTypeDetectionService.analyzeDataset(this.allRows.toArray());
      
      // Générer les recommandations de formatage
      this.formattingRecommendations = this.fieldTypeDetectionService.generateFormattingRecommendations(this.fieldTypeAnalysis);
      
      
      // Appliquer automatiquement les formatages si activé
      if (this.autoFormattingEnabled && this.formattingRecommendations.length > 0) {
        this.applyAutomaticFormatting();
      }
      
      // Afficher l'analyse si des types intéressants sont détectés
      const interestingTypes = this.fieldTypeAnalysis.filter(a => 
        a.typeInfo.type === 'date' || 
        a.typeInfo.type === 'amount' || 
        a.typeInfo.type === 'number'
      );
      
      if (interestingTypes.length > 0) {
        this.showFieldTypeAnalysis = true;
      }
      
    } catch (error) {
    }
  }

  /**
   * Applique automatiquement les formatages recommandés
   */
  private applyAutomaticFormatting(): void {
    try {
      
      for (const recommendation of this.formattingRecommendations) {
        if (recommendation.confidence > 0.7) {
          
          switch (recommendation.type) {
            case 'date':
              this.formatOptions.normalizeDates = true;
              break;
            case 'amount':
              this.formatOptions.cleanAmounts = true;
              this.formatOptions.normalizeNumbers = true;
              break;
            case 'number':
              this.formatOptions.normalizeNumbers = true;
              break;
            case 'text':
              this.formatOptions.trimSpaces = true;
              break;
          }
        }
      }
      
      // Appliquer le formatage si des options ont été activées
      if (this.hasFormattingOption()) {
        this.applyFormatting();
      }
      
    } catch (error) {
    }
  }

  /**
   * Affiche l'analyse des types de champs
   */
  toggleFieldTypeAnalysis(): void {
    this.showFieldTypeAnalysis = !this.showFieldTypeAnalysis;
  }

  /**
   * Applique un formatage spécifique basé sur l'analyse
   */
  applySpecificFormatting(column: string, type: string): void {
    try {
      
      switch (type) {
        case 'date':
          this.formatOptions.normalizeDates = true;
          this.selectedDateFormat = 'yyyy-MM-dd';
          break;
        case 'amount':
          this.formatOptions.cleanAmounts = true;
          this.formatOptions.normalizeNumbers = true;
          break;
        case 'number':
          this.formatOptions.normalizeNumbers = true;
          break;
        case 'text':
          this.formatOptions.trimSpaces = true;
          break;
      }
      
      this.applyFormatting();
      this.showSuccess('format', I18nService.t('TRT.msg.formatageAppliquePour', { p0: column, p1: type }));
      
    } catch (error) {
      this.showError('format', I18nService.t('TRT.msg.erreurLorsDeLApplicationDu'));
    }
  }

  /**
   * Obtient les statistiques d'une colonne
   */
  getColumnStats(columnName: string): any {
    const analysis = this.fieldTypeAnalysis.find(a => a.columnName === columnName);
    if (!analysis) return null;
    
    return {
      type: analysis.typeInfo.type,
      confidence: analysis.typeInfo.confidence,
      nullCount: analysis.nullCount,
      uniqueCount: analysis.uniqueCount,
      totalCount: analysis.totalCount,
      minValue: analysis.minValue,
      maxValue: analysis.maxValue,
      averageValue: analysis.averageValue,
      sampleValues: analysis.sampleValues
    };
  }

  // ===== MÉTHODES POUR L'EXPORT PAR DATE =====

  // Pagination pour l'aperçu des périodes détectées
  detectedPeriodsPage: number = 1;
  detectedPeriodsPageSize: number = 10;
  detectedPeriodsTotalPages: number = 0;

  /**
   * Gère le changement de colonne de date pour l'export
   */
  onExportDateColChange(): void {
    this.detectedPeriods = [];
    this.detectedPeriodsPage = 1;
    this.detectedPeriodsTotalPages = 0;
    if (this.exportDateCol && this.exportDatePeriod) {
      this.detectPeriods();
    }
  }

  /**
   * Gère le changement de période d'export
   */
  onExportPeriodChange(): void {
    this.detectedPeriods = [];
    this.detectedPeriodsPage = 1;
    this.detectedPeriodsTotalPages = 0;
    if (this.exportDateCol && this.exportDatePeriod) {
      this.detectPeriods();
    }
  }

  /**
   * Gère le changement de durée pour la plage horaire
   */
  onExportTimeRangeMinutesChange(): void {
    if (!this.exportTimeRangeMinutes || this.exportTimeRangeMinutes < 1) {
      this.exportTimeRangeMinutes = 60;
    }
    this.onExportPeriodChange();
  }

  /**
   * Force la re-détection des périodes (pour debug)
   */
  forceRedetectPeriods(): void {
    this.detectedPeriods = [];
    this.detectedPeriodsPage = 1;
    this.detectedPeriodsTotalPages = 0;
    if (this.exportDateCol && this.exportDatePeriod) {
      this.detectPeriods();
    } else {
    }
  }

  /**
   * Détecte les périodes disponibles dans la colonne de date sélectionnée
   */
  private detectPeriods(): void {
    if (!this.exportDateCol || !this.exportDatePeriod) return;


    const periodMap = new Map<string, number>();
    let processedRows = 0;
    let validDates = 0;
    let invalidDates = 0;
    let uniqueDates = new Set<string>();

    this.combinedRows.forEach((row, index) => {
      const dateValue = row[this.exportDateCol];
      if (dateValue) {
        const periodKey = this.getPeriodKey(dateValue, this.exportDatePeriod);
        if (periodKey) {
          periodMap.set(periodKey, (periodMap.get(periodKey) || 0) + 1);
          validDates++;
          uniqueDates.add(periodKey);
          
          // Log des premières dates pour debug
          if (index < 10 || Math.random() < 0.001) {
          }
        } else {
          invalidDates++;
          // Log des dates invalides pour debug
          if (invalidDates <= 10) {
          }
        }
      } else {
        invalidDates++;
        if (invalidDates <= 5) {
        }
      }
      processedRows++;
    });


    // Nouvelle détection : toutes les périodes sont de nouveau cochées.
    this.unselectedPeriodKeys.clear();
    this.detectedPeriods = Array.from(periodMap.entries())
      .map(([key, count]) => ({
        key,
        label: this.formatPeriodLabel(key, this.exportDatePeriod),
        count
      }))
      .sort((a, b) => a.key.localeCompare(b.key));


    // Calculer le nombre total de pages pour la pagination
    this.detectedPeriodsTotalPages = Math.ceil(this.detectedPeriods.length / this.detectedPeriodsPageSize);
  }

  /** Périodes décochées : exclues de l'export (toutes cochées par défaut). */
  unselectedPeriodKeys = new Set<string>();

  isPeriodSelected(key: string): boolean {
    return !this.unselectedPeriodKeys.has(key);
  }

  togglePeriodSelection(key: string, selected: boolean): void {
    if (selected) {
      this.unselectedPeriodKeys.delete(key);
    } else {
      this.unselectedPeriodKeys.add(key);
    }
  }

  selectAllPeriods(selected: boolean): void {
    this.unselectedPeriodKeys.clear();
    if (!selected) {
      this.detectedPeriods.forEach(p => this.unselectedPeriodKeys.add(p.key));
    }
  }

  get selectedPeriodsCount(): number {
    return this.detectedPeriods.filter(p => this.isPeriodSelected(p.key)).length;
  }

  get selectedPagedPeriodsCount(): number {
    return this.getPagedDetectedPeriods().filter(p => this.isPeriodSelected(p.key)).length;
  }

  /**
   * Obtient les périodes détectées pour la page courante
   */
  getPagedDetectedPeriods(): any[] {
    const startIndex = (this.detectedPeriodsPage - 1) * this.detectedPeriodsPageSize;
    const endIndex = startIndex + this.detectedPeriodsPageSize;
    return this.detectedPeriods.slice(startIndex, endIndex);
  }

  /**
   * Va à la page précédente des périodes détectées
   */
  previousDetectedPeriodsPage(): void {
    if (this.detectedPeriodsPage > 1) {
      this.detectedPeriodsPage--;
    }
  }

  /**
   * Va à la page suivante des périodes détectées
   */
  nextDetectedPeriodsPage(): void {
    if (this.detectedPeriodsPage < this.detectedPeriodsTotalPages) {
      this.detectedPeriodsPage++;
    }
  }

  /**
   * Va à une page spécifique des périodes détectées
   */
  goToDetectedPeriodsPage(page: number): void {
    if (page >= 1 && page <= this.detectedPeriodsTotalPages) {
      this.detectedPeriodsPage = page;
    }
  }

  /**
   * Gère le changement de taille de page pour les périodes détectées
   */
  onPeriodsPageSizeChange(): void {
    this.detectedPeriodsPage = 1; // Retourner à la première page
    this.detectedPeriodsTotalPages = Math.ceil(this.detectedPeriods.length / this.detectedPeriodsPageSize);
  }

  /**
   * Exporte toutes les périodes (toutes les pages)
   */
  exportAllPages(): void {
    if (this.bloqueSiServeur('exportDate')) return;

    if (!this.exportDateCol || !this.exportDatePeriod || !this.exportDateFormat) {
      this.showError('exportDate', this.t('TRT.msg.selectDateColPeriodFormat'));
      return;
    }

    if (!this.combinedRows || this.combinedRows.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noDataForExport'));
      return;
    }

    if (!this.columns || this.columns.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noColumnDefined'));
      return;
    }

    // Vérifier que la colonne de date existe
    if (!this.columns.includes(this.exportDateCol)) {
      this.showError('exportDate', I18nService.t('TRT.msg.laColonneNExistePasDans', { p0: this.exportDateCol }));
      return;
    }

    // Vérifier qu'il y a des périodes détectées
    if (!this.detectedPeriods || this.detectedPeriods.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noPeriodDetected'));
      return;
    }
    if (this.selectedPeriodsCount === 0) {
      this.showError('exportDate', this.t('TRT.msg.noPeriodSelected'));
      return;
    }

    try {
      // Grouper les données pour toutes les périodes
      const periodGroups = this.groupDataByPeriod();

      let exportedCount = 0;
      const errors: string[] = [];

      
      for (const [periodKey, rows] of periodGroups.entries()) {
        if (!this.isPeriodSelected(periodKey)) {
          continue; // Date décochée : non exportée.
        }
        try {
          const periodLabel = this.formatPeriodLabel(periodKey, this.exportDatePeriod);
          const fileName = this.generateExportFileName(periodKey, periodLabel);
          
          
          if (this.exportDateFormat === 'csv') {
            this.exportPeriodAsCSV(rows, fileName);
          } else if (this.exportDateFormat === 'xls') {
            this.exportPeriodAsXLS(rows, fileName);
          } else if (this.exportDateFormat === 'xlsx') {
            this.exportPeriodAsXLSX(rows, fileName);
          } else {
            throw new Error(I18nService.t('TRT.msg.formatDExportNonSupporte', { p0: this.exportDateFormat }));
          }
          
          exportedCount++;
        } catch (periodError) {
          errors.push(`Période ${periodKey}: ${periodError.message}`);
        }
      }
      

      if (exportedCount > 0) {
        const message = errors.length > 0 
          ? I18nService.t('TRT.msg.fichierSExporteSAvecSucces', { p0: exportedCount, p1: errors.length })
          : I18nService.t('TRT.msg.fichierSExporteSAvecSucces2', { p0: exportedCount });
        this.showSuccess('exportDate', message);
        
        if (errors.length > 0) {
        }
      } else {
        this.showError('exportDate', this.t('TRT.msg.noFileExported'));
      }
    } catch (error) {
      this.showError('exportDate', I18nService.t('TRT.msg.erreurLorsDeLExportDe', { p0: error.message }));
    }
  }

  /**
   * Génère une clé de période basée sur la date et le type de période
   */
  private getPeriodKey(dateValue: any, period: string): string | null {
    try {
      const date = this.parseDate(dateValue);
      if (!date) {
        return null;
      }

      let periodKey: string | null = null;
      
      switch (period) {
        case 'day':
          periodKey = date.toISOString().split('T')[0]; // YYYY-MM-DD
          break;
        case 'week':
          const year = date.getFullYear();
          const week = this.getWeekNumber(date);
          periodKey = `${year}-W${week.toString().padStart(2, '0')}`;
          break;
        case 'month':
          periodKey = `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}`;
          break;
        case 'hour': {
          const yyyy = date.getFullYear();
          const mm = (date.getMonth() + 1).toString().padStart(2, '0');
          const dd = date.getDate().toString().padStart(2, '0');
          const HH = date.getHours().toString().padStart(2, '0');
          periodKey = `${yyyy}-${mm}-${dd}T${HH}:00`;
          break;
        }
        case 'timerange': {
          const rangeMinutes = Math.max(1, Number(this.exportTimeRangeMinutes || 60));
          const bucketMs = rangeMinutes * 60 * 1000;
          const bucketStart = Math.floor(date.getTime() / bucketMs) * bucketMs;
          const d = new Date(bucketStart);
          const yyyy = d.getFullYear();
          const mm = (d.getMonth() + 1).toString().padStart(2, '0');
          const dd = d.getDate().toString().padStart(2, '0');
          const HH = d.getHours().toString().padStart(2, '0');
          const MM = d.getMinutes().toString().padStart(2, '0');
          // Inclure la durée pour désambiguïser les clés
          periodKey = `${yyyy}-${mm}-${dd}T${HH}:${MM}-R${rangeMinutes}`;
          break;
        }
        default:
          return null;
      }
      
      // Log seulement pour les premières dates pour éviter de surcharger la console
      if (Math.random() < 0.01) { // 1% des cas seulement
      }
      return periodKey;
    } catch (error) {
      return null;
    }
  }

  /**
   * Formate le label d'une période pour l'affichage
   */
  private formatPeriodLabel(key: string, period: string): string {
    switch (period) {
      case 'day':
        return new Date(key).toLocaleDateString('fr-FR');
      case 'week':
        const [year, week] = key.split('-W');
        return `Semaine ${week} de ${year}`;
      case 'month':
        const [yearMonth, month] = key.split('-');
        const monthNames = [
          'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
          'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'
        ];
        return `${monthNames[parseInt(month) - 1]} ${yearMonth}`;
      case 'hour': {
        // key: YYYY-MM-DDTHH:00
        const [datePart, timePart] = key.split('T');
        const [hour] = (timePart || '00:00').split(':');
        const d = new Date(datePart + 'T' + hour.padStart(2, '0') + ':00:00');
        const ddmmyyyy = d.toLocaleDateString('fr-FR');
        return `${ddmmyyyy} ${hour.padStart(2, '0')}:00`;
      }
      case 'timerange': {
        // key: YYYY-MM-DDTHH:MM-R{minutes}
        const [left, rPart] = key.split('-R');
        const minutes = parseInt(rPart || '60', 10);
        const start = new Date(left.replace(' ', 'T'));
        const end = new Date(start.getTime() + Math.max(1, minutes) * 60 * 1000);
        const pad = (n: number) => n.toString().padStart(2, '0');
        const startLabel = `${start.toLocaleDateString('fr-FR')} ${pad(start.getHours())}:${pad(start.getMinutes())}`;
        const endLabel = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
        return `${startLabel} - ${endLabel} (${Math.max(1, minutes)} min)`;
      }
      default:
        return key;
    }
  }

  /**
   * Calcule le numéro de semaine d'une date
   */
  private getWeekNumber(date: Date): number {
    const firstDayOfYear = new Date(date.getFullYear(), 0, 1);
    const pastDaysOfYear = (date.getTime() - firstDayOfYear.getTime()) / 86400000;
    return Math.ceil((pastDaysOfYear + firstDayOfYear.getDay() + 1) / 7);
  }

  /**
   * Parse une date depuis différentes formats
   */
  private parseDate(dateValue: any): Date | null {
    if (!dateValue) {
      return null;
    }

    // Si c'est déjà un objet Date
    if (dateValue instanceof Date) {
      return dateValue;
    }

    // Si c'est une string, essayer de la parser
    if (typeof dateValue === 'string') {
      const trimmedValue = dateValue.trim();
      // Log seulement pour les premières dates pour éviter de surcharger la console
      if (Math.random() < 0.01) { // 1% des cas seulement
      }
      
      // Essayer différents formats de date
      const formats = [
        { pattern: /^\d{4}-\d{2}-\d{2}$/, name: 'YYYY-MM-DD', parser: (str: string) => new Date(str) },
        { pattern: /^\d{2}\/\d{2}\/\d{4}$/, name: 'DD/MM/YYYY', parser: (str: string) => {
          const [day, month, year] = str.split('/');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{2}-\d{2}-\d{4}$/, name: 'DD-MM-YYYY', parser: (str: string) => {
          const [day, month, year] = str.split('-');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{4}\/\d{2}\/\d{2}$/, name: 'YYYY/MM/DD', parser: (str: string) => {
          const [year, month, day] = str.split('/');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, name: 'ISO DateTime', parser: (str: string) => new Date(str) },
        { pattern: /^\d{1,2}\/\d{1,2}\/\d{4}$/, name: 'D/M/YYYY ou DD/MM/YYYY', parser: (str: string) => {
          const [day, month, year] = str.split('/');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{1,2}-\d{1,2}-\d{4}$/, name: 'D-M-YYYY ou DD-MM-YYYY', parser: (str: string) => {
          const [day, month, year] = str.split('-');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{4}-\d{1,2}-\d{1,2}$/, name: 'YYYY-M-D ou YYYY-MM-DD', parser: (str: string) => {
          const [year, month, day] = str.split('-');
          return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{1,2}\/\d{1,2}\/\d{2}$/, name: 'D/M/YY ou DD/MM/YY', parser: (str: string) => {
          const [day, month, year] = str.split('/');
          const fullYear = parseInt(year) < 50 ? 2000 + parseInt(year) : 1900 + parseInt(year);
          return new Date(fullYear, parseInt(month) - 1, parseInt(day));
        }},
        { pattern: /^\d{1,2}-\d{1,2}-\d{2}$/, name: 'D-M-YY ou DD-MM-YY', parser: (str: string) => {
          const [day, month, year] = str.split('-');
          const fullYear = parseInt(year) < 50 ? 2000 + parseInt(year) : 1900 + parseInt(year);
          return new Date(fullYear, parseInt(month) - 1, parseInt(day));
        }},
      ];

      for (const format of formats) {
        if (format.pattern.test(trimmedValue)) {
          try {
            const parsed = format.parser(trimmedValue);
            if (!isNaN(parsed.getTime())) {
              if (Math.random() < 0.01) { // 1% des cas seulement
              }
              return parsed;
            }
          } catch (error) {
            // Continue avec le format suivant
            continue;
          }
        }
      }

      // Essayer de parser directement
      try {
        const parsed = new Date(trimmedValue);
        if (!isNaN(parsed.getTime())) {
          if (Math.random() < 0.01) { // 1% des cas seulement
          }
          return parsed;
        }
      } catch (error) {
        // Ignore l'erreur et continue
      }
      
    } else {
    }

    return null;
  }

  /**
   * Exporte les données par période de date (page courante seulement)
   */
  exportByDate(): void {
    if (this.bloqueSiServeur('exportDate')) return;

    if (!this.exportDateCol || !this.exportDatePeriod || !this.exportDateFormat) {
      this.showError('exportDate', this.t('TRT.msg.selectDateColPeriodFormat'));
      return;
    }

    if (!this.combinedRows || this.combinedRows.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noDataForExport'));
      return;
    }

    if (!this.columns || this.columns.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noColumnDefined'));
      return;
    }

    // Vérifier que la colonne de date existe
    if (!this.columns.includes(this.exportDateCol)) {
      this.showError('exportDate', I18nService.t('TRT.msg.laColonneNExistePasDans', { p0: this.exportDateCol }));
      return;
    }

    // Vérifier qu'il y a des périodes détectées
    if (!this.detectedPeriods || this.detectedPeriods.length === 0) {
      this.showError('exportDate', this.t('TRT.msg.noPeriodDetected'));
      return;
    }
    if (this.selectedPeriodsCount === 0) {
      this.showError('exportDate', this.t('TRT.msg.noPeriodSelected'));
      return;
    }

    try {
      // Obtenir les périodes de la page courante
      const currentPagePeriods = this.getPagedDetectedPeriods();
      
      if (currentPagePeriods.length === 0) {
        this.showError('exportDate', this.t('TRT.msg.noPeriodOnPage'));
        return;
      }

      // Grouper les données pour les périodes de la page courante seulement
      const periodGroups = this.groupDataByPeriodForPage(currentPagePeriods);

      let exportedCount = 0;
      const errors: string[] = [];

      
      for (const [periodKey, rows] of periodGroups.entries()) {
        if (!this.isPeriodSelected(periodKey)) {
          continue; // Date décochée : non exportée.
        }
        try {
          const periodLabel = this.formatPeriodLabel(periodKey, this.exportDatePeriod);
          const fileName = this.generateExportFileName(periodKey, periodLabel);
          
          
          if (this.exportDateFormat === 'csv') {
            this.exportPeriodAsCSV(rows, fileName);
          } else if (this.exportDateFormat === 'xls') {
            this.exportPeriodAsXLS(rows, fileName);
          } else if (this.exportDateFormat === 'xlsx') {
            this.exportPeriodAsXLSX(rows, fileName);
          } else {
            throw new Error(I18nService.t('TRT.msg.formatDExportNonSupporte', { p0: this.exportDateFormat }));
          }
          
          exportedCount++;
        } catch (periodError) {
          errors.push(`Période ${periodKey}: ${periodError.message}`);
        }
      }
      

      if (exportedCount > 0) {
        const message = errors.length > 0 
          ? I18nService.t('TRT.msg.fichierSExporteSAvecSucces3', { p0: exportedCount, p1: this.detectedPeriodsPage, p2: errors.length })
          : I18nService.t('TRT.msg.fichierSExporteSAvecSucces4', { p0: exportedCount, p1: this.detectedPeriodsPage });
        this.showSuccess('exportDate', message);
        
        if (errors.length > 0) {
        }
      } else {
        this.showError('exportDate', this.t('TRT.msg.noFileExported'));
      }
    } catch (error) {
      this.showError('exportDate', I18nService.t('TRT.msg.erreurLorsDeLExportPar2', { p0: error.message }));
    }
  }

  /**
   * Groupe les données par période pour les périodes de la page courante seulement
   */
  private groupDataByPeriodForPage(currentPagePeriods: any[]): Map<string, any[]> {
    const groups = new Map<string, any[]>();
    

    // Créer un Set des clés de période de la page courante pour un accès rapide
    const currentPageKeys = new Set(currentPagePeriods.map(period => period.key));

    let processedRows = 0;
    let validDates = 0;
    let invalidDates = 0;
    let matchedPeriods = 0;

    this.combinedRows.forEach((row, index) => {
      const dateValue = row[this.exportDateCol];
      if (dateValue) {
        const periodKey = this.getPeriodKey(dateValue, this.exportDatePeriod);
        if (periodKey && currentPageKeys.has(periodKey)) {
          if (!groups.has(periodKey)) {
            groups.set(periodKey, []);
          }
          groups.get(periodKey)!.push(row);
          validDates++;
          matchedPeriods++;
        } else if (periodKey) {
          // Période valide mais pas dans la page courante
          validDates++;
        } else {
          invalidDates++;
          if (invalidDates <= 5) {
          }
        }
      } else {
        invalidDates++;
        if (invalidDates <= 5) {
        }
      }
      processedRows++;
    });

    
    // Afficher les détails de chaque groupe
    for (const [periodKey, rows] of groups.entries()) {
    }

    return groups;
  }

  /**
   * Groupe les données par période (toutes les périodes)
   */
  private groupDataByPeriod(): Map<string, any[]> {
    const groups = new Map<string, any[]>();
    

    let processedRows = 0;
    let validDates = 0;
    let invalidDates = 0;

    this.combinedRows.forEach((row, index) => {
      const dateValue = row[this.exportDateCol];
      if (dateValue) {
        const periodKey = this.getPeriodKey(dateValue, this.exportDatePeriod);
        if (periodKey) {
          if (!groups.has(periodKey)) {
            groups.set(periodKey, []);
          }
          groups.get(periodKey)!.push(row);
          validDates++;
        } else {
          invalidDates++;
          // Log seulement les premières erreurs pour éviter de surcharger la console
          if (invalidDates <= 5) {
          }
        }
      } else {
        invalidDates++;
        // Log seulement les premières erreurs pour éviter de surcharger la console
        if (invalidDates <= 5) {
        }
      }
      processedRows++;
    });

    
    // Afficher les détails de chaque période (limité à 10 pour éviter de surcharger)
    let periodCount = 0;
    for (const [periodKey, rows] of groups.entries()) {
      if (periodCount < 10) {
      }
      periodCount++;
    }
    
    if (groups.size > 10) {
    }

    return groups;
  }

  /**
   * Génère le nom de fichier pour l'export
   */
  private generateExportFileName(periodKey: string, periodLabel: string): string {
    const prefix = this.exportDatePrefix.trim() || 'export';
    const extension = this.exportDateFormat;
    
    // Nettoyer le label pour le nom de fichier
    const cleanLabel = periodLabel.replace(/[^a-zA-Z0-9\s]/g, '').replace(/\s+/g, '_');
    
    return `${prefix}_${cleanLabel}.${extension}`;
  }

  /**
   * Exporte une période en CSV
   */
  private exportPeriodAsCSV(rows: any[], fileName: string): void {
    try {
      
      if (!rows || rows.length === 0) {
        return;
      }

      if (!this.columns || this.columns.length === 0) {
        return;
      }

      const exportColumns = this.columns.map(col => col === 'GRX' && !this.columns.includes('PAYS') ? 'PAYS' : col);
      const csvRows: string[] = [];
      csvRows.push(exportColumns.join(';'));

      for (const row of rows) {
        const line = this.columns.map((col) => formatCellForCsvExport(col, row[col])).join(';');
        csvRows.push(line);
      }

      const csvContent = csvRows.join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      
    } catch (error) {
      throw new Error(I18nService.t('TRT.msg.erreurLorsDeLExportCsv2', { p0: error.message }));
    }
  }

  /**
   * Exporte une période en XLS
   */
  private exportPeriodAsXLS(rows: any[], fileName: string): void {
    try {
      
      if (!rows || rows.length === 0) {
        return;
      }

      if (!this.columns || this.columns.length === 0) {
        return;
      }

      const exportColumns = this.columns.map(col => col === 'GRX' && !this.columns.includes('PAYS') ? 'PAYS' : col);
      
      const exportData = rows.map((row, index) => {
        const exportRow: any = {};
        this.columns.forEach((col, idx) => {
          const exportCol = exportColumns[idx];
          let value = row[col];
          
          // Nettoyer et formater les valeurs
          if (value === undefined || value === null) {
            value = '';
          } else if (typeof value === 'object') {
            value = JSON.stringify(value);
          } else {
            const trimmed = String(value).trim();
            value = (isMsisdnPreserveColumn(col) || isLeadingZeroNumericString(trimmed))
              ? finalizeTextPreserveColumnValue(col, trimmed)
              : trimmed;
          }
          
          exportRow[exportCol] = value;
        });
        return exportRow;
      });

      
      const workbook = XLSX.utils.book_new();
      const worksheet = XLSX.utils.json_to_sheet(exportData);
      
      // Définir la largeur des colonnes
      const colWidths = exportColumns.map(() => ({ wch: 15 }));
      worksheet['!cols'] = colWidths;
      
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Données');
      XLSX.writeFile(workbook, fileName);
      
    } catch (error) {
      throw new Error(I18nService.t('TRT.msg.erreurLorsDeLExportXls', { p0: error.message }));
    }
  }

  /**
   * Exporte une période en XLSX
   */
  private exportPeriodAsXLSX(rows: any[], fileName: string): void {
    try {
      
      if (!rows || rows.length === 0) {
        return;
      }

      if (!this.columns || this.columns.length === 0) {
        return;
      }

      const exportColumns = this.columns.map(col => col === 'GRX' && !this.columns.includes('PAYS') ? 'PAYS' : col);
      
      const exportData = rows.map((row, index) => {
        const exportRow: any = {};
        this.columns.forEach((col, idx) => {
          const exportCol = exportColumns[idx];
          let value = row[col];
          
          // Nettoyer et formater les valeurs
          if (value === undefined || value === null) {
            value = '';
          } else if (typeof value === 'object') {
            value = JSON.stringify(value);
          } else {
            const trimmed = String(value).trim();
            value = (isMsisdnPreserveColumn(col) || isLeadingZeroNumericString(trimmed))
              ? finalizeTextPreserveColumnValue(col, trimmed)
              : trimmed;
          }
          
          exportRow[exportCol] = value;
        });
        return exportRow;
      });

      
      const workbook = XLSX.utils.book_new();
      const worksheet = XLSX.utils.json_to_sheet(exportData);
      
      // Définir la largeur des colonnes
      const colWidths = exportColumns.map(() => ({ wch: 15 }));
      worksheet['!cols'] = colWidths;
      
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Données');
      XLSX.writeFile(workbook, fileName);
      
    } catch (error) {
      throw new Error(I18nService.t('TRT.msg.erreurLorsDeLExportXlsx', { p0: error.message }));
    }
  }

  /**
   * Réinitialise les paramètres d'export par date
   */
  resetExportDate(): void {
    this.exportDateCol = '';
    this.exportDatePeriod = 'day';
    this.exportDateFormat = 'xlsx';
    this.exportDatePrefix = 'export';
    this.exportTimeRangeMinutes = 60;
    this.detectedPeriods = [];
    this.successMsg.exportDate = '';
    this.errorMsg.exportDate = '';
  }
} 
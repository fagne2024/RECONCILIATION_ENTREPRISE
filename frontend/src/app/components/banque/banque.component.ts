import { paysReferentiel, versionPaysReferentiel } from '../../utils/pays-referentiel.util';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { AppStateService } from '../../services/app-state.service';
import { Component, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom, forkJoin, from, of } from 'rxjs';
import { catchError, map as rxMap, mergeMap } from 'rxjs/operators';
import { finalize } from 'rxjs/operators';
import { OperationBancaire, OperationBancaireAudit } from '../../models/operation-bancaire.model';
import { OperationBancaireService, OperationCheckResult, OperationCheckRow, OperationCheckSuiviRow } from '../../services/operation-bancaire.service';
import { Compte } from '../../models/compte.model';
import { CompteService } from '../../services/compte.service';
import { OperationService } from '../../services/operation.service';
import { OperationServiceApi } from '../../services/operation.service';
import { ReleveBancaireService } from '../../services/releve-bancaire.service';
import { NiveauxValidationConfigService } from '../../services/niveaux-validation-config.service';
import { ReleveBancaireRow, ReleveCompteConnu, ReleveImportDefaults, ReleveMissingField, ReleveUploadResponse, DoublonImportLigne, DecisionDoublons } from '../../models/releve-bancaire.model';
import { SuiviCompenseOp, SuiviCompenseReferenceType } from '../../models/suivi-compense-op.model';
import { SuiviCompenseOpService } from '../../services/suivi-compense-op.service';
import { ExportOptimizationService } from '../../services/export-optimization.service';
import { PopupService } from '../../services/popup.service';
import { ConfigurationCalculService } from '../../services/configuration-calcul.service';
import { countryDisplayLabel, countriesMatch, countryIsoCode, knownCountryCodes, normalizeCountryFilterOptions } from '../../utils/country-codes.util';
import { TranslateModule } from '@ngx-translate/core';
import { DsPaginationComponent } from '../../shared/ui/pagination/ds-pagination.component';
import { FileUploadComponent } from '../file-upload/file-upload.component';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { NgxMatSelectSearchModule } from 'ngx-mat-select-search';
import { I18nService } from '../../services/i18n/i18n.service';
import { BanqueDossierLieComponent } from '../banque-dossier-lie/banque-dossier-lie.component';
import { BanqueDossierLieService } from '../../services/banque-dossier-lie.service';
import { DossierCandidat, DossierResume, DossierTypeLigne } from '../../utils/banque-dossier-lie.util';
import { GLPI_TICKET_FORM_URL } from '../../constants/glpi';
import { RECONCILIATION_ENV_OPTIONS } from '../../constants/reconciliation-env-options';
import { TicketEmailService } from '../../services/ticket-email.service';
import { GroupesMailingService } from '../../services/groupes-mailing.service';
import { trierParDateDesc } from './banque-tri-date.util';

// Interface locale pour les opérations bancaires avec Date
interface OperationBancaireDisplay extends Omit<OperationBancaire, 'dateOperation'> {
  dateOperation: Date;
  /** Origine de la ligne : 'bancaire' (table opérations bancaires) ou autre. */
  source?: string;
}

// Interface pour les filtres
interface FiltresOperation {
  pays: string;
  typeOperation: string;
  /** Environnement ('' = tous, ENV_NON_RENSEIGNE = sans environnement). */
  environnement?: string;
  statut: string;
  traitement: string;
  dateDebut: string;
  dateFin: string;
  // Colonnes du tableau des opérations
  agence?: string;
  montant?: number | null;
  reference?: string;
  idGlpi?: string;
}

/** Types des opérations générales (table operations) affichées avec les opérations bancaires. */
const TYPES_OPERATIONS_GENERALES_BANQUE: readonly string[] = ['VIREMENT', 'RETRAIT', 'DEPOT', 'FRAIS', 'COMMISSION', 'AUTRE', 'APPROVISIONNEMENT', 'COMPENSATION', 'NIVELLEMENT', 'PAIEMENT'];

/** Valeur du filtre Environnement désignant les opérations sans environnement. */
const ENV_NON_RENSEIGNE = '__aucun__';

/** Filtre texte « contient », insensible à la casse. */
function containsFilter(value: string | null | undefined, filter: string | null | undefined): boolean {
  if (!filter || !filter.trim()) return true;
  return (value || '').toLowerCase().includes(filter.toLowerCase().trim());
}
// Filtres pour les résultats de réconciliation (opérations/relevé)
/** Paire rapprochée affichée dans la vue « Résultat » de la réconciliation bancaire. */
interface ReconResultPair {
  key: string;
  /** Absent pour une ligne de relevé rapprochée par commentaire (sans opération en face). */
  op?: OperationBancaireDisplay;
  /** Absent pour une opération rapprochée par commentaire (sans relevé en face). */
  rev?: ReleveBancaireRow;
  /**
   * REFERENCE : référence trouvée dans le libellé ; CLE : date + montant + banque + sens ;
   * COMMENTAIRE : ligne seule rapprochée par son commentaire (hors SUSPENS_*).
   */
  matchBy: 'REFERENCE' | 'CLE' | 'COMMENTAIRE';
  /** Commentaire qui rapproche la ligne (lignes COMMENTAIRE). */
  commentaire?: string;
  /**
   * Opération de contrepartie (transfert entre comptes) : même commentaire, même pays, montant opposé.
   * Affichée à la place du relevé ; la ligne reste comptée « par commentaire ».
   */
  opLiee?: OperationBancaireDisplay;
  /** Montant opération (absolu) − montant relevé ; 0 si identiques. */
  ecart: number;
}

/**
 * Groupe « une opération ↔ plusieurs lignes de relevé » : les lignes rattachées portent la clé de l'opération.
 * PARTIEL : la somme des relevés est inférieure à l'opération (il reste `restant` à compléter) ;
 * COMPLET : somme égale (groupe rapproché) ; DEPASSE : somme supérieure à l'opération.
 */
interface ReconGroup {
  key: string;
  op: OperationBancaireDisplay;
  releves: ReleveBancaireRow[];
  montantOp: number;
  total: number;
  restant: number;
  depassement: number;
  statut: 'PARTIEL' | 'COMPLET' | 'DEPASSE';
}

interface ReconFilters {
  typeOperation: string;
  statut: string;
  banque: string;
  search: string; // recherche libre (bénéficiaire/référence/libellé/compte)
  montantMin: number | null;
  montantMax: number | null;
}

/**
 * Correspondance entre les en-têtes produits par les modèles de traitement automatique
 * et les en-têtes attendus par l'import des opérations bancaires.
 */
const OPERATION_IMPORT_HEADER_ALIASES: Record<string, string> = {
  pays: 'Pays',
  codepays: 'Code Pays',
  mois: 'Mois',
  dateoperation: 'Date Opération',
  date: 'Date Opération',
  agence: 'Agence',
  typeoperation: 'Type Opération',
  type: 'Type Opération',
  nombeneficiaire: 'Nom Bénéficiaire',
  beneficiaire: 'Nom Bénéficiaire',
  compteadebiter: 'Compte à débiter',
  comptedebiter: 'Compte à débiter',
  numerocompte: 'Compte à débiter',
  compte: 'Compte à débiter',
  montant: 'Montant',
  modepaiement: 'Mode Paiement',
  reference: 'Référence',
  ref: 'Référence',
  numbordereau: 'Référence',
  numerobordereau: 'Référence',
  numerotransgu: 'Référence',
  numerotransactiongu: 'Référence',
  idglpi: 'ID GLPI',
  idticket: 'ID GLPI',
  ticket: 'ID GLPI',
  banque: 'Banque',
  banqueappro: 'Banque',
  bo: 'Banque',
  codeproprietaire: 'Agence',
  codeagence: 'Agence',
  groupedereseau: 'Pays',
  statut: 'Statut',
  status: 'Statut',
  demandeur: 'Demandeur',
  valideur: 'Valideur',
  traitement: 'Traitement',
  commentaire: 'Commentaire',
  comment: 'Commentaire',
  comments: 'Commentaire',
  remark: 'Commentaire',
  banquecorrigee: 'Banque Corrigée',
  // En-têtes anglais
  country: 'Pays',
  countrycode: 'Code Pays',
  agency: 'Agence',
  operationtype: 'Type Opération',
  transactiontype: 'Type Opération',
  amount: 'Montant',
  operationdate: 'Date Opération',
  transactiondate: 'Date Opération',
  month: 'Mois',
  beneficiary: 'Nom Bénéficiaire',
  beneficiaryname: 'Nom Bénéficiaire',
  debitaccount: 'Compte à débiter',
  accounttodebit: 'Compte à débiter',
  paymentmode: 'Mode Paiement',
  paymentmethod: 'Mode Paiement',
  ticketid: 'ID GLPI',
  glpiid: 'ID GLPI',
  correctedbank: 'Banque Corrigée',
  requester: 'Demandeur',
  approver: 'Valideur',
  validator: 'Valideur',
  processing: 'Traitement',
};

/**
 * Correspondance entre les en-têtes produits par les modèles de traitement automatique
 * et les en-têtes attendus par l'import du relevé bancaire.
 */
const RELEVE_IMPORT_HEADER_ALIASES: Record<string, string> = {
  nomcompte: 'Nom du compte',
  nomducompte: 'Nom du compte',
  numerocompte: 'Numéro de compte',
  numerodecompte: 'Numéro de compte',
  compte: 'Numéro de compte',
  comptebancaire: 'Numéro de compte',
  datecomptable: 'Date comptable',
  dateoperation: 'Date comptable',
  date: 'Date comptable',
  datevaleur: 'Date valeur',
  datedevaleur: 'Date valeur',
  libelle: 'Libellé',
  narratif: 'Libellé',
  narration: 'Libellé',
  intitule: 'Libellé',
  description: 'Libellé',
  debit: 'Débit',
  dbit: 'Débit',
  debits: 'Débit',
  credit: 'Crédit',
  crdit: 'Crédit',
  credits: 'Crédit',
  montant: 'Montant',
  numerochq: 'Chèque',
  numcheque: 'Chèque',
  cheque: 'Chèque',
  numerochque: 'Chèque',
  numerocheque: 'Chèque',
  devise: 'Devise',
  deviseducompte: 'Devise',
  soldecourant: 'Solde courant',
  soldedisponibledecloture: 'Solde disponible de clôture',
  soldedisponiblealouverture: "Solde disponible à l'ouverture",
  soldecomptabledouverture: "Solde comptable d'ouverture",
  soldecomptabledecloture: 'Solde comptable de clôture',
  depototal: 'Dépôt total',
  depottotal: 'Dépôt total',
  totalretraits: 'Total des retraits',
  totaldesretraits: 'Total des retraits',
  numeroserie: 'Numéro de série',
  numerodeserie: 'Numéro de série',
  banque: 'Banque',
  bankname: 'Banque',
  // En-têtes anglais
  accountnumber: 'Numéro de compte',
  accountno: 'Numéro de compte',
  accountname: 'Nom du compte',
  bank: 'Banque',
  accountingdate: 'Date comptable',
  bookingdate: 'Date comptable',
  valuedate: 'Date valeur',
  labelnarration: 'Libellé',
  libellenarration: 'Libellé',
  label: 'Libellé',
  amount: 'Montant',
  currency: 'Devise',
  accountcurrency: 'Devise',
  chequenumber: 'Chèque',
  checknumber: 'Chèque',
  serialnumber: 'Numéro de série',
  seriesnumber: 'Numéro de série'
};

/**
 * Correspondance entre les en-têtes produits par les modèles de traitement automatique
 * et les en-têtes du suivi des compenses OP.
 */
const SUIVI_COMPENSE_HEADER_ALIASES: Record<string, string> = {
  date: 'Date',
  dateoperation: 'Date',
  datetransaction: 'Date',
  codeagence: 'Code agence',
  agence: 'Code agence',
  codeproprietaire: 'Code agence',
  banque: 'Banque',
  bo: 'Banque',
  banqueappro: 'Banque',
  comptebancaire: 'Compte bancaire',
  compte: 'Compte bancaire',
  numerocompte: 'Compte bancaire',
  compteadebiter: 'Compte bancaire',
  montant: 'Montant',
  modepaiement: 'Mode de paiement',
  modedepaiement: 'Mode de paiement',
  reference: 'Référence',
  ref: 'Référence',
  referencelibelletransactions: 'Référence',
  libelletransactions: 'Référence',
  numbordereau: 'Référence',
  numerotransgu: 'Référence',
  idticket: 'ID ticket',
  ticket: 'ID ticket',
  ticketid: 'ID ticket',
  idglpi: 'ID ticket',
  service: 'Service',
  reseau: 'Réseau',
  groupedereseau: 'Réseau',
  // En-têtes anglais
  transactiondate: 'Date',
  agencycode: 'Code agence',
  agency: 'Code agence',
  bank: 'Banque',
  bankaccount: 'Compte bancaire',
  account: 'Compte bancaire',
  amount: 'Montant',
  paymentmode: 'Mode de paiement',
  paymentmethod: 'Mode de paiement',
  network: 'Réseau'
};

@Component({
  selector: 'app-banque',
  standalone: true,
  imports: [TranslateModule, CommonModule, FormsModule, ReactiveFormsModule, DsPaginationComponent, FileUploadComponent,
    MatFormFieldModule, MatSelectModule, NgxMatSelectSearchModule, MatAutocompleteModule, BanqueDossierLieComponent],
  templateUrl: './banque.component.html',
  styleUrls: ['./banque.component.scss']
})
export class BanqueComponent implements OnInit {
  // État d'affichage
  showOperations = false;
  activeSection: 'home' | 'operations' | 'comptes' | 'rapports' | 'securite' | 'traitement' | 'suivi-compense' = 'home';
  
  // Contrôle de visibilité des colonnes Actions
  showActionsColumn = false;
  
  /** Colonne Actions (voir / modifier / supprimer) du tableau Relevé bancaire : masquée par défaut. */
  showReleveActionsColumn = false;

  // Contrôle de visibilité de la colonne commentaire
  showCommentColumn = false;
  /** Colonne commentaire du tableau des opérations : masquée par défaut. */
  showOpCommentColumn = false;
  /** Colonne « Dernière action » (utilisateur + historique) : masquée par défaut. */
  showLastActionColumn = false;
  /** Ligne (opération / relevé) dont le commentaire est en cours d'édition en ligne. */
  editingCommentOperation: OperationBancaireDisplay | null = null;
  editingCommentReleveId: number | null = null;
  commentDraft = '';

  // Traitement Automatique (Opérations)
  showOpAutoTreatment = false;

  // Traitement Automatique (Relevé)
  showReleveAutoTreatment = false;

  // Traitement Automatique (Suivi compense OP)
  showSuiviCompenseAutoTreatment = false;

  // Création d'opération bancaire
  showCreateOperationPopup = false;
  creatingOperation = false;
  createOperationForm = {
    numeroCompte: '',
    nomCompte: '',
    banque: '',
    pays: '',
    dateComptable: '',
    dateValeur: '',
    libelle: '',
    debit: null as number | null,
    credit: null as number | null,
    devise: 'XAF',
    reconStatus: 'KO' as 'OK' | 'KO'
  };

  // Données des opérations
  operations: OperationBancaireDisplay[] = [];
  filteredOperations: OperationBancaireDisplay[] = [];
  pagedOperations: OperationBancaireDisplay[] = [];

  // Filtres
  filters: FiltresOperation = {
    pays: '',
    typeOperation: '',
    environnement: '',
    statut: '',
    traitement: '',
    dateDebut: '',
    dateFin: ''
  };

  // Listes pour les filtres
  paysList: string[] = ['Côte d\'Ivoire', 'Mali', 'Burkina Faso', 'Sénégal', 'Togo', 'Cameroun'];
  // Types d'opération : ceux présents dans les opérations chargées (liste dynamique, pas de valeur figée)
  private typesCacheSource: OperationBancaireDisplay[] | null = null;
  private typesCacheLength = -1;
  private typesCache: string[] = [];

  get typesOperation(): string[] {
    if (this.typesCacheSource !== this.operations || this.typesCacheLength !== this.operations.length) {
      this.typesCacheSource = this.operations;
      this.typesCacheLength = this.operations.length;
      this.typesCache = Array.from(new Set(
        this.operations.map(op => (op.typeOperation || '').trim()).filter(t => !!t)
      )).sort((a, b) => a.localeCompare(b, 'fr'));
    }
    return this.typesCache;
  }
  /** Statuts proposés comme cible d'un changement de statut (la clôture passe par le bouton « Clôturer »). */
  statutsList: string[] = ['Validée', 'En attente', 'Rejetée', 'En cours'];

  // --- Valeurs réelles des tableaux, proposées dans les formulaires de modification ---
  private distinctCache = new Map<string, { src: unknown; len: number; values: string[] }>();

  /** Valeurs distinctes (triées) d'un champ, mises en cache tant que la source ne change pas. */
  private distinctValues<T>(key: string, source: T[] | null | undefined, pick: (x: T) => unknown): string[] {
    const src = source || [];
    const hit = this.distinctCache.get(key);
    if (hit && hit.src === src && hit.len === src.length) return hit.values;
    const set = new Set<string>();
    for (const x of src) {
      const v = (pick(x) ?? '').toString().trim();
      if (v) set.add(v);
    }
    const values = Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
    this.distinctCache.set(key, { src, len: src.length, values });
    return values;
  }

  get opAgenceOptions(): string[] { return this.distinctValues('op.agence', this.operations, o => o.agence); }

  // ---- Filtres à sélection multiple avec recherche (comme le module Comptes) ----
  opFilterAgences: string[] = [];
  opAgenceSearch = '';
  /** Filtre Banque des opérations (colonne Banque = champ bo). */
  opFilterBanques: string[] = [];
  opBanqueSearch = '';
  releveFilterNumeroComptes: string[] = [];
  releveCompteSearch = '';
  releveFilterBanques: string[] = [];
  releveBanqueSearch = '';

  /** Options contenant le texte recherché ; les valeurs déjà cochées restent toujours visibles. */
  private searchOptions(options: string[], search: string, selected: string[]): string[] {
    const q = (search || '').trim().toLowerCase();
    if (!q) return options;
    return options.filter(o => o.toLowerCase().includes(q) || (selected || []).includes(o));
  }
  get opAgenceFiltered(): string[] { return this.searchOptions(this.opAgenceOptions, this.opAgenceSearch, this.opFilterAgences); }
  /** Banques présentes dans les opérations chargées (sans le référentiel : seules les valeurs filtrables). */
  get opBanqueFilterOptions(): string[] { return this.distinctValues('op.banque', this.operations, o => o.bo); }
  get opBanqueFiltered(): string[] { return this.searchOptions(this.opBanqueFilterOptions, this.opBanqueSearch, this.opFilterBanques); }
  get releveNumeroCompteFiltered(): string[] { return this.searchOptions(this.releveCompteFilterOptions, this.releveCompteSearch, this.releveFilterNumeroComptes); }
  get releveBanqueFiltered(): string[] { return this.searchOptions(this.releveBanqueFilterOptions, this.releveBanqueSearch, this.releveFilterBanques); }

  // ---- Filtres cloisonnés : pays -> banques -> comptes ----
  private valeursDistinctes(values: unknown[]): string[] {
    const set = new Set<string>();
    values.forEach(v => { const s = (v ?? '').toString().trim(); if (s) set.add(s); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }
  /** Lignes de relevé du pays filtré (toutes si aucun pays choisi). */
  private get relevesDuPaysFiltre(): ReleveBancaireRow[] {
    const src = this.releveSource;
    return this.releveFilterPays ? src.filter(r => countriesMatch(r.pays, this.releveFilterPays)) : src;
  }
  /** Banques proposées au filtre : uniquement celles du pays choisi. */
  get releveBanqueFilterOptions(): string[] {
    if (!this.releveFilterPays) return this.releveBanqueOptions;
    return this.valeursDistinctes(this.relevesDuPaysFiltre.map(r => r.banque));
  }
  /** Comptes proposés au filtre : uniquement ceux du pays et des banques choisis. */
  get releveCompteFilterOptions(): string[] {
    if (!this.releveFilterPays && !this.releveFilterBanques.length) return this.releveNumeroCompteOptions;
    return this.valeursDistinctes(this.relevesDuPaysFiltre
      .filter(r => !this.releveFilterBanques.length || this.releveFilterBanques.includes((r.banque ?? '').toString().trim()))
      .map(r => r.numeroCompte));
  }
  /** Retire les banques / comptes cochés qui ne correspondent plus au pays (ou aux banques) choisi(s). */
  onReleveFilterScopeChange(): void {
    const banques = this.releveBanqueFilterOptions;
    this.releveFilterBanques = this.releveFilterBanques.filter(b => banques.includes(b));
    const comptes = this.releveCompteFilterOptions;
    this.releveFilterNumeroComptes = this.releveFilterNumeroComptes.filter(c => comptes.includes(c));
    this.applyReleveFilters();
  }
  get opCompteOptions(): string[] { return this.distinctValues('op.compte', this.operations, o => o.compteADebiter); }
  get opDemandeurOptions(): string[] { return this.distinctValues('op.demandeur', this.operations, o => o.demandeur); }
  get opValideurOptions(): string[] { return this.distinctValues('op.valideur', this.operations, o => o.valideur); }
  get opBanqueOptions(): string[] {
    const fromOps = this.distinctValues('op.banque', this.operations, o => o.bo);
    return Array.from(new Set([...fromOps, ...(this.banquesList || [])])).sort((a, b) => a.localeCompare(b, 'fr'));
  }
  /** Statuts du formulaire : ceux présents dans les opérations, plus les statuts usuels et le statut courant. */
  get editStatutOptions(): string[] {
    const list = new Set<string>([...this.statutsList, ...this.operationStatutOptions]);
    const cur = this.editForm?.statut;
    if (cur) list.add(cur);
    return Array.from(list);
  }

  private get releveSource(): ReleveBancaireRow[] {
    return (this.releveAllRows && this.releveAllRows.length ? this.releveAllRows : this.releveRows) || [];
  }
  get releveNumeroCompteOptions(): string[] { return this.distinctValues('rv.numero', this.releveSource, r => r.numeroCompte); }
  get releveNomCompteOptions(): string[] { return this.distinctValues('rv.nom', this.releveSource, r => r.nomCompte); }
  get releveBanqueOptions(): string[] { return this.distinctValues('rv.banque', this.releveSource, r => r.banque); }
  get relevePaysCodeOptions(): string[] { return this.distinctValues('rv.pays', this.releveSource, r => r.pays); }
  get releveDeviseOptions(): string[] { return this.distinctValues('rv.devise', this.releveSource, r => r.devise); }

  /** Statuts réellement présents dans le tableau des opérations (filtres). */
  get operationStatutOptions(): string[] {
    const set = new Set<string>();
    (this.operations || []).forEach(o => { const v = (o.statut || '').toString().trim(); if (v) set.add(v); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }

  /** Statuts de rapprochement réellement présents dans le tableau des relevés (filtres). */
  get releveStatutOptions(): string[] {
    const ordre = ['En cours', 'OK', 'Clôturé', 'KO'];
    const set = new Set<string>();
    (this.releveAllRows || []).forEach(r => set.add(this.getReleveNiveauStatus(r)));
    return ordre.filter(x => set.has(x));
  }

  // --- Historique des actions par opération (ligne dépliable) ---
  expandedOpAudit = new Set<number>();
  opAuditCache: Record<number, OperationBancaireAudit[]> = {};
  opAuditLoading = new Set<number>();

  /** Après un rechargement des opérations : vide le cache d'historique et recharge les lignes dépliées. */
  private rafraichirAuditOuvert(): void {
    this.opAuditCache = {};
    this.expandedOpAudit.forEach(id => this.loadOpAudit(id, true));
  }

  toggleOpAudit(op: { id?: number }): void {
    const id = op?.id;
    if (id === undefined || id === null) return;
    if (this.expandedOpAudit.has(id)) { this.expandedOpAudit.delete(id); return; }
    this.expandedOpAudit.add(id);
    this.loadOpAudit(id);
  }

  loadOpAudit(id: number, force = false): void {
    if (!force && this.opAuditCache[id]) return;
    this.opAuditLoading.add(id);
    this.operationBancaireService.getAuditHistory(id).subscribe({
      next: (rows) => { this.opAuditCache[id] = rows || []; this.opAuditLoading.delete(id); },
      error: () => { this.opAuditCache[id] = []; this.opAuditLoading.delete(id); }
    });
  }

  // --- Filtre de recherche de clé dans la popup « OK définitifs » ---
  okKeysFilter = '';
  get filteredOkKeys(): string[] {
    const q = (this.okKeysFilter || '').trim().toLowerCase();
    return q ? this.okKeysList.filter(k => (k || '').toLowerCase().includes(q)) : this.okKeysList;
  }
  modesPaiement: string[] = ['Virement bancaire', 'Chèque', 'Espèces', 'Mobile Money'];
  traitementOptions: string[] = ['Niveau reconciliation', 'Niveau Group', 'Terminé'];
  
  // Édition en ligne
  editingOperation: OperationBancaireDisplay | null = null;

  // Mapping codes pays -> noms pays (complété par Configuration › Pays)
  private static readonly PAYS_CODE_TO_NAME_BASE: Readonly<Record<string, string>> = {
    'CI': "Côte d'Ivoire",
    'CITCH': "Côte d'Ivoire",
    'SN': 'Sénégal',
    'GN': 'Guinée',
    'BF': 'Burkina Faso',
    'GA': 'Gabon',
    'TG': 'Togo',
    'CM': 'Cameroun'
  };
  private paysCodeToNameCache: { version: number; map: Record<string, string> } | null = null;

  /** Codes pays → noms : liste intégrée + pays du référentiel de l'entreprise. */
  private get paysCodeToName(): Record<string, string> {
    const v = versionPaysReferentiel();
    if (!this.paysCodeToNameCache || this.paysCodeToNameCache.version !== v) {
      const map: Record<string, string> = { ...BanqueComponent.PAYS_CODE_TO_NAME_BASE };
      for (const p of paysReferentiel()) {
        if (!map[p.code]) map[p.code] = p.nom;
      }
      this.paysCodeToNameCache = { version: v, map };
    }
    return this.paysCodeToNameCache.map;
  }

  getPaysDisplay(op: OperationBancaireDisplay): string {
    const raw = (op.pays || op.codePays || '').trim();
    if (!raw) return '-';
    // Si déjà un nom complet, le retourner tel quel
    if (raw.length > 3 || raw.includes(' ')) {
      // Normaliser pour traiter les variantes "Côte d'Ivoire" vs "Cote d'Ivoire"
      const norm = this.normalizeCountryName(raw);
      const entry = Object.entries(this.paysCodeToName).find(([, name]) => this.normalizeCountryName(name) === norm);
      return entry ? entry[1] : raw;
    }
    const code = raw.toUpperCase();
    return this.paysCodeToName[code] || raw;
  }

  // Pagination
  currentPage = 1;
  pageSize = 10;
  totalPages = 1;
  

  // Popups
  showDetailPopup = false;
  showEditPopup = false;
  selectedOperation: OperationBancaireDisplay | null = null;
  // Popup édition relevé
  showReleveEditPopup = false;
  selectedReleve: (ReleveBancaireRow & { id?: number }) | null = null;
  releveEditForm: any = {
    numeroCompte: '', nomCompte: '', banque: '', pays: '',
    dateComptable: '', dateValeur: '', libelle: '',
    debit: null as number | null, credit: null as number | null, montant: null as number | null,
    numeroCheque: '', devise: '', commentaire: '', numeroSerie: ''
  };

  // Réconciliation banque
  reconPays: string = '';
  // Par défaut : J-1 (hier, date locale), pour tous les pays.
  reconDate: string = this.yesterdayYmd();
  reconciling = false;

  /** Date d'hier au format YYYY-MM-DD, en heure locale (évite le décalage UTC de minuit). */
  private yesterdayYmd(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  reconPaysOptions: string[] = [];
  reconView: 'operation' | 'releve' | 'corr_operation' | 'corr_releve' | 'all' = 'operation';
  // Résultats bruts (incluant BOTH/OPERATION/RELEVE) conservés pour la popup correspondance
  reconciliationResults: Array<{
    date: string;
    montant: number;
    banque: string;
    sensIndex: string; // "debit1" | "credit2" ...
    source: 'OPERATION' | 'RELEVE' | 'BOTH';
    suspens?: 'Suspens BO' | 'Suspens Banque' | '';
  }> = [];

  // Lignes de différences pour l'affichage deux colonnes (gauche: OP, droite: RELEVE)
  reconDiffRows: Array<{
    left?: (OperationBancaireDisplay & { key?: string });
    right?: (ReleveBancaireRow & { key?: string });
  }> = [];
  leftOnlyOperations: OperationBancaireDisplay[] = [];
  rightOnlyReleves: ReleveBancaireRow[] = [];
  matchedOperations: OperationBancaireDisplay[] = [];
  matchedReleves: ReleveBancaireRow[] = [];
  reconPagedResults: Array<{
    left?: (OperationBancaireDisplay & { key?: string });
    right?: (ReleveBancaireRow & { key?: string });
  }> = [];
  reconPage = 1;
  reconPageSize = 10;
  reconTotalPages = 1;
  // Filtres et listes filtrées pour l'affichage
  reconFilters: ReconFilters = {
    typeOperation: '',
    statut: '',
    banque: '',
    search: '',
    montantMin: null,
    montantMax: null
  };
  filteredLeftOps: OperationBancaireDisplay[] = [];
  filteredRightReleves: ReleveBancaireRow[] = [];
  filteredMatchedOps: OperationBancaireDisplay[] = [];
  filteredMatchedReleves: ReleveBancaireRow[] = [];
  // Vue séparée
  pagedLeftOps: OperationBancaireDisplay[] = [];
  pagedRightReleves: ReleveBancaireRow[] = [];
  pagedMatchedOps: OperationBancaireDisplay[] = [];
  pagedMatchedReleves: ReleveBancaireRow[] = [];
  reconOpPage = 1;
  reconRevPage = 1;
  reconCorrOpPage = 1;
  reconCorrRevPage = 1;
  reconOpTotalPages = 1;
  reconRevTotalPages = 1;
  reconCorrOpTotalPages = 1;
  reconCorrRevTotalPages = 1;
  // Option d'affichage: inclure les lignes marquées OK
  showOkMarked = false;
  matchedPairs: Array<{
    date: string;
    montant: number;
    banque: string;
    sensIndex: string;
  }> = [];
  showCorrespondancePopup = false;
  correspondanceFilterBanque = '';
  correspondanceFilterMontant: number | null = null;

  // Sélection multiple sur la vue opérations bancaires (reconView==='operation')
  isSelectionModeOps = false;
  selectedOpIds: Set<number> = new Set<number>();
  selectAllOpsOnPage = false;
  isBulkUpdatingOps = false;
  selectedOpsTargetStatut: string = '';

  // Sélection multiple pour actions OK définitif (corr_operation / corr_releve)
  selectedReconKeys: Set<string> = new Set<string>();
  selectAllOnPage = false;

  // Réconciliation: overrides de statut (OK/KO) par clé
  private reconStatusOverrides: Record<string, 'OK' | 'KO'> = {};
  // Index de secours par clé de base (sans index, e.g. debit1->debit)
  private reconStatusBaseOverrides: Record<string, 'OK' | 'KO'> = {};
  // Popup liste des OK définitifs
  showOkListPopup = false;
  okKeysList: string[] = [];

  trackByIndex = (index: number): number => index;

  trackByValue = (index: number, value: any): any => value;

  trackById = (index: number, item: any): any => (item?.key ?? item?.id ?? item?.numeroCompte ?? item?.numeroOperation ?? index);
  okListLoading = false;

  // Ensemble persistant des clés marquées définitivement comme OK (à ignorer)
  private reconOkKeySet: Set<string> = new Set<string>();

  // Group tokens pour les correspondances groupées
  // Clé = clé de réconciliation, Valeur = token de groupe (string)
  private groupTokens: Map<string, string> = new Map<string, string>();

  // Compteur des OK définitifs (clé unique, sans doublons)
  get totalOkDefinitifs(): number {
    try { return this.reconOkKeySet ? this.reconOkKeySet.size : 0; } catch { return 0; }
  }

  // Obtenir le token de groupe pour une clé
  getGroupToken(key: string | undefined): string | null {
    if (!key) return null;
    return this.groupTokens.get(key) || null;
  }

  // Vérifier si une clé est groupée
  isGrouped(key: string | undefined): boolean {
    if (!key) return false;
    return this.groupTokens.has(key);
  }

  // Basculer le statut groupé pour une clé
  toggleGrouped(key: string | undefined): void {
    if (!key) return;
    
    if (this.groupTokens.has(key)) {
      // Supprimer le groupement
      this.groupTokens.delete(key);
    } else {
      // Créer un nouveau token de groupe
      const token = `GRP-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 8)}`;
      this.groupTokens.set(key, token);
    }
  }

  // Obtenir toutes les clés partageant le même token de groupe
  getGroupMembers(key: string | undefined): string[] {
    if (!key) return [];
    const token = this.groupTokens.get(key);
    if (!token) return [];
    
    const members: string[] = [];
    this.groupTokens.forEach((value, k) => {
      if (value === token) {
        members.push(k);
      }
    });
    return members;
  }

  // Appliquer le même token à plusieurs clés (groupement multiple)
  setGroupTokenForKeys(keys: string[], token?: string): void {
    if (!keys.length) return;
    const groupToken = token || `GRP-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 8)}`;
    keys.forEach(k => this.groupTokens.set(k, groupToken));
  }

  // ===== Lignes groupées : une opération rattachée à plusieurs lignes de relevé =====
  private static readonly GROUP_LINKS_STORAGE_KEY = 'banque.recon.groupLinks.v1';
  /** Rattachements manuels : id opération -> ids des lignes de relevé (conservés dans le navigateur). */
  private groupLinks = new Map<number, number[]>();
  private groupLinksLoaded = false;
  reconGroups: ReconGroup[] = [];
  private groupedCompleteOpIds = new Set<number>();
  private groupedCompleteReleveIds = new Set<number>();
  showGroupPopup = false;
  groupPopupOp: (OperationBancaireDisplay & { key?: string }) | null = null;
  private groupCandidates: ReleveBancaireRow[] = [];
  groupSelectedIds = new Set<number>();
  groupSearch = '';

  private loadGroupLinks(): void {
    if (this.groupLinksLoaded) return;
    this.groupLinksLoaded = true;
    try {
      const raw = localStorage.getItem(BanqueComponent.GROUP_LINKS_STORAGE_KEY);
      if (!raw) return;
      (JSON.parse(raw) as Array<[number, number[]]>).forEach(([opId, ids]) => {
        if (typeof opId === 'number' && Array.isArray(ids)) {
          const valid = ids.filter(i => typeof i === 'number');
          if (valid.length) this.groupLinks.set(opId, valid);
        }
      });
    } catch {}
  }

  private saveGroupLinks(): void {
    try {
      localStorage.setItem(BanqueComponent.GROUP_LINKS_STORAGE_KEY, JSON.stringify(Array.from(this.groupLinks.entries())));
    } catch {}
  }

  private computeGroupTotals(op: OperationBancaireDisplay, releves: ReleveBancaireRow[]) {
    const montantOp = Math.abs(op.montant || 0);
    const total = releves.reduce((s, r) => s + this.getReleveMontantAbs(r), 0);
    const ecart = Math.round((montantOp - total) * 100) / 100;
    const statut: ReconGroup['statut'] = Math.abs(ecart) < 0.01 ? 'COMPLET' : ecart > 0 ? 'PARTIEL' : 'DEPASSE';
    return { montantOp, total, restant: Math.max(ecart, 0), depassement: Math.max(-ecart, 0), statut };
  }

  /**
   * Applique les rattachements à l'issue de la réconciliation : les lignes de relevé rattachées sortent des
   * suspens et portent la clé de l'opération ; un groupe complet sort aussi l'opération des suspens.
   */
  private applyReconGroups(): void {
    this.loadGroupLinks();
    this.reconGroups = [];
    this.groupedCompleteOpIds.clear();
    this.groupedCompleteReleveIds.clear();
    (this.leftOnlyOperations || []).forEach(o => { delete (o as any).groupInfo; });
    if (!this.groupLinks.size) return;

    const revById = new Map<number, ReleveBancaireRow>();
    (this.rightOnlyReleves || []).forEach(r => { if (r.id != null) revById.set(r.id, r); });
    const groupedRevIds = new Set<number>();

    this.groupLinks.forEach((ids, opId) => {
      const op = (this.leftOnlyOperations || []).find(o => o.id === opId);
      if (!op) return;
      const releves = ids
        .map(id => revById.get(id))
        .filter((r): r is ReleveBancaireRow => !!r && !groupedRevIds.has(r.id as number));
      if (!releves.length) return;
      releves.forEach(r => groupedRevIds.add(r.id as number));
      const group: ReconGroup = {
        key: (op as any).key || String(opId),
        op,
        releves,
        ...this.computeGroupTotals(op, releves)
      };
      this.reconGroups.push(group);
      (op as any).groupInfo = group;
      if (group.statut === 'COMPLET') {
        this.groupedCompleteOpIds.add(opId);
        releves.forEach(r => this.groupedCompleteReleveIds.add(r.id as number));
      }
    });

    this.rightOnlyReleves = (this.rightOnlyReleves || []).filter(r => !groupedRevIds.has(r.id as number));
    this.leftOnlyOperations = (this.leftOnlyOperations || []).filter(o => !this.groupedCompleteOpIds.has(o.id as number));
  }

  private getReleveSens(r: ReleveBancaireRow): 'debit' | 'credit' {
    return (r.debit || 0) > 0 ? 'debit' : 'credit';
  }

  openGroupPopup(op: OperationBancaireDisplay): void {
    if (!op?.id) {
      this.popupService.showWarning(I18nService.t('TBL.msg.cetteOperationNePeutPasEtre'));
      return;
    }
    const existing: ReleveBancaireRow[] = ((op as any).groupInfo as ReconGroup | undefined)?.releves || [];
    const sens = this.determineOperationSens(op);
    const seen = new Set<number>();
    this.groupCandidates = [...existing, ...(this.rightOnlyReleves || [])].filter(r => {
      if (r.id == null || seen.has(r.id)) return false;
      seen.add(r.id);
      return this.getReleveSens(r) === sens;
    });
    this.groupSelectedIds = new Set<number>(existing.map(r => r.id as number));
    this.groupSearch = '';
    this.groupPopupOp = op;
    this.showGroupPopup = true;
  }

  closeGroupPopup(): void {
    this.showGroupPopup = false;
    this.groupPopupOp = null;
    this.groupCandidates = [];
    this.groupSelectedIds.clear();
  }

  get filteredGroupCandidates(): ReleveBancaireRow[] {
    const q = this.normalizeReconText(this.groupSearch);
    if (!q) return this.groupCandidates;
    return this.groupCandidates.filter(r => this.normalizeReconText(`${r.libelle || ''}${r.numeroCompte || ''}${r.banque || ''}`).includes(q));
  }

  toggleGroupCandidate(r: ReleveBancaireRow): void {
    if (r.id == null) return;
    if (this.groupSelectedIds.has(r.id)) this.groupSelectedIds.delete(r.id); else this.groupSelectedIds.add(r.id);
  }

  /** Totaux en direct du groupe en cours de constitution (opération + lignes cochées). */
  get groupDraft(): (ReturnType<BanqueComponent['computeGroupTotals']> & { count: number }) | null {
    if (!this.groupPopupOp) return null;
    const selected = this.groupCandidates.filter(r => r.id != null && this.groupSelectedIds.has(r.id));
    return { ...this.computeGroupTotals(this.groupPopupOp, selected), count: selected.length };
  }

  private fmtAmount(n: number): string {
    return Math.round(n).toLocaleString('fr-FR');
  }

  confirmGroup(): void {
    const op = this.groupPopupOp;
    const draft = this.groupDraft;
    if (!op?.id || !draft) return;
    const ids = Array.from(this.groupSelectedIds);
    if (ids.length) this.groupLinks.set(op.id, ids); else this.groupLinks.delete(op.id);
    // Une ligne de relevé n'appartient qu'à un seul groupe
    this.groupLinks.forEach((v, k) => {
      if (k === op.id) return;
      const rest = v.filter(i => !ids.includes(i));
      if (rest.length) this.groupLinks.set(k, rest); else this.groupLinks.delete(k);
    });
    this.saveGroupLinks();
    const key = (op as any).key || '';
    this.closeGroupPopup();
    this.reconcile(true);
    this.updatePagedReconciliationResults();
    if (!ids.length) return;
    if (draft.statut === 'PARTIEL') {
      this.popupService.showWarning(I18nService.t('TBL.msg.ilResteACompleterSurCle', { p0: this.fmtAmount(draft.restant), p1: this.fmtAmount(draft.montantOp), p2: key }));
    } else if (draft.statut === 'DEPASSE') {
      this.popupService.showWarning(I18nService.t('TBL.msg.leTotalDesLignesDuReleve', { p0: this.fmtAmount(draft.total), p1: this.fmtAmount(draft.depassement), p2: key }));
    } else {
      this.popupService.showSuccess(I18nService.t('TBL.msg.groupeCompletRapprochesCle', { p0: this.fmtAmount(draft.montantOp), p1: key }));
    }
  }

  dissolveGroup(group: ReconGroup): void {
    const opId = group.op.id;
    if (opId == null) return;
    this.groupLinks.delete(opId);
    this.saveGroupLinks();
    this.reconcile(true);
    this.updatePagedReconciliationResults();
  }

  // Helpers sélection multi (vue opérations)
  toggleSelectionModeOps() {
    this.isSelectionModeOps = !this.isSelectionModeOps;
    if (!this.isSelectionModeOps) {
      this.selectedOpIds.clear();
      this.selectAllOpsOnPage = false;
      this.selectedOpsTargetStatut = '';
    }
  }

  isOpSelected(op: OperationBancaireDisplay): boolean {
    return !!op && typeof (op as any).id === 'number' && this.selectedOpIds.has((op as any).id);
  }

  toggleOpSelection(op: OperationBancaireDisplay) {
    const id = (op as any).id as number | undefined;
    if (typeof id !== 'number') return;
    if (this.selectedOpIds.has(id)) this.selectedOpIds.delete(id); else this.selectedOpIds.add(id);
  }

  /** Lignes de la vue « opérations » (toutes pages, filtres appliqués) portant un identifiant. */
  private get allOpsSelectable(): OperationBancaireDisplay[] {
    return (this.filteredLeftOps || []).filter(op => typeof (op as any).id === 'number');
  }

  get allOpsSelected(): boolean {
    const all = this.allOpsSelectable;
    return all.length > 0 && all.every(op => this.selectedOpIds.has((op as any).id));
  }

  selectAllOpsCurrentPage() {
    // Toutes les opérations filtrées, sur toutes les pages.
    this.allOpsSelectable.forEach(op => this.selectedOpIds.add((op as any).id));
    this.selectAllOpsOnPage = this.allOpsSelected;
  }

  toggleSelectAllOpsHeader() {
    if (this.allOpsSelected) {
      this.allOpsSelectable.forEach(op => this.selectedOpIds.delete((op as any).id));
    } else {
      this.allOpsSelectable.forEach(op => this.selectedOpIds.add((op as any).id));
    }
    this.selectAllOpsOnPage = this.allOpsSelected;
  }

  deselectAllOps() {
    this.selectedOpIds.clear();
    this.selectAllOpsOnPage = false;
  }

  get hasSelectedOps(): boolean {
    return this.selectedOpIds.size > 0;
  }

  async bulkChangeSelectedOpsStatus() {
    if (!this.hasSelectedOps) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    if (!this.selectedOpsTargetStatut) { this.popupService.showWarning(I18nService.t('TBL.msg.choisissezUnStatutCible')); return; }
    const count = this.selectedOpIds.size;
    const ok = await this.popupService.showConfirm(
      I18nService.t('TBL.msg.changerLeStatutDeOperationS', { p0: count, p1: this.selectedOpsTargetStatut }),
      I18nService.t('OPS.OPS.changeStatusConfirmTitle')
    );
    if (!ok) return;
    try {
      this.isBulkUpdatingOps = true;
      const ids = Array.from(this.selectedOpIds.values());
      const statutCible = this.selectedOpsTargetStatut;
      const opsModifiees = this.opsParIds(ids);
      const updated = await this.operationBancaireService.bulkUpdateStatut(ids, this.selectedOpsTargetStatut).toPromise();
      const total = ids.length;
      const failed = Math.max(0, total - (updated || 0));
      const msg = I18nService.t('TBL.msg.statutCibleMisesAJour', { p0: this.selectedOpsTargetStatut, p1: updated, p2: total, p3: failed > 0 ? I18nService.t('TBL.msg.echecs', { p0: failed }) : '' });
      this.popupService.showSuccess(msg, I18nService.t('TBL.msg.changementDeStatutBulk'));
      // reset
      this.selectedOpIds.clear();
      this.selectAllOpsOnPage = false;
      this.selectedOpsTargetStatut = '';
      this.isSelectionModeOps = false;
      // reload
      this.loadOperations();
      this.updatePagedReconciliationResults();
      if ((updated || 0) > 0 && /valid/i.test(statutCible)) await this.proposerEmailReconciliation('VALIDE', opsModifiees);
    } catch (e) {
      this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaMiseA'));
    } finally {
      this.isBulkUpdatingOps = false;
    }
  }

  // ----- Notification e-mail au responsable : réconciliation OK, validée ou clôturée -----
  private niveauxConfigCharges = false;

  /** Destinataires configurés (Niveaux de validation) pour le pays ; repli sur la configuration générale. */
  private async destinatairesReconEmail(pays: string): Promise<string[]> {
    if (!this.niveauxConfigCharges) {
      try { await this.niveauxConfigService.loadFromApi().toPromise(); } catch { /* configuration locale */ }
      this.niveauxConfigCharges = true;
    }
    const config = this.niveauxConfigService.getConfigForPaysSync(pays || 'GNL');
    const mails: string[] = [...(config.destinatairesEmail || []), ...(config.copieEmail || [])];
    (config.niveauxTraitement || []).filter(n => n.actif !== false).forEach(n => {
      mails.push(...(n.destinatairesEmail || []), ...(n.copieEmail || []));
    });
    const vus = new Set<string>();
    return mails.map(m => (m || '').trim()).filter(m => {
      const k = m.toLowerCase();
      // Adresses et groupes de diffusion (« groupe:<id> ») configurés
      if ((!m.includes('@') && GroupesMailingService.idGroupe(m) == null) || vus.has(k)) return false;
      vus.add(k);
      return true;
    });
  }

  /** Propose l'envoi d'un e-mail après un passage à OK, une validation ou une clôture. */
  private async proposerEmailReconciliation(evenement: 'OK' | 'VALIDE' | 'CLOTURE', ops: Array<Partial<OperationBancaireDisplay>>, nombre?: number): Promise<void> {
    const lignes = (ops || []).filter(o => !!o);
    const total = nombre ?? lignes.length;
    if (!total) return;
    const libelle = evenement === 'OK' ? 'Réconciliation OK' : evenement === 'VALIDE' ? 'Réconciliation validée' : 'Réconciliation clôturée';
    const paysListe = this.valeursDistinctes(lignes.map(o => { const p = this.getPaysDisplay(o as any); return p === '-' ? '' : p; }));
    const banques = this.valeursDistinctes(lignes.map(o => this.getOperationBanque(o)));
    const pays = paysListe.join(', ') || this.reconPays || '';
    const montant = lignes.reduce((s, o) => s + Math.abs(Number(o.montant) || 0), 0);
    let defaut: string[] = [];
    try { defaut = await this.destinatairesReconEmail(paysListe[0] || this.reconPays || ''); } catch { defaut = []; }

    const groupes = await this.groupesMailingService.lister();
    const parDefaut = GroupesMailingService.separer(defaut);
    const saisie = await this.popupService.showEmailCompose({
      title: I18nService.t('TBL.msg.eMailAuResponsable'),
      intro: I18nService.t('TBL.msg.ligneS', { p0: libelle, p1: total, p2: pays ? ' · ' + pays : '', p3: banques.length ? ' · ' + banques.join(', ') : '' }) +
        I18nService.t('TBL.msg.envoyerUnEMailAuResponsable'),
      to: parDefaut.adresses,
      groupes,
      groupesTo: parDefaut.groupes.filter(id => groupes.some(g => g.id === id)),
      recipientsOnly: true
    });
    if (!saisie) return;
    // Adresses saisies + groupes choisis (« groupe:<id> », développés par le serveur)
    const destinataires = saisie.to;
    if (!destinataires.length) {
      this.popupService.showWarning(I18nService.t('TBL.msg.aucuneAdresseEMailValideAucun'));
      return;
    }
    const details = [
      `Montant total : ${Math.round(montant).toLocaleString('fr-FR')}`,
      ...lignes.slice(0, 50).map(o => `- ${this.getOperationBanque(o) || '-'} | ${o.reference || '-'} | ${Math.round(Math.abs(Number(o.montant) || 0)).toLocaleString('fr-FR')}`),
      ...(lignes.length > 50 ? [`… et ${lignes.length - 50} autre(s) ligne(s)`] : [])
    ].join('\n');
    try {
      const res = await this.operationBancaireService.sendReconciliationEmail({
        evenement, pays, banque: banques.join(', '), nombre: total, details, destinataires, copie: []
      }).toPromise();
      this.popupService.showSuccess(I18nService.t('TBL.msg.eMailEnvoyeADestinataireS', { p0: res?.envoyes ?? destinataires.length }), I18nService.t('TBL.msg.eMailAuResponsable'));
    } catch (e) {
      console.error('Erreur envoi e-mail réconciliation bancaire', e);
      this.popupService.showError(I18nService.t('ETA.mail.sendFailed'), I18nService.t('TBL.msg.eMailAuResponsable'));
    }
  }

  private opsParIds(ids: number[]): OperationBancaireDisplay[] {
    const set = new Set(ids);
    return (this.operations || []).filter(o => o.id != null && set.has(o.id as number) && o.source !== 'generale');
  }

  /** Clôture les lignes sélectionnées : traitement « Niveau Group » → « Terminé », statut inchangé. */
  async cloturerSelection(source: 'ops' | 'main') {
    const sel = source === 'ops' ? this.selectedOpIds : this.selectedMainOpIds;
    if (!sel.size) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    const ok = await this.popupService.showConfirm(
      I18nService.t('TBL.msg.cloturerOperationSSeulesLesLignes', { p0: sel.size }),
      I18nService.t('TBL.msg.confirmationDeCloture')
    );
    if (!ok) return;
    const ids = Array.from(sel.values());
    // Seules les lignes au niveau groupe sont réellement clôturées
    const opsCloturees = this.opsParIds(ids).filter(o => o.traitement === 'Niveau Group');
    try {
      if (source === 'ops') this.isBulkUpdatingOps = true; else this.isBulkUpdatingMain = true;
      const done = (await this.operationBancaireService.bulkCloturer(ids).toPromise()) || 0;
      const ignorees = Math.max(0, ids.length - done);
      this.popupService.showSuccess(
        I18nService.t('TBL.msg.cloturees', { p0: done, p1: ids.length, p2: ignorees > 0 ? I18nService.t('TBL.msg.ignoreesPasAuNiveauGroupe', { p0: ignorees }) : '' }),
        I18nService.t('BQ.audit.cloture')
      );
      sel.clear();
      if (source === 'ops') { this.selectAllOpsOnPage = false; this.isSelectionModeOps = false; }
      else { this.selectAllMainOnPage = false; this.isSelectionModeMain = false; }
      this.loadOperations();
      if (source === 'ops') this.updatePagedReconciliationResults();
      if (done > 0) await this.proposerEmailReconciliation('CLOTURE', opsCloturees, done);
    } catch (e) {
      this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaCloture'), I18nService.t('TBL.statutErreur'));
    } finally {
      this.isBulkUpdatingOps = false; this.isBulkUpdatingMain = false;
    }
  }

  // Sélection multiple sur la liste principale (hors réconciliation)
  isSelectionModeMain = false;
  selectedMainOpIds: Set<number> = new Set<number>();
  selectAllMainOnPage = false;
  isBulkUpdatingMain = false;
  selectedMainTargetStatut: string = '';

  toggleSelectionModeMain() {
    this.isSelectionModeMain = !this.isSelectionModeMain;
    if (!this.isSelectionModeMain) {
      this.selectedMainOpIds.clear();
      this.selectAllMainOnPage = false;
      this.selectedMainTargetStatut = '';
    }
  }

  isMainOpSelected(op: OperationBancaireDisplay): boolean {
    return !!op && typeof (op as any).id === 'number' && this.selectedMainOpIds.has((op as any).id);
  }

  toggleMainOpSelection(op: OperationBancaireDisplay) {
    const id = (op as any).id as number | undefined;
    if (typeof id !== 'number') return;
    if (this.selectedMainOpIds.has(id)) this.selectedMainOpIds.delete(id); else this.selectedMainOpIds.add(id);
  }

  /** Toutes les lignes (toutes pages, filtres appliqués) portant un identifiant. */
  private get allMainSelectableOps(): OperationBancaireDisplay[] {
    return (this.filteredOperations || []).filter(op => typeof (op as any).id === 'number');
  }

  get allMainSelected(): boolean {
    const all = this.allMainSelectableOps;
    return all.length > 0 && all.every(op => this.selectedMainOpIds.has((op as any).id));
  }

  toggleSelectAllMainHeader() {
    const all = this.allMainSelectableOps;
    if (this.allMainSelected) {
      all.forEach(op => this.selectedMainOpIds.delete((op as any).id));
    } else {
      all.forEach(op => this.selectedMainOpIds.add((op as any).id));
    }
    this.selectAllMainOnPage = this.allMainSelected;
  }

  deselectAllMain() {
    this.selectedMainOpIds.clear();
    this.selectAllMainOnPage = false;
  }

  get hasSelectedMainOps(): boolean { return this.selectedMainOpIds.size > 0; }

  async bulkChangeSelectedMainStatus() {
    if (!this.hasSelectedMainOps) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    if (!this.selectedMainTargetStatut) { this.popupService.showWarning(I18nService.t('TBL.msg.choisissezUnStatutCible')); return; }
    const count = this.selectedMainOpIds.size;
    const ok = await this.popupService.showConfirm(
      I18nService.t('TBL.msg.changerLeStatutDeOperationS', { p0: count, p1: this.selectedMainTargetStatut }),
      I18nService.t('OPS.OPS.changeStatusConfirmTitle')
    );
    if (!ok) return;
    try {
      this.isBulkUpdatingMain = true;
      const ids = Array.from(this.selectedMainOpIds.values());
      const statutCible = this.selectedMainTargetStatut;
      const opsModifiees = this.opsParIds(ids);
      const updated = await this.operationBancaireService.bulkUpdateStatut(ids, this.selectedMainTargetStatut).toPromise();
      const total = ids.length;
      const failed = Math.max(0, total - (updated || 0));
      const msg = I18nService.t('TBL.msg.statutCibleMisesAJour', { p0: this.selectedMainTargetStatut, p1: updated, p2: total, p3: failed > 0 ? I18nService.t('TBL.msg.echecs', { p0: failed }) : '' });
      this.popupService.showSuccess(msg, I18nService.t('TBL.msg.changementDeStatutBulk'));
      // reset + reload
      this.selectedMainOpIds.clear();
      this.selectAllMainOnPage = false;
      this.selectedMainTargetStatut = '';
      this.isSelectionModeMain = false;
      this.loadOperations();
      if ((updated || 0) > 0 && /valid/i.test(statutCible)) await this.proposerEmailReconciliation('VALIDE', opsModifiees);
    } catch (e) {
      this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaMiseA2'), I18nService.t('TBL.statutErreur'));
    } finally {
      this.isBulkUpdatingMain = false;
    }
  }

  isBulkDeletingMain = false;

  async bulkDeleteSelectedMainOps() {
    if (!this.hasSelectedMainOps) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    // Lignes affichées (liste filtrée) dont l'identifiant est coché, comme le montre la sélection à l'écran.
    const targets = (this.filteredOperations || []).filter(op => this.isMainOpSelected(op));
    if (!targets.length) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    const ok = await this.popupService.showConfirmDialog(
      I18nService.t('TBL.msg.supprimerOperationSBancaireSCette', { p0: targets.length }),
      I18nService.t('APM.confirmDeleteTitle')
    );
    if (!ok) return;
    this.isBulkDeletingMain = true;
    let deleted = 0;
    try {
      for (const op of targets) {
        try {
          // Chaque ligne est supprimée dans sa propre table (identifiants possiblement confondus).
          const success = await firstValueFrom(
            op.source === 'generale'
              ? this.operationService.deleteOperation(op.id)
              : this.operationBancaireService.deleteOperationBancaire(op.id)
          );
          if (success) {
            deleted++;
            this.selectedMainOpIds.delete(op.id);
          }
        } catch { /* l'échec est compté ci-dessous */ }
      }
    } finally {
      this.isBulkDeletingMain = false;
    }
    const failed = targets.length - deleted;
    if (failed > 0) {
      this.popupService.showError(I18nService.t('TBL.msg.operationSSupprimeeSEchecS', { p0: deleted, p1: targets.length, p2: failed }));
    } else {
      this.popupService.showSuccess(I18nService.t('TBL.msg.operationSBancaireSSupprimeeS', { p0: deleted }));
      this.selectedMainOpIds.clear();
      this.selectAllMainOnPage = false;
      this.isSelectionModeMain = false;
    }
    this.loadOperations();
    this.loadDashboardStats(false);
  }

  // Sélection multiple sur le relevé bancaire
  isSelectionModeReleve = false;
  selectedReleveIds: Set<number> = new Set<number>();
  isBulkDeletingReleve = false;

  get hasSelectedReleve(): boolean { return this.selectedReleveIds.size > 0; }

  get allReleveOnPageSelected(): boolean {
    const all = (this.filteredReleveRowsForImport || []).filter(r => typeof r.id === 'number');
    return all.length > 0 && all.every(r => this.selectedReleveIds.has(r.id as number));
  }

  toggleSelectionModeReleve() {
    this.isSelectionModeReleve = !this.isSelectionModeReleve;
    if (!this.isSelectionModeReleve) this.selectedReleveIds.clear();
  }

  isReleveSelected(r: ReleveBancaireRow): boolean {
    return typeof r.id === 'number' && this.selectedReleveIds.has(r.id);
  }

  toggleReleveSelection(r: ReleveBancaireRow) {
    if (typeof r.id !== 'number') return;
    if (this.selectedReleveIds.has(r.id)) this.selectedReleveIds.delete(r.id); else this.selectedReleveIds.add(r.id);
  }

  /** Sélectionne / désélectionne toutes les lignes filtrées, sur toutes les pages. */
  toggleSelectAllReleveHeader() {
    const all = this.allReleveOnPageSelected;
    (this.filteredReleveRowsForImport || []).forEach(r => {
      if (typeof r.id !== 'number') return;
      if (all) this.selectedReleveIds.delete(r.id); else this.selectedReleveIds.add(r.id);
    });
  }

  deselectAllReleve() { this.selectedReleveIds.clear(); }

  // ----- Commentaire en masse sur les lignes sélectionnées (opérations, liste principale, relevé) -----
  bulkCommentDraft: Record<'ops' | 'main' | 'releve', string> = { ops: '', main: '', releve: '' };
  isBulkCommenting = false;

  /** Met le même commentaire (vide = effacement) sur toutes les lignes sélectionnées. */
  async bulkCommentSelection(source: 'ops' | 'main' | 'releve') {
    const commentaire = (this.bulkCommentDraft[source] || '').trim();
    const sel = source === 'ops' ? this.selectedOpIds : source === 'main' ? this.selectedMainOpIds : this.selectedReleveIds;
    if (!sel.size) { this.popupService.showWarning(I18nService.t('OPS.noSelection')); return; }
    // Seules les opérations bancaires portent un commentaire (pas les opérations générales)
    const targets = source === 'releve'
      ? Array.from(sel.values())
      : this.opsParIds(Array.from(sel.values())).map(o => o.id as number);
    if (!targets.length) { this.popupService.showWarning(I18nService.t('BQ.bulkCommentAucuneLigne')); return; }
    const ok = await this.popupService.showConfirm(
      commentaire
        ? I18nService.t('BQ.bulkCommentConfirm', { p0: commentaire, p1: targets.length })
        : I18nService.t('BQ.bulkCommentEffacerConfirm', { p0: targets.length }),
      I18nService.t('BQ.bulkCommentTitre')
    );
    if (!ok) return;
    this.isBulkCommenting = true;
    const faits = new Set<number>();
    try {
      for (let i = 0; i < targets.length; i += 10) {
        const lot = targets.slice(i, i + 10);
        const resultats = await Promise.all(lot.map(id => firstValueFrom<unknown>(
          source === 'releve'
            ? this.releveService.updateCommentaire(id, commentaire)
            : this.operationBancaireService.updateOperationBancaire(id, { commentaire })
        ).then(() => id, () => null)));
        resultats.forEach(id => { if (id != null) faits.add(id); });
      }
    } finally {
      this.isBulkCommenting = false;
    }
    if (source === 'releve') {
      [this.releveAllRows, this.releveRows].forEach(list =>
        (list || []).filter(r => r.id != null && faits.has(r.id)).forEach(r => { r.commentaire = commentaire; }));
    } else {
      [this.operations, this.filteredOperations, this.pagedOperations].forEach(list =>
        (list || []).filter(o => o.source !== 'generale' && faits.has(o.id as number)).forEach(o => { o.commentaire = commentaire; }));
    }
    this.refreshCommentCorrespondances();
    const echecs = targets.length - faits.size;
    if (echecs > 0) {
      this.popupService.showError(I18nService.t('BQ.bulkCommentPartiel', { p0: faits.size, p1: targets.length, p2: echecs }));
    } else {
      this.popupService.showSuccess(I18nService.t('BQ.bulkCommentOk', { p0: faits.size }));
      this.bulkCommentDraft[source] = '';
    }
  }

  // ----- Dossiers liés : opérations + relevés d'une même opération métier (appro, frais, remboursement…) -----
  @ViewChild(BanqueDossierLieComponent) dossiersLies?: BanqueDossierLieComponent;
  readonly dossierLieService = inject(BanqueDossierLieService);
  /** Paires du résultat de réconciliation cochées pour être liées en dossier. */
  selectedResultPairKeys = new Set<string>();

  /** Dossier auquel appartient une ligne (badge cliquable dans les tableaux). */
  dossierDe(type: DossierTypeLigne, id: number | null | undefined): DossierResume | null {
    return this.dossierLieService.dossierOf(type, id);
  }

  ouvrirDossier(d: DossierResume | null, event?: Event): void {
    event?.stopPropagation();
    if (d) this.dossiersLies?.openDetail(d.id);
  }

  ouvrirListeDossiers(): void {
    this.dossiersLies?.openList();
  }

  toggleResultPairSelection(p: ReconResultPair): void {
    if (this.selectedResultPairKeys.has(p.key)) this.selectedResultPairKeys.delete(p.key); else this.selectedResultPairKeys.add(p.key);
  }

  get allPagedResultPairsSelected(): boolean {
    const page = this.pagedReconResultPairs;
    return page.length > 0 && page.every(p => this.selectedResultPairKeys.has(p.key));
  }

  toggleAllPagedResultPairs(): void {
    const all = this.allPagedResultPairsSelected;
    this.pagedReconResultPairs.forEach(p => all ? this.selectedResultPairKeys.delete(p.key) : this.selectedResultPairKeys.add(p.key));
  }

  /** Nombre de lignes sélectionnées (toutes vues confondues) qui seront proposées dans le dossier. */
  get nbLignesALier(): number {
    return this.candidatsDossier().length;
  }

  /**
   * Ouvre la création d'un dossier lié avec toutes les lignes sélectionnées : paires du résultat de
   * réconciliation (opération + relevé en face), opérations (réconciliation et liste principale) et relevés.
   */
  lierSelectionEnDossier(): void {
    const candidats = this.candidatsDossier();
    if (!candidats.length) { this.popupService.showWarning(I18nService.t('BQDL.aucuneSelection')); return; }
    this.dossiersLies?.openEditor(candidats);
  }

  private candidatsDossier(): DossierCandidat[] {
    const res: DossierCandidat[] = [];
    (this.reconResultPairs || []).filter(p => this.selectedResultPairKeys.has(p.key)).forEach(p => {
      const opId = p.op && p.op.source !== 'generale' ? (p.op.id as number) : null;
      if (opId != null) res.push({ typeLigne: 'OPERATION', op: p.op as any, pairOpId: opId });
      if (p.opLiee?.id != null && p.opLiee.source !== 'generale') res.push({ typeLigne: 'OPERATION', op: p.opLiee as any });
      if (p.rev?.id != null) res.push({ typeLigne: 'RELEVE', rev: p.rev, pairOpId: opId });
    });
    const opIds = new Set<number>([...this.selectedOpIds, ...this.selectedMainOpIds]);
    this.opsParIds(Array.from(opIds)).forEach(op => res.push({ typeLigne: 'OPERATION', op: op as any }));
    if (this.selectedReleveIds.size) {
      const revById = new Map<number, ReleveBancaireRow>();
      [...(this.releveAllRows || []), ...(this.releveRows || [])].forEach(r => { if (r.id != null) revById.set(r.id, r); });
      this.selectedReleveIds.forEach(id => { const r = revById.get(id); if (r) res.push({ typeLigne: 'RELEVE', rev: r }); });
    }
    const vus = new Set<string>();
    return res.filter(c => {
      const k = `${c.typeLigne}:${c.typeLigne === 'OPERATION' ? c.op?.id : c.rev?.id}`;
      if (vus.has(k)) return false;
      vus.add(k);
      return true;
    });
  }

  onDossiersLiesChanged(): void {
    this.selectedResultPairKeys.clear();
  }

  async bulkDeleteSelectedReleve() {
    if (!this.hasSelectedReleve) { this.popupService.showWarning(I18nService.t('TBL.msg.aucuneLigneDeReleveSelectionnee')); return; }
    const ids = Array.from(this.selectedReleveIds.values());
    const ok = await this.popupService.showConfirmDialog(
      I18nService.t('TBL.msg.supprimerLigneSDeReleveCette', { p0: ids.length }),
      I18nService.t('APM.confirmDeleteTitle')
    );
    if (!ok) return;
    this.isBulkDeletingReleve = true;
    let deleted = 0;
    try {
      for (const id of ids) {
        try {
          await firstValueFrom(this.releveService.delete(id));
          deleted++;
          this.selectedReleveIds.delete(id);
        } catch { /* l'échec est compté ci-dessous */ }
      }
    } finally {
      this.isBulkDeletingReleve = false;
    }
    const failed = ids.length - deleted;
    if (failed > 0) {
      this.popupService.showError(I18nService.t('TBL.msg.ligneSSupprimeeSEchecS', { p0: deleted, p1: ids.length, p2: failed }));
    } else {
      this.popupService.showSuccess(I18nService.t('TBL.msg.ligneSDeReleveSupprimeeS', { p0: deleted }));
      this.isSelectionModeReleve = false;
    }
    this.loadLatestReleveBatch();
  }

  // Sélection multiple sur le suivi compense OP
  isSelectionModeSuivi = false;
  selectedSuiviIds: Set<number> = new Set<number>();
  isBulkDeletingSuivi = false;

  get hasSelectedSuivi(): boolean { return this.selectedSuiviIds.size > 0; }

  get allSuiviOnPageSelected(): boolean {
    const all = (this.filteredSuiviCompenseRows || []).filter(r => typeof r.id === 'number');
    return all.length > 0 && all.every(r => this.selectedSuiviIds.has(r.id as number));
  }

  toggleSelectionModeSuivi() {
    this.isSelectionModeSuivi = !this.isSelectionModeSuivi;
    if (!this.isSelectionModeSuivi) this.selectedSuiviIds.clear();
  }

  isSuiviSelected(r: SuiviCompenseOp): boolean {
    return typeof r.id === 'number' && this.selectedSuiviIds.has(r.id);
  }

  toggleSuiviSelection(r: SuiviCompenseOp) {
    if (typeof r.id !== 'number') return;
    if (this.selectedSuiviIds.has(r.id)) this.selectedSuiviIds.delete(r.id); else this.selectedSuiviIds.add(r.id);
  }

  /** Sélectionne / désélectionne toutes les lignes filtrées, sur toutes les pages. */
  toggleSelectAllSuiviHeader() {
    const all = this.allSuiviOnPageSelected;
    (this.filteredSuiviCompenseRows || []).forEach(r => {
      if (typeof r.id !== 'number') return;
      if (all) this.selectedSuiviIds.delete(r.id); else this.selectedSuiviIds.add(r.id);
    });
  }

  deselectAllSuivi() { this.selectedSuiviIds.clear(); }

  async bulkDeleteSelectedSuivi() {
    if (!this.hasSelectedSuivi) { this.popupService.showWarning(I18nService.t('TBL.msg.aucuneLigneDuSuiviCompenseSelectionnee')); return; }
    const ids = Array.from(this.selectedSuiviIds.values());
    const ok = await this.popupService.showConfirmDialog(
      I18nService.t('TBL.msg.supprimerLigneSDuSuiviCompense', { p0: ids.length }),
      'Confirmation'
    );
    if (!ok) return;
    this.isBulkDeletingSuivi = true;
    let deleted = 0;
    try {
      for (const id of ids) {
        try {
          await firstValueFrom(this.suiviCompenseService.delete(id));
          deleted++;
          this.selectedSuiviIds.delete(id);
        } catch { /* l'échec est compté ci-dessous */ }
      }
    } finally {
      this.isBulkDeletingSuivi = false;
    }
    const failed = ids.length - deleted;
    if (failed > 0) {
      this.popupService.showError(I18nService.t('TBL.msg.ligneSSupprimeeSEchecS', { p0: deleted, p1: ids.length, p2: failed }));
    } else {
      this.popupService.showSuccess(I18nService.t('TBL.msg.ligneSDuSuiviCompenseSupprimee', { p0: deleted }));
      this.isSelectionModeSuivi = false;
    }
    this.loadSuiviCompense();
  }

  // Filtres Statut Réconciliation (UI)
  reconStatusFilter: '' | 'OK' | 'KO' = '';
  releveStatusFilter: '' | 'OK' | 'KO' = '';
  operationsReconStatusFilter: '' | 'En cours' | 'OK' | 'Clôturé' = '';

  private loadReconOkKeys() {
    try {
      const raw = localStorage.getItem('recon.ok.keys');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) this.reconOkKeySet = new Set(arr as string[]);
      }
    } catch {}
  }

  private saveReconOkKeys() {
    try {
      localStorage.setItem('recon.ok.keys', JSON.stringify(Array.from(this.reconOkKeySet)));
    } catch {}
  }

  // Vérifie s'il existe une clé marquée OK définitif correspondant à une clé de base (sans index)
  private hasOkByBase(baseKey: string): boolean {
    try {
      const target = this.toBaseReconKey(baseKey);
      for (const k of Array.from(this.reconOkKeySet)) {
        if (this.toBaseReconKey(k) === target) return true;
      }
    } catch {}
    return false;
  }

  private applyOkStatusesToOpAndRev() {
    try {
      const keyToOp: Record<string, any> = (this as any).keyToOp || {};
      const keyToRev: Record<string, any> = (this as any).keyToRev || {};
      // 1) Appliquer les OK définitifs
      this.reconOkKeySet.forEach(k => {
        const op = keyToOp[k];
        if (op && op.id !== undefined) this.opStatusOverrides[String(op.id)] = 'OK';
        const rev = keyToRev[k];
        if (rev && rev.id !== undefined) this.releveStatusOverrides[String(rev.id)] = 'OK';
      });
      // 2) Appliquer les statuts persistés (OK/KO) issus du backend
      Object.entries(this.reconStatusOverrides || {}).forEach(([k, v]) => {
        const status = v === 'OK' ? 'OK' : 'KO';
        const op = keyToOp[k];
        if (op && op.id !== undefined) this.opStatusOverrides[String(op.id)] = status;
        const rev = keyToRev[k];
        if (rev && rev.id !== undefined) this.releveStatusOverrides[String(rev.id)] = status;
      });
    } catch {}
  }

  // Liste des OK définitifs (popup)
  openOkList() {
    this.showOkListPopup = true;
    this.loadOkKeysList();
  }

  closeOkList() {
    this.showOkListPopup = false;
  }

  private loadOkKeysList() {
    this.okListLoading = true;
    this.operationApi.getOkKeys('BANQUE').subscribe({
      next: (keys) => {
        this.okKeysList = Array.isArray(keys) ? keys.slice().sort() : [];
        this.okListLoading = false;
      },
      error: () => {
        this.okKeysList = [];
        this.okListLoading = false;
      }
    });
  }

  unmarkOkFromList(key: string) {
    if (!key) return;
    this.operationApi.unmarkOk(key).subscribe({
      next: () => {
        this.reconOkKeySet.delete(key);
        this.saveReconOkKeys();
        this.okKeysList = this.okKeysList.filter(k => k !== key);
        this.updatePagedReconciliationResults();
      },
      error: () => {
        this.reconOkKeySet.delete(key);
        this.saveReconOkKeys();
        this.okKeysList = this.okKeysList.filter(k => k !== key);
        this.updatePagedReconciliationResults();
      }
    });
  }

  markAsOkPermanentByKey(key?: string) {
    if (!key) return;
    this.operationApi.markOk(key).subscribe({
      next: () => {
        this.reconOkKeySet.add(key);
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        try { this.operationApi.saveReconStatus(key, 'OK').subscribe(); } catch {}
        this.updateEntityStatusesForKey(key, 'OK');
        this.updatePagedReconciliationResults();
        this.proposerEmailReconciliation('OK', this.opsParCles([key]), 1);
        // Persister reconStatus sur opération et relevé si connus
        // Persistance côté base au niveau des résultats seulement (clé mark-ok déjà enregistrée)
      },
      error: () => {
        this.reconOkKeySet.add(key);
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        try { this.operationApi.saveReconStatus(key, 'OK').subscribe(); } catch {}
        this.updateEntityStatusesForKey(key, 'OK');
        this.updatePagedReconciliationResults();
        // Persistance côté base au niveau des résultats seulement (clé mark-ok déjà enregistrée)
      }
    });
  }

  unmarkOkByKey(key?: string) {
    if (!key) return;
    this.operationApi.unmarkOk(key).subscribe({
      next: () => {
        this.reconOkKeySet.delete(key);
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        this.updatePagedReconciliationResults();
      },
      error: () => {
        this.reconOkKeySet.delete(key);
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        this.updatePagedReconciliationResults();
      }
    });
  }

  // Statuts pour tableau Opérations (indexés par id)
  private opStatusOverrides: Record<string, 'OK' | 'KO'> = {};
  
  getTraitementClass(traitement?: string): string {
    if (!traitement) return 'badge-traitement-empty';
    switch (traitement) {
      case 'Niveau reconciliation':
        return 'badge-traitement-support';
      case 'Niveau Group':
        return 'badge-traitement-group';
      case 'Terminé':
        return 'badge-traitement-termine';
      default:
        return 'badge-traitement-default';
    }
  }

  /** Un traitement « Terminé » n'est modifiable que par un administrateur. */
  canEditTraitement(operation: OperationBancaireDisplay): boolean {
    return operation.traitement !== 'Terminé' || this.appState.isAdmin();
  }

  startEditTraitement(operation: OperationBancaireDisplay) {
    if (!this.canEditTraitement(operation)) {
      this.popupService.showWarning(I18nService.t('TBL.msg.seulUnAdministrateurPeutModifierLe'));
      return;
    }
    this.editingOperation = operation;
  }

  stopEditTraitement() {
    this.editingOperation = null;
  }

  onTraitementChange(operation: OperationBancaireDisplay) {
    if (!operation.id) return;
    
    const updateData = {
      traitement: operation.traitement || undefined
    };
    
    this.operationBancaireService.updateOperationBancaire(operation.id, updateData).subscribe({
      next: (updatedOperation) => {
        console.log('Traitement mis à jour avec succès');
        // Mettre à jour l'opération dans la liste
        const index = this.operations.findIndex(op => op.id === operation.id);
        if (index !== -1) {
          this.operations[index].traitement = updatedOperation.traitement;
        }
        const filteredIndex = this.filteredOperations.findIndex(op => op.id === operation.id);
        if (filteredIndex !== -1) {
          this.filteredOperations[filteredIndex].traitement = updatedOperation.traitement;
        }
        this.stopEditTraitement();
      },
      error: (err) => {
        console.error('Erreur lors de la mise à jour du traitement', err);
        if (err && err.status === 403) {
          this.popupService.showError(I18nService.t('TBL.msg.seulUnAdministrateurPeutModifierLe2'));
        }
        // Restaurer la valeur précédente en cas d'erreur
        const originalOp = this.operations.find(op => op.id === operation.id);
        if (originalOp) {
          operation.traitement = originalOp.traitement;
        }
      }
    });
  }
  
  /**
   * Statut réconciliation du tableau des opérations, dérivé du niveau de traitement :
   * Niveau reconciliation (ou vide) => En cours ; Niveau Group => OK ; Terminé => Validé.
   */
  getOperationNiveauStatus(op: OperationBancaireDisplay): 'En cours' | 'OK' | 'Clôturé' {
    switch (op && op.traitement) {
      case 'Niveau Group': return 'OK';
      case 'Terminé': return 'Clôturé';
      default: return 'En cours';
    }
  }

  getOperationNiveauStatusClass(op: OperationBancaireDisplay): string {
    switch (this.getOperationNiveauStatus(op)) {
      case 'OK': return 'status-ok';
      case 'Clôturé': return 'status-valide';
      default: return 'status-en-cours';
    }
  }

  getOperationReconStatus(op: OperationBancaireDisplay): 'OK' | 'KO' {
    const key = op && (op as any).id !== undefined ? String((op as any).id) : '';
    // 1) override direct par id
    const direct = key ? this.opStatusOverrides[key] : undefined;
    if (direct) return direct;
    // 2) priorité aux OK définitifs par base
    const base = this.buildBaseReconKeyForOperation(op);
    if (this.hasOkByBase(base)) {
      try { console.debug('[RECON][DBG][OP] OK via OK-def base', { id: (op as any).id, base }); } catch {}
      return 'OK';
    }
    // 3) fallback: statuts persistés
    const status = this.reconStatusBaseOverrides[base] || 'KO';
    try { console.debug('[RECON][DBG][OP] status via persisted map/base', { id: (op as any).id, base, status }); } catch {}
    return status;
  }
  // Désactivé: la modification doit se faire uniquement dans Correspondances
  toggleOperationReconStatus(op: OperationBancaireDisplay) { return; }

  // Statuts pour tableau Relevé (indexés par id)
  private releveStatusOverrides: Record<string, 'OK' | 'KO'> = {};
  getReleveReconStatus(row: ReleveBancaireRow): 'OK' | 'KO' {
    const key = row && (row as any).id !== undefined ? String((row as any).id) : '';
    // 1) override direct par id
    const direct = key ? this.releveStatusOverrides[key] : undefined;
    if (direct) return direct;
    // 2) priorité aux OK définitifs par base (date valeur puis date comptable)
    const base = this.buildBaseReconKeyForReleve(row);
    if (this.hasOkByBase(base)) { try { console.debug('[RECON][DBG][RV] OK via OK-def baseValue', { id: (row as any).id, base }); } catch {} return 'OK'; }
    const altBase = this.buildBaseReconKeyForReleveUsingDateComptable(row);
    if (this.hasOkByBase(altBase)) { try { console.debug('[RECON][DBG][RV] OK via OK-def baseComptable', { id: (row as any).id, altBase }); } catch {} return 'OK'; }
    // 3) fallback via statuts persistés
    const status = this.reconStatusBaseOverrides[base];
    if (status) { try { console.debug('[RECON][DBG][RV] status via persisted baseValue', { id: (row as any).id, base, status }); } catch {} return status; }
    const altStatus = this.reconStatusBaseOverrides[altBase] || 'KO';
    try { console.debug('[RECON][DBG][RV] status via persisted baseComptable', { id: (row as any).id, altBase, status: altStatus }); } catch {}
    return altStatus;
    }
  // Désactivé: la modification doit se faire uniquement dans Correspondances
  toggleReleveReconStatus(row: ReleveBancaireRow) { return; }

  private releveToOpCache: { ops: any; opsLen: number; revs: any; revsLen: number; map: Map<number, OperationBancaireDisplay> } | null = null;

  /**
   * Index (id de relevé → opération) calculé sur toutes les opérations et tous les relevés, avec les
   * règles de la réconciliation : référence retrouvée dans le libellé, puis clé date + montant + banque
   * + sens (indexée, donc une opération ne correspond qu'à une seule ligne de relevé).
   */
  private getReleveToOpIndex(): Map<number, OperationBancaireDisplay> {
    const ops = this.operations || [];
    const revs = this.releveAllRows || [];
    const c = this.releveToOpCache;
    if (c && c.ops === ops && c.opsLen === ops.length && c.revs === revs && c.revsLen === revs.length) {
      return c.map;
    }
    const map = new Map<number, OperationBancaireDisplay>();
    try {
      const opsWithKey = this.buildKeysWithIndexes(ops, (op) => ({
        date: this.normalizeDateToYmd(op.dateOperation),
        montantAbs: Math.abs(op.montant || 0),
        banque: this.getOperationBanque(op).toUpperCase(),
        sens: this.determineOperationSens(op as OperationBancaireDisplay)
      }));
      const opIndex = new Map<any, number>();
      opsWithKey.forEach((o, i) => opIndex.set(o, i));

      // Étape 1 : référence de l'opération retrouvée dans le libellé du relevé
      const refMatches = this.matchOperationsByReference(opsWithKey as any, revs);
      const reservedKeys = new Set<string>();
      const refMatchedReleves = new Set<ReleveBancaireRow>();
      refMatches.forEach((row, op) => {
        reservedKeys.add(op.key);
        refMatchedReleves.add(row);
        const i = opIndex.get(op);
        if (row.id != null && i !== undefined) map.set(row.id, ops[i]);
      });

      // Étape 2 : clé date + montant + banque + sens pour les relevés restants
      const opByKey = new Map<string, OperationBancaireDisplay>();
      opsWithKey.forEach((o, i) => opByKey.set(o.key, ops[i]));
      const revRemaining = revs.filter(r => !refMatchedReleves.has(r));
      this.buildKeysWithIndexes(revRemaining, (r) => {
        const dateToUse = r.dateValeur ? r.dateValeur : r.dateComptable;
        const debit = r.debit || 0;
        return {
          date: this.normalizeDateToYmd(dateToUse as any),
          montantAbs: debit > 0 ? Math.abs(debit) : Math.abs(r.credit || (r.montant || 0)),
          banque: ((r.banque || '').trim() || '').toUpperCase(),
          sens: (debit > 0 ? 'debit' : 'credit') as 'debit' | 'credit'
        };
      }, reservedKeys).forEach(r => {
        const op = opByKey.get(r.key);
        if (op && r.id != null && !map.has(r.id)) map.set(r.id, op);
      });
    } catch (e) {
      try { console.warn('[RECON] index relevé → opération impossible', e); } catch {}
    }
    this.releveToOpCache = { ops, opsLen: ops.length, revs, revsLen: revs.length, map };
    return map;
  }

  /** Opération rapprochée d'une ligne de relevé (rattachement manuel complet, sinon règles de réconciliation). */
  private findMatchedOperationForReleve(row: ReleveBancaireRow): OperationBancaireDisplay | undefined {
    if (!row || row.id == null) return undefined;
    const group = (this.reconGroups || []).find(g => g.statut === 'COMPLET' && g.releves.some(r => r.id === row.id));
    if (group) {
      return (this.operations || []).find(o => o.id === group.op.id && o.source === group.op.source) || group.op;
    }
    return this.getReleveToOpIndex().get(row.id);
  }

  /**
   * Statut réconciliation affiché sur le relevé : pour une ligne rapprochée d'une opération,
   * il prend la même valeur que l'opération (En cours / OK / Clôturé). Sinon OK/KO habituel.
   */
  getReleveNiveauStatus(row: ReleveBancaireRow): 'En cours' | 'OK' | 'Clôturé' | 'KO' {
    const base = this.getReleveReconStatus(row);
    try {
      const op = this.findMatchedOperationForReleve(row);
      if (op) {
        const niveau = this.getOperationNiveauStatus(op);
        // OK définitif posé sur la correspondance alors que l'opération n'a pas encore changé de niveau
        return base === 'OK' && niveau === 'En cours' ? 'OK' : niveau;
      }
    } catch {}
    return base;
  }

  getReconStatusByKey(key: string | undefined, defaultStatus: 'OK' | 'KO'): 'OK' | 'KO' {
    if (!key) return defaultStatus;
    // Priorité: si la base de cette clé est marquée OK définitif, retourner OK
    try { const baseKey = this.toBaseReconKey(key); if (this.hasOkByBase(baseKey)) { try { console.debug('[RECON][DBG][KEY] OK via OK-def base', { key, baseKey }); } catch {} return 'OK'; } } catch {}
    const direct = this.reconStatusOverrides[key];
    if (direct) return direct;
    // fallback: utiliser la clé de base (sans le suffixe numérique)
    const baseKey = this.toBaseReconKey(key);
    const status = this.reconStatusBaseOverrides[baseKey] || defaultStatus;
    try { console.debug('[RECON][DBG][KEY] status via persisted/base', { key, baseKey, status }); } catch {}
    return status;
  }

  private toBaseReconKey(key: string): string {
    // format: yyyymmdd<montant><BANQUE><debit|credit><index>
    // on retire les chiffres de fin après debit/credit
    const m = key.match(/(debit|credit)\d+$/i);
    if (!m) return key;
    return key.replace(/(debit|credit)\d+$/i, (s) => s.replace(/\d+$/, ''));
  }

  /**
   * Banque retenue pour une opération : la banque corrigée est prioritaire ; dès qu'elle est renseignée,
   * la colonne banque n'est plus considérée (clé de réconciliation, filtres, recherche, tri).
   */
  getOperationBanque(op: { bo?: string | null; banqueCorrigee?: string | null } | null | undefined): string {
    const corrigee = (op?.banqueCorrigee || '').trim();
    return corrigee || (op?.bo || '').trim();
  }

  // Dériver une clé de base pour une opération, sans index en fin
  private buildBaseReconKeyForOperation(op: OperationBancaireDisplay): string {
    const date = this.normalizeDateToYmd(op.dateOperation);
    const montantAbs = Math.abs(op.montant || 0);
    const banque = BanqueComponent.compactBanque(this.getOperationBanque(op));
    const sens = this.determineOperationSens(op as OperationBancaireDisplay); // 'debit' | 'credit'
    const dateNoDash = (date || '').replace(/-/g, '');
    const montantDigits = String(montantAbs).replace(/\D/g, '');
    return `${dateNoDash}${montantDigits}${banque}${sens}`;
  }

  // Dériver une clé de base pour une ligne de relevé, sans index
  private buildBaseReconKeyForReleve(r: ReleveBancaireRow): string {
    const dateRaw: any = r.dateValeur || r.dateComptable || '';
    const date = this.normalizeDateToYmd(dateRaw as any);
    // IMPORTANT: la clé côté relevé doit s'appuyer sur Débit/Crédit (absolu),
    // pas sur le champ Montant éventuel (qui peut inclure des frais ou un signe)
    const debit = (r.debit || 0) > 0 ? Math.abs(r.debit as number) : 0;
    const credit = (r.credit || 0) > 0 ? Math.abs(r.credit as number) : 0;
    const amount = debit > 0 ? debit : (credit > 0 ? credit : 0);
    try { console.debug('[RECON][DBG][RV][BASE] amount used for key', { id: (r as any).id, debit, credit, amount }); } catch {}
    const banque = BanqueComponent.compactBanque(r.banque);
    const sens: 'debit' | 'credit' = (r.debit && r.debit > 0) ? 'debit' : 'credit';
    const dateNoDash = (date || '').replace(/-/g, '');
    const montantDigits = String(amount).replace(/\D/g, '');
    return `${dateNoDash}${montantDigits}${banque}${sens}`;
  }

  // Variante: construire la clé de base en forçant l'utilisation de la date comptable
  private buildBaseReconKeyForReleveUsingDateComptable(r: ReleveBancaireRow): string {
    const date = this.normalizeDateToYmd(r.dateComptable as any);
    const debit = (r.debit || 0) > 0 ? Math.abs(r.debit as number) : 0;
    const credit = (r.credit || 0) > 0 ? Math.abs(r.credit as number) : 0;
    const amount = debit > 0 ? debit : (credit > 0 ? credit : 0);
    try { console.debug('[RECON][DBG][RV][BASE-ALT] amount used for key', { id: (r as any).id, debit, credit, amount }); } catch {}
    const banque = BanqueComponent.compactBanque(r.banque);
    const sens: 'debit' | 'credit' = (r.debit && r.debit > 0) ? 'debit' : 'credit';
    const dateNoDash = (date || '').replace(/-/g, '');
    const montantDigits = String(amount).replace(/\D/g, '');
    return `${dateNoDash}${montantDigits}${banque}${sens}`;
  }

  toggleReconStatusByKey(key: string | undefined, defaultStatus: 'OK' | 'KO') {
    if (!key) return;
    const current = this.getReconStatusByKey(key, defaultStatus);
    const next: 'OK' | 'KO' = current === 'OK' ? 'KO' : 'OK';
    console.log('[RECON] toggle status', { key, current, next, defaultStatus });
    // Ne stocker que si différent du défaut
    if (next === defaultStatus) {
      delete this.reconStatusOverrides[key];
    } else {
      this.reconStatusOverrides[key] = next;
    }
    // Propager aux tableaux Op/Relevé si présents
    const opAny: any = (this as any).keyToOp && (this as any).keyToOp[key];
    if (opAny && opAny.id !== undefined) {
      const opId = String(opAny.id);
      this.opStatusOverrides[opId] = next;
    }
    const revAny: any = (this as any).keyToRev && (this as any).keyToRev[key];
    if (revAny && revAny.id !== undefined) {
      const revId = String(revAny.id);
      this.releveStatusOverrides[revId] = next;
    }
    // Persister statut correspondance
    try {
      this.operationApi.saveReconStatus(key, next).subscribe({
        next: () => console.log('[RECON] status saved', { key, next }),
        error: (err) => console.warn('[RECON] status save failed', { key, next, err })
      });
    } catch (e) { console.warn('[RECON] status save threw', e); }

    // Persister recon_status au niveau des entités liées (si présents)
    try { this.updateEntityStatusesForKey(key, next); } catch (e) { try { console.warn('[RECON] entity status update threw', e); } catch {} }

    // Mettre à jour le total des suspens KO après bascule
    this.updateTotalSuspensKO();
  }

  // Gestion sélection multi
  toggleSelectKey(key?: string) {
    if (!key) return;
    if (this.selectedReconKeys.has(key)) this.selectedReconKeys.delete(key); else this.selectedReconKeys.add(key);
  }

  isKeySelected(key?: string): boolean {
    return !!key && this.selectedReconKeys.has(key);
  }

  toggleSelectAllCurrentPage() {
    // Toutes les lignes filtrées de la vue, sur toutes les pages (pas seulement la page affichée).
    const list: any[] = this.reconView === 'corr_operation' ? this.filteredMatchedOps : this.filteredMatchedReleves;
    const keys: string[] = (list || []).map((it: any) => it.key).filter((k: any) => !!k);
    const allSelected = keys.length > 0 && keys.every((k: string) => this.selectedReconKeys.has(k));
    if (allSelected) {
      keys.forEach(k => this.selectedReconKeys.delete(k));
      this.selectAllOnPage = false;
    } else {
      keys.forEach(k => this.selectedReconKeys.add(k));
      this.selectAllOnPage = true;
    }
  }

  clearSelection() {
    this.selectedReconKeys.clear();
    this.selectAllOnPage = false;
  }

  // Actions bulk: marquer OK définitif et annuler
  private opsParCles(keys: string[]): OperationBancaireDisplay[] {
    const map: Record<string, OperationBancaireDisplay> = (this as any).keyToOp || {};
    return keys.map(k => map[k]).filter(o => !!o);
  }

  bulkMarkOkDefinitif() {
    const keys = Array.from(this.selectedReconKeys);
    if (!keys.length) { this.popupService.showWarning(I18nService.t('TBL.msg.selectionnezAuMoinsUneLigne')); return; }
    this.operationApi.markOkBulk(keys).subscribe({
      next: () => {
        keys.forEach(k => this.reconOkKeySet.add(k));
        this.saveReconOkKeys();
        try {
          const entries = keys.map(k => ({ key: k, status: 'OK' as const }));
          this.operationApi.saveReconStatusBulk(entries).subscribe();
        } catch {}
        this.applyOkStatusesToOpAndRev();
        // Mettre à jour le recon_status des entités liées (opération & relevé) si identifiants connus
        try { keys.forEach(k => this.updateEntityStatusesForKey(k, 'OK')); } catch {}
        this.updatePagedReconciliationResults();
        this.clearSelection();
        this.proposerEmailReconciliation('OK', this.opsParCles(keys), keys.length);
      },
      error: () => {
        keys.forEach(k => this.reconOkKeySet.add(k));
        this.saveReconOkKeys();
        try {
          const entries = keys.map(k => ({ key: k, status: 'OK' as const }));
          this.operationApi.saveReconStatusBulk(entries).subscribe();
        } catch {}
        this.applyOkStatusesToOpAndRev();
        try { keys.forEach(k => this.updateEntityStatusesForKey(k, 'OK')); } catch {}
        this.updatePagedReconciliationResults();
        this.clearSelection();
      }
    });
  }

  /** Opérations bancaires dont le passage en « Niveau Group » est en cours d'enregistrement. */
  private promotionsEnCours = new Set<number>();

  /**
   * Une opération rapprochée d'une ligne de relevé passe de « Niveau reconciliation » à « Niveau Group »
   * (règle serveur de PUT /recon-status?status=OK, qui ne touche jamais une ligne « Terminé »).
   * Seules les opérations bancaires sont concernées : les opérations générales ont leur propre table.
   */
  private promouvoirOperationsRapprochees(ops: Array<OperationBancaireDisplay | undefined | null>) {
    const cibles = new Map<number, OperationBancaireDisplay>();
    ops.forEach(op => {
      if (!op || op.id == null || op.source === 'generale') return;
      if (op.traitement === 'Niveau Group' || op.traitement === 'Terminé') return;
      if (this.promotionsEnCours.has(op.id)) return;
      cibles.set(op.id, op);
    });
    if (!cibles.size) return;
    cibles.forEach((_, id) => this.promotionsEnCours.add(id));
    from(Array.from(cibles.values())).pipe(
      mergeMap(op => this.operationBancaireService.updateReconStatus(op.id as number, 'OK').pipe(
        rxMap(() => { this.appliquerNiveauLocal(op, 'OK'); return true; }),
        catchError(err => { try { console.warn('[RECON] passage en Niveau Group impossible', { id: op.id, err }); } catch {} return of(false); }),
        finalize(() => this.promotionsEnCours.delete(op.id as number))
      ), 4)
    ).subscribe();
  }

  /** Opérations rapprochées d'un relevé sur l'ensemble des données chargées (index + rattachements complets). */
  private synchroniserNiveauxRapprochement() {
    if (!this.operations?.length || !this.releveAllRows?.length) return;
    try {
      const ops: OperationBancaireDisplay[] = Array.from(this.getReleveToOpIndex().values());
      (this.reconGroups || []).filter(g => g.statut === 'COMPLET').forEach(g => ops.push(g.op));
      // Opérations liées (transfert entre comptes) : même commentaire, même pays, montants opposés
      const commentees = (this.operations || []).filter(o => BanqueComponent.isCommentaireCorrespondance(o.commentaire));
      this.apparierOperationsContrepartie(commentees, o => o.commentaire || '').forEach(([a, b]) => ops.push(a, b));
      this.promouvoirOperationsRapprochees(ops);
    } catch (e) { try { console.warn('[RECON] synchronisation des niveaux impossible', e); } catch {} }
  }

  /** Reflète localement la règle serveur : OK => Niveau Group ; KO => retour Niveau reconciliation (sauf Terminé). */
  private appliquerNiveauLocal(op: any, status: 'OK' | 'KO') {
    if (op.traitement === 'Terminé') return;
    const memeOp = (o: OperationBancaireDisplay) => o.id === op.id && (o.source || 'bancaire') === (op.source || 'bancaire');
    const cibles = [op, this.operations.find(memeOp), this.filteredOperations.find(memeOp)].filter(Boolean) as any[];
    if (status === 'OK') {
      cibles.forEach(o => { o.traitement = 'Niveau Group'; });
    } else if (op.traitement === 'Niveau Group') {
      cibles.forEach(o => { o.traitement = 'Niveau reconciliation'; });
    }
  }

  // Mettre à jour le recon_status des entités côté base si l'identifiant est disponible
  private updateEntityStatusesForKey(key: string, status: 'OK' | 'KO') {
    try {
      const opAny: any = (this as any).keyToOp && (this as any).keyToOp[key];
      // Les opérations générales ont leur propre table : leur id ne désigne pas une opération bancaire
      if (opAny && opAny.id !== undefined && opAny.source !== 'generale') {
        this.operationBancaireService.updateReconStatus(opAny.id, status).subscribe({
          next: () => this.appliquerNiveauLocal(opAny, status),
          error: () => {}
        });
      }
    } catch {}
    try {
      const revAny: any = (this as any).keyToRev && (this as any).keyToRev[key];
      if (revAny && revAny.id !== undefined) {
        this.releveService.updateReconStatus(revAny.id, status).subscribe({ next: () => {}, error: () => {} });
      }
    } catch {}
  }

  bulkUnmarkOk() {
    const keys = Array.from(this.selectedReconKeys);
    if (!keys.length) { this.popupService.showWarning(I18nService.t('TBL.msg.selectionnezAuMoinsUneLigne')); return; }
    this.operationApi.unmarkOkBulk(keys).subscribe({
      next: () => {
        keys.forEach(k => this.reconOkKeySet.delete(k));
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        this.updatePagedReconciliationResults();
        this.clearSelection();
      },
      error: () => {
        keys.forEach(k => this.reconOkKeySet.delete(k));
        this.saveReconOkKeys();
        this.applyOkStatusesToOpAndRev();
        this.updatePagedReconciliationResults();
        this.clearSelection();
      }
    });
  }

  // Formulaire d'édition
  editForm: any = {
    dateOperation: '',
    agence: '',
    typeOperation: '',
    montant: 0,
    reference: '',
    idGlpi: '',
    bo: '',
    banqueCorrigee: '',
    environnement: '',
    statut: '',
    traitement: '',
    demandeur: '',
    valideur: '',
    commentaire: ''
  };

  constructor(
    private router: Router,
    private operationBancaireService: OperationBancaireService,
    private compteService: CompteService,
    private operationService: OperationService,
    private releveService: ReleveBancaireService,
    private operationApi: OperationServiceApi,
    private exportOptimizationService: ExportOptimizationService,
    private popupService: PopupService,
    private calculService: ConfigurationCalculService,
    private appState: AppStateService,
    private niveauxConfigService: NiveauxValidationConfigService,
    private ticketEmailService: TicketEmailService,
    private groupesMailingService: GroupesMailingService
  ) { }

  private normalizeCountryName(input: string): string {
    return (input || '')
      .toString()
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // remove accents
      .replace(/[’']/g, '') // remove apostrophes variants
      .replace(/\s+/g, ' ');
  }

  private resolveDisplayCountryName(input: string): string {
    return countryDisplayLabel(input) || input.trim();
  }

  ngOnInit(): void {
    console.log('Composant BANQUE initialisé');
    this.calculService.loadRules().subscribe();
    this.loadReconOkKeys();
    // Charger aussi les clés OK depuis le backend (si disponibles)
    try {
      this.operationApi.getOkKeys('BANQUE').subscribe({
        next: (keys) => {
          if (Array.isArray(keys)) {
            keys.forEach(k => this.reconOkKeySet.add(k));
            this.saveReconOkKeys();
            console.log('[RECON] OK keys loaded:', keys.length, keys.slice(0, 10));
          }
        },
        error: (err) => console.warn('[RECON] OK keys load failed:', err)
      });
      // Charger les statuts recon persistés en base et les appliquer
      this.operationApi.listReconStatus('BANQUE').subscribe({
        next: (map) => {
          console.log('[RECON] Status map loaded:', map);
          if (map && typeof map === 'object') {
            this.reconStatusOverrides = {} as any;
            this.reconStatusBaseOverrides = {} as any;
            Object.entries(map).forEach(([k, v]) => {
              const val = (v as any) === 'OK' ? 'OK' : 'KO';
              this.reconStatusOverrides[k] = val;
              const base = this.toBaseReconKey(k);
              // ne pas écraser un OK par KO si plusieurs clés mappent sur la même base
              if (!this.reconStatusBaseOverrides[base] || this.reconStatusBaseOverrides[base] === 'KO') {
                this.reconStatusBaseOverrides[base] = val;
              }
            });
            this.updatePagedReconciliationResults();
          }
        },
        error: (err) => console.warn('[RECON] Status map load failed:', err)
      });
    } catch (e) { console.warn('[RECON] init load threw', e); }
    this.loadOperations();
    this.loadComptesBanque();
    this.loadDashboardStats(false); // compteurs d'opérations calculés par loadOperations
    this.loadLatestReleveBatch();
  }

  onReconPaysChange() {
    try {
      const code = this.getReconCountryCode();
      console.log('[RECON][DBG] Country changed', { reconPays: this.reconPays, reconCode: code });
    } catch {}
    // Le résultat est disponible dès le choix du pays, sans clic sur « Réconcilier »
    this.autoReconcile();
  }

  onReconDateChange() {
    this.autoReconcile();
  }

  /** Réconciliation silencieuse pour rendre le Résultat immédiatement accessible. */
  private autoReconcile() {
    this.reconVoirTout = false;
    // Pays vide = « Tous les pays » : la réconciliation porte sur l'ensemble des pays.
    this.reconcile(true);
  }

  /**
   * Section réconciliation ouverte sans résultat encore calculé : lance la réconciliation
   * par défaut (tous les pays) dès que les opérations et les relevés sont chargés.
   */
  private refreshReconIfVisible() {
    // Pendant « Actualiser », la réconciliation est relancée une seule fois, une fois toutes les données reçues.
    if (this.actualisationEnCours) return;
    if (this.activeSection !== 'securite' || this.reconciling || this.reconVoirTout || this.reconBaseLists) return;
    if (!this.operations?.length || !this.releveAllRows?.length) return;
    this.reconcile(true);
  }

  // Comptes de catégorie Banque (section Informations)
  comptesBanque: Compte[] = [];
  loadingComptesBanque = false;
  comptesBanqueError = '';
  comptesSearch = '';
  // Pagination liste des comptes
  comptesListPage = 1;
  comptesListPageSize = 5;
  get comptesListTotalPages(): number {
    const total = this.comptesBanqueDisplayed.length;
    return Math.ceil(total / this.comptesListPageSize) || 1;
  }
  
  get comptesListStartIndex(): number {
    return ((this.comptesListPage - 1) * this.comptesListPageSize) + 1;
  }
  
  get comptesListEndIndex(): number {
    return Math.min(this.comptesListPage * this.comptesListPageSize, this.comptesBanqueDisplayed.length);
  }
  comptesListFirstPage() {
    this.comptesListPage = 1;
  }
  comptesListPrevPage() {
    if (this.comptesListPage > 1) this.comptesListPage--;
  }
  comptesListNextPage() {
    if (this.comptesListPage < this.comptesListTotalPages) this.comptesListPage++;
  }
  comptesListLastPage() {
    this.comptesListPage = this.comptesListTotalPages;
  }
  onComptesListPageSizeChange() {
    this.comptesListPage = 1;
  }
  selectedCompteNumero: string | null = null;
  // Popup opérations du compte
  showCompteOpsPopup = false;
  compteOpsNumero: string | null = null;
  compteOpsAll: OperationBancaireDisplay[] = [];
  compteOpsFiltered: OperationBancaireDisplay[] = [];
  compteOpsPaged: OperationBancaireDisplay[] = [];
  compteOpsPage = 1;
  compteOpsPageSize = 10;
  compteOpsTotalPages = 1;
  compteOpsDateFrom = '';
  compteOpsDateTo = '';
  // Soldes relevé pour le compte affiché (si disponibles depuis relevé importé)
  compteReleveSoldeOuverture: number | null = null;
  compteReleveSoldeCloture: number | null = null;

  loadComptesBanque() {
    this.loadingComptesBanque = true;
    this.comptesBanqueError = '';
    this.compteService.filterComptes({ categorie: ['Banque'] }, 'BANQUE').subscribe({
      next: (comptes) => {
        this.comptesBanque = (comptes || []).sort((a, b) => (a.codeProprietaire || '').localeCompare(b.codeProprietaire || ''));
        // Construire la table de correspondance compte -> pays
        const map: Record<string, string> = {};
        (this.comptesBanque || []).forEach(c => {
          const num = (c.numeroCompte || '').trim();
          const pays = (c.pays || '').trim();
          if (num && pays) map[num] = pays;
        });
        this.accountCountryMap = map;
        this.loadingComptesBanque = false;
      },
      error: (err) => {
        console.error('Erreur chargement comptes Banque', err);
        this.comptesBanqueError = I18nService.t('TBL.msg.erreurLorsDuChargementDesComptes');
        this.loadingComptesBanque = false;
      }
    });
  }

  // Dashboard stats
  totalSoldeComptes = 0;
  totalOperations = 0;
  totalComptes = 0;
  totalEnAttente = 0;
  totalReleveLignes = 0; // Nombre de lignes de relevé (tous lots)
  totalTicketsACreer = 0; // Opérations bancaires sans ID TICKET
  // Suspens (écarts) comptage global
  totalSuspensBO = 0;
  totalSuspensBanque = 0;
  totalSuspens = 0;

  // Mapping numéro de compte -> pays pour cloisonnement par pays sur relevés
  private accountCountryMap: Record<string, string> = {};

  /**
   * Compteurs du tableau de bord : comptes Banque et, si avecOperations, opérations bancaires.
   * Juste après loadOperations, passer false : il recalcule déjà les compteurs d'opérations
   * (évite un second téléchargement de toutes les opérations bancaires).
   */
  loadDashboardStats(avecOperations = true) {
    // Comptes Banque uniquement
    this.compteService.filterComptes({ categorie: 'Banque' }, 'BANQUE').subscribe({
      next: (comptes) => {
        const list = comptes || [];
        this.totalComptes = list.length;
        this.totalSoldeComptes = list.reduce((sum, c) => sum + (c.solde || 0), 0);
      }
    });

    if (!avecOperations) return;
    // Opérations bancaires uniquement
    this.operationBancaireService.getAllOperationsBancaires('BANQUE').subscribe({
      next: (ops) => this.majStatsOperations(ops || [])
    });
  }

  /** Compteurs « opérations », « en attente » et « tickets à créer » à partir des opérations bancaires. */
  private majStatsOperations(list: Array<{ statut?: string; idGlpi?: string }>): void {
        this.totalOperations = list.length;
        this.totalEnAttente = list.filter(o => (o.statut || '').toLowerCase() === 'en attente' || (o.statut || '').toLowerCase() === 'en cours').length;
        // Compter les tickets à créer : 
        // - opérations sans ID TICKET (undefined, null ou vide) OU
        // - opérations dont ID TICKET contient "créer" (pas case-sensitive)
        // - mais exclure celles dont ID TICKET contient "modifier" (pas case-sensitive)
        // - avec statut "en attente" ou "en cours"
        this.totalTicketsACreer = list.filter(o => {
          const idGlpiStr = (o.idGlpi || '').trim();
          const idGlpiLower = idGlpiStr.toLowerCase();
          
          // Exclure les tickets qui contiennent "modifier"
          if (idGlpiLower.includes('modifier')) {
            return false;
          }
          
          // Compter si : vide/null/undefined OU contient "créer"
          const hasNoIdGlpi = idGlpiStr === '';
          const containsCreer = idGlpiLower.includes('créer');
          
          const isEnAttenteOuEnCours = ((o.statut || '').toLowerCase() === 'en attente') || ((o.statut || '').toLowerCase() === 'en cours');
          
          return (hasNoIdGlpi || containsCreer) && isEnAttenteOuEnCours;
        }).length;
        console.log('[DASHBOARD] Tickets à créer:', this.totalTicketsACreer, 'sur', this.totalOperations, 'opérations');
  }

  /** Listes de la dernière réconciliation, avant prise en compte des commentaires. */
  private reconBaseLists: {
    leftOnly: OperationBancaireDisplay[];
    rightOnly: ReleveBancaireRow[];
    diffs: BanqueComponent['reconDiffRows'];
    matchedOps: OperationBancaireDisplay[];
    matchedRevs: ReleveBancaireRow[];
    /** Paires opération ↔ relevé de la vue « Résultat » (hors commentaires). */
    pairs: ReconResultPair[];
  } | null = null;

  /**
   * Commentaire qui rapproche la ligne : tout commentaire non vide (tags OK_*, texte libre…),
   * sauf les tags de suspens SUSPENS_BO, SUSPENS_BO_MEMO, SUSPENS_RLV (préfixe SUSPENS_).
   */
  static isCommentaireCorrespondance(commentaire: string | null | undefined): boolean {
    const texte = (commentaire || '').trim();
    return !!texte && !/^SUSPENS_/i.test(texte);
  }

  /** Pays comparable de deux opérations (libellé affiché, sans accents ni casse). */
  private memePays(a: OperationBancaireDisplay, b: OperationBancaireDisplay): boolean {
    return this.normalizeReconText(this.getPaysDisplay(a)) === this.normalizeReconText(this.getPaysDisplay(b));
  }

  private static montantsOpposes(a: number | null | undefined, b: number | null | undefined): boolean {
    const x = a || 0;
    const y = b || 0;
    return x !== 0 && Math.sign(x) === -Math.sign(y) && Math.abs(x + y) < 0.01;
  }

  /**
   * Opérations liées entre elles (transfert entre comptes) : même commentaire (hors casse et espaces),
   * même pays et montants opposés (+X / −X). Chaque opération n'est liée qu'une fois ; à défaut
   * d'unicité, la contrepartie de même date est préférée. Renvoie [montant positif, montant négatif].
   */
  private apparierOperationsContrepartie(
    ops: OperationBancaireDisplay[],
    commentaireDe: (op: OperationBancaireDisplay) => string
  ): Array<[OperationBancaireDisplay, OperationBancaireDisplay]> {
    const norm = (c: string) => c.trim().replace(/\s+/g, ' ').toUpperCase();
    const groupes = new Map<string, OperationBancaireDisplay[]>();
    ops.forEach(op => {
      if (op.source === 'generale' || !(op.montant || 0)) return;
      const c = norm(commentaireDe(op));
      if (!c) return;
      const k = `${c}|${Math.abs(op.montant || 0).toFixed(2)}`;
      (groupes.get(k) || groupes.set(k, []).get(k)!).push(op);
    });
    const res: Array<[OperationBancaireDisplay, OperationBancaireDisplay]> = [];
    groupes.forEach(liste => {
      const negatives = liste.filter(o => (o.montant || 0) < 0);
      liste.filter(o => (o.montant || 0) > 0).forEach(pos => {
        const candidats = negatives.filter(n => this.memePays(pos, n) && BanqueComponent.montantsOpposes(pos.montant, n.montant));
        if (!candidats.length) return;
        const datePos = this.normalizeDateToYmd(pos.dateOperation);
        const choisi = candidats.find(n => this.normalizeDateToYmd(n.dateOperation) === datePos) || candidats[0];
        negatives.splice(negatives.indexOf(choisi), 1);
        res.push([pos, choisi]);
      });
    });
    return res;
  }

  /**
   * Une opération ou une ligne de relevé sans vis-à-vis dont le commentaire commence par OK_
   * passe dans les correspondances (et sort des suspens). Les lignes déjà appariées y restent.
   * Les listes de réconciliation contiennent des copies : le commentaire à jour est relu
   * sur les tableaux source par identifiant.
   */
  private applyCommentCorrespondances(): void {
    const base = this.reconBaseLists;
    if (!base) return;
    const opComments = new Map<string, string>();
    (this.operations || []).forEach(o => opComments.set(`${o.source || ''}|${o.id}`, o.commentaire || ''));
    const revComments = new Map<number, string>();
    (this.releveAllRows || []).forEach(r => { if (r.id != null) revComments.set(r.id, r.commentaire || ''); });
    (this.releveRows || []).forEach(r => { if (r.id != null) revComments.set(r.id, r.commentaire || ''); });

    const isOk = BanqueComponent.isCommentaireCorrespondance;
    const opOk = new Set(base.leftOnly.filter(o => {
      const k = `${o.source || ''}|${o.id}`;
      return isOk(opComments.has(k) ? opComments.get(k) : o.commentaire);
    }));
    const revOk = new Set(base.rightOnly.filter(r =>
      isOk(r.id != null && revComments.has(r.id) ? revComments.get(r.id) : r.commentaire)));
    opOk.forEach(o => { (o as any).reconMatchBy = 'COMMENTAIRE'; });
    revOk.forEach(r => { (r as any).reconMatchBy = 'COMMENTAIRE'; });

    this.leftOnlyOperations = base.leftOnly.filter(o => !opOk.has(o));
    this.rightOnlyReleves = base.rightOnly.filter(r => !revOk.has(r));
    this.reconDiffRows = base.diffs.filter(d =>
      !(d.left && opOk.has(d.left as OperationBancaireDisplay)) && !(d.right && revOk.has(d.right as ReleveBancaireRow)));
    this.matchedOperations = [...base.matchedOps, ...opOk];
    this.matchedReleves = [...base.matchedRevs, ...revOk];

    // Vue « Résultat » : les lignes rapprochées par commentaire y figurent aussi, seules de leur côté ;
    // deux opérations liées (même commentaire, même pays, montants opposés) forment une seule ligne.
    const commentaireOp = (op: OperationBancaireDisplay) => opComments.get(`${op.source || ''}|${op.id}`) ?? op.commentaire ?? '';
    const liees = this.apparierOperationsContrepartie(Array.from(opOk), commentaireOp);
    const dejaLiees = new Set<OperationBancaireDisplay>();
    liees.forEach(([a, b]) => { dejaLiees.add(a); dejaLiees.add(b); });
    // Deux opérations liées : statut réconciliation OK (« Niveau Group »)
    this.promouvoirOperationsRapprochees(Array.from(dejaLiees));
    const commentPairs: ReconResultPair[] = [
      ...liees.map(([op, opLiee]) => ({
        key: `contrepartie-${op.source || ''}-${op.id}-${opLiee.source || ''}-${opLiee.id}`,
        op,
        opLiee,
        matchBy: 'COMMENTAIRE' as const,
        commentaire: commentaireOp(op),
        ecart: Math.abs(Math.abs(op.montant || 0) - Math.abs(opLiee.montant || 0)) < 0.01 ? 0 : Math.abs(op.montant || 0) - Math.abs(opLiee.montant || 0)
      })),
      ...Array.from(opOk).filter(op => !dejaLiees.has(op)).map(op => ({
        key: `commentaire-op-${op.source || ''}-${op.id}`,
        op,
        matchBy: 'COMMENTAIRE' as const,
        commentaire: commentaireOp(op),
        ecart: 0
      })),
      ...Array.from(revOk).map(rev => ({
        key: `commentaire-rev-${rev.id}`,
        rev,
        matchBy: 'COMMENTAIRE' as const,
        commentaire: (rev.id != null ? revComments.get(rev.id) : undefined) ?? rev.commentaire ?? '',
        ecart: 0
      }))
    ];
    this.reconResultPairs = [...base.pairs, ...commentPairs].sort((a, b) => {
      // Date la plus récente en premier, puis montant croissant
      const d = this.reconResultDateOf(b).localeCompare(this.reconResultDateOf(a));
      return d !== 0 ? d : this.reconResultMontantOf(a) - this.reconResultMontantOf(b);
    });
  }

  /** Date d'une ligne du Résultat : celle de l'opération, à défaut celle du relevé (aaaa-mm-jj). */
  private reconResultDateOf(p: ReconResultPair): string {
    if (p.op) return this.normalizeDateToYmd(p.op.dateOperation);
    return p.rev ? this.normalizeDateToYmd((p.rev.dateValeur || p.rev.dateComptable) as any) : '';
  }

  /** Montant (absolu) d'une ligne du Résultat : opération, à défaut relevé. */
  private reconResultMontantOf(p: ReconResultPair): number {
    if (p.op) return Math.abs(p.op.montant || 0);
    return p.rev ? this.getReleveMontantAbs(p.rev) : 0;
  }

  /**
   * Résultats de réconciliation à afficher : écarts, paires, ou correspondances seules
   * (ex. une opération rapprochée par commentaire sans aucun écart ni paire restants).
   */
  get hasReconDisplayData(): boolean {
    return !!(this.reconDiffRows?.length || this.matchedPairs?.length
      || this.matchedOperations?.length || this.matchedReleves?.length);
  }

  /** Ligne présente dans les correspondances grâce à son commentaire (sans vis-à-vis). */
  isCommentMatch(row: unknown): boolean {
    return (row as { reconMatchBy?: string } | null)?.reconMatchBy === 'COMMENTAIRE';
  }

  /** Après l'enregistrement d'un commentaire : reclasse les lignes sans relancer la réconciliation. */
  private refreshCommentCorrespondances(): void {
    if (!this.reconBaseLists) return;
    this.applyCommentCorrespondances();
    this.updateTotalSuspensKO();
    this.updatePagedReconciliationResults();
  }

  // Calcul du nombre de suspens : une ligne est KO si elle n'est dans aucune correspondance (même règle que la réconciliation)
  private updateTotalSuspensKO() {
    try {
      const matchedOpIds = new Set((this.matchedOperations || []).map(op => op.id));
      const matchedReleveIds = new Set((this.matchedReleves || []).map(r => r.id));
      // Groupes complets (opération ↔ plusieurs relevés) : rapprochés, donc hors suspens
      this.groupedCompleteOpIds.forEach(id => matchedOpIds.add(id));
      this.groupedCompleteReleveIds.forEach(id => matchedReleveIds.add(id));
      // Suspens BO : opérations hors correspondance
      const koOps = (this.operations || []).filter(op => !matchedOpIds.has(op.id)).length;
      // Suspens relevé : lignes du batch courant hors correspondance
      const koReleves = (this.releveRows || []).filter(r => !matchedReleveIds.has(r.id)).length;
      this.totalSuspensBO = koOps;
      this.totalSuspensBanque = koReleves;
      this.totalSuspens = koOps + koReleves;
    } catch {
      this.totalSuspensBO = 0;
      this.totalSuspensBanque = 0;
      this.totalSuspens = 0;
    }
  }

  get comptesBanqueDisplayed(): Compte[] {
    const term = (this.comptesSearch || '').toLowerCase().trim();
    if (!term) return this.comptesBanque;
    return this.comptesBanque.filter(c =>
      (c.numeroCompte || '').toLowerCase().includes(term) ||
      (c.nomCompte || '').toLowerCase().includes(term) ||
      (c.codeProprietaire || '').toLowerCase().includes(term) ||
      (c.pays || '').toLowerCase().includes(term) ||
      (c.type || '').toLowerCase().includes(term) ||
      (c.categorie || '').toLowerCase().includes(term)
    );
  }

  // ----- Nom du compte : édition en ligne dans « Comptes de banque » -----
  editingNomCompteId: number | null = null;
  nomCompteDraft = '';

  startEditNomCompte(compte: Compte) {
    if (!compte.id) return;
    this.editingNomCompteId = compte.id;
    this.nomCompteDraft = compte.nomCompte || '';
  }

  cancelEditNomCompte() {
    this.editingNomCompteId = null;
  }

  saveNomCompte(compte: Compte) {
    if (!compte.id || this.editingNomCompteId !== compte.id) return;
    const valeur = this.nomCompteDraft.trim().replace(/\s+/g, ' ');
    // Édition terminée : évite un second enregistrement (Entrée puis perte de focus)
    this.cancelEditNomCompte();
    if (valeur === (compte.nomCompte || '')) return;
    const ancienne = compte.nomCompte;
    compte.nomCompte = valeur;
    // "" efface le nom côté serveur
    this.compteService.updateCompte(compte.id, { nomCompte: valeur }).subscribe({
      next: (updated) => { compte.nomCompte = updated?.nomCompte || ''; },
      error: (err) => {
        console.error('Erreur lors de la mise à jour du nom du compte', err);
        compte.nomCompte = ancienne;
        this.popupService.showError(err?.status === 403
          ? I18nService.t('TBL.msg.nomCompteDroits')
          : I18nService.t('TBL.msg.echecSauvegardeNomCompte'));
      }
    });
  }

  copyToClipboard(value: string | undefined) {
    if (!value) return;
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(() => {
        console.log('Copié:', value);
      });
    }
  }

  toggleCompte(compte: Compte) {
    const num = compte.numeroCompte;
    this.selectedCompteNumero = this.selectedCompteNumero === num ? null : num;
  }

  openCompteRelevePopup(compte: Compte) {
    const numero = compte?.numeroCompte || '';
    this.compteOpsNumero = numero;
    // Filtrer toutes les opérations par numéro de compte
    this.compteOpsAll = (this.operations || []).filter(op => (op.compteADebiter || '') === numero)
      .sort((a, b) => (b.dateOperation as any).getTime() - (a.dateOperation as any).getTime());
    // Reset filtres et pagination
    this.compteOpsDateFrom = '';
    this.compteOpsDateTo = '';
    this.compteOpsPageSize = 10;
    this.compteOpsPage = 1;
    this.applyCompteOpsFilters();
    // Calculer solde d'ouverture / de clôture à partir des lignes de relevé importées
    try {
      const normalizeAcc = (s: string) => (s || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().trim();
      const target = normalizeAcc(numero);
      const rowsForAccount = (this.releveRows || []).filter(r => normalizeAcc(r.numeroCompte || '') === target);
      const firstNonNull = (...vals: Array<number | null | undefined>) => {
        for (const v of vals) { if (typeof v === 'number' && !isNaN(v)) return v; }
        return null;
      };
      let ouverture: number | null = null;
      let cloture: number | null = null;
      for (const r of rowsForAccount) {
        if (ouverture === null) {
          ouverture = firstNonNull(r.soldeDisponibleOuverture as any, r.soldeComptableOuverture as any);
        }
        if (cloture === null) {
          cloture = firstNonNull(r.soldeDisponibleCloture as any, r.soldeComptableCloture as any, r.soldeCourant as any);
        }
        if (ouverture !== null && cloture !== null) break;
      }
      // Fallback: si aucun relevé n'a de solde, utiliser le solde du compte comme clôture
      if (cloture === null && typeof compte.solde === 'number') cloture = compte.solde as any;
      this.compteReleveSoldeOuverture = ouverture;
      this.compteReleveSoldeCloture = cloture;
    } catch {}
    this.showCompteOpsPopup = true;
  }

  closeCompteRelevePopup() {
    this.showCompteOpsPopup = false;
  }

  applyCompteOpsFilters() {
    const from = this.compteOpsDateFrom ? new Date(this.compteOpsDateFrom) : null;
    const to = this.compteOpsDateTo ? new Date(this.compteOpsDateTo) : null;
    this.compteOpsFiltered = (this.compteOpsAll || []).filter(op => {
      let ok = true;
      if (from) ok = ok && (op.dateOperation >= from);
      if (to) ok = ok && (op.dateOperation <= to);
      return ok;
    });
    this.compteOpsPage = 1;
    this.updateCompteOpsPaged();
  }

  onCompteOpsPageSizeChange() {
    this.compteOpsPage = 1;
    this.updateCompteOpsPaged();
  }

  updateCompteOpsPaged() {
    const total = this.compteOpsFiltered.length;
    this.compteOpsTotalPages = Math.ceil(total / this.compteOpsPageSize) || 1;
    const start = (this.compteOpsPage - 1) * this.compteOpsPageSize;
    this.compteOpsPaged = this.compteOpsFiltered.slice(start, start + this.compteOpsPageSize);
  }

  compteOpsNextPage() {
    if (this.compteOpsPage < this.compteOpsTotalPages) {
      this.compteOpsPage++;
      this.updateCompteOpsPaged();
    }
  }

  compteOpsPrevPage() {
    if (this.compteOpsPage > 1) {
      this.compteOpsPage--;
      this.updateCompteOpsPaged();
    }
  }

  compteOpsGoToPage(page: number) {
    if (page >= 1 && page <= this.compteOpsTotalPages) {
      this.compteOpsPage = page;
      this.updateCompteOpsPaged();
    }
  }

  getCompteOpsVisiblePages(): number[] {
    const maxVisible = 5;
    const pages: number[] = [];
    const total = this.compteOpsTotalPages;
    const current = this.compteOpsPage;
    if (total <= maxVisible) {
      for (let i = 1; i <= total; i++) pages.push(i);
    } else {
      let start = Math.max(1, current - 2);
      let end = Math.min(total, start + maxVisible - 1);
      if (end - start < maxVisible - 1) start = Math.max(1, end - maxVisible + 1);
      for (let i = start; i <= end; i++) pages.push(i);
    }
    return pages;
  }

  // =========================
  // Débit/Crédit affichage (règles métier)
  // =========================
  private banqueTypeMatches(rawType: string | null | undefined, tokens: string[]): boolean {
    const normalized = (rawType || '')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    return tokens.some(token => normalized.includes(token));
  }

  /**
   * Approvisionnement sortant du compte bancaire : APPROVISIONNEMENT_FOURNISSEUR est un débit au
   * relevé (InTouch approvisionne le fournisseur), alors qu'un approvisionnement distributeur est
   * un crédit. Sans cette règle, tout type « APPRO » passait en crédit et l'opération ne
   * rapprochait jamais sa ligne de relevé (clé date + montant + banque + sens).
   */
  private isApproSortant(rawType: string | null | undefined): boolean {
    const appro = this.calculService.getList('BANQUE.TYPES_APPROVISIONNEMENT', ['APPRO']);
    const sortant = this.calculService.getList('BANQUE.TYPES_APPRO_SORTANT', ['FOURNISSEUR']);
    return this.banqueTypeMatches(rawType, appro) && this.banqueTypeMatches(rawType, sortant);
  }

  private getOperationDirection(op: OperationBancaireDisplay): 'debit' | 'credit' {
    const appro = this.calculService.getList('BANQUE.TYPES_APPROVISIONNEMENT', ['APPRO']);
    const comp = this.calculService.getList('BANQUE.TYPES_COMPENSATION', ['COMPENS', 'COMPENSE']);
    const nivel = this.calculService.getList('BANQUE.TYPES_NIVELLEMENT', ['NIVEL', 'NIVELLEMENT']);
    if (this.isApproSortant(op.typeOperation)) return 'debit';
    if (this.banqueTypeMatches(op.typeOperation, appro)) return 'credit';
    if (this.banqueTypeMatches(op.typeOperation, comp)) return 'debit';
    if (this.banqueTypeMatches(op.typeOperation, nivel)) return (op.montant || 0) < 0 ? 'debit' : 'credit';
    return (op.montant || 0) < 0 ? 'debit' : 'credit';
  }

  getDebitForOperation(op: OperationBancaireDisplay): number | null {
    const dir = this.getOperationDirection(op);
    if (dir === 'debit') return Math.abs(op.montant || 0);
    return null;
  }

  getCreditForOperation(op: OperationBancaireDisplay): number | null {
    const dir = this.getOperationDirection(op);
    if (dir === 'credit') return Math.abs(op.montant || 0);
    return null;
  }

  async exportCompteOps() {
    const rows = this.compteOpsFiltered || [];
    const account = this.compteOpsNumero || '';
    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const ts = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const filename = `releve_compte_${account || 'NA'}_${ts}.xlsx`;

    const formatDate = (d: Date) => {
      if (!d) return '';
      const dd = pad(d.getDate());
      const mm = pad(d.getMonth()+1);
      const yyyy = d.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    };

    const header = [
      'Compte', 'Date', 'Type', 'Agence', 'Bénéficiaire', 'Débit', 'Crédit', 'Référence', 'Statut'
    ];
    const aoa: any[] = [];
    aoa.push(header);
    rows.forEach(op => {
      const debit = this.getDebitForOperation(op);
      const credit = this.getCreditForOperation(op);
      aoa.push([
        account,
        formatDate(op.dateOperation as Date),
        op.typeOperation || '',
        op.agence || '',
        op.nomBeneficiaire || '',
        debit !== null ? debit : '',
        credit !== null ? credit : '',
        op.reference || '',
        op.statut || ''
      ]);
    });

    // Ajouter un résumé des soldes en bas si disponibles
    aoa.push([]);
    if (this.compteReleveSoldeOuverture !== null || this.compteReleveSoldeCloture !== null) {
      aoa.push(['Solde d\'ouverture', this.compteReleveSoldeOuverture !== null ? this.compteReleveSoldeOuverture : '']);
      aoa.push(['Solde de clôture', this.compteReleveSoldeCloture !== null ? this.compteReleveSoldeCloture : '']);
    }

    const XLSX: any = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Largeur des colonnes
    (ws['!cols'] as any) = [
      { wch: 22 }, { wch: 12 }, { wch: 20 }, { wch: 14 }, { wch: 26 }, { wch: 14 }, { wch: 14 }, { wch: 18 }, { wch: 14 }
    ];

    // Styles en-tête
    for (let c = 0; c < header.length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c })];
      if (cell) cell.s = { fill: { fgColor: { rgb: 'D9E1F2' } }, font: { bold: true } };
    }
    // Zebra rows + formats
    for (let r = 1; r < aoa.length; r++) {
      const isAlt = r % 2 === 1;
      for (let c = 0; c < header.length; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (!cell) continue;
        const style: any = {};
        if (isAlt) style.fill = { fgColor: { rgb: 'F8F9FA' } };
        if (c === 5 || c === 6) {
          style.numFmt = '#,##0';
          style.alignment = { horizontal: 'right' };
        }
        // Appliquer style cumulatif si déjà présent
        cell.s = Object.assign({}, cell.s || {}, style);
      }
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Relevé compte');
    XLSX.writeFile(wb, filename);
  }

  // Export des opérations bancaires filtrées (Excel)
  async exportOperations() {
    const rows = this.filteredOperations || [];
    if (!rows.length) return;

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const ts = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const filename = `operations_bancaires_${ts}.xlsx`;

    const formatDate = (d: Date) => {
      if (!d) return '';
      const dd = pad(d.getDate());
      const mm = pad(d.getMonth()+1);
      const yyyy = d.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    };

    const header = [
      'Pays', 'Code Pays', 'Mois', 'Date Opération', 'Agence', 'Type Opération',
      'Nom du Bénéficiaire', 'Compte', 'Montant', 'Mode de Paiement', 'Référence',
      'ID TICKET', 'Banque', 'Banque Corrigée', 'Environnement', 'Statut'
    ];

    const aoa: any[] = [];
    aoa.push(header);
    rows.forEach(op => {
      aoa.push([
        this.getPaysDisplay(op),
        op.codePays || '',
        op.mois || '',
        formatDate(op.dateOperation as Date),
        op.agence || '',
        op.typeOperation || '',
        op.nomBeneficiaire || '',
        op.compteADebiter || '',
        op.montant ?? '',
        op.modePaiement || '',
        op.reference || '',
        op.idGlpi || '',
        op.bo || '',
        op.banqueCorrigee || '',
        op.environnement || '',
        op.statut || ''
      ]);
    });

    const XLSX: any = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Largeur des colonnes
    (ws['!cols'] as any) = [
      { wch: 14 }, { wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 22 },
      { wch: 24 }, { wch: 18 }, { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 12 }
    ];

    // En-têtes colorés
    for (let c = 0; c < header.length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c })];
      if (cell) cell.s = { fill: { fgColor: { rgb: 'D9E1F2' } }, font: { bold: true } };
    }

    // Mise en forme
    for (let r = 1; r < aoa.length; r++) {
      // Montant en colonne 8 (index 8)
      const addr = XLSX.utils.encode_cell({ r, c: 8 });
      const cell = ws[addr];
      if (cell) cell.s = Object.assign({}, cell.s || {}, { numFmt: '#,##0', alignment: { horizontal: 'right' } });
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Opérations');
    XLSX.writeFile(wb, filename);
  }

  // Export des comptes de banque (Excel)
  async exportComptesBanque() {
    const rows = this.comptesBanqueDisplayed || [];
    if (!rows.length) return;

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const ts = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const filename = `comptes_banque_${ts}.xlsx`;

    const formatDate = (d: Date | string) => {
      if (!d) return '';
      const date = typeof d === 'string' ? new Date(d) : d;
      const dd = pad(date.getDate());
      const mm = pad(date.getMonth()+1);
      const yyyy = date.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    };

    const header = [
      'Numéro de Compte', 'Nom du compte', 'Code Propriétaire', 'Pays', 'Catégorie', 'Type', 
      'Solde', 'Date Dernière MAJ'
    ];

    const aoa: any[] = [];
    aoa.push(header);
    rows.forEach(compte => {
      aoa.push([
        compte.numeroCompte || '',
        compte.nomCompte || '',
        compte.codeProprietaire || '',
        compte.pays || '',
        compte.categorie || '',
        compte.type || '',
        compte.solde ?? '',
        formatDate(compte.dateDerniereMaj)
      ]);
    });

    const XLSX: any = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Largeur des colonnes
    (ws['!cols'] as any) = [
      { wch: 20 }, { wch: 28 }, { wch: 18 }, { wch: 15 }, { wch: 12 }, { wch: 12 }, 
      { wch: 15 }, { wch: 18 }
    ];

    // En-têtes colorés avec dégradé vert
    for (let c = 0; c < header.length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c })];
      if (cell) {
        cell.s = { 
          fill: { fgColor: { rgb: '2E7D32' } }, 
          font: { bold: true, color: { rgb: 'FFFFFF' } },
          alignment: { horizontal: 'center', vertical: 'center' },
          border: {
            top: { style: 'thin', color: { rgb: '1B5E20' } },
            bottom: { style: 'thin', color: { rgb: '1B5E20' } },
            left: { style: 'thin', color: { rgb: '1B5E20' } },
            right: { style: 'thin', color: { rgb: '1B5E20' } }
          }
        };
      }
    }

    // Mise en forme des données avec couleurs alternées
    for (let r = 1; r < aoa.length; r++) {
      const isEvenRow = r % 2 === 0;
      const rowColor = isEvenRow ? 'F8FFFE' : 'FFFFFF';
      
      // Couleur de fond pour toute la ligne
      for (let c = 0; c < header.length; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (cell) {
          cell.s = Object.assign({}, cell.s || {}, {
            fill: { fgColor: { rgb: rowColor } },
            border: {
              top: { style: 'thin', color: { rgb: 'E8F5E8' } },
              bottom: { style: 'thin', color: { rgb: 'E8F5E8' } },
              left: { style: 'thin', color: { rgb: 'E8F5E8' } },
              right: { style: 'thin', color: { rgb: 'E8F5E8' } }
            }
          });
        }
      }
      
      // Solde en colonne 5 (index 5) avec couleur conditionnelle
      const soldeAddr = XLSX.utils.encode_cell({ r, c: 5 });
      const soldeCell = ws[soldeAddr];
      if (soldeCell) {
        const solde = parseFloat(aoa[r][5]) || 0;
        const soldeColor = solde >= 0 ? 'E8F5E8' : 'FFEBEE';
        const textColor = solde >= 0 ? '2E7D32' : 'C62828';
        
        soldeCell.s = Object.assign({}, soldeCell.s || {}, {
          numFmt: '#,##0.00',
          alignment: { horizontal: 'right', vertical: 'center' },
          fill: { fgColor: { rgb: soldeColor } },
          font: { bold: true, color: { rgb: textColor } }
        });
      }
      
      // Code Propriétaire en colonne 1 (index 1) avec couleur bleue
      const ownerAddr = XLSX.utils.encode_cell({ r, c: 1 });
      const ownerCell = ws[ownerAddr];
      if (ownerCell) {
        ownerCell.s = Object.assign({}, ownerCell.s || {}, {
          fill: { fgColor: { rgb: 'E3F2FD' } },
          font: { color: { rgb: '1565C0' }, bold: true }
        });
      }
      
      // Pays en colonne 2 (index 2) avec couleur verte
      const countryAddr = XLSX.utils.encode_cell({ r, c: 2 });
      const countryCell = ws[countryAddr];
      if (countryCell) {
        countryCell.s = Object.assign({}, countryCell.s || {}, {
          fill: { fgColor: { rgb: 'E8F5E8' } },
          font: { color: { rgb: '2E7D32' }, bold: true }
        });
      }
      
      // Catégorie en colonne 3 (index 3) avec couleur orange
      const categoryAddr = XLSX.utils.encode_cell({ r, c: 3 });
      const categoryCell = ws[categoryAddr];
      if (categoryCell) {
        categoryCell.s = Object.assign({}, categoryCell.s || {}, {
          fill: { fgColor: { rgb: 'FFF3E0' } },
          font: { color: { rgb: 'E65100' }, bold: true }
        });
      }
      
      // Type en colonne 4 (index 4) avec couleur violette
      const typeAddr = XLSX.utils.encode_cell({ r, c: 4 });
      const typeCell = ws[typeAddr];
      if (typeCell) {
        typeCell.s = Object.assign({}, typeCell.s || {}, {
          fill: { fgColor: { rgb: 'F3E5F5' } },
          font: { color: { rgb: '7B1FA2' }, bold: true }
        });
      }
      
      // Date en colonne 6 (index 6) avec couleur violette
      const dateAddr = XLSX.utils.encode_cell({ r, c: 6 });
      const dateCell = ws[dateAddr];
      if (dateCell) {
        dateCell.s = Object.assign({}, dateCell.s || {}, {
          fill: { fgColor: { rgb: 'E8EAF6' } },
          font: { color: { rgb: '3F51B5' }, bold: true },
          alignment: { horizontal: 'center' }
        });
      }
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Comptes Banque');
    XLSX.writeFile(wb, filename);
  }

  // Navigation
  showOperationsTable() {
    this.showOperations = true;
    this.activeSection = 'operations';
  }

  hideOperationsTable() {
    this.showOperations = false;
    this.activeSection = 'home';
  }

  // Contrôle de visibilité des colonnes Actions
  toggleActionsColumn() {
    this.showActionsColumn = !this.showActionsColumn;
  }

  toggleLastActionColumn() {
    this.showLastActionColumn = !this.showLastActionColumn;
    if (!this.showLastActionColumn) this.expandedOpAudit.clear();
  }

  toggleOpCommentColumn() {
    this.showOpCommentColumn = !this.showOpCommentColumn;
    this.cancelEditComment();
  }

  startEditCommentOperation(operation: OperationBancaireDisplay) {
    this.editingCommentReleveId = null;
    this.editingCommentOperation = operation;
    this.commentDraft = operation.commentaire || '';
  }

  cancelEditComment() {
    this.editingCommentOperation = null;
    this.editingCommentReleveId = null;
  }

  saveCommentOperation(operation: OperationBancaireDisplay) {
    if (this.editingCommentOperation !== operation) return;
    const commentaire = this.commentDraft.trim();
    if (!operation.id || commentaire === (operation.commentaire || '')) {
      this.cancelEditComment();
      return;
    }
    this.operationBancaireService.updateOperationBancaire(operation.id, { commentaire }).subscribe({
      next: (updated) => {
        const valeur = updated.commentaire || '';
        operation.commentaire = valeur;
        const op = this.operations.find(o => o.id === operation.id);
        if (op) op.commentaire = valeur;
        const fop = this.filteredOperations.find(o => o.id === operation.id);
        if (fop) fop.commentaire = valeur;
        this.cancelEditComment();
        this.refreshCommentCorrespondances();
        // Transfert entre comptes : proposer d'abord l'opération de montant opposé ; sinon,
        // reporter le commentaire sur une ligne de relevé de la même banque
        if (!this.openContrepartiePopup(operation, valeur)) {
          this.openCommentReportPopup(operation, valeur);
        }
      },
      error: (err) => {
        console.error('Erreur lors de la mise à jour du commentaire', err);
        this.popupService.showError(I18nService.t('TBL.msg.echecDeLaSauvegardeDuCommentaire'));
        this.cancelEditComment();
      }
    });
  }

  // ----- Report du commentaire d'une opération sur une ligne de relevé de la même banque -----
  showCommentReportPopup = false;
  commentReportOp: OperationBancaireDisplay | null = null;
  commentReportText = '';
  commentReportSearch = '';
  commentReportSelectedId: number | null = null;
  commentReportSaving = false;
  private commentReportCandidates: ReleveBancaireRow[] = [];
  /**
   * Sens du report : 'op' = opération vers relevé, 'releve' = relevé vers opération,
   * 'contrepartie' = opération vers l'opération de montant opposé (transfert entre comptes).
   */
  commentReportMode: 'op' | 'releve' | 'contrepartie' = 'op';
  commentReportReleve: ReleveBancaireRow | null = null;
  private commentReportOpCandidates: OperationBancaireDisplay[] = [];

  /** Tags proposés dans la liste déroulante des commentaires (la saisie libre reste possible). */
  readonly commentTags: string[] = [
    'OK_FRAIS_BANCAIRES_AUTRES',
    'OK_REGUL_BANQUE',
    'OK_REGUL_COMMENT',
    'OK_REGUL_DATE',
    'OK_REGUL_GROUPAGE',
    'OK_REGUL_MONTANT',
    'SUSPENS_BO',
    'SUSPENS_BO_MEMO',
    'SUSPENS_RLV'
  ];
  private static readonly COMMENT_REPORT_MAX_ROWS = 200;

  private banquesCorrespondent(a: string | null | undefined, b: string | null | undefined): boolean {
    const x = this.normalizeReconText(a);
    const y = this.normalizeReconText(b);
    return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
  }

  openCommentReportPopup(operation: OperationBancaireDisplay, commentaire: string): void {
    const banque = this.getOperationBanque(operation);
    if (!commentaire.trim() || !banque) return;
    const opMontant = Math.abs(operation.montant || 0);
    // Relevé filtré sur la banque de l'opération (banque corrigée prioritaire) ; montant identique en tête
    this.commentReportCandidates = (this.releveAllRows || [])
      .filter(r => r.id != null && this.banquesCorrespondent(r.banque, banque))
      .sort((a, b) => {
        const sa = Math.abs(this.getReleveMontantAbs(a) - opMontant) < 0.01 ? 0 : 1;
        const sb = Math.abs(this.getReleveMontantAbs(b) - opMontant) < 0.01 ? 0 : 1;
        return sa - sb;
      });
    this.commentReportMode = 'op';
    this.commentReportReleve = null;
    this.commentReportOpCandidates = [];
    this.commentReportOp = operation;
    this.commentReportText = commentaire;
    this.commentReportSearch = '';
    this.commentReportSelectedId = null;
    this.showCommentReportPopup = true;
  }

  /** Report inverse : commentaire saisi sur le relevé, à lier à une opération de la même banque. */
  openCommentReportPopupFromReleve(row: ReleveBancaireRow, commentaire: string): void {
    const banque = (row.banque || '').trim();
    if (!commentaire.trim() || !banque) return;
    const montant = this.getReleveMontantAbs(row);
    // Seules les opérations bancaires portent un commentaire modifiable ; montant identique en tête
    this.commentReportOpCandidates = (this.operations || [])
      .filter(o => o.id != null && o.source !== 'generale' && this.banquesCorrespondent(this.getOperationBanque(o), banque))
      .sort((a, b) => {
        const sa = Math.abs(Math.abs(a.montant || 0) - montant) < 0.01 ? 0 : 1;
        const sb = Math.abs(Math.abs(b.montant || 0) - montant) < 0.01 ? 0 : 1;
        return sa - sb;
      });
    this.commentReportMode = 'releve';
    this.commentReportOp = null;
    this.commentReportCandidates = [];
    this.commentReportReleve = row;
    this.commentReportText = commentaire;
    this.commentReportSearch = '';
    this.commentReportSelectedId = null;
    this.showCommentReportPopup = true;
  }

  /**
   * Contreparties possibles d'une opération commentée : opérations bancaires du même pays, de montant
   * opposé (+X ↔ −X). Même date puis même banque puis sans commentaire en tête.
   * Ouvre le pop-up et renvoie true s'il y en a au moins une.
   */
  openContrepartiePopup(operation: OperationBancaireDisplay, commentaire: string): boolean {
    if (!BanqueComponent.isCommentaireCorrespondance(commentaire) || operation.source === 'generale' || !(operation.montant || 0)) {
      return false;
    }
    const date = this.normalizeDateToYmd(operation.dateOperation);
    const banque = this.getOperationBanque(operation);
    const score = (o: OperationBancaireDisplay) =>
      (this.normalizeDateToYmd(o.dateOperation) === date ? 0 : 4)
      + (this.banquesCorrespondent(this.getOperationBanque(o), banque) ? 0 : 2)
      + ((o.commentaire || '').trim() ? 1 : 0);
    const candidats = (this.operations || [])
      .filter(o => o.id != null && o.source !== 'generale'
        && !(o.id === operation.id && (o.source || '') === (operation.source || ''))
        && BanqueComponent.montantsOpposes(operation.montant, o.montant)
        && this.memePays(operation, o))
      .sort((a, b) => score(a) - score(b));
    if (!candidats.length) return false;
    this.commentReportMode = 'contrepartie';
    this.commentReportReleve = null;
    this.commentReportCandidates = [];
    this.commentReportOpCandidates = candidats;
    this.commentReportOp = operation;
    this.commentReportText = commentaire;
    this.commentReportSearch = '';
    // Une seule contrepartie à la même date : présélectionnée
    const memeDate = candidats.filter(o => this.normalizeDateToYmd(o.dateOperation) === date);
    this.commentReportSelectedId = memeDate.length === 1 ? (memeDate[0].id as number) : null;
    this.showCommentReportPopup = true;
    return true;
  }

  /** Depuis le pop-up de contrepartie : reporter plutôt le commentaire sur une ligne de relevé. */
  basculerReportVersReleve(): void {
    const op = this.commentReportOp;
    const texte = this.commentReportText;
    this.closeCommentReportPopup();
    if (op) this.openCommentReportPopup(op, texte);
  }

  closeCommentReportPopup(): void {
    this.showCommentReportPopup = false;
    this.commentReportOp = null;
    this.commentReportReleve = null;
    this.commentReportCandidates = [];
    this.commentReportOpCandidates = [];
    this.commentReportSelectedId = null;
  }

  get commentReportBanque(): string {
    return this.commentReportMode === 'releve'
      ? (this.commentReportReleve?.banque || '').trim()
      : this.getOperationBanque(this.commentReportOp);
  }

  get commentReportTotalCandidates(): number {
    return this.commentReportMode === 'op' ? this.commentReportCandidates.length : this.commentReportOpCandidates.length;
  }

  get commentReportShownCount(): number {
    return this.commentReportMode === 'op'
      ? this.filteredCommentReportCandidates.length
      : this.filteredCommentReportOpCandidates.length;
  }

  get filteredCommentReportOpCandidates(): OperationBancaireDisplay[] {
    const q = this.normalizeReconText(this.commentReportSearch);
    const list = q
      ? this.commentReportOpCandidates.filter(o =>
          this.normalizeReconText(`${o.reference || ''}${o.agence || ''}${o.nomBeneficiaire || ''}${o.commentaire || ''}`).includes(q))
      : this.commentReportOpCandidates;
    return list.slice(0, BanqueComponent.COMMENT_REPORT_MAX_ROWS);
  }

  get filteredCommentReportCandidates(): ReleveBancaireRow[] {
    const q = this.normalizeReconText(this.commentReportSearch);
    const list = q
      ? this.commentReportCandidates.filter(r =>
          this.normalizeReconText(`${r.libelle || ''}${r.numeroCompte || ''}${r.nomCompte || ''}${r.commentaire || ''}`).includes(q))
      : this.commentReportCandidates;
    return list.slice(0, BanqueComponent.COMMENT_REPORT_MAX_ROWS);
  }

  confirmCommentReport(): void {
    const id = this.commentReportSelectedId;
    if (id == null) {
      this.popupService.showWarning(I18nService.t('TBL.msg.selectionnezUneLigneDeReleve'));
      return;
    }
    const commentaire = this.commentReportText;
    this.commentReportSaving = true;
    if (this.commentReportMode === 'contrepartie') {
      this.operationBancaireService.updateOperationBancaire(id, { commentaire }).subscribe({
        next: (updated) => {
          const valeur = updated.commentaire || commentaire;
          [this.operations, this.filteredOperations, this.pagedOperations].forEach(list =>
            (list || []).filter(o => o.id === id && o.source !== 'generale').forEach(o => { o.commentaire = valeur; }));
          const source = this.commentReportOp;
          const contrepartie = (this.operations || []).find(o => o.id === id && o.source !== 'generale');
          this.refreshCommentCorrespondances();
          // Les deux opérations liées passent à OK (« Niveau Group »)
          this.promouvoirOperationsRapprochees([source, contrepartie]);
          this.commentReportSaving = false;
          this.closeCommentReportPopup();
          this.popupService.showSuccess(I18nService.t('BQ.cpLiees'));
        },
        error: (err) => {
          console.error("Erreur liaison de l'opération de contrepartie", err);
          this.commentReportSaving = false;
          this.popupService.showError(I18nService.t('BQ.cpEchec'));
        }
      });
      return;
    }
    if (this.commentReportMode === 'releve') {
      this.operationBancaireService.updateOperationBancaire(id, { commentaire }).subscribe({
        next: (updated) => {
          const valeur = updated.commentaire || commentaire;
          [this.operations, this.filteredOperations, this.pagedOperations].forEach(list =>
            (list || []).filter(o => o.id === id && o.source !== 'generale').forEach(o => { o.commentaire = valeur; }));
          this.refreshCommentCorrespondances();
          this.commentReportSaving = false;
          this.closeCommentReportPopup();
          this.popupService.showSuccess(I18nService.t('TBL.msg.commentaireReporteSurLOperation'));
        },
        error: (err) => {
          console.error("Erreur report du commentaire sur l'opération", err);
          this.commentReportSaving = false;
          this.popupService.showError(I18nService.t('TBL.msg.echecDuReportDuCommentaireSur'));
        }
      });
      return;
    }
    this.releveService.updateCommentaire(id, commentaire).subscribe({
      next: () => {
        [this.releveAllRows, this.releveRows].forEach(list =>
          (list || []).filter(r => r.id === id).forEach(r => { r.commentaire = commentaire; }));
        this.refreshCommentCorrespondances();
        this.commentReportSaving = false;
        this.closeCommentReportPopup();
        this.popupService.showSuccess(I18nService.t('TBL.msg.commentaireReporteSurLaLigneDe'));
      },
      error: (err) => {
        console.error('Erreur report du commentaire sur le relevé', err);
        this.commentReportSaving = false;
        this.popupService.showError(I18nService.t('TBL.msg.echecDuReportDuCommentaireSur2'));
      }
    });
  }

  // ----- ID ticket : saisie en ligne (comme sur le rapport de réconciliation) -----
  private ticketDrafts = new Map<OperationBancaireDisplay, string>();
  private ticketTimers = new Map<OperationBancaireDisplay, ReturnType<typeof setTimeout>>();
  private ticketSaving = new Set<OperationBancaireDisplay>();

  getTicketDraft(operation: OperationBancaireDisplay): string {
    return this.ticketDrafts.get(operation) ?? '';
  }

  isSavingTicket(operation: OperationBancaireDisplay): boolean {
    return this.ticketSaving.has(operation);
  }

  /** Saisie en cours ; l'enregistrement se fait à la validation (Entrée ou sortie du champ). */
  onTicketDraftChange(operation: OperationBancaireDisplay, value: string) {
    this.ticketDrafts.set(operation, value ?? '');
    this.clearTicketTimer(operation);
  }

  private clearTicketTimer(operation: OperationBancaireDisplay) {
    const timer = this.ticketTimers.get(operation);
    if (timer) clearTimeout(timer);
    this.ticketTimers.delete(operation);
  }

  saveTicketDraft(operation: OperationBancaireDisplay) {
    this.clearTicketTimer(operation);
    const valeur = (this.ticketDrafts.get(operation) || '').trim();
    if (!valeur || !operation.id || operation.source === 'generale' || this.ticketSaving.has(operation)
        || valeur === (operation.idGlpi || '').trim()) {
      return;
    }
    this.ticketSaving.add(operation);
    this.operationBancaireService.updateOperationBancaire(operation.id, { idGlpi: valeur }).subscribe({
      next: (updated) => {
        this.ticketSaving.delete(operation);
        this.ticketDrafts.delete(operation);
        const idGlpi = updated?.idGlpi ?? valeur;
        [this.operations, this.filteredOperations].forEach(list =>
          (list || []).filter(o => o.id === operation.id && o.source === operation.source).forEach(o => { o.idGlpi = idGlpi; }));
        operation.idGlpi = idGlpi;
        this.majStatsOperations(this.operations.filter(o => o.source === 'bancaire')); // compteur « Tickets à créer »
        void this.proposerEmailTicket(operation, idGlpi);
      },
      error: (err) => {
        this.ticketSaving.delete(operation);
        console.error("Erreur lors de l'enregistrement de l'ID ticket", err);
        this.popupService.showError(I18nService.t('BQ.EchecEnregistrementIdTicket'));
      }
    });
  }

  /** E-mail pré-rempli après la saisie d'un ticket : opération bancaire en suspens. */
  private async proposerEmailTicket(operation: Partial<OperationBancaireDisplay>, ticket: string): Promise<void> {
    if (!ticket || this.isCreateTicketCase(ticket) || ticket.toLowerCase().includes('modifier')) return;
    const pays = this.getPaysDisplay(operation as any);
    const banque = this.getOperationBanque(operation) || '';
    const montant = Math.round(Number(operation.montant) || 0).toLocaleString('fr-FR');
    const date = operation.dateOperation ? new Date(operation.dateOperation as any) : null;
    const dateTexte = date && !isNaN(date.getTime()) ? date.toLocaleDateString('fr-FR') : '-';
    const lignes = [
      'Bonjour,',
      '',
      `Voici une opération bancaire que nous avons en suspens (ticket ${ticket}) :`,
      '',
      `- Pays : ${pays && pays !== '-' ? pays : '-'}`,
      `- Date de l'opération : ${dateTexte}`,
      `- Agence : ${operation.agence || '-'}`,
      `- Type d'opération : ${operation.typeOperation || '-'}`,
      `- Montant : ${montant}`,
      `- Référence : ${operation.reference || '-'}`,
      `- Banque : ${banque || '-'}`,
      ...(operation.banqueCorrigee ? [`- Banque corrigée : ${operation.banqueCorrigee}`] : []),
      `- Statut : ${operation.statut || '-'}`,
      ...(operation.commentaire ? [`- Commentaire : ${operation.commentaire}`] : []),
      '',
      'Merci de procéder à son traitement.',
      '',
      'Cordialement,'
    ];
    await this.ticketEmailService.propose({
      context: 'banque',
      pays: operation.codePays || (pays !== '-' ? pays : ''),
      subject: [`Ticket ${ticket}`, 'Opération bancaire en suspens', operation.typeOperation, operation.agence, banque]
        .filter(Boolean).join(' - '),
      body: lignes.join('\n')
    });
  }

  // ----- Banque corrigée : édition en ligne dans le tableau des opérations -----
  editingBanqueCorrigeeOperation: OperationBancaireDisplay | null = null;
  banqueCorrigeeDraft = '';

  startEditBanqueCorrigee(operation: OperationBancaireDisplay) {
    if (!operation.id) return;
    this.editingBanqueCorrigeeOperation = operation;
    this.banqueCorrigeeDraft = operation.banqueCorrigee || '';
    // Suggestions : banques existantes du pays de l'opération
    this.loadBanquesList(operation.pays || '');
  }

  cancelEditBanqueCorrigee() {
    this.editingBanqueCorrigeeOperation = null;
  }

  saveBanqueCorrigee(operation: OperationBancaireDisplay) {
    if (this.editingBanqueCorrigeeOperation !== operation) return;
    const valeur = this.banqueCorrigeeDraft.trim();
    if (!operation.id || valeur === (operation.banqueCorrigee || '')) {
      this.cancelEditBanqueCorrigee();
      return;
    }
    // Édition terminée : évite un second enregistrement (Entrée puis perte de focus)
    this.cancelEditBanqueCorrigee();
    // Les opérations générales ont leur propre table : la banque corrigée n'existe que sur les bancaires
    if (operation.source === 'generale') {
      this.popupService.showWarning(I18nService.t('TBL.msg.laBanqueCorrigeeNePeutPas'));
      return;
    }
    this.operationBancaireService.updateOperationBancaire(operation.id, { banqueCorrigee: valeur }).subscribe({
      next: (updated) => {
        const nouvelle = updated.banqueCorrigee || '';
        operation.banqueCorrigee = nouvelle;
        const op = this.operations.find(o => o.id === operation.id && o.source === operation.source);
        if (op) op.banqueCorrigee = nouvelle;
        const fop = this.filteredOperations.find(o => o.id === operation.id && o.source === operation.source);
        if (fop) fop.banqueCorrigee = nouvelle;
      },
      error: (err) => {
        console.error('Erreur lors de la mise à jour de la banque corrigée', err);
        this.popupService.showError(I18nService.t('TBL.msg.echecDeLaSauvegardeDeLa'));
      }
    });
  }

  // ----- Environnement : liste déroulante dans le tableau des opérations -----
  /** Liste ENV commune aux autres écrans (BET, HT, TOTAL, HUBAO, TOP20, GU3). */
  readonly envOptions = RECONCILIATION_ENV_OPTIONS;
  readonly envNonRenseigne = ENV_NON_RENSEIGNE;

  /** Environnements proposés au filtre : la liste commune puis les autres valeurs présentes dans les opérations. */
  get envFilterOptions(): string[] {
    const autres = this.distinctValues('op.environnement', this.operations, o => o.environnement)
      .filter(v => !this.envOptions.some(o => o.toUpperCase() === v.toUpperCase()));
    return [...this.envOptions, ...autres];
  }

  /** Vrai si l'environnement d'une opération correspond au filtre Environnement (insensible à la casse). */
  private matchEnvironnementFiltre(env: string | null | undefined): boolean {
    const filtre = this.filters.environnement || '';
    if (!filtre) return true;
    const valeur = (env || '').trim();
    if (filtre === ENV_NON_RENSEIGNE) return !valeur;
    return valeur.toUpperCase() === filtre.toUpperCase();
  }
  private savingEnvironnementIds = new Set<number>();

  isSavingEnvironnement(operation: OperationBancaireDisplay): boolean {
    return operation.id !== undefined && this.savingEnvironnementIds.has(operation.id);
  }

  /** Enregistre l'environnement choisi ; '' efface la valeur. Rétablit l'ancienne valeur en cas d'échec. */
  saveEnvironnement(operation: OperationBancaireDisplay, valeur: string) {
    if (!operation.id || operation.source === 'generale') return;
    const ancienne = operation.environnement || '';
    const nouvelle = (valeur || '').trim();
    if (nouvelle === ancienne) return;
    const appliquer = (env: string) => {
      operation.environnement = env;
      const op = this.operations.find(o => o.id === operation.id && o.source === operation.source);
      if (op) op.environnement = env;
      const fop = this.filteredOperations.find(o => o.id === operation.id && o.source === operation.source);
      if (fop) fop.environnement = env;
    };
    appliquer(nouvelle);
    const id = operation.id;
    this.savingEnvironnementIds.add(id);
    this.operationBancaireService.updateOperationBancaire(id, { environnement: nouvelle }).subscribe({
      next: (updated) => {
        this.savingEnvironnementIds.delete(id);
        appliquer(updated?.environnement || '');
      },
      error: (err) => {
        this.savingEnvironnementIds.delete(id);
        console.error('Erreur lors de la mise à jour de l\'environnement', err);
        appliquer(ancienne);
        this.popupService.showError(I18nService.t('TBL.msg.echecSauvegardeEnvironnement'));
      }
    });
  }

  startEditCommentReleve(row: ReleveBancaireRow) {
    if (!row.id) return;
    this.editingCommentOperation = null;
    this.editingCommentReleveId = row.id;
    this.commentDraft = row.commentaire || '';
  }

  saveCommentReleve(row: ReleveBancaireRow) {
    if (this.editingCommentReleveId !== row.id) return;
    const commentaire = this.commentDraft.trim();
    if (!row.id || commentaire === (row.commentaire || '')) {
      this.cancelEditComment();
      return;
    }
    this.releveService.updateCommentaire(row.id, commentaire).subscribe({
      next: () => {
        row.commentaire = commentaire;
        [this.releveAllRows, this.releveRows].forEach(list =>
          (list || []).filter(r => r.id === row.id).forEach(r => { r.commentaire = commentaire; }));
        this.cancelEditComment();
        this.refreshCommentCorrespondances();
        // Lier le commentaire à une opération de la même banque
        this.openCommentReportPopupFromReleve(row, commentaire);
      },
      error: (err) => {
        console.error('Erreur sauvegarde commentaire', err);
        this.popupService.showError(I18nService.t('TBL.msg.echecDeLaSauvegardeDuCommentaire'));
        this.cancelEditComment();
      }
    });
  }

  // Édition directe de la date de valeur d'une ligne de relevé (clic sur la cellule)
  editingDateValeurReleveId: number | null = null;
  dateValeurDraft = '';

  startEditDateValeurReleve(row: ReleveBancaireRow) {
    if (!row.id) return;
    this.editingDateValeurReleveId = row.id;
    this.dateValeurDraft = this.normalizeDateToYmd(row.dateValeur as any) || '';
  }

  cancelEditDateValeurReleve() {
    this.editingDateValeurReleveId = null;
    this.dateValeurDraft = '';
  }

  saveDateValeurReleve(row: ReleveBancaireRow) {
    if (this.editingDateValeurReleveId !== row.id) return;
    const date = this.dateValeurDraft.trim();
    if (!row.id || !date || date === this.normalizeDateToYmd(row.dateValeur as any)) {
      this.cancelEditDateValeurReleve();
      return;
    }
    this.releveService.updateDateValeur(row.id, date).subscribe({
      next: (updated) => {
        row.dateValeur = (updated?.dateValeur ?? date) as any;
        this.cancelEditDateValeurReleve();
      },
      error: (err) => {
        console.error('Erreur sauvegarde date de valeur', err);
        const message = err?.error?.message || I18nService.t('TBL.msg.echecDeLaSauvegardeDeLa2');
        this.popupService.showError(message);
        this.cancelEditDateValeurReleve();
      }
    });
  }

  // Contrôle de visibilité de la colonne commentaire
  toggleCommentColumn() {
    this.showCommentColumn = !this.showCommentColumn;
  }

  // Contrôle de visibilité de la colonne Actions du relevé
  toggleReleveActionsColumn() {
    this.showReleveActionsColumn = !this.showReleveActionsColumn;
  }

  // Traitement Automatique (Opérations)
  toggleOpAutoTreatment() {
    this.showOpAutoTreatment = !this.showOpAutoTreatment;
  }

  onOpAutoTreatmentProgress(message: string) {
    console.log('[OP AUTO TREATMENT] Progress:', message);
  }

  onOpAutoTreatmentResult(event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string }) {
    console.log('[OP AUTO TREATMENT] Result:', event);
    void this.promptLoadTreatedData(event, 'operations');
  }

  // Traitement Automatique (Suivi compense OP) — masqué par défaut
  toggleSuiviCompenseAutoTreatment() {
    this.showSuiviCompenseAutoTreatment = !this.showSuiviCompenseAutoTreatment;
  }

  // Traitement Automatique (Relevé)
  toggleReleveAutoTreatment() {
    this.showReleveAutoTreatment = !this.showReleveAutoTreatment;
  }

  onReleveAutoTreatmentProgress(message: string) {
    console.log('[RELEVE AUTO TREATMENT] Progress:', message);
  }

  onReleveAutoTreatmentResult(event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string }) {
    console.log('[RELEVE AUTO TREATMENT] Result:', event);
    void this.promptLoadTreatedData(event, 'releve');
  }

  // Suivi compense OP : traitement automatique (résultat chargé directement dans le suivi)
  onSuiviCompenseAutoTreatmentProgress(message: string) {
    console.log('[SUIVI COMPENSE AUTO TREATMENT] Progress:', message);
  }

  onSuiviCompenseAutoTreatmentResult(event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string }) {
    console.log('[SUIVI COMPENSE AUTO TREATMENT] Result:', event);
    void this.importTreatedSuiviCompense(event);
  }

  private async importTreatedSuiviCompense(
    event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string }
  ): Promise<void> {
    const rows = Array.isArray(event?.rows) ? event.rows : [];
    if (!rows.length) {
      await this.popupService.showWarning(
        I18nService.t('TBL.msg.leTraitementAutomatiqueNAProduit'),
        I18nService.t('TBL.ui.suiviCompenseOp')
      );
      return;
    }
    try {
      const file = await this.buildTreatedRowsFile(rows, 'suivi', event.outputName);
      const res: any = await firstValueFrom(this.suiviCompenseService.upload(file));
      const saved = Number(res?.saved ?? 0);
      const totalRead = Number(res?.totalRead ?? rows.length);
      const duplicates = Number(res?.duplicatesIgnored ?? 0);
      if (!saved) {
        await this.popupService.showWarning(
          I18nService.t('TBL.msg.aucuneLigneNAEteEnregistree', { p0: totalRead.toLocaleString('fr-FR') }) +
          I18nService.t('TBL.msg.verifiezQueLesColonnesDuModele'),
          I18nService.t('TBL.ui.suiviCompenseOp')
        );
        return;
      }
      await this.popupService.showSuccess(
        I18nService.t('TBL.msg.ligneSChargeeSSurLue', { p0: saved.toLocaleString('fr-FR'), p1: totalRead.toLocaleString('fr-FR') }) +
        `${duplicates ? I18nService.t('TBL.msg.doublonSIgnoreS', { p0: duplicates }) : ''}.`,
        I18nService.t('TBL.ui.suiviCompenseOp')
      );
      this.loadSuiviCompense();
    } catch (err: any) {
      console.error('[SUIVI COMPENSE AUTO TREATMENT] Import failed', err);
      await this.popupService.showError(
        I18nService.t('TBL.msg.impossibleDeChargerLesDonneesTraitees', { p0: err?.error?.error || err?.message || I18nService.t('COMMON.errors.unknown') }),
        I18nService.t('TBL.ui.suiviCompenseOp')
      );
    }
  }

  // Traitement Automatique unifié (page Banque)
  openAutoTreatment() {
    this.activeSection = 'traitement';
    this.showOperations = false;
    setTimeout(() => {
      const el = document.querySelector('.auto-treatment-unified');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 0);
  }

  onBankAutoTreatmentProgress(message: string) {
    console.log('[BANK AUTO TREATMENT] Progress:', message);
  }

  onBankAutoTreatmentResult(event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string }) {
    console.log('[BANK AUTO TREATMENT] Result:', event);
    void this.promptLoadTreatedData(event, 'operations');
  }

  /**
   * Après le traitement automatique : demande à l'utilisateur où charger les données
   * (opérations bancaires ou relevé bancaire), puis lance l'import correspondant.
   */
  private async promptLoadTreatedData(
    event: { rows: Record<string, any>[]; outputName: string; lineCount: number; modelName: string },
    defaultDestination: 'operations' | 'releve'
  ): Promise<void> {
    const rows = Array.isArray(event?.rows) ? event.rows : [];
    if (!rows.length) {
      await this.popupService.showWarning(
        I18nService.t('TBL.msg.leTraitementAutomatiqueNAProduit'),
        'Traitement automatique'
      );
      return;
    }

    const operationsLabel = 'Opérations bancaires';
    const releveLabel = 'Relevé bancaire';
    // Les colonnes d'un relevé (débit, crédit, date de valeur…) priment sur la destination par défaut
    // de la section : sinon un relevé part à l'import des opérations (« pays manquant ») sans
    // passer par le pop-up des informations manquantes.
    const detected = this.detectTreatedDestination(rows);
    const defaultLabel = (detected || defaultDestination) === 'releve' ? releveLabel : operationsLabel;
    const lineCount = event.lineCount || rows.length;

    const choice = await this.popupService.showSelectInput(
      I18nService.t('TBL.msg.ligneSTraiteeSAvecLe', { p0: lineCount.toLocaleString('fr-FR'), p1: event.modelName }) +
      I18nService.t('TBL.msg.ouSouhaitezVousChargerCesDonnees'),
      I18nService.t('TBL.msg.chargerLesDonneesTraitees'),
      [operationsLabel, releveLabel],
      defaultLabel
    );

    if (!choice) {
      return;
    }

    const destination: 'operations' | 'releve' = choice === releveLabel ? 'releve' : 'operations';
    await this.importTreatedRows(rows, destination, event.outputName);
  }

  /**
   * Déduit la destination des lignes traitées à partir de leurs colonnes : relevé bancaire
   * (débit/crédit, date de valeur, date comptable, libellé) ou opérations bancaires
   * (type d'opération, agence, bénéficiaire…). Retourne null si les colonnes ne tranchent pas.
   */
  private detectTreatedDestination(rows: Record<string, any>[]): 'operations' | 'releve' | null {
    const headers = new Set<string>();
    rows.slice(0, 50).forEach(row => Object.keys(row || {}).forEach(k => headers.add(this.normalizeTreatedHeader(k))));
    const count = (names: string[]) => names.filter(n => headers.has(n)).length;
    const releveScore = count(['debit', 'dbit', 'debits'])
      + count(['credit', 'crdit', 'credits'])
      + count(['datevaleur', 'datedevaleur', 'valuedate'])
      + count(['datecomptable', 'accountingdate', 'bookingdate'])
      + count(['libelle', 'narratif', 'narration', 'labelnarration', 'libellenarration']);
    const operationScore = count(['typeoperation', 'operationtype', 'transactiontype'])
      + count(['agence', 'agency', 'codeagence', 'codeproprietaire'])
      + count(['nombeneficiaire', 'beneficiaire', 'beneficiary', 'beneficiaryname'])
      + count(['compteadebiter', 'comptedebiter', 'debitaccount', 'accounttodebit'])
      + count(['modepaiement', 'paymentmode', 'paymentmethod'])
      + count(['idglpi', 'idticket', 'ticketid', 'glpiid']);
    if (releveScore >= 2 && operationScore === 0) return 'releve';
    if (operationScore >= 2 && releveScore === 0) return 'operations';
    return null;
  }

  /**
   * Import des opérations depuis le traitement automatique : si le pays ou le type d'opération
   * (obligatoires côté backend) manquent sur des lignes, demande la valeur à l'utilisateur et
   * l'applique aux lignes concernées. Retourne null si l'utilisateur annule.
   */
  private async askTreatedOperationMissingValues(rows: Record<string, any>[]): Promise<Record<string, any>[] | null> {
    const blank = (v: any) => v === null || v === undefined || String(v).trim() === '';
    const mapped = rows.map(row => this.mapTreatedRowHeaders(row, 'operations'));
    const paysManquant = (m: Record<string, any>) => blank(m['Pays']) && blank(m['Code Pays']);
    const typeManquant = (m: Record<string, any>) => blank(m['Type Opération']);
    const nbPays = mapped.filter(paysManquant).length;
    const nbType = mapped.filter(typeManquant).length;
    if (!nbPays && !nbType) return rows;

    let pays = '';
    if (nbPays) {
      const saisie = await this.popupService.showTextInput(
        I18nService.t('TBL.msg.lePaysEstAbsentPourLigne', { p0: nbPays.toLocaleString('fr-FR'), p1: rows.length.toLocaleString('fr-FR') }) +
        I18nService.t('TBL.msg.merciDeLeRenseignerLaValeur'),
        I18nService.t('TBL.msg.informationsManquantesDansLesOperations'),
        this.reconPays || '',
        I18nService.t('TBL.ui.paysCodeExMlSnCm')
      );
      pays = (saisie || '').trim();
      if (!pays) return null;
    }

    let typeOperation = '';
    if (nbType) {
      const message =
        I18nService.t('TBL.msg.leTypeDOperationEstAbsent', { p0: nbType.toLocaleString('fr-FR'), p1: rows.length.toLocaleString('fr-FR') }) +
        I18nService.t('TBL.msg.merciDeLeRenseignerLaValeur');
      const titre = I18nService.t('TBL.msg.informationsManquantesDansLesOperations');
      const types = (this.typesOperation || []).filter(Boolean);
      const saisie = types.length
        ? await this.popupService.showAutocompleteInput(message, titre, types, '')
        : await this.popupService.showTextInput(message, titre, '', I18nService.t('MSG.opTypeTitle'));
      typeOperation = (saisie || '').trim();
      if (!typeOperation) return null;
    }

    return rows.map((row, i) => {
      const out: Record<string, any> = { ...row };
      if (pays && paysManquant(mapped[i])) {
        // Retirer les colonnes pays vides d'origine pour que la valeur saisie ne soit pas écrasée
        Object.keys(out).forEach(k => {
          if (this.mapTreatedRowHeaders({ [k]: '' }, 'operations')['Pays'] !== undefined) delete out[k];
        });
        out['Pays'] = pays;
      }
      if (typeOperation && typeManquant(mapped[i])) {
        Object.keys(out).forEach(k => {
          if (this.mapTreatedRowHeaders({ [k]: '' }, 'operations')['Type Opération'] !== undefined) delete out[k];
        });
        out['Type Opération'] = typeOperation;
      }
      return out;
    });
  }

  private async importTreatedRows(
    rows: Record<string, any>[],
    destination: 'operations' | 'releve',
    outputName: string
  ): Promise<void> {
    try {
      if (destination === 'operations') {
        // Pays / type d'opération absents : les demander plutôt que rejeter toutes les lignes
        const completed = await this.askTreatedOperationMissingValues(rows);
        if (!completed) {
          await this.popupService.showWarning(
            I18nService.t('TBL.msg.importAnnuleInformationsManquantesNonRen'),
            I18nService.t('TBL.msg.chargementDesOperations')
          );
          return;
        }
        rows = completed;
      }
      const file = await this.buildTreatedRowsFile(rows, destination, outputName);

      if (destination === 'operations') {
        let res: any = await firstValueFrom(this.operationBancaireService.upload(file));
        if (res?.doublonsEnAttente) {
          // Lignes déjà en base : l'utilisateur choisit celles à charger quand même
          const decision = await this.askDoublonsDecision('operations', res.doublons || []);
          if (!decision) {
            await this.popupService.showWarning(I18nService.t('BANK_DUP.importAnnule'), I18nService.t('TBL.msg.chargementDesOperations'));
            return;
          }
          res = await firstValueFrom(this.operationBancaireService.upload(file, decision));
        }
        const saved = Number(res?.saved ?? 0);
        const totalRead = Number(res?.totalRead ?? rows.length);
        const opbDuplicates = Number(res?.duplicatesIgnored ?? 0);
        const errors = Array.isArray(res?.errors) ? res.errors.length : 0;

        if (!saved && opbDuplicates && !errors) {
          // Toutes les lignes étaient des doublons rejetés : pas un problème de colonnes
          await this.popupService.showSuccess(
            I18nService.t('BANK_DUP.aucuneLigneChargee', { p0: opbDuplicates }),
            I18nService.t('TBL.msg.chargementDesOperations')
          );
          return;
        }
        if (!saved) {
          const errorDetails = Array.isArray(res?.errors) && res.errors.length
            ? I18nService.t('TBL.msg.detail', { p0: res.errors.slice(0, 5).join('\n') })
            : '';
          const receivedColumns = Object.keys(rows[0] || {});
          const columnsInfo = receivedColumns.length
            ? I18nService.t('TBL.msg.colonnesRecuesDuTraitement', { p0: receivedColumns.join(', ') })
            : '';
          await this.popupService.showWarning(
            I18nService.t('TBL.msg.aucuneOperationNAEteEnregistree', { p0: totalRead.toLocaleString('fr-FR') }) +
            I18nService.t('TBL.msg.verifiezQueLesColonnesDuModele2') +
            errorDetails + columnsInfo,
            I18nService.t('TBL.msg.chargementDesOperations')
          );
          return;
        }

        await this.popupService.showSuccess(
          I18nService.t('TBL.msg.operationSBancaireSChargeeS', { p0: saved.toLocaleString('fr-FR'), p1: totalRead.toLocaleString('fr-FR') }) +
          `${errors ? I18nService.t('TBL.msg.avertissementS', { p0: errors }) : ''}` +
          `${opbDuplicates ? I18nService.t('TBL.msg.doublonSIgnoreS', { p0: opbDuplicates }) : ''}.`,
          I18nService.t('TBL.msg.operationsChargees')
        );
        this.showOperations = true;
        this.activeSection = 'operations';
        this.loadOperations();
        this.loadDashboardStats(false);
        return;
      }

      let res: any;
      let importDefaults: ReleveImportDefaults | undefined;
      for (;;) {
        try {
          res = await firstValueFrom(this.releveService.upload(file, importDefaults));
          if (res?.doublonsEnAttente) {
            // Lignes déjà en base : l'utilisateur choisit celles à charger quand même
            const decision = await this.askDoublonsDecision('releve', res.doublons || []);
            if (!decision) {
              await this.popupService.showWarning(I18nService.t('BANK_DUP.importAnnule'), I18nService.t('TBL.msg.chargementDuReleve'));
              return;
            }
            res = await firstValueFrom(this.releveService.upload(file, importDefaults, decision));
          }
          break;
        } catch (uploadErr: any) {
          const missing = this.getReleveMissingFields(uploadErr);
          if (!missing.length) throw uploadErr;
          // Colonnes manquantes : demander les valeurs puis relancer l'import
          const provided = await this.askReleveMissingValues(missing);
          if (!provided) {
            await this.popupService.showWarning(
              I18nService.t('TBL.msg.importAnnuleNonRenseigneS', { p0: this.describeMissingFields(missing) }),
              I18nService.t('TBL.msg.chargementDuReleve')
            );
            return;
          }
          importDefaults = { ...importDefaults, ...provided };
        }
      }
      const saved = Number(res?.count ?? 0);
      const totalRead = Number(res?.totalRead ?? rows.length);
      const duplicates = Number(res?.duplicatesIgnored ?? 0);

      if (!saved && duplicates) {
        // Toutes les lignes étaient des doublons rejetés : pas un problème de colonnes
        await this.popupService.showSuccess(
          I18nService.t('BANK_DUP.aucuneLigneChargee', { p0: duplicates }),
          I18nService.t('TBL.msg.chargementDuReleve')
        );
        return;
      }
      if (!saved) {
        const unmapped = Array.isArray(res?.unmappedHeaders) && res.unmappedHeaders.length
          ? `\nColonnes non reconnues : ${res.unmappedHeaders.join(', ')}`
          : '';
        await this.popupService.showWarning(
          I18nService.t('TBL.msg.aucuneLigneDeReleveNA', { p0: totalRead.toLocaleString('fr-FR') }) +
          `${duplicates ? I18nService.t('TBL.msg.doublonSIgnoreS2', { p0: duplicates }) : ''}${unmapped}\n` +
          I18nService.t('TBL.msg.verifiezQueLesColonnesDuModele3'),
          I18nService.t('TBL.msg.chargementDuReleve')
        );
        return;
      }

      await this.popupService.showSuccess(
        I18nService.t('TBL.msg.ligneSDeReleveChargeeS', { p0: saved.toLocaleString('fr-FR'), p1: totalRead.toLocaleString('fr-FR') }) +
        `${duplicates ? I18nService.t('TBL.msg.doublonSIgnoreS', { p0: duplicates }) : ''}.`,
        I18nService.t('TBL.msg.releveCharge')
      );
      this.showOperations = false;
      this.activeSection = 'rapports';
      this.loadLatestReleveBatch();
    } catch (err: any) {
      console.error('[BANK AUTO TREATMENT] Import failed', err);
      await this.popupService.showError(
        I18nService.t('TBL.msg.impossibleDeChargerLesDonneesTraitees', { p0: err?.error?.message || err?.message || I18nService.t('COMMON.errors.unknown') }),
        I18nService.t('TBL.msg.chargementDesDonnees')
      );
    }
  }

  /**
   * Construit un fichier Excel (.xlsx) à partir des lignes traitées, avec des en-têtes
   * normalisés vers le format attendu par l'import (opérations ou relevé).
   */
  private async buildTreatedRowsFile(
    rows: Record<string, any>[],
    destination: 'operations' | 'releve' | 'suivi',
    outputName: string
  ): Promise<File> {
    const XLSX: any = await import('xlsx');
    const mappedRows = rows.map(row => this.mapTreatedRowHeaders(row, destination));

    const headers: string[] = [];
    const seen = new Set<string>();
    for (const row of mappedRows) {
      Object.keys(row).forEach(key => {
        if (key && !seen.has(key)) {
          seen.add(key);
          headers.push(key);
        }
      });
    }

    if (!headers.length) {
      throw new Error(I18nService.t('TBL.msg.aucuneColonneExploitableDansLesDonnees'));
    }

    const aoa = [
      headers,
      ...mappedRows.map(row => headers.map(header => row[header] ?? ''))
    ];

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, destination === 'releve' ? 'Releve' : destination === 'suivi' ? 'Suivi' : 'Operations');
    const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });

    const base = (outputName || 'donnees-traitees').replace(/\.[^.]+$/, '');
    const suffix = destination === 'releve' ? 'releve' : destination === 'suivi' ? 'suivi-compense' : 'operations';
    return new File(
      [buffer],
      `${base}-${suffix}.xlsx`,
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
    );
  }

  private mapTreatedRowHeaders(row: Record<string, any>, destination: 'operations' | 'releve' | 'suivi'): Record<string, any> {
    const aliases = destination === 'releve'
      ? RELEVE_IMPORT_HEADER_ALIASES
      : destination === 'suivi'
        ? SUIVI_COMPENSE_HEADER_ALIASES
        : OPERATION_IMPORT_HEADER_ALIASES;
    const mapped: Record<string, any> = {};
    Object.entries(row || {}).forEach(([key, value]) => {
      const normalized = this.normalizeTreatedHeader(key);
      const header = aliases[normalized] || key;
      if (!header) return;
      mapped[header] = this.coerceTreatedValue(header, value);
    });
    return mapped;
  }

  private normalizeTreatedHeader(label: string): string {
    return (label || '')
      // Le traitement produit parfois « é » sous forme de caractère de remplacement (« op�ration »)
      .replace(/�/g, 'e')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }

  /**
   * Convertit les valeurs texte du modèle en types exploitables par l'import backend
   * (notamment les montants formatés « 2,455,108 » ou « 139 474,44 »).
   */
  private coerceTreatedValue(header: string, value: any): any {
    if (value === null || value === undefined || value === '') {
      return value;
    }

    const numericHeaders = new Set([
      'montant',
      'debit',
      'credit',
      'soldecourant',
      'soldedisponibledecloture',
      'soldedisponiblealouverture',
      'soldecomptabledouverture',
      'soldecomptabledecloture',
      'depottotal',
      'totaldesretraits',
      'totalretraits'
    ]);

    if (numericHeaders.has(this.normalizeTreatedHeader(header))) {
      const parsed = this.parseTreatedNumber(value);
      if (parsed !== null) {
        return parsed;
      }
    }

    return value;
  }

  private parseTreatedNumber(raw: any): number | null {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw : null;
    }

    let text = String(raw).trim();
    if (!text) {
      return null;
    }

    // Retire les espaces, espaces insécables, apostrophes et symboles monétaires.
    text = text
      .replace(/[\s\u00A0\u202F']/g, '')
      .replace(/[^0-9.,+\-]/g, '');

    if (!text) {
      return null;
    }

    const lastComma = text.lastIndexOf(',');
    const lastDot = text.lastIndexOf('.');

    if (lastComma !== -1 && lastDot !== -1) {
      if (lastComma > lastDot) {
        // Format 1.234,56 : le point sépare les milliers, la virgule les décimales.
        text = text.replace(/\./g, '').replace(',', '.');
      } else {
        // Format 1,234.56 : la virgule sépare les milliers, le point les décimales.
        text = text.replace(/,/g, '');
      }
    } else if (lastComma !== -1) {
      const parts = text.split(',');
      const isThousands = parts.length > 1 && parts.slice(1).every(part => /^\d{3}$/.test(part));
      text = isThousands ? text.replace(/,/g, '') : text.replace(',', '.');
    } else if (lastDot !== -1) {
      const parts = text.split('.');
      const isThousands = parts.length > 1 && parts.slice(1).every(part => /^\d{3}$/.test(part));
      if (isThousands) {
        text = text.replace(/\./g, '');
      }
    }

    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  openCreateOperation() {
    this.showCreateOperationPopup = true;
    this.createOperationForm = {
      numeroCompte: '',
      nomCompte: '',
      banque: '',
      pays: '',
      dateComptable: new Date().toISOString().split('T')[0], // Date du jour
      dateValeur: '',
      libelle: '',
      debit: null,
      credit: null,
      devise: 'XAF',
      reconStatus: 'KO' as 'OK' | 'KO'
    };
  }

  closeCreateOperationPopup() {
    this.showCreateOperationPopup = false;
  }

  /**
   * Génère la référence selon le format: YYYYMMDD-AGENCE_PREFIX-AMOUNT
   * Exemple: 20261102-ONUF6-2455108
   */
  generateReference(typeOperation: string, agence: string, dateComptable: string, montant?: number): string {
    if (!agence || !dateComptable) return '';
    
    // Formater la date: YYYYMMDD
    const date = new Date(dateComptable);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const dateStr = `${year}${month}${day}`;
    
    // Agence: prendre les 6 premiers caractères
    const agencePrefix = agence.substring(0, 6);
    
    // Montant: sans virgules, sans décimales
    const amountStr = montant ? Math.abs(montant).toString().replace(/[,.]/g, '') : '';
    
    // Format: YYYYMMDD-AGENCE_PREFIX-AMOUNT
    return `${dateStr}-${agencePrefix}-${amountStr}`;
  }

  get createOperationMontant(): number {
    const debit = Number(this.createOperationForm.debit) || 0;
    const credit = Number(this.createOperationForm.credit) || 0;
    return credit - debit;
  }

  isCreateOperationFormValid(): boolean {
    const f = this.createOperationForm;
    const debit = Number(f.debit) || 0;
    const credit = Number(f.credit) || 0;
    // Une seule colonne renseignée (Débit ou Crédit), comme dans le relevé
    return !!(f.numeroCompte && f.dateComptable && f.libelle && ((debit > 0) !== (credit > 0)));
  }

  saveCreateOperation() {
    if (!this.isCreateOperationFormValid()) {
      this.popupService.showError(I18nService.t('TBL.msg.veuillezRemplirTousLesChampsObligatoires'));
      return;
    }

    this.creatingOperation = true;
    const f = this.createOperationForm;
    const debit = Number(f.debit) || 0;
    const credit = Number(f.credit) || 0;

    // Champs alignés sur le tableau du relevé bancaire
    const operationData = {
      numeroCompte: f.numeroCompte.trim(),
      nomCompte: f.nomCompte,
      banque: f.banque,
      pays: f.pays?.trim() || undefined,
      dateComptable: f.dateComptable,
      dateValeur: f.dateValeur || f.dateComptable,
      libelle: f.libelle,
      debit: debit || null,
      credit: credit || null,
      montant: Math.abs(this.createOperationMontant),
      devise: f.devise,
      reconStatus: f.reconStatus
    };

    console.log('💾 Création d\'opération bancaire:', operationData);

    // Seule écriture : une ligne de relevé (releve_bancaire). Un doublon est refusé.
    this.releveService.create(operationData).subscribe({
      next: () => this.onReleveLineCreated(),
      error: (err) => this.onReleveCreateError(err)
    });
  }

  private onReleveLineCreated() {
    this.creatingOperation = false;
    this.closeCreateOperationPopup();
    // Afficher la ligne ajoutée : toutes les lignes du relevé, page 1
    this.releveSelectedBatchId = 'ALL';
    this.refreshRelevesFromApiWithFilters();
    this.popupService.showSuccess(I18nService.t('TBL.msg.ligneAjouteeAuReleveBancaire'));
  }

  private onReleveCreateError(err: any) {
    console.error('❌ Erreur lors de la création de la ligne de relevé:', err);
    const detail = typeof err?.error === 'string' ? err.error : (err?.message || '');
    const message = err?.status === 409
      ? I18nService.t('TBL.msg.cetteLigneDeReleveExisteDeja')
      : I18nService.t('TBL.msg.erreurLorsDeLAjoutDe') + (detail ? ' : ' + detail : '');
    this.popupService.showError(message);
    this.creatingOperation = false;
  }

  goToComptes() {
    this.activeSection = 'comptes';
    this.showOperations = false;
    this.router.navigate(['/comptes'], { queryParams: { filterCategorie: 'Banque' } });
  }

  openRapports() {
    this.activeSection = 'rapports';
    this.showOperations = false;
    this.loadLatestReleveBatch();
  }

  openSecurite() {
    this.activeSection = 'securite';
    this.showOperations = false;
    this.loadLatestReleveBatch();
    // Forcer la mise à jour de l'affichage des relevés filtrés
    setTimeout(() => {
      this.applyReleveFilters();
    }, 100);
  }

  // ----- Bouton « Actualiser » (Opérations, Relevé, Suivi compense OP, Réconciliation banque) -----
  /** Vrai pendant un rechargement lancé par le bouton « Actualiser » : désactive le bouton et fait tourner l'icône. */
  actualisationEnCours = false;

  /**
   * Recharge les données de la section affichée depuis le serveur, sans toucher aux filtres saisis :
   * les filtres sont réappliqués aux nouvelles lignes et la page courante est conservée quand elle existe encore.
   */
  actualiserSection() {
    if (this.actualisationEnCours) return;
    const fin = () => { this.actualisationEnCours = false; };
    switch (this.activeSection) {
      case 'operations':
        // loadOperations réapplique les filtres et garde la page courante
        this.actualisationEnCours = true;
        this.loadOperations(fin);
        break;
      case 'rapports':
        this.actualisationEnCours = true;
        this.actualiserReleves(fin);
        break;
      case 'suivi-compense':
        this.actualisationEnCours = true;
        this.loadSuiviCompense(fin);
        break;
      case 'securite':
        this.actualisationEnCours = true;
        this.actualiserReconciliation(fin);
        break;
    }
  }

  /** Recharge tous les lots de relevés, puis restaure le lot choisi, les filtres et la page. */
  private actualiserReleves(onLoaded: () => void) {
    const lot = this.releveSelectedBatchId;
    const page = this.relevePage;
    // loadLatestReleveBatch filtre l'appel par lot : on charge tous les lots pour garder la liste de choix complète.
    this.releveSelectedBatchId = 'ALL';
    this.loadLatestReleveBatch(() => {
      if (lot && this.releveBatchOptions.some(o => o.id === lot)) {
        this.releveSelectedBatchId = lot;
      }
      this.releveRows = this.getFilteredRelevesByStatusAndBatch();
      this.releveSetPage(page);
      this.updatePagedReconciliationResults();
      onLoaded();
    });
  }

  /** Recharge opérations et relevés, puis relance la réconciliation avec le pays, la date et la vue choisis. */
  private actualiserReconciliation(onLoaded: () => void) {
    const vue = this.reconView;
    const lot = this.releveSelectedBatchId;
    let restants = 2;
    const etapeTerminee = () => {
      if (--restants > 0) return;
      if (lot && this.releveBatchOptions.some(o => o.id === lot)) {
        this.releveSelectedBatchId = lot;
      }
      this.releveRows = this.getFilteredRelevesByStatusAndBatch();
      // Le drapeau doit être levé avant reconcile : il masque les réconciliations automatiques des chargeurs.
      onLoaded();
      if (this.operations?.length && this.releveRows?.length) {
        this.reconcile(true);
        // reconcile choisit une vue par défaut : on revient à celle que l'utilisateur regardait.
        this.reconView = this.reconVoirTout ? 'all' : vue;
      }
      this.updatePagedReconciliationResults();
    };
    this.releveSelectedBatchId = 'ALL';
    this.loadOperations(etapeTerminee);
    this.loadLatestReleveBatch(etapeTerminee);
  }

  // ----- Filtres Relevé Bancaire -----
  releveFilterNumeroCompte: string = '';
  releveFilterBanque: string = '';
  releveFilterPays: string = '';
  releveFilterReconStatus: '' | 'En cours' | 'OK' | 'Clôturé' | 'KO' = '' as any;
  releveFilterDateDebut: string = '';
  releveFilterDateFin: string = '';
  releveFilterDateField: 'comptable' | 'valeur' = 'comptable';
  // Colonne montant du tableau relevé
  releveFilterMontantMin: number | null = null;
  releveFilterMontantMax: number | null = null;

  // Méthode pour extraire le code pays des 2 dernières lettres de la banque
  private extractCountryCodeFromBank(banque: string): string {
    if (!banque || typeof banque !== 'string') return '';
    
    // Nettoyer le nom de la banque et extraire les 2 dernières lettres
    const cleanBanque = banque.trim().toUpperCase();
    if (cleanBanque.length < 2) return '';
    
    // Extraire les 2 dernières lettres
    const countryCode = cleanBanque.slice(-2);
    
    console.log('[RECON][DEBUG] extractCountryCodeFromBank:', {
      banque: banque,
      cleanBanque: cleanBanque,
      countryCode: countryCode
    });
    
    return countryCode;
  }

  paysLabel(code: string): string { return countryDisplayLabel(code) || code; }

  /** Pays présents dans les lignes de relevé chargées (libellés), pour le filtre. */
  get relevePaysOptions(): string[] {
    return normalizeCountryFilterOptions(((this.releveAllRows || []) as any[]).map(r => r?.pays));
  }

  applyReleveFilters() {
    // Si on a déjà des données, juste appliquer le filtre local
    if (this.releveAllRows && this.releveAllRows.length > 0) {
      this.releveRows = this.getFilteredRelevesByStatusAndBatch();
      this.updatePagedReconciliationResults();
      console.log('[RECON][DEBUG] applyReleveFilters - local filter applied:', {
        totalRows: this.releveAllRows.length,
        filteredRows: this.releveRows.length,
        filter: this.releveFilterReconStatus
      });
    } else {
      // Sinon, recharger depuis l'API
      this.refreshRelevesFromApiWithFilters();
    }
  }

  resetReleveFilters() {
    this.releveFilterMontantMin = null;
    this.releveFilterMontantMax = null;
    this.releveFilterNumeroCompte = '';
    this.releveFilterBanque = '';
    this.releveFilterNumeroComptes = [];
    this.releveFilterBanques = [];
    this.releveFilterPays = '';
    this.releveFilterReconStatus = '' as any;
    this.releveFilterDateDebut = '';
    this.releveFilterDateFin = '';
    this.releveFilterDateField = 'comptable';
    this.refreshRelevesFromApiWithFilters();
  }

  private buildReleveFilterPayload(): any {
    const filter: any = {};
    const add = (k: string, v: any) => { if (v !== undefined && v !== null && String(v).trim() !== '') filter[k] = v; };
    if (this.releveSelectedBatchId && this.releveSelectedBatchId !== 'ALL') add('batchId', this.releveSelectedBatchId);
    add('numeroCompte', this.releveFilterNumeroCompte);
    add('banque', this.releveFilterBanque);
    add('reconStatus', this.releveFilterReconStatus);
    add('dateDebut', this.releveFilterDateDebut);
    add('dateFin', this.releveFilterDateFin);
    add('dateField', this.releveFilterDateField);
    return filter;
  }

  private refreshRelevesFromApiWithFilters() {
    const filter = this.buildReleveFilterPayload();
    this.releveService.list(filter, 'BANQUE').subscribe({
      next: (rows) => {
        const all = trierParDateDesc(Array.isArray(rows) ? [...rows] : [], r => r.dateComptable || r.dateValeur);
        this.releveAllRows = all;
        // Reappliquer sélection de lot si ALL choisi, sinon conserver l’option en cours
        this.updateReleveBatchOptionsFromRows(all);
        this.releveRows = this.getFilteredRelevesByStatusAndBatch();
        this.updatePagedReconciliationResults();
      },
      error: () => {}
    });
  }

  private updateReleveBatchOptionsFromRows(rows: any[]) {
    const groups: Record<string, any[]> = {};
    rows.forEach((r: any) => {
      const bid = r.batchId || 'default';
      if (!groups[bid]) groups[bid] = [];
      groups[bid].push(r);
    });
    this.releveBatchOptions = Object.keys(groups).map(k => ({ id: k, label: k, count: groups[k].length }));
    if (!this.releveSelectedBatchId || !this.releveBatchOptions.some(o => o.id === this.releveSelectedBatchId)) {
      this.releveSelectedBatchId = 'ALL';
    }
  }

  getFilteredRelevesByStatusAndBatch() {
    // Source: tous les relevés puis filtrage par lot
    let base = this.releveAllRows || [];
    if (this.releveSelectedBatchId && this.releveSelectedBatchId !== 'ALL') {
      base = base.filter((r: any) => (r && (r as any).batchId) === this.releveSelectedBatchId);
    }
    
    // Appliquer tous les filtres
    let filtered = base;
    
    // Filtre par numéro de compte (sélection multiple)
    if (this.releveFilterNumeroComptes.length) {
      filtered = filtered.filter((r: any) => this.releveFilterNumeroComptes.includes((r.numeroCompte ?? '').toString().trim()));
    }

    // Filtre par banque (sélection multiple)
    if (this.releveFilterBanques.length) {
      filtered = filtered.filter((r: any) => this.releveFilterBanques.includes((r.banque ?? '').toString().trim()));
    }

    // Filtre par pays (colonne pays du relevé)
    if (this.releveFilterPays) {
      filtered = filtered.filter((r: any) => countriesMatch(r.pays, this.releveFilterPays));
    }

    // Filtre par dates
    if (this.releveFilterDateDebut || this.releveFilterDateFin) {
      filtered = filtered.filter((r: any) => {
        const dateField = this.releveFilterDateField === 'valeur' ? r.dateValeur : r.dateComptable;
        return this.dateDansIntervalle(dateField, this.releveFilterDateDebut, this.releveFilterDateFin);
      });
    }
    
    // Filtre par statut de réconciliation
    if (this.releveFilterReconStatus) {
      filtered = filtered.filter(r => this.getReleveNiveauStatus(r) === this.releveFilterReconStatus);
    }

    // Colonne montant du tableau (valeur absolue)
    filtered = filtered.filter((r: any) =>
      (this.releveFilterMontantMin == null || Math.abs(Number(r.montant ?? 0)) >= Number(this.releveFilterMontantMin))
      && (this.releveFilterMontantMax == null || Math.abs(Number(r.montant ?? 0)) <= Number(this.releveFilterMontantMax))
    );

    return filtered;
  }

  // Met en avant et reste sur la liste des comptes Banque dans la page Banque
  highlightBankAccounts() {
    // Reste sur la page Banque et affiche la section Comptes de Banque
    this.activeSection = 'home';
    this.showOperations = false;
    // Si la liste est vide, charger; sinon, faire un petit scroll
    if (!this.comptesBanque || this.comptesBanque.length === 0) {
      this.loadComptesBanque();
    }
    setTimeout(() => {
      const el = document.querySelector('.section-header h2');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 0);
  }

  // Relevé bancaire import
  releveSelectedFile: File | null = null;
  releveUploading = false;
  releveBatchId: string | null = null;
  releveRows: ReleveBancaireRow[] = [];
  // Tous les relevés (tous lots)
  releveAllRows: ReleveBancaireRow[] = [];
  // Liste des lots disponibles
  releveBatchOptions: Array<{ id: string; label: string; count: number }> = [];
  // Filtre de lot sélectionné (ALL = tous les lots)
  releveSelectedBatchId: string = 'ALL';
  // Pagination Relevé
  relevePage = 1;
  relevePageSize = 10;
  releveMessage: string | null = null;
  releveMessageKind: 'info' | 'success' | 'error' = 'info';

  // Total pages calculé pour la pagination de l'aperçu
  get releveTotalPages(): number {
    const size = this.relevePageSize || 10;
    const total = (this.filteredReleveRowsForImport || []).length;
    const pages = Math.ceil(total / size);
    return pages > 0 ? pages : 1;
  }

  onReleveFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.releveSelectedFile = input.files && input.files.length ? input.files[0] : null;
    if (this.releveSelectedFile) {
      this.releveMessageKind = 'info';
      this.releveMessage = I18nService.t('TBL.msg.fichierSelectionne', { p0: this.releveSelectedFile.name });
    }
  }

  /** Pop-up de chargement manuel : avancement de l'envoi, traitement, puis notification de fin. */
  importPopup: { visible: boolean; title: string; phase: 'upload' | 'server' | 'success' | 'error'; percent: number; message: string } =
    { visible: false, title: '', phase: 'upload', percent: 0, message: '' };

  private openImportPopup(title: string): void {
    this.importPopup = { visible: true, title, phase: 'upload', percent: 0, message: '' };
  }

  private onImportUploadProgress(percent: number): void {
    this.importPopup = { ...this.importPopup, percent, phase: percent >= 100 ? 'server' : 'upload' };
  }

  private finishImportPopup(message: string, kind: string): void {
    this.importPopup = { ...this.importPopup, phase: kind === 'error' ? 'error' : 'success', percent: 100, message };
  }

  closeImportPopup(): void {
    this.importPopup = { ...this.importPopup, visible: false };
  }

  // ── Doublons à l'import (opérations / relevé) : lignes déjà présentes en base ──
  // Le serveur n'enregistre rien tant que l'utilisateur n'a pas choisi : les lignes cochées
  // sont chargées avec les lignes nouvelles, les lignes non cochées sont rejetées.
  doublonsPopup: {
    visible: boolean;
    kind: 'operations' | 'releve';
    lignes: DoublonImportLigne[];
    coches: Set<number>;
    colonnes: string[];
  } = { visible: false, kind: 'operations', lignes: [], coches: new Set(), colonnes: [] };
  private doublonsResolver: ((d: DecisionDoublons | null) => void) | null = null;

  /** Ouvre le pop-up des doublons ; résout la décision, ou null si l'import est annulé. */
  private askDoublonsDecision(kind: 'operations' | 'releve', lignes: DoublonImportLigne[]): Promise<DecisionDoublons | null> {
    const colonnes = kind === 'operations'
      ? ['dateOperation', 'agence', 'typeOperation', 'montant', 'reference', 'banque', 'pays']
      : ['numeroCompte', 'dateComptable', 'dateValeur', 'libelle', 'montant', 'banque'];
    this.doublonsPopup = { visible: true, kind, lignes, coches: new Set(), colonnes };
    return new Promise(resolve => { this.doublonsResolver = resolve; });
  }

  get doublonsTousCoches(): boolean {
    const p = this.doublonsPopup;
    return p.lignes.length > 0 && p.coches.size === p.lignes.length;
  }

  toggleDoublon(ligne: number): void {
    const coches = new Set(this.doublonsPopup.coches);
    if (coches.has(ligne)) coches.delete(ligne); else coches.add(ligne);
    this.doublonsPopup = { ...this.doublonsPopup, coches };
  }

  toggleTousDoublons(): void {
    const coches = this.doublonsTousCoches ? new Set<number>() : new Set(this.doublonsPopup.lignes.map(l => l.ligne));
    this.doublonsPopup = { ...this.doublonsPopup, coches };
  }

  /** Charge les lignes cochées, rejette les autres. */
  validerDoublons(): void {
    this.resoudreDoublons({ acceptes: Array.from(this.doublonsPopup.coches) });
  }

  /** Rejette tous les doublons (les lignes nouvelles sont chargées). */
  rejeterTousDoublons(): void {
    this.resoudreDoublons({ acceptes: [] });
  }

  /** Annule tout l'import : rien n'est chargé. */
  annulerDoublons(): void {
    this.resoudreDoublons(null);
  }

  private resoudreDoublons(decision: DecisionDoublons | null): void {
    this.doublonsPopup = { ...this.doublonsPopup, visible: false };
    this.doublonsResolver?.(decision);
    this.doublonsResolver = null;
  }

  formatDoublonValeur(colonne: string, valeur: any): string {
    if (valeur === null || valeur === undefined || valeur === '') return '—';
    if (colonne === 'montant') return Number(valeur).toLocaleString('fr-FR');
    if (colonne.startsWith('date')) {
      const s = String(valeur);
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
    }
    return String(valeur);
  }

  // ── Colonnes obligatoires absentes du relevé importé (pays, numéro de compte, nom, banque) ──
  releveMissingPopup: {
    visible: boolean;
    fields: ReleveMissingField[];
    values: { numeroCompte: string; nomCompte: string; banque: string; pays: string };
    submitted: boolean;
  } = { visible: false, fields: [], values: { numeroCompte: '', nomCompte: '', banque: '', pays: '' }, submitted: false };
  private releveMissingResolver: ((v: ReleveImportDefaults | null) => void) | null = null;

  /** Ordre d'affichage : le pays est toujours proposé en premier, il cloisonne les autres listes. */
  readonly releveMissingChamps: ReleveMissingField[] = ['pays', 'numeroCompte', 'nomCompte', 'banque'];
  readonly releveMissingLabels: Record<ReleveMissingField, string> = {
    pays: 'TBL.ui.paysCodeExMlSnCm',
    numeroCompte: 'TBL.accountNumber',
    nomCompte: 'TBL.accountName',
    banque: 'TBL.bank'
  };
  readonly releveMissingErreurs: Record<ReleveMissingField, string> = {
    pays: 'TBL.ui.merciDeRenseignerLePays',
    numeroCompte: 'TBL.ui.merciDeRenseignerLeNumeroDe',
    nomCompte: 'TBL.ui.merciDeRenseignerLeNomDu',
    banque: 'TBL.ui.merciDeRenseignerLaBanque'
  };
  /** Comptes déjà présents dans les relevés (alimentent les listes déroulantes avec recherche). */
  private releveComptesConnus: ReleveCompteConnu[] = [];
  releveMissingOptions: Record<ReleveMissingField, { value: string; label: string }[]> = {
    pays: [], numeroCompte: [], nomCompte: [], banque: []
  };
  private static readonly RELEVE_MISSING_MAX_OPTIONS = 100;

  /** Détecte la réponse 422 du backend listant les champs à renseigner. */
  private getReleveMissingFields(err: any): ReleveMissingField[] {
    const fields = err?.status === 422 ? err?.error?.missingFields : null;
    return Array.isArray(fields)
      ? fields.filter((f: string): f is ReleveMissingField => f === 'numeroCompte' || f === 'nomCompte' || f === 'banque' || f === 'pays')
      : [];
  }

  /** Ouvre la pop-up et retourne les valeurs saisies, ou null si l'utilisateur annule. */
  private askReleveMissingValues(fields: ReleveMissingField[]): Promise<ReleveImportDefaults | null> {
    this.releveMissingPopup = { visible: true, fields, values: { numeroCompte: '', nomCompte: '', banque: '', pays: '' }, submitted: false };
    this.releveComptesConnus = [];
    this.refreshReleveMissingOptions();
    // Rechargé à chaque ouverture : une valeur saisie lors d'un import précédent est proposée
    this.releveService.comptesConnus().subscribe({
      next: list => {
        this.releveComptesConnus = list || [];
        const paysConnus = this.valeursDistinctes(this.releveComptesConnus.map(c => countryIsoCode(c.pays) || c.pays));
        if (paysConnus.length === 1 && !this.releveMissingPopup.values.pays.trim()) {
          this.releveMissingPopup.values.pays = paysConnus[0];
        }
        this.refreshReleveMissingOptions();
      },
      error: () => { /* listes vides : la saisie libre reste possible */ }
    });
    return new Promise(resolve => { this.releveMissingResolver = resolve; });
  }

  isReleveMissingRequired(field: ReleveMissingField): boolean {
    return this.releveMissingPopup.fields.includes(field);
  }

  /** Champs affichés : le pays toujours, les autres seulement s'ils manquent dans le fichier. */
  get releveMissingChampsAffiches(): ReleveMissingField[] {
    return this.releveMissingChamps.filter(f => f === 'pays' || this.isReleveMissingRequired(f));
  }

  onReleveMissingInput(field: ReleveMissingField, value: string): void {
    this.releveMissingPopup.values[field] = value ?? '';
    this.refreshReleveMissingOptions();
  }

  /** Choix d'un compte connu : complète le nom, la banque et le pays associés s'ils sont vides. */
  onReleveMissingOptionSelected(field: ReleveMissingField, value: string): void {
    this.releveMissingPopup.values[field] = value ?? '';
    if (field === 'numeroCompte' || field === 'nomCompte') {
      const correspondants = this.comptesConnusCloisonnes(field).filter(c => c[field] === value);
      const v = this.releveMissingPopup.values;
      const completer = (f: ReleveMissingField, valeurs: string[]) => {
        const uniques = this.valeursDistinctes(valeurs);
        if (uniques.length === 1 && !v[f].trim()) v[f] = uniques[0];
      };
      if (field === 'numeroCompte') completer('nomCompte', correspondants.map(c => c.nomCompte));
      else completer('numeroCompte', correspondants.map(c => c.numeroCompte));
      completer('banque', correspondants.map(c => c.banque));
      completer('pays', correspondants.map(c => countryIsoCode(c.pays) || c.pays));
    }
    this.refreshReleveMissingOptions();
  }

  /** Entrée : valide la pop-up, sauf si elle sert à choisir une option de la liste. */
  onReleveMissingEnter(event: Event, panelOpen: boolean): void {
    if (event.defaultPrevented || panelOpen) return;
    this.confirmReleveMissing();
  }

  /** Pays saisi s'il est reconnu (code, nom ou valeur déjà présente), sinon vide : pas de cloisonnement. */
  private releveMissingPaysEffectif(): string {
    const saisi = this.releveMissingPopup.values.pays.trim();
    if (!saisi) return '';
    if (countryIsoCode(saisi)) return saisi;
    return this.releveComptesConnus.some(c => c.pays.trim().toLowerCase() === saisi.toLowerCase()) ? saisi : '';
  }

  /**
   * Comptes connus pour la liste d'un champ : cloisonnés par le pays choisi et, pour le numéro / nom,
   * par la banque si elle correspond à une banque connue.
   */
  private comptesConnusCloisonnes(field: ReleveMissingField): ReleveCompteConnu[] {
    if (field === 'pays') return this.releveComptesConnus;
    const pays = this.releveMissingPaysEffectif();
    const banque = this.releveMissingPopup.values.banque.trim().toLowerCase();
    const banqueConnue = field !== 'banque' && !!banque
      && this.releveComptesConnus.some(c => c.banque.toLowerCase() === banque);
    return this.releveComptesConnus.filter(c =>
      (!pays || countriesMatch(c.pays, pays)) &&
      (!banqueConnue || c.banque.toLowerCase() === banque));
  }

  private refreshReleveMissingOptions(): void {
    const v = this.releveMissingPopup.values;
    const filtrer = (items: { value: string; label: string }[], saisie: string) => {
      const q = saisie.trim().toLowerCase();
      const res = q
        ? items.filter(o => o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q))
        : items.slice();
      // Les valeurs commençant par la saisie d'abord (recherche par début de numéro de compte)
      const debut = (o: { value: string; label: string }) =>
        q && (o.value.toLowerCase().startsWith(q) || o.label.toLowerCase().startsWith(q)) ? 0 : 1;
      return res
        .sort((a, b) => debut(a) - debut(b) || a.label.localeCompare(b.label, 'fr', { numeric: true }))
        .slice(0, BanqueComponent.RELEVE_MISSING_MAX_OPTIONS);
    };
    const simple = (field: 'numeroCompte' | 'nomCompte' | 'banque') =>
      filtrer(this.valeursDistinctes(this.comptesConnusCloisonnes(field).map(c => c[field]))
        .map(x => ({ value: x, label: x })), v[field]);

    const codesPays = this.valeursDistinctes([
      ...this.releveComptesConnus.map(c => countryIsoCode(c.pays) || c.pays.trim()),
      ...knownCountryCodes()
    ]);
    const paysOptions = codesPays.map(code => {
      const nom = countryDisplayLabel(code);
      return { value: code, label: nom && nom !== code ? `${nom} (${code})` : code };
    });
    this.releveMissingOptions = {
      pays: filtrer(paysOptions, v.pays),
      numeroCompte: simple('numeroCompte'),
      nomCompte: simple('nomCompte'),
      banque: simple('banque')
    };
  }

  get releveMissingValid(): boolean {
    const p = this.releveMissingPopup;
    return p.fields.every(f => !!p.values[f].trim());
  }

  confirmReleveMissing(): void {
    this.releveMissingPopup = { ...this.releveMissingPopup, submitted: true };
    if (!this.releveMissingValid) return;
    const v = this.releveMissingPopup.values;
    const out: ReleveImportDefaults = {};
    if (this.releveMissingPopup.fields.includes('numeroCompte')) out.numeroCompte = v.numeroCompte.trim();
    if (this.releveMissingPopup.fields.includes('nomCompte')) out.nomCompte = v.nomCompte.trim();
    if (this.releveMissingPopup.fields.includes('banque')) out.banque = v.banque.trim();
    // Le pays (toujours proposé) ne s'applique qu'aux lignes sans pays ; envoyé en code ISO si reconnu
    if (v.pays.trim()) out.pays = countryIsoCode(v.pays) || v.pays.trim();
    this.releveMissingPopup = { ...this.releveMissingPopup, visible: false };
    this.releveMissingResolver?.(out);
    this.releveMissingResolver = null;
  }

  cancelReleveMissing(): void {
    this.releveMissingPopup = { ...this.releveMissingPopup, visible: false };
    this.releveMissingResolver?.(null);
    this.releveMissingResolver = null;
  }

  describeMissingFields(fields: ReleveMissingField[]): string {
    const label = (f: ReleveMissingField) => f === 'numeroCompte' ? 'le numéro de compte' : f === 'nomCompte' ? 'le nom du compte' : f === 'banque' ? 'la banque' : 'le pays';
    return fields.map(label).join(', ').replace(/, ([^,]*)$/, ' et $1');
  }

  async uploadReleve() {
    const file = this.releveSelectedFile;
    if (!file) return;
    this.releveUploading = true;
    this.releveBatchId = null;
    this.releveRows = [];
    this.releveMessageKind = 'info';
    this.releveMessage = I18nService.t('OPL.Importencours');
    this.openImportPopup(I18nService.t('TBL.msg.importDuReleveBancaire'));
    let defaults: ReleveImportDefaults | undefined;
    try {
      for (;;) {
        try {
          let res = await this.releveService.uploadWithProgress(file, pct => this.onImportUploadProgress(pct), defaults);
          if (res?.doublonsEnAttente) {
            // Lignes déjà en base : rien n'est enregistré tant que l'utilisateur n'a pas choisi
            this.closeImportPopup();
            const decision = await this.askDoublonsDecision('releve', res.doublons || []);
            if (!decision) {
              this.releveUploading = false;
              this.releveMessageKind = 'info';
              this.releveMessage = I18nService.t('BANK_DUP.importAnnule');
              return;
            }
            this.openImportPopup(I18nService.t('TBL.msg.importDuReleveBancaire'));
            res = await this.releveService.uploadWithProgress(file, pct => this.onImportUploadProgress(pct), defaults, decision);
          }
          this.applyReleveUploadResult(res);
          break;
        } catch (err: any) {
          const missing = this.getReleveMissingFields(err);
          if (!missing.length) throw err;
          // Colonnes manquantes : demander les valeurs puis relancer l'import
          this.closeImportPopup();
          const provided = await this.askReleveMissingValues(missing);
          if (!provided) {
            this.releveUploading = false;
            this.releveMessageKind = 'info';
            this.releveMessage = I18nService.t('TBL.msg.importAnnuleNonRenseigneS', { p0: this.describeMissingFields(missing) });
            return;
          }
          defaults = { ...defaults, ...provided };
          this.openImportPopup(I18nService.t('TBL.msg.importDuReleveBancaire'));
        }
      }
    } catch {
      this.releveUploading = false;
      this.releveMessageKind = 'error';
      this.releveMessage = I18nService.t('TBL.msg.importDuReleveBancaireEchoue');
      this.totalReleveLignes = 0;
    }
    this.finishImportPopup(this.releveMessage, this.releveMessageKind);
  }

  private applyReleveUploadResult(res: ReleveUploadResponse): void {
    this.releveBatchId = res.batchId;
    this.releveRows = (res.rows || []).map(r => ({
      ...r,
      dateComptable: r.dateComptable ? new Date(r.dateComptable as any) : undefined,
      dateValeur: r.dateValeur ? new Date(r.dateValeur as any) : undefined
    }));
    this.releveUploading = false;
    this.releveMessageKind = 'success';
    const baseMsg = I18nService.t('TBL.msg.fichierImporteAvecSuccesLignes', { p0: res.count });
    const dupMsg = res.duplicatesIgnored ? I18nService.t('TBL.msg.doublonSIgnoreS2', { p0: res.duplicatesIgnored }) : '';
    this.releveMessage = `${baseMsg}${dupMsg} Batch: ${this.releveBatchId}`;
    // Mettre à jour le compteur des lignes de relevé (batch importé)
    this.totalReleveLignes = this.releveRows.length;
    // Alerts
    const msgs: string[] = [];
    if (res.duplicatesIgnored) msgs.push(`${res.duplicatesIgnored} doublon(s) ignoré(s)`);
    if (res.unmappedHeaders && res.unmappedHeaders.length) msgs.push(`Colonnes non reconnues: ${res.unmappedHeaders.join(', ')}`);
    if (res.totalRead && res.count !== undefined) msgs.push(`Lues: ${res.totalRead}, conservées: ${res.count}`);
    if (msgs.length) {
      this.releveMessage += ` | ${msgs.join(' | ')}`;
    }
  }

  // Suivi compense OP
  private suiviCompenseService = inject(SuiviCompenseOpService);
  suiviCompenseRows: SuiviCompenseOp[] = [];
  suiviCompenseSelectedFile: File | null = null;
  suiviCompenseUploading = false;
  suiviCompenseLoading = false;
  suiviCompenseMessage: string | null = null;
  suiviCompenseMessageKind: 'info' | 'success' | 'error' = 'info';
  // Pagination du suivi compense OP
  suiviCompensePage = 1;
  suiviCompensePageSize = 10;

  // Filtres alignés sur les colonnes du tableau du suivi compense OP
  suiviFilters: {
    dateDebut: string;
    dateFin: string;
    codeAgence: string;
    banque: string;
    compteBancaire: string;
    montant: number | null;
    modePaiement: string;
    reference: string;
    idTicket: string;
    service: string;
    reseau: string;
    pays: string;
  } = {
    dateDebut: '', dateFin: '', codeAgence: '', banque: '', compteBancaire: '', montant: null,
    modePaiement: '', reference: '', idTicket: '', service: '', reseau: '', pays: ''
  };

  /** Pays présents dans le suivi compense OP (liste du filtre et du formulaire). */
  get suiviPaysOptions(): string[] {
    const set = new Set<string>();
    for (const r of this.suiviCompenseRows) {
      const p = (r.pays || '').trim();
      if (p) set.add(p);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  get filteredSuiviCompenseRows(): SuiviCompenseOp[] {
    const f = this.suiviFilters;
    return this.suiviCompenseRows.filter(r => {
      if (!this.dateDansIntervalle(r.dateOperation as any, f.dateDebut, f.dateFin)) return false;
      return containsFilter(r.codeAgence, f.codeAgence)
        && containsFilter(r.banque, f.banque)
        && containsFilter(r.compteBancaire, f.compteBancaire)
        && containsFilter(r.modePaiement, f.modePaiement)
        && containsFilter(r.reference, f.reference)
        && containsFilter(r.idTicket, f.idTicket)
        && containsFilter(r.service, f.service)
        && containsFilter(r.reseau, f.reseau)
        && (!f.pays || (f.pays === '-' ? !r.pays : (r.pays || '') === f.pays))
        && (f.montant == null || Number(r.montant) === Number(f.montant));
    });
  }

  onSuiviFilterChange() {
    this.suiviCompensePage = 1;
  }

  resetSuiviFilters() {
    this.suiviFilters = {
      dateDebut: '', dateFin: '', codeAgence: '', banque: '', compteBancaire: '', montant: null,
      modePaiement: '', reference: '', idTicket: '', service: '', reseau: '', pays: ''
    };
    this.suiviCompensePage = 1;
  }

  get suiviCompenseTotalPages(): number {
    const pages = Math.ceil(this.filteredSuiviCompenseRows.length / this.suiviCompensePageSize);
    return pages > 0 ? pages : 1;
  }

  get pagedSuiviCompenseRows(): SuiviCompenseOp[] {
    const start = (this.suiviCompensePage - 1) * this.suiviCompensePageSize;
    return this.filteredSuiviCompenseRows.slice(start, start + this.suiviCompensePageSize);
  }

  goToSuiviCompensePage(page: number) {
    this.suiviCompensePage = Math.min(Math.max(1, page), this.suiviCompenseTotalPages);
  }

  onSuiviCompensePageSizeChange(size: number) {
    this.suiviCompensePageSize = size;
    this.suiviCompensePage = 1;
  }

  openSuiviCompense() {
    this.activeSection = 'suivi-compense';
    this.showOperations = false;
    this.loadSuiviCompense();
  }

  loadSuiviCompense(onLoaded?: () => void) {
    this.suiviCompenseLoading = true;
    this.suiviCompenseService.list().subscribe({
      next: (rows) => {
        // De la date la plus récente à la plus ancienne (à date égale, dernière importée en premier)
        this.suiviCompenseRows = trierParDateDesc([...(rows || [])], r => r.dateOperation);
        this.suiviCompenseLoading = false;
        this.goToSuiviCompensePage(this.suiviCompensePage);
        onLoaded?.();
      },
      error: () => {
        this.suiviCompenseLoading = false;
        this.popupService.showError(I18nService.t('TBL.msg.impossibleDeChargerLeSuiviCompense'));
        onLoaded?.();
      }
    });
  }

  onSuiviCompenseFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.suiviCompenseSelectedFile = input.files && input.files.length ? input.files[0] : null;
    if (this.suiviCompenseSelectedFile) {
      this.suiviCompenseMessageKind = 'info';
      this.suiviCompenseMessage = I18nService.t('TBL.msg.fichierSelectionne', { p0: this.suiviCompenseSelectedFile.name });
    }
  }

  uploadSuiviCompense() {
    if (!this.suiviCompenseSelectedFile) return;
    this.suiviCompenseUploading = true;
    this.suiviCompenseMessageKind = 'info';
    this.suiviCompenseMessage = I18nService.t('OPL.Importencours');
    this.openImportPopup(I18nService.t('TBL.msg.importDuSuiviCompenseOp'));
    from(this.suiviCompenseService.uploadWithProgress(this.suiviCompenseSelectedFile, pct => this.onImportUploadProgress(pct)))
      .pipe(finalize(() => this.finishImportPopup(this.suiviCompenseMessage, this.suiviCompenseMessageKind)))
      .subscribe({
      next: (res) => {
        this.suiviCompenseUploading = false;
        this.suiviCompenseMessageKind = 'success';
        const suiviDup = Number(res?.duplicatesIgnored ?? 0);
        this.suiviCompenseMessage = I18nService.t('TBL.msg.fichierImporteLigneSSurLue', { p0: res.saved, p1: res.totalRead, p2: suiviDup ? I18nService.t('TBL.msg.doublonSIgnoreS3', { p0: suiviDup }) : '' });
        this.suiviCompenseSelectedFile = null;
        this.loadSuiviCompense();
      },
      error: (err) => {
        this.suiviCompenseUploading = false;
        this.suiviCompenseMessageKind = 'error';
        this.suiviCompenseMessage = err?.error?.error || I18nService.t('TBL.msg.importDuSuiviCompenseOpEchoue');
      }
    });
  }

  downloadSuiviCompenseTemplate() {
    this.suiviCompenseService.downloadTemplate().subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'modele-suivi-compense-op.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => {
        this.popupService.showError(I18nService.t('TBL.msg.impossibleDeTelechargerLeModeleDu'));
      }
    });
  }

  // Ajout manuel d'une ligne du suivi compense OP (référence générée par le serveur)
  showCreateSuiviPopup = false;
  creatingSuivi = false;
  createSuiviForm = this.emptySuiviForm();
  /** Ligne en cours de modification (null = ajout d'une nouvelle ligne). */
  editingSuiviId: number | null = null;

  private emptySuiviForm() {
    return {
      typeReference: 'COMPENSE' as SuiviCompenseReferenceType,
      reference: '',
      dateOperation: new Date().toISOString().split('T')[0],
      codeAgence: '',
      banque: '',
      compteBancaire: '',
      montant: null as number | null,
      modePaiement: '',
      idTicket: '',
      service: '',
      reseau: '',
      pays: ''
    };
  }

  openCreateSuiviCompense() {
    this.editingSuiviId = null;
    this.createSuiviForm = this.emptySuiviForm();
    this.showCreateSuiviPopup = true;
  }

  /** Modifier une ligne du suivi (ex. date restée vide à l'import) dans le même formulaire que l'ajout. */
  openEditSuiviCompense(row: SuiviCompenseOp) {
    if (!row?.id) return;
    this.editingSuiviId = row.id;
    const date = row.dateOperation ? String(row.dateOperation).slice(0, 10) : '';
    this.createSuiviForm = {
      ...this.emptySuiviForm(),
      dateOperation: date,
      reference: row.reference || '',
      codeAgence: row.codeAgence || '',
      banque: row.banque || '',
      compteBancaire: row.compteBancaire || '',
      montant: row.montant ?? null,
      modePaiement: row.modePaiement || '',
      idTicket: row.idTicket || '',
      service: row.service || '',
      reseau: row.reseau || '',
      pays: row.pays || ''
    };
    this.showCreateSuiviPopup = true;
  }

  closeCreateSuiviCompense() {
    this.showCreateSuiviPopup = false;
  }

  isCreateSuiviFormValid(): boolean {
    const f = this.createSuiviForm;
    const montant = Number(f.montant);
    return !!(f.dateOperation && (f.codeAgence.trim() || f.service.trim())
      && f.montant != null && Number.isFinite(montant) && montant !== 0);
  }

  /**
   * Aperçu de la référence qui sera générée : CODE-jjmmaa + CP/AP/CB + numéro suivant du jour,
   * calculé sur les lignes chargées. Le serveur reste la source de vérité à l'enregistrement.
   */
  get createSuiviReferencePreview(): string {
    const f = this.createSuiviForm;
    const code = (f.codeAgence.trim() || f.service.trim());
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.dateOperation || '');
    if (!code || !match) return '';
    const suffix = f.typeReference === 'APPRO' ? 'AP' : f.typeReference === 'CROSS_BORDER' ? 'CB' : 'CP';
    const prefix = `${code}-${match[3]}${match[2]}${match[1].slice(2)}${suffix}`;
    const upperPrefix = prefix.toUpperCase();
    let max = 0;
    for (const row of this.suiviCompenseRows) {
      const ref = (row.reference || '').trim().toUpperCase();
      if (!ref.startsWith(upperPrefix)) continue;
      const digits = ref.slice(upperPrefix.length);
      if (/^\d{1,6}$/.test(digits)) max = Math.max(max, Number(digits));
    }
    return prefix + (max + 1);
  }

  saveCreateSuiviCompense() {
    if (!this.isCreateSuiviFormValid() || this.creatingSuivi) return;
    const f = this.createSuiviForm;
    if (this.editingSuiviId != null) { this.saveEditSuiviCompense(this.editingSuiviId); return; }
    this.creatingSuivi = true;
    this.suiviCompenseService.create({
      typeReference: f.typeReference,
      dateOperation: f.dateOperation,
      codeAgence: f.codeAgence.trim() || undefined,
      banque: f.banque.trim() || undefined,
      compteBancaire: f.compteBancaire.trim() || undefined,
      montant: Number(f.montant),
      modePaiement: f.modePaiement.trim() || undefined,
      idTicket: f.idTicket.trim() || undefined,
      service: f.service.trim() || undefined,
      reseau: f.reseau.trim() || undefined,
      pays: f.pays.trim().toUpperCase() || undefined
    }).pipe(finalize(() => this.creatingSuivi = false)).subscribe({
      next: (created) => {
        this.showCreateSuiviPopup = false;
        this.suiviCompensePage = 1;
        this.loadSuiviCompense();
        this.popupService.showSuccess(`✅ Ligne ajoutée au suivi compense OP (référence ${created?.reference || ''}).`);
      },
      error: (err) => {
        this.popupService.showError('❌ ' + (err?.error?.error || 'Ajout de la ligne impossible'));
      }
    });
  }

  private saveEditSuiviCompense(id: number) {
    const f = this.createSuiviForm;
    this.creatingSuivi = true;
    this.suiviCompenseService.update(id, {
      dateOperation: f.dateOperation,
      reference: f.reference.trim() || undefined,
      codeAgence: f.codeAgence.trim() || undefined,
      banque: f.banque.trim() || undefined,
      compteBancaire: f.compteBancaire.trim() || undefined,
      montant: Number(f.montant),
      modePaiement: f.modePaiement.trim() || undefined,
      idTicket: f.idTicket.trim() || undefined,
      service: f.service.trim() || undefined,
      reseau: f.reseau.trim() || undefined,
      pays: f.pays.trim().toUpperCase() || undefined
    }).pipe(finalize(() => this.creatingSuivi = false)).subscribe({
      next: (saved) => {
        this.showCreateSuiviPopup = false;
        this.editingSuiviId = null;
        this.loadSuiviCompense();
        this.popupService.showSuccess(I18nService.t('BQSUIVI.modifiee', { p0: saved?.reference || '' }));
      },
      error: (err) => {
        this.popupService.showError(err?.error?.error || I18nService.t('BQSUIVI.modificationImpossible'));
      }
    });
  }

  deleteSuiviCompense(row: SuiviCompenseOp) {
    if (!row.id) return;
    const id = row.id;
    this.popupService.showConfirmDialog(I18nService.t('TBL.msg.supprimerCetteLigneDuSuiviCompense'), 'Confirmation').then(confirmed => {
      if (!confirmed) return;
      this.suiviCompenseService.delete(id).subscribe({
        next: () => this.loadSuiviCompense(),
        error: () => this.popupService.showError(I18nService.t('PROF.Suppressionimpossible'))
      });
    });
  }

  downloadReleveTemplate() {
    this.releveService.downloadTemplate().subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'modele-releve-bancaire.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => {
        this.popupService.showError(I18nService.t('TBL.msg.impossibleDeTelechargerLeModeleDe'));
      }
    });
  }

  // Export CSV des relevés (séparateur ;) selon le lot et filtre de statut courants
  exportReleveCSV() {
    const rows = this.filteredReleveRowsForImport || [];
    if (!rows.length) {
      this.popupService.showWarning(I18nService.t('TBL.msg.aucuneLigneDeReleveAExporter'));
      return;
    }

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const ts = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const lot = (this.releveSelectedBatchId && this.releveSelectedBatchId !== 'ALL') ? this.releveSelectedBatchId : 'ALL';
    const filename = `releve_bancaire_${lot}_${ts}.csv`;

    const columns = [
      'batchId',
      'banque',
      'numeroCompte',
      'nomCompte',
      'dateComptable',
      'dateValeur',
      'libelle',
      'debit',
      'credit',
      'montant',
      'numeroCheque',
      'devise',
      'numeroSerie',
      'soldeCourant',
      'soldeDisponibleOuverture',
      'soldeDisponibleCloture',
      'soldeComptableOuverture',
      'soldeComptableCloture',
      'reconStatus'
    ];

    const exportRows = rows.map((r: any) => ({
      batchId: r.batchId || this.releveBatchId || '',
      banque: r.banque || '',
      numeroCompte: r.numeroCompte || '',
      nomCompte: r.nomCompte || '',
      dateComptable: this.normalizeDateToYmd(r.dateComptable as any),
      dateValeur: this.normalizeDateToYmd(r.dateValeur as any),
      libelle: r.libelle || '',
      debit: typeof r.debit === 'number' ? r.debit : '',
      credit: typeof r.credit === 'number' ? r.credit : '',
      montant: typeof r.montant === 'number' ? r.montant : '',
      numeroCheque: r.numeroCheque || '',
      devise: r.devise || '',
      soldeCourant: typeof r.soldeCourant === 'number' ? r.soldeCourant : '',
      soldeDisponibleOuverture: typeof r.soldeDisponibleOuverture === 'number' ? r.soldeDisponibleOuverture : '',
      soldeDisponibleCloture: typeof r.soldeDisponibleCloture === 'number' ? r.soldeDisponibleCloture : '',
      soldeComptableOuverture: typeof r.soldeComptableOuverture === 'number' ? r.soldeComptableOuverture : '',
      soldeComptableCloture: typeof r.soldeComptableCloture === 'number' ? r.soldeComptableCloture : '',
      reconStatus: this.getReleveNiveauStatus(r)
    }));

    const isLargeDataset = exportRows.length > 10000;
    if (isLargeDataset) {
      this.exportOptimizationService.exportCSVOptimized(exportRows, columns, filename, {
        chunkSize: 5000,
        useWebWorker: true
      });
    } else {
      this.exportOptimizationService.exportQuick(exportRows, columns, filename, 'csv');
    }
  }

  // Relevé Import: lignes filtrées par Statut Réconciliation (OK/KO)
  get filteredReleveRowsForImport(): ReleveBancaireRow[] {
    // Utiliser la même logique de filtrage que getFilteredRelevesByStatusAndBatch
    return this.getFilteredRelevesByStatusAndBatch();
  }

  loadLatestReleveBatch(onLoaded?: () => void) {
    // Charger depuis l’API en appliquant éventuellement le batchId sélectionné
    const filter: any = {};
    if (this.releveSelectedBatchId && this.releveSelectedBatchId !== 'ALL') filter.batchId = this.releveSelectedBatchId;
    this.releveService.list(filter, 'BANQUE').subscribe({
      next: (all) => {
        const rows = Array.isArray(all) ? all : [];
        if (!rows.length) { this.releveRows = []; this.releveAllRows = []; this.totalReleveLignes = 0; this.releveBatchId = null; this.releveBatchOptions = []; this.releveSelectedBatchId = 'ALL'; onLoaded?.(); return; }
        // Grouper par batchId
        const groups: Record<string, any[]> = {};
        rows.forEach((r: any) => {
          const bid = r.batchId || 'default';
          if (!groups[bid]) groups[bid] = [];
          groups[bid].push(r);
        });
        // Trouver le batch le plus récent, avec fallback si uploadedAt manquant
        const hasUploadedAt = rows.some((it: any) => !!it.uploadedAt);
        let bestBatchId = Object.keys(groups)[0];
        let bestScore = -Infinity;
        Object.entries(groups).forEach(([bid, items]) => {
          const maxDate = items.reduce((max: Date, it: any) => {
            const cur = it.uploadedAt ? new Date(it.uploadedAt) : new Date(0);
            return cur > max ? cur : max;
          }, new Date(0));
          const maxId = items.reduce((m: number, it: any) => {
            const id = typeof it.id === 'number' ? it.id : 0;
            return id > m ? id : m;
          }, 0);
          const score = (hasUploadedAt ? maxDate.getTime() : 0) + maxId;
          if (score > bestScore) { bestScore = score; bestBatchId = bid; }
        });
        this.releveBatchId = bestBatchId;
        // Construire options de lot
        this.releveBatchOptions = Object.keys(groups).map(bid => ({ id: bid, label: `${bid} (${groups[bid].length})`, count: groups[bid].length }));
        // Convertir vers modèle d'affichage: TOUTES les lignes, en conservant batchId
        this.releveAllRows = Object.entries(groups).flatMap(([bid, list]) => list.map((it: any) => ({
          id: it.id,
          numeroCompte: it.numeroCompte,
          ['nomCompte']: it.nomCompte,
          banque: it.banque,
          pays: it.pays,
          dateComptable: it.dateComptable ? new Date(it.dateComptable) : undefined,
          dateValeur: it.dateValeur ? new Date(it.dateValeur) : undefined,
          libelle: it.libelle,
          debit: it.debit,
          credit: it.credit,
          montant: it.montant,
          numeroCheque: it.numeroCheque,
          devise: it.devise,
          soldeCourant: it.soldeCourant,
          soldeDisponibleCloture: it.soldeDisponibleCloture,
          soldeDisponibleOuverture: it.soldeDisponibleOuverture,
          commentaire: it.commentaire,
          // Conserver le batchId pour filtrer
          ...( { batchId: bid } as any )
        } as ReleveBancaireRow & any )));
        // De la date la plus récente à la plus ancienne (date comptable, à défaut date de valeur)
        trierParDateDesc(this.releveAllRows, (r: any) => r.dateComptable || r.dateValeur);
        // Par défaut, afficher tous les lots
        this.releveSelectedBatchId = 'ALL';
        // Compat: releveRows = dernier lot (pour usages hérités au besoin)
        this.releveRows = this.releveAllRows.filter((r: any) => r.batchId === bestBatchId);
        this.relevePage = 1;
        this.totalReleveLignes = this.releveAllRows.length;
        this.updateTotalSuspensKO();
        this.synchroniserNiveauxRapprochement();
        this.refreshReconIfVisible();
        onLoaded?.();
      },
      error: (err) => {
        // Afficher un message explicite en cas d'échec
        try {
          this.releveMessageKind = 'error';
          this.releveMessage = I18nService.t('TBL.msg.impossibleDeChargerLesRelevesVerifiez');
        } catch {}
        console.warn('Erreur chargement /releve-bancaire/list', err);
        this.releveRows = [];
        this.releveAllRows = [];
        this.totalReleveLignes = 0;
        this.releveBatchOptions = [];
        this.releveSelectedBatchId = 'ALL';
        onLoaded?.();
      }
    });
  }

  openReleveEdit(row: ReleveBancaireRow) {
    if (!row || !row.id) {
      this.popupService.showError(I18nService.t('TBL.msg.cetteLigneNePeutPasEtre'));
      return;
    }
    this.selectedReleve = row;
    const toInput = (d: any) => {
      if (!d) return '';
      const dt = d instanceof Date ? d : new Date(d);
      if (isNaN(dt.getTime())) return '';
      const y = dt.getFullYear();
      const m = String(dt.getMonth()+1).padStart(2,'0');
      const dd = String(dt.getDate()).padStart(2,'0');
      return `${y}-${m}-${dd}`;
    };
    this.releveEditForm = {
      numeroCompte: row.numeroCompte || '',
      nomCompte: row.nomCompte || '',
      banque: row.banque || '',
      pays: row.pays || '',
      dateComptable: toInput(row.dateComptable as any),
      dateValeur: toInput(row.dateValeur as any),
      libelle: row.libelle || '',
      debit: row.debit ?? null,
      credit: row.credit ?? null,
      montant: row.montant ?? null,
      numeroCheque: row.numeroCheque || '',
      devise: row.devise || '',
      commentaire: row.commentaire || '',
      numeroSerie: row.numeroSerie || ''
    };
    this.showReleveEditPopup = true;
  }

  /** Consultation (lecture seule) d'une ligne de relevé, comme « Voir » sur les opérations. */
  showReleveDetailPopup = false;
  releveDetail: ReleveBancaireRow | null = null;

  viewReleve(row: ReleveBancaireRow) {
    this.releveDetail = row;
    this.showReleveDetailPopup = true;
  }

  closeReleveDetail() {
    this.showReleveDetailPopup = false;
    this.releveDetail = null;
  }

  /** Depuis le détail : bascule vers le formulaire de modification. */
  editReleveFromDetail() {
    const row = this.releveDetail;
    this.closeReleveDetail();
    if (row) this.openReleveEdit(row);
  }

  closeReleveEdit() {
    this.showReleveEditPopup = false;
    this.selectedReleve = null;
  }

  saveReleveEdit() {
    if (!this.selectedReleve || !this.selectedReleve.id) return;
    const payload: any = {
      numeroCompte: this.releveEditForm.numeroCompte || null,
      nomCompte: this.releveEditForm.nomCompte || null,
      banque: this.releveEditForm.banque || null,
      pays: this.releveEditForm.pays || null,
      dateComptable: this.releveEditForm.dateComptable || null,
      dateValeur: this.releveEditForm.dateValeur || null,
      libelle: this.releveEditForm.libelle || null,
      debit: this.releveEditForm.debit,
      credit: this.releveEditForm.credit,
      montant: this.releveEditForm.montant,
      numeroCheque: this.releveEditForm.numeroCheque || null,
      devise: this.releveEditForm.devise || null,
      commentaire: this.releveEditForm.commentaire || null,
      numeroSerie: this.releveEditForm.numeroSerie || null
    };
    
    console.log('💾 Sauvegarde relevé avec commentaire:', {
      id: this.selectedReleve.id,
      commentaire: this.releveEditForm.commentaire,
      payload: payload
    });
    
    this.releveService.update(this.selectedReleve.id, payload).subscribe({
      next: () => {
        this.closeReleveEdit();
        this.loadLatestReleveBatch();
        this.popupService.showSuccess(I18nService.t('TBL.msg.ligneDeReleveMiseAJour'));
      },
      error: (err) => {
        console.error('Erreur MAJ relevé', err);
        this.popupService.showError(I18nService.t('TBL.msg.echecDeLaMiseAJour'));
      }
    });
  }

  // Sauvegarde des commentaires
  saveComment(releveId: number, comment: string) {
    if (!releveId) return;
    
    this.releveService.updateCommentaire(releveId, comment || '').subscribe({
      next: () => {
        // Mettre à jour le commentaire localement
        const releve = this.releveRows.find(r => r.id === releveId);
        if (releve) {
          releve.commentaire = comment;
        }
        console.log('✅ Commentaire sauvegardé');
      },
      error: (err) => {
        console.error('Erreur sauvegarde commentaire', err);
        this.popupService.showError(I18nService.t('TBL.msg.echecDeLaSauvegardeDuCommentaire'));
      }
    });
  }

  // Suppression d'une ligne de relevé
  deleteReleveRow(row: ReleveBancaireRow) {
    if (!row.id) {
      this.popupService.showError(I18nService.t('TBL.msg.impossibleDeSupprimerCetteLigne'));
      return;
    }

    this.popupService.showConfirmDialog(I18nService.t('TBL.msg.etesVousSurDeVouloirSupprimer'), I18nService.t('APM.confirmDeleteTitle')).then(confirmed => {
      if (confirmed) {
      console.log('🗑️ Suppression relevé:', { id: row.id, row: row });
      
      this.releveService.delete(row.id).subscribe({
        next: () => {
          // Supprimer la ligne de la liste locale
          const index = this.releveRows.findIndex(r => r.id === row.id);
          if (index > -1) {
            this.releveRows.splice(index, 1);
          }
          
          // Mettre à jour la liste filtrée
          this.loadLatestReleveBatch();
          
          this.popupService.showSuccess(I18nService.t('TBL.msg.ligneDeReleveSupprimee'));
        },
        error: (err) => {
          console.error('Erreur suppression relevé', err);
          this.popupService.showError(I18nService.t('TBL.msg.echecDeLaSuppressionDuReleve'));
        }
      });
      }
    });
  }

  // Chargement des données
  /** Pop-up Check : choix du type, puis résultats (validation seulement pour la compensation). */
  checkPopup: {
    visible: boolean;
    step: 'types' | 'loading' | 'results' | 'error';
    types: string[];
    type: string;
    result: OperationCheckResult | null;
    applying: boolean;
    message: string;
    /** Plage de dates (yyyy-MM-dd, bornes incluses) sur la date de l'opération ; vide = toutes les dates. */
    dateDebut: string;
    dateFin: string;
    /** Filtres d'affichage des résultats (vide = tout) ; la validation ne porte que sur les lignes filtrées. */
    filtrePays: string[];
    filtreAgences: string[];
    filtreBanques: string[];
  } = { visible: false, step: 'types', types: [], type: '', result: null, applying: false, message: '', dateDebut: '', dateFin: '',
        filtrePays: [], filtreAgences: [], filtreBanques: [] };
  /** Texte de recherche des listes de filtres du pop-up Check (comme les filtres de la liste des opérations). */
  checkPaysSearch = '';
  checkAgenceSearch = '';
  checkBanqueSearch = '';

  /** Valeur spéciale du filtre banque : lignes sans banque (écarts). */
  readonly CHECK_SANS_BANQUE = '__SANS_BANQUE__';
  /**
   * Pays, agences et banques présents dans le résultat du check (opérations + suivi), pour les filtres.
   * Le backend ne renvoie que les pays visibles de l'utilisateur : un utilisateur du ML ne voit que le ML.
   */
  checkPays: string[] = [];
  checkAgences: string[] = [];
  checkBanques: string[] = [];
  checkHasSansBanque = false;

  /** Plage incohérente : date de fin avant la date de début. */
  get checkDatesInvalides(): boolean {
    const { dateDebut, dateFin } = this.checkPopup;
    return !!dateDebut && !!dateFin && dateFin < dateDebut;
  }

  get checkFiltresActifs(): boolean {
    return this.checkPopup.filtrePays.length > 0 || this.checkPopup.filtreAgences.length > 0
      || this.checkPopup.filtreBanques.length > 0;
  }

  /** Libellé d'un code pays du check : « ML — Mali » si le nom est connu. */
  checkPaysLabel(code: string | null | undefined): string {
    const c = (code || '').trim();
    if (!c) return '—';
    const nom = this.paysCodeToName?.[c] || this.paysCodeToName?.[c.toUpperCase()];
    return nom && nom.toUpperCase() !== c.toUpperCase() ? `${c} — ${nom}` : c;
  }

  get checkPaysFiltered(): string[] {
    const q = (this.checkPaysSearch || '').trim().toLowerCase();
    if (!q) return this.checkPays;
    return this.checkPays.filter(p => this.checkPopup.filtrePays.includes(p)
      || this.checkPaysLabel(p).toLowerCase().includes(q));
  }

  get checkAgenceFiltered(): string[] {
    return this.searchOptions(this.checkAgences, this.checkAgenceSearch, this.checkPopup.filtreAgences);
  }

  get checkBanqueFiltered(): string[] {
    return this.searchOptions(this.checkBanques, this.checkBanqueSearch, this.checkPopup.filtreBanques);
  }

  /** L'option « (Sans banque) » reste visible tant qu'aucune recherche n'est saisie, ou si elle est cochée. */
  get checkSansBanqueVisible(): boolean {
    return this.checkHasSansBanque
      && (!(this.checkBanqueSearch || '').trim() || this.checkPopup.filtreBanques.includes(this.CHECK_SANS_BANQUE));
  }

  private checkLigneVisible(agence: string | null | undefined, banque: string | null | undefined,
                            pays: string | null | undefined): boolean {
    const { filtrePays, filtreAgences, filtreBanques } = this.checkPopup;
    const norm = (v: string | null | undefined) => (v || '').trim().toUpperCase();
    if (filtrePays.length && !filtrePays.some(p => norm(p) === norm(pays))) return false;
    if (filtreAgences.length && !filtreAgences.some(a => norm(a) === norm(agence))) return false;
    if (filtreBanques.length) {
      const b = norm(banque);
      const ok = filtreBanques.some(f => f === this.CHECK_SANS_BANQUE ? !b : norm(f) === b);
      if (!ok) return false;
    }
    return true;
  }

  /** Agence d'une ligne du check : agence récupérée du suivi (compensation client), sinon celle de l'opération. */
  checkAgence(row: OperationCheckRow): string {
    return row.agenceRecuperee || row.agence;
  }

  /** Lignes d'opérations du check après filtres agence / banque. */
  get checkFilteredRows(): OperationCheckRow[] {
    return (this.checkPopup.result?.rows ?? []).filter(r => this.checkLigneVisible(this.checkAgence(r), r.banque, r.pays));
  }

  /** Lignes du suivi compense du check après filtres agence / banque. */
  get checkFilteredSuiviRows(): OperationCheckSuiviRow[] {
    return (this.checkPopup.result?.suiviRows ?? []).filter(s => this.checkLigneVisible(s.agence, s.banque, s.pays));
  }

  get checkFilteredSuiviSansOperation(): number {
    return this.checkFilteredSuiviRows.filter(s => s.status === 'SANS_OPERATION').length;
  }

  /** Correspondances visibles (filtres appliqués) : ce sont elles qui sont validées. */
  get checkMatchedRows() {
    return this.checkFilteredRows.filter(r => r.status === 'MATCH');
  }

  /** Recalcule les listes des filtres ; les valeurs cochées qui ont disparu sont retirées. */
  private refreshCheckFilterOptions(): void {
    const r = this.checkPopup.result;
    const pays = new Map<string, string>();
    const agences = new Map<string, string>();
    const banques = new Map<string, string>();
    let sansBanque = false;
    const add = (m: Map<string, string>, v: string | null | undefined) => {
      const t = (v || '').trim();
      if (t && !m.has(t.toUpperCase())) m.set(t.toUpperCase(), t);
    };
    for (const row of r?.rows ?? []) {
      add(pays, row.pays); add(agences, this.checkAgence(row)); add(banques, row.banque);
      if (!(row.banque || '').trim()) sansBanque = true;
    }
    for (const s of r?.suiviRows ?? []) {
      add(pays, s.pays); add(agences, s.agence); add(banques, s.banque);
      if (!(s.banque || '').trim()) sansBanque = true;
    }
    const tri = (m: Map<string, string>) => [...m.values()].sort((a, b) => a.localeCompare(b, 'fr'));
    this.checkPays = tri(pays);
    this.checkAgences = tri(agences);
    this.checkBanques = tri(banques);
    this.checkHasSansBanque = sansBanque;
    this.checkPopup.filtrePays = this.checkPopup.filtrePays.filter(p => pays.has(p.trim().toUpperCase()));
    this.checkPopup.filtreAgences = this.checkPopup.filtreAgences.filter(a => agences.has(a.trim().toUpperCase()));
    this.checkPopup.filtreBanques = this.checkPopup.filtreBanques.filter(b =>
      b === this.CHECK_SANS_BANQUE ? sansBanque : banques.has(b.trim().toUpperCase()));
  }

  clearCheckFilters(): void {
    this.checkPopup = { ...this.checkPopup, filtrePays: [], filtreAgences: [], filtreBanques: [] };
    this.checkPaysSearch = '';
    this.checkAgenceSearch = '';
    this.checkBanqueSearch = '';
  }

  openCheckPopup(): void {
    const types = [...new Set(this.operations
      .filter(o => o.source === 'bancaire' && o.typeOperation)
      .map(o => o.typeOperation as string))].sort();
    // La plage de dates choisie est conservée d'une ouverture à l'autre
    this.checkPopup = {
      ...this.checkPopup,
      visible: true, step: 'types', types, type: '', result: null, applying: false,
      message: types.length ? '' : I18nService.t('TBL.msg.aucuneOperationBancaireAControler')
    };
  }

  closeCheckPopup(): void {
    this.checkPopup = { ...this.checkPopup, visible: false };
  }

  /** Efface la plage de dates ; relance le check affiché le cas échéant. */
  clearCheckDates(): void {
    this.checkPopup = { ...this.checkPopup, dateDebut: '', dateFin: '' };
    if (this.checkPopup.step === 'results') this.runCheck(this.checkPopup.type);
  }

  backToCheckTypes(): void {
    this.checkPopup = { ...this.checkPopup, step: 'types', result: null, message: '' };
  }

  runCheck(type: string): void {
    if (!type || this.checkDatesInvalides) return;
    // Les filtres pays / agence / banque sont conservés à l'actualisation du même type, effacés sinon.
    const memeType = type === this.checkPopup.type;
    this.checkPopup = { ...this.checkPopup, step: 'loading', type, result: null, message: '',
      filtrePays: memeType ? this.checkPopup.filtrePays : [],
      filtreAgences: memeType ? this.checkPopup.filtreAgences : [],
      filtreBanques: memeType ? this.checkPopup.filtreBanques : [] };
    if (!memeType) { this.checkPaysSearch = ''; this.checkAgenceSearch = ''; this.checkBanqueSearch = ''; }
    const { dateDebut, dateFin } = this.checkPopup;
    this.operationBancaireService.check(type, dateDebut || undefined, dateFin || undefined).subscribe({
      next: (result) => {
        this.checkPopup = { ...this.checkPopup, step: 'results', result };
        this.refreshCheckFilterOptions();
      },
      error: () => { this.checkPopup = { ...this.checkPopup, step: 'error', message: I18nService.t('TBL.msg.leCheckAEchoue') }; }
    });
  }

  validateCheckMatches(): void {
    const items = this.checkMatchedRows.map(r => ({ operationId: r.operationId, banque: r.banque, reference: r.reference, idGlpi: r.idGlpi,
      agence: r.agenceRecuperee }));
    if (!items.length) return;
    this.checkPopup = { ...this.checkPopup, applying: true, message: '' };
    this.operationBancaireService.applyCheck(items).subscribe({
      next: (res) => {
        // Les lignes validées sortent du pop-up : elles ne seront plus proposées.
        const validatedIds = new Set(items.map(i => i.operationId));
        const current = this.checkPopup.result;
        const rows = (current?.rows ?? []).filter(r => !validatedIds.has(r.operationId));
        const result = current ? {
          ...current,
          total: rows.length,
          matched: rows.filter(r => r.status === 'MATCH').length,
          gaps: rows.filter(r => r.status !== 'MATCH').length,
          rows
        } : null;
        this.checkPopup = { ...this.checkPopup, applying: false, result,
          message: I18nService.t('TBL.msg.operationSValideeSBanqueEt', { p0: res.updated }) };
        this.refreshCheckFilterOptions();
        this.loadOperations();
      },
      error: () => { this.checkPopup = { ...this.checkPopup, applying: false, message: I18nService.t('TBL.msg.laValidationAEchoue') }; }
    });
  }

  loadOperations(onLoaded?: () => void) {
    // Opérations bancaires (table operations_bancaires) et opérations générales (table operations,
    // créées via le formulaire) chargées EN PARALLÈLE ; les générales sont filtrées par type côté serveur.
    // Une erreur sur les générales n'empêche pas l'affichage des opérations bancaires (null = échec).
    forkJoin({
      operationsBancaires: this.operationBancaireService.getAllOperationsBancaires('BANQUE'),
      operationsGenerales: this.operationService.getAllOperations(TYPES_OPERATIONS_GENERALES_BANQUE).pipe(
        catchError(error => {
          console.error('Erreur lors du chargement des opérations générales:', error);
          return of(null);
        }))
    }).subscribe({
      next: ({ operationsBancaires, operationsGenerales }) => {
        // Convertir les dates string en objets Date
        const opsBancaires = (operationsBancaires || []).map(op => ({
          ...op,
          dateOperation: new Date(op.dateOperation),
          source: 'bancaire'
        }));
        this.majStatsOperations(opsBancaires);

        if (operationsGenerales) {
            // Convertir les opérations générales au format OperationBancaireDisplay
            const opsGenerales = operationsGenerales
              .filter(op => op.typeOperation && TYPES_OPERATIONS_GENERALES_BANQUE.includes(op.typeOperation))
              .map(op => ({
                id: op.id,
                pays: op.pays || '',
                codePays: '',
                mois: '',
                dateOperation: new Date(op.dateOperation),
                agence: op.service || '',
                typeOperation: op.typeOperation,
                nomBeneficiaire: op.nomBordereau || '',
                compteADebiter: op.codeProprietaire || '',
                montant: op.montant,
                modePaiement: '',
                reference: op.reference || '',
                idGlpi: '',
                bo: op.banque || '',
                statut: op.statut || 'En attente',
                operationId: op.id,
                reconStatus: undefined,
                impactApplique: undefined,
                traitement: '',
                demandeur: '',
                valideur: '',
                commentaire: '',
                source: 'generale'
              }));

            // Fusionner les deux sources, de la date la plus récente à la plus ancienne
            // (à date égale, dernière ligne importée en premier).
            this.rafraichirAuditOuvert();
            this.operations = trierParDateDesc([...opsBancaires, ...opsGenerales], op => op.dateOperation);
            
            const rawPays = (this.operations || []).map(o => {
              if (o.pays && String(o.pays).trim()) {
                return String(o.pays);
              }
              const code = (o as any).codePays ? String((o as any).codePays).toUpperCase().trim() : '';
              return code || '';
            });
            // Pays des opérations + pays du référentiel (Configuration › Pays), même sans opération.
            this.paysList = normalizeCountryFilterOptions([...rawPays, ...paysReferentiel().map(p => p.code)]);
            this.reconPaysOptions = [...this.paysList];
            if (this.reconPays && !this.reconPaysOptions.some(p => countriesMatch(p, this.reconPays))) {
              const mapped = countryDisplayLabel(this.reconPays);
              const match = mapped ? this.reconPaysOptions.find(p => countriesMatch(p, mapped)) : undefined;
              if (match) {
                this.reconPays = match;
              } else if ((this.reconPays || '').trim().length <= 5) {
                this.reconPays = '';
              }
            }
            if (this.filters.pays) {
              const match = this.paysList.find(p => countriesMatch(p, this.filters.pays));
              if (match) {
                this.filters.pays = match;
              }
            }
            this.reappliquerFiltresOperations();
            this.updateTotalSuspensKO();
            this.synchroniserNiveauxRapprochement();
            this.refreshReconIfVisible();
            console.log('Opérations bancaires chargées:', this.operations.length, '(bancaire:', opsBancaires.length, ', generale:', opsGenerales.length + ')');
            onLoaded?.();
        } else {
            // En cas d'erreur sur les opérations générales, utiliser seulement les opérations bancaires
            this.rafraichirAuditOuvert();
            this.operations = trierParDateDesc([...opsBancaires], op => op.dateOperation);
            this.reappliquerFiltresOperations();
            this.updateTotalSuspensKO();
            console.log('Opérations bancaires chargées (fallback):', this.operations.length);
            onLoaded?.();
        }
      },
      error: (error) => {
        console.error('Erreur lors du chargement des opérations bancaires:', error);
        this.operations = [];
        this.filteredOperations = [];
        this.updatePagedOperations();
        this.updateTotalSuspensKO();
        onLoaded?.();
      }
    });
  }

  // =========================
  // Import Opérations Bancaires (Excel/CSV)
  // =========================
  opbSelectedFile: File | null = null;
  opbUploading = false;
  opbMessage: string | null = null;
  opbMessageKind: 'info' | 'success' | 'error' = 'info';

  onOpbFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.opbSelectedFile = input.files && input.files.length ? input.files[0] : null;
    if (this.opbSelectedFile) {
      this.opbMessageKind = 'info';
      this.opbMessage = I18nService.t('TBL.msg.fichierSelectionne', { p0: this.opbSelectedFile.name });
    }
  }

  async uploadOpb() {
    if (!this.opbSelectedFile) return;
    this.opbUploading = true;
    this.opbMessageKind = 'info';
    this.opbMessage = I18nService.t('TBL.msg.importDesOperationsEnCours');
    const title = I18nService.t('TBL.msg.importDesOperationsBancaires');
    const file = this.opbSelectedFile;
    this.openImportPopup(title);
    try {
      let res = await this.operationBancaireService.uploadWithProgress(file, pct => this.onImportUploadProgress(pct));
      if (res?.doublonsEnAttente) {
        // Lignes déjà en base : rien n'est enregistré tant que l'utilisateur n'a pas choisi
        this.closeImportPopup();
        const decision = await this.askDoublonsDecision('operations', res.doublons || []);
        if (!decision) {
          this.opbUploading = false;
          this.opbMessageKind = 'info';
          this.opbMessage = I18nService.t('BANK_DUP.importAnnule');
          return;
        }
        this.openImportPopup(title);
        res = await this.operationBancaireService.uploadWithProgress(file, pct => this.onImportUploadProgress(pct), decision);
      }
      this.opbUploading = false;
      const errs = (res && Array.isArray(res.errors)) ? res.errors.length : 0;
      this.opbMessageKind = 'success';
      const opbDup = Number(res?.duplicatesIgnored ?? 0);
      this.opbMessage = I18nService.t('TBL.msg.importTermineLuesEnregistrees', { p0: res.totalRead || 0, p1: res.saved || 0, p2: opbDup ? I18nService.t('TBL.msg.doublonsIgnores', { p0: opbDup }) : '', p3: errs ? I18nService.t('TBL.msg.erreurs', { p0: errs }) : '' });
      this.loadOperations();
    } catch {
      this.opbUploading = false;
      this.opbMessageKind = 'error';
      this.opbMessage = I18nService.t('TBL.msg.echecDeLImportDesOperations');
    }
    this.finishImportPopup(this.opbMessage, this.opbMessageKind);
  }

  downloadOpbTemplate() {
    this.operationBancaireService.downloadTemplate().subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'modele-operations-bancaires.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => {
        this.popupService.showError(I18nService.t('TBL.msg.impossibleDeTelechargerLeModele'));
      }
    });
  }

  // Filtrage
  /** Changement de filtre par l'utilisateur : nouveau résultat, retour en page 1. */
  applyFilters() {
    this.filtrerOperations();
    this.currentPage = 1;
    this.updatePagedOperations();
  }

  /**
   * Après un rechargement (import, modification, suppression, « Actualiser »…) : les filtres affichés
   * restent appliqués et la page courante est conservée tant qu'elle existe encore.
   */
  private reappliquerFiltresOperations() {
    this.filtrerOperations();
    this.totalPages = Math.ceil(this.filteredOperations.length / this.pageSize);
    this.currentPage = Math.min(Math.max(1, this.currentPage), Math.max(1, this.totalPages));
    this.updatePagedOperations();
  }

  private filtrerOperations() {
    this.filteredOperations = (this.operations || []).filter(operation => {
      const matchPays = !this.filters.pays || countriesMatch(operation.pays, this.filters.pays);
      const matchType = !this.filters.typeOperation || operation.typeOperation === this.filters.typeOperation;
      const matchEnv = this.matchEnvironnementFiltre(operation.environnement);
      const matchStatut = !this.filters.statut || operation.statut === this.filters.statut;
      const matchTraitement = !this.filters.traitement || operation.traitement === this.filters.traitement;
      const matchReconStatut = !this.operationsReconStatusFilter || this.getOperationNiveauStatus(operation) === this.operationsReconStatusFilter;
      const f = this.filters;
      const matchColonnes =
        (!this.opFilterAgences.length || this.opFilterAgences.includes((operation.agence || '').trim())) &&
        (!this.opFilterBanques.length || this.opFilterBanques.includes((operation.bo || '').trim())) &&
        containsFilter(operation.reference, f.reference) &&
        containsFilter(operation.idGlpi, f.idGlpi) &&
        (f.montant == null || Number(operation.montant) === Number(f.montant));

      const matchDate = this.dateDansIntervalle(operation.dateOperation, this.filters.dateDebut, this.filters.dateFin);

      return matchPays && matchType && matchEnv && matchStatut && matchTraitement && matchDate && matchReconStatut && matchColonnes;
    });
  }

  clearFilters() {
    this.filters = {
      pays: '',
      typeOperation: '',
      environnement: '',
      statut: '',
      traitement: '',
      dateDebut: '',
      dateFin: '',
      agence: '',
      montant: null,
      reference: '',
      idGlpi: ''
    };
    this.operationsReconStatusFilter = '';
    this.opFilterAgences = [];
    this.opFilterBanques = [];
    this.filteredOperations = [...this.operations];
    this.currentPage = 1;
    this.updatePagedOperations();
  }

  // Pagination
  updatePagedOperations() {
    this.totalPages = Math.ceil(this.filteredOperations.length / this.pageSize);
    const startIndex = (this.currentPage - 1) * this.pageSize;
    this.pagedOperations = this.filteredOperations.slice(startIndex, startIndex + this.pageSize);
  }
  
  get operationsStartIndex(): number {
    return ((this.currentPage - 1) * this.pageSize) + 1;
  }
  
  get operationsEndIndex(): number {
    return Math.min(this.currentPage * this.pageSize, this.filteredOperations.length);
  }

  onPageSizeChange() {
    this.currentPage = 1; // Retour à la première page lors du changement de taille
    this.updatePagedOperations();
  }
  
  onOperationsReconStatusFilterChange() {
    // applyFilters applique aussi ce filtre, sans perdre pays / dates / colonnes.
    this.applyFilters();
  }
  
  applyOperationsFilters() {
    let filtered = [...this.operations];
    
    // Filtre par statut de réconciliation
    if (this.operationsReconStatusFilter) {
      filtered = filtered.filter(op => {
        // Ici, vous pouvez ajouter la logique pour déterminer le statut de réconciliation
        // Pour l'instant, on simule avec le statut de l'opération
        const reconStatus = this.getOperationNiveauStatus(op);
        return reconStatus === this.operationsReconStatusFilter;
      });
    }
    
    this.filteredOperations = filtered;
    this.updatePagedOperations();
  }
  

  nextPage() {
    if (this.currentPage < this.totalPages) {
      this.currentPage++;
      this.updatePagedOperations();
    }
  }

  prevPage() {
    if (this.currentPage > 1) {
      this.currentPage--;
      this.updatePagedOperations();
    }
  }

  goToPage(page: number) {
    if (page >= 1 && page <= this.totalPages) {
      this.currentPage = page;
      this.updatePagedOperations();
    }
  }

  getVisiblePages(): number[] {
    const maxVisible = 5;
    const pages: number[] = [];
    
    if (this.totalPages <= maxVisible) {
      for (let i = 1; i <= this.totalPages; i++) {
        pages.push(i);
      }
    } else {
      let start = Math.max(1, this.currentPage - 2);
      let end = Math.min(this.totalPages, start + maxVisible - 1);
      
      if (end - start < maxVisible - 1) {
        start = Math.max(1, end - maxVisible + 1);
      }
      
      for (let i = start; i <= end; i++) {
        pages.push(i);
      }
    }
    
    return pages;
  }

  // Actions sur les opérations
  viewOperation(operation: OperationBancaireDisplay) {
    this.selectedOperation = operation;
    this.showDetailPopup = true;
  }

  // =========================
  // Réconciliation - Helpers
  // =========================
  private parseToDate(input: Date | string | number | undefined | null): Date | null {
    if (!input) return null;
    if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
    if (typeof input === 'number') {
      const d = new Date(input);
      return isNaN(d.getTime()) ? null : d;
    }
    const s = String(input).trim();
    // ISO-like format
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
      const d = new Date(s);
      return isNaN(d.getTime()) ? null : d;
    }
    // dd/MM/yyyy
    const frMatch = s.match(/^(\d{2})[\/](\d{2})[\/](\d{4})$/);
    if (frMatch) {
      const day = parseInt(frMatch[1], 10);
      const month = parseInt(frMatch[2], 10) - 1;
      const year = parseInt(frMatch[3], 10);
      const d = new Date(year, month, day);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  /**
   * Filtre « date début / date fin » : comparaison par jour (AAAA-MM-JJ), bornes incluses.
   * Une date « AAAA-MM-JJ… » reçue du serveur est lue telle quelle (pas de décalage de fuseau) ;
   * un objet Date est lu en heure locale, comme l'affiche le tableau.
   */
  private dateDansIntervalle(value: Date | string | number | undefined | null, debut?: string, fin?: string): boolean {
    if (!debut && !fin) return true;
    const iso = typeof value === 'string' ? value.trim().match(/^(\d{4}-\d{2}-\d{2})/) : null;
    const jour = iso ? iso[1] : this.normalizeDateToYmd(value);
    if (!jour) return false;
    if (debut && jour < debut) return false;
    if (fin && jour > fin) return false;
    return true;
  }

  private normalizeDateToYmd(d: Date | string | number | undefined | null): string {
    const date = this.parseToDate(d);
    if (!date) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // Derive 2-letter country code from banque field with robust heuristics
  private deriveCountryCodeFromBanque(banque?: string | null): string {
    const raw = (banque || '').toString().trim();
    if (!raw) return '';
    const norm = raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // remove accents
      .toLowerCase();

    // Explicit name detection
    const nameToCode: Array<[string | RegExp, string]> = [
      [/cote\s*\s*d\s*ivoire|cote d ivoire|cote d'ivoire|cotedivoire/, 'CI'],
      ['cameroun', 'CM'],
      ['senegal', 'SN'],
      ['burkina', 'BF'],
      ['gabon', 'GA'],
      ['guinee', 'GN'],
      ['togo', 'TG']
    ];
    for (const [needle, code] of nameToCode) {
      if (typeof needle === 'string') {
        if (norm.includes(needle)) return code;
      } else {
        if (needle.test(norm)) return code;
      }
    }

    // Try to detect a trailing 2-letter code token (e.g., "/CI", "-SN", "(BF)")
    const tokenMatch = norm.match(/(^|[^a-z])([a-z]{2})([^a-z]|$)/);
    if (tokenMatch) {
      const candidate = tokenMatch[2].toUpperCase();
      if (this.paysCodeToName[candidate]) return candidate;
    }

    // Fallback: keep only letters, take last two
    const letters = raw.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 2) {
      const tail = letters.slice(-2).toUpperCase();
      if (this.paysCodeToName[tail]) return tail;
    }
    return '';
  }

  // Normalize selected recon country (may be code or full name) to 2-letter code
  private getReconCountryCode(): string {
    const val = (this.reconPays || '').trim();
    if (!val) return '';
    // If it's already a short code (<=3), assume code
    if (val.length <= 3) return val.toUpperCase();
    // Try reverse lookup from mapping with normalization (accents/apostrophes)
    const normVal = this.normalizeCountryName(val);
    const entry = Object.entries(this.paysCodeToName).find(([, name]) => this.normalizeCountryName(name) === normVal);
    if (entry) return entry[0].toUpperCase();
    return val.toUpperCase();
  }

  private determineSensFromAmount(amount: number | undefined | null): 'debit' | 'credit' {
    if (!amount) return 'credit';
    return amount < 0 ? 'debit' : 'credit';
  }

  private determineOperationSens(op: OperationBancaireDisplay): 'debit' | 'credit' {
    const appro = this.calculService.getList('BANQUE.TYPES_APPROVISIONNEMENT', ['APPRO']);
    const comp = this.calculService.getList('BANQUE.TYPES_COMPENSATION', ['COMPENS', 'COMPENSE']);
    const nivel = this.calculService.getList('BANQUE.TYPES_NIVELLEMENT', ['NIVEL', 'NIVELLEMENT']);
    if (this.banqueTypeMatches(op.typeOperation, comp)) {
      return 'debit';
    }
    if (this.isApproSortant(op.typeOperation)) { // Approvisionnement fournisseur : sortie du compte
      return 'debit';
    }
    if (this.banqueTypeMatches(op.typeOperation, appro)) { // Approvisionnement
      return 'credit';
    }
    if (this.banqueTypeMatches(op.typeOperation, nivel)) { // Nivellement
      return this.determineSensFromAmount(op.montant);
    }
    return this.determineSensFromAmount(op.montant);
  }

  // Resolve a display country name from arbitrary text (banque field), using robust heuristics
  private deriveCountryNameFromBanque(banque?: string | null): string {
    const raw = (banque || '').toString().trim();
    if (!raw) return '';
    const norm = this.normalizeCountryName(raw);
    const normSimple = norm.replace(/\s+/g, '');
    // 1) Try to match known display names by inclusion
    for (const [, displayName] of Object.entries(this.paysCodeToName)) {
      const dn = this.normalizeCountryName(displayName);
      const dnSimple = dn.replace(/\s+/g, '');
      if (normSimple.includes(dnSimple)) return displayName;
    }
    // 2) Try to extract a 2-letter code token and map to name
    const tokenMatch = norm.match(/(^|[^a-z])([a-z]{2})([^a-z]|$)/);
    if (tokenMatch) {
      const code = tokenMatch[2].toUpperCase();
      const name = this.paysCodeToName[code];
      if (name) return name;
    }
    // 3) Fallback: last-two-letters as code
    const lettersOnly = raw.replace(/[^A-Za-z]/g, '');
    if (lettersOnly.length >= 2) {
      const code = lettersOnly.slice(-2).toUpperCase();
      const name = this.paysCodeToName[code];
      if (name) return name;
    }
    return '';
  }

  getReleveMontant(r: ReleveBancaireRow): number {
    if (!r) return 0;
    if (typeof r.montant === 'number') return r.montant;
    if (typeof r.debit === 'number' && r.debit > 0) return r.debit;
    if (typeof r.credit === 'number' && r.credit > 0) return r.credit;
    return 0;
  }

  getOperationMontantAbs(op?: OperationBancaireDisplay): number {
    if (!op) return 0;
    return Math.abs(op.montant || 0);
  }

  getReleveMontantAbs(r?: ReleveBancaireRow): number {
    if (!r) return 0;
    return Math.abs(this.getReleveMontant(r));
  }

  /**
   * Clés de réconciliation date + montant + banque + sens + index.
   * `reservedKeys` : clés déjà attribuées (paires appariées par référence) que l'index doit sauter,
   * pour qu'une ligne restante ne prenne pas la clé d'une opération déjà appariée.
   */
  private buildKeysWithIndexes<T>(items: T[], getBase: (it: T) => { date: string; montantAbs: number; banque: string; sens: 'debit' | 'credit'; }, reservedKeys?: Set<string>): Array<T & { key: string; sensIndex: string; }> {
    const counters = new Map<string, number>();
    return items.map(it => {
      const base = getBase(it);
      // Banque compacte aussi pour le compteur : « ECOBANK-ML » et « ECOBANK ML » partagent l'index
      const banqueCompact = BanqueComponent.compactBanque(base.banque);
      const groupKey = `${base.date}|${base.montantAbs}|${banqueCompact}|${base.sens}`;
      // Construire la clé d'affichage sans séparateurs, sans espaces ni tirets
      const dateNoDash = (base.date || '').replace(/-/g, '');
      const montantDigits = String(base.montantAbs).replace(/\D/g, '');
      let current = counters.get(groupKey) || 0;
      let key = '';
      do {
        current++;
        key = `${dateNoDash}${montantDigits}${banqueCompact}${base.sens}${current}`;
      } while (reservedKeys && reservedKeys.has(key));
      counters.set(groupKey, current);
      const sensIndex = `${base.sens}${current}`;
      const augmented: any = Object.assign({}, it as any, { key, sensIndex });
      return augmented;
    });
  }

  /**
   * Banque comparable : majuscules, sans accents ni séparateurs
   * (« ECOBANK-ML », « Ecobank ML » et « ECOBANK_ML » donnent « ECOBANKML »).
   */
  static compactBanque(value: unknown): string {
    return String(value ?? '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
  }

  /** Référence / libellé comparables : majuscules, sans accents ni séparateurs. */
  private normalizeReconText(value: unknown): string {
    return String(value ?? '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
  }

  /**
   * Libellé normalisé (comme {@link normalizeReconText}) avec, pour chaque caractère conservé,
   * l'indication qu'un séparateur (espace, « / », « - »…) le suivait dans le libellé d'origine.
   * « O03CHDP263210013//8148895105 » : la référence se termine bien avant « 8148… ».
   */
  private normalizeReconTextWithBoundaries(value: unknown): { text: string; sepAfter: boolean[] } {
    const raw = String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    let text = '';
    const sepAfter: boolean[] = [];
    for (const ch of raw) {
      if (/[A-Z0-9]/.test(ch)) {
        text += ch;
        sepAfter.push(false);
      } else if (text.length) {
        sepAfter[text.length - 1] = true;
      }
    }
    return { text, sepAfter };
  }

  /**
   * Formes de la référence d'une opération recherchées dans le libellé du relevé : la référence
   * entière, et sans le préfixe « BV » (bordereau de versement Ecobank : l'opération porte
   * « BVO03CHDP263210013 », le relevé « O03CHDP263210013//… »).
   */
  private referenceVariants(refNorm: string): string[] {
    const out = [refNorm];
    if (refNorm.startsWith('BV') && refNorm.length - 2 >= BanqueComponent.RECON_REF_MIN_LENGTH) {
      out.push(refNorm.slice(2));
    }
    return out;
  }

  /**
   * Vrai si le libellé contient la référence entière : une référence finissant par un chiffre
   * ne doit pas être suivie d'un autre chiffre (« …AP1 » ne correspond pas à « …AP12 »),
   * sauf si un séparateur les sépare dans le libellé d'origine (« …0013//8148… »).
   */
  private libelleContainsReference(libelleNorm: string, refNorm: string, sepAfter?: boolean[]): boolean {
    let from = 0;
    while (from <= libelleNorm.length - refNorm.length) {
      const pos = libelleNorm.indexOf(refNorm, from);
      if (pos < 0) return false;
      const end = pos + refNorm.length;
      const next = libelleNorm.charAt(end);
      const separe = !!sepAfter && sepAfter[end - 1] === true;
      if (separe || !(/\d$/.test(refNorm) && /\d/.test(next))) return true;
      from = pos + 1;
    }
    return false;
  }

  /** Longueur minimale (normalisée) d'une référence pour l'appariement par libellé, contre les faux positifs. */
  private static readonly RECON_REF_MIN_LENGTH = 6;

  /**
   * Étape 1 de la réconciliation : apparier chaque opération ayant une référence avec une ligne de
   * relevé dont le libellé contient cette référence. En cas de plusieurs candidats, on préfère
   * le même montant, puis la même date, puis le même sens. Chaque relevé n'est utilisé qu'une fois.
   */
  private matchOperationsByReference(
    ops: Array<OperationBancaireDisplay & { key: string; sensIndex: string }>,
    releves: ReleveBancaireRow[]
  ): Map<OperationBancaireDisplay & { key: string; sensIndex: string }, ReleveBancaireRow> {
    const result = new Map<OperationBancaireDisplay & { key: string; sensIndex: string }, ReleveBancaireRow>();
    const revInfos = releves.map(r => {
      const dateToUse = r.dateValeur ? r.dateValeur : r.dateComptable;
      const debit = r.debit || 0;
      const lib = this.normalizeReconTextWithBoundaries((r as any).libelle);
      return {
        row: r,
        libelle: lib.text,
        sepAfter: lib.sepAfter,
        date: this.normalizeDateToYmd(dateToUse as any),
        montantAbs: debit > 0 ? Math.abs(debit) : Math.abs(r.credit || (r.montant || 0)),
        sens: (debit > 0 ? 'debit' : 'credit') as 'debit' | 'credit',
        used: false
      };
    }).filter(info => !!info.libelle);
    if (!revInfos.length) return result;

    for (const op of ops) {
      const refNorm = this.normalizeReconText((op as any).reference);
      if (refNorm.length < BanqueComponent.RECON_REF_MIN_LENGTH) continue;
      const variants = this.referenceVariants(refNorm);
      const opDate = this.normalizeDateToYmd(op.dateOperation);
      const opMontant = Math.abs(op.montant || 0);
      const opSens = this.determineOperationSens(op as OperationBancaireDisplay);
      let best: typeof revInfos[number] | null = null;
      let bestScore = -1;
      for (const info of revInfos) {
        if (info.used || !variants.some(v => this.libelleContainsReference(info.libelle, v, info.sepAfter))) continue;
        const score = (Math.abs(info.montantAbs - opMontant) < 0.01 ? 4 : 0)
          + (info.date === opDate ? 2 : 0)
          + (info.sens === opSens ? 1 : 0);
        if (score > bestScore) { best = info; bestScore = score; }
      }
      if (best) {
        best.used = true;
        result.set(op, best.row);
      }
    }
    return result;
  }

  // =========================
  // Réconciliation - Actions
  // =========================
  /**
   * @param silent lancement automatique (choix du pays/de la date, ouverture du Résultat) :
   *               pas d'avertissement si les données manquent, le résultat est simplement vidé.
   */
  reconcile(silent = false) {
    console.log('[RECON][DEBUG] reconcile() called with:', {
      reconPays: this.reconPays,
      reconDate: this.reconDate,
      silent,
      operationsCount: this.operations?.length || 0,
      relevesCount: this.releveAllRows?.length || 0
    });

    const warn = (msg: string) => {
      if (silent) {
        this.reconResultPairs = [];
        this.reconBaseLists = null;
      } else {
        this.popupService.showWarning(msg);
      }
    };
    if (!this.operations || !this.operations.length) {
      warn('Aucune opération bancaire disponible.');
      return;
    }
    if (!this.releveRows || !this.releveRows.length) {
      warn('Aucun relevé bancaire importé. Veuillez importer un relevé.');
      return;
    }

    this.reconciling = true;

    // Préparer les opérations filtrées (par pays + date)
    const ymd = this.reconVoirTout ? '' : (this.reconDate || '');
    try {
      const reconCodeDbg = this.getReconCountryCode();
      console.log('[RECON][DBG] Inputs', {
        reconPays: this.reconPays,
        reconCode: reconCodeDbg,
        reconDate: ymd || '(all)',
        selectedBatch: this.releveSelectedBatchId || 'ALL',
        opsCount: (this.operations || []).length,
        releveAllCount: (this.releveAllRows || []).length
      });
      const opsCountryCounts: Record<string, number> = {};
      (this.operations || []).forEach(op => {
        const name = this.resolveDisplayCountryName((op.pays as any) || (op as any).codePays || '');
        if (!name) return;
        opsCountryCounts[name] = (opsCountryCounts[name] || 0) + 1;
      });
      console.log('[RECON][DBG] Ops by country', opsCountryCounts);
      const revCountryCounts: Record<string, number> = {};
      ((this.releveAllRows || []) as any[]).forEach(r => {
        const nm = this.deriveCountryNameFromBanque((r as any).banque);
        const cd = this.deriveCountryCodeFromBanque((r as any).banque);
        const key = nm || (cd ? `code:${cd}` : 'unknown');
        revCountryCounts[key] = (revCountryCounts[key] || 0) + 1;
      });
      console.log('[RECON][DBG] Releves by country/name', revCountryCounts);
    } catch {}
    const opsFiltered = this.operations.filter(op => {
      // Déterminer le nom de pays à afficher depuis les opérations (comme pour le Cameroun qui fonctionne)
      const opName = (() => {
        const rawPays = (op.pays || '').toString().trim();
        if (rawPays) return this.resolveDisplayCountryName(rawPays);
        const code = (op as any).codePays ? String((op as any).codePays).toUpperCase().trim() : '';
        return code && this.paysCodeToName[code] ? this.paysCodeToName[code] : '';
      })();
      const matchCountry = !this.reconPays || countriesMatch(opName, this.reconPays);
      const matchDate = !ymd || this.normalizeDateToYmd(op.dateOperation) === ymd;
      return matchCountry && matchDate;
    });
    const opsWithKey = this.buildKeysWithIndexes(opsFiltered, (op) => {
      const date = this.normalizeDateToYmd(op.dateOperation);
      const montantAbs = Math.abs(op.montant || 0);
      const banque = this.getOperationBanque(op).toUpperCase();
      const sens = this.determineOperationSens(op as OperationBancaireDisplay);
      return { date, montantAbs, banque, sens };
    });

    // Préparer les lignes de relevé filtrées (source: tous lots, filtre lot optionnel), puis pays/date
    const reconCode = this.getReconCountryCode();
    const baseReleves: Array<ReleveBancaireRow & any> = (this.releveAllRows || []) as any;
    const sourceReleves = (this.releveSelectedBatchId && this.releveSelectedBatchId !== 'ALL')
      ? baseReleves.filter(r => r && r.batchId === this.releveSelectedBatchId)
      : baseReleves;
    try {
      console.log('[RECON][DBG] Base/source releves counts', {
        base: baseReleves.length,
        source: sourceReleves.length,
        selectedBatch: this.releveSelectedBatchId || 'ALL'
      });
    } catch {}
    const relevéFiltered = sourceReleves.filter(r => {
      // Pays déduit de la banque, sinon du nom de compte (ex. banque « ECOBANK » sans pays,
      // compte « INTOUCHCM » → Cameroun). Sans ce repli, la ligne était exclue avant tout rapprochement.
      const rowDisplayName = (r.pays ? countryDisplayLabel(r.pays) : '')
        || this.deriveCountryNameFromBanque(r.banque)
        || this.deriveCountryNameFromBanque((r as any).nomCompte);
      const matchCountry = !this.reconPays
        ? true
        : rowDisplayName
        ? countriesMatch(rowDisplayName, this.reconPays)
        : (() => {
        const rowCode = this.deriveCountryCodeFromBanque(r.banque)
          || this.deriveCountryCodeFromBanque((r as any).nomCompte);
        const expectedCode = reconCode;
        return !expectedCode || rowCode === expectedCode;
      })();
      if (!matchCountry) return false;
      // Filtre date (optionnel)
      if (!ymd) return true;
      const dateToUse = r.dateValeur ? r.dateValeur : r.dateComptable;
      return this.normalizeDateToYmd(dateToUse as any) === ymd;
    });

    try {
      console.log('[RECON][DBG] Filtered counts', {
        opsFiltered: opsFiltered.length,
        relevesFiltered: relevéFiltered.length,
        view: this.reconView
      });
    } catch {}
    // Étape 1 (prioritaire) : référence de l'opération retrouvée dans le libellé du relevé.
    // La ligne de relevé appariée reçoit la clé de l'opération, ce qui en fait une correspondance.
    const refMatches = this.matchOperationsByReference(opsWithKey as any, relevéFiltered);
    const refMatchedReleves = new Set<ReleveBancaireRow>(refMatches.values());
    const reservedKeys = new Set<string>();
    const revRefMatched: Array<ReleveBancaireRow & { key: string; sensIndex: string }> = [];
    refMatches.forEach((row, op) => {
      reservedKeys.add(op.key);
      revRefMatched.push(Object.assign({}, row as any, { key: op.key, sensIndex: op.sensIndex, reconMatchBy: 'REFERENCE' }));
      (op as any).reconMatchBy = 'REFERENCE';
    });

    // Étape 2 (logique existante) : date + montant + banque + sens pour les relevés restants,
    // en sautant les clés déjà prises par les paires de l'étape 1.
    const revRemaining = relevéFiltered.filter(r => !refMatchedReleves.has(r));
    const revWithKey = [...revRefMatched, ...this.buildKeysWithIndexes(revRemaining, (r) => {
      const dateToUse = r.dateValeur ? r.dateValeur : r.dateComptable;
      const date = this.normalizeDateToYmd(dateToUse as any);
      const debit = r.debit || 0;
      const credit = r.credit || 0;
      const sens: 'debit' | 'credit' = debit > 0 ? 'debit' : 'credit';
      const montantAbs = debit > 0 ? Math.abs(debit) : Math.abs(credit || (r.montant || 0));
      const banque = ((r.banque || '').trim() || '').toUpperCase();
      return { date, montantAbs, banque, sens };
    }, reservedKeys)];
    try {
      console.log('[RECON][DBG] Appariements par référence/libellé', refMatches.size);
    } catch {}

    const opMap = new Map<string, { op: OperationBancaireDisplay & { key: string; sensIndex: string } }>();
    opsWithKey.forEach(o => opMap.set((o as any).key, { op: o as any }));

    const revMap = new Map<string, { row: ReleveBancaireRow & { key: string; sensIndex: string } }>();
    revWithKey.forEach(r => revMap.set((r as any).key, { row: r as any }));

    const allKeys = new Set<string>([...opMap.keys(), ...revMap.keys()]);
    try {
      console.log('[RECON][DBG] opMap/ revMap sizes', { opMap: opMap.size, revMap: revMap.size, allKeys: allKeys.size });
    } catch {}
    const results: Array<{ date: string; montant: number; banque: string; sensIndex: string; source: 'OPERATION'|'RELEVE'|'BOTH'; suspens?: 'Suspens BO'|'Suspens Banque'|''; }> = [];
    const pairs: Array<{ key: string; date: string; montant: number; banque: string; sensIndex: string; }> = [];

    allKeys.forEach(key => {
      const opEntry = opMap.get(key);
      const revEntry = revMap.get(key);
      const inOp = !!opEntry;
      const inRev = !!revEntry;

      // Reconstituer les attributs d'affichage depuis la source disponible
      let date = '';
      let montantAbs = 0;
      let banque = '';
      let sensIndex = '';

      if (opEntry) {
        const op = opEntry.op as OperationBancaireDisplay & { sensIndex: string };
        date = this.normalizeDateToYmd(op.dateOperation);
        montantAbs = Math.abs(op.montant || 0);
        banque = this.getOperationBanque(op).toUpperCase();
        sensIndex = op.sensIndex;
      } else if (revEntry) {
        const r = revEntry.row as ReleveBancaireRow & { sensIndex: string };
        const dateToUse = r.dateValeur ? r.dateValeur : r.dateComptable;
        date = this.normalizeDateToYmd(dateToUse as any);
        const debit = r.debit || 0;
        const credit = r.credit || 0;
        montantAbs = debit > 0 ? Math.abs(debit) : Math.abs(credit || (r.montant || 0));
        banque = ((r.banque || '').trim() || '').toUpperCase();
        sensIndex = r.sensIndex;
      }

      if (inOp && inRev) {
        results.push({ date, montant: montantAbs, banque, sensIndex, source: 'BOTH', suspens: '' });
        pairs.push({ key, date, montant: montantAbs, banque, sensIndex });
      } else if (inOp && !inRev) {
        results.push({ date, montant: montantAbs, banque, sensIndex, source: 'OPERATION', suspens: 'Suspens BO' });
      } else if (!inOp && inRev) {
        results.push({ date, montant: montantAbs, banque, sensIndex, source: 'RELEVE', suspens: 'Suspens Banque' });
      }
    });

    // Trier pour lisibilité : date la plus récente en premier
    results.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.banque !== b.banque) return a.banque.localeCompare(b.banque);
      if (a.montant !== b.montant) return a.montant - b.montant;
      return a.sensIndex.localeCompare(b.sensIndex);
    });

    this.reconciliationResults = results;
    try {
      const counts = results.reduce((acc, it) => { acc[it.source] = (acc[it.source] || 0) + 1; return acc; }, {} as any);
      console.log('[RECON][DBG] result counts by source', counts);
    } catch {}
    // Construire les lignes d'écarts: gauche = opérations seules, droite = relevé seul
    const diffs: Array<{ left?: (OperationBancaireDisplay & { key?: string }); right?: (ReleveBancaireRow & { key?: string }) }> = [];
    const allKeysForDiff = new Set<string>([...opMap.keys(), ...revMap.keys()]);
    allKeysForDiff.forEach(k => {
      const opEntry = opMap.get(k);
      const revEntry = revMap.get(k);
      if (opEntry && !revEntry) {
        const op = opEntry.op as any;
        diffs.push({ left: op });
      } else if (!opEntry && revEntry) {
        const row = revEntry.row as any;
        diffs.push({ right: row });
      }
    });
    // Trier par date (gauche puis droite, avec relevé: dateValeur si dispo sinon dateComptable), banque puis montant si disponibles
    diffs.sort((a, b) => {
      const aRightDate = a.right?.dateValeur ? new Date(a.right.dateValeur as any).getTime() : (a.right?.dateComptable ? new Date(a.right.dateComptable as any).getTime() : 0);
      const bRightDate = b.right?.dateValeur ? new Date(b.right.dateValeur as any).getTime() : (b.right?.dateComptable ? new Date(b.right.dateComptable as any).getTime() : 0);
      const aDate = a.left?.dateOperation ? new Date(a.left.dateOperation).getTime() : aRightDate;
      const bDate = b.left?.dateOperation ? new Date(b.left.dateOperation).getTime() : bRightDate;
      if (aDate !== bDate) return bDate - aDate; // date la plus récente en premier
      const aBanque = ((a.left ? this.getOperationBanque(a.left) : '') || a.right?.banque || '').toString();
      const bBanque = ((b.left ? this.getOperationBanque(b.left) : '') || b.right?.banque || '').toString();
      if (aBanque !== bBanque) return aBanque.localeCompare(bBanque);
      const aMont = (a.left?.montant ?? a.right?.montant ?? 0) as number;
      const bMont = (b.left?.montant ?? b.right?.montant ?? 0) as number;
      return (aMont - bMont);
    });
    this.reconDiffRows = diffs;
    this.leftOnlyOperations = diffs.filter(d => !!d.left).map(d => d.left!) as OperationBancaireDisplay[];
    this.rightOnlyReleves = diffs.filter(d => !!d.right).map(d => d.right!) as ReleveBancaireRow[];
    // Lignes groupées : rattachements manuels opération ↔ plusieurs lignes de relevé
    this.applyReconGroups();

    console.log('[RECON][DEBUG] reconcile() results:', {
      totalDiffs: diffs.length,
      leftOnlyOperations: this.leftOnlyOperations.length,
      rightOnlyReleves: this.rightOnlyReleves.length,
      sampleLeftOps: this.leftOnlyOperations.slice(0, 2).map(op => ({
        key: (op as any).key,
        typeOperation: op.typeOperation,
        montant: op.montant
      })),
      sampleRightReleves: this.rightOnlyReleves.slice(0, 2).map(r => ({
        key: (r as any).key,
        banque: r.banque,
        montant: r.montant
      }))
    });

    // Correspondances complètes (toutes colonnes)
    // Date la plus récente en premier (date de l'opération) ; opérations et relevés restent alignés
    const bothKeys = trierParDateDesc(
      Array.from(allKeys).filter(k => opMap.has(k) && revMap.has(k)),
      k => opMap.get(k)!.op.dateOperation,
      () => 0
    );
    this.matchedOperations = bothKeys.map(k => opMap.get(k)!.op);
    this.matchedReleves = bothKeys.map(k => revMap.get(k)!.row);
    // Lignes sans vis-à-vis commentées (hors SUSPENS_*) : remontées dans les correspondances
    this.reconBaseLists = {
      leftOnly: [...this.leftOnlyOperations],
      rightOnly: [...this.rightOnlyReleves],
      diffs: [...this.reconDiffRows],
      matchedOps: [...this.matchedOperations],
      matchedRevs: [...this.matchedReleves],
      pairs: []
    };
    // Vue « Résultat » : chaque opération face au relevé qui lui correspond
    this.reconBaseLists.pairs = bothKeys.map(k => {
      const op = opMap.get(k)!.op;
      const rev = revMap.get(k)!.row;
      const ecart = Math.abs(op.montant || 0) - this.getReleveMontantAbs(rev);
      return {
        key: k,
        op,
        rev,
        matchBy: (rev as any).reconMatchBy === 'REFERENCE' ? 'REFERENCE' : 'CLE',
        ecart: Math.abs(ecart) < 0.01 ? 0 : ecart
      } as ReconResultPair;
    });
    this.applyCommentCorrespondances();
    this.reconResultPage = 1;
    // Tableau de bord : suspens = lignes hors correspondance (KO), après mise à jour des correspondances
    this.updateTotalSuspensKO();

    console.log('[RECON][DEBUG] matched results:', {
      matchedOperations: this.matchedOperations.length,
      matchedReleves: this.matchedReleves.length,
      sampleMatchedOps: this.matchedOperations.slice(0, 2).map(op => ({
        key: (op as any).key,
        typeOperation: op.typeOperation,
        montant: op.montant
      }))
    });
    // Index pour action rapide
    (this as any).keyToOp = {};
    (this as any).keyToRev = {};
    bothKeys.forEach(k => { (this as any).keyToOp[k] = opMap.get(k)!.op; (this as any).keyToRev[k] = revMap.get(k)!.row; });
    // Appliquer statuts OK aux tableaux d'affichage (synchronisation)
    this.applyOkStatusesToOpAndRev();
    // Correspondance trouvée (clé, référence ou rattachement complet) : l'opération passe en « Niveau Group »
    this.promouvoirOperationsRapprochees([
      ...bothKeys.map(k => opMap.get(k)!.op),
      ...(this.reconGroups || []).filter(g => g.statut === 'COMPLET').map(g => g.op)
    ]);
    // Paires correspondantes pour affichage synthétique
    this.matchedPairs = trierParDateDesc(pairs.filter(p => bothKeys.includes(p.key)), p => p.date, () => 0).map(p => ({ date: p.date, montant: p.montant, banque: p.banque, sensIndex: p.sensIndex }));
    try {
      console.log('[RECON][DBG] matchedPairs length', this.matchedPairs.length);
    } catch {}

    // Vue par défaut : les correspondances BO. Sans correspondance, on retombe sur les écarts.
    if (this.matchedOperations.length > 0) {
      this.reconView = 'corr_operation';
    } else if (this.leftOnlyOperations.length > 0) {
      this.reconView = 'operation';
    } else if (this.rightOnlyReleves.length > 0) {
      this.reconView = 'releve';
    } else {
      this.reconView = 'operation';
    }

    this.reconciling = false;

    // Pagination init
    this.reconPage = 1;
    this.reconOpPage = 1;
    this.reconRevPage = 1;
    this.reconCorrOpPage = 1;
    this.reconCorrRevPage = 1;
    this.updatePagedReconciliationResults();
  }

  // =========================
  // Réconciliation - Résultat (opération ↔ relevé côte à côte)
  // =========================
  reconResultPairs: ReconResultPair[] = [];
  showReconResultPopup = false;
  /** Clés affichées sous le badge « lien » du popup Résultat (clic pour afficher / masquer). */
  private reconResultShownKeys = new Set<string>();

  toggleReconResultKey(key: string): void {
    if (this.reconResultShownKeys.has(key)) this.reconResultShownKeys.delete(key); else this.reconResultShownKeys.add(key);
  }

  isReconResultKeyShown(key: string): boolean {
    return this.reconResultShownKeys.has(key);
  }
  reconResultSearch = '';
  reconResultMatchFilter: '' | 'REFERENCE' | 'CLE' | 'COMMENTAIRE' = '';
  reconResultPaysFilter = '';
  reconResultBanqueFilter = '';
  reconResultDateDebut = '';
  reconResultDateFin = '';
  reconResultPage = 1;
  reconResultPageSize = 25;

  exportingReconResult: '' | 'excel' | 'pdf' = '';

  openReconResult() {
    // Toujours recalculer sur les données chargées : pas besoin d'avoir cliqué sur « Réconcilier »
    this.reconVoirTout = false;
    this.reconcile(true);
    this.clearReconResultFilters();
    this.showReconResultPopup = true;
  }

  /** Lignes d'export (respectent les filtres du popup) : opération | lien | relevé. */
  private buildReconResultExportRows(): Array<Array<string | number>> {
    const fmtDate = (d: unknown) => {
      const ymd = this.normalizeDateToYmd(d as any);
      return ymd ? ymd.split('-').reverse().join('/') : '';
    };
    return this.filteredReconResultPairs.map(p => [
      p.op ? fmtDate(p.op.dateOperation) : '',
      p.op?.typeOperation || '',
      p.op?.agence || '',
      p.op?.reference || '',
      p.op ? this.getOperationBanque(p.op) : '',
      p.op ? Number(p.op.montant || 0) : '',
      p.matchBy === 'REFERENCE' ? 'Référence' : p.matchBy === 'COMMENTAIRE' ? `Commentaire ${p.commentaire || ''}`.trim() : 'Clé',
      p.ecart || 0,
      p.rev ? fmtDate(p.rev.dateValeur || p.rev.dateComptable) : '',
      p.rev ? [p.rev.numeroCompte, p.rev.nomCompte].filter(Boolean).join(' — ') : '',
      p.rev?.banque || '',
      p.rev?.libelle || '',
      p.rev ? this.getReleveMontantAbs(p.rev) : '',
      p.rev ? ((p.rev.debit || 0) > 0 ? 'Débit' : 'Crédit') : ''
    ]);
  }

  private static readonly RECON_RESULT_EXPORT_HEADERS = [
    'Date', 'Type opération', 'Agence', 'Référence', 'Banque', 'Montant',
    'Correspondance', 'Écart',
    'Date valeur', 'Compte', 'Banque', 'Référence', 'Montant', 'Sens'
  ];

  private reconResultFileBase(): string {
    const pays = (this.reconPays || 'pays').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_');
    const date = this.reconDate || 'toutes_dates';
    return `resultat_reconciliation_${pays}_${date}`;
  }

  async exportReconResultExcel() {
    if (this.exportingReconResult) return;
    this.exportingReconResult = 'excel';
    try {
      const ExcelJS: any = await import('exceljs');
      const wb = new (ExcelJS.Workbook || ExcelJS.default.Workbook)();
      const ws = wb.addWorksheet('Résultat');
      const headers = BanqueComponent.RECON_RESULT_EXPORT_HEADERS;
      const opFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FB' } };
      const linkFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F5F7' } };
      const revFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F5EC' } };
      const fillFor = (col: number) => col <= 6 ? opFill : (col <= 8 ? linkFill : revFill);
      const border = { bottom: { style: 'thin', color: { argb: 'FFE3E6EB' } } };

      // Titre + contexte
      ws.mergeCells(1, 1, 1, headers.length);
      ws.getCell(1, 1).value = 'Résultat de la réconciliation bancaire';
      ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF1F2A44' } };
      const s = this.reconResultStats;
      ws.mergeCells(2, 1, 2, headers.length);
      ws.getCell(2, 1).value = `Pays : ${this.reconPays} — Date : ${this.reconDate || 'toutes'} — `
        + `${s.total} correspondance(s) dont ${s.parReference} par référence, ${s.parCle} par clé, ${s.avecEcart} avec écart`;
      ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF5B6475' } };

      // Bandeaux de groupe
      ws.mergeCells(4, 1, 4, 6);
      ws.mergeCells(4, 7, 4, 8);
      ws.mergeCells(4, 9, 4, 14);
      ws.getCell(4, 1).value = 'OPÉRATIONS BANCAIRES';
      ws.getCell(4, 7).value = 'LIEN';
      ws.getCell(4, 9).value = 'RELEVÉS BANCAIRES';
      [[1, 'FF2F5DA8'], [7, 'FF5B6475'], [9, 'FF2E7D4F']].forEach(([c, color]) => {
        const cell = ws.getCell(4, c as number);
        cell.font = { bold: true, size: 10, color: { argb: color as string } };
        cell.alignment = { horizontal: 'center' };
      });
      for (let c = 1; c <= headers.length; c++) ws.getCell(4, c).fill = fillFor(c);

      const headerRow = ws.getRow(5);
      headers.forEach((h, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, size: 10, color: { argb: 'FF3A4356' } };
        cell.fill = fillFor(i + 1);
        cell.border = border;
      });

      this.buildReconResultExportRows().forEach((values, idx) => {
        const row = ws.getRow(6 + idx);
        values.forEach((v, i) => {
          const cell = row.getCell(i + 1);
          cell.value = v;
          cell.border = border;
          if (i === 5 || i === 7 || i === 12) cell.numFmt = '# ##0;-# ##0';
          if (i === 7 && v) cell.font = { color: { argb: 'FFB26B00' }, bold: true };
        });
      });

      [12, 30, 16, 26, 16, 14, 15, 12, 12, 30, 16, 42, 14, 9].forEach((w, i) => ws.getColumn(i + 1).width = w);
      ws.views = [{ state: 'frozen', ySplit: 5 }];
      ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: headers.length } };

      const buffer = await wb.xlsx.writeBuffer();
      this.downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `${this.reconResultFileBase()}.xlsx`);
    } catch (e) {
      console.error('[RECON] export Excel du résultat', e);
      this.popupService.showWarning(I18nService.t('TBL.msg.echecDeLExportExcel'));
    } finally {
      this.exportingReconResult = '';
    }
  }

  async exportReconResultPdf() {
    if (this.exportingReconResult) return;
    this.exportingReconResult = 'pdf';
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const headers = BanqueComponent.RECON_RESULT_EXPORT_HEADERS;
      // Largeurs (mm) : total = pageW - 2 * margin = 277
      const widths = [16, 30, 20, 28, 18, 20, 18, 14, 16, 27, 18, 33, 19, 0];
      widths[13] = (pageW - 2 * margin) - widths.slice(0, 13).reduce((a, b) => a + b, 0);
      const xs = widths.reduce((acc, w, i) => { acc.push(i === 0 ? margin : acc[i - 1] + widths[i - 1]); return acc; }, [] as number[]);
      const OP: [number, number, number] = [232, 240, 251];
      const LINK: [number, number, number] = [244, 245, 247];
      const REV: [number, number, number] = [231, 245, 236];
      const bandFor = (i: number) => i <= 5 ? OP : (i <= 7 ? LINK : REV);
      const numeric = new Set([5, 7, 12]);
      const fmtNum = (v: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(v).replace(/ | /g, ' ');
      const rowH = 7;
      const s = this.reconResultStats;

      const drawHeader = () => {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(13);
        pdf.setTextColor(31, 42, 68);
        pdf.text('Résultat de la réconciliation bancaire', margin, 14);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8.5);
        pdf.setTextColor(91, 100, 117);
        pdf.text(`Pays : ${this.reconPays}   |   Date : ${this.reconDate || 'toutes'}   |   ${s.total} correspondance(s) - `
          + `${s.parReference} par référence, ${s.parCle} par clé, ${s.avecEcart} avec écart`, margin, 19);
        // Bandeaux de groupe
        const groups: Array<[number, number, string, [number, number, number], [number, number, number]]> = [
          [0, 5, 'OPÉRATIONS BANCAIRES', OP, [47, 93, 168]],
          [6, 7, 'LIEN', LINK, [91, 100, 117]],
          [8, 13, 'RELEVÉS BANCAIRES', REV, [46, 125, 79]]
        ];
        let y = 24;
        groups.forEach(([from, to, label, fill, color]) => {
          const w = xs[to] + widths[to] - xs[from];
          pdf.setFillColor(...fill);
          pdf.roundedRect(xs[from] + 0.3, y, w - 0.6, 6, 1.2, 1.2, 'F');
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(7.5);
          pdf.setTextColor(...color);
          pdf.text(label, xs[from] + w / 2, y + 4.1, { align: 'center' });
        });
        y += 7;
        headers.forEach((h, i) => {
          pdf.setFillColor(...bandFor(i));
          pdf.rect(xs[i], y, widths[i], rowH, 'F');
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(7);
          pdf.setTextColor(58, 67, 86);
          const tx = numeric.has(i) ? xs[i] + widths[i] - 1.5 : xs[i] + 1.5;
          pdf.text(h, tx, y + 4.6, { align: numeric.has(i) ? 'right' : 'left' });
        });
        return y + rowH;
      };

      let y = drawHeader();
      const rows = this.buildReconResultExportRows();
      if (!rows.length) {
        pdf.setFont('helvetica', 'italic');
        pdf.setFontSize(9);
        pdf.setTextColor(140, 147, 160);
        pdf.text('Aucune correspondance.', pageW / 2, y + 10, { align: 'center' });
      }
      rows.forEach((values, r) => {
        if (y + rowH > pageH - 12) {
          pdf.addPage();
          y = drawHeader();
        }
        // Teinte très légère par bloc, une ligne sur deux
        if (r % 2 === 1) {
          pdf.setFillColor(250, 251, 252);
          pdf.rect(margin, y, pageW - 2 * margin, rowH, 'F');
        }
        const hasGap = Number(values[7]) !== 0;
        if (hasGap) {
          pdf.setFillColor(253, 243, 224);
          pdf.rect(xs[6], y, widths[6] + widths[7], rowH, 'F');
        }
        pdf.setDrawColor(227, 230, 235);
        pdf.line(margin, y + rowH, pageW - margin, y + rowH);
        values.forEach((v, i) => {
          pdf.setFont('helvetica', i === 3 ? 'bold' : 'normal');
          pdf.setFontSize(7);
          if (i === 7 && hasGap) pdf.setTextColor(178, 107, 0);
          else if (i === 6) pdf.setTextColor(v === 'Référence' ? 47 : 46, v === 'Référence' ? 93 : 125, v === 'Référence' ? 168 : 79);
          else pdf.setTextColor(31, 42, 68);
          let text = typeof v === 'number' ? (i === 7 && !v ? '' : fmtNum(v)) : String(v ?? '');
          const maxW = widths[i] - 3;
          if (pdf.getTextWidth(text) > maxW) {
            while (text.length > 1 && pdf.getTextWidth(text + '...') > maxW) text = text.slice(0, -1);
            text += '...';
          }
          const tx = numeric.has(i) ? xs[i] + widths[i] - 1.5 : xs[i] + 1.5;
          pdf.text(text, tx, y + 4.6, { align: numeric.has(i) ? 'right' : 'left' });
        });
        y += rowH;
      });

      // Pied de page
      const pages = pdf.getNumberOfPages();
      for (let p = 1; p <= pages; p++) {
        pdf.setPage(p);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7);
        pdf.setTextColor(140, 147, 160);
        pdf.text(`Généré le ${new Date().toLocaleString('fr-FR')}`, margin, pageH - 5);
        pdf.text(`${p} / ${pages}`, pageW - margin, pageH - 5, { align: 'right' });
      }
      pdf.save(`${this.reconResultFileBase()}.pdf`);
    } catch (e) {
      console.error('[RECON] export PDF du résultat', e);
      this.popupService.showWarning(I18nService.t('TBL.msg.echecDeLExportPdf'));
    } finally {
      this.exportingReconResult = '';
    }
  }

  private downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  closeReconResult() {
    this.showReconResultPopup = false;
  }

  get filteredReconResultPairs(): ReconResultPair[] {
    const q = this.normalizeReconText(this.reconResultSearch);
    return this.reconResultPairs.filter(p => {
      if (this.reconResultMatchFilter && p.matchBy !== this.reconResultMatchFilter) return false;
      if (this.reconResultPaysFilter && this.reconResultPaysOf(p) !== this.reconResultPaysFilter) return false;
      if (this.reconResultBanqueFilter && this.reconResultBanqueOf(p) !== this.reconResultBanqueFilter) return false;
      if (this.reconResultDateDebut || this.reconResultDateFin) {
        const ymd = this.reconResultDateOf(p);
        if (!ymd) return false;
        if (this.reconResultDateDebut && ymd < this.reconResultDateDebut) return false;
        if (this.reconResultDateFin && ymd > this.reconResultDateFin) return false;
      }
      if (!q) return true;
      const haystack = this.normalizeReconText([
        p.op?.reference, p.op?.agence, p.op?.typeOperation, p.op ? this.getOperationBanque(p.op) : '',
        p.opLiee?.reference, p.opLiee?.agence, p.opLiee?.typeOperation,
        p.rev?.libelle, p.rev?.banque, p.rev?.numeroCompte, p.rev?.nomCompte, p.commentaire
      ].join(' '));
      return haystack.includes(q);
    });
  }

  get reconResultTotalPages(): number {
    return Math.max(1, Math.ceil(this.filteredReconResultPairs.length / this.reconResultPageSize));
  }

  get pagedReconResultPairs(): ReconResultPair[] {
    const page = Math.min(this.reconResultPage, this.reconResultTotalPages);
    const start = (page - 1) * this.reconResultPageSize;
    return this.filteredReconResultPairs.slice(start, start + this.reconResultPageSize);
  }

  get reconResultStats(): { total: number; parReference: number; parCle: number; parCommentaire: number; avecEcart: number } {
    const pairs = this.reconResultPairs;
    return {
      total: pairs.length,
      parReference: pairs.filter(p => p.matchBy === 'REFERENCE').length,
      parCle: pairs.filter(p => p.matchBy === 'CLE').length,
      parCommentaire: pairs.filter(p => p.matchBy === 'COMMENTAIRE').length,
      avecEcart: pairs.filter(p => p.ecart !== 0).length
    };
  }

  onReconResultFilterChange() {
    this.reconResultPage = 1;
  }

  /** Banque d'une paire : celle de l'opération, à défaut celle du relevé. */
  private reconResultBanqueOf(p: ReconResultPair): string {
    return (((p.op ? this.getOperationBanque(p.op) : '') || p.rev?.banque || '') + '').trim();
  }

  /** Pays d'une ligne du Résultat : celui de l'opération, à défaut déduit de la banque du relevé. */
  private reconResultPaysOf(p: ReconResultPair): string {
    if (p.op) return this.getPaysDisplay(p.op);
    const r = p.rev;
    if (!r) return '';
    return (r.pays ? countryDisplayLabel(r.pays) : '')
      || this.deriveCountryNameFromBanque(r.banque)
      || this.deriveCountryNameFromBanque((r as any).nomCompte)
      || '';
  }

  /** Pays présents dans les résultats (options du filtre). */
  get reconResultPaysOptions(): string[] {
    const set = new Set<string>();
    this.reconResultPairs.forEach(p => { const v = this.reconResultPaysOf(p); if (v && v !== '-') set.add(v); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }

  /** Banques présentes dans les résultats (options du filtre). */
  get reconResultBanqueOptions(): string[] {
    const set = new Set<string>();
    this.reconResultPairs.forEach(p => {
      // Filtre cloisonné : seules les banques du pays choisi
      if (this.reconResultPaysFilter && this.reconResultPaysOf(p) !== this.reconResultPaysFilter) return;
      const v = this.reconResultBanqueOf(p);
      if (v) set.add(v);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }

  onReconResultPaysChange() {
    if (this.reconResultBanqueFilter && !this.reconResultBanqueOptions.includes(this.reconResultBanqueFilter)) {
      this.reconResultBanqueFilter = '';
    }
    this.onReconResultFilterChange();
  }

  clearReconResultFilters() {
    this.reconResultSearch = '';
    this.reconResultMatchFilter = '';
    this.reconResultPaysFilter = '';
    this.reconResultBanqueFilter = '';
    this.reconResultDateDebut = '';
    this.reconResultDateFin = '';
    this.reconResultPage = 1;
  }

  reconResultSetPage(page: number) {
    this.reconResultPage = Math.min(Math.max(1, page), this.reconResultTotalPages);
  }

  reconResultSetPageSize(size: number) {
    if (!size || size === this.reconResultPageSize) return;
    this.reconResultPageSize = size;
    this.reconResultPage = 1;
  }

  trackByReconPair = (_: number, p: ReconResultPair): string => p.key;

  openCorrespondance() {
    if (!this.matchedPairs.length) {
      this.popupService.showWarning(I18nService.t('TBL.msg.aucuneCorrespondanceTrouvee'));
      return;
    }
    this.showCorrespondancePopup = true;
  }

  // Affichage: convertir 'debit1' -> 'Débit1', 'credit2' -> 'Crédit2'
  formatSensIndex(sensIndex: string): string {
    if (!sensIndex) return '';
    if (sensIndex.startsWith('debit')) return I18nService.t('TBL.debit') + sensIndex.replace('debit', '');
    if (sensIndex.startsWith('credit')) return I18nService.t('TBL.credit') + sensIndex.replace('credit', '');
    return sensIndex;
  }

  // Etiquette (sans index)
  formatSensSimple(sensIndex?: string | null): string {
    if (!sensIndex) return '-';
    if (sensIndex.startsWith('debit')) return I18nService.t('TBL.debit');
    if (sensIndex.startsWith('credit')) return I18nService.t('TBL.credit');
    return '-';
  }

  sensBadgeClass(sensIndex?: string | null): any {
    if (!sensIndex) return {};
    return {
      'sens-debit': sensIndex.startsWith('debit'),
      'sens-credit': sensIndex.startsWith('credit'),
    };
  }

  closeCorrespondance() {
    this.showCorrespondancePopup = false;
  }

  get filteredMatchedPairs() {
    let pairs = this.matchedPairs;
    if (this.correspondanceFilterBanque && this.correspondanceFilterBanque.trim()) {
      const b = this.correspondanceFilterBanque.trim().toUpperCase();
      pairs = pairs.filter(p => (p.banque || '').toUpperCase().includes(b));
    }
    if (this.correspondanceFilterMontant !== null && this.correspondanceFilterMontant !== undefined) {
      pairs = pairs.filter(p => p.montant === this.correspondanceFilterMontant);
    }
    return pairs;
  }

  // =========================
  // Réconciliation - Pagination
  // =========================
  updatePagedReconciliationResults() {
    try {
      console.log('[RECON][DBG] updatePagedReconciliationResults', {
        reconView: this.reconView,
        reconPays: this.reconPays,
        reconCode: this.getReconCountryCode(),
        reconDate: this.reconDate || '(all)'
      });
    } catch {}
    // Appliquer les filtres recon avant pagination
    const f = this.reconFilters;

    const matchAmount = (amount: number | undefined | null) => {
      const a = typeof amount === 'number' ? amount : 0;
      if (f.montantMin !== null && a < f.montantMin) return false;
      if (f.montantMax !== null && a > f.montantMax) return false;
      return true;
    };

    const matchText = (text: string | undefined | null) => {
      const q = (f.search || '').trim().toLowerCase();
      if (!q) return true;
      return (text || '').toLowerCase().includes(q);
    };

    const matchBanque = (banque: string | undefined | null) => {
      const b = (f.banque || '').trim().toLowerCase();
      if (!b) return true;
      return (banque || '').toLowerCase().includes(b);
    };

    // Opérations (écarts seulement gauche)
    this.filteredLeftOps = (this.leftOnlyOperations || []).filter(op => {
      const isMarkedOk = (op as any).key && this.reconOkKeySet.has((op as any).key);
      if (!this.showOkMarked && isMarkedOk) {
        console.log('[RECON][DEBUG] Excluding OK marked operation:', (op as any).key, op);
        return false; // ignorer marqués OK
      }
      const okType = !f.typeOperation || (op.typeOperation || '') === f.typeOperation;
      const okStatut = !f.statut || (op.statut || '') === f.statut;
      const okBanque = matchBanque(this.getOperationBanque(op));
      const okAmount = matchAmount(Math.abs(op.montant || 0));
      const okSearch = [op.nomBeneficiaire, op.reference, op.compteADebiter, op.agence]
        .some(v => matchText(v || ''));
      const result = okType && okStatut && okBanque && okAmount && okSearch;
      if (result) {
        console.log('[RECON][DEBUG] Including operation:', (op as any).key, 'marked OK:', isMarkedOk, 'showOkMarked:', this.showOkMarked);
      }
      return result;
    });

    // Relevés (écarts seulement droite)
    this.filteredRightReleves = (this.rightOnlyReleves || []).filter(r => {
      const isMarkedOk = (r as any).key && this.reconOkKeySet.has((r as any).key);
      if (!this.showOkMarked && isMarkedOk) {
        console.log('[RECON][DEBUG] Excluding OK marked releve:', (r as any).key, r);
        return false; // ignorer marqués OK
      }
      const amount = this.getReleveMontantAbs(r);
      const okBanque = matchBanque(r.banque);
      const okAmount = matchAmount(amount);
      const okSearch = [r.libelle, r.numeroCompte, r.nomCompte, r.numeroCheque]
        .some(v => matchText(v || ''));
      const result = okBanque && okAmount && okSearch;
      if (result) {
        console.log('[RECON][DEBUG] Including releve:', (r as any).key, 'marked OK:', isMarkedOk, 'showOkMarked:', this.showOkMarked);
      }
      return result;
    });

    // Correspondances opérations
    this.filteredMatchedOps = (this.matchedOperations || []).filter(op => {
      const isMarkedOk = (op as any).key && this.reconOkKeySet.has((op as any).key);
      if (!this.showOkMarked && isMarkedOk) {
        console.log('[RECON][DEBUG] Excluding OK marked matched operation:', (op as any).key, op);
        return false; // ignorer marqués OK
      }
      const okType = !f.typeOperation || (op.typeOperation || '') === f.typeOperation;
      const okStatut = !f.statut || (op.statut || '') === f.statut;
      const okBanque = matchBanque(this.getOperationBanque(op));
      const okAmount = matchAmount(Math.abs(op.montant || 0));
      const okSearch = [op.nomBeneficiaire, op.reference, op.compteADebiter, op.agence]
        .some(v => matchText(v || ''));
      const result = okType && okStatut && okBanque && okAmount && okSearch;
      if (result) {
        console.log('[RECON][DEBUG] Including matched operation:', (op as any).key, 'marked OK:', isMarkedOk, 'showOkMarked:', this.showOkMarked);
      }
      return result;
    });

    // Correspondances relevé
    this.filteredMatchedReleves = (this.matchedReleves || []).filter(r => {
      const isMarkedOk = (r as any).key && this.reconOkKeySet.has((r as any).key);
      if (!this.showOkMarked && isMarkedOk) {
        console.log('[RECON][DEBUG] Excluding OK marked matched releve:', (r as any).key, r);
        return false; // ignorer marqués OK
      }
      const amount = this.getReleveMontantAbs(r);
      const okBanque = matchBanque(r.banque);
      const okAmount = matchAmount(amount);
      const okSearch = [r.libelle, r.numeroCompte, r.nomCompte, r.numeroCheque]
        .some(v => matchText(v || ''));
      const result = okBanque && okAmount && okSearch;
      if (result) {
        console.log('[RECON][DEBUG] Including matched releve:', (r as any).key, 'marked OK:', isMarkedOk, 'showOkMarked:', this.showOkMarked);
      }
      return result;
    });

    // Logs de débogage pour les totaux
    console.log('[RECON][DEBUG] Filtering results:', {
      showOkMarked: this.showOkMarked,
      totalOkKeys: this.reconOkKeySet.size,
      leftOnlyOperations: (this.leftOnlyOperations || []).length,
      filteredLeftOps: this.filteredLeftOps.length,
      rightOnlyReleves: (this.rightOnlyReleves || []).length,
      filteredRightReleves: this.filteredRightReleves.length,
      matchedOperations: (this.matchedOperations || []).length,
      filteredMatchedOps: this.filteredMatchedOps.length,
      matchedReleves: (this.matchedReleves || []).length,
      filteredMatchedReleves: this.filteredMatchedReleves.length,
      reconPays: this.reconPays,
      hasReconciliationData: !!(this.leftOnlyOperations?.length || this.rightOnlyReleves?.length || this.matchedOperations?.length || this.matchedReleves?.length)
    });

    // Avertissement si pas de données de réconciliation
    if (!this.reconPays) {
      console.log('[RECON][WARNING] Aucune réconciliation lancée - reconPays est vide');
    } else if (!(this.leftOnlyOperations?.length || this.rightOnlyReleves?.length || this.matchedOperations?.length || this.matchedReleves?.length)) {
      console.log('[RECON][WARNING] Réconciliation lancée mais aucune donnée trouvée pour', this.reconPays);
    } else {
      console.log('[RECON][INFO] Réconciliation active avec données:', {
        reconPays: this.reconPays,
        leftOnlyOperations: this.leftOnlyOperations?.length || 0,
        rightOnlyReleves: this.rightOnlyReleves?.length || 0,
        matchedOperations: this.matchedOperations?.length || 0,
        matchedReleves: this.matchedReleves?.length || 0,
        showOkMarked: this.showOkMarked,
        totalOkKeys: this.reconOkKeySet.size
      });
      
      // Logs détaillés pour chaque catégorie
      if (this.leftOnlyOperations?.length > 0) {
        console.log('[RECON][DEBUG] leftOnlyOperations sample:', this.leftOnlyOperations.slice(0, 3).map(op => ({
          key: (op as any).key,
          isMarkedOk: (op as any).key && this.reconOkKeySet.has((op as any).key),
          typeOperation: op.typeOperation,
          montant: op.montant
        })));
      }
      
      if (this.rightOnlyReleves?.length > 0) {
        console.log('[RECON][DEBUG] rightOnlyReleves sample:', this.rightOnlyReleves.slice(0, 3).map(r => ({
          key: (r as any).key,
          isMarkedOk: (r as any).key && this.reconOkKeySet.has((r as any).key),
          banque: r.banque,
          montant: r.montant
        })));
      }
      
      if (this.matchedOperations?.length > 0) {
        console.log('[RECON][DEBUG] matchedOperations sample:', this.matchedOperations.slice(0, 3).map(op => ({
          key: (op as any).key,
          isMarkedOk: (op as any).key && this.reconOkKeySet.has((op as any).key),
          typeOperation: op.typeOperation,
          montant: op.montant
        })));
      }
    }

    // Global (legacy, non affiché directement ici)
    this.reconTotalPages = Math.ceil(this.reconDiffRows.length / this.reconPageSize) || 1;
    const startIndex = (this.reconPage - 1) * this.reconPageSize;
    this.reconPagedResults = this.reconDiffRows.slice(startIndex, startIndex + this.reconPageSize);

    // View: operations only
    this.reconOpTotalPages = Math.ceil(this.filteredLeftOps.length / this.reconPageSize) || 1;
    const opStart = (this.reconOpPage - 1) * this.reconPageSize;
    this.pagedLeftOps = this.filteredLeftOps.slice(opStart, opStart + this.reconPageSize);

    // View: bank statement only
    this.reconRevTotalPages = Math.ceil(this.filteredRightReleves.length / this.reconPageSize) || 1;
    const revStart = (this.reconRevPage - 1) * this.reconPageSize;
    this.pagedRightReleves = this.filteredRightReleves.slice(revStart, revStart + this.reconPageSize);

    // View: correspondances operations
    this.reconCorrOpTotalPages = Math.ceil(this.filteredMatchedOps.length / this.reconPageSize) || 1;
    const copStart = (this.reconCorrOpPage - 1) * this.reconPageSize;
    this.pagedMatchedOps = this.filteredMatchedOps.slice(copStart, copStart + this.reconPageSize);

    // View: correspondances relevé
    this.reconCorrRevTotalPages = Math.ceil(this.filteredMatchedReleves.length / this.reconPageSize) || 1;
    const crevStart = (this.reconCorrRevPage - 1) * this.reconPageSize;
    this.pagedMatchedReleves = this.filteredMatchedReleves.slice(crevStart, crevStart + this.reconPageSize);

    // Vue « Voir tout »
    this.computeVoirTout();
  }

  applyReconFilters() {
    // Revenir à la première page pour chaque vue filtrée
    this.reconOpPage = 1;
    this.reconRevPage = 1;
    this.reconCorrOpPage = 1;
    this.reconCorrRevPage = 1;
    this.updatePagedReconciliationResults();
  }

  clearReconFilters() {
    this.reconFilters = {
      typeOperation: '',
      statut: '',
      banque: '',
      search: '',
      montantMin: null,
      montantMax: null
    };
    this.applyReconFilters();
  }

  // ---- Pagination unifiée (composant ds-pagination, comme Suivi compense OP) ----
  get reconCurrentPage(): number {
    switch (this.reconView) {
      case 'operation': return this.reconOpPage;
      case 'releve': return this.reconRevPage;
      case 'corr_operation': return this.reconCorrOpPage;
      default: return this.reconCorrRevPage;
    }
  }

  get reconCurrentTotalPages(): number {
    switch (this.reconView) {
      case 'operation': return this.reconOpTotalPages;
      case 'releve': return this.reconRevTotalPages;
      case 'corr_operation': return this.reconCorrOpTotalPages;
      default: return this.reconCorrRevTotalPages;
    }
  }

  get reconCurrentTotalItems(): number {
    switch (this.reconView) {
      case 'operation': return this.filteredLeftOps.length;
      case 'releve': return this.filteredRightReleves.length;
      case 'corr_operation': return this.filteredMatchedOps.length;
      default: return this.filteredMatchedReleves.length;
    }
  }

  reconSetPageSize(size: number) {
    this.reconPageSize = size;
    this.onReconPageSizeChange();
  }

  releveSetPage(page: number) {
    this.relevePage = Math.min(Math.max(1, page), this.releveTotalPages);
  }

  releveSetPageSize(size: number) {
    this.relevePageSize = size;
    this.relevePage = 1;
  }

  comptesGoToPage(page: number) {
    this.comptesListPage = Math.min(Math.max(1, page), this.comptesListTotalPages);
  }

  comptesSetPageSize(size: number) {
    this.comptesListPageSize = size;
    this.onComptesListPageSizeChange();
  }

  compteOpsSetPageSize(size: number) {
    this.compteOpsPageSize = size;
    this.onCompteOpsPageSizeChange();
  }

  onReconPageSizeChange() {
    this.reconPage = 1;
    this.reconOpPage = 1;
    this.reconRevPage = 1;
    this.reconCorrOpPage = 1;
    this.reconCorrRevPage = 1;
    this.updatePagedReconciliationResults();
  }

  reconNextPage() {
    if (this.reconView === 'operation') {
      if (this.reconOpPage < this.reconOpTotalPages) {
        this.reconOpPage++;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'releve') {
      if (this.reconRevPage < this.reconRevTotalPages) {
        this.reconRevPage++;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'corr_operation') {
      if (this.reconCorrOpPage < this.reconCorrOpTotalPages) {
        this.reconCorrOpPage++;
        this.updatePagedReconciliationResults();
      }
    } else {
      if (this.reconCorrRevPage < this.reconCorrRevTotalPages) {
        this.reconCorrRevPage++;
        this.updatePagedReconciliationResults();
      }
    }
  }

  reconPrevPage() {
    if (this.reconView === 'operation') {
      if (this.reconOpPage > 1) {
        this.reconOpPage--;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'releve') {
      if (this.reconRevPage > 1) {
        this.reconRevPage--;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'corr_operation') {
      if (this.reconCorrOpPage > 1) {
        this.reconCorrOpPage--;
        this.updatePagedReconciliationResults();
      }
    } else {
      if (this.reconCorrRevPage > 1) {
        this.reconCorrRevPage--;
        this.updatePagedReconciliationResults();
      }
    }
  }

  // Navigation avancée pour la pagination
  reconGoToFirstPage() {
    if (this.reconView === 'operation') {
      this.reconOpPage = 1;
    } else if (this.reconView === 'releve') {
      this.reconRevPage = 1;
    } else if (this.reconView === 'corr_operation') {
      this.reconCorrOpPage = 1;
    } else if (this.reconView === 'corr_releve') {
      this.reconCorrRevPage = 1;
    }
    this.updatePagedReconciliationResults();
  }

  reconGoToLastPage() {
    if (this.reconView === 'operation') {
      this.reconOpPage = this.reconOpTotalPages;
    } else if (this.reconView === 'releve') {
      this.reconRevPage = this.reconRevTotalPages;
    } else if (this.reconView === 'corr_operation') {
      this.reconCorrOpPage = this.reconCorrOpTotalPages;
    } else if (this.reconView === 'corr_releve') {
      this.reconCorrRevPage = this.reconCorrRevTotalPages;
    }
    this.updatePagedReconciliationResults();
  }

  // Générateur de numéros de page pour l'affichage
  getReconPageNumbers(): number[] {
    let currentPage = 1;
    let totalPages = 1;

    if (this.reconView === 'operation') {
      currentPage = this.reconOpPage;
      totalPages = this.reconOpTotalPages;
    } else if (this.reconView === 'releve') {
      currentPage = this.reconRevPage;
      totalPages = this.reconRevTotalPages;
    } else if (this.reconView === 'corr_operation') {
      currentPage = this.reconCorrOpPage;
      totalPages = this.reconCorrOpTotalPages;
    } else if (this.reconView === 'corr_releve') {
      currentPage = this.reconCorrRevPage;
      totalPages = this.reconCorrRevTotalPages;
    }

    const pages: number[] = [];
    const maxVisiblePages = 5;
    
    // Toujours afficher au moins la page 1
    if (totalPages === 0) {
      totalPages = 1;
    }
    
    if (totalPages <= maxVisiblePages) {
      // Afficher toutes les pages
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      // Logique de pagination avec ellipses
      const start = Math.max(1, currentPage - 2);
      const end = Math.min(totalPages, start + maxVisiblePages - 1);
      
      for (let i = start; i <= end; i++) {
        pages.push(i);
      }
    }
    
    return pages;
  }

  // Informations de pagination détaillées
  getReconPaginationInfo(): string {
    let currentPage = 1;
    let totalPages = 1;
    let totalItems = 0;
    let pageSize = this.reconPageSize;

    if (this.reconView === 'operation') {
      currentPage = this.reconOpPage;
      totalPages = this.reconOpTotalPages;
      totalItems = this.filteredLeftOps.length;
    } else if (this.reconView === 'releve') {
      currentPage = this.reconRevPage;
      totalPages = this.reconRevTotalPages;
      totalItems = this.filteredRightReleves.length;
    } else if (this.reconView === 'corr_operation') {
      currentPage = this.reconCorrOpPage;
      totalPages = this.reconCorrOpTotalPages;
      totalItems = this.filteredMatchedOps.length;
    } else if (this.reconView === 'corr_releve') {
      currentPage = this.reconCorrRevPage;
      totalPages = this.reconCorrRevTotalPages;
      totalItems = this.filteredMatchedReleves.length;
    }

    if (totalItems === 0) {
      return I18nService.t('TBL.msg.aucunResultatPretPourLaReconciliation');
    }

    const startItem = (currentPage - 1) * pageSize + 1;
    const endItem = Math.min(currentPage * pageSize, totalItems);
    
    return I18nService.t('TBL.msg.affichageDeASurResultat', { p0: startItem, p1: endItem, p2: totalItems, p3: totalItems > 1 ? 's' : '' });
  }

  // =========================
  // « Voir tout » : toutes les opérations et tous les relevés avec leur statut
  // (Suspens / Correspondance), sans obligation de pays ni de date.
  // =========================
  /** Mode « Voir tout » actif : pays facultatif, date ignorée. */
  reconVoirTout = false;
  voirToutStatut: '' | 'Suspens' | 'Correspondance' = '';
  voirToutSearch = '';
  voirToutOpPage = 1;
  voirToutRevPage = 1;
  voirToutOps: Array<{ op: OperationBancaireDisplay; statut: 'Suspens' | 'Correspondance' }> = [];
  voirToutReleves: Array<{ row: ReleveBancaireRow; statut: 'Suspens' | 'Correspondance' }> = [];
  pagedVoirToutOps: Array<{ op: OperationBancaireDisplay; statut: 'Suspens' | 'Correspondance' }> = [];
  pagedVoirToutReleves: Array<{ row: ReleveBancaireRow; statut: 'Suspens' | 'Correspondance' }> = [];
  voirToutOpTotalPages = 1;
  voirToutRevTotalPages = 1;
  voirToutOpCount = { suspens: 0, correspondances: 0 };
  voirToutRevCount = { suspens: 0, correspondances: 0 };

  /** Date saisie avant « Voir tout », rétablie par « Voir moins ». */
  private reconDateAvantVoirTout = '';

  /** Bascule « Voir tout » / « Voir moins ». */
  toggleVoirTout() {
    if (this.reconVoirTout) {
      this.voirMoins();
    } else {
      this.voirTout();
    }
  }

  /** Masque à nouveau les données : retour à l'état précédent (pays/date choisis, ou rien si aucun pays). */
  voirMoins() {
    this.reconVoirTout = false;
    this.reconDate = this.reconDateAvantVoirTout;
    this.reconDateAvantVoirTout = '';
    this.voirToutStatut = '';
    this.voirToutSearch = '';
    // Pays vide = « Tous les pays » : on réconcilie aussi l'ensemble des pays.
    if (this.reconPays || this.operations?.length) {
      this.reconcile(true);
      return;
    }
    // Aucune donnée : on vide les résultats affichés
    this.leftOnlyOperations = [];
    this.rightOnlyReleves = [];
    this.matchedOperations = [];
    this.matchedReleves = [];
    this.matchedPairs = [];
    this.reconDiffRows = [];
    this.reconBaseLists = null;
    this.reconResultPairs = [];
    this.reconView = 'operation';
    this.updatePagedReconciliationResults();
  }

  /** Lance la réconciliation sur toutes les données chargées (pays facultatif, sans date) et affiche tout. */
  voirTout() {
    this.reconDateAvantVoirTout = this.reconDate || '';
    this.reconVoirTout = true;
    this.reconDate = '';
    this.voirToutStatut = '';
    this.voirToutSearch = '';
    this.voirToutOpPage = 1;
    this.voirToutRevPage = 1;
    this.reconcile();
    if (this.reconVoirTout && !this.reconciling) {
      this.reconView = 'all';
      this.updatePagedReconciliationResults();
    }
  }

  onVoirToutFilterChange() {
    this.voirToutOpPage = 1;
    this.voirToutRevPage = 1;
    this.computeVoirTout();
  }

  voirToutGoToOpPage(page: number) {
    this.voirToutOpPage = Math.min(Math.max(1, page), this.voirToutOpTotalPages);
    this.computeVoirTout();
  }

  voirToutGoToRevPage(page: number) {
    this.voirToutRevPage = Math.min(Math.max(1, page), this.voirToutRevTotalPages);
    this.computeVoirTout();
  }

  /** Construit les deux listes (opérations, relevés) avec leur statut, puis pagine. */
  private computeVoirTout() {
    const q = this.normalizeReconText(this.voirToutSearch);
    const opSource: Array<{ op: OperationBancaireDisplay; statut: 'Suspens' | 'Correspondance' }> = [
      ...(this.leftOnlyOperations || []).map(op => ({ op, statut: 'Suspens' as const })),
      ...(this.matchedOperations || []).map(op => ({ op, statut: 'Correspondance' as const }))
    ];
    const revSource: Array<{ row: ReleveBancaireRow; statut: 'Suspens' | 'Correspondance' }> = [
      ...(this.rightOnlyReleves || []).map(row => ({ row, statut: 'Suspens' as const })),
      ...(this.matchedReleves || []).map(row => ({ row, statut: 'Correspondance' as const }))
    ];
    this.voirToutOpCount = {
      suspens: opSource.filter(x => x.statut === 'Suspens').length,
      correspondances: opSource.filter(x => x.statut === 'Correspondance').length
    };
    this.voirToutRevCount = {
      suspens: revSource.filter(x => x.statut === 'Suspens').length,
      correspondances: revSource.filter(x => x.statut === 'Correspondance').length
    };
    const byStatut = (statut: string) => !this.voirToutStatut || statut === this.voirToutStatut;
    const opDate = (op: OperationBancaireDisplay) => this.normalizeDateToYmd(op.dateOperation as any) || '';
    const revDate = (r: ReleveBancaireRow) => this.normalizeDateToYmd((r.dateValeur || r.dateComptable) as any) || '';
    this.voirToutOps = opSource
      .filter(x => byStatut(x.statut))
      .filter(x => !q || this.normalizeReconText([(x.op as any).key, x.op.reference, x.op.agence, x.op.typeOperation, this.getOperationBanque(x.op), x.op.pays, x.op.compteADebiter].join(' ')).includes(q))
      .sort((a, b) => opDate(b.op).localeCompare(opDate(a.op)));
    this.voirToutReleves = revSource
      .filter(x => byStatut(x.statut))
      .filter(x => !q || this.normalizeReconText([(x.row as any).key, x.row.libelle, x.row.banque, x.row.numeroCompte, x.row.nomCompte].join(' ')).includes(q))
      .sort((a, b) => revDate(b.row).localeCompare(revDate(a.row)));
    this.voirToutOpTotalPages = Math.max(1, Math.ceil(this.voirToutOps.length / this.reconPageSize));
    this.voirToutRevTotalPages = Math.max(1, Math.ceil(this.voirToutReleves.length / this.reconPageSize));
    this.voirToutOpPage = Math.min(this.voirToutOpPage, this.voirToutOpTotalPages);
    this.voirToutRevPage = Math.min(this.voirToutRevPage, this.voirToutRevTotalPages);
    const os = (this.voirToutOpPage - 1) * this.reconPageSize;
    const rs = (this.voirToutRevPage - 1) * this.reconPageSize;
    this.pagedVoirToutOps = this.voirToutOps.slice(os, os + this.reconPageSize);
    this.pagedVoirToutReleves = this.voirToutReleves.slice(rs, rs + this.reconPageSize);
  }

  // =========================
  // Export Excel de la vue de réconciliation affichée (suspens, correspondances ou « Voir tout »)
  // =========================
  exportingReconView = false;

  /** Nombre de lignes exportées pour la vue courante (toutes pages, filtres appliqués). */
  get reconExportCount(): number {
    switch (this.reconView) {
      case 'all': return this.voirToutOps.length + this.voirToutReleves.length;
      case 'operation': return this.filteredLeftOps.length;
      case 'releve': return this.filteredRightReleves.length;
      case 'corr_operation': return this.filteredMatchedOps.length;
      case 'corr_releve': return this.filteredMatchedReleves.length;
      default: return 0;
    }
  }

  private static readonly RECON_VIEW_OP_HEADERS = [
    'Clé', 'Pays', 'Date opération', 'Agence', 'Type opération', 'Compte', 'Montant', 'Référence',
    'ID ticket', 'Banque', 'Banque corrigée', 'Statut', 'Statut rapprochement'
  ];
  private static readonly RECON_VIEW_REV_HEADERS = [
    'Clé', 'N° compte', 'Nom du compte', 'Banque', 'Date comptable', 'Date valeur', 'Référence',
    'Débit', 'Crédit', 'Montant', 'N° chèque', 'Devise', 'Statut rapprochement'
  ];

  private reconViewFmtDate(d: unknown): string {
    const ymd = this.normalizeDateToYmd(d as any);
    return ymd ? ymd.split('-').reverse().join('/') : '';
  }

  private reconViewOpRow(op: OperationBancaireDisplay, statut: string): Array<string | number> {
    return [
      (op as any).key || '',
      op.pays || '',
      this.reconViewFmtDate(op.dateOperation),
      op.agence || '',
      op.typeOperation || '',
      op.compteADebiter || '',
      Number(op.montant || 0),
      op.reference || '',
      op.idGlpi || '',
      this.getOperationBanque(op) || '',
      (op as any).banqueCorrigee || '',
      op.statut || '',
      statut
    ];
  }

  private reconViewRevRow(r: ReleveBancaireRow, statut: string): Array<string | number> {
    const num = (v: unknown) => (v === null || v === undefined || v === '') ? '' : Number(v);
    return [
      (r as any).key || '',
      r.numeroCompte || '',
      r.nomCompte || '',
      r.banque || '',
      this.reconViewFmtDate(r.dateComptable),
      this.reconViewFmtDate(r.dateValeur),
      r.libelle || '',
      num(r.debit),
      num(r.credit),
      num(r.montant),
      (r as any).numeroCheque || '',
      r.devise || '',
      statut
    ];
  }

  /** Exporte en Excel toutes les lignes de la vue affichée (pas seulement la page courante). */
  async exportReconView() {
    if (this.exportingReconView) return;
    if (!this.reconExportCount) {
      this.popupService.showWarning(I18nService.t('TBL.msg.aucuneLigneAExporter'));
      return;
    }
    this.exportingReconView = true;
    try {
      const ExcelJS: any = await import('exceljs');
      const wb = new (ExcelJS.Workbook || ExcelJS.default.Workbook)();
      const contexte = I18nService.t('TBL.msg.paysDate', { p0: this.reconPays || I18nService.t('TBL.msg.tous'), p1: this.reconDate || I18nService.t('TBL.msg.toutes') });
      const border = { bottom: { style: 'thin', color: { argb: 'FFE3E6EB' } } };

      const addSheet = (name: string, titre: string, headers: string[], rows: Array<Array<string | number>>,
                        numCols: number[], widths: number[], fillColor: string) => {
        const ws = wb.addWorksheet(name);
        ws.mergeCells(1, 1, 1, headers.length);
        ws.getCell(1, 1).value = titre;
        ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF1F2A44' } };
        ws.mergeCells(2, 1, 2, headers.length);
        ws.getCell(2, 1).value = `${contexte} — ${rows.length} ligne(s)`;
        ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF5B6475' } };
        const headerRow = ws.getRow(4);
        headers.forEach((h, i) => {
          const cell = headerRow.getCell(i + 1);
          cell.value = h;
          cell.font = { bold: true, size: 10, color: { argb: 'FF3A4356' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillColor } };
          cell.border = border;
        });
        const statutCol = headers.length - 1;
        rows.forEach((values, idx) => {
          const row = ws.getRow(5 + idx);
          values.forEach((v, i) => {
            const cell = row.getCell(i + 1);
            cell.value = v;
            cell.border = border;
            if (numCols.includes(i)) cell.numFmt = '# ##0;-# ##0';
            if (i === statutCol) {
              cell.font = { bold: true, color: { argb: v === 'Suspens' ? 'FFB42318' : 'FF2E7D4F' } };
            }
          });
        });
        widths.forEach((w, i) => ws.getColumn(i + 1).width = w);
        ws.views = [{ state: 'frozen', ySplit: 4 }];
        ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: headers.length } };
      };

      const addOps = (name: string, titre: string, items: Array<{ op: OperationBancaireDisplay; statut: string }>) =>
        addSheet(name, titre, BanqueComponent.RECON_VIEW_OP_HEADERS,
          items.map(x => this.reconViewOpRow(x.op, x.statut)), [6],
          [34, 14, 14, 18, 28, 20, 14, 26, 12, 16, 16, 14, 20], 'FFE8F0FB');
      const addRevs = (name: string, titre: string, items: Array<{ row: ReleveBancaireRow; statut: string }>) =>
        addSheet(name, titre, BanqueComponent.RECON_VIEW_REV_HEADERS,
          items.map(x => this.reconViewRevRow(x.row, x.statut)), [7, 8, 9],
          [34, 20, 28, 16, 14, 14, 44, 14, 14, 14, 14, 9, 20], 'FFE7F5EC');

      let vue = '';
      switch (this.reconView) {
        case 'all':
          vue = 'tout';
          addOps('Opérations', 'Réconciliation bancaire — toutes les opérations', this.voirToutOps);
          addRevs('Relevés', 'Réconciliation bancaire — tous les relevés', this.voirToutReleves);
          break;
        case 'operation':
          vue = 'suspens_bo';
          addOps('Suspens BO', 'Réconciliation bancaire — suspens BO',
            this.filteredLeftOps.map(op => ({ op, statut: 'Suspens' })));
          break;
        case 'releve':
          vue = 'suspens_banque';
          addRevs('Suspens banque', 'Réconciliation bancaire — suspens banque',
            this.filteredRightReleves.map(row => ({ row, statut: 'Suspens' })));
          break;
        case 'corr_operation':
          vue = 'correspondances_bo';
          addOps('Correspondances BO', 'Réconciliation bancaire — correspondances BO',
            this.filteredMatchedOps.map(op => ({ op, statut: 'Correspondance' })));
          break;
        default:
          vue = 'correspondances_banque';
          addRevs('Correspondances banque', 'Réconciliation bancaire — correspondances banque',
            this.filteredMatchedReleves.map(row => ({ row, statut: 'Correspondance' })));
      }

      const pays = (this.reconPays || 'tous_pays').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_');
      const buffer = await wb.xlsx.writeBuffer();
      this.downloadBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `reconciliation_banque_${vue}_${pays}_${this.reconDate || 'toutes_dates'}.xlsx`);
    } catch (e) {
      console.error('[RECON] export Excel de la vue', e);
      this.popupService.showWarning(I18nService.t('TBL.msg.echecDeLExportExcel'));
    } finally {
      this.exportingReconView = false;
    }
  }

  reconGoToPage(page: number) {
    if (this.reconView === 'operation') {
      if (page >= 1 && page <= this.reconOpTotalPages) {
        this.reconOpPage = page;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'releve') {
      if (page >= 1 && page <= this.reconRevTotalPages) {
        this.reconRevPage = page;
        this.updatePagedReconciliationResults();
      }
    } else if (this.reconView === 'corr_operation') {
      if (page >= 1 && page <= this.reconCorrOpTotalPages) {
        this.reconCorrOpPage = page;
        this.updatePagedReconciliationResults();
      }
    } else {
      if (page >= 1 && page <= this.reconCorrRevTotalPages) {
        this.reconCorrRevPage = page;
        this.updatePagedReconciliationResults();
      }
    }
  }

  getReconVisiblePages(): number[] {
    const maxVisible = 5;
    const pages: number[] = [];
    const total = this.reconView === 'operation' ? this.reconOpTotalPages : (this.reconView === 'releve' ? this.reconRevTotalPages : (this.reconView === 'corr_operation' ? this.reconCorrOpTotalPages : this.reconCorrRevTotalPages));
    const current = this.reconView === 'operation' ? this.reconOpPage : (this.reconView === 'releve' ? this.reconRevPage : (this.reconView === 'corr_operation' ? this.reconCorrOpPage : this.reconCorrRevPage));
    if (total <= maxVisible) {
      for (let i = 1; i <= total; i++) pages.push(i);
    } else {
      let start = Math.max(1, current - 2);
      let end = Math.min(total, start + maxVisible - 1);
      if (end - start < maxVisible - 1) start = Math.max(1, end - maxVisible + 1);
      for (let i = start; i <= end; i++) pages.push(i);
    }
    return pages;
  }

  setReconView(view: 'operation' | 'releve') {
    if (this.reconView !== view) {
      this.reconView = view;
      this.updatePagedReconciliationResults();
    }
  }

  closeDetailPopup() {
    this.showDetailPopup = false;
    this.selectedOperation = null;
  }

  /** Banques existantes (colonne bo des opérations) proposées pour « Banque corrigée ». */
  banquesList: string[] = [];

  private banquesRequestPays = '';

  /** Valeurs de filtre d'un pays : son nom et ses codes (les opérations peuvent stocker l'un ou l'autre). */
  private paysFilterValues(paysName: string): string[] {
    const name = (paysName || '').trim();
    if (!name) return [];
    const codes = Object.entries(this.paysCodeToName)
      .filter(([, n]) => this.normalizeCountryName(n) === this.normalizeCountryName(name))
      .map(([code]) => code);
    return Array.from(new Set([name, ...codes]));
  }

  /** Recharge les banques du pays choisi ; sans pays, la liste reste vide. */
  loadBanquesList(paysName: string): void {
    const values = this.paysFilterValues(paysName);
    const requested = values.join('|');
    this.banquesRequestPays = requested;
    if (!values.length) {
      this.banquesList = [];
      return;
    }
    this.operationBancaireService.getDistinctBanques(values).subscribe({
      next: (banques) => {
        // Ignore une réponse arrivée après un changement de pays.
        if (this.banquesRequestPays !== requested) return;
        this.banquesList = Array.isArray(banques) ? banques : [];
      },
      error: () => {
        if (this.banquesRequestPays === requested) this.banquesList = [];
      }
    });
  }

  /** Options du select Type : types des opérations chargées, plus le type courant s'il n'y figure pas. */
  get editTypeOptions(): string[] {
    const current = this.editForm?.typeOperation;
    const list = [...this.typesOperation];
    if (current && !list.includes(current)) list.unshift(current);
    return list;
  }

  /** Nom de pays tel qu'affiché dans le tableau (code résolu en nom), aligné sur la liste du formulaire. */
  private paysForForm(op: OperationBancaireDisplay): string {
    const display = this.getPaysDisplay(op);
    if (!display || display === '-') return '';
    const norm = this.normalizeCountryName(display);
    return this.paysList.find(p => this.normalizeCountryName(p) === norm) || display;
  }

  onEditPaysChange(pays: string): void {
    this.editForm.pays = pays;
    this.loadBanquesList(pays);
  }

  editOperation(operation: OperationBancaireDisplay) {
    this.selectedOperation = operation;
    const pays = this.paysForForm(operation);
    this.loadBanquesList(pays);
    // Pré-remplir le formulaire
    this.editForm = {
      pays,
      codePays: operation.codePays || '',
      dateOperation: this.formatDateForInput(operation.dateOperation),
      agence: operation.agence || '',
      compteADebiter: operation.compteADebiter || '',
      typeOperation: operation.typeOperation || '',
      montant: operation.montant || 0,
      reference: operation.reference || '',
      idGlpi: operation.idGlpi || '',
      bo: operation.bo || '',
      banqueCorrigee: operation.banqueCorrigee || '',
      environnement: operation.environnement || '',
      statut: operation.statut || 'En attente',
      traitement: operation.traitement || '',
      demandeur: operation.demandeur || '',
      valideur: operation.valideur || '',
      commentaire: operation.commentaire || ''
    };
    this.showEditPopup = true;
  }

  closeEditPopup() {
    this.showEditPopup = false;
    this.selectedOperation = null;
  }

  saveOperation() {
    if (!this.selectedOperation || !this.selectedOperation.id) return;

    const updateData = {
      pays: this.editForm.pays,
      codePays: this.editForm.codePays,
      dateOperation: this.editForm.dateOperation,
      agence: this.editForm.agence,
      compteADebiter: this.editForm.compteADebiter,
      typeOperation: this.editForm.typeOperation,
      montant: this.editForm.montant,
      reference: this.editForm.reference,
      idGlpi: this.editForm.idGlpi,
      bo: this.editForm.bo,
      banqueCorrigee: this.editForm.banqueCorrigee,
      environnement: this.editForm.environnement || '',
      statut: this.editForm.statut,
      traitement: this.editForm.traitement,
      demandeur: this.editForm.demandeur,
      valideur: this.editForm.valideur,
      commentaire: this.editForm.commentaire
    };

    const ticketAvant = (this.selectedOperation.idGlpi || '').trim();
    this.operationBancaireService.updateOperationBancaire(this.selectedOperation.id, updateData).subscribe({
      next: (updatedOperation) => {
        console.log('Opération bancaire modifiée avec succès');
        const ticketApres = (this.editForm.idGlpi || '').trim();
        const nouveauTicket = ticketApres && ticketApres !== ticketAvant && !this.isCreateTicketCase(ticketApres)
          && !ticketApres.toLowerCase().includes('modifier');
        const opPourMail = { ...this.selectedOperation, ...updateData, ...(updatedOperation || {}) } as OperationBancaireDisplay;
        
        // Vérifier si le statut passe à "Validée" pour ajouter l'info d'impact
        const previousStatut = this.selectedOperation.statut || '';
        const newStatut = this.editForm.statut || '';
        let message = I18nService.t('TBL.msg.operationBancaireModifieeAvecSucces');
        
        if (!previousStatut.toLowerCase().includes('validée') && newStatut.toLowerCase().includes('validée')) {
          const type = (this.editForm.typeOperation || '').toLowerCase();
          const montant = this.editForm.montant || 0;
          const compte = this.editForm.compteADebiter || '';
          
          // Vérifier si l'impact a déjà été appliqué (depuis l'opération mise à jour)
          if (updatedOperation.impactApplique) {
            message += `\n\n⚠️ Impact déjà appliqué sur le solde du compte ${compte} (évite le double impact)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_APPROVISIONNEMENT', ['APPRO']))) {
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n+${montant} FCFA (Approvisionnement)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_COMPENSATION', ['COMPENS', 'COMPENSE']))) {
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n-${montant} FCFA (Compensation)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_NIVELLEMENT', ['NIVEL', 'NIVELLEMENT']))) {
            const signe = montant >= 0 ? '+' : '';
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n${signe}${montant} FCFA (Nivellement)`;
          }
        }
        
        // Commentaire éventuellement modifié : reclasser les correspondances une fois rechargé
        this.loadOperations(() => this.refreshCommentCorrespondances());
        this.loadDashboardStats(false); // compteur de tickets recalculé par loadOperations
        this.closeEditPopup();
        const succes = this.popupService.showSuccess(message);
        if (nouveauTicket) {
          void succes.then(() => this.proposerEmailTicket(opPourMail, ticketApres));
        }
      },
      error: (error) => {
        console.error('Erreur lors de la modification:', error);
        this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaModificationDe'));
      }
    });
  }

  validateOperation(operation: any) {
    if (!operation || !operation.id) return;

    // Confirmation avant validation
    this.popupService.showConfirmDialog(
      I18nService.t('TBL.msg.etesVousSurDeVouloirValider', { p0: operation.typeOperation, p1: operation.agence, p2: operation.montant }),
      'Confirmation de validation'
    ).then(confirmed => {
      if (!confirmed) return;

      // Préparer les données de mise à jour avec le statut "Validée"
      const updateData = {
        pays: operation.pays,
        codePays: operation.codePays,
        mois: operation.mois,
        dateOperation: operation.dateOperation,
        agence: operation.agence,
        typeOperation: operation.typeOperation,
        nomBeneficiaire: operation.nomBeneficiaire,
        compteADebiter: operation.compteADebiter,
        montant: operation.montant,
        modePaiement: operation.modePaiement,
        reference: operation.reference,
        idGlpi: operation.idGlpi,
        bo: operation.bo,
        banqueCorrigee: operation.banqueCorrigee,
        statut: 'Validée' // Changer le statut à "Validée"
      };

      // Mettre à jour l'opération avec le nouveau statut
      this.operationBancaireService.updateOperationBancaire(operation.id, updateData).subscribe({
        next: (updatedOperation) => {
          console.log('Opération bancaire validée avec succès');
          
          // Ajouter l'info d'impact dans le message
          const type = (operation.typeOperation || '').toLowerCase();
          const montant = operation.montant || 0;
          const compte = operation.compteADebiter || '';
          let message = I18nService.t('TBL.msg.operationBancaireValideeAvecSucces');
          
          // Vérifier si l'impact a déjà été appliqué (depuis l'opération mise à jour)
          if (updatedOperation.impactApplique) {
            message += `\n\n⚠️ Impact déjà appliqué sur le solde du compte ${compte} (évite le double impact)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_APPROVISIONNEMENT', ['APPRO']))) {
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n+${montant} FCFA (Approvisionnement)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_COMPENSATION', ['COMPENS', 'COMPENSE']))) {
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n-${montant} FCFA (Compensation)`;
          } else if (this.banqueTypeMatches(type, this.calculService.getList('BANQUE.TYPES_NIVELLEMENT', ['NIVEL', 'NIVELLEMENT']))) {
            const signe = montant >= 0 ? '+' : '';
            message += `\n\n💰 Impact sur le solde du compte ${compte}:\n${signe}${montant} FCFA (Nivellement)`;
          }
          
          this.loadOperations();
          this.loadDashboardStats(false); // compteur de tickets recalculé par loadOperations
          this.popupService.showSuccess(message);
        },
        error: (error) => {
          console.error('Erreur lors de la validation:', error);
          this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaValidationDe'));
        }
      });
    });
  }

  deleteOperation(operation: OperationBancaireDisplay) {
    const id = operation.id;
    const confirmMessage = I18nService.t('TBL.msg.etesVousSurDeVouloirSupprimer2', { p0: operation.typeOperation, p1: operation.agence, p2: operation.montant });

    this.popupService.showConfirmDialog(confirmMessage, I18nService.t('APM.confirmDeleteTitle')).then(confirmed => {
      if (confirmed) {
      // Chaque ligne est supprimée dans sa propre table : les identifiants des deux tables peuvent se confondre.
      const request$ = operation.source === 'generale'
        ? this.operationService.deleteOperation(id)
        : this.operationBancaireService.deleteOperationBancaire(id);
      request$.subscribe({
        next: (success) => {
          if (success) {
            console.log('Opération bancaire supprimée avec succès');
            this.loadOperations();
            this.loadDashboardStats(false); // compteur de tickets recalculé par loadOperations
            this.popupService.showSuccess(I18nService.t('TBL.msg.operationBancaireSupprimeeAvecSucces'));
          }
        },
        error: (error) => {
          console.error('Erreur lors de la suppression de l\'opération bancaire:', error);
          this.popupService.showError(I18nService.t('TBL.msg.erreurLorsDeLaSuppressionDe'));
        }
      });
      }
    });
  }

  // Helper pour formater la date pour l'input
  private formatDateForInput(date: Date): string {
    if (!date) return '';
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // Ouvrir GLPI pour créer un nouveau ticket
  openGlpiCreate() {
    const glpiCreateUrl = GLPI_TICKET_FORM_URL;
    window.open(glpiCreateUrl, '_blank', 'noopener,noreferrer');
  }

  // Obtenir l'URL du ticket GLPI avec l'ID
  getGlpiTicketUrl(idGlpi: string): string {
    return `${GLPI_TICKET_FORM_URL}?id=${idGlpi}`;
  }

  getBometierTicketUrl(idGlpi: string): string {
    return `https://bometier.gutouch.net/details-ticket/${idGlpi}`;
  }

  // Ouvrir BOMETIER pour créer un nouveau ticket
  openBometierCreate() {
    const bometierCreateUrl = 'https://bometier.gutouch.net/';
    window.open(bometierCreateUrl, '_blank', 'noopener,noreferrer');
  }

  /** Retourne true si l'idGlpi indique qu'il faut créer un ticket (vide, "créer", "creer", etc.) */
  isCreateTicketCase(idGlpi: string | undefined | null): boolean {
    const s = (idGlpi || '').trim();
    if (!s) return true;
    const lower = s.toLowerCase();
    return lower.includes('créer') || lower.includes('creer');
  }

  // Afficher un popup pour choisir entre GLPI et BOMETIER (ouvrir un ticket existant)
  showTicketOptionsPopup(ticketId: string): void {
    const message = I18nService.t('TBL.msg.choisissezLaPlateformePourOuvrirLe', { p0: ticketId });
    const title = I18nService.t('ETA.ticket.title');
    this.showTicketChoiceOverlay(title, message, () => this.openGlpiTicket(ticketId), () => this.openBometierTicket(ticketId));
  }

  // Afficher un popup pour choisir où créer un nouveau ticket (GLPI ou BOMETIER)
  showTicketCreateOptionsPopup(): void {
    const message = I18nService.t('RPT.ticket.createMessage');
    const title = I18nService.t('RPT.ticket.createTitle');
    this.showTicketChoiceOverlay(title, message, () => this.openGlpiCreate(), () => this.openBometierCreate());
  }

  private showTicketChoiceOverlay(title: string, message: string, onGlpi: () => void, onBometier: () => void): void {
    const overlay = document.createElement('div');
    overlay.className = 'modern-popup-overlay';
    overlay.innerHTML = `
      <div class="modern-popup popup-type-info">
        <div class="popup-header">
          <div class="popup-title-wrapper">
            <span class="popup-icon">🎫</span>
            <h3 class="popup-title">${title}</h3>
          </div>
          <button class="popup-close" aria-label="Fermer">×</button>
        </div>
        <div class="popup-content">
          <p class="popup-message">${message}</p>
        </div>
        <div class="popup-actions popup-actions-two-buttons">
          <button class="popup-btn popup-btn-glpi">🔵 GLPI</button>
          <button class="popup-btn popup-btn-bometier">🟢 BOMETIER</button>
        </div>
      </div>
    `;

    const style = document.createElement('style');
    style.textContent = `
      .modern-popup-overlay { position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        background: rgba(0, 0, 0, 0.6); backdrop-filter: blur(4px); display: flex;
        justify-content: center; align-items: center; z-index: var(--z-modal);
        animation: fadeIn 0.25s cubic-bezier(0.4, 0, 0.2, 1); }
      .modern-popup { background: white; border-radius: 16px;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3), 0 0 0 1px rgba(0, 0, 0, 0.05);
        max-width: 450px; width: 90%; overflow: hidden; border-top: 4px solid #007bff; }
      .popup-header { display: flex; justify-content: space-between; align-items: center;
        padding: 24px 24px 16px 24px; background: linear-gradient(135deg, #f8f9fa 0%, #ffffff 100%); }
      .popup-title-wrapper { display: flex; align-items: center; gap: 12px; }
      .popup-icon { font-size: 24px; }
      .popup-title { margin: 0; font-size: 20px; font-weight: 700; color: #212529; }
      .popup-close { background: rgba(0, 0, 0, 0.05); border: none; font-size: 22px; cursor: pointer;
        color: #6c757d; padding: 0; width: 32px; height: 32px; border-radius: 50%;
        display: flex; align-items: center; justify-content: center; }
      .popup-close:hover { background: rgba(0, 0, 0, 0.1); color: #212529; }
      .popup-content { padding: 20px 24px; }
      .popup-message { margin: 0; color: #495057; line-height: 1.6; font-size: 15px; }
      .popup-actions-two-buttons { display: flex; justify-content: center; gap: 12px;
        padding: 16px 24px 24px 24px; background: #f8f9fa; border-top: 1px solid #e9ecef; }
      .popup-btn { padding: 12px 24px; border: none; border-radius: 8px; cursor: pointer;
        font-weight: 600; font-size: 14px; min-width: 140px; box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1); }
      .popup-btn:hover { transform: translateY(-1px); box-shadow: 0 4px 8px rgba(0, 0, 0, 0.15); }
      .popup-btn-glpi { background: linear-gradient(135deg, #007bff 0%, #0056b3 100%); color: white; }
      .popup-btn-glpi:hover { background: linear-gradient(135deg, #0056b3 0%, #004085 100%); }
      .popup-btn-bometier { background: linear-gradient(135deg, #28a745 0%, #1e7e34 100%); color: white; }
      .popup-btn-bometier:hover { background: linear-gradient(135deg, #1e7e34 0%, #155724 100%); }
      @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
    `;
    document.head.appendChild(style);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    const cleanup = () => {
      document.body.style.overflow = 'auto';
      if (style.parentNode) style.parentNode.removeChild(style);
      overlay.remove();
      document.removeEventListener('keydown', handleEscape);
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cleanup();
    };

    overlay.querySelector('.popup-close')?.addEventListener('click', cleanup);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(); });
    document.addEventListener('keydown', handleEscape);

    overlay.querySelector('.popup-btn-glpi')?.addEventListener('click', () => { cleanup(); onGlpi(); });
    overlay.querySelector('.popup-btn-bometier')?.addEventListener('click', () => { cleanup(); onBometier(); });
  }

  openGlpiTicket(ticketId: string): void {
    window.open(this.getGlpiTicketUrl(ticketId), '_blank', 'noopener,noreferrer');
  }

  openBometierTicket(ticketId: string): void {
    window.open(this.getBometierTicketUrl(ticketId), '_blank', 'noopener,noreferrer');
  }
} 
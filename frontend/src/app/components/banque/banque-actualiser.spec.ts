// ExcelJS (via uuid ESM) n'est pas transformable par Jest et n'est pas utilisé ici
jest.mock('exceljs', () => ({}));
// Service à web worker (import.meta) non compilable sous Jest
jest.mock('../../services/column-rules-processor.service', () => ({ ColumnRulesProcessorService: class {} }));

import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { BanqueComponent } from './banque.component';
import { SuiviCompenseOpService } from '../../services/suivi-compense-op.service';
import { BanqueDossierLieService } from '../../services/banque-dossier-lie.service';

/**
 * /banque : le bouton « Actualiser » recharge les données de la section affichée
 * (Opérations, Relevé bancaire, Suivi compense OP, Réconciliation banque) sans effacer les filtres.
 */
describe('BanqueComponent - bouton Actualiser', () => {
  const stub: any = {};
  let comp: any;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: SuiviCompenseOpService, useValue: {} }, { provide: BanqueDossierLieService, useValue: { dossierOf: () => null } }] });
    comp = TestBed.inject(EnvironmentInjector)
      .runInContext(() => new BanqueComponent(stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub));
  });

  const op = (id: number, pays: string) => ({ id, dateOperation: new Date(2026, 11, 1), montant: id, pays, statut: 'En attente' });

  /** Branche les services HTTP de loadOperations sur des données en mémoire. */
  const servirOperations = (ops: any[]) => {
    comp.operationBancaireService = { getAllOperationsBancaires: () => of(ops) };
    comp.operationService = { getAllOperations: () => of([]) };
  };

  it('Opérations : réapplique les filtres aux données rechargées et garde la page', () => {
    comp.activeSection = 'operations';
    comp.pageSize = 2;
    comp.operations = [1, 2, 3, 4, 5, 6].map(i => op(i, i % 2 ? 'Sénégal' : 'Mali'));
    comp.filters.pays = 'Sénégal';
    comp.applyFilters();
    comp.currentPage = 2;

    servirOperations([7, 6, 5, 4, 3, 2, 1].map(i => op(i, i % 2 ? 'Sénégal' : 'Mali')));
    comp.actualiserSection();

    expect(comp.filters.pays).toBe('Sénégal');
    expect(comp.filteredOperations.map((o: any) => o.id)).toEqual([7, 5, 3, 1]);
    expect(comp.currentPage).toBe(2);
    expect(comp.pagedOperations.map((o: any) => o.id)).toEqual([3, 1]);
    expect(comp.actualisationEnCours).toBe(false);
  });

  it('Opérations : tout rechargement (import, modification…) garde les filtres, page ramenée à la dernière existante', () => {
    comp.pageSize = 2;
    comp.operations = [1, 2, 3, 4, 5, 6].map(i => op(i, 'Sénégal'));
    comp.filters.reference = '';
    comp.filters.statut = 'En attente';
    comp.applyFilters();
    comp.currentPage = 3;

    servirOperations([op(1, 'Sénégal'), { ...op(2, 'Sénégal'), statut: 'Validée' }, op(3, 'Sénégal')]);
    comp.loadOperations();

    expect(comp.filteredOperations.map((o: any) => o.id)).toEqual([3, 1]);
    expect(comp.currentPage).toBe(1);
  });

  it('Opérations : changer un filtre revient en page 1', () => {
    comp.pageSize = 2;
    comp.operations = [1, 2, 3, 4, 5, 6].map(i => op(i, 'Sénégal'));
    comp.applyFilters();
    comp.currentPage = 3;
    comp.filters.pays = 'Sénégal';
    comp.applyFilters();
    expect(comp.currentPage).toBe(1);
  });

  it('Relevé bancaire : restaure le lot choisi et conserve les filtres', () => {
    comp.activeSection = 'rapports';
    comp.releveSelectedBatchId = 'LOT-B';
    comp.releveFilterBanques = ['BQ1'];
    let lotAuChargement: string | undefined;
    jest.spyOn(comp, 'loadLatestReleveBatch').mockImplementation((onLoaded: any) => {
      lotAuChargement = comp.releveSelectedBatchId;
      comp.releveAllRows = [
        { id: 1, batchId: 'LOT-A', banque: 'BQ1', montant: 10 },
        { id: 2, batchId: 'LOT-B', banque: 'BQ1', montant: 20 },
        { id: 3, batchId: 'LOT-B', banque: 'BQ2', montant: 30 },
      ];
      comp.releveBatchOptions = [{ id: 'LOT-A', label: 'LOT-A', count: 1 }, { id: 'LOT-B', label: 'LOT-B', count: 2 }];
      comp.releveSelectedBatchId = 'ALL';
      onLoaded?.();
    });
    comp.actualiserSection();

    // Tous les lots sont rechargés pour garder la liste de choix complète
    expect(lotAuChargement).toBe('ALL');
    expect(comp.releveSelectedBatchId).toBe('LOT-B');
    expect(comp.releveFilterBanques).toEqual(['BQ1']);
    expect(comp.filteredReleveRowsForImport.map((r: any) => r.id)).toEqual([2]);
  });

  it('Suivi compense OP : recharge la liste', () => {
    comp.activeSection = 'suivi-compense';
    const load = jest.spyOn(comp, 'loadSuiviCompense').mockImplementation((onLoaded: any) => onLoaded?.());
    comp.actualiserSection();
    expect(load).toHaveBeenCalledTimes(1);
    expect(comp.actualisationEnCours).toBe(false);
  });

  it('Réconciliation : relance une seule réconciliation après les deux chargements et garde la vue', () => {
    comp.activeSection = 'securite';
    comp.reconView = 'releve';
    comp.reconPays = 'Sénégal';
    let rappels: Array<() => void> = [];
    jest.spyOn(comp, 'loadOperations').mockImplementation((cb: any) => { comp.operations = [op(1, 'Sénégal')]; rappels.push(cb); });
    jest.spyOn(comp, 'loadLatestReleveBatch').mockImplementation((cb: any) => {
      comp.releveAllRows = [{ id: 9, batchId: 'L', montant: 1 }];
      comp.releveBatchOptions = [{ id: 'L', label: 'L', count: 1 }];
      rappels.push(cb);
    });
    const reconcile = jest.spyOn(comp, 'reconcile').mockImplementation(() => { comp.reconView = 'corr_operation'; });

    comp.actualiserSection();
    expect(comp.actualisationEnCours).toBe(true);
    rappels[0]();
    expect(reconcile).not.toHaveBeenCalled();
    rappels[1]();

    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledWith(true);
    expect(comp.reconView).toBe('releve');
    expect(comp.reconPays).toBe('Sénégal');
    expect(comp.actualisationEnCours).toBe(false);
  });

  it('ignore un second clic pendant le rechargement', () => {
    comp.activeSection = 'suivi-compense';
    const load = jest.spyOn(comp, 'loadSuiviCompense').mockImplementation(() => {});
    comp.actualiserSection();
    comp.actualiserSection();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

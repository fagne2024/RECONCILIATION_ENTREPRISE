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

/** Transfert entre comptes : deux opérations de montants opposés liées par le même commentaire. */
describe('BanqueComponent - opérations de contrepartie', () => {
  const stub: any = {};
  let comp: any;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: SuiviCompenseOpService, useValue: {} }, { provide: BanqueDossierLieService, useValue: { dossierOf: () => null } }] });
    comp = TestBed.inject(EnvironmentInjector)
      .runInContext(() => new BanqueComponent(stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub));
    comp.filteredOperations = [];
    comp.pagedOperations = [];
    comp.releveAllRows = [];
    comp.releveRows = [];
  });

  const op = (id: number, montant: number, extra: any = {}) => ({
    id, source: 'bancaire', montant, pays: 'CM', dateOperation: '2026-12-14', bo: 'CODEGU', commentaire: '', ...extra
  });

  it('propose l’opération de montant opposé du même pays, celle du même jour présélectionnée', () => {
    const appro = op(1, 29_000_000, { typeOperation: 'APPROVISIONNEMENT_FOURNISSEUR' });
    const compense = op(2, -29_000_000, { typeOperation: 'COMPENSE_FOURNISSEUR' });
    comp.operations = [
      appro, compense,
      op(3, -29_000_000, { pays: 'SN' }),          // autre pays
      op(4, 29_000_000),                           // même signe
      op(5, -29_000_000, { dateOperation: '2026-12-10' }),
      op(6, -29_000_000, { source: 'generale' })   // opération générale
    ];
    expect(comp.openContrepartiePopup(appro, 'Transfert du V paiement vers cashing')).toBe(true);
    expect(comp.commentReportMode).toBe('contrepartie');
    expect(comp.filteredCommentReportOpCandidates.map((o: any) => o.id)).toEqual([2, 5]);
    expect(comp.commentReportSelectedId).toBe(2);
  });

  it('montant négatif : recherche le même montant en positif', () => {
    const compense = op(2, -29_000_000);
    comp.operations = [op(1, 29_000_000), compense];
    expect(comp.openContrepartiePopup(compense, 'Transfert du V')).toBe(true);
    expect(comp.filteredCommentReportOpCandidates.map((o: any) => o.id)).toEqual([1]);
  });

  it('sans contrepartie ou avec un tag SUSPENS_ : pas de pop-up de contrepartie', () => {
    const appro = op(1, 29_000_000);
    comp.operations = [appro, op(2, -28_000_000)];
    expect(comp.openContrepartiePopup(appro, 'Transfert du V')).toBe(false);
    comp.operations = [appro, op(2, -29_000_000)];
    expect(comp.openContrepartiePopup(appro, 'SUSPENS_BO')).toBe(false);
  });

  it('valider reporte le commentaire sur la contrepartie', () => {
    const appro = op(1, 29_000_000, { commentaire: 'Transfert du V' });
    const compense = op(2, -29_000_000);
    comp.operations = [appro, compense];
    const update = jest.fn().mockReturnValue(of({ commentaire: 'Transfert du V' }));
    const reconStatus = jest.fn().mockReturnValue(of({}));
    comp.operationBancaireService = { updateOperationBancaire: update, updateReconStatus: reconStatus };
    comp.popupService = { showSuccess: jest.fn(), showError: jest.fn(), showWarning: jest.fn() };
    comp.openContrepartiePopup(appro, 'Transfert du V');
    comp.confirmCommentReport();
    expect(update).toHaveBeenCalledWith(2, { commentaire: 'Transfert du V' });
    expect(compense.commentaire).toBe('Transfert du V');
    // Les deux opérations liées passent en « Niveau Group » : statut réconciliation OK
    expect(reconStatus.mock.calls).toEqual([[1, 'OK'], [2, 'OK']]);
    expect(comp.getOperationNiveauStatus(appro)).toBe('OK');
    expect(comp.getOperationNiveauStatus(compense)).toBe('OK');
    expect(comp.showCommentReportPopup).toBe(false);
  });

  it('Résultat : les deux opérations liées forment une seule ligne', () => {
    const appro = op(1, 29_000_000, { commentaire: 'Transfert du V' });
    const compense = op(2, -29_000_000, { commentaire: ' transfert  du v ' });
    const seule = op(3, 5_000, { commentaire: 'OK_REGUL_COMMENT' });
    comp.operations = [appro, compense, seule];
    const reconStatus = jest.fn().mockReturnValue(of({}));
    comp.operationBancaireService = { updateReconStatus: reconStatus };
    comp.reconBaseLists = {
      leftOnly: [compense, appro, seule], rightOnly: [], diffs: [{ left: compense }, { left: appro }, { left: seule }],
      matchedOps: [], matchedRevs: [], pairs: []
    };
    comp.applyCommentCorrespondances();
    expect(comp.leftOnlyOperations).toEqual([]);
    expect(comp.matchedOperations).toHaveLength(3);
    const lignes = comp.reconResultPairs;
    expect(lignes).toHaveLength(2);
    const liee = lignes.find((p: any) => p.opLiee);
    expect(liee.op).toBe(appro);
    expect(liee.opLiee).toBe(compense);
    expect(liee.ecart).toBe(0);
    expect(lignes.find((p: any) => !p.opLiee).op).toBe(seule);
    expect(reconStatus.mock.calls.map((c: any[]) => c[0]).sort()).toEqual([1, 2]);
  });

  it('au chargement : les opérations déjà liées par leur commentaire passent à OK', () => {
    const appro = op(1, 29_000_000, { commentaire: 'Transfert du V' });
    const compense = op(2, -29_000_000, { commentaire: 'Transfert du V' });
    const terminee = op(3, 7_000, { commentaire: 'X', traitement: 'Terminé' });
    comp.operations = [appro, compense, terminee, op(4, -7_000, { commentaire: 'X' })];
    comp.releveAllRows = [{ id: 99, credit: 1, debit: 0, dateValeur: '2026-01-01', banque: 'AUTRE' }];
    const reconStatus = jest.fn().mockReturnValue(of({}));
    comp.operationBancaireService = { updateReconStatus: reconStatus };
    comp.synchroniserNiveauxRapprochement();
    expect(reconStatus.mock.calls.map((c: any[]) => c[0]).sort()).toEqual([1, 2, 4]);
    expect(appro.traitement).toBe('Niveau Group');
    expect(terminee.traitement).toBe('Terminé');
  });
});

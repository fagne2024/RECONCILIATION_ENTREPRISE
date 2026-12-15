// ExcelJS (via uuid ESM) n'est pas transformable par Jest et n'est pas utilisé ici
jest.mock('exceljs', () => ({}));
// Service à web worker (import.meta) non compilable sous Jest, sans rapport avec le statut
jest.mock('../../services/column-rules-processor.service', () => ({ ColumnRulesProcessorService: class {} }));

import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BanqueComponent } from './banque.component';
import { SuiviCompenseOpService } from '../../services/suivi-compense-op.service';
import { BanqueDossierLieService } from '../../services/banque-dossier-lie.service';

/** Statut réconciliation du tableau des relevés : une ligne rapprochée d'une opération n'est plus KO. */
describe('BanqueComponent - statut réconciliation du relevé', () => {
  const stub: any = {};
  let comp: any;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: SuiviCompenseOpService, useValue: {} }, { provide: BanqueDossierLieService, useValue: { dossierOf: () => null } }] });
    comp = TestBed.inject(EnvironmentInjector)
      .runInContext(() => new BanqueComponent(stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub));
    jest.spyOn(comp, 'determineOperationSens').mockReturnValue('credit');
  });

  const op = (id: number, montant: number, extra: any = {}) => ({
    id, source: 'bancaire', montant, dateOperation: '2026-11-05', bo: 'CBAO SN', reference: '', ...extra
  });
  const rev = (id: number, credit: number, extra: any = {}) => ({
    id, credit, debit: 0, dateValeur: '2026-11-05', banque: 'CBAO SN', libelle: 'VIRT RECU', ...extra
  });

  it('ligne rapprochée d’une opération « Niveau reconciliation » : En cours (et non KO)', () => {
    comp.operations = [op(1, 1000, { traitement: 'Niveau reconciliation' })];
    comp.releveAllRows = [rev(10, 1000)];
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('En cours');
  });

  it('suit le niveau de l’opération : Niveau Group → OK, Terminé → Clôturé', () => {
    comp.operations = [op(1, 1000, { traitement: 'Niveau Group' }), op(2, 2000, { traitement: 'Terminé' })];
    comp.releveAllRows = [rev(10, 1000), rev(11, 2000)];
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('OK');
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[1])).toBe('Clôturé');
  });

  it('rapprochement par référence dans le libellé, même avec un montant différent', () => {
    comp.operations = [op(1, 1000, { reference: 'SNVDMG17938-20261105AP1', traitement: 'Niveau Group' })];
    comp.releveAllRows = [rev(10, 999, { libelle: 'VIRT RECU SNVDMG17938-20261105AP1' })];
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('OK');
  });

  it('une opération ne rapproche qu’une seule ligne : le doublon reste KO', () => {
    comp.operations = [op(1, 1000)];
    comp.releveAllRows = [rev(10, 1000), rev(11, 1000)];
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('En cours');
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[1])).toBe('KO');
  });

  it('ligne sans opération correspondante : KO', () => {
    comp.operations = [op(1, 1000)];
    comp.releveAllRows = [rev(10, 5000)];
    expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('KO');
  });

  describe('passage de l’opération en « Niveau Group » dès la correspondance', () => {
    let appels: Array<[number, string]>;
    beforeEach(() => {
      appels = [];
      const { of } = require('rxjs');
      comp.operationBancaireService = { updateReconStatus: (id: number, s: string) => { appels.push([id, s]); return of({}); } };
      comp.filteredOperations = [];
    });

    it('promeut l’opération bancaire rapprochée et met à jour le statut du relevé', () => {
      comp.operations = [op(1, 1000, { traitement: 'Niveau reconciliation' })];
      comp.releveAllRows = [rev(10, 1000)];
      comp.synchroniserNiveauxRapprochement();
      expect(appels).toEqual([[1, 'OK']]);
      expect(comp.operations[0].traitement).toBe('Niveau Group');
      expect(comp.getReleveNiveauStatus(comp.releveAllRows[0])).toBe('OK');
    });

    it('ne touche ni les opérations sans correspondance, ni « Terminé », ni les opérations générales', () => {
      comp.operations = [
        op(1, 1000, { traitement: 'Terminé' }),
        op(2, 2000, { source: 'generale' }),
        op(3, 3000, { traitement: 'Niveau reconciliation' }),
        op(4, 4000, { traitement: 'Niveau Group' })
      ];
      comp.releveAllRows = [rev(10, 1000), rev(11, 2000), rev(13, 4000)];
      comp.synchroniserNiveauxRapprochement();
      expect(appels).toEqual([]);
      expect(comp.operations[2].traitement).toBe('Niveau reconciliation');
    });
  });
});

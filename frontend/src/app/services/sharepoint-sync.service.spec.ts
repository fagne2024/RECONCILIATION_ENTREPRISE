import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { SharepointSyncService, SharepointTache } from './sharepoint-sync.service';

/** Les lancements SharePoint s'exécutent en arrière-plan : le service suit la tâche jusqu'au bilan. */
describe('SharepointSyncService (tâches en arrière-plan)', () => {
  let service: SharepointSyncService;
  let http: HttpTestingController;
  const api = '/api/configuration/sharepoint-sync';

  const tache = (etat: SharepointTache['etat'], extra: Partial<SharepointTache> = {}): SharepointTache => ({
    id: 't1', libelle: 'Synchronisation', etat, utilisateur: 'admin', creeLe: '2026-12-03T09:00:00',
    debut: null, fin: null, devant: 0, resultat: null, erreur: null, statutErreur: 0, ...extra
  });

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
    service = TestBed.inject(SharepointSyncService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('rend le bilan une fois la tâche terminée', fakeAsync(() => {
    let bilan: unknown;
    service.runAll('2026-12-01').subscribe(r => (bilan = r));

    const lancement = http.expectOne(r => r.url === `${api}/executer`);
    expect(lancement.request.method).toBe('POST');
    expect(lancement.request.params.get('date')).toBe('2026-12-01');
    lancement.flush(tache('EN_ATTENTE', { devant: 1 }));

    tick(0);
    http.expectOne(`${api}/taches/t1`).flush(tache('EN_COURS'));
    expect(bilan).toBeUndefined();

    tick(3000);
    http.expectOne(`${api}/taches/t1`).flush(tache('TERMINEE', { resultat: [{ sourceId: 1, status: 'OK' }] }));
    expect(bilan).toEqual([{ sourceId: 1, status: 'OK' }]);

    tick(6000);
    http.expectNone(`${api}/taches/t1`); // suivi arrêté
  }));

  it("rend l'échec comme une erreur HTTP lisible par l'écran", fakeAsync(() => {
    let erreur: any;
    service.runOpGu1(4).subscribe({ error: e => (erreur = e) });

    http.expectOne(`${api}/opgu1/4/executer`).flush(tache('EN_ATTENTE'));
    tick(0);
    http.expectOne(`${api}/taches/t1`).flush(tache('ERREUR', { erreur: 'Aucun lien actif à synchroniser.', statutErreur: 400 }));

    expect(erreur.status).toBe(400);
    expect(erreur.error.error).toBe('Aucun lien actif à synchroniser.');
  }));

  it('un refus immédiat (déjà en cours) reste une erreur HTTP directe', fakeAsync(() => {
    let erreur: any;
    service.testSource(2).subscribe({ error: e => (erreur = e) });

    http.expectOne(`${api}/sources/2/tester`).flush(
      { error: 'Une synchronisation est déjà en cours.' }, { status: 409, statusText: 'Conflict' });

    expect(erreur.status).toBe(409);
    expect(erreur.error.error).toBe('Une synchronisation est déjà en cours.');
    tick(3000);
  }));
});

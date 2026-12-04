import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { OppartService } from '../oppart.service';
import { OppartOperationsBancaires } from '../../models/oppart.model';

describe('OppartService.getOperationsBancairesLiees', () => {
  let service: OppartService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule], providers: [OppartService] });
    service = TestBed.inject(OppartService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('découpe les identifiants par lots de 200 et concatène les réponses dans l\'ordre', () => {
    const ids = Array.from({ length: 450 }, (_, i) => i + 1);
    let resultat: OppartOperationsBancaires[] = [];
    service.getOperationsBancairesLiees(ids).subscribe(r => (resultat = r));

    const requetes = httpMock.match(req => req.url === '/api/oppart/operations-bancaires');
    expect(requetes.map(r => r.request.method)).toEqual(['GET', 'GET', 'GET']);
    expect(requetes.map(r => r.request.params.get('ids')!.split(',').length)).toEqual([200, 200, 50]);
    requetes.forEach((r, i) => r.flush([{ oppart: { id: i } as any, operations: [] }]));
    expect(resultat.map(c => c.oppart.id)).toEqual([0, 1, 2]);
  });

  it('lie et délie les opérations bancaires via les bons endpoints', () => {
    service.lierOperationsBancaires([{ oppartId: 4, operationIds: [9, 10] }]).subscribe();
    const lier = httpMock.expectOne('/api/oppart/operations-bancaires/lier');
    expect(lier.request.method).toBe('POST');
    expect(lier.request.body).toEqual([{ oppartId: 4, operationIds: [9, 10] }]);
    lier.flush([]);

    service.delierOperationsBancaires(4).subscribe();
    const delier = httpMock.expectOne('/api/oppart/4/operations-bancaires/delier');
    expect(delier.request.method).toBe('POST');
    delier.flush({});
  });

  it('ne fait aucun appel sans identifiant', () => {
    let resultat: OppartOperationsBancaires[] | null = null;
    service.getOperationsBancairesLiees([]).subscribe(r => (resultat = r));
    expect(resultat).toEqual([]);
  });
});

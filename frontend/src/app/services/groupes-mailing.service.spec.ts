import { GroupesMailingService } from './groupes-mailing.service';

describe('GroupesMailingService (jetons « groupe:<id> »)', () => {
  it('sépare adresses et groupes, sans doublon de groupe', () => {
    expect(GroupesMailingService.separer(['a@x.com', 'groupe:3', ' GROUPE:3 ', 'groupe:abc', '', 'b@x.com', 'groupe:7']))
      .toEqual({ adresses: ['a@x.com', 'groupe:abc', 'b@x.com'], groupes: [3, 7] });
    expect(GroupesMailingService.separer(null)).toEqual({ adresses: [], groupes: [] });
  });

  it('rejoint adresses et groupes au format attendu par le serveur', () => {
    expect(GroupesMailingService.joindre(['a@x.com'], [3, 7])).toEqual(['a@x.com', 'groupe:3', 'groupe:7']);
    expect(GroupesMailingService.idGroupe('groupe:12')).toBe(12);
    expect(GroupesMailingService.idGroupe('groupe:0')).toBeNull();
    expect(GroupesMailingService.idGroupe('a@x.com')).toBeNull();
  });
});

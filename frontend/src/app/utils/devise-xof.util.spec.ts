import { deviseDuPays, montantEnXof } from './devise-xof.util';
import { normalizeTauxXof } from '../services/top-users-config.service';

describe('conversion des volumes en XOF', () => {
  const taux = { GNF: 0.065 };

  it('convertit les GNF de la Guinée', () => {
    expect(montantEnXof(1_000_000, 'GN', taux)).toBeCloseTo(65_000);
    expect(montantEnXof(1_000_000, 'Guinée', taux)).toBeCloseTo(65_000);
    expect(deviseDuPays('GN')).toBe('GNF');
  });

  it('laisse inchangés XOF, XAF, devises sans taux et pays inconnus', () => {
    expect(montantEnXof(1000, 'SN', taux)).toBe(1000);
    expect(montantEnXof(1000, 'CITCH', taux)).toBe(1000);
    expect(montantEnXof(1000, 'GA', taux)).toBe(1000);
    expect(montantEnXof(1000, 'KE', taux)).toBe(1000);
    expect(montantEnXof(1000, '', taux)).toBe(1000);
    expect(montantEnXof(1000, 'GN', null)).toBe(1000);
  });

  it('nettoie les taux saisis', () => {
    expect(normalizeTauxXof(undefined)).toEqual({ GNF: 0.065 });
    expect(normalizeTauxXof({ ' gnf ': 0.07, XOF: 2, KES: -1, NGN: null, EURO: 655 })).toEqual({ GNF: 0.07 });
  });
});

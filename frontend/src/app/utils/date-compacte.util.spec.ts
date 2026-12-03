import { ecartDateCompacte } from './date-compacte.util';

/** Dates compactes des fichiers partenaires envoyées à la sauvegarde OPPART. */
describe('ecartDateCompacte', () => {
  it('lit jjmmaaaa (30112026)', () => {
    expect(ecartDateCompacte('30112026')).toBe('2026-11-30');
    expect(ecartDateCompacte('01122026')).toBe('2026-12-01');
  });

  it('garde aaaammjj en priorité', () => {
    expect(ecartDateCompacte('20261130')).toBe('2026-11-30');
  });

  it('refuse une date impossible', () => {
    expect(ecartDateCompacte('31112026')).toBeNull();
    expect(ecartDateCompacte('12345678')).toBeNull();
  });
});

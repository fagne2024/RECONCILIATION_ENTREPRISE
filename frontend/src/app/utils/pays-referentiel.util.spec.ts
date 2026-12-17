import { definirPaysReferentiel, paysReferentiel } from './pays-referentiel.util';
import { countriesMatch, countryIsoCode, countryNameFromCode, knownCountryCodes } from './country-codes.util';
import { findTimezoneCountry, getTimezoneShiftCountries, resolveTimezoneShiftHours } from './timezone-shift.util';
import { buildPaysTraitement, paysTraitementDuReferentiel } from '../services/pays.service';
import { parseGmt } from '../components/configuration-pays/configuration-pays.component';

describe('Référentiel des pays (Configuration › Pays)', () => {
  afterEach(() => definirPaysReferentiel([]));

  it('normalise les entrées : codes en majuscules, GNL, doublons et lignes vides écartés', () => {
    definirPaysReferentiel([
      { code: ' ss ', nom: 'Soudan du Sud', utcOffset: '2' as any },
      { code: 'GNL', nom: 'GNL - Tous les pays' },
      { code: 'SS', nom: 'Doublon' },
      { code: '', nom: 'Sans code' },
      { code: 'XX', nom: '' }
    ]);
    expect(paysReferentiel()).toEqual([{ code: 'SS', nom: 'Soudan du Sud', utcOffset: 2 }]);
  });

  it('un pays ajouté est reconnu par code et par nom (sans accents ni casse)', () => {
    expect(countryNameFromCode('SS')).toBeNull();
    definirPaysReferentiel([{ code: 'SS', nom: 'Soudan du Sud' }]);
    expect(countryNameFromCode('ss')).toBe('Soudan du Sud');
    expect(countryIsoCode('SOUDAN DU SUD')).toBe('SS');
    expect(countriesMatch('SS', 'soudan du sud')).toBe(true);
    expect(knownCountryCodes()).toContain('SS');
    // Les pays intégrés et l'alias CITCH ne changent pas.
    expect(countryIsoCode('CITCH')).toBe('CI');
    expect(countryNameFromCode('SN')).toBe('Sénégal');
  });

  it('décalage horaire : pays ajouté avec GMT proposé, le référentiel corrige un pays intégré', () => {
    definirPaysReferentiel([
      { code: 'SS', nom: 'Soudan du Sud', utcOffset: 2 },
      { code: 'CM', nom: 'Cameroun', utcOffset: 1 },
      { code: 'XX', nom: 'Sans fuseau', utcOffset: null },
      { code: 'CITCH', nom: "Côte d'Ivoire", utcOffset: 0 },
      { code: 'SN', nom: 'Sénégal', utcOffset: 0 }
    ]);
    const liste = getTimezoneShiftCountries();
    const codes = liste.map(c => c.code);
    expect(codes).toContain('SS');
    expect(codes).not.toContain('XX');
    expect(codes).not.toContain('CITCH'); // même pays que CI, déjà proposé
    expect(codes).not.toContain('SN');    // heure de référence
    expect(codes.filter(c => c === 'CM').length).toBe(1);
    expect(resolveTimezoneShiftHours('SS', true)).toBe(-2);
    expect(findTimezoneCountry('Soudan du Sud')?.code).toBe('SS');
    expect(getTimezoneShiftCountries()).toBe(liste); // même tableau tant que le référentiel ne change pas
  });

  it('pays du traitement : les pays du référentiel sont proposés même sans rapport', () => {
    const liste = buildPaysTraitement([], [{ code: 'SS', nom: 'Soudan du Sud' }, { code: 'GNL', nom: 'Tous' }] as any);
    expect(liste.slice(0, 13).length).toBe(13);
    expect(liste.slice(13)).toEqual([{ code: 'SS', nom: 'Soudan du Sud' }]);

    definirPaysReferentiel([{ code: 'SS', nom: 'Soudan du Sud' }]);
    const options = paysTraitementDuReferentiel();
    expect(options.map(p => p.code)).toContain('SS');
    expect(paysTraitementDuReferentiel()).toBe(options);
  });

  it('saisie du décalage GMT', () => {
    expect(parseGmt('')).toBeNull();
    expect(parseGmt('1')).toBe(1);
    expect(parseGmt('+3')).toBe(3);
    expect(parseGmt('-3,5')).toBe(-3.5);
    expect(parseGmt('GMT+5.75')).toBe(5.75);
    expect(parseGmt('15')).toBeUndefined();
    expect(parseGmt('1,3')).toBeUndefined();
    expect(parseGmt('abc')).toBeUndefined();
  });
});

import { matchesOperationType, readOperationType, resolveTrxboOppartConfig } from './trxbo-oppart-config.util';

describe('trxbo-oppart-config.util', () => {
  it('reconnaît le type IMPACT réel des fichiers OPPART avec le libellé configuré', () => {
    expect(matchesOperationType('IMPACT_COMPTIMPACT-COMPTE-GENERAL', 'IMPACT_COMPTE_GENERAL')).toBe(true);
    expect(matchesOperationType('FRAIS_TRANSACTION', 'IMPACT_COMPTE_GENERAL')).toBe(false);
    expect(matchesOperationType(undefined, 'FRAIS_TRANSACTION')).toBe(false);
  });

  it('applique les valeurs par défaut quand le modèle ne configure rien', () => {
    const config = resolveTrxboOppartConfig(undefined);
    expect(config.impact).toBe('IMPACT_COMPTE_GENERAL');
    expect(config.comments.tsop).toBe('TSOP');
    expect(config.typeColumns).toEqual(['Type', 'Type Opération', 'Type Operation']);
  });

  it('lit le type dans les colonnes configurées sur le modèle', () => {
    const config = resolveTrxboOppartConfig({ typeColumns: ['Nature'], comments: { tsop: 'BO SEUL' } });
    expect(config.comments.tsop).toBe('BO SEUL');
    expect(readOperationType({ Nature: 'FRAIS_TRANSACTION', Type: 'X' }, config)).toBe('FRAIS_TRANSACTION');
    expect(readOperationType({ 'Type Opération': 'Y' }, config)).toBe('');
    expect(readOperationType({ typeOperation: 'Z' }, config)).toBe('Z');
  });
  it('lit la colonne de type écrite comme dans le fichier modèle (casse/accents ignorés)', () => {
    const config = resolveTrxboOppartConfig();
    expect(readOperationType({ 'TOKEN GU': '1', 'Type opération': 'IMPACT_COMPTE_GENERAL' }, config)).toBe('IMPACT_COMPTE_GENERAL');
  });
});

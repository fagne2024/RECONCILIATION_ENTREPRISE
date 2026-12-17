import { estLigneMultiagenceValideeParTicket } from './ligne-multiagence-validee.util';

describe('estLigneMultiagenceValideeParTicket', () => {
    it('ligne enregistrée, OK, avec ticket : validée (reste affichée)', () => {
        // Cas prod CM_PAIEMENTMARCHAND_OM_TP du 16/12 : 162 écarts J±1 déduits, 15 validés par ticket.
        expect(estLigneMultiagenceValideeParTicket({ id: 75312, status: 'OK', glpiId: 'RPRT1226475025' })).toBe(true);
        expect(estLigneMultiagenceValideeParTicket({ id: 1, status: ' ok ', glpiId: ' 2407281254 ' })).toBe(true);
    });

    it('ligne OK sans ticket (soldée par les J±1) : non concernée', () => {
        expect(estLigneMultiagenceValideeParTicket({ id: 75250, status: 'OK', glpiId: '' })).toBe(false);
        expect(estLigneMultiagenceValideeParTicket({ id: 75250, status: 'OK', glpiId: null })).toBe(false);
        expect(estLigneMultiagenceValideeParTicket({ id: 75250, status: 'OK', glpiId: 'Créer un ticket' })).toBe(false);
    });

    it('ligne NOK avec ticket : le contrôle J±1 continue de s\'appliquer', () => {
        expect(estLigneMultiagenceValideeParTicket({ id: 75270, status: 'NOK', glpiId: 'RPRT1226475025' })).toBe(false);
    });

    it('ligne non enregistrée : non concernée', () => {
        expect(estLigneMultiagenceValideeParTicket({ status: 'OK', glpiId: 'RPRT1' })).toBe(false);
    });
});

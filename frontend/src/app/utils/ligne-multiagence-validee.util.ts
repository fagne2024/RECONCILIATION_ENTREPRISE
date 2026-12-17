/**
 * Ligne Multiagence enregistrée puis validée par l'utilisateur : statut OK avec un ticket.
 *
 * Le passage à OK remet ses compteurs à 0 (écarts restants traités par le ticket). Le contrôle des
 * correspondances enregistrées ne doit plus la reconstruire en NOK à partir de ecart_decalage_deduit :
 * il la jugerait soldée par les J±1 et la retirerait du rapport, alors que l'écart restant a été validé.
 * Une ligne OK sans ticket (soldée automatiquement par les J±1) n'est pas concernée.
 */
export function estLigneMultiagenceValideeParTicket(ligne: {
    id?: number | null;
    status?: string | null;
    glpiId?: string | null;
}): boolean {
    if (!ligne || !ligne.id) {
        return false;
    }
    if ((ligne.status || '').trim().toUpperCase() !== 'OK') {
        return false;
    }
    const ticket = (ligne.glpiId || '').trim().toLowerCase();
    // Valeurs d'invite de la colonne ticket (« Créer un ticket », « Modifier ») : pas un ticket.
    return !!ticket && !ticket.includes('créer') && !ticket.includes('creer') && !ticket.includes('modifier');
}

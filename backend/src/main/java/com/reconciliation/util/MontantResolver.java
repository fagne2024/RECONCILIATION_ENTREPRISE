package com.reconciliation.util;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.util.Map;

/**
 * Résout le montant d'une ligne de réconciliation quel que soit le format du fichier :
 * <ul>
 *   <li>colonne {@code Montant brute} (prioritaire), sinon colonne unique {@code Montant} ;</li>
 *   <li>colonnes {@code Débit} / {@code Crédit} ;</li>
 *   <li>colonnes {@code MontantCI} / {@code MontantCO} (cash-in / cash-out).</li>
 * </ul>
 * Les noms sont comparés sans casse, accents, espaces ni séparateurs. Le montant est rendu
 * en valeur absolue : un même mouvement peut être un débit d'un côté et un crédit de l'autre.
 * Pour une paire (débit/crédit, CI/CO) renseignée des deux côtés, le montant est |crédit − débit|.
 * Quand un fichier porte à la fois {@code Montant} et {@code Montant brute} (ex. Wave : Montant net,
 * Frais, Montant brute), le montant brut est comparé : c'est celui que porte le BO.
 */
public final class MontantResolver {

    /**
     * Colonne de comparaison « virtuelle » : envoyée par le front (modes automatique et magique)
     * pour demander la comparaison des montants résolus des deux fichiers.
     */
    public static final String COLONNE_MONTANT = "__MONTANT__";

    private MontantResolver() {}

    public static boolean isColonneMontant(String column) {
        return COLONNE_MONTANT.equals(column);
    }

    /**
     * @return le montant absolu de la ligne, ou {@code null} si aucune colonne montant
     *         exploitable n'est présente (la comparaison est alors ignorée).
     */
    public static BigDecimal resolve(Map<String, String> record) {
        if (record == null || record.isEmpty()) {
            return null;
        }
        String montant = null;
        String montantBrut = null;
        String debit = null;
        String credit = null;
        String ci = null;
        String co = null;
        for (Map.Entry<String, String> e : record.entrySet()) {
            String nom = normaliserNom(e.getKey());
            String valeur = e.getValue();
            switch (nom) {
                case "montant": montant = valeur; break;
                case "montantbrute":
                case "montantbrut": montantBrut = valeur; break;
                case "debit": debit = valeur; break;
                case "credit": credit = valeur; break;
                case "montantci": ci = valeur; break;
                case "montantco": co = valeur; break;
                default: break;
            }
        }
        BigDecimal brut = parse(montantBrut);
        if (brut != null) {
            return brut.abs();
        }
        BigDecimal m = parse(montant);
        if (m != null) {
            return m.abs();
        }
        BigDecimal paire = paire(debit, credit);
        if (paire != null) {
            return paire;
        }
        return paire(co, ci);
    }

    private static BigDecimal paire(String sortie, String entree) {
        BigDecimal s = parse(sortie);
        BigDecimal e = parse(entree);
        if (s == null && e == null) {
            return null;
        }
        BigDecimal net = (e == null ? BigDecimal.ZERO : e).subtract(s == null ? BigDecimal.ZERO : s);
        return net.abs();
    }

    private static BigDecimal parse(String raw) {
        String n = AmountComparator.normalize(raw);
        if (n.isEmpty()) {
            return null;
        }
        return AmountComparator.parseAmount(n);
    }

    static String normaliserNom(String nom) {
        if (nom == null) {
            return "";
        }
        String sansAccent = Normalizer.normalize(nom, Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        return sansAccent.toLowerCase().replaceAll("[^a-z0-9]", "");
    }
}

package com.reconciliation.util;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class MontantResolverTest {

    private static Map<String, String> ligne(String... colonnesValeurs) {
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i < colonnesValeurs.length; i += 2) {
            m.put(colonnesValeurs[i], colonnesValeurs[i + 1]);
        }
        return m;
    }

    @Test
    void montantSimple_valeurAbsolue() {
        assertThat(MontantResolver.resolve(ligne("MONTANT", "-1 250,50"))).isEqualByComparingTo("1250.50");
    }

    @Test
    void debitCredit_avecAccentsEtCasse() {
        assertThat(MontantResolver.resolve(ligne("Débit", "75", "Crédit", ""))).isEqualByComparingTo("75");
        assertThat(MontantResolver.resolve(ligne("debit", "", "CREDIT", "40"))).isEqualByComparingTo("40");
    }

    @Test
    void montantCiCo() {
        assertThat(MontantResolver.resolve(ligne("Montant CI", "0", "Montant_CO", "300"))).isEqualByComparingTo("300");
    }

    @Test
    void montantVide_basculeSurDebitCredit() {
        assertThat(MontantResolver.resolve(ligne("Montant", "", "Debit", "12"))).isEqualByComparingTo("12");
    }

    @Test
    void aucuneColonneMontant_null() {
        assertThat(MontantResolver.resolve(ligne("Montant frais", "5", "Libelle", "x"))).isNull();
        assertThat(MontantResolver.resolve(ligne("Montant", "abc"))).isNull();
    }

    @Test
    void valeurAbsolueIdentiqueQuelQueSoitLeSens() {
        BigDecimal a = MontantResolver.resolve(ligne("Montant", "-500"));
        BigDecimal b = MontantResolver.resolve(ligne("Crédit", "500"));
        assertThat(a).isEqualByComparingTo(b);
    }
}

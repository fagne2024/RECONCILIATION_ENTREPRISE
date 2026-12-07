package com.reconciliation.util;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** CITCH désigne la Côte d'Ivoire, comme CI. */
class PaysAliasTest {

    @Test
    void citchEstLaCoteDivoire() {
        assertEquals("CI", PaysAlias.canonique("CITCH"));
        assertEquals("CI", PaysAlias.canonique(" citch "));
        assertEquals("SN", PaysAlias.canonique("sn"));
        assertNull(PaysAlias.canonique(" "));
        assertTrue(PaysAlias.memePays("CI", "CITCH"));
        assertFalse(PaysAlias.memePays("CI", "CM"));
    }

    @Test
    void unUtilisateurCiVoitLesOperationsCitch() {
        assertTrue(PaysAlias.contient(List.of("CI"), "CITCH"));
        assertTrue(PaysAlias.contient(List.of("CITCH"), "CI"));
        assertFalse(PaysAlias.contient(List.of("SN"), "CITCH"));
        assertEquals(List.of("CI", "CITCH", "SN"), PaysAlias.avecAlias(List.of("CI", "SN")));
        assertEquals(List.of("CITCH", "CI"), PaysAlias.avecAlias(List.of("CITCH")));
    }
}

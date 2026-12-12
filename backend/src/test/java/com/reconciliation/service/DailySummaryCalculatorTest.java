package com.reconciliation.service;

import com.reconciliation.dto.ReconciliationResponse;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DailySummaryCalculatorTest {

    private static ReconciliationResponse.Match match(String boDate, String partnerDate) {
        ReconciliationResponse.Match m = new ReconciliationResponse.Match();
        m.setBoData(Map.of("Date", boDate));
        m.setPartnerData(Map.of("dateOp", partnerDate));
        return m;
    }

    @Test
    @DisplayName("Résultat par jour : correspondances au jour BO, décalage signalé, écarts BO et partenaire par jour")
    void computesPerDay() {
        ReconciliationResponse response = new ReconciliationResponse();
        List<ReconciliationResponse.Match> matches = new ArrayList<>();
        matches.add(match("10/12/2026 08:15", "2026-12-10 08:15:02"));
        matches.add(match("10/12/2026 23:59", "2026-12-11 00:00:04")); // dénouée le lendemain
        matches.add(match("11/12/2026", "2026-12-11"));
        response.setMatches(matches);
        response.setBoOnly(List.of(Map.of("Date", "11/12/2026"), Map.of("Date", "")));
        response.setMismatches(List.of(Map.of("Date", "10/12/2026")));
        response.setPartnerOnly(List.of(Map.of("dateOp", "2026-12-12")));

        List<ReconciliationResponse.DailySummaryRow> rows =
                DailySummaryCalculator.compute(response, "Date", "dateOp");

        assertEquals(4, rows.size());
        ReconciliationResponse.DailySummaryRow j10 = rows.get(0);
        assertEquals("2026-12-10", j10.getDay());
        assertEquals(3, j10.getBoRows());        // 2 correspondances + 1 incohérence
        assertEquals(1, j10.getPartnerRows());   // la 2e ligne partenaire est au 11
        assertEquals(2, j10.getMatches());
        assertEquals(1, j10.getShiftedMatches());
        assertEquals(1, j10.getBoGaps());
        assertEquals(0, j10.getPartnerGaps());

        ReconciliationResponse.DailySummaryRow j11 = rows.get(1);
        assertEquals("2026-12-11", j11.getDay());
        assertEquals(2, j11.getBoRows());
        assertEquals(2, j11.getPartnerRows());
        assertEquals(1, j11.getMatches());
        assertEquals(0, j11.getShiftedMatches());
        assertEquals(1, j11.getBoGaps());

        ReconciliationResponse.DailySummaryRow j12 = rows.get(2);
        assertEquals("2026-12-12", j12.getDay());
        assertEquals(1, j12.getPartnerGaps());

        ReconciliationResponse.DailySummaryRow sansDate = rows.get(3);
        assertNull(sansDate.getDay());
        assertEquals(1, sansDate.getBoGaps());
    }

    @Test
    @DisplayName("Sans colonne date : pas de résultat par jour")
    void noDateColumns() {
        assertTrue(DailySummaryCalculator.compute(new ReconciliationResponse(), null, " ").isEmpty());
    }

    @Test
    @DisplayName("Formats de date reconnus")
    void parsesDates() {
        LocalDate attendu = LocalDate.of(2026, 12, 10);
        assertEquals(attendu, DailySummaryCalculator.parseDay("2026-12-10T08:00:00"));
        assertEquals(attendu, DailySummaryCalculator.parseDay("10/12/2026"));
        assertEquals(attendu, DailySummaryCalculator.parseDay("10-12-26 10:00"));
        assertEquals(attendu, DailySummaryCalculator.parseDay("20261210"));
        assertEquals(attendu, DailySummaryCalculator.parseDay("46366"));
        assertNull(DailySummaryCalculator.parseDay("31/02/2026"));
        assertNull(DailySummaryCalculator.parseDay("abc"));
    }
}

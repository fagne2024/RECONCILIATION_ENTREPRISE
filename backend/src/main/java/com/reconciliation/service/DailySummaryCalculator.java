package com.reconciliation.service;

import com.reconciliation.dto.ReconciliationResponse;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Résultat d'une réconciliation découpé par jour (réconciliation manuelle sur plusieurs jours).
 *
 * <p>Le jour d'une ligne est lu dans la colonne date choisie par l'utilisateur (BO et partenaire).
 * Une correspondance est comptée au jour BO ; elle est « décalée » si une de ses lignes partenaire
 * porte un autre jour. Écarts BO = BO sans correspondance + clés trouvées mais incohérentes
 * (même périmètre que la vue « Écarts BO ») ; écarts partenaire = partenaire sans correspondance.
 * Une date absente ou illisible est regroupée sous un jour {@code null} (« Sans date »).</p>
 */
public final class DailySummaryCalculator {

    private static final Pattern DATE_AMJ =
            Pattern.compile("^(\\d{4})[/.\\-](\\d{1,2})[/.\\-](\\d{1,2})(?:[ T].*)?$");
    private static final Pattern DATE_JMA =
            Pattern.compile("^(\\d{1,2})[/.\\-](\\d{1,2})[/.\\-](\\d{2}|\\d{4})(?:[ T].*)?$");

    private DailySummaryCalculator() {
    }

    /**
     * @return une ligne par jour, triée par date (« Sans date » en dernier), ou une liste vide si
     *         aucune colonne date n'est fournie.
     */
    public static List<ReconciliationResponse.DailySummaryRow> compute(ReconciliationResponse response,
                                                                      String boDateColumn,
                                                                      String partnerDateColumn) {
        boolean hasBo = boDateColumn != null && !boDateColumn.isBlank();
        boolean hasPartner = partnerDateColumn != null && !partnerDateColumn.isBlank();
        if (response == null || (!hasBo && !hasPartner)) {
            return Collections.emptyList();
        }

        // Clé « 9999-12-31 » réservée au tri de « Sans date » en dernier.
        TreeMap<String, ReconciliationResponse.DailySummaryRow> parJour = new TreeMap<>();

        if (response.getMatches() != null) {
            for (ReconciliationResponse.Match match : response.getMatches()) {
                String jourBo = hasBo ? day(match.getBoData(), boDateColumn) : null;
                ReconciliationResponse.DailySummaryRow ligneBo = row(parJour, jourBo);
                ligneBo.setBoRows(ligneBo.getBoRows() + 1);
                ligneBo.setMatches(ligneBo.getMatches() + 1);

                boolean decale = false;
                for (Map<String, String> partenaire : partnerRowsOf(match)) {
                    String jourPartenaire = hasPartner ? day(partenaire, partnerDateColumn) : null;
                    ReconciliationResponse.DailySummaryRow lignePartenaire = row(parJour, jourPartenaire);
                    lignePartenaire.setPartnerRows(lignePartenaire.getPartnerRows() + 1);
                    if (jourBo != null && jourPartenaire != null && !jourBo.equals(jourPartenaire)) {
                        decale = true;
                    }
                }
                if (decale) {
                    ligneBo.setShiftedMatches(ligneBo.getShiftedMatches() + 1);
                }
            }
        }

        countBoGaps(parJour, response.getBoOnly(), hasBo, boDateColumn);
        countBoGaps(parJour, response.getMismatches(), hasBo, boDateColumn);

        if (response.getPartnerOnly() != null) {
            for (Map<String, String> partenaire : response.getPartnerOnly()) {
                ReconciliationResponse.DailySummaryRow ligne =
                        row(parJour, hasPartner ? day(partenaire, partnerDateColumn) : null);
                ligne.setPartnerRows(ligne.getPartnerRows() + 1);
                ligne.setPartnerGaps(ligne.getPartnerGaps() + 1);
            }
        }

        return new ArrayList<>(parJour.values());
    }

    private static void countBoGaps(TreeMap<String, ReconciliationResponse.DailySummaryRow> parJour,
                                    List<Map<String, String>> lignes, boolean hasBo, String boDateColumn) {
        if (lignes == null) {
            return;
        }
        for (Map<String, String> bo : lignes) {
            ReconciliationResponse.DailySummaryRow ligne = row(parJour, hasBo ? day(bo, boDateColumn) : null);
            ligne.setBoRows(ligne.getBoRows() + 1);
            ligne.setBoGaps(ligne.getBoGaps() + 1);
        }
    }

    private static List<Map<String, String>> partnerRowsOf(ReconciliationResponse.Match match) {
        if (match.getPartnerDataList() != null && !match.getPartnerDataList().isEmpty()) {
            return match.getPartnerDataList();
        }
        if (match.getPartnerData() != null) {
            return List.of(match.getPartnerData());
        }
        return Collections.emptyList();
    }

    private static ReconciliationResponse.DailySummaryRow row(
            TreeMap<String, ReconciliationResponse.DailySummaryRow> parJour, String jour) {
        return parJour.computeIfAbsent(jour == null ? "9999-12-31" : jour, cle -> {
            ReconciliationResponse.DailySummaryRow ligne = new ReconciliationResponse.DailySummaryRow();
            ligne.setDay(jour);
            return ligne;
        });
    }

    private static String day(Map<String, String> ligne, String colonne) {
        if (ligne == null) {
            return null;
        }
        LocalDate date = parseDay(ligne.get(colonne));
        return date == null ? null : date.format(DateTimeFormatter.ISO_LOCAL_DATE);
    }

    /**
     * Jour d'une valeur de date : aaaa-mm-jj, jj/mm/aaaa (ou « - », « . », année sur 2 chiffres),
     * éventuellement suivie d'une heure, aaaammjj, ou numéro de série Excel.
     */
    static LocalDate parseDay(String raw) {
        if (raw == null) {
            return null;
        }
        String s = raw.replaceAll("[  ﻿]", " ").trim();
        if (s.isEmpty()) {
            return null;
        }
        try {
            Matcher m = DATE_AMJ.matcher(s);
            if (m.matches()) {
                return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
            }
            m = DATE_JMA.matcher(s);
            if (m.matches()) {
                int annee = Integer.parseInt(m.group(3));
                if (m.group(3).length() == 2) {
                    annee += 2000;
                }
                return LocalDate.of(annee, Integer.parseInt(m.group(2)), Integer.parseInt(m.group(1)));
            }
            if (s.matches("\\d{8}")) {
                return LocalDate.parse(s, DateTimeFormatter.BASIC_ISO_DATE);
            }
            if (s.matches("\\d{5}(?:[.,]\\d+)?")) {
                double serie = Double.parseDouble(s.replace(',', '.'));
                if (serie >= 20000 && serie <= 80000) {
                    return LocalDate.of(1899, 12, 30).plusDays((long) Math.floor(serie));
                }
            }
        } catch (RuntimeException ignored) {
            // date invalide (ex. 31/02) : « Sans date »
        }
        return null;
    }
}

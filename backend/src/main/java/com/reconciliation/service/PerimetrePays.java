package com.reconciliation.service;

import com.reconciliation.util.EnvironnementUtil;
import com.reconciliation.util.PaysAlias;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Périmètre de visibilité d'un utilisateur : pays autorisés et, pour certains pays,
 * environnements autorisés. Calculé une fois par requête par {@link PaysFilterService#getPerimetre}.
 *
 * <ul>
 *   <li>{@code paysCodes == null} : tous les pays ; liste vide : aucun pays.</li>
 *   <li>Un pays absent de {@code envsParPays} : tous ses environnements.</li>
 *   <li>Clé {@link #TOUS_PAYS} : restriction d'environnements valable pour tous les pays (GNL).</li>
 *   <li>TOTAL (agrégat) n'est visible que s'il est explicitement autorisé.</li>
 * </ul>
 */
public final class PerimetrePays {

    /** Clé des environnements attribués avec GNL (tous les pays). */
    public static final String TOUS_PAYS = "*";

    private static final PerimetrePays TOUT = new PerimetrePays(null, Map.of());
    private static final PerimetrePays RIEN = new PerimetrePays(List.of(), Map.of());

    private final List<String> paysCodes;
    private final Map<String, Set<String>> envsParPays;

    public PerimetrePays(List<String> paysCodes, Map<String, Set<String>> envsParPays) {
        this.paysCodes = paysCodes == null ? null : List.copyOf(paysCodes);
        Map<String, Set<String>> m = new LinkedHashMap<>();
        if (envsParPays != null) {
            envsParPays.forEach((pays, envs) -> {
                if (pays != null && envs != null && !envs.isEmpty()) {
                    String cle = TOUS_PAYS.equals(pays) ? TOUS_PAYS : PaysAlias.canonique(pays);
                    if (cle != null) m.put(cle, Set.copyOf(envs));
                }
            });
        }
        this.envsParPays = Collections.unmodifiableMap(m);
    }

    public static PerimetrePays tout() { return TOUT; }

    public static PerimetrePays rien() { return RIEN; }

    /** Codes pays autorisés (null = tous), comme {@link PaysFilterService#getAllowedPaysCodes}. */
    public List<String> getPaysCodes() { return paysCodes; }

    /** Environnements autorisés par pays (clé = code canonique ou {@link #TOUS_PAYS}). */
    public Map<String, Set<String>> getEnvsParPays() { return envsParPays; }

    public boolean tousLesPays() { return paysCodes == null; }

    public boolean aucunPays() { return paysCodes != null && paysCodes.isEmpty(); }

    /** Vrai si aucun environnement n'est restreint (seul le pays compte). */
    public boolean sansRestrictionEnv() { return envsParPays.isEmpty(); }

    public boolean autorisePays(String paysCode) {
        if (paysCodes == null) return true;
        if (paysCodes.isEmpty()) return false;
        return PaysAlias.contient(paysCodes, paysCode);
    }

    /** Environnements autorisés pour ce pays ; null = tous. */
    public Set<String> envsAutorises(String paysCode) {
        if (envsParPays.isEmpty()) return null;
        String cle = PaysAlias.canonique(paysCode);
        Set<String> envs = cle == null ? null : envsParPays.get(cle);
        return envs != null ? envs : envsParPays.get(TOUS_PAYS);
    }

    /**
     * Vrai si le couple (pays, environnement) est visible. {@code env} doit être déjà normalisé
     * par l'appelant (voir {@link EnvironnementUtil}) ; un env null n'est visible que si le pays
     * n'a pas de restriction d'environnement.
     */
    public boolean autorise(String paysCode, String env) {
        if (!autorisePays(paysCode)) return false;
        Set<String> envs = envsAutorises(paysCode);
        if (envs == null) return true;
        return env != null && envs.contains(EnvironnementUtil.normaliser(env));
    }
}

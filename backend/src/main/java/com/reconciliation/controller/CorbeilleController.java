package com.reconciliation.controller;

import com.reconciliation.corbeille.CorbeilleService;
import com.reconciliation.corbeille.CorbeilleType;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Corbeille (Paramètre › Corbeille) : données métier supprimées de l'entreprise
 * et leur restauration. Réservée à l'administrateur de l'entreprise ; le
 * cloisonnement par entreprise est assuré par {@link CorbeilleService}.
 */
@RestController
@RequestMapping("/api/corbeille")
@PreAuthorize("hasRole('ADMIN')")
public class CorbeilleController {

    private final CorbeilleService corbeilleService;

    public CorbeilleController(CorbeilleService corbeilleService) {
        this.corbeilleService = corbeilleService;
    }

    public record RestaurationRequest(List<Long> ids) {}

    /** {@code ids} : lignes à supprimer définitivement ; {@code tout} : vider ce type de la corbeille. */
    public record SuppressionDefinitiveRequest(List<Long> ids, Boolean tout) {}

    @GetMapping
    public List<CorbeilleService.TypeResume> resume() {
        return corbeilleService.resume();
    }

    @GetMapping("/{type}")
    public ResponseEntity<?> liste(@PathVariable String type,
                                   @RequestParam(defaultValue = "0") int page,
                                   @RequestParam(defaultValue = "50") int taille,
                                   @RequestParam(required = false) String recherche) {
        Optional<CorbeilleType> corbeilleType = CorbeilleType.parCode(type);
        if (corbeilleType.isEmpty()) {
            return typeInconnu(type);
        }
        return ResponseEntity.ok(corbeilleService.liste(corbeilleType.get(), page, taille, recherche));
    }

    @PostMapping("/{type}/restaurer")
    public ResponseEntity<?> restaurer(@PathVariable String type, @RequestBody RestaurationRequest request) {
        Optional<CorbeilleType> corbeilleType = CorbeilleType.parCode(type);
        if (corbeilleType.isEmpty()) {
            return typeInconnu(type);
        }
        try {
            int restaurees = corbeilleService.restaurer(corbeilleType.get(), request == null ? null : request.ids());
            if (restaurees == 0) {
                return ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(Map.of("message", "Aucune ligne supprimée correspondante : elle a peut-être déjà été restaurée."));
            }
            return ResponseEntity.ok(Map.of("restaurees", restaurees));
        } catch (CorbeilleService.ConflitRestaurationException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        }
    }

    /** Suppression définitive (irréversible) de lignes de la corbeille. */
    @PostMapping("/{type}/supprimer-definitivement")
    public ResponseEntity<?> supprimerDefinitivement(@PathVariable String type,
                                                     @RequestBody SuppressionDefinitiveRequest request,
                                                     java.security.Principal principal) {
        Optional<CorbeilleType> corbeilleType = CorbeilleType.parCode(type);
        if (corbeilleType.isEmpty()) {
            return typeInconnu(type);
        }
        boolean tout = request != null && Boolean.TRUE.equals(request.tout());
        try {
            int supprimees = corbeilleService.supprimerDefinitivement(corbeilleType.get(),
                    request == null ? null : request.ids(), tout, principal == null ? null : principal.getName());
            if (supprimees == 0) {
                return ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(Map.of("message", "Aucune ligne supprimée correspondante : elle a peut-être déjà été restaurée ou supprimée."));
            }
            return ResponseEntity.ok(Map.of("supprimees", supprimees));
        } catch (CorbeilleService.ConflitSuppressionException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        }
    }

    private static ResponseEntity<?> typeInconnu(String type) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "Type de donnée inconnu : " + type));
    }
}

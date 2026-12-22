package com.reconciliation.controller;

import com.reconciliation.service.CodeAgenceClientService;
import com.reconciliation.service.CodeAgenceClientService.CodeAgenceRequest;
import com.reconciliation.service.CodeAgenceClientService.CodeAgenceView;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * Configuration › Codes agences : nom du client de chaque code agence, réservé aux administrateurs
 * de l'entreprise. La lecture des noms par le rapport passe par
 * {@code GET /api/rapport-bo-partenaire/noms-clients} (droits du rapport).
 */
@RestController
@RequestMapping("/api/configuration/codes-agences")
@PreAuthorize("hasRole('ADMIN')")
public class CodeAgenceClientController {

    private final CodeAgenceClientService service;

    public CodeAgenceClientController(CodeAgenceClientService service) {
        this.service = service;
    }

    @GetMapping
    public List<CodeAgenceView> lister() {
        return service.lister();
    }

    @PostMapping
    public ResponseEntity<?> creer(@RequestBody CodeAgenceRequest req) {
        return BigQueryConfigController.handle(() -> service.creer(req), HttpStatus.CREATED);
    }

    /** Collage de lignes « code ; nom » : crée les codes absents, met à jour le nom des autres. */
    @PostMapping("/lot")
    public ResponseEntity<?> importer(@RequestBody List<CodeAgenceRequest> lignes) {
        return BigQueryConfigController.handle(() -> service.importer(lignes), HttpStatus.OK);
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> modifier(@PathVariable Long id, @RequestBody CodeAgenceRequest req) {
        return BigQueryConfigController.handle(() -> service.modifier(id, req), HttpStatus.OK);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> supprimer(@PathVariable Long id) {
        return BigQueryConfigController.handle(() -> {
            service.supprimer(id);
            return Map.of("deleted", true);
        }, HttpStatus.OK);
    }
}

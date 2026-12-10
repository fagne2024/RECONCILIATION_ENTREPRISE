package com.reconciliation.controller;

import com.reconciliation.service.PartenaireRapportService;
import com.reconciliation.service.PartenaireRapportService.PartenaireRequest;
import com.reconciliation.service.PartenaireRapportService.PartenaireView;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * Configuration › Envois de mails automatiques › Logos du rapport : partenaires (nom, logo,
 * services rattachés) affichés dans le rapport BO vs Partenaire. Même sous-menu (et donc mêmes
 * droits) que les envois planifiés ; réservé aux administrateurs de l'entreprise.
 */
@RestController
@RequestMapping("/api/configuration/envois-mails/partenaires")
@PreAuthorize("hasRole('ADMIN')")
public class PartenaireRapportController {

    private final PartenaireRapportService service;

    public PartenaireRapportController(PartenaireRapportService service) {
        this.service = service;
    }

    @GetMapping
    public List<PartenaireView> lister() {
        return service.lister();
    }

    @PostMapping
    public ResponseEntity<?> creer(@RequestBody PartenaireRequest req) {
        return BigQueryConfigController.handle(() -> service.creer(req), HttpStatus.CREATED);
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> modifier(@PathVariable Long id, @RequestBody PartenaireRequest req) {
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

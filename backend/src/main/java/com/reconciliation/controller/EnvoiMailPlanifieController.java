package com.reconciliation.controller;

import com.reconciliation.entity.EnvoiMailHistoriqueEntity;
import com.reconciliation.service.EnvoiMailPlanifieService;
import com.reconciliation.service.EnvoiMailPlanifieService.EnvoiRequest;
import com.reconciliation.service.EnvoiMailPlanifieService.EnvoiView;
import com.reconciliation.service.EnvoiMailPlanifieService.Options;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * Configuration › Envois de mails automatiques : envois planifiés des rapports (fréquence,
 * heure, période, destinataires À / Cc, filtres) et journal des exécutions.
 * Réservé aux administrateurs de l'entreprise.
 */
@RestController
@RequestMapping("/api/configuration/envois-mails")
@PreAuthorize("hasRole('ADMIN')")
public class EnvoiMailPlanifieController {

    private final EnvoiMailPlanifieService service;

    public EnvoiMailPlanifieController(EnvoiMailPlanifieService service) {
        this.service = service;
    }

    @GetMapping
    public List<EnvoiView> lister() {
        return service.lister();
    }

    @GetMapping("/options")
    public Options options() {
        return service.options();
    }

    @GetMapping("/historique")
    public List<EnvoiMailHistoriqueEntity> historique() {
        return service.historique();
    }

    @PostMapping
    public ResponseEntity<?> creer(@RequestBody EnvoiRequest req) {
        return BigQueryConfigController.handle(() -> service.creer(req, BigQueryConfigController.currentUser()), HttpStatus.CREATED);
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> modifier(@PathVariable Long id, @RequestBody EnvoiRequest req) {
        return BigQueryConfigController.handle(() -> service.modifier(id, req), HttpStatus.OK);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> supprimer(@PathVariable Long id) {
        return BigQueryConfigController.handle(() -> {
            service.supprimer(id);
            return Map.of("deleted", true);
        }, HttpStatus.OK);
    }

    /** Exécute l'envoi tout de suite (période calculée à partir d'aujourd'hui). */
    @PostMapping("/{id}/executer")
    public ResponseEntity<?> executer(@PathVariable Long id) {
        return BigQueryConfigController.handle(
            () -> service.executerMaintenant(id, BigQueryConfigController.currentUser()), HttpStatus.OK);
    }
}

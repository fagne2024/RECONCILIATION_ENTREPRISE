package com.reconciliation.controller;

import com.reconciliation.service.GroupeMailingService;
import com.reconciliation.service.GroupeMailingService.GroupeRequest;
import com.reconciliation.service.GroupeMailingService.GroupeView;
import com.reconciliation.service.GroupeMailingService.UtilisateurMail;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * Configuration › Envois de mails automatiques › Groupes de diffusion : groupes d'adresses
 * (ex. « Support », « Réconciliation ») utilisables en À / Cc des envois planifiés. Même
 * sous-menu (et donc mêmes droits) que les envois ; réservé aux administrateurs de l'entreprise.
 */
@RestController
@RequestMapping("/api/configuration/envois-mails/groupes")
@PreAuthorize("hasRole('ADMIN')")
public class GroupeMailingController {

    private final GroupeMailingService service;

    public GroupeMailingController(GroupeMailingService service) {
        this.service = service;
    }

    @GetMapping
    public List<GroupeView> lister() {
        return service.lister();
    }

    /** Utilisateurs de l'entreprise proposés comme membres. */
    @GetMapping("/utilisateurs")
    public List<UtilisateurMail> utilisateurs() {
        return service.utilisateurs();
    }

    @PostMapping
    public ResponseEntity<?> creer(@RequestBody GroupeRequest req) {
        return BigQueryConfigController.handle(() -> service.creer(req), HttpStatus.CREATED);
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> modifier(@PathVariable Long id, @RequestBody GroupeRequest req) {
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

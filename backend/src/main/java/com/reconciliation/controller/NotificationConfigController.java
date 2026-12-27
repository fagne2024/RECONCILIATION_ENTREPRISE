package com.reconciliation.controller;

import com.reconciliation.service.NotificationService;
import com.reconciliation.service.NotificationService.ConfigRequest;
import com.reconciliation.service.NotificationService.ConfigView;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;

/**
 * Configuration › Envois de mails automatiques › Notifications : par catégorie d'envoi de mail,
 * notifications actives ou non, événements notifiés, intervalle des relances d'un rapport non
 * envoyé et destinataires. Réservé aux administrateurs de l'entreprise.
 */
@RestController
@RequestMapping("/api/configuration/envois-mails/notifications")
@PreAuthorize("hasRole('ADMIN')")
public class NotificationConfigController {

    private final NotificationService service;

    public NotificationConfigController(NotificationService service) {
        this.service = service;
    }

    @GetMapping
    public List<ConfigView> lister() {
        return service.configurations();
    }

    @PutMapping("/{categorie}")
    public ResponseEntity<?> modifier(@PathVariable String categorie, @RequestBody ConfigRequest req) {
        return BigQueryConfigController.handle(
            () -> service.modifierConfig(categorie, req, BigQueryConfigController.currentUser()), HttpStatus.OK);
    }
}

package com.reconciliation.controller;

import com.reconciliation.service.NotificationService;
import com.reconciliation.service.NotificationService.NotificationView;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * Notifications de l'utilisateur connecté (cloche de l'application) : liste, nombre de non lues,
 * marquage comme lue. Chaque utilisateur ne voit que les siennes ; ouvert à tout utilisateur de
 * l'entreprise (PermissionInterceptor). Le réglage des notifications est sous
 * /api/configuration/envois-mails/notifications (ADMIN).
 */
@RestController
@RequestMapping("/api/notifications")
public class NotificationController {

    private final NotificationService service;

    public NotificationController(NotificationService service) {
        this.service = service;
    }

    @GetMapping
    public List<NotificationView> lister(
        @RequestParam(name = "nonLues", defaultValue = "false") boolean nonLues,
        @RequestParam(name = "limite", required = false) Integer limite
    ) {
        return service.lister(BigQueryConfigController.currentUser(), nonLues, limite);
    }

    @GetMapping("/non-lues")
    public Map<String, Long> nonLues() {
        return Map.of("nonLues", service.nonLues(BigQueryConfigController.currentUser()));
    }

    @PostMapping("/{id}/lue")
    public ResponseEntity<?> marquerLue(@PathVariable Long id) {
        return BigQueryConfigController.handle(() -> {
            service.marquerLue(id, BigQueryConfigController.currentUser());
            return Map.of("lue", true);
        }, HttpStatus.OK);
    }

    @PostMapping("/tout-lu")
    public Map<String, Integer> toutLu() {
        return Map.of("marquees", service.toutMarquerLu(BigQueryConfigController.currentUser()));
    }
}

package com.reconciliation.controller;

import com.reconciliation.service.sharepoint.GraphClient;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Lanceur &gt; source « Drive » : fichiers BO (TRXGU1, USSDGU1…) et partenaires d'une date, lus
 * directement sur le drive SharePoint (onglets « Modèles transaction »), bruts ou déjà traités.
 * Accès : droit « Réconciliation · Lanceur » (préfixe /api/reconciliation-launcher).
 */
@RestController
@RequestMapping("/api/reconciliation-launcher/drive")
public class DriveLauncherController {

    private final SharepointOpGu1Service service;

    public DriveLauncherController(SharepointOpGu1Service service) {
        this.service = service;
    }

    @GetMapping("/actif")
    public Map<String, Object> actif() {
        return Map.of("actif", service.driveActif());
    }

    @GetMapping("/fichiers")
    public ResponseEntity<?> fichiers(@RequestParam("date") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
                                      @RequestParam(value = "pays", required = false) String pays) {
        try {
            return ResponseEntity.ok(service.driveListing(date, pays));
        } catch (IllegalArgumentException | GraphClient.GraphException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    @GetMapping("/fichiers/{jeton}")
    public ResponseEntity<?> fichier(@PathVariable String jeton) {
        try {
            return BigQueryLauncherController.csv(() -> service.driveFileCsv(jeton));
        } catch (NoSuchElementException e) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", e.getMessage()));
        }
    }
}

package com.reconciliation.controller;

import com.reconciliation.service.sharepoint.GraphClient;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Traitement &gt; « Enregistrer sur le drive » : range le fichier final d'un traitement (manuel ou
 * automatique) dans l'arborescence SharePoint d'un onglet « Modèles transaction » (TRXGU1, USSDGU1,
 * PARTENAIRE). Accès : module Traitement (préfixe /api/traitement).
 */
@RestController
@RequestMapping("/api/traitement/drive")
public class TraitementDriveController {

    private final SharepointOpGu1Service service;

    public TraitementDriveController(SharepointOpGu1Service service) {
        this.service = service;
    }

    @GetMapping("/destinations")
    public List<SharepointOpGu1Service.DriveDestination> destinations() {
        return service.driveDestinations();
    }

    @PostMapping(value = "/enregistrer", consumes = "multipart/form-data")
    public ResponseEntity<?> save(@RequestParam("destination") Long destination,
                                  @RequestParam("pays") String pays,
                                  @RequestParam(value = "service", required = false) String serviceName,
                                  @RequestParam(value = "env", required = false) String env,
                                  @RequestParam("date") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
                                  @RequestParam("file") MultipartFile file) {
        try {
            return ResponseEntity.ok(service.saveToDrive(destination, pays, serviceName, env, date,
                    file.getOriginalFilename(), file.getBytes()));
        } catch (NoSuchElementException e) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", e.getMessage()));
        } catch (IllegalArgumentException | GraphClient.GraphException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IOException e) {
            return ResponseEntity.badRequest().body(Map.of("error", "Lecture du fichier impossible."));
        }
    }
}

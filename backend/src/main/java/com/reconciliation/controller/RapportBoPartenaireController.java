package com.reconciliation.controller;

import com.reconciliation.dto.RapportBoPartenaireEnvoiRequest;
import com.reconciliation.exception.ControleInterneAccessDeniedException;
import com.reconciliation.service.CodeAgenceClientService;
import com.reconciliation.service.RapportBoPartenaireExcel;
import com.reconciliation.service.RapportBoPartenaireMailService;
import com.reconciliation.util.RequestContextUtil;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * Rapport BO vs Partenaire au format du modèle A4 : aperçu, PDF et envoi par e-mail
 * (écran /rapport-reconciliation-bo-partenaire, sous-menu « Résultats · Rapport BO vs Partenaire »).
 * Droits : consultation du sous-menu pour l'aperçu / PDF, action « envoyer_rapport » pour l'envoi.
 */
@RestController
@RequestMapping("/api/rapport-bo-partenaire")
public class RapportBoPartenaireController {

    private final RapportBoPartenaireMailService service;
    private final CodeAgenceClientService codesAgences;

    public RapportBoPartenaireController(RapportBoPartenaireMailService service, CodeAgenceClientService codesAgences) {
        this.service = service;
        this.codesAgences = codesAgences;
    }

    /**
     * Noms des clients par code agence (Configuration › Codes agences), pour l'option « Noms des
     * clients » de l'écran : clé = code en majuscules. Lecture seule, avec les droits du rapport.
     */
    @GetMapping("/noms-clients")
    public Map<String, String> nomsClients() {
        return codesAgences.nomsParCode();
    }

    @PostMapping(value = "/apercu", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<?> apercu(@RequestBody RapportBoPartenaireEnvoiRequest body) {
        try {
            String html = service.apercu(body, RequestContextUtil.getUsernameFromRequest());
            return ResponseEntity.ok()
                .contentType(new MediaType(MediaType.TEXT_HTML, StandardCharsets.UTF_8))
                .body(html);
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().contentType(MediaType.TEXT_PLAIN).body(ex.getMessage());
        }
    }

    @PostMapping("/pdf")
    public ResponseEntity<?> pdf(@RequestBody RapportBoPartenaireEnvoiRequest body) {
        try {
            byte[] pdf = service.pdf(body, RequestContextUtil.getUsernameFromRequest());
            return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_PDF)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                    .filename(service.nomFichierPdf(body), StandardCharsets.UTF_8).build().toString())
                .body(pdf);
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("message", ex.getMessage()));
        } catch (IllegalStateException ex) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("message", ex.getMessage()));
        }
    }

    /** Rapport au format Excel « présentation » (Rapport, Synthèse, Infos ; totaux en formules). */
    @PostMapping("/excel")
    public ResponseEntity<?> excel(@RequestBody RapportBoPartenaireEnvoiRequest body) {
        try {
            byte[] xlsx = service.excel(body, RequestContextUtil.getUsernameFromRequest());
            return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(RapportBoPartenaireExcel.MIME))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                    .filename(service.nomFichierExcel(body), StandardCharsets.UTF_8).build().toString())
                .body(xlsx);
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("message", ex.getMessage()));
        } catch (IllegalStateException | java.io.UncheckedIOException ex) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("message", ex.getMessage()));
        }
    }

    @PostMapping("/envoyer")
    public ResponseEntity<?> envoyer(@RequestBody RapportBoPartenaireEnvoiRequest body) {
        try {
            int n = service.envoyer(body, RequestContextUtil.getUsernameFromRequest());
            return ResponseEntity.ok(Map.of("message", "Rapport envoyé", "destinataires", n));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("message", ex.getMessage()));
        } catch (ControleInterneAccessDeniedException ex) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("message", ex.getMessage()));
        } catch (Exception ex) {
            String msg = ex.getMessage() != null ? ex.getMessage() : "Erreur lors de l'envoi du rapport";
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("message", msg));
        }
    }
}

package com.reconciliation.controller;

import com.reconciliation.model.OperationBancaire;
import com.reconciliation.service.OperationBancaireService;
import com.reconciliation.dto.OperationBancaireCreateRequest;
import com.reconciliation.dto.OperationBancaireUpdateRequest;
import com.reconciliation.util.RequestContextUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

@RestController
@RequestMapping("/api/operations-bancaires")
@CrossOrigin(origins = {"http://localhost:4200", "http://172.214.108.8:4200"})
public class OperationBancaireController {
    
    @Autowired
    private OperationBancaireService operationBancaireService;
    @Autowired
    private com.reconciliation.service.OperationBancaireImportService importService;
    @Autowired
    private com.reconciliation.repository.OperationBancaireRepository operationBancaireRepository;
    @Autowired
    private com.reconciliation.service.OperationBancaireAuditService auditService;
    
    
    // Récupérer toutes les opérations bancaires
    @GetMapping
    public ResponseEntity<List<OperationBancaire>> getAllOperationsBancaires() {
        String username = RequestContextUtil.getUsernameFromRequest();
        // Plus de log console par opération : une ligne par opération ralentissait la réponse.
        return ResponseEntity.ok(operationBancaireService.getAllOperationsBancaires(username));
    }

    // Mise à jour en lot des statuts
    @PutMapping("/bulk-statut")
    public ResponseEntity<Integer> bulkUpdateStatut(@RequestBody com.reconciliation.dto.BulkUpdateStatutRequest request) {
        int updated = operationBancaireService.bulkUpdateStatut(request.getIds(), request.getStatut());
        return ResponseEntity.ok(updated);
    }
    
    // Top des utilisateurs : actions par utilisateur et type sur la période (dates incluses, AAAA-MM-JJ)
    @GetMapping("/audit-summary")
    public ResponseEntity<List<com.reconciliation.dto.OperationBancaireAuditStatDto>> getAuditSummary(
            @RequestParam String start, @RequestParam String end) {
        java.time.LocalDate d = java.time.LocalDate.parse(start);
        java.time.LocalDate f = java.time.LocalDate.parse(end);
        return ResponseEntity.ok(auditService.summarize(d.atStartOfDay(), f.plusDays(1).atStartOfDay()));
    }

    // Top des utilisateurs : lignes utiles (OK / validées / clôturées) par utilisateur sur la période
    @GetMapping("/audit-ranking")
    public ResponseEntity<List<com.reconciliation.dto.OperationBancaireAuditStatDto>> getAuditRanking(
            @RequestParam String start, @RequestParam String end) {
        java.time.LocalDate d = java.time.LocalDate.parse(start);
        java.time.LocalDate f = java.time.LocalDate.parse(end);
        return ResponseEntity.ok(auditService.rankUsefulLines(d.atStartOfDay(), f.plusDays(1).atStartOfDay()));
    }

    // Clôture en lot : traitement « Niveau Group » → « Terminé » (statut inchangé)
    @PutMapping("/bulk-cloture")
    public ResponseEntity<Integer> bulkCloturer(@RequestBody com.reconciliation.dto.BulkUpdateStatutRequest request) {
        return ResponseEntity.ok(operationBancaireService.bulkCloturer(request.getIds()));
    }

    @Autowired
    private com.reconciliation.service.EmailService emailService;

    private static final java.util.regex.Pattern EMAIL_PATTERN =
            java.util.regex.Pattern.compile("^[^@\\s,;]+@[^@\\s,;]+\\.[^@\\s,;]+$");
    private static final int EMAIL_MAX_DESTINATAIRES = 30;
    private static final int EMAIL_MAX_DETAILS = 4000;

    /** Notification e-mail de la réconciliation bancaire : passage à OK, validation ou clôture. */
    public static class ReconciliationBancaireEmailRequest {
        public String evenement;
        public String pays;
        public String banque;
        public Integer nombre;
        public String details;
        public List<String> destinataires;
        public List<String> copie;
    }

    @Autowired
    private com.reconciliation.service.TicketEmailService ticketEmailService;

    @Autowired
    private com.reconciliation.service.GroupeMailingService groupeMailingService;

    /** E-mail proposé après la saisie d'un ID ticket : opération bancaire en suspens. */
    @PostMapping("/send-ticket-email")
    public ResponseEntity<java.util.Map<String, Object>> sendTicketEmail(
            @RequestBody com.reconciliation.service.TicketEmailService.TicketEmailRequest request) {
        com.reconciliation.service.TicketEmailService.Result result = ticketEmailService.send(
                request, RequestContextUtil.getUsernameFromRequest(), "Opération bancaire en suspens");
        return ResponseEntity.status(result.status()).body(result.body());
    }

    @PostMapping("/send-reconciliation-email")
    public ResponseEntity<java.util.Map<String, Object>> sendReconciliationEmail(
            @RequestBody ReconciliationBancaireEmailRequest request) {
        String username = RequestContextUtil.getUsernameFromRequest();
        if (username == null || username.isBlank()) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(java.util.Map.of("message", "Non authentifié"));
        }
        String evenement = request.evenement == null ? "" : request.evenement.trim().toUpperCase();
        String libelle;
        switch (evenement) {
            case "OK": libelle = "Réconciliation bancaire OK"; break;
            case "VALIDE": libelle = "Réconciliation bancaire validée"; break;
            case "CLOTURE": libelle = "Réconciliation bancaire clôturée"; break;
            default:
                return ResponseEntity.badRequest().body(java.util.Map.of("message", "Événement inconnu"));
        }
        java.util.Set<String> recipients = new java.util.LinkedHashSet<>();
        for (List<String> list : java.util.Arrays.asList(request.destinataires, request.copie)) {
            if (list == null) continue;
            // Groupes de diffusion (« groupe:<id> ») remplacés par les adresses de leurs membres
            for (String mail : groupeMailingService.developper(list)) {
                if (mail != null && EMAIL_PATTERN.matcher(mail.trim()).matches()) {
                    recipients.add(mail.trim());
                }
            }
        }
        if (recipients.isEmpty()) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "Aucun destinataire valide"));
        }
        if (recipients.size() > EMAIL_MAX_DESTINATAIRES) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "Trop de destinataires"));
        }
        String pays = texteCourt(request.pays);
        String banque = texteCourt(request.banque);
        String details = request.details == null ? "" : request.details.trim();
        if (details.length() > EMAIL_MAX_DETAILS) {
            details = details.substring(0, EMAIL_MAX_DETAILS);
        }
        String subject = libelle + (pays.isEmpty() ? "" : " - " + pays) + (banque.isEmpty() ? "" : " - " + banque);
        StringBuilder body = new StringBuilder("Bonjour,\n\n")
                .append(libelle).append(".\n\nDétails :\n-------------------\n")
                .append("Pays : ").append(pays.isEmpty() ? "-" : pays).append('\n')
                .append("Banque : ").append(banque.isEmpty() ? "-" : banque).append('\n');
        if (request.nombre != null) {
            body.append("Nombre de lignes : ").append(request.nombre).append('\n');
        }
        if (!details.isEmpty()) {
            body.append('\n').append(details).append('\n');
        }
        body.append("\nDate : ").append(LocalDateTime.now().toString().replace('T', ' ').substring(0, 19))
                .append("\nPar : ").append(username)
                .append("\n\nCordialement,\nL'équipe de réconciliation");

        int envoyes = 0;
        for (String recipient : recipients) {
            try {
                emailService.sendControleInterneCommentEmail(recipient, subject, body.toString());
                envoyes++;
            } catch (Exception ignored) {
                // L'échec est journalisé par EmailService ; on poursuit avec les autres destinataires
            }
        }
        if (envoyes == 0) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(java.util.Map.of("message", "Aucun e-mail n'a pu être envoyé", "envoyes", 0));
        }
        return ResponseEntity.ok(java.util.Map.of("envoyes", envoyes, "total", recipients.size()));
    }

    /** Valeur d'en-tête : une seule ligne, longueur bornée (évite l'injection dans l'objet du mail). */
    private static String texteCourt(String value) {
        if (value == null) return "";
        String v = value.replaceAll("[\\r\\n\\t]+", " ").trim();
        return v.length() > 120 ? v.substring(0, 120) : v;
    }

    // Historique des actions d'une opération (utilisateur, date, détail)
    @GetMapping("/{id}/audit-history")
    public ResponseEntity<List<com.reconciliation.dto.OperationBancaireAuditDto>> getAuditHistory(@PathVariable Long id) {
        return ResponseEntity.ok(auditService.listHistory(id));
    }

    // Récupérer une opération bancaire par ID
    @GetMapping("/{id}")
    public ResponseEntity<OperationBancaire> getOperationBancaireById(@PathVariable Long id) {
        Optional<OperationBancaire> operation = operationBancaireService.getOperationBancaireById(id);
        return operation.map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }
    
    // Récupérer les opérations bancaires par pays
    @GetMapping("/pays/{pays}")
    public ResponseEntity<List<OperationBancaire>> getOperationsBancairesByPays(@PathVariable String pays) {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<OperationBancaire> operations = operationBancaireService.getOperationsBancairesByPays(pays, username);
        return ResponseEntity.ok(operations);
    }
    
    // Récupérer les opérations bancaires par agence
    @GetMapping("/agence/{agence}")
    public ResponseEntity<List<OperationBancaire>> getOperationsBancairesByAgence(@PathVariable String agence) {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<OperationBancaire> operations = operationBancaireService.getOperationsBancairesByAgence(agence, username);
        return ResponseEntity.ok(operations);
    }
    
    // Récupérer les opérations bancaires par statut
    @GetMapping("/statut/{statut}")
    public ResponseEntity<List<OperationBancaire>> getOperationsBancairesByStatut(@PathVariable String statut) {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<OperationBancaire> operations = operationBancaireService.getOperationsBancairesByStatut(statut, username);
        return ResponseEntity.ok(operations);
    }
    
    // Récupérer les opérations bancaires par plage de dates
    @GetMapping("/date-range")
    public ResponseEntity<List<OperationBancaire>> getOperationsBancairesByDateRange(
            @RequestParam String dateDebut,
            @RequestParam String dateFin) {
        String username = RequestContextUtil.getUsernameFromRequest();
        LocalDateTime debut = LocalDateTime.parse(dateDebut);
        LocalDateTime fin = LocalDateTime.parse(dateFin);
        List<OperationBancaire> operations = operationBancaireService.getOperationsBancairesByDateRange(debut, fin, username);
        return ResponseEntity.ok(operations);
    }
    
    // Filtrer les opérations bancaires
    @GetMapping("/filter")
    public ResponseEntity<List<OperationBancaire>> filterOperationsBancaires(
            @RequestParam(required = false) String pays,
            @RequestParam(required = false) String codePays,
            @RequestParam(required = false) String mois,
            @RequestParam(required = false) String agence,
            @RequestParam(required = false) String typeOperation,
            @RequestParam(required = false) String statut,
            @RequestParam(required = false) String dateDebut,
            @RequestParam(required = false) String dateFin,
            @RequestParam(required = false) String reference) {
        
        String username = RequestContextUtil.getUsernameFromRequest();
        
        LocalDateTime debut = null;
        LocalDateTime fin = null;
        
        if (dateDebut != null && !dateDebut.isEmpty()) {
            debut = LocalDateTime.parse(dateDebut);
        }
        if (dateFin != null && !dateFin.isEmpty()) {
            fin = LocalDateTime.parse(dateFin);
        }
        
        List<OperationBancaire> operations = operationBancaireService.filterOperationsBancaires(
                pays, codePays, mois, agence, typeOperation, statut, debut, fin, reference, username);
        return ResponseEntity.ok(operations);
    }
    
    // Créer une nouvelle opération bancaire
    @PostMapping
    public ResponseEntity<OperationBancaire> createOperationBancaire(@RequestBody OperationBancaireCreateRequest request) {
        try {
            OperationBancaire operation = operationBancaireService.createOperationBancaire(request);
            return ResponseEntity.status(HttpStatus.CREATED).body(operation);
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).build();
        }
    }
    
    // Mettre à jour une opération bancaire
    @PutMapping("/{id}")
    public ResponseEntity<OperationBancaire> updateOperationBancaire(
            @PathVariable Long id,
            @RequestBody OperationBancaireUpdateRequest request) {
        try {
            var auth = org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication();
            boolean admin = auth != null && auth.getAuthorities().stream()
                    .anyMatch(a -> "ROLE_ADMIN".equals(a.getAuthority()));
            OperationBancaire operation = operationBancaireService.updateOperationBancaire(id, request, admin);
            return ResponseEntity.ok(operation);
        } catch (org.springframework.security.access.AccessDeniedException e) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).build();
        }
    }
    
    // Supprimer une opération bancaire
    @DeleteMapping("/{id}")
    public ResponseEntity<Boolean> deleteOperationBancaire(@PathVariable Long id) {
        boolean deleted = operationBancaireService.deleteOperationBancaire(id);
        if (deleted) {
            return ResponseEntity.ok(true);
        }
        return ResponseEntity.notFound().build();
    }
    
    // Récupérer les opérations bancaires récentes
    @GetMapping("/recent")
    public ResponseEntity<List<OperationBancaire>> getRecentOperationsBancaires(
            @RequestParam(defaultValue = "10") int limit) {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<OperationBancaire> operations = operationBancaireService.getAllOperationsBancaires(username);
        if (operations.size() > limit) {
            operations = operations.subList(0, limit);
        }
        return ResponseEntity.ok(operations);
    }
    
    // Récupérer la liste des pays distincts
    @GetMapping("/pays/list")
    public ResponseEntity<List<String>> getDistinctPays() {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<String> pays = operationBancaireService.getDistinctPays(username);
        return ResponseEntity.ok(pays);
    }
    
    // Récupérer la liste des agences distinctes
    @GetMapping("/agence/list")
    public ResponseEntity<List<String>> getDistinctAgences() {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<String> agences = operationBancaireService.getDistinctAgences(username);
        return ResponseEntity.ok(agences);
    }
    
    // Récupérer la liste des types d'opération distincts
    @GetMapping("/type-operation/list")
    public ResponseEntity<List<String>> getDistinctTypesOperation() {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<String> types = operationBancaireService.getDistinctTypesOperation(username);
        return ResponseEntity.ok(types);
    }

    // Récupérer la liste des banques (colonne bo) déjà présentes
    @GetMapping("/bo/list")
    public ResponseEntity<List<String>> getDistinctBanques(
            @RequestParam(value = "pays", required = false) List<String> pays) {
        return ResponseEntity.ok(operationBancaireService.getDistinctBanques(pays));
    }

    // Mettre à jour le recon_status (OK/KO)
    @PutMapping("/{id}/recon-status")
    public ResponseEntity<?> updateReconStatus(@PathVariable Long id, @RequestParam("status") String status) {
        return operationBancaireService.updateReconStatus(id, status)
                ? ResponseEntity.ok().build()
                : ResponseEntity.notFound().build();
    }
    // Import Excel/CSV d'opérations bancaires
    @Autowired
    private com.reconciliation.service.OperationBancaireCheckService checkService;

    /**
     * Check des opérations d'un type : compensation (suivi compense) ou contrôle relevé.
     * Plage de dates optionnelle (yyyy-MM-dd, bornes incluses) sur la date de l'opération.
     */
    @GetMapping("/check")
    public ResponseEntity<?> check(@RequestParam("type") String type,
                                   @RequestParam(value = "dateDebut", required = false) String dateDebut,
                                   @RequestParam(value = "dateFin", required = false) String dateFin) {
        java.time.LocalDate debut;
        java.time.LocalDate fin;
        try {
            debut = dateDebut == null || dateDebut.isBlank() ? null : java.time.LocalDate.parse(dateDebut.trim());
            fin = dateFin == null || dateFin.isBlank() ? null : java.time.LocalDate.parse(dateFin.trim());
        } catch (java.time.format.DateTimeParseException e) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "Date invalide (format attendu : yyyy-MM-dd)"));
        }
        if (debut != null && fin != null && fin.isBefore(debut)) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "La date de fin précède la date de début"));
        }
        // Cloisonnement : seules les données des pays visibles de l'utilisateur (null = tous les pays).
        return ResponseEntity.ok(checkService.check(type, debut, fin, paysVisiblesUtilisateur()));
    }

    /** Validation des seules correspondances de compensation : banque et référence reportées. */
    @PostMapping("/check/apply")
    public ResponseEntity<java.util.Map<String, Object>> applyCheck(
            @RequestBody List<com.reconciliation.service.OperationBancaireCheckService.ApplyItem> items) {
        int updated = checkService.apply(items, paysVisiblesUtilisateur());
        return ResponseEntity.ok(java.util.Map.of("updated", updated));
    }

    @PostMapping(value = "/upload", consumes = {"multipart/form-data"})
    public ResponseEntity<java.util.Map<String, Object>> upload(
            @RequestParam("file") MultipartFile file,
            // Décision sur les doublons (2e envoi après le pop-up) : lignes à charger quand même
            @RequestParam(value = "decisionDoublons", required = false) Boolean decisionDoublons,
            @RequestParam(value = "doublonsAcceptes", required = false) String doublonsAcceptes) {
        try {
            var res = importService.importFile(file,
                    com.reconciliation.dto.DoublonImportLigne.parseDecision(decisionDoublons, doublonsAcceptes));
            java.util.Map<String, Object> payload = new java.util.HashMap<>();
            payload.put("totalRead", res.totalRead);
            payload.put("saved", res.saved);
            payload.put("duplicatesIgnored", res.duplicatesIgnored);
            payload.put("errors", res.errors);
            payload.put("doublonsEnAttente", res.doublonsEnAttente);
            payload.put("doublons", res.doublonsEnAttente ? res.doublons : java.util.List.of());
            return ResponseEntity.ok(payload);
        } catch (Exception e) {
            String message = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
            System.err.println("❌ Échec de l'import des opérations bancaires : " + message);
            java.util.Map<String, Object> payload = new java.util.HashMap<>();
            payload.put("error", message);
            payload.put("message", "Import des opérations bancaires échoué : " + message);
            return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(payload);
        }
    }

    // Télécharger le modèle Excel à utiliser
    @GetMapping(value = "/template", produces = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    public ResponseEntity<byte[]> downloadTemplate(@RequestParam(required = false, defaultValue = "operation") String fileType) {
        try {
            byte[] bytes = importService.generateTemplate(fileType);
            return ResponseEntity.ok()
                    .header(org.springframework.http.HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=modele-operations-bancaires.xlsx")
                    .body(bytes);
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).build();
        }
    }

    @Autowired
    private com.reconciliation.service.PaysFilterService paysFilterService;

    /**
     * Pays visibles de l'utilisateur connecté (codes) ; null = tous les pays (GNL / admin).
     * Sans utilisateur identifié : aucun pays (fail-closed).
     */
    private List<String> paysVisiblesUtilisateur() {
        String username = RequestContextUtil.getUsernameFromRequest();
        if (username == null || username.isBlank()) return java.util.List.of();
        return paysFilterService.getAllowedPaysCodes(username);
    }
}


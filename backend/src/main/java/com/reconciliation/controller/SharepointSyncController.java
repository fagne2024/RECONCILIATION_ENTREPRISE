package com.reconciliation.controller;

import com.reconciliation.entity.SharepointSyncRunEntity;
import com.reconciliation.entity.SharepointSyncSourceEntity;
import com.reconciliation.service.sharepoint.GraphClient;
import com.reconciliation.service.sharepoint.SharepointOpGu1Service;
import com.reconciliation.service.sharepoint.SharepointSyncService;
import com.reconciliation.service.sharepoint.SharepointTaches;
import com.reconciliation.service.sharepoint.SharepointSyncService.ConfigRequest;
import com.reconciliation.service.sharepoint.SharepointSyncService.ConfigView;
import com.reconciliation.service.sharepoint.SharepointSyncService.SourceRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.function.Supplier;

/**
 * Configuration &gt; Synchronisation SharePoint : connexion Microsoft Graph, heures du job,
 * liens SharePoint scannés, lancement manuel et historique. Les lignes sont chargées dans le
 * suivi des compenses OP (module BANQUE, voir ApiModuleMapping). Réservé aux administrateurs
 * de l'entreprise.
 *
 * <p>Tests et lancements manuels s'exécutent en arrière-plan ({@link SharepointTaches}) : la
 * réponse (202) porte la tâche, suivie par {@code GET /taches/{id}} jusqu'à son bilan.</p>
 */
@RestController
@RequestMapping("/api/configuration/sharepoint-sync")
@PreAuthorize("hasRole('ADMIN')")
public class SharepointSyncController {

    private final SharepointSyncService service;
    private final SharepointOpGu1Service opgu1;
    private final com.reconciliation.service.sharepoint.OpGu1MailNotifier mailNotifier;
    private final SharepointTaches taches;

    public SharepointSyncController(SharepointSyncService service, SharepointOpGu1Service opgu1,
                                    com.reconciliation.service.sharepoint.OpGu1MailNotifier mailNotifier,
                                    SharepointTaches taches) {
        this.mailNotifier = mailNotifier;
        this.service = service;
        this.opgu1 = opgu1;
        this.taches = taches;
    }

    @GetMapping
    public ConfigView getConfig() {
        return service.getConfig();
    }

    @PutMapping
    public ResponseEntity<?> saveConfig(@RequestBody ConfigRequest req) {
        return handle(() -> service.saveConfig(req, currentUser()));
    }

    @PostMapping("/test-connexion")
    public ResponseEntity<?> testConnexion() {
        return handle(() -> {
            service.testConnexion();
            return Map.of("message", "Connexion Microsoft réussie.");
        });
    }

    @GetMapping("/sources")
    public List<SharepointSyncSourceEntity> listSources() {
        return service.listSources();
    }

    @PostMapping("/sources")
    public ResponseEntity<?> createSource(@RequestBody SourceRequest req) {
        return handle(() -> service.createSource(req), HttpStatus.CREATED);
    }

    @PutMapping("/sources/{id}")
    public ResponseEntity<?> updateSource(@PathVariable Long id, @RequestBody SourceRequest req) {
        return handle(() -> service.updateSource(id, req));
    }

    @DeleteMapping("/sources/{id}")
    public ResponseEntity<?> deleteSource(@PathVariable Long id) {
        return handle(() -> {
            service.deleteSource(id);
            return Map.of("deleted", true);
        });
    }

    @PostMapping("/sources/{id}/reset-curseur")
    public ResponseEntity<?> resetCursor(@PathVariable Long id) {
        return handle(() -> service.resetCursor(id));
    }

    /** Test à blanc : dernier fichier trouvé et lignes qui seraient chargées. */
    @PostMapping("/sources/{id}/tester")
    public ResponseEntity<?> testSource(@PathVariable Long id,
                                        @RequestParam(required = false) @org.springframework.format.annotation.DateTimeFormat(iso = org.springframework.format.annotation.DateTimeFormat.ISO.DATE) LocalDate date) {
        return handle(() -> service.lancerTest(id, date, currentUser()), HttpStatus.ACCEPTED);
    }

    /** Lancement manuel d'un lien ; {@code date} (aaaa-mm-jj) = jour antérieur à traiter, sinon curseur normal. */
    @PostMapping("/sources/{id}/executer")
    public ResponseEntity<?> runSource(@PathVariable Long id,
                                       @RequestParam(required = false) @org.springframework.format.annotation.DateTimeFormat(iso = org.springframework.format.annotation.DateTimeFormat.ISO.DATE) LocalDate date) {
        return handle(() -> service.lancerExecution(id, currentUser(), date), HttpStatus.ACCEPTED);
    }

    /** Lance tous les liens actifs (même option {@code date}). */
    @PostMapping("/executer")
    public ResponseEntity<?> runAll(@RequestParam(required = false) @org.springframework.format.annotation.DateTimeFormat(iso = org.springframework.format.annotation.DateTimeFormat.ISO.DATE) LocalDate date) {
        return handle(() -> service.lancerExecution(null, currentUser(), date), HttpStatus.ACCEPTED);
    }

    @GetMapping("/historique")
    public List<SharepointSyncRunEntity> history() {
        return service.history();
    }

    /** Tâches SharePoint récentes de l'entreprise (en file, en cours, terminées), sans leur bilan. */
    @GetMapping("/taches")
    public List<SharepointTaches.Vue> tasks() {
        return taches.liste();
    }

    /** État d'une tâche ; une fois terminée, {@code resultat} porte le bilan (ou {@code erreur} l'échec). */
    @GetMapping("/taches/{id}")
    public ResponseEntity<?> task(@PathVariable String id) {
        return handle(() -> taches.vue(id));
    }

    // ============================================ Onglets de chargement (OP GU1 et copies)

    /** Onglets de chargement de l'entreprise (OP GU1 et ses copies). */
    @GetMapping("/opgu1")
    public List<SharepointOpGu1Service.ConfigView> opGu1Configs() {
        return opgu1.list();
    }

    @PostMapping("/opgu1")
    public ResponseEntity<?> createOpGu1(@RequestBody SharepointOpGu1Service.ConfigRequest req) {
        return handle(() -> opgu1.create(req, currentUser()), HttpStatus.CREATED);
    }

    @PutMapping("/opgu1/{id}")
    public ResponseEntity<?> updateOpGu1(@PathVariable Long id, @RequestBody SharepointOpGu1Service.ConfigRequest req) {
        return handle(() -> opgu1.update(id, req, currentUser()));
    }

    /** Duplique un onglet (copie désactivée) pour l'utiliser avec un autre modèle. */
    @PostMapping("/opgu1/{id}/dupliquer")
    public ResponseEntity<?> duplicateOpGu1(@PathVariable Long id) {
        return handle(() -> opgu1.duplicate(id, currentUser()), HttpStatus.CREATED);
    }

    /** Crée les onglets par défaut du groupe « Modèles transaction » (TRXGU1, USSDGU1, PARTENAIRE) absents. */
    @PostMapping("/opgu1/transaction-defauts")
    public ResponseEntity<?> createTransactionDefaults() {
        return handle(() -> opgu1.createTransactionDefaults(currentUser()), HttpStatus.CREATED);
    }

    @DeleteMapping("/opgu1/{id}")
    public ResponseEntity<?> deleteOpGu1(@PathVariable Long id) {
        return handle(() -> {
            opgu1.delete(id);
            return Map.of("deleted", id);
        });
    }

    /** Modèles de traitement automatique proposés (modèle OPGU1 marqué par défaut). */
    /** Profils proposés comme destinataires du mail après chargement. */
    @GetMapping("/opgu1/profils")
    public List<com.reconciliation.service.sharepoint.OpGu1MailNotifier.ProfilOption> opGu1Profils() {
        return mailNotifier.profils();
    }

    @GetMapping("/opgu1/modeles")
    public List<SharepointOpGu1Service.ModelOption> opGu1Models() {
        return opgu1.listModels();
    }

    /** Test à blanc : fichiers du jour par pays et lignes retenues par le modèle, rien n'est chargé. */
    @PostMapping("/opgu1/{id}/tester")
    public ResponseEntity<?> testOpGu1(@PathVariable Long id,
                                       @RequestParam(required = false) @org.springframework.format.annotation.DateTimeFormat(iso = org.springframework.format.annotation.DateTimeFormat.ISO.DATE) LocalDate date) {
        return handle(() -> opgu1.lancerTest(id, date, currentUser()), HttpStatus.ACCEPTED);
    }

    /** Traite les fichiers du jour des pays pas encore chargés (opérations bancaires ou dossier surveillé). */
    @PostMapping("/opgu1/{id}/executer")
    public ResponseEntity<?> runOpGu1(@PathVariable Long id,
                                      @RequestParam(required = false) @org.springframework.format.annotation.DateTimeFormat(iso = org.springframework.format.annotation.DateTimeFormat.ISO.DATE) LocalDate date) {
        return handle(() -> opgu1.lancerExecution(id, currentUser(), date), HttpStatus.ACCEPTED);
    }

    @GetMapping("/opgu1/{id}/historique")
    public ResponseEntity<?> opGu1History(@PathVariable Long id) {
        return handle(() -> opgu1.history(id));
    }

    /** Jours déjà chargés de l'onglet (marqueurs qui empêchent de retraiter un pays pour un jour). */
    @GetMapping("/opgu1/{id}/chargements")
    public ResponseEntity<?> opGu1Chargements(@PathVariable Long id) {
        return handle(() -> opgu1.chargements(id));
    }

    /** Supprime des marqueurs « déjà chargé » : ces jours seront retraités au prochain lancement. */
    @DeleteMapping("/opgu1/{id}/chargements")
    public ResponseEntity<?> deleteOpGu1Chargements(@PathVariable Long id, @RequestParam("ids") List<Long> ids) {
        return handle(() -> Map.of("deleted", opgu1.supprimerChargements(id, ids, currentUser())));
    }

    private ResponseEntity<?> handle(Supplier<?> action) {
        return handle(action, HttpStatus.OK);
    }

    private ResponseEntity<?> handle(Supplier<?> action, HttpStatus okStatus) {
        try {
            return ResponseEntity.status(okStatus).body(action.get());
        } catch (NoSuchElementException e) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", e.getMessage()));
        } catch (IllegalArgumentException | GraphClient.GraphException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", e.getMessage()));
        }
    }

    private static String currentUser() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        return auth == null ? null : auth.getName();
    }
}

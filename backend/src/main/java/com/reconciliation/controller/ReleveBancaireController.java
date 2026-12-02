package com.reconciliation.controller;

import com.reconciliation.service.ReleveBancaireImportService;
import com.reconciliation.repository.ReleveBancaireRepository;
import com.reconciliation.service.PaysFilterService;
import com.reconciliation.util.RequestContextUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.bind.annotation.RequestMethod;

import java.util.List;
import java.util.ArrayList;

@RestController
@RequestMapping("/api/releve-bancaire")
@CrossOrigin(origins = {"http://localhost:4200", "http://localhost:3000", "http://172.214.108.8:4200"}, allowedHeaders = "*", methods = {RequestMethod.GET, RequestMethod.POST, RequestMethod.PUT, RequestMethod.OPTIONS}, allowCredentials = "true")
public class ReleveBancaireController {

    @Autowired
    private ReleveBancaireImportService importService;
    @Autowired
    private ReleveBancaireRepository repository;
    @Autowired
    private PaysFilterService paysFilterService;
    @Autowired
    private com.reconciliation.service.BanquePaysScopeService paysScope;

    /** Ligne absente ou hors des pays autorisés de l'utilisateur : traitée comme introuvable. */
    private java.util.Optional<com.reconciliation.entity.ReleveBancaireEntity> findVisible(Long id) {
        return repository.findById(id).filter(paysScope::isReleveVisible);
    }

    private static ResponseEntity<?> paysNonAutorise() {
        return ResponseEntity.status(org.springframework.http.HttpStatus.FORBIDDEN)
                .body(java.util.Map.of("message", "Ce pays ne fait pas partie de vos pays autorisés."));
    }

    @PostMapping(value = "/upload", consumes = {"multipart/form-data"})
    public ResponseEntity<java.util.Map<String, Object>> upload(
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "numeroCompte", required = false) String defaultNumeroCompte,
            @RequestParam(value = "nomCompte", required = false) String defaultNomCompte,
            @RequestParam(value = "banque", required = false) String defaultBanque,
            @RequestParam(value = "pays", required = false) String defaultPays,
            // Décision sur les doublons (2e envoi après le pop-up) : lignes à charger quand même
            @RequestParam(value = "decisionDoublons", required = false) Boolean decisionDoublons,
            @RequestParam(value = "doublonsAcceptes", required = false) String doublonsAcceptes) {
        try {
            var result = importService.parseFileWithAlerts(file);
            // Valeurs saisies par l'utilisateur pour les colonnes absentes ou vides du fichier
            for (var row : result.rows) {
                if ((row.numeroCompte == null || row.numeroCompte.isBlank())
                        && defaultNumeroCompte != null && !defaultNumeroCompte.isBlank()) {
                    row.numeroCompte = defaultNumeroCompte.trim();
                }
                if ((row.nomCompte == null || row.nomCompte.isBlank())
                        && defaultNomCompte != null && !defaultNomCompte.isBlank()) {
                    row.nomCompte = defaultNomCompte.trim();
                }
                if ((row.banque == null || row.banque.isBlank())
                        && defaultBanque != null && !defaultBanque.isBlank()) {
                    row.banque = defaultBanque.trim();
                }
                if ((row.pays == null || row.pays.isBlank())
                        && defaultPays != null && !defaultPays.isBlank()) {
                    row.pays = defaultPays.trim();
                }
            }
            String batchId = java.util.UUID.randomUUID().toString();
            var entities = importService.toEntities(result.rows, file.getOriginalFilename());

            // Champs obligatoires absents : rien n'est enregistré, le client demande les valeurs manquantes
            java.util.List<String> missing = new java.util.ArrayList<>();
            if (entities.stream().anyMatch(e -> e.getNumeroCompte() == null || e.getNumeroCompte().isBlank())) {
                missing.add("numeroCompte");
            }
            if (entities.stream().anyMatch(e -> e.getNomCompte() == null || e.getNomCompte().isBlank())) {
                missing.add("nomCompte");
            }
            if (entities.stream().anyMatch(e -> e.getBanque() == null || e.getBanque().isBlank())) {
                missing.add("banque");
            }
            if (entities.stream().anyMatch(e -> e.getPays() == null || e.getPays().isBlank())) {
                missing.add("pays");
            }
            if (!missing.isEmpty()) {
                java.util.Map<String, Object> body = new java.util.HashMap<>();
                body.put("missingFields", missing);
                body.put("totalRead", result.totalRead);
                body.put("message", "Colonnes manquantes ou vides dans le fichier : " + String.join(", ", missing));
                return ResponseEntity.unprocessableEntity().body(body);
            }

            // Doublons : lignes déjà présentes en base, soumises à la décision de l'utilisateur.
            // Le numéro de ligne est la position (1, 2, …) dans les lignes lues du fichier.
            var motifs = ReleveBancaireImportService.detecterDoublons(entities, repository);
            var acceptes = com.reconciliation.dto.DoublonImportLigne.parseDecision(decisionDoublons, doublonsAcceptes);
            if (acceptes == null && !motifs.isEmpty()) {
                java.util.List<com.reconciliation.dto.DoublonImportLigne> doublons = new java.util.ArrayList<>();
                for (var m : motifs.entrySet()) {
                    var e = entities.get(m.getKey());
                    doublons.add(new com.reconciliation.dto.DoublonImportLigne(m.getKey() + 1, m.getValue())
                            .put("numeroCompte", e.getNumeroCompte())
                            .put("dateComptable", e.getDateComptable())
                            .put("dateValeur", e.getDateValeur())
                            .put("libelle", e.getLibelle())
                            .put("montant", e.getMontant())
                            .put("banque", e.getBanque()));
                }
                java.util.Map<String, Object> body = new java.util.HashMap<>();
                body.put("doublonsEnAttente", true);
                body.put("doublons", doublons);
                body.put("count", 0);
                body.put("totalRead", result.totalRead);
                body.put("duplicatesIgnored", 0);
                body.put("rows", java.util.List.of());
                body.put("unmappedHeaders", result.unmappedHeaders);
                return ResponseEntity.ok(body);
            }
            java.util.List<com.reconciliation.entity.ReleveBancaireEntity> toInsert = new java.util.ArrayList<>();
            java.util.List<com.reconciliation.dto.ReleveBancaireRow> rowsInsert = new java.util.ArrayList<>();
            int rejetes = 0;
            for (int i = 0; i < entities.size(); i++) {
                if (motifs.containsKey(i) && (acceptes == null || !acceptes.contains(i + 1))) {
                    rejetes++;
                    continue;
                }
                var e = entities.get(i);
                e.setBatchId(batchId);
                toInsert.add(e);
                if (i < result.rows.size()) rowsInsert.add(result.rows.get(i));
            }
            int saved = 0;
            if (!toInsert.isEmpty()) {
                repository.saveAll(toInsert);
                saved = toInsert.size();
            }

            java.util.Map<String, Object> payload = new java.util.HashMap<>();
            payload.put("batchId", batchId);
            // Retourner les lignes analysées (pour l'aperçu), mais compter seulement celles insérées
            payload.put("rows", rowsInsert);
            payload.put("count", saved);
            payload.put("totalRead", result.totalRead);
            payload.put("duplicatesIgnored", rejetes);
            payload.put("doublonsEnAttente", false);
            payload.put("unmappedHeaders", result.unmappedHeaders);
            return ResponseEntity.ok(payload);
        } catch (Exception e) {
            return ResponseEntity.badRequest().build();
        }
    }

    /**
     * Code pays d'une ligne : colonne pays si c'est un code, sinon (anciennes lignes)
     * 2 derniers caractères de la banque.
     */
    private static String countryCodeOf(com.reconciliation.entity.ReleveBancaireEntity e) {
        return countryCodeOf(e.getPays(), e.getBanque());
    }

    private static String countryCodeOf(String p, String b) {
        if (p != null && !p.isBlank() && p.trim().length() <= 3) {
            return p.trim().toUpperCase();
        }
        if (b == null) return null;
        String trimmed = b.trim();
        if (trimmed.length() < 2) return null;
        return trimmed.substring(trimmed.length() - 2).toUpperCase();
    }

    /**
     * Comptes déjà connus dans les relevés (pays, banque, numéro et nom de compte), limités aux pays
     * autorisés de l'utilisateur : alimente les listes déroulantes du pop-up « Informations manquantes ».
     * Une valeur saisie puis importée apparaît donc à la prochaine saisie.
     */
    @GetMapping("/comptes-connus")
    public ResponseEntity<List<java.util.Map<String, String>>> comptesConnus() {
        String username = RequestContextUtil.getUsernameFromRequest();
        List<String> allowedCountries = (username != null && !username.isEmpty())
                ? paysFilterService.getAllowedPaysCodes(username)
                : null;
        if (allowedCountries != null && allowedCountries.isEmpty()) {
            return ResponseEntity.ok(new ArrayList<>());
        }
        java.util.Set<String> vus = new java.util.HashSet<>();
        List<java.util.Map<String, String>> out = new ArrayList<>();
        for (Object[] r : repository.findDistinctComptes()) {
            String pays = trimToEmpty(r[0]);
            String banque = trimToEmpty(r[1]);
            String numeroCompte = trimToEmpty(r[2]);
            String nomCompte = trimToEmpty(r[3]);
            if (numeroCompte.isEmpty() && nomCompte.isEmpty() && banque.isEmpty()) continue;
            String code = countryCodeOf(pays.isEmpty() ? null : pays, banque.isEmpty() ? null : banque);
            if (allowedCountries != null && (code == null || !allowedCountries.contains(code))) continue;
            String paysAffiche = pays.isEmpty() ? (code == null ? "" : code) : pays;
            if (!vus.add(paysAffiche.toUpperCase() + "|" + banque + "|" + numeroCompte + "|" + nomCompte)) continue;
            java.util.Map<String, String> m = new java.util.HashMap<>();
            m.put("pays", paysAffiche);
            m.put("banque", banque);
            m.put("numeroCompte", numeroCompte);
            m.put("nomCompte", nomCompte);
            out.add(m);
        }
        return ResponseEntity.ok(out);
    }

    private static String trimToEmpty(Object o) {
        return o == null ? "" : o.toString().trim();
    }

    @GetMapping("/list")
    public ResponseEntity<List<com.reconciliation.entity.ReleveBancaireEntity>> list(
            @RequestParam(value = "batchId", required = false) String batchId,
            @RequestParam(value = "numeroCompte", required = false) String numeroCompte,
            @RequestParam(value = "banque", required = false) String banque,
            @RequestParam(value = "pays", required = false) String pays,
            @RequestParam(value = "devise", required = false) String devise,
            @RequestParam(value = "reconStatus", required = false) String reconStatus,
            @RequestParam(value = "libelleContains", required = false) String libelleContains,
            @RequestParam(value = "dateDebut", required = false) String dateDebut,
            @RequestParam(value = "dateFin", required = false) String dateFin,
            @RequestParam(value = "dateField", required = false, defaultValue = "comptable") String dateField,
            @RequestParam(value = "montantMin", required = false) Double montantMin,
            @RequestParam(value = "montantMax", required = false) Double montantMax
    ) {
        // Cloisonnement par pays : seules les lignes des pays autorisés de l'utilisateur
        // (pays de la ligne en code ou en nom, sinon suffixe du nom de banque ; inconnu = masqué).
        com.reconciliation.service.BanquePaysScopeService.Scope scope = paysScope.currentScope();
        if (scope.none()) {
            return ResponseEntity.ok(new ArrayList<>());
        }
        java.util.stream.Stream<com.reconciliation.entity.ReleveBancaireEntity> stream = repository.findAll().stream();
        if (!scope.all()) {
            stream = stream.filter(e -> scope.visible(
                    com.reconciliation.service.BanquePaysScopeService.paysReleve(e.getPays(), e.getBanque(), scope.codeParNom())));
        }

        if (batchId != null && !batchId.isBlank()) {
            stream = stream.filter(e -> batchId.equals(e.getBatchId()));
        }
        if (numeroCompte != null && !numeroCompte.isBlank()) {
            String nc = numeroCompte.trim();
            stream = stream.filter(e -> e.getNumeroCompte() != null && e.getNumeroCompte().contains(nc));
        }
        if (banque != null && !banque.isBlank()) {
            String bq = banque.trim().toLowerCase();
            stream = stream.filter(e -> e.getBanque() != null && e.getBanque().toLowerCase().contains(bq));
        }
        if (pays != null && !pays.isBlank()) {
            String target = pays.trim().toUpperCase();
            stream = stream.filter(e -> target.equals(countryCodeOf(e)));
        }
        if (devise != null && !devise.isBlank()) {
            String dv = devise.trim().toUpperCase();
            stream = stream.filter(e -> e.getDevise() != null && e.getDevise().toUpperCase().contains(dv));
        }
        if (reconStatus != null && !reconStatus.isBlank()) {
            String rs = reconStatus.trim().toUpperCase();
            stream = stream.filter(e -> e.getReconStatus() != null && e.getReconStatus().toUpperCase().equals(rs));
        }
        if (libelleContains != null && !libelleContains.isBlank()) {
            String sub = libelleContains.trim().toLowerCase();
            stream = stream.filter(e -> e.getLibelle() != null && e.getLibelle().toLowerCase().contains(sub));
        }
        if ((dateDebut != null && !dateDebut.isBlank()) || (dateFin != null && !dateFin.isBlank())) {
            java.time.LocalDate start = null;
            java.time.LocalDate end = null;
            try {
                if (dateDebut != null && !dateDebut.isBlank()) start = java.time.LocalDate.parse(dateDebut);
            } catch (Exception ignore) {}
            try {
                if (dateFin != null && !dateFin.isBlank()) end = java.time.LocalDate.parse(dateFin);
            } catch (Exception ignore) {}

            final java.time.LocalDate fStart = start;
            final java.time.LocalDate fEnd = end;
            final boolean byValeur = "valeur".equalsIgnoreCase(dateField);
            stream = stream.filter(e -> {
                java.time.LocalDate d = byValeur ? e.getDateValeur() : e.getDateComptable();
                if (d == null) return false;
                if (fStart != null && d.isBefore(fStart)) return false;
                if (fEnd != null && d.isAfter(fEnd)) return false;
                return true;
            });
        }
        if (montantMin != null) {
            stream = stream.filter(e -> e.getMontant() != null && e.getMontant() >= montantMin);
        }
        if (montantMax != null) {
            stream = stream.filter(e -> e.getMontant() != null && e.getMontant() <= montantMax);
        }

        java.util.List<com.reconciliation.entity.ReleveBancaireEntity> result = stream.toList();
        return ResponseEntity.ok(result);
    }

    /**
     * Saisie manuelle d'une ligne de relevé (formulaire « Créer une opération bancaire »).
     * Aucun contrôle de doublon : les doublons sont supprimés manuellement.
     */
    @PostMapping
    public ResponseEntity<?> create(@RequestBody com.reconciliation.entity.ReleveBancaireEntity payload) {
        if (payload.getNumeroCompte() == null || payload.getNumeroCompte().isBlank()) {
            return ResponseEntity.badRequest().body("numeroCompte requis");
        }
        if (payload.getDateComptable() == null) {
            return ResponseEntity.badRequest().body("dateComptable requise");
        }
        if (payload.getDateValeur() == null) {
            payload.setDateValeur(payload.getDateComptable());
        }
        if (!paysScope.isReleveVisible(payload)) {
            return paysNonAutorise();
        }
        String key = com.reconciliation.service.ReleveBancaireImportService.libelleDedupKey(payload.getLibelle(),
                com.reconciliation.service.ReleveBancaireImportService.buildDedupKey(
                        payload.getNumeroCompte(), payload.getDateComptable(), payload.getDateValeur(),
                        payload.getLibelle(), payload.getMontant()));
        payload.setId(null);
        payload.setDedupKey(key);
        payload.setUploadedAt(java.time.LocalDateTime.now());
        payload.setSourceFilename("saisie manuelle");
        if (payload.getBatchId() == null || payload.getBatchId().isBlank()) {
            payload.setBatchId("SAISIE-" + java.util.UUID.randomUUID());
        }
        if (payload.getReconStatus() == null || payload.getReconStatus().isBlank()) {
            payload.setReconStatus("KO");
        }
        return ResponseEntity.ok(repository.save(payload));
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> update(@PathVariable("id") Long id, @RequestBody com.reconciliation.entity.ReleveBancaireEntity payload) {
        var opt = findVisible(id);
        if (opt.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        var entity = opt.get();
        // Champs éditables
        entity.setNumeroCompte(payload.getNumeroCompte());
        entity.setNomCompte(payload.getNomCompte());
        entity.setBanque(payload.getBanque());
        entity.setPays(payload.getPays());
        entity.setDateComptable(payload.getDateComptable());
        entity.setDateValeur(payload.getDateValeur());
        entity.setLibelle(payload.getLibelle());
        entity.setDebit(payload.getDebit());
        entity.setCredit(payload.getCredit());
        entity.setMontant(payload.getMontant());
        entity.setNumeroCheque(payload.getNumeroCheque());
        entity.setDevise(payload.getDevise());
        entity.setSoldeCourant(payload.getSoldeCourant());
        entity.setSoldeDisponibleCloture(payload.getSoldeDisponibleCloture());
        entity.setSoldeDisponibleOuverture(payload.getSoldeDisponibleOuverture());
        entity.setSoldeComptableOuverture(payload.getSoldeComptableOuverture());
        entity.setSoldeComptableCloture(payload.getSoldeComptableCloture());
        entity.setDepotTotal(payload.getDepotTotal());
        entity.setTotalRetraits(payload.getTotalRetraits());
        entity.setCommentaire(payload.getCommentaire());
        // Non modifiés: id, uploadedAt, batchId, sourceFilename
        // Le pays ou la banque modifiés doivent rester dans les pays autorisés.
        if (!paysScope.isReleveVisible(entity)) {
            return paysNonAutorise();
        }
        repository.save(entity);
        return ResponseEntity.ok(entity);
    }

    /** Met à jour uniquement le commentaire d'une ligne de relevé (les autres champs sont conservés). */
    @PutMapping("/{id}/commentaire")
    public ResponseEntity<?> updateCommentaire(@PathVariable("id") Long id, @RequestBody java.util.Map<String, String> body) {
        var opt = findVisible(id);
        if (opt.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        String commentaire = body == null ? null : body.get("commentaire");
        if (commentaire != null && commentaire.length() > 1000) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "Commentaire trop long (1000 caractères max)"));
        }
        var entity = opt.get();
        entity.setCommentaire(commentaire == null || commentaire.isBlank() ? null : commentaire);
        repository.save(entity);
        return ResponseEntity.ok(entity);
    }

    /** Met à jour uniquement la date de valeur d'une ligne de relevé (les autres champs sont conservés). */
    @PutMapping("/{id}/date-valeur")
    public ResponseEntity<?> updateDateValeur(@PathVariable("id") Long id, @RequestBody java.util.Map<String, String> body) {
        var opt = findVisible(id);
        if (opt.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        String raw = body == null ? null : body.get("dateValeur");
        if (raw == null || raw.isBlank()) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "La date de valeur est obligatoire"));
        }
        java.time.LocalDate date;
        try {
            // Accepte « yyyy-MM-dd » (éventuellement suivi d'une heure)
            date = java.time.LocalDate.parse(raw.trim().substring(0, Math.min(10, raw.trim().length())));
        } catch (java.time.format.DateTimeParseException e) {
            return ResponseEntity.badRequest().body(java.util.Map.of("message", "Date de valeur invalide : " + raw));
        }
        var entity = opt.get();
        entity.setDateValeur(date);
        // Clé indicative recalculée (dépend de la date de valeur sans libellé) ; plus de refus de doublon
        String key = com.reconciliation.service.ReleveBancaireImportService.libelleDedupKey(entity.getLibelle(),
                com.reconciliation.service.ReleveBancaireImportService.buildDedupKey(
                        entity.getNumeroCompte(), entity.getDateComptable(), entity.getDateValeur(),
                        entity.getLibelle(), entity.getMontant()));
        entity.setDedupKey(key);
        repository.save(entity);
        return ResponseEntity.ok(entity);
    }

    @PutMapping("/{id}/recon-status")
    public ResponseEntity<?> updateReconStatus(@PathVariable("id") Long id, @RequestParam("status") String status) {
        var opt = findVisible(id);
        if (opt.isEmpty()) return ResponseEntity.notFound().build();
        var entity = opt.get();
        entity.setReconStatus(status);
        repository.save(entity);
        return ResponseEntity.ok().build();
    }

    @PostMapping("/{id}/delete")
    public ResponseEntity<?> delete(@PathVariable("id") Long id) {
        var opt = findVisible(id);
        if (opt.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        repository.deleteById(id);
        return ResponseEntity.ok().build();
    }

    @GetMapping(value = "/template", produces = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    public ResponseEntity<byte[]> downloadTemplate() {
        try {
            // Générer un classeur simple avec entêtes standard
            org.apache.poi.ss.usermodel.Workbook wb = new org.apache.poi.xssf.usermodel.XSSFWorkbook();
            org.apache.poi.ss.usermodel.Sheet sheet = wb.createSheet("Releve");
            String[] headers = new String[] {
                "Numero de compte", "Nom du compte", "Banque", "Pays", "Date comptable", "Date de valeur",

                "Reference", "Debit", "Credit", "Montant", "Devise"
            };
            org.apache.poi.ss.usermodel.Row row0 = sheet.createRow(0);
            for (int i = 0; i < headers.length; i++) {
                org.apache.poi.ss.usermodel.Cell cell = row0.createCell(i, org.apache.poi.ss.usermodel.CellType.STRING);
                cell.setCellValue(headers[i]);
                sheet.setColumnWidth(i, 20 * 256);
            }
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            wb.write(bos);
            wb.close();
            byte[] bytes = bos.toByteArray();
            return ResponseEntity.ok()
                    .header(org.springframework.http.HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=modele-releve-bancaire.xlsx")
                    .body(bytes);
        } catch (Exception e) {
            return ResponseEntity.internalServerError().build();
        }
    }
}



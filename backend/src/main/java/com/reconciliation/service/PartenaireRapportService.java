package com.reconciliation.service;

import com.reconciliation.entity.PartenaireRapportEntity;
import com.reconciliation.repository.PartenaireRapportRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.NoSuchElementException;

/**
 * Partenaires du rapport BO vs Partenaire (Configuration › Envois de mails automatiques) : nom,
 * logo et services rattachés. Le rapport affiche les partenaires dont un service y figure.
 */
@Service
public class PartenaireRapportService {

    private static final int MAX_NOM = 150;
    private static final int MAX_SERVICES = 500;

    /** Vue renvoyée à l'écran (services en liste). */
    public record PartenaireView(Long id, String nom, List<String> services, String logo) {}

    /** Saisie de l'écran ; {@code logo} null ou vide = pas de logo. */
    public record PartenaireRequest(String nom, List<String> services, String logo) {}

    /** Partenaire retenu pour un rapport : nom et logo (null si absent ou illisible). */
    public record PartenaireRapport(String nom, RapportBoPartenaireMailService.Image logo) {}

    private final PartenaireRapportRepository repository;

    public PartenaireRapportService(PartenaireRapportRepository repository) {
        this.repository = repository;
    }

    @Transactional(readOnly = true)
    public List<PartenaireView> lister() {
        return repository.findAllByOrderByNomAsc().stream().map(PartenaireRapportService::vue).toList();
    }

    @Transactional
    public PartenaireView creer(PartenaireRequest req) {
        PartenaireRapportEntity e = new PartenaireRapportEntity();
        e.setCreatedAt(LocalDateTime.now());
        appliquer(e, req);
        return vue(repository.save(e));
    }

    @Transactional
    public PartenaireView modifier(Long id, PartenaireRequest req) {
        PartenaireRapportEntity e = repository.findById(id)
            .orElseThrow(() -> new NoSuchElementException("Partenaire introuvable."));
        appliquer(e, req);
        return vue(repository.save(e));
    }

    @Transactional
    public void supprimer(Long id) {
        PartenaireRapportEntity e = repository.findById(id)
            .orElseThrow(() -> new NoSuchElementException("Partenaire introuvable."));
        repository.delete(e);
    }

    /**
     * Partenaires dont au moins un service figure dans le rapport (comparaison sans casse), dans
     * l'ordre alphabétique. Vide si aucun partenaire n'est configuré ou hors contexte d'entreprise.
     */
    @Transactional(readOnly = true)
    public List<PartenaireRapport> partenairesDesServices(Collection<String> servicesRapport) {
        List<String> cibles = servicesRapport == null ? List.of() : servicesRapport.stream()
            .filter(s -> s != null && !s.isBlank())
            .map(s -> s.trim().toUpperCase(Locale.ROOT))
            .toList();
        List<PartenaireRapport> out = new ArrayList<>();
        if (cibles.isEmpty()) {
            return out;
        }
        for (PartenaireRapportEntity p : repository.findAllByOrderByNomAsc()) {
            boolean concerne = decouper(p.getServices()).stream()
                .anyMatch(s -> cibles.contains(s.toUpperCase(Locale.ROOT)));
            if (concerne) {
                out.add(new PartenaireRapport(p.getNom(), RapportBoPartenaireMailService.decoderDataUrl(p.getLogoData())));
            }
        }
        return out;
    }

    private static void appliquer(PartenaireRapportEntity e, PartenaireRequest req) {
        if (req == null) {
            throw new IllegalArgumentException("Partenaire vide.");
        }
        String nom = req.nom() == null ? "" : req.nom().replaceAll("[\\r\\n\\t]+", " ").trim();
        if (nom.isEmpty()) {
            throw new IllegalArgumentException("Indiquez le nom du partenaire.");
        }
        if (nom.length() > MAX_NOM) {
            throw new IllegalArgumentException("Nom trop long (maximum " + MAX_NOM + " caractères).");
        }
        List<String> services = new ArrayList<>();
        for (String s : req.services() == null ? List.<String>of() : req.services()) {
            String v = s == null ? "" : s.replace(",", " ").trim();
            if (!v.isEmpty() && services.stream().noneMatch(x -> x.equalsIgnoreCase(v))) {
                services.add(v);
            }
        }
        if (services.size() > MAX_SERVICES) {
            throw new IllegalArgumentException("Trop de services (maximum " + MAX_SERVICES + ").");
        }
        String logo = req.logo() == null || req.logo().isBlank() ? null : req.logo().trim();
        if (logo != null) {
            // Stocké dans un format affichable par le mail et le PDF (BMP, TIFF… convertis en PNG).
            logo = RapportBoPartenaireMailService.normaliserDataUrl(logo);
            if (logo == null) {
                throw new IllegalArgumentException("Logo illisible : enregistrez l'image en PNG ou JPEG puis réessayez.");
            }
        }
        e.setNom(nom);
        e.setServices(String.join(",", services));
        e.setLogoData(logo);
        e.setUpdatedAt(LocalDateTime.now());
    }

    private static List<String> decouper(String services) {
        if (services == null || services.isBlank()) {
            return List.of();
        }
        return Arrays.stream(services.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
    }

    private static PartenaireView vue(PartenaireRapportEntity e) {
        return new PartenaireView(e.getId(), e.getNom(), decouper(e.getServices()), e.getLogoData());
    }
}

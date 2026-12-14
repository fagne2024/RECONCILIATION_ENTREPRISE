package com.reconciliation.controller;

import com.reconciliation.service.GroupeMailingService;
import com.reconciliation.service.GroupeMailingService.GroupeView;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Groupes de diffusion en lecture seule, pour tous les utilisateurs de l'entreprise : ils les
 * choisissent en À / Cc dans les e-mails qu'ils envoient (ticket des écarts, rapport BO vs
 * Partenaire, contrôle interne, relance J+1, niveaux de validation…). Un groupe choisi est
 * transmis sous la forme « groupe:&lt;id&gt; » et développé par le serveur au moment de l'envoi.
 * La création / modification reste dans {@link GroupeMailingController} (ADMIN).
 */
@RestController
@RequestMapping("/api/groupes-mailing")
public class GroupeMailingLectureController {

    private final GroupeMailingService service;

    public GroupeMailingLectureController(GroupeMailingService service) {
        this.service = service;
    }

    @GetMapping
    public List<GroupeView> lister() {
        return service.lister();
    }
}

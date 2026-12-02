package com.reconciliation.service.sharepoint;

import com.reconciliation.entity.PaysEntity;
import com.reconciliation.entity.ProfilEntity;
import com.reconciliation.entity.ProfilPaysEntity;
import com.reconciliation.entity.SharepointOpGu1ConfigEntity;
import com.reconciliation.entity.UserEntity;
import com.reconciliation.repository.ProfilPaysRepository;
import com.reconciliation.repository.ProfilRepository;
import com.reconciliation.repository.UserRepository;
import com.reconciliation.service.EmailService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Mail après chargement : destinataires par profil et par pays, contenu. */
class OpGu1MailNotifierTest {

    private final ProfilRepository profils = mock(ProfilRepository.class);
    private final ProfilPaysRepository profilPays = mock(ProfilPaysRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final EmailService mail = mock(EmailService.class);
    private final com.reconciliation.repository.UserPaysRepository userPays =
            mock(com.reconciliation.repository.UserPaysRepository.class);
    private final OpGu1MailNotifier notifier = new OpGu1MailNotifier(profils, profilPays, users, userPays, mail);

    @Test
    void profilParDefautEtCouverture() {
        assertTrue(OpGu1MailNotifier.isDefaultProfil("Réconciliation Banque"));
        assertTrue(OpGu1MailNotifier.isDefaultProfil("RECONCILIATION_BANQUE SN"));
        assertFalse(OpGu1MailNotifier.isDefaultProfil("Réconciliation partenaires"));
        assertTrue(OpGu1MailNotifier.covers(List.of("CM", "SN"), "SN"));
        assertTrue(OpGu1MailNotifier.covers(List.of("GNL"), "GA"));
        assertFalse(OpGu1MailNotifier.covers(List.of("CM"), "SN"));
        assertEquals(List.of(3L, 7L), OpGu1MailNotifier.parseIds("3, 7,x"));
        assertEquals("3,7", OpGu1MailNotifier.formatIds(List.of(3L, 7L, 3L)));
    }

    @Test
    void unMailParPaysAuxUtilisateursDuProfilCouvrantLePays() {
        ProfilEntity recoBanque = profil(1L, "Réconciliation banque");
        ProfilEntity autre = profil(2L, "Contrôle interne");
        when(profilPays.findByProfilId(1L)).thenReturn(List.of(pp(recoBanque, "SN")));
        when(profilPays.findByProfilId(2L)).thenReturn(List.of(pp(autre, "SN")));
        ProfilEntity recoBanqueCm = profil(3L, "Reconciliation banque CM");
        when(profils.findAll()).thenReturn(List.of(recoBanque, autre, recoBanqueCm));
        when(profilPays.findByProfilId(3L)).thenReturn(List.of(pp(recoBanqueCm, "CM")));
        UserEntity cmAvecSn = user("d@x.com", true);
        cmAvecSn.setId(40L);
        when(users.findByProfilId(3L)).thenReturn(List.of(cmAvecSn, user("e@x.com", true)));
        // Pays attribué à l'utilisateur en plus de son profil
        when(userPays.findByUserId(40L)).thenReturn(List.of(new com.reconciliation.entity.UserPaysEntity(40L, pays("SN"))));
        UserEntity snCloisonneGa = user("f@x.com", true);
        snCloisonneGa.setId(41L);
        // Profil SN mais utilisateur cloisonné au Gabon : pas de mail SN
        when(userPays.findByUserId(41L)).thenReturn(List.of(new com.reconciliation.entity.UserPaysEntity(41L, pays("GA"))));
        when(users.findByProfilId(1L)).thenReturn(List.of(user("a@x.com", true), user("b@x.com", false), user(null, true), snCloisonneGa));
        when(users.findByProfilId(2L)).thenReturn(List.of(user("c@x.com", true)));
        when(mail.getPageUrl("/banque")).thenReturn("https://app/banque");

        SharepointOpGu1ConfigEntity c = new SharepointOpGu1ConfigEntity();
        c.setLibelle("OP GU1");
        var fichierSn = new SharepointOpGu1Service.FileReport("OPGU1_20261130.xlsx", null, 10, 8, 6, 2, 0, List.of(), null, null, null);
        var fichierCm = new SharepointOpGu1Service.FileReport("OPGU1_20261130.xlsx", null, 5, 5, 0, 5, 0, List.of(), null, null, null);
        List<SharepointOpGu1Service.CountryReport> rows = List.of(
                new SharepointOpGu1Service.CountryReport("SN", "SN", "2026-11-30", "OK", List.of(fichierSn), null, List.of()),
                // Que des doublons : rien de nouveau, pas de mail
                new SharepointOpGu1Service.CountryReport("CM", "CM", "2026-11-30", "OK", List.of(fichierCm), null, List.of()));

        List<String> bilan = notifier.notify(c, "OPGU1", true, rows);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<String>> to = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<String> subject = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(mail, times(1)).sendNotificationEmail(to.capture(), subject.capture(), body.capture());
        assertEquals(List.of("a@x.com", "d@x.com"), to.getValue());
        assertTrue(subject.getValue().contains("SN") && subject.getValue().contains("30/11/2026"));
        assertTrue(body.getValue().contains("6 opération(s) chargée(s), 2 doublon(s) écarté(s)"));
        assertTrue(body.getValue().contains("https://app/banque"));
        assertEquals(List.of("Mail SN envoyé à 2 destinataire(s)."), bilan);

        // Mail désactivé : rien n'est envoyé
        c.setMailActif(false);
        assertTrue(notifier.notify(c, "OPGU1", true, rows).isEmpty());
        verify(mail, times(1)).sendNotificationEmail(anyList(), anyString(), anyString());
    }

    private static ProfilEntity profil(Long id, String nom) {
        ProfilEntity p = new ProfilEntity();
        p.setId(id);
        p.setNom(nom);
        return p;
    }

    private static ProfilPaysEntity pp(ProfilEntity p, String code) {
        ProfilPaysEntity e = new ProfilPaysEntity();
        e.setProfil(p);
        e.setPays(pays(code));
        return e;
    }

    private static PaysEntity pays(String code) {
        PaysEntity pays = new PaysEntity();
        pays.setCode(code);
        return pays;
    }

    private static UserEntity user(String email, boolean enabled) {
        UserEntity u = new UserEntity();
        u.setEmail(email);
        u.setEnabled(enabled);
        return u;
    }
}

package com.reconciliation.service;

import com.reconciliation.dto.ClientVolumeAlertRequest;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

class ClientVolumeAlertServiceTest {

    private final EmailService emailService = mock(EmailService.class);
    private final ClientVolumeAlertService service = new ClientVolumeAlertService(emailService, null);

    private ClientVolumeAlertRequest request() {
        ClientVolumeAlertRequest r = new ClientVolumeAlertRequest();
        r.setTo(List.of("a@exemple.com", " a@exemple.com ", "b@exemple.com"));
        r.setCc(List.of("b@exemple.com", "c@exemple.com"));
        r.setSource("bo");
        r.setMinOccurrences(3);
        r.setMinVolume(400000d);
        r.setAnalyzedRows(1200);
        r.setDistinctPhones(300);
        ClientVolumeAlertRequest.Entry e = new ClientVolumeAlertRequest.Entry();
        e.setPhone("237690000000");
        e.setOccurrences(12);
        e.setVolume(1250000d);
        e.setServices(List.of("PAIEMENT", "CASHIN"));
        r.setEntries(List.of(e));
        return r;
    }

    @Test
    @SuppressWarnings("unchecked")
    void envoieAlerteAvecObjetEtCorpsGeneres() {
        int count = service.send(request());

        ArgumentCaptor<List<String>> to = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<List<String>> cc = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<String> subject = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(emailService).sendClientVolumeAlertEmail(to.capture(), cc.capture(), subject.capture(), body.capture());

        assertEquals(List.of("a@exemple.com", "b@exemple.com"), to.getValue());
        // b@exemple.com est déjà en destinataire principal : retiré de la copie
        assertEquals(List.of("c@exemple.com"), cc.getValue());
        assertEquals(3, count);
        assertEquals("Point de vérification sur les volumes par client (BO)", subject.getValue());
        assertTrue(body.getValue().contains("sur le back office"));
        assertTrue(body.getValue().contains("Lignes analysées : 1 200"));
        assertTrue(body.getValue().contains(
            "Critère retenu : numéro apparaissant plus de 3 fois, avec un volume cumulé d'au moins 400 000"));
        assertTrue(body.getValue().contains("237690000000 : 12 transactions, volume cumulé de 1 250 000 (services : PAIEMENT, CASHIN)"));
        assertTrue(body.getValue().endsWith("Bien cordialement,\nL'équipe ReconciliApp"));
    }

    @Test
    void reprendLeModeleAvecServiceFiltre() {
        ClientVolumeAlertRequest r = request();
        r.setServiceFilter("GA_CASHIN_AIRTEL");
        r.setAnalyzedRows(10114);
        r.getEntries().get(0).setOccurrences(1);
        String subject = ClientVolumeAlertService.buildSubject(r);
        String body = ClientVolumeAlertService.buildBody(r);

        assertEquals("Point de vérification sur les volumes par client (GA_CASHIN_AIRTEL)", subject);
        assertTrue(body.contains("Service : GA_CASHIN_AIRTEL\nLignes analysées : 10 114\n"));
        // singulier, et pas de détail de services quand le calcul est déjà limité à un service
        assertTrue(body.contains("237690000000 : 1 transaction, volume cumulé de 1 250 000\n"));
        assertTrue(body.contains("un numéro nous a semblé mériter"));
    }

    @Test
    void decritLeFiltreParMontantAuLieuDeLaRegle() {
        ClientVolumeAlertRequest r = request();
        r.setAmountFilter(5000d);
        r.setAmountFilterRows(14);
        r.setAmountFilterVolume(70000d);
        r.getEntries().get(0).setOccurrences(3);
        r.getEntries().get(0).setVolume(15000d);
        String body = ClientVolumeAlertService.buildBody(r);

        assertTrue(body.contains("Critère retenu : numéros ayant effectué au moins une transaction d'un montant de 5 000\n"));
        assertTrue(body.contains("Transactions concernées : 14, pour un volume total de 70 000\n"));
        assertTrue(body.contains("237690000000 : 3 transactions concernées, volume de 15 000"));
        assertTrue(!body.contains("apparaissant plus de"));
    }

    @Test
    void decritLaFourchetteDeMontants() {
        ClientVolumeAlertRequest r = request();
        r.setAmountFilterMin(5000d);
        r.setAmountFilterMax(1000d);
        assertTrue(ClientVolumeAlertService.buildBody(r)
            .contains("d'un montant compris entre 1 000 et 5 000\n"));

        r.setAmountFilterMax(null);
        assertTrue(ClientVolumeAlertService.buildBody(r).contains("d'un montant d'au moins 5 000\n"));

        r.setAmountFilterMin(null);
        r.setAmountFilterMax(2000d);
        assertTrue(ClientVolumeAlertService.buildBody(r).contains("d'un montant d'au plus 2 000\n"));
    }

    @Test
    void ciblePartenaireQuandLeFichierEstPartenaire() {
        ClientVolumeAlertRequest r = request();
        r.setSource("partner");
        assertEquals("Point de vérification sur les volumes par client (Partenaire)", ClientVolumeAlertService.buildSubject(r));
        assertTrue(ClientVolumeAlertService.buildBody(r).contains("sur le fichier partenaire"));
    }

    @Test
    void refuseAdresseInvalideOuInjectionEnTete() {
        ClientVolumeAlertRequest r = request();
        r.setTo(List.of("a@exemple.com\nBcc: x@evil.com"));
        assertThrows(IllegalArgumentException.class, () -> service.send(r));
        verify(emailService, never()).sendClientVolumeAlertEmail(anyList(), anyList(), anyString(), anyString());
    }

    @Test
    void refuseSansDestinataireOuSansNumero() {
        ClientVolumeAlertRequest r = request();
        r.setTo(List.of(" "));
        assertThrows(IllegalArgumentException.class, () -> service.send(r));

        ClientVolumeAlertRequest r2 = request();
        r2.setEntries(List.of());
        assertThrows(IllegalArgumentException.class, () -> service.send(r2));
    }

    @Test
    void neutraliseLesSautsDeLigneDansLesValeursClient() {
        ClientVolumeAlertRequest r = request();
        r.setServiceFilter("PAIEMENT\r\nBcc: x@evil.com");
        String subject = ClientVolumeAlertService.buildSubject(r);
        assertTrue(!subject.contains("\n") && !subject.contains("\r"));
    }
}

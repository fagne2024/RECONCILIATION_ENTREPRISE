package com.reconciliation.service;

import com.reconciliation.entity.CodeAgenceClientEntity;
import com.reconciliation.repository.CodeAgenceClientRepository;
import com.reconciliation.service.CodeAgenceClientService.CodeAgenceRequest;
import com.reconciliation.service.CodeAgenceClientService.ResultatImport;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class CodeAgenceClientServiceTest {

    private final CodeAgenceClientRepository repository = mock(CodeAgenceClientRepository.class);
    private final CodeAgenceClientService service = new CodeAgenceClientService(repository);

    private static CodeAgenceClientEntity entite(long id, String code, String nom) {
        CodeAgenceClientEntity e = new CodeAgenceClientEntity();
        e.setId(id);
        e.setCodeAgence(code);
        e.setNomClient(nom);
        return e;
    }

    @Test
    void libelleAvecNomSinonCode() {
        Map<String, String> noms = Map.of("RN245", "XBET");
        assertThat(CodeAgenceClientService.libelle("RN245", noms)).isEqualTo("XBET (RN245)");
        assertThat(CodeAgenceClientService.libelle(" rn245 ", noms)).isEqualTo("XBET (rn245)");
        assertThat(CodeAgenceClientService.libelle("RN999", noms)).isEqualTo("RN999");
        assertThat(CodeAgenceClientService.libelle("", noms)).isEmpty();
        assertThat(CodeAgenceClientService.libelle(null, noms)).isNull();
        assertThat(CodeAgenceClientService.libelle("RN245", Map.of())).isEqualTo("RN245");
    }

    @Test
    void nomsParCodeSansCasse() {
        when(repository.findAll()).thenReturn(List.of(entite(1, " rn245", "XBET")));
        assertThat(service.nomsParCode()).containsExactly(Map.entry("RN245", "XBET"));
    }

    @Test
    void creationRefuseUnCodeDejaConfigureSansCasse() {
        when(repository.findAll()).thenReturn(List.of(entite(1, "RN245", "XBET")));
        assertThatThrownBy(() -> service.creer(new CodeAgenceRequest("rn245", "Autre")))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("déjà configuré");
        verify(repository, never()).save(any());
    }

    @Test
    void creationExigeCodeEtNom() {
        assertThatThrownBy(() -> service.creer(new CodeAgenceRequest("  ", "XBET")))
            .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.creer(new CodeAgenceRequest("RN245", " ")))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void modificationGardeSonPropreCode() {
        CodeAgenceClientEntity e = entite(1, "RN245", "XBET");
        when(repository.findAll()).thenReturn(List.of(e));
        when(repository.findById(1L)).thenReturn(Optional.of(e));
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        assertThat(service.modifier(1L, new CodeAgenceRequest("RN245", " XBET Sénégal ")).nomClient())
            .isEqualTo("XBET Sénégal");
    }

    @Test
    @SuppressWarnings("unchecked")
    void importCreeMetAJourEtIgnoreLesInchanges() {
        when(repository.findAll()).thenReturn(new ArrayList<>(List.of(
            entite(1, "RN245", "XBET"),
            entite(2, "RN300", "Ancien nom")
        )));
        ResultatImport r = service.importer(List.of(
            new CodeAgenceRequest("RN245", "XBET"),
            new CodeAgenceRequest("rn300", "1XBET"),
            new CodeAgenceRequest("RN400", "PREMIERBET"),
            new CodeAgenceRequest("RN400", "PREMIER BET")
        ));
        assertThat(r).isEqualTo(new ResultatImport(1, 1, 1));
        org.mockito.ArgumentCaptor<List<CodeAgenceClientEntity>> saved = org.mockito.ArgumentCaptor.forClass(List.class);
        verify(repository).saveAll(saved.capture());
        assertThat(saved.getValue()).extracting(CodeAgenceClientEntity::getNomClient)
            .containsExactly("1XBET", "PREMIER BET");
    }

    @Test
    void importRefuseUneLigneInvalideAvecSonNumero() {
        assertThatThrownBy(() -> service.importer(List.of(
            new CodeAgenceRequest("RN245", "XBET"),
            new CodeAgenceRequest("RN300", "")
        ))).isInstanceOf(IllegalArgumentException.class).hasMessageStartingWith("Ligne 2 :");
        verify(repository, never()).saveAll(anyList());
    }
}

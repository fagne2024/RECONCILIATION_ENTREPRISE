import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import {
  CodeAgenceClient,
  CodeAgenceClientService,
  lireCollageCodesAgences
} from '../../services/code-agence-client.service';
import { PopupService } from '../../services/popup.service';
import { DsPageHeaderComponent } from '../../shared/ui/page-header/ds-page-header.component';
import { DsPaginationComponent } from '../../shared/ui/pagination/ds-pagination.component';
import { DsStateComponent } from '../../shared/ui/state/ds-state.component';

type ColonneTri = 'code' | 'nom';

/**
 * Configuration › Codes agences : nom du client de chaque code agence (ex. RN245 → XBET).
 *
 * <p>Les noms ne modifient aucune donnée : le rapport BO vs Partenaire les affiche à la place des
 * codes quand l'option « Noms des clients » est cochée (écran et envois de mails automatiques).
 * Un code sans nom reste affiché tel quel. La suppression est logique (Paramètre › Corbeille).</p>
 */
@Component({
  selector: 'app-configuration-codes-agences',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule, DsPageHeaderComponent, DsPaginationComponent, DsStateComponent],
  templateUrl: './configuration-codes-agences.component.html',
  styleUrls: ['./configuration-codes-agences.component.scss']
})
export class ConfigurationCodesAgencesComponent implements OnInit {

  codes: CodeAgenceClient[] = [];
  loading = false;
  saving = false;
  recherche = '';

  nouveau: CodeAgenceClient = { codeAgence: '', nomClient: '' };
  enEdition: CodeAgenceClient | null = null;
  edition: CodeAgenceClient = { codeAgence: '', nomClient: '' };

  collage = '';

  /** Pagination (côté écran : la liste complète est chargée une fois). */
  page = 1;
  taille = 25;
  readonly tailles = [10, 25, 50, 100];
  tri: ColonneTri = 'code';
  triDecroissant = false;
  /** Code mis en évidence après un ajout ou une modification. */
  dernierCode: string | null = null;

  constructor(
    private service: CodeAgenceClientService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.charger();
  }

  /** Codes filtrés par la recherche (code ou nom), dans l'ordre de tri choisi. */
  get codesFiltres(): CodeAgenceClient[] {
    const q = this.recherche.trim().toLowerCase();
    const liste = q
      ? this.codes.filter(c =>
        (c.codeAgence || '').toLowerCase().includes(q) || (c.nomClient || '').toLowerCase().includes(q))
      : [...this.codes];
    const cle = (c: CodeAgenceClient) => (this.tri === 'code' ? c.codeAgence : c.nomClient) || '';
    const sens = this.triDecroissant ? -1 : 1;
    return liste.sort((a, b) =>
      sens * (cle(a).localeCompare(cle(b), 'fr', { numeric: true, sensitivity: 'base' })
        || (a.codeAgence || '').localeCompare(b.codeAgence || '', 'fr', { numeric: true })));
  }

  get pageCount(): number {
    return Math.max(1, Math.ceil(this.codesFiltres.length / this.taille));
  }

  /** Lignes de la page affichée. */
  get codesPage(): CodeAgenceClient[] {
    const page = Math.min(this.page, this.pageCount);
    return this.codesFiltres.slice((page - 1) * this.taille, page * this.taille);
  }

  /** Nombre de clients distincts (un client peut avoir plusieurs codes agence). */
  get nombreClients(): number {
    return new Set(this.codes.map(c => (c.nomClient || '').trim().toLowerCase()).filter(Boolean)).size;
  }

  onRecherche(): void {
    this.page = 1;
  }

  changerPage(page: number): void {
    this.page = page;
    this.enEdition = null;
  }

  changerTaille(taille: number): void {
    this.taille = taille;
    this.page = 1;
    this.enEdition = null;
  }

  trier(colonne: ColonneTri): void {
    this.triDecroissant = this.tri === colonne ? !this.triDecroissant : false;
    this.tri = colonne;
    this.page = 1;
  }

  ariaTri(colonne: ColonneTri): 'ascending' | 'descending' | null {
    return this.tri !== colonne ? null : this.triDecroissant ? 'descending' : 'ascending';
  }

  estDernier(c: CodeAgenceClient): boolean {
    return !!this.dernierCode && this.memeCode(c.codeAgence, this.dernierCode);
  }

  /** Lignes valides du collage (aperçu du nombre avant import). */
  get lignesCollees(): number {
    return lireCollageCodesAgences(this.collage).lignes.length;
  }

  async charger(): Promise<void> {
    this.loading = true;
    try {
      this.codes = (await firstValueFrom(this.service.lister())) || [];
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  async ajouter(): Promise<void> {
    const valeurs = this.propre(this.nouveau);
    if (!valeurs) return;
    if (this.codes.some(c => this.memeCode(c.codeAgence, valeurs.codeAgence))) {
      await this.popupService.showError(this.t('CFG.codesAgences.existe', { code: valeurs.codeAgence }));
      return;
    }
    await this.executer(async () => {
      await firstValueFrom(this.service.creer(valeurs));
      this.nouveau = { codeAgence: '', nomClient: '' };
      await this.charger();
      this.allerAuCode(valeurs.codeAgence);
    });
  }

  modifier(c: CodeAgenceClient): void {
    this.enEdition = c;
    this.edition = { codeAgence: c.codeAgence, nomClient: c.nomClient };
  }

  annulerEdition(): void {
    this.enEdition = null;
  }

  async enregistrer(): Promise<void> {
    const id = this.enEdition?.id;
    if (!id) return;
    const valeurs = this.propre(this.edition);
    if (!valeurs) return;
    await this.executer(async () => {
      await firstValueFrom(this.service.modifier(id, valeurs));
      this.enEdition = null;
      await this.charger();
      this.allerAuCode(valeurs.codeAgence);
    });
  }

  async supprimer(c: CodeAgenceClient): Promise<void> {
    if (!c.id) return;
    const ok = await this.popupService.showConfirm(
      this.t('CFG.codesAgences.supprimerConfirm', { code: c.codeAgence, nom: c.nomClient }),
      this.t('CFG.codesAgences.supprimerTitre')
    );
    if (!ok) return;
    await this.executer(async () => {
      await firstValueFrom(this.service.supprimer(c.id!));
      await this.charger();
      this.page = Math.min(this.page, this.pageCount);
    });
  }

  /** Collage depuis Excel (« code ; nom » ou deux colonnes) : crée ou met à jour les codes. */
  async importer(): Promise<void> {
    const { lignes, invalides } = lireCollageCodesAgences(this.collage);
    if (invalides.length) {
      await this.popupService.showError(this.t('CFG.codesAgences.collageInvalide', { lignes: invalides.join(', ') }));
      return;
    }
    if (!lignes.length) {
      await this.popupService.showError(this.t('CFG.codesAgences.collageVide'));
      return;
    }
    await this.executer(async () => {
      const r = await firstValueFrom(this.service.importer(lignes));
      this.collage = '';
      await this.charger();
      await this.popupService.showSuccess(this.t('CFG.codesAgences.importOk', r));
    });
  }

  close(): void {
    this.location.back();
  }

  trackById = (_: number, c: CodeAgenceClient): number | string => c.id ?? c.codeAgence;

  private async executer(action: () => Promise<void>): Promise<void> {
    this.saving = true;
    try {
      await action();
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  /** Affiche la page du code (recherche effacée si elle le masque) et le met en évidence. */
  private allerAuCode(code: string): void {
    if (!this.codesFiltres.some(c => this.memeCode(c.codeAgence, code))) {
      this.recherche = '';
    }
    const index = this.codesFiltres.findIndex(c => this.memeCode(c.codeAgence, code));
    if (index >= 0) {
      this.page = Math.floor(index / this.taille) + 1;
    }
    this.dernierCode = code;
  }

  private propre(saisie: CodeAgenceClient): CodeAgenceClient | null {
    const codeAgence = (saisie.codeAgence || '').trim();
    const nomClient = (saisie.nomClient || '').trim();
    return codeAgence && nomClient ? { codeAgence, nomClient } : null;
  }

  private memeCode(a: string, b: string): boolean {
    return (a || '').trim().toUpperCase() === (b || '').trim().toUpperCase();
  }

  private messageErreur(e: any): string {
    return e?.error?.error || e?.error?.message || this.t('CFG.codesAgences.erreur');
  }

  private t(key: string, params?: object): string {
    return this.translate.instant(key, params);
  }
}

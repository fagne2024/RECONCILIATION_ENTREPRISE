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
  imports: [CommonModule, FormsModule, TranslateModule],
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

  get codesFiltres(): CodeAgenceClient[] {
    const q = this.recherche.trim().toLowerCase();
    if (!q) return this.codes;
    return this.codes.filter(c =>
      (c.codeAgence || '').toLowerCase().includes(q) || (c.nomClient || '').toLowerCase().includes(q));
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

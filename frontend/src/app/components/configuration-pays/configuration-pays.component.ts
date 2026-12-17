import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Pays } from '../../models/pays.model';
import { PaysService } from '../../services/pays.service';
import { PopupService } from '../../services/popup.service';
import { countryNameFromCode } from '../../utils/country-codes.util';

/** Ligne du formulaire (ajout ou modification) : décalage GMT saisi en texte (« 1 », « -3,5 »). */
interface PaysSaisie {
  code: string;
  nom: string;
  gmt: string;
}

/**
 * Configuration › Pays : référentiel des pays de l'entreprise (code, nom, décalage GMT facultatif).
 *
 * <p>Un pays ajouté ici est proposé partout : pays du traitement et de l'import, condition pays et
 * décalage horaire des modèles, filtres pays (banque, rapports), correspondances nom ↔ code du
 * serveur. La suppression est logique (restaurable depuis Paramètre › Corbeille).</p>
 */
@Component({
  selector: 'app-configuration-pays',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './configuration-pays.component.html',
  styleUrls: ['./configuration-pays.component.scss']
})
export class ConfigurationPaysComponent implements OnInit {

  pays: Pays[] = [];
  loading = false;
  saving = false;
  recherche = '';

  nouveau: PaysSaisie = { code: '', nom: '', gmt: '' };
  enEdition: Pays | null = null;
  edition: PaysSaisie = { code: '', nom: '', gmt: '' };

  constructor(
    private paysService: PaysService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.charger();
  }

  get paysFiltres(): Pays[] {
    const q = this.recherche.trim().toLowerCase();
    if (!q) return this.pays;
    return this.pays.filter(p =>
      (p.code || '').toLowerCase().includes(q) || (p.nom || '').toLowerCase().includes(q));
  }

  async charger(): Promise<void> {
    this.loading = true;
    try {
      const liste = await firstValueFrom(this.paysService.getPays('Profil'));
      this.pays = (liste || [])
        .map(p => ({ ...p, utcOffset: p.utcOffset === null || p.utcOffset === undefined ? null : Number(p.utcOffset) }))
        .sort((a, b) => (a.code || '').localeCompare(b.code || ''));
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  /** Code saisi : majuscules ; le nom est proposé pour un code connu tant qu'il est vide. */
  onCodeNouveau(valeur: string): void {
    this.nouveau.code = (valeur || '').toUpperCase().replace(/\s+/g, '');
    const nom = countryNameFromCode(this.nouveau.code);
    if (nom && !this.nouveau.nom.trim()) this.nouveau.nom = nom;
  }

  async ajouter(): Promise<void> {
    const valeurs = await this.valider(this.nouveau);
    if (!valeurs) return;
    if (this.pays.some(p => (p.code || '').toUpperCase() === valeurs.code)) {
      await this.popupService.showError(this.t('CFG.pays.existe', { code: valeurs.code }));
      return;
    }
    this.saving = true;
    try {
      await firstValueFrom(this.paysService.createPays(valeurs));
      this.nouveau = { code: '', nom: '', gmt: '' };
      await this.apresModification();
      await this.popupService.showSuccess(this.t('CFG.pays.ajoute', { code: valeurs.code }));
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  modifier(p: Pays): void {
    this.enEdition = p;
    this.edition = { code: p.code, nom: p.nom, gmt: this.gmtTexte(p.utcOffset) };
  }

  annulerEdition(): void {
    this.enEdition = null;
  }

  async enregistrer(): Promise<void> {
    if (!this.enEdition?.id) return;
    const valeurs = await this.valider(this.edition);
    if (!valeurs) return;
    this.saving = true;
    try {
      await firstValueFrom(this.paysService.updatePays(this.enEdition.id, valeurs));
      this.enEdition = null;
      await this.apresModification();
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  async supprimer(p: Pays): Promise<void> {
    if (!p.id) return;
    const ok = await this.popupService.showConfirm(
      this.t('CFG.pays.supprimerConfirm', { code: p.code, nom: p.nom }),
      this.t('CFG.pays.supprimerTitre')
    );
    if (!ok) return;
    this.saving = true;
    try {
      await firstValueFrom(this.paysService.deletePays(p.id));
      await this.apresModification();
    } catch (e: any) {
      await this.popupService.showError(this.messageErreur(e));
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  /** Libellé GMT : « GMT+1 », « GMT-3,5 », « — » si absent. */
  gmtLibelle(offset: number | null | undefined): string {
    if (offset === null || offset === undefined || !isFinite(Number(offset))) return '—';
    const n = Number(offset);
    return `GMT${n >= 0 ? '+' : ''}${String(n).replace('.', ',')}`;
  }

  close(): void {
    this.location.back();
  }

  trackByCode = (_: number, p: Pays): string => p.code;

  private gmtTexte(offset: number | null | undefined): string {
    return offset === null || offset === undefined ? '' : String(offset).replace('.', ',');
  }

  /** Contrôle du formulaire ; renvoie les valeurs à envoyer ou null (erreur affichée). */
  private async valider(saisie: PaysSaisie): Promise<Pays | null> {
    const code = (saisie.code || '').trim().toUpperCase();
    const nom = (saisie.nom || '').trim();
    if (!/^[A-Z0-9_-]{2,10}$/.test(code)) {
      await this.popupService.showError(this.t('CFG.pays.codeInvalide'));
      return null;
    }
    if (!nom) {
      await this.popupService.showError(this.t('CFG.pays.nomRequis'));
      return null;
    }
    const gmt = parseGmt(saisie.gmt);
    if (gmt === undefined) {
      await this.popupService.showError(this.t('CFG.pays.gmtInvalide'));
      return null;
    }
    return { code, nom, utcOffset: gmt };
  }

  /** Recharge l'écran et le référentiel partagé (listes de pays des autres écrans). */
  private async apresModification(): Promise<void> {
    await firstValueFrom(this.paysService.chargerReferentiel(true));
    await this.charger();
  }

  private messageErreur(e: any): string {
    return e?.error?.error || e?.error?.message || this.t('CFG.pays.erreur');
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant(key, params);
  }
}

/**
 * Décalage GMT saisi : vide → null ; nombre de -12 à +14 au quart d'heure (virgule acceptée,
 * « + » facultatif) ; sinon undefined (invalide).
 */
export function parseGmt(saisie: string | null | undefined): number | null | undefined {
  const brut = String(saisie ?? '').trim().replace(/^GMT/i, '').replace(',', '.').replace(/^\+/, '');
  if (!brut) return null;
  if (!/^-?\d{1,2}(\.\d{1,2})?$/.test(brut)) return undefined;
  const n = Number(brut);
  if (!isFinite(n) || n < -12 || n > 14 || !Number.isInteger(n * 4)) return undefined;
  return n;
}

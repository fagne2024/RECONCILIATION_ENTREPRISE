import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import {
  CorbeilleGroupe,
  CorbeilleLigne,
  CorbeilleService,
  CorbeilleTypeResume
} from '../../services/corbeille.service';
import { PopupService } from '../../services/popup.service';
import { DsPageHeaderComponent } from '../../shared/ui/page-header/ds-page-header.component';
import { DsPaginationComponent } from '../../shared/ui/pagination/ds-pagination.component';
import { DsStateComponent } from '../../shared/ui/state/ds-state.component';

interface GroupeAffiche {
  groupe: CorbeilleGroupe;
  types: CorbeilleTypeResume[];
  total: number;
}

const ORDRE_GROUPES: CorbeilleGroupe[] = ['TRANSACTIONS', 'REFERENTIELS', 'ADMINISTRATION', 'CONFIGURATION', 'DOCUMENTATION'];

/**
 * Paramètre › Corbeille : données métier supprimées (suppression logique, V50)
 * et leur restauration par l'administrateur de l'entreprise.
 */
@Component({
  selector: 'app-corbeille',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule, DsPageHeaderComponent, DsPaginationComponent, DsStateComponent],
  templateUrl: './corbeille.component.html',
  styleUrls: ['./corbeille.component.scss']
})
export class CorbeilleComponent implements OnInit, OnDestroy {

  groupes: GroupeAffiche[] = [];
  chargementResume = false;
  erreurResume = false;

  typeActif: CorbeilleTypeResume | null = null;
  colonnes: string[] = [];
  lignes: CorbeilleLigne[] = [];
  total = 0;
  page = 1;
  taille = 50;
  readonly tailles = [25, 50, 100, 200];
  recherche = '';
  chargementListe = false;
  erreurListe = false;

  selection = new Set<number>();
  restauration = false;

  private readonly recherche$ = new Subject<string>();
  private abonnements = new Subscription();
  private listeEnCours?: Subscription;

  constructor(
    private corbeille: CorbeilleService,
    private popup: PopupService,
    private translate: TranslateService
  ) {}

  ngOnInit(): void {
    this.abonnements.add(
      this.recherche$.pipe(debounceTime(350), distinctUntilChanged()).subscribe(() => {
        this.page = 1;
        this.chargerListe();
      })
    );
    this.chargerResume();
  }

  ngOnDestroy(): void {
    this.abonnements.unsubscribe();
    this.listeEnCours?.unsubscribe();
  }

  get totalSupprime(): number {
    return this.groupes.reduce((s, g) => s + g.total, 0);
  }

  get pageCount(): number {
    return Math.max(1, Math.ceil(this.total / this.taille));
  }

  get toutSelectionne(): boolean {
    return this.lignes.length > 0 && this.lignes.every(l => this.selection.has(l.id));
  }

  chargerResume(garderType = true): void {
    this.chargementResume = true;
    this.erreurResume = false;
    this.corbeille.resume().subscribe({
      next: types => {
        this.groupes = ORDRE_GROUPES
          .map(groupe => {
            const duGroupe = types.filter(t => t.groupe === groupe);
            return { groupe, types: duGroupe, total: duGroupe.reduce((s, t) => s + t.nombre, 0) };
          })
          .filter(g => g.types.length > 0);
        this.chargementResume = false;
        const actuel = garderType && this.typeActif ? types.find(t => t.code === this.typeActif!.code) : undefined;
        const cible = actuel ?? types.find(t => t.nombre > 0);
        if (cible) {
          this.choisirType(cible, !!actuel);
        } else {
          this.typeActif = null;
          this.lignes = [];
          this.total = 0;
        }
      },
      error: () => {
        this.chargementResume = false;
        this.erreurResume = true;
      }
    });
  }

  choisirType(type: CorbeilleTypeResume, garderPage = false): void {
    const change = this.typeActif?.code !== type.code;
    this.typeActif = type;
    if (change) {
      this.recherche = '';
      this.page = 1;
    } else if (!garderPage) {
      this.page = 1;
    }
    this.chargerListe();
  }

  onRecherche(valeur: string): void {
    this.recherche$.next(valeur);
  }

  changerPage(page: number): void {
    this.page = page;
    this.chargerListe();
  }

  changerTaille(taille: number): void {
    this.taille = taille;
    this.page = 1;
    this.chargerListe();
  }

  chargerListe(): void {
    if (!this.typeActif) return;
    this.listeEnCours?.unsubscribe();
    this.chargementListe = true;
    this.erreurListe = false;
    this.selection.clear();
    this.listeEnCours = this.corbeille.liste(this.typeActif.code, this.page - 1, this.taille, this.recherche).subscribe({
      next: resultat => {
        this.colonnes = resultat.colonnes;
        this.lignes = resultat.lignes;
        this.total = resultat.total;
        this.chargementListe = false;
        // Page vidée par une restauration : revenir à la dernière page existante.
        if (this.lignes.length === 0 && this.total > 0 && this.page > this.pageCount) {
          this.page = this.pageCount;
          this.chargerListe();
        }
      },
      error: () => {
        this.chargementListe = false;
        this.erreurListe = true;
      }
    });
  }

  basculer(id: number): void {
    if (this.selection.has(id)) {
      this.selection.delete(id);
    } else {
      this.selection.add(id);
    }
  }

  basculerTout(): void {
    if (this.toutSelectionne) {
      this.lignes.forEach(l => this.selection.delete(l.id));
    } else {
      this.lignes.forEach(l => this.selection.add(l.id));
    }
  }

  async restaurer(ids: number[]): Promise<void> {
    if (!this.typeActif || ids.length === 0 || this.restauration) return;
    const libelleType = this.libelleType(this.typeActif.code);
    const confirme = await this.popup.showConfirmDialog(
      this.translate.instant('TRASH.confirmMessage', { count: ids.length, type: libelleType }),
      this.translate.instant('TRASH.confirmTitle')
    );
    if (!confirme) return;
    this.restauration = true;
    this.corbeille.restaurer(this.typeActif.code, ids).subscribe({
      next: res => {
        this.restauration = false;
        const avecParents = res.restaurees - ids.length;
        const message = avecParents > 0
          ? this.translate.instant('TRASH.restoredWithParents', { count: ids.length, extra: avecParents })
          : this.translate.instant('TRASH.restored', { count: res.restaurees });
        this.popup.showSuccess(message);
        this.chargerResume();
      },
      error: (err: HttpErrorResponse) => {
        this.restauration = false;
        const detail = err?.error?.message;
        this.popup.showError(detail || this.translate.instant('TRASH.restoreError'));
        this.chargerResume();
      }
    });
  }

  restaurerSelection(): void {
    this.restaurer(Array.from(this.selection));
  }

  /** Suppression définitive (irréversible) des lignes, ou de tout le type ({@code tout}). */
  async supprimerDefinitivement(ids: number[], tout = false): Promise<void> {
    if (!this.typeActif || this.restauration || (!tout && ids.length === 0)) return;
    const type = this.libelleType(this.typeActif.code);
    const message = tout
      ? this.translate.instant('TRASH.purgeAllMessage', { count: this.typeActif.nombre, type })
      : this.translate.instant('TRASH.purgeMessage', { count: ids.length, type });
    const confirme = await this.popup.showConfirmDialog(message, this.translate.instant('TRASH.purgeTitle'));
    if (!confirme) return;
    this.restauration = true;
    this.corbeille.supprimerDefinitivement(this.typeActif.code, tout ? [] : ids, tout).subscribe({
      next: res => {
        this.restauration = false;
        this.popup.showSuccess(this.translate.instant('TRASH.purged', { count: res.supprimees }));
        this.chargerResume();
      },
      error: (err: HttpErrorResponse) => {
        this.restauration = false;
        this.popup.showError(err?.error?.message || this.translate.instant('TRASH.purgeError'));
        this.chargerResume();
      }
    });
  }

  supprimerSelection(): void {
    this.supprimerDefinitivement(Array.from(this.selection));
  }

  libelleGroupe(groupe: CorbeilleGroupe): string {
    return this.traduire(`TRASH.groups.${groupe}`, groupe);
  }

  libelleType(code: string): string {
    return this.traduire(`TRASH.types.${code}`, code);
  }

  /** Libellé traduit de la colonne, sinon le nom technique rendu lisible (« date_operation » → « Date operation »). */
  libelleColonne(colonne: string): string {
    const lisible = colonne.replace(/_/g, ' ');
    return this.traduire(`TRASH.columns.${colonne}`, lisible.charAt(0).toUpperCase() + lisible.slice(1));
  }

  valeur(ligne: CorbeilleLigne, colonne: string): string {
    const v = ligne.valeurs?.[colonne];
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'boolean') return this.translate.instant(v ? 'TRASH.yes' : 'TRASH.no');
    return String(v);
  }

  dateSuppression(ligne: CorbeilleLigne): string {
    if (!ligne.supprimeLe) return '—';
    const d = new Date(ligne.supprimeLe);
    if (isNaN(d.getTime())) return ligne.supprimeLe;
    const lang = this.translate.currentLang || 'fr';
    return d.toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' });
  }

  trackLigne(_: number, ligne: CorbeilleLigne): number {
    return ligne.id;
  }

  private traduire(cle: string, defaut: string): string {
    const t = this.translate.instant(cle);
    return t && t !== cle ? t : defaut;
  }
}

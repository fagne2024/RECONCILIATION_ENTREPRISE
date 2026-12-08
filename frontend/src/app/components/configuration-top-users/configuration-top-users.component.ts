import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, finalize, takeUntil } from 'rxjs';
import {
  TopUsersConfig,
  TopUsersCategoryConfig,
  TopUsersConfigService,
  TopUserLevel,
  DEFAULT_TOP_USERS_CONFIG,
  MAX_TOP_USERS,
  MAX_TOP_USERS_CATEGORIES,
  MIN_TOP_USERS,
  KNOWN_AUDIT_EVENTS,
  KNOWN_TOP_USER_LEVELS,
  BUILTIN_CATEGORY_KEYS,
  MAX_TOP_USERS_POINTS,
  cloneTopUsersConfig
} from '../../services/top-users-config.service';
import { PopupService } from '../../services/popup.service';

/**
 * Configuration > Top utilisateurs.
 *
 * <p>Règle l'affichage du bloc « Top des utilisateurs » en tête de l'écran
 * « État des réconciliations » : activation, nombre d'utilisateurs par
 * catégorie, affichage de la variation, et liste libre des catégories
 * (ajout / suppression / libellés / critères d'audit).</p>
 */
@Component({
  selector: 'app-configuration-top-users',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './configuration-top-users.component.html',
  styleUrls: ['./configuration-top-users.component.scss']
})
export class ConfigurationTopUsersComponent implements OnInit, OnDestroy {

  private destroy$ = new Subject<void>();

  config: TopUsersConfig = cloneTopUsersConfig(DEFAULT_TOP_USERS_CONFIG);
  savedConfig: TopUsersConfig = cloneTopUsersConfig(DEFAULT_TOP_USERS_CONFIG);

  readonly minTopN = MIN_TOP_USERS;
  readonly maxTopN = MAX_TOP_USERS;
  readonly maxCategories = MAX_TOP_USERS_CATEGORIES;
  readonly topNOptions: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  readonly knownEvents = KNOWN_AUDIT_EVENTS;
  readonly knownLevels = KNOWN_TOP_USER_LEVELS;
  readonly maxPoints = MAX_TOP_USERS_POINTS;

  loading = false;
  saving = false;

  constructor(
    private topUsersConfigService: TopUsersConfigService,
    private popupService: PopupService,
    private translate: TranslateService,
    private location: Location,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get dirty(): boolean {
    return JSON.stringify(this.config) !== JSON.stringify(this.savedConfig);
  }

  get anyCategoryEnabled(): boolean {
    return this.config.categories.some(c => c.enabled);
  }

  /** Points maximum d'un utilisateur (somme des trois critères). */
  get pointsTotal(): number {
    const p = this.config.points;
    return [p.servicesPoints, p.volumePoints, p.delaiPoints]
      .reduce((acc, v) => acc + Math.max(0, Number(v) || 0), 0);
  }

  /** Plage du délai : heure de fin strictement après l'heure de début. */
  get plageValide(): boolean {
    const p = this.config.points;
    return !!p.heureDebut && !!p.heureFin && p.heureFin > p.heureDebut;
  }

  get canAddCategory(): boolean {
    return this.config.categories.length < this.maxCategories;
  }

  /** Part (en %) d'un critère dans le total des points, pour la barre de répartition. */
  partPoints(valeur: number | null | undefined): number {
    const total = this.pointsTotal;
    return total > 0 ? (Math.max(0, Number(valeur) || 0) / total) * 100 : 0;
  }

  /** Ramène le nombre d'utilisateurs saisi entre le minimum et le maximum (entier). */
  bornerTopN(): void {
    const n = Math.round(Number(this.config.topN));
    this.config.topN = Number.isFinite(n) ? Math.min(this.maxTopN, Math.max(this.minTopN, n)) : this.savedConfig.topN;
  }

  // ---- Catégories repliables (la première est ouverte au chargement) ----
  private categoriesOuvertes = new Set<string>();

  estOuverte(category: TopUsersCategoryConfig): boolean {
    return this.categoriesOuvertes.has(category.id);
  }

  basculerCategorie(category: TopUsersCategoryConfig): void {
    if (!this.categoriesOuvertes.delete(category.id)) {
      this.categoriesOuvertes.add(category.id);
    }
  }

  private ouvrirPremiereCategorie(): void {
    this.categoriesOuvertes = new Set(this.config.categories.slice(0, 1).map(c => c.id));
  }

  trackByCategoryId = (index: number, item: TopUsersCategoryConfig): string => item?.id ?? String(index);

  load(): void {
    this.loading = true;
    this.topUsersConfigService.load(true).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: config => {
        this.config = cloneTopUsersConfig(config);
        this.savedConfig = cloneTopUsersConfig(config);
        this.chargerLignesTaux();
        this.ouvrirPremiereCategorie();
      },
      error: err => {
        console.error('Erreur chargement configuration Top utilisateurs:', err);
        this.popupService.showError(this.t('CFG.topUsers.loadError', 'Erreur lors du chargement de la configuration'));
      }
    });
  }

  save(): void {
    this.bornerTopN();
    if (!this.anyCategoryEnabled) {
      this.popupService.showWarning(this.t('CFG.topUsers.noCategory', 'Sélectionnez au moins une catégorie à afficher.'));
      return;
    }
    if (!this.plageValide) {
      this.popupService.showWarning(this.t('CFG.topUsers.pointsPlageInvalide',
        'L\'heure de fin du délai doit être après l\'heure de début.'));
      return;
    }
    this.saving = true;
    this.topUsersConfigService.save(this.config).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.saving = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: config => {
        this.config = cloneTopUsersConfig(config);
        this.savedConfig = cloneTopUsersConfig(config);
        this.chargerLignesTaux();
        this.popupService.showSuccess(this.t('CFG.topUsers.saveSuccess', 'Configuration enregistrée avec succès.'));
      },
      error: err => {
        console.error('Erreur enregistrement configuration Top utilisateurs:', err);
        this.popupService.showError(this.t('CFG.topUsers.saveError', 'Erreur lors de l\'enregistrement de la configuration.'));
      }
    });
  }

  resetDefaults(): void {
    this.config = cloneTopUsersConfig(DEFAULT_TOP_USERS_CONFIG);
    this.chargerLignesTaux();
    this.ouvrirPremiereCategorie();
  }

  // ---- Taux de conversion des volumes vers le XOF ----
  /** Lignes éditées (devise, taux) ; recopiées dans config.points.tauxXof à chaque saisie. */
  tauxLignes: { devise: string; taux: number | null }[] = [];

  private chargerLignesTaux(): void {
    this.tauxLignes = Object.entries(this.config.points.tauxXof || {})
      .map(([devise, taux]) => ({ devise, taux }));
  }

  /** Recopie les lignes valides (devise de 3 lettres, taux > 0) dans la configuration. */
  syncTaux(): void {
    const taux: Record<string, number> = {};
    for (const ligne of this.tauxLignes) {
      const devise = (ligne.devise || '').trim().toUpperCase();
      const valeur = Number(ligne.taux);
      if (/^[A-Z]{3}$/.test(devise) && devise !== 'XOF' && devise !== 'XAF'
        && ligne.taux !== null && Number.isFinite(valeur) && valeur > 0) {
        taux[devise] = valeur;
      }
    }
    this.config.points.tauxXof = taux;
  }

  ajouterTaux(): void {
    this.tauxLignes = [...this.tauxLignes, { devise: '', taux: null }];
  }

  retirerTaux(index: number): void {
    this.tauxLignes = this.tauxLignes.filter((_, i) => i !== index);
    this.syncTaux();
  }

  addCategory(): void {
    if (!this.canAddCategory) {
      return;
    }
    const id = this.uniqueCategoryId('cat');
    this.config.categories = [
      ...this.config.categories,
      { id, title: null, actionLabel: null, events: [], levels: [], enabled: true }
    ];
    this.categoriesOuvertes.add(id);
  }

  removeCategory(index: number): void {
    this.config.categories = this.config.categories.filter((_, i) => i !== index);
  }

  moveCategory(index: number, direction: -1 | 1): void {
    const target = index + direction;
    if (target < 0 || target >= this.config.categories.length) {
      return;
    }
    const categories = [...this.config.categories];
    [categories[index], categories[target]] = [categories[target], categories[index]];
    this.config.categories = categories;
  }

  isEventSelected(category: TopUsersCategoryConfig, event: string): boolean {
    return category.events.includes(event);
  }

  toggleEvent(category: TopUsersCategoryConfig, event: string): void {
    category.events = category.events.includes(event)
      ? category.events.filter(e => e !== event)
      : [...category.events, event];
  }

  isLevelSelected(category: TopUsersCategoryConfig, level: TopUserLevel): boolean {
    return category.levels.includes(level);
  }

  toggleLevel(category: TopUsersCategoryConfig, level: TopUserLevel): void {
    category.levels = category.levels.includes(level)
      ? category.levels.filter(l => l !== level)
      : [...category.levels, level];
  }

  /** Clé i18n du libellé d'un événement d'audit. */
  eventLabelKey(event: string): string {
    return `CFG.topUsers.evt.${event}`;
  }

  /** Clé i18n du libellé d'un niveau de traitement. */
  levelLabelKey(level: TopUserLevel): string {
    return `CFG.topUsers.lvl.${level}`;
  }

  /** Placeholder du titre : traduction par défaut pour les catégories standard. */
  titlePlaceholder(category: TopUsersCategoryConfig): string {
    const builtin = BUILTIN_CATEGORY_KEYS[category.id];
    if (builtin) {
      return this.translate.instant(builtin.titleKey);
    }
    return this.t('CFG.topUsers.titlePlaceholder', 'Nom de la catégorie');
  }

  /** Placeholder du libellé d'action : traduction par défaut pour les catégories standard. */
  actionPlaceholder(category: TopUsersCategoryConfig): string {
    const builtin = BUILTIN_CATEGORY_KEYS[category.id];
    if (builtin) {
      return this.translate.instant(builtin.actionLabelKey);
    }
    return this.t('CFG.topUsers.actionLabelPlaceholder', 'Libellé affiché');
  }

  /** Y a-t-il des critères (sinon la catégorie prend TOUTES les actions) ? */
  hasNoCriteria(category: TopUsersCategoryConfig): boolean {
    return category.events.length === 0 && category.levels.length === 0;
  }

  close(): void {
    this.location.back();
  }

  private uniqueCategoryId(base: string): string {
    const existing = new Set(this.config.categories.map(c => c.id));
    let index = this.config.categories.length + 1;
    let id = `${base}-${index}`;
    while (existing.has(id)) {
      index++;
      id = `${base}-${index}`;
    }
    return id;
  }

  private t(key: string, fallback: string): string {
    const value = this.translate.instant(key);
    return value && value !== key ? value : fallback;
  }
}

import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';
import { EcartMontantItem } from '../../utils/ecarts-montant.util';
import { SharedModule } from '../../shared/shared.module';

/**
 * Pop-up de décision sur les écarts de montant (clé trouvée, montant différent) : pour chaque
 * ligne, garder l'écart ou l'ajouter aux correspondances. Aucune fermeture sans décision : la
 * colonne technique des écarts n'est retirée qu'une fois la décision appliquée.
 */
@Component({
  selector: 'app-ecarts-montant-popup',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './ecarts-montant-popup.component.html',
  styleUrls: ['./ecarts-montant-popup.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EcartsMontantPopupComponent implements OnChanges {
  @Input() items: EcartMontantItem[] = [];
  @Input() busy = false;
  /** Identifiants des écarts à ajouter aux correspondances (vide = tout garder en écart). */
  @Output() valider = new EventEmitter<string[]>();

  readonly pageSize = 100;
  page = 1;
  seuil: number | null = null;
  coches = new Set<string>();

  get avecService(): boolean {
    return this.items.some(i => !!i.service);
  }

  get pages(): number {
    return Math.max(1, Math.ceil(this.items.length / this.pageSize));
  }

  get lignesPage(): EcartMontantItem[] {
    const debut = (this.page - 1) * this.pageSize;
    return this.items.slice(debut, debut + this.pageSize);
  }

  ngOnChanges(): void {
    this.page = 1;
    this.coches = new Set<string>();
  }

  basculer(item: EcartMontantItem, coche: boolean): void {
    const suivant = new Set(this.coches);
    if (coche) {
      suivant.add(item.id);
    } else {
      suivant.delete(item.id);
    }
    this.coches = suivant;
  }

  toutCocher(): void {
    this.coches = new Set(this.items.map(i => i.id));
  }

  toutDecocher(): void {
    this.coches = new Set<string>();
  }

  /** Coche (sans rien décocher) les écarts dont la différence est inférieure ou égale au seuil. */
  cocherSousSeuil(): void {
    const seuil = Number(this.seuil);
    if (this.seuil === null || !Number.isFinite(seuil) || seuil < 0) {
      return;
    }
    const suivant = new Set(this.coches);
    this.items
      .filter(i => i.difference !== null && i.difference <= seuil + 1e-9)
      .forEach(i => suivant.add(i.id));
    this.coches = suivant;
  }

  allerPage(page: number): void {
    this.page = Math.min(this.pages, Math.max(1, page));
  }

  toutGarder(): void {
    if (!this.busy) {
      this.valider.emit([]);
    }
  }

  confirmer(): void {
    if (!this.busy) {
      this.valider.emit([...this.coches]);
    }
  }

  trackById(_: number, item: EcartMontantItem): string {
    return item.id;
  }
}

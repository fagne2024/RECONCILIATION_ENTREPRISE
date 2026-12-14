import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { GroupeDiffusion, GroupesMailingService } from '../../../services/groupes-mailing.service';

/**
 * Choix de groupes de diffusion en À / Cc, à placer sous les champs d'adresses d'un envoi
 * d'e-mail. Ne s'affiche que si l'entreprise a des groupes. Les groupes choisis sont
 * transmis au serveur sous la forme « groupe:<id> » (voir {@link GroupesMailingService}).
 */
@Component({
  selector: 'app-groupes-mailing-picker',
  standalone: true,
  imports: [CommonModule, TranslateModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gmp" *ngIf="groupes.length" role="group" [attr.aria-label]="'MAIL.groups' | translate">
      <span class="gmp-label"><i class="fas fa-users" aria-hidden="true"></i> {{ 'MAIL.groups' | translate }}</span>
      <div class="gmp-list">
        <div class="gmp-item" *ngFor="let g of groupes" [title]="g.membres.join(', ')">
          <span class="gmp-name">{{ g.nom }} <small>({{ g.membres.length }})</small></span>
          <button type="button" class="gmp-toggle" [class.on]="groupesTo.includes(g.id)" [disabled]="disabled"
                  [attr.aria-pressed]="groupesTo.includes(g.id)" (click)="basculer('to', g.id)">
            {{ (showCc ? 'MAIL.groupTo' : 'MAIL.groupAdd') | translate }}
          </button>
          <button type="button" class="gmp-toggle" *ngIf="showCc" [class.on]="groupesCc.includes(g.id)" [disabled]="disabled"
                  [attr.aria-pressed]="groupesCc.includes(g.id)" (click)="basculer('cc', g.id)">
            {{ 'MAIL.groupCc' | translate }}
          </button>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .gmp { display: flex; flex-direction: column; gap: 6px; margin: 6px 0; }
    .gmp-label { font-size: 12.5px; font-weight: 600; color: var(--color-text-muted); }
    .gmp-list { display: flex; flex-wrap: wrap; gap: 6px; }
    .gmp-item {
      display: inline-flex; align-items: center; gap: 4px; padding: 3px 4px 3px 10px;
      border: var(--border-width, 1px) solid var(--color-border-strong); border-radius: 999px;
      background: var(--color-surface); font-size: 12.5px;
    }
    .gmp-name { font-weight: 600; color: var(--color-text-primary); }
    .gmp-name small { font-weight: 500; color: var(--color-text-muted); }
    .gmp-toggle {
      padding: 2px 8px; border: var(--border-width, 1px) solid var(--color-border-strong); border-radius: 999px;
      background: transparent; color: var(--color-text-primary); font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer;
    }
    .gmp-toggle.on { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-accent-contrast); }
    .gmp-toggle:disabled { opacity: .55; cursor: default; }
    .gmp-toggle:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  `]
})
export class GroupesMailingPickerComponent implements OnInit {
  /** Groupes choisis en À. */
  @Input() groupesTo: number[] = [];
  /** Groupes choisis en Cc. */
  @Input() groupesCc: number[] = [];
  /** false : un seul bouton « Ajouter » (écrans sans copie). */
  @Input() showCc = true;
  @Input() disabled = false;
  @Output() groupesToChange = new EventEmitter<number[]>();
  @Output() groupesCcChange = new EventEmitter<number[]>();

  groupes: GroupeDiffusion[] = [];

  constructor(private service: GroupesMailingService, private cdr: ChangeDetectorRef) {}

  async ngOnInit(): Promise<void> {
    this.groupes = this.service.groupesCharges;
    this.groupes = await this.service.lister();
    this.cdr.markForCheck();
  }

  basculer(champ: 'to' | 'cc', id: number): void {
    const to = [...(this.groupesTo || [])];
    const cc = [...(this.groupesCc || [])];
    const cible = champ === 'to' ? to : cc;
    const autre = champ === 'to' ? cc : to;
    const i = cible.indexOf(id);
    if (i >= 0) {
      cible.splice(i, 1);
    } else {
      cible.push(id);
      const j = autre.indexOf(id);
      if (j >= 0) autre.splice(j, 1);
    }
    this.groupesTo = to;
    this.groupesCc = cc;
    this.groupesToChange.emit(to);
    if (this.showCc) this.groupesCcChange.emit(cc);
  }
}

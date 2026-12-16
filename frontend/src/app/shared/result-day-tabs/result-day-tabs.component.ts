import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';

/** Réconciliation sur plusieurs dates : un onglet par date (rien n'est affiché sans date). */
@Component({
    selector: 'app-result-day-tabs',
    standalone: true,
    imports: [CommonModule, TranslateModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="result-day-tabs" *ngIf="days.length">
            <button type="button" class="result-day-tab" *ngFor="let day of days"
                [class.active]="selectedDay === day" [attr.aria-pressed]="selectedDay === day" (click)="select(day)">
                📅 {{ day ? (day | date:'dd/MM/yyyy') : ('RES.dailyNoDate' | translate) }}
            </button>
            <span class="result-day-loading" *ngIf="loading">⏳ {{ 'RES.loadingDayDetails' | translate }}</span>
        </div>
    `,
    styles: [`
        .result-day-tabs {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            margin: 0 0 16px;
        }

        .result-day-tab {
            padding: 8px 16px;
            border: 1px solid var(--color-border);
            border-radius: 8px;
            background: var(--color-surface);
            color: var(--color-text-primary);
            cursor: pointer;
            font-weight: 500;
        }

        .result-day-tab.active {
            background: var(--color-accent);
            border-color: var(--color-accent);
            color: var(--color-accent-contrast);
        }

        .result-day-loading {
            color: var(--color-text-muted);
        }
    `]
})
export class ResultDayTabsComponent {
    @Input() days: string[] = [];
    @Input() selectedDay: string | null = null;
    @Input() loading = false;
    @Output() dayChange = new EventEmitter<string>();

    select(day: string): void {
        if (day !== this.selectedDay) {
            this.dayChange.emit(day);
        }
    }
}

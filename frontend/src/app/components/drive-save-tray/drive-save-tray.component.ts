import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import { map } from 'rxjs';
import { DriveSaveService, DriveSaveTask } from '../../services/drive-save.service';

/**
 * Notification globale des enregistrements sur le drive dont le pop-up a été masqué :
 * avancement, puis issue (lien vers le fichier ou erreur) jusqu'à fermeture par l'utilisateur.
 */
@Component({
  selector: 'app-drive-save-tray',
  standalone: true,
  imports: [CommonModule, TranslateModule],
  templateUrl: './drive-save-tray.component.html',
  styleUrls: ['./drive-save-tray.component.scss']
})
export class DriveSaveTrayComponent {
  readonly tasks$ = this.service.tasks$.pipe(map(tasks => tasks.filter(t => t.background)));

  constructor(private service: DriveSaveService) {}

  dismiss(task: DriveSaveTask): void {
    this.service.dismiss(task.id);
  }

  trackById(_: number, t: DriveSaveTask): number {
    return t.id;
  }
}

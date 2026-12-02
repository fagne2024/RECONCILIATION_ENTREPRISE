import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { Subscription } from 'rxjs';
import { TraitementBackgroundService, TraitementBackgroundJob } from '../../services/traitement-background.service';
import { DriveSaveFile } from '../drive-save-dialog/drive-save-dialog.component';

@Component({
  selector: 'app-traitement-job-banner',
  templateUrl: './traitement-job-banner.component.html',
  styleUrls: ['./traitement-job-banner.component.scss']
})
export class TraitementJobBannerComponent implements OnInit, OnDestroy {
  job: TraitementBackgroundJob | null = null;
  isDownloading = false;
  /** Fichiers proposés dans le pop-up « Enregistrer sur le drive » (null = fermé). */
  driveSaveFichiers: DriveSaveFile[] | null = null;
  private subs = new Subscription();

  constructor(
    private service: TraitementBackgroundService,
    private cd: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.subs.add(this.service.job$.subscribe(job => {
      this.job = job;
      this.cd.detectChanges();
    }));
    this.subs.add(this.service.isDownloading$.subscribe(d => {
      this.isDownloading = d;
      this.cd.detectChanges();
    }));
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
  }

  download(): void {
    void this.service.downloadResults();
  }

  /** « Enregistrer sur le drive » : fichier(s) produit(s) par le traitement automatique. */
  saveToDrive(): void {
    const job = this.job;
    if (!job || job.status !== 'done' || !job.results.length) return;
    this.driveSaveFichiers = job.results.map(r => ({
      name: r.outputName,
      modelName: job.modelName,
      rows: r.exportRows,
      columns: r.exportColumns
    }));
  }

  clear(): void {
    this.service.clear();
  }
}

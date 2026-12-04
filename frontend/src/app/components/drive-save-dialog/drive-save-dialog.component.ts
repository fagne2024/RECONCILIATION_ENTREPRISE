import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subscription, firstValueFrom } from 'rxjs';
import { DriveDestination, DriveSaveResult, DriveSaveService, DriveSaveTask } from '../../services/drive-save.service';
import { ENV_COLUMN_OPTIONS } from '../../services/auto-processing.service';

/** Fichier final proposé au rangement : lignes (CSV construit ici) ou contenu déjà prêt. */
export interface DriveSaveFile {
  name: string;
  /** Modèle appliqué (aide à proposer la destination et le service). */
  modelName?: string | null;
  rows?: Record<string, unknown>[];
  columns?: string[];
  /** Libellés d'en-tête à l'export (ex. GRX → PAYS). */
  headerLabels?: Record<string, string>;
  /** Contenu prêt (ex. export serveur) ; sinon le CSV est construit à partir des lignes. */
  blob?: () => Promise<Blob>;
}

/**
 * Pop-up « Enregistrer sur le drive » : range le fichier final d'un traitement dans l'arborescence
 * SharePoint d'un onglet « Modèles transaction ». La destination est proposée d'après le nom du
 * fichier et le modèle (TRXGU1 → onglet TRXGU1, USSDGU1 → USSDGU1, sinon PARTENAIRE), le pays et
 * l'environnement d'après les colonnes PAYS / ENV, la date d'après le nom.
 *
 * L'envoi est porté par {@link DriveSaveService} : pendant l'enregistrement, « Masquer » (ou fermer)
 * libère l'écran et la notification globale (app-drive-save-tray) annonce l'issue.
 */
@Component({
  selector: 'app-drive-save-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslateModule],
  templateUrl: './drive-save-dialog.component.html',
  styleUrls: ['./drive-save-dialog.component.scss']
})
export class DriveSaveDialogComponent implements OnInit, OnChanges, OnDestroy {

  @Input() fichiers: DriveSaveFile[] = [];
  @Output() closed = new EventEmitter<DriveSaveResult | null>();

  readonly envOptions = ENV_COLUMN_OPTIONS;

  destinations: DriveDestination[] = [];
  loading = true;
  saving = false;
  error: string | null = null;
  result: DriveSaveResult | null = null;

  /** Enregistrement suivi par ce pop-up (porté par le service). */
  private taskId: number | null = null;
  private tasksSub?: Subscription;

  index = 0;
  form = { destination: null as number | null, pays: '', service: '', env: '', date: '', fileName: '' };

  constructor(
    private service: DriveSaveService,
    private translate: TranslateService,
    private cdr: ChangeDetectorRef
  ) {}

  async ngOnInit(): Promise<void> {
    this.tasksSub = this.service.tasks$.subscribe(() => this.syncTask());
    try {
      this.destinations = await firstValueFrom(this.service.destinations());
    } catch (err: any) {
      this.error = err?.error?.error || this.t('errLoad');
    }
    this.loading = false;
    this.propose();
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.tasksSub?.unsubscribe();
    // Pop-up retiré (page quittée…) pendant l'envoi : la notification globale prend le relais.
    this.releaseTask();
  }

  /** Reflète l'état de l'enregistrement suivi (en cours, enregistré, en erreur). */
  private syncTask(): void {
    const t: DriveSaveTask | undefined = this.taskId != null ? this.service.task(this.taskId) : undefined;
    if (!t) return;
    this.saving = t.status === 'running';
    this.result = t.result;
    this.error = t.error;
    this.cdr.markForCheck();
  }

  /** En cours → passe en arrière-plan ; terminé → déjà vu ici, la tâche est écartée. */
  private releaseTask(): void {
    if (this.taskId == null) return;
    if (this.service.task(this.taskId)?.status === 'running') {
      this.service.sendToBackground(this.taskId);
    } else {
      this.service.dismiss(this.taskId);
    }
    this.taskId = null;
  }

  ngOnChanges(): void {
    this.index = 0;
    if (!this.loading) this.propose();
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant('DRV.' + key, params);
  }

  get fichier(): DriveSaveFile | undefined {
    return this.fichiers[this.index];
  }

  get destination(): DriveDestination | undefined {
    return this.destinations.find(d => d.id === this.form.destination);
  }

  get isPartner(): boolean {
    return this.destination?.roleFichiers === 'PARTENAIRE';
  }

  selectFichier(i: number): void {
    if (this.saving) return;
    this.releaseTask();
    this.index = i;
    this.result = null;
    this.error = null;
    this.propose();
  }

  /** Destination, pays, environnement, service et date proposés pour le fichier affiché. */
  propose(): void {
    const f = this.fichier;
    if (!f) return;
    const name = f.name || '';
    const textes = `${name} ${f.modelName || ''}`.toUpperCase();
    const compact = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const bo = this.destinations.filter(d => d.roleFichiers === 'BO');
    const partner = this.destinations.find(d => d.roleFichiers === 'PARTENAIRE');
    const boTrouve = bo.find(d => compact(textes).includes(compact(d.dossier)) || compact(textes).includes(compact(d.libelle)));
    this.form.destination = (boTrouve || partner || this.destinations[0])?.id ?? null;

    const colonnesPays = ['PAYS', 'GRX', 'COUNTRY', 'CODE PAYS'];
    // BO de plusieurs pays : fichier global (TRXGU1 › BET › mois), sans dossier pays
    this.form.pays = !this.isPartner && this.valeursDistinctes(f, colonnesPays) > 1 ? ''
      : this.valeurFrequente(f, colonnesPays)
        || (/(?:^|[_\-\s])([A-Z]{2})(?=[_\-\s.]|$)/.exec(name.toUpperCase())?.[1] ?? '');
    this.form.env = this.valeurFrequente(f, ['ENV', 'ENVIRONNEMENT'])
      || (ENV_COLUMN_OPTIONS.find(e => new RegExp(`(^|[^A-Z])${e}([^A-Z]|$)`).test(name.toUpperCase())) ?? '');
    this.form.service = this.serviceDepuis(f);
    this.form.date = this.dateDepuis(name) || DriveSaveDialogComponent.iso(DriveSaveDialogComponent.hier());
    this.form.fileName = name.replace(/\.(xlsx?|xlsm)$/i, '.csv') || 'resultat.csv';
    if (!/\.[a-z0-9]+$/i.test(this.form.fileName)) this.form.fileName += '.csv';
  }

  /** Valeur la plus fréquente (500 premières lignes) d'une des colonnes citées, en majuscules. */
  private valeurFrequente(f: DriveSaveFile, noms: string[]): string {
    const counts = this.comptes(f, noms, 500);
    let best = '';
    let max = 0;
    counts.forEach((n, v) => { if (n > max) { max = n; best = v; } });
    return best;
  }

  /** Nombre de valeurs différentes d'une des colonnes citées (toutes les lignes). */
  private valeursDistinctes(f: DriveSaveFile, noms: string[]): number {
    return this.comptes(f, noms).size;
  }

  /** Occurrences des valeurs (en majuscules) de la première colonne citée présente dans le fichier. */
  private comptes(f: DriveSaveFile, noms: string[], limite?: number): Map<string, number> {
    const counts = new Map<string, number>();
    const rows = f.rows || [];
    if (!rows.length) return counts;
    const cols = f.columns?.length ? f.columns : Object.keys(rows[0] || {});
    const norm = (s: string) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z]/g, '');
    const col = cols.find(c => noms.some(n => norm(c) === norm(n)));
    if (!col) return counts;
    for (const r of limite ? rows.slice(0, limite) : rows) {
      const v = String(r[col] ?? '').trim().toUpperCase();
      if (v) counts.set(v, (counts.get(v) || 0) + 1);
    }
    return counts;
  }

  /** Service partenaire : nom du modèle (« Modèle basé sur AIRTELGA.csv » → AIRTELGA), sinon début du nom du fichier. */
  private serviceDepuis(f: DriveSaveFile): string {
    const modele = (f.modelName || '').replace(/^mod[eè]le\s+bas[eé]\s+sur\s+/i, '').replace(/\.(csv|xlsx?)$/i, '').trim();
    const source = modele || (f.name || '').replace(/\.[^.]+$/, '');
    const token = source.split(/[_\s\-]+/).find(p => /[A-Za-z]{3,}/.test(p));
    return (token || '').toUpperCase();
  }

  /** Date portée par le nom : AAAAMMJJ, AAAA-MM-JJ ou JJ-MM-AAAA (séparateurs - _ .). */
  private dateDepuis(name: string): string {
    const valide = (y: string, m: string, d: string) => {
      const dt = new Date(Number(y), Number(m) - 1, Number(d));
      return dt.getFullYear() === Number(y) && dt.getMonth() === Number(m) - 1 && dt.getDate() === Number(d)
        ? `${y}-${m}-${d}` : '';
    };
    let m = /(?<!\d)(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?!\d)/.exec(name);
    if (m) {
      const v = valide(m[1], m[2], m[3]);
      if (v) return v;
    }
    m = /(?<!\d)(\d{2})[-_.](\d{2})[-_.](20\d{2})(?!\d)/.exec(name);
    return m ? valide(m[3], m[2], m[1]) : '';
  }

  private static hier(): Date {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return d;
  }

  private static iso(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** Mois en toutes lettres de la date choisie (dossier créé s'il n'existe pas). */
  get moisLabel(): string {
    if (!this.form.date) return '…';
    const [y, mo] = this.form.date.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString('fr-FR', { month: 'long' }).replace(/^./, c => c.toUpperCase());
  }

  /** Chemin affiché (les dossiers existants sont réutilisés, les autres créés). */
  get cheminApercu(): string {
    const d = this.destination;
    if (!d) return '';
    const env = this.form.env.trim().toUpperCase();
    const pays = this.form.pays.trim().toUpperCase();
    const service = this.form.service.trim();
    // Niveaux dans l'ordre de l'onglet ; un niveau sans valeur est sauté (BO sans pays = fichier global)
    const niveaux = d.niveaux?.length ? d.niveaux : this.isPartner ? ['PAYS', 'SERVICE', 'ENV', 'MOIS'] : ['PAYS', 'ENV', 'MOIS'];
    const parts = [d.dossier];
    for (const n of niveaux) {
      if (n.startsWith('DOSSIER:')) {
        parts.push(n.substring('DOSSIER:'.length));
      } else if (n === 'MOIS') {
        parts.push(this.moisLabel);
      } else if (n === 'PAYS') {
        if (pays) parts.push(pays); else if (this.isPartner) parts.push('…');
      } else if (n === 'SERVICE' && this.isPartner) {
        parts.push(service || '…');
      } else if (n === 'ENV') {
        if (env) parts.push(env); else if (!this.isPartner && !pays) parts.push('…');
      }
    }
    if (!niveaux.includes('MOIS')) parts.push(this.moisLabel);
    return parts.join(' › ');
  }

  get canSave(): boolean {
    const pays = !!this.form.pays.trim();
    const env = !!this.form.env.trim();
    return !!this.destination?.lienRenseigne && !!this.form.date && !this.saving
      && (this.isPartner ? pays && !!this.form.service.trim() : pays || env);
  }

  /** Fichier BO sans pays : rangé comme fichier global (tous pays). */
  get isGlobal(): boolean {
    return !this.isPartner && !this.form.pays.trim();
  }

  save(): void {
    const f = this.fichier;
    const d = this.destination;
    if (!f || !d || !this.canSave) return;
    this.releaseTask();
    this.error = null;
    this.result = null;
    const task = this.service.start({
      destination: d.id,
      pays: this.form.pays.trim().toUpperCase(),
      service: this.isPartner ? this.form.service.trim().toUpperCase() : null,
      env: this.form.env.trim().toUpperCase() || null,
      date: this.form.date,
      fileName: this.form.fileName.trim() || 'resultat.csv'
    }, () => (f.blob ? f.blob() : this.buildCsv(f)), this.t('errSave'));
    this.taskId = task.id;
    this.syncTask();
  }

  /** Masque le pop-up pendant l'enregistrement : l'envoi continue, une notification annonce la fin. */
  hide(): void {
    this.releaseTask();
    this.closed.emit(null);
  }

  /** CSV « ; » UTF-8, valeurs sans « ; » ni retour à la ligne (lecture par la synchronisation et le Lanceur). */
  private buildCsv(f: DriveSaveFile): Blob {
    const rows = f.rows || [];
    const cols = f.columns?.length ? f.columns : Object.keys(rows[0] || {});
    const clean = (v: unknown) => String(v ?? '').replace(/[;\r\n"]/g, ' ').trim();
    const lines = [cols.map(c => clean(f.headerLabels?.[c] ?? c)).join(';')];
    for (const r of rows) lines.push(cols.map(c => clean(r[c])).join(';'));
    return new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  }

  close(): void {
    if (this.saving) {
      this.hide();
      return;
    }
    const result = this.result;
    this.releaseTask();
    this.closed.emit(result);
  }
}

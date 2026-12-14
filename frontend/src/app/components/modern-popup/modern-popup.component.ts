import { Component, Input, Output, EventEmitter, OnInit, OnDestroy } from '@angular/core';
import { I18nService } from '../../services/i18n/i18n.service';
import { attachDialogA11y } from '../../shared/ui/dialog/dialog-a11y';

export interface PopupConfig {
  title?: string;
  message: string;
  type?: 'info' | 'success' | 'warning' | 'error' | 'confirm';
  showCancelButton?: boolean;
  cancelText?: string;
  confirmText?: string;
  linesSaved?: number;
}

export interface EmailComposeOptions {
  title: string;
  intro?: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  body?: string;
  /** Groupes de diffusion proposés en À / Cc (rien n'est affiché si la liste est vide). */
  groupes?: { id: number; nom: string; membres: string[] }[];
  groupesTo?: number[];
  groupesCc?: number[];
  /** Seulement les destinataires (À + groupes) : ni copie, ni objet, ni message. */
  recipientsOnly?: boolean;
  /** Destinataires et copie seulement (objet et message rédigés par le serveur). */
  hideMessage?: boolean;
  /** Envoi possible sans destinataire (ex. l'utilisateur connecté est déjà inclus). */
  allowEmptyTo?: boolean;
  /** Aide affichée sous les champs d'adresses. */
  hint?: string;
  /** Libellé du bouton d'annulation (défaut : « Plus tard »). */
  cancelLabel?: string;
}

export interface EmailComposeResult {
  /** Adresses saisies, suivies des groupes choisis sous la forme « groupe:<id> ». */
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

@Component({
  selector: 'app-modern-popup',
  templateUrl: './modern-popup.component.html',
  styleUrls: ['./modern-popup.component.scss']
})
export class ModernPopupComponent implements OnInit, OnDestroy {
  @Input() config: PopupConfig;
  @Input() isVisible: boolean = false;
  @Output() confirm = new EventEmitter<void>();
  @Output() cancel = new EventEmitter<void>();
  @Output() close = new EventEmitter<void>();

  constructor() { }

  ngOnInit(): void {
    // Empêcher le scroll du body quand le popup est ouvert
    if (this.isVisible) {
      document.body.style.overflow = 'hidden';
    }
  }

  ngOnDestroy(): void {
    // Restaurer le scroll du body
    document.body.style.overflow = 'auto';
  }

  private static escapeHtml(text: string | undefined | null): string {
    if (text == null || text === '') {
      return '';
    }
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  onConfirm(): void {
    this.confirm.emit();
    this.closePopup();
  }

  onCancel(): void {
    this.cancel.emit();
    this.closePopup();
  }

  onClose(): void {
    this.close.emit();
    this.closePopup();
  }

  /** Laisse le navigateur fermer le popup avant de reprendre le traitement lourd. */
  private static scheduleAfterPopupClose<T>(value: T, resolve: (v: T) => void): void {
    requestAnimationFrame(() => setTimeout(() => resolve(value), 0));
  }

  private closePopup(): void {
    this.isVisible = false;
    document.body.style.overflow = 'auto';
  }

  // Méthode statique pour afficher un popup d'information
  static showInfo(message: string, title: string = I18nService.t('POPUP.info')): Promise<void> {
    return this.showPopup({
      title,
      message,
      type: 'info'
    });
  }

  // Méthode statique pour afficher un popup de succès
  static showSuccess(message: string, title: string = I18nService.t('POPUP.success')): Promise<void> {
    return this.showPopup({
      title,
      message,
      type: 'success'
    });
  }

  // Méthode statique pour afficher un popup d'avertissement
  static showWarning(message: string, title: string = I18nService.t('POPUP.warning')): Promise<void> {
    return this.showPopup({
      title,
      message,
      type: 'warning'
    });
  }

  // Méthode statique pour afficher un popup d'erreur
  static showError(message: string, title: string = I18nService.t('POPUP.error')): Promise<void> {
    return this.showPopup({
      title,
      message,
      type: 'error'
    });
  }

  // Méthode statique pour afficher un popup de confirmation
  static showConfirm(message: string, title: string = I18nService.t('POPUP.confirm')): Promise<boolean> {
    return this.showPopup({
      title,
      message,
      type: 'confirm',
      showCancelButton: true,
      cancelText: I18nService.t('COMMON.actions.cancel'),
      confirmText: I18nService.t('COMMON.actions.confirm')
    });
  }

  // Méthode statique pour afficher un popup de sauvegarde
  static showSaveSuccess(linesSaved: number = 1): Promise<void> {
    return this.showPopup({
      title: I18nService.t('POPUP.saved'),
      message: I18nService.t('POPUP.savedMessage'),
      type: 'success',
      linesSaved
    });
  }

  public static showPopup(config: PopupConfig): Promise<any> {
    return new Promise((resolve) => {
      const title = ModernPopupComponent.escapeHtml(config.title || I18nService.t('POPUP.notification'));
      const message = ModernPopupComponent.escapeHtml(config.message);
      const cancelLabel = ModernPopupComponent.escapeHtml(config.cancelText || I18nService.t('COMMON.actions.cancel'));
      const confirmLabel = ModernPopupComponent.escapeHtml(config.confirmText || I18nService.t('COMMON.actions.ok'));

      // Créer un élément popup dynamiquement
      const popupElement = document.createElement('div');
      popupElement.className = 'modern-popup-overlay ds-dialog';
      popupElement.innerHTML = `
        <div class="modern-popup">
          <div class="popup-accent"></div>
          <div class="popup-header">
            <h3 class="popup-title">${title}</h3>
            <button type="button" class="popup-close" aria-label="${I18nService.t('COMMON.actions.close')}"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${message}</p>
            ${config.linesSaved ? `<p class="popup-lines-saved">${I18nService.t('POPUP.savedLines', { count: config.linesSaved })}</p>` : ''}
          </div>
          <div class="popup-actions">
            ${config.showCancelButton ? `<button type="button" class="popup-btn popup-btn-cancel">${cancelLabel}</button>` : ''}
            <button type="button" class="popup-btn popup-btn-primary popup-btn-${config.type || 'info'}">${confirmLabel}</button>
          </div>
        </div>
      `;

      // Styles alignés ReconciliApp / référentiel services (Sora, navy, tons chauds)

      document.body.appendChild(popupElement);
      const a11y = attachDialogA11y(popupElement, {
        closeLabel: I18nService.t('COMMON.actions.close'),
        role: config.type === 'confirm' || config.type === 'error' ? 'alertdialog' : 'dialog'
      });

      // Empêcher le scroll du body
      document.body.style.overflow = 'hidden';

      // Nettoyer les styles après fermeture
      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      // Ajouter les event listeners pour la fermeture
      popupElement.addEventListener('click', (e) => {
        if (e.target === popupElement) {
          popupElement.remove();
          cleanup();
          resolve(false);
        }
      });

      // Ajouter les event listeners pour les boutons
      const closeButton = popupElement.querySelector('.popup-close');
      if (closeButton) {
        closeButton.addEventListener('click', () => {
          popupElement.remove();
          cleanup();
          document.removeEventListener('keydown', handleEscape);
          resolve(false);
        });
      }

      const cancelButton = popupElement.querySelector('.popup-btn-cancel');
      if (cancelButton) {
        cancelButton.addEventListener('click', () => {
          popupElement.remove();
          cleanup();
          document.removeEventListener('keydown', handleEscape);
          resolve(false);
        });
      }

      const confirmButton = popupElement.querySelector('.popup-btn-primary');
      if (confirmButton) {
        confirmButton.addEventListener('click', () => {
          popupElement.remove();
          cleanup();
          document.removeEventListener('keydown', handleEscape);
          ModernPopupComponent.scheduleAfterPopupClose(true, resolve);
        });
      }

      // Gérer la fermeture avec Escape
      const handleEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          popupElement.remove();
          cleanup();
          document.removeEventListener('keydown', handleEscape);
          resolve(false);
        }
      };
      document.addEventListener('keydown', handleEscape);
    });
  }

  // Popup avec champ texte (input)
  static showTextInput(message: string, title: string = I18nService.t('COMMON.ui.dialogInput'), defaultValue: string = '', placeholder: string = ''): Promise<string | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';
      overlay.innerHTML = `
        <div class="modern-popup">
          <div class="popup-header">
            <h3 class="popup-title">${title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${message}</p>
            <input type="text" class="popup-input" placeholder="${placeholder || ''}" value="${defaultValue || ''}" />
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">Annuler</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">Valider</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const close = (result: string | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const input = overlay.querySelector('.popup-input') as HTMLInputElement | null;
      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');

      if (input) setTimeout(() => input.focus(), 0);
      if (okBtn) okBtn.addEventListener('click', () => close(input ? input.value : ''));
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      if (input) input.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') close(input!.value); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  /**
   * Rédaction d'un e-mail : destinataires, copie, objet et message pré-remplis, modifiables.
   * Renvoie la saisie, ou null si l'utilisateur ferme sans envoyer.
   */
  static showEmailCompose(options: EmailComposeOptions): Promise<EmailComposeResult | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';
      overlay.innerHTML = `
        <div class="modern-popup popup-email-compose">
          <div class="popup-header">
            <h3 class="popup-title"></h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message"></p>
            <label class="popup-field"><span data-l="to"></span><input type="text" class="popup-input" data-f="to" /></label>
            <label class="popup-field" data-only="full"><span data-l="cc"></span><input type="text" class="popup-input" data-f="cc" /></label>
            <div class="popup-field popup-groupes" hidden>
              <span data-l="groups"></span>
              <div class="popup-groupes-list"></div>
            </div>
            <label class="popup-field" data-only="full"><span data-l="subject"></span><input type="text" class="popup-input" data-f="subject" maxlength="200" /></label>
            <label class="popup-field" data-only="full"><span data-l="body"></span><textarea class="popup-input popup-textarea" data-f="body" rows="12"></textarea></label>
            <p class="popup-hint" hidden></p>
            <p class="popup-error" role="alert" hidden></p>
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel"></button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info"></button>
          </div>
        </div>
      `;
      // Textes posés via textContent / value : aucune donnée injectée comme HTML.
      const q = <T extends Element>(sel: string) => overlay.querySelector(sel) as T;
      q<HTMLElement>('.popup-title').textContent = options.title;
      q<HTMLElement>('.popup-message').textContent = options.intro || '';
      q<HTMLElement>('[data-l="to"]').textContent = I18nService.t('MAIL.to');
      q<HTMLElement>('[data-l="cc"]').textContent = I18nService.t('MAIL.cc');
      q<HTMLElement>('[data-l="subject"]').textContent = I18nService.t('MAIL.subject');
      q<HTMLElement>('[data-l="body"]').textContent = I18nService.t('MAIL.body');
      q<HTMLElement>('.popup-btn-cancel').textContent = options.cancelLabel || I18nService.t('MAIL.later');
      if (options.hint) {
        const hintEl = q<HTMLElement>('.popup-hint');
        hintEl.textContent = options.hint;
        hintEl.hidden = false;
      }
      q<HTMLElement>('.popup-btn-confirm').textContent = I18nService.t('MAIL.send');
      const toInput = q<HTMLInputElement>('[data-f="to"]');
      const ccInput = q<HTMLInputElement>('[data-f="cc"]');
      const subjectInput = q<HTMLInputElement>('[data-f="subject"]');
      const bodyInput = q<HTMLTextAreaElement>('[data-f="body"]');
      const errorEl = q<HTMLElement>('.popup-error');
      toInput.value = (options.to || []).join('; ');
      ccInput.value = (options.cc || []).join('; ');
      toInput.placeholder = 'nom@exemple.com; ...';
      ccInput.placeholder = 'nom@exemple.com; ...';
      subjectInput.value = options.subject || '';
      bodyInput.value = options.body || '';
      const recipientsOnly = !!options.recipientsOnly;
      if (recipientsOnly) {
        overlay.querySelectorAll<HTMLElement>('[data-only="full"]').forEach(el => (el.hidden = true));
      } else if (options.hideMessage) {
        [subjectInput, bodyInput].forEach(el => { (el.closest('.popup-field') as HTMLElement).hidden = true; });
      }
      const sansMessage = recipientsOnly || !!options.hideMessage;

      // Groupes de diffusion : bascules À / Cc (texte posé via textContent).
      const groupes = options.groupes || [];
      const groupesTo = new Set<number>(options.groupesTo || []);
      const groupesCc = new Set<number>(recipientsOnly ? [] : (options.groupesCc || []));
      if (groupes.length) {
        const bloc = q<HTMLElement>('.popup-groupes');
        bloc.hidden = false;
        q<HTMLElement>('[data-l="groups"]').textContent = I18nService.t('MAIL.groups');
        const liste = q<HTMLElement>('.popup-groupes-list');
        const boutons: { id: number; champ: 'to' | 'cc'; btn: HTMLButtonElement }[] = [];
        const rafraichir = () => boutons.forEach(b => {
          const on = (b.champ === 'to' ? groupesTo : groupesCc).has(b.id);
          b.btn.classList.toggle('on', on);
          b.btn.setAttribute('aria-pressed', String(on));
        });
        groupes.forEach(g => {
          const item = document.createElement('span');
          item.className = 'popup-groupe';
          item.title = (g.membres || []).join(', ');
          const nom = document.createElement('span');
          nom.className = 'popup-groupe-nom';
          nom.textContent = `${g.nom} (${(g.membres || []).length})`;
          item.appendChild(nom);
          (recipientsOnly ? ['to'] as const : ['to', 'cc'] as const).forEach(champ => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'popup-groupe-btn';
            btn.textContent = I18nService.t(recipientsOnly ? 'MAIL.groupAdd' : champ === 'to' ? 'MAIL.groupTo' : 'MAIL.groupCc');
            btn.addEventListener('click', () => {
              const cible = champ === 'to' ? groupesTo : groupesCc;
              const autre = champ === 'to' ? groupesCc : groupesTo;
              if (cible.has(g.id)) {
                cible.delete(g.id);
              } else {
                cible.add(g.id);
                autre.delete(g.id);
              }
              rafraichir();
            });
            boutons.push({ id: g.id, champ, btn });
            item.appendChild(btn);
          });
          liste.appendChild(item);
        });
        rafraichir();
      }

      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const close = (result: EmailComposeResult | null) => {
        overlay.remove();
        document.body.style.overflow = 'auto';
        a11y.release();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };
      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const parse = (v: string) => Array.from(new Set(v.split(/[;,\s]+/).map(m => m.trim()).filter(Boolean)));
      const valid = (m: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m);
      q<HTMLElement>('.popup-btn-confirm').addEventListener('click', () => {
        const to = parse(toInput.value);
        const cc = recipientsOnly ? [] : parse(ccInput.value);
        const invalid = [...to, ...cc].filter(m => !valid(m));
        let error = '';
        if (!to.length && !groupesTo.size && !options.allowEmptyTo) error = I18nService.t('MAIL.errNoRecipient');
        else if (invalid.length) error = I18nService.t('MAIL.errInvalid', { p0: invalid.join(', ') });
        else if (!sansMessage && !bodyInput.value.trim()) error = I18nService.t('MAIL.errEmptyBody');
        if (error) {
          errorEl.textContent = error;
          errorEl.hidden = false;
          return;
        }
        const jetons = (ids: Set<number>) => Array.from(ids).map(id => `groupe:${id}`);
        close({
          to: [...to, ...jetons(groupesTo)],
          cc: [...cc.filter(m => !to.includes(m)), ...jetons(groupesCc)],
          subject: subjectInput.value.trim(),
          body: bodyInput.value
        });
      });
      q<HTMLElement>('.popup-btn-cancel').addEventListener('click', () => close(null));
      q<HTMLElement>('.popup-close').addEventListener('click', () => close(null));
      setTimeout(() => (toInput.value && !sansMessage ? bodyInput : toInput).focus(), 0);
    });
  }

  static showDateInput(message: string, title: string = I18nService.t('POPUP.date'), defaultValue: string = ''): Promise<string | null> {
    return new Promise((resolve) => {
      const effectiveDefault = (() => {
        const candidate = (defaultValue || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
          return candidate;
        }
        const parsed = new Date(candidate);
        if (!isNaN(parsed.getTime())) {
          return parsed.toISOString().split('T')[0];
        }
        return new Date().toISOString().split('T')[0];
      })();

      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';
      overlay.innerHTML = `
        <div class="modern-popup">
          <div class="popup-header">
            <h3 class="popup-title">${title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${message}</p>
            <input type="date" class="popup-input" value="${effectiveDefault}" />
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">Annuler</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">Valider</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const close = (result: string | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const input = overlay.querySelector('.popup-input') as HTMLInputElement | null;
      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');

      if (input) setTimeout(() => input.focus(), 0);
      if (okBtn) okBtn.addEventListener('click', () => close(input ? (input.value || '').trim() || effectiveDefault : effectiveDefault));
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      if (input) input.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') close((input.value || '').trim() || effectiveDefault); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  // Popup avec sélection (select)
  static showSelectInput(message: string, title: string = I18nService.t('POPUP.select'), options: string[] = [], defaultValue: string = ''): Promise<string | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';
      
      const optionsHtml = options.map(option => 
        `<option value="${option}" ${option === defaultValue ? 'selected' : ''}>${option}</option>`
      ).join('');
      
      overlay.innerHTML = `
        <div class="modern-popup">
          <div class="popup-header">
            <h3 class="popup-title">${title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${message}</p>
            <select class="popup-select">
              ${optionsHtml}
            </select>
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">Annuler</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">Valider</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const close = (result: string | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const select = overlay.querySelector('.popup-select') as HTMLSelectElement | null;
      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');

      if (okBtn) okBtn.addEventListener('click', () => {
        const value = select ? select.value : '';
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        ModernPopupComponent.scheduleAfterPopupClose(value, resolve);
      });
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      if (select) select.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') close(select!.value); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  // Popup avec autocomplétion (input avec suggestions)
  static showAutocompleteInput(message: string, title: string = I18nService.t('POPUP.select'), options: string[] = [], defaultValue: string = ''): Promise<string | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';
      
      overlay.innerHTML = `
        <div class="modern-popup autocomplete-popup">
          <div class="popup-header">
            <h3 class="popup-title">${title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${message}</p>
            <div class="autocomplete-wrapper">
              <input type="text" class="popup-input autocomplete-input" placeholder="Tapez pour rechercher..." value="${defaultValue || ''}" autocomplete="off" />
              <ul class="autocomplete-list"></ul>
            </div>
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">Annuler</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">Valider</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const close = (result: string | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const input = overlay.querySelector('.autocomplete-input') as HTMLInputElement | null;
      const list = overlay.querySelector('.autocomplete-list') as HTMLUListElement | null;
      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');
      
      let selectedIndex = -1;
      let filteredOptions: string[] = [...options];

      const updateList = () => {
        if (!list || !input) return;
        const searchTerm = (input.value || '').toLowerCase().trim();
        filteredOptions = options.filter(opt => 
          opt.toLowerCase().includes(searchTerm)
        );
        
        list.innerHTML = '';
        if (filteredOptions.length === 0 && searchTerm) {
          list.innerHTML = '<li class="autocomplete-empty">Aucun résultat</li>';
        } else {
          filteredOptions.forEach((option, index) => {
            const li = document.createElement('li');
            li.textContent = option;
            li.addEventListener('click', () => {
              input.value = option;
              list.innerHTML = '';
              input.focus();
            });
            list.appendChild(li);
          });
        }
        selectedIndex = -1;
      };

      const selectItem = (index: number) => {
        if (index >= 0 && index < filteredOptions.length) {
          if (input) {
            input.value = filteredOptions[index];
            list.innerHTML = '';
            input.focus();
          }
        }
      };

      if (input) {
        input.addEventListener('input', updateList);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (input.value.trim()) {
              close(input.value.trim());
            }
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            selectedIndex = Math.min(selectedIndex + 1, filteredOptions.length - 1);
            const items = list?.querySelectorAll('li');
            items?.forEach((li, idx) => {
              li.classList.toggle('selected', idx === selectedIndex);
            });
            if (selectedIndex >= 0 && filteredOptions[selectedIndex]) {
              input.value = filteredOptions[selectedIndex];
            }
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            selectedIndex = Math.max(selectedIndex - 1, -1);
            const items = list?.querySelectorAll('li');
            items?.forEach((li, idx) => {
              li.classList.toggle('selected', idx === selectedIndex);
            });
            if (selectedIndex >= 0 && filteredOptions[selectedIndex]) {
              input.value = filteredOptions[selectedIndex];
            } else if (selectedIndex < 0) {
              input.value = '';
            }
          }
        });
        input.addEventListener('focus', updateList);
        setTimeout(() => input.focus(), 0);
      }

      if (okBtn) okBtn.addEventListener('click', () => {
        const value = input ? input.value.trim() : '';
        if (value) close(value);
      });
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      overlay.addEventListener('click', (e) => { 
        if (e.target === overlay) close(null);
      });
      
      // Fermer la liste si on clique ailleurs
      document.addEventListener('click', (e) => {
        if (!overlay.contains(e.target as Node) && list) {
          list.innerHTML = '';
        }
      }, true);
    });
  }

  /**
   * Popup de choix multiple (checkboxes) avec validation.
   * Retourne un objet { key: boolean } pour chaque option, ou null si annulé.
   */
  static showChoicePopup(config: {
    title: string;
    message: string;
    options: { key: string; label: string; checked?: boolean; hint?: string }[];
    confirmLabel?: string;
    cancelLabel?: string;
    requireSelection?: boolean;
  }): Promise<Record<string, boolean> | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';

      const optionsHtml = config.options.map((option, index) => `
        <label class="choice-option" data-key="${option.key}">
          <input type="checkbox" class="choice-checkbox" ${option.checked ? 'checked' : ''} data-index="${index}" />
          <span class="choice-label">
            <strong>${option.label}</strong>
            ${option.hint ? `<em>${option.hint}</em>` : ''}
          </span>
        </label>
      `).join('');

      overlay.innerHTML = `
        <div class="modern-popup choice-popup">
          <div class="popup-header">
            <h3 class="popup-title">${config.title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${config.message}</p>
            <div class="choice-list">${optionsHtml}</div>
            <p class="choice-error" style="display:none;">Veuillez sélectionner au moins une option.</p>
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">${config.cancelLabel || 'Annuler'}</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">${config.confirmLabel || 'Valider'}</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const collectResult = (): Record<string, boolean> | null => {
        const result: Record<string, boolean> = {};
        overlay.querySelectorAll('.choice-option').forEach((el) => {
          const key = (el as HTMLElement).dataset['key'] || '';
          const checkbox = el.querySelector('.choice-checkbox') as HTMLInputElement | null;
          result[key] = checkbox ? checkbox.checked : false;
        });
        return result;
      };

      const close = (result: Record<string, boolean> | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const checkboxes = Array.from(overlay.querySelectorAll('.choice-checkbox'));
      checkboxes.forEach((cb) => {
        cb.addEventListener('change', () => {
          const option = (cb as HTMLInputElement).closest('.choice-option');
          if (option) option.classList.toggle('has-check', (cb as HTMLInputElement).checked);
          const err = overlay.querySelector('.choice-error') as HTMLElement | null;
          if (err) err.style.display = 'none';
        });
      });

      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');

      const validate = () => {
        const result = collectResult();
        const anySelected = Object.values(result || {}).some(Boolean);
        if (config.requireSelection && !anySelected) {
          const err = overlay.querySelector('.choice-error') as HTMLElement | null;
          if (err) err.style.display = 'block';
          return;
        }
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        ModernPopupComponent.scheduleAfterPopupClose(result, resolve);
      };

      if (okBtn) okBtn.addEventListener('click', validate);
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  /**
   * Popup de sélection de lignes : affiche une liste (cases à cocher) + choix de destinations,
   * avec filtre et « tout sélectionner ». Valide et retourne les lignes sélectionnées.
   */
  static showSelectableListPopup(config: {
    title: string;
    message: string;
    columns: string[];
    rows: { key: string; cells: string[]; date?: string }[];
    options: { key: string; label: string; checked?: boolean; hint?: string }[];
    confirmLabel?: string;
    cancelLabel?: string;
    requireSelection?: boolean;
    /** Bornes de date proposées à l'ouverture, au format yyyy-MM-dd. */
    dateFilter?: { from?: string | null; to?: string | null };
  }): Promise<{ options: Record<string, boolean>; selectedKeys: string[]; dateFilter: { from: string; to: string } } | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modern-popup-overlay ds-dialog';

      const optionsHtml = config.options.map((option) => `
        <label class="choice-option" data-key="${option.key}">
          <input type="checkbox" class="choice-checkbox" ${option.checked ? 'checked' : ''} />
          <span class="choice-label">
            <strong>${option.label}</strong>
            ${option.hint ? `<em>${option.hint}</em>` : ''}
          </span>
        </label>
      `).join('');

      const escapeHtml = (value: string): string => String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
      const theadHtml = config.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('');
      const tbodyHtml = config.rows.map((row, index) => `
        <tr data-key="${escapeHtml(row.key)}" data-date="${escapeHtml(row.date || '')}">
          <td class="row-check"><input type="checkbox" class="row-checkbox" checked /></td>
          ${row.cells.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}
        </tr>
      `).join('');

      const dateFilterHtml = config.dateFilter === undefined ? '' : `
        <div class="list-dates">
          <span class="list-dates-label">${I18nService.t('POPUP.dateRange')}</span>
          <label class="list-date">${I18nService.t('POPUP.dateFrom')} <input type="date" class="list-date-from" value="${escapeHtml(config.dateFilter.from || '')}" /></label>
          <label class="list-date">${I18nService.t('POPUP.dateTo')} <input type="date" class="list-date-to" value="${escapeHtml(config.dateFilter.to || '')}" /></label>
        </div>
      `;

      overlay.innerHTML = `
        <div class="modern-popup list-popup">
          <div class="popup-header">
            <h3 class="popup-title">${config.title}</h3>
            <button type="button" class="popup-close"><i class="fas fa-times" aria-hidden="true"></i></button>
          </div>
          <div class="popup-content">
            <p class="popup-message">${config.message}</p>
            <div class="list-options">${optionsHtml}</div>
            ${dateFilterHtml}
            <div class="list-toolbar">
              <input type="text" class="list-filter" placeholder="Filtrer…" aria-label="Filtrer les lignes" />
              <span class="list-counts">0 / ${config.rows.length} sélectionnée(s)</span>
              <button type="button" class="list-select-all">Tout sélectionner</button>
              <button type="button" class="list-select-none">Tout désélectionner</button>
            </div>
            <div class="list-wrapper">
              <table class="list-table">
                <thead><tr><th class="row-check"></th>${theadHtml}</tr></thead>
                <tbody>${tbodyHtml}</tbody>
              </table>
            </div>
            <p class="choice-error" style="display:none;">Veuillez sélectionner au moins une ligne.</p>
          </div>
          <div class="popup-actions">
            <button type="button" class="popup-btn popup-btn-cancel">${config.cancelLabel || 'Annuler'}</button>
            <button type="button" class="popup-btn popup-btn-confirm popup-btn-info">${config.confirmLabel || 'Valider'}</button>
          </div>
        </div>
      `;


      document.body.appendChild(overlay);
      const a11y = attachDialogA11y(overlay, { closeLabel: I18nService.t('COMMON.actions.close') });
      document.body.style.overflow = 'hidden';

      const cleanup = () => {
        document.body.style.overflow = 'auto';
        a11y.release();
      };

      const updateCounts = () => {
        const all = overlay.querySelectorAll('.list-table tbody tr');
        const selected = overlay.querySelectorAll('.row-checkbox:checked').length;
        const countEl = overlay.querySelector('.list-counts');
        if (countEl) {
          const visible = Array.from(all).filter(tr => !tr.classList.contains('hidden')).length;
          countEl.textContent = lastFilterActive
            ? `${selected} / ${visible} sélectionnée(s) (filtrées sur ${config.rows.length})`
            : `${selected} / ${config.rows.length} sélectionnée(s)`;
        }
        all.forEach((tr) => {
          const cb = tr.querySelector('.row-checkbox') as HTMLInputElement | null;
          if (cb) tr.classList.toggle('row-selected', cb.checked);
        });
      };

      const setAll = (checked: boolean) => {
        overlay.querySelectorAll('.row-checkbox').forEach((cb) => {
          (cb as HTMLInputElement).checked = checked;
        });
        updateCounts();
      };

      let lastFilterActive = false;
      const filterRows = () => {
        const input = overlay.querySelector('.list-filter') as HTMLInputElement | null;
        const q = (input?.value || '').toLowerCase().trim();
        const from = (overlay.querySelector('.list-date-from') as HTMLInputElement | null)?.value || '';
        const to = (overlay.querySelector('.list-date-to') as HTMLInputElement | null)?.value || '';
        const active = q !== '';
        const dateActive = !!from || !!to;
        const rows = Array.from(overlay.querySelectorAll('.list-table tbody tr')) as HTMLElement[];
        let visible = 0;
        rows.forEach((tr) => {
          const textMatch = !active || (tr.textContent || '').toLowerCase().includes(q);
          const date = (tr as HTMLElement).dataset['date'] || '';
          const dateMatch = !dateActive
            || ((!from || (!!date && date >= from)) && (!to || (!!date && date <= to)));
          const match = textMatch && dateMatch;
          tr.classList.toggle('hidden', !match);
          if (active || dateActive) {
            const cb = tr.querySelector('.row-checkbox') as HTMLInputElement | null;
            if (cb) cb.checked = match;
          }
          if (match) visible++;
        });
        if ((active || dateActive) && visible === 0) {
          rows.forEach((tr) => {
            const cb = tr.querySelector('.row-checkbox') as HTMLInputElement | null;
            if (cb) cb.checked = false;
          });
        } else if (!active && !dateActive && lastFilterActive) {
          rows.forEach((tr) => {
            const cb = tr.querySelector('.row-checkbox') as HTMLInputElement | null;
            if (cb) cb.checked = true;
          });
        }
        lastFilterActive = active || dateActive;
        const emptyRow = overlay.querySelector('.list-empty');
        if (emptyRow) emptyRow.remove();
        if (!visible) {
          const wrapper = overlay.querySelector('.list-wrapper');
          const empty = document.createElement('div');
          empty.className = 'list-empty';
          empty.textContent = 'Aucune ligne ne correspond au filtre.';
          if (wrapper) wrapper.appendChild(empty);
        }
        updateCounts();
      };

      overlay.querySelectorAll('.choice-checkbox').forEach((cb) => {
        cb.addEventListener('change', () => {
          const option = (cb as HTMLInputElement).closest('.choice-option');
          if (option) option.classList.toggle('has-check', (cb as HTMLInputElement).checked);
        });
      });
      overlay.querySelectorAll('.row-checkbox').forEach((cb) => {
        cb.addEventListener('change', updateCounts);
      });
      const filterInput = overlay.querySelector('.list-filter') as HTMLInputElement | null;
      const dateFromInput = overlay.querySelector('.list-date-from') as HTMLInputElement | null;
      const dateToInput = overlay.querySelector('.list-date-to') as HTMLInputElement | null;
      const selectAllBtn = overlay.querySelector('.list-select-all');
      const selectNoneBtn = overlay.querySelector('.list-select-none');
      if (filterInput) filterInput.addEventListener('input', filterRows);
      if (dateFromInput) {
        dateFromInput.addEventListener('input', filterRows);
        dateFromInput.addEventListener('change', filterRows);
      }
      if (dateToInput) {
        dateToInput.addEventListener('input', filterRows);
        dateToInput.addEventListener('change', filterRows);
      }
      if (selectAllBtn) selectAllBtn.addEventListener('click', () => setAll(true));
      if (selectNoneBtn) selectNoneBtn.addEventListener('click', () => setAll(false));

      if (dateFromInput || dateToInput) {
        filterRows();
      } else {
        updateCounts();
      }

      const close = (result: { options: Record<string, boolean>; selectedKeys: string[]; dateFilter: { from: string; to: string } } | null) => {
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      };

      const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onEsc);

      const okBtn = overlay.querySelector('.popup-btn-confirm');
      const cancelBtn = overlay.querySelector('.popup-btn-cancel');
      const closeBtn = overlay.querySelector('.popup-close');

      const validate = () => {
        const options: Record<string, boolean> = {};
        overlay.querySelectorAll('.choice-option').forEach((el) => {
          const key = (el as HTMLElement).dataset['key'] || '';
          const cb = el.querySelector('.choice-checkbox') as HTMLInputElement | null;
          options[key] = cb ? cb.checked : false;
        });
        const selectedKeys: string[] = [];
        overlay.querySelectorAll('.list-table tbody tr').forEach((tr) => {
          const cb = tr.querySelector('.row-checkbox') as HTMLInputElement | null;
          if (cb && cb.checked) {
            const key = (tr as HTMLElement).dataset['key'] || '';
            if (key) selectedKeys.push(key);
          }
        });
        if (!selectedKeys.length && config.requireSelection) {
          const err = overlay.querySelector('.choice-error') as HTMLElement | null;
          if (err) err.style.display = 'block';
          return;
        }
        overlay.remove();
        cleanup();
        document.removeEventListener('keydown', onEsc);
        ModernPopupComponent.scheduleAfterPopupClose({
          options,
          selectedKeys,
          dateFilter: {
            from: (overlay.querySelector('.list-date-from') as HTMLInputElement | null)?.value || '',
            to: (overlay.querySelector('.list-date-to') as HTMLInputElement | null)?.value || ''
          }
        }, resolve);
      };

      if (okBtn) okBtn.addEventListener('click', validate);
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(null));
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }
}

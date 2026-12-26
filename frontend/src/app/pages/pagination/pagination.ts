import { Component, computed, input, output } from '@angular/core';

// Pagination des longues listes (journal, détail des sorties, imports, demandes traitées) : « 201–400 sur 5 432 »
// et les boutons de page. Tout l'historique reste consultable, page après page, sans tout charger d'un coup.
@Component({
  selector: 'app-pagination',
  standalone: true,
  template: `
    @if (total() > taille()) {
      <nav class="pagination" aria-label="Pages de la liste">
        <span class="position">{{ debut() }}–{{ fin() }} sur <b>{{ texteTotal() }}</b></span>
        <span class="boutons">
          <button type="button" [disabled]="page() <= 1" (click)="aller.emit(1)" title="Première page" aria-label="Première page">«</button>
          <button type="button" [disabled]="page() <= 1" (click)="aller.emit(page() - 1)">‹ Précédente</button>
          <span class="numero">Page {{ page() }} / {{ pages() }}</span>
          <button type="button" [disabled]="page() >= pages()" (click)="aller.emit(page() + 1)">Suivante ›</button>
          <button type="button" [disabled]="page() >= pages()" (click)="aller.emit(pages())" title="Dernière page" aria-label="Dernière page">»</button>
        </span>
      </nav>
    }
  `,
  styles: `
    .pagination { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 4px 4px; font-size: 13.5px; color: var(--gris); }
    .position b { color: var(--nuit); }
    .boutons { display: inline-flex; align-items: center; gap: 6px; }
    .numero { padding: 0 6px; font-weight: 600; color: var(--nuit); white-space: nowrap; }
    button { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 600; color: var(--bleu-logo); background: #eef1f8; border: 0; border-radius: 999px; cursor: pointer; }
    button:hover:not(:disabled) { background: #e1e7f4; }
    button:disabled { opacity: 0.45; cursor: default; }
  `,
})
export class Pagination {
  readonly page = input.required<number>();
  readonly taille = input.required<number>();
  readonly total = input.required<number>();
  readonly aller = output<number>();

  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / this.taille())));
  readonly debut = computed(() => Math.min((this.page() - 1) * this.taille() + 1, this.total()));
  readonly fin = computed(() => Math.min(this.page() * this.taille(), this.total()));
  readonly texteTotal = computed(() => this.total().toLocaleString('fr-FR'));
}

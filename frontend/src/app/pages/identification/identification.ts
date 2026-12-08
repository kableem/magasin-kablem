import { Component, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Subject, debounceTime, distinctUntilChanged, switchMap, catchError, of } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

interface Resultat {
  code_kablem: string;
  code_fournisseur: string;
  exact: boolean;
}

// Identification : le magasinier écrit le code du fournisseur (sur l'étiquette du colis), l'application donne le code
// Kablem. Source : fichier Yosr_Codici_Fornitore (colonnes Codice Kablem et Codice fornitore).
@Component({
  selector: 'app-identification',
  standalone: true,
  imports: [FormsModule],
  template: `
    <section class="page">
      <header class="entete">
        <h1>Identification</h1>
        <p>Écrivez le <b>code du fournisseur</b> (sur l'étiquette du colis) : l'application donne le <b>code Kablem</b>.</p>
      </header>

      <div class="recherche">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" /></svg>
        <input
          name="code-fournisseur"
          placeholder="Code fournisseur, ex. 10142348-005VLF"
          autocomplete="off"
          autofocus
          [(ngModel)]="saisie"
          (ngModelChange)="chercher$.next($event)"
        />
        @if (saisie) {
          <button type="button" class="effacer" (click)="effacer()" aria-label="Effacer">×</button>
        }
      </div>

      @if (saisie.trim().length >= 2) {
        @if (chargement()) {
          <p class="info">Recherche…</p>
        } @else if (!resultats().length) {
          <p class="info vide">Aucun code Kablem trouvé pour « {{ saisie.trim() }} ».</p>
        } @else {
          <p class="info">
            {{ total() }} résultat(s){{ total() > resultats().length ? ' · les ' + resultats().length + ' premiers' : '' }}
          </p>
          <table>
            <thead>
              <tr><th>Code fournisseur</th><th>Code Kablem</th><th></th></tr>
            </thead>
            <tbody>
              @for (r of resultats(); track r.code_kablem + r.code_fournisseur) {
                <tr [class.exact]="r.exact">
                  <td class="mono">{{ r.code_fournisseur }}</td>
                  <td class="mono kablem">{{ r.code_kablem }}</td>
                  <td class="droite">
                    <button type="button" class="copier" (click)="copier(r.code_kablem)">{{ copie() === r.code_kablem ? 'Copié ✓' : 'Copier' }}</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
      }
    </section>
  `,
  styles: `
    .page { max-width: 880px; }
    .entete h1 { margin: 0 0 4px; font-size: 24px; color: var(--nuit); }
    .entete p { margin: 0 0 18px; color: var(--gris); }
    .recherche { position: relative; display: flex; align-items: center; }
    .recherche svg { position: absolute; left: 14px; width: 22px; fill: var(--gris); }
    .recherche input { flex: 1; padding: 14px 44px 14px 46px; font: inherit; font-size: 18px; font-family: Consolas, monospace; border: 2px solid var(--bord); border-radius: 12px; outline: none; background: #fff; }
    .recherche input:focus { border-color: var(--nuit); }
    .effacer { position: absolute; right: 8px; width: 32px; height: 32px; font-size: 22px; color: var(--gris); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .info { margin: 14px 0 8px; color: var(--gris); font-size: 14px; }
    .info.vide { color: var(--rouge); font-weight: 600; }
    table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid var(--bord); border-radius: 12px; overflow: hidden; }
    th { padding: 10px 14px; text-align: left; font-size: 13px; color: var(--gris); background: #f4f6fb; }
    td { padding: 10px 14px; border-top: 1px solid var(--bord); }
    .mono { font-family: Consolas, monospace; }
    .kablem { font-size: 17px; font-weight: 800; color: var(--nuit); }
    tr.exact td { background: #f0f8f1; }
    .droite { text-align: right; }
    .copier { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 700; color: var(--nuit); background: #fff; border: 1px solid var(--bord); border-radius: 8px; cursor: pointer; }
  `,
})
export class Identification {
  private http = inject(HttpClient);
  saisie = '';
  readonly resultats = signal<Resultat[]>([]);
  readonly total = signal(0);
  readonly chargement = signal(false);
  readonly copie = signal('');
  readonly chercher$ = new Subject<string>();

  constructor() {
    this.chercher$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((q) => {
          if (q.trim().length < 2) return of({ total: 0, resultats: [] as Resultat[] });
          this.chargement.set(true);
          return this.http
            .get<{ total: number; resultats: Resultat[] }>('/api/identification', { params: { q: q.trim() } })
            .pipe(catchError(() => of({ total: 0, resultats: [] as Resultat[] })));
        }),
        takeUntilDestroyed(),
      )
      .subscribe((r) => {
        this.resultats.set(r.resultats);
        this.total.set(r.total);
        this.chargement.set(false);
      });
  }

  effacer(): void {
    this.saisie = '';
    this.chercher$.next('');
  }

  copier(code: string): void {
    void navigator.clipboard?.writeText(code).then(() => {
      this.copie.set(code);
      setTimeout(() => this.copie.set(''), 1500);
    });
  }
}

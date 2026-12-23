import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { formatNombre } from '../../services/reception';
import { ToastService } from '../../services/toast';
import { enregistrerFichier } from '../../services/telechargement';

interface LigneFichier {
  export_id: number;
  article: string;
  qte: number | null; // WIP P1 : le niveau ; MP : les pièces
  p_pris: string; // n° de l'emplacement de sortie
  date: string;
  stockage: 'WIP P1' | 'MP';
  sortie: string;
}
interface GroupeFichier {
  h_demande: string | null;
  h_sortie: string | null;
  lignes: LigneFichier[];
}
interface Fichier {
  famille: 'bobine' | 'cosse';
  du: string;
  au: string;
  groupes: GroupeFichier[];
  lignes: number;
}

const aujourdhui = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Fichier des sorties de bobines, et de cosses (QTE du ticket, stockage MP) (2026-12-16) : le tableau Excel que le magasin tenait à la main, rempli par l'application.
// Une ligne par bobine : ARTICLE, QTE (WIP P1 : niveau ; MP, bobine neuve : pièces), P PRIS, DATE, STOCKAGE, SORTIE,
// et pour chaque demande de la production son heure de demande et son heure de sortie.
@Component({
  selector: 'app-fichier-bobines',
  standalone: true,
  imports: [FormsModule],
  template: `
    <section class="carte fichier">
      <header>
        <div>
          <h2>Fichier des sorties de {{ famille() === 'cosse' ? 'cosses' : 'bobines' }}</h2>
          <p>{{ famille() === 'cosse'
            ? 'Une ligne par colis de cosses sorti. QTE = pièces de son ticket ; stockage toujours MP.'
            : 'Une ligne par bobine sortie. WIP P1 : QTE = niveau de la bobine. MP (bobine neuve des blocs A à D et H) : QTE = pièces.' }}</p>
        </div>
        <div class="outils">
          <div class="choix" role="tablist" aria-label="Famille">
            <button type="button" role="tab" [class.actif]="famille() === 'bobine'" (click)="choisir('bobine')">Bobines</button>
            <button type="button" role="tab" [class.actif]="famille() === 'cosse'" (click)="choisir('cosse')">Cosses</button>
          </div>
          <label>Du <input type="date" [ngModel]="du()" (ngModelChange)="du.set($event)" /></label>
          <label>au <input type="date" [ngModel]="au()" (ngModelChange)="au.set($event)" /></label>
          <button type="button" class="btn-secondaire" [disabled]="chargement()" (click)="charger()">
            <svg viewBox="0 0 24 24"><path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z" /></svg>
            {{ chargement() ? 'Synchronisation…' : 'Synchroniser' }}
          </button>
          <button type="button" class="btn-principal" [disabled]="telechargement() || !fichier()?.lignes" (click)="excel()">
            <svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" /></svg>
            {{ telechargement() ? 'Préparation…' : 'Extraire en Excel' }}
          </button>
        </div>
      </header>
      @if (fichier(); as f) {
        @if (!f.lignes) {
          <p class="vide">Aucune {{ f.famille === 'cosse' ? 'cosse' : 'bobine' }} sortie {{ f.du === f.au ? 'ce jour' : 'sur cette période' }}.</p>
        } @else {
          <div class="table-defilante">
            <table>
              <thead>
                <tr><th>ARTICLE</th><th>QTE</th><th>P PRIS</th><th>DATE</th><th>STOCKAGE</th><th></th><th class="h">H DEMANDE</th><th class="h">H SORTIE</th></tr>
              </thead>
              <tbody>
                @for (g of f.groupes; track $index) {
                  @for (l of g.lignes; track $index; let premier = $first) {
                    <tr [class.debut]="premier">
                      <td class="article">{{ l.article }}</td>
                      <td [class.mp]="vert(f, l)">{{ l.qte === null ? '' : nombre(l.qte) }}</td>
                      <td>{{ l.p_pris }}</td>
                      <td>{{ dateFr(l.date) }}</td>
                      <td [class.mp]="vert(f, l)">{{ l.stockage }}</td>
                      <td>{{ l.sortie }}</td>
                      @if (premier) {
                        <td class="h" [attr.rowspan]="g.lignes.length">{{ heure(g.h_demande) }}</td>
                        <td class="h" [attr.rowspan]="g.lignes.length">{{ heure(g.h_sortie) }}</td>
                      }
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>
          <p class="total">{{ f.lignes }} {{ f.famille === 'cosse' ? 'colis de cosses sorti(s)' : 'bobine(s) sortie(s)' }}</p>
        }
      }
    </section>
  `,
  styles: [`
    .fichier { padding: 18px 20px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 14px; align-items: flex-end; margin-bottom: 14px; }
    h2 { margin: 0; font-size: 17px; }
    header p { margin: 4px 0 0; font-size: 12.5px; color: var(--gris, #5a6276); }
    .outils { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .outils label { display: flex; gap: 6px; align-items: center; font-size: 13px; font-weight: 600; }
    .outils input { padding: 6px 8px; border: 1px solid #d5d9e2; border-radius: 8px; font: inherit; }
    .choix { display: inline-flex; border: 1px solid #d5d9e2; border-radius: 10px; overflow: hidden; }
    .choix button { padding: 7px 14px; border: 0; background: #fff; font: inherit; font-weight: 700; cursor: pointer; }
    .choix button.actif { color: #fff; background: #06163a; }
    .outils button { display: inline-flex; gap: 6px; align-items: center; }
    .outils svg { width: 18px; height: 18px; fill: currentColor; }
    .table-defilante { overflow: auto; max-height: 70vh; }
    table { border-collapse: collapse; font-size: 14px; background: #fff; }
    th, td { border: 1px solid #000; padding: 3px 14px; text-align: center; white-space: nowrap; }
    th { position: sticky; top: 0; background: #fff; font-weight: 800; }
    td.article { font-weight: 700; }
    td.mp { background: #00b050; color: #000; }
    td.h { border: 2px solid #000; vertical-align: middle; min-width: 90px; }
    tr.debut td { border-top: 2px solid #000; }
    .vide, .total { color: var(--gris, #5a6276); font-size: 13px; }
  `],
})
export class FichierBobines implements OnInit {
  private http = inject(HttpClient);
  private toast = inject(ToastService);

  readonly famille = signal<'bobine' | 'cosse'>('bobine');
  readonly du = signal(aujourdhui());
  readonly au = signal(aujourdhui());
  readonly fichier = signal<Fichier | null>(null);
  readonly chargement = signal(false);
  readonly telechargement = signal(false);
  readonly nombre = formatNombre;

  ngOnInit(): void {
    this.charger();
  }

  private params() {
    return { du: this.du() || aujourdhui(), au: this.au() || this.du() || aujourdhui(), famille: this.famille() };
  }

  choisir(famille: 'bobine' | 'cosse'): void {
    this.famille.set(famille);
    this.fichier.set(null);
    this.charger();
  }

  // bobine neuve (MP) en vert, comme le fichier du magasin ; les cosses sont toutes MP : pas de couleur
  vert(f: Fichier, l: LigneFichier): boolean {
    return f.famille !== 'cosse' && l.stockage === 'MP';
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<Fichier>('/api/exports/bobines', { params: this.params() }).subscribe({
      next: (f) => {
        this.fichier.set(f);
        this.chargement.set(false);
      },
      error: (e: HttpErrorResponse) => {
        this.chargement.set(false);
        this.toast.afficher(e.status === 0 ? 'Serveur injoignable' : 'Fichier des sorties illisible', true);
      },
    });
  }

  excel(): void {
    this.telechargement.set(true);
    this.http.get('/api/exports/bobines/excel', { params: this.params(), responseType: 'blob', observe: 'response' }).subscribe({
      next: (r) => {
        this.telechargement.set(false);
        enregistrerFichier(r, `sorties-${this.famille() === 'cosse' ? 'cosses' : 'bobines'}.xlsx`);
      },
      error: (e: HttpErrorResponse) => {
        this.telechargement.set(false);
        this.toast.afficher(e.status === 0 ? 'Serveur injoignable' : 'Téléchargement impossible', true);
      },
    });
  }

  heure(iso: string | null): string {
    return iso ? iso.slice(11, 16) : '';
  }

  dateFr(iso: string): string {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
  }
}

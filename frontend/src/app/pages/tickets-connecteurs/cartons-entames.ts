import { Component, OnInit, computed, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { formatNombre } from '../../services/reception';
import { EmplPipe } from '../emplacements/empl.pipe';
import { ToastService } from '../../services/toast';

// Connecteurs servis par sachet (migration 062) : un carton ouvert sur le mobile pour en sortir des sachets reste au stock
// avec ses pièces restantes. Son nouveau ticket (même format ACCETTATO que la correction des tickets : même référence,
// même lot, même n° de colis, quantité restante) s'imprime ici et se colle sur le carton à la place de l'ancien.
// Cartons déjà entamés dans l'ancienne application (import du stock, migration 064) : nouveau n° de colis 9xxxxx, leur
// ticket est à imprimer avant leur première sortie (le mobile ne les reconnaît qu'à ce nouveau ticket).
interface CartonEntame {
  id: number;
  reference: string;
  lot: string;
  suffixe: string;
  colis: number;
  emplacement: string | null;
  pieces_initiales: number;
  pieces: number;
  pieces_imprimees: number | null;
  qr: string;
  nb_impressions: number;
  imprime_le: string | null;
  date_maj: string;
  a_imprimer: boolean;
  sachets: number;
  importe: boolean; // carton entamé de l'ancienne base (import du stock)
  compte_le: string | null; // sachets comptés sur le mobile (carton sans ticket de l'application)
  sachets_comptes: number;
}

const MAX_PDF = 300;

@Component({
  selector: 'app-cartons-entames',
  standalone: true,
  imports: [DatePipe, EmplPipe],
  template: `
    <section class="carte entames">
      <header>
        <div>
          <h2>Cartons de connecteurs</h2>
          <p>Cartons de connecteurs ouverts sur le mobile pour en sortir des sachets, ou déjà entamés dans l'ancienne base (import du stock), ou sans ticket de l'application (sachets comptés sur le mobile). Imprimez leur nouveau ticket (quantité restante) et collez-le sur le carton à la place de l'ancien.</p>
        </div>
        <div class="outils">
          <button type="button" class="btn btn-secondaire" [disabled]="chargement()" (click)="charger()">Rafraîchir</button>
          <button type="button" class="btn btn-principal" [disabled]="!aImprimer().length || impression() !== null" (click)="imprimer(aImprimer().slice(0, max), true)">
            {{ impression() === 'tout' ? 'Préparation…' : 'Imprimer les nouveaux (' + aImprimer().length + ')' }}
          </button>
        </div>
      </header>
      @if (erreur()) {
        <p class="erreur">{{ erreur() }}</p>
      }
      @if (!cartons().length) {
        <p class="vide">{{ chargement() ? 'Chargement…' : 'Aucun carton entamé au stock : rien à imprimer.' }}</p>
      } @else {
        <div class="table-defilante">
          <table>
            <thead>
              <tr>
                <th>Référence</th>
                <th>Lot</th>
                <th class="droite">Colis</th>
                <th>Emplacement</th>
                <th class="droite">Pièces</th>
                <th class="droite">Sachets sortis</th>
                <th>Nouveau ticket</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (c of cartons(); track c.id) {
                <tr [class.a-imprimer]="c.a_imprimer">
                  <td class="code ref">{{ c.reference }}</td>
                  <td class="code">{{ c.lot }}-{{ c.suffixe }}</td>
                  <td class="droite">n° {{ c.colis }}@if (c.importe) { <small class="ancienne" title="Carton entamé dans l'ancienne application, importé avec le stock : collez ce nouveau ticket avant sa première sortie">ancienne base</small> }@if (c.compte_le) { <small class="ancienne" title="Carton sans ticket de l'application : ses sachets ont été comptés sur le mobile ; le magasinier attend ce ticket pour continuer la sortie">{{ c.sachets_comptes }} sachets comptés le {{ c.compte_le | date: 'dd/MM HH:mm' }}</small> }</td>
                  <td class="code">{{ (c.emplacement | empl) || '—' }}</td>
                  <td class="droite"><strong>{{ nombre(c.pieces) }}</strong> <small class="avant">/ {{ nombre(c.pieces_initiales) }}</small></td>
                  <td class="droite">{{ c.sachets }}</td>
                  <td>
                    @if (c.a_imprimer) {
                      <span class="etat orange">À imprimer{{ c.pieces_imprimees !== null ? ' (ticket collé : ' + nombre(c.pieces_imprimees) + ')' : '' }}</span>
                    } @else {
                      <span class="etat vert">Imprimé le {{ c.imprime_le | date: 'dd/MM/yyyy HH:mm' }}</span>
                    }
                    <small class="qr" [attr.title]="'QR du nouveau ticket'">{{ c.qr }}</small>
                  </td>
                  <td class="action">
                    <button type="button" class="btn" [class.btn-principal]="c.a_imprimer" [class.btn-secondaire]="!c.a_imprimer"
                      [disabled]="impression() !== null" (click)="imprimer([c])">{{ impression() === c.id ? '…' : c.a_imprimer ? 'Imprimer' : 'Réimprimer' }}</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>
  `,
  styles: `
    .entames header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
    .entames h2 { margin: 0 0 4px; }
    .entames header p { margin: 0; max-width: 720px; color: var(--gris); }
    .outils { display: flex; gap: 8px; }
    .vide { margin: 18px 4px; color: var(--gris); }
    .erreur { color: #b42318; }
    .droite { text-align: right; }
    .code { font-family: Consolas, monospace; }
    .ref { font-weight: 700; color: var(--nuit); }
    .avant { color: var(--gris); }
    .ancienne { display: block; font-size: 11px; font-weight: 700; color: #6941c6; }
    tr.a-imprimer td { background: #fffaf0; }
    .etat { display: inline-block; padding: 2px 9px; font-size: 12px; font-weight: 800; white-space: nowrap; border-radius: 999px; }
    .etat.orange { color: #9a5b00; background: #fff1d6; }
    .etat.vert { color: #1c7c3c; background: #e3f4e8; }
    .qr { display: block; margin-top: 3px; font-family: Consolas, monospace; font-size: 11.5px; color: var(--gris); }
    .action { white-space: nowrap; }
    .action .btn { padding: 5px 12px; font-size: 13px; }
  `,
})
export class CartonsEntames implements OnInit {
  private http = inject(HttpClient);
  private toast = inject(ToastService);
  readonly nombre = formatNombre;
  readonly max = MAX_PDF;
  // nombre de tickets à imprimer (badge rouge du menu « Tickets connecteurs »)
  readonly aImprimerChange = output<number>();

  readonly cartons = signal<CartonEntame[]>([]);
  readonly chargement = signal(true);
  readonly erreur = signal('');
  readonly impression = signal<number | 'tout' | null>(null);
  readonly aImprimer = computed(() => this.cartons().filter((c) => c.a_imprimer));

  ngOnInit(): void {
    this.charger();
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<CartonEntame[]>('/api/exports/cartons-entames').subscribe({
      next: (l) => {
        this.cartons.set(l);
        this.erreur.set('');
        this.chargement.set(false);
        this.aImprimerChange.emit(this.aImprimer().length);
      },
      error: () => {
        this.chargement.set(false);
        this.erreur.set('Impossible de charger les cartons entamés (API lancée ?)');
      },
    });
  }

  // PDF (une page 115 × 75 mm par ticket, comme la correction des tickets) dans un nouvel onglet ; les cartons sont
  // notés imprimés à leur quantité du moment
  imprimer(liste: CartonEntame[], tout = false): void {
    if (!liste.length) return;
    const onglet = window.open('', '_blank'); // ouvert tout de suite : le navigateur ne le bloque pas
    this.impression.set(tout ? 'tout' : liste[0].id);
    const ids = liste.map((c) => c.id);
    this.http.get('/api/exports/cartons-entames/tickets', { params: { ids: ids.join(',') }, responseType: 'blob' }).subscribe({
      next: (pdf) => {
        this.impression.set(null);
        const url = URL.createObjectURL(pdf);
        if (onglet) onglet.location.href = url;
        else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        if (tout) this.toast.afficher(`${ids.length} ticket(s) envoyés à l'impression.`);
        this.charger();
      },
      error: async (e: HttpErrorResponse) => {
        this.impression.set(null);
        onglet?.close();
        let message = 'Impression impossible';
        try { message = JSON.parse(await (e.error as Blob).text()).message ?? message; } catch { /* message par défaut */ }
        this.toast.afficher(message, true);
        this.charger();
      },
    });
  }
}

import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ToastService } from '../../services/toast';
import { AuthService } from '../../services/auth';
import { RapportCorrections } from './rapport-corrections';
import { JournalTickets } from './journal-tickets';

// Correction des tickets (migrations 059 et 060, décision du 2026-12-17) : rôle « Correction des tickets » et
// administrateur. Les téléphones scannent chaque produit du magasin ; ici, le bureau voit tout ce qui a été fait et
// imprime les tickets à coller (115 × 75 mm, N° de suivi en gros : le magasinier l'a écrit au marqueur sur le produit).
type Type = 'bon' | 'quantite' | 'nouveau_lot' | 'sans_ticket';
interface Ligne {
  id: number;
  type: Type;
  motif: 'doublon' | 'reference' | 'incomplet' | 'illisible' | null;
  reference: string;
  famille: string;
  quantite: number;
  lot: string;
  colis: number;
  suffixe: string;
  qr: string;
  numero_suivi: number | null;
  reference_ancienne: string | null;
  quantite_ancienne: number | null;
  qr_ancien: string | null;
  nb_impressions: number;
  imprime_le: string | null;
  date_scan: string;
  matricule: string | null;
  nom: string | null;
}
type Filtre = 'tout' | 'imprimer' | 'bon' | 'doublon' | 'quantite' | 'reference' | 'sans_ticket';

const MAX_PDF = 300;
const FAMILLES: Record<string, string | undefined> = { bobine: 'Bobine', cosse: 'Cosse', connecteur: 'Connecteur' };

@Component({
  selector: 'app-correction-tickets',
  imports: [FormsModule, RapportCorrections, JournalTickets],
  template: `
    <div class="page-entete">
      <div>
        <h1>Correction des tickets</h1>
        <p>Chaque produit scanné sur les téléphones. Imprimez les nouveaux tickets : le N° en gros est celui écrit au marqueur sur le produit.</p>
      </div>
      <div class="actions-entete">
        @if (vue() === 'suivi') {
        <button type="button" class="btn btn-secondaire" (click)="charger()">Rafraîchir</button>
        <button type="button" class="btn btn-principal" [disabled]="!aImprimer().length || impression() !== null" (click)="imprimerTout()">
          {{ impression() === 'tout' ? 'Préparation…' : 'Imprimer les nouveaux' + (matricule() ? ' de ' + matricule() : '') + ' (' + min(aImprimer().length) + ')' }}
        </button>
        }
        @if (estAdmin()) {
          <button type="button" class="btn btn-danger" [disabled]="effacement()" (click)="toutEffacer()" title="Administrateur : effacer tous les essais">{{ effacement() ? 'Effacement…' : 'Tout effacer' }}</button>
        }
      </div>
    </div>

    <div class="vues" role="tablist">
      <button type="button" role="tab" [class.actif]="vue() === 'suivi'" (click)="vue.set('suivi')">Suivi et impression</button>
      <button type="button" role="tab" [class.actif]="vue() === 'rapport'" (click)="vue.set('rapport')">Rapport</button>
      <button type="button" role="tab" [class.actif]="vue() === 'journal'" (click)="vue.set('journal')">Journal</button>
    </div>

    @if (vue() === 'rapport') {
      <app-rapport-corrections />
    } @else if (vue() === 'journal') {
      <app-journal-tickets />
    } @else {

    <div class="stats">
      <div class="stat"><span>Produits scannés</span><strong>{{ duMatricule().length }}</strong></div>
      <div class="stat stat-vert"><span>Tickets bons (gardés)</span><strong>{{ nb('bon') }}</strong></div>
      <div class="stat stat-orange"><span>Tickets à imprimer · imprimés</span><strong>{{ aImprimer().length }} · {{ imprimes() }}</strong></div>
      <div class="stat stat-rouge"><span>Doublons trouvés</span><strong>{{ nbMotif('doublon') }}</strong></div>
      <div class="stat stat-gris"><span>Sans ticket</span><strong>{{ nb('sans_ticket') }}</strong></div>
    </div>

    <div class="carte">
      <div class="outils">
        <input class="chercher" type="search" placeholder="Rechercher : N°, référence, lot, matricule…" [ngModel]="recherche()" (ngModelChange)="recherche.set($event)" />
        <select [ngModel]="filtre()" (ngModelChange)="filtre.set($event)" aria-label="Cas">
          <option value="tout">Tous les cas</option>
          <option value="imprimer">Pas encore imprimés</option>
          <option value="bon">Tickets bons</option>
          <option value="doublon">Doublons</option>
          <option value="quantite">Quantité corrigée</option>
          <option value="reference">Référence corrigée</option>
          <option value="sans_ticket">Sans ticket / illisible / incomplet</option>
        </select>
        <select [ngModel]="matricule()" (ngModelChange)="matricule.set($event)" aria-label="Matricule" [class.choisi]="!!matricule()">
          <option value="">Tous les matricules</option>
          @for (p of personnes(); track p.matricule) {
            <option [value]="p.matricule">{{ p.matricule }}{{ p.nom ? ' · ' + p.nom : '' }} — {{ p.aImprimer }} à imprimer</option>
          }
        </select>
      </div>

      @if (chargement() && !lignes().length) {
        <p class="vide">Chargement…</p>
      } @else if (!filtrees().length) {
        <p class="vide">{{ lignes().length ? 'Aucun produit pour cette recherche.' : 'Aucun produit scanné pour le moment.' }}</p>
      } @else {
        <div class="defile">
          <table>
            <thead><tr><th class="nb">N°</th><th>Date</th><th>Matricule</th><th>Cas</th><th>Ancien ticket</th><th>Ticket à coller</th><th>Lot</th><th class="nb">Quantité</th><th>Famille</th><th>Impression</th>@if (estAdmin()) {<th></th>}</tr></thead>
            <tbody>
              @for (l of affichees(); track l.id) {
                <tr [class.a-imprimer]="l.type !== 'bon' && !l.nb_impressions">
                  <td class="nb numero">{{ l.numero_suivi ?? '—' }}</td>
                  <td>{{ dateFr(l.date_scan) }}</td>
                  <td class="mono">{{ l.matricule ?? '—' }}</td>
                  <td><span class="cas" [attr.data-cas]="cas(l).cle">{{ cas(l).libelle }}</span></td>
                  <td class="mono ancien">
                    @if (l.reference_ancienne) {
                      {{ l.reference_ancienne }} · {{ l.quantite_ancienne?.toLocaleString('fr-FR') ?? '—' }}
                    } @else if (l.qr_ancien) {
                      <span class="pastille orange" [attr.title]="l.qr_ancien">QR illisible</span>
                    } @else {
                      <span class="pastille gris">pas d'étiquette</span>
                    }
                  </td>
                  <td class="mono fort" [class.corrige]="!!l.reference_ancienne && l.reference !== l.reference_ancienne">{{ l.reference }}</td>
                  <td class="mono" [class.kablem]="estKablem(l.lot)">{{ l.lot }}-{{ l.suffixe }}<small class="code"> · colis {{ l.colis }}</small></td>
                  <td class="nb fort" [class.corrige]="l.quantite_ancienne !== null && l.quantite !== l.quantite_ancienne">{{ l.quantite.toLocaleString('fr-FR') }}</td>
                  <td>{{ familles[l.famille] ?? l.famille }}</td>
                  <td class="imprimer">
                    @if (l.type === 'bon') {
                      <small class="code">rien à imprimer</small>
                    } @else {
                      <button type="button" class="btn" [class.btn-principal]="!l.nb_impressions" [class.btn-secondaire]="!!l.nb_impressions"
                        [disabled]="impression() !== null" (click)="imprimer([l])">{{ impression() === l.id ? '…' : l.nb_impressions ? 'Réimprimer' : 'Imprimer' }}</button>
                      @if (l.nb_impressions) { <small class="code" [attr.title]="'Dernière impression : ' + dateFr(l.imprime_le ?? '')">imprimé{{ l.nb_impressions > 1 ? ' × ' + l.nb_impressions : '' }}</small> }
                    }
                  </td>
                  @if (estAdmin()) {
                    <td class="actions">
                      <button type="button" class="icone-btn danger" title="Annuler cette validation (faite par erreur)" (click)="annuler(l)">
                        <svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" /></svg>
                      </button>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (filtrees().length > affichees().length) {
          <button type="button" class="btn btn-secondaire plus" (click)="limite.set(limite() + 500)">Afficher 500 de plus ({{ filtrees().length - affichees().length }} restants)</button>
        }
      }
    </div>
    }
  `,
  styles: `
    .actions-entete { display: flex; gap: 10px; }
    .outils { flex-wrap: wrap; align-items: center; }
    .chercher { flex: 1; min-width: 240px; }
    select.choisi { font-weight: 700; color: var(--nuit); border-color: var(--nuit); background-color: #eef3fc; }
    .defile { overflow-x: auto; }
    .vide { margin: 18px 4px; color: var(--gris); }
    .nb { text-align: right; }
    .fort { font-weight: 700; color: var(--nuit); }
    .mono { font-family: Consolas, monospace; }
    .code { color: var(--gris); font-family: Consolas, monospace; }
    .numero { font-size: 17px; font-weight: 900; color: var(--nuit); }
    .ancien { color: var(--gris); white-space: nowrap; }
    .kablem { font-weight: 700; color: #1a5bb5; }
    .corrige { color: #b42318 !important; }
    tr.a-imprimer td { background: #fffaf0; }
    .cas { display: inline-block; padding: 2px 9px; font-size: 12px; font-weight: 800; white-space: nowrap; border-radius: 999px; }
    .cas[data-cas='bon'] { color: #1c7c3c; background: #e3f4e8; }
    .cas[data-cas='quantite'] { color: #1a5bb5; background: #e7f0fc; }
    .cas[data-cas='doublon'] { color: #b42318; background: #fde8e7; }
    .cas[data-cas='reference'], .cas[data-cas='incomplet'] { color: #9a5b00; background: #fff1d6; }
    .cas[data-cas='sans_ticket'], .cas[data-cas='illisible'] { color: #45506b; background: #eef1f7; }
    .pastille { padding: 2px 8px; font-family: inherit; font-size: 11.5px; font-weight: 700; border-radius: 999px; }
    .pastille.orange { color: #9a5b00; background: #fff1d6; }
    .pastille.gris { color: #45506b; background: #eef1f7; }
    .imprimer { white-space: nowrap; }
    .imprimer .btn { padding: 5px 12px; font-size: 13px; }
    .imprimer small { margin-left: 6px; }
    .stat-orange strong { color: #9a5b00; }
    .plus { display: block; margin: 14px auto 0; }
    .vues { display: inline-flex; gap: 4px; margin-bottom: 16px; padding: 4px; background: #eef1f7; border-radius: 12px; }
    .vues button { padding: 9px 16px; font: inherit; font-weight: 700; color: var(--gris); background: none; border: 0; border-radius: 9px; cursor: pointer; }
    .vues button.actif { color: var(--nuit); background: #fff; box-shadow: 0 2px 8px -4px rgba(6, 22, 58, 0.3); }
  `,
})
export class CorrectionTickets {
  private http = inject(HttpClient);
  private toast = inject(ToastService);
  // administrateur : annule une validation faite par erreur
  private auth = inject(AuthService);
  readonly estAdmin = computed(() => this.auth.utilisateur()?.role === 'admin');

  readonly familles = FAMILLES;
  readonly lignes = signal<Ligne[]>([]);
  readonly chargement = signal(false);
  readonly recherche = signal('');
  readonly filtre = signal<Filtre>('tout');
  readonly limite = signal(500);
  readonly impression = signal<number | 'tout' | null>(null);
  readonly vue = signal<'suivi' | 'rapport' | 'journal'>('suivi');
  readonly effacement = signal(false);

  // matricule choisi : le tableau et « Imprimer les nouveaux » ne prennent que ses produits
  readonly matricule = signal('');
  readonly duMatricule = computed(() => {
    const m = this.matricule();
    return m ? this.lignes().filter((l) => l.matricule === m) : this.lignes();
  });
  // liste du menu : chaque matricule qui a scanné, avec son nom et ses tickets pas encore imprimés
  readonly personnes = computed(() => {
    const p = new Map<string, { matricule: string; nom: string | null; aImprimer: number }>();
    for (const l of this.lignes()) {
      if (!l.matricule) continue;
      const x = p.get(l.matricule) ?? { matricule: l.matricule, nom: l.nom, aImprimer: 0 };
      if (l.type !== 'bon' && !l.nb_impressions) x.aImprimer++;
      p.set(l.matricule, x);
    }
    return [...p.values()].sort((a, b) => a.matricule.localeCompare(b.matricule, 'fr', { numeric: true }));
  });

  readonly filtrees = computed(() => {
    const q = this.recherche().trim().toUpperCase();
    const f = this.filtre();
    return this.duMatricule().filter((l) => {
      if (f === 'imprimer' && (l.type === 'bon' || l.nb_impressions)) return false;
      if (f === 'bon' && l.type !== 'bon') return false;
      if (f === 'quantite' && l.type !== 'quantite') return false;
      if ((f === 'doublon' || f === 'reference') && l.motif !== f) return false;
      if (f === 'sans_ticket' && l.type !== 'sans_ticket' && l.motif !== 'incomplet') return false;
      if (!q) return true;
      return [String(l.numero_suivi ?? ''), l.reference, l.reference_ancienne ?? '', l.lot, l.matricule ?? '', l.qr_ancien ?? '']
        .some((v) => v.toUpperCase().includes(q));
    });
  });
  readonly affichees = computed(() => this.filtrees().slice(0, this.limite()));
  // nouveaux tickets pas encore imprimés, dans l'ordre des N°
  readonly aImprimer = computed(() => this.duMatricule().filter((l) => l.type !== 'bon' && !l.nb_impressions)
    .sort((a, b) => (a.numero_suivi ?? 0) - (b.numero_suivi ?? 0)));
  readonly imprimes = computed(() => this.duMatricule().filter((l) => l.type !== 'bon' && l.nb_impressions > 0).length);

  constructor() {
    this.charger();
    const minuterie = setInterval(() => this.charger(), 20000);
    inject(DestroyRef).onDestroy(() => clearInterval(minuterie));
  }

  min(n: number): number {
    return Math.min(n, MAX_PDF);
  }

  nb(type: Type): number {
    return this.duMatricule().filter((l) => l.type === type).length;
  }

  nbMotif(motif: string): number {
    return this.duMatricule().filter((l) => l.motif === motif).length;
  }

  estKablem(lot: string): boolean {
    return /^20269\d{4}$/.test(lot);
  }

  cas(l: Ligne): { cle: string; libelle: string } {
    if (l.type === 'bon') return { cle: 'bon', libelle: 'Ticket bon' };
    if (l.type === 'quantite') return { cle: 'quantite', libelle: 'Quantité corrigée' };
    if (l.motif === 'doublon') return { cle: 'doublon', libelle: 'Doublon' };
    if (l.motif === 'reference') return { cle: 'reference', libelle: 'Référence corrigée' };
    if (l.motif === 'incomplet') return { cle: 'incomplet', libelle: 'Ticket incomplet' };
    if (l.motif === 'illisible') return { cle: 'illisible', libelle: 'QR illisible' };
    return { cle: 'sans_ticket', libelle: 'Sans ticket' };
  }

  dateFr(iso: string): string {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '—';
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<Ligne[]>('/api/correction-tickets').subscribe({
      next: (l) => {
        this.lignes.set(l);
        this.chargement.set(false);
      },
      error: (e: HttpErrorResponse) => {
        this.chargement.set(false);
        this.toast.afficher(e.status === 0 ? 'Serveur injoignable' : (e.error?.message ?? 'Chargement impossible'), true);
      },
    });
  }

  // Administrateur : tout effacer (essais) ; les compteurs repartent de zéro
  toutEffacer(): void {
    const texte = prompt(
      `TOUT EFFACER : les ${this.lignes().length} produits traités et le rapport.\n\n` +
      'Les compteurs repartent de zéro (prochain ticket : lot 202690001, N° 1) : jetez tous les tickets imprimés pendant les essais.\n\n' +
      'Tapez EFFACER pour confirmer :'
    );
    if (texte === null) return;
    if (texte.trim().toUpperCase() !== 'EFFACER') {
      this.toast.afficher('Rien n\'est effacé : il fallait taper EFFACER.', true);
      return;
    }
    this.effacement.set(true);
    this.http.delete<{ message: string }>('/api/correction-tickets', { body: { confirmation: 'EFFACER' } }).subscribe({
      next: (r) => {
        this.effacement.set(false);
        this.toast.afficher(r.message);
        this.lignes.set([]);
        this.vue.set('suivi');
      },
      error: (e: HttpErrorResponse) => {
        this.effacement.set(false);
        this.toast.afficher(e.error?.message ?? 'Effacement impossible', true);
      },
    });
  }

  annuler(l: Ligne): void {
    const quoi = l.numero_suivi ? `le N° ${l.numero_suivi} (${l.reference}, ${l.quantite})` : `le ticket bon ${l.reference}`;
    const imprime = l.nb_impressions ? '\n\nCe ticket est déjà imprimé : il faudra le retirer du produit et le jeter.' : '';
    if (!confirm(`Annuler ${quoi} ?\n\nLe produit devra être rescanné. Le lot et le N° donnés ne serviront plus.${imprime}`)) return;
    this.http.delete<{ message: string }>(`/api/correction-tickets/${l.id}`).subscribe({
      next: (r) => {
        this.toast.afficher(r.message);
        this.lignes.update((liste) => liste.filter((x) => x.id !== l.id));
      },
      error: (e: HttpErrorResponse) => this.toast.afficher(e.error?.message ?? 'Annulation impossible', true),
    });
  }

  imprimerTout(): void {
    this.imprimer(this.aImprimer().slice(0, MAX_PDF), true);
  }

  // PDF (une page 115 × 75 mm par ticket) dans un nouvel onglet ; les tickets sont notés « imprimés »
  imprimer(liste: Ligne[], tout = false): void {
    if (!liste.length) return;
    const onglet = window.open('', '_blank'); // ouvert tout de suite : le navigateur ne le bloque pas
    this.impression.set(tout ? 'tout' : liste[0].id);
    const ids = liste.map((l) => l.id);
    this.http.get('/api/correction-tickets/tickets', { params: { ids: ids.join(',') }, responseType: 'blob' }).subscribe({
      next: (pdf) => {
        this.impression.set(null);
        const url = URL.createObjectURL(pdf);
        if (onglet) onglet.location.href = url;
        else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        const maintenant = new Date().toISOString();
        this.lignes.update((l) => l.map((x) => (ids.includes(x.id) ? { ...x, nb_impressions: x.nb_impressions + 1, imprime_le: maintenant } : x)));
        if (tout) this.toast.afficher(`${ids.length} ticket(s) envoyés à l'impression${this.matricule() ? ' (matricule ' + this.matricule() + ')' : ''}.`);
      },
      error: async (e: HttpErrorResponse) => {
        this.impression.set(null);
        onglet?.close();
        let message = 'Impression impossible';
        try { message = JSON.parse(await (e.error as Blob).text()).message ?? message; } catch { /* message par défaut */ }
        this.toast.afficher(message, true);
      },
    });
  }
}

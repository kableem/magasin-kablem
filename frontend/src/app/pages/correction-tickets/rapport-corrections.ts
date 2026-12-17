import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ToastService } from '../../services/toast';
import { enregistrerFichier } from '../../services/telechargement';

// Rapport de la correction des tickets pour la direction (2026-12-17) : les anomalies trouvées dans le magasin,
// classées par motif de correction, avec les preuves (détail de chaque correction). Extraction en PDF et en Excel.
interface Motif { cle: string; libelle: string; description: string; couleur: string; nombre: number; pourcentage: number; part_anomalies: number }
interface Detail {
  numero_suivi: number | null; date: string; matricule: string | null;
  reference_ancienne: string | null; quantite_ancienne: number | null; lot_ancien: string | null; colis_ancien: number | null; qr_ancien: string | null;
  reference: string; quantite: number; lot: string; colis: number; famille: string; ecart: number | null;
}
interface Rapport {
  edite_le: string;
  periode: { du: string | null; au: string | null; premier: string | null; dernier: string | null };
  total: number; conformes: number; anomalies: number; taux_conformes: number; taux_anomalies: number; tickets_imprimes: number;
  motifs: Motif[];
  familles: { famille: string; libelle: string; total: number; conformes: number; anomalies: number; taux: number }[];
  references: { reference: string; famille: string; total: number; anomalies: number; taux: number; motifs: Record<string, number> }[];
  doublons: { tickets: number; produits: number; max: number; groupes: { reference: string; lot: string; colis: number; produits: number }[] };
  quantites: { produits: number; en_plus: number; en_moins: number };
  jours: { date: string; total: number; anomalies: number; taux: number }[];
  equipe: { matricule: string; total: number; anomalies: number; taux: number }[];
  details: Record<string, Detail[]>;
}
const FAMILLES: Record<string, string | undefined> = { bobine: 'Bobines', cosse: 'Cosses', connecteur: 'Connecteurs' };

@Component({
  selector: 'app-rapport-corrections',
  imports: [FormsModule],
  template: `
    <div class="carte barre">
      <label>Du <input type="date" [ngModel]="du()" (ngModelChange)="du.set($event)" /></label>
      <label>Au <input type="date" [ngModel]="au()" (ngModelChange)="au.set($event)" /></label>
      <button type="button" class="btn btn-secondaire" (click)="charger()">Afficher</button>
      @if (du() || au()) { <button type="button" class="btn btn-secondaire" (click)="du.set(''); au.set(''); charger()">Toute la période</button> }
      <span class="espace"></span>
      <button type="button" class="btn btn-principal" [disabled]="!!telechargement()" (click)="extraire('pdf')">{{ telechargement() === 'pdf' ? 'Préparation…' : 'Extraire en PDF' }}</button>
      <button type="button" class="btn btn-principal" [disabled]="!!telechargement()" (click)="extraire('excel')">{{ telechargement() === 'excel' ? 'Préparation…' : 'Extraire en Excel' }}</button>
    </div>

    @if (rapport(); as r) {
      <div class="carte">
        <h2>Rapport de correction des tickets</h2>
        <p class="sous-titre">Magasin Kab-lem Tunisia · {{ periode(r) }}</p>
        <div class="stats">
          <div class="stat"><span>Produits contrôlés</span><strong>{{ n(r.total) }}</strong></div>
          <div class="stat stat-vert"><span>Tickets conformes</span><strong>{{ n(r.conformes) }} ({{ pct(r.taux_conformes) }})</strong></div>
          <div class="stat stat-rouge"><span>Anomalies corrigées</span><strong>{{ n(r.anomalies) }} ({{ pct(r.taux_anomalies) }})</strong></div>
          <div class="stat stat-orange"><span>Nouveaux tickets imprimés</span><strong>{{ n(r.tickets_imprimes) }}</strong></div>
        </div>
        @if (r.total) {
          <p class="resume">
            Sur {{ n(r.total) }} produits contrôlés, <b>{{ n(r.anomalies) }}</b> portaient un ticket faux ou absent (<b>{{ pct(r.taux_anomalies) }}</b>).
            @if (r.doublons.tickets) { <b>{{ n(r.doublons.tickets) }}</b> ticket(s) étaient collés sur plusieurs produits (jusqu'à {{ r.doublons.max }} produits pour un même ticket). }
            @if (r.quantites.produits) { <b>{{ n(r.quantites.produits) }}</b> produit(s) avaient une quantité différente de leur ticket@if (r.quantites.en_plus) {, {{ n(r.quantites.en_plus) }} pièces en plus}@if (r.quantites.en_moins) {, {{ n(-r.quantites.en_moins) }} pièces en moins}. }
          </p>
        } @else {
          <p class="vide">Aucun produit contrôlé sur cette période.</p>
        }
      </div>

      @if (r.total) {
        <div class="carte">
          <h3>Anomalies par motif de correction</h3>
          @for (m of r.motifs; track m.cle) {
            <div class="motif" [class.choisi]="motifChoisi() === m.cle" (click)="m.nombre && motifChoisi.set(m.cle)" [attr.title]="m.nombre ? 'Voir le détail' : null">
              <div class="motif-texte"><b>{{ m.libelle }}</b><small>{{ m.description }}</small></div>
              <div class="barre-fond"><div class="barre-pleine" [style.width.%]="largeur(m.nombre)" [style.background]="m.couleur"></div></div>
              <div class="motif-nb" [style.color]="m.couleur">{{ n(m.nombre) }} <small>({{ pct(m.pourcentage) }})</small></div>
            </div>
          }
        </div>

        <div class="deux">
          <div class="carte">
            <h3>Par famille de produit</h3>
            <table>
              <thead><tr><th>Famille</th><th class="nb">Contrôlés</th><th class="nb">Conformes</th><th class="nb">Anomalies</th><th class="nb">Taux</th></tr></thead>
              <tbody>
                @for (f of r.familles; track f.famille) {
                  <tr><td class="fort">{{ f.libelle }}</td><td class="nb">{{ n(f.total) }}</td><td class="nb">{{ n(f.conformes) }}</td><td class="nb rouge">{{ n(f.anomalies) }}</td><td class="nb">{{ pct(f.taux) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
          <div class="carte">
            <h3>Tickets collés sur plusieurs produits</h3>
            @if (r.doublons.groupes.length) {
              <table>
                <thead><tr><th>Référence</th><th>Lot</th><th class="nb">Colis</th><th class="nb">Produits</th></tr></thead>
                <tbody>
                  @for (d of r.doublons.groupes; track d.reference + d.lot + d.colis) {
                    <tr><td class="mono fort">{{ d.reference }}</td><td class="mono">{{ d.lot }}</td><td class="nb">{{ d.colis }}</td><td class="nb rouge fort">{{ d.produits }}</td></tr>
                  }
                </tbody>
              </table>
            } @else { <p class="vide">Aucun ticket en double.</p> }
          </div>
        </div>

        <div class="carte">
          <h3>Références avec le plus d'anomalies</h3>
          <div class="defile">
            <table>
              <thead><tr><th>Référence</th><th>Famille</th><th class="nb">Contrôlés</th><th class="nb">Anomalies</th><th class="nb">Taux</th><th>Motifs</th></tr></thead>
              <tbody>
                @for (x of r.references; track x.reference) {
                  <tr>
                    <td class="mono fort">{{ x.reference }}</td><td>{{ familles[x.famille] ?? x.famille }}</td>
                    <td class="nb">{{ n(x.total) }}</td><td class="nb rouge fort">{{ n(x.anomalies) }}</td><td class="nb">{{ pct(x.taux) }}</td>
                    <td>@for (m of motifsDe(x.motifs); track m.cle) { <span class="pastille" [style.color]="m.couleur">{{ m.libelle }} {{ m.n }}</span> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="deux">
          <div class="carte">
            <h3>Avancement par jour</h3>
            <table>
              <thead><tr><th>Jour</th><th class="nb">Contrôlés</th><th class="nb">Anomalies</th><th class="nb">Taux</th></tr></thead>
              <tbody>
                @for (j of r.jours; track j.date) {
                  <tr><td>{{ dateFr(j.date) }}</td><td class="nb">{{ n(j.total) }}</td><td class="nb">{{ n(j.anomalies) }}</td><td class="nb">{{ pct(j.taux) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
          <div class="carte">
            <h3>Par personne</h3>
            <table>
              <thead><tr><th>Matricule</th><th class="nb">Contrôlés</th><th class="nb">Anomalies trouvées</th><th class="nb">Taux</th></tr></thead>
              <tbody>
                @for (e of r.equipe; track e.matricule) {
                  <tr><td class="mono">{{ e.matricule }}</td><td class="nb">{{ n(e.total) }}</td><td class="nb">{{ n(e.anomalies) }}</td><td class="nb">{{ pct(e.taux) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="carte">
          <h3>Détail des corrections (preuves)</h3>
          <div class="onglets" role="tablist">
            @for (m of r.motifs; track m.cle) {
              @if (m.nombre) {
                <button type="button" role="tab" [class.actif]="motifChoisi() === m.cle" (click)="motifChoisi.set(m.cle)">
                  <i [style.background]="m.couleur"></i>{{ m.libelle }} <b>{{ n(m.nombre) }}</b>
                </button>
              }
            }
          </div>
          @if (motif(); as m) {
            <p class="description">{{ m.description }}</p>
            <div class="defile">
              <table>
                <thead><tr><th class="nb">N°</th><th>Date</th><th>Matricule</th><th>Ancien ticket</th><th class="nb">Anc. qté</th><th>Nouveau ticket</th><th class="nb">Qté</th><th class="nb">Écart</th></tr></thead>
                <tbody>
                  @for (x of detail(); track $index) {
                    <tr>
                      <td class="nb fort">{{ x.numero_suivi ?? '—' }}</td>
                      <td>{{ dateFr(x.date) }} {{ x.date.slice(11, 16) }}</td>
                      <td class="mono">{{ x.matricule ?? '—' }}</td>
                      <td class="mono">
                        @if (x.reference_ancienne) { {{ x.reference_ancienne }} · {{ x.lot_ancien ?? '?' }}{{ x.colis_ancien ? ' / ' + x.colis_ancien : '' }} }
                        @else if (x.qr_ancien) { <span class="gris" [attr.title]="x.qr_ancien">QR illisible</span> }
                        @else { <span class="gris">aucune étiquette</span> }
                      </td>
                      <td class="nb">{{ x.quantite_ancienne != null ? n(x.quantite_ancienne) : '' }}</td>
                      <td class="mono fort">{{ x.reference }} · {{ x.lot }}</td>
                      <td class="nb fort">{{ n(x.quantite) }}</td>
                      <td class="nb rouge">{{ x.ecart != null ? (x.ecart > 0 ? '+' : '') + n(x.ecart) : '' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      }
    } @else if (chargement()) {
      <p class="vide">Chargement du rapport…</p>
    }
  `,
  styles: `
    .barre { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .barre label { display: flex; align-items: center; gap: 6px; font-weight: 600; color: var(--gris); }
    .espace { flex: 1; }
    h2 { margin: 0; color: var(--nuit); }
    h3 { margin: 0 0 12px; font-size: 16px; color: var(--nuit); }
    .sous-titre { margin: 4px 0 14px; color: var(--gris); }
    .resume { margin: 14px 0 0; line-height: 1.55; color: var(--nuit); }
    .vide { margin: 10px 2px; color: var(--gris); }
    .deux { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
    .motif { display: grid; grid-template-columns: minmax(220px, 2fr) 3fr 130px; align-items: center; gap: 14px; padding: 10px 8px; border-radius: 10px; cursor: pointer; }
    .motif:hover, .motif.choisi { background: #f4f6fa; }
    .motif-texte { display: flex; flex-direction: column; }
    .motif-texte b { color: var(--nuit); }
    .motif-texte small { color: var(--gris); }
    .barre-fond { height: 14px; background: #eef1f7; border-radius: 7px; overflow: hidden; }
    .barre-pleine { height: 100%; min-width: 4px; border-radius: 7px; }
    .motif-nb { font-size: 18px; font-weight: 800; text-align: right; }
    .motif-nb small { font-size: 13px; font-weight: 600; }
    .defile { overflow-x: auto; }
    .nb { text-align: right; }
    .fort { font-weight: 700; color: var(--nuit); }
    .rouge { color: #b42318; }
    .gris { color: var(--gris); }
    .mono { font-family: Consolas, monospace; }
    .pastille { display: inline-block; margin: 1px 6px 1px 0; padding: 1px 8px; font-size: 12px; font-weight: 700; background: #f4f6fa; border-radius: 999px; }
    .onglets { display: flex; flex-wrap: wrap; gap: 6px; }
    .onglets button { display: flex; align-items: center; gap: 6px; padding: 7px 12px; font: inherit; font-weight: 700; color: var(--gris); background: #f4f6fa; border: 1px solid transparent; border-radius: 9px; cursor: pointer; }
    .onglets button.actif { color: var(--nuit); background: #fff; border-color: #d5dbe7; box-shadow: 0 2px 8px -4px rgba(6, 22, 58, 0.3); }
    .onglets i { width: 10px; height: 10px; border-radius: 50%; }
    .description { margin: 12px 2px; color: var(--gris); }
  `,
})
export class RapportCorrections {
  private http = inject(HttpClient);
  private toast = inject(ToastService);

  readonly familles = FAMILLES;
  readonly rapport = signal<Rapport | null>(null);
  readonly chargement = signal(false);
  readonly telechargement = signal<'pdf' | 'excel' | null>(null);
  readonly du = signal('');
  readonly au = signal('');
  readonly motifChoisi = signal<string>('doublon');

  readonly motif = computed(() => {
    const r = this.rapport();
    if (!r) return null;
    return r.motifs.find((m) => m.cle === this.motifChoisi() && m.nombre) ?? r.motifs.find((m) => m.nombre) ?? null;
  });
  readonly detail = computed(() => {
    const m = this.motif();
    return m ? this.rapport()!.details[m.cle] ?? [] : [];
  });

  constructor() {
    this.charger();
  }

  private params(): Record<string, string> {
    const p: Record<string, string> = {};
    if (this.du()) p['du'] = this.du();
    if (this.au()) p['au'] = this.au();
    return p;
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<Rapport>('/api/correction-tickets/rapport', { params: this.params() }).subscribe({
      next: (r) => {
        this.rapport.set(r);
        this.chargement.set(false);
      },
      error: (e: HttpErrorResponse) => {
        this.chargement.set(false);
        this.toast.afficher(e.status === 0 ? 'Serveur injoignable' : (e.error?.message ?? 'Rapport impossible'), true);
      },
    });
  }

  extraire(format: 'pdf' | 'excel'): void {
    this.telechargement.set(format);
    this.http.get(`/api/correction-tickets/rapport/${format}`, { params: this.params(), observe: 'response', responseType: 'blob' }).subscribe({
      next: (r: HttpResponse<Blob>) => {
        this.telechargement.set(null);
        enregistrerFichier(r, `rapport-correction-tickets.${format === 'pdf' ? 'pdf' : 'xlsx'}`);
      },
      error: () => {
        this.telechargement.set(null);
        this.toast.afficher('Extraction impossible', true);
      },
    });
  }

  largeur(nombre: number): number {
    const max = Math.max(1, ...(this.rapport()?.motifs.map((m) => m.nombre) ?? [1]));
    return (100 * nombre) / max;
  }

  motifsDe(m: Record<string, number>): { cle: string; libelle: string; couleur: string; n: number }[] {
    const motifs = this.rapport()?.motifs ?? [];
    return Object.entries(m).map(([cle, n]) => {
      const x = motifs.find((y) => y.cle === cle);
      return { cle, libelle: x?.libelle ?? cle, couleur: x?.couleur ?? '#45506b', n };
    });
  }

  n(v: number): string {
    return Number(v ?? 0).toLocaleString('fr-FR');
  }

  pct(p: number): string {
    return `${String(p).replace('.', ',')} %`;
  }

  dateFr(iso: string | null): string {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
  }

  periode(r: Rapport): string {
    const du = r.periode.du ?? r.periode.premier?.slice(0, 10) ?? null;
    const au = r.periode.au ?? r.periode.dernier?.slice(0, 10) ?? du;
    return du ? `du ${this.dateFr(du)} au ${this.dateFr(au)}` : 'aucun produit contrôlé';
  }
}

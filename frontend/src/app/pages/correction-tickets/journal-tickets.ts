import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ToastService } from '../../services/toast';
import { enregistrerFichier } from '../../services/telechargement';

// Journal de la correction des tickets (2026-12-19) : ce que chaque matricule a fait et ses chiffres (produits
// contrôlés, tickets bons, corrections par motif, jours, temps actif, produits par heure), par jour, et chaque produit
// scanné. Un clic sur une personne affiche son détail. Extraction en Excel.
interface MotifJ { cle: string; libelle: string; couleur: string }
interface Stats { total: number; bons: number; corrections: number; taux_corrections: number; motifs: Record<string, number> }
interface Personne extends Stats {
  matricule: string; nom: string | null; nouveaux_tickets: number; jours: number; moyenne_par_jour: number;
  premier: string; dernier: string; temps_actif: number; rythme: number | null;
}
interface Jour extends Stats { date: string; matricule: string; nom: string | null; debut: string; fin: string; temps_actif: number; rythme: number | null }
interface Activite {
  id: number; date: string; matricule: string; nom: string | null; cas: string; libelle: string;
  reference_ancienne: string | null; quantite_ancienne: number | null; qr_ancien: string | null;
  reference: string; quantite: number; lot: string; colis: number; famille: string; numero_suivi: number | null; imprime: boolean | null;
}
interface Journal {
  periode: { du: string | null; au: string | null };
  matricule: string | null;
  pause_minutes: number;
  motifs: MotifJ[];
  totaux: Stats & { personnes: number; jours: number };
  personnes: Personne[];
  par_jour: Jour[];
  activite: Activite[];
  activite_complete: boolean;
}

@Component({
  selector: 'app-journal-tickets',
  imports: [FormsModule],
  template: `
    <div class="carte barre">
      <label>Du <input type="date" [ngModel]="du()" (ngModelChange)="du.set($event)" /></label>
      <label>Au <input type="date" [ngModel]="au()" (ngModelChange)="au.set($event)" /></label>
      <label>Matricule
        <select [ngModel]="matricule()" (ngModelChange)="choisir($event)">
          <option value="">Toutes les personnes</option>
          @for (p of journal()?.personnes ?? []; track p.matricule) { <option [value]="p.matricule">{{ p.matricule }}{{ p.nom ? ' · ' + p.nom : '' }}</option> }
        </select>
      </label>
      <button type="button" class="btn btn-secondaire" (click)="charger()">Afficher</button>
      @if (du() || au() || matricule()) { <button type="button" class="btn btn-secondaire" (click)="toutRemettre()">Tout afficher</button> }
      <span class="espace"></span>
      <button type="button" class="btn btn-principal" [disabled]="telechargement()" (click)="extraire()">{{ telechargement() ? 'Préparation…' : 'Extraire en Excel' }}</button>
    </div>

    @if (journal(); as j) {
      @if (!j.personnes.length) {
        <div class="carte"><p class="vide">Aucun produit scanné sur cette période.</p></div>
      } @else {
        <div class="stats">
          <div class="stat"><span>Personnes</span><strong>{{ n(j.totaux.personnes) }}</strong></div>
          <div class="stat"><span>Produits contrôlés</span><strong>{{ n(j.totaux.total) }}</strong></div>
          <div class="stat stat-vert"><span>Tickets bons</span><strong>{{ n(j.totaux.bons) }}</strong></div>
          <div class="stat stat-rouge"><span>Corrections (nouveaux tickets)</span><strong>{{ n(j.totaux.corrections) }}</strong></div>
          <div class="stat stat-gris"><span>Jours de travail</span><strong>{{ n(j.totaux.jours) }}</strong></div>
        </div>

        <div class="carte">
          <h3>Par personne <small>· cliquez sur une ligne pour voir son détail</small></h3>
          <div class="defile">
            <table class="personnes">
              <thead>
                <tr>
                  <th>Matricule</th><th class="nb">Produits</th><th class="nb">Bons</th><th class="nb">Corrections</th>
                  @for (m of j.motifs; track m.cle) { <th class="nb motif-col" [attr.title]="m.libelle"><i [style.background]="m.couleur"></i>{{ court(m.libelle) }}</th> }
                  <th class="nb">Jours</th><th class="nb">Moy./jour</th><th class="nb">Temps actif</th><th class="nb">Produits/h</th>
                </tr>
              </thead>
              <tbody>
                @for (p of j.personnes; track p.matricule) {
                  <tr class="cliquable" [class.choisie]="matricule() === p.matricule" (click)="choisir(matricule() === p.matricule ? '' : p.matricule)">
                    <td class="qui"><b class="mono">{{ p.matricule }}</b>@if (p.nom) {<small>{{ p.nom }}</small>}</td>
                    <td class="nb">
                      <span class="barre-cellule"><span [style.width.%]="largeur(p.total)"></span></span>
                      <b>{{ n(p.total) }}</b>
                    </td>
                    <td class="nb vert">{{ n(p.bons) }}</td>
                    <td class="nb rouge fort">{{ n(p.corrections) }} <small class="gris">({{ pct(p.taux_corrections) }})</small></td>
                    @for (m of j.motifs; track m.cle) { <td class="nb" [style.color]="p.motifs[m.cle] ? m.couleur : null">{{ p.motifs[m.cle] || '·' }}</td> }
                    <td class="nb">{{ p.jours }}</td>
                    <td class="nb">{{ n(p.moyenne_par_jour) }}</td>
                    <td class="nb">{{ duree(p.temps_actif) }}</td>
                    <td class="nb fort">{{ p.rythme != null ? virgule(p.rythme) : '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="note">Temps actif : temps entre deux scans du même jour ; un arrêt de plus de {{ j.pause_minutes }} minutes (pause) ne compte pas. Produits/h = produits ÷ temps actif.</p>
        </div>

        @if (personne(); as p) {
          <div class="carte fiche">
            <div class="fiche-tete">
              <div>
                <h2>{{ p.matricule }}<span>{{ p.nom ? ' · ' + p.nom : '' }}</span></h2>
                <p class="gris">Du {{ dateHeure(p.premier) }} au {{ dateHeure(p.dernier) }}</p>
              </div>
              <button type="button" class="btn btn-secondaire" (click)="choisir('')">Fermer</button>
            </div>
            <div class="stats petites">
              <div class="stat"><span>Produits contrôlés</span><strong>{{ n(p.total) }}</strong></div>
              <div class="stat stat-vert"><span>Tickets bons</span><strong>{{ n(p.bons) }}</strong></div>
              <div class="stat stat-rouge"><span>Corrections</span><strong>{{ n(p.corrections) }} <small>({{ pct(p.taux_corrections) }})</small></strong></div>
              <div class="stat stat-gris"><span>Jours · moyenne par jour</span><strong>{{ p.jours }} · {{ n(p.moyenne_par_jour) }}</strong></div>
              <div class="stat stat-gris"><span>Temps actif · produits/heure</span><strong>{{ duree(p.temps_actif) }} · {{ p.rythme != null ? virgule(p.rythme) : '—' }}</strong></div>
            </div>
            <h3>Corrections par motif</h3>
            @for (m of j.motifs; track m.cle) {
              <div class="motif">
                <span>{{ m.libelle }}</span>
                <div class="barre-fond"><div class="barre-pleine" [style.width.%]="p.corrections ? (100 * p.motifs[m.cle]) / maxMotif(p) : 0" [style.background]="m.couleur"></div></div>
                <b [style.color]="m.couleur">{{ p.motifs[m.cle] }}</b>
              </div>
            }
          </div>
        }

        <div class="carte">
          <h3>Par jour{{ personne() ? ' : ' + personne()!.matricule : ' et par personne' }}</h3>
          <div class="defile">
            <table>
              <thead><tr><th>Jour</th>@if (!personne()) {<th>Matricule</th>}<th class="nb">Produits</th><th class="nb">Bons</th><th class="nb">Corrections</th><th>Début</th><th>Fin</th><th class="nb">Temps actif</th><th class="nb">Produits/h</th></tr></thead>
              <tbody>
                @for (d of j.par_jour; track d.date + d.matricule) {
                  <tr>
                    <td class="fort">{{ dateFr(d.date) }}</td>
                    @if (!personne()) { <td class="mono">{{ d.matricule }}{{ d.nom ? ' · ' + d.nom : '' }}</td> }
                    <td class="nb fort">{{ n(d.total) }}</td><td class="nb vert">{{ n(d.bons) }}</td><td class="nb rouge">{{ n(d.corrections) }}</td>
                    <td>{{ d.debut.slice(11, 16) }}</td><td>{{ d.fin.slice(11, 16) }}</td>
                    <td class="nb">{{ duree(d.temps_actif) }}</td><td class="nb">{{ d.rythme != null ? virgule(d.rythme) : '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="carte">
          <div class="outils">
            <h3>Activité{{ personne() ? ' de ' + personne()!.matricule : ' (toutes les personnes)' }} <small>· le plus récent d'abord</small></h3>
            <span class="espace"></span>
            <input class="chercher" type="search" placeholder="Rechercher : référence, N°, lot, cas…" [ngModel]="recherche()" (ngModelChange)="recherche.set($event); limite.set(50)" />
          </div>
          <div class="defile">
            <table>
              <thead><tr><th>Date</th>@if (!personne()) {<th>Matricule</th>}<th>Cas</th><th class="nb">N°</th><th>Ancien ticket</th><th>Référence</th><th class="nb">Quantité</th><th>Lot</th><th>Ticket</th></tr></thead>
              <tbody>
                @for (a of activiteAffichee(); track a.id) {
                  <tr>
                    <td>{{ dateHeure(a.date) }}</td>
                    @if (!personne()) { <td class="mono">{{ a.matricule }}</td> }
                    <td><span class="cas" [attr.data-cas]="a.cas">{{ a.libelle }}</span></td>
                    <td class="nb fort">{{ a.numero_suivi ?? '' }}</td>
                    <td class="mono gris">
                      @if (a.reference_ancienne) { {{ a.reference_ancienne }} · {{ a.quantite_ancienne != null ? n(a.quantite_ancienne) : '—' }} }
                      @else if (a.qr_ancien) { QR illisible } @else if (a.cas === 'sans_etiquette') { pas d'étiquette }
                    </td>
                    <td class="mono fort">{{ a.reference }}</td>
                    <td class="nb">{{ n(a.quantite) }}</td>
                    <td class="mono">{{ a.lot }}</td>
                    <td>@if (a.imprime === null) { <small class="gris">gardé</small> } @else if (a.imprime) { <small class="vert">imprimé</small> } @else { <small class="orange">à imprimer</small> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (activiteFiltree().length > activiteAffichee().length) {
            <button type="button" class="btn btn-secondaire plus" (click)="limite.set(limite() + 200)">Afficher 200 de plus ({{ activiteFiltree().length - activiteAffichee().length }} restants)</button>
          }
          @if (!j.activite_complete) { <p class="note">Seuls les {{ n(j.activite.length) }} produits les plus récents sont affichés : l'Excel suit la même limite, choisissez une période plus courte pour tout voir.</p> }
        </div>
      }
    } @else if (chargement()) {
      <p class="vide">Chargement du journal…</p>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 16px; }
    :host > .carte, :host > .stats { margin: 0; }
    .stats { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); }
    .personnes th, .personnes td { padding-left: 7px; padding-right: 7px; }
    .personnes th { font-size: 11.5px; }
    .qui b { display: block; color: var(--nuit); }
    .qui small { display: block; white-space: nowrap; color: var(--gris); }
    .barre { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .barre label { display: flex; align-items: center; gap: 6px; font-weight: 600; color: var(--gris); }
    .espace { flex: 1; }
    h2 { margin: 0; color: var(--nuit); }
    h2 span { font-weight: 600; color: var(--gris); }
    h3 { margin: 0 0 12px; font-size: 16px; color: var(--nuit); }
    h3 small { font-weight: 500; color: var(--gris); }
    .vide { margin: 10px 2px; color: var(--gris); }
    .note { margin: 10px 2px 0; font-size: 12.5px; color: var(--gris); }
    .defile { overflow-x: auto; }
    .nb { text-align: right; }
    .fort { font-weight: 700; color: var(--nuit); }
    .rouge { color: #b42318; }
    .vert { color: #1c7c3c; }
    .orange { color: #9a5b00; }
    .gris { color: var(--gris); }
    .mono { font-family: Consolas, monospace; }
    .motif-col { white-space: nowrap; font-size: 12px; }
    .motif-col i { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 50%; }
    tr.cliquable { cursor: pointer; }
    tr.cliquable:hover td { background: #f4f6fa; }
    tr.choisie td { background: #e7f0fc !important; }
    .barre-cellule { display: inline-block; width: 44px; height: 6px; margin-right: 8px; vertical-align: middle; background: #eef1f7; border-radius: 3px; overflow: hidden; }
    .barre-cellule span { display: block; height: 100%; background: #1a5bb5; }
    .fiche-tete { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; }
    .fiche-tete p { margin: 4px 0 0; }
    .stats.petites strong { font-size: 20px; }
    .motif { display: grid; grid-template-columns: 170px 1fr 50px; align-items: center; gap: 12px; padding: 5px 2px; }
    .motif span { font-weight: 600; color: var(--nuit); }
    .motif b { text-align: right; font-size: 16px; }
    .barre-fond { height: 12px; background: #eef1f7; border-radius: 6px; overflow: hidden; }
    .barre-pleine { height: 100%; border-radius: 6px; }
    .outils { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
    .outils h3 { margin: 0; }
    .chercher { min-width: 260px; }
    .cas { display: inline-block; padding: 2px 9px; font-size: 12px; font-weight: 800; white-space: nowrap; border-radius: 999px; }
    .cas[data-cas='bon'] { color: #1c7c3c; background: #e3f4e8; }
    .cas[data-cas='quantite'] { color: #1a5bb5; background: #e7f0fc; }
    .cas[data-cas='doublon'] { color: #b42318; background: #fde8e7; }
    .cas[data-cas='reference'], .cas[data-cas='incomplet'] { color: #9a5b00; background: #fff1d6; }
    .cas[data-cas='sans_etiquette'], .cas[data-cas='illisible'] { color: #45506b; background: #eef1f7; }
    .plus { display: block; margin: 14px auto 0; }
  `,
})
export class JournalTickets {
  private http = inject(HttpClient);
  private toast = inject(ToastService);

  readonly journal = signal<Journal | null>(null);
  readonly chargement = signal(false);
  readonly telechargement = signal(false);
  readonly du = signal('');
  readonly au = signal('');
  readonly matricule = signal('');
  readonly recherche = signal('');
  readonly limite = signal(50);

  readonly personne = computed(() => {
    const j = this.journal();
    return j && this.matricule() ? j.personnes.find((p) => p.matricule === this.matricule()) ?? null : null;
  });
  readonly activiteFiltree = computed(() => {
    const q = this.recherche().trim().toUpperCase();
    const l = this.journal()?.activite ?? [];
    if (!q) return l;
    return l.filter((a) => [a.reference, a.reference_ancienne ?? '', String(a.numero_suivi ?? ''), a.lot, a.libelle, a.matricule].some((v) => v.toUpperCase().includes(q)));
  });
  readonly activiteAffichee = computed(() => this.activiteFiltree().slice(0, this.limite()));
  private readonly maxTotal = computed(() => Math.max(1, ...(this.journal()?.personnes.map((p) => p.total) ?? [1])));

  constructor() {
    this.charger();
  }

  private params(): Record<string, string> {
    const p: Record<string, string> = {};
    if (this.du()) p['du'] = this.du();
    if (this.au()) p['au'] = this.au();
    if (this.matricule()) p['matricule'] = this.matricule();
    return p;
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<Journal>('/api/correction-tickets/journal', { params: this.params() }).subscribe({
      next: (j) => {
        this.journal.set(j);
        this.chargement.set(false);
        this.limite.set(50);
      },
      error: (e: HttpErrorResponse) => {
        this.chargement.set(false);
        this.toast.afficher(e.status === 0 ? 'Serveur injoignable' : (e.error?.message ?? 'Journal impossible'), true);
      },
    });
  }

  choisir(m: string): void {
    this.matricule.set(m);
    this.recherche.set('');
    this.charger();
  }

  toutRemettre(): void {
    this.du.set('');
    this.au.set('');
    this.matricule.set('');
    this.recherche.set('');
    this.charger();
  }

  extraire(): void {
    this.telechargement.set(true);
    this.http.get('/api/correction-tickets/journal/excel', { params: this.params(), observe: 'response', responseType: 'blob' }).subscribe({
      next: (r: HttpResponse<Blob>) => {
        this.telechargement.set(false);
        enregistrerFichier(r, 'journal-correction-tickets.xlsx');
      },
      error: () => {
        this.telechargement.set(false);
        this.toast.afficher('Extraction impossible', true);
      },
    });
  }

  largeur(total: number): number {
    return (100 * total) / this.maxTotal();
  }

  maxMotif(p: Personne): number {
    return Math.max(1, ...Object.values(p.motifs));
  }

  court(libelle: string): string {
    return { 'Ticket en double': 'Doublon', 'Quantité fausse': 'Quantité', 'Référence fausse': 'Référence', 'Ticket incomplet': 'Incomplet', 'QR illisible': 'Illisible', 'Sans étiquette': 'Sans étiq.' }[libelle] ?? libelle;
  }

  n(v: number): string {
    return Number(v ?? 0).toLocaleString('fr-FR');
  }

  pct(p: number): string {
    return `${String(p).replace('.', ',')} %`;
  }

  virgule(v: number): string {
    return String(v).replace('.', ',');
  }

  duree(min: number): string {
    if (!min) return '—';
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
  }

  dateFr(iso: string): string {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
  }

  dateHeure(iso: string): string {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '';
  }
}

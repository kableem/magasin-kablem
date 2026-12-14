import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ToastService } from '../../services/toast';
import { enregistrerFichier } from '../../services/telechargement';

interface LigneInventaire {
  id: number;
  emplacement: string;
  nom_emplacement: string;
  qr: string;
  lisible: boolean;
  reference: string | null;
  confection: number | null;
  colis: number | null;
  lot: string | null;
  suffixe: string | null;
  lot_complet: string | null;
  date_scan: string;
  matricule: string | null;
  taille: 'petite' | 'moyenne' | 'grande' | null;
  au_catalogue: boolean;
  doublon: boolean;
  // ticket blanc du fournisseur (migration 055) : il fait foi
  reference_blanc: string | null;
  quantite_blanc: number | null;
  reference_finale: string | null;
  quantite_finale: number | null;
  ref_corrigee: boolean;
  qte_corrigee: boolean;
  nb_impressions: number;
  imprime_le: string | null;
}

interface GroupeReference {
  reference: string;
  taille: string | null;
  au_catalogue: boolean;
  bobines: number;
  quantite: number;
  lots: number;
  doublons: number;
  corriges: number;
  emplacements: { nom: string; bobines: number }[];
}

interface GroupeEmplacement {
  code: string;
  nom: string;
  bobines: number;
  references: { reference: string; bobines: number }[];
  dernier: string;
}

type Vue = 'reference' | 'emplacement' | 'lignes';
const NON_LU = '(QR non lu)';

// Inventaire des bobines (migration 054) : ce que les téléphones ont compté (emplacement, puis tickets verts, Terminer).
// Migration 055 : pour chaque bobine, le ticket blanc du fournisseur (référence et quantité) fait foi ; une bobine dont
// le ticket vert diffère est « à réimprimer » : bouton « Imprimer » (PDF 115 × 75 mm, nouveau ticket vert).
// Seulement noter : le stock de l'application ne change pas. Par référence (nombre de bobines), par emplacement,
// ou toutes les lignes ; recherche ; Excel. Rafraîchi toutes les 20 secondes.
@Component({
  selector: 'app-inventaire',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page-entete">
      <div>
        <h1>Inventaire</h1>
        <p>Bobines comptées sur le mobile (emplacement, ticket vert puis ticket blanc, « Terminer »). Le ticket blanc fait foi. Le stock de l'application ne change pas.</p>
      </div>
      <div class="actions-entete">
        <button type="button" class="btn btn-secondaire" (click)="charger()">Rafraîchir</button>
        <button type="button" class="btn btn-principal" [disabled]="telechargement()" (click)="excel()">{{ telechargement() ? 'Préparation…' : 'Excel' }}</button>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><span>Bobines comptées</span><strong>{{ filtrees().length }}</strong></div>
      <div class="stat stat-bleu"><span>Références</span><strong>{{ parReference().length }}</strong></div>
      <div class="stat stat-gris"><span>Emplacements</span><strong>{{ parEmplacement().length }}</strong></div>
      <div class="stat stat-rouge"><span>Doublons · QR non lus</span><strong>{{ nbDoublons() }} · {{ nbNonLus() }}</strong></div>
      <div class="stat stat-orange"><span>Tickets à réimprimer · imprimés</span><strong>{{ nbCorriges() }} · {{ nbCorrigesImprimes() }}</strong></div>
    </div>

    <div class="carte">
      <div class="outils">
        <div class="vues" role="tablist">
          <button type="button" role="tab" [class.actif]="vue() === 'reference'" (click)="vue.set('reference')">Par référence</button>
          <button type="button" role="tab" [class.actif]="vue() === 'emplacement'" (click)="vue.set('emplacement')">Par emplacement</button>
          <button type="button" role="tab" [class.actif]="vue() === 'lignes'" (click)="vue.set('lignes')">Toutes les lignes</button>
        </div>
        <input class="chercher" type="search" placeholder="Référence, lot, emplacement (0012), compteur…" [ngModel]="recherche()" (ngModelChange)="recherche.set($event)" />
        <label class="case-doublons"><input type="checkbox" [ngModel]="seulementDoublons()" (ngModelChange)="seulementDoublons.set($event)" /> Doublons seulement</label>
        <label class="case-doublons"><input type="checkbox" [ngModel]="seulementCorriges()" (ngModelChange)="seulementCorriges.set($event)" /> À réimprimer seulement</label>
      </div>

      @if (chargement() && !lignes().length) {
        <p class="vide">Chargement…</p>
      } @else if (!filtrees().length) {
        <p class="vide">{{ lignes().length ? 'Aucune bobine ne correspond à la recherche.' : 'Aucune bobine comptée pour le moment.' }}</p>
      } @else {
        @switch (vue()) {
          @case ('reference') {
            <div class="defile">
              <table>
                <thead><tr><th>Référence</th><th>Taille</th><th class="nb">Bobines</th><th class="nb">Quantité (ticket blanc)</th><th class="nb">Lots</th><th>Emplacements</th></tr></thead>
                <tbody>
                  @for (g of parReference(); track g.reference) {
                    <tr class="cliquable" (click)="ouvrir(g.reference)">
                      <td class="mono fort">
                        {{ g.reference }}
                        @if (!g.au_catalogue && g.reference !== nonLu) { <span class="pastille orange">hors catalogue</span> }
                        @if (g.doublons) { <span class="pastille rouge">{{ g.doublons }} doublon(s)</span> }
                        @if (g.corriges) { <span class="pastille orange">{{ g.corriges }} à réimprimer</span> }
                      </td>
                      <td>{{ g.taille ?? '—' }}</td>
                      <td class="nb"><b class="grand">{{ g.bobines }}</b></td>
                      <td class="nb">{{ g.quantite ? g.quantite.toLocaleString('fr-FR') : '—' }}</td>
                      <td class="nb">{{ g.lots }}</td>
                      <td class="emplacements">
                        @for (e of g.emplacements; track e.nom) {
                          <span class="etiquette">{{ e.nom }}<small>× {{ e.bobines }}</small></span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          @case ('emplacement') {
            <div class="defile">
              <table>
                <thead><tr><th>Emplacement</th><th class="nb">Bobines</th><th>Références</th><th>Dernier comptage</th></tr></thead>
                <tbody>
                  @for (e of parEmplacement(); track e.code) {
                    <tr>
                      <td><span class="etiquette">{{ e.nom }}</span> <small class="code">{{ e.code }}</small></td>
                      <td class="nb"><b class="grand">{{ e.bobines }}</b></td>
                      <td class="emplacements">
                        @for (r of e.references; track r.reference) {
                          <span class="ref mono">{{ r.reference }}<small>× {{ r.bobines }}</small></span>
                        }
                      </td>
                      <td>{{ dateFr(e.dernier) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          @case ('lignes') {
            <div class="defile">
              <table>
                <thead><tr><th>Date</th><th>Emplacement</th><th>Ticket vert</th><th>Ticket blanc</th><th>Lot</th><th class="nb">Colis</th><th class="nb">Qté vert</th><th class="nb">Qté blanc</th><th>Taille</th><th>Compteur</th><th>Nouveau ticket</th><th></th></tr></thead>
                <tbody>
                  @for (l of filtrees(); track l.id) {
                    <tr [class.signale]="l.doublon || !l.lisible || l.ref_corrigee || l.qte_corrigee">
                      <td>{{ dateFr(l.date_scan) }}</td>
                      <td><span class="etiquette">{{ l.nom_emplacement }}</span></td>
                      <td class="mono fort">
                        @if (l.lisible) { {{ l.reference }} } @else { <span class="pastille orange" [attr.title]="l.qr">QR non lu</span> }
                        @if (l.doublon) { <span class="pastille rouge">doublon</span> }
                      </td>
                      <td class="mono fort" [class.corrige]="l.ref_corrigee">{{ l.reference_blanc ?? '—' }}</td>
                      <td class="mono">{{ l.lot_complet ?? '—' }}</td>
                      <td class="nb">{{ l.colis ?? '—' }}</td>
                      <td class="nb">{{ l.confection?.toLocaleString('fr-FR') ?? '—' }}</td>
                      <td class="nb fort" [class.corrige]="l.qte_corrigee">{{ l.quantite_blanc?.toLocaleString('fr-FR') ?? '—' }}</td>
                      <td>{{ l.taille ?? '—' }}</td>
                      <td class="mono">{{ l.matricule ?? '—' }}</td>
                      <td class="imprimer">
                        @if (l.lisible && l.reference_blanc && l.quantite_blanc) {
                          <button type="button" class="btn" [class.btn-principal]="(l.ref_corrigee || l.qte_corrigee) && !l.nb_impressions" [class.btn-secondaire]="!(l.ref_corrigee || l.qte_corrigee) || l.nb_impressions"
                            [disabled]="impression() === l.id" (click)="imprimer(l)">{{ impression() === l.id ? '…' : 'Imprimer' }}</button>
                          @if (l.nb_impressions) { <small class="code" [attr.title]="'Dernière impression : ' + dateFr(l.imprime_le ?? '')">imprimé{{ l.nb_impressions > 1 ? ' × ' + l.nb_impressions : '' }}</small> }
                          @else if (l.ref_corrigee || l.qte_corrigee) { <span class="pastille orange">à réimprimer</span> }
                        } @else {
                          <small class="code">—</small>
                        }
                      </td>
                      <td class="actions">
                        <button type="button" class="icone-btn danger" title="Retirer cette ligne (comptée par erreur)" (click)="retirer(l)">
                          <svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" /></svg>
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        }
      }
    </div>
  `,
  styles: `
    .actions-entete { display: flex; gap: 10px; }
    .outils { flex-wrap: wrap; align-items: center; }
    .vues { display: flex; gap: 4px; padding: 4px; background: #eef1f7; border-radius: 12px; }
    .vues button { padding: 8px 14px; font: inherit; font-weight: 700; color: var(--gris); background: none; border: 0; border-radius: 9px; cursor: pointer; }
    .vues button.actif { color: var(--nuit); background: #fff; box-shadow: 0 2px 8px -4px rgba(6, 22, 58, 0.3); }
    .chercher { flex: 1; min-width: 220px; }
    .case-doublons { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--gris); white-space: nowrap; }
    .defile { overflow-x: auto; }
    .nb { text-align: right; }
    .grand { font-size: 18px; color: var(--nuit); }
    .fort { font-weight: 700; color: var(--nuit); }
    .mono { font-family: Consolas, monospace; }
    .code { color: var(--gris); font-family: Consolas, monospace; }
    .cliquable { cursor: pointer; }
    .emplacements { white-space: normal; }
    .etiquette, .ref { display: inline-flex; align-items: baseline; gap: 4px; margin: 2px 4px 2px 0; padding: 2px 8px; font-weight: 700; color: var(--nuit); background: #eef1f7; border-radius: 7px; }
    .etiquette small, .ref small { font-weight: 600; color: var(--gris); }
    .pastille { margin-left: 6px; padding: 2px 8px; font-family: inherit; font-size: 11.5px; font-weight: 700; border-radius: 999px; }
    .pastille.orange { color: #9a5b00; background: #fff1d6; }
    .pastille.rouge { color: #b42318; background: #fde8e7; }
    tr.signale td { background: #fffaf0; }
    .corrige { color: #b42318 !important; text-decoration: underline wavy #f0a3a0; }
    .imprimer { white-space: nowrap; }
    .imprimer .btn { padding: 5px 12px; font-size: 13px; }
    .imprimer small, .imprimer .pastille { margin-left: 6px; }
    .stat-orange strong { color: #9a5b00; }
  `,
})
export class Inventaire {
  private http = inject(HttpClient);
  private toast = inject(ToastService);

  readonly nonLu = NON_LU;
  readonly lignes = signal<LigneInventaire[]>([]);
  readonly chargement = signal(false);
  readonly telechargement = signal(false);
  readonly vue = signal<Vue>('reference');
  readonly recherche = signal('');
  readonly seulementDoublons = signal(false);
  readonly seulementCorriges = signal(false);
  readonly impression = signal<number | null>(null);

  readonly filtrees = computed(() => {
    const q = this.recherche().trim().toUpperCase();
    return this.lignes().filter((l) => {
      if (this.seulementDoublons() && !l.doublon) return false;
      if (this.seulementCorriges() && !l.ref_corrigee && !l.qte_corrigee) return false;
      if (!q) return true;
      return [l.reference ?? NON_LU, l.reference_blanc ?? '', l.lot_complet ?? '', l.nom_emplacement, l.emplacement, l.matricule ?? '', l.qr].some((v) => v.toUpperCase().includes(q));
    });
  });

  readonly parReference = computed<GroupeReference[]>(() => {
    const groupes = new Map<string, GroupeReference & { lotsSet: Set<string>; places: Map<string, number> }>();
    for (const l of this.filtrees()) {
      const cle = l.reference_finale ?? NON_LU;
      const g = groupes.get(cle) ?? { reference: cle, taille: l.taille, au_catalogue: l.au_catalogue, bobines: 0, quantite: 0, lots: 0, doublons: 0, corriges: 0, emplacements: [], lotsSet: new Set<string>(), places: new Map<string, number>() };
      g.bobines++;
      g.quantite += l.quantite_finale ?? 0;
      if (l.ref_corrigee || l.qte_corrigee) g.corriges++;
      if (l.lot_complet) g.lotsSet.add(l.lot_complet);
      if (l.doublon) g.doublons++;
      g.places.set(l.nom_emplacement, (g.places.get(l.nom_emplacement) ?? 0) + 1);
      groupes.set(cle, g);
    }
    return [...groupes.values()]
      .map(({ lotsSet, places, ...g }) => ({ ...g, lots: lotsSet.size, emplacements: [...places].map(([nom, bobines]) => ({ nom, bobines })).sort((a, b) => a.nom.localeCompare(b.nom)) }))
      .sort((a, b) => b.bobines - a.bobines || a.reference.localeCompare(b.reference));
  });

  readonly parEmplacement = computed<GroupeEmplacement[]>(() => {
    const groupes = new Map<string, { code: string; nom: string; bobines: number; refs: Map<string, number>; dernier: string }>();
    for (const l of this.filtrees()) {
      const g = groupes.get(l.emplacement) ?? { code: l.emplacement, nom: l.nom_emplacement, bobines: 0, refs: new Map<string, number>(), dernier: '' };
      g.bobines++;
      const r = l.reference_finale ?? NON_LU;
      g.refs.set(r, (g.refs.get(r) ?? 0) + 1);
      if (l.date_scan > g.dernier) g.dernier = l.date_scan;
      groupes.set(l.emplacement, g);
    }
    return [...groupes.values()]
      .map(({ refs, ...g }) => ({ ...g, references: [...refs].map(([reference, bobines]) => ({ reference, bobines })).sort((a, b) => b.bobines - a.bobines) }))
      .sort((a, b) => a.nom.localeCompare(b.nom));
  });

  readonly nbDoublons = computed(() => this.lignes().filter((l) => l.doublon).length);
  readonly nbNonLus = computed(() => this.lignes().filter((l) => !l.lisible).length);
  readonly nbCorriges = computed(() => this.lignes().filter((l) => l.ref_corrigee || l.qte_corrigee).length);
  readonly nbCorrigesImprimes = computed(() => this.lignes().filter((l) => (l.ref_corrigee || l.qte_corrigee) && l.nb_impressions > 0).length);

  constructor() {
    this.charger();
    const minuterie = setInterval(() => this.charger(), 20000);
    inject(DestroyRef).onDestroy(() => clearInterval(minuterie));
  }

  charger(): void {
    this.chargement.set(true);
    this.http.get<LigneInventaire[]>('/api/inventaire-bobines').subscribe({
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

  // Par référence : un clic montre ses lignes
  ouvrir(reference: string): void {
    this.recherche.set(reference === NON_LU ? '' : reference);
    this.vue.set('lignes');
  }

  retirer(l: LigneInventaire): void {
    if (!confirm(`Retirer cette bobine de l'inventaire (${l.reference ?? 'QR non lu'} en ${l.nom_emplacement}) ?`)) return;
    this.http.delete<{ message: string }>(`/api/inventaire-bobines/${l.id}`).subscribe({
      next: (r) => {
        this.toast.afficher(r.message);
        this.lignes.update((liste) => liste.filter((x) => x.id !== l.id));
      },
      error: (e: HttpErrorResponse) => this.toast.afficher(e.error?.message ?? 'Suppression impossible', true),
    });
  }

  // Nouveau ticket vert (référence et quantité du ticket blanc) : PDF 115 × 75 mm dans un nouvel onglet
  imprimer(l: LigneInventaire): void {
    const onglet = window.open('', '_blank'); // ouvert tout de suite : le navigateur ne le bloque pas
    this.impression.set(l.id);
    this.http.get(`/api/inventaire-bobines/${l.id}/ticket`, { responseType: 'blob' }).subscribe({
      next: (pdf) => {
        this.impression.set(null);
        const url = URL.createObjectURL(pdf);
        if (onglet) onglet.location.href = url;
        else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        this.lignes.update((liste) => liste.map((x) => (x.id === l.id ? { ...x, nb_impressions: x.nb_impressions + 1, imprime_le: new Date().toISOString() } : x)));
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

  excel(): void {
    this.telechargement.set(true);
    this.http.get('/api/inventaire-bobines/excel', { observe: 'response', responseType: 'blob' }).subscribe({
      next: (r) => {
        this.telechargement.set(false);
        enregistrerFichier(r, 'inventaire-bobines.xlsx');
      },
      error: () => {
        this.telechargement.set(false);
        this.toast.afficher('Téléchargement impossible', true);
      },
    });
  }

  dateFr(iso: string): string {
    if (iso?.endsWith('Z')) iso = new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString();
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '';
  }
}

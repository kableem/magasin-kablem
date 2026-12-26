import { Component, OnDestroy, OnInit, computed, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { formatNombre } from '../../services/reception';
import { Pagination } from '../pagination/pagination';
import { AuthService } from '../../services/auth';
import { ToastService } from '../../services/toast';

type StatutDemande = 'en_attente' | 'en_preparation' | 'servie' | 'refusee' | 'annulee';
interface DemandeMateriel {
  id: number;
  reference: string;
  quantite: number | null; // quantité demandée (comme une sortie)
  destination: string;
  urgente?: boolean | number; // en premier (migration 050)
  groupe: string; // les articles d'une même demande (migration 051)
  statut: StatutDemande;
  motif_refus: string | null;
  colis: number | null;
  date_demande: string;
  date_fin: string | null;
  date_prise?: string | null;
  demandeur_matricule: string | null;
  magasinier_matricule: string | null; // qui prépare, a sorti ou a refusé cet article (gestion par article, 2026-12-21)
  magasinier_nom?: string | null;
}

const LIBELLES: Record<StatutDemande, string> = {
  en_attente: 'En attente', en_preparation: 'En préparation', servie: 'Servie', refusee: 'Refusée', annulee: 'Annulée',
};

// Demandes de matériel des filistes (migration 048), page Export du web : à servir (préparées sur le mobile, Export)
// et traitées (7 derniers jours, ou la période choisie : tout l'historique, page par page). Date, heure et matricule
// du filiste. Mise à jour toutes les 30 secondes.
@Component({
  selector: 'app-demandes-production',
  standalone: true,
  imports: [DatePipe, Pagination],
  template: `
    <section class="carte demandes">
      <header>
        <div>
          <h2>Demandes de la production</h2>
        </div>
        <div class="onglets" role="tablist">
          <button type="button" role="tab" [class.actif]="onglet() === 'a_servir'" [attr.aria-selected]="onglet() === 'a_servir'" (click)="onglet.set('a_servir')">
            À servir <span class="nb" [class.alerte]="nbAServir() > 0">{{ nbAServir() }}</span>
          </button>
          <button type="button" role="tab" [class.actif]="onglet() === 'traitees'" [attr.aria-selected]="onglet() === 'traitees'" (click)="onglet.set('traitees')">
            Traitées{{ du() || au() ? '' : ' (7 jours)' }} <span class="nb">{{ totalTraitees() }}</span>
          </button>
        </div>
      </header>

      @if (erreur()) {
        <p class="erreur">{{ erreur() }}</p>
      }

      <!-- Traitées : les 7 derniers jours, ou une autre période (tout l'historique reste consultable) -->
      @if (onglet() === 'traitees') {
        <div class="periode">
          <label>Du <input type="date" [max]="au() || null" [value]="du()" (change)="choisirPeriode('du', $any($event.target).value)" /></label>
          <label>au <input type="date" [min]="du() || null" [value]="au()" (change)="choisirPeriode('au', $any($event.target).value)" /></label>
          @if (du() || au()) {
            <button type="button" class="effacer" (click)="effacerPeriode()">7 derniers jours</button>
          }
        </div>
        <app-pagination [page]="pageTraitees()" [taille]="tailleTraitees" [total]="totalTraitees()" (aller)="allerPage($event)" />
      }

      <div class="defilante">
        <table>
          <thead>
            <tr>
              <th>Date</th><th>Heure</th><th>Matricule</th><th>Référence</th><th class="droite">Quantité</th>
              <th>Destination</th><th>Magasinier</th><th>État</th>
              @if (estAdministrateur()) {
                <th></th>
              }
            </tr>
          </thead>
          <tbody>
            <!-- une demande = ses articles : date, heure, matricule et destination une seule fois pour la demande -->
            @for (g of groupes(); track g.groupe) {
            @for (d of g.lignes; track d.id; let premier = $first) {
              <tr [attr.data-statut]="d.statut" [class.urgente]="g.urgente" [class.debut-demande]="premier">
                @if (premier) {
                  <td [attr.rowspan]="g.lignes.length"><span class="case">{{ d.date_demande | date: 'dd/MM/yyyy' }}</span></td>
                  <td [attr.rowspan]="g.lignes.length"><span class="case heure">{{ d.date_demande | date: 'HH:mm' }}</span></td>
                  <td [attr.rowspan]="g.lignes.length">
                    <span class="case mono">{{ d.demandeur_matricule ?? '—' }}</span>
                    @if (g.urgente) { <span class="badge-urgent">URGENT</span> }
                    @if (g.lignes.length > 1) { <small class="nb-articles">{{ g.lignes.length }} articles · {{ faits(g.lignes) }} faits</small> }
                  </td>
                }
                <td class="mono ref">{{ d.reference }}</td>
                <td class="droite"><strong>{{ d.quantite ?? '—' }}</strong></td>
                @if (premier) {
                  <td [attr.rowspan]="g.lignes.length"><span class="dest">{{ d.destination }}</span></td>
                }
                <!-- gestion par article (2026-12-21) : le matricule de qui prépare, a sorti ou a refusé cet article -->
                <td class="resultat">
                  @if (d.magasinier_matricule && d.statut !== 'en_attente' && d.statut !== 'annulee') {
                    <span class="case mono">{{ d.magasinier_matricule }}</span>
                    @if (d.magasinier_nom) { <small class="nom">{{ d.magasinier_nom }}</small> }
                  }
                  @if (d.statut === 'servie' && d.date_fin) {
                    <small class="quand">{{ d.date_fin | date: 'dd/MM/yyyy HH:mm' }}</small>
                  } @else if (d.statut === 'en_preparation' && d.date_prise) {
                    <small class="quand">depuis {{ d.date_prise | date: 'HH:mm' }}</small>
                  } @else if (d.statut === 'refusee') {
                    <span class="manque">Refusée : {{ d.motif_refus }}</span>
                  }
                </td>
                <td><span class="statut" [attr.data-statut]="d.statut">{{ libelles[d.statut] }}</span></td>
                @if (estAdministrateur()) {
                  <!-- administrateur : supprimer cet article de la demande, directement -->
                  <td class="col-supprimer">
                    <button type="button" class="btn-supprimer" [disabled]="suppression() === d.id" (click)="supprimer(d)" title="Supprimer cette demande"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" /></svg></button>
                  </td>
                }
              </tr>
            }
            } @empty {
              <tr><td [attr.colspan]="estAdministrateur() ? 9 : 8" class="vide">{{ onglet() === 'a_servir' ? 'Aucune demande à servir.' : du() || au() ? 'Aucune demande traitée sur cette période.' : 'Aucune demande traitée ces 7 derniers jours.' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
      @if (onglet() === 'traitees') {
        <app-pagination [page]="pageTraitees()" [taille]="tailleTraitees" [total]="totalTraitees()" (aller)="allerPage($event)" />
      }
    </section>
  `,
  styles: `
    .demandes { margin-bottom: 18px; padding: 16px 18px; }
    header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
    h2 { margin: 0; font-size: 18px; color: var(--nuit); }
    header p { margin: 4px 0 0; font-size: 13px; color: var(--gris); }
    .onglets { display: inline-flex; padding: 3px; background: #eef1f6; border-radius: 10px; }
    .onglets button { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; font: inherit; font-size: 13.5px; font-weight: 700; color: var(--gris); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .onglets button.actif { color: #fff; background: var(--nuit); }
    .nb { padding: 0 8px; font-size: 12px; color: var(--nuit); background: #fff; border-radius: 99px; }
    .nb.alerte { color: #fff; background: var(--rouge); }
    .erreur { margin: 0 0 10px; padding: 8px 12px; color: #b81818; background: #fde8e8; border-radius: 8px; }
    .defilante { overflow-x: auto; border: 1px solid var(--bord); border-radius: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th { padding: 9px 10px; text-align: left; font-size: 11.5px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--gris); background: #f4f6fb; white-space: nowrap; }
    td { padding: 8px 10px; border-top: 1px solid var(--bord); vertical-align: middle; }
    tr[data-statut='en_attente'] td:first-child { box-shadow: inset 4px 0 0 var(--rouge); }
    tr[data-statut='en_preparation'] td:first-child { box-shadow: inset 4px 0 0 #1a5bb5; }
    tr.urgente td { background: #fff4f4; }
    tr.debut-demande td { border-top: 2px solid #d5dbe8; }
    td[rowspan] { vertical-align: top; }
    .nb-articles { display: block; margin-top: 4px; font-size: 12px; font-weight: 700; color: var(--gris); }
    tr.urgente td:first-child { box-shadow: inset 5px 0 0 #e02222 !important; }
    .badge-urgent { display: inline-block; margin-left: 8px; padding: 2px 8px; font-family: inherit; font-size: 11px; font-weight: 900; letter-spacing: 0.04em; color: #fff; background: #e02222; border-radius: 99px; }
    .case { display: inline-block; padding: 3px 9px; font-weight: 700; color: var(--nuit); background: #f1f4fa; border: 1px solid var(--bord); border-radius: 7px; white-space: nowrap; }
    .case.heure { color: #fff; background: var(--nuit); border-color: var(--nuit); }
    .mono { font-family: Consolas, monospace; }
    .ref { font-weight: 800; color: var(--nuit); }
    .droite { text-align: right; }
    .dest { display: inline-block; padding: 3px 10px; font-size: 12px; font-weight: 800; color: #fff; background: #1a3b8c; border-radius: 99px; }
    .quand { margin-left: 8px; color: var(--gris); }
    .nom { margin-left: 6px; font-weight: 700; color: var(--nuit); }
    .resultat .manque { margin-left: 8px; }
    .resultat { color: var(--nuit); white-space: nowrap; }
    .manque { color: #a34b00; font-weight: 700; }
    .statut { display: inline-block; padding: 3px 10px; font-size: 12px; font-weight: 800; border-radius: 99px; white-space: nowrap; }
    .statut[data-statut='en_attente'] { color: #a34b00; background: #fff1e0; }
    .statut[data-statut='en_preparation'] { color: #1a5bb5; background: #e7f0fc; }
    .statut[data-statut='servie'] { color: #0f6a3a; background: #e3f5ec; }
    .statut[data-statut='refusee'] { color: #b81818; background: #fde8e8; }
    .statut[data-statut='annulee'] { color: #6b7385; background: #eef1f6; }
    .vide { padding: 18px; text-align: center; color: var(--gris); }
    .periode { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 10px; font-size: 13.5px; font-weight: 700; color: var(--gris); }
    .periode input { margin-left: 6px; padding: 6px 8px; font: inherit; font-weight: 600; color: var(--nuit); border: 1px solid var(--bord); border-radius: 8px; }
    .periode .effacer { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 700; color: var(--nuit); background: #eef1f6; border: 0; border-radius: 99px; cursor: pointer; }
  `,
})
export class DemandesProduction implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  readonly estAdministrateur = computed(() => this.auth.utilisateur()?.role === 'admin');
  readonly suppression = signal<number | null>(null);
  readonly nombre = formatNombre;
  readonly libelles = LIBELLES;
  readonly onglet = signal<'a_servir' | 'traitees'>('a_servir');
  readonly aServir = signal<DemandeMateriel[]>([]);
  readonly traitees = signal<DemandeMateriel[]>([]);
  // Traitées : une page de demandes (jamais coupées), sur la période choisie (vide : les 7 derniers jours)
  readonly tailleTraitees = 50;
  readonly pageTraitees = signal(1);
  readonly totalTraitees = signal(0); // demandes traitées de la période
  readonly du = signal('');
  readonly au = signal('');
  private derniereRequete = 0; // une réponse plus ancienne que la dernière demande est ignorée
  readonly erreur = signal('');
  readonly aServirNombre = output<number>({ alias: 'aServir' }); // nombre de demandes à servir (badge de la page)
  // une demande = ses articles (même groupe), dans l'ordre du serveur
  grouper(lignes: DemandeMateriel[]): { groupe: string; urgente: boolean; lignes: DemandeMateriel[] }[] {
    const map = new Map<string, DemandeMateriel[]>();
    for (const d of lignes) map.set(d.groupe, [...(map.get(d.groupe) ?? []), d]);
    return [...map.entries()].map(([groupe, l]) => ({ groupe, urgente: l.some((x) => !!x.urgente), lignes: l }));
  }
  readonly groupes = computed(() => this.grouper(this.lignes()));
  // articles déjà sortis ou refusés d'une demande (plusieurs magasiniers se la partagent)
  faits(lignes: DemandeMateriel[]): number {
    return lignes.filter((l) => l.statut === 'servie' || l.statut === 'refusee').length;
  }
  readonly nbAServir = computed(() => this.grouper(this.aServir()).length);
  readonly lignes = computed(() => (this.onglet() === 'a_servir' ? this.aServir() : this.traitees()));
  private minuterie: ReturnType<typeof setInterval> | undefined;

  ngOnInit(): void {
    void this.charger();
    this.minuterie = setInterval(() => void this.charger(), 30000);
  }

  ngOnDestroy(): void {
    clearInterval(this.minuterie);
  }

  // Administrateur : la demande (cet article) est effacée tout de suite
  async supprimer(d: DemandeMateriel): Promise<void> {
    this.suppression.set(d.id);
    try {
      await firstValueFrom(this.http.delete(`/api/admin/demandes/${d.id}`));
      this.toast.afficher(`Demande supprimée : ${d.reference}`);
    } catch (err) {
      this.toast.afficher((err as { error?: { message?: string } }).error?.message ?? 'Suppression impossible', true);
    } finally {
      this.suppression.set(null);
      await this.charger();
    }
  }

  choisirPeriode(borne: 'du' | 'au', valeur: string): void {
    (borne === 'du' ? this.du : this.au).set(valeur ?? '');
    this.pageTraitees.set(1);
    void this.charger();
  }

  effacerPeriode(): void {
    this.du.set('');
    this.au.set('');
    this.pageTraitees.set(1);
    void this.charger();
  }

  allerPage(page: number): void {
    this.pageTraitees.set(page);
    void this.charger();
  }

  async charger(): Promise<void> {
    const requete = ++this.derniereRequete;
    const params: Record<string, string | number> = { page: this.pageTraitees(), taille: this.tailleTraitees };
    if (this.du()) params['du'] = this.du();
    if (this.au()) params['au'] = this.au();
    try {
      const [a, t] = await Promise.all([
        firstValueFrom(this.http.get<DemandeMateriel[]>('/api/mobile/demandes')),
        firstValueFrom(this.http.get<{ lignes: DemandeMateriel[]; total: number; page: number; taille: number }>('/api/mobile/demandes/historique', { params })),
      ]);
      if (requete !== this.derniereRequete) return;
      // la page n'existe plus (moins de demandes qu'avant) : la dernière page
      if (!t.lignes.length && t.page > 1 && t.total > 0) {
        this.pageTraitees.set(Math.ceil(t.total / t.taille));
        return this.charger();
      }
      this.aServir.set(a);
      this.aServirNombre.emit(this.grouper(a).length);
      this.traitees.set(t.lignes);
      this.totalTraitees.set(t.total);
      this.pageTraitees.set(t.page);
      this.erreur.set('');
    } catch {
      if (requete !== this.derniereRequete) return;
      this.erreur.set('Demandes de la production : chargement impossible (serveur injoignable).');
    }
  }
}

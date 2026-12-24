import { Component, OnInit, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ToastService } from '../../services/toast';
import { nomEmplacement } from '../emplacements/plan-magasin';

// Fichier Oracle du WIP P1 sur le serveur et sa dernière actualisation (« Actualiser depuis Oracle »)
interface EtatOracle {
  disponible: boolean;
  fichier?: string;
  modifie_le?: string;
  references?: number;
  message?: string;
  en_cours: boolean;
  partage?: boolean; // fichier sur un partage réseau tenu à jour par l'informatique : le bouton le relit seulement
  actualisation: { le: string; ok: boolean; mode?: string; par?: string; message: string } | null;
}

interface Cumul {
  produits: number;
  pieces: number | null;
  approx: boolean;
  sans_pieces: number;
  emplacements: number;
}
// une bobine sur une place WIP P1 du magasin
interface LigneWip {
  reference: string;
  emplacement: string;
  lot: string;
  niveau: number | null;
}
interface Situation {
  reference: string;
  famille: string | null;
  mp: Cumul;
  wip_application: Cumul;
  wip_detail?: LigneWip[];
  // produits non conformes (migration 061) : pas comptés dans 02_MP, une ligne par zone
  non_conformes?: (Cumul & { code: string; nom: string })[];
  wip_p1: { quantite: number | null; disponible: boolean; fichier: string | null; modifie_le: string | null; message: string | null };
}

const PRODUITS: Record<string, [string, string]> = { bobine: ['bobine', 'bobines'], cosse: ['colis', 'colis'], connecteur: ['carton', 'cartons'] };

// Situation d'une référence (2026-12-22), comme la « Situazione contabile ORACLE » de l'ancien logiciel du magasin :
// 02_MP = le magasin d'après l'application ; 02_WIP_P1 = le fichier Excel Oracle posé sur le serveur (relu dès qu'il
// change), avec sa date. Pas de 02_scarto.
@Component({
  selector: 'app-situation-reference',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <section class="carte situation">
      <div class="tete">
        <h2>Situation d'une référence</h2>
        <form class="cherche" (ngSubmit)="chercher(texte)">
          <svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" /></svg>
          <input name="ref" class="mono" autocomplete="off" spellcheck="false" placeholder="Référence (ex. CFLR9YAT30035800002T)"
            [(ngModel)]="texte" (ngModelChange)="taper($event)" />
          <button type="submit" class="btn btn-principal" [disabled]="!texte.trim() || chargement()">{{ chargement() ? '…' : 'Chercher' }}</button>
          @if (suggestions().length) {
            <div class="suggestions" role="listbox">
              @for (s of suggestions(); track s) {
                <button type="button" role="option" class="mono" (click)="chercher(s)">{{ s }}</button>
              }
            </div>
          }
        </form>
      </div>

      <!-- fichier Oracle du WIP P1 : sa date, la dernière actualisation, et les boutons pour l'actualiser -->
      <div class="oracle">
        <div class="etat">
          @if (etat(); as e) {
            @if (e.disponible) {
              <span>Oracle 02_WIP_P1 : fichier du <b [class.ancien]="ancien(e.modifie_le)">{{ e.modifie_le | date: 'dd/MM/yyyy à HH:mm' }}</b> · {{ e.references }} références</span>
            } @else {
              <span class="alerte">{{ e.message }}</span>
            }
            @if (e.actualisation; as a) {
              <small [class.ko]="!a.ok">
                @if (a.mode === 'relire') {
                  Fichier relu le {{ a.le | date: 'dd/MM à HH:mm' }}{{ a.par ? ' par ' + a.par : '' }}{{ a.ok ? '' : ' : ' + a.message }}
                } @else {
                  Dernière actualisation depuis Oracle le {{ a.le | date: 'dd/MM à HH:mm' }}{{ a.par ? ' par ' + a.par : '' }} :
                  {{ a.ok ? 'réussie' : a.message }}
                }
              </small>
            }
          }
        </div>
        <div class="boutons">
          <button type="button" class="btn btn-secondaire" [disabled]="actualisation()" (click)="actualiser()" [title]="etat()?.partage ? AIDE_RELIRE : AIDE_ORACLE">
            <svg viewBox="0 0 24 24" [class.tourne]="actualisation()"><path d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" /></svg>
            {{ actualisation() ? (etat()?.partage ? 'Lecture…' : 'Actualisation… (environ 30 s)') : 'Actualiser' }}
          </button>
        </div>
      </div>

      @if (erreur()) {
        <p class="erreur">{{ erreur() }}</p>
      }
      @if (situation(); as s) {
        <table>
          <thead><tr><th>Sous-inventaire</th><th class="droite">Quantité totale</th><th>Détail</th></tr></thead>
          <tbody>
            <tr>
              <td><span class="si mp">02_MP</span></td>
              <td class="droite qte">{{ s.mp.pieces === null ? '—' : (s.mp.approx ? '≈ ' : '') + nombre(s.mp.pieces) }}</td>
              <td class="detail">
                @if (s.mp.produits) {
                  {{ s.mp.produits }} {{ libelle(s, s.mp.produits) }} · {{ s.mp.emplacements }} emplacement{{ s.mp.emplacements > 1 ? 's' : '' }}
                  @if (s.mp.sans_pieces) { <span class="alerte">· {{ s.mp.sans_pieces }} sans quantité lue (pas comptés)</span> }
                } @else {
                  Rien en stock au magasin
                }
              </td>
            </tr>
            <tr>
              <td><span class="si wip">02_WIP_P1</span></td>
              <td class="droite qte" [class.negatif]="(s.wip_p1.quantite ?? 0) < 0">{{ s.wip_p1.quantite === null ? '—' : nombre(s.wip_p1.quantite) }}</td>
              <td class="detail">
                @if (!s.wip_p1.disponible) {
                  <span class="alerte">{{ s.wip_p1.message }}</span>
                } @else {
                  @if (s.wip_p1.quantite === null) { Référence absente du fichier Oracle · }
                  <span [class.ancien]="ancien(s.wip_p1.modifie_le)" [title]="s.wip_p1.fichier ?? ''">
                    fichier du {{ s.wip_p1.modifie_le | date: 'dd/MM/yyyy à HH:mm' }}{{ ancien(s.wip_p1.modifie_le) ? ' : à actualiser' : '' }}
                  </span>
                  @if (s.wip_p1.message) { <span class="alerte"> · dernière lecture impossible ({{ s.wip_p1.message }})</span> }
                }
              </td>
            </tr>
            <!-- produits non conformes : pas dans 02_MP, bloqués pour les sorties -->
            @for (z of s.non_conformes ?? []; track z.code) {
              <tr class="nc">
                <td><span class="si nc" [attr.data-zone]="z.code">{{ z.nom }}</span></td>
                <td class="droite qte">{{ z.pieces === null ? '—' : (z.approx ? '≈ ' : '') + nombre(z.pieces) }}</td>
                <td class="detail">
                  {{ z.produits }} {{ libelle(s, z.produits) }} non conforme{{ z.produits > 1 ? 's' : '' }} · pas dans 02_MP, bloqué{{ z.produits > 1 ? 's' : '' }} pour les sorties
                  @if (z.sans_pieces) { <span class="alerte">· {{ z.sans_pieces }} sans quantité lue (pas comptés)</span> }
                </td>
              </tr>
            }
          </tbody>
        </table>
        <!-- WIP du magasin (2026-12-23) : les bobines de la référence posées sur les places WIP P1, une ligne chacune -->
        @if (s.famille === 'bobine' || s.wip_detail?.length) {
          <h3>WIP du magasin</h3>
          @if (s.wip_detail?.length) {
            <table class="wip">
              <thead><tr><th>Référence</th><th>Emplacement</th><th>Lot</th><th>Niveau</th></tr></thead>
              <tbody>
                @for (l of s.wip_detail; track $index) {
                  <tr>
                    <td class="mono">{{ l.reference }}</td>
                    <td><span class="empl" [title]="'Code application : ' + l.emplacement">{{ nom(l.emplacement) }}</span></td>
                    <td class="mono">{{ l.lot }}</td>
                    <td>
                      @if (l.niveau !== null) { <span class="niv" [class]="'niv n' + l.niveau">{{ l.niveau }}</span> }
                      @else { <span class="detail">non noté</span> }
                    </td>
                  </tr>
                }
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="4">Total WIP du magasin : {{ s.wip_detail!.length }} bobine{{ s.wip_detail!.length > 1 ? 's' : '' }} · {{ s.wip_application.emplacements }} emplacement{{ s.wip_application.emplacements > 1 ? 's' : '' }}</td>
                </tr>
              </tfoot>
            </table>
          } @else {
            <p class="note">Aucune bobine de cette référence sur les places WIP du magasin.</p>
          }
        }
      }
    </section>
  `,
  styles: `
    .situation { position: relative; z-index: 3; margin-bottom: 18px; padding: 16px 18px; overflow: visible; }
    .tete { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    h2 { margin: 0; font-size: 18px; color: var(--nuit); }
    .cherche { position: relative; display: flex; align-items: center; gap: 8px; flex: 1; max-width: 560px; min-width: 260px; }
    .cherche svg { position: absolute; left: 11px; width: 18px; fill: var(--gris); pointer-events: none; }
    .cherche input { flex: 1; padding: 9px 12px 9px 36px; font-size: 14px; border: 1px solid var(--bord); border-radius: 10px; }
    .suggestions { position: absolute; top: 100%; left: 0; right: 90px; z-index: 5; margin-top: 4px; background: #fff; border: 1px solid var(--bord); border-radius: 10px; box-shadow: 0 12px 28px -14px rgba(6, 22, 58, 0.35); overflow: hidden; }
    .suggestions button { display: block; width: 100%; padding: 8px 12px; text-align: left; font-size: 13.5px; background: none; border: 0; cursor: pointer; }
    .suggestions button:hover { background: #f1f4fa; }
    .mono { font-family: Consolas, monospace; }
    .erreur { margin: 12px 0 0; padding: 8px 12px; color: #b81818; background: #fde8e8; border-radius: 8px; }
    table { width: 100%; margin-top: 14px; border-collapse: collapse; font-size: 14px; }
    th { padding: 8px 10px; text-align: left; font-size: 11.5px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--gris); background: #f4f6fb; }
    td { padding: 10px; border-top: 1px solid var(--bord); vertical-align: middle; }
    td small { display: block; margin-top: 3px; font-size: 12px; color: var(--gris); }
    .si { display: inline-block; padding: 3px 10px; font-family: Consolas, monospace; font-weight: 800; border-radius: 7px; }
    .si.mp { color: #fff; background: var(--nuit); }
    .si.wip { color: #1a3b8c; background: #e7f0fc; }
    .si.nc { font-family: inherit; color: #fff; background: #d6312b; }
    .si.nc[data-zone='NC-CQ'] { background: #c77a12; }
    .si.nc[data-zone='NC-EXPORT'] { background: #1f3f7a; }
    .droite { text-align: right; }
    .qte { font-size: 20px; font-weight: 900; color: var(--nuit); white-space: nowrap; }
    .qte.negatif { color: #b81818; }
    .detail { color: var(--gris); }
    .alerte { color: #a34b00; font-weight: 700; }
    .ancien { color: #a34b00; font-weight: 700; }
    .note { margin: 10px 0 0; font-size: 13px; color: var(--gris); }
    h3 { margin: 22px 0 0; font-size: 15px; color: var(--nuit); }
    h3 small { margin-left: 6px; font-size: 12.5px; font-weight: 500; color: var(--gris); }
    table.wip { margin-top: 8px; }
    table.wip td { padding: 8px 10px; }
    table.wip tfoot td { font-weight: 900; color: var(--nuit); background: #f4f6fb; border-top: 2px solid var(--bord); }
    table.wip tfoot small { display: block; font-weight: 600; color: var(--gris); }
    .empl { display: inline-block; padding: 2px 9px; font-family: Consolas, monospace; font-weight: 800; color: #1a3b8c; background: #e7f0fc; border-radius: 7px; }
    .niv { display: inline-grid; place-items: center; width: 22px; height: 22px; margin-right: 3px; font-size: 12px; font-weight: 900; border-radius: 50%; color: #fff; }
    .niv.n1 { background: #c0392b; }
    .niv.n2 { background: #d68910; }
    .niv.n3 { background: #1e8449; }
    .oracle { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-top: 12px; padding: 10px 12px; background: #f6f8fc; border: 1px solid var(--bord); border-radius: 12px; }
    .etat { display: flex; flex-direction: column; gap: 3px; font-size: 13.5px; color: var(--nuit); }
    .etat small { font-size: 12.5px; color: #0f6a3a; }
    .etat small.ko { color: #b81818; font-weight: 700; }
    .boutons { display: flex; flex-wrap: wrap; gap: 8px; }
    .boutons .btn { display: inline-flex; align-items: center; gap: 6px; }
    .boutons svg { width: 17px; fill: currentColor; }
    .tourne { animation: tourne 1s linear infinite; }
    @keyframes tourne { to { transform: rotate(360deg); } }
  `,
})
export class SituationReference implements OnInit {
  private http = inject(HttpClient);
  private toast = inject(ToastService);
  readonly etat = signal<EtatOracle | null>(null);
  readonly AIDE_RELIRE = "Relit le fichier Oracle tenu à jour par l'informatique";
  readonly AIDE_ORACLE = "Le serveur demande les chiffres à Oracle (il doit être sur le réseau de l'entreprise)";
  readonly actualisation = signal(false);
  readonly nom = nomEmplacement;
  readonly situation = signal<Situation | null>(null);
  readonly suggestions = signal<string[]>([]);
  readonly chargement = signal(false);
  readonly erreur = signal('');
  texte = '';
  private attente: ReturnType<typeof setTimeout> | undefined;

  ngOnInit(): void {
    void this.chargerEtat();
  }

  async chargerEtat(): Promise<void> {
    try {
      const e = await firstValueFrom(this.http.get<EtatOracle>('/api/stock/situation/oracle'));
      this.etat.set(e);
      this.actualisation.set(e.en_cours);
    } catch {
      // l'état reviendra au prochain chargement
    }
  }

  // nouveaux chiffres : la référence affichée est recherchée de nouveau
  private apres(e: EtatOracle): void {
    this.etat.set(e);
    const s = this.situation();
    if (s) void this.chercher(s.reference);
  }

  async actualiser(): Promise<void> {
    this.actualisation.set(true);
    try {
      const r = await firstValueFrom(this.http.post<{ message: string; etat: EtatOracle }>('/api/stock/situation/actualiser', {}));
      this.toast.afficher(r.message);
      this.apres(r.etat);
    } catch (e) {
      const err = e as HttpErrorResponse;
      this.toast.afficher(err.error?.message ?? 'Actualisation impossible (serveur injoignable).', true);
      if (err.error?.etat) this.etat.set(err.error.etat);
    } finally {
      this.actualisation.set(false);
    }
  }


  nombre(n: number): string {
    return n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  }

  libelle(s: Situation, n: number): string {
    const [un, plusieurs] = PRODUITS[s.famille ?? ''] ?? ['produit', 'produits'];
    return n > 1 ? plusieurs : un;
  }

  // fichier Oracle de plus d'un jour : il faut l'actualiser
  ancien(iso: string | null | undefined): boolean {
    return !!iso && Date.now() - new Date(iso).getTime() > 24 * 3600 * 1000;
  }

  taper(v: string): void {
    clearTimeout(this.attente);
    const q = v.trim();
    if (q.length < 2) {
      this.suggestions.set([]);
      return;
    }
    this.attente = setTimeout(async () => {
      try {
        const l = await firstValueFrom(this.http.get<string[]>('/api/stock/situation/references', { params: { q } }));
        this.suggestions.set(this.texte.trim().toUpperCase() === l[0] && l.length === 1 ? [] : l);
      } catch {
        this.suggestions.set([]);
      }
    }, 250);
  }

  async chercher(reference: string): Promise<void> {
    const ref = reference.trim();
    if (!ref) return;
    clearTimeout(this.attente);
    this.texte = ref.toUpperCase();
    this.suggestions.set([]);
    this.chargement.set(true);
    this.erreur.set('');
    try {
      this.situation.set(await firstValueFrom(this.http.get<Situation>('/api/stock/situation', { params: { reference: ref } })));
    } catch (e) {
      this.situation.set(null);
      this.erreur.set((e as HttpErrorResponse).error?.message ?? 'Recherche impossible (serveur injoignable).');
    } finally {
      this.chargement.set(false);
    }
  }
}

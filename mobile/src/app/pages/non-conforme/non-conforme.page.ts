import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { IonContent, IonIcon, IonSpinner, ViewWillEnter } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { arrowForward, chevronDown, chevronUp, closeOutline, cubeOutline, homeOutline, locationOutline, warningOutline } from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { EnteteComponent } from '../../composants/entete.component';
import { RetourService } from '../../services/retour.service';
import { nouvelUuid } from '../../services/controles.service';
import { api } from '../../services/config';
import { Couleur, ResultatControle, codeEmplacement, estCodeEmplacement } from '../../services/modeles';
import { ZONES_NC, nomEmplacement } from '../../services/plan';

// Où peut être le produit scanné : un emplacement du magasin, une zone, ou pointé à l'import (code null)
interface Depart { code: string | null; nom: string; quantite: number | null; zone: boolean }

// Réponse de GET /api/mobile/non-conforme/produit
interface ProduitNc {
  quoi: 'colis' | 'carton';
  nom: string;
  reference: string;
  lot: string;
  colis: number | null;
  type: string | null;
  taille_bobine: string | null;
  etat: 'stock' | 'non_conforme' | 'import';
  produits: number;
  import?: string | null;
  departs: Depart[];
}

interface LigneZone { id: number; reference: string; lot: string; type: string; taille_bobine: string | null; quantite: number; carton_numero: number | null; depuis_le: string | null; par: string | null; venu_de: string | null; commentaire: string | null }
interface Zone { code: string; nom: string; court: string; produits: number; lignes: LigneZone[] }
interface MouvementNc { id: number; date: string; reference: string; lot: string; quantite: number; colis: number | null; depuis_nom: string; vers_nom: string; commentaire: string | null }

type Reponse = ResultatControle & { non_conforme?: { depuis: string | null; vers: string; zone: boolean } };

const TYPES: Record<string, string> = { bobine: 'bobine', cosse: 'cosse', connecteur: 'connecteur' };

// « Produit non conforme » (migration 061) : le magasinier scanne un produit (pointé à l'import, pas encore rangé, ou déjà
// en stock) et le pose en attente contrôle MP, en zone rouge ou au magasin export. Depuis une zone : une autre zone, ou
// retour au magasin (il scanne l'emplacement de son choix, aucune suggestion ; les règles du magasin sont contrôlées).
// Toujours un produit à la fois (ticket, ou étiquette d'un carton) : jamais toute une palette ni tout un emplacement.
// Le produit reste visible dans la gestion de stock, avec sa zone ; il ne sort plus tant qu'il n'est pas remis dans le magasin.
@Component({
  selector: 'app-non-conforme',
  standalone: true,
  imports: [DatePipe, FormsModule, IonContent, IonIcon, IonSpinner, ScannerComponent, EnteteComponent],
  template: `
    <app-entete titre="Produit non conforme" module="Magasin" retour="/menu" [etape]="enCours()" (precedent)="annuler()"></app-entete>
    <ion-content class="ion-padding">
      <!-- Les 3 zones : ce qu'il y a dedans (toucher pour la liste) -->
      <div class="zones" role="tablist" aria-label="Zones des produits non conformes">
        @for (z of zones(); track z.code) {
          <button type="button" role="tab" class="zone" [attr.data-zone]="z.code" [class.ouverte]="zoneOuverte() === z.code" [attr.aria-selected]="zoneOuverte() === z.code" (click)="basculerZone(z.code)">
            <b>{{ z.produits }}</b>
            <small>{{ z.court }}</small>
          </button>
        }
      </div>
      @if (zoneAffichee(); as z) {
        <section class="liste-zone k-carte k-apparait" [attr.data-zone]="z.code">
          <h3>{{ z.nom }} <span>{{ z.produits }} produit{{ z.produits > 1 ? 's' : '' }}</span></h3>
          @if (!z.lignes.length) {
            <p class="vide">Aucun produit dans cette zone.</p>
          }
          <ul>
            @for (l of z.lignes; track l.id) {
              <li>
                <span class="produit">
                  <b class="mono">{{ l.reference }}</b>
                  <small class="mono">lot {{ l.lot }}{{ l.carton_numero ? ' · carton ' + l.carton_numero : '' }}</small>
                  @if (l.depuis_le) {
                    <small>depuis le {{ l.depuis_le | date: 'dd/MM HH:mm' }}{{ l.par ? ' · ' + l.par : '' }}{{ l.venu_de ? ' · de ' + l.venu_de : '' }}</small>
                  }
                  @if (l.commentaire) { <small class="motif">« {{ l.commentaire }} »</small> }
                </span>
                <span class="qte">×{{ l.quantite }}</span>
              </li>
            }
          </ul>
        </section>
      }

      <app-scanner
        [actif]="!occupe()"
        [attendu]="retour() ? 'emplacement' : 'tout'"
        [consigne]="consigne()"
        [resultat]="resultat()"
        (lecture)="lire($event)"
      ></app-scanner>

      <!-- Produit scanné : où il est, puis où il va -->
      @if (produit(); as p) {
        <section class="choix k-carte k-apparait">
          <div class="entete-produit">
            <span class="icone"><ion-icon [name]="p.quoi === 'carton' ? 'cube-outline' : 'warning-outline'"></ion-icon></span>
            <div>
              <h2 class="mono">{{ p.reference }}</h2>
              <p class="info">{{ p.quoi === 'carton' ? p.nom + ' · ' : '' }}lot {{ p.lot }}{{ p.colis && p.quoi === 'colis' ? ' · colis ' + p.colis : '' }}{{ p.type ? ' · ' + type(p.type) : '' }}{{ p.produits > 1 ? ' · ' + p.produits + ' produits' : '' }}</p>
            </div>
            <button type="button" class="fermer" (click)="annuler()" aria-label="Annuler"><ion-icon name="close-outline"></ion-icon></button>
          </div>

          @if (!depart()) {
            <p class="k-libelle">Où est le produit ?</p>
            <div class="departs">
              @for (d of p.departs; track d.code) {
                <button type="button" [class.zone-depart]="d.zone" (click)="choisirDepart(d)">
                  <b>{{ d.code ? nom(d.code) : 'Import' }}</b>
                  <small>{{ d.code ? (d.zone ? 'zone non conforme' : 'en stock') : (p.import ?? 'pas encore rangé') }}{{ d.quantite && d.quantite > 1 ? ' · ' + d.quantite : '' }}</small>
                </button>
              }
            </div>
          } @else {
            <p class="ou">
              @if (depart()!.code === null) {
                Pointé à l'import{{ p.import ? ' ' + p.import : '' }}, <b>pas encore rangé</b>.
              } @else if (depart()!.zone) {
                Actuellement en <b>{{ nom(depart()!.code) }}</b>.
              } @else {
                En stock en <span class="k-etiquette">{{ nom(depart()!.code) }}</span> : sa place sera libérée.
              }
              @if (p.departs.length > 1) { <button type="button" class="lien" (click)="depart.set(null)">changer</button> }
            </p>

            @if (!retour()) {
              <p class="k-libelle">{{ depart()!.zone ? 'Mettre dans' : 'Poser dans la zone' }}</p>
              <div class="destinations">
                @for (z of zonesPossibles(); track z.code) {
                  <button type="button" class="destination" [attr.data-zone]="z.code" [disabled]="occupe()" (click)="envoyer(z.code)">
                    <ion-icon name="arrow-forward"></ion-icon> {{ z.nom }}
                  </button>
                }
                @if (depart()!.zone) {
                  <button type="button" class="destination magasin" [disabled]="occupe()" (click)="retour.set(true)">
                    <ion-icon name="home-outline"></ion-icon> Remettre dans le magasin
                  </button>
                }
              </div>
              <input class="commentaire" type="text" maxlength="200" placeholder="Motif (facultatif) : ex. bobine écrasée" [ngModel]="commentaire()" (ngModelChange)="commentaire.set($event)" />
            } @else {
              <div class="attente-retour k-apparait">
                <ion-icon name="location-outline"></ion-icon>
                <p>Posez le produit dans le magasin <b>où vous voulez</b>, puis scannez l'étiquette de cet emplacement. L'application vérifie les règles du magasin (niveau, taille, place libre).</p>
                <button type="button" class="lien" (click)="retour.set(false)">annuler</button>
              </div>
            }
          }
          @if (occupe()) { <p class="occupe"><ion-spinner name="dots"></ion-spinner></p> }
        </section>
      } @else {
        <p class="aide">
          Scannez le <b>ticket du produit</b> (ou l'étiquette du carton) : pointé à l'import et pas encore rangé, ou déjà dans le magasin.
          Choisissez ensuite <b>Attente contrôle MP</b>, <b>Zone rouge</b> ou <b>Magasin export</b>. Plus tard, scannez-le de nouveau pour le
          changer de zone ou le remettre dans le magasin. Toujours <b>un produit à la fois</b>.
          Un produit non conforme reste dans la gestion de stock mais ne sort plus.
        </p>
      }

      @if (mesMouvements().length) {
        <section class="journal k-carte">
          <button type="button" class="titre-journal" (click)="journalOuvert.set(!journalOuvert())">
            Mes opérations du jour <span>{{ mesMouvements().length }}</span>
            <ion-icon [name]="journalOuvert() ? 'chevron-up' : 'chevron-down'"></ion-icon>
          </button>
          @if (journalOuvert()) {
            <ul>
              @for (m of mesMouvements(); track m.id) {
                <li>
                  <span class="produit">
                    <b class="mono">{{ m.reference }}</b>
                    <small>{{ m.date | date: 'HH:mm' }} · {{ m.depuis_nom }} → {{ m.vers_nom }}{{ m.colis ? ' · colis ' + m.colis : '' }}</small>
                  </span>
                  <span class="qte">×{{ m.quantite }}</span>
                </li>
              }
            </ul>
          }
        </section>
      }
    </ion-content>
  `,
  styles: `
    .zones { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 0 0 12px; }
    .zone { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 64px; padding: 6px; font: inherit; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .zone b { font-size: 24px; font-weight: 900; line-height: 1; }
    .zone small { margin-top: 4px; font-size: 12px; font-weight: 800; text-align: center; }
    .zone[data-zone='NC-CQ'] { border-color: #f0c98a; } .zone[data-zone='NC-CQ'] b { color: #b06a0a; }
    .zone[data-zone='NC-ROUGE'] { border-color: #f3b4ae; } .zone[data-zone='NC-ROUGE'] b { color: var(--k-rouge); }
    .zone[data-zone='NC-EXPORT'] { border-color: #b9c8e6; } .zone[data-zone='NC-EXPORT'] b { color: var(--k-marine); }
    .zone.ouverte[data-zone='NC-CQ'] { background: #fff3df; } .zone.ouverte[data-zone='NC-ROUGE'] { background: #fff0ee; } .zone.ouverte[data-zone='NC-EXPORT'] { background: #eef3fb; }
    .liste-zone, .choix, .journal { margin: 12px 0; padding: 14px; }
    .liste-zone h3, .titre-journal { display: flex; align-items: center; gap: 8px; margin: 0 0 6px; font-size: 14px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--k-gris); }
    .liste-zone h3 span, .titre-journal span { padding: 1px 9px; font-size: 12px; color: var(--k-nuit); background: var(--k-surface-2); border-radius: 999px; }
    .titre-journal { width: 100%; padding: 0; font-family: inherit; background: none; border: 0; }
    .titre-journal ion-icon { margin-left: auto; font-size: 18px; }
    ul { list-style: none; margin: 0; padding: 0; }
    .liste-zone li, .journal li { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--k-bord); }
    .produit { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .produit b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--k-nuit); }
    .produit small { color: var(--k-gris); font-size: 12.5px; }
    .produit .motif { font-style: italic; }
    .qte { font-weight: 800; color: var(--k-nuit); }
    .vide { margin: 6px 0 0; color: var(--k-gris); }
    .choix { border: 2px solid var(--k-rouge); }
    .entete-produit { display: flex; align-items: flex-start; gap: 12px; }
    .entete-produit .icone { display: grid; place-items: center; width: 46px; height: 46px; flex: none; font-size: 26px; color: #fff; background: var(--k-rouge); border-radius: 14px; }
    .entete-produit > div { flex: 1; min-width: 0; }
    .entete-produit h2 { margin: 0; font-size: 20px; color: var(--k-nuit); }
    .info { margin: 4px 0 0; font-size: 14px; color: var(--k-gris); }
    .fermer { display: grid; place-items: center; width: 34px; height: 34px; flex: none; font-size: 20px; color: var(--k-gris); background: var(--k-surface-2); border: 0; border-radius: 50%; }
    .departs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .departs button { display: flex; flex-direction: column; align-items: center; min-height: 58px; padding: 6px; font: inherit; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .departs button b { font-size: 18px; font-weight: 900; }
    .departs button small { font-size: 12px; color: var(--k-gris); }
    .departs .zone-depart { border-color: #f3b4ae; background: #fff6f5; }
    .ou { margin: 12px 0 0; font-size: 15px; line-height: 1.45; color: var(--k-nuit); }
    .ou .k-etiquette { font-size: 16px; }
    .lien { margin-left: 6px; padding: 0; font: inherit; font-size: 14px; font-weight: 700; color: var(--k-marine); text-decoration: underline; background: none; border: 0; }
    .destinations { display: grid; gap: 8px; }
    .destination { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 54px; font: inherit; font-size: 17px; font-weight: 800; color: #fff; border: 0; border-radius: 14px; }
    .destination:disabled { opacity: 0.5; }
    .destination[data-zone='NC-CQ'] { background: #c77a12; }
    .destination[data-zone='NC-ROUGE'] { background: var(--k-rouge); }
    .destination[data-zone='NC-EXPORT'] { background: var(--k-marine); }
    .destination.magasin { color: var(--k-nuit); background: var(--k-vert-clair); border: 2px solid var(--k-vert); }
    .commentaire { width: 100%; margin-top: 10px; padding: 12px; font: inherit; font-size: 15px; color: var(--k-nuit); background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 12px; }
    .attente-retour { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 10px; margin-top: 12px; padding: 12px; background: var(--k-vert-clair); border: 2px solid var(--k-vert); border-radius: 14px; }
    .attente-retour ion-icon { font-size: 28px; color: var(--k-vert); }
    .attente-retour p { flex: 1; min-width: 200px; margin: 0; font-size: 14.5px; line-height: 1.45; color: var(--k-nuit); }
    .occupe { margin: 8px 0 0; text-align: center; }
    .aide { margin: 12px 4px; font-size: 14px; line-height: 1.5; color: var(--k-gris); }
  `,
})
export class NonConformePage implements ViewWillEnter {
  private http = inject(HttpClient);
  private retourSon = inject(RetourService);

  readonly zones = signal<Zone[]>(ZONES_NC.map((z) => ({ ...z, produits: 0, lignes: [] })));
  readonly zoneOuverte = signal<string | null>(null);
  readonly zoneAffichee = computed(() => this.zones().find((z) => z.code === this.zoneOuverte()) ?? null);
  readonly mesMouvements = signal<MouvementNc[]>([]);
  readonly journalOuvert = signal(false);

  readonly qr = signal('');
  readonly produit = signal<ProduitNc | null>(null);
  readonly depart = signal<Depart | null>(null);
  readonly retour = signal(false); // on attend l'étiquette de l'emplacement du magasin
  readonly commentaire = signal('');
  readonly resultat = signal<ResultatControle | null>(null);
  readonly occupe = signal(false);

  readonly enCours = computed(() => !!this.produit());
  readonly consigne = computed(() => {
    if (this.retour()) return "Étiquette de l'emplacement où vous le remettez";
    if (this.produit() && !this.depart()) return 'Touchez où est le produit';
    if (this.enCours()) return 'Choisissez la zone ci-dessous';
    return "Ticket du produit ou étiquette du carton";
  });
  // zones où le produit peut aller (pas celle où il est déjà)
  readonly zonesPossibles = computed(() => ZONES_NC.filter((z) => z.code !== this.depart()?.code));
  constructor() {
    addIcons({ arrowForward, chevronDown, chevronUp, closeOutline, cubeOutline, homeOutline, locationOutline, warningOutline });
  }

  ionViewWillEnter(): void {
    void this.charger();
  }

  nom(code: string | null | undefined): string {
    return nomEmplacement(code);
  }

  type(t: string): string {
    return TYPES[t] ?? t;
  }

  basculerZone(code: string): void {
    this.zoneOuverte.set(this.zoneOuverte() === code ? null : code);
  }

  private async charger(): Promise<void> {
    try {
      const [zones, mes] = await Promise.all([
        firstValueFrom(this.http.get<Zone[]>(api('/mobile/non-conforme/zones'))),
        firstValueFrom(this.http.get<MouvementNc[]>(api('/mobile/non-conforme/mes-mouvements'))),
      ]);
      this.zones.set(zones);
      this.mesMouvements.set(mes);
    } catch {
      /* hors ligne : les compteurs se mettront à jour plus tard */
    }
  }

  private signaler(couleur: Couleur, titre: string, message: string): void {
    this.resultat.set({
      uuid: '', controle: 'non_conforme', resultat: couleur, couleur, titre, message, produit: null, quantite_ticket: null, quantite_attendue: null,
      ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
    });
    this.retourSon.signaler(couleur);
  }

  private messageErreur(err: unknown): string {
    const e = err as HttpErrorResponse;
    return e.status === 0 ? 'Pas de réseau : reconnectez-vous au Wi-Fi puis réessayez.' : (e.error?.message ?? `Erreur ${e.status}`);
  }

  lire(l: Lecture): void {
    if (this.occupe()) return;
    if (this.retour()) {
      if (estCodeEmplacement(l.texte)) void this.envoyer(codeEmplacement(l.texte));
      else this.signaler('orange', "Scannez l'emplacement", "Posez le produit dans le magasin et scannez l'étiquette de cet emplacement.");
      return;
    }
    if (estCodeEmplacement(l.texte)) {
      // jamais toute une palette : un produit à la fois
      this.signaler('orange', 'Scannez le produit', "C'est l'étiquette d'un emplacement : scannez le ticket du produit (ou l'étiquette du carton). Un produit à la fois, jamais toute la palette.");
      return;
    }
    void this.lireProduit(l.texte);
  }

  private remettreAZero(): void {
    this.produit.set(null);
    this.depart.set(null);
    this.retour.set(false);
    this.commentaire.set('');
    this.qr.set('');
  }

  annuler(): void {
    this.remettreAZero();
    this.resultat.set(null);
  }

  async lireProduit(qr: string): Promise<void> {
    this.occupe.set(true);
    this.retourSon.lu();
    try {
      const p = await firstValueFrom(this.http.get<ProduitNc>(api('/mobile/non-conforme/produit'), { params: { qr } }));
      this.remettreAZero();
      this.qr.set(qr);
      this.produit.set(p);
      if (p.departs.length === 1) this.depart.set(p.departs[0]);
      const ou = p.etat === 'import' ? "pointé à l'import, pas encore rangé" : p.etat === 'non_conforme' ? `en ${this.nom(p.departs[0].code)}` : 'en stock';
      this.signaler('vert', p.reference, p.departs.length > 1 ? 'Touchez où se trouve le produit.' : `${p.quoi === 'carton' ? p.nom + ' ' : ''}${ou} : choisissez où il va.`);
    } catch (err) {
      this.signaler('rouge', 'Produit refusé', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  choisirDepart(d: Depart): void {
    this.depart.set(d);
  }

  async envoyer(vers: string): Promise<void> {
    const p = this.produit();
    const d = this.depart();
    if (!p || !d) return;
    const commentaire = this.commentaire().trim() || null;
    const appel = firstValueFrom(this.http.post<Reponse>(api('/mobile/non-conforme/deplacer'), { uuid: nouvelUuid(), qr: this.qr(), depuis: d.code, vers, commentaire }));
    this.occupe.set(true);
    this.retourSon.lu();
    try {
      const r = await appel;
      this.resultat.set({ ...r, titre: r.couleur === 'vert' ? (r.non_conforme?.zone === false ? 'Remis dans le magasin' : 'Produit non conforme') : r.titre });
      this.retourSon.signaler(r.couleur);
      // refusé : le produit reste choisi (autre zone, ou autre emplacement scanné pour le retour)
      if (r.couleur === 'vert') {
        this.remettreAZero();
        void this.charger();
      }
    } catch (err) {
      this.signaler('rouge', 'Pas enregistré', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }
}

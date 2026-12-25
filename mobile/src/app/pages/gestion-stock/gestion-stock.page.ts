import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AlertController, IonContent, IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { closeOutline, createOutline, locationOutline, logOutOutline, trashOutline } from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { EnteteComponent } from '../../composants/entete.component';
import { AuthService } from '../../services/auth.service';
import { RetourService } from '../../services/retour.service';
import { nouvelUuid } from '../../services/controles.service';
import { api } from '../../services/config';
import { Couleur, ResultatControle, codeEmplacement, estCodeEmplacement, referenceEtLot } from '../../services/modeles';

type Famille = 'bobine' | 'cosse' | 'carton_cosse' | 'connecteur';

const FAMILLES: { valeur: Famille; libelle: string }[] = [
  { valeur: 'bobine', libelle: 'Bobine' },
  { valeur: 'cosse', libelle: 'Cosse' },
  { valeur: 'carton_cosse', libelle: 'Carton de cosses' },
  { valeur: 'connecteur', libelle: 'Connecteur' },
];
const LIBELLE_FAMILLE: Record<Famille, string> = { bobine: 'Bobine', cosse: 'Cosse', carton_cosse: 'Carton', connecteur: 'Connecteur' };

interface Emplacement {
  code: string;
  nom: string;
  type: string | null;
  wip: boolean; // place WIP P1 : une bobine y est une bobine WIP P1, avec son niveau
  contenu: { reference: string; lot: string; type: string; quantite: number }[];
}

interface LotCarton {
  lot: string;
  quantite: number | null;
}

interface LectureQr {
  sorte: 'ticket' | 'lot' | 'carton';
  reference: string;
  lot: string;
  quantite: number | null;
  colis: number | null;
  pieces: number | null;
  // étiquette de carton : ses lots (cosses restantes si l'application connaît le carton), son numéro, où il est au stock
  lots?: LotCarton[];
  numero?: number | null;
  en_stock?: { code: string; nom: string } | null;
}

interface Produit {
  id: number;
  famille: Famille;
  qr: string | null;
  reference: string;
  lot: string;
  quantite: number;
  colis: number | null;
  manuel: boolean;
  doublon: boolean;
  niveau: number | null; // bobine WIP P1 : niveau 1, 2 ou 3 (demandé si l'emplacement scanné est une place WIP)
  lots: { lot: string; quantite: number }[] | null; // carton de cosses : ses cosses par lot
}

// Saisie à la main : QR non compris (ticket manuel, autre QR), produit sans QR, ou carton (nombre de cosses par lot)
interface Saisie {
  famille: Famille;
  qr: string | null;
  reference: string;
  lot: string;
  quantite: number | null;
  doublon: boolean;
  raison: string;
  // étiquette de carton lue : le nombre de cosses se tape par lot (proposé si l'application connaît le carton)
  lots: LotCarton[] | null;
  numero: number | null;
  pieces: number | null;
}

// Session « Gestion de stock » (migration 052) : mettre le stock réel du magasin dans l'application.
// Ordre (décision du 2026-12-25, plus rapide) : 1) la famille (bobine, cosse, carton de cosses, connecteur), 2) les
// étiquettes de tous les produits posés sur un emplacement, 3) l'étiquette de l'emplacement, à la fin : les produits y
// entrent au stock (plus de bouton « Terminer »).
// Règles du magasin : à chaque produit scanné, la liste seule (POST /verifier sans emplacement : une taille de bobine,
// 6 petites au plus, familles qui vont ensemble…) ; à l'étiquette de l'emplacement, toutes les règles de cet emplacement
// (niveau, ce qui y est déjà…). Refusé en rouge : rien n'est enregistré, la liste reste (retirer un produit ou scanner
// un autre emplacement). Restent acceptés : une étiquette déjà scannée (après confirmation), un ticket manuel ou un QR
// inconnu (référence, lot et quantité saisis à la main).
// Étiquette d'un carton de cosses : le nombre de cosses se tape une fois par lot ; le carton devient un vrai carton.
// Emplacement scanné = place WIP P1 : le niveau (1, 2 ou 3) de chaque bobine est demandé, comme au « Retour WIP P1 ».
@Component({
  selector: 'app-gestion-stock',
  standalone: true,
  imports: [FormsModule, IonContent, IonIcon, IonSpinner, ScannerComponent, EnteteComponent],
  template: `
    <app-entete titre="Gestion de stock" module="Stock" [retour]="estCompteStock() ? null : '/menu'">
      @if (estCompteStock()) {
        <button type="button" class="nav-sortir" (click)="auth.deconnexion()" aria-label="Déconnexion">
          <ion-icon name="log-out-outline"></ion-icon><small>Sortir</small>
        </button>
      }
    </app-entete>
    <ion-content class="ion-padding">
      <div class="familles" role="radiogroup" aria-label="Famille des produits">
        @for (f of familles; track f.valeur) {
          <button type="button" role="radio" [attr.aria-checked]="famille() === f.valeur" [class.actif]="famille() === f.valeur" [attr.data-famille]="f.valeur" (click)="famille.set(f.valeur)">
            {{ f.libelle }}
          </button>
        }
      </div>

      <app-scanner
        [actif]="!occupe() && !saisie() && !placeWip()"
        attendu="tout"
        [consigne]="consigne()"
        [resultat]="resultat()"
        [compteur]="produits().length ? total() + ' produit' + (total() > 1 ? 's' : '') : null"
        (lecture)="lire($event)"
      ></app-scanner>

      @if (placeWip(); as e) {
        <section class="saisie k-carte k-apparait">
          <h2><ion-icon name="location-outline"></ion-icon> {{ e.nom }} : place WIP P1</h2>
          <p class="raison">Choisissez le niveau de chaque bobine (1, 2 ou 3), comme au « Retour WIP P1 ».</p>
          <div class="toutes">
            <span>Toutes :</span>
            @for (n of niveaux; track n) {
              <button type="button" (click)="niveauPourToutes(n)" [attr.aria-label]="'Toutes les bobines au niveau ' + n">{{ n }}</button>
            }
          </div>
          <ul class="liste">
            @for (p of bobines(); track p.id) {
              <li>
                <span class="produit">
                  <b class="mono">{{ p.reference }}</b>
                  <small class="mono">{{ p.lot || 'sans lot' }}{{ p.colis ? ' · colis ' + p.colis : '' }}{{ p.quantite > 1 ? ' · × ' + p.quantite : '' }}</small>
                </span>
                <span class="niveaux" role="radiogroup" [attr.aria-label]="'Niveau de ' + p.reference">
                  @for (n of niveaux; track n) {
                    <button type="button" role="radio" [attr.aria-checked]="p.niveau === n" [class.actif]="p.niveau === n" (click)="choisirNiveau(p.id, n)">{{ n }}</button>
                  }
                </span>
              </li>
            }
          </ul>
          <div class="boutons">
            <button type="button" class="secondaire" (click)="placeWip.set(null)">Annuler</button>
            <button type="button" class="principal" [disabled]="!niveauxChoisis() || occupe()" (click)="envoyer(e.code)">Mettre en {{ e.nom }}</button>
          </div>
        </section>
      }

      @if (saisie(); as s) {
        <form class="saisie k-carte k-apparait" (ngSubmit)="validerSaisie()">
          <h2><ion-icon name="create-outline"></ion-icon> {{ s.lots ? 'Carton de cosses' : 'Saisie à la main' }}</h2>
          <p class="raison">{{ s.raison }}</p>
          @if (s.qr && !s.lots) {
            <p class="qr mono">QR : {{ s.qr.length > 80 ? s.qr.slice(0, 80) + '…' : s.qr }}</p>
          }
          @if (s.lots) {
            <p class="carton-info"><b class="mono">{{ s.reference }}</b>{{ s.numero ? ' · carton n° ' + s.numero : '' }}{{ s.pieces ? ' · ' + s.pieces + ' pièces' : '' }}</p>
            @for (x of s.lots; track $index) {
              <label class="k-libelle" [for]="'gs-lot-' + $index">Cosses du lot <span class="mono">{{ x.lot }}</span></label>
              <input [id]="'gs-lot-' + $index" [name]="'lot' + $index" type="number" inputmode="numeric" min="0" [(ngModel)]="x.quantite" required />
            }
          } @else {
            <label class="k-libelle" for="gs-famille">Famille</label>
            <select id="gs-famille" name="famille" [(ngModel)]="s.famille">
              @for (f of familles; track f.valeur) {
                <option [value]="f.valeur">{{ f.libelle }}</option>
              }
            </select>
            <label class="k-libelle" for="gs-ref">Référence</label>
            <input id="gs-ref" name="reference" class="mono" [(ngModel)]="s.reference" autocomplete="off" autocapitalize="characters" required />
            <label class="k-libelle" for="gs-lot">Lot</label>
            <input id="gs-lot" name="lot" class="mono" [(ngModel)]="s.lot" autocomplete="off" placeholder="vide = sans lot" />
            <label class="k-libelle" for="gs-qte">{{ s.famille === 'carton_cosse' ? 'Nombre de cosses dans le carton' : 'Quantité' }}</label>
            <input id="gs-qte" name="quantite" type="number" inputmode="numeric" min="1" [(ngModel)]="s.quantite" required />
          }
          @if (erreurSaisie()) {
            <p class="erreur">{{ erreurSaisie() }}</p>
          }
          <div class="boutons">
            <button type="button" class="secondaire" (click)="saisie.set(null)">Annuler</button>
            <button type="submit" class="principal">Ajouter</button>
          </div>
        </form>
      }

      @if (produits().length) {
        <section class="liste-carte k-carte">
          <div class="ligne-titre">
            <span class="titre">À poser</span>
            <span class="total">{{ total() }} produit{{ total() > 1 ? 's' : '' }}</span>
          </div>
          <p class="consigne-fin">
            @if (occupe()) {
              <ion-spinner name="dots"></ion-spinner>
            } @else {
              <ion-icon name="location-outline"></ion-icon>
            }
            Scannez l'étiquette de l'emplacement pour y mettre ces produits.
          </p>
          <ul class="liste">
            @for (p of produits(); track p.id) {
              <li>
                <span class="famille" [attr.data-famille]="p.famille">{{ libelleFamille[p.famille] }}</span>
                <span class="produit">
                  <b class="mono">{{ p.reference }}</b>
                  <small class="mono">{{ p.lots && p.lots.length > 1 ? lotsTexte(p) : (p.lot || 'sans lot') }}{{ p.colis ? ' · colis ' + p.colis : '' }}</small>
                </span>
                <span class="qte">× {{ p.quantite }}</span>
                @if (p.niveau) {
                  <span class="badge wip">niv. {{ p.niveau }}</span>
                }
                @if (p.manuel) {
                  <span class="badge">manuel</span>
                }
                @if (p.doublon) {
                  <span class="badge orange">doublon</span>
                }
                <button type="button" class="retirer" (click)="retirer(p.id)" aria-label="Retirer ce produit"><ion-icon name="close-outline"></ion-icon></button>
              </li>
            }
          </ul>
          <div class="boutons">
            <button type="button" class="secondaire" (click)="ouvrirSaisie(null, null, 'Produit sans étiquette : saisissez-le.')">
              <ion-icon name="create-outline"></ion-icon> Sans QR
            </button>
          </div>
          <button type="button" class="abandonner" (click)="abandonner()"><ion-icon name="trash-outline"></ion-icon> Vider la liste (sans enregistrer)</button>
        </section>
      } @else {
        <p class="aide">1. Choisissez la famille · 2. Scannez les étiquettes de tous les produits posés sur un emplacement · 3. Scannez l'étiquette de l'emplacement, à la fin : les produits y entrent au stock. Les règles du magasin sont contrôlées (6 petites bobines par palette, une seule taille, niveau de chaque famille…) : un produit refusé n'est pas ajouté. Étiquettes en double, tickets manuels et autres QR restent acceptés. Carton de cosses : scannez son étiquette et tapez le nombre de cosses.</p>
        <div class="boutons">
          <button type="button" class="secondaire" (click)="ouvrirSaisie(null, null, 'Produit sans étiquette : saisissez-le.')">
            <ion-icon name="create-outline"></ion-icon> Produit sans QR
          </button>
        </div>
      }
      @if (termines()) {
        <p class="bilan">{{ termines() }} emplacement{{ termines() > 1 ? 's' : '' }} terminé{{ termines() > 1 ? 's' : '' }} depuis l'ouverture de l'écran{{ dernier() ? ' · dernier : ' + dernier() : '' }}.</p>
      }
    </ion-content>
  `,
  styles: `
    .nav-sortir { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; width: 58px; height: 54px; margin-right: 6px; padding: 0; font: inherit; color: #fff; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 16px; }
    .nav-sortir ion-icon { font-size: 24px; }
    .nav-sortir small { font-size: 11px; font-weight: 700; }
    .familles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin: 0 0 12px; }
    .familles button { min-height: 52px; padding: 4px; font: inherit; font-size: 13.5px; font-weight: 800; line-height: 1.15; color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .familles button.actif { color: #fff; background: var(--k-degrade-nuit); border-color: var(--k-nuit); }
    .familles button.actif[data-famille='carton_cosse'] { background: #8a5a1c; border-color: #8a5a1c; }
    .liste-carte { margin-top: 12px; padding: 14px; }
    .ligne-titre { display: flex; align-items: center; gap: 10px; }
    .ligne-titre .titre { font-size: 18px; font-weight: 800; color: var(--k-nuit); }
    .ligne-titre .total { margin-left: auto; font-size: 14px; font-weight: 800; color: var(--k-marine); }
    .consigne-fin { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; padding: 10px 12px; font-size: 14.5px; font-weight: 700; color: var(--k-nuit); background: var(--k-surface-2); border-radius: 12px; }
    .consigne-fin ion-icon { flex: none; font-size: 22px; color: var(--k-marine); }
    .liste { list-style: none; margin: 12px 0 0; padding: 0; }
    .liste li { display: flex; align-items: center; gap: 8px; padding: 9px 0; border-top: 1px solid var(--k-bord); }
    .famille { flex: none; padding: 2px 8px; font-size: 11.5px; font-weight: 800; color: var(--k-marine); background: var(--k-surface-2); border-radius: 999px; }
    .famille[data-famille='carton_cosse'] { color: #8a5a1c; background: #f6ead8; }
    .produit { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .produit b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--k-nuit); }
    .produit small { color: var(--k-gris); font-size: 12.5px; }
    .qte { font-weight: 800; color: var(--k-nuit); }
    .badge { padding: 1px 7px; font-size: 11px; font-weight: 800; color: var(--k-marine); background: var(--k-surface-2); border-radius: 999px; }
    .badge.orange { color: #9a5b00; background: #fff1d6; }
    .badge.wip { color: #fff; background: #c77a12; }
    .retirer { display: grid; place-items: center; width: 34px; height: 34px; flex: none; font-size: 20px; color: var(--k-gris); background: var(--k-surface-2); border: 0; border-radius: 50%; }
    .aide { margin: 12px 4px; font-size: 14px; line-height: 1.45; color: var(--k-gris); }
    .boutons { display: flex; gap: 8px; margin-top: 14px; }
    .boutons button { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 52px; font: inherit; font-size: 16px; font-weight: 800; border-radius: 14px; }
    .principal { color: #fff; background: var(--k-degrade-nuit); border: 0; }
    .principal:disabled { opacity: 0.45; }
    .secondaire { color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); }
    .abandonner { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; margin-top: 10px; padding: 8px; font: inherit; font-size: 13.5px; color: var(--k-gris); background: none; border: 0; }
    .saisie { margin-top: 12px; padding: 14px; border: 2px solid var(--k-marine); }
    .saisie h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 18px; color: var(--k-nuit); }
    .raison { margin: 6px 0 0; font-size: 14px; color: var(--k-gris); }
    .qr { margin: 6px 0 0; font-size: 12px; color: var(--k-gris); word-break: break-all; }
    .carton-info { margin: 10px 0 0; font-size: 15px; color: var(--k-nuit); }
    .saisie .k-libelle { margin-top: 12px; }
    .saisie input, .saisie select { width: 100%; min-height: 50px; padding: 0 12px; font: inherit; font-size: 18px; font-weight: 600; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 12px; }
    .toutes { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-weight: 700; color: var(--k-gris); }
    .toutes button { width: 48px; height: 44px; font: inherit; font-size: 20px; font-weight: 900; color: #c77a12; background: #fff1d6; border: 2px solid #f0c98a; border-radius: 12px; }
    .niveaux { display: flex; gap: 6px; flex: none; }
    .niveaux button { width: 46px; height: 46px; font: inherit; font-size: 20px; font-weight: 900; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 12px; }
    .niveaux button.actif { color: #fff; background: #c77a12; border-color: #c77a12; }
    .erreur { margin: 10px 0 0; font-weight: 700; color: var(--k-erreur); }
    .bilan { margin: 14px 4px; font-size: 13.5px; color: var(--k-gris); text-align: center; }
  `,
})
export class GestionStockPage {
  readonly auth = inject(AuthService);
  private http = inject(HttpClient);
  private retour = inject(RetourService);
  private alertes = inject(AlertController);

  readonly familles = FAMILLES;
  readonly libelleFamille = LIBELLE_FAMILLE;
  readonly niveaux = [1, 2, 3];
  readonly famille = signal<Famille>('bobine');
  readonly produits = signal<Produit[]>([]);
  readonly saisie = signal<Saisie | null>(null);
  readonly erreurSaisie = signal('');
  readonly resultat = signal<ResultatControle | null>(null);
  readonly occupe = signal(false);
  readonly termines = signal(0);
  readonly dernier = signal<string | null>(null);
  readonly placeWip = signal<Emplacement | null>(null); // emplacement WIP scanné : niveau de chaque bobine d'abord
  private envoi = nouvelUuid(); // même identifiant tant que l'envoi n'a pas réussi (pas de double ajout)
  private suivant = 1;

  readonly estCompteStock = computed(() => this.auth.session()?.utilisateur.role === 'gestion_stock');
  readonly total = computed(() => this.produits().reduce((s, p) => s + p.quantite, 0));
  readonly bobines = computed(() => [...this.produits()].reverse().filter((p) => p.famille === 'bobine'));
  readonly niveauxChoisis = computed(() => this.bobines().every((p) => !!p.niveau));
  readonly consigne = computed(() =>
    this.produits().length ? "Produit suivant, ou l'étiquette de l'emplacement" : `${LIBELLE_FAMILLE[this.famille()]} : étiquette du produit`);

  constructor() {
    addIcons({ closeOutline, createOutline, locationOutline, logOutOutline, trashOutline });
  }

  private signaler(couleur: Couleur, titre: string, message: string, emplacement: string | null = null): void {
    this.resultat.set({
      uuid: '', controle: 'ranger', resultat: couleur, couleur, titre, message, produit: null, quantite_ticket: null, quantite_attendue: null,
      ecart: null, emplacements_prevus: [], emplacement_scanne: emplacement, saisie_manuelle: false, date: new Date().toISOString(),
    });
    this.retour.signaler(couleur);
  }

  private messageErreur(err: unknown): string {
    const e = err as HttpErrorResponse;
    return e.status === 0 ? 'Pas de réseau : reconnectez-vous au Wi-Fi puis réessayez.' : (e.error?.message ?? `Erreur ${e.status}`);
  }

  lire(l: Lecture): void {
    if (this.occupe() || this.saisie() || this.placeWip()) return;
    if (estCodeEmplacement(l.texte)) void this.lireEmplacement(codeEmplacement(l.texte));
    else void this.lireProduit(l.texte);
  }

  // Étiquette de l'emplacement, à la fin : les produits de la liste y entrent au stock
  async lireEmplacement(code: string): Promise<void> {
    this.occupe.set(true);
    this.retour.lu();
    let e: Emplacement;
    try {
      e = await firstValueFrom(this.http.get<Emplacement>(api(`/mobile/gestion-stock/emplacements/${encodeURIComponent(code)}`)));
    } catch (err) {
      this.occupe.set(false);
      this.signaler('rouge', 'Emplacement refusé', this.messageErreur(err));
      return;
    }
    this.occupe.set(false);
    if (!this.produits().length) {
      const deja = e.contenu.reduce((s, l) => s + l.quantite, 0);
      this.signaler('orange', `${e.nom} : d'abord les produits`,
        `${deja ? `${deja} produit${deja > 1 ? 's' : ''} déjà au stock ici. ` : ''}Scannez d'abord les produits posés sur cet emplacement, puis son étiquette à la fin.`, e.code);
      return;
    }
    // place WIP P1 : le niveau de chaque bobine d'abord (comme au « Retour WIP P1 »)
    if (e.wip && this.bobines().length) {
      this.placeWip.set(e);
      this.signaler('orange', `${e.nom} : place WIP P1`, `Choisissez le niveau de chaque bobine (1, 2 ou 3), puis « Mettre en ${e.nom} ».`, e.code);
      return;
    }
    await this.envoyer(e.code);
  }

  async envoyer(code: string): Promise<void> {
    if (!this.produits().length || this.occupe()) return;
    this.occupe.set(true);
    try {
      const produits = [...this.produits()].reverse().map((p) => this.pourServeur(p));
      const r = await firstValueFrom(this.http.post<{ message: string; code: string }>(api(`/mobile/gestion-stock/emplacements/${encodeURIComponent(code)}`), { envoi: this.envoi, produits }));
      this.produits.set([]);
      this.placeWip.set(null);
      this.envoi = nouvelUuid();
      this.termines.update((n) => n + 1);
      this.dernier.set(r.message.split(' : ')[0]);
      this.signaler('vert', 'Ajouté au stock', `${r.message} Scannez les produits de l'emplacement suivant.`, r.code);
    } catch (err) {
      const refuse = (err as HttpErrorResponse).status === 409;
      this.placeWip.set(null);
      this.signaler('rouge', 'Pas enregistré', refuse
        ? `${this.messageErreur(err)} Retirez le produit en trop, ou scannez un autre emplacement.`
        : `${this.messageErreur(err)} Rien n'est perdu : scannez à nouveau l'étiquette de l'emplacement.`, code);
    } finally {
      this.occupe.set(false);
    }
  }

  choisirNiveau(id: number, niveau: number): void {
    this.produits.update((liste) => liste.map((p) => (p.id === id ? { ...p, niveau } : p)));
  }

  niveauPourToutes(niveau: number): void {
    this.produits.update((liste) => liste.map((p) => (p.famille === 'bobine' ? { ...p, niveau } : p)));
  }

  async lireProduit(qr: string): Promise<void> {
    this.occupe.set(true);
    this.retour.lu();
    let lecture: LectureQr | null = null;
    let deja: { nom: string; date: string }[] = [];
    try {
      ({ lecture, deja } = await firstValueFrom(this.http.post<{ lecture: LectureQr | null; deja: { nom: string; date: string }[] }>(api('/mobile/gestion-stock/lire'), { qr })));
    } catch (err) {
      this.occupe.set(false);
      this.signaler('rouge', 'Lecture impossible', this.messageErreur(err));
      return;
    }
    this.occupe.set(false);

    // Étiquette déjà scannée (dans la liste ou sur un emplacement terminé) : on demande à chaque fois
    const ici = this.produits().filter((p) => p.qr === qr).length;
    let doublon = false;
    if (ici || deja.length) {
      const ou = [
        ...(ici ? [`${ici} fois dans la liste (pas encore posée)`] : []),
        ...deja.map((d) => `en ${d.nom} le ${d.date.slice(8, 10)}/${d.date.slice(5, 7)} à ${d.date.slice(11, 16)}`),
      ];
      if (!(await this.confirmer('Étiquette déjà scannée', `Déjà scannée ${ou.join(', ')}. Ajouter quand même ?`))) {
        this.signaler('orange', 'Pas ajouté', 'Étiquette en double : pas ajoutée.');
        return;
      }
      doublon = true;
    }

    if (lecture?.sorte === 'carton') {
      // un carton déjà au stock n'entre pas deux fois
      if (lecture.en_stock) {
        this.signaler('rouge', 'Carton déjà au stock', `Le carton${lecture.numero ? ' n° ' + lecture.numero : ''} (${lecture.reference}) est déjà au stock en ${lecture.en_stock.nom} : pas ajouté.`);
        return;
      }
      const lots = (lecture.lots?.length ? lecture.lots : [{ lot: lecture.lot, quantite: lecture.quantite }]).map((x) => ({ ...x }));
      this.ouvrirSaisie(qr, { famille: 'carton_cosse', reference: lecture.reference, lot: lots[0].lot, quantite: lecture.quantite, doublon, lots, numero: lecture.numero ?? null, pieces: lecture.pieces },
        lecture.quantite
          ? `Carton connu de l'application : ${lecture.quantite} cosse${lecture.quantite > 1 ? 's' : ''} restante${lecture.quantite > 1 ? 's' : ''}. Vérifiez le nombre de cosses, puis « Ajouter ».`
          : `Carton ${lecture.reference} : combien de cosses contient-il ?`);
      return;
    }
    const famille = this.famille();
    if (!lecture) {
      const devine = referenceEtLot(qr);
      this.ouvrirSaisie(qr, { famille, reference: devine.reference.length <= 50 ? devine.reference : '', lot: devine.lot.slice(0, 50), quantite: 1, doublon },
        "L'application ne comprend pas ce QR : vérifiez ou saisissez la référence, le lot et la quantité.");
      return;
    }
    if (!lecture.quantite) {
      this.ouvrirSaisie(qr, { famille, reference: lecture.reference, lot: lecture.lot, quantite: null, doublon }, `${lecture.reference} : quelle quantité ?`);
      return;
    }
    void this.ajouter({ famille, qr, reference: lecture.reference, lot: lecture.lot, quantite: lecture.quantite, colis: lecture.colis, manuel: false, doublon, niveau: null, lots: null });
  }

  lotsTexte(p: Pick<Produit, 'lots'>): string {
    return (p.lots ?? []).map((x) => `${x.lot} (${x.quantite})`).join(' / ');
  }

  private async confirmer(header: string, message: string): Promise<boolean> {
    this.retour.signaler('orange');
    const alerte = await this.alertes.create({ header, message, buttons: [{ text: 'Non', role: 'cancel' }, { text: 'Oui', role: 'confirm' }] });
    await alerte.present();
    return (await alerte.onDidDismiss()).role === 'confirm';
  }

  ouvrirSaisie(qr: string | null, depart: Partial<Saisie> | null, raison: string): void {
    this.erreurSaisie.set('');
    this.saisie.set({ famille: this.famille(), reference: '', lot: '', quantite: 1, doublon: false, lots: null, numero: null, pieces: null, ...depart, qr, raison });
  }

  validerSaisie(): void {
    const s = this.saisie();
    if (!s) return;
    if (s.lots) {
      // carton lu : cosses par lot (0 pour un lot vide), au moins une cosse
      const lots = s.lots.map((x) => ({ lot: x.lot, quantite: Number(x.quantite) }));
      if (lots.some((x) => !Number.isInteger(x.quantite) || x.quantite < 0)) return this.erreurSaisie.set('Nombre de cosses : un nombre entier (0 si aucune cosse de ce lot).');
      const quantite = lots.reduce((t, x) => t + x.quantite, 0);
      if (quantite < 1) return this.erreurSaisie.set('Le carton doit contenir au moins une cosse.');
      if (quantite > 10000) return this.erreurSaisie.set('10000 cosses au plus par carton.');
      const gardes = lots.filter((x) => x.quantite > 0);
      this.saisie.set(null);
      void this.ajouter({ famille: 'carton_cosse', qr: s.qr, reference: s.reference, lot: gardes[0].lot, quantite, colis: null, manuel: false, doublon: s.doublon, niveau: null, lots: gardes });
      return;
    }
    const reference = s.reference.trim().toUpperCase().replace(/\s+/g, ' ');
    const quantite = Number(s.quantite);
    if (!reference) return this.erreurSaisie.set('Écrivez la référence.');
    if (reference.length > 50) return this.erreurSaisie.set('Référence trop longue (50 caractères au plus).');
    if (!Number.isInteger(quantite) || quantite < 1) return this.erreurSaisie.set('Quantité : un nombre entier, au moins 1.');
    this.saisie.set(null);
    void this.ajouter({ famille: s.famille, qr: s.qr, reference, lot: s.lot.trim(), quantite, colis: null, manuel: true, doublon: s.doublon, niveau: null, lots: null });
  }

  // Ce que le serveur reçoit pour un produit (contrôle des règles et envoi)
  private pourServeur(p: Omit<Produit, 'id'>) {
    const { famille, qr, reference, lot, quantite, manuel, doublon, niveau, lots } = p;
    return { famille, qr, reference, lot, quantite, manuel, doublon, niveau, lots };
  }

  // Le produit est ajouté à la liste seulement s'il peut aller sur le même emplacement que les autres
  // (l'emplacement n'est pas encore connu : ses règles sont contrôlées quand son étiquette est scannée)
  private async ajouter(p: Omit<Produit, 'id'>): Promise<void> {
    this.occupe.set(true);
    try {
      const produits = [...this.produits()].reverse().map((x) => this.pourServeur(x));
      await firstValueFrom(this.http.post(api('/mobile/gestion-stock/verifier'), { produits: [...produits, this.pourServeur(p)] }));
    } catch (err) {
      const refuse = (err as HttpErrorResponse).status === 409;
      this.signaler('rouge', refuse ? `${p.reference} refusé` : 'Pas ajouté', `${this.messageErreur(err)}${refuse ? ' Pas ajouté.' : ''}`);
      return;
    } finally {
      this.occupe.set(false);
    }
    this.produits.update((liste) => [{ ...p, id: this.suivant++ }, ...liste]);
    const detail = p.lots && p.lots.length > 1 ? ` · lots ${this.lotsTexte(p)}` : p.lot ? ` · lot ${p.lot}` : '';
    this.signaler(p.doublon ? 'orange' : 'vert', `${LIBELLE_FAMILLE[p.famille]} ${p.reference}`,
      `Ajouté × ${p.quantite}${detail}. Produit suivant, ou l'étiquette de l'emplacement pour les y mettre.`);
  }

  retirer(id: number): void {
    this.produits.update((liste) => liste.filter((p) => p.id !== id));
  }

  async abandonner(): Promise<void> {
    if (!(await this.confirmer('Vider la liste ?', `${this.total()} produit(s) scanné(s) ne seront pas enregistrés.`))) return;
    this.produits.set([]);
    this.placeWip.set(null);
    this.resultat.set(null);
    this.envoi = nouvelUuid();
  }
}

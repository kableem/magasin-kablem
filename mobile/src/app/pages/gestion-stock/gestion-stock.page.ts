import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AlertController, IonContent, IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { checkmark, closeOutline, createOutline, logOutOutline, trashOutline } from 'ionicons/icons';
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
  niveau: number | null; // bobine WIP P1 : niveau 1, 2 ou 3
  lots: { lot: string; quantite: number }[] | null; // carton de cosses : ses cosses par lot
}

// Saisie à la main : QR non compris (ticket manuel, autre QR), carton sans nombre de cosses, ou produit sans QR
interface Saisie {
  famille: Famille;
  qr: string | null;
  reference: string;
  lot: string;
  quantite: number | null;
  doublon: boolean;
  raison: string;
  niveau: number | null;
  // étiquette de carton lue : le nombre de cosses se tape par lot (proposé si l'application connaît le carton)
  lots: LotCarton[] | null;
  numero: number | null;
  pieces: number | null;
}

// Session « Gestion de stock » (migration 052) : mettre le stock réel du magasin dans l'application.
// 1) la famille (bobine, cosse, carton de cosses, connecteur), 2) l'étiquette de l'emplacement, 3) les étiquettes des
// produits, 4) « Terminer » : tout entre au stock à cet emplacement. Les règles du magasin sont contrôlées à chaque
// produit ajouté (POST /verifier) et au « Terminer » : niveau de chaque famille, 6 petites bobines par palette, une
// seule taille… (refusé en rouge, pas ajouté). Restent acceptés : une étiquette déjà scannée (après confirmation), un
// ticket manuel ou un QR inconnu (référence, lot et quantité saisis à la main).
// Étiquette d'un carton de cosses : le nombre de cosses se tape une fois par lot ; le carton devient un vrai carton.
// Bobine sur une place WIP P1 : son niveau (1, 2 ou 3) est demandé, comme au « Retour WIP P1 ».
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
        [actif]="!occupe() && !saisie() && !attenteNiveau()"
        attendu="tout"
        [consigne]="consigne()"
        [cible]="emplacement()?.code ?? null"
        cibleTexte="Emplacement"
        [resultat]="resultat()"
        [compteur]="produits().length ? total() + ' produit' + (total() > 1 ? 's' : '') : null"
        (lecture)="lire($event)"
      ></app-scanner>

      @if (attenteNiveau(); as b) {
        <div class="saisie k-carte k-apparait">
          <h2 class="mono">{{ b.reference }}</h2>
          <p class="raison">Lot {{ b.lot || 'sans lot' }}{{ b.colis ? ' · colis ' + b.colis : '' }} · bobine WIP P1 en {{ emplacement()?.nom }}</p>
          <p class="k-libelle">Niveau de la bobine</p>
          <div class="niveaux" role="group" aria-label="Niveau de la bobine">
            @for (n of niveaux; track n) {
              <button type="button" (click)="choisirNiveau(n)" [attr.aria-label]="'Niveau ' + n">{{ n }}</button>
            }
          </div>
          <div class="boutons">
            <button type="button" class="secondaire" (click)="attenteNiveau.set(null)">Annuler</button>
          </div>
        </div>
      }

      @if (saisie(); as s) {
        <form class="saisie k-carte k-apparait" (ngSubmit)="validerSaisie()">
          <h2><ion-icon name="create-outline"></ion-icon> Saisie à la main</h2>
          <p class="raison">{{ s.raison }}</p>
          @if (s.qr) {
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
            @if (s.famille === 'bobine' && emplacement()?.wip) {
              <p class="k-libelle">Niveau de la bobine WIP P1</p>
              <div class="niveaux petits" role="radiogroup" aria-label="Niveau de la bobine">
                @for (n of niveaux; track n) {
                  <button type="button" role="radio" [attr.aria-checked]="s.niveau === n" [class.actif]="s.niveau === n" (click)="s.niveau = n">{{ n }}</button>
                }
              </div>
            }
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

      @if (emplacement(); as e) {
        <section class="emplacement k-carte">
          <div class="ligne-titre">
            <span class="k-etiquette">{{ e.nom }}</span>
            <span class="code mono">{{ e.code }}</span>
            @if (e.contenu.length) {
              <span class="deja">déjà au stock : {{ quantiteDeja() }}</span>
            }
          </div>
          @if (e.wip) {
            <p class="wip">Place WIP P1 : chaque bobine est une bobine WIP P1, son niveau (1, 2 ou 3) est demandé.</p>
          }

          @if (produits().length) {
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
          } @else {
            <p class="vide">Scannez les étiquettes des produits de cet emplacement.</p>
          }

          <div class="boutons">
            <button type="button" class="secondaire" (click)="ouvrirSaisie(null, null, 'Produit sans étiquette : saisissez-le.')">
              <ion-icon name="create-outline"></ion-icon> Sans QR
            </button>
            <button type="button" class="principal" [disabled]="!produits().length || occupe()" (click)="terminer()">
              @if (occupe()) {
                <ion-spinner name="dots"></ion-spinner>
              } @else {
                <ion-icon name="checkmark"></ion-icon> Terminer ({{ total() }})
              }
            </button>
          </div>
          <button type="button" class="abandonner" (click)="abandonner()"><ion-icon name="trash-outline"></ion-icon> Changer d'emplacement (sans enregistrer)</button>
        </section>
      } @else {
        <p class="aide">1. Choisissez la famille · 2. Scannez l'étiquette de l'emplacement · 3. Scannez les étiquettes des produits · 4. Terminer. Les règles du magasin sont contrôlées (niveau de chaque famille, 6 petites bobines par palette, une seule taille…) : un produit refusé n'est pas ajouté. Étiquettes en double, tickets manuels et autres QR restent acceptés. Carton de cosses : scannez son étiquette et tapez le nombre de cosses.</p>
      }
      @if (termines()) {
        <p class="bilan">{{ termines() }} emplacement{{ termines() > 1 ? 's' : '' }} terminé{{ termines() > 1 ? 's' : '' }} depuis l'ouverture de l'écran.</p>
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
    .emplacement { margin-top: 12px; padding: 14px; }
    .ligne-titre { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .ligne-titre .k-etiquette { font-size: 20px; }
    .code { color: var(--k-gris); font-size: 14px; }
    .deja { margin-left: auto; font-size: 13px; font-weight: 700; color: var(--k-gris); }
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
    .retirer { display: grid; place-items: center; width: 34px; height: 34px; flex: none; font-size: 20px; color: var(--k-gris); background: var(--k-surface-2); border: 0; border-radius: 50%; }
    .vide, .aide { margin: 12px 4px; font-size: 14px; line-height: 1.45; color: var(--k-gris); }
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
    .saisie .k-libelle { margin-top: 12px; }
    .saisie input, .saisie select { width: 100%; min-height: 50px; padding: 0 12px; font: inherit; font-size: 18px; font-weight: 600; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 12px; }
    .erreur { margin: 10px 0 0; font-weight: 700; color: var(--k-erreur); }
    .wip { margin: 8px 0 0; padding: 8px 10px; font-size: 13.5px; font-weight: 700; color: #8a5200; background: #fff1d6; border-radius: 10px; }
    .badge.wip { color: #fff; background: #c77a12; }
    .niveaux { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 6px; }
    .niveaux button { min-height: 64px; font: inherit; font-size: 28px; font-weight: 900; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .niveaux.petits button { min-height: 50px; font-size: 22px; }
    .niveaux button.actif { color: #fff; background: #c77a12; border-color: #c77a12; }
    .carton-info { margin: 10px 0 0; font-size: 15px; color: var(--k-nuit); }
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
  readonly famille = signal<Famille>('bobine');
  readonly emplacement = signal<Emplacement | null>(null);
  readonly produits = signal<Produit[]>([]);
  readonly saisie = signal<Saisie | null>(null);
  readonly attenteNiveau = signal<Omit<Produit, 'id'> | null>(null); // bobine scannée sur une place WIP : son niveau
  readonly niveaux = [1, 2, 3];
  readonly erreurSaisie = signal('');
  readonly resultat = signal<ResultatControle | null>(null);
  readonly occupe = signal(false);
  readonly termines = signal(0);
  private envoi = nouvelUuid(); // même identifiant tant que « Terminer » n'a pas réussi (pas de double ajout)
  private suivant = 1;

  readonly estCompteStock = computed(() => this.auth.session()?.utilisateur.role === 'gestion_stock');
  readonly total = computed(() => this.produits().reduce((s, p) => s + p.quantite, 0));
  readonly quantiteDeja = computed(() => (this.emplacement()?.contenu ?? []).reduce((s, l) => s + l.quantite, 0));
  readonly consigne = computed(() => (this.emplacement() ? `${LIBELLE_FAMILLE[this.famille()]} : étiquette du produit` : "Étiquette de l'emplacement"));

  constructor() {
    addIcons({ checkmark, closeOutline, createOutline, logOutOutline, trashOutline });
  }

  private signaler(couleur: Couleur, titre: string, message: string): void {
    this.resultat.set({
      uuid: '', controle: 'ranger', resultat: couleur, couleur, titre, message, produit: null, quantite_ticket: null, quantite_attendue: null,
      ecart: null, emplacements_prevus: [], emplacement_scanne: this.emplacement()?.code ?? null, saisie_manuelle: false, date: new Date().toISOString(),
    });
    this.retour.signaler(couleur);
  }

  private messageErreur(err: unknown): string {
    const e = err as HttpErrorResponse;
    return e.status === 0 ? 'Pas de réseau : reconnectez-vous au Wi-Fi puis réessayez.' : (e.error?.message ?? `Erreur ${e.status}`);
  }

  lire(l: Lecture): void {
    if (this.occupe() || this.saisie() || this.attenteNiveau()) return;
    if (estCodeEmplacement(l.texte)) void this.lireEmplacement(codeEmplacement(l.texte));
    else void this.lireProduit(l.texte);
  }

  async lireEmplacement(code: string): Promise<void> {
    const ici = this.emplacement();
    if (ici?.code === code) return;
    if (ici && this.produits().length) {
      this.signaler('orange', `${ici.nom} pas terminé`, `Touchez « Terminer » pour ${ici.nom} avant de passer à un autre emplacement (ou « Changer d'emplacement » pour l'abandonner).`);
      return;
    }
    this.occupe.set(true);
    this.retour.lu();
    try {
      const e = await firstValueFrom(this.http.get<Emplacement>(api(`/mobile/gestion-stock/emplacements/${encodeURIComponent(code)}`)));
      this.emplacement.set(e);
      this.produits.set([]);
      this.envoi = nouvelUuid();
      this.signaler('vert', `Emplacement ${e.nom}`, `Scannez maintenant les étiquettes des produits (${LIBELLE_FAMILLE[this.famille()].toLowerCase()}).`);
    } catch (err) {
      this.signaler('rouge', 'Emplacement refusé', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  async lireProduit(qr: string): Promise<void> {
    if (!this.emplacement()) {
      this.signaler('orange', "D'abord l'emplacement", "Scannez d'abord l'étiquette de l'emplacement, puis les produits.");
      return;
    }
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

    // Étiquette déjà scannée (ici ou ailleurs) : on demande à chaque fois
    const ici = this.produits().filter((p) => p.qr === qr).length;
    let doublon = false;
    if (ici || deja.length) {
      const ou = [
        ...(ici ? [`${ici} fois sur cet emplacement (pas encore terminé)`] : []),
        ...deja.map((d) => `en ${d.nom} le ${d.date.slice(8, 10)}/${d.date.slice(5, 7)} à ${d.date.slice(11, 16)}`),
      ];
      if (!(await this.confirmer('Étiquette déjà scannée', `Déjà scannée ${ou.join(', ')}. Ajouter quand même ?`))) {
        this.signaler('orange', 'Pas ajouté', 'Étiquette en double : pas ajoutée.');
        return;
      }
      doublon = true;
    }

    if (lecture?.sorte === 'carton') {
      // un carton déjà au stock (ailleurs ou ici) n'entre pas deux fois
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
    const produit = { famille, qr, reference: lecture.reference, lot: lecture.lot, quantite: lecture.quantite, colis: lecture.colis, manuel: false, doublon, niveau: null, lots: null };
    if (famille === 'bobine' && this.emplacement()?.wip) {
      this.retour.signaler('orange');
      this.attenteNiveau.set(produit); // place WIP P1 : le niveau de la bobine d'abord
      return;
    }
    void this.ajouter(produit);
  }

  choisirNiveau(niveau: number): void {
    const p = this.attenteNiveau();
    if (!p) return;
    this.attenteNiveau.set(null);
    void this.ajouter({ ...p, niveau });
  }

  lotsTexte(p: Produit): string {
    return (p.lots ?? []).map((x) => `${x.lot} (${x.quantite})`).join(' / ');
  }

  private async confirmer(header: string, message: string): Promise<boolean> {
    this.retour.signaler('orange');
    const alerte = await this.alertes.create({ header, message, buttons: [{ text: 'Non', role: 'cancel' }, { text: 'Ajouter', role: 'confirm' }] });
    await alerte.present();
    return (await alerte.onDidDismiss()).role === 'confirm';
  }

  ouvrirSaisie(qr: string | null, depart: Partial<Saisie> | null, raison: string): void {
    this.erreurSaisie.set('');
    this.saisie.set({ famille: this.famille(), reference: '', lot: '', quantite: 1, doublon: false, niveau: null, lots: null, numero: null, pieces: null, ...depart, qr, raison });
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
    const wip = s.famille === 'bobine' && !!this.emplacement()?.wip;
    if (wip && !s.niveau) return this.erreurSaisie.set('Place WIP P1 : choisissez le niveau de la bobine (1, 2 ou 3).');
    this.saisie.set(null);
    void this.ajouter({ famille: s.famille, qr: s.qr, reference, lot: s.lot.trim(), quantite, colis: null, manuel: true, doublon: s.doublon, niveau: wip ? s.niveau : null, lots: null });
  }

  // Ce que le serveur reçoit pour un produit (contrôle des règles et « Terminer »)
  private pourServeur(p: Omit<Produit, 'id'>) {
    const { famille, qr, reference, lot, quantite, manuel, doublon, niveau, lots } = p;
    return { famille, qr, reference, lot, quantite, manuel, doublon, niveau, lots };
  }

  // Le produit est ajouté à la liste seulement si les règles du magasin l'acceptent à cet emplacement
  private async ajouter(p: Omit<Produit, 'id'>): Promise<void> {
    const e = this.emplacement();
    if (!e) return;
    this.occupe.set(true);
    try {
      const produits = [...this.produits()].reverse().map((x) => this.pourServeur(x));
      await firstValueFrom(this.http.post(api('/mobile/gestion-stock/verifier'), { code: e.code, produits: [...produits, this.pourServeur(p)] }));
    } catch (err) {
      const refuse = (err as HttpErrorResponse).status === 409;
      this.signaler('rouge', refuse ? `${p.reference} refusé en ${e.nom}` : 'Pas ajouté', `${this.messageErreur(err)}${refuse ? ' Pas ajouté.' : ''}`);
      return;
    } finally {
      this.occupe.set(false);
    }
    this.produits.update((liste) => [{ ...p, id: this.suivant++ }, ...liste]);
    const detail = p.lots && p.lots.length > 1 ? ` · lots ${this.lotsTexte(p as Produit)}` : p.lot ? ` · lot ${p.lot}` : '';
    this.signaler(p.doublon ? 'orange' : 'vert', `${LIBELLE_FAMILLE[p.famille]} ${p.reference}`, `Ajouté × ${p.quantite}${detail}${p.niveau ? ' · niveau ' + p.niveau : ''}. Scannez le produit suivant, puis « Terminer ».`);
  }

  retirer(id: number): void {
    this.produits.update((liste) => liste.filter((p) => p.id !== id));
  }

  async abandonner(): Promise<void> {
    if (this.produits().length && !(await this.confirmer('Abandonner cet emplacement ?', `${this.total()} produit(s) scanné(s) ne seront pas enregistrés.`))) return;
    this.emplacement.set(null);
    this.produits.set([]);
    this.attenteNiveau.set(null);
    this.resultat.set(null);
  }

  async terminer(): Promise<void> {
    const e = this.emplacement();
    if (!e || !this.produits().length || this.occupe()) return;
    this.occupe.set(true);
    try {
      const produits = [...this.produits()].reverse().map((p) => this.pourServeur(p));
      const r = await firstValueFrom(this.http.post<{ message: string }>(api(`/mobile/gestion-stock/emplacements/${e.code}`), { envoi: this.envoi, produits }));
      this.emplacement.set(null);
      this.produits.set([]);
      this.envoi = nouvelUuid();
      this.termines.update((n) => n + 1);
      this.signaler('vert', 'Ajouté au stock', `${r.message} Scannez l'emplacement suivant.`);
    } catch (err) {
      this.signaler('rouge', 'Pas enregistré', `${this.messageErreur(err)} Rien n'est perdu : touchez « Terminer » à nouveau.`);
    } finally {
      this.occupe.set(false);
    }
  }
}

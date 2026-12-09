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
  contenu: { reference: string; lot: string; type: string; quantite: number }[];
}

interface LectureQr {
  sorte: 'ticket' | 'lot' | 'carton';
  reference: string;
  lot: string;
  quantite: number | null;
  colis: number | null;
  pieces: number | null;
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
}

// Session « Gestion de stock » (migration 052) : mettre le stock réel du magasin dans l'application.
// 1) la famille (bobine, cosse, carton de cosses, connecteur), 2) l'étiquette de l'emplacement, 3) les étiquettes des
// produits, 4) « Terminer » : tout entre au stock à cet emplacement. Ici tout est accepté : une étiquette déjà scannée
// (après confirmation), un ticket manuel ou un QR inconnu (référence, lot et quantité saisis à la main).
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
        [actif]="!occupe() && !saisie()"
        attendu="tout"
        [consigne]="consigne()"
        [cible]="emplacement()?.code ?? null"
        cibleTexte="Emplacement"
        [resultat]="resultat()"
        [compteur]="produits().length ? total() + ' produit' + (total() > 1 ? 's' : '') : null"
        (lecture)="lire($event)"
      ></app-scanner>

      @if (saisie(); as s) {
        <form class="saisie k-carte k-apparait" (ngSubmit)="validerSaisie()">
          <h2><ion-icon name="create-outline"></ion-icon> Saisie à la main</h2>
          <p class="raison">{{ s.raison }}</p>
          @if (s.qr) {
            <p class="qr mono">QR : {{ s.qr.length > 80 ? s.qr.slice(0, 80) + '…' : s.qr }}</p>
          }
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

          @if (produits().length) {
            <ul class="liste">
              @for (p of produits(); track p.id) {
                <li>
                  <span class="famille" [attr.data-famille]="p.famille">{{ libelleFamille[p.famille] }}</span>
                  <span class="produit">
                    <b class="mono">{{ p.reference }}</b>
                    <small class="mono">{{ p.lot || 'sans lot' }}{{ p.colis ? ' · colis ' + p.colis : '' }}</small>
                  </span>
                  <span class="qte">× {{ p.quantite }}</span>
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
        <p class="aide">1. Choisissez la famille · 2. Scannez l'étiquette de l'emplacement · 3. Scannez les étiquettes des produits · 4. Terminer. Tout est accepté : étiquettes en double, tickets manuels, autres QR.</p>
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
    if (this.occupe() || this.saisie()) return;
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

    const famille = lecture?.sorte === 'carton' && (this.famille() === 'bobine' || this.famille() === 'cosse') ? 'carton_cosse' : this.famille();
    if (!lecture) {
      const devine = referenceEtLot(qr);
      this.ouvrirSaisie(qr, { famille, reference: devine.reference.length <= 50 ? devine.reference : '', lot: devine.lot.slice(0, 50), quantite: 1, doublon },
        "L'application ne comprend pas ce QR : vérifiez ou saisissez la référence, le lot et la quantité.");
      return;
    }
    if (!lecture.quantite) {
      this.ouvrirSaisie(qr, { famille, reference: lecture.reference, lot: lecture.lot, quantite: null, doublon }, `Carton ${lecture.reference} : combien de cosses contient-il ?`);
      return;
    }
    this.ajouter({ famille, qr, reference: lecture.reference, lot: lecture.lot, quantite: lecture.quantite, colis: lecture.colis, manuel: false, doublon });
  }

  private async confirmer(header: string, message: string): Promise<boolean> {
    this.retour.signaler('orange');
    const alerte = await this.alertes.create({ header, message, buttons: [{ text: 'Non', role: 'cancel' }, { text: 'Ajouter', role: 'confirm' }] });
    await alerte.present();
    return (await alerte.onDidDismiss()).role === 'confirm';
  }

  ouvrirSaisie(qr: string | null, depart: Partial<Saisie> | null, raison: string): void {
    this.erreurSaisie.set('');
    this.saisie.set({ famille: this.famille(), reference: '', lot: '', quantite: 1, doublon: false, ...depart, qr, raison });
  }

  validerSaisie(): void {
    const s = this.saisie();
    if (!s) return;
    const reference = s.reference.trim().toUpperCase().replace(/\s+/g, ' ');
    const quantite = Number(s.quantite);
    if (!reference) return this.erreurSaisie.set('Écrivez la référence.');
    if (reference.length > 50) return this.erreurSaisie.set('Référence trop longue (50 caractères au plus).');
    if (!Number.isInteger(quantite) || quantite < 1) return this.erreurSaisie.set('Quantité : un nombre entier, au moins 1.');
    this.saisie.set(null);
    this.ajouter({ famille: s.famille, qr: s.qr, reference, lot: s.lot.trim(), quantite, colis: null, manuel: true, doublon: s.doublon });
  }

  private ajouter(p: Omit<Produit, 'id'>): void {
    this.produits.update((liste) => [{ ...p, id: this.suivant++ }, ...liste]);
    this.signaler(p.doublon ? 'orange' : 'vert', `${LIBELLE_FAMILLE[p.famille]} ${p.reference}`, `Ajouté × ${p.quantite}${p.lot ? ' · lot ' + p.lot : ''}. Scannez le produit suivant, puis « Terminer ».`);
  }

  retirer(id: number): void {
    this.produits.update((liste) => liste.filter((p) => p.id !== id));
  }

  async abandonner(): Promise<void> {
    if (this.produits().length && !(await this.confirmer('Abandonner cet emplacement ?', `${this.total()} produit(s) scanné(s) ne seront pas enregistrés.`))) return;
    this.emplacement.set(null);
    this.produits.set([]);
    this.resultat.set(null);
  }

  async terminer(): Promise<void> {
    const e = this.emplacement();
    if (!e || !this.produits().length || this.occupe()) return;
    this.occupe.set(true);
    try {
      const produits = [...this.produits()].reverse().map(({ famille, qr, reference, lot, quantite, manuel, doublon }) => ({ famille, qr, reference, lot, quantite, manuel, doublon }));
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

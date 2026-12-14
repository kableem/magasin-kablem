import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AlertController, IonContent, IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { checkmark, closeOutline, cubeOutline, ellipseOutline, locationOutline } from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { EnteteComponent } from '../../composants/entete.component';
import { RetourService } from '../../services/retour.service';
import { nouvelUuid } from '../../services/controles.service';
import { api } from '../../services/config';
import { Couleur, ResultatControle, codeEmplacement, estCodeEmplacement } from '../../services/modeles';

type Mode = 'palette' | 'separee';

interface BobineLue {
  qr: string;
  reference: string;
  lot: string;
  colis: number | null;
  ticket: string | null;
  taille_bobine: 'petite' | 'moyenne' | 'grande';
  sortie_connue: boolean;
  deja_en_wip: string | null;
  niveau_precedent: number | null; // niveau noté au dernier retour de ce colis
}

interface Bobine extends BobineLue {
  niveau: number;
}

// code null : rangement libre (page Règles), le magasinier pose où il veut et scanne l'emplacement
interface Cible {
  code: string | null;
  nom: string | null;
  message: string;
  libre?: boolean;
}

const MAX_PAR_TAILLE = { petite: 6, moyenne: 2, grande: 1 };
const TAILLES = { petite: 'petite', moyenne: 'moyenne', grande: 'grande' };

// Retour WIP P1 (migration 053) : une bobine revient de la production, entamée. Ticket vert, puis son niveau
// (1, 2 ou 3, migration 056 : le magasin ne connaît pas la quantité restante ; le niveau du dernier retour est proposé). Palette : plusieurs bobines d'une seule taille (comme l'import), « Terminer la palette ».
// Bobine séparée : seule. L'application donne l'emplacement WIP P1 (niveau 0 des blocs E, F, G) : on y pose et on
// scanne son étiquette ; seul celui-là est accepté.
@Component({
  selector: 'app-wip',
  standalone: true,
  imports: [FormsModule, IonContent, IonIcon, IonSpinner, ScannerComponent, EnteteComponent],
  template: `
    <app-entete titre="Retour WIP P1" module="WIP P1" retour="/menu" [confirmer]="bobines().length || cible() ? 'Les bobines scannées ne sont pas encore rangées.' : null"></app-entete>
    <ion-content class="ion-padding">
      <div class="modes" role="radiogroup" aria-label="Palette ou bobine séparée">
        <button type="button" role="radio" [attr.aria-checked]="mode() === 'palette'" [class.actif]="mode() === 'palette'" [disabled]="occupeListe()" (click)="mode.set('palette')">
          <ion-icon name="cube-outline"></ion-icon> Palette
        </button>
        <button type="button" role="radio" [attr.aria-checked]="mode() === 'separee'" [class.actif]="mode() === 'separee'" [disabled]="occupeListe()" (click)="mode.set('separee')">
          <ion-icon name="ellipse-outline"></ion-icon> Bobine séparée
        </button>
      </div>

      <app-scanner
        [actif]="!occupe() && !enSaisie()"
        [attendu]="cible() ? 'emplacement' : 'ticket'"
        [consigne]="consigne()"
        [cible]="cible()?.code ?? null"
        [resultat]="resultat()"
        [compteur]="mode() === 'palette' && bobines().length ? bobines().length + ' / ' + maxPalette() : null"
        (lecture)="lire($event)"
      ></app-scanner>

      @if (enSaisie(); as b) {
        <div class="saisie k-carte k-apparait">
          <h2 class="mono">{{ b.reference }}</h2>
          <p class="info">Lot {{ b.lot }}{{ b.colis ? ' · colis ' + b.colis : '' }} · {{ tailles[b.taille_bobine] }} bobine{{ b.sortie_connue ? '' : ' · sortie inconnue de l\\'application' }}</p>
          <p class="k-libelle">Niveau de la bobine</p>
          <div class="niveaux" role="radiogroup" aria-label="Niveau de la bobine">
            @for (n of niveaux; track n) {
              <button type="button" role="radio" [attr.aria-checked]="niveau() === n" [class.actif]="niveau() === n" (click)="niveau.set(n)">
                {{ n }}
                @if (b.niveau_precedent === n) { <small>comme avant</small> }
              </button>
            }
          </div>
          @if (erreur()) {
            <p class="erreur">{{ erreur() }}</p>
          }
          <div class="boutons">
            <button type="button" class="secondaire" (click)="enSaisie.set(null)">Annuler</button>
            <button type="button" class="principal" [disabled]="!niveau()" (click)="validerNiveau()">{{ mode() === 'palette' ? 'Mettre sur la palette' : 'Où la poser ?' }}</button>
          </div>
        </div>
      }

      @if (cible(); as c) {
        <section class="cible k-carte k-apparait">
          <ion-icon name="location-outline"></ion-icon>
          <div>
            @if (c.libre) {
              <small>Rangement libre · place WIP P1 au choix</small>
              <b class="k-etiquette">Niveau 0 · blocs E, F, G</b>
            } @else {
              <small>Posez {{ mode() === 'palette' ? 'la palette' : 'la bobine' }} en</small>
              <b class="k-etiquette">{{ c.nom }}</b>
            }
            <p>{{ c.message }}</p>
          </div>
        </section>
      }

      @if (bobines().length) {
        <section class="liste k-carte">
          <h3>{{ mode() === 'palette' ? 'Palette WIP · ' + tailles[bobines()[0].taille_bobine] + 's bobines' : 'Bobine' }}</h3>
          <ul>
            @for (b of bobines(); track b.qr; let i = $index) {
              <li>
                <span class="produit">
                  <b class="mono">{{ b.reference }}</b>
                  <small class="mono">lot {{ b.lot }}{{ b.colis ? ' · colis ' + b.colis : '' }}</small>
                </span>
                <span class="qte">niveau {{ b.niveau }}</span>
                @if (!cible()) {
                  <button type="button" class="retirer" (click)="retirer(i)" aria-label="Retirer cette bobine"><ion-icon name="close-outline"></ion-icon></button>
                }
              </li>
            }
          </ul>
          @if (mode() === 'palette' && !cible()) {
            <button type="button" class="terminer" [disabled]="occupe()" (click)="terminerPalette()">
              @if (occupe()) {
                <ion-spinner name="dots"></ion-spinner>
              } @else {
                <ion-icon name="checkmark"></ion-icon> Terminer la palette ({{ bobines().length }})
              }
            </button>
          }
          <button type="button" class="abandonner" (click)="abandonner()">Tout annuler (rien n'est enregistré)</button>
        </section>
      } @else if (!enSaisie()) {
        <p class="aide">
          {{ mode() === 'palette'
            ? 'Palette : scannez le ticket vert de chaque bobine et choisissez son niveau (1, 2 ou 3) ; une seule taille par palette, puis « Terminer la palette ».'
            : 'Bobine séparée : scannez son ticket vert et choisissez son niveau (1, 2 ou 3) ; l\\'application dit où la poser.' }}
          Les bobines WIP P1 sortent toujours en premier.
        </p>
      }
    </ion-content>
  `,
  styles: `
    .modes { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 0 0 12px; }
    .modes button { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 52px; font: inherit; font-size: 16px; font-weight: 800; color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .modes button.actif { color: #fff; background: #c77a12; border-color: #c77a12; }
    .modes button:disabled:not(.actif) { opacity: 0.45; }
    .saisie, .liste, .cible { margin-top: 12px; padding: 14px; }
    .saisie { border: 2px solid #c77a12; }
    .saisie h2 { margin: 0; font-size: 20px; color: var(--k-nuit); }
    .info { margin: 4px 0 0; font-size: 14px; color: var(--k-gris); }
    .niveaux { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .niveaux button { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 64px; font: inherit; font-size: 28px; font-weight: 900; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .niveaux button small { font-size: 11px; font-weight: 700; color: var(--k-gris); }
    .niveaux button.actif { color: #fff; background: #c77a12; border-color: #c77a12; }
    .niveaux button.actif small { color: #fff; }
    .principal:disabled { opacity: 0.45; }
    .erreur { margin: 10px 0 0; font-weight: 700; color: var(--k-erreur); }
    .boutons { display: flex; gap: 8px; margin-top: 14px; }
    .boutons button, .terminer { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 52px; font: inherit; font-size: 16px; font-weight: 800; border-radius: 14px; }
    .principal, .terminer { color: #fff; background: var(--k-degrade-nuit); border: 0; }
    .terminer { width: 100%; margin-top: 12px; }
    .secondaire { color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); }
    .cible { display: flex; gap: 12px; border: 2px solid #c77a12; background: #fff6e8; }
    .cible > ion-icon { flex: none; font-size: 34px; color: #c77a12; }
    .cible small { display: block; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--k-gris); }
    .cible .k-etiquette { display: inline-block; margin: 4px 0; font-size: 24px; }
    .cible p { margin: 4px 0 0; font-size: 14px; line-height: 1.4; color: var(--k-gris); }
    .liste h3 { margin: 0 0 6px; font-size: 14px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--k-gris); }
    .liste ul { list-style: none; margin: 0; padding: 0; }
    .liste li { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--k-bord); }
    .produit { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .produit b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--k-nuit); }
    .produit small { color: var(--k-gris); font-size: 12.5px; }
    .qte { font-weight: 800; color: var(--k-nuit); }
    .retirer { display: grid; place-items: center; width: 34px; height: 34px; flex: none; font-size: 20px; color: var(--k-gris); background: var(--k-surface-2); border: 0; border-radius: 50%; }
    .abandonner { width: 100%; margin-top: 10px; padding: 8px; font: inherit; font-size: 13.5px; color: var(--k-gris); background: none; border: 0; }
    .aide { margin: 12px 4px; font-size: 14px; line-height: 1.45; color: var(--k-gris); }
  `,
})
export class WipPage {
  private http = inject(HttpClient);
  private retour = inject(RetourService);
  private alertes = inject(AlertController);

  readonly tailles = TAILLES;
  readonly mode = signal<Mode>('palette');
  readonly bobines = signal<Bobine[]>([]);
  readonly enSaisie = signal<BobineLue | null>(null);
  readonly cible = signal<Cible | null>(null);
  readonly consigne = computed(() => {
    const c = this.cible();
    if (!c) return 'Ticket vert de la bobine';
    return c.libre ? 'Étiquette de la place WIP P1 de votre choix' : `Étiquette de ${c.nom}`;
  });
  readonly resultat = signal<ResultatControle | null>(null);
  readonly occupe = signal(false);
  readonly erreur = signal('');
  readonly niveaux = [1, 2, 3];
  readonly niveau = signal<number | null>(null);
  private envoi = nouvelUuid();

  readonly occupeListe = computed(() => this.bobines().length > 0 || !!this.enSaisie() || !!this.cible());
  readonly maxPalette = computed(() => MAX_PAR_TAILLE[this.bobines()[0]?.taille_bobine ?? 'petite']);

  constructor() {
    addIcons({ checkmark, closeOutline, cubeOutline, ellipseOutline, locationOutline });
  }

  private signaler(couleur: Couleur, titre: string, message: string): void {
    this.resultat.set({
      uuid: '', controle: 'rangement', resultat: couleur, couleur, titre, message, produit: null, quantite_ticket: null, quantite_attendue: null,
      ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
    });
    this.retour.signaler(couleur);
  }

  private messageErreur(err: unknown): string {
    const e = err as HttpErrorResponse;
    return e.status === 0 ? 'Pas de réseau : reconnectez-vous au Wi-Fi puis réessayez.' : (e.error?.message ?? `Erreur ${e.status}`);
  }

  lire(l: Lecture): void {
    if (this.occupe() || this.enSaisie()) return;
    if (this.cible()) {
      if (estCodeEmplacement(l.texte)) void this.ranger(codeEmplacement(l.texte));
      else this.signaler('orange', "Scannez l'emplacement", `Posez d'abord ${this.mode() === 'palette' ? 'la palette' : 'la bobine'} ${this.cible()!.libre ? 'où vous voulez' : 'en ' + this.cible()!.nom} et scannez son étiquette.`);
      return;
    }
    if (estCodeEmplacement(l.texte)) {
      this.signaler('orange', 'Ticket vert attendu', "Scannez d'abord le ticket vert de la bobine : l'application dira où la poser.");
      return;
    }
    void this.lireTicket(l.texte);
  }

  async lireTicket(qr: string): Promise<void> {
    // même étiquette déjà sur la palette : étiquette en double (acceptée en mode test, refusée sinon par le serveur)
    if (this.bobines().some((b) => b.qr === qr) && !(await this.confirmer('Étiquette déjà scannée', 'Cette étiquette est déjà sur la palette. Est-ce une autre bobine avec la même étiquette ?'))) return;
    this.occupe.set(true);
    this.retour.lu();
    try {
      const b = await firstValueFrom(this.http.post<BobineLue>(api('/mobile/wip/lire'), { qr }));
      const premiere = this.bobines()[0];
      if (this.mode() === 'palette' && premiere && premiere.taille_bobine !== b.taille_bobine) {
        this.signaler('rouge', 'Autre taille', `Cette palette porte des ${TAILLES[premiere.taille_bobine]}s bobines ; ${b.reference} est une ${TAILLES[b.taille_bobine]} bobine : faites une autre palette.`);
        return;
      }
      if (this.mode() === 'palette' && this.bobines().length >= this.maxPalette()) {
        this.signaler('rouge', 'Palette pleine', `${this.maxPalette()} ${TAILLES[premiere!.taille_bobine]}s bobines au maximum : touchez « Terminer la palette ».`);
        return;
      }
      this.occupe.set(false);
      if (b.deja_en_wip && !(await this.confirmer('Déjà en WIP P1', `Ce ticket est déjà en WIP P1 (${b.deja_en_wip}). Ajouter quand même ?`))) return;
      this.niveau.set(b.niveau_precedent); // le niveau du dernier retour est proposé
      this.erreur.set('');
      this.enSaisie.set(b);
      this.retour.signaler('vert');
    } catch (err) {
      this.signaler('rouge', 'Bobine refusée', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  private async confirmer(header: string, message: string, oui = 'Ajouter'): Promise<boolean> {
    this.retour.signaler('orange');
    const alerte = await this.alertes.create({ header, message, buttons: [{ text: 'Non', role: 'cancel' }, { text: oui, role: 'confirm' }] });
    await alerte.present();
    return (await alerte.onDidDismiss()).role === 'confirm';
  }

  validerNiveau(): void {
    const b = this.enSaisie();
    const niveau = this.niveau();
    if (!b) return;
    if (!niveau) {
      this.erreur.set('Choisissez le niveau de la bobine (1, 2 ou 3).');
      return;
    }
    this.enSaisie.set(null);
    this.bobines.update((l) => [...l, { ...b, niveau }]);
    if (this.mode() === 'separee') void this.demanderPlace();
    else this.signaler('vert', `${b.reference} sur la palette`, `Niveau ${niveau}. Bobine suivante, ou « Terminer la palette ».`);
  }

  retirer(i: number): void {
    this.bobines.update((l) => l.filter((_, k) => k !== i));
  }

  terminerPalette(): void {
    void this.demanderPlace();
  }

  private corps() {
    return { mode: this.mode(), bobines: this.bobines().map((b) => ({ qr: b.qr, niveau: b.niveau })) };
  }

  async demanderPlace(): Promise<void> {
    this.occupe.set(true);
    try {
      const c = await firstValueFrom(this.http.post<Cible>(api('/mobile/wip/place'), this.corps()));
      this.cible.set(c);
      this.signaler('vert', `Allez en ${c.nom}`, c.message);
    } catch (err) {
      this.signaler('rouge', 'Pas de place', this.messageErreur(err));
      if (this.mode() === 'separee') this.bobines.set([]);
    } finally {
      this.occupe.set(false);
    }
  }

  async ranger(code: string): Promise<void> {
    this.occupe.set(true);
    this.retour.lu();
    try {
      const r = await firstValueFrom(this.http.post<{ message: string }>(api('/mobile/wip/ranger'), { envoi: this.envoi, ...this.corps(), emplacement: code }));
      this.bobines.set([]);
      this.cible.set(null);
      this.envoi = nouvelUuid();
      this.signaler('vert', 'Rangé en WIP P1', r.message);
    } catch (err) {
      const e = err as HttpErrorResponse;
      // une autre place est donnée (mauvaise étiquette, ou place prise entre-temps)
      if (e.status === 409 && e.error?.code) this.cible.set({ code: e.error.code, nom: e.error.nom, message: e.error.message });
      this.signaler('rouge', 'Pas rangé', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  async abandonner(): Promise<void> {
    if (!(await this.confirmer('Tout annuler ?', 'Les bobines scannées ne seront pas rangées.', 'Tout annuler'))) return;
    this.bobines.set([]);
    this.cible.set(null);
    this.enSaisie.set(null);
    this.resultat.set(null);
    this.envoi = nouvelUuid();
  }
}

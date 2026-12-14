import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AlertController, IonContent, IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { checkmark, closeOutline, logOutOutline, trashOutline } from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { EnteteComponent } from '../../composants/entete.component';
import { AuthService } from '../../services/auth.service';
import { RetourService } from '../../services/retour.service';
import { nouvelUuid } from '../../services/controles.service';
import { api } from '../../services/config';
import { Couleur, ResultatControle, codeEmplacement, estCodeEmplacement, lireQuantiteBlanche, ressembleTicket } from '../../services/modeles';

interface Emplacement {
  code: string;
  nom: string;
  deja_comptees: number;
}

interface Bobine {
  qr: string;
  lisible: boolean;
  reference: string | null;
  confection: number | null;
  colis: number | null;
  lot_complet: string | null;
  doublon: boolean;
  reference_blanc: string; // référence du ticket blanc (elle fait foi)
  quantite_blanc: number; // quantité du ticket blanc (elle fait foi)
}

// Bobine en cours : ticket vert lu, on attend la référence puis la quantité du ticket blanc
type EnCours = Omit<Bobine, 'reference_blanc' | 'quantite_blanc'> & { etape: 'reference' | 'quantite'; reference_blanc: string | null };

// Code-barres de la référence du ticket blanc (« P » + code Kablem) ; le code du ticket vert tel quel est aussi accepté
function referenceBlanche(texte: string, verte: string | null): string | null {
  const s = texte.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!s || ressembleTicket(s) || estCodeEmplacement(s)) return null;
  if (verte && s === verte.toUpperCase()) return s;
  return (s.startsWith('P') && s.length > 1 ? s.slice(1).trim() : s) || null;
}

// Inventaire des bobines (migration 054) : 1) l'étiquette de l'emplacement, 2) pour chaque bobine : le ticket vert,
// puis sur le ticket blanc du fournisseur le code-barres de la référence (« P… ») et celui de la quantité (« Q… »)
// (migration 055 : le ticket blanc fait foi ; s'il diffère, le web réimprime un nouveau ticket vert), 3) « Terminer » : les bobines sont notées dans l'inventaire (page Inventaire du web). Le stock ne change pas.
// Tout est gardé : un ticket déjà compté (signalé « doublon »), un QR que l'application ne comprend pas.
@Component({
  selector: 'app-inventaire-bobines',
  standalone: true,
  imports: [IonContent, IonIcon, IonSpinner, ScannerComponent, EnteteComponent],
  template: `
    <app-entete titre="Inventaire bobines" module="Inventaire" [retour]="estCompteInventaire() ? null : '/menu'"
      [confirmer]="bobines().length || enCours() ? 'Les bobines scannées ne sont pas encore notées (touchez « Terminer »).' : null">
      @if (estCompteInventaire()) {
        <button type="button" class="nav-sortir" (click)="auth.deconnexion()" aria-label="Déconnexion">
          <ion-icon name="log-out-outline"></ion-icon><small>Sortir</small>
        </button>
      }
    </app-entete>
    <ion-content class="ion-padding">
      <app-scanner
        [actif]="!occupe()"
        [attendu]="enCours()?.etape ?? 'tout'"
        [consigne]="consigne()"
        [cible]="emplacement()?.code ?? null"
        cibleTexte="Emplacement"
        [resultat]="resultat()"
        [compteur]="bobines().length ? bobines().length + ' bobine' + (bobines().length > 1 ? 's' : '') : null"
        (lecture)="lire($event)"
      ></app-scanner>

      @if (emplacement(); as e) {
        <section class="emplacement k-carte">
          <div class="ligne-titre">
            <span class="k-etiquette">{{ e.nom }}</span>
            <span class="code mono">{{ e.code }}</span>
            @if (e.deja_comptees) {
              <span class="deja">déjà compté : {{ e.deja_comptees }}</span>
            }
          </div>

          @if (enCours(); as c) {
            <div class="en-cours">
              <span class="produit">
                <b class="mono">{{ c.reference ?? 'QR non lu' }}</b>
                <small class="mono">{{ c.lisible ? 'lot ' + c.lot_complet + (c.confection ? ' · ' + c.confection : '') : c.qr.slice(0, 40) }}</small>
              </span>
              <ol class="etapes">
                <li class="fait">Ticket vert</li>
                <li [class.fait]="c.etape === 'quantite'" [class.actuel]="c.etape === 'reference'">Référence du ticket blanc{{ c.reference_blanc ? ' : ' + c.reference_blanc : '' }}</li>
                <li [class.actuel]="c.etape === 'quantite'">Quantité du ticket blanc</li>
              </ol>
              <button type="button" class="abandonner" (click)="annulerEnCours()"><ion-icon name="close-outline"></ion-icon> Annuler cette bobine</button>
            </div>
          }

          @if (parReference().length) {
            <div class="resume">
              @for (r of parReference(); track r.reference) {
                <span class="ref mono">{{ r.reference }} <b>× {{ r.n }}</b></span>
              }
            </div>
            <ul class="liste">
              @for (b of bobines(); track $index; let i = $index) {
                <li [class.signale]="b.doublon || !b.lisible || refCorrigee(b) || qteCorrigee(b)">
                  <span class="produit">
                    <b class="mono">{{ b.reference_blanc }}@if (refCorrigee(b)) { <s class="ancien">{{ b.reference }}</s> }</b>
                    <small class="mono">{{ b.lisible ? 'lot ' + b.lot_complet + (b.colis ? ' · colis ' + b.colis : '') : b.qr.slice(0, 40) }}</small>
                  </span>
                  <span class="qte">{{ b.quantite_blanc }}@if (qteCorrigee(b)) { <s class="ancien">{{ b.confection }}</s> }</span>
                  @if (refCorrigee(b) || qteCorrigee(b)) {
                    <span class="badge">à réimprimer</span>
                  }
                  @if (b.doublon) {
                    <span class="badge">doublon</span>
                  }
                  <button type="button" class="retirer" (click)="retirer(i)" aria-label="Retirer cette bobine"><ion-icon name="close-outline"></ion-icon></button>
                </li>
              }
            </ul>
          } @else if (!enCours()) {
            <p class="vide">Pour chaque bobine : le ticket vert, puis la référence et la quantité du ticket blanc.</p>
          }

          <button type="button" class="terminer" [disabled]="!bobines().length || occupe() || !!enCours()" (click)="terminer()">
            @if (occupe()) {
              <ion-spinner name="dots"></ion-spinner>
            } @else {
              <ion-icon name="checkmark"></ion-icon> Terminer {{ e.nom }} ({{ bobines().length }})
            }
          </button>
          <button type="button" class="abandonner" (click)="abandonner()"><ion-icon name="trash-outline"></ion-icon> Changer d'emplacement (sans noter)</button>
        </section>
      } @else {
        <p class="aide">1. Scannez l'étiquette de l'emplacement · 2. Pour chaque bobine : le ticket vert, puis la référence (P) et la quantité (Q) du ticket blanc · 3. « Terminer ». Les bobines apparaissent dans la page Inventaire du web.</p>
      }
      @if (termines()) {
        <p class="bilan">{{ termines() }} emplacement{{ termines() > 1 ? 's' : '' }} terminé{{ termines() > 1 ? 's' : '' }} · {{ totalNote() }} bobine{{ totalNote() > 1 ? 's' : '' }} notée{{ totalNote() > 1 ? 's' : '' }} depuis l'ouverture de l'écran.</p>
      }
    </ion-content>
  `,
  styles: `
    .nav-sortir { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; width: 58px; height: 54px; margin-right: 6px; padding: 0; font: inherit; color: #fff; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 16px; }
    .nav-sortir ion-icon { font-size: 24px; }
    .nav-sortir small { font-size: 11px; font-weight: 700; }
    .emplacement { margin-top: 12px; padding: 14px; }
    .ligne-titre { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .ligne-titre .k-etiquette { font-size: 20px; }
    .code { color: var(--k-gris); font-size: 14px; }
    .deja { margin-left: auto; font-size: 13px; font-weight: 700; color: #9a5b00; }
    .resume { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 4px; }
    .ref { padding: 4px 10px; font-size: 14px; color: var(--k-nuit); background: var(--k-surface-2); border-radius: 999px; }
    .liste { list-style: none; margin: 8px 0 0; padding: 0; }
    .liste li { display: flex; align-items: center; gap: 8px; padding: 9px 0; border-top: 1px solid var(--k-bord); }
    .liste li.signale { background: #fffaf0; }
    .produit { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .produit b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--k-nuit); }
    .produit small { color: var(--k-gris); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .qte { font-weight: 800; color: var(--k-nuit); }
    .badge { padding: 1px 7px; font-size: 11px; font-weight: 800; color: #9a5b00; background: #fff1d6; border-radius: 999px; }
    .retirer { display: grid; place-items: center; width: 34px; height: 34px; flex: none; font-size: 20px; color: var(--k-gris); background: var(--k-surface-2); border: 0; border-radius: 50%; }
    .vide, .aide { margin: 12px 4px; font-size: 14px; line-height: 1.45; color: var(--k-gris); }
    .terminer { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 54px; margin-top: 14px; font: inherit; font-size: 17px; font-weight: 800; color: #fff; background: var(--k-degrade-nuit); border: 0; border-radius: 14px; }
    .terminer:disabled { opacity: 0.45; }
    .abandonner { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; margin-top: 10px; padding: 8px; font: inherit; font-size: 13.5px; color: var(--k-gris); background: none; border: 0; }
    .en-cours { margin-top: 12px; padding: 10px 12px; background: #eef6ff; border: 1px solid #b9d6f7; border-radius: 12px; }
    .etapes { margin: 8px 0 0; padding-left: 20px; font-size: 13.5px; color: var(--k-gris); }
    .etapes li.fait { color: #1c7c3c; text-decoration: line-through; }
    .etapes li.actuel { font-weight: 800; color: var(--k-nuit); }
    .ancien { margin-left: 6px; font-size: 12px; font-weight: 500; color: #b3261e; }
    .bilan { margin: 14px 4px; font-size: 13.5px; color: var(--k-gris); text-align: center; }
  `,
})
export class InventaireBobinesPage {
  readonly auth = inject(AuthService);
  private http = inject(HttpClient);
  private retour = inject(RetourService);
  private alertes = inject(AlertController);

  readonly emplacement = signal<Emplacement | null>(null);
  readonly bobines = signal<Bobine[]>([]);
  readonly resultat = signal<ResultatControle | null>(null);
  readonly occupe = signal(false);
  readonly enCours = signal<EnCours | null>(null);
  readonly termines = signal(0);
  readonly totalNote = signal(0);
  private envoi = nouvelUuid(); // même identifiant tant que « Terminer » n'a pas réussi (rien en double)

  readonly estCompteInventaire = computed(() => this.auth.session()?.utilisateur.role === 'inventaire');
  readonly consigne = computed(() => {
    const c = this.enCours();
    if (c?.etape === 'reference') return 'Ticket blanc : code-barres de la référence (P)';
    if (c?.etape === 'quantite') return 'Ticket blanc : code-barres de la quantité (Q)';
    return this.emplacement() ? 'Ticket vert de la bobine' : "Étiquette de l'emplacement";
  });
  readonly refCorrigee = (b: Bobine) => !!b.reference && b.reference_blanc !== b.reference;
  readonly qteCorrigee = (b: Bobine) => b.confection !== null && b.quantite_blanc !== b.confection;
  // nombre de bobines par référence (celle du ticket blanc) sur cet emplacement
  readonly parReference = computed(() => {
    const n = new Map<string, number>();
    for (const b of this.bobines()) n.set(b.reference_blanc, (n.get(b.reference_blanc) ?? 0) + 1);
    return [...n].map(([reference, x]) => ({ reference, n: x })).sort((a, b) => b.n - a.n);
  });

  constructor() {
    addIcons({ checkmark, closeOutline, logOutOutline, trashOutline });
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
    if (this.occupe()) return;
    const c = this.enCours();
    if (c) this.lireTicketBlanc(c, l.texte);
    else if (estCodeEmplacement(l.texte)) void this.lireEmplacement(codeEmplacement(l.texte));
    else void this.lireBobine(l.texte);
  }

  // Ticket blanc : d'abord la référence, puis la quantité ; il fait foi
  private lireTicketBlanc(c: EnCours, texte: string): void {
    if (ressembleTicket(texte) || estCodeEmplacement(texte)) {
      this.signaler('orange', 'Ticket blanc attendu', `Finissez d'abord cette bobine : scannez ${c.etape === 'reference' ? 'la référence (P)' : 'la quantité (Q)'} du ticket blanc, ou « Annuler cette bobine ».`);
      return;
    }
    if (c.etape === 'reference') {
      const ref = referenceBlanche(texte, c.reference);
      if (!ref) {
        this.signaler('orange', 'Référence non lue', 'Visez le code-barres de la référence « Part No (P) » du ticket blanc.');
        return;
      }
      this.retour.lu();
      this.enCours.set({ ...c, reference_blanc: ref, etape: 'quantite' });
      if (c.reference && ref !== c.reference) this.signaler('orange', 'Référence différente', `Ticket vert : ${c.reference} · ticket blanc : ${ref}. Le ticket blanc fait foi (ticket vert à réimprimer). Scannez la quantité (Q).`);
      else this.signaler('vert', `Référence ${ref}`, 'Même référence. Scannez maintenant la quantité (Q) du ticket blanc.');
      return;
    }
    const qte = lireQuantiteBlanche(texte);
    if (!qte) {
      this.signaler('orange', 'Quantité non lue', 'Visez le code-barres de la quantité « Quantity (Q) » du ticket blanc.');
      return;
    }
    this.retour.lu();
    const { etape: _etape, ...b } = c;
    const bobine: Bobine = { ...b, reference_blanc: c.reference_blanc!, quantite_blanc: qte };
    this.bobines.update((l) => [bobine, ...l]);
    this.enCours.set(null);
    const ecarts = [this.refCorrigee(bobine) && 'référence', this.qteCorrigee(bobine) && `quantité ${bobine.confection} → ${qte}`].filter(Boolean);
    if (ecarts.length) this.signaler('orange', `${bobine.reference_blanc} : à réimprimer`, `Corrigé d'après le ticket blanc (${ecarts.join(', ')}). Bobine suivante.`);
    else if (bobine.doublon) this.signaler('orange', `${bobine.reference_blanc} : doublon`, 'Ticket déjà compté : gardé et signalé. Bobine suivante.');
    else this.signaler('vert', `${bobine.reference_blanc} · ${qte}`, 'Ticket vert conforme au ticket blanc. Bobine suivante.');
  }

  annulerEnCours(): void {
    this.enCours.set(null);
    this.resultat.set(null);
  }

  async lireEmplacement(code: string): Promise<void> {
    const ici = this.emplacement();
    if (ici?.code === code) return;
    if (ici && this.bobines().length) {
      this.signaler('orange', `${ici.nom} pas terminé`, `Touchez « Terminer » pour ${ici.nom} avant de passer à un autre emplacement.`);
      return;
    }
    this.occupe.set(true);
    this.retour.lu();
    try {
      const e = await firstValueFrom(this.http.get<Emplacement>(api(`/mobile/inventaire-bobines/emplacements/${encodeURIComponent(code)}`)));
      this.emplacement.set(e);
      this.bobines.set([]);
      this.envoi = nouvelUuid();
      this.signaler('vert', `Emplacement ${e.nom}`, e.deja_comptees ? `Déjà ${e.deja_comptees} bobine(s) comptée(s) ici. Scannez les tickets verts.` : 'Scannez maintenant le ticket vert de chaque bobine.');
    } catch (err) {
      this.signaler('rouge', 'Emplacement refusé', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  async lireBobine(qr: string): Promise<void> {
    if (!this.emplacement()) {
      this.signaler('orange', "D'abord l'emplacement", "Scannez d'abord l'étiquette de l'emplacement, puis les bobines.");
      return;
    }
    this.occupe.set(true);
    this.retour.lu();
    try {
      const r = await firstValueFrom(this.http.post<Bobine & { deja: { nom: string; matricule: string | null }[] }>(api('/mobile/inventaire-bobines/lire'), { qr }));
      const ici = this.bobines().some((b) => b.qr === qr);
      const doublon = r.lisible && (ici || r.deja.length > 0);
      this.enCours.set({ qr, lisible: r.lisible, reference: r.reference, confection: r.confection, colis: r.colis, lot_complet: r.lot_complet, doublon, etape: 'reference', reference_blanc: null });
      const suite = ' Scannez maintenant la référence (P) du ticket blanc.';
      if (!r.lisible) this.signaler('orange', 'QR non lu', "L'application ne comprend pas ce QR : il est gardé tel quel." + suite);
      else if (doublon) this.signaler('orange', `${r.reference} : doublon`, `Déjà compté ${ici ? 'sur cet emplacement' : 'en ' + r.deja.map((d) => d.nom).join(', ')}.${suite}`);
      else this.signaler('vert', `${r.reference}`, `Lot ${r.lot_complet}${r.confection ? ' · ' + r.confection : ''}.${suite}`);
    } catch (err) {
      this.signaler('rouge', 'Lecture impossible', this.messageErreur(err));
    } finally {
      this.occupe.set(false);
    }
  }

  retirer(i: number): void {
    this.bobines.update((l) => l.filter((_, k) => k !== i));
  }

  async abandonner(): Promise<void> {
    if (this.bobines().length) {
      const alerte = await this.alertes.create({
        header: 'Changer d\'emplacement ?', message: `${this.bobines().length} bobine(s) scannée(s) ne seront pas notées.`,
        buttons: [{ text: 'Non', role: 'cancel' }, { text: 'Oui', role: 'confirm' }],
      });
      await alerte.present();
      if ((await alerte.onDidDismiss()).role !== 'confirm') return;
    }
    this.emplacement.set(null);
    this.bobines.set([]);
    this.enCours.set(null);
    this.resultat.set(null);
  }

  async terminer(): Promise<void> {
    const e = this.emplacement();
    if (!e || !this.bobines().length || this.occupe()) return;
    this.occupe.set(true);
    try {
      const bobines = [...this.bobines()].reverse().map((b) => ({ qr: b.qr, reference_blanc: b.reference_blanc, quantite_blanc: b.quantite_blanc }));
      const r = await firstValueFrom(this.http.post<{ message: string; total: number }>(api(`/mobile/inventaire-bobines/emplacements/${e.code}`), { envoi: this.envoi, bobines }));
      this.emplacement.set(null);
      this.bobines.set([]);
      this.envoi = nouvelUuid();
      this.termines.update((n) => n + 1);
      this.totalNote.update((n) => n + r.total);
      this.signaler('vert', 'Noté', `${r.message} Scannez l'emplacement suivant.`);
    } catch (err) {
      this.signaler('rouge', 'Pas noté', `${this.messageErreur(err)} Rien n'est perdu : touchez « Terminer » à nouveau.`);
    } finally {
      this.occupe.set(false);
    }
  }
}

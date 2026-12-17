import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { IonContent, IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { alertCircle, checkmarkCircle, closeCircle, createOutline, logOutOutline, pricetagOutline, refreshOutline, searchOutline } from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { EnteteComponent } from '../../composants/entete.component';
import { AuthService } from '../../services/auth.service';
import { RetourService } from '../../services/retour.service';
import { nouvelUuid } from '../../services/controles.service';
import { api } from '../../services/config';

// Correction des tickets (migrations 059 et 060, décision du 2026-12-17) : rôle « Correction des tickets » et
// administrateur. Le magasinier scanne TOUS les produits, même les bons (c'est ainsi que les doublons sont trouvés) :
//   - ticket vu pour la première fois : « Ticket bon » (rien à imprimer) ou « Corriger » ;
//   - DOUBLON (déjà sur un autre produit) : corriger, nouveau lot 2026 9… ;
//   - pas d'étiquette ou QR illisible : « Sans ticket », il tape la référence et la quantité.
// Après « Valider », le N° de suivi s'affiche en gros : il l'écrit au marqueur sur le produit ; le ticket imprimé au
// bureau porte le même N°.
type Etat = 'nouveau' | 'doublon' | 'deja_corrige' | 'incomplet' | 'illisible';
interface TicketLu { reference: string; quantite: number | null; colis: number | null; lot: string; suffixe: string | null; cle: string | null }
interface Lu {
  etat: Etat;
  ticket: TicketLu | null;
  famille?: string | null;
  deja?: { matricule: string | null; date: string; numero_suivi: number | null; type: string };
  meme_produit_possible?: boolean;
}
interface Fait {
  type: 'bon' | 'quantite' | 'nouveau_lot' | 'sans_ticket';
  reference: string; famille: string; quantite: number; lot: string; numero_suivi: number | null; message: string;
}
interface Suggestion { reference: string; famille: string }
type Etape = 'scanner' | 'lecture' | 'decision' | 'meme_produit' | 'corriger' | 'numero';

const FAMILLES: Record<string, string | undefined> = { bobine: 'Bobine', cosse: 'Cosse', connecteur: 'Connecteur' };

@Component({
  selector: 'app-correction-tickets',
  standalone: true,
  imports: [FormsModule, IonContent, IonIcon, IonSpinner, EnteteComponent, ScannerComponent],
  template: `
    <app-entete titre="Correction des tickets" module="Tickets" [retour]="estCompteCorrection() ? null : '/menu'"
      [confirmer]="etape() === 'corriger' ? 'La correction en cours n\\'est pas validée.' : null">
      @if (estCompteCorrection()) {
        <button type="button" class="nav-sortir" (click)="auth.deconnexion()" aria-label="Déconnexion">
          <ion-icon name="log-out-outline"></ion-icon><small>Sortir</small>
        </button>
      }
    </app-entete>
    <ion-content class="ion-padding">
      <app-scanner [fixe]="false" attendu="tout" [actif]="etape() === 'scanner'" consigne="Ticket vert du produit"
        [compteur]="bilan()" (lecture)="lire($event)"></app-scanner>

      @switch (etape()) {
        @case ('scanner') {
          <p class="aide">Scannez <b>chaque produit</b>, même si son ticket est bon : c'est ainsi que les tickets en double sont trouvés.</p>
          <button type="button" class="sans-ticket" (click)="sansTicket()">
            <ion-icon name="pricetag-outline"></ion-icon> Sans ticket (pas d'étiquette)
          </button>
        }

        @case ('lecture') {
          <div class="attente"><ion-spinner name="dots"></ion-spinner> Vérification du ticket…</div>
        }

        @case ('decision') {
          @if (lu(); as l) {
            <section class="carte k-apparait" [attr.data-etat]="l.etat">
              <span class="etat">{{ titreEtat(l) }}</span>
              @if (l.ticket; as t) {
                <b class="mono ref">{{ t.reference }}</b>
                <div class="infos">
                  <span><small>Quantité</small><b>{{ t.quantite ?? '—' }}</b></span>
                  <span><small>Lot</small><b class="mono">{{ t.lot }}</b></span>
                  <span><small>Famille</small><b>{{ familles[l.famille ?? ''] ?? '—' }}</b></span>
                </div>
              }
              <p class="explication">{{ explication(l) }}</p>
            </section>
            @if (l.etat === 'nouveau') {
              <div class="actions">
                <button type="button" class="bon" [disabled]="envoi() || !l.famille" (click)="ticketBon()">
                  <ion-icon name="checkmark-circle"></ion-icon> Ticket bon
                </button>
                <button type="button" class="corriger" [disabled]="envoi()" (click)="ouvrirCorrection()">
                  <ion-icon name="create-outline"></ion-icon> Corriger
                </button>
              </div>
            } @else if (l.etat === 'deja_corrige') {
              <button type="button" class="suivant" (click)="suivant()">Produit suivant</button>
            } @else {
              <button type="button" class="corriger seul" (click)="ouvrirCorrection()">
                <ion-icon name="create-outline"></ion-icon> {{ l.etat === 'illisible' ? 'Taper la référence et la quantité' : 'Corriger : nouveau ticket' }}
              </button>
            }
            <button type="button" class="annuler" (click)="suivant()">Annuler, scanner un autre produit</button>
          }
        }

        @case ('meme_produit') {
          <section class="carte k-apparait" data-etat="question">
            <span class="etat">Vous venez de scanner ce ticket</span>
            <b class="mono ref">{{ lu()?.ticket?.reference }}</b>
            <p class="explication">C'est le <b>même produit</b> que tout à l'heure, ou un <b>autre produit</b> avec le même ticket ?</p>
          </section>
          <div class="actions">
            <button type="button" class="bon" (click)="memeProduit()">Même produit</button>
            <button type="button" class="corriger" (click)="autreProduit()">Autre produit</button>
          </div>
        }

        @case ('corriger') {
          <form class="carte formulaire k-apparait" (ngSubmit)="valider()">
            <span class="etat">{{ lu() ? 'Corriger le ticket' : 'Produit sans ticket' }}</span>
            <label class="k-libelle" for="ref">Référence</label>
            <div class="champ">
              <ion-icon name="search-outline"></ion-icon>
              <input id="ref" name="reference" class="mono" autocomplete="off" autocapitalize="characters" spellcheck="false"
                placeholder="Tapez la référence" [ngModel]="reference()" (ngModelChange)="taperReference($event)" />
            </div>
            @if (suggestions().length) {
              <div class="suggestions" role="listbox" aria-label="Articles du magasin">
                @for (s of suggestions(); track s.reference) {
                  <button type="button" role="option" (click)="choisir(s)"><b class="mono">{{ s.reference }}</b><small>{{ familles[s.famille] ?? '' }}</small></button>
                }
              </div>
            } @else if (familleChoisie()) {
              <p class="famille"><ion-icon name="checkmark-circle"></ion-icon>{{ familles[familleChoisie()!] }} du magasin</p>
            } @else if (reference().trim().length >= 2 && rechercheFaite()) {
              <p class="absente"><ion-icon name="alert-circle"></ion-icon>Référence absente des Articles : vérifiez-la.</p>
            }

            <label class="k-libelle" for="qte">Vraie quantité</label>
            <input id="qte" name="quantite" class="quantite mono" type="number" inputmode="numeric" min="1" step="1"
              placeholder="ex. 1700" [ngModel]="quantite()" (ngModelChange)="quantite.set($event)" />

            <p class="lot-info" [class.meme]="memeLot()">
              {{ memeLot() ? 'Même lot ' + lu()!.ticket!.lot + ' : seule la quantité change.' : 'Nouveau ticket : nouveau lot Kab-lem 2026 9…' }}
            </p>
            @if (erreur()) {
              <p class="erreur"><ion-icon name="alert-circle"></ion-icon>{{ erreur() }}</p>
            }
            <button type="submit" class="valider" [disabled]="envoi() || !pret()">
              @if (envoi()) { <ion-spinner name="dots"></ion-spinner> } @else { Valider }
            </button>
            <button type="button" class="annuler" (click)="suivant()">Annuler</button>
          </form>
        }

        @case ('numero') {
          @if (fait(); as f) {
            <section class="numero k-apparait">
              <small>Écrivez au marqueur sur le produit</small>
              <strong>N° {{ f.numero_suivi }}</strong>
              <p><b class="mono">{{ f.reference }}</b> · {{ f.quantite }} · lot <span class="mono">{{ f.lot }}</span></p>
              <p class="note">Le ticket N° {{ f.numero_suivi }} sera imprimé au bureau : collez-le sur ce produit et arrachez l'ancien.</p>
            </section>
            <button type="button" class="suivant" (click)="suivant()">C'est écrit : produit suivant</button>
          }
        }
      }

      @if (erreur() && etape() !== 'corriger') {
        <p class="erreur"><ion-icon name="alert-circle"></ion-icon>{{ erreur() }}</p>
      }
    </ion-content>
  `,
  styles: `
    .nav-sortir { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; width: 58px; height: 54px; margin-right: 6px; padding: 0; font: inherit; color: #fff; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 16px; }
    .nav-sortir ion-icon { font-size: 24px; }
    .nav-sortir small { font-size: 11px; font-weight: 700; }
    .aide { margin: 12px 4px; font-size: 14px; line-height: 1.45; color: var(--k-gris); }
    .attente { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 18px; color: var(--k-gris); }
    .carte { position: relative; margin-top: 12px; padding: 14px 16px 14px 20px; background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 18px; box-shadow: var(--k-ombre); overflow: hidden; }
    .carte::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 7px; background: #1c7c3c; }
    .carte[data-etat='doublon']::before, .carte[data-etat='illisible']::before { background: var(--k-rouge); }
    .carte[data-etat='incomplet']::before, .carte[data-etat='question']::before { background: #c26a00; }
    .carte[data-etat='deja_corrige']::before { background: #1a5bb5; }
    .etat { display: block; font-size: 13px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.04em; color: #1c7c3c; }
    .carte[data-etat='doublon'] .etat, .carte[data-etat='illisible'] .etat { color: var(--k-rouge); font-size: 17px; }
    .carte[data-etat='incomplet'] .etat, .carte[data-etat='question'] .etat { color: #9a5b00; }
    .carte[data-etat='deja_corrige'] .etat { color: #1a5bb5; }
    .formulaire .etat { color: var(--k-nuit); }
    .ref { display: block; margin-top: 6px; font-size: 21px; color: var(--k-nuit); word-break: break-all; }
    .infos { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 10px; }
    .infos span { display: flex; flex-direction: column; padding: 8px; background: var(--k-surface-2); border-radius: 10px; }
    .infos small { font-size: 11.5px; color: var(--k-gris); }
    .infos b { font-size: 15px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .explication { margin: 10px 0 0; font-size: 14.5px; line-height: 1.45; color: var(--k-nuit); }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 14px; }
    .actions button, .corriger.seul, .suivant, .valider, .sans-ticket { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 58px; font: inherit; font-size: 17px; font-weight: 900; border: 0; border-radius: 16px; }
    .actions button ion-icon, .corriger.seul ion-icon, .sans-ticket ion-icon { font-size: 22px; }
    .bon { color: #fff; background: #1c7c3c; }
    .corriger { color: #fff; background: #c26a00; }
    .corriger.seul { width: 100%; margin-top: 14px; }
    button:disabled { opacity: 0.45; }
    .suivant, .valider { width: 100%; margin-top: 14px; color: #fff; background: var(--k-degrade-nuit); }
    .sans-ticket { width: 100%; margin-top: 4px; color: var(--k-marine); background: #fff; border: 2px dashed var(--k-marine); }
    .annuler { display: block; width: 100%; margin-top: 10px; padding: 10px; font: inherit; font-size: 14px; color: var(--k-gris); background: none; border: 0; }
    .champ { display: flex; align-items: center; gap: 8px; padding: 0 12px; min-height: 52px; background: var(--k-surface-2); border: 2px solid var(--k-bord); border-radius: 14px; }
    .champ ion-icon { font-size: 20px; color: var(--k-gris); }
    .champ input { flex: 1; min-width: 0; font-size: 18px; background: none; border: 0; outline: none; }
    .quantite { width: 100%; min-height: 56px; padding: 0 14px; font-size: 24px; font-weight: 800; background: var(--k-surface-2); border: 2px solid var(--k-bord); border-radius: 14px; outline: none; }
    .suggestions { display: flex; flex-direction: column; margin-top: 6px; border: 1px solid var(--k-bord); border-radius: 12px; overflow: hidden; }
    .suggestions button { display: flex; justify-content: space-between; align-items: center; padding: 12px; font: inherit; text-align: left; background: #fff; border: 0; border-bottom: 1px solid var(--k-bord); }
    .suggestions small { color: var(--k-gris); }
    .famille, .absente { display: flex; align-items: center; gap: 6px; margin: 8px 2px 0; font-size: 14px; font-weight: 700; color: #1c7c3c; }
    .absente { color: var(--k-rouge); }
    .lot-info { margin: 12px 0 0; padding: 10px 12px; font-size: 14px; font-weight: 700; color: #9a5b00; background: #fff4e0; border-radius: 12px; }
    .lot-info.meme { color: #1a5bb5; background: #e7f0fc; }
    .erreur { display: flex; align-items: flex-start; gap: 6px; margin: 12px 2px 0; font-size: 14.5px; font-weight: 700; color: var(--k-rouge); }
    .erreur ion-icon { flex: none; font-size: 20px; }
    .numero { margin-top: 14px; padding: 22px 16px; text-align: center; color: #fff; background: var(--k-degrade-nuit); border-radius: 22px; }
    .numero small { font-size: 15px; font-weight: 700; opacity: 0.85; }
    .numero strong { display: block; margin: 6px 0; font-size: 72px; line-height: 1; font-weight: 900; letter-spacing: 0.02em; }
    .numero p { margin: 8px 0 0; font-size: 15px; }
    .numero .note { font-size: 13.5px; opacity: 0.85; }
  `,
})
export class CorrectionTicketsPage {
  readonly auth = inject(AuthService);
  private http = inject(HttpClient);
  private retour = inject(RetourService);
  readonly familles = FAMILLES;
  readonly estCompteCorrection = computed(() => this.auth.session()?.utilisateur.role === 'correction_tickets');

  readonly etape = signal<Etape>('scanner');
  readonly lu = signal<Lu | null>(null); // null : produit sans ticket
  private qr = '';
  readonly fait = signal<Fait | null>(null);
  readonly envoi = signal(false);
  readonly erreur = signal('');
  // « Valider » : le même identifiant tant que la validation n'a pas réussi (renvoi sans 2e numéro)
  private idEnvoi = nouvelUuid();

  // formulaire « Corriger » / « Sans ticket »
  readonly reference = signal('');
  readonly quantite = signal<number | null>(null);
  readonly suggestions = signal<Suggestion[]>([]);
  readonly familleChoisie = signal<string | null>(null);
  readonly rechercheFaite = signal(false);
  private attente: ReturnType<typeof setTimeout> | undefined;

  // ce téléphone, depuis l'ouverture de la page
  readonly nbBons = signal(0);
  readonly nbTickets = signal(0);
  readonly bilan = computed(() => {
    const n = this.nbBons() + this.nbTickets();
    return n ? `${n} produit${n > 1 ? 's' : ''} · ${this.nbTickets()} à imprimer` : null;
  });

  // même lot : ticket unique, même référence, seule la quantité change
  readonly memeLot = computed(() => {
    const l = this.lu();
    return !!l && l.etat === 'nouveau' && !!l.ticket && this.reference().trim().toUpperCase().replace(/\s+/g, ' ') === l.ticket.reference;
  });
  readonly pret = computed(() => this.reference().trim().length >= 2 && Number.isInteger(Number(this.quantite())) && Number(this.quantite()) > 0);

  constructor() {
    addIcons({ alertCircle, checkmarkCircle, closeCircle, createOutline, logOutOutline, pricetagOutline, refreshOutline, searchOutline });
  }

  titreEtat(l: Lu): string {
    return {
      nouveau: 'Ticket vu pour la première fois',
      doublon: 'DOUBLON',
      deja_corrige: 'Ticket déjà corrigé',
      incomplet: 'Ticket incomplet',
      illisible: 'QR illisible',
    }[l.etat];
  }

  explication(l: Lu): string {
    const d = l.deja;
    const quand = d ? `${d.date.slice(8, 10)}/${d.date.slice(5, 7)} à ${d.date.slice(11, 16)}` : '';
    switch (l.etat) {
      case 'nouveau':
        return l.famille ? 'Si la référence et la quantité sont justes : « Ticket bon ». Sinon : « Corriger ».'
          : "Cette référence n'est pas dans les Articles : corrigez la référence.";
      case 'doublon':
        return `Ce ticket est déjà sur un autre produit (scanné par ${d?.matricule ?? '?'} le ${quand}). Ce produit doit recevoir un nouveau ticket.`;
      case 'deja_corrige':
        return `Ticket fait par Kab-lem${d?.numero_suivi ? ' (N° ' + d.numero_suivi + ')' : ''} : rien à faire.`;
      case 'incomplet':
        return "Ce ticket n'a pas de n° de colis : il ne peut pas être unique. Ce produit doit recevoir un nouveau ticket.";
      case 'illisible':
        return 'Le QR ne se lit pas : tapez la référence et la quantité, un nouveau ticket sera fait.';
    }
  }

  async lire(l: Lecture): Promise<void> {
    if (this.etape() !== 'scanner') return;
    const qr = l.texte.trim();
    if (!qr) return;
    this.erreur.set('');
    this.etape.set('lecture');
    try {
      const r = await firstValueFrom(this.http.post<Lu>(api('/mobile/correction-tickets/lire'), { qr }));
      this.qr = qr;
      this.lu.set(r);
      this.idEnvoi = nouvelUuid();
      this.retour.signaler(r.etat === 'nouveau' || r.etat === 'deja_corrige' ? 'vert' : r.etat === 'incomplet' ? 'orange' : 'rouge');
      this.etape.set(r.etat === 'doublon' && r.meme_produit_possible ? 'meme_produit' : 'decision');
    } catch (e) {
      this.erreur.set(this.messageErreur(e));
      this.retour.signaler('rouge');
      this.etape.set('scanner');
    }
  }

  async ticketBon(): Promise<void> {
    await this.envoyer({ action: 'bon', qr: this.qr });
  }

  ouvrirCorrection(): void {
    const t = this.lu()?.ticket;
    this.reference.set(t?.reference ?? '');
    this.familleChoisie.set(t ? this.lu()?.famille ?? null : null);
    this.quantite.set(null); // le magasinier tape toujours la vraie quantité
    this.suggestions.set([]);
    this.rechercheFaite.set(!!t);
    this.erreur.set('');
    this.etape.set('corriger');
  }

  sansTicket(): void {
    this.lu.set(null);
    this.qr = '';
    this.idEnvoi = nouvelUuid();
    this.ouvrirCorrection();
  }

  // même produit rescanné par erreur : rien n'est noté
  memeProduit(): void {
    this.retour.lu();
    this.suivant();
  }

  autreProduit(): void {
    this.etape.set('decision');
  }

  taperReference(texte: string): void {
    this.reference.set(String(texte ?? '').toUpperCase());
    this.familleChoisie.set(null);
    this.rechercheFaite.set(false);
    clearTimeout(this.attente);
    const q = this.reference().trim();
    if (q.length < 2) return this.suggestions.set([]);
    this.attente = setTimeout(async () => {
      try {
        const l = await firstValueFrom(this.http.get<Suggestion[]>(api('/mobile/correction-tickets/references'), { params: { q } }));
        if (this.reference().trim() !== q) return;
        const exacte = l.find((x) => x.reference === q.replace(/\s+/g, ' '));
        if (exacte) return this.choisir(exacte);
        this.suggestions.set(l);
      } catch {
        this.suggestions.set([]);
      } finally {
        this.rechercheFaite.set(true);
      }
    }, 250);
  }

  choisir(s: Suggestion): void {
    clearTimeout(this.attente);
    this.reference.set(s.reference);
    this.familleChoisie.set(s.famille);
    this.suggestions.set([]);
  }

  async valider(): Promise<void> {
    if (!this.pret()) return;
    await this.envoyer({
      action: this.lu() ? 'corriger' : 'sans_ticket',
      qr: this.qr || undefined,
      reference: this.reference().trim(),
      quantite: Number(this.quantite()),
    });
  }

  private async envoyer(corps: Record<string, unknown>): Promise<void> {
    if (this.envoi()) return;
    this.envoi.set(true);
    this.erreur.set('');
    try {
      const r = await firstValueFrom(this.http.post<Fait>(api('/mobile/correction-tickets/valider'), { envoi: this.idEnvoi, ...corps }));
      this.idEnvoi = nouvelUuid();
      this.retour.signaler('vert');
      if (r.type === 'bon') {
        this.nbBons.update((n) => n + 1);
        this.suivant();
      } else {
        this.nbTickets.update((n) => n + 1);
        this.fait.set(r);
        this.etape.set('numero');
      }
    } catch (e) {
      const err = e as HttpErrorResponse;
      this.erreur.set(this.messageErreur(e));
      this.retour.signaler('rouge');
      // refus du serveur (doublon validé ailleurs, ticket déjà corrigé) : nouvel envoi ; coupure réseau : on garde le même
      if (err.status && err.status < 500) this.idEnvoi = nouvelUuid();
      if (err.status === 409 && corps['action'] === 'bon') this.etape.set('scanner');
    } finally {
      this.envoi.set(false);
    }
  }

  suivant(): void {
    clearTimeout(this.attente);
    this.lu.set(null);
    this.fait.set(null);
    this.qr = '';
    this.reference.set('');
    this.quantite.set(null);
    this.suggestions.set([]);
    this.familleChoisie.set(null);
    this.erreur.set('');
    this.etape.set('scanner');
  }

  private messageErreur(err: unknown): string {
    const e = err as HttpErrorResponse;
    return e.status === 0 ? 'Pas de réseau : reconnectez-vous au Wi-Fi puis réessayez.' : (e.error?.message ?? `Erreur ${e.status}`);
  }
}

import { EmplPipe, NumerosPipe } from './empl.pipe';
import { Component, ElementRef, OnDestroy, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { IonIcon, IonSpinner } from '@ionic/angular/standalone';
import { BrowserMultiFormatOneDReader, BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { addIcons } from 'ionicons';
import { CameraService } from '../services/camera.service';
import { ResultatControle, estCodeEmplacement, estQrArticle, lireQuantiteBlanche, ressembleTicket } from '../services/modeles';
import { ResultatComponent } from './resultat.component';
import {
  cameraOutline, refreshOutline, flashlight, flashlightOutline, closeOutline, scanOutline, arrowDown, checkmark, alert, close,
  chevronDown, chevronUp, arrowForward, eyeOffOutline,
} from 'ionicons/icons';

export interface Lecture {
  texte: string;
  manuel: boolean; // toujours false : tout se scanne à la caméra (champ gardé pour le journal)
}

// Règle générale du scan, pour tous les écrans : le scan passe avant tout.
//  - Le viseur reste en haut de l'écran (il ne descend jamais quand une liste s'allonge).
//  - La caméra reste ouverte d'une étape à l'autre (CameraService) : pendant la vérification
//    par le serveur, la lecture est seulement suspendue.
//  - Après chaque QR lu, courte pause (PAUSE_MS) pour passer au QR suivant ; le QR doit rester
//    stable quelques lectures. Le QR qui vient d'être lu n'est pas relu tant qu'il reste devant
//    la caméra : pour le relire (après une erreur), on l'écarte puis on le représente.
//  - Seul le QR dont le centre est dans le cadre est accepté (un voisin sur la planche est ignoré).
//  - Le résultat s'affiche dans une bande sous le viseur (touchez-la pour le détail), avec un éclair
//    de couleur, un son et une vibration : on peut scanner le produit suivant tout de suite.
const PAUSE_MS = 700;
const OUVERTURE_MS = 500;
const LECTURES_STABLES = 2;
const ABSENCES_RELECTURE = 6; // images sans ce QR (≈ 0,7 s) avant de pouvoir le relire
const RELECTURE_MIN_MS = 2000;
const CADRE = 0.64; // côté du cadre carré, en fraction de la hauteur du viseur
const INTERVALLE_MS = 120;
const COTE_MAX = 900; // image réduite à 900 px pour un décodage rapide
const RESULTAT_FRAIS_MS = 2500;

// Zone du cadre dans l'image de la caméra (pixels de la vidéo)
interface Zone { x: number; y: number; l: number; h: number }
interface Trouve { texte: string; cx: number; cy: number }
const dansZone = (z: Zone, x: number, y: number) => x >= z.x && x <= z.x + z.l && y >= z.y && y <= z.y + z.h;

// Lecteur QR natif du téléphone (Android / Chrome) : rapide et donne la position de chaque QR
interface DetecteurNatif {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string; boundingBox: DOMRectReadOnly }[]>;
  dataMatrix?: boolean; // le lecteur natif lit aussi les DataMatrix (sinon zxing les cherche)
}
let natifPartage: Promise<DetecteurNatif | null> | null = null;
let natifBarresPartage: Promise<DetecteurNatif | null> | null = null;
// barres = true : aussi les codes-barres linéaires (ticket blanc du fournisseur, étiquette Odette : Code 39 / 128)
function detecteurNatif(barres = false): Promise<DetecteurNatif | null> {
  const creer = async () => {
    try {
      const BD = (window as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): DetecteurNatif; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
      if (!BD) return null;
      const dispo = await BD.getSupportedFormats();
      // QR et DataMatrix (étiquettes « ACCETTATO / Codice » de l'autre application du magasin : même contenu qu'un ticket vert)
      const formats = (barres ? ['code_39', 'code_128', 'qr_code', 'data_matrix'] : ['qr_code', 'data_matrix']).filter((f) => dispo.includes(f));
      if (!formats.includes('qr_code') || (barres && !formats.some((f) => f.startsWith('code_')))) return null;
      return Object.assign(new BD({ formats }), { dataMatrix: formats.includes('data_matrix') });
    } catch {
      return null;
    }
  };
  if (barres) return (natifBarresPartage ??= creer());
  return (natifPartage ??= creer());
}

// Scan d'un QR avec la caméra arrière du téléphone (pas de saisie au clavier : tout se scanne).
// actif = false : lecture suspendue (vérification en cours), la caméra reste ouverte.
// cible : emplacement où aller, affiché en grand sur le viseur ; compteur : avancement (ex. « 3/6 »).
// resultat : dernier résultat, affiché sous le viseur ; fixe = viseur collé en haut de l'écran.
@Component({
  selector: 'app-scanner',
  standalone: true,
  imports: [EmplPipe, NumerosPipe, IonIcon, IonSpinner, ResultatComponent],
  host: { '[class.fixe]': 'fixe()' },
  template: `
    @if (vue() === 'ferme') {
      <!-- Scanner masqué : l'écran entier est libre pour lire les informations ; un toucher le rouvre -->
      <div class="replie k-apparait">
        <button type="button" class="replie-ouvrir" (click)="ouvrir('camera')" aria-label="Rouvrir le scanner">
          <span class="replie-icone"><ion-icon name="scan-outline"></ion-icon></span>
          <span class="replie-texte">
            <b>{{ consigne() }}</b>
            <small>Scanner masqué · touchez pour scanner</small>
          </span>
          @if (cible()) {
            <span class="k-etiquette replie-cible">{{ cible() | empl }}</span>
          }
          @if (compteur()) {
            <span class="compteur petit">{{ compteur() }}</span>
          }
        </button>
      </div>
    } @else {
      <!-- Barre du scanner : l'état de la caméra (tout se scanne à la caméra), et Masquer pour voir tout l'écran -->
      <div class="barre">
        <div class="etat-camera" [attr.data-etat]="erreur() ? 'erreur' : demarrage() ? 'ouverture' : !actif() ? 'verif' : 'prete'" role="status">
          <span class="voyant"></span>
          <ion-icon name="camera-outline"></ion-icon>
          <span class="etat-texte">{{ erreur() ? 'Caméra indisponible' : demarrage() ? 'Ouverture de la caméra…' : !actif() ? 'Vérification…' : (attendu() === 'quantite' || attendu() === 'reference') ? 'Caméra prête : visez le code-barres' : 'Caméra prête : visez le QR' }}</span>
        </div>
        <button type="button" class="masquer" (click)="masquer()" aria-label="Masquer le scanner pour voir tout l'écran">
          <ion-icon name="eye-off-outline"></ion-icon> Masquer
        </button>
      </div>
    }

    @if (vue() === 'camera') {
      <div class="viseur"[attr.data-couleur]="frais() ? resultat()?.couleur : null" [class.suspendu]="!actif()">
        <video #video playsinline muted></video>

        @if (!erreur() && !demarrage()) {
          <div class="cadre" [class.pause]="attente()" [class.large]="barres()">
            <i class="coin hg"></i><i class="coin hd"></i><i class="coin bg"></i><i class="coin bd"></i>
            @if (actif() && !attente()) {
              <span class="laser"></span>
            }
          </div>
        }
        @if (demarrage()) {
          <div class="info"><ion-spinner name="crescent"></ion-spinner><span>Ouverture de la caméra…</span></div>
        }
        @if (erreur(); as e) {
          <div class="info erreur">
            <span class="bulle"><ion-icon name="camera-outline"></ion-icon></span>
            <span>{{ e }}</span>
            <button type="button" class="reessayer" (click)="reessayer()"><ion-icon name="refresh-outline"></ion-icon> Réessayer</button>
          </div>
        }

        <div class="haut">
          <span class="consigne"><ion-icon name="scan-outline"></ion-icon><span>{{ consigne() }}</span></span>
          @if (compteur()) {
            <span class="compteur">{{ compteur() }}</span>
          }
        </div>

        @if (!actif()) {
          <div class="verif"><ion-spinner name="dots"></ion-spinner></div>
        }
        @if (indice(); as i) {
          <div class="indice"><ion-icon name="arrow-down"></ion-icon>{{ i }}</div>
        }

        <div class="bas">
          @if (cible()) {
            <span class="cible"><small>{{ cibleTexte() }}</small><span class="k-etiquette">{{ cible() | empl }}</span></span>
          }
          <span class="outils">
            @if (torche() !== null) {
              <button type="button" class="rond" [class.allumee]="torche()" (click)="basculerTorche()" aria-label="Lampe">
                <ion-icon [name]="torche() ? 'flashlight' : 'flashlight-outline'"></ion-icon>
              </button>
            }
          </span>
        </div>
      </div>
    }

    @if (resultat(); as r) {
      @if (eclair()) {
        <div class="eclair" [attr.data-couleur]="r.couleur"></div>
      }
      <button type="button" class="bande k-apparait" [attr.data-couleur]="r.couleur" (click)="detail.set(!detail())" [attr.aria-expanded]="detail()">
        <span class="icone"><ion-icon [name]="icone()"></ion-icon></span>
        <span class="texte">
          <b>{{ r.titre }}</b>
          <small [class.entier]="detail()">{{ r.message | numeros }}</small>
        </span>
        @if (codeResultat()) {
          <span class="k-etiquette">{{ codeResultat() | empl }}</span>
        }
        <ion-icon class="ouvrir" [name]="detail() ? 'chevron-up' : 'chevron-down'"></ion-icon>
      </button>
      @if (detail()) {
        <app-resultat class="detail" [r]="r" [compact]="true"></app-resultat>
      }
    }
  `,
  styles: `
    :host { display: block; }
    :host(.fixe) { position: sticky; top: 0; z-index: 20; padding-bottom: 10px; background: var(--k-fond); box-shadow: 0 -16px 0 var(--k-fond); }
    .viseur { position: relative; overflow: hidden; width: 100%; aspect-ratio: 4 / 3; max-height: 38vh; margin: 0 auto; background: radial-gradient(circle at 50% 40%, #13296b, #050d22 75%); border-radius: 24px; box-shadow: var(--k-ombre-forte), inset 0 0 0 0 transparent; transition: box-shadow 0.2s; }
    .viseur[data-couleur='vert'] { box-shadow: 0 0 0 5px var(--k-vert), var(--k-ombre-forte); }
    .viseur[data-couleur='orange'] { box-shadow: 0 0 0 5px var(--k-orange), var(--k-ombre-forte); }
    .viseur[data-couleur='rouge'] { box-shadow: 0 0 0 5px var(--k-erreur), var(--k-ombre-forte); }
    video { width: 100%; height: 100%; object-fit: cover; }
    .suspendu video { filter: brightness(0.55); }
    .cadre { position: absolute; top: 50%; left: 50%; height: 64%; aspect-ratio: 1; transform: translate(-50%, -50%); border-radius: 16px; box-shadow: 0 0 0 999px rgba(5, 13, 34, 0.42); transition: opacity 0.2s; }
    .cadre.pause { opacity: 0.55; }
    /* code-barres du ticket blanc (long) : bande large, ligne rouge fixe au milieu */
    .cadre.large { width: 94%; height: 36%; aspect-ratio: auto; }
    .cadre.large .laser { left: 3%; right: 3%; top: calc(50% - 1.5px); animation: none; }
    .coin { position: absolute; width: 30px; height: 30px; border: 5px solid #fff; filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.4)); }
    .hg { top: -2px; left: -2px; border-right: 0; border-bottom: 0; border-radius: 16px 0 0 0; }
    .hd { top: -2px; right: -2px; border-left: 0; border-bottom: 0; border-radius: 0 16px 0 0; }
    .bg { bottom: -2px; left: -2px; border-right: 0; border-top: 0; border-radius: 0 0 0 16px; }
    .bd { bottom: -2px; right: -2px; border-left: 0; border-top: 0; border-radius: 0 0 16px 0; }
    .laser { position: absolute; left: 8%; right: 8%; height: 3px; border-radius: 3px; background: var(--k-rouge); box-shadow: 0 0 14px 3px rgba(224, 34, 34, 0.75); animation: balaye 1.8s ease-in-out infinite; }
    @keyframes balaye { 0%, 100% { top: 10%; } 50% { top: 88%; } }
    .info { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; color: #fff; text-align: center; font-size: 15px; line-height: 1.4; }
    .bulle { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; background: rgba(255, 255, 255, 0.12); }
    .bulle ion-icon { font-size: 28px; color: var(--k-jaune); }
    .haut { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; align-items: flex-start; gap: 8px; }
    .consigne { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; padding: 7px 13px; font-size: 14.5px; font-weight: 700; color: #fff; background: rgba(6, 22, 58, 0.72); backdrop-filter: blur(8px); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 999px; }
    .consigne span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .consigne ion-icon { flex: none; font-size: 17px; color: #ff6b62; }
    .compteur { flex: none; padding: 3px 12px; font-size: 22px; font-weight: 900; line-height: 1.25; color: var(--k-nuit); background: #fff; border-radius: 999px; box-shadow: 0 6px 14px -6px rgba(0, 0, 0, 0.5); }
    .verif { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); display: grid; place-items: center; width: 64px; height: 64px; color: #fff; background: rgba(6, 22, 58, 0.7); border-radius: 50%; }
    .verif ion-spinner { width: 34px; height: 34px; color: #fff; }
    .indice { position: absolute; left: 10px; right: 10px; bottom: 66px; display: flex; align-items: center; gap: 8px; padding: 9px 13px; font-size: 14px; font-weight: 700; line-height: 1.3; color: #111; background: var(--k-jaune); border-radius: 14px; box-shadow: 0 8px 18px -8px rgba(0, 0, 0, 0.6); animation: k-apparait 0.2s ease-out both; }
    .indice ion-icon { flex: none; font-size: 19px; }
    .bas { position: absolute; left: 10px; right: 10px; bottom: 10px; display: flex; align-items: flex-end; gap: 8px; }
    .cible { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px 6px 6px; background: rgba(6, 22, 58, 0.72); backdrop-filter: blur(8px); border-radius: 14px; }
    .cible small { padding-left: 4px; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #cfd6ee; }
    .cible .k-etiquette { font-size: 30px; line-height: 1.05; padding: 2px 14px; border-left-width: 7px; }
    .outils { margin-left: auto; display: flex; gap: 8px; }
    .rond { display: grid; place-items: center; width: 48px; height: 48px; color: #fff; font-size: 22px; background: rgba(6, 22, 58, 0.72); border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 50%; }
    .rond.allumee { color: #111; background: var(--k-jaune); }

    .bande { --c: var(--k-vert); --fond-c: var(--k-vert-clair); display: flex; align-items: center; gap: 10px; width: 100%; margin-top: 10px; padding: 9px 12px 9px 9px; font: inherit; text-align: left; color: var(--k-texte); background: var(--fond-c); border: 0; border-left: 6px solid var(--c); border-radius: 16px; box-shadow: var(--k-ombre); }
    .bande[data-couleur='orange'] { --c: var(--k-orange); --fond-c: var(--k-orange-clair); }
    .bande[data-couleur='rouge'] { --c: var(--k-erreur); --fond-c: var(--k-erreur-clair); }
    .bande .icone { display: grid; place-items: center; flex: none; width: 38px; height: 38px; color: #fff; font-size: 22px; background: var(--c); border-radius: 50%; }
    .bande .texte { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .bande b { font-size: 16px; font-weight: 800; line-height: 1.2; color: var(--k-nuit); }
    .bande small { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 13.5px; line-height: 1.3; color: var(--k-texte); }
    .bande small.entier { display: block; }
    .bande .k-etiquette { flex: none; font-size: 20px; padding: 2px 10px; }
    .bande .ouvrir { flex: none; font-size: 18px; color: var(--k-gris); }
    .detail { display: block; margin-top: 8px; }
    .eclair { position: fixed; inset: 0; z-index: 9999; pointer-events: none; animation: eclair 0.6s ease-out forwards; }
    .eclair[data-couleur='vert'] { background: var(--k-vert); }
    .eclair[data-couleur='orange'] { background: var(--k-orange); }
    .eclair[data-couleur='rouge'] { background: var(--k-erreur); }
    @keyframes eclair { 0% { opacity: 0.5; } 100% { opacity: 0; } }

    /* Barre du scanner : état de la caméra, et Masquer */
    .barre { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    .etat-camera { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 16px; font-size: 14.5px; font-weight: 700; color: var(--k-nuit); background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 999px; box-shadow: var(--k-ombre); }
    .etat-camera ion-icon { flex: none; font-size: 19px; color: var(--k-marine); }
    .etat-texte { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .voyant { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--k-vert); box-shadow: 0 0 0 4px rgba(19, 138, 75, 0.18); animation: voyant 1.6s ease-in-out infinite; }
    .etat-camera[data-etat='ouverture'] .voyant, .etat-camera[data-etat='verif'] .voyant { background: var(--k-orange); box-shadow: 0 0 0 4px rgba(217, 122, 0, 0.18); }
    .etat-camera[data-etat='erreur'] { color: var(--k-erreur); }
    .etat-camera[data-etat='erreur'] .voyant { background: var(--k-erreur); box-shadow: 0 0 0 4px rgba(212, 32, 32, 0.18); animation: none; }
    @keyframes voyant { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
    .reessayer { display: inline-flex; align-items: center; gap: 6px; min-height: 48px; padding: 0 22px; font: inherit; font-size: 15px; font-weight: 800; color: var(--k-nuit); background: #fff; border: 0; border-radius: 999px; }
    .reessayer ion-icon { font-size: 19px; }
    .masquer { flex: none; display: flex; align-items: center; gap: 6px; min-height: 48px; padding: 0 16px; font: inherit; font-size: 14.5px; font-weight: 700; color: var(--k-marine); background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 999px; box-shadow: var(--k-ombre); }
    .masquer ion-icon { font-size: 19px; }

    /* Scanner masqué : une seule barre, touchez pour rouvrir */
    .replie { display: flex; align-items: stretch; gap: 8px; }
    .replie-ouvrir { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 8px 12px 8px 8px; font: inherit; text-align: left; color: #fff; background: linear-gradient(135deg, #13296b, var(--k-nuit)); border: 0; border-radius: 18px; box-shadow: var(--k-ombre-forte); }
    .replie-icone { flex: none; display: grid; place-items: center; width: 44px; height: 44px; font-size: 24px; color: #fff; background: var(--k-rouge); border-radius: 50%; animation: pouls 2s ease-in-out infinite; }
    @keyframes pouls { 0%, 100% { box-shadow: 0 0 0 0 rgba(224, 34, 34, 0.55); } 50% { box-shadow: 0 0 0 7px rgba(224, 34, 34, 0); } }
    .replie-texte { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .replie-texte b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; }
    .replie-texte small { font-size: 12.5px; color: #cfd6ee; }
    .replie-cible { flex: none; font-size: 20px; padding: 2px 10px; }
    .compteur.petit { font-size: 16px; padding: 2px 10px; }


    /* Détail du résultat : il défile dans sa zone, sans cacher la page */
    :host(.fixe) .detail { max-height: 46vh; overflow-y: auto; overscroll-behavior: contain; border-radius: 16px; }
  `,
})
export class ScannerComponent implements OnDestroy {
  private camera = inject(CameraService);
  private hote = inject(ElementRef<HTMLElement>);

  readonly actif = input(true);
  readonly consigne = input('Visez le QR code');
  // Ce que l'on attend : un ticket produit, une étiquette d'emplacement, n'importe quel QR,
  // ou la quantité du ticket blanc du fournisseur (bobines : code-barres linéaire « Quantity (Q) »),
  // ou sa référence (code-barres « Part No (P) », inventaire des bobines)
  readonly attendu = input<'ticket' | 'emplacement' | 'quantite' | 'reference' | 'tout'>('tout');
  readonly cible = input<string | null>(null);
  // QR qui ne porte que cette référence accepté comme ticket (bobine WIP P1, règle « WIP : référence seulement »)
  readonly referenceAcceptee = input<string | null>(null);
  readonly cibleTexte = input('Allez en');
  readonly compteur = input<string | null>(null);
  readonly resultat = input<ResultatControle | null>(null);
  readonly fixe = input(true);
  readonly lecture = output<Lecture>();
  // code-barres linéaire attendu (ticket blanc) : cadre en bande large
  readonly barres = computed(() => this.attendu() === 'quantite' || this.attendu() === 'reference');

  private video = viewChild<ElementRef<HTMLVideoElement>>('video');
  // QR et DataMatrix (étiquettes « ACCETTATO / Codice »)
  private lecteur = new BrowserMultiFormatReader(new Map<DecodeHintType, unknown>([
    [DecodeHintType.TRY_HARDER, true],
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX]],
  ]));
  private natif: DetecteurNatif | null = null;
  // codes-barres linéaires (ticket blanc) : lecteur natif, sinon zxing
  private lecteurBarres = new BrowserMultiFormatOneDReader(new Map<DecodeHintType, unknown>([
    [DecodeHintType.TRY_HARDER, true],
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_39, BarcodeFormat.CODE_128]],
  ]));
  private natifBarres: DetecteurNatif | null = null;
  private tour = 0;
  private analyseEnCours = false;
  private flux: MediaStream | null = null;
  private branche = false; // ce scanner utilise la caméra partagée
  private detruit = false;
  private boucle: ReturnType<typeof setTimeout> | undefined;
  private toile = document.createElement('canvas');
  private finAttente = 0;
  private candidat = { texte: '', n: 0, date: 0 };
  private dejaSignale = 0;
  private minuterieIndice: ReturnType<typeof setTimeout> | undefined;
  private minuterieAttente: ReturnType<typeof setTimeout> | undefined;
  private minuterieFrais: ReturnType<typeof setTimeout> | undefined;
  private readonly visibilite = () => {
    if (!document.hidden && this.branche) void this.brancherVideo();
  };

  readonly demarrage = signal(false);
  readonly erreur = signal<string | null>(null);
  // camera = viseur ouvert ; ferme = scanner masqué (caméra rendue), tout l'écran est libre
  readonly vue = signal<'camera' | 'ferme'>('camera');
  readonly torche = signal<boolean | null>(null); // null = pas de lampe sur cet appareil
  readonly indice = signal<string | null>(null); // mauvais QR visé : on continue de scanner
  readonly attente = signal(false); // courte pause après un QR lu
  readonly frais = signal(false); // résultat qui vient d'arriver : viseur entouré de sa couleur
  readonly eclair = signal(false);
  readonly detail = signal(false);

  readonly icone = computed(() => ({ vert: 'checkmark', orange: 'alert', rouge: 'close' })[this.resultat()?.couleur ?? 'vert']);
  // Emplacement à montrer dans la bande du résultat : rangé en, ou prévu (un seul)
  readonly codeResultat = computed(() => {
    const r = this.resultat();
    if (!r) return null;
    if (r.resultat === 'bon_emplacement' || r.resultat === 'deplace') return r.emplacement_scanne;
    // Ranger le magasin refusé : le produit n'a pas bougé (aucun emplacement à montrer)
    if (r.controle === 'ranger') return null;
    const prevus = r.emplacements_prevus.filter((e) => e.code);
    return prevus.length === 1 ? prevus[0].code : null;
  });

  constructor() {
    addIcons({ cameraOutline, refreshOutline, flashlight, flashlightOutline, closeOutline, scanOutline, arrowDown, checkmark, alert, close, chevronDown, chevronUp, arrowForward, eyeOffOutline });
    effect(() => {
      const camera = this.vue() === 'camera';
      untracked(() => (camera ? void this.brancher() : this.debrancher()));
    });
    // Nouveau résultat : éclair plein écran et viseur entouré de sa couleur un instant
    effect(() => {
      const r = this.resultat();
      untracked(() => {
        this.detail.set(false);
        clearTimeout(this.minuterieFrais);
        if (!r) {
          this.frais.set(false);
          return;
        }
        this.frais.set(true);
        this.eclair.set(true);
        setTimeout(() => this.eclair.set(false), 600);
        this.minuterieFrais = setTimeout(() => this.frais.set(false), RESULTAT_FRAIS_MS);
      });
    });
    document.addEventListener('visibilitychange', this.visibilite);
  }

  ngOnDestroy(): void {
    this.detruit = true;
    document.removeEventListener('visibilitychange', this.visibilite);
    clearTimeout(this.minuterieIndice);
    clearTimeout(this.minuterieAttente);
    clearTimeout(this.minuterieFrais);
    this.debrancher();
  }

  ouvrir(v: 'camera'): void {
    this.vue.set(v);
  }

  // Caméra refusée ou en panne : nouvel essai (après avoir autorisé la caméra dans le navigateur)
  reessayer(): void {
    this.erreur.set(null);
    this.debrancher();
    void this.brancher();
  }

  // Masquer : la caméra est rendue et tout l'écran est libre ; le détail du dernier résultat s'ouvre pour le lire
  masquer(): void {
    this.vue.set('ferme');
    if (this.resultat()) this.detail.set(true);
  }

  async basculerTorche(): Promise<void> {
    try {
      const allumer = !this.torche();
      if (await this.camera.allumerTorche(allumer)) this.torche.set(allumer);
    } catch {
      this.torche.set(null);
    }
  }

  // Le scanner s'affiche : il prend la caméra partagée (déjà ouverte si l'étape d'avant scannait)
  private async brancher(): Promise<void> {
    if (this.branche) return;
    this.branche = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.erreur.set("Caméra indisponible : l'application doit être ouverte en HTTPS (adresse https://…). Appelez le chef.");
      this.branche = false;
      return;
    }
    const chaude = this.camera.dernier.date > 0;
    this.demarrage.set(true);
    try {
      this.flux = await this.camera.prendre();
      if (this.detruit || this.vue() !== 'camera') return;
      await this.brancherVideo();
      this.natif ??= await detecteurNatif();
      this.natifBarres ??= await detecteurNatif(true);
      // pas de lecture tout de suite : le QR de l'étape d'avant est peut-être encore devant la caméra
      this.pause(chaude ? Math.max(0, this.camera.dernier.date + PAUSE_MS - Date.now()) : OUVERTURE_MS);
      clearTimeout(this.boucle);
      this.analyser();
    } catch (e) {
      this.branche = false;
      this.flux = null;
      const nom = (e as Error)?.name;
      this.erreur.set(
        nom === 'NotAllowedError'
          ? 'Accès à la caméra refusé : autorisez la caméra pour ce site dans le navigateur, puis touchez « Réessayer ».'
          : "Impossible d'ouvrir la caméra : fermez les autres applications qui l'utilisent, puis touchez « Réessayer »."
      );
    } finally {
      this.demarrage.set(false);
      if (this.detruit && this.branche) this.debrancher();
    }
  }

  // Branche le flux sur la vidéo (rouvert par le service si le téléphone s'était mis en veille)
  private async brancherVideo(): Promise<void> {
    if (document.hidden) return;
    this.flux = await this.camera.ouvrir();
    await new Promise((r) => setTimeout(r)); // la vidéo apparaît après le rendu (scanner rouvert)
    const video = this.video()?.nativeElement;
    if (!video || this.detruit) return;
    if (video.srcObject !== this.flux) video.srcObject = this.flux;
    await video.play().catch(() => {});
    const capacites = (this.flux.getVideoTracks()[0]?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
    this.torche.set(capacites.torch ? this.camera.torche : null);
    this.erreur.set(null);
  }

  private debrancher(): void {
    clearTimeout(this.boucle);
    const video = this.video()?.nativeElement;
    if (video) video.srcObject = null;
    if (this.branche) this.camera.rendre();
    this.branche = false;
    this.flux = null;
    this.torche.set(null);
  }

  private pause(ms: number): void {
    this.finAttente = Date.now() + ms;
    this.candidat = { texte: '', n: 0, date: 0 };
    clearTimeout(this.minuterieAttente);
    this.attente.set(ms > 0);
    if (ms > 0) this.minuterieAttente = setTimeout(() => this.attente.set(false), ms);
  }

  // Une image toutes les INTERVALLE_MS, seulement quand ce scanner est à l'écran et attend un QR
  private analyser = (): void => {
    if (!this.branche) return;
    this.boucle = setTimeout(this.analyser, INTERVALLE_MS);
    const video = this.video()?.nativeElement;
    if (this.analyseEnCours || !video || video.readyState < 2 || !this.actif() || Date.now() < this.finAttente) return;
    if (document.hidden || this.hote.nativeElement.closest('.ion-page-hidden')) return;
    this.analyseEnCours = true;
    this.lireCadre(video)
      .then((texte) => this.branche && this.actif() && Date.now() >= this.finAttente && this.vu(texte))
      .finally(() => (this.analyseEnCours = false));
  };

  // Zone affichée dans le cadre (carré centré), en pixels de la vidéo (vidéo en « object-fit: cover »)
  private zoneCadre(video: HTMLVideoElement): Zone | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const ew = video.clientWidth;
    const eh = video.clientHeight;
    if (!vw || !vh || !ew || !eh) return null;
    const echelle = Math.max(ew / vw, eh / vh);
    if (this.barres()) {
      // bande large (code-barres) : 94 % de la largeur, 36 % de la hauteur du viseur
      const l = (ew * 0.94) / echelle;
      const h = (eh * 0.36) / echelle;
      return { x: (vw - l) / 2, y: (vh - h) / 2, l, h };
    }
    const cote = (eh * CADRE) / echelle;
    return { x: (vw - cote) / 2, y: (vh - cote) / 2, l: cote, h: cote };
  }

  // Texte du QR visé, ou null : seul un QR dont le centre est dans le cadre est accepté
  private async lireCadre(video: HTMLVideoElement): Promise<string | null> {
    const zone = this.zoneCadre(video);
    if (!zone) return null;
    const barres = this.barres();
    const natif = barres ? this.natifBarres : this.natif;
    // 1. Lecteur natif : tous les QR de l'image avec leur position, on garde celui du cadre le plus proche du centre
    if (natif) {
      try {
        const codes = await natif.detect(video);
        const cx = zone.x + zone.l / 2;
        const cy = zone.y + zone.h / 2;
        const vus = codes
          .map((c) => ({ texte: c.rawValue.trim(), x: c.boundingBox.x + c.boundingBox.width / 2, y: c.boundingBox.y + c.boundingBox.height / 2 }))
          .filter((c) => c.texte);
        const choix = vus
          .filter((c) => dansZone(zone, c.x, c.y))
          .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
        if (choix) return choix.texte;
        if (vus.length) this.horsCadre(vus[0].texte);
        // Téléphone dont le lecteur natif ne lit pas les DataMatrix (étiquettes « ACCETTATO / Codice ») :
        // rien trouvé, zxing (QR + DataMatrix) cherche à son tour. Constaté le 2026-12-14 (FASCT50IDH-HSBK, BLO14V872-534-501).
        if (barres || natif.dataMatrix || vus.length) return null;
      } catch {
        // lecteur natif en panne : zxing prend le relais
        if (barres) this.natifBarres = null;
        else this.natif = null;
      }
    }
    // 2. zxing sur le cadre seul (un voisin hors du cadre ne gêne pas)
    const r = this.decoder(video, zone, barres);
    if (r) return r.texte;
    // 3. Une image sur deux : zxing sur l'image entière (QR plus grand que le cadre, ou un peu décentré),
    //    accepté seulement si le centre du QR est dans le cadre (code-barres, souvent plus large que le cadre : à chaque image)
    if (++this.tour % 2 === 0 || barres) {
      const e = this.decoder(video, { x: 0, y: 0, l: video.videoWidth, h: video.videoHeight }, barres);
      if (e && dansZone(zone, e.cx, e.cy)) return e.texte;
      if (e) this.horsCadre(e.texte);
    }
    return null;
  }

  // Décode une zone de l'image de la caméra ; renvoie le texte et le centre du QR (pixels de la vidéo)
  private decoder(video: HTMLVideoElement, z: Zone, barres = false): Trouve | null {
    // code-barres : pleine résolution (barres fines d'une référence longue), sinon image réduite (plus rapide)
    const k = barres ? 1 : Math.min(1, COTE_MAX / Math.max(z.l, z.h));
    const toile = this.toile;
    toile.width = Math.max(1, Math.round(z.l * k));
    toile.height = Math.max(1, Math.round(z.h * k));
    const ctx = toile.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, z.x, z.y, z.l, z.h, 0, 0, toile.width, toile.height);
    try {
      const r = (barres ? this.lecteurBarres : this.lecteur).decodeFromCanvas(toile);
      const texte = r.getText().trim();
      if (!texte) return null;
      const pts = r.getResultPoints() ?? [];
      const moy = (f: (p: (typeof pts)[number]) => number, defaut: number) =>
        pts.length ? pts.reduce((s, p) => s + f(p), 0) / pts.length : defaut;
      return { texte, cx: z.x + moy((p) => p.getX(), toile.width / 2) / k, cy: z.y + moy((p) => p.getY(), toile.height / 2) / k };
    } catch {
      return null; // pas de QR lisible dans cette zone
    }
  }

  // Image analysée : le QR qui vient d'être lu, toujours devant la caméra, n'est pas relu
  private vu(texte: string | null): void {
    const d = this.camera.dernier;
    if (texte && texte === d.texte && (this.camera.absences < ABSENCES_RELECTURE || Date.now() - d.date < RELECTURE_MIN_MS)) {
      this.camera.absences = 0;
      if (this.dejaSignale !== d.date) {
        this.dejaSignale = d.date;
        this.montrerIndice('Déjà lu : présentez le QR suivant', false);
      }
      return;
    }
    this.camera.absences++;
    if (texte) this.traiter(texte);
  }

  private traiter(texte: string): void {
    const maintenant = Date.now();
    // QR tenu stable : le même texte plusieurs lectures d'affilée (un QR vu au passage est ignoré)
    if (texte === this.candidat.texte && maintenant - this.candidat.date < 1000) this.candidat.n++;
    else this.candidat = { texte, n: 1, date: maintenant };
    this.candidat.date = maintenant;
    if (this.candidat.n < LECTURES_STABLES) return;
    this.candidat = { texte: '', n: 0, date: 0 };
    this.camera.dernier = { texte, date: maintenant };
    this.camera.absences = 0;
    this.pause(PAUSE_MS);
    // Mauvais QR (ex. le QR « Codice Articolo » du haut du ticket) : consigne, et on continue
    const conseil = this.conseil(texte);
    if (conseil) {
      this.montrerIndice(conseil, true);
      return;
    }
    this.indice.set(null);
    this.lecture.emit({ texte, manuel: false });
  }

  private conseil(texte: string): string | null {
    const ref = this.referenceAcceptee();
    if (this.attendu() === 'ticket' && ref && texte.trim().toUpperCase().replace(/\s+/g, ' ') === ref.toUpperCase()) return null;
    if (this.attendu() === 'ticket' && estCodeEmplacement(texte)) return "Étiquette d'emplacement lue : scannez maintenant le ticket vert du produit";
    if (this.attendu() === 'ticket' && estQrArticle(texte)) return 'QR du haut lu : visez le QR du bas du ticket (avec le lot)';
    if (this.attendu() === 'ticket' && !ressembleTicket(texte)) return "Ce n'est pas un ticket produit : visez le QR du bas du ticket vert";
    if (this.attendu() === 'emplacement' && ressembleTicket(texte)) return "C'est un ticket produit : visez l'étiquette de l'emplacement";
    if (this.attendu() === 'quantite' && ressembleTicket(texte)) return 'Ticket vert déjà lu : visez le code-barres « Quantity (Q) » du ticket blanc';
    if (this.attendu() === 'quantite' && !lireQuantiteBlanche(texte)) return "Ce n'est pas la quantité : visez le code-barres sous « Quantity (Q) » du ticket blanc";
    if (this.attendu() === 'reference' && ressembleTicket(texte)) return 'Ticket vert déjà lu : visez le code-barres de la référence « Part No (P) » du ticket blanc';
    if (this.attendu() === 'reference' && lireQuantiteBlanche(texte) && !/^P/i.test(texte)) return "C'est la quantité : visez le code-barres de la référence « Part No (P) » du ticket blanc";
    return null;
  }

  // QR vu mais hors du cadre : on le dit, sans le lire (souvent l'étiquette voisine)
  private horsCadre(texte: string): void {
    if (this.indice()) return;
    const court = texte.length > 14 ? texte.slice(0, 12) + '…' : texte;
    this.indice.set(`${court} vu à côté du cadre : centrez le QR visé`);
    clearTimeout(this.minuterieIndice);
    this.minuterieIndice = setTimeout(() => this.indice.set(null), 1500);
  }

  private montrerIndice(texte: string, vibrer: boolean): void {
    this.indice.set(texte);
    if (vibrer) {
      try {
        navigator.vibrate?.([40, 60, 40]);
      } catch {}
    }
    clearTimeout(this.minuterieIndice);
    this.minuterieIndice = setTimeout(() => this.indice.set(null), 2500);
  }
}

import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { IonContent, IonIcon, IonSpinner, ViewWillEnter, ViewWillLeave } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import {
  logOutOutline, searchOutline, closeCircle, flagOutline, sendOutline, refreshOutline, timeOutline, cubeOutline, checkmarkCircle,
  closeCircleOutline, alertCircle, chatbubbleOutline, hourglassOutline, ellipsisHorizontalCircleOutline, add, remove,
  createOutline, qrCodeOutline, flash, addCircle,
} from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { AuthService } from '../../services/auth.service';
import { DemandesService } from '../../services/demandes.service';
import { RetourService } from '../../services/retour.service';
import { DemandeMateriel, Destination, LIBELLES_DEMANDE, LIBELLES_ROLES, ReferenceDemandable, estQrArticle, nombre } from '../../services/modeles';

// Destinations du filiste : les lignes de production seulement
const DESTINATIONS_FILISTE: Destination[] = ['P1', 'P2', 'P3'];

const CLE_DESTINATION = 'kablem_filiste_destination';
const CLE_MODE_REF = 'kablem_filiste_mode_reference';
const lireModeRef = (): 'ecrire' | 'scanner' => {
  try {
    return localStorage.getItem(CLE_MODE_REF) === 'scanner' ? 'scanner' : 'ecrire';
  } catch {
    return 'ecrire';
  }
};
const lireDestination = (): Destination | null => {
  try {
    const d = localStorage.getItem(CLE_DESTINATION) as Destination | null;
    return d && DESTINATIONS_FILISTE.includes(d) ? d : null;
  } catch {
    return null;
  }
};

// Filiste (migration 048) : sa seule page. Il demande du matériel au magasin (référence, pièces, destination) et
// suit ses demandes : en attente → en préparation → servie (ou refusée, avec le motif). Une demande en attente s'annule.
@Component({
  selector: 'app-demande',
  standalone: true,
  imports: [FormsModule, DatePipe, IonContent, IonIcon, IonSpinner, ScannerComponent],
  template: `
    <ion-content [fullscreen]="true">
      <section class="hero">
        <div class="barre">
          <span class="logo"><img src="assets/logo-kablem.png" alt="Kab-lem" /></span>
          <button type="button" class="sortir" (click)="auth.deconnexion()" aria-label="Déconnexion">
            <ion-icon name="log-out-outline"></ion-icon>
          </button>
        </div>
        @if (auth.session(); as s) {
          <p class="salut">{{ salutation }}</p>
          <h1><span class="mono">{{ s.utilisateur.matricule }}</span></h1>
          <span class="role">{{ roles[s.utilisateur.role] }}</span>
        }
        <p class="titre-hero">Demande de matériel au magasin</p>
      </section>

      <form class="carte formulaire k-apparait" (ngSubmit)="envoyer()">
        <h2>Nouvelle demande</h2>

        <label class="k-libelle" for="ref">Référence</label>
        <!-- au choix : écrire la référence, ou scanner le QR de la référence (jamais le ticket vert) -->
        <div class="saisie-ref" role="radiogroup" aria-label="Comment donner la référence">
          <button type="button" role="radio" [attr.aria-checked]="modeRef() === 'ecrire'" [class.actif]="modeRef() === 'ecrire'" (click)="modeRef.set('ecrire')">
            <ion-icon name="create-outline"></ion-icon> Écrire
          </button>
          <button type="button" role="radio" [attr.aria-checked]="modeRef() === 'scanner'" [class.actif]="modeRef() === 'scanner'" (click)="modeRef.set('scanner')">
            <ion-icon name="qr-code-outline"></ion-icon> Scanner le QR
          </button>
        </div>
        @if (modeRef() === 'scanner') {
          <app-scanner [fixe]="false" attendu="tout" consigne="QR de la référence" (lecture)="lireQr($event)"></app-scanner>
        }
        <div class="champ-ref" [class.rempli]="!!reference">
          <ion-icon name="search-outline"></ion-icon>
          <input id="ref" name="reference" class="mono" autocomplete="off" autocapitalize="characters" spellcheck="false"
            placeholder="Tapez la référence" [ngModel]="reference" (ngModelChange)="taper($event)" />
          @if (reference) {
            <button type="button" class="effacer" (click)="taper('')" aria-label="Effacer"><ion-icon name="close-circle"></ion-icon></button>
          }
        </div>
        @if (suggestions().length) {
          <!-- aide à la saisie : les articles du magasin (jamais le stock) -->
          <div class="suggestions" role="listbox" aria-label="Articles du magasin">
            @for (s of suggestions(); track s.reference) {
              <button type="button" role="option" (click)="choisir(s)">
                <b class="mono">{{ s.reference }}</b>
                <small>{{ familles[s.famille] ?? '' }}</small>
              </button>
            }
          </div>
        } @else if (choisie(); as c) {
          <p class="stock-ref"><ion-icon name="cube-outline"></ion-icon>{{ familles[c.famille] ?? 'Article' }} du magasin</p>
        } @else if (reference && rechercheFaite()) {
          <p class="aucune">Référence absente des articles du magasin : vous pouvez quand même envoyer la demande.</p>
        }

        <label class="k-libelle">Quantité</label>
        <div class="quantite">
          <button type="button" [disabled]="quantite() <= 1" (click)="quantite.set(quantite() - 1)" aria-label="Moins"><ion-icon name="remove"></ion-icon></button>
          <output class="valeur" aria-live="polite" aria-label="Quantité">{{ quantite() }}</output>
          <button type="button" (click)="quantite.set(quantite() + 1)" aria-label="Plus"><ion-icon name="add"></ion-icon></button>
        </div>

        <!-- plusieurs articles dans une demande : on ajoute, puis on envoie tout ensemble -->
        <button type="button" class="ajouter" [disabled]="reference.trim().length < 2" (click)="ajouter()">
          <ion-icon name="add-circle"></ion-icon> Ajouter à la demande
        </button>
        @if (panier().length) {
          <div class="panier k-apparait">
            <span class="panier-titre">Articles de la demande <b>{{ panier().length }}</b></span>
            @for (a of panier(); track a.reference) {
              <div class="article">
                <b class="mono">{{ a.reference }}</b>
                <span class="article-qte">
                  <button type="button" [disabled]="a.quantite <= 1" (click)="changerQuantite(a.reference, -1)" aria-label="Moins"><ion-icon name="remove"></ion-icon></button>
                  <output>{{ a.quantite }}</output>
                  <button type="button" (click)="changerQuantite(a.reference, 1)" aria-label="Plus"><ion-icon name="add"></ion-icon></button>
                </span>
                <button type="button" class="retirer" (click)="retirerArticle(a.reference)" aria-label="Retirer cet article"><ion-icon name="close-circle"></ion-icon></button>
              </div>
            }
          </div>
        }

        <label class="k-libelle">Destination</label>
        <div class="destinations" role="radiogroup" aria-label="Destination">
          @for (d of destinations; track d) {
            <button type="button" role="radio" [attr.aria-checked]="destination() === d" [class.actif]="destination() === d" (click)="destination.set(d)">
              <ion-icon name="flag-outline"></ion-icon>{{ d }}
            </button>
          }
        </div>


        <!-- urgence : la demande passe en premier pour le magasin -->
        <button type="button" class="urgence" role="switch" [attr.aria-checked]="urgente()" [class.actif]="urgente()" (click)="urgente.set(!urgente())">
          <span class="interrupteur"><i></i></span>
          <span class="urgence-texte"><b>Urgent</b><small>{{ urgente() ? 'Le magasin la voit en premier, en rouge' : 'Touchez si la production attend' }}</small></span>
          <ion-icon name="flash"></ion-icon>
        </button>

        @if (erreur()) {
          <p class="erreur k-apparait"><ion-icon name="alert-circle"></ion-icon>{{ erreur() }}</p>
        }
        @if (message()) {
          <p class="envoye k-apparait"><ion-icon name="checkmark-circle"></ion-icon>{{ message() }}</p>
        }
        <button type="submit" class="envoyer" [disabled]="envoi() || !pret()">
          @if (envoi()) {
            <ion-spinner name="dots"></ion-spinner>
          } @else {
            <ion-icon name="send-outline"></ion-icon> Envoyer la demande{{ nbArticles() > 1 ? ' (' + nbArticles() + ' articles)' : '' }}
          }
        </button>
      </form>

      <section class="mes-demandes">
        <div class="tete-liste">
          <h2>Mes demandes</h2>
          <button type="button" class="actualiser" [disabled]="chargement()" (click)="charger()" aria-label="Actualiser">
            <ion-icon name="refresh-outline" [class.tourne]="chargement()"></ion-icon>
          </button>
        </div>
        @if (enCours() > 0) {
          <p class="resume">{{ enCours() }} demande{{ enCours() > 1 ? 's' : '' }} en cours au magasin</p>
        }
        @for (g of groupes(); track g.groupe) {
          <article class="demande k-apparait" [attr.data-statut]="g.statut">
            <div class="ligne1">
              <b>Demande · {{ g.destination }}@if (g.urgente) { <span class="badge-urgent">URGENT</span> }</b>
              <span class="statut"><ion-icon [name]="icone(g.statut)"></ion-icon>{{ g.lignes.length > 1 ? g.lignes.length + ' articles' : libelles[g.statut] }}</span>
            </div>
            <div class="cases">
              <span class="case"><small>Date</small><b>{{ g.date_demande | date: 'dd/MM/yyyy' }}</b></span>
              <span class="case heure"><small>Heure</small><b>{{ g.date_demande | date: 'HH:mm' }}</b></span>
              <span class="case"><small>Matricule</small><b class="mono">{{ g.matricule ?? '—' }}</b></span>
            </div>
            <ul class="articles">
              @for (d of g.lignes; track d.id) {
                <li [attr.data-statut]="d.statut">
                  <span class="a-ref"><b class="mono">{{ d.reference }}</b><small>Quantité : {{ d.quantite ?? '—' }}</small></span>
                  <span class="a-etat">{{ libelles[d.statut] }}</span>
                  @switch (d.statut) {
                    @case ('servie') { <small class="a-info">Sortie par {{ d.magasinier_matricule ?? '—' }}{{ d.date_fin ? ' le ' + (d.date_fin | date: 'dd/MM à HH:mm') : '' }}</small> }
                    @case ('en_preparation') { <small class="a-info">Préparée par {{ d.magasinier_matricule ?? '—' }}</small> }
                    @case ('refusee') { <small class="a-info motif">Refusée{{ d.magasinier_matricule ? ' par ' + d.magasinier_matricule : '' }} : {{ d.motif_refus }}</small> }
                  }
                </li>
              }
            </ul>
            @if (g.enAttente) {
              @if (annulation() === g.groupe) {
                <div class="confirmer">
                  <span>Annuler cette demande ?{{ g.lignes.length > 1 ? ' (les articles pas encore pris par le magasin)' : '' }}</span>
                  <button type="button" class="non" (click)="annulation.set(null)">Non</button>
                  <button type="button" class="oui" (click)="annuler(g.groupe)">Oui, annuler</button>
                </div>
              } @else {
                <button type="button" class="annuler" (click)="annulation.set(g.groupe)">Annuler la demande</button>
              }
            }
          </article>
        } @empty {
          @if (!chargement()) {
            <p class="vide">Aucune demande pour le moment.</p>
          }
        }
      </section>
      <p class="signature">Kab-lem Tunisia · Menzel Jemil</p>
    </ion-content>
  `,
  styles: `
    .hero { position: relative; padding: calc(14px + var(--ion-safe-area-top, 0px)) 20px 26px; color: #fff; background: linear-gradient(150deg, #13296b, var(--k-nuit) 70%); border-radius: 0 0 30px 30px; box-shadow: var(--k-ombre-forte); }
    .barre { display: flex; align-items: center; justify-content: space-between; }
    .logo { display: inline-flex; padding: 6px 12px; background: #fff; border-radius: 12px; }
    .logo img { height: 26px; }
    .sortir { display: grid; place-items: center; width: 46px; height: 46px; font-size: 22px; color: #fff; background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 50%; }
    .salut { margin: 18px 0 0; font-size: 15px; color: #cfd6ee; }
    h1 { margin: 2px 0 0; font-size: 30px; font-weight: 900; }
    .role { display: inline-block; margin-top: 6px; padding: 2px 12px; font-size: 13px; font-weight: 700; background: rgba(255, 255, 255, 0.14); border-radius: 999px; }
    .titre-hero { margin: 14px 0 0; font-size: 17px; font-weight: 800; }
    .carte { margin: -14px 16px 0; padding: 18px 16px; background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 24px; box-shadow: var(--k-ombre); position: relative; }
    h2 { margin: 0 0 6px; font-size: 20px; font-weight: 900; color: var(--k-nuit); }
    .k-libelle { display: block; margin: 14px 0 6px; }
    .k-libelle small { font-weight: 500; color: var(--k-gris); }
    .saisie-ref { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 10px; padding: 4px; background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 16px; }
    .saisie-ref button { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; font: inherit; font-size: 15px; font-weight: 800; color: var(--k-gris); background: none; border: 0; border-radius: 12px; }
    .saisie-ref button ion-icon { font-size: 20px; }
    .saisie-ref button.actif { color: #fff; background: var(--k-marine); }
    app-scanner { display: block; margin-bottom: 10px; }
    .champ-ref, .champ-pieces { display: flex; align-items: center; gap: 10px; min-height: 56px; padding: 0 14px; background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 16px; }
    .champ-ref.rempli { border-color: var(--k-marine); background: #fff; }
    .champ-ref ion-icon { font-size: 22px; color: var(--k-gris); }
    .champ-ref input, .champ-pieces input { flex: 1; min-width: 0; height: 52px; font-size: 19px; font-weight: 800; color: var(--k-nuit); background: none; border: 0; outline: none; }
    .champ-pieces span { font-size: 15px; font-weight: 700; color: var(--k-gris); }
    .effacer { display: grid; place-items: center; padding: 0; font-size: 22px; color: var(--k-gris); background: none; border: 0; }
    .suggestions { display: grid; gap: 6px; margin-top: 8px; }
    .suggestions button { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 50px; padding: 0 14px; font: inherit; text-align: left; background: #fff; border: 1px solid var(--k-bord); border-radius: 14px; }
    .suggestions b { font-size: 16px; color: var(--k-nuit); }
    .suggestions small { font-size: 13px; color: var(--k-gris); font-weight: 700; }
    .stock-ref { display: flex; align-items: center; gap: 6px; margin: 8px 2px 0; font-size: 14px; font-weight: 700; color: var(--k-marine); }
    .aucune { margin: 8px 2px 0; font-size: 13.5px; color: var(--k-orange); }
    .lecture-pieces { margin: 6px 2px 0; font-size: 14px; font-weight: 800; color: var(--k-marine); }
    .quantite { display: grid; grid-template-columns: 64px 1fr 64px; gap: 10px; }
    .quantite button { display: grid; place-items: center; height: 60px; font-size: 26px; color: var(--k-nuit); background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 16px; }
    .quantite button:disabled { opacity: 0.4; }
    .quantite .valeur { display: grid; place-items: center; height: 60px; font-size: 30px; font-weight: 900; color: var(--k-nuit); background: #fff; border: 2px solid var(--k-marine); border-radius: 16px; }
    .destinations { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .destinations button { display: flex; flex-direction: column; align-items: center; gap: 2px; min-height: 56px; font: inherit; font-size: 15px; font-weight: 800; color: var(--k-nuit); background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 14px; }
    .destinations button ion-icon { font-size: 16px; color: var(--k-gris); }
    .destinations button.actif { color: #fff; background: var(--k-marine); border-color: var(--k-marine); }
    .destinations button.actif ion-icon { color: #fff; }
    .champ-com { width: 100%; min-height: 50px; padding: 0 14px; font: inherit; font-size: 15px; background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 16px; }
    .ajouter { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 52px; margin-top: 12px; font: inherit; font-size: 16px; font-weight: 900; color: var(--k-marine); background: #fff; border: 2px dashed var(--k-marine); border-radius: 16px; }
    .ajouter:disabled { opacity: 0.4; }
    .ajouter ion-icon { font-size: 22px; }
    .panier { margin-top: 12px; padding: 10px; background: #eef3fd; border: 1px solid #c9d7f3; border-radius: 18px; }
    .panier-titre { display: flex; align-items: center; gap: 8px; margin: 0 4px 8px; font-size: 13px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: var(--k-marine); }
    .panier-titre b { display: grid; place-items: center; min-width: 24px; height: 24px; padding: 0 6px; font-size: 13px; color: #fff; background: var(--k-marine); border-radius: 99px; }
    .article { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; margin-top: 6px; background: #fff; border-radius: 14px; }
    .article > b { flex: 1; min-width: 0; font-size: 16px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .article-qte { display: flex; align-items: center; gap: 4px; }
    .article-qte button { display: grid; place-items: center; width: 36px; height: 36px; font-size: 18px; color: var(--k-nuit); background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 10px; }
    .article-qte button:disabled { opacity: 0.4; }
    .article-qte output { min-width: 34px; text-align: center; font-size: 18px; font-weight: 900; color: var(--k-nuit); }
    .article .retirer { display: grid; place-items: center; padding: 0; font-size: 24px; color: var(--k-erreur); background: none; border: 0; }
    .articles { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 6px; }
    .articles li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 8px 10px; background: var(--k-fond); border-radius: 12px; }
    .a-ref { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .a-ref b { font-size: 15.5px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .a-ref small { font-size: 13px; color: var(--k-texte); }
    .a-etat { flex: none; padding: 3px 9px; font-size: 12px; font-weight: 800; border-radius: 99px; color: #8a4b00; background: var(--k-orange-clair); }
    .articles li[data-statut='en_preparation'] .a-etat { color: #1a5bb5; background: #e7f0fc; }
    .articles li[data-statut='servie'] .a-etat { color: #0d5c33; background: var(--k-vert-clair); }
    .articles li[data-statut='refusee'] .a-etat { color: var(--k-erreur); background: var(--k-erreur-clair); }
    .articles li[data-statut='annulee'] .a-etat { color: #6b7385; background: #e3e7ef; }
    .a-info { flex-basis: 100%; font-size: 12.5px; font-weight: 700; color: #0d5c33; }
    .a-info.motif { color: var(--k-erreur); }
    .urgence { display: flex; align-items: center; gap: 12px; width: 100%; margin-top: 16px; padding: 12px 14px; font: inherit; text-align: left; color: var(--k-nuit); background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 18px; }
    .urgence.actif { color: #fff; background: linear-gradient(135deg, #e02222, #a8121a); border-color: #a8121a; box-shadow: 0 10px 22px -12px #e02222; }
    .interrupteur { flex: none; position: relative; width: 52px; height: 30px; background: #c9cfdc; border-radius: 99px; transition: background 0.2s; }
    .interrupteur i { position: absolute; top: 3px; left: 3px; width: 24px; height: 24px; background: #fff; border-radius: 50%; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3); transition: left 0.2s; }
    .urgence.actif .interrupteur { background: rgba(255, 255, 255, 0.35); }
    .urgence.actif .interrupteur i { left: 25px; }
    .urgence-texte { flex: 1; display: flex; flex-direction: column; }
    .urgence-texte b { font-size: 17px; font-weight: 900; }
    .urgence-texte small { font-size: 13px; opacity: 0.85; }
    .urgence > ion-icon { font-size: 26px; color: #e02222; }
    .urgence.actif > ion-icon { color: #ffd23f; }
    .badge-urgent { display: inline-block; margin-left: 8px; padding: 2px 8px; font-family: inherit; font-size: 11px; font-weight: 900; letter-spacing: 0.04em; color: #fff; background: #e02222; border-radius: 99px; vertical-align: middle; }
    .erreur, .envoye { display: flex; gap: 8px; align-items: flex-start; margin: 14px 0 0; padding: 10px 12px; font-size: 14px; line-height: 1.35; border-radius: 12px; }
    .erreur { color: var(--k-erreur); background: var(--k-erreur-clair); }
    .envoye { color: #0d5c33; background: var(--k-vert-clair); }
    .erreur ion-icon, .envoye ion-icon { flex: none; font-size: 20px; }
    .envoyer { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; min-height: 58px; margin-top: 16px; font: inherit; font-size: 17px; font-weight: 900; color: #fff; background: linear-gradient(135deg, var(--k-rouge), #b5121b); border: 0; border-radius: 18px; box-shadow: 0 10px 20px -12px var(--k-rouge); }
    .envoyer:disabled { opacity: 0.45; box-shadow: none; }
    .envoyer ion-icon { font-size: 22px; }
    .mes-demandes { padding: 22px 16px 0; }
    .tete-liste { display: flex; align-items: center; justify-content: space-between; }
    .actualiser { display: grid; place-items: center; width: 44px; height: 44px; font-size: 21px; color: var(--k-marine); background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 50%; }
    .tourne { animation: tourne 0.9s linear infinite; }
    @keyframes tourne { to { transform: rotate(360deg); } }
    .resume { margin: 0 0 8px; font-size: 14px; color: var(--k-gris); }
    .demande { --c: var(--k-orange); --c-clair: var(--k-orange-clair); position: relative; margin-top: 10px; padding: 12px 14px 12px 18px; background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 18px; box-shadow: var(--k-ombre); overflow: hidden; }
    .demande::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 6px; background: var(--c); }
    .demande[data-statut='en_preparation'] { --c: #1a5bb5; --c-clair: #e7f0fc; }
    .demande[data-statut='servie'] { --c: var(--k-vert); --c-clair: var(--k-vert-clair); }
    .demande[data-statut='refusee'] { --c: var(--k-erreur); --c-clair: var(--k-erreur-clair); }
    .demande[data-statut='annulee'] { --c: #9aa3b5; --c-clair: #eef1f6; opacity: 0.75; }
    .ligne1 { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .ligne1 b { font-size: 17px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .statut { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; font-size: 12.5px; font-weight: 800; color: var(--c); background: var(--c-clair); border-radius: 999px; }
    .statut ion-icon { font-size: 15px; }
    .ligne2 { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin: 6px 0 0; font-size: 14px; color: var(--k-texte); }
    .ligne2 strong { color: var(--k-nuit); }
    .ligne2 ion-icon { font-size: 14px; color: var(--k-gris); }
    .cases { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 6px; margin-top: 8px; }
    .case { display: flex; flex-direction: column; gap: 1px; padding: 6px 10px; background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 12px; }
    .case small { font-size: 11px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; color: var(--k-gris); }
    .case b { font-size: 16px; font-weight: 900; color: var(--k-nuit); }
    .case.heure { background: var(--k-nuit); border-color: var(--k-nuit); }
    .case.heure small { color: #cfd6ee; }
    .case.heure b { color: #fff; }
    .com { display: flex; gap: 6px; align-items: flex-start; margin: 6px 0 0; font-size: 13.5px; color: var(--k-gris); }
    .info { margin: 8px 0 0; padding: 8px 10px; font-size: 13.5px; font-weight: 700; color: var(--c); background: var(--c-clair); border-radius: 10px; }
    .annuler { margin-top: 10px; min-height: 42px; padding: 0 14px; font: inherit; font-size: 14px; font-weight: 700; color: var(--k-erreur); background: none; border: 1px solid #f0c4c4; border-radius: 12px; }
    .confirmer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 14px; font-weight: 700; color: var(--k-nuit); }
    .confirmer span { flex: 1 1 100%; }
    .confirmer button { min-height: 42px; padding: 0 16px; font: inherit; font-size: 14px; font-weight: 800; border-radius: 12px; border: 0; }
    .confirmer .non { color: var(--k-marine); background: var(--k-fond); border: 1px solid var(--k-bord); }
    .confirmer .oui { color: #fff; background: var(--k-erreur); }
    .vide { margin: 14px 2px; font-size: 14.5px; color: var(--k-gris); }
    .signature { margin: 26px 0 calc(18px + var(--ion-safe-area-bottom, 0px)); text-align: center; font-size: 13px; color: var(--k-gris); }
  `,
})
export class DemandePage implements ViewWillEnter, ViewWillLeave, OnDestroy {
  readonly auth = inject(AuthService);
  private service = inject(DemandesService);
  private retour = inject(RetourService);
  readonly roles = LIBELLES_ROLES;
  readonly libelles = LIBELLES_DEMANDE;
  readonly destinations = DESTINATIONS_FILISTE;
  // Référence : écrite au clavier ou lue au QR (le choix reste sur le téléphone)
  readonly modeRef = signal<'ecrire' | 'scanner'>(lireModeRef());
  readonly nombre = nombre;
  readonly salutation = new Date().getHours() < 18 ? 'Bonjour' : 'Bonsoir';

  reference = '';
  readonly quantite = signal(1);
  readonly urgente = signal(false); // demande urgente
  readonly destination = signal<Destination | null>(lireDestination());
  readonly familles: Record<string, string | undefined> = { bobine: 'Bobine', cosse: 'Cosse', connecteur: 'Connecteur' };
  readonly suggestions = signal<ReferenceDemandable[]>([]);
  readonly choisie = signal<ReferenceDemandable | null>(null);
  readonly rechercheFaite = signal(false);
  readonly envoi = signal(false);
  readonly erreur = signal('');
  readonly message = signal('');
  readonly demandes = signal<DemandeMateriel[]>([]);
  // les articles ajoutés à la demande en cours (envoyés ensemble)
  readonly panier = signal<{ reference: string; quantite: number; famille?: string }[]>([]);
  readonly pluriels: Record<string, string> = { bobine: 'bobines', cosse: 'cosses', connecteur: 'connecteurs' };
  // Mes demandes : une carte par demande (ses articles dedans), la plus récente d'abord
  readonly groupes = computed(() => {
    const map = new Map<string, DemandeMateriel[]>();
    for (const d of this.demandes()) map.set(d.groupe, [...(map.get(d.groupe) ?? []), d]);
    return [...map.entries()].map(([groupe, lignes]) => {
      lignes = [...lignes].sort((a, b) => a.id - b.id);
      const statuts = new Set(lignes.map((l) => l.statut));
      const statut: DemandeMateriel['statut'] = statuts.size === 1 ? lignes[0].statut
        : statuts.has('en_attente') ? 'en_attente' : statuts.has('en_preparation') ? 'en_preparation' : 'servie';
      return {
        groupe, lignes, statut, destination: lignes[0].destination, urgente: lignes.some((l) => !!l.urgente),
        date_demande: lignes[0].date_demande, matricule: lignes[0].demandeur_matricule, enAttente: lignes.some((l) => l.statut === 'en_attente'),
      };
    });
  });
  readonly chargement = signal(false);
  readonly annulation = signal<string | null>(null);
  readonly enCours = computed(() => this.groupes().filter((g) => g.lignes.some((d) => d.statut === 'en_attente' || d.statut === 'en_preparation')).length);
  // articles envoyés : ceux du panier, plus la référence en cours de saisie
  readonly nbArticles = () => this.panier().length + (this.reference.trim().length >= 2 && !this.panier().some((a) => a.reference === this.reference.trim().toUpperCase()) ? 1 : 0);
  private attente: ReturnType<typeof setTimeout> | undefined;
  private minuterie: ReturnType<typeof setInterval> | undefined;

  constructor() {
    addIcons({
      logOutOutline, searchOutline, closeCircle, flagOutline, sendOutline, refreshOutline, timeOutline, cubeOutline, checkmarkCircle,
      closeCircleOutline, alertCircle, chatbubbleOutline, hourglassOutline, ellipsisHorizontalCircleOutline, add, remove,
      createOutline, qrCodeOutline, flash, addCircle,
    });
    effect(() => {
      const m = this.modeRef();
      try {
        localStorage.setItem(CLE_MODE_REF, m);
      } catch {
        // le choix sera redemandé
      }
    });
  }

  // La liste se met à jour toute seule pendant que la page est ouverte (le magasin prend et sert les demandes)
  ionViewWillEnter(): void {
    void this.charger();
    clearInterval(this.minuterie);
    this.minuterie = setInterval(() => void this.charger(true), 20000);
  }

  ionViewWillLeave(): void {
    clearInterval(this.minuterie);
  }

  ngOnDestroy(): void {
    clearInterval(this.minuterie);
    clearTimeout(this.attente);
  }

  pret(): boolean {
    return this.nbArticles() > 0 && !!this.destination();
  }

  icone(statut: DemandeMateriel['statut']): string {
    return { en_attente: 'hourglass-outline', en_preparation: 'ellipsis-horizontal-circle-outline', servie: 'checkmark-circle', refusee: 'close-circle-outline', annulee: 'close-circle-outline' }[statut];
  }

  // « Ajouter à la demande » : l'article (référence et quantité) entre dans le panier ; la même référence s'additionne.
  // Une demande = un seul produit : des bobines seulement (plusieurs références permises depuis le 2026-12-21), ou des
  // cosses seulement, ou des connecteurs seulement. Chaque article se gère à part au magasin (un magasinier par article).
  ajouter(): boolean {
    const reference = this.reference.trim().toUpperCase().replace(/\s+/g, ' ');
    if (reference.length < 2) return false;
    const q = this.quantite();
    const choisie = this.choisie();
    const famille = choisie?.reference === reference ? choisie.famille : undefined;
    const melange = this.refusMelange(reference, famille);
    if (melange) {
      this.erreur.set(melange);
      this.retour.signaler('rouge');
      return false;
    }
    this.panier.update((l) => (l.some((a) => a.reference === reference)
      ? l.map((a) => (a.reference === reference ? { ...a, quantite: a.quantite + q } : a))
      : [...l, { reference, quantite: q, famille }]));
    this.retour.lu();
    this.reference = '';
    this.quantite.set(1);
    this.choisie.set(null);
    this.suggestions.set([]);
    this.message.set('');
    this.erreur.set('');
    return true;
  }

  // Message si l'article ne peut pas entrer dans le panier (le serveur contrôle aussi)
  private refusMelange(reference: string, famille: string | undefined): string {
    const autres = this.panier().filter((a) => a.reference !== reference);
    if (!autres.length) return '';
    if (!famille) return `${reference} n'est pas dans les articles du magasin : envoyez-la seule, dans une demande à part.`;
    const inconnue = autres.find((a) => !a.famille);
    if (inconnue) return `${inconnue.reference} n'est pas dans les articles du magasin : envoyez-la seule, dans une demande à part.`;
    const autre = autres.find((a) => a.famille && a.famille !== famille);
    if (autre) return `Ne mélangez pas ${this.pluriels[autre.famille!]} et ${this.pluriels[famille]} : une demande contient des bobines seulement, ou des cosses seulement, ou des connecteurs seulement.`;
    return '';
  }

  changerQuantite(reference: string, pas: number): void {
    this.panier.update((l) => l.map((a) => (a.reference === reference ? { ...a, quantite: Math.max(1, a.quantite + pas) } : a)));
  }

  retirerArticle(reference: string): void {
    this.panier.update((l) => l.filter((a) => a.reference !== reference));
  }

  taper(texte: string): void {
    this.reference = String(texte ?? '').toUpperCase();
    this.choisie.set(null);
    this.rechercheFaite.set(false);
    this.erreur.set('');
    this.message.set('');
    clearTimeout(this.attente);
    const q = this.reference.trim();
    if (!q) return this.suggestions.set([]);
    this.attente = setTimeout(async () => {
      try {
        const l = await this.service.references(q);
        if (this.reference.trim() !== q) return;
        const exacte = l.find((x) => x.reference === q);
        if (exacte && l.length === 1) return this.choisir(exacte);
        this.suggestions.set(l);
      } catch {
        this.suggestions.set([]);
      } finally {
        this.rechercheFaite.set(true);
      }
    }, 250);
  }

  // QR scanné : seulement le QR de la référence (« F0411 ») ; le ticket vert (ou un autre QR) est refusé
  lireQr(l: Lecture): void {
    const texte = l.texte.trim();
    if (!estQrArticle(texte)) {
      this.erreur.set(/[;|{]/.test(texte)
        ? "C'est un ticket vert : scannez le QR de la référence (il ne contient que la référence, ex. F0411)."
        : "Ce QR n'est pas une référence : scannez le QR de la référence (ex. F0411).");
      this.retour.signaler('rouge');
      return;
    }
    this.erreur.set('');
    this.retour.signaler('vert');
    this.taper(texte.toUpperCase().replace(/\s+/g, ' '));
  }

  choisir(s: ReferenceDemandable): void {
    clearTimeout(this.attente);
    this.reference = s.reference;
    this.choisie.set(s);
    this.suggestions.set([]);
  }

  async envoyer(): Promise<void> {
    const d = this.destination();
    if (!d || !this.pret() || this.envoi()) return;
    this.envoi.set(true);
    this.erreur.set('');
    try {
      // les articles du panier, plus la référence encore dans la case (si elle n'a pas été ajoutée)
      if (this.reference.trim().length >= 2 && !this.ajouter()) return;
      const r = await this.service.envoyer({ lignes: this.panier().map(({ reference, quantite }) => ({ reference, quantite })), destination: d, urgente: this.urgente() });
      this.panier.set([]);
      try {
        localStorage.setItem(CLE_DESTINATION, d);
      } catch {
        // la destination sera redemandée
      }
      this.message.set(r.message);
      this.retour.signaler('vert');
      this.reference = '';
      this.quantite.set(1);
      this.urgente.set(false);
      this.choisie.set(null);
      this.suggestions.set([]);
      await this.charger(true);
    } catch (e) {
      this.erreur.set(this.messageErreur(e as HttpErrorResponse));
      this.retour.signaler('rouge');
    } finally {
      this.envoi.set(false);
    }
  }

  async charger(discret = false): Promise<void> {
    if (!discret) this.chargement.set(true);
    try {
      this.demandes.set(await this.service.miennes());
    } catch (e) {
      if (!discret) this.erreur.set(this.messageErreur(e as HttpErrorResponse));
    } finally {
      this.chargement.set(false);
    }
  }

  async annuler(groupe: string): Promise<void> {
    this.annulation.set(null);
    try {
      await this.service.annulerDemande(groupe);
      await this.charger(true);
    } catch (e) {
      this.erreur.set(this.messageErreur(e as HttpErrorResponse));
      await this.charger(true);
    }
  }

  private messageErreur(e: HttpErrorResponse): string {
    if (e.status === 0 || (e.status >= 500 && !e.error?.message)) return 'Pas de réseau : la demande a besoin du Wi-Fi. Réessayez.';
    return e.error?.message ?? `Erreur ${e.status}`;
  }
}

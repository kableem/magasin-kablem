import { EmplPipe } from '../../composants/empl.pipe';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { AlertController, IonButton, IonContent, IonFooter, IonIcon, IonSpinner, IonToolbar } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import {
  checkmark, closeOutline, qrCodeOutline, remove, add, arrowForward, alertCircle, cubeOutline, flagOutline, layersOutline, homeOutline, searchOutline, closeCircle,
  personOutline, timeOutline, chatbubbleOutline, playOutline, refreshOutline, flash, checkmarkCircle, personCircle,
} from 'ionicons/icons';
import { Lecture, ScannerComponent } from '../../composants/scanner.component';
import { ResultatComponent } from '../../composants/resultat.component';
import { DescenteComponent } from '../../composants/descente.component';
import { DescenteService } from '../../services/descente.service';
import { EnteteComponent } from '../../composants/entete.component';
import { ExportService } from '../../services/export.service';
import { AuthService } from '../../services/auth.service';
import { RetourService } from '../../services/retour.service';
import { NavigationService } from '../../services/navigation.service';
import { DemandesService } from '../../services/demandes.service';
import {
  DESTINATIONS, DemandeMateriel, Descente, Destination, LIBELLES_TYPE, LignePreparation, PreparationExport, ResultatControle, referenceEtLot, codeEmplacement, nombre,
} from '../../services/modeles';

// Sortie vers la production : l'API impose le FIFO (lots et emplacements) et vérifie chaque prise.
// L'administrateur peut prendre un autre lot ou un autre emplacement de la même référence (hors FIFO).
// Famille des demandes de la production suivie par ce magasinier (gardée sur le téléphone)
const CLE_FAMILLE_DEMANDES = 'kablem.export.familleDemandes';
function lireFamilleDemandes(): string {
  try {
    const f = localStorage.getItem(CLE_FAMILLE_DEMANDES);
    return f && ['tout', 'bobine', 'cosse', 'connecteur', 'autre'].includes(f) ? f : 'tout';
  } catch {
    return 'tout';
  }
}

@Component({
  selector: 'app-export',
  standalone: true,
  imports: [EmplPipe, FormsModule, DatePipe, IonContent, IonButton, IonIcon, IonSpinner, IonFooter, IonToolbar, ScannerComponent, ResultatComponent, EnteteComponent, DescenteComponent],
  template: `
    <app-entete [titre]="descente() ? 'Descendre le carton' : prep() ? 'Sortie en cours' : 'Nouvelle sortie'" module="Export" retour="/menu" [etape]="enEtape()" (precedent)="precedent()"></app-entete>
    <ion-content class="ion-padding">
      @if (chargement()) {
        <p class="k-envoi"><ion-spinner name="crescent"></ion-spinner></p>
      } @else if (descente(); as d) {
        <!-- Carton neuf ouvert par la sortie : ses cosses restantes descendent tout de suite (la sortie suivante attend) -->
        <app-descente [descente]="d" (terminee)="descenteFinie($event)"></app-descente>
      } @else if (!prep()) {
        <!-- 1. Demande : le ticket du produit donne la référence, puis quantité et destination -->
        <app-scanner [fixe]="false" [actif]="!envoi()" attendu="ticket" consigne="Ticket du produit à sortir" [resultat]="resultat()" (lecture)="lireReference($event)"></app-scanner>

        @if (demandes().length) {
          <!-- Demandes de la production (filistes) : la plus ancienne d'abord ; « Préparer » lance la sortie -->
          <section class="demandes-prod">
            <div class="tete-dp">
              <h2>Demandes de la production <span class="nb-dp">{{ demandesEnAttente() }}</span></h2>
              <button type="button" class="rafraichir-dp" (click)="chargerDemandes()" aria-label="Actualiser"><ion-icon name="refresh-outline"></ion-icon></button>
            </div>
            <!-- chaque magasinier gère son produit : les demandes par famille (le choix reste sur le téléphone) -->
            <div class="familles-dp" role="radiogroup" aria-label="Produit">
              @for (f of famillesDemandes(); track f.cle) {
                <button type="button" role="radio" [attr.aria-checked]="familleDemandes() === f.cle" [class.actif]="familleDemandes() === f.cle" (click)="choisirFamille(f.cle)">
                  {{ f.libelle }} <b>{{ f.nombre }}</b>
                </button>
              }
            </div>
            <!-- une carte par demande (destination, date, heure, matricule), ses articles dedans : chacun se prépare ou se refuse -->
            @for (g of groupesAffiches(); track g.groupe) {
              <article class="dp k-apparait" [attr.data-statut]="g.statut" [class.urgente]="g.urgente">
                @if (g.urgente) {
                  <span class="dp-urgent"><ion-icon name="flash"></ion-icon> URGENT</span>
                }
                <div class="dp-l1">
                  <b>Demande{{ g.lignes.length > 1 ? ' · ' + g.lignes.length + ' articles' : '' }}</b>
                  @if (g.lignes.length > 1) {
                    <!-- plusieurs magasiniers se partagent la demande : combien d'articles sont déjà faits -->
                    <span class="dp-avance" [class.complet]="g.faits === g.lignes.length">{{ g.faits }} / {{ g.lignes.length }} faits</span>
                  }
                  <span class="dp-dest"><ion-icon name="flag-outline"></ion-icon>{{ g.destination }}</span>
                </div>
                <!-- date, heure et matricule de la demande, chacun dans sa case -->
                <div class="dp-cases">
                  <span class="dp-case"><small>Date</small><b>{{ g.date_demande | date: 'dd/MM/yyyy' }}</b></span>
                  <span class="dp-case heure"><small>Heure</small><b>{{ g.date_demande | date: 'HH:mm' }}</b></span>
                  <span class="dp-case"><small>Matricule</small><b class="mono">{{ g.matricule ?? '—' }}</b></span>
                </div>
                @for (d of g.lignes; track d.id) {
                  <div class="dp-article" [attr.data-statut]="d.statut" [class.choisie]="demandeChoisie()?.id === d.id">
                    <div class="dp-a1">
                      <b class="mono">{{ d.reference }}</b>
                      <span><strong>Quantité : {{ d.quantite ?? '—' }}</strong> · en stock : {{ d.disponible ?? 0 }}</span>
                    </div>
                    <!-- gestion par article : chaque article porte le matricule de qui le prépare, l'a sorti ou refusé -->
                    @if (d.statut === 'servie') {
                      <p class="dp-qui fait"><ion-icon name="checkmark-circle"></ion-icon>Sorti par <b class="mono">{{ d.magasinier_matricule ?? '—' }}</b>{{ d.magasinier_nom ? ' · ' + d.magasinier_nom : '' }}{{ d.date_fin ? ' à ' + (d.date_fin | date: 'HH:mm') : '' }}</p>
                    } @else if (d.statut === 'refusee') {
                      <p class="dp-qui refuse"><ion-icon name="close-circle"></ion-icon>Refusé par <b class="mono">{{ d.magasinier_matricule ?? '—' }}</b> : {{ d.motif_refus }}</p>
                    } @else if (d.statut === 'en_preparation') {
                      @if (d.magasinier_matricule === monMatricule()) {
                        <p class="dp-qui moi"><ion-icon name="person-circle"></ion-icon>Vous préparez cet article</p>
                      } @else {
                        <p class="dp-qui"><ion-icon name="person-circle"></ion-icon>En préparation par <b class="mono">{{ d.magasinier_matricule ?? '—' }}</b>{{ d.magasinier_nom ? ' · ' + d.magasinier_nom : '' }}</p>
                      }
                    } @else {
                      @if (!d.disponible || (d.quantite ?? 0) > d.disponible) {
                        <p class="dp-prop manque">{{ !d.disponible ? 'Pas en stock' : 'Stock insuffisant : ' + d.disponible + ' en stock' }}</p>
                      }
                      @if (refus() === d.id) {
                        <div class="dp-refus">
                          <div class="motifs">
                            @for (m of motifs; track m) {
                              <button type="button" [class.actif]="motifRefus === m" (click)="motifRefus = m">{{ m }}</button>
                            }
                          </div>
                          <input name="motif-refus" placeholder="Motif du refus" maxlength="255" [(ngModel)]="motifRefus" [ngModelOptions]="{ standalone: true }" />
                          <div class="dp-actions">
                            <button type="button" class="secondaire" (click)="refus.set(null)">Retour</button>
                            <button type="button" class="refuser" [disabled]="!motifRefus.trim() || envoi()" (click)="refuser(d)">Refuser {{ d.reference }}</button>
                          </div>
                        </div>
                      } @else {
                        <div class="dp-actions">
                          <button type="button" class="secondaire" (click)="ouvrirRefus(d)">Refuser</button>
                          <button type="button" class="preparer" [disabled]="envoi() || !d.disponible" (click)="servir(d)">
                            <ion-icon name="play-outline"></ion-icon> Préparer
                          </button>
                        </div>
                      }
                    }
                  </div>
                }
              </article>
            } @empty {
              <p class="aucune-dp">Aucune demande de {{ libelleFamille() }} pour le moment.</p>
            }
          </section>
        }

        <form id="demande" (ngSubmit)="preparer()">
          @if (demandeChoisie(); as dc) {
            <div class="pour-demande">
              <span>Pour la demande du matricule <b>{{ dc.demandeur_matricule }}</b> : quantité {{ dc.quantite ?? '—' }} · {{ dc.destination }}</span>
              <button type="button" (click)="oublierDemande()" aria-label="Ne plus lier la sortie à la demande"><ion-icon name="close-circle"></ion-icon></button>
            </div>
          }
          <label class="k-libelle" for="reference">Référence</label>
          <!-- la référence demandée par la production : tapée au clavier (suggestions du stock) ou ticket scanné -->
          <div class="reference-saisie" [class.remplie]="!!reference">
            <ion-icon name="search-outline"></ion-icon>
            <input id="reference" name="reference" class="mono" autocomplete="off" autocapitalize="characters" spellcheck="false"
              placeholder="Tapez la référence (ou scannez le ticket)" [ngModel]="reference" (ngModelChange)="taperReference($event)" />
            @if (reference) {
              <button type="button" class="effacer" (click)="taperReference('')" aria-label="Effacer"><ion-icon name="close-circle"></ion-icon></button>
            }
          </div>
          @if (suggestions().length) {
            <div class="suggestions" role="listbox" aria-label="Références en stock">
              @for (s of suggestions(); track s.reference) {
                <button type="button" role="option" (click)="choisirReference(s.reference, s.type)">
                  <b class="mono">{{ s.reference }}</b>
                  <small>{{ nombre(s.disponible) }} en stock</small>
                </button>
              }
            </div>
          } @else if (reference && rechercheFaite() && !referenceChoisie()) {
            <p class="aucune">Aucune référence en stock ne contient « {{ reference }} ».</p>
          }

          @if (typeReference() === 'connecteur') {
            <!-- connecteurs : le carton entier, ou des sachets pris dans un carton (son ticket est refait) -->
            <label class="k-libelle">Sortir par</label>
            <div class="modes" role="radiogroup" aria-label="Carton ou sachet">
              <button type="button" role="radio" [attr.aria-checked]="modeSortie() === 'carton'" [class.actif]="modeSortie() === 'carton'" (click)="modeSortie.set('carton')">
                <ion-icon name="cube-outline"></ion-icon><b>Carton</b><small>le carton entier sort</small>
              </button>
              <button type="button" role="radio" [attr.aria-checked]="modeSortie() === 'sachet'" [class.actif]="modeSortie() === 'sachet'" (click)="modeSortie.set('sachet')">
                <ion-icon name="layers-outline"></ion-icon><b>Sachet</b><small>sachets pris dans un carton</small>
              </button>
            </div>
          }

          <label class="k-libelle">Quantité{{ typeReference() === 'connecteur' ? (modeSortie() === 'sachet' ? ' (sachets)' : ' (cartons)') : '' }}</label>
          <div class="quantite">
            <button type="button" [disabled]="quantite <= 1" (click)="quantite = max(1, quantite - 1)" aria-label="Moins"><ion-icon name="remove"></ion-icon></button>
            <output class="valeur" aria-live="polite" aria-label="Quantité">{{ quantite }}</output>
            <button type="button" (click)="quantite = quantite + 1" aria-label="Plus"><ion-icon name="add"></ion-icon></button>
          </div>

          <label class="k-libelle">Destination <b class="obligatoire">*</b></label>
          <div class="destinations" role="radiogroup" aria-label="Destination">
            @for (d of destinations; track d) {
              <button type="button" role="radio" [attr.aria-checked]="destination() === d" [class.actif]="destination() === d" (click)="destination.set(d)">
                <ion-icon name="flag-outline"></ion-icon>{{ d }}
              </button>
            }
          </div>

          @if (erreur()) {
            <p class="erreur k-apparait"><ion-icon name="alert-circle"></ion-icon>{{ erreur() }}</p>
          }
        </form>
        <div class="fifo">
          <ion-icon name="layers-outline"></ion-icon>
          @if (estAdmin()) {
            <p><b>FIFO proposé.</b> L'application propose les lots les plus anciens. Administrateur : vous pouvez aussi scanner un autre lot ou un autre emplacement de la même référence ; la sortie sera notée « hors FIFO ».</p>
          } @else {
            <p><b>FIFO imposé.</b> Vous choisissez quoi sortir ; l'application choisit les lots les plus anciens et vous guide d'emplacement en emplacement.</p>
          }
        </div>
      } @else {
        @if (prep(); as p) {
          @if (p.statut !== 'en_cours') {
            <app-scanner [actif]="!envoi()" attendu="ticket" consigne="Ticket de la sortie suivante" (lecture)="sortieSuivante($event)"></app-scanner>
          }
          @if (p.statut === 'en_cours') {
            <!-- 2. Sortie en cours : le scan en haut, une seule caméra (emplacement, puis produit) -->
            @if (p.mode === 'sachet') {
              <!-- sortie par sachet : emplacement, ticket du carton, puis ticket de chaque sachet pris dedans ;
                   « Pas de ticket de carton » : ticket de chaque sachet du carton (comptage), puis son ticket imprimé -->
              <app-scanner
                [actif]="!envoi()"
                [attendu]="p.carton || emplacement() ? 'ticket' : 'emplacement'"
                [consigne]="p.carton ? 'Ticket du sachet pris · carton n° ' + p.carton.colis + ' (' + p.carton.pieces + ' pièces)' : emplacement() ? (enComptage() ? 'Ticket de chaque sachet du carton · ' + (p.comptage?.sachets ?? 0) + ' compté(s)' : 'Ticket du carton · lot ' + (prochain()?.lot ?? '') + (prochain()?.carton?.entame ? ' · carton entamé n° ' + prochain()?.carton?.colis : '') + (prochain()?.carton?.ticket_a_imprimer ? ' (ticket à imprimer : Tickets connecteurs, web)' : '')) : 'Étiquette de ' + ((prochain()?.emplacement | empl) || 'l\\'emplacement')"
                [cible]="p.carton || emplacement() ? null : (prochain()?.emplacement ?? null)"
                [compteur]="(p.sachets_pris ?? 0) + '/' + p.quantite"
                [resultat]="resultat()"
                (lecture)="p.carton ? lireSachet($event) : emplacement() ? (enComptage() ? compterSachet($event) : lireProduit($event)) : lireEmplacement($event)"
              ></app-scanner>
            } @else {
            <app-scanner
              [actif]="!envoi()"
              [attendu]="emplacement() ? 'ticket' : 'emplacement'"
              [consigne]="emplacement() ? (referenceWip() ? 'Bobine WIP · ' + referenceWip() + (niveauAPrendre() ? ' · prenez le niveau ' + niveauAPrendre() : '') + ' (lot non contrôlé)' : 'Ticket du produit pris · lot ' + (prochain()?.lot ?? '')) : 'Étiquette de ' + ((prochain()?.emplacement | empl) || 'l\\'emplacement')"
              [cible]="emplacement() ? null : (prochain()?.emplacement ?? null)"
              [referenceAcceptee]="referenceWip()"
              [compteur]="p.lignes.length - p.restants + '/' + p.lignes.length"
              [resultat]="resultat()"
              (lecture)="emplacement() ? lireProduit($event) : lireEmplacement($event)"
            ></app-scanner>
            }
          }
          <section class="resume k-apparait" [attr.data-statut]="p.statut">
            <svg class="anneau" viewBox="0 0 44 44" aria-hidden="true">
              <circle cx="22" cy="22" r="18" class="fond-anneau"></circle>
              <circle cx="22" cy="22" r="18" class="valeur" [attr.stroke-dasharray]="113.1" [attr.stroke-dashoffset]="113.1 * (1 - avancement())"></circle>
            </svg>
            @if (p.mode === 'sachet') {
              <span class="compte">{{ p.sachets_pris ?? 0 }}<small>/{{ p.quantite }}</small></span>
            } @else {
              <span class="compte">{{ p.lignes.length - p.restants }}<small>/{{ p.lignes.length }}</small></span>
            }
            <div class="infos">
              <strong class="mono">{{ p.quantite }} × {{ p.reference }}</strong>
              <small>{{ libelleType(p) }}{{ p.mode === 'sachet' ? ' · par sachet' + (p.pieces_sorties ? ' · ' + nombre(p.pieces_sorties) + ' pièces sorties' : '') : '' }}</small>
              <span class="dest"><ion-icon name="flag-outline"></ion-icon>{{ p.destination }}</span>
            </div>
          </section>


          @if (resultat() && p.statut !== 'en_cours') {
            <app-resultat [r]="resultat()"></app-resultat>
          }

          @if (p.statut === 'en_cours' && p.mode === 'sachet') {
            <!-- sortie par sachet : 1 emplacement, 2 carton, 3 sachet -->
            <div class="k-etapes">
              <div class="k-etape" [class.faite]="!!emplacement() || !!p.carton" [class.courante]="!emplacement() && !p.carton">
                <span class="rond">
                  @if (emplacement() || p.carton) {
                    <ion-icon name="checkmark"></ion-icon>
                  } @else {
                    1
                  }
                </span>
                <span class="txt"><small>{{ emplacement() || p.carton ? 'Emplacement' : 'Allez en' }}</small><b class="mono">{{ p.carton ? (p.carton.emplacement | empl) : emplacement() ? ((emplacement()!.texte | empl) || 'sans emplacement') : ((prochain()?.emplacement | empl) || 'à scanner') }}</b></span>
                @if (emplacement() && !p.carton) {
                  <button type="button" class="effacer" (click)="changerEmplacement()" aria-label="Changer d'emplacement"><ion-icon name="close-outline"></ion-icon></button>
                }
              </div>
              <div class="k-etape" [class.faite]="!!p.carton" [class.courante]="!!emplacement() && !p.carton">
                <span class="rond">
                  @if (p.carton) {
                    <ion-icon name="checkmark"></ion-icon>
                  } @else {
                    2
                  }
                </span>
                <span class="txt"><small>{{ enComptage() && !p.carton ? 'Comptage du carton' : 'Carton' }}</small><b class="mono">{{ p.carton ? 'n° ' + p.carton.colis + ' · ' + nombre(p.carton.pieces) + ' pièces' : enComptage() ? (p.comptage?.sachets ?? 0) + ' sachet(s)' : 'lot ' + (prochain()?.lot ?? '') }}</b></span>
                @if (p.carton) {
                  <button type="button" class="effacer" (click)="changerCarton()" aria-label="Changer de carton"><ion-icon name="close-outline"></ion-icon></button>
                }
              </div>
              <div class="k-etape" [class.courante]="!!p.carton">
                <span class="rond">3</span>
                <span class="txt"><small>Sachet</small><b class="mono">{{ (p.sachets_pris ?? 0) + ' / ' + p.quantite }}</b></span>
              </div>
            </div>
            @if (!p.carton && enComptage()) {
              <!-- « Pas de ticket de carton » : chaque sachet du carton est scanné, puis le ticket du carton est créé -->
              <section class="comptage k-apparait" aria-live="polite">
                <h3>Comptage du carton (pas de ticket de carton)</h3>
                <p>Scannez le ticket de <b>chaque sachet</b> du carton{{ emplacement() ? '' : ' (scannez d\'abord l\'étiquette de l\'emplacement)' }}. Tous comptés : créez le ticket du carton.</p>
                <div class="chiffres">
                  <span><b>{{ p.comptage?.sachets ?? 0 }}</b><small>sachet(s)</small></span>
                  <span><b>{{ nombre(p.comptage?.pieces ?? 0) }}</b><small>pièces</small></span>
                  <span><b class="mono">{{ p.comptage?.lot ?? '—' }}</b><small>lot</small></span>
                </div>
                <ion-button expand="block" class="k-btn-principal" [disabled]="envoi() || !(p.comptage?.sachets)" (click)="creerCarton()">Créer le ticket du carton</ion-button>
                <button type="button" class="annuler-comptage" [disabled]="envoi()" (click)="confirmerAnnulerComptage()">Annuler le comptage</button>
              </section>
            } @else if (!p.carton && emplacement()) {
              <ion-button expand="block" class="k-btn-clair sans" [disabled]="envoi()" (click)="commencerComptage()">Pas de ticket de carton ?</ion-button>
            }
            <p class="aide-sachet">Le carton reste au stock avec ses pièces restantes : son nouveau ticket s'imprime depuis la page « Tickets connecteurs » du web. Un carton vide quitte le stock (jetez-le).
              Carton sans ticket de l'application : « Pas de ticket de carton ? », scannez tous ses sachets, imprimez son ticket (page Tickets connecteurs du web), collez-le sur le carton et scannez-le.</p>
            <button type="button" class="annuler-sortie" (click)="confirmerAnnulation()">Annuler la sortie</button>
          } @else if (p.statut === 'en_cours') {
            <div class="k-etapes">
              <div class="k-etape" [class.faite]="!!emplacement()" [class.courante]="!emplacement()">
                <span class="rond">
                  @if (emplacement()) {
                    <ion-icon name="checkmark"></ion-icon>
                  } @else {
                    1
                  }
                </span>
                <span class="txt"><small>{{ emplacement() ? 'Emplacement' : 'Allez en' }}</small><b class="mono">{{ emplacement() ? ((emplacement()!.texte | empl) || 'sans emplacement') : ((prochain()?.emplacement | empl) || 'à scanner') }}</b></span>
                @if (emplacement()) {
                  <button type="button" class="effacer" (click)="changerEmplacement()" aria-label="Changer d'emplacement"><ion-icon name="close-outline"></ion-icon></button>
                }
              </div>
              <div class="k-etape" [class.courante]="!!emplacement()">
                <span class="rond">2</span>
                <span class="txt"><small>Produit</small><b class="mono">lot {{ prochain()?.lot }}</b></span>
              </div>
            </div>

            @if (!emplacement() && aProduitNonRange()) {
              <ion-button expand="block" class="k-btn-clair sans" (click)="sansEmplacement()">Produit non rangé (sans emplacement)</ion-button>
            }
            <button type="button" class="annuler-sortie" (click)="confirmerAnnulation()">Annuler la sortie</button>
          } @else if (p.statut === 'annulee' && resultat()?.resultat !== 'stock_modifie') {
            <p class="erreur"><ion-icon name="alert-circle"></ion-icon>Sortie annulée{{ p.motif_fin ? ' : ' + p.motif_fin : '' }}.</p>
          }

          <div class="k-section"><h2>Parcours FIFO</h2><span class="aide-ordre">du plus ancien au plus récent</span></div>
          @if (estAdmin() && p.statut === 'en_cours') {
            <p class="libre">Administrateur : scannez l'emplacement puis le ticket d'un autre lot de {{ p.reference }} pour le sortir à la place (hors FIFO).</p>
          }
          <ol class="parcours">
            @for (l of p.lignes; track l.id) {
              <li [class.fait]="l.valide" [class.courant]="!l.valide && l === prochain()">
                <span class="arret">
                  @if (l.valide) {
                    <ion-icon name="checkmark"></ion-icon>
                  } @else {
                    {{ l.ordre }}
                  }
                </span>
                <span class="k-etiquette code" [class.vide]="!l.emplacement">{{ (l.emplacement | empl) || 'non rangé' }}</span>
                <span class="detail">
                  <b class="mono">lot {{ l.lot }}</b>
                  <small>reçu le {{ l.date_reception | date: 'dd/MM/yyyy' }}</small>
                  @if (l.wip) {
                    <!-- bobine WIP P1 (niveau 0 des blocs E à G) : toujours sortie en premier -->
                    <small class="wip">WIP P1{{ l.niveau_wip ? ' · niveau ' + l.niveau_wip : '' }} · en premier</small>
                    @if (l.niveau_a_prendre) {
                      <!-- la bobine la plus entamée d'abord : niveau 1, puis 2, puis 3 (le magasinier la reconnaît à l'œil) -->
                      <strong class="niveau-prendre">Prenez la bobine niveau {{ l.niveau_a_prendre }}</strong>
                    }
                  }
                  @if (l.hors_fifo) {
                    <small class="hors-fifo">hors FIFO</small>
                  }
                  @if (l.carton) {
                    <small class="carton-sachet" [class.vide]="l.carton.vide">carton n° {{ l.carton.colis }} · {{ l.carton.vide ? 'vide' : nombre(l.carton.pieces) + ' pièces' + (l.carton.entame ? ' (entamé)' : '') }}</small>
                  }
                </span>
                @if (p.mode === 'sachet') {
                  <span class="qte">{{ l.preleves }}<small class="pieces-ligne">sachet(s)</small></span>
                } @else {
                <span class="qte">
                  @if (l.preleves > 0 && !l.valide) {
                    <small class="partiel">{{ l.preleves }}/</small>
                  }
                  ×{{ l.quantite }}
                  @if (l.pieces !== null && l.pieces !== undefined) {
                    <small class="pieces-ligne">{{ l.pieces_approx ? '≈ ' : '' }}{{ nombre(l.pieces) }} pièces</small>
                  }
                </span>
                }
              </li>
            }
          </ol>
        }
      }
    </ion-content>

    @if (!descente() && !chargement() && !prep()) {
      <ion-footer class="k-pied">
        <ion-toolbar>
          <ion-button type="submit" form="demande" expand="block" class="k-btn-rouge" [disabled]="envoi() || !reference.trim() || quantite < 1 || !destination()" (click)="preparer()">
            @if (envoi()) {
              <ion-spinner name="crescent"></ion-spinner>
            } @else {
              Préparer la sortie <ion-icon slot="end" name="arrow-forward"></ion-icon>
            }
          </ion-button>
        </ion-toolbar>
      </ion-footer>
    } @else if (!descente() && prep() && prep()!.statut !== 'en_cours') {
      <ion-footer class="k-pied">
        <ion-toolbar>
          <div class="actions">
            <ion-button class="k-btn-clair" (click)="navigation.menu()"><ion-icon slot="start" name="home-outline"></ion-icon>Menu</ion-button>
            <ion-button expand="block" class="k-btn-rouge suivant" (click)="nouvelle()">Nouvelle sortie</ion-button>
          </div>
        </ion-toolbar>
      </ion-footer>
    }
  `,
  styles: `
    .pieces-ligne { display: block; font-size: 12px; font-weight: 600; color: var(--k-gris); }
    .modes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .modes button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; min-height: 84px; padding: 8px; font: inherit; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; }
    .modes button ion-icon { font-size: 24px; color: var(--k-gris); }
    .modes button b { font-size: 18px; font-weight: 900; }
    .modes button small { font-size: 12.5px; color: var(--k-gris); }
    .modes button.actif { color: #fff; background: var(--k-marine); border-color: var(--k-marine); }
    .modes button.actif ion-icon, .modes button.actif small { color: #fff; }
    .aide-sachet { margin: 10px 2px 0; font-size: 13.5px; line-height: 1.4; color: var(--k-gris); }
    .comptage { margin: 0 0 6px; padding: 14px; background: #fff8e6; border: 2px solid #f2c14e; border-radius: 20px; }
    .comptage h3 { margin: 0 0 6px; font-size: 16px; font-weight: 800; color: var(--k-marine); }
    .comptage p { margin: 0 0 10px; font-size: 14px; line-height: 1.4; color: var(--k-marine); }
    .comptage .chiffres { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px; }
    .comptage .chiffres span { display: flex; flex-direction: column; align-items: center; min-width: 0; padding: 8px 4px; background: var(--k-surface); border-radius: 14px; }
    .comptage .chiffres b { font-size: 20px; font-weight: 800; color: var(--k-marine); overflow-wrap: anywhere; text-align: center; }
    .comptage .chiffres small { font-size: 12.5px; color: var(--k-gris); }
    .annuler-comptage { display: block; width: 100%; min-height: 48px; margin-top: 4px; font: inherit; font-weight: 700; color: var(--k-erreur); background: none; border: 0; }
    .detail .carton-sachet { align-self: flex-start; margin-top: 3px; padding: 1px 8px; font-weight: 800; color: #1a3b8c; background: #e7f0fc; border-radius: 999px; }
    .detail .carton-sachet.vide { color: var(--k-gris); background: var(--k-fond); }
    .actions { display: flex; gap: 10px; }
    .suivant { flex: 1; }
    .demandes-prod { margin: 14px 0 16px; }
    .tete-dp { display: flex; align-items: center; justify-content: space-between; }
    .tete-dp h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 18px; font-weight: 900; color: var(--k-nuit); }
    .nb-dp { display: grid; place-items: center; min-width: 26px; height: 26px; padding: 0 7px; font-size: 14px; color: #fff; background: var(--k-rouge); border-radius: 99px; }
    .familles-dp { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .familles-dp button { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 14px; font: inherit; font-size: 15px; font-weight: 800; color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 99px; }
    .familles-dp button b { display: grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; font-size: 13px; color: #fff; background: var(--k-gris); border-radius: 99px; }
    .familles-dp button.actif { color: #fff; background: var(--k-marine); border-color: var(--k-marine); }
    .familles-dp button.actif b { background: var(--k-rouge); }
    .aucune-dp { margin: 12px 0 0; font-size: 14px; color: var(--k-gris); }
    .rafraichir-dp { display: grid; place-items: center; width: 40px; height: 40px; font-size: 19px; color: var(--k-marine); background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 50%; }
    .dp { position: relative; margin-top: 10px; padding: 12px 14px 12px 18px; background: var(--k-surface); border: 1px solid var(--k-bord); border-radius: 18px; box-shadow: var(--k-ombre); overflow: hidden; }
    .dp::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 6px; background: var(--k-rouge); }
    .dp[data-statut='en_preparation'] { opacity: 0.8; }
    .dp[data-statut='en_preparation']::before { background: #1a5bb5; }
    .dp.urgente { border: 2px solid #e02222; background: linear-gradient(180deg, #fff1f1, #fff 40%); }
    .dp.urgente::before { width: 8px; background: #e02222; }
    .dp-urgent { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 6px; padding: 3px 10px; font-size: 12px; font-weight: 900; letter-spacing: 0.05em; color: #fff; background: #e02222; border-radius: 99px; animation: clignote 1.4s ease-in-out infinite; }
    @keyframes clignote { 50% { opacity: 0.65; } }
    .dp-article { margin-top: 8px; padding: 10px 10px 10px 12px; background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 14px; }
    .dp-article.choisie { border-color: var(--k-marine); box-shadow: 0 0 0 3px rgba(26, 59, 140, 0.18); }
    .dp-article[data-statut='en_preparation'] { opacity: 0.75; }
    .dp-a1 { display: flex; flex-direction: column; gap: 2px; }
    .dp-a1 b { font-size: 17px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .dp-a1 span { font-size: 14px; color: var(--k-texte); }
    .dp-a1 strong { color: var(--k-nuit); }
    .dp.choisie { border-color: var(--k-marine); box-shadow: 0 0 0 3px rgba(26, 59, 140, 0.18); }
    .dp-l1 { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .dp-l1 b { font-size: 18px; color: var(--k-nuit); overflow-wrap: anywhere; }
    .dp-dest { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 13px; font-weight: 800; color: #fff; background: var(--k-marine); border-radius: 99px; }
    .dp-l2 { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 6px 0 0; font-size: 14px; color: var(--k-texte); }
    .dp-l2 strong { font-size: 15px; color: var(--k-nuit); }
    .dp-l2 ion-icon, .dp-com ion-icon { font-size: 14px; color: var(--k-gris); }
    .dp-cases { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 6px; margin-top: 8px; }
    .dp-case { display: flex; flex-direction: column; gap: 1px; padding: 6px 10px; background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 12px; }
    .dp-case small { font-size: 11px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; color: var(--k-gris); }
    .dp-case b { font-size: 16px; font-weight: 900; color: var(--k-nuit); }
    .dp-case.heure { background: var(--k-nuit); border-color: var(--k-nuit); }
    .dp-case.heure small { color: #cfd6ee; }
    .dp-case.heure b { color: #fff; }
    .dp-com { display: flex; gap: 6px; align-items: center; margin: 4px 0 0; font-size: 13.5px; color: var(--k-gris); }
    .dp-info { margin: 8px 0 0; font-size: 13.5px; font-weight: 800; color: #1a5bb5; }
    .dp-qui { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 8px 0 0; font-size: 13.5px; font-weight: 700; color: #1a5bb5; }
    .dp-qui ion-icon { font-size: 18px; }
    .dp-qui.moi { color: var(--k-marine); }
    .dp-qui.fait { color: #0d5c33; }
    .dp-qui.refuse { color: #b81818; }
    .dp-article[data-statut='servie'], .dp-article[data-statut='refusee'] { opacity: 0.7; }
    .dp-avance { margin-left: auto; margin-right: 8px; padding: 2px 9px; font-size: 12.5px; font-weight: 800; color: #1a5bb5; background: #e7f0fc; border-radius: 99px; white-space: nowrap; }
    .dp-avance.complet { color: #0d5c33; background: var(--k-vert-clair); }
    .dp-prop { margin: 8px 0 0; padding: 8px 10px; font-size: 13.5px; color: #0d5c33; background: var(--k-vert-clair); border-radius: 10px; }
    .dp-prop.manque { color: #8a4b00; background: var(--k-orange-clair); }
    .dp-actions { display: flex; gap: 8px; margin-top: 10px; }
    .dp-actions button { min-height: 46px; padding: 0 16px; font: inherit; font-size: 15px; font-weight: 800; border: 0; border-radius: 14px; }
    .dp-actions .secondaire { color: var(--k-marine); background: var(--k-fond); border: 1px solid var(--k-bord); }
    .dp-actions .preparer { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 8px; color: #fff; background: linear-gradient(135deg, var(--k-rouge), #b5121b); }
    .dp-actions .preparer:disabled { opacity: 0.45; }
    .dp-actions .refuser { flex: 1; color: #fff; background: var(--k-erreur); }
    .dp-actions .refuser:disabled { opacity: 0.45; }
    .dp-refus { margin-top: 10px; }
    .motifs { display: flex; flex-wrap: wrap; gap: 6px; }
    .motifs button { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 700; color: var(--k-nuit); background: var(--k-fond); border: 1px solid var(--k-bord); border-radius: 99px; }
    .motifs button.actif { color: #fff; background: var(--k-erreur); border-color: var(--k-erreur); }
    .dp-refus input { width: 100%; min-height: 46px; margin-top: 8px; padding: 0 12px; font: inherit; font-size: 15px; background: var(--k-fond); border: 2px solid var(--k-bord); border-radius: 12px; }
    .pour-demande { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; padding: 10px 12px; font-size: 14px; color: var(--k-nuit); background: #e7f0fc; border-radius: 12px; }
    .pour-demande span { flex: 1; }
    .pour-demande button { display: grid; place-items: center; padding: 0; font-size: 22px; color: var(--k-gris); background: none; border: 0; }
    .fifo { display: flex; gap: 12px; padding: 14px 16px; color: var(--k-nuit); background: linear-gradient(135deg, #fff, #fff4f3); border: 1px solid #f6d0cd; border-radius: 18px; }
    .fifo ion-icon { flex: none; font-size: 28px; color: var(--k-rouge); }
    .fifo p { margin: 0; font-size: 14.5px; line-height: 1.4; }
    .reference-saisie { display: flex; align-items: center; gap: 10px; min-height: 64px; padding: 0 12px 0 16px; background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; }
    .reference-saisie:focus-within { border-color: var(--k-marine); }
    .reference-saisie.remplie { border-color: var(--k-vert); }
    .reference-saisie > ion-icon { flex: none; font-size: 24px; color: var(--k-gris); }
    .reference-saisie input { flex: 1; min-width: 0; height: 60px; padding: 0; font-size: 22px; font-weight: 900; color: var(--k-nuit); text-transform: uppercase; background: none; border: 0; outline: none; }
    .reference-saisie input::placeholder { font-family: inherit; font-size: 15px; font-weight: 500; text-transform: none; color: var(--k-gris); }
    .reference-saisie .effacer { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; font-size: 24px; color: var(--k-gris); background: none; border: 0; }
    .suggestions { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
    .suggestions button { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 52px; padding: 8px 14px; font: inherit; text-align: left; background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 14px; }
    .suggestions button:active { background: var(--k-surface-2); border-color: var(--k-marine); }
    .suggestions b { font-size: 18px; color: var(--k-nuit); }
    .suggestions small { flex: none; padding: 2px 10px; font-size: 12.5px; font-weight: 800; color: var(--k-vert); background: var(--k-vert-clair); border-radius: 999px; }
    .aucune { margin: 8px 2px 0; font-size: 14px; color: var(--k-erreur); }
    .reference-scannee { display: flex; align-items: center; gap: 12px; min-height: 64px; padding: 10px 16px; background: var(--k-surface); border: 2px solid var(--k-vert); border-radius: 18px; }
    .reference-scannee ion-icon { flex: none; font-size: 26px; color: var(--k-vert); }
    .reference-scannee b { font-size: 24px; font-weight: 900; color: var(--k-nuit); }
    .reference-scannee small { margin-left: auto; padding: 2px 10px; font-size: 12.5px; font-weight: 800; color: var(--k-vert); background: var(--k-vert-clair); border-radius: 999px; }
    .reference-scannee.vide { border-style: dashed; border-color: var(--k-bord); }
    .reference-scannee.vide ion-icon { color: var(--k-gris); }
    .reference-scannee.vide span { font-size: 15px; line-height: 1.3; color: var(--k-gris); }
    .fifo { margin-top: 18px; }
    .quantite { display: grid; grid-template-columns: 64px 1fr 64px; gap: 10px; }
    .quantite button { height: 64px; font-size: 28px; color: var(--k-marine); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; }
    .quantite button:active { background: var(--k-surface-2); }
    .quantite .valeur { display: grid; place-items: center; height: 64px; font-size: 32px; font-weight: 900; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; }
    .quantite button:disabled { opacity: 0.4; }
    .obligatoire { color: var(--k-rouge); }
    .destinations { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
    .destinations button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; height: 68px; font: inherit; font-size: 17px; font-weight: 900; color: var(--k-nuit); background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; transition: all 0.15s; }
    .destinations button ion-icon { font-size: 18px; color: var(--k-gris); }
    .destinations button.actif { color: #fff; background: var(--k-degrade-rouge); border-color: var(--k-rouge-fonce); box-shadow: 0 10px 20px -12px rgba(224, 34, 34, 0.9); transform: translateY(-2px); }
    .destinations button.actif ion-icon { color: #fff; }
    .erreur { display: flex; align-items: flex-start; gap: 8px; margin: 16px 0 0; padding: 12px 14px; font-weight: 600; line-height: 1.4; color: var(--k-erreur); background: var(--k-erreur-clair); border-radius: 14px; }
    .erreur ion-icon { flex: none; font-size: 20px; margin-top: 1px; }

    .resume { position: relative; display: flex; align-items: center; gap: 14px; padding: 16px; color: #fff; background: var(--k-degrade-rouge); border-radius: 24px; box-shadow: var(--k-ombre-forte); }
    .resume[data-statut='terminee'] { background: linear-gradient(150deg, #1fa463, #0f6b3a); }
    .resume[data-statut='annulee'] { background: linear-gradient(150deg, #7b8199, #4f556c); }
    .anneau { width: 76px; height: 76px; flex: none; transform: rotate(-90deg); }
    .fond-anneau { fill: none; stroke: rgba(255, 255, 255, 0.25); stroke-width: 5; }
    .valeur { fill: none; stroke: #fff; stroke-width: 5; stroke-linecap: round; transition: stroke-dashoffset 0.5s cubic-bezier(0.2, 0.8, 0.2, 1); }
    .compte { position: absolute; left: 16px; width: 76px; text-align: center; font-size: 24px; font-weight: 900; }
    .compte small { font-size: 14px; opacity: 0.8; }
    .infos { display: flex; flex-direction: column; min-width: 0; }
    .infos strong { font-size: 24px; line-height: 1.1; }
    .infos small { font-size: 14px; opacity: 0.9; }
    .dest { display: inline-flex; align-items: center; gap: 5px; align-self: flex-start; margin-top: 6px; padding: 2px 10px; font-weight: 900; color: var(--k-rouge); background: #fff; border-radius: 999px; }
    .resume[data-statut='terminee'] .dest { color: var(--k-vert); }
    .aide-ordre { font-size: 12.5px; color: var(--k-gris); }

    .parcours { position: relative; list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .parcours::before { content: ''; position: absolute; left: 21px; top: 26px; bottom: 26px; border-left: 3px dotted #c4cbe0; }
    .parcours li { position: relative; display: grid; grid-template-columns: 44px auto 1fr auto; align-items: center; gap: 10px; min-height: 66px; padding: 8px 12px 8px 0; background: var(--k-surface); border: 2px solid var(--k-bord); border-radius: 18px; }
    .parcours li.courant { border-color: var(--k-rouge); box-shadow: 0 0 0 4px rgba(224, 34, 34, 0.12); }
    .parcours li.fait { background: #f3fbf6; border-color: #cdebd9; }
    .arret { display: grid; place-items: center; width: 34px; height: 34px; margin-left: 4px; font-weight: 900; color: #fff; background: var(--k-nuit); border-radius: 50%; box-shadow: 0 0 0 4px var(--k-surface); }
    li.courant .arret { background: var(--k-rouge); }
    li.fait .arret { background: var(--k-vert); font-size: 20px; }
    .code { font-size: 22px; }
    li.fait .code { opacity: 0.55; }
    .detail { display: flex; flex-direction: column; min-width: 0; line-height: 1.2; }
    .detail b { font-size: 14px; }
    .detail small { font-size: 12.5px; color: var(--k-gris); }
    .qte { font-size: 20px; font-weight: 900; color: var(--k-nuit); }
    .partiel { font-size: 15px; color: var(--k-rouge); }
    .libre { margin: -4px 0 10px; font-size: 13.5px; line-height: 1.4; color: var(--k-gris); }
    .detail .wip { align-self: flex-start; margin-top: 3px; padding: 1px 8px; font-weight: 800; color: #fff; background: #e07b00; border-radius: 999px; }
    .detail .niveau-prendre { align-self: flex-start; margin-top: 4px; padding: 2px 10px; font-size: 15px; font-weight: 900; color: #fff; background: var(--k-rouge); border-radius: 8px; }
    .detail .hors-fifo { align-self: flex-start; margin-top: 3px; padding: 1px 8px; font-weight: 800; color: #8a4b00; background: #fff1d6; border-radius: 999px; }
    app-resultat { margin: 14px 0; }
    .resume + .k-etapes, .resume + app-resultat { margin-top: 14px; }
    .sans { margin-top: 12px; }
    .annuler-sortie { display: block; width: 100%; min-height: 52px; margin-top: 14px; font: inherit; font-weight: 700; color: var(--k-erreur); background: none; border: 0; }
  `,
})
export class ExportPage implements OnInit {
  readonly nombre = nombre;
  private service = inject(ExportService);
  private descentes = inject(DescenteService);
  private retour = inject(RetourService);
  private alertes = inject(AlertController);
  private auth = inject(AuthService);
  readonly navigation = inject(NavigationService);
  readonly estAdmin = computed(() => this.auth.session()?.utilisateur.role === 'admin');
  readonly monMatricule = computed(() => this.auth.session()?.utilisateur.matricule ?? null);
  readonly destinations = DESTINATIONS;

  readonly chargement = signal(true);
  readonly envoi = signal(false);
  readonly erreur = signal('');
  readonly prep = signal<PreparationExport | null>(null);
  // carton ouvert à descendre avant toute autre sortie
  readonly descente = signal<Descente | null>(null);
  readonly resultat = signal<ResultatControle | null>(null);
  readonly emplacement = signal<{ texte: string | null; manuel: boolean } | null>(null);
  readonly destination = signal<Destination | null>(null);
  // Demandes de la production (filistes, migration 048)
  private demandesService = inject(DemandesService);
  readonly demandes = signal<DemandeMateriel[]>([]);
  // une carte par demande (ses articles ensemble), dans l'ordre du serveur : urgentes d'abord, puis la plus ancienne
  readonly groupesDemandes = computed(() => {
    const map = new Map<string, DemandeMateriel[]>();
    for (const d of this.demandes()) map.set(d.groupe, [...(map.get(d.groupe) ?? []), d]);
    return [...map.entries()].map(([groupe, lignes]) => ({
      groupe, lignes, destination: lignes[0].destination, urgente: lignes.some((l) => !!l.urgente),
      date_demande: lignes[0].date_demande, matricule: lignes[0].demandeur_matricule,
      statut: lignes.some((l) => l.statut === 'en_attente') ? 'en_attente' : 'en_preparation',
      faits: lignes.filter((l) => l.statut === 'servie' || l.statut === 'refusee').length,
    }));
  });
  // demandes (pas articles) qui attendent encore : le total, toutes familles
  readonly demandesEnAttente = computed(() => this.groupesDemandes().filter((g) => g.statut === 'en_attente').length);
  // chaque magasinier gère un produit : Toutes, Bobines, Cosses, Connecteurs (Autres : référence inconnue), avec le nombre
  // de demandes en attente ; le choix reste sur le téléphone
  readonly familleDemandes = signal<string>(lireFamilleDemandes());
  readonly famillesDemandes = computed(() => {
    const attente = this.groupesDemandes().filter((g) => g.statut === 'en_attente');
    const nb = (cle: string) => attente.filter((g) => this.dansFamille(g.lignes, cle)).length;
    const liste = [
      { cle: 'tout', libelle: 'Toutes', nombre: attente.length },
      { cle: 'bobine', libelle: 'Bobines', nombre: nb('bobine') },
      { cle: 'cosse', libelle: 'Cosses', nombre: nb('cosse') },
      { cle: 'connecteur', libelle: 'Connecteurs', nombre: nb('connecteur') },
      { cle: 'autre', libelle: 'Autres', nombre: nb('autre') },
    ];
    return liste.filter((f) => f.cle !== 'autre' || f.nombre > 0 || this.familleDemandes() === 'autre');
  });
  readonly libelleFamille = computed(() => ({ bobine: 'bobines', cosse: 'cosses', connecteur: 'connecteurs', autre: 'références inconnues' })[this.familleDemandes()] ?? 'la production');
  readonly groupesAffiches = computed(() => {
    const f = this.familleDemandes();
    return f === 'tout' ? this.groupesDemandes() : this.groupesDemandes().filter((g) => this.dansFamille(g.lignes, f));
  });
  readonly demandeChoisie = signal<DemandeMateriel | null>(null);
  readonly refus = signal<number | null>(null);
  readonly motifs = ['Stock insuffisant', 'Référence pas en stock', 'Demande en double'];
  motifRefus = '';
  reference = '';
  quantite = 1;
  // connecteurs : sortie par carton entier ou par sachet (le magasinier choisit à la préparation)
  readonly typeReference = signal<string | null>(null);
  readonly modeSortie = signal<'carton' | 'sachet'>('carton');
  // Saisie au clavier : références en stock proposées pendant la frappe
  readonly suggestions = signal<{ reference: string; type: string; disponible: number }[]>([]);
  readonly rechercheFaite = signal(false);
  readonly referenceChoisie = signal(false);
  private attenteRecherche: ReturnType<typeof setTimeout> | undefined;
  readonly max = Math.max;

  // Prochain prélèvement dans l'ordre FIFO (le magasinier peut en faire un autre d'abord)
  readonly prochain = computed<LignePreparation | undefined>(() => this.prep()?.lignes.find((l) => !l.valide));
  // Place WIP P1 scannée : le QR « référence seule » de la bobine est accepté (règle « WIP : référence seulement »,
  // le serveur décide) ; ailleurs, seul le ticket vert complet
  readonly referenceWip = computed<string | null>(() => {
    const p = this.prep();
    const e = this.emplacement()?.texte;
    return p && e && p.lignes.some((l) => !l.valide && l.wip && l.emplacement === e) ? p.reference : null;
  });
  // Bobine WIP à prendre : le niveau le plus entamé (1, puis 2, puis 3) de la place scannée, sinon du prochain prélèvement
  readonly niveauAPrendre = computed<string | null>(() => {
    const p = this.prep();
    const e = this.emplacement()?.texte;
    const ici = p?.lignes.find((l) => !l.valide && l.wip && l.emplacement === e && l.niveau_a_prendre);
    return ici?.niveau_a_prendre ?? null;
  });
  readonly aProduitNonRange = computed(() => !!this.prep()?.lignes.some((l) => !l.valide && l.emplacement === null));
  // « Pas de ticket de carton » (sortie par sachet) : comptage des sachets du carton, commencé ici ou déjà sur le serveur
  readonly comptageOuvert = signal(false);
  readonly enComptage = computed(() => this.comptageOuvert() || (this.prep()?.comptage?.sachets ?? 0) > 0);
  readonly avancement = computed(() => {
    const p = this.prep();
    if (p?.mode === 'sachet') return p.quantite ? Math.min((p.sachets_pris ?? 0) / p.quantite, 1) : 0;
    return p && p.lignes.length ? (p.lignes.length - p.restants) / p.lignes.length : 0;
  });

  // « Retour » revient à l'étape d'avant : scanner de référence ouvert, emplacement scanné, sortie finie
  readonly enEtape = computed(() => {
    if (this.descente()) return false; // « Retour » = menu ; la descente reste à faire
    const p = this.prep();
    return !!p && (p.statut !== 'en_cours' || !!this.emplacement());
  });

  constructor() {
    addIcons({ checkmark, closeOutline, qrCodeOutline, remove, add, arrowForward, alertCircle, cubeOutline, flagOutline, layersOutline, homeOutline, searchOutline, closeCircle, personOutline, timeOutline, chatbubbleOutline, playOutline, refreshOutline, flash, checkmarkCircle, personCircle });
  }

  // Une sortie commencée est reprise (application fermée, téléphone éteint…)
  async ngOnInit(): Promise<void> {
    try {
      const [prep, descente] = await Promise.all([this.service.enCours(), this.descentes.enCours()]);
      this.prep.set(prep);
      this.descente.set(descente);
      if (!prep) void this.chargerDemandes();
    } catch (e) {
      this.erreur.set(this.messageErreur(e as HttpErrorResponse));
    } finally {
      this.chargement.set(false);
    }
  }

  libelleType(p: PreparationExport): string {
    return p.type ? LIBELLES_TYPE[p.type] + (p.taille_bobine ? ' · ' + p.taille_bobine : '') : '';
  }

  // Référence tapée au clavier : on cherche les références en stock qui la contiennent
  taperReference(texte: string): void {
    this.reference = String(texte ?? '').toUpperCase();
    this.referenceChoisie.set(false);
    this.typeReference.set(null);
    this.modeSortie.set('carton');
    this.rechercheFaite.set(false);
    this.erreur.set('');
    clearTimeout(this.attenteRecherche);
    const q = this.reference.trim();
    if (!q) return this.suggestions.set([]);
    this.attenteRecherche = setTimeout(async () => {
      try {
        const l = await this.service.references(q);
        if (this.reference.trim() !== q) return; // le texte a changé entre-temps
        // référence exacte trouvée : elle est choisie
        if (l.length === 1 && l[0].reference === q) return this.choisirReference(q, l[0].type);
        this.suggestions.set(l);
      } catch {
        this.suggestions.set([]);
      } finally {
        this.rechercheFaite.set(true);
      }
    }, 250);
  }

  // type : famille de la référence (connecteur : choix Carton / Sachet) ; inconnu (ticket scanné) : demandé au serveur
  choisirReference(ref: string, type?: string | null): void {
    clearTimeout(this.attenteRecherche);
    if (ref !== this.reference) this.modeSortie.set('carton');
    this.reference = ref;
    this.referenceChoisie.set(true);
    this.suggestions.set([]);
    this.typeReference.set(type ?? null);
    if (type === undefined) void this.chercherType(ref);
  }

  private async chercherType(ref: string): Promise<void> {
    try {
      const l = await this.service.references(ref);
      if (this.reference === ref) this.typeReference.set(l.find((x) => x.reference === ref)?.type ?? null);
    } catch {
      // pas de réseau : la sortie se fera par carton
    }
  }

  // Ticket scanné dans le formulaire : on garde la référence (le lot est choisi par le FIFO)
  lireReference(l: Lecture): void {
    this.retour.lu();
    this.choisirReference(referenceEtLot(l.texte).reference);
    this.erreur.set('');
    this.resultat.set({
      uuid: '', controle: 'export', resultat: 'reference_lue', couleur: 'vert', titre: `Référence ${this.reference}`,
      message: 'Choisissez la quantité et la destination, puis « Préparer la sortie ».', produit: null, quantite_ticket: null,
      quantite_attendue: null, ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: l.manuel, date: new Date().toISOString(),
    });
    this.retour.signaler('vert');
  }

  // Sortie finie : le ticket scanné prépare tout de suite la demande suivante
  sortieSuivante(l: Lecture): void {
    this.nouvelle();
    this.lireReference(l);
  }

  async preparer(): Promise<void> {
    const d = this.destination();
    if (!d || this.envoi() || !this.reference.trim()) return;
    this.envoi.set(true);
    this.erreur.set('');
    try {
      const mode = this.typeReference() === 'connecteur' ? this.modeSortie() : 'carton';
      this.prep.set(await this.service.preparer(this.reference.trim().toUpperCase(), Number(this.quantite), d, this.demandeChoisie()?.id, mode));
      this.demandeChoisie.set(null);
      this.resultat.set(null);
      this.emplacement.set(null);
    } catch (e) {
      const err = e as HttpErrorResponse;
      if (err.error?.code === 'descente_requise' && err.error.descente) this.descente.set(err.error.descente);
      else this.erreur.set(this.messageErreur(err));
      this.retour.signaler('rouge');
      void this.chargerDemandes();
    } finally {
      this.envoi.set(false);
    }
  }

  // Descente finie : on revient où on en était (sortie terminée, ou nouvelle sortie)
  descenteFinie(r: ResultatControle): void {
    this.descente.set(null);
    this.resultat.set(r);
  }

  lireEmplacement(l: Lecture): void {
    this.retour.lu();
    this.resultat.set(null);
    this.emplacement.set({ texte: codeEmplacement(l.texte), manuel: l.manuel });
  }

  sansEmplacement(): void {
    this.resultat.set(null);
    this.emplacement.set({ texte: null, manuel: true });
  }

  changerEmplacement(): void {
    this.emplacement.set(null);
  }

  async lireProduit(l: Lecture): Promise<void> {
    const p = this.prep();
    const e = this.emplacement();
    if (!p || !e || this.envoi()) return;
    this.envoi.set(true);
    this.retour.lu();
    try {
      const r = await this.service.scanner(p.id, e.texte, l.texte, e.manuel || l.manuel);
      this.resultat.set(r);
      if (r.preparation) this.prep.set(r.preparation);
      if (r.descente) this.descente.set(r.descente);
      this.retour.signaler(r.couleur);
      // Bon prélèvement : on passe à l'emplacement suivant, sauf s'il est au même endroit (pas besoin de
      // rescanner l'étiquette). Mauvais produit : on reste au même emplacement.
      const suivant = this.prochain();
      const memePlace = r.couleur === 'vert' && !!e.texte && suivant?.emplacement === e.texte;
      if (p.mode === 'sachet') {
        // sortie par sachet : on reste à l'emplacement (carton ouvert, ou autre carton à scanner ici)
        if (['faux_emplacement', 'emplacement_inconnu', 'preparation_close', 'stock_modifie'].includes(r.resultat)) this.emplacement.set(null);
      } else if (r.resultat !== 'mauvais_produit' && !memePlace) this.emplacement.set(null);
    } catch (err) {
      this.resultat.set({
        uuid: '', controle: 'export', resultat: 'erreur', couleur: 'rouge', titre: 'Contrôle impossible',
        message: this.messageErreur(err as HttpErrorResponse), produit: null, quantite_ticket: null, quantite_attendue: null,
        ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
      });
      this.retour.signaler('rouge');
    } finally {
      this.envoi.set(false);
    }
  }

  // Sortie par sachet : le ticket du sachet pris dans le carton ouvert
  async lireSachet(l: Lecture): Promise<void> {
    const p = this.prep();
    if (!p || this.envoi()) return;
    this.envoi.set(true);
    this.retour.lu();
    const place = this.emplacement()?.texte ?? p.carton?.emplacement ?? null;
    try {
      const r = await this.service.sachet(p.id, l.texte, l.manuel);
      this.resultat.set(r);
      if (r.preparation) this.prep.set(r.preparation);
      this.retour.signaler(r.couleur);
      // carton vide : le carton suivant, au même emplacement ou ailleurs
      const apres = this.prep();
      if (apres && !apres.carton) {
        if (apres.statut === 'en_cours' && place && this.prochain()?.emplacement === place) this.emplacement.set({ texte: place, manuel: false });
        else this.emplacement.set(null);
      }
    } catch (err) {
      this.resultat.set({
        uuid: '', controle: 'export', resultat: 'erreur', couleur: 'rouge', titre: 'Contrôle impossible',
        message: this.messageErreur(err as HttpErrorResponse), produit: null, quantite_ticket: null, quantite_attendue: null,
        ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
      });
      this.retour.signaler('rouge');
    } finally {
      this.envoi.set(false);
    }
  }

  // « Pas de ticket de carton » : le carton n'a pas de ticket de l'application ; ses sachets sont comptés un par un
  commencerComptage(): void {
    this.resultat.set(null);
    this.comptageOuvert.set(true);
  }

  // Comptage : le ticket d'un sachet du carton (à l'emplacement scanné)
  async compterSachet(l: Lecture): Promise<void> {
    const p = this.prep();
    const e = this.emplacement();
    if (!p || !e?.texte || this.envoi()) return;
    this.envoi.set(true);
    this.retour.lu();
    try {
      const r = await this.service.compterSachet(p.id, e.texte, l.texte, e.manuel || l.manuel);
      this.resultat.set(r);
      if (r.preparation) this.prep.set(r.preparation);
      this.retour.signaler(r.couleur);
      if (['faux_emplacement', 'preparation_close'].includes(r.resultat)) this.emplacement.set(null);
    } catch (err) {
      this.erreurScan(err as HttpErrorResponse, 'Contrôle impossible');
    } finally {
      this.envoi.set(false);
    }
  }

  // Tous les sachets comptés : le ticket du carton est créé ; il s'imprime sur le web, puis il est scanné ici
  async creerCarton(): Promise<void> {
    const p = this.prep();
    if (!p || this.envoi()) return;
    this.envoi.set(true);
    try {
      const r = await this.service.creerCarton(p.id);
      this.resultat.set(r);
      if (r.preparation) this.prep.set(r.preparation);
      this.retour.signaler(r.couleur);
      if (r.resultat === 'carton_compte') this.comptageOuvert.set(false);
    } catch (err) {
      this.erreurScan(err as HttpErrorResponse, 'Ticket non créé');
    } finally {
      this.envoi.set(false);
    }
  }

  async confirmerAnnulerComptage(): Promise<void> {
    const p = this.prep();
    if (!p) return;
    if (!(p.comptage?.sachets)) {
      this.comptageOuvert.set(false);
      return;
    }
    const alerte = await this.alertes.create({
      header: 'Annuler le comptage ?',
      message: `Les ${p.comptage.sachets} sachet(s) comptés sont oubliés (rien n'est créé). Remettez-les dans le carton.`,
      buttons: [
        { text: 'Continuer le comptage', role: 'cancel' },
        { text: 'Annuler le comptage', role: 'destructive', handler: () => this.annulerComptage(p.id) },
      ],
    });
    await alerte.present();
  }

  private async annulerComptage(id: number): Promise<void> {
    this.envoi.set(true);
    try {
      this.prep.set(await this.service.annulerComptage(id));
      this.comptageOuvert.set(false);
      this.resultat.set(null);
    } catch (err) {
      this.erreurScan(err as HttpErrorResponse, 'Comptage gardé');
    } finally {
      this.envoi.set(false);
    }
  }

  private erreurScan(err: HttpErrorResponse, titre: string): void {
    this.resultat.set({
      uuid: '', controle: 'export', resultat: 'erreur', couleur: 'rouge', titre,
      message: this.messageErreur(err), produit: null, quantite_ticket: null, quantite_attendue: null,
      ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
    });
    this.retour.signaler('rouge');
  }

  // Sortie par sachet : le carton ouvert n'est pas le bon (aucun sachet pris dedans)
  async changerCarton(): Promise<void> {
    const p = this.prep();
    if (!p || this.envoi()) return;
    this.envoi.set(true);
    try {
      this.prep.set(await this.service.changerCarton(p.id));
      this.resultat.set(null);
    } catch (e) {
      this.resultat.set({
        uuid: '', controle: 'export', resultat: 'erreur', couleur: 'orange', titre: 'Carton gardé',
        message: this.messageErreur(e as HttpErrorResponse), produit: null, quantite_ticket: null, quantite_attendue: null,
        ecart: null, emplacements_prevus: [], emplacement_scanne: null, saisie_manuelle: false, date: new Date().toISOString(),
      });
    } finally {
      this.envoi.set(false);
    }
  }

  async confirmerAnnulation(): Promise<void> {
    const p = this.prep();
    if (!p) return;
    const alerte = await this.alertes.create({
      header: 'Annuler la sortie ?',
      message: this.prep()?.mode === 'sachet'
        ? 'Rien ne sortira du stock. Remettez les sachets déjà pris dans leur carton.'
        : 'Rien ne sortira du stock. Remettez en place les produits déjà pris.',
      buttons: [
        { text: 'Continuer la sortie', role: 'cancel' },
        { text: 'Annuler la sortie', role: 'destructive', handler: () => this.annuler(p.id) },
      ],
    });
    await alerte.present();
  }

  private async annuler(id: number): Promise<void> {
    try {
      this.prep.set(await this.service.annuler(id));
      this.resultat.set(null);
      this.emplacement.set(null);
      this.comptageOuvert.set(false);
    } catch (e) {
      this.erreur.set(this.messageErreur(e as HttpErrorResponse));
    }
  }

  precedent(): void {
    const p = this.prep();
    if (p && p.statut !== 'en_cours') this.nouvelle();
    else this.changerEmplacement();
  }

  nouvelle(): void {
    this.prep.set(null);
    this.resultat.set(null);
    this.comptageOuvert.set(false);
    this.emplacement.set(null);
    this.erreur.set('');
    this.reference = '';
    this.suggestions.set([]);
    this.referenceChoisie.set(false);
    this.quantite = 1;
    this.typeReference.set(null);
    this.modeSortie.set('carton');
    this.destination.set(null);
    this.demandeChoisie.set(null);
    this.refus.set(null);
    void this.chargerDemandes();
  }

  private dansFamille(lignes: DemandeMateriel[], cle: string): boolean {
    return lignes.some((l) => (l.famille ?? 'autre') === cle);
  }

  choisirFamille(cle: string): void {
    this.familleDemandes.set(cle);
    try {
      localStorage.setItem(CLE_FAMILLE_DEMANDES, cle);
    } catch {
      // le choix sera redemandé
    }
  }

  async chargerDemandes(): Promise<void> {
    try {
      this.demandes.set(await this.demandesService.aServir());
    } catch {
      // pas de réseau : la liste reviendra
    }
  }

  // « Préparer » : la sortie de la quantité demandée est lancée tout de suite (FIFO) ; si le stock ne suffit pas (ou
  // ancienne demande sans quantité), le formulaire est pré-rempli et le magasinier choisit la quantité
  // Connecteur : le magasinier choisit d'abord Carton ou Sachet (la quantité compte dans l'unité choisie)
  async servir(d: DemandeMateriel): Promise<void> {
    this.refus.set(null);
    let mode: 'carton' | 'sachet' = 'carton';
    if (d.famille === 'connecteur') {
      const choix = await this.demanderMode(d);
      if (!choix) return;
      mode = choix;
    }
    this.choisirReference(d.reference, d.famille ?? null);
    this.modeSortie.set(mode);
    this.destination.set(d.destination as Destination);
    this.demandeChoisie.set(d);
    const disponible = d.disponible ?? 0;
    if (mode === 'sachet') {
      // des sachets : il suffit d'un carton au stock pour commencer
      this.quantite = Math.max(1, d.quantite ?? 1);
      if (d.quantite && disponible) void this.preparer();
      return;
    }
    this.quantite = Math.max(1, Math.min(d.quantite ?? 1, disponible || 1));
    if (d.quantite && d.quantite <= disponible) void this.preparer();
  }

  private demanderMode(d: DemandeMateriel): Promise<'carton' | 'sachet' | null> {
    return new Promise((resolve) => {
      let choix: 'carton' | 'sachet' | null = null;
      void this.alertes.create({
        header: `${d.reference} : carton ou sachet ?`,
        message: `Quantité demandée : ${d.quantite ?? '—'}. Carton : les cartons entiers sortent. Sachet : vous scannez le ticket du carton, puis celui de chaque sachet pris ; le carton reste au stock et son ticket est refait.`,
        buttons: [
          { text: 'Retour', role: 'cancel' },
          { text: 'Carton', handler: () => { choix = 'carton'; } },
          { text: 'Sachet', handler: () => { choix = 'sachet'; } },
        ],
      }).then(async (a) => {
        await a.present();
        await a.onDidDismiss();
        resolve(choix);
      });
    });
  }

  oublierDemande(): void {
    this.demandeChoisie.set(null);
  }

  ouvrirRefus(d: DemandeMateriel): void {
    this.motifRefus = '';
    this.refus.set(d.id);
  }

  async refuser(d: DemandeMateriel): Promise<void> {
    if (!this.motifRefus.trim()) return;
    this.envoi.set(true);
    try {
      await this.demandesService.refuser(d.id, this.motifRefus.trim());
      this.refus.set(null);
      if (this.demandeChoisie()?.id === d.id) this.demandeChoisie.set(null);
    } catch (e) {
      this.erreur.set(this.messageErreur(e as HttpErrorResponse));
    } finally {
      this.envoi.set(false);
      await this.chargerDemandes();
    }
  }

  private messageErreur(e: HttpErrorResponse): string {
    if (e.status === 0 || (e.status >= 500 && !e.error?.message)) return 'Pas de réseau : la sortie demande le Wi-Fi. Réessayez.';
    return e.error?.message ?? `Erreur ${e.status}`;
  }
}

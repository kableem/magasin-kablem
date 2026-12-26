import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { formatNombre } from '../../services/reception';
import { ArticleService, TAILLES_PALETTE, TypeCosse } from '../../services/article';

type Famille = 'bobine' | 'bobine_wip' | 'cosse' | 'carton_cosse' | 'connecteur';
interface Probleme { champ: 'reference' | 'nombre' | 'niveau' | 'lot' | 'data'; message: string; sorte: string | null }
// Ligne du fichier GEST : valeurs du fichier (corrigeables) + analyse du serveur
interface LigneImport {
  n: number | null;
  id: string;
  reference: string;
  punto: string;
  lot: string;
  qta: string;
  stdpack: string;
  data: string;
  nombre_saisi: number | null;
  niveau_saisi: number | null;
  lot_accepte: boolean;
  nombre_verifie: boolean;
  retiree: boolean;
  entame_saisi: boolean | null; // connecteur : « entamé » coché / décoché à la main (null : proposé par l'analyse)
  code: string | null;
  numero: string | null;
  famille: Famille | null;
  nombre: number | null;
  pieces: number | null; // pièces de chaque produit (stdpack), comme la quantité du ticket vert
  niveau: number | null; // bobine WIP : niveau 1, 2 ou 3 (qta du fichier)
  date: string | null;
  etat: 'ok' | 'corriger' | 'ignoree';
  problemes: Probleme[];
  motif: string | null;
  // connecteurs déjà entamés dans l'ancienne application : entames cartons de pieces_entame pièces (plein : pieces_normales)
  entame_possible: boolean;
  entame_suggere: boolean;
  entame: boolean;
  entames: number;
  pieces_entame: number | null;
  pieces_normales: number | null;
}
interface Resume {
  total: number;
  ok: number;
  corriger: number;
  ignorees: number;
  produits: number;
  entames: number; // cartons de connecteurs entamés (nouveau ticket à imprimer)
  familles: Record<Famille, { lignes: number; produits: number; emplacements: number }>;
}
// Référence à ajouter au catalogue depuis sa ligne
interface EditionArticle { n: number | null; reference: string; famille: 'bobine' | 'cosse' | 'connecteur'; parPalette: number; typeCosse: TypeCosse; categorie: string }
interface Analyse { feuille?: string; lignes: LigneImport[]; resume: Resume }

type Filtre = 'tout' | 'corriger' | 'ok' | 'ignoree' | 'entame';
const LIBELLES: Record<Famille, string> = { bobine: 'Bobines', bobine_wip: 'Bobines WIP', cosse: 'Cosses', carton_cosse: 'Cartons de cosses', connecteur: 'Connecteurs' };
const MAX_AFFICHEES = 250;

// Import du stock depuis le fichier Excel du magasin (feuille « GEST »), administrateur seulement.
// Le serveur lit le fichier et analyse chaque ligne ; ici on corrige (référence, emplacement, lot, nombre, niveau WIP, date),
// on retire des lignes, puis « Remplacer tout le stock » (confirmation REMPLACER).
@Component({
  selector: 'app-import-stock',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="fond" (click)="fermer.emit()">
      <div class="modale modale-import" (click)="$event.stopPropagation()">
        <header class="entete">
          <div>
            <h2>Importer le stock (fichier Excel du magasin)</h2>
            <p>Feuille <b>GEST</b> : Codice, Punto presa, lotto, qta, stdpack, data. Nombre de produits = <b>qta ÷ stdpack</b> ; pièces de chaque produit = <b>stdpack</b> (comme la quantité du ticket vert).
              Bobines WIP : une bobine par ligne, qta = son <b>niveau</b> (1, 2 ou 3), pièces inconnues ; seule la <b>référence</b> compte (lot gardé tel quel, date illisible = date de l'import).
              Familles importées : bobines, bobines WIP, cosses, cartons de cosses et connecteurs. <b>Tout le stock actuel est remplacé.</b>
              Connecteurs : le lot doit être celui du ticket ; un carton <b>entamé</b> (proposé quand il a moins de pièces que le carton habituel, ou le reste de qta ÷ stdpack) reçoit un nouveau ticket à imprimer dans « Tickets connecteurs ».</p>
          </div>
          <button type="button" class="icone-btn" (click)="fermer.emit()" aria-label="Fermer">
            <svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" /></svg>
          </button>
        </header>

        <div class="corps">
          <section class="colonne-gauche">
            <input #fichier type="file" accept=".xlsx,.xls,.ods" hidden (change)="choisir(fichier)" />
            <button type="button" class="depot" [class.charge]="!!nomFichier()" [disabled]="lecture()" (click)="fichier.click()"
              (dragover)="$event.preventDefault()" (drop)="deposer($event)">
              <svg viewBox="0 0 24 24"><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm-1 7V3.5L18.5 9H13z" /></svg>
              @if (lecture()) {
                <b>Lecture du fichier…</b>
              } @else if (nomFichier()) {
                <b>{{ nomFichier() }}</b>
                <small>Feuille {{ feuille() }} · cliquez pour un autre fichier</small>
              } @else {
                <b>Déposez le fichier ici</b>
                <small>ou cliquez pour le choisir · .xlsx, .xls, .ods</small>
              }
            </button>

            @if (resume(); as r) {
              <div class="titre-cat">Catégorie à importer</div>
              <button type="button" class="famille tout" [class.choisie]="categorie() === null" (click)="choisirCategorie(null)">
                <span>Tout le fichier</span>
                <small>{{ nombre(r.produits) }} produit(s) prêts · {{ r.corriger }} à corriger · remplace tout le stock</small>
              </button>
              <div class="familles">
                @for (f of familles; track f) {
                  <button type="button" class="famille" [attr.data-famille]="f" [class.choisie]="categorie() === f" (click)="choisirCategorie(f)">
                    <b>{{ nombre(r.familles[f].produits) }}</b>
                    <span>{{ libelles[f] }}</span>
                    <small>{{ r.familles[f].lignes }} prête(s) · {{ aCorrigerDe(f) }} à corriger</small>
                    @if (importees().includes(f)) { <em class="fait">✓ ajoutée au stock</em> }
                    @else if (stockApp()?.[f]) { <em class="deja">{{ nombre(stockApp()![f]) }} déjà en stock</em> }
                  </button>
                }
              </div>
            }
          </section>

          <section class="colonne-droite">
            @if (erreur()) {
              <p class="erreur">{{ erreur() }}</p>
            }
            @if (resume(); as r) {
              <div class="compteurs">
                <div class="compteur"><b>{{ nombre(r.ok) }}</b><small>lignes prêtes</small></div>
                <div class="compteur" [class.alerte]="r.corriger"><b>{{ nombre(r.corriger) }}</b><small>à corriger</small></div>
                <div class="compteur"><b>{{ nombre(r.ignorees) }}</b><small>ignorées</small></div>
                <div class="compteur"><b>{{ nombre(r.produits) }}</b><small>produits importés</small></div>
                @if (r.entames) { <div class="compteur entames"><b>{{ nombre(r.entames) }}</b><small>cartons entamés (nouveau ticket)</small></div> }
              </div>
              <div class="outils">
                <div class="filtres">
                  @for (f of filtres; track f.valeur) {
                    <button type="button" [class.actif]="filtre() === f.valeur" (click)="filtre.set(f.valeur)">{{ f.libelle }} <span>{{ compte(f.valeur) }}</span></button>
                  }
                </div>
                <input class="recherche" placeholder="Référence, emplacement, lot…" [ngModel]="recherche()" (ngModelChange)="recherche.set($event)" />
              </div>
              <div class="table-import">
                <table>
                  <colgroup><col class="c-n" /><col class="c-ref" /><col class="c-punto" /><col class="c-fam" /><col class="c-lot" /><col class="c-qta" /><col class="c-nb" /><col class="c-pc" /><col class="c-date" /><col class="c-act" /></colgroup>
                  <thead>
                    <tr><th>Ligne</th><th>Référence</th><th>Punto presa</th><th>Famille</th><th>Lot</th><th class="droite">qta ÷ stdpack</th><th class="droite">Nombre</th><th class="droite">Pièces / niveau</th><th>Date</th><th></th></tr>
                  </thead>
                  <tbody>
                    @for (l of affichees(); track l.n) {
                      <tr [attr.data-etat]="l.etat">
                        <td class="n">{{ l.n }}</td>
                        <td>
                          @if (aProbleme(l, 'reference')) {
                            <input class="mono" [ngModel]="l.reference" (change)="modifier(l, 'reference', $any($event.target).value)" />
                          } @else { <b class="mono">{{ l.reference }}</b> }
                        </td>
                        <td>
                          @if (l.etat === 'ignoree' && !l.retiree || aProbleme(l, 'reference')) {
                            <input class="mono court" [ngModel]="l.punto" (change)="modifier(l, 'punto', $any($event.target).value)" />
                          } @else { <span class="mono">{{ l.punto }}</span> }
                        </td>
                        <td>@if (l.famille) { <span class="type" [attr.data-famille]="l.famille">{{ libelles[l.famille] }}</span> }</td>
                        <td>
                          @if (aProbleme(l, 'lot')) {
                            <div class="cellule-lot"><input class="mono" [ngModel]="l.lot" (change)="modifier(l, 'lot', $any($event.target).value)" />
                            @if (l.famille !== 'connecteur') {
                              <button type="button" class="mini" (click)="modifier(l, 'lot_accepte', true)" title="Garder ce lot tel quel">Garder</button>
                            }</div>
                          } @else { <span class="mono">{{ l.lot }}</span> }
                        </td>
                        <td class="droite mono">
                          @if (aProbleme(l, 'nombre') && l.famille !== 'bobine_wip') {
                            <!-- qta et stdpack corrigeables : le nombre et les pièces se recalculent -->
                            <div class="qta-std">
                              <input class="nombre" [ngModel]="l.qta" (change)="modifier(l, 'qta', $any($event.target).value)" title="qta" />
                              <span>÷</span>
                              <input class="nombre" [ngModel]="l.stdpack" (change)="modifier(l, 'stdpack', $any($event.target).value)" title="stdpack" />
                            </div>
                          } @else { {{ l.qta }} ÷ {{ l.stdpack }} }
                        </td>
                        <td class="droite">
                          @if (aSorte(l, 'carton_1')) {
                            <b>{{ l.nombre }}</b>
                            <button type="button" class="mini" (click)="modifier(l, 'nombre_verifie', true)" title="Vérifié : ce carton n'a qu'une cosse">Garder 1</button>
                          } @else if (aProbleme(l, 'nombre') || l.nombre_saisi !== null) {
                            <input class="nombre" type="number" min="1" [ngModel]="l.nombre_saisi ?? ''" (change)="modifier(l, 'nombre_saisi', $any($event.target).value)" />
                          } @else { <b>{{ l.nombre }}</b> }
                        </td>
                        <td class="droite">
                          @if (l.famille === 'bobine_wip') {
                            @if (aProbleme(l, 'niveau') || l.niveau_saisi !== null) {
                              <select class="niveau" [ngModel]="l.niveau_saisi ?? ''" (ngModelChange)="modifier(l, 'niveau_saisi', $event)">
                                <option value="" disabled>Niveau…</option>
                                <option [ngValue]="1">Niveau 1</option><option [ngValue]="2">Niveau 2</option><option [ngValue]="3">Niveau 3</option>
                              </select>
                            } @else if (l.niveau) { <span class="niveau-wip">Niveau {{ l.niveau }}</span> }
                          } @else if (l.famille === 'connecteur' && l.entame_possible) {
                            <!-- carton déjà entamé dans l'ancienne application : nouveau ticket à l'import -->
                            @if (l.entame) {
                              <span class="pcs-entame" title="Pièces restantes du carton entamé (carton plein : {{ nombre(l.pieces_normales ?? 0) }} pcs)">{{ texteEntame(l) }}</span>
                            } @else if (l.pieces) { <span title="Pièces de chaque produit">{{ nombre(l.pieces) }} pcs</span> }
                            <label class="coche-entame" [class.propose]="l.entame_suggere" [attr.title]="l.entame_suggere ? 'Proposé : moins de pièces que le carton habituel de cette référence' : 'Carton déjà entamé (sachets sortis)'">
                              <input type="checkbox" [checked]="l.entame" (change)="modifier(l, 'entame_saisi', $any($event.target).checked)" /> entamé
                            </label>
                          } @else if (l.pieces) {
                            <span title="Pièces de chaque produit">{{ nombre(l.pieces) }} pcs</span>
                          } @else if (l.nombre) { <span class="gris" title="qta ne fait pas nombre × stdpack : pièces inconnues">—</span> }
                        </td>
                        <td>
                          @if (aProbleme(l, 'data')) {
                            <input type="date" [ngModel]="dateIso(l.data)" (change)="modifier(l, 'data', $any($event.target).value)" />
                          } @else { {{ l.data }} }
                        </td>
                        <td>
                          @if (l.etat === 'ok') { <span class="ok">✓</span> }
                          @if (l.retiree) {
                            <button type="button" class="mini" (click)="modifier(l, 'retiree', false)">Remettre</button>
                          } @else if (l.etat !== 'ignoree') {
                            <button type="button" class="mini rouge" (click)="modifier(l, 'retiree', true)" title="Ne pas importer cette ligne">Retirer</button>
                          }
                        </td>
                      </tr>
                      @if (l.etat !== 'ok') {
                        <!-- le contrôle sous la ligne, sur toute la largeur : toujours visible -->
                        <tr class="sous-ligne" [attr.data-etat]="l.etat">
                          <td></td>
                          <td colspan="9" class="controle">
                            @if (l.etat === 'ignoree') { <span class="ignoree">Ignorée : {{ l.motif }}</span> }
                            @else {
                              @for (p of l.problemes; track $index) {
                                <span class="ko">⚠ {{ p.message }}
                                  @if (absente(p) && edition()?.n !== l.n) {
                                    <button type="button" class="ajouter-article" (click)="ouvrirEdition(l)">+ Ajouter au catalogue</button>
                                  }
                                </span>
                              }
                            }
                          </td>
                        </tr>
                      }
                      @if (edition()?.n === l.n) {
                        @if (edition(); as e) {
                          <!-- Ajout de la référence au catalogue Articles, sans quitter l'import (comme le packing list) -->
                          <tr class="ligne-edition">
                            <td></td>
                            <td colspan="9">
                              <div class="edition">
                                <label class="champ-ed">
                                  Référence
                                  <input class="mono" maxlength="50" [ngModel]="e.reference" (ngModelChange)="majEdition({ reference: $event })" (keydown.enter)="enregistrerArticle()" autocomplete="off" />
                                </label>
                                <div class="champ-ed">
                                  Famille
                                  <div class="choix">
                                    <button type="button" [class.actif]="e.famille === 'bobine'" data-famille="bobine" (click)="majEdition({ famille: 'bobine' })">Bobine</button>
                                    <button type="button" [class.actif]="e.famille === 'cosse'" data-famille="cosse" (click)="majEdition({ famille: 'cosse' })">Cosse</button>
                                    <button type="button" [class.actif]="e.famille === 'connecteur'" data-famille="connecteur" (click)="majEdition({ famille: 'connecteur' })">Connecteur</button>
                                  </div>
                                </div>
                                @if (e.famille === 'bobine') {
                                  <div class="champ-ed">
                                    Taille
                                    <div class="choix">
                                      @for (t of tailles; track t.par) {
                                        <button type="button" [class.actif]="e.parPalette === t.par" (click)="majEdition({ parPalette: t.par })">{{ t.libelle }} <small>{{ t.par }}/palette</small></button>
                                      }
                                    </div>
                                  </div>
                                } @else if (e.famille === 'connecteur') {
                                  <label class="champ-ed large">
                                    Famille de connecteur
                                    <input maxlength="50" placeholder="ex. GCOR, NASTRO, COMPOSANT PLASTIQUE" [ngModel]="e.categorie" (ngModelChange)="majEdition({ categorie: $event })" (keydown.enter)="enregistrerArticle()" autocomplete="off" />
                                    <span class="puces">
                                      @for (c of famillesProposees(); track c) {
                                        <button type="button" [class.actif]="e.categorie.trim().toUpperCase() === c" (click)="majEdition({ categorie: c })">{{ c }}</button>
                                      }
                                    </span>
                                  </label>
                                } @else {
                                  <div class="champ-ed">
                                    Type
                                    <div class="choix">
                                      <button type="button" [class.actif]="e.typeCosse === 'plat'" (click)="majEdition({ typeCosse: 'plat' })">Plate</button>
                                      <button type="button" [class.actif]="e.typeCosse === 'axiale'" (click)="majEdition({ typeCosse: 'axiale' })">Axiale</button>
                                    </div>
                                  </div>
                                }
                                <span class="actions-ed">
                                  <button type="button" class="btn btn-secondaire" (click)="edition.set(null)">Annuler</button>
                                  <button type="button" class="btn btn-principal" [disabled]="enregistrementArticle() || e.reference.trim().length < 2 || (e.famille === 'connecteur' && !e.categorie.trim())" (click)="enregistrerArticle()">
                                    {{ enregistrementArticle() ? 'Enregistrement…' : 'Enregistrer' }}
                                  </button>
                                </span>
                                @if (erreurArticle()) { <p class="erreur ed">{{ erreurArticle() }}</p> }
                              </div>
                            </td>
                          </tr>
                        }
                      }
                    } @empty {
                      <tr><td colspan="9" class="vide">Aucune ligne.</td></tr>
                    }
                  </tbody>
                </table>
                @if (filtrees().length > affichees().length) {
                  <p class="plus">{{ affichees().length }} lignes affichées sur {{ nombre(filtrees().length) }} — utilisez la recherche ou corrigez les premières.</p>
                }
              </div>
            } @else if (!lecture()) {
              <div class="attente">
                <b>Choisissez le fichier du magasin à gauche</b>
                <small>Chaque ligne est contrôlée : emplacement, référence (catalogue Articles), lot, nombre, niveau des bobines WIP et date de réception. Rien n'est enregistré avant votre confirmation.</small>
              </div>
            }
          </section>
        </div>

        <footer class="pied">
          @if (confirmation() && categorie(); as c) {
            <span class="resume alerte-txt">
              <b>{{ nombre(resume()?.familles?.[c]?.produits ?? 0) }} produit(s)</b> ({{ libelleCategorie() }}) seront <b>ajoutés</b> au stock, rien n'est retiré.
              @if (stockApp()?.[c]) { Attention : {{ nombre(stockApp()![c]) }} produit(s) de cette catégorie sont déjà en stock (ils seraient comptés deux fois : videz le stock d'abord). }
              Tapez <b>AJOUTER</b> :
            </span>
            <input class="confirm" [(ngModel)]="texteConfirmation" placeholder="AJOUTER" />
            <button type="button" class="btn btn-secondaire" (click)="confirmation.set(false)">Annuler</button>
            <button type="button" class="btn btn-principal" [disabled]="occupe() || texteConfirmation.trim().toUpperCase() !== 'AJOUTER'" (click)="enregistrer()">
              {{ occupe() ? 'Enregistrement…' : 'Ajouter au stock' }}
            </button>
          } @else if (confirmation()) {
            <span class="resume alerte-txt">
              Tout le stock actuel (<b>{{ nombre(stockActuel()) }} produit(s)</b>) sera retiré et remplacé par <b>{{ nombre(resume()?.produits ?? 0) }} produit(s)</b> du fichier.
              Tapez <b>REMPLACER</b> :
            </span>
            <input class="confirm" [(ngModel)]="texteConfirmation" placeholder="REMPLACER" />
            <button type="button" class="btn btn-secondaire" (click)="confirmation.set(false)">Annuler</button>
            <button type="button" class="btn btn-principal" [disabled]="occupe() || texteConfirmation.trim().toUpperCase() !== 'REMPLACER'" (click)="enregistrer()">
              {{ occupe() ? 'Enregistrement…' : 'Remplacer le stock' }}
            </button>
          } @else {
            <span class="resume">
              @if (resume(); as r) {
                @if (categorie(); as c) {
                  @if (importees().includes(c)) { Les {{ libelleCategorie() }} de ce fichier sont déjà ajoutées au stock. Choisissez une autre catégorie. }
                  @else if (aCorrigerDe(c)) { {{ aCorrigerDe(c) }} ligne(s) de {{ libelleCategorie() }} à corriger ou à retirer avant de les ajouter. }
                  @else { Prêt : {{ nombre(r.familles[c].produits) }} produit(s) ({{ libelleCategorie() }}) sur {{ r.familles[c].lignes }} ligne(s). }
                } @else {
                  @if (r.corriger) { {{ r.corriger }} ligne(s) à corriger ou à retirer avant d'importer tout le fichier — ou choisissez une catégorie à gauche. }
                  @else { Prêt : {{ nombre(r.produits) }} produit(s) sur {{ r.ok }} ligne(s). }
                }
              }
            </span>
            <button type="button" class="btn btn-secondaire" (click)="fermer.emit()">Fermer</button>
            @if (categorie()) {
              <button type="button" class="btn btn-principal" [disabled]="!pret() || occupe()" (click)="confirmation.set(true); texteConfirmation = ''">Ajouter les {{ libelleCategorie() }} au stock…</button>
            } @else {
              <button type="button" class="btn btn-principal" [disabled]="!pret() || occupe()" (click)="confirmation.set(true); texteConfirmation = ''">Remplacer tout le stock…</button>
            }
          }
        </footer>
      </div>
    </div>
  `,
  styles: `
    .modale-import { display: flex; flex-direction: column; width: 100%; height: calc(100vh - 32px); max-width: none; padding: 0; overflow: hidden; }
    .entete { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 18px 24px 12px; border-bottom: 1px solid var(--bord); }
    .entete h2 { margin: 0 0 4px; }
    .entete p { margin: 0; font-size: 13px; color: var(--gris); max-width: 1000px; }
    .icone-btn { flex: none; display: grid; place-items: center; width: 38px; height: 38px; padding: 0; background: none; border: 0; border-radius: 10px; cursor: pointer; }
    .icone-btn:hover { background: #eef2f9; }
    .icone-btn svg { width: 22px; fill: var(--nuit); }
    .corps { flex: 1; min-height: 0; display: grid; grid-template-columns: 290px 1fr; }
    .colonne-gauche { display: flex; flex-direction: column; gap: 12px; padding: 16px 18px; overflow-y: auto; background: #f7f8fc; border-right: 1px solid var(--bord); }
    .colonne-droite { display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 16px 20px; }
    .mono { font-family: Consolas, monospace; }
    .depot { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-height: 130px; padding: 16px; font: inherit; text-align: center; color: var(--nuit); background: #fff; border: 2px dashed #b9c2d6; border-radius: 16px; cursor: pointer; }
    .depot svg { width: 40px; fill: #1d6f42; }
    .depot b { font-size: 14.5px; word-break: break-all; }
    .depot small { font-size: 12px; color: var(--gris); }
    .depot:hover { border-color: #1d6f42; background: #eef8f1; }
    .depot.charge { border-style: solid; border-color: #9fd8b6; background: #f1faf4; }
    .familles { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .titre-cat { font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; color: var(--gris); }
    .famille { display: flex; flex-direction: column; align-items: flex-start; padding: 10px 12px; font: inherit; text-align: left; cursor: pointer; background: #fff; border: 1px solid var(--bord); border-left: 4px solid #8a94ad; border-radius: 10px; }
    .famille b { font-size: 20px; color: var(--nuit); }
    .famille span { font-size: 13px; font-weight: 700; color: var(--nuit); }
    .famille small { font-size: 11.5px; color: var(--gris); }
    .famille:hover { background: #f1f4fa; }
    .famille.choisie { background: #eaf1fd; outline: 2px solid var(--nuit); outline-offset: -1px; }
    .famille.tout { border-left-color: var(--nuit); }
    .famille em { margin-top: 3px; font-size: 11.5px; font-style: normal; font-weight: 700; }
    .famille .fait { color: #0f7a43; }
    .famille .deja { color: #a35a00; }
    .famille[data-famille='bobine'] { border-left-color: #164f96; }
    .famille[data-famille='bobine_wip'] { border-left-color: #6a3fb5; }
    .famille[data-famille='cosse'] { border-left-color: #9a5205; }
    .famille[data-famille='carton_cosse'] { border-left-color: #c77d12; }
    .famille[data-famille='connecteur'] { border-left-color: #0f7a6b; }
    .erreur { margin: 0; padding: 10px 14px; color: #b81818; background: #fde8e8; border-radius: 10px; font-size: 13.5px; }
    .compteurs { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
    .compteur.entames b { color: #6941c6; }
    .compteur { padding: 8px 14px; background: #f4f6fb; border-radius: 12px; }
    .compteur b { display: block; font-size: 21px; color: var(--nuit); }
    .compteur small { font-size: 12px; color: var(--gris); }
    .compteur.alerte { background: #fde8e8; }
    .compteur.alerte b { color: #b81818; }
    .outils { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
    .filtres { display: inline-flex; padding: 3px; background: #eef1f6; border-radius: 10px; }
    .filtres button { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 600; color: var(--gris); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .filtres button span { margin-left: 4px; padding: 0 7px; font-size: 11.5px; background: #fff; border-radius: 999px; }
    .filtres button.actif { color: #fff; background: var(--nuit); }
    .filtres button.actif span { color: var(--nuit); }
    .recherche { width: 260px; height: 36px; }
    .table-import { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--bord); border-radius: 12px; }
    .table-import table { width: 100%; min-width: 1140px; table-layout: fixed; font-size: 12.5px; }
    .c-n { width: 48px; } .c-punto { width: 120px; } .c-fam { width: 115px; } .c-lot { width: 22%; }
    .c-qta { width: 190px; } .c-nb { width: 76px; } .c-pc { width: 150px; } .c-date { width: 145px; } .c-act { width: 96px; }
    .table-import td { overflow-wrap: anywhere; }
    .cellule-lot { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
    .cellule-lot .mini { margin-left: 0; }
    .table-import th, .table-import td { padding: 6px 10px; vertical-align: middle; }
    .table-import thead th { position: sticky; top: 0; z-index: 1; background: #f4f6fb; white-space: nowrap; }
    .table-import tr[data-etat='corriger'] td { background: #fff6f6; }
    .table-import tr:has(+ .sous-ligne) td { border-bottom: 0; }
    .table-import tr.sous-ligne td { padding-top: 0; padding-bottom: 9px; }
    .table-import tr.sous-ligne .controle { font-size: 12.5px; }
    .table-import tr[data-etat='ignoree'] td { color: #8a94ad; }
    .table-import .n { color: var(--gris); }
    .table-import input { box-sizing: border-box; width: 100%; height: 30px; min-width: 0; padding: 0 8px; border: 1px solid #e3a3a3; border-radius: 8px; }
    .table-import input.nombre { text-align: right; }
    .qta-std { display: flex; align-items: center; gap: 4px; }
    .qta-std span { color: var(--gris); }
    .table-import select.niveau { width: 100%; height: 30px; border: 1px solid #e3a3a3; border-radius: 8px; }
    .niveau-wip { padding: 2px 9px; font-size: 12px; font-weight: 700; color: #6a3fb5; background: #f1ebfb; border-radius: 999px; white-space: nowrap; }
    .gris { color: var(--gris); }
    .pcs-entame { display: block; font-weight: 700; color: #6941c6; }
    .coche-entame { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--gris); white-space: nowrap; cursor: pointer; }
    .coche-entame.propose { font-weight: 700; color: #6941c6; }
    .controle { white-space: normal; }
    .table-import .ok { margin-right: 6px; color: #0f7a43; font-weight: 800; }
    .controle .ko { display: block; color: #b81818; font-weight: 600; line-height: 1.4; }
    .ajouter-article { display: inline-block; margin-left: 8px; padding: 3px 10px; font: inherit; font-size: 12px; font-weight: 700; color: #fff; background: var(--nuit); border: 0; border-radius: 999px; cursor: pointer; }
    .ajouter-article:hover { background: #1d3a8a; }
    .table-import tr.ligne-edition td { padding: 0 10px 12px; background: #fff6f6; }
    .edition { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 18px; padding: 14px; background: #fff; border: 1px solid #f0c4c4; border-radius: 12px; box-shadow: 0 6px 16px -10px rgba(10, 20, 60, 0.35); }
    .champ-ed { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 700; color: var(--gris); }
    .champ-ed input { width: 260px; height: 34px; border-color: var(--bord) !important; }
    .choix { display: inline-flex; padding: 3px; background: #eef1f6; border-radius: 10px; }
    .choix button { padding: 6px 12px; font: inherit; font-size: 13px; font-weight: 700; color: var(--gris); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .choix button small { font-weight: 600; opacity: .75; }
    .choix button.actif { color: #fff; background: var(--nuit); }
    .actions-ed { display: flex; gap: 8px; margin-left: auto; }
    .erreur.ed { flex-basis: 100%; }
    .controle .ignoree { font-size: 12px; }
    .mini { margin-left: 4px; padding: 3px 9px; font: inherit; font-size: 12px; font-weight: 700; color: var(--nuit); background: #eef1f6; border: 0; border-radius: 999px; cursor: pointer; }
    .mini.rouge { color: #b81818; background: #fde8e8; }
    .type { padding: 2px 9px; font-size: 12px; font-weight: 700; border-radius: 999px; white-space: nowrap; }
    .type[data-famille='bobine'] { color: #164f96; background: #e8f1fc; }
    .type[data-famille='bobine_wip'] { color: #6a3fb5; background: #f1ebfb; }
    .type[data-famille='cosse'] { color: #9a5205; background: #fff2e0; }
    .type[data-famille='carton_cosse'] { color: #8a5a00; background: #fff6d8; }
    .type[data-famille='connecteur'] { color: #0f6b5e; background: #e2f5f1; }
    .champ-ed.large input { width: 300px; }
    .puces { display: flex; flex-wrap: wrap; gap: 5px; max-width: 520px; }
    .puces button { padding: 3px 9px; font: inherit; font-size: 11.5px; font-weight: 700; color: var(--nuit); background: #eef1f6; border: 0; border-radius: 999px; cursor: pointer; }
    .puces button.actif { color: #fff; background: var(--nuit); }
    .droite { text-align: right; }
    .vide, .plus { padding: 16px; text-align: center; color: var(--gris); }
    .attente { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 30px; text-align: center; color: var(--gris); border: 2px dashed #dfe3ec; border-radius: 16px; }
    .attente b { font-size: 16px; color: var(--nuit); }
    .pied { display: flex; align-items: center; gap: 10px; padding: 12px 24px; border-top: 1px solid var(--bord); background: #fff; }
    .pied .resume { flex: 1; font-size: 13.5px; color: var(--gris); }
    .pied .alerte-txt { color: #7a1f1f; }
    .confirm { width: 150px; height: 38px; font-weight: 700; text-transform: uppercase; }
  `,
})
export class ImportStock {
  private http = inject(HttpClient);
  private articles = inject(ArticleService);
  readonly stockActuel = input(0); // nombre de produits en stock aujourd'hui
  readonly fermer = output<void>();
  readonly termine = output<string>();
  readonly nombre = formatNombre;
  readonly libelles = LIBELLES;
  readonly familles: Famille[] = ['bobine', 'bobine_wip', 'cosse', 'carton_cosse', 'connecteur'];
  readonly filtres = [
    { valeur: 'corriger' as const, libelle: 'À corriger' },
    { valeur: 'ok' as const, libelle: 'Prêtes' },
    { valeur: 'ignoree' as const, libelle: 'Ignorées' },
    { valeur: 'tout' as const, libelle: 'Toutes' },
    { valeur: 'entame' as const, libelle: 'Entamés' },
  ];

  readonly lecture = signal(false);
  readonly occupe = signal(false);
  readonly nomFichier = signal('');
  readonly feuille = signal('');
  readonly erreur = signal('');
  readonly lignes = signal<LigneImport[]>([]);
  readonly resume = signal<Resume | null>(null);
  readonly filtre = signal<Filtre>('corriger');
  readonly recherche = signal('');
  readonly confirmation = signal(false);
  readonly categorie = signal<Famille | null>(null); // null : tout le fichier (remplace tout le stock)
  readonly importees = signal<Famille[]>([]);        // catégories déjà ajoutées depuis ce fichier
  readonly stockApp = signal<Record<Famille | 'total', number> | null>(null);
  readonly ajoute = output<string>();                // une catégorie ajoutée : la page Stock se recharge
  texteConfirmation = '';

  // Prêt à enregistrer : aucune ligne à corriger (dans la catégorie choisie) et au moins une ligne prête
  readonly pret = computed(() => {
    const r = this.resume();
    const c = this.categorie();
    if (!r) return false;
    if (!c) return !r.corriger && r.ok > 0;
    return !this.aCorrigerDe(c) && r.familles[c].lignes > 0 && !this.importees().includes(c);
  });
  readonly libelleCategorie = computed(() => (this.categorie() ? LIBELLES[this.categorie()!].toLowerCase() : ''));

  readonly filtrees = computed(() => {
    const f = this.filtre();
    const q = this.recherche().trim().toUpperCase();
    const c = this.categorie();
    return this.lignes().filter((l) => this.dansFiltre(l, f) && (!c || l.famille === c)
      && (!q || [l.reference, l.punto, l.numero ?? '', l.lot, l.id].some((v) => v.toUpperCase().includes(q))));
  });
  readonly affichees = computed(() => this.filtrees().slice(0, MAX_AFFICHEES));

  compte(f: Filtre): number {
    const c = this.categorie();
    return this.lignes().filter((l) => this.dansFiltre(l, f) && (!c || l.famille === c)).length;
  }

  // « Entamés » : les connecteurs qui auront un nouveau ticket (pour les vérifier d'un coup d'œil)
  private dansFiltre(l: LigneImport, f: Filtre): boolean {
    return f === 'tout' || (f === 'entame' ? l.entame && l.etat !== 'ignoree' : l.etat === f);
  }

  // « 6 × 500 pcs + 1 entamé · 450 pcs » ; « 1 entamé · 2 425 pcs »
  texteEntame(l: LigneImport): string {
    const pleins = (l.nombre ?? 0) - l.entames;
    return `${pleins > 0 ? `${pleins} × ${this.nombre(l.pieces ?? 0)} pcs + ` : ''}${l.entames} entamé${l.entames > 1 ? 's' : ''} · ${this.nombre(l.pieces_entame ?? 0)} pcs`;
  }

  aCorrigerDe(f: Famille): number {
    return this.lignes().filter((l) => l.etat === 'corriger' && l.famille === f).length;
  }

  choisirCategorie(f: Famille | null): void {
    this.categorie.set(f);
    this.confirmation.set(false);
    this.filtre.set(this.compte('corriger') ? 'corriger' : 'ok');
  }

  // Produits déjà en stock dans l'application, par catégorie (prévenir d'un double ajout)
  private chargerStockApp(): void {
    this.http.get<Record<Famille | 'total', number>>('/api/admin/import-stock/stock-par-famille').subscribe({ next: (s) => this.stockApp.set(s) });
  }

  aSorte(l: LigneImport, sorte: string): boolean {
    return l.problemes.some((p) => p.sorte === sorte);
  }

  aProbleme(l: LigneImport, champ: Probleme['champ']): boolean {
    return l.problemes.some((p) => p.champ === champ);
  }

  // « 05/12/2026 » → « 2026-12-05 » pour le champ date (vide si illisible)
  dateIso(t: string): string {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
    return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
  }

  private message(err: HttpErrorResponse, defaut: string): string {
    return err.error?.message ?? defaut;
  }

  choisir(champ: HTMLInputElement): void {
    const f = champ.files?.[0];
    champ.value = '';
    if (f) this.lire(f);
  }

  deposer(e: DragEvent): void {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) this.lire(f);
  }

  private lire(f: File): void {
    this.lecture.set(true);
    this.erreur.set('');
    this.confirmation.set(false);
    this.http.post<Analyse>('/api/admin/import-stock/fichier', f, { params: { nom: f.name }, headers: { 'Content-Type': 'application/octet-stream' } }).subscribe({
      next: (a) => {
        this.nomFichier.set(f.name);
        this.feuille.set(a.feuille ?? '');
        this.appliquer(a);
        this.importees.set([]);
        this.categorie.set(null);
        this.filtre.set(a.resume.corriger ? 'corriger' : 'ok');
        this.chargerStockApp();
        this.lecture.set(false);
      },
      error: (err: HttpErrorResponse) => {
        this.erreur.set(this.message(err, 'Fichier illisible'));
        this.lecture.set(false);
      },
    });
  }

  private appliquer(a: Analyse): void {
    this.lignes.set(a.lignes);
    this.resume.set(a.resume);
  }

  // Le serveur refait l'analyse de toutes les lignes après chaque correction
  private reanalyser(lignes: LigneImport[]): void {
    this.occupe.set(true);
    this.http.post<Analyse>('/api/admin/import-stock/apercu', { lignes }).subscribe({
      next: (a) => {
        this.appliquer(a);
        this.occupe.set(false);
      },
      error: (err: HttpErrorResponse) => {
        this.erreur.set(this.message(err, 'Analyse impossible'));
        this.occupe.set(false);
      },
    });
  }

  modifier(l: LigneImport, champ: 'reference' | 'punto' | 'lot' | 'data' | 'nombre_saisi' | 'niveau_saisi' | 'lot_accepte' | 'nombre_verifie' | 'qta' | 'stdpack' | 'retiree' | 'entame_saisi', valeur: string | number | boolean): void {
    let v: unknown = valeur;
    if (champ === 'data' && typeof valeur === 'string') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valeur);
      v = m ? `${m[3]}/${m[2]}/${m[1]}` : valeur;
    }
    if (champ === 'niveau_saisi') v = Number(valeur) || null;
    if (champ === 'nombre_saisi') v = String(valeur).trim() === '' ? null : Number(valeur);
    // qta ou stdpack changé : le nombre se recalcule (et un « 1 » gardé se revérifie)
    if (champ === 'qta' || champ === 'stdpack') {
      this.reanalyser(this.lignes().map((x) => (x === l ? { ...x, [champ]: String(v).trim(), nombre_saisi: null, nombre_verifie: false } : x)));
      return;
    }
    if (champ === 'lot') this.reanalyser(this.lignes().map((x) => (x === l ? { ...x, lot: String(v), lot_accepte: false } : x)));
    else this.reanalyser(this.lignes().map((x) => (x === l ? { ...x, [champ]: v } : x)));
  }

  // ---------- Ajouter au catalogue une référence absente, sans quitter l'import (comme le packing list) ----------
  readonly tailles = TAILLES_PALETTE;
  readonly edition = signal<EditionArticle | null>(null);
  readonly enregistrementArticle = signal(false);
  readonly erreurArticle = signal('');
  // dernier choix gardé : la ligne suivante s'ouvre avec la même taille / le même type
  private dernierChoix = { parPalette: 6, typeCosse: 'plat' as TypeCosse, categorie: '' };
  // familles de connecteurs du catalogue (les plus nombreuses d'abord), proposées pendant la saisie
  private readonly famillesConnecteur = signal<string[]>([]);
  readonly famillesProposees = computed(() => {
    const q = (this.edition()?.categorie ?? '').trim().toUpperCase();
    const liste = this.famillesConnecteur();
    return (q ? liste.filter((c) => c.includes(q)) : liste).slice(0, 10);
  });

  absente(p: Probleme): boolean {
    return p.champ === 'reference' && /pas dans le catalogue/.test(p.message);
  }

  ouvrirEdition(l: LigneImport): void {
    this.erreurArticle.set('');
    // la famille vient de l'emplacement du fichier : bobine (bobines, WIP), cosse (cosses, cartons) ou connecteur
    const famille: EditionArticle['famille'] = l.famille === 'bobine' || l.famille === 'bobine_wip' ? 'bobine' : l.famille === 'connecteur' ? 'connecteur' : 'cosse';
    if (famille === 'connecteur' && !this.famillesConnecteur().length) {
      this.articles.getResume().subscribe({
        next: (r) => this.famillesConnecteur.set(r.filter((x) => x.famille === 'connecteur').map((x) => x.categorie)),
        error: () => {},
      });
    }
    this.edition.set({ n: l.n, reference: l.reference, famille, ...this.dernierChoix });
  }

  majEdition(champs: Partial<EditionArticle>): void {
    const e = this.edition();
    if (e) this.edition.set({ ...e, ...champs });
    this.erreurArticle.set('');
  }

  // Enregistre l'article au catalogue, puis refait l'analyse : toutes les lignes de cette référence passent « prêtes »
  enregistrerArticle(): void {
    const e = this.edition();
    if (!e || e.reference.trim().length < 2 || this.enregistrementArticle()) return;
    this.enregistrementArticle.set(true);
    this.articles.ajouter({
      reference: e.reference.trim(),
      famille: e.famille,
      categorie: e.famille === 'connecteur' ? e.categorie.trim().toUpperCase() : e.famille.toUpperCase(),
      bobines_par_palette: e.famille === 'bobine' ? e.parPalette : null,
      type_cosse: e.famille === 'cosse' ? e.typeCosse : null,
    }).subscribe({
      next: () => {
        this.enregistrementArticle.set(false);
        this.dernierChoix = { parPalette: e.parPalette, typeCosse: e.typeCosse, categorie: e.categorie };
        const cat = e.categorie.trim().toUpperCase();
        if (e.famille === 'connecteur' && cat && !this.famillesConnecteur().includes(cat)) this.famillesConnecteur.update((l) => [cat, ...l]);
        this.edition.set(null);
        // la référence tapée remplace celle de la ligne si elle a été corrigée
        this.reanalyser(this.lignes().map((x) => (x.n === e.n ? { ...x, reference: e.reference.trim() } : x)));
      },
      error: (err: HttpErrorResponse) => {
        this.enregistrementArticle.set(false);
        this.erreurArticle.set(err.status === 0 ? 'Serveur injoignable' : (err.error?.message ?? 'Enregistrement impossible'));
      },
    });
  }

  enregistrer(): void {
    this.occupe.set(true);
    this.erreur.set('');
    const famille = this.categorie();
    this.http.post<{ message: string }>('/api/admin/import-stock', { lignes: this.lignes(), confirmation: this.texteConfirmation, famille }).subscribe({
      next: (r) => {
        this.occupe.set(false);
        if (!famille) {
          this.termine.emit(r.message);
          return;
        }
        // une catégorie ajoutée : on reste dans l'écran pour corriger et ajouter la suivante
        this.importees.update((l) => [...l, famille]);
        this.confirmation.set(false);
        this.chargerStockApp();
        this.ajoute.emit(r.message);
      },
      error: (err: HttpErrorResponse) => {
        this.erreur.set(this.message(err, 'Enregistrement impossible'));
        this.occupe.set(false);
        this.confirmation.set(false);
      },
    });
  }
}

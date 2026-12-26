import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ToastService } from '../../services/toast';

type Operation = 'import' | 'export' | 'wip';
type Famille = 'bobine' | 'cosse' | 'carton_cosse' | 'connecteur';

interface ReglesApp {
  etiquette_libre: Record<Operation, Famille[]>;
  rangement_libre: Famille[];
  wip_reference_seule: boolean;
  familles_par_operation: Record<Operation, Famille[]>;
}

const OPERATIONS: { cle: Operation; nom: string; detail: string }[] = [
  { cle: 'import', nom: 'Import', detail: 'Réception : chaque scan = un colis reçu' },
  { cle: 'export', nom: 'Export', detail: 'Sortie et demandes de la production : chaque scan = un colis pris' },
  { cle: 'wip', nom: 'Retour WIP P1', detail: 'La même étiquette peut revenir sur plusieurs bobines' },
];
const FAMILLES: { cle: Famille; nom: string; note: string }[] = [
  { cle: 'bobine', nom: 'Bobines', note: 'Zone standard gardée : niveau 0 (A à D), retours WIP en E, F, G' },
  { cle: 'cosse', nom: 'Cosses', note: 'Cosses séparées : toute place acceptée' },
  { cle: 'carton_cosse', nom: 'Cartons de cosses', note: 'Palette de cartons : un emplacement vide au choix' },
  { cle: 'connecteur', nom: 'Connecteurs', note: 'Toute place acceptée' },
];

// Règles de l'application (administrateur, décision du 2026-12-11). Première règle : « étiquette non unique »,
// par opération et par famille, pour travailler en parallèle avec l'application du magasin (étiquettes manuelles,
// étiquettes en double) : l'application lit alors seulement la référence, la quantité et le lot du QR.
// Deuxième règle : « rangement libre », par famille, tant que les emplacements de chaque produit ne sont pas fixés.
// Troisième règle (2026-12-15) : « Bobines WIP : référence seulement », active par défaut.
// Une seule barre d'enregistrement pour toutes les règles (design revu le 2026-12-13).
@Component({
  selector: 'app-regles',
  standalone: true,
  template: `
    <div class="page-entete">
      <div>
        <h1>Règles</h1>
        <p>Réglages de fonctionnement de l'application, pour l'administrateur. Ils s'appliquent tout de suite aux téléphones.</p>
      </div>
    </div>

    <!-- Barre d'enregistrement : une seule pour toute la page, toujours visible -->
    <div class="barre" [class.modifiee]="modifie()">
      <span class="etat">
        <i></i>
        {{ !regles() ? 'Chargement…' : modifie() ? 'Modifications pas encore enregistrées' : 'Tout est enregistré' }}
      </span>
      <div class="actions">
        @if (modifie()) {
          <button type="button" class="btn btn-secondaire" [disabled]="occupe()" (click)="annuler()">Annuler</button>
        }
        <button type="button" class="btn btn-principal" [disabled]="!modifie() || occupe()" (click)="enregistrer()">
          {{ occupe() ? 'Enregistrement…' : 'Enregistrer' }}
        </button>
      </div>
    </div>

    @if (regles(); as r) {
      <!-- Règle 1 : étiquette non unique -->
      <section class="carte regle">
        <header>
          <span class="icone etiquette" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M21.41 11.58 12.41 2.58A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58s1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41s-.23-1.06-.59-1.42zM5.5 7A1.5 1.5 0 1 1 7 5.5 1.5 1.5 0 0 1 5.5 7z" /></svg>
          </span>
          <div class="titre">
            <h2>Étiquette non unique</h2>
            <p>Accepter les étiquettes en double et les étiquettes manuelles : seuls la référence, la quantité et le lot sont lus.</p>
          </div>
          <span class="pastille" [class.active]="nbActives()">
            {{ nbActives() ? 'Active · ' + nbActives() + ' case' + (nbActives() > 1 ? 's' : '') : 'Désactivée' }}
          </span>
        </header>

        <details>
          <summary>Comment ça marche ?</summary>
          <ul>
            <li><b>Désactivée</b> (normal) : chaque étiquette est unique (n° de colis et suffixe du lot) ; une étiquette déjà scannée est refusée.</li>
            <li><b>Activée</b> pour une opération et une famille : le n° de colis et le suffixe du lot sont ignorés, une étiquette en double compte pour un colis de plus.</li>
            <li>À l'export, la référence, le lot (FIFO) et l'emplacement restent contrôlés.</li>
          </ul>
        </details>

        <div class="matrice" role="table" aria-label="Étiquette non unique par opération et par famille">
          <div class="ligne entete" role="row">
            <span role="columnheader">Opération</span>
            @for (f of familles; track f.cle) { <span role="columnheader" class="centre">{{ f.nom }}</span> }
          </div>
          @for (o of operations; track o.cle) {
            <div class="ligne" role="row">
              <span class="operation" role="rowheader">
                <b>{{ o.nom }}</b>
                <small>{{ o.detail }}</small>
              </span>
              @for (f of familles; track f.cle) {
                <span class="cellule" role="cell" [attr.data-famille]="f.nom">
                  @if (possible(o.cle, f.cle)) {
                    <label class="interrupteur" [class.actif]="coche(o.cle, f.cle)" [title]="o.nom + ' · ' + f.nom">
                      <input type="checkbox" [checked]="coche(o.cle, f.cle)" (change)="basculer(o.cle, f.cle)" />
                      <span class="piste"><span class="bouton"></span></span>
                      <span class="libelle">{{ coche(o.cle, f.cle) ? 'Non unique' : 'Unique' }}</span>
                    </label>
                  } @else {
                    <span class="sans" title="Pas concerné">—</span>
                  }
                </span>
              }
            </div>
          }
        </div>
        @if (nbActives()) {
          <div class="pied">
            <button type="button" class="lien" (click)="toutDecocher()">Tout remettre en étiquette unique</button>
          </div>
        }
      </section>

      <!-- Règle 2 : rangement libre -->
      <section class="carte regle">
        <header>
          <span class="icone place" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 14.5 9 2.5 2.5 0 0 1 12 11.5z" /></svg>
          </span>
          <div class="titre">
            <h2>Rangement libre</h2>
            <p>L'application ne propose plus d'emplacement : le magasinier pose le produit où il veut et scanne l'étiquette de la place.</p>
          </div>
          <span class="pastille" [class.active]="r.rangement_libre.length">
            {{ r.rangement_libre.length ? 'Active · ' + r.rangement_libre.length + ' famille' + (r.rangement_libre.length > 1 ? 's' : '') : 'Désactivée' }}
          </span>
        </header>

        <details>
          <summary>Comment ça marche ?</summary>
          <ul>
            <li>À utiliser tant que l'emplacement de chaque produit n'est pas fixé dans le magasin.</li>
            <li>Places bloquées et niveaux d'une autre famille acceptés. <b>Bobines</b> : la zone standard reste (niveau 0 des blocs A à D ; retours WIP P1 au niveau 0 des blocs E, F, G).</li>
            <li>La <b>capacité reste contrôlée</b> : 6 petites, 2 moyennes ou 1 grande bobine par palette, 10 cosses plates, 12 axiales seules (6 avec 1 à 5 plates, 3 avec 6 à 10 plates), une palette seule sur un emplacement vide.</li>
            <li>Concerne le rangement après réception, le retour WIP P1, « Ranger le magasin » et l'inventaire. La sortie ne change pas.</li>
            <li>Une fois décochée, les produits hors de leur zone apparaissent en rouge « à déplacer » sur le plan 2D et la vue 3D.</li>
          </ul>
        </details>

        <div class="tuiles">
          @for (f of familles; track f.cle) {
            <label class="tuile" [class.actif]="libre(f.cle)">
              <span class="haut">
                <b>{{ f.nom }}</b>
                <span class="interrupteur" [class.actif]="libre(f.cle)">
                  <input type="checkbox" [checked]="libre(f.cle)" (change)="basculerLibre(f.cle)" />
                  <span class="piste"><span class="bouton"></span></span>
                </span>
              </span>
              <span class="mode">{{ libre(f.cle) ? 'Libre : au choix du magasinier' : "Imposé par l'application" }}</span>
              <small>{{ f.note }}</small>
            </label>
          }
        </div>
      </section>

      <!-- Règle 3 : bobines WIP, la référence seulement -->
      <section class="carte regle">
        <header>
          <span class="icone wip" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" /></svg>
          </span>
          <div class="titre">
            <h2>Bobines WIP : référence seulement</h2>
            <p>À la sortie vers la production, une bobine prise sur une place WIP P1 est contrôlée par sa référence seulement : le lot n'est pas vérifié.</p>
          </div>
          <label class="interrupteur" [class.actif]="r.wip_reference_seule">
            <input type="checkbox" [checked]="r.wip_reference_seule" (change)="basculerWip()" />
            <span class="piste"><span class="bouton"></span></span>
            <span class="libelle">{{ r.wip_reference_seule ? 'Active' : 'Désactivée' }}</span>
          </label>
        </header>

        <details>
          <summary>Comment ça marche ?</summary>
          <ul>
            <li>Pour le démarrage : les bobines WIP du stock de départ n'ont ni lot ni date fiables (fichier Excel du magasin).</li>
            <li>Les bobines WIP sortent <b>toujours en premier</b> (sorties et demandes de la production). Entre plusieurs places WIP de la même référence, l'application impose <b>la plus proche de la porte</b> (le lot et la date ne comptent pas).</li>
            <li>Le magasinier scanne la place, puis le ticket vert de la bobine <b>ou</b> le QR qui ne porte que la référence : la référence doit être la bonne, le lot n'est pas comparé.</li>
            <li>Décochée : le lot de la bobine WIP est contrôlé comme pour les autres produits.</li>
          </ul>
        </details>
      </section>
    } @else {
      <section class="carte"><p class="vide">Chargement des règles…</p></section>
    }
  `,
  styles: `
    :host { display: block; max-width: 1180px; }

    .barre {
      position: sticky; top: 0; z-index: 5;
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      margin-bottom: 16px; padding: 10px 14px 10px 18px;
      background: #fff; border: 1px solid var(--bord); border-radius: 14px;
      box-shadow: 0 6px 18px -14px rgba(6, 22, 58, 0.5);
    }
    .barre.modifiee { border-color: #f0c27a; background: #fffaf2; }
    .etat { display: inline-flex; align-items: center; gap: 9px; font-size: 14px; font-weight: 700; color: var(--vert); }
    .etat i { width: 9px; height: 9px; border-radius: 50%; background: currentColor; }
    .barre.modifiee .etat { color: var(--orange); }
    .actions { display: flex; gap: 8px; }
    .actions .btn { padding-block: 9px; }

    .regle { padding: 0; overflow: hidden; }
    .regle + .regle { margin-top: 18px; }
    .regle header { display: flex; align-items: flex-start; gap: 14px; padding: 18px 20px 12px; }
    .icone { display: grid; place-items: center; flex: none; width: 42px; height: 42px; border-radius: 12px; }
    .icone svg { width: 22px; fill: currentColor; }
    .icone.etiquette { color: var(--bleu); background: #e6f1fb; }
    .icone.place { color: var(--rouge); background: #fdecec; }
    .icone.wip { color: #6a3fb5; background: #f1ebfb; }
    .regle header > .interrupteur { flex: none; align-self: center; }
    .titre { flex: 1; min-width: 0; }
    .titre h2 { margin: 0; font-size: 18px; color: var(--nuit); }
    .titre p { margin: 3px 0 0; font-size: 14px; line-height: 1.45; color: var(--gris); }
    .pastille { flex: none; padding: 5px 12px; font-size: 12.5px; font-weight: 800; color: var(--gris); background: #eef1f7; border-radius: 999px; white-space: nowrap; }
    .pastille.active { color: #7a4100; background: #ffe2b8; }

    details { margin: 0 20px 14px 76px; font-size: 13.5px; color: var(--gris); }
    summary { width: fit-content; font-weight: 700; color: var(--bleu); cursor: pointer; }
    details ul { margin: 8px 0 0; padding-left: 18px; line-height: 1.55; }
    details li + li { margin-top: 3px; }

    /* Étiquette non unique : opérations × familles */
    .matrice { border-top: 1px solid var(--bord); overflow-x: auto; }
    .ligne { display: grid; grid-template-columns: minmax(230px, 1.6fr) repeat(4, minmax(120px, 1fr)); align-items: center; min-width: 760px; }
    .ligne + .ligne { border-top: 1px solid var(--bord); }
    .ligne.entete { background: #f6f8fc; }
    .ligne.entete span { padding: 10px 20px; font-size: 11.5px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--gris); }
    .operation { display: flex; flex-direction: column; gap: 2px; padding: 14px 20px; }
    .operation b { font-size: 15px; color: var(--nuit); }
    .operation small { font-size: 12.5px; line-height: 1.35; color: var(--gris); }
    .cellule { display: flex; justify-content: center; padding: 10px; }
    .centre { text-align: center; }
    .sans { color: #b8bfd2; font-weight: 700; }

    /* Interrupteur */
    .interrupteur { position: relative; display: inline-flex; align-items: center; gap: 9px; cursor: pointer; user-select: none; }
    .interrupteur input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .piste { position: relative; flex: none; width: 40px; height: 22px; background: #cfd5e3; border-radius: 999px; transition: background 0.15s; }
    .bouton { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; background: #fff; border-radius: 50%; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25); transition: transform 0.15s; }
    .interrupteur.actif .piste { background: #e08a1e; }
    .interrupteur.actif .bouton { transform: translateX(18px); }
    .interrupteur input:focus-visible + .piste { outline: 3px solid rgba(12, 113, 195, 0.35); outline-offset: 2px; }
    .libelle { min-width: 74px; font-size: 13px; font-weight: 700; color: var(--gris); }
    .interrupteur.actif .libelle { color: #9a5200; }

    .pied { display: flex; justify-content: flex-end; padding: 10px 20px 14px; border-top: 1px solid var(--bord); }
    .lien { padding: 0; font: inherit; font-size: 13.5px; font-weight: 700; color: var(--rouge); background: none; border: 0; cursor: pointer; }
    .lien:hover { text-decoration: underline; }

    /* Rangement libre : une tuile par famille */
    .tuiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; padding: 4px 20px 20px; }
    .tuile { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; background: #f8f9fc; border: 1.5px solid var(--bord); border-radius: 12px; cursor: pointer; transition: border-color 0.15s, background 0.15s; }
    .tuile:hover { border-color: #c9d1e3; }
    .tuile.actif { background: #fff6e8; border-color: #f0b25c; }
    .haut { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .haut b { font-size: 15px; color: var(--nuit); }
    .mode { font-size: 13px; font-weight: 700; color: var(--gris); }
    .tuile.actif .mode { color: #9a5200; }
    .tuile small { font-size: 12.5px; line-height: 1.4; color: var(--gris); }

    .vide { margin: 0; color: var(--gris); }

    @media (max-width: 700px) {
      details { margin-left: 20px; }
      .regle header { flex-wrap: wrap; }
    }
  `,
})
export class Regles {
  private http = inject(HttpClient);
  private toast = inject(ToastService);

  readonly operations = OPERATIONS;
  readonly familles = FAMILLES;
  readonly regles = signal<ReglesApp | null>(null);
  private enregistre = '';
  private dernieres: ReglesApp | null = null; // dernières règles enregistrées (« Annuler »)
  readonly occupe = signal(false);

  readonly nbActives = computed(() => {
    const r = this.regles();
    return r ? Object.values(r.etiquette_libre).reduce((n, l) => n + l.length, 0) : 0;
  });
  readonly modifie = computed(() => {
    const r = this.regles();
    return !!r && this.texte(r) !== this.enregistre;
  });

  constructor() {
    this.http.get<ReglesApp>('/api/regles').subscribe({
      next: (r) => this.charge(r),
      error: (e: HttpErrorResponse) => this.toast.afficher(e.error?.message ?? 'Chargement impossible', true),
    });
  }

  private texte(r: ReglesApp): string {
    return JSON.stringify([r.etiquette_libre, r.rangement_libre, r.wip_reference_seule]);
  }

  private charge(r: ReglesApp): void {
    this.enregistre = this.texte(r);
    this.dernieres = r;
    this.regles.set(r);
  }

  possible(o: Operation, f: Famille): boolean {
    return this.regles()?.familles_par_operation[o]?.includes(f) ?? false;
  }

  coche(o: Operation, f: Famille): boolean {
    return this.regles()?.etiquette_libre[o]?.includes(f) ?? false;
  }

  basculer(o: Operation, f: Famille): void {
    this.regles.update((r) => {
      if (!r) return r;
      const liste = r.etiquette_libre[o];
      const nouvelle = liste.includes(f) ? liste.filter((x) => x !== f) : FAMILLES.map((x) => x.cle).filter((x) => x === f || liste.includes(x));
      return { ...r, etiquette_libre: { ...r.etiquette_libre, [o]: nouvelle } };
    });
  }

  libre(f: Famille): boolean {
    return this.regles()?.rangement_libre?.includes(f) ?? false;
  }

  basculerLibre(f: Famille): void {
    this.regles.update((r) => {
      if (!r) return r;
      const liste = r.rangement_libre;
      const nouvelle = liste.includes(f) ? liste.filter((x) => x !== f) : FAMILLES.map((x) => x.cle).filter((x) => x === f || liste.includes(x));
      return { ...r, rangement_libre: nouvelle };
    });
  }

  basculerWip(): void {
    this.regles.update((r) => (r ? { ...r, wip_reference_seule: !r.wip_reference_seule } : r));
  }

  toutDecocher(): void {
    this.regles.update((r) => (r ? { ...r, etiquette_libre: { import: [], export: [], wip: [] } } : r));
  }

  annuler(): void {
    if (this.dernieres) this.regles.set(this.dernieres);
  }

  enregistrer(): void {
    const r = this.regles();
    if (!r) return;
    this.occupe.set(true);
    this.http.put<ReglesApp & { message: string }>('/api/regles', { etiquette_libre: r.etiquette_libre, rangement_libre: r.rangement_libre, wip_reference_seule: r.wip_reference_seule }).subscribe({
      next: (res) => {
        this.occupe.set(false);
        this.charge(res);
        this.toast.afficher(res.message);
      },
      error: (e: HttpErrorResponse) => {
        this.occupe.set(false);
        this.toast.afficher(e.error?.message ?? 'Enregistrement impossible', true);
      },
    });
  }
}

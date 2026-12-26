import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { DemandesProduction } from './demandes-production';
import { FichierBobines } from './fichier-bobines';
import { SituationReference } from './situation-reference';
import { Pagination } from '../pagination/pagination';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../services/auth';
import { ToastService } from '../../services/toast';
import {
  ExportProduction,
  FiltresSorties,
  ReceptionService,
  TYPES_PRODUIT,
  TypeProduit,
  formatNombre,
  libelleProduit,
} from '../../services/reception';

// Historique des sorties vers la production. Une sortie se fait depuis Gestion de stock
// (bouton « Exporter ») : les lots et les emplacements sont imposés par le FIFO.
@Component({
  selector: 'app-export',
  imports: [FormsModule, DatePipe, DemandesProduction, FichierBobines, SituationReference, Pagination],
  templateUrl: './export.html',
  styleUrl: './export.css',
})
export class Export implements OnInit {
  private service = inject(ReceptionService);
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  readonly estAdministrateur = computed(() => this.auth.utilisateur()?.role === 'admin');
  readonly suppression = signal<number | null>(null);
  // Deux vues : les demandes de la production (par défaut) et le détail des sorties
  readonly vue = signal<'demandes' | 'sorties' | 'fichier' | 'situation'>('demandes');
  readonly nbDemandes = signal(0); // demandes à servir (badge du bouton)

  readonly types = TYPES_PRODUIT;
  readonly libelle = libelleProduit;
  readonly nombre = formatNombre;

  // Détail des sorties : une page de 100 sorties, filtrée par le serveur (tout l'historique reste consultable)
  exports = signal<ExportProduction[]>([]);
  chargement = signal(true);
  erreur = signal('');
  readonly taille = 100;
  readonly page = signal(1);
  readonly total = signal(0); // sorties qui correspondent aux filtres
  private attenteFiltres: ReturnType<typeof setTimeout> | undefined;
  private derniereRequete = 0; // une réponse plus ancienne que la dernière demande est ignorée

  // Filtres combinables
  filtreReference = signal('');
  filtreLot = signal('');
  filtreType = signal<TypeProduit | ''>('');
  dateDu = signal(''); // AAAA-MM-JJ, date de la sortie
  dateAu = signal('');

  readonly nbFiltresActifs = computed(
    () =>
      [this.filtreReference().trim(), this.filtreLot().trim(), this.filtreType(), this.dateDu(), this.dateAu()].filter(
        Boolean
      ).length
  );

  // Filtres appliqués par le serveur (mêmes règles qu'avant : référence et lot = partie du texte, type, période)
  private filtres(): FiltresSorties {
    return { reference: this.filtreReference().trim(), lot: this.filtreLot().trim(), type: this.filtreType(), du: this.dateDu(), au: this.dateAu() };
  }

  // produits (colis) sortis ; les sorties par sachet sont comptées à part (toutes les sorties filtrées)
  readonly totalSorti = signal(0);
  readonly totalSachets = signal(0);

  ngOnInit(): void {
    this.charger(1);
  }

  // Charge une page du détail des sorties (filtres du moment)
  charger(page: number): void {
    const requete = ++this.derniereRequete;
    this.chargement.set(true);
    this.service.getExportsPage(this.filtres(), page, this.taille).subscribe({
      next: (r) => {
        if (requete !== this.derniereRequete) return;
        // la dernière page s'est vidée (sortie supprimée) : la page d'avant
        if (!r.lignes.length && r.page > 1 && r.total > 0) return this.charger(Math.ceil(r.total / r.taille));
        this.exports.set(r.lignes);
        this.page.set(r.page);
        this.total.set(r.total);
        this.totalSorti.set(r.total_produits);
        this.totalSachets.set(r.total_sachets);
        this.chargement.set(false);
        this.erreur.set('');
      },
      error: () => {
        if (requete !== this.derniereRequete) return;
        this.chargement.set(false);
        this.erreur.set('Impossible de charger les exports (API lancée ?)');
      },
    });
  }

  // Un filtre change : la 1re page est rechargée (après une courte pause pendant la saisie)
  filtrer(): void {
    clearTimeout(this.attenteFiltres);
    this.attenteFiltres = setTimeout(() => this.charger(1), 300);
  }

  // Administrateur : la sortie est effacée tout de suite ; les produits ne reviennent pas au stock
  supprimer(e: ExportProduction): void {
    this.suppression.set(e.id);
    this.http.delete<{ message: string }>(`/api/admin/exports/${e.id}`).subscribe({
      next: () => {
        this.suppression.set(null);
        this.charger(this.page()); // la page et les totaux sont relus
        this.toast.afficher(`Sortie supprimée : ${e.quantite} × ${e.reference}`);
      },
      error: (err) => {
        this.suppression.set(null);
        this.toast.afficher(err.error?.message ?? 'Suppression impossible', true);
      },
    });
  }

  effacerFiltres(): void {
    this.filtreReference.set('');
    this.filtreLot.set('');
    this.filtreType.set('');
    this.dateDu.set('');
    this.dateAu.set('');
    clearTimeout(this.attenteFiltres);
    this.charger(1);
  }
}

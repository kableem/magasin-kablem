import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { DemandesProduction } from './demandes-production';
import { FichierBobines } from './fichier-bobines';
import { SituationReference } from './situation-reference';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../services/auth';
import { ToastService } from '../../services/toast';
import {
  ExportProduction,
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
  imports: [FormsModule, DatePipe, DemandesProduction, FichierBobines, SituationReference],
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

  exports = signal<ExportProduction[]>([]);
  chargement = signal(true);
  erreur = signal('');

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

  readonly filtres = computed(() => {
    const ref = this.filtreReference().trim().toLowerCase();
    const lot = this.filtreLot().trim().toLowerCase();
    const type = this.filtreType();
    const du = this.dateDu();
    const au = this.dateAu();
    return this.exports().filter((e) => {
      const jour = e.date_export.slice(0, 10);
      return (
        (!ref || e.reference.toLowerCase().includes(ref)) &&
        (!lot || e.details.some((d) => d.lot.toLowerCase().includes(lot))) &&
        (!type || e.type === type) &&
        (!du || jour >= du) &&
        (!au || jour <= au)
      );
    });
  });

  readonly totalSorti = computed(() => this.filtres().reduce((s, e) => s + e.quantite, 0));

  ngOnInit(): void {
    this.service.getExports().subscribe({
      next: (data) => {
        this.exports.set(data);
        this.chargement.set(false);
      },
      error: () => {
        this.chargement.set(false);
        this.erreur.set('Impossible de charger les exports (API lancée ?)');
      },
    });
  }

  // Administrateur : la sortie est effacée tout de suite ; les produits ne reviennent pas au stock
  supprimer(e: ExportProduction): void {
    this.suppression.set(e.id);
    this.http.delete<{ message: string }>(`/api/admin/exports/${e.id}`).subscribe({
      next: () => {
        this.suppression.set(null);
        this.exports.update((l) => l.filter((x) => x.id !== e.id));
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
  }
}

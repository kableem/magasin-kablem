import { Injectable, effect, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { api } from './config';
import { AuthService } from './auth.service';
import { RetourService } from './retour.service';

export interface DemandeLegere {
  id: number;
  reference: string;
  quantite: number | null;
  destination: string;
  urgente?: boolean;
  groupe?: string; // les articles d'une même demande
  demandeur_matricule: string | null;
  date_demande: string;
}

const CLE_VUES = 'kablem_mobile_demandes_vues';
const INTERVALLE_MS = 15000;

// Magasinier (et chef, administrateur) sur le mobile : toutes les 15 secondes, nouvelle demande d'un filiste ?
// Chaque nouvelle demande s'affiche en bandeau en haut de l'écran, avec vibration et son, jusqu'à « Voir » ou ×.
@Injectable({ providedIn: 'root' })
export class DemandesAlerteService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private retour = inject(RetourService);
  readonly enAttente = signal(0);
  readonly nouvelles = signal<DemandeLegere[]>([]);
  private minuterie: ReturnType<typeof setInterval> | undefined;
  private vues = new Set<number>(lireVues());

  constructor() {
    effect(() => {
      const role = this.auth.session()?.utilisateur.role;
      clearInterval(this.minuterie);
      if (!role || role === 'filiste' || role === 'gestion_stock' || role === 'inventaire' || role === 'correction_tickets') {
        this.enAttente.set(0);
        this.nouvelles.set([]);
        return;
      }
      void this.verifier();
      this.minuterie = setInterval(() => void this.verifier(), INTERVALLE_MS);
    });
  }

  async verifier(): Promise<void> {
    if (!navigator.onLine || document.hidden) return;
    try {
      const r = await firstValueFrom(this.http.get<{ en_attente: number; demandes: DemandeLegere[] }>(api('/mobile/demandes/nombre'), { headers: { 'X-Kablem-Surveillance': '1' } }));
      this.enAttente.set(r.en_attente);
      const ids = new Set(r.demandes.map((d) => d.id));
      const restantes = this.nouvelles().filter((d) => ids.has(d.id));
      const arrivees = r.demandes.filter((d) => !this.vues.has(d.id) && !restantes.some((x) => x.id === d.id));
      this.nouvelles.set([...restantes, ...arrivees]);
      if (arrivees.length) {
        arrivees.forEach((d) => this.vues.add(d.id));
        try {
          localStorage.setItem(CLE_VUES, JSON.stringify([...this.vues].slice(-300)));
        } catch {
          // stockage indisponible
        }
        this.retour.signaler('orange'); // vibration et son
      }
    } catch {
      // pas de réseau ou session fermée : on réessaiera
    }
  }

  fermer(id: number): void {
    this.nouvelles.update((l) => l.filter((d) => d.id !== id));
  }

  toutFermer(): void {
    this.nouvelles.set([]);
  }
}

function lireVues(): number[] {
  try {
    return JSON.parse(localStorage.getItem(CLE_VUES) ?? '[]');
  } catch {
    return [];
  }
}

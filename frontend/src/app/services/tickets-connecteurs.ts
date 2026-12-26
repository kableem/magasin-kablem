import { Injectable, effect, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth';

const INTERVALLE_MS = 30000;
const ROLES_MAGASIN = ['admin', 'chef_magasin', 'magasinier'];

// Tickets de cartons de connecteurs pas encore imprimés (cartons entamés sur le mobile, importés de l'ancienne base,
// ou aux sachets comptés) : le web du magasin regarde toutes les 30 secondes ; le nombre sert au badge rouge du menu
// « Tickets connecteurs » (comme les demandes de la production pour Export).
@Injectable({ providedIn: 'root' })
export class TicketsConnecteursService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  readonly aImprimer = signal(0);
  private minuterie: ReturnType<typeof setInterval> | undefined;

  constructor() {
    effect(() => {
      const role = this.auth.utilisateur()?.role;
      clearInterval(this.minuterie);
      if (!role || !ROLES_MAGASIN.includes(role)) {
        this.aImprimer.set(0);
        return;
      }
      void this.verifier();
      this.minuterie = setInterval(() => void this.verifier(), INTERVALLE_MS);
    });
  }

  async verifier(): Promise<void> {
    try {
      const r = await firstValueFrom(this.http.get<{ a_imprimer: number }>('/api/exports/cartons-entames/nombre'));
      this.aImprimer.set(r.a_imprimer);
    } catch {
      // serveur injoignable ou session expirée : on réessaiera
    }
  }

  // la page « Tickets connecteurs » vient de recharger sa liste : le badge suit tout de suite
  definir(n: number): void {
    this.aImprimer.set(n);
  }
}

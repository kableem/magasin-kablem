import { Injectable, effect, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth';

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

const CLE_VUES = 'kablem_web_demandes_vues';
const INTERVALLE_MS = 15000;
const ROLES_MAGASIN = ['admin', 'chef_magasin', 'magasinier'];

// Demandes de matériel des filistes (migration 048) : le web du magasin regarde toutes les 15 secondes s'il y a une
// nouvelle demande ; chaque nouvelle demande s'affiche (carte en bas à droite, son, notification du navigateur si
// elle est autorisée) jusqu'à « Voir » ou ×. Le nombre de demandes en attente sert au badge du menu Export.
@Injectable({ providedIn: 'root' })
export class DemandesNotificationsService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  readonly enAttente = signal(0);
  readonly nouvelles = signal<DemandeLegere[]>([]); // à afficher
  private minuterie: ReturnType<typeof setInterval> | undefined;
  private vues = new Set<number>(lireVues());

  constructor() {
    effect(() => {
      const role = this.auth.utilisateur()?.role;
      clearInterval(this.minuterie);
      if (!role || !ROLES_MAGASIN.includes(role)) {
        this.enAttente.set(0);
        this.nouvelles.set([]);
        return;
      }
      void this.verifier();
      this.minuterie = setInterval(() => void this.verifier(), INTERVALLE_MS);
    });
  }

  async verifier(): Promise<void> {
    try {
      const r = await firstValueFrom(this.http.get<{ en_attente: number; demandes: DemandeLegere[] }>('/api/mobile/demandes/nombre'));
      this.enAttente.set(r.en_attente);
      const ids = new Set(r.demandes.map((d) => d.id));
      // une demande prise, refusée ou annulée ne s'affiche plus
      const restantes = this.nouvelles().filter((d) => ids.has(d.id));
      const arrivees = r.demandes.filter((d) => !this.vues.has(d.id) && !restantes.some((x) => x.id === d.id));
      this.nouvelles.set([...restantes, ...arrivees]);
      if (arrivees.length) {
        arrivees.forEach((d) => this.vues.add(d.id));
        sauverVues(this.vues);
        sonner();
        notifierNavigateur(arrivees);
      }
    } catch {
      // serveur injoignable ou session expirée : on réessaiera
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

function sauverVues(vues: Set<number>): void {
  try {
    localStorage.setItem(CLE_VUES, JSON.stringify([...vues].slice(-300)));
  } catch {
    // stockage indisponible
  }
}

// Deux bips courts (sans fichier son)
function sonner(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.22].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.18);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.2);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    // pas de son possible
  }
}

// Notification du navigateur (visible même si l'onglet n'est pas au premier plan), si elle a été autorisée
function notifierNavigateur(demandes: DemandeLegere[]): void {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const d = demandes[demandes.length - 1];
    const urgent = demandes.some((x) => x.urgente) ? 'URGENT · ' : '';
    const titre = urgent + (demandes.length > 1 ? `${demandes.length} nouvelles demandes de la production` : 'Nouvelle demande de la production');
    new Notification(titre, { body: `${d.quantite ?? '?'} × ${d.reference} → ${d.destination} · matricule ${d.demandeur_matricule ?? '—'}`, tag: 'kablem-demandes' });
  } catch {
    // notifications indisponibles
  }
}

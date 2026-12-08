import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { DemandeLegere, DemandesNotificationsService } from '../services/demandes-notifications';

// Cartes « Nouvelle demande de la production » en bas à droite de toutes les pages du web (magasin)
@Component({
  selector: 'app-notifications-demandes',
  standalone: true,
  imports: [DatePipe],
  template: `
    @if (service.nouvelles().length) {
      <div class="pile" role="alert" aria-live="assertive">
        @for (d of parDemande().slice(-3); track d.id) {
          <article class="notif" [class.urgente]="d.urgente">
            <span class="cloche" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z" /></svg>
            </span>
            <div class="texte">
              <b>{{ d.urgente ? '⚡ URGENT · ' : '' }}Nouvelle demande de la production</b>
              <span class="quoi"><strong>{{ articles(d) }}</strong> → {{ d.destination }}</span>
              <span class="qui">Matricule <b>{{ d.demandeur_matricule ?? '—' }}</b> · {{ d.date_demande | date: 'dd/MM/yyyy' }} à {{ d.date_demande | date: 'HH:mm' }}</span>
            </div>
            <div class="actions">
              <button type="button" class="voir" (click)="voir(d)">Voir</button>
              <button type="button" class="fermer" (click)="fermer(d)" aria-label="Fermer">×</button>
            </div>
          </article>
        }
        @if (parDemande().length > 3) {
          <button type="button" class="plus" (click)="voirTout()">+ {{ parDemande().length - 3 }} autre(s) demande(s) · tout voir</button>
        }
        @if (peutAutoriser()) {
          <button type="button" class="autoriser" (click)="autoriser()">Recevoir aussi une notification du navigateur (onglet en arrière-plan)</button>
        }
      </div>
    }
  `,
  styles: `
    .pile { position: fixed; right: 20px; bottom: 20px; z-index: 2000; display: flex; flex-direction: column; gap: 10px; width: min(420px, calc(100vw - 40px)); }
    .notif { display: flex; align-items: center; gap: 12px; padding: 14px 14px 14px 12px; background: #fff; border: 1px solid #f3c6c6; border-left: 6px solid var(--rouge); border-radius: 14px; box-shadow: 0 18px 40px -16px rgba(6, 22, 58, 0.55); animation: entree 0.35s ease-out; }
    @keyframes entree { from { transform: translateY(16px); opacity: 0; } to { transform: none; opacity: 1; } }
    .notif.urgente { background: #fff1f1; border: 2px solid #e02222; border-left: 8px solid #e02222; }
    .cloche { flex: none; display: grid; place-items: center; width: 44px; height: 44px; background: var(--rouge); border-radius: 50%; animation: sonne 1.2s ease-in-out 2; }
    .cloche svg { width: 24px; fill: #fff; }
    @keyframes sonne { 0%, 100% { transform: rotate(0); } 15% { transform: rotate(14deg); } 30% { transform: rotate(-12deg); } 45% { transform: rotate(8deg); } 60% { transform: rotate(-4deg); } }
    .texte { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 13.5px; color: var(--gris); }
    .texte > b { font-size: 14px; color: var(--rouge); }
    .quoi { font-size: 15px; color: var(--nuit); }
    .quoi strong { font-family: Consolas, monospace; }
    .qui b { color: var(--nuit); }
    .actions { display: flex; align-items: center; gap: 6px; }
    .voir { padding: 8px 14px; font: inherit; font-size: 13.5px; font-weight: 800; color: #fff; background: var(--nuit); border: 0; border-radius: 9px; cursor: pointer; }
    .fermer { width: 32px; height: 32px; font-size: 20px; line-height: 1; color: var(--gris); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .fermer:hover { background: #f4f6fb; }
    .plus, .autoriser { padding: 9px 12px; font: inherit; font-size: 13px; font-weight: 700; color: var(--nuit); background: #fff; border: 1px solid var(--bord); border-radius: 10px; cursor: pointer; box-shadow: 0 8px 20px -14px rgba(6, 22, 58, 0.5); }
    .autoriser { color: var(--gris); font-weight: 600; }
  `,
})
export class NotificationsDemandes {
  readonly service = inject(DemandesNotificationsService);
  private router = inject(Router);
  readonly peutAutoriser = signal('Notification' in window && Notification.permission === 'default');

  // une carte par demande (son premier article), l'urgence et la liste des articles de la demande
  parDemande(): DemandeLegere[] {
    const vus = new Set<string | number>();
    return this.service.nouvelles().filter((d) => {
      const g = d.groupe ?? d.id;
      if (vus.has(g)) return false;
      vus.add(g);
      return true;
    }).map((d) => ({ ...d, urgente: this.service.nouvelles().some((x) => (x.groupe ?? x.id) === (d.groupe ?? d.id) && x.urgente) }));
  }

  articles(d: DemandeLegere): string {
    return this.service.nouvelles().filter((x) => (x.groupe ?? x.id) === (d.groupe ?? d.id)).map((x) => `${x.quantite ?? '?'} × ${x.reference}`).join(', ');
  }

  fermer(d: DemandeLegere): void {
    for (const x of this.service.nouvelles().filter((y) => (y.groupe ?? y.id) === (d.groupe ?? d.id))) this.service.fermer(x.id);
  }

  voir(d: DemandeLegere): void {
    this.fermer(d);
    void this.router.navigateByUrl('/export');
  }

  voirTout(): void {
    this.service.toutFermer();
    void this.router.navigateByUrl('/export');
  }

  async autoriser(): Promise<void> {
    try {
      await Notification.requestPermission();
    } finally {
      this.peutAutoriser.set(false);
    }
  }
}

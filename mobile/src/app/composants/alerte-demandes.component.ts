import { Component, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { IonIcon } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { notifications, close } from 'ionicons/icons';
import { DemandeLegere, DemandesAlerteService } from '../services/demandes-alerte.service';

// Bandeau « Nouvelle demande » en haut de tous les écrans du magasinier (demandes des filistes)
@Component({
  selector: 'app-alerte-demandes',
  standalone: true,
  imports: [DatePipe, IonIcon],
  template: `
    @if (service.nouvelles().length) {
      @if (aMontrer(); as d) {
        <div class="alerte" role="alert" aria-live="assertive">
          <span class="cloche"><ion-icon name="notifications"></ion-icon></span>
          <button type="button" class="texte" (click)="voir(d)">
            <b>{{ urgentes() ? '⚡ URGENT · ' : '' }}{{ nbDemandes() > 1 ? nbDemandes() + ' nouvelles demandes' : 'Nouvelle demande' }} de la production</b>
            <!-- tous les articles de la demande montrée -->
            <span class="quoi"><strong>{{ articles(d) }}</strong> → {{ d.destination }}</span>
            <span class="qui">Matricule {{ d.demandeur_matricule ?? '—' }} · {{ d.date_demande | date: 'dd/MM/yyyy' }} · {{ d.date_demande | date: 'HH:mm' }}</span>
          </button>
          <button type="button" class="voir" (click)="voir(d)">Voir</button>
          <button type="button" class="fermer" (click)="service.toutFermer()" aria-label="Fermer"><ion-icon name="close"></ion-icon></button>
        </div>
      }
    }
  `,
  styles: `
    .alerte { position: fixed; left: 10px; right: 10px; top: calc(10px + var(--ion-safe-area-top, 0px)); z-index: 10000; display: flex; align-items: center; gap: 10px; padding: 10px 8px 10px 10px; color: #fff; background: linear-gradient(135deg, #e02222, #a8121a); border-radius: 20px; box-shadow: 0 16px 34px -12px rgba(120, 10, 10, 0.75); animation: descend 0.35s ease-out; }
    @keyframes descend { from { transform: translateY(-120%); } to { transform: none; } }
    .cloche { flex: none; display: grid; place-items: center; width: 44px; height: 44px; font-size: 24px; color: #e02222; background: #fff; border-radius: 50%; animation: sonne 1.2s ease-in-out 3; }
    @keyframes sonne { 0%, 100% { transform: rotate(0); } 15% { transform: rotate(16deg); } 30% { transform: rotate(-14deg); } 45% { transform: rotate(9deg); } 60% { transform: rotate(-5deg); } }
    .texte { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; padding: 0; font: inherit; text-align: left; color: #fff; background: none; border: 0; }
    .texte b { font-size: 14.5px; font-weight: 900; }
    .quoi { font-size: 15px; }
    .quoi strong { font-family: monospace; font-size: 16px; }
    .qui { font-size: 12.5px; color: #ffd9d9; }
    .voir { flex: none; min-height: 42px; padding: 0 14px; font: inherit; font-size: 14px; font-weight: 900; color: #a8121a; background: #fff; border: 0; border-radius: 12px; }
    .fermer { flex: none; display: grid; place-items: center; width: 36px; height: 42px; padding: 0; font-size: 22px; color: #fff; background: none; border: 0; }
  `,
})
export class AlerteDemandesComponent {
  readonly service = inject(DemandesAlerteService);
  readonly urgentes = () => this.service.nouvelles().some((d) => d.urgente);
  // la demande montrée : une urgente d'abord, sinon la plus récente
  // une demande = ses articles (même groupe)
  readonly nbDemandes = () => new Set(this.service.nouvelles().map((d) => d.groupe ?? d.id)).size;
  readonly articles = (d: DemandeLegere): string =>
    this.service.nouvelles().filter((x) => (x.groupe ?? x.id) === (d.groupe ?? d.id)).map((x) => `${x.quantite ?? '?'} × ${x.reference}`).join(', ');
  readonly aMontrer = (): DemandeLegere | null => {
    const l = this.service.nouvelles();
    return l.find((d) => d.urgente) ?? l[l.length - 1] ?? null;
  };
  private router = inject(Router);

  constructor() {
    addIcons({ notifications, close });
  }

  voir(_d: DemandeLegere): void {
    this.service.toutFermer();
    void this.router.navigateByUrl('/export');
  }
}

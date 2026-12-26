import { Component, inject } from '@angular/core';
import { CartonsEntames } from './cartons-entames';
import { TicketsConnecteursService } from '../../services/tickets-connecteurs';

// Tickets connecteurs (menu de gauche, badge rouge = tickets pas encore imprimés) : toute l'impression des tickets de
// cartons de connecteurs (sachets) se fait ici. Avant, c'était l'onglet « Tickets de cartons entamés » de la page Export.
@Component({
  selector: 'app-tickets-connecteurs',
  imports: [CartonsEntames],
  template: `
    <div class="page-entete">
      <div>
        <h1 class="titre">
          <span class="pastille">
            <svg viewBox="0 0 24 24"><path d="M19 8H5c-1.66 0-3 1.34-3 3v6h4v4h12v-4h4v-6c0-1.66-1.34-3-3-3zm-3 11H8v-5h8v5zm3-7c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm-1-9H6v4h12V3z" /></svg>
          </span>
          Tickets connecteurs
          @if (tickets.aImprimer()) {
            <span class="a-faire">{{ tickets.aImprimer() }} à imprimer</span>
          }
        </h1>
        <p>Tickets des cartons de connecteurs (sachets) : à imprimer et à coller sur le carton à la place de l'ancien ticket.</p>
      </div>
    </div>
    <app-cartons-entames (aImprimerChange)="tickets.definir($event)" />
  `,
  styles: `
    .titre { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    .pastille { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 12px; background: var(--rouge); }
    .pastille svg { width: 24px; fill: #fff; }
    .a-faire { padding: 3px 12px; font-size: 14px; font-weight: 800; color: #fff; background: var(--rouge); border-radius: 99px; }
  `,
})
export class TicketsConnecteurs {
  readonly tickets = inject(TicketsConnecteursService);
}

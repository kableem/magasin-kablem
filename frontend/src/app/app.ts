import { Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService, peutGererMagasin } from './services/auth';
import { LIBELLES_ROLES } from './services/utilisateur';
import { ToastService } from './services/toast';
import { DemandesNotificationsService } from './services/demandes-notifications';
import { NotificationsDemandes } from './composants/notifications-demandes';

interface LienMenu {
  chemin: string;
  libelle: string;
  icone: string; // tracé SVG (Material Icons, 24×24)
}

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NotificationsDemandes],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  protected readonly auth = inject(AuthService);
  protected readonly toast = inject(ToastService);
  protected readonly demandes = inject(DemandesNotificationsService); // demandes des filistes : badge Export, notifications
  private router = inject(Router);

  protected readonly libellesRoles = LIBELLES_ROLES;
  protected readonly sidebarOuverte = signal(false); // mobile : tiroir ouvert
  protected readonly sidebarReduite = signal(false); // bureau : icônes seulement
  protected readonly menuUtilisateur = signal(false);

  protected readonly estAdmin = computed(() => this.auth.utilisateur()?.role === 'admin');
  // rôle « inventaire » : seulement le lien Inventaire ; l'administrateur l'a aussi
  protected readonly estInventaire = computed(() => this.auth.utilisateur()?.role === 'inventaire');
  protected readonly voitInventaire = computed(() => this.estInventaire() || this.estAdmin());
  protected readonly lienInventaire: LienMenu = {
    chemin: '/inventaire',
    libelle: 'Inventaire',
    icone: 'M19 3h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm-2 14-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z',
  };
  // rôle « correction des tickets » : seulement ce lien ; l'administrateur et le chef de magasin l'ont aussi
  protected readonly estCorrection = computed(() => this.auth.utilisateur()?.role === 'correction_tickets');
  protected readonly voitCorrection = computed(() => this.estCorrection() || this.estAdmin() || this.auth.utilisateur()?.role === 'chef_magasin');
  protected readonly lienCorrection: LienMenu = {
    chemin: '/correction-tickets',
    libelle: 'Correction des tickets',
    icone: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  };
  // Tableau de bord : administrateur et chef de magasin
  protected readonly peutGerer = computed(() => peutGererMagasin(this.auth.utilisateur()));
  protected readonly lienTableau: LienMenu = {
    chemin: '/tableau-de-bord',
    libelle: 'Tableau de bord',
    icone: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  };

  // Contrôle du travail des magasiniers (scans du mobile)
  protected readonly lienJournal: LienMenu = {
    chemin: '/journal',
    libelle: 'Journal des alertes',
    icone: 'M12 2 1 21h22L12 2zm1 16h-2v-2h2v2zm0-4h-2v-4h2v4z',
  };

  protected readonly liensMagasin: LienMenu[] = [
    {
      chemin: '/stock',
      libelle: 'Gestion de stock',
      icone: 'M20 2H4c-1 0-2 .9-2 2v3.01c0 .72.43 1.34 1 1.69V20c0 1.1 1.1 2 2 2h14c.9 0 2-.9 2-2V8.7c.57-.35 1-.97 1-1.69V4c0-1.1-1-2-2-2zm-5 12H9v-2h6v2zm5-7H4V4h16v3z',
    },
    {
      chemin: '/import',
      libelle: 'Import',
      icone: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
    },
    {
      chemin: '/export',
      libelle: 'Export',
      icone: 'M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z',
    },
    {
      chemin: '/reclamations',
      libelle: 'Réclamations',
      icone: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
    },
    {
      chemin: '/emplacements',
      libelle: 'Emplacements',
      icone: 'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 0 1 0-5 2.5 2.5 0 0 1 0 5z',
    },
  ];

  // Catalogue des articles : administrateur et chef de magasin
  protected readonly lienArticles: LienMenu = {
    chemin: '/articles',
    libelle: 'Articles',
    icone: 'M20 6h-8l-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-2 6H6v-2h12v2zm-4 4H6v-2h8v2z',
  };

  // code fournisseur → code Kablem (tous les comptes du magasin), après Articles
  protected readonly lienIdentification: LienMenu = {
    chemin: '/identification',
    libelle: 'Identification',
    icone: 'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  };

  protected readonly liensAdmin: LienMenu[] = [
    {
      chemin: '/regles',
      libelle: 'Règles',
      icone: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
    },
    {
      chemin: '/utilisateurs',
      libelle: 'Utilisateurs',
      icone: 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
    },
  ];

  constructor() {
    // Ferme le tiroir et le menu utilisateur après chaque navigation
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.sidebarOuverte.set(false);
      this.menuUtilisateur.set(false);
    });
  }

  protected basculerSidebar(): void {
    if (window.matchMedia('(max-width: 900px)').matches) {
      this.sidebarOuverte.update((v) => !v);
    } else {
      this.sidebarReduite.update((v) => !v);
    }
  }
}

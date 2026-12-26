import { Routes } from '@angular/router';
import { Login } from './pages/login/login';
import { Stock } from './pages/stock/stock';
import { Import } from './pages/import/import';
import { Export } from './pages/export/export';
import { Reclamations } from './pages/reclamations/reclamations';
import { EmplacementTest } from './pages/emplacement-test/emplacement-test';
import { Utilisateurs } from './pages/utilisateurs/utilisateurs';
import { Regles } from './pages/regles/regles';
import { Articles } from './pages/articles/articles';
import { inject } from '@angular/core';
import { AuthService } from './services/auth';
import { TableauDeBordPage } from './pages/tableau-de-bord/tableau-de-bord';
import { Journal } from './pages/journal/journal';
import { Identification } from './pages/identification/identification';
import { adminGuard, authGuard, correctionTicketsGuard, gestionnaireGuard, inviteGuard, pageAccueil } from './guards/auth-guard';

export const routes: Routes = [
  { path: '', redirectTo: () => pageAccueil(inject(AuthService)).slice(1), pathMatch: 'full' },
  {
    path: 'tableau-de-bord',
    component: TableauDeBordPage,
    canActivate: [authGuard, gestionnaireGuard],
    title: 'Tableau de bord · Magasin Kablem',
  },
  { path: 'login', component: Login, canActivate: [inviteGuard], title: 'Connexion · Magasin Kablem' },
  { path: 'stock', component: Stock, canActivate: [authGuard], title: 'Gestion de stock · Magasin Kablem' },
  { path: 'import', component: Import, canActivate: [authGuard], title: 'Import · Magasin Kablem' },
  { path: 'export', component: Export, canActivate: [authGuard], title: 'Export · Magasin Kablem' },
  // impression des tickets des cartons de connecteurs (sachets) ; badge rouge dans le menu
  { path: 'tickets-connecteurs', loadComponent: () => import('./pages/tickets-connecteurs/tickets-connecteurs').then((m) => m.TicketsConnecteurs), canActivate: [authGuard], title: 'Tickets connecteurs · Magasin Kablem' },
  { path: 'reclamations', component: Reclamations, canActivate: [authGuard], title: 'Réclamations · Magasin Kablem' },
  {
    path: 'journal',
    component: Journal,
    canActivate: [authGuard, gestionnaireGuard],
    title: 'Journal des alertes · Magasin Kablem',
  },
  // Plan du magasin (blocs A à H, numéros des étiquettes) ; l'ancienne page d'essai renvoie ici
  { path: 'emplacements', component: EmplacementTest, canActivate: [authGuard], title: 'Emplacements · Magasin Kablem' },
  { path: 'emplacement-test', redirectTo: 'emplacements' },
  // code fournisseur → code Kablem (comptes du magasin)
  { path: 'identification', component: Identification, canActivate: [authGuard], title: 'Identification · Magasin Kablem' },
  // correction des tickets (migration 059) : rôle « correction des tickets » et administrateur
  { path: 'correction-tickets', loadComponent: () => import('./pages/correction-tickets/correction-tickets').then((m) => m.CorrectionTickets), canActivate: [authGuard, correctionTicketsGuard], title: 'Correction des tickets · Magasin Kablem' },
  // règles de l'application (administrateur) : étiquette non unique par opération et famille
  { path: 'regles', component: Regles, canActivate: [authGuard, adminGuard], title: 'Règles · Magasin Kablem' },
  {
    path: 'utilisateurs',
    component: Utilisateurs,
    canActivate: [authGuard, adminGuard],
    title: 'Utilisateurs · Magasin Kablem',
  },
  {
    path: 'articles',
    component: Articles,
    canActivate: [authGuard, gestionnaireGuard], // catalogue des articles : administrateur et chef de magasin
    title: 'Articles · Magasin Kablem',
  },
  { path: 'produits', redirectTo: 'stock' },
  { path: '**', redirectTo: () => pageAccueil(inject(AuthService)).slice(1) },
];

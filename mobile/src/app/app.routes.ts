import { Routes } from '@angular/router';
import { connecteGuard } from './services/auth.service';

export const routes: Routes = [
  { path: 'connexion', loadComponent: () => import('./pages/connexion/connexion.page').then((m) => m.ConnexionPage) },
  { path: 'menu', canActivate: [connecteGuard], loadComponent: () => import('./pages/menu/menu.page').then((m) => m.MenuPage) },
  { path: 'import', canActivate: [connecteGuard], loadComponent: () => import('./pages/import/import.page').then((m) => m.ImportPage) },
  { path: 'export', canActivate: [connecteGuard], loadComponent: () => import('./pages/export/export.page').then((m) => m.ExportPage) },
  { path: 'urgence', canActivate: [connecteGuard], loadComponent: () => import('./pages/urgence/urgence.page').then((m) => m.UrgencePage) },
  { path: 'reception', canActivate: [connecteGuard], loadComponent: () => import('./pages/reception/reception.page').then((m) => m.ReceptionPage) },
  { path: 'rangement', canActivate: [connecteGuard], loadComponent: () => import('./pages/rangement/rangement.page').then((m) => m.RangementPage) },
  { path: 'ranger', canActivate: [connecteGuard], loadComponent: () => import('./pages/ranger/ranger.page').then((m) => m.RangerPage) },
  { path: 'consulter', canActivate: [connecteGuard], loadComponent: () => import('./pages/consulter/consulter.page').then((m) => m.ConsulterPage) },
  // lien imprimé sur les étiquettes d'emplacement (ouvert par l'appareil photo du téléphone)
  { path: 'e/:code', canActivate: [connecteGuard], loadComponent: () => import('./pages/consulter/consulter.page').then((m) => m.ConsulterPage) },
  // filiste : demandes de matériel au magasin (sa seule page)
  { path: 'demande', canActivate: [connecteGuard], loadComponent: () => import('./pages/demande/demande.page').then((m) => m.DemandePage) },
  // inventaire des bobines (migration 054) : rôle « inventaire » et administrateur
  { path: 'inventaire-bobines', canActivate: [connecteGuard], loadComponent: () => import('./pages/inventaire-bobines/inventaire-bobines.page').then((m) => m.InventaireBobinesPage) },
  // correction des tickets (migration 059) : rôle « correction des tickets » et administrateur
  { path: 'correction-tickets', canActivate: [connecteGuard], loadComponent: () => import('./pages/correction-tickets/correction-tickets.page').then((m) => m.CorrectionTicketsPage) },
  // retour WIP P1 (migration 053) : bobines revenues de la production
  { path: 'wip', canActivate: [connecteGuard], loadComponent: () => import('./pages/wip/wip.page').then((m) => m.WipPage) },
  // gestion de stock (migration 052) : mettre le stock réel du magasin dans l'application
  { path: 'gestion-stock', canActivate: [connecteGuard], loadComponent: () => import('./pages/gestion-stock/gestion-stock.page').then((m) => m.GestionStockPage) },
  { path: 'attente', canActivate: [connecteGuard], loadComponent: () => import('./pages/attente/attente.page').then((m) => m.AttentePage) },
  { path: '', redirectTo: 'menu', pathMatch: 'full' },
  { path: '**', redirectTo: 'menu' },
];

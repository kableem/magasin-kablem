import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

// filiste (2026-12-03) : la production, sur le mobile seulement (demandes de matériel au magasin)
// gestion_stock (2026-12-09) : compte séparé, mobile seulement, pour scanner le stock réel du magasin (plusieurs téléphones à la fois)
// inventaire (2026-12-10) : web (page Inventaire seulement) et mobile (comptage des bobines)
// correction_tickets (2026-12-17) : web et mobile, page « Correction des tickets » seulement
export type Role = 'admin' | 'chef_magasin' | 'magasinier' | 'filiste' | 'gestion_stock' | 'inventaire' | 'correction_tickets';

export interface Utilisateur {
  id?: number;
  matricule: string;
  nom: string;
  prenom: string;
  role: Role;
  actif: boolean | number;
  motDePasse?: string;
  derniere_connexion?: string | null;
  en_ligne_mobile?: number | boolean; // connecté en ce moment sur un téléphone (un seul à la fois)
  created_at?: string;
}

export const LIBELLES_ROLES: Record<Role, string> = {
  admin: 'Administrateur',
  chef_magasin: 'Chef de magasin',
  magasinier: 'Magasinier',
  filiste: 'Filiste',
  gestion_stock: 'Gestion de stock',
  inventaire: 'Inventaire',
  correction_tickets: 'Correction des tickets',
};

@Injectable({ providedIn: 'root' })
export class UtilisateurService {
  private http = inject(HttpClient);
  private apiUrl = '/api/utilisateurs';

  getUtilisateurs(): Observable<Utilisateur[]> {
    return this.http.get<Utilisateur[]>(this.apiUrl);
  }

  ajouter(utilisateur: Utilisateur): Observable<Utilisateur> {
    return this.http.post<Utilisateur>(this.apiUrl, utilisateur);
  }

  // Téléphone perdu ou déchargé : le compte peut se reconnecter tout de suite sur un autre téléphone
  libererMobile(id: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.apiUrl}/${id}/liberer-mobile`, {});
  }

  modifier(id: number, utilisateur: Utilisateur): Observable<Utilisateur> {
    return this.http.put<Utilisateur>(`${this.apiUrl}/${id}`, utilisateur);
  }

  supprimer(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/${id}`);
  }
}

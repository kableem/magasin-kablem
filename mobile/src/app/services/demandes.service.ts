import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { api } from './config';
import { nouvelUuid } from './controles.service';
import { DemandeMateriel, Destination, ReferenceDemandable } from './modeles';

// Demandes de matériel (migration 048) : le filiste demande, le magasin sert (Export). Le réseau est nécessaire.
@Injectable({ providedIn: 'root' })
export class DemandesService {
  private http = inject(HttpClient);

  // ---------- Filiste ----------
  references(q: string): Promise<ReferenceDemandable[]> {
    return firstValueFrom(this.http.get<ReferenceDemandable[]>(api('/mobile/demandes/references'), { params: { q } }));
  }

  // une demande : plusieurs articles (référence et quantité), une destination, urgente ou non
  envoyer(d: { lignes: { reference: string; quantite: number }[]; destination: Destination; urgente?: boolean }): Promise<{ demandes: DemandeMateriel[]; message: string }> {
    return firstValueFrom(this.http.post<{ demandes: DemandeMateriel[]; message: string }>(api('/mobile/demandes'), { uuid: nouvelUuid(), ...d }));
  }

  // toute une demande (ses articles encore en attente)
  annulerDemande(groupe: string): Promise<{ message: string }> {
    return firstValueFrom(this.http.post<{ message: string }>(api(`/mobile/demandes/groupe/${encodeURIComponent(groupe)}/annuler`), {}));
  }

  miennes(): Promise<DemandeMateriel[]> {
    return firstValueFrom(this.http.get<DemandeMateriel[]>(api('/mobile/demandes/miennes')));
  }

  annuler(id: number): Promise<{ message: string }> {
    return firstValueFrom(this.http.post<{ message: string }>(api(`/mobile/demandes/${id}/annuler`), {}));
  }

  // ---------- Magasin ----------
  aServir(): Promise<DemandeMateriel[]> {
    return firstValueFrom(this.http.get<DemandeMateriel[]>(api('/mobile/demandes')));
  }

  nombre(): Promise<{ en_attente: number }> {
    return firstValueFrom(this.http.get<{ en_attente: number }>(api('/mobile/demandes/nombre')));
  }

  refuser(id: number, motif: string): Promise<{ message: string }> {
    return firstValueFrom(this.http.post<{ message: string }>(api(`/mobile/demandes/${id}/refuser`), { motif }));
  }
}

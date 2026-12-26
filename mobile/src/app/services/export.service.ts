import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { api } from './config';
import { nouvelUuid } from './controles.service';
import { Destination, PreparationExport, ResultatControle } from './modeles';

// Sortie vers la production : le FIFO et toutes les vérifications sont faits par l'API.
// Chaque scan doit être validé tout de suite (produit pris ou non) : la sortie demande le réseau.
@Injectable({ providedIn: 'root' })
export class ExportService {
  private http = inject(HttpClient);

  // demandeId : sortie pour une demande du filiste (elle passe « en préparation », puis « servie »)
  // mode : connecteurs, par carton entier (comme avant) ou par sachet (la quantité compte en sachets)
  preparer(reference: string, quantite: number, destination: Destination, demandeId?: number, mode: 'carton' | 'sachet' = 'carton'): Promise<PreparationExport> {
    return firstValueFrom(
      this.http.post<PreparationExport>(api('/mobile/export/preparer'), { uuid: nouvelUuid(), reference, quantite, destination, demande_id: demandeId, mode })
    );
  }

  // Sortie par sachet : le ticket du sachet pris dans le carton ouvert
  sachet(id: number, qr: string, saisieManuelle: boolean): Promise<ResultatControle> {
    return firstValueFrom(
      this.http.post<ResultatControle>(api(`/mobile/export/${id}/sachet`), { uuid: nouvelUuid(), qr, saisie_manuelle: saisieManuelle })
    );
  }

  // « Pas de ticket de carton » : un sachet du carton compté (à son emplacement)
  compterSachet(id: number, emplacement: string, qr: string, saisieManuelle: boolean): Promise<ResultatControle> {
    return firstValueFrom(
      this.http.post<ResultatControle>(api(`/mobile/export/${id}/compter-sachet`), { uuid: nouvelUuid(), emplacement, qr, saisie_manuelle: saisieManuelle })
    );
  }

  // Tous les sachets comptés : le ticket du carton est créé (pièces = somme des sachets), à imprimer sur le web
  creerCarton(id: number): Promise<ResultatControle> {
    return firstValueFrom(this.http.post<ResultatControle>(api(`/mobile/export/${id}/creer-carton`), { uuid: nouvelUuid() }));
  }

  // Le comptage en cours est abandonné (rien n'est créé)
  annulerComptage(id: number): Promise<PreparationExport> {
    return firstValueFrom(this.http.post<PreparationExport>(api(`/mobile/export/${id}/compter-annuler`), {}));
  }

  // Sortie par sachet : le carton ouvert n'est pas le bon (aucun sachet pris dedans)
  changerCarton(id: number): Promise<PreparationExport> {
    return firstValueFrom(this.http.post<PreparationExport>(api(`/mobile/export/${id}/changer-carton`), {}));
  }

  // Références en stock qui contiennent le texte tapé (saisie au clavier), avec la quantité disponible
  references(q: string): Promise<{ reference: string; type: string; disponible: number }[]> {
    return firstValueFrom(this.http.get<{ reference: string; type: string; disponible: number }[]>(api('/mobile/export/references'), { params: { q } }));
  }

  enCours(): Promise<PreparationExport | null> {
    return firstValueFrom(this.http.get<PreparationExport | null>(api('/mobile/export/en-cours')));
  }

  annuler(id: number): Promise<PreparationExport> {
    return firstValueFrom(this.http.post<PreparationExport>(api(`/mobile/export/${id}/annuler`), {}));
  }

  // emplacement null = produit pas encore rangé (aucune étiquette à scanner)
  scanner(id: number, emplacement: string | null, qr: string, saisieManuelle: boolean): Promise<ResultatControle> {
    return firstValueFrom(
      this.http.post<ResultatControle>(api(`/mobile/export/${id}/scan`), {
        uuid: nouvelUuid(),
        emplacement,
        sans_emplacement: emplacement === null,
        qr,
        saisie_manuelle: saisieManuelle,
      })
    );
  }
}

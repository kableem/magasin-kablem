import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { api } from './config';

type Operation = 'import' | 'export' | 'wip';
export interface EtiquetteLibre {
  import: string[];
  export: string[];
  wip: string[];
}

const CLE = 'kablem.regles';

// Règles de la page « Règles » du web (administrateur) utiles au téléphone : étiquette non unique par opération et
// famille. Gardées sur le téléphone : elles servent aussi sans réseau (scans gardés en attente du Wi-Fi).
@Injectable({ providedIn: 'root' })
export class ReglesService {
  private http = inject(HttpClient);
  readonly etiquetteLibreParOperation = signal<EtiquetteLibre>(this.lues());

  private lues(): EtiquetteLibre {
    try {
      const r = JSON.parse(localStorage.getItem(CLE) ?? 'null');
      if (r?.import && r?.export && r?.wip) return r;
    } catch {
      // rien de gardé : étiquette unique partout
    }
    return { import: [], export: [], wip: [] };
  }

  // Relues au serveur (à l'ouverture des écrans) ; sans réseau, les dernières connues restent
  async charger(): Promise<void> {
    try {
      const r = await firstValueFrom(this.http.get<{ etiquette_libre: EtiquetteLibre }>(api('/mobile/regles')));
      this.etiquetteLibreParOperation.set(r.etiquette_libre);
      localStorage.setItem(CLE, JSON.stringify(r.etiquette_libre));
    } catch {
      // pas de réseau : on garde les règles connues
    }
  }

  // L'étiquette unique est-elle désactivée pour cette opération et cette famille ?
  etiquetteLibre(operation: Operation, famille: string | null): boolean {
    return !!famille && this.etiquetteLibreParOperation()[operation].includes(famille);
  }
}

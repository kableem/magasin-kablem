import { Component } from '@angular/core';
import { IonApp, IonRouterOutlet } from '@ionic/angular/standalone';
import { AlerteDemandesComponent } from './composants/alerte-demandes.component';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  imports: [IonApp, IonRouterOutlet, AlerteDemandesComponent],
})
export class AppComponent {
  constructor() {}
}

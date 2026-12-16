//TODO ne prend pas en compte les traductions

    import { LeafletMap, TileLayer, Control, Marker, Circle, DomUtil, DomEvent } from 'leaflet';
//import { Control, DomUtil } from 'leaflet';

export class CursorCoordinatesControl extends Control {
  // Remplace l'ancien objet "options" de Leaflet 1.x
  static defaultOptions = {
    position: 'bottomleft',
    decimals: 5,
    separator: ' | ',
    emptyText: 'Survolez la carte'
  };

  constructor(options) {
    super(options);
    // On lie les méthodes au contexte de la classe pour pouvoir retirer les écouteurs proprement
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerOut = this._onPointerOut.bind(this);
  }

  onAdd(map) {
    // Création du conteneur avec les classes CSS natives de Leaflet
    this._container = DomUtil.create('div', 'leaflet-control leaflet-bar cursor-coords-control');
    this._container.style.backgroundColor = 'rgba(255, 255, 255, 0.9)';
    this._container.style.padding = '4px 8px';
    this._container.style.fontFamily = 'monospace';
    this._container.style.fontSize = '12px';
    this._container.textContent = this.options.emptyText;

    // Leaflet 2.0 utilise les Pointer Events (gère souris, stylet et tactile)
    map.on('pointermove', this._onPointerMove);
    map.on('pointerout', this._onPointerOut);

    return this._container;
  }

  onRemove(map) {
    // Nettoyage obligatoire des événements à la suppression du contrôle
    map.off('pointermove', this._onPointerMove);
    map.off('pointerout', this._onPointerOut);
  }

  _onPointerMove(e) {
    if (!e.latlng) return;
    const { decimals, separator } = this.options;
    const lat = e.latlng.lat.toFixed(decimals);
    const lng = e.latlng.lng.toFixed(decimals);
    
    this._container.textContent = `Lat: ${lat}${separator}Lng: ${lng}`;
  }

  _onPointerOut() {
    this._container.textContent = this.options.emptyText;
  }
}

    /**
     * Module GPS dérivé de la classe Control de Leaflet 2.0
     */
 export   class GpsControl extends Control {
      static defaultOptions = {
        position: 'topleft',
        maxZoom: 16,
        watch: false, // Mettre à true pour un suivi en temps réel (watchPosition)
        enableHighAccuracy: true
      };

      constructor(options) {
        super(options);
        this._marker = null;
        this._accuracyCircle = null;
        this._watchId = null;
        this._isTracking = false;
      }

      onAdd(map) {
        this._map = map;

        // Création du conteneur HTML du contrôle
        this._container = DomUtil.create('div', 'leaflet-control-gps leaflet-bar');
        this._button = DomUtil.create('button', '', this._container);
        this._button.type = 'button';
        this._button.title = 'Me localiser';
        this._button.setAttribute('aria-label', 'Me localiser');
        this._button.innerHTML = '📍';

        // Empêche la propagation des clics/zooms vers la carte
        DomEvent.disableClickPropagation(this._container);
        DomEvent.on(this._button, 'click', this._toggleLocation, this);

        return this._container;
      }

      onRemove(map) {
        this._stopTracking();
        DomEvent.off(this._button, 'click', this._toggleLocation, this);
        this._clearLayers();
      }

      _toggleLocation() {
        if (this._isTracking) {
          this._stopTracking();
          this._clearLayers();
        } else {
          this._startTracking();
        }
      }

      _startTracking() {
        if (!('geolocation' in navigator)) {
          alert("La géolocalisation n'est pas supportée par votre navigateur.");
          return;
        }

        this._isTracking = true;
        this._button.classList.add('loading');

        const geoOptions = {
          enableHighAccuracy: this.options.enableHighAccuracy,
          timeout: 10000,
          maximumAge: 0
        };

        if (this.options.watch) {
          this._watchId = navigator.geolocation.watchPosition(
            (pos) => this._onLocationSuccess(pos),
            (err) => this._onLocationError(err),
            geoOptions
          );
        } else {
          navigator.geolocation.getCurrentPosition(
            (pos) => this._onLocationSuccess(pos),
            (err) => this._onLocationError(err),
            geoOptions
          );
        }
      }

      _stopTracking() {
        if (this._watchId !== null) {
          navigator.geolocation.clearWatch(this._watchId);
          this._watchId = null;
        }
        this._isTracking = false;
        this._button.classList.remove('active', 'loading');
      }

      _onLocationSuccess(position) {
        this._button.classList.remove('loading');
        this._button.classList.add('active');

        const { latitude, longitude, accuracy } = position.coords;
        const latlng = [latitude, longitude];

        // Mise à jour ou création du marqueur
        if (!this._marker) {
          this._marker = new Marker(latlng)
            .addTo(this._map)
            .bindPopup(`Vous êtes ici (précision : ~${Math.round(accuracy)} m)`);
        } else {
          this._marker.setLatLng(latlng);
          this._marker.getPopup().setContent(`Vous êtes ici (précision : ~${Math.round(accuracy)} m)`);
        }

        // Mise à jour ou création du cercle de précision
        if (!this._accuracyCircle) {
          this._accuracyCircle = new Circle(latlng, {
            radius: accuracy,
            color: '#0284c7',
            fillColor: '#38bdf8',
            fillOpacity: 0.2,
            weight: 1
          }).addTo(this._map);
        } else {
          this._accuracyCircle.setLatLng(latlng);
          this._accuracyCircle.setRadius(accuracy);
        }

        // Centrage fluide de la carte
        this._map.flyTo(latlng, Math.min(this.options.maxZoom, this._map.getMaxZoom()));
        this._marker.openPopup();

        // Si le mode suivi continu n'est pas activé, on réinitialise l'état actif au clic suivant
        if (!this.options.watch) {
          this._isTracking = false;
        }
      }

      _onLocationError(error) {
        this._stopTracking();
        const messages = {
          1: "Permission de géolocalisation refusée.",
          2: "Position indisponible.",
          3: "Délai d'attente dépassé pour obtenir la position."
        };
        alert(messages[error.code] || "Erreur de géolocalisation.");
      }

      _clearLayers() {
        if (this._marker) {
          this._marker.remove();
          this._marker = null;
        }
        if (this._accuracyCircle) {
          this._accuracyCircle.remove();
          this._accuracyCircle = null;
        }
      }
    }


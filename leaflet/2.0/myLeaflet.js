//TODO ne prend pas en compte les traductions
import * as L from 'leaflet';
import * as MarkerCluster from 'markercluster';

export class CursorCoordinatesControl extends L.Control {
  //TODO ne rien afficher qnd le curseur est out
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
    this._container = L.DomUtil.create('div', 'leaflet-control leaflet-bar cursor-coords-control');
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
    const {
      decimals,
      separator
    } = this.options;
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
export class GpsControl extends L.Control {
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
    this._container = L.DomUtil.create('div', 'leaflet-control-gps leaflet-bar');
    this._button = L.DomUtil.create('button', '', this._container);
    this._button.type = 'button';
    this._button.title = 'Me localiser';
    this._button.setAttribute('aria-label', 'Me localiser');
    this._button.innerHTML = '📍';

    // Empêche la propagation des clics/zooms vers la carte
    L.DomEvent.disableClickPropagation(this._container);
    L.DomEvent.on(this._button, 'click', this._toggleLocation, this);

    return this._container;
  }

  onRemove() {
    this._stopTracking();
    L.DomEvent.off(this._button, 'click', this._toggleLocation, this);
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

    const {
      latitude,
      longitude,
      accuracy
    } = position.coords;
    const latlng = [latitude, longitude];

    // Mise à jour ou création du marqueur
    if (this._marker) {
      this._marker.setLatLng(latlng);
      this._marker.getPopup().setContent(`Vous êtes ici (précision : ~${Math.round(accuracy)} m)`);
    } else {
      this._marker = new L.Marker(latlng)
        .addTo(this._map)
        .bindPopup(`Vous êtes ici (précision : ~${Math.round(accuracy)} m)`);
    }

    // Mise à jour ou création du cercle de précision
    if (this._accuracyCircle) {
      this._accuracyCircle.setLatLng(latlng);
      this._accuracyCircle.setRadius(accuracy);
    } else {
      this._accuracyCircle = new L.Circle(latlng, {
        radius: accuracy,
        color: '#0284c7',
        fillColor: '#38bdf8',
        fillOpacity: 0.2,
        weight: 1
      }).addTo(this._map);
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

// 2. Initialize MarkerClusterGroup v2.0
export function mcg(map) {
  const clusterGroup = new MarkerCluster.MarkerClusterGroup({
    chunkedLoading: true,
    maxClusterRadius: 50,
  });
  map.addLayer(clusterGroup);

  let abortController = null;
  let debounceTimer = null;

  // 3. Fetch only points inside the current map bounding box
  async function loadRefugesInBbox() {
    // Cancel any previous in-flight request when the user pans/zooms again
    if (abortController) {
      abortController.abort();
    }
    abortController = new AbortController();

    // Convert Leaflet bounds to Refuges.info format: west,south,east,north
    const bounds = map.getBounds();
    const bbox = [
      bounds.getWest().toFixed(5),
      bounds.getSouth().toFixed(5),
      bounds.getEast().toFixed(5),
      bounds.getNorth().toFixed(5)
    ].join(',');

    const url = new URL('https://www.refuges.info/api/bbox');
    url.searchParams.set('bbox', bbox);
    url.searchParams.set('format', 'geojson');
    url.searchParams.set('detail', 'simple');
    url.searchParams.set('nb_points', 'all');

    try {
      const response = await fetch(url, {
        signal: abortController.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const geojson = await response.json();

      const geoJsonLayer = new L.GeoJSON(geojson, {
        onEachFeature: (feature, layer) => {
          const p = feature.properties || {};
          const name = p.nom || 'Point sans nom';
          const type = p.type?.valeur || '';
          const alt = p.coord?.alt ? `${p.coord.alt} m` : '';
          const places = p.places?.valeur !== null ? `<br>Places : ${p.places.valeur}` : '';
          const link = p.lien ?
            `<br><a href="${p.lien}" target="_blank" rel="noopener">Voir la fiche</a>` :
            '';

          layer.bindPopup(`<strong>${name}</strong><br>${type} ${alt ? `(${alt})` : ''}${places}${link}`);
        }
      });

      // Replace markers with those strictly inside the current viewport
      clusterGroup.clearLayers();
      clusterGroup.addLayer(geoJsonLayer);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Erreur API Refuges.info :', err);
      }
    }
  }

  // Debounce moveend events (300 ms) so rapid zooming doesn't spam the API
  function scheduleBboxReload() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(loadRefugesInBbox, 300);
  }

  loadRefugesInBbox();
  map.on('moveend', scheduleBboxReload);
}
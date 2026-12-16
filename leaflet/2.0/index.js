import { LeafletMap, TileLayer, Marker,FullscreenControl } from 'leaflet';
    import {CursorCoordinatesControl, GpsControl } from 'myLeaflet';

    const map = new LeafletMap('map').setView([48.8566, 2.3522], 13);

    new TileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    new FullscreenControl({ position: 'topleft' }).addTo(map);
    
     new CursorCoordinatesControl( ).addTo(map);
    
    new GpsControl({
      position: 'topleft',
      watch: true // Passez à false pour une localisation ponctuelle au clic
    }).addTo(map);

import * as L from 'leaflet';
import * as M from 'myLeaflet';

const map = new L.LeafletMap('map').setView([48.8566, 2.3522], 13);

new L.TileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap'
}).addTo(map);

new L.FullscreenControl({
  position: 'topleft'
}).addTo(map);

new M.CursorCoordinatesControl().addTo(map);

new M.GpsControl({
  position: 'topleft',
  watch: true // Passez à false pour une localisation ponctuelle au clic
}).addTo(map);

M.mcg(map);
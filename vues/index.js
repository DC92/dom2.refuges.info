//DCMM enlever les eslint
//DCMM enlever //BEST remove *ElementChild
//DCMM voir autres //TODO //BEST
/**********************
 * CARTE ET CONTROLES *
 **********************/
const map = L.map('carte-accueil');

controlesComuns(map).forEach((control) => control.addTo(map)); // Autres controles

/*******************
 * COUCHES DE FOND *
 *******************/
const tileLayers = couchesDeFond(<?=json_encode($config_wri['mapKeys'])?>),
  fondDecarteActif = tileLayers[decodeURI(positionStorageArray[3])] || // Dernière couche affichée
  Object.values(tileLayers)[0]; // Par défaut, première couche déclarée

fondDecarteActif.addTo(map);

// Sélecteur de couches de fond
new ControlLayersPernament(
  tileLayers, {
    '<?=_("Itinéraires")?>': coucheItineraires,
    //DCMM pas mémorisé
  },
).addTo(map);

// Enregistre la position et la couche de base courantes
positionStorageControl(map);

/********************************************
 * POSITION DE LA CARTE ET POLYGONE AFFICHÉ *
 ********************************************/
const polygoneAAfficher = <?=json_encode($vue->polygone ?? null)?>;

if (polygoneAAfficher) {
  // Dessine le contour du polygone et centre la carte dessus
  const polygonLayer = JSON.parse(polygoneAAfficher.geometrie_geojson),
    massifLayer = L.polygon(
      flipLonLatRecursive(polygonLayer.coordinates), {
        fill: false,
      });

  massifLayer.addTo(map);
  map.fitBounds(massifLayer.getBounds());
} else
  // Place la carte au dernier emplacement visualisé
  //TODO mettre dans un vrai contrôle mieux formalisé
  map.setView(
    [positionStorageArray[1], positionStorageArray[2]],
    positionStorageArray[0],
  );

/************************
 * COUCHES VECTORIELLES *
 ************************/
// CAS DE LA CARTE D'UNE ZONE (/nav/id_de_zone)
if (polygoneAAfficher && polygoneAAfficher.id_polygone_type === 11) {
  new CouchePolygonesWri(
    'https://<?=$_SERVER["SERVER_NAME"]?>', {
      'type_polygon': 1, // Les polygones de massifs
      intersection: polygoneAAfficher.id_polygone, // Les massifs concernés
      version: <?=$vue->version_features?>,
    }, { // On affiche les massifs
      labels: true,
      clic: true,
      featureStyle: {
        fillOpacity: 0.5, // Un peu plus visibles que sur les autres cartes car il n'y a que ça
      },
    }).addTo(map);
  //TODO recadrer le <div> carte toujours sur la largeur de la page ou mettre quelque chose à gauche
}

// CARTE NORMALE (/) OU PAGE D'UN MASSIF (/nav/id_de_massif)
else {
  // Restaure l'affichage minimum des points du massif
  if (polygoneAAfficher && polygoneAAfficher.id_polygone_type === 1)
    sessionStorage.points = typesPointsParDefaut;

  // Sélecteur de couches overlays
  addControlOverlays(map, {
    //DCMM /nav/massif les points ne cliquent pas / les massifs et régions ne dervraient pas cliquer
    // Liste des couches
    
    ...couchesOverpass({
      'OSM <?=_("hôtel")?>': 'hotel:["tourism"~"hotel|guest_house|chalet|hostel|apartment"]',
      'OSM <?=_("camping")?>': 'camping:["tourism"="camp_site"]',
      'OSM <?=_("point d\'eau")?>': 'point d\'eau:["natural"="spring"]({{bbox}});nwr["amenity"="drinking_water"]',
      'OSM <?=_("ravitaillement")?>': 'ravitaillement:["shop"~"supermarket|convenience"]',
      'OSM <?=_("parking")?>': 'parking:["amenity"="parking"]["access"!="private"]',
      'OSM <?=_("bus")?>': 'bus:["highway"="bus_stop"]',
    }, {
      overpassApi: '<?=$config_wri["mapKeys"]["overpass"]??""?>',
      iconApi: 'https://<?=$_SERVER["SERVER_NAME"]?>/images/icones/',
    }),
    
    /*
    points: <?=json_encode($types_points)?>, //DCMM BUG n'est pas persistant dans les choix
    polygones: <?=json_encode($types_polygones)?>,
    <?php if(empty($vue->polygone)) {?> // Pour la carte d'accueil uniquement
    overpass: couchesOverpass({
      //TODO employer un codage moins bidouille !
      'hôtel': '["tourism"~"hotel|guest_house|chalet|hostel|apartment"]',
      '': '["tourism"="camp_site"]',
      '': '["natural"="spring"]({{bbox}});nwr["amenity"="drinking_water"]',
      '': '["shop"~"supermarket|convenience"]',
      '': '["amenity"="parking"]["access"!="private"]',
      '': '["highway"="bus_stop"]',
    }, {
      overpassApi: '<?=$config_wri["mapKeys"]["overpass"]??""?>',
      iconApi: 'https://<?=$_SERVER["SERVER_NAME"]?>/images/icones/',
    }),
    <?php } ?>
    */
  }, {
    serveurAPI: 'https://<?=$_SERVER["SERVER_NAME"]?>',
    version: <?=$vue->version_features?>,
    labels: true,
    clic: true,
    idPolygoneFiltre: polygoneAAfficher ? polygoneAAfficher.id_polygone : 0,
    // Externalise le sélecteur
    externalContainer: {
      containerElId: 'conteneur-selecteur-points',
      minWindowWidth: 800,
    },
  }, );
}

/*****************
 * LIEN D'EXPORT *
 *****************/
//TODO remonter dans myLeaflet ??
const exportCarteEl = document.getElementById('export-carte');

// Mise à jour du bouton "exporter" quand la sélection change
map.on('layeradd moveend', (evt) => {
  const map = evt.target,
    bne = map.getBounds()._northEast,
    bsw = map.getBounds()._southWest,
    fc = (coord) => Math.floor(coord * 10000) / 10000,
    cc = (coord) => Math.ceil(coord * 10000) / 10000;

  if (exportCarteEl) {
    exportCarteEl.children[1].href = '/api/bbox' + //BEST remove *ElementChild
      '?type_points=' + sessionStorage.points +
      '&nb_points=all' +
      (polygoneAAfficher ? '&massif=' + polygoneAAfficher.id_polygone : '') +
      '&bbox=' + fc(bsw.lng) + ',' + fc(bsw.lat) + ',' + cc(bne.lng) + ',' + cc(bne.lat) +
      '&format=' + exportCarteEl.firstElementChild.value; //BEST remove *ElementChild

    // Affiche seulement quand il y a quelque chose à exporter
    exportCarteEl.style.display = sessionStorage.points ? 'block' : 'none';
  }
});

// Réponse au bouton "exporter"
/* eslint-disable-next-line no-unused-vars */
function copyExportLink() {
  //TODO BUG affiche les ""
  //TODO traiter les pages /nav massifs dans le lien export (critère polygone intersect)
  if (exportCarteEl)
    navigator.clipboard.writeText(exportCarteEl.lastChild.href) //BEST remove *ElementChild
    .then(() => alert('<?=json_encode(_("Lien copié dans le presse-papier"))?> :\n\n' +
      exportCarteEl.lastChild.href)); //DCMM BUG undefined
  //BEST remove *ElementChild
}
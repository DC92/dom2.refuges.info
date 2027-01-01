<?php
/********************************************
 * Flux de tuiles vectorielles (MVT / .pbf) des points de la base
 *
 *   /api/tms/tilejson.json       descripteur TileJSON (métadonnées + style des points et clusters)
 *   /api/tms/{z}/{x}/{y}.pbf     tuile vectorielle, schéma TMS (y depuis le sud)
 *
 * Géométries : points (type MVT POINT), extent 4096, projection Web Mercator.
 * Propriétés : jeu « icone » (id, nom, icone, type, type_id, alt), calculées
 * par infos_points() et choix_icone() comme pour /api/bbox?format=geojson.
 *
 * Clusterisation : les points trop serrés dans un même périmètre sont regroupés
 * en un seul feature (cluster = true, point_count = nombre de points, nom = « N points »,
 * icone = cluster_nN, type = 'cluster', type_id = 0). Le périmètre est un rayon
 * exprimé en unités de la tuile (extent 4096), donc constant à l'écran quelle que
 * soit l'échelle ; il se traduit en distance terrain d'autant plus petite que le zoom
 * est élevé, si bien que les clusters se dissolvent naturellement en zoomant.
 * Paramètres optionnels :
 *   cluster_rayon  rayon en unités MVT (défaut 240, 0 pour désactiver, max 256)
 *   cluster_min    nombre minimal de points dans le périmètre pour former un cluster (défaut 2)
 ********************************************/

include_once("point.php");
include_once("entetes_http.php");

const TUILLES_EXTENT = 4096;
const TUILLES_ZOOM_MAX = 14;
const TUILLES_TAILLE = 2048;
const TUILLES_COUCHE = 'points';
const TUILLES_SOURCE = 'refuges';
const TUILLES_ICONE_TAILLE = 24;
const TUILLES_DECOLLAGE_RAYON = 16; // rayon du cercle de séparation des points colocalisés (unités MVT)
const TUILLES_LAT_MAX = 85.0511287798066;
const TUILLES_CLUSTER_RAYON = 240;
const TUILLES_CLUSTER_MIN = 2;
const TUILLES_CLUSTER_RAYON_MAX = 256;
const TUILLES_CACHE = 3600; // durée du cache HTTP par défaut (paramètre cache)
const TUILLES_TYPES_POINTS = ['cabane', 'refuge', 'gite', 'abri_naturel', 'grotte', 'pt_eau', 'pt_passage', 'batiment_a_explorer'];
const TUILLES_TYPES_POINTS_ID = [7, 10, 9, 29, 29, 23, 3, 28];

/** Filtre type_points : ids ou noms séparés par des virgules, comme /api/bbox */
function tuiles_type_points($brut)
{
  if ($brut === '' || $brut === 'all')
    return '';
  $valides = [];
  foreach (explode(',', (string)$brut) as $t)
  {
    $t = trim($t);
    if (in_array($t, TUILLES_TYPES_POINTS) || in_array($t, TUILLES_TYPES_POINTS_ID))
      $valides[] = $t;
  }
  return str_replace(TUILLES_TYPES_POINTS, TUILLES_TYPES_POINTS_ID, implode(',', $valides));
}

/** Filtre massif : ids numériques de polygones séparés par des virgules, comme /api/bbox */
function tuiles_massif($brut)
{
  $ids = [];
  foreach (explode(',', (string)$brut) as $id)
  {
    $id = trim($id);
    if (ctype_digit($id))
      $ids[] = $id;
  }
  return implode(',', $ids);
}

function tuiles_erreur($code, $message)
{
  http_response_code($code);
  header('Content-Type: text/plain; charset=UTF-8');
  headers_cors_par_default();
  echo $message."\n";
  exit(0);
}

/** Encode un entier non négatif en varint protobuf */
function tuiles_varint($v)
{
  $sortie = '';
  while ($v >= 0x80)
  {
    $sortie .= chr(($v & 0x7F) | 0x80);
    $v >>= 7;
  }
  return $sortie.chr($v);
}

/** Zigzag (sint) protobuf : -1 -> 1, 1 -> 2, -2 -> 3 ... */
function tuiles_zigzag($v)
{
  return ($v << 1) ^ ($v >> 63);
}

function tuiles_champ_varint($champ, $v)
{
  return tuiles_varint(($champ << 3) | 0).tuiles_varint($v);
}

function tuiles_champ_octets($champ, $octets)
{
  return tuiles_varint(($champ << 3) | 2).tuiles_varint(strlen($octets)).$octets;
}

/** Valeur MVT : string_value (1), sint_value (6) ou bool_value (7) */
function tuiles_valeur($valeur)
{
  if (is_bool($valeur))
    return tuiles_champ_varint(7, $valeur ? 1 : 0);
  if (is_int($valeur) || is_float($valeur))
    return tuiles_champ_varint(6, tuiles_zigzag((int)$valeur));
  return tuiles_champ_octets(1, (string)$valeur);
}

/** Coordonnée normalisée Web Mercator dans [0,1] */
function tuiles_mercator_x($lon)
{
  return ($lon + 180) / 360;
}

function tuiles_mercator_y($lat)
{
  $lat = max(-TUILLES_LAT_MAX, min(TUILLES_LAT_MAX, $lat));
  $rad = deg2rad($lat);
  return (1 - log(tan($rad) + 1 / cos($rad)) / M_PI) / 2;
}

/** Inverse de tuiles_mercator_y : latitude depuis la coordonnée Web Mercator */
function tuiles_mercator_lat($my)
{
  return rad2deg(atan(sinh(M_PI * (1 - 2 * $my))));
}

function tuiles_index_cle(&$cles, $texte)
{
  if (!array_key_exists($texte, $cles))
    $cles[$texte] = count($cles);
  return $cles[$texte];
}

function tuiles_index_valeur(&$valeurs, &$liste_valeurs, $v)
{
  $prefix = is_bool($v) ? 'b:' : (is_int($v) || is_float($v) ? 'n:' : 's:');
  $cle = $prefix.$v;
  if (!array_key_exists($cle, $valeurs))
  {
    $valeurs[$cle] = count($liste_valeurs);
    $liste_valeurs[] = tuiles_champ_octets(4, tuiles_valeur($v));
  }
  return $valeurs[$cle];
}

/**
 * Regroupe par proximité les points d'une tuile (algorithme glouton déterministe).
 * Les points sont fournis dans l'ordre de id_point, guaranteeing un résultat stable.
 * Retourne [clusters, isoles], chaque cluster contenant centre et membres.
 */
function tuiles_clusteriser($coords, $rayon, $min)
{
  $clusters = [];
  $isoles = [];
  $utilises = [];

  foreach (array_keys($coords) as $i)
  {
    if (isset($utilises[$i]))
      continue;

    $utilises[$i] = true;
    $membres = [$i];
    $cx = $coords[$i][0];
    $cy = $coords[$i][1];

    // On agrandit le périmètre et on recentre jusqu'à stabilisation
    do
    {
      $ajoute = false;
      foreach ($coords as $j => $c)
      {
        if (isset($utilises[$j]))
          continue;
        if (hypot($c[0] - $cx, $c[1] - $cy) <= $rayon)
        {
          $utilises[$j] = true;
          $membres[] = $j;
          $n = count($membres);
          $cx += ($c[0] - $cx) / $n;
          $cy += ($c[1] - $cy) / $n;
          $ajoute = true;
        }
      }
    } while ($ajoute);

    if (count($membres) >= $min)
      $clusters[] = ['px' => $cx, 'py' => $cy, 'membres' => $membres];
    else
      foreach ($membres as $j)
        $isoles[] = $j;
  }

  return [$clusters, $isoles];
}

$segments = $controlleur->url_decoupee;

// Durée du cache HTTP : paramètre « cache » en secondes, 3600 par défaut
$cache = isset($_GET['cache']) && is_numeric($_GET['cache'])
  ? max(0, (int)$_GET['cache'])
  : TUILLES_CACHE;

// Filtres hérités de /api/bbox (types de points, massifs)
$ids_types_point = tuiles_type_points($_GET['type_points'] ?? '');
$ids_polygones = tuiles_massif($_GET['massif'] ?? '');

/****************************** DESCRIPTEUR TILEJSON ******************************/

if (($segments[2] ?? '') === 'tilejson.json' && ($segments[3] ?? '') === '')
{
  $schema = isset($_SERVER['HTTPS']) ? 'https' : 'http';
  header('Content-Type: application/json; charset=UTF-8');
  headers_cors_par_default();
  headers_cache_api($cache);
  $est_cluster = ['==', ['get', 'cluster'], true];
  $est_point = ['!=', ['get', 'cluster'], true];
  $source = TUILLES_SOURCE;
  $couche = TUILLES_COUCHE;

  // Propager dans l'URL des tuiles les paramètres qui filtrent leur contenu
  $query_tuiles = str_replace('%2C', ',', http_build_query(array_filter([
    'type_points' => $ids_types_point,
    'massif' => $ids_polygones,
    'cluster_rayon' => $_GET['cluster_rayon'] ?? null,
    'cluster_min' => $_GET['cluster_min'] ?? null,
    'cache' => $cache !== TUILLES_CACHE ? $cache : null,
  ], fn($v) => $v !== null && $v !== '')));
  $url_tuile = $schema.'://'.$config_wri['nom_hote'].'/api/tms/{z}/{x}/{y}.pbf'
    .($query_tuiles !== '' ? '?'.$query_tuiles : '');

  echo json_encode([
    'tilejson' => '2.2.0',
    'name' => 'Refuges.info — points',
    'description' => 'Refuges, cabanes, abris et points d\'eau de Refuges.info sous forme de tuiles vectorielles, avec regroupement en clusters aux faibles zooms.',
    'version' => '1.2.0',
    'scheme' => 'tms',
    'tiles' => [$url_tuile],
    'tms' => [$url_tuile],
    'tileSize' => TUILLES_TAILLE,
    'minzoom' => 0,
    'maxzoom' => TUILLES_ZOOM_MAX,
    'bounds' => [-180, -TUILLES_LAT_MAX, 180, TUILLES_LAT_MAX],
    'center' => [6, 45.5, 6],
    'attribution' => $config_wri['copyright_API'] ?? '',
    'vector_layers' => [[
      'id' => TUILLES_COUCHE,
      'minzoom' => 0,
      'maxzoom' => TUILLES_ZOOM_MAX,
      'fields' => [
        'id' => 'Identifiant du point (ou identifiant virtuel pour un cluster)',
        'nom' => 'Nom du point (ou « N points » pour un cluster)',
        'icone' => 'Nom de l\'icône (cf. choix_icone, cluster_nN pour un cluster)',
        'type' => 'Nom du type de point (ou « cluster »)',
        'type_id' => 'Identifiant numérique du type de point (0 pour un cluster)',
        'alt' => 'Altitude en mètres',
        'cluster' => 'Booléen : vrai si le feature regroupe plusieurs points',
        'point_count' => 'Nombre de points regroupés dans le cluster',
      ],
    ]],
    // Style MapLibre GL : icônes des points et rendu des clusters
    // (les couches utilisent le source id « refuges » et la source-layer « points »)
    'style' => [
      'glyphs' => 'https://fonts.openmaptiles.org/{fontstack}/{range}.pbf',
      'icones' => [
        'url' => $schema.'://'.$config_wri['nom_hote'].'/images/icones/{icone}.svg',
        'taille' => TUILLES_ICONE_TAILLE,
      ],
      'layers' => [
        [
          'id' => 'points', 'type' => 'symbol', 'source' => $source, 'source-layer' => $couche,
          'filter' => $est_point,
          'layout' => [
            'icon-image' => ['get', 'icone'],
            'icon-size' => 1,
            'icon-allow-overlap' => true,
          ],
        ],
        [
          'id' => 'points-nom', 'type' => 'symbol', 'source' => $source, 'source-layer' => $couche,
          'filter' => $est_point, 'minzoom' => 12,
          'layout' => [
            'text-field' => ['get', 'nom'],
            'text-font' => ['Open Sans Regular'],
            'text-size' => 11,
            'text-offset' => [0, 1.2],
            'text-anchor' => 'top',
            'text-allow-overlap' => false,
          ],
          'paint' => [
            'text-color' => '#222',
            'text-halo-color' => '#fff',
            'text-halo-width' => 1.5,
          ],
        ],
        [
          'id' => 'clusters', 'type' => 'circle', 'source' => $source, 'source-layer' => $couche,
          'filter' => $est_cluster,
          'paint' => [
            'circle-radius' => ['interpolate', ['linear'], ['get', 'point_count'], 2, 7.15, 10, 10.4, 50, 14.3, 150, 19.5],
            'circle-color' => ['step', ['get', 'point_count'],
              '#60a5fa', 10, '#38bdf8', 50, '#2dd4bf', 200, '#34d399', 1000, '#4ade80'],
            'circle-opacity' => 0.95,
            'circle-stroke-color' => '#3f6f96',
            'circle-stroke-width' => 1.5,
          ],
        ],
        [
          'id' => 'clusters-nombre', 'type' => 'symbol', 'source' => $source, 'source-layer' => $couche,
          'filter' => $est_cluster,
          'layout' => [
            'text-field' => ['get', 'point_count'],
            'text-font' => ['Open Sans Regular'],
            'text-size' => ['interpolate', ['linear'], ['get', 'point_count'], 2, 11, 50, 14],
            'text-allow-overlap' => true,
          ],
          'paint' => ['text-color' => '#334155', 'text-halo-color' => '#fff', 'text-halo-width' => 1],
        ],
      ],
    ],
  ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit(0);
}

/****************************** COORDONNÉES DE LA TUILE ******************************/

// On ignore la chaîne de requête (?cluster_rayon=...&cluster_min=...) pour valider le chemin
$chemin = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH) ?: '';
$parts = explode('/', trim($chemin, '/'));
$z = $parts[2] ?? '';
$x = $parts[3] ?? '';
$y = $parts[4] ?? '';
if (!ctype_digit($z) || !ctype_digit($x) || !preg_match('/^(\d+)\.pbf$/', $y, $m) || count($parts) !== 5)
  tuiles_erreur(400, 'URL de tuile invalide : /api/tms/{z}/{x}/{y}.pbf');

$z = (int)$z;
$x = (int)$x;
$y = (int)$m[1];
$nb = 1 << $z;
if ($z > TUILLES_ZOOM_MAX || $x >= $nb || $y >= $nb)
  tuiles_erreur(404, 'Tuile inexistante');

// Paramètres de clusterisation (défauts : rayon 240 unités MVT, minimum 2 points)
$rayon = isset($_GET['cluster_rayon']) && is_numeric($_GET['cluster_rayon'])
  ? max(0, min(TUILLES_CLUSTER_RAYON_MAX, (int)$_GET['cluster_rayon']))
  : TUILLES_CLUSTER_RAYON;
$min_cluster = isset($_GET['cluster_min']) && is_numeric($_GET['cluster_min'])
  ? max(2, min(50, (int)$_GET['cluster_min']))
  : TUILLES_CLUSTER_MIN;

$y_xyz = $nb - 1 - $y; // TMS (y depuis le sud) -> XYZ (y depuis le nord)
$ouest = $x / $nb * 360 - 180;
$est = ($x + 1) / $nb * 360 - 180;
$nord = rad2deg(atan(sinh(M_PI * (1 - 2 * $y_xyz / $nb))));
$sud = rad2deg(atan(sinh(M_PI * (1 - 2 * ($y_xyz + 1) / $nb))));

// Marge de requête : une petite marge fixe, plus le rayon de cluster pour que les
// groupes à cheval sur une couture de tuile aient le même contenu des deux côtés
$marge_x = ($est - $ouest) * 1e-6;
$marge_y = ($nord - $sud) * 1e-6;
if ($rayon > 0)
{
  $pad_merc = $rayon / (TUILLES_EXTENT * $nb);
  $marge_x = max($marge_x, $pad_merc * 360);
  $marge_y = max($marge_y, ($nord - tuiles_mercator_lat(max(0, tuiles_mercator_y($nord) - $pad_merc))));
}

$params = new stdClass();
$params->geometrie = sprintf('ST_MakeEnvelope(%s, %s, %s, %s, 4326)',
  $ouest - $marge_x, $sud - $marge_y, $est + $marge_x, $nord + $marge_y);
$params->pas_les_points_caches = 1;
$params->ordre = 'points.id_point';
if ($ids_types_point !== '')
  $params->ids_types_point = $ids_types_point;
if ($ids_polygones !== '')
  $params->ids_polygones = $ids_polygones;

$points = infos_points($params);
if (!empty($points->erreur))
  tuiles_erreur(500, 'Erreur lors de la lecture des points');

/****************************** ENCODAGE MVT ******************************/

// Coordonnées des points dans le repère de la tuile (peuvent dépasser [0,4096[ à cause de la marge)
$coords = [];
foreach ($points as $p)
{
  $coords[] = [
    (tuiles_mercator_x((float)$p->longitude) * $nb - $x) * TUILLES_EXTENT,
    (tuiles_mercator_y((float)$p->latitude) * $nb - $y_xyz) * TUILLES_EXTENT,
    $p,
  ];
}

// Pas de cluster au zoom le plus fin : on affiche tous les points individuellement
if ($z >= TUILLES_ZOOM_MAX)
  $rayon = 0;

$groupes = $rayon > 0 ? tuiles_clusteriser($coords, $rayon, $min_cluster) : [[], array_keys($coords)];
[$clusters, $isoles] = $groupes;

// Quand la clusterisation est inactive, écarter les points strictement colocalisés
// (même position entière dans la tuile) en cercle autour de la position réelle.
if ($rayon == 0 && !empty($isoles))
{
  $par_position = [];
  foreach ($isoles as $j)
  {
    $cle = (int)round($coords[$j][0]).':'.(int)round($coords[$j][1]);
    $par_position[$cle][] = $j;
  }
  foreach ($par_position as $groupe)
  {
    $n = count($groupe);
    if ($n < 2)
      continue;
    $cx = $coords[$groupe[0]][0];
    $cy = $coords[$groupe[0]][1];
    foreach ($groupe as $k => $j)
    {
      $angle = 2 * M_PI * $k / $n;
      $coords[$j][0] = $cx + TUILLES_DECOLLAGE_RAYON * cos($angle);
      $coords[$j][1] = $cy + TUILLES_DECOLLAGE_RAYON * sin($angle);
    }
  }
}

$cles = [];
$valeurs = [];
$liste_valeurs = [];
$features = '';
$id_cluster = 2000000000;

/** Ajoute un feature POINT au layer MVT */
function tuiles_ajouter_feature(&$features, &$cles, &$valeurs, &$liste_valeurs, $id, $attributs, $px, $py)
{
  $px = max(0, min(TUILLES_EXTENT - 1, (int)round($px)));
  $py = max(0, min(TUILLES_EXTENT - 1, (int)round($py)));

  $tags = [];
  foreach ($attributs as $nom => $v)
  {
    $tags[] = tuiles_varint(tuiles_index_cle($cles, $nom));
    $tags[] = tuiles_varint(tuiles_index_valeur($valeurs, $liste_valeurs, $v));
  }

  // MoveTo (command 1, count 1) = 9, puis décalages en zigzag depuis l'origine du feature
  $geometrie = tuiles_varint(9).tuiles_varint(tuiles_zigzag($px)).tuiles_varint(tuiles_zigzag($py));

  $feature = tuiles_champ_varint(1, $id)                 // id
           . tuiles_champ_octets(2, implode('', $tags))  // tags (packed)
           . tuiles_champ_varint(3, 1)                   // type = POINT
           . tuiles_champ_octets(4, $geometrie);         // geometry (packed)
  $features .= tuiles_champ_octets(2, $feature);
}

// Clusters d'abord, puis points isolés (dessinés par-dessus les clusters)
foreach ($clusters as $g)
{
  $nb_points = count($g['membres']);
  if ($g['px'] < 0 || $g['px'] >= TUILLES_EXTENT || $g['py'] < 0 || $g['py'] >= TUILLES_EXTENT)
    continue;
  $id_min = min(array_map(fn($j) => (int)$coords[$j][2]->properties->id, $g['membres']));
  tuiles_ajouter_feature($features, $cles, $valeurs, $liste_valeurs,
    $id_cluster++,
    [
      'id' => $id_min,
      'nom' => $nb_points.' points',
      'icone' => 'cluster_n'.$nb_points,
      'type' => 'cluster',
      'type_id' => 0,
      'cluster' => true,
      'point_count' => $nb_points,
    ],
    $g['px'], $g['py']);
}

foreach ($isoles as $j)
{
  $p = $coords[$j][2];
  $prop = $p->properties;
  $attributs = [
    'id' => (int)$prop->id,
    'nom' => (string)$prop->nom,
    'icone' => (string)$prop->type['icone'],
    'type' => (string)$prop->type['valeur'],
    'type_id' => (int)$prop->type['id'],
  ];
  if (isset($prop->coord['alt']) && $prop->coord['alt'] !== null)
    $attributs['alt'] = (int)$prop->coord['alt'];

  tuiles_ajouter_feature($features, $cles, $valeurs, $liste_valeurs,
    $attributs['id'], $attributs, $coords[$j][0], $coords[$j][1]);
}

$cles_mvt = '';
foreach (array_keys($cles) as $nom)
  $cles_mvt .= tuiles_champ_octets(3, $nom);

$layer = tuiles_champ_varint(15, 2)          // version = 2
       . tuiles_champ_octets(1, TUILLES_COUCHE)
       . $features
       . $cles_mvt
       . implode('', $liste_valeurs)
       . tuiles_champ_varint(5, TUILLES_EXTENT);
$tuile = tuiles_champ_octets(3, $layer);

headers_cors_par_default();
headers_cache_api($cache);
header('Content-Type: application/vnd.mapbox-vector-tile');
header('Content-Length: '.strlen($tuile));
echo $tuile;

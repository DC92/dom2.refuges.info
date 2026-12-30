<?php
/********************************************
 * Flux de tuiles vectorielles (MVT / .pbf) des points de la base
 *
 *   /api/tiles/tilejson.json       descripteur TileJSON
 *   /api/tiles/{z}/{x}/{y}.pbf     tuile vectorielle, schéma TMS (y depuis le sud)
 *
 * Géométries : points (type MVT POINT), extent 4096, projection Web Mercator.
 * Propriétés : jeu « icone » (id, nom, icone, type, type_id, alt), calculées
 * par infos_points() et choix_icone() comme pour /api/bbox?format=geojson.
 ********************************************/

include_once("point.php");
include_once("entetes_http.php");

const TUILLES_EXTENT = 4096;
const TUILLES_ZOOM_MAX = 18;
const TUILLES_COUCHE = 'points';
const TUILLES_LAT_MAX = 85.0511287798066;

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

/** Valeur MVT : string_value (1) ou sint_value (6) */
function tuiles_valeur($valeur)
{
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

function tuiles_index_cle(&$cles, $texte)
{
  if (!array_key_exists($texte, $cles))
    $cles[$texte] = count($cles);
  return $cles[$texte];
}

function tuiles_index_valeur(&$valeurs, &$liste_valeurs, $v)
{
  $cle = (is_int($v) || is_float($v) ? 'n:' : 's:').$v;
  if (!array_key_exists($cle, $valeurs))
  {
    $valeurs[$cle] = count($liste_valeurs);
    $liste_valeurs[] = tuiles_champ_octets(4, tuiles_valeur($v));
  }
  return $valeurs[$cle];
}

$segments = $controlleur->url_decoupee;

/****************************** DESCRIPTEUR TILEJSON ******************************/

if (($segments[2] ?? '') === 'tilejson.json' && ($segments[3] ?? '') === '')
{
  $schema = isset($_SERVER['HTTPS']) ? 'https' : 'http';
  header('Content-Type: application/json; charset=UTF-8');
  headers_cors_par_default();
  headers_cache_api(3600);
  echo json_encode([
    'tilejson' => '2.2.0',
    'name' => 'Refuges.info — points',
    'description' => 'Refuges, cabanes, abris et points d\'eau de Refuges.info sous forme de tuiles vectorielles.',
    'version' => '1.0.0',
    'scheme' => 'tms',
    'tiles' => [$schema.'://'.$config_wri['nom_hote'].'/api/tiles/{z}/{x}/{y}.pbf'],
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
        'id' => 'Identifiant du point',
        'nom' => 'Nom du point',
        'icone' => 'Nom de l\'icône (cf. choix_icone)',
        'type' => 'Nom du type de point',
        'type_id' => 'Identifiant du type de point',
        'alt' => 'Altitude en mètres',
      ],
    ]],
  ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit(0);
}

/****************************** COORDONNÉES DE LA TUILE ******************************/

$z = $segments[2] ?? '';
$x = $segments[3] ?? '';
$y = $segments[4] ?? '';
if (!ctype_digit($z) || !ctype_digit($x) || !preg_match('/^(\d+)\.pbf$/', $y, $m) || ($segments[5] ?? '') !== '')
  tuiles_erreur(400, 'URL de tuile invalide : /api/tiles/{z}/{x}/{y}.pbf');

$z = (int)$z;
$x = (int)$x;
$y = (int)$m[1];
$nb = 1 << $z;
if ($z > TUILLES_ZOOM_MAX || $x >= $nb || $y >= $nb)
  tuiles_erreur(404, 'Tuile inexistante');

$y_xyz = $nb - 1 - $y; // TMS (y depuis le sud) -> XYZ (y depuis le nord)
$ouest = $x / $nb * 360 - 180;
$est = ($x + 1) / $nb * 360 - 180;
$nord = rad2deg(atan(sinh(M_PI * (1 - 2 * $y_xyz / $nb))));
$sud = rad2deg(atan(sinh(M_PI * (1 - 2 * ($y_xyz + 1) / $nb))));
// Marge minuscule pour ne pas perdre les points posés exactement sur une couture de tuile
$marge_x = ($est - $ouest) * 1e-6;
$marge_y = ($nord - $sud) * 1e-6;

$params = new stdClass();
$params->geometrie = sprintf('ST_MakeEnvelope(%s, %s, %s, %s, 4326)',
  $ouest - $marge_x, $sud - $marge_y, $est + $marge_x, $nord + $marge_y);
$params->pas_les_points_caches = 1;
$params->ordre = 'points.id_point';

$points = infos_points($params);
if (!empty($points->erreur))
  tuiles_erreur(500, 'Erreur lors de la lecture des points');

/****************************** ENCODAGE MVT ******************************/

$cles = [];
$valeurs = [];
$liste_valeurs = [];
$features = '';

foreach ($points as $p)
{
  $prop = $p->properties;
  $px = (tuiles_mercator_x((float)$p->longitude) * $nb - $x) * TUILLES_EXTENT;
  $py = (tuiles_mercator_y((float)$p->latitude) * $nb - $y_xyz) * TUILLES_EXTENT;
  $px = max(0, min(TUILLES_EXTENT - 1, (int)round($px)));
  $py = max(0, min(TUILLES_EXTENT - 1, (int)round($py)));

  $attributs = [
    'id' => (int)$prop->id,
    'nom' => (string)$prop->nom,
    'icone' => (string)$prop->type['icone'],
    'type' => (string)$prop->type['valeur'],
    'type_id' => (int)$prop->type['id'],
  ];
  if (isset($prop->coord['alt']) && $prop->coord['alt'] !== null)
    $attributs['alt'] = (int)$prop->coord['alt'];

  $tags = [];
  foreach ($attributs as $nom => $v)
  {
    $tags[] = tuiles_varint(tuiles_index_cle($cles, $nom));
    $tags[] = tuiles_varint(tuiles_index_valeur($valeurs, $liste_valeurs, $v));
  }

  // MoveTo (command 1, count 1) = 9, puis décalages en zigzag depuis l'origine du feature
  $geometrie = tuiles_varint(9).tuiles_varint(tuiles_zigzag($px)).tuiles_varint(tuiles_zigzag($py));

  $feature = tuiles_champ_varint(1, $attributs['id'])    // id
           . tuiles_champ_octets(2, implode('', $tags))  // tags (packed)
           . tuiles_champ_varint(3, 1)                   // type = POINT
           . tuiles_champ_octets(4, $geometrie);         // geometry (packed)
  $features .= tuiles_champ_octets(2, $feature);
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
headers_cache_api(3600);
header('Content-Type: application/vnd.mapbox-vector-tile');
header('Content-Length: '.strlen($tuile));
echo $tuile;

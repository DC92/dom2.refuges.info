/*************************************************
 * Service worker refuges.info : consultation hors réseau
 *
 * Stratégie « réseau puis cache » :
 * - en ligne, la réponse du réseau est servie et mise en cache ;
 * - hors réseau, la dernière version en cache est servie.
 *
 * Sont mises en cache :
 * - les ressources statiques (CSS, JS, images) et la page d'accueil, préchargées
 *   à l'installation, puis les ressources /vues, /leaflet, /images ;
 * - les pages publiques consultées (dont l'accueil dans toutes les langues)
 *   et les réponses de l'API de lecture, avec un nombre limité d'entrées ;
 * - les tuiles des fonds de carte déjà consultées, pour retrouver la carte
 *   hors réseau dans les zones où l'on est déjà allé.
 *
 * Ne sont jamais mises en cache les requêtes POST, les pages d'administration,
 * d'identification ou de modification du site, ni les pages de recherche,
 * formulaires et exports (/point_recherche, /point_formulaire_recherche,
 * /formulaire_exportations, /formulaire_rss_et_nouvelles) : hors réseau, elles
 * renvoient la page « hors réseau ».
 *
 * https://developer.mozilla.org/fr/docs/Web/Progressive_web_apps/Guides/Caching
 *************************************************/

const VERSION = 'v4';
const CACHE_APPLI = 'refuges.info-appli-' + VERSION;
const CACHE_PAGES = 'refuges.info-pages-' + VERSION;
const CACHE_TUILES = 'refuges.info-tuiles-' + VERSION;
const MAX_APPLI = 150;  // ressources statiques
const MAX_PAGES = 60;   // pages et réponses API
const MAX_TUILES = 400; // tuiles et images tierces

// Précharge la page d'accueil et les ressources (CSS, JS, images) qu'elle utilise
async function precherAccueil(cache) {
  const aMettre = ['/manifest.json', '/images/icones/icone-pwa-192.png', '/images/icones/favicon.svg'];

  try {
    const reponse = await fetch('/', { cache: 'no-cache' });
    if (reponse.ok) {
      await cache.put('/', reponse.clone());
      const html = await reponse.text();

      // Balises <link>, <script> et <img> pointant vers une ressource du site
      const balises = /<(?:link|script|img)\b[^>]*>/gi;
      const attribut = /\b(?:href|src)="(\/[^"#]*)"/i;
      for (const balise of html.match(balises) || []) {
        const trouve = balise.match(attribut);
        if (!trouve)
          continue;
        // Seules les ressources (pas les liens vers d'autres pages ni les API)
        const url = trouve[1].replace(/&amp;/g, '&');
        if (/^\/(?:vues|leaflet|images)\//.test(url) && !aMettre.includes(url))
          aMettre.push(url);
      }
    }
  } catch (erreur) {
    console.error('Préchargement de l\'accueil : ' + erreur);
  }

  const resultats = await Promise.allSettled(aMettre.map((url) => cache.add(url)));
  resultats
    .filter((r) => r.status === 'rejected')
    .forEach((r) => console.error('Préchargement hors réseau : ' + r.reason));
}

// Installation : précharge la page d'accueil et les fichiers de l'application
self.addEventListener('install', (evt) => {
  self.skipWaiting(); // nécessaire pour mettre en service les mises à jour du service worker

  evt.waitUntil(
    caches.open(CACHE_APPLI).then(precherAccueil)
  );
});

// Activation : supprime les anciens caches et prend le contrôle des pages ouvertes
self.addEventListener('activate', (evt) => {
  evt.waitUntil(
    caches.keys()
    .then((noms) => Promise.all(
      noms
      .filter((nom) => nom.startsWith('refuges.info') &&
        nom !== CACHE_APPLI && nom !== CACHE_PAGES && nom !== CACHE_TUILES)
      .map((nom) => caches.delete(nom))
    ))
    .then(() => self.clients.claim())
  );
});

// Retourne le cache dans lequel stocker une URL du site, ou null si non archivable
function nomCacheDu(chemin) {
  const langues = '(?:(?:en|it|es|de)/)?';

  if (chemin === '/manifest.json' || chemin === '/service-worker.js')
    return CACHE_APPLI;

  // Ressources statiques
  if (/^\/(?:vues|leaflet|images)\//.test(chemin))
    return CACHE_APPLI;

  // API de lecture
  if (/^\/api\//.test(chemin))
    return CACHE_PAGES;

  // Accueil, dans toutes les langues
  if (new RegExp('^/' + langues + '$').test(chemin))
    return CACHE_PAGES;

  // Pages publiques (recherches, formulaires et exports exclus : résultats trop variables)
  if (new RegExp('^/' + langues + '(?:nouvelles|nav|wiki|point/)/?').test(chemin))
    return CACHE_PAGES;

  // Forum en lecture seule
  if (/^\/forum\/(?:$|index\.php|viewforum\.php|viewtopic\.php)/.test(chemin))
    return CACHE_PAGES;

  return null;
}

// Réponse hors réseau toute simple pour une page non mise en cache
function pageHorsReseau() {
  return new Response(
    '<!doctype html><html lang="fr"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Refuges.info — hors réseau</title>' +
    '<body style="font-family:Verdana,Arial,sans-serif;margin:2em">' +
    '<h1>Refuges.info</h1>' +
    '<p>Cette page n\'est pas disponible hors réseau.</p>' +
    '<p><a href="/">Revenir à la page d\'accueil</a></p></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

// Mise en cache d'une réponse au fil de l'eau, avec éviction des entrées les plus anciennes
async function mettreEnCache(request, reponse, nomCache, maximum) {
  const clone = reponse.clone();

  try {
    const cache = await caches.open(nomCache);
    // Supprimer puis réinsérer pour que l'entrée devienne la plus récente
    await cache.delete(request);
    await cache.put(request, clone);

    const cles = await cache.keys();
    for (let i = 0; i < cles.length - maximum; i++)
      await cache.delete(cles[i]);
  } catch (erreur) {
    console.error('Mise en cache de ' + request.url + ' : ' + erreur);
  }
}

// Recherche d'une réponse en cache, avec un repli pour la page d'accueil
async function reponseCachee(request) {
  let cachee = await caches.match(request);
  if (cachee)
    return cachee;

  const chemin = new URL(request.url).pathname;

  if (request.mode === 'navigate') {
    // L'accueil peut être appelé avec des paramètres (ex. /?langue=en)
    if (/^\/(?:(?:en|it|es|de)\/?)?$/.test(chemin)) {
      cachee = await caches.match(request, { ignoreSearch: true });
      if (cachee)
        return cachee;
    }
    return pageHorsReseau();
  }

  // Requête API sans réponse en cache
  if (chemin.startsWith('/api/'))
    return new Response(JSON.stringify({ erreur: 'hors connexion' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });

  return Response.error();
}

// Réseau puis cache pour les pages, ressources et API du site
function reseauPuisCache(evt) {
  const request = evt.request;
  const nomCache = nomCacheDu(new URL(request.url).pathname);

  evt.respondWith(
    fetch(request)
    .then((reponse) => {
      if (reponse && reponse.ok && nomCache) {
        const maximum = nomCache === CACHE_APPLI ? MAX_APPLI : MAX_PAGES;
        evt.waitUntil(mettreEnCache(request, reponse, nomCache, maximum));
      }
      return reponse && reponse.status < 500 ? reponse : reponseCachee(request);
    })
    .catch(() => reponseCachee(request))
  );
}

// Réseau puis cache pour les tuiles des fonds de carte (requêtes tierces en mode opaque)
async function tuileReseauPuisCache(evt) {
  const request = evt.request;

  try {
    const reponse = await fetch(request);

    if (reponse && (reponse.ok || reponse.type === 'opaque')) {
      // La copie doit être faite avant que la réponse ne soit renvoyée à la page
      const copie = reponse.clone();
      evt.waitUntil(mettreEnCache(request, copie, CACHE_TUILES, MAX_TUILES));
    }

    return reponse;
  } catch (erreur) {
    const cachee = await caches.match(request);
    return cachee || Response.error();
  }
}

// Intercepte les appels réseau
self.addEventListener('fetch', (evt) => {
  const request = evt.request;

  if (request.method !== 'GET')
    return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return;

  if (url.origin === self.location.origin) {
    if (!nomCacheDu(url.pathname)) {
      // Pages non archivables : on tente le réseau, avec un repli hors réseau pour les navigations
      if (request.mode === 'navigate')
        evt.respondWith(fetch(request).catch(() => pageHorsReseau()));
      return;
    }
    reseauPuisCache(evt);
    return;
  }

  // Images tierces : tuiles des fonds de carte (OpenHikingMap, IGN, SwissTopo, etc.)
  if (request.destination === 'image')
    evt.respondWith(tuileReseauPuisCache(evt));
});

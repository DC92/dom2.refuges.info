/*************************************************
 * Service worker refuges.info : consultation hors réseau
 *
 * Stratégie « réseau puis cache » :
 * - en ligne, la réponse du réseau est servie et mise en cache ;
 * - hors réseau, la dernière version en cache est servie.
 *
 * Sont mises en cache :
 * - les pages publiques du site (dont la page d'accueil /) et leurs ressources
 *   (CSS, JS, images, réponses de l'API de lecture) ;
 * - les tuiles des fonds de carte déjà consultées, pour retrouver la carte
 *   hors réseau dans les zones où l'on est déjà allé.
 *
 * Ne sont jamais mises en cache les requêtes POST, les pages d'administration,
 * d'identification ou de modification du site.
 *
 * https://developer.mozilla.org/fr/docs/Web/Progressive_web_apps/Guides/Caching
 *************************************************/

const VERSION = 'v2';
const CACHE_APPLI = 'refuges.info-app-' + VERSION;
const CACHE_TUILES = 'refuges.info-tuiles-' + VERSION;
const MAX_TUILES = 400; // nombre de tuiles conservées (les plus anciennes sont évincées)

// Précharge la page d'accueil et les ressources (CSS, JS, images) qu'elle utilise
async function precherAccueil(cache) {
  const aMettre = ['/manifest.json', '/images/icones/favicon.svg'];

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
      .filter((nom) => nom.startsWith('refuges.info') && nom !== CACHE_APPLI && nom !== CACHE_TUILES)
      .map((nom) => caches.delete(nom))
    ))
    .then(() => self.clients.claim())
  );
});

// Est-ce une URL du site dont la consultation hors réseau est utile ?
function archivable(url) {
  const chemin = new URL(url).pathname;
  const langues = '(?:(?:en|it|es|de)/)?';

  if (chemin === '/manifest.json' || chemin === '/service-worker.js')
    return true;

  // Ressources statiques et API de lecture
  if (/^\/(?:vues|leaflet|images)\//.test(chemin) || /^\/api\//.test(chemin))
    return true;

  // Accueil, dans toutes les langues
  if (new RegExp('^/' + langues + '$').test(chemin))
    return true;

  // Pages publiques
  if (new RegExp('^/' + langues + '(?:nouvelles|nav|wiki|point/|point_recherche|point_formulaire_recherche|formulaire_exportations|formulaire_rss_et_nouvelles)/?').test(chemin))
    return true;

  // Forum en lecture seule
  if (/^\/forum\/(?:$|index\.php|viewforum\.php|viewtopic\.php)/.test(chemin))
    return true;

  return false;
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

// Mise en cache d'une réponse au fil de l'eau (sans attendre pour répondre à la page)
function mettreEnCache(request, reponse, nomCache) {
  const clone = reponse.clone();

  return caches.open(nomCache)
    .then((cache) => cache.put(request, clone))
    .catch((erreur) => console.error('Mise en cache de ' + request.url + ' : ' + erreur));
}

// Réseau puis cache pour les pages, ressources et API du site
async function reseauPuisCache(evt) {
  const request = evt.request;

  try {
    const reponse = await fetch(request);

    if (reponse && reponse.ok && request.method === 'GET')
      evt.waitUntil(mettreEnCache(request, reponse, CACHE_APPLI));

    if (reponse && reponse.status < 500)
      return reponse;
  } catch (erreur) {
    // Pas de réseau : on passe au cache ci-dessous
  }

  let cachee = await caches.match(request);
  if (cachee)
    return cachee;

  // Une page avec des paramètres ou un fragment peut correspondre au cache sans ces paramètres
  if (request.mode === 'navigate') {
    cachee = await caches.match(request, { ignoreSearch: true });
    if (cachee)
      return cachee;

    // Même chemin sans tenir compte de la requête ni du fragment (ex. /#map=... ou /?langue=en)
    const chemin = new URL(request.url).pathname;
    const cacheAppli = await caches.open(CACHE_APPLI);
    const cles = await cacheAppli.keys();
    const cle = cles.find((r) => new URL(r.url).pathname === chemin);
    if (cle) {
      cachee = await cacheAppli.match(cle);
      if (cachee)
        return cachee;
    }

    // Dernier recours : la page d'accueil mise en cache
    if (chemin === '/') {
      const cleAccueil = cles.find((r) => new URL(r.url).pathname === '/');
      if (cleAccueil) {
        cachee = await cacheAppli.match(cleAccueil);
        if (cachee)
          return cachee;
      }
    }

    return pageHorsReseau();
  }

  // Requête API sans réponse en cache
  if (new URL(request.url).pathname.startsWith('/api/'))
    return new Response(JSON.stringify({ erreur: 'hors connexion' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });

  return Response.error();
}

// Réseau puis cache pour les tuiles des fonds de carte (requêtes tierces en mode opaque)
async function tuileReseauPuisCache(evt) {
  const request = evt.request;

  try {
    const reponse = await fetch(request);

    if (reponse && (reponse.ok || reponse.type === 'opaque')) {
      // La copie doit être faite avant que la réponse ne soit renvoyée à la page
      const copie = reponse.clone();
      const travail = caches.open(CACHE_TUILES)
        .then(async (cache) => {
          await cache.put(request, copie);

          // Évince les tuiles les plus anciennes au-delà de MAX_TUILES
          const cles = await cache.keys();
          for (let i = 0; i < cles.length - MAX_TUILES; i++)
            await cache.delete(cles[i]);
        })
        .catch((erreur) => console.error('Mise en cache de la tuile ' + request.url + ' : ' + erreur));

      evt.waitUntil(travail);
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
    if (!archivable(request.url))
      return;
    evt.respondWith(reseauPuisCache(evt));
    return;
  }

  // Images tierces : tuiles des fonds de carte (OpenHikingMap, IGN, SwissTopo, etc.)
  if (request.destination === 'image')
    evt.respondWith(tuileReseauPuisCache(evt));
});

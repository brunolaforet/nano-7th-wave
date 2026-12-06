// 7th Wave — Service Worker
//
// Stratégie : cache-first pour les fichiers statiques de l'app shell (manifest, icônes, images) ;
// réseau d'abord pour la page elle-même (index.html), avec repli sur le cache — voir plus bas
// (🩹 28/11/2026). Le lancement offline depuis l'écran d'accueil reste assuré. Les appels réseau vers les API météo/géocodage
// ne sont PAS interceptés : l'app a déjà son propre cache de prévisions dans localStorage
// (4h de fraîcheur, cf. CACHE_KEY dans le HTML) — le service worker ne doit pas s'en mêler,
// sinon on fige les conditions de surf affichées indéfiniment.
//
// ⚠️ 🩹 (28/11/2026) Modifier index.html n'exige PLUS de changer CACHE_NAME : la page est servie réseau
// d'abord, le cache n'est qu'un repli (hors-ligne ou réseau lent, > 3 s). CACHE_NAME ne change que
// si un fichier statique servi cache-first est remplacé (icônes, 7th.svg, bg-7thwave.avif, camo.svg,
// manifest.json) ou si la liste APP_SHELL change.
// Changelog (28/11/2026) : navigation (index.html) réseau d'abord avec délai de 3 s puis repli sur le
// cache ; CACHE_NAME 'wind' → 'reef'. Côté index.html : cache de secours vérifié aussi sur la
// longitude, message d'erreur distinguant panne du service météo / coupure réseau, CACHE_SCHEMA dérivé
// des listes de variables API. Les requêtes API restent non interceptées.
// Changelog (20/10/2026) : cartouche camouflage (camo.svg ajouté à l'app shell ; motif en cover sur desktop) ; correctifs du refresh des
// favoris et timeout des requêtes dans index.html. Aucun changement de stratégie du service worker.
// Changelog (23/09/2026) : mise en conformité fair use Open-Meteo / OSM (attribution CC BY 4.0,
// mentions légales, interrupteur Nominatim via registry.json, espacement des requêtes Nominatim) ;
// manifest.json aligné sur --primary #3743ba. Aucun changement de stratégie du service worker.
// Changelog précédent : chantier de pré-rendu SEO (report-engine.js, prerender-chouchous.js,
// GitHub Action) tenté puis abandonné le 16/08/2026 — retour à l'architecture mono-fichier
// d'origine. Seul le fix de navigation JS sur le carousel Chouchous (plus de rechargement de
// page au clic) a été conservé, dans index.html.
const CACHE_NAME = 'perfect day';

const APP_SHELL = [
  './',
  './index.html', // ⚠️ à adapter si le fichier déployé porte un autre nom
  './manifest.json',
  './7th.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './bg-7thwave.avif',
  './camo.svg', // motif du cartouche (cache-first : remplacer le fichier ⇒ changer CACHE_NAME)
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        // Mise en cache fichier par fichier plutôt que cache.addAll() : addAll() est
        // atomique — un seul 404 (casse de nom incorrecte, fichier renommé/oublié —
        // GitHub Pages est sensible à la casse) fait rejeter TOUT le lot d'un coup.
        // Avant, ce rejet court-circuitait le .then(() => self.skipWaiting()) suivant
        // sans jamais le relancer : le SW s'installait "avec succès" du point de vue du
        // navigateur, mais restait bloqué en attente indéfiniment — aucune mise à jour
        // ne prenait jamais la main, et le cache app shell restait vide. Ici, chaque
        // fichier a son propre filet : un échec isolé est journalisé mais n'empêche ni
        // la mise en cache des autres fichiers, ni skipWaiting() de s'exécuter.
        APP_SHELL.map((url) => cache.add(url).catch((err) => {
          console.warn(`7thWave SW : fichier non mis en cache (${url})`, err);
        }))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// 🩹 (28/11/2026) Navigation vers la page de l'app (« / » ou « …/index.html », avec ou sans paramètres
// ?lat=&lon=&name=) : réseau d'abord, de façon qu'un déploiement d'index.html soit pris dès le lancement
// suivant sans toucher à CACHE_NAME. Si le réseau ne répond pas en NAV_TIMEOUT_MS (réseau dégradé en
// bord de mer, tunnel…) ou échoue, on sert la dernière copie en cache — l'app reste lançable hors ligne.
// Une réponse tardive n'est pas perdue : elle met quand même le cache à jour pour le lancement suivant.
// Une seule copie est gardée, sous « ./index.html » (la page est la même quels que soient les paramètres).
const NAV_TIMEOUT_MS = 3000;

function isShellNavigation(req) {
  if (req.mode !== 'navigate') return false;
  const path = new URL(req.url).pathname;
  return path.endsWith('/') || path.endsWith('/index.html');
}

function networkFirstShell(req) {
  const network = fetch(req).then((res) => {
    if (res.ok && !res.redirected) {
      const copy = res.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {});
    }
    return res;
  });
  network.catch(() => {}); // évite une erreur « non gérée » si la réponse échoue après le repli
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), NAV_TIMEOUT_MS));
  return Promise.race([network, timeout]).catch(() =>
    caches.match('./index.html').then((cached) => cached || network)
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // On ne touche jamais aux requêtes vers les API météo/géocodage : toujours le réseau,
  // jamais le cache du service worker (l'app gère déjà sa propre fraîcheur de données).
  const isApiCall = req.url.includes('open-meteo.com') || req.url.includes('nominatim.openstreetmap.org');
  if (req.method !== 'GET' || isApiCall) {
    return; // laisse la requête suivre son cours normalement, sans interception
  }

  if (isShellNavigation(req)) {
    event.respondWith(networkFirstShell(req));
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).catch(() => {
        // Hors-ligne (ou réseau qui échoue) et rien en cache : pour une navigation, on
        // retombe sur l'app shell (index.html) au lieu de laisser le navigateur afficher
        // sa page d'erreur générique — cohérent avec l'objectif de lancement offline
        // depuis l'écran d'accueil énoncé en tête de fichier. Pour une sous-ressource
        // (image, script) sans équivalent offline pertinent, on laisse l'échec remonter
        // normalement plutôt que de retourner un faux positif.
        if (req.mode === 'navigate') {
          return caches.match('./index.html');
        }
      });
    })
  );
});

/* Academia — service worker
   Pour publier une mise à jour : changer VERSION ci-dessous.
   Les utilisateurs verront alors « Nouvelle version disponible ». */
const VERSION = "44";
const CACHE_NAME = "academia-cache-v" + VERSION;
const PREFIXE_CACHE = "academia-cache-";

const APP_SHELL = [
  "./index.html",
  "./offline.html",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png",
  "./fonts/lora.woff",
  "./fonts/inter-400.woff",
  "./fonts/inter-500.woff",
  "./fonts/inter-600.woff",
  "./fonts/inter-700.woff",
  "./fonts/inter-800.woff",
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js"
];

// Chrome refuse d'afficher, pour une navigation, une réponse « redirigée »
// (ex. /index.html -> / sur Cloudflare Workers) : erreur ERR_FAILED hors ligne.
// On reconstruit donc toute réponse redirigée en réponse normale avant de la
// mettre en cache ou de la servir.
async function nettoyer(reponse) {
  if (!reponse || !reponse.redirected) return reponse;
  const corps = await reponse.blob();
  return new Response(corps, { status: 200, statusText: "OK", headers: reponse.headers });
}

async function stocker(cache, cle, reponse) {
  if (reponse && reponse.ok) await cache.put(cle, await nettoyer(reponse.clone()));
}

// Pas de skipWaiting automatique : la page propose la mise à jour à l'utilisateur.
self.addEventListener("install", (evenement) => {
  evenement.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    for (const url of APP_SHELL) {
      const r = await fetch(url, { cache: "reload" });
      if (!r.ok) throw new Error("Échec du cache : " + url);
      await stocker(cache, url, r);
      // La page d'accueil est aussi enregistrée sous « ./ » (racine du site).
      if (url === "./index.html") await stocker(cache, "./", r);
    }
  })());
});

self.addEventListener("activate", (evenement) => {
  evenement.waitUntil(
    caches.keys().then((noms) =>
      Promise.all(
        noms
          .filter((nom) => nom.startsWith(PREFIXE_CACHE) && nom !== CACHE_NAME)
          .map((nom) => caches.delete(nom))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (evenement) => {
  if (evenement.data && evenement.data.type === "SKIP_WAITING") self.skipWaiting();
});

const EST_STATIQUE = /\/(fonts|vendor|icons)\//;

function mettreEnCache(requete, reponse) {
  if (reponse && reponse.ok && reponse.type === "basic") {
    const copie = reponse.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(requete, copie));
  }
  return reponse;
}

// Ne gère que les GET de la même origine ; jamais les appels vers le
// serveur central de licences (autre origine, jamais intercepté ici).
self.addEventListener("fetch", (evenement) => {
  const requete = evenement.request;
  if (requete.method !== "GET") return;
  const url = new URL(requete.url);
  if (url.origin !== self.location.origin) return;

  // Fichiers statiques (polices, pdf.js, icônes) : cache d'abord.
  if (EST_STATIQUE.test(url.pathname)) {
    evenement.respondWith(
      caches.match(requete).then((trouve) =>
        trouve || fetch(requete).then((r) => mettreEnCache(requete, r))
      )
    );
    return;
  }

  // Navigation (ouverture de l'app) : on sert TOUJOURS la page d'accueil
  // enregistrée, que l'adresse soit « / » ou « /index.html », puis on la
  // rafraîchit en arrière-plan.
  if (requete.mode === "navigate") {
    evenement.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const enCache = (await cache.match("./index.html")) || (await cache.match("./"));
      const rafraichir = fetch("./index.html", { cache: "no-store" })
        .then(async (r) => { if (r && r.ok) { await stocker(cache, "./index.html", r); await stocker(cache, "./", r); } })
        .catch(() => null);
      if (enCache) {
        evenement.waitUntil(rafraichir);
        return await nettoyer(enCache);
      }
      await rafraichir;
      return (await nettoyer(await cache.match("./index.html"))) ||
             (await caches.match("./offline.html")) ||
             Response.error();
    })());
    return;
  }

  // Autres fichiers (manifest...) : cache d'abord, réseau en secours.
  evenement.respondWith((async () => {
    const enCache = await caches.match(requete, { ignoreSearch: true });
    if (enCache) return enCache;
    try { return mettreEnCache(requete, await fetch(requete)); }
    catch (e) { return Response.error(); }
  })());
});

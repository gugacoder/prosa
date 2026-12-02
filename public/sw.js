// Prosa — service worker.
// Casca em precache (abre sem rede). A API nunca vai para o cache.
// Versão nova assume na hora; o app só recarrega quando é seguro (nunca no meio da conversa).
const VERSION = '__VERSION__';           // o servidor injeta um hash do conteúdo
const CACHE = `prosa-${VERSION}`;
// o documento (/, /escrever, /ler) NÃO entra no precache: quem decide login × app é o servidor
const SHELL = [
  '/app.css', '/app.js', '/manifest.webmanifest',
  '/assets/dark/apple-touch-icon.png', '/assets/dark/icon-192.png', '/assets/dark/icon-512.png',
  '/assets/dark/favicon.ico', '/assets/light/favicon.svg', '/assets/dark/favicon.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  // assume na hora: uma versão velha quebrada nunca fica presa. Quem decide recarregar a página é o app,
  // e ele só recarrega sozinho quando não há conversa em andamento (senão mostra "toque para atualizar")
  self.skipWaiting();
});

self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('prosa-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;               // transcrição e afins: só rede

  // navegação: SEMPRE pela rede, pra o servidor decidir entre login e app (sessão vencida ou saiu = login).
  // Só sem rede usa a última casca do app guardada. A tela de login nunca é guardada.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const r = await fetch(req);
        if (r.ok && r.headers.get('x-prosa-doc') === 'app') {
          const c = await caches.open(CACHE); await c.put('/', r.clone());
        }
        return r;
      } catch {
        return (await caches.match('/', { cacheName: CACHE })) || Response.error();
      }
    })());
    return;
  }
  // estáticos: cache primeiro; o que não estiver no precache (splash etc.) vem da rede e fica guardado
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req);
    if (hit) return hit;
    const r = await fetch(req);
    // só guarda o que é do tipo esperado: nunca HTML (ex.: tela de login) no lugar de JS/CSS/imagem
    const type = r.headers.get('content-type') || '';
    if (r.ok && !type.startsWith('text/html')) c.put(req, r.clone());
    return r;
  }));
});

// Prosa — servidor mínimo: serve o PWA e repassa o áudio ao Speech.
// A chave do Speech fica só aqui, nunca vai ao navegador.
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT || 8090);
const SPEECH_URL = (process.env.SPEECH_URL || 'http://localhost:8080/speech').replace(/\/$/, '');
const SPEECH_KEY = process.env.SPEECH_KEY || 'dev-local-key';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, 'public');
const ASSETS = join(HERE, 'brand', 'prosa', 'assets');  // gerado da marca; servido em /assets/
const PIN = process.env.PROSA_PIN || process.env.VOVO_PIN || ''  /* VOVO_PIN: nome antigo, ainda aceito */;          // vazio = sem PIN (só local)
const TOKEN = PIN ? createHash('sha256').update('prosa:' + PIN).digest('hex') : '';
const APP_ROUTES = new Set(['/', '/escrever', '/ler']);
// versão do SW = hash do conteúdo de public/ (muda a cada deploy com mudança real)
async function contentHash(dir) {
  const h = createHash('sha256');
  for (const e of (await readdir(dir, { withFileTypes: true, recursive: true })).sort((a, b) => (a.parentPath + a.name).localeCompare(b.parentPath + b.name))) {
    if (e.isFile()) h.update(e.name).update(await readFile(join(e.parentPath, e.name)));
  }
  return h.digest('hex').slice(0, 12);
}
const VERSION = await contentHash(join(fileURLToPath(new URL('.', import.meta.url)), 'public'));
const MAX_AUDIO = 15 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/manifest+json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

function extFor(type = '') {
  if (type.includes('mp4') || type.includes('m4a')) return 'm4a';
  if (type.includes('aac')) return 'aac';
  if (type.includes('ogg')) return 'ogg';
  if (type.includes('wav')) return 'wav';
  if (type.includes('mpeg')) return 'mp3';
  return 'webm';
}

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_AUDIO) throw Object.assign(new Error('audio grande demais'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function transcribe(req, res) {
  try {
    const type = (req.headers['content-type'] || 'audio/webm').split(';')[0];
    const audio = await readBody(req);
    if (!audio.length) return json(res, 400, { error: 'sem áudio' });
    const form = new FormData();
    form.append('file', new Blob([audio], { type }), `fala.${extFor(type)}`);
    form.append('language', 'pt');
    const t0 = Date.now();
    const r = await fetch(`${SPEECH_URL}/v1/transcribe`, {
      method: 'POST', headers: { Authorization: `Bearer ${SPEECH_KEY}` }, body: form,
    });
    const body = await r.json().catch(() => ({}));
    console.log(`transcribe ${r.status} ${audio.length}B ${Date.now() - t0}ms`);
    if (!r.ok) return json(res, r.status === 503 ? 503 : 502, { error: body.error || 'falha no Speech' });
    json(res, 200, { text: (body.text || '').trim() });
  } catch (e) {
    console.error('transcribe', e.message);
    json(res, e.status || 502, { error: e.message });
  }
}

function json(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function authed(req) {
  // com PIN definido, só entra direto quem acessa o próprio PC (sem proxy na frente)
  const local = /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '')
    && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
  if (!PIN || local) return true;
  const m = /(?:^|;\s*)prosa=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return !!m && timingSafeEqual(Buffer.from(m[1]), Buffer.from(TOKEN));
}
// força bruta: após 5 erros por IP, bloqueio progressivo (1, 2, 4… até 60 min); toda tentativa leva o mesmo tempo
const fails = new Map(); // ip -> { n, until }
const clientIp = (req) => {
  const xff = (req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.at(-1) || req.socket.remoteAddress || '?';   // o último é o que o proxy viu, não dá pra forjar
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const samePin = (a) => {
  const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(PIN).digest();
  return timingSafeEqual(x, y);
};
setInterval(() => { const now = Date.now(); for (const [k, v] of fails) if (v.until < now - 3600e3) fails.delete(k); }, 600e3).unref();

async function login(req, res) {
  const ip = clientIp(req), f = fails.get(ip) || { n: 0, until: 0 };
  const body = (await readBody(req)).toString();
  const pin = new URLSearchParams(body).get('pin') || '';
  await sleep(400);
  if (f.until > Date.now()) {
    res.writeHead(303, { location: '/entrar?bloqueado=' + Math.ceil((f.until - Date.now()) / 60e3) }); return res.end();
  }
  if (!samePin(pin)) {
    f.n++; if (f.n >= 5) f.until = Date.now() + Math.min(60, 2 ** (f.n - 5)) * 60e3;
    fails.set(ip, f);
    console.warn(`pin errado ${ip} (${f.n})`);
    res.writeHead(303, { location: '/entrar?erro=1' }); return res.end();
  }
  fails.delete(ip);
  res.writeHead(303, {
    location: '/',
    'set-cookie': `prosa=${TOKEN}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`,
  });
  res.end();
}
const PIN_PAGE = (erro, bloq) => `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="apple-mobile-web-app-capable" content="yes">
<link rel="apple-touch-icon" href="/assets/dark/apple-touch-icon.png"><link rel="icon" href="/assets/dark/favicon.svg"><link rel="manifest" href="/manifest.webmanifest"><title>Prosa</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0B0B0B;color:#fff8e7;font:600 22px -apple-system,system-ui,sans-serif}
form{display:grid;gap:16px;text-align:center}input{font:inherit;font-size:40px;width:6em;text-align:center;padding:12px;border-radius:14px;border:0;background:#161616;color:#fff8e7;letter-spacing:.2em}
button{font:inherit;padding:16px;border:0;border-radius:14px;background:#ffcc33;color:#000}p{color:#ff4d4d;margin:0}</style></head>
<body><form method="post" action="/api/entrar"><label for="pin">PIN</label>
<input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" autofocus>
${bloq ? `<p>Muitas tentativas. Tente em ${bloq} min.</p>` : erro ? '<p>PIN errado</p>' : ''}<button>Entrar</button></form></body></html>`;

async function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/(.)\/$/, '$1');
  if (APP_ROUTES.has(path)) path = '/index.html';
  const base = path.startsWith('/assets/') ? ASSETS : ROOT;
  const file = normalize(join(base, path.startsWith('/assets/') ? path.slice(7) : path));
  if (!file.startsWith(base)) { res.writeHead(403); return res.end(); }
  try {
    let data = await readFile(file);
    if (path === '/sw.js') data = Buffer.from(data.toString().replace('__VERSION__', VERSION));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404); res.end('não encontrado'); }
}

const isPublic = (p) => p === '/manifest.webmanifest' || p === '/sw.js' || p.startsWith('/assets/') || p.startsWith('/screenshots/');
http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method === 'POST' && path === '/api/entrar') return login(req, res);
  if (!authed(req) && !isPublic(path)) {
    if (path.startsWith('/api/')) return json(res, 401, { error: 'PIN' });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    const q = new URL(req.url, 'http://x').searchParams;
    return res.end(PIN_PAGE(q.has('erro'), Number(q.get('bloqueado')) || 0));
  }
  if (req.method === 'POST' && req.url === '/api/transcribe') return transcribe(req, res);
  if (req.method === 'GET' && req.url === '/api/health') return json(res, 200, { ok: true });
  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405); res.end();
}).listen(PORT, () => console.log(`prosa ${VERSION} em http://localhost:${PORT} → Speech ${SPEECH_URL}`));

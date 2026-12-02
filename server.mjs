// Prosa — servidor mínimo: serve o PWA e repassa o áudio ao Speech.
// A chave do Speech fica só aqui, nunca vai ao navegador.
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import * as auth from './auth.mjs';

const PORT = Number(process.env.PORT || 8090);
const SPEECH_URL = (process.env.SPEECH_URL || 'http://localhost:8080/speech').replace(/\/$/, '');
const SPEECH_KEY = process.env.SPEECH_KEY || 'dev-local-key';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, 'public');
const ASSETS = join(HERE, 'brand', 'prosa', 'assets');  // gerado da marca; servido em /assets/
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

async function transcribe(req, res, audio) {
  try {
    const type = (req.headers['content-type'] || 'audio/webm').split(';')[0];
    if (!audio.length) return json(res, 400, { error: 'sem áudio' });
    const form = new FormData();
    form.append('file', new Blob([audio], { type }), `fala.${extFor(type)}`);
    form.append('language', 'pt');
    const t0 = Date.now();
    const r = await fetch(`${SPEECH_URL}/v1/transcribe`, {
      method: 'POST', headers: { Authorization: `Bearer ${SPEECH_KEY}` }, body: form, signal: AbortSignal.timeout(60000),
    });
    const body = await r.json().catch(() => ({}));
    console.log(`transcribe ${r.status} ${audio.length}B ${Date.now() - t0}ms`);
    // falha do Speech (chave, motor fora…) nunca vira 401: o app reservou 401 pra sessão
    if (r.status === 503) return json(res, 503, { error: 'voz acordando' });   // NO_WARM_BACKEND: o motor está subindo
    if (!r.ok) return json(res, 503, { error: 'voz indisponível', code: 'VOICE_UNAVAILABLE' });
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

// quem acessa o próprio PC direto (sem proxy na frente) entra sem login — só desenvolvimento
// dev: com PROSA_DEV=1, quem acessa o próprio PC direto (sem proxy na frente) entra sem login
const DEV = process.env.PROSA_DEV === '1';
const isLocal = (req) => DEV && /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '')
  && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
const clientIp = (req) => {
  const xff = (req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.at(-1) || req.socket.remoteAddress || '?';   // o último é o que o proxy viu, não dá pra forjar
};
async function readJson(req) {
  const origin = req.headers.origin;
  if (!/^application\/json\b/.test(req.headers['content-type'] || '') || (origin && origin !== `https://${req.headers.host}` && origin !== `http://${req.headers.host}`))
    throw Object.assign(new Error('origem'), { status: 403 });
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 4096) throw Object.assign(new Error('grande demais'), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
}
const LOGIN_PAGE = await readFile(join(HERE, 'login.html'));

async function otpSend(req, res) {
  const b = await readJson(req);
  const r = await auth.sendCode(String(b.phone || ''), clientIp(req), typeof b.handle === 'string' ? b.handle : undefined);
  json(res, r.ok ? 200 : r.error === 'numero' ? 400 : r.error === 'envio' ? 502 : 429, r);
}
async function otpVerify(req, res) {
  const b = await readJson(req);
  await sleep(250);
  const r = auth.verifyCode(String(b.handle || ''), String(b.code || ''), clientIp(req));
  if (!r.ok) return json(res, r.error === 'limite' ? 429 : 400, r);
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': auth.sessionCookie(r.token) });
  res.end('{"ok":true}');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// o Speech roda em CPU com MAX_CONCURRENT=2: no máximo 2 por vez aqui, fila curta, e teto por pessoa
let running = 0; const waiting = [];
const MAX_RUNNING = 2, MAX_WAITING = 8;
async function withSlot(fn) {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) throw Object.assign(new Error('muita gente falando agora'), { status: 503, code: 'BUSY' });
    await new Promise((r) => waiting.push(r));
  }
  running++;
  try { return await fn(); } finally { running--; waiting.shift()?.(); }
}

async function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/(.)\/$/, '$1');
  if (APP_ROUTES.has(path)) path = '/index.html';
  const base = path.startsWith('/assets/') ? ASSETS : ROOT;
  const file = normalize(join(base, path.startsWith('/assets/') ? path.slice(7) : path));
  if (file !== base && !file.startsWith(base + sep)) { res.writeHead(403); return res.end(); }
  try {
    let data = await readFile(file);
    if (path === '/sw.js') data = Buffer.from(data.toString().replace('__VERSION__', VERSION));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...(path === '/index.html' && { 'x-prosa-doc': 'app' }) });
    res.end(data);
  } catch { res.writeHead(404); res.end('não encontrado'); }
}

// estáticos de código são públicos (repo público, sem segredo); só o documento decide login × app e só /api/* exige sessão
const isPublic = (p) => (/\.[a-z0-9]+$/i.test(p) && !p.endsWith('.html') && !p.startsWith('/api/')) || p === '/api/health' || p === '/sw.js' || p.startsWith('/assets/') || p.startsWith('/screenshots/');
const SEC = { 'strict-transport-security': 'max-age=31536000; includeSubDomains', 'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer', 'content-security-policy': "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'" };
const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  try {
    const url = new URL(req.url, 'http://x'), path = url.pathname;
    if (req.method === 'POST' && path === '/api/otp/enviar') return await otpSend(req, res);
    if (req.method === 'POST' && path === '/api/otp/verificar') return await otpVerify(req, res);
    if (req.method === 'POST' && path === '/api/sair') {
      auth.logout(req, new URL(req.url, 'http://x').searchParams.get('todos') === '1');
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': auth.clearCookie() }); return res.end('{"ok":true}');
    }
    if (req.method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
    const s = auth.session(req), local = isLocal(req);
    if (!s && !local && !isPublic(path)) {
      if (path.startsWith('/api/')) return json(res, 401, { error: 'login' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-prosa-doc': 'login' });
      return res.end(LOGIN_PAGE);
    }
    if (req.method === 'GET' && path === '/entrar') { res.writeHead(303, { location: '/' }); return res.end(); }
    if (req.method === 'GET' && path === '/api/me') return s ? json(res, 200, { phone: auth.maskPhone(s.phone) }) : json(res, 401, { error: 'login' });
    if (req.method === 'POST' && path === '/api/transcribe') {
      if (s && !auth.consume('tr:' + s.id, auth.POLICY.transcribePerUser)) return json(res, 429, { error: 'muitas falas seguidas, respira e tenta daqui a pouco' });
      const audio = await readBody(req);
      return await withSlot(() => transcribe(req, res, audio)).catch((e) => json(res, e.status || 502, { error: e.message, ...(e.code && { code: e.code }) }));
    }
    if (req.method === 'GET') return await serveStatic(req, res);
    res.writeHead(405); res.end();
  } catch (e) {
    console.error('req', e.message);
    if (!res.headersSent) json(res, e.status || 500, { error: 'erro' });
  }
});
server.requestTimeout = 30000; server.headersTimeout = 10000;
server.listen(PORT, () => console.log(`prosa ${VERSION} em http://localhost:${PORT} → Speech ${SPEECH_URL} · WhatsApp ${auth.transportReady() ? 'pronto' : 'SEM transporte'}`));

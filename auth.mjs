// Prosa — login por WhatsApp: a pessoa digita o número, a Kai manda um código de 6 dígitos
// pela linha dela (Evolution API), a pessoa digita o código e ganha uma sessão longa.
// Aberto a qualquer número; os limites seguram abuso de envio.
//
// Guarda (em DATA_DIR, JSON 0600): sessões e códigos vivos só por hash; limites de envio.
// Logs: nunca o código, o handle, o token nem o número — só um tag HMAC de 8 hex do número.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';

const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), '.data');
const EVO_URL = (process.env.EVOLUTION_BASE_URL || '').replace(/\/+$/, '');
const EVO_INSTANCE = process.env.EVOLUTION_INSTANCE || '';
const EVO_KEY = process.env.EVOLUTION_API_KEY || '';
const DEV_OTP = process.env.PROSA_DEV_OTP === '1';        // só local: o código vai pro log
const INTL = process.env.PROSA_PHONE_INTL === '1';        // aceita números fora do Brasil (+…)

export const POLICY = {
  ttlMs: 10 * 60e3, maxAttempts: 3, resendCooldownMs: 30e3,
  sessionMs: 180 * 86400e3,                  // 6 meses, renovada no uso
  sessionMaxMs: 365 * 86400e3,               // teto absoluto: 1 ano desde o login
  sendPerPhone: { max: 5, windowMs: 3600e3 },
  sendPerIp: { max: 10, windowMs: 3600e3 },
  sendGlobal: { max: 300, windowMs: 3600e3 },
  verifyPerIp: { max: 30, windowMs: 15 * 60e3 },
  transcribePerUser: { max: 60, windowMs: 10 * 60e3 },
};

// ---------- armazenamento ----------
mkdirSync(DATA_DIR, { recursive: true });
const FILE = join(DATA_DIR, 'auth.json');
const db = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
db.secret ??= randomBytes(32).toString('hex');   // só p/ tags de log
db.sessions ??= {};   // sha256(token) -> { phone, exp }
db.codes ??= {};      // sha256(handle) -> { codeHash, phone, exp, at, attempts }
db.hits ??= {};       // chave -> [timestamps]
let dirty = true;
function save() {   // síncrono: só no desligamento
  dirty = false;
  writeFileSync(FILE + '.tmp', JSON.stringify(db), { mode: 0o600 }); renameSync(FILE + '.tmp', FILE);
}
let saving = false;
async function saveAsync() {
  if (saving) return; saving = true; dirty = false;
  try { await writeFile(FILE + '.tmp', JSON.stringify(db), { mode: 0o600 }); await rename(FILE + '.tmp', FILE); }
  catch (e) { dirty = true; console.error('auth save', e.message); } finally { saving = false; }
}
const touch = () => { dirty = true; };
setInterval(() => { if (dirty) saveAsync(); }, 2000).unref();
setInterval(() => {
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) delete db.sessions[k];
  for (const [k, c] of Object.entries(db.codes)) if (c.exp < now) delete db.codes[k];
  for (const [k, h] of Object.entries(db.hits)) { const v = h.filter((t) => t > now - 3600e3); if (v.length) db.hits[k] = v; else delete db.hits[k]; }
  touch();
}, 10 * 60e3).unref();
process.on('SIGTERM', () => { try { save(); } catch {} process.exit(0); });

const ipBucket = (ip) => (ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') : ip);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const tag = (phone) => createHmac('sha256', db.secret).update(phone).digest('hex').slice(0, 8);
const log = (l) => console.log(`[auth] ${l}`);

/** Conta um uso; false se passou do limite. */
export function consume(key, { max, windowMs }, now = Date.now()) {
  if (!db.hits[key] && Object.keys(db.hits).length > 50000) return false;   // sob ataque: recusa chave nova
  const h = (db.hits[key] || []).filter((t) => t > now - windowMs);
  if (h.length >= max) { db.hits[key] = h; return false; }
  h.push(now); db.hits[key] = h; touch(); return true;
}
const waitMin = (key, { windowMs }, now = Date.now()) => {
  const h = db.hits[key] || []; return h.length ? Math.max(1, Math.ceil((h[0] + windowMs - now) / 60e3)) : 1;
};

// ---------- telefone (mesma regra do core-auth da casa) ----------
export function normalizePhone(input) {
  const text = String(input ?? '').trim(), digits = text.replace(/\D/g, '');
  if (!digits) return null;
  if (text.startsWith('+') && !(digits.startsWith('55'))) return INTL && digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  const t = digits.replace(/^0+/, '');
  let n;
  if (t.length === 10 || t.length === 11) n = t;
  else if ((t.length === 12 || t.length === 13) && t.startsWith('55')) n = t.slice(2);
  else return null;
  if (!/^[1-9]{2}/.test(n)) return null;
  if (n.length === 11 && n[2] !== '9') return null;
  return `+55${n}`;
}
export function maskPhone(e164) {
  if (e164.startsWith('+55')) {
    const n = e164.slice(3), ddd = n.slice(0, 2), rest = n.slice(2);
    return `(${ddd}) ${rest[0]}••••-${rest.slice(-4)}`;
  }
  return `${e164.slice(0, 3)}••••${e164.slice(-4)}`;
}

// ---------- envio ----------
const MESSAGE = (code) => `${code} é o seu código do Prosa.\nVale por 10 minutos. Se não foi você que pediu, é só ignorar.`;

async function deliver(phone, text) {
  if (!EVO_URL || !EVO_INSTANCE || !EVO_KEY) {
    if (DEV_OTP) { console.log(`[auth] DEV código para ${tag(phone)}: ${text.slice(0, 6)}`); return; }
    throw Object.assign(new Error('sem transporte'), { status: 0 });
  }
  const r = await fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(EVO_INSTANCE)}`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { apikey: EVO_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ number: phone.slice(1), text }),
  }).catch(() => ({ ok: false, status: 0 }));
  await r.body?.cancel?.().catch(() => {});
  if (!r.ok) throw Object.assign(new Error('falha no envio'), { status: r.status });
}

/** -> { ok, handle, masked } | { ok:false, error, wait? } */
export async function sendCode(rawPhone, ip, prevHandle) {
  const now = Date.now(), phone = normalizePhone(rawPhone);
  if (!phone) return { ok: false, error: 'numero' };
  const ipKey = 'send:ip:' + sha(ipBucket(ip)), phKey = 'send:ph:' + sha(phone);
  // código vivo: só quem tem o handle dele pede outro (após o cooldown); os demais esperam ele vencer.
  // Assim ninguém invalida nem esgota o código de outra pessoa pedindo pro número dela.
  for (const [hh, c] of Object.entries(db.codes)) {
    if (c.phone !== phone || c.exp <= now) continue;
    const mine = prevHandle && sha(prevHandle) === hh;
    if (!mine) return { ok: false, error: 'espera', wait: Math.ceil((c.exp - now) / 1000) };
    if (now - c.at < POLICY.resendCooldownMs) return { ok: true, handle: prevHandle, masked: maskPhone(phone), cooldown: Math.ceil((c.at + POLICY.resendCooldownMs - now) / 1000) };
  }
  if (!consume(ipKey, POLICY.sendPerIp, now)) { log(`send ${tag(phone)} limited-ip`); return { ok: false, error: 'codigos', wait: waitMin(ipKey, POLICY.sendPerIp) }; }
  if (!consume(phKey, POLICY.sendPerPhone, now)) { log(`send ${tag(phone)} limited-phone`); return { ok: false, error: 'codigos', wait: waitMin(phKey, POLICY.sendPerPhone) }; }
  if (!consume('send:global', POLICY.sendGlobal, now)) { console.error('[auth] ALERTA send global-cap atingido'); return { ok: false, error: 'codigos', wait: 10 }; }
  const handle = randomBytes(32).toString('base64url');
  const code = String(randomInt(0, 1e6)).padStart(6, '0');
  for (const [hh, c] of Object.entries(db.codes)) if (c.phone === phone) delete db.codes[hh];  // código novo mata o anterior
  db.codes[sha(handle)] = { codeHash: sha(handle + '\n' + code), phone, exp: now + POLICY.ttlMs, at: now, attempts: 0 };
  touch();
  try { await deliver(phone, MESSAGE(code)); }
  catch (e) { delete db.codes[sha(handle)]; log(`send ${tag(phone)} failed status=${e.status}`); return { ok: false, error: 'envio' }; }
  log(`send ${tag(phone)} sent`);
  return { ok: true, handle, masked: maskPhone(phone), cooldown: POLICY.resendCooldownMs / 1000 };
}

/** -> { ok, token } | { ok:false, error: 'errado'|'venceu'|'limite', wait? } */
export function verifyCode(handle, rawCode, ip) {
  const now = Date.now(), ipKey = 'verify:ip:' + sha(ipBucket(ip));
  if (!consume(ipKey, POLICY.verifyPerIp, now)) return { ok: false, error: 'limite', wait: waitMin(ipKey, POLICY.verifyPerIp) };
  const code = String(rawCode || '').replace(/\D/g, '');
  const hh = sha(String(handle || '')), c = db.codes[hh];
  if (!c || c.exp <= now) { if (c) delete db.codes[hh]; touch(); return { ok: false, error: 'venceu' }; }
  const ok = code.length === 6 && timingSafeEqual(Buffer.from(sha(handle + '\n' + code)), Buffer.from(c.codeHash));
  if (!ok) {
    c.attempts++; if (c.attempts >= POLICY.maxAttempts) delete db.codes[hh]; touch();
    log(`verify ${tag(c.phone)} mismatch ${c.attempts}`);
    return { ok: false, error: c.attempts >= POLICY.maxAttempts ? 'venceu' : 'errado' };
  }
  delete db.codes[hh];
  const token = randomBytes(32).toString('base64url');
  db.sessions[sha(token)] = { phone: c.phone, exp: now + POLICY.sessionMs, born: now };
  touch();
  log(`verify ${tag(c.phone)} ok`);
  return { ok: true, token };
}

const COOKIE = '__Host-prosa_s';
export const sessionCookie = (token) => `${COOKIE}=${token}; Path=/; Max-Age=${POLICY.sessionMs / 1000}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
const tokenOf = (req) => /(?:^|;\s*)__Host-prosa_s=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || '')?.[1];

/** Sessão do pedido ({ id, phone }) ou null. Renova o prazo (no máximo 1x/dia). */
export function session(req) {
  const t = tokenOf(req); if (!t) return null;
  const id = sha(t), s = db.sessions[id], now = Date.now();
  if (!s || s.exp < now) return null;
  const max = (s.born ?? now) + POLICY.sessionMaxMs;
  if (now >= max) { delete db.sessions[id]; touch(); return null; }
  if (s.exp - now < POLICY.sessionMs - 86400e3) { s.exp = Math.min(now + POLICY.sessionMs, max); touch(); }
  return { id, phone: s.phone };
}
export function logout(req, everywhere = false) {
  const t = tokenOf(req); if (!t) return;
  const s = db.sessions[sha(t)];
  if (everywhere && s) { for (const [k, v] of Object.entries(db.sessions)) if (v.phone === s.phone) delete db.sessions[k]; }
  else delete db.sessions[sha(t)];
  touch();
}
export const transportReady = () => !!(EVO_URL && EVO_INSTANCE && EVO_KEY) || DEV_OTP;

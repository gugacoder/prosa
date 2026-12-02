// Vô — em pé escreve, deitado mostra.
const $ = (id) => document.getElementById(id);
const text = $('text'), micBtn = $('btn-mic'), micLabel = $('mic-label'), status = $('status');
const readText = $('read-text'), kbdBtn = $('btn-kbd');

/* ---------------- notas (guardadas no próprio celular) ---------------- */
const KEY = 'prosa.notes.v1';
// migra as notas do nome antigo (vovo.*) sem perder nada
for (const [a, b] of [['vovo.notes.v1', KEY], ['vovo.draft', 'prosa.draft']]) {
  if (localStorage.getItem(a) !== null && localStorage.getItem(b) === null) localStorage.setItem(b, localStorage.getItem(a));
  localStorage.removeItem(a);
}
const loadNotes = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const saveNote = (t) => {
  const notes = loadNotes();
  if (notes[0]?.text === t) return;
  notes.unshift({ text: t, at: new Date().toISOString() });
  localStorage.setItem(KEY, JSON.stringify(notes.slice(0, 5000)));
};
// rascunho sobrevive a fechar o app
text.value = localStorage.getItem('prosa.draft') || '';
const demo = new URLSearchParams(location.search).get('texto');
text.addEventListener('input', () => localStorage.setItem('prosa.draft', text.value));
const setText = (v) => { text.value = v; localStorage.setItem('prosa.draft', v); };

/* ---------------- status ---------------- */
let statusTimer;
function say(msg, err = false, ms = 0) {
  status.textContent = msg; status.classList.toggle('err', err);
  clearTimeout(statusTimer);
  if (ms) statusTimer = setTimeout(() => { status.textContent = ''; }, ms);
}

/* ---------------- orientação = modo ---------------- */
// rotas: / = automático pelo giro · /escrever e /ler fixam o modo (ex.: no PC)
const force = { '/ler': 'ler', '/escrever': 'escrever' }[location.pathname.replace(/\/$/, '')];
// o giro só manda em aparelho de toque (celular/tablet); no computador a tela larga não é "deitado":
// lá se escreve por padrão e se mostra pelo botão (ou Ctrl+Enter), voltando com Esc
const rotates = matchMedia('(pointer: coarse)').matches && 'ontouchstart' in window;
document.body.classList.toggle('desk', !rotates);
if (!rotates) {
  text.placeholder = 'Segure o botão e fale, ou clique aqui pra escrever.\n\nDepois clique em Mostrar (ou Ctrl+Enter).';
  $('read-empty').innerHTML = 'Nada pra mostrar ainda.<br>Fale ou escreva e depois clique em Mostrar.';
}
let deskShow = false;
function isLandscape() {
  if (force) return force === 'ler';
  if (!rotates) return deskShow;
  const t = screen.orientation?.type;
  if (t) return t.startsWith('landscape');
  if (typeof window.orientation === 'number') return Math.abs(window.orientation) === 90;
  return matchMedia('(orientation: landscape)').matches;
}

let reading = false, shown = '';
function applyMode() {
  const land = isLandscape();
  if (land === reading) { if (reading) fitText(); return; }
  reading = land;
  if (reading) enterRead(); else exitRead();
}
function enterRead() {
  text.blur();                         // o teclado some sozinho
  if (recording) stopRecording();
  const t = (force && demo) || text.value.trim();
  shown = t || loadNotes()[0]?.text || '';
  if (t && !(force && demo)) saveNote(t);
  readSpan.textContent = shown;
  $('read').classList.toggle('empty', !shown);
  document.body.classList.add('reading');
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(15);
  $('history').hidden = true;
  fitText();
  keepAwake(true);
}
function exitRead() {
  document.body.classList.remove('reading');
  keepAwake(false);
  if (shown && text.value.trim() === shown) setText('');  // campo limpo pra próxima frase
  updateKbd();
}
let modeTimer;
const scheduleMode = () => { clearTimeout(modeTimer); modeTimer = setTimeout(applyMode, 120); };
screen.orientation?.addEventListener('change', scheduleMode);
window.addEventListener('orientationchange', scheduleMode);
window.addEventListener('resize', scheduleMode);

// ajusta a letra ao maior tamanho que cabe na tela
const readSpan = document.createElement('span'); readText.append(readSpan);
function fitText() {
  if (!reading) return;
  const w = readText.clientWidth, h = readText.clientHeight - 16;
  let lo = 20, hi = 400;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    readText.style.fontSize = mid + 'px';
    const fits = readSpan.offsetHeight <= h && readSpan.offsetWidth <= w && longestWordFits(w);
    fits ? (lo = mid) : (hi = mid);
  }
  readText.style.fontSize = lo + 'px';
}
// não quebra palavra no meio: a maior palavra tem que caber numa linha
const meter = document.createElement('span');
meter.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-weight:700;letter-spacing:.01em';
document.body.appendChild(meter);
function longestWordFits(w) {
  const longest = (readSpan.textContent.split(/\s+/).sort((a, b) => b.length - a.length)[0]) || '';
  meter.style.fontSize = readText.style.fontSize; meter.textContent = longest;
  return meter.offsetWidth <= w;
}

// na leitura nada reage a toque
for (const ev of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'gesturechange', 'dblclick', 'contextmenu']) {
  $('read').addEventListener(ev, (e) => e.preventDefault(), { passive: false });
}

// tela não apaga enquanto ele lê
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* sem suporte: segue */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && reading) keepAwake(true); });

/* ---------------- teclado: só quando eu peço ---------------- */
function updateKbd() {
  const open = document.activeElement === text;
  kbdBtn.classList.toggle('open', open);
  $('kbd-use').setAttribute('href', open ? '#i-kbd-close' : '#i-kbd');
}
const micIcon = (k) => $('mic-use').setAttribute('href', '#i-' + k);
text.addEventListener('focus', updateKbd);
text.addEventListener('blur', updateKbd);
kbdBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();                   // não rouba o foco antes da hora
  if (document.activeElement === text) text.blur();
  else { text.focus(); const n = text.value.length; text.setSelectionRange(n, n); }
});

// tocar numa palavra seleciona a palavra inteira (pra trocar digitando ou falando)
let lastSel = null;
text.addEventListener('click', () => {
  setTimeout(() => {
    const s = text.selectionStart, e = text.selectionEnd;
    if (s !== e) return;
    const v = text.value;
    if (lastSel && s >= lastSel[0] && s <= lastSel[1]) { lastSel = null; return; } // 2º toque: cursor normal
    let a = s, b = s;
    while (a > 0 && /[\p{L}\p{N}'-]/u.test(v[a - 1])) a--;
    while (b < v.length && /[\p{L}\p{N}'-]/u.test(v[b])) b++;
    if (b > a) { text.setSelectionRange(a, b); lastSel = [a, b]; } else lastSel = null;
  }, 0);
});

/* ---------------- voz ---------------- */
let stream = null, recorder = null, chunks = [], recording = false, pressAt = 0, startedByThisPress = false;
const MIME = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
  .find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';

async function startRecording() {
  try {
    if (!stream || !stream.active) stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    say('Sem acesso ao microfone', true, 4000); return false;
  }
  // guarda onde o texto falado vai entrar (seleção atual = trocar trecho)
  insertAt = document.activeElement === text || lastSel
    ? [text.selectionStart, text.selectionEnd] : [text.value.length, text.value.length];
  chunks = [];
  recorder = new MediaRecorder(stream, MIME ? { mimeType: MIME } : undefined);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => send(new Blob(chunks, { type: recorder.mimeType || MIME || 'audio/webm' }));
  recorder.start();
  recording = true;
  micBtn.classList.add('rec'); micIcon('stop'); micLabel.textContent = 'Ouvindo… solte pra parar';
  navigator.vibrate?.(20);
  return true;
}
function stopRecording() {
  if (!recording) return;
  recording = false;
  micBtn.classList.remove('rec');
  recorder.stop();
}

let insertAt = null, pending = 0;
async function send(blob) {
  if (blob.size < 2000) { resetMic(); say('Muito curto', false, 1500); return; }
  pending++; micBtn.classList.add('busy'); micIcon('busy'); micLabel.textContent = 'Transcrevendo…';
  try {
    const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) { say('Sua sessão acabou. Entre de novo pra usar a voz.', true, 5000); setTimeout(() => location.reload(), 2500); return; }
    if (r.status === 429) throw new Error('Muitas falas seguidas. Espere um pouquinho e tente de novo.');
    if (body.code === 'BUSY') throw new Error('Muita gente falando agora. Tente de novo em instantes.');
    if (r.status === 503 && body.code !== 'VOICE_UNAVAILABLE' && body.error !== 'VOICE_UNAVAILABLE') throw new Error('A voz está acordando. Tente de novo em instantes.');
    if (!r.ok) throw new Error('A voz está indisponível agora. Use o teclado, que funciona normal.');
    if (body.text) insertSpoken(body.text);
    else say('Não entendi, fale de novo', false, 2500);
  } catch (e) {
    say(navigator.onLine ? e.message : 'Sem internet. A voz precisa de conexão; o teclado funciona.', true, 5000);
  } finally { pending--; resetMic(); }
}
function insertSpoken(t) {
  const v = text.value; let [a, b] = insertAt || [v.length, v.length];
  a = Math.min(a, v.length); b = Math.min(b, v.length);
  const before = v.slice(0, a), after = v.slice(b);
  if (a !== b) t = t.replace(/[.!?]$/, '');                     // trocando um trecho: sem ponto final
  const sep1 = before && !/\s$/.test(before) ? ' ' : '';
  const sep2 = after && !/^\s/.test(after) ? ' ' : '';
  setText(before + sep1 + t + sep2 + after);
  const caret = (before + sep1 + t).length;
  text.setSelectionRange(caret, caret);
  lastSel = null;
}
function resetMic() {
  if (pending) return;
  micBtn.classList.remove('busy', 'rec'); micIcon('mic'); micLabel.textContent = 'Segure para falar';
}

// segurar = fala enquanto segura · toque rápido = liga, outro toque = desliga
micBtn.addEventListener('pointerdown', async (e) => {
  e.preventDefault();
  if (pending) return;
  if (recording) { stopRecording(); startedByThisPress = false; return; }
  pressAt = Date.now();
  startedByThisPress = await startRecording();
});
const release = () => {
  if (startedByThisPress && recording && Date.now() - pressAt > 450) stopRecording();
  else if (startedByThisPress && recording) micLabel.textContent = 'Ouvindo… toque pra parar';
  startedByThisPress = false;
};
micBtn.addEventListener('pointerup', release);
micBtn.addEventListener('pointercancel', release);
micBtn.addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------------- limpar / histórico ---------------- */
$('btn-clear').addEventListener('click', () => {
  if (!text.value) return;
  const prev = text.value; setText('');
  say('Limpo · toque para desfazer', false, 4000);
  status.onclick = () => { setText(prev); say('', false); status.onclick = null; };
});

const fmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
$('btn-history').addEventListener('click', () => {
  text.blur();
  const list = $('history-list'); list.innerHTML = '';
  const notes = loadNotes();
  if (!notes.length) list.innerHTML = '<li class="empty"><b>Nenhuma prosa ainda.</b><br>Cada frase que você mostrar virando o celular fica guardada aqui, com dia e hora, pra relembrar depois. Toque numa delas pra mostrar de novo.</li>';
  for (const n of notes) {
    const li = document.createElement('li');
    const time = document.createElement('time'); time.textContent = fmt.format(new Date(n.at));
    li.append(time, document.createTextNode(n.text));
    li.addEventListener('click', () => { setText(n.text); $('history').hidden = true; });
    list.append(li);
  }
  $('history').hidden = false;
});
$('btn-history-close').addEventListener('click', () => { $('history').hidden = true; });

/* ---------------- sem internet: a voz não funciona, o teclado sim ---------------- */
function onlineStatus() {
  document.body.classList.toggle('offline', !navigator.onLine);
  if (!navigator.onLine) say('Sem internet · a voz não funciona, use o teclado', true);
  else if (status.classList.contains('err') && status.textContent.startsWith('Sem internet')) say('Conectado de novo', false, 2000);
}
addEventListener('online', onlineStatus); addEventListener('offline', onlineStatus);

/* ---------------- atualização: só quando eu tocar ---------------- */
const updateBtn = $('update');
let hadController = !!navigator.serviceWorker?.controller;
let waitingSW = null;
function offerUpdate(sw) { waitingSW = sw; updateBtn.hidden = false; }
updateBtn.addEventListener('click', () => {
  if (!waitingSW) return;
  updateBtn.textContent = 'Atualizando…';
  waitingSW.postMessage('SKIP_WAITING');
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(sw);
      });
    });
    // procura versão nova ao voltar pro app
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  // versão nova assumiu: recarrega sozinho só se não há conversa em andamento; senão, oferece o toque
  let reloading = false;
  const reloadNow = () => { if (!reloading) { reloading = true; location.reload(); } };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }          // primeira instalação: nada a fazer
    if (!reading && !text.value.trim()) reloadNow();
    else { waitingSW = null; updateBtn.hidden = false; updateBtn.onclick = reloadNow; }
  });
}

/* ---------------- computador: mostrar por botão ---------------- */
const setDeskShow = (v) => { deskShow = v; applyMode(); };
$('btn-show').addEventListener('click', () => setDeskShow(true));
$('btn-back').addEventListener('click', () => setDeskShow(false));
addEventListener('keydown', (e) => {
  if (rotates || force) return;
  if (e.key === 'Escape' && reading) setDeskShow(false);
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !reading) { e.preventDefault(); setDeskShow(true); }
});

/* ---------------- tema: claro | automático (padrão) | escuro ---------------- */
// preferência do aparelho (localStorage); o <head> aplica antes da pintura, sem piscar
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const themePref = () => localStorage.getItem('prosa.theme') || 'auto';
const effective = () => { const p = themePref(); return p === 'auto' ? (darkMQ.matches ? 'dark' : 'light') : p; };
function applyTheme() {
  const p = themePref();
  if (p === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = p;
  const eff = effective();
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = eff === 'dark' ? '#0B0B0B' : '#FFF8E7';
  for (const img of document.querySelectorAll('.brand-logo-h')) img.src = `/assets/${eff}/logo-h-${eff}.svg`;
  for (const b of document.querySelectorAll('[data-theme-opt]')) b.setAttribute('aria-checked', String(b.dataset.themeOpt === p));
}
document.querySelectorAll('[data-theme-opt]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.themeOpt === 'auto') localStorage.removeItem('prosa.theme'); else localStorage.setItem('prosa.theme', b.dataset.themeOpt);
  applyTheme();
}));
darkMQ.addEventListener('change', applyTheme);
applyTheme();

/* ---------------- ajustes e conta (fora do caminho rápido) ---------------- */
$('btn-prefs').addEventListener('click', async () => {
  text.blur(); $('prefs').hidden = false;
  // conta: o login expõe GET /api/me -> { phone }; sem isso a seção fica escondida
  try {
    const r = await fetch('/api/me', { cache: 'no-store' });
    if (r.ok) { const me = await r.json(); if (me.phone) { $('account-phone').textContent = me.phone; $('pref-account').hidden = false; } }
  } catch { /* offline */ }
});
$('btn-prefs-close').addEventListener('click', () => { $('prefs').hidden = true; });
$('btn-howto').addEventListener('click', () => { $('prefs').hidden = true; $('welcome').hidden = false; });
$('btn-logout').addEventListener('click', async () => {
  $('btn-logout').disabled = true;
  // só está saído se o servidor confirmou: sem rede o cookie continuaria vivo e a pessoa acharia que saiu
  let ok = false;
  try { ok = (await fetch('/api/sair', { method: 'POST' })).ok; } catch {}
  if (!ok) { $('btn-logout').disabled = false; say('Sem conexão: não deu pra sair agora. Tente de novo com internet.', true, 5000); return; }
  localStorage.removeItem('prosa.draft');
  await forgetDevice();
  location.replace('/');
});

/* ---------------- sessão ---------------- */
// apaga a casca guardada e o SW: depois de sair, nada abre o app sem passar pelo login.
// As frases do histórico ficam (são deste celular e o texto da tela de Ajustes promete isso).
async function forgetDevice() {
  try { for (const k of await caches.keys()) if (k.startsWith('prosa-')) await caches.delete(k); } catch {}
  try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); } catch {}
}
// ao abrir e ao voltar pro app: confere a sessão; 401 = saiu ou venceu -> vai pro login
async function checkSession() {
  if (!navigator.onLine) return;               // offline não dá pra conferir; ao voltar a rede, confere
  if (/^(localhost|127.0.0.1)$/.test(location.hostname)) return;  // dev local roda sem login
  try {
    const r = await fetch('/api/me', { cache: 'no-store' });
    if (r.status === 401) { await forgetDevice(); location.replace('/'); return; }
    // histórico atrelado a quem entrou: outro número neste aparelho não herda as frases do anterior
    const me = r.ok ? await r.json() : null;
    if (me?.phone) {
      const prev = localStorage.getItem('prosa.owner');
      if (prev && prev !== me.phone) { localStorage.removeItem(KEY); localStorage.removeItem('prosa.draft'); text.value = ''; text.dispatchEvent(new Event('input')); }
      localStorage.setItem('prosa.owner', me.phone);
    }
  } catch { /* rede caiu no meio */ }
}
checkSession();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSession(); });
addEventListener('online', checkSession);

/* ---------------- altura viva pelo visualViewport ---------------- */
// sem detectar standalone nem somar pixels: só obedece à altura que o navegador entrega agora
const vv = window.visualViewport;
const VV_ON = localStorage.getItem('prosa.vv') !== '0';           // ligado por padrão; o diagnóstico pode desligar pra comparar
function syncHeight() {
  if (!vv || !VV_ON) return;
  document.documentElement.style.setProperty('--app-h', `${Math.round(vv.height)}px`);
  if (reading) fitText();
}
if (vv && VV_ON) {
  document.documentElement.classList.add('vv');
  vv.addEventListener('resize', syncHeight); vv.addEventListener('scroll', syncHeight);
  addEventListener('orientationchange', () => setTimeout(syncHeight, 300));
  syncHeight();
}

/* ---------------- diagnóstico temporário ---------------- */
const diagLog = [];
function diagSnap(label) {
  const inset = getComputedStyle($('diag-probe')).paddingBottom;
  diagLog.push(`${label}: inner ${innerHeight} · vv ${vv ? Math.round(vv.height) : '-'} · screen ${screen.height} · ` +
    `standalone ${matchMedia('(display-mode: standalone)').matches} · inset-bottom ${inset} · body ${document.body.offsetHeight} · ` +
    `write-pb ${getComputedStyle($('write')).paddingBottom} · inset-top ${getComputedStyle($('diag-top')).paddingTop} · ` +
    [...document.querySelectorAll('.diag-h')].map((d) => `${d.dataset.u} ${Math.round(d.getBoundingClientRect().height)}`).join(' · ') +
    ` · html ${document.documentElement.clientHeight} · write-bottom ${Math.round($('write').getBoundingClientRect().bottom)}`);
  $('diag-out').textContent = `correção vv: ${VV_ON ? 'LIGADA' : 'desligada'}\n` + diagLog.slice(-8).join('\n');
}
$('diag-fix').textContent = VV_ON ? 'Desligar correção e recarregar' : 'Ligar correção e recarregar';
$('diag-fix').addEventListener('click', () => { localStorage.setItem('prosa.vv', VV_ON ? '0' : '1'); location.reload(); });
$('diag-close').addEventListener('click', () => { localStorage.removeItem('prosa.diag'); $('diag').hidden = true; });
$('btn-diag').addEventListener('click', () => { localStorage.setItem('prosa.diag', '1'); $('prefs').hidden = true; $('diag').hidden = false; diagSnap('abriu'); });
if (localStorage.getItem('prosa.diag')) { $('diag').hidden = false; diagSnap('início'); }
if (vv) vv.addEventListener('resize', () => { if (!$('diag').hidden) diagSnap('resize'); });
addEventListener('orientationchange', () => setTimeout(() => { if (!$('diag').hidden) diagSnap('giro'); }, 500));
text.addEventListener('blur', () => setTimeout(() => { if (!$('diag').hidden) diagSnap('fechou teclado'); }, 400));

/* ---------------- primeira vez ---------------- */
if (!localStorage.getItem('prosa.welcomed') && !demo) $('welcome').hidden = false;
$('btn-welcome').addEventListener('click', () => { localStorage.setItem('prosa.welcomed', '1'); $('welcome').hidden = true; });

/* ---------------- início ---------------- */
if (force && demo && !isLandscape()) text.value = demo;
applyMode(); updateKbd(); onlineStatus();

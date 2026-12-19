/**
 * renderer.js — Honest Boost · Interface nova (do zero)
 * =====================================================
 * ARQUITETURA
 * - Shell fixo no index.html: rail de navegação, top bar (Desfazer visível),
 *   coluna de telemetria ao vivo, área de tela única (#screen).
 * - Cada tela é uma função render<Nome>(el) que monta seu DOM a partir do
 *   estado central e liga seus próprios eventos. Trocar de tela descarta o
 *   DOM anterior (sem painéis escondidos acumulados).
 * - Estado central `S`: snapshot (polling 1,5s), catálogo (lazy + cache),
 *   licença, safe mode, históricos locais e caches por tela.
 * - Motor intocado: tudo passa por window.hbDesktop (preload). Nenhum canal
 *   novo, nenhum dado inventado — sensor ausente renderiza "—".
 * - Desfazer: pilha de sessão com closures de reversão (opt remove/apply,
 *   perf undo, tournament off, DNS restore), falha mantém a entrada.
 * - Segurança de render: todo texto vindo do motor/IA passa por esc().
 */
'use strict';

/* ================= utilidades ================= */
const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const api = window.hbDesktop || {};
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const fmtGB = (bytes) => (bytes == null || isNaN(bytes) ? '—' : (bytes / 1e9).toFixed(1).replace('.', ','));
const fmtBytes = (b) => {
  if (b == null || isNaN(b)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let n = b;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
};
const fmtDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
};
const fmtTime = (d = new Date()) => d.toLocaleTimeString('pt-BR', { hour12: false });
const ls = {
  get(k, fb) { try { const v = localStorage.getItem(k); return v == null ? fb : JSON.parse(v); } catch { return fb; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
async function call(fn, ...args) {
  try { return await fn(...args); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

/* ================= ícones (SVG inline) ================= */
const I = (paths, fill = false) => `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICON = {
  dashboard: I('<rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/>'),
  bolt: I('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>'),
  gauge: I('<path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>'),
  trash: I('<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
  monitor: I('<rect x="2" y="3" width="20" height="14"/><path d="M8 21h8M12 17v4"/>'),
  gear: I('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  globe: I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.9 5.7 3.9 9s-1.4 6.4-3.9 9c-2.5-2.6-3.9-5.7-3.9-9S9.5 5.6 12 3z"/>'),
  shield: I('<path d="M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10z"/>'),
  restore: I('<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/>'),
  clock: I('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  sliders: I('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'),
  lock: I('<rect x="3" y="11" width="18" height="10"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  spark: I('<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  cpu: I('<rect x="5" y="5" width="14" height="14"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>'),
  ram: I('<rect x="2" y="7" width="20" height="8"/><path d="M6 7v8M10 7v8M14 7v8M18 7v8M6 15v3M12 15v3M18 15v3"/>'),
  disk: I('<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>'),
  wifi: I('<path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/>'),
  temp: I('<path d="M14 4a2 2 0 1 0-4 0v9.3a4.5 4.5 0 1 0 4 0z"/>'),
  search: I('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'),
  bell: I('<path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/>'),
  moon: I('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  refresh: I('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>'),
  activity: I('<path d="M22 12h-4l-3 8L9 4l-3 8H2"/>'),
  cmd: I('<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/>'),
  check: I('<path d="M20 6 9 17l-5-5"/>'),
  x: I('<path d="M18 6 6 18M6 6l12 12"/>'),
  warn: I('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'),
  game: I('<path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/><path d="M17.3 5H6.7a4.7 4.7 0 0 0-4.6 5.6l.9 4.9A3 3 0 0 0 7.4 17l1.7-1.7h5.8L16.6 17a3 3 0 0 0 4.4-1.5l.9-4.9A4.7 4.7 0 0 0 17.3 5z"/>'),
  eye: I('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'),
  power: I('<path d="M12 2v10M18.4 6.6a8 8 0 1 1-12.8 0"/>'),
  key: I('<circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 9.5-9.5M17 5l3 3M14 8l2.5 2.5"/>'),
  copy: I('<rect x="9" y="9" width="12" height="12"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  download: I('<path d="M12 3v12m0 0 4.5-4.5M12 15 7.5 10.5"/><path d="M4 19h16"/>'),
  upload: I('<path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5"/><path d="M4 19h16"/>'),
  trophy: I('<path d="M8 21h8M12 17v4M7 4h10v6a5 5 0 0 1-10 0z"/><path d="M7 6H4a2 2 0 0 0 2 4h1M17 6h3a2 2 0 0 1-2 4h-1"/>'),
  mouse: I('<rect x="7" y="2.5" width="10" height="19" rx="5"/><path d="M12 6v3.5"/>'),
  layers: I('<path d="m12 2 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>'),
  music: I('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'),
  play: I('<polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none"/>'),
  pause: I('<rect x="5" y="4" width="4.5" height="16" fill="currentColor" stroke="none"/><rect x="14.5" y="4" width="4.5" height="16" fill="currentColor" stroke="none"/>'),
  next: I('<polygon points="5 4 15 12 5 20 5 4" fill="currentColor" stroke="none"/><rect x="17" y="4" width="3" height="16" fill="currentColor" stroke="none"/>'),
  prev: I('<polygon points="19 4 9 12 19 20 19 4" fill="currentColor" stroke="none"/><rect x="4" y="4" width="3" height="16" fill="currentColor" stroke="none"/>'),
};

/* ================= navegação ================= */
const NAV = [
  { group: 'Principal', items: [
    { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', tip: 'Centro de controle' },
    { id: 'optimizations', label: 'Otimizações', icon: 'bolt', tip: 'Catálogo completo' },
    { id: 'performance', label: 'Performance', icon: 'gauge', tip: 'Presets, benchmark, jogos' },
    { id: 'cleaning', label: 'Limpeza', icon: 'trash', tip: 'Cache, disco e espaço' },
  ]},
  { group: 'Sistema', items: [
    { id: 'monitor', label: 'Monitor', icon: 'monitor', tip: 'Processos e hardware' },
    { id: 'services', label: 'Serviços', icon: 'gear', tip: 'Estado do Windows' },
    { id: 'internet', label: 'Internet', icon: 'globe', tip: 'Ping, jitter e DNS' },
  ]},
  { group: 'Proteção', items: [
    { id: 'security', label: 'Segurança', icon: 'shield', tip: 'Defender e integridade' },
    { id: 'restoration', label: 'Restauração', icon: 'restore', tip: 'Backups e rollback' },
    { id: 'history', label: 'Histórico', icon: 'clock', tip: 'Auditoria e desfazer', badge: 'history' },
  ]},
  { group: 'Inteligência', items: [
    { id: 'ai', label: 'Assistente IA', icon: 'spark', tip: 'Diagnóstico e chat' },
  ]},
  { group: 'Conta', items: [
    { id: 'settings', label: 'Configurações', icon: 'sliders', tip: 'Preferências do app' },
    { id: 'auth', label: 'Licença', icon: 'lock', tip: 'Conta e ativação' },
  ]},
];
const NAV_FLAT = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })));

/* ================= estado central ================= */
const S = {
  screen: 'dashboard',
  info: null,            // app:info
  auth: null,            // {ok, tier, user, info} | {ok:false,...}
  safeMode: false,
  admin: false,
  snapshot: null,
  hist: { cpu: [], ram: [], gpu: [], net: [], temp: [] },
  catalog: null,
  catalogLoading: null,
  preset: ls.get('hb.preset', 'custom'),
  powerPlan: null,
  recovery: null,
  defender: null,
  lastSlowFetch: 0,
  notifications: [],
  log: [],
  history: ls.get('hb.history', []),
  busy: new Set(),
  cache: {},             // caches por tela (benchmark, games, etc.)
  aiChat: [],            // {role, content}
  media: null,           // sessão SMTC atual (media:now)
  mediaAt: 0,            // quando a sessão foi lida (interpolação)
  update: null,
};
const licensed = () => !!(S.auth && S.auth.ok);
const planLabel = (t) => ({ basic: 'Básico', pro: 'Pro', premium: 'Pro', starter: 'Starter', trial: 'Trial' }[String(t || '').toLowerCase()] || (t ? String(t) : '—'));

/* ================= histórico local + log ================= */
function addHistory(type, label, status = 'success', detail = '', items = null) {
  const entry = { type, label, status, detail, date: new Date().toISOString() };
  // Itens por receita {id,name,status,reason?}: é o que permite ao
  // histórico e à IA dizerem QUAL otimização falhou e por quê.
  if (Array.isArray(items) && items.length) entry.items = items;
  S.history.unshift(entry);
  S.history = S.history.slice(0, 200);
  ls.set('hb.history', S.history);
  paintRailBadges();
}
/* Resumo de um lote (recomendadas/preset/batch): contagens + falhas com
 * nome e motivo. Antes só as contagens iam pro toast/histórico e o
 * detalhe de `res.results` era descartado — "1 falhou" sem dizer qual. */
function batchSummary(res) {
  const results = (res && res.results) || [];
  const failures = (res && res.failures && res.failures.length)
    ? res.failures
    : results.filter((x) => !x.ok).map((x) => ({
      id: x.id, name: x.name || x.id, status: x.status || 'failed',
      reason: x.reason || x.message || 'O Windows recusou a alteração sem informar o motivo.',
    }));
  const appliedNames = results.filter((x) => x.ok).map((x) => x.name || x.id);
  const items = results.map((x) => (x.ok
    ? { id: x.id, name: x.name || x.id, status: 'applied' }
    : { id: x.id, name: x.name || x.id, status: x.status || 'failed', reason: x.reason || x.message || '' }));
  const failLines = failures.map((f) => `✗ ${f.name} — ${f.reason}`);
  const detail = [
    appliedNames.length ? `Aplicadas: ${appliedNames.join(', ')}` : '',
    ...failLines,
  ].filter(Boolean).join('\n');
  const toastBody = (applied, extra = '') => {
    const head = `${applied} aplicadas${failures.length ? ` · ${failures.length} falharam` : ''}${extra}`;
    if (!failures.length) return head;
    const shown = failLines.slice(0, 3).join('\n');
    const more = failLines.length > 3 ? `\n…e mais ${failLines.length - 3} — detalhe completo em Histórico.` : '';
    return `${head}\n${shown}${more}`;
  };
  return { failures, appliedNames, items, detail, toastBody };
}
function logEvent(text, kind = '') {
  S.log.unshift({ at: new Date(), text, kind });
  S.log = S.log.slice(0, 60);
  paintLog();
}
function paintLog() {
  const el = $('event-log'); if (!el) return;
  el.innerHTML = S.log.map((e) => `<div class="log-line ${esc(e.kind)}"><b>${fmtTime(e.at)}</b><span>${esc(e.text)}</span></div>`).join('')
    + '<div class="log-cursor">aguardando comando<span class="blink">_</span></div>';
}

/* ================= toasts + notificações ================= */
function toast(title, body = '', kind = 'info') {
  const box = $('toasts');
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.innerHTML = `<span class="toast-ico">${kind === 'success' ? ICON.check : kind === 'error' ? ICON.x : kind === 'warn' ? ICON.warn : ICON.spark}</span>
    <div class="toast-copy"><b>${esc(title)}</b>${body ? `<p>${esc(body)}</p>` : ''}</div>
    <button class="toast-x" aria-label="Fechar">${ICON.x}</button>`;
  t.querySelector('.toast-x').onclick = () => t.remove();
  box.appendChild(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 350); }, kind === 'error' ? 7000 : 4500);
  S.notifications.unshift({ title, body, kind, at: new Date() });
  S.notifications = S.notifications.slice(0, 30);
  paintNotifyBadge();
  logEvent(title, kind === 'error' ? 'err' : kind === 'success' ? 'ok' : '');
}
function paintNotifyBadge() {
  const b = $('notify-badge'); if (!b) return;
  b.textContent = S.notifications.length;
  b.classList.toggle('hidden', !S.notifications.length);
}

/* ================= modal ================= */
function openModal(html, { wide = false } = {}) {
  const root = $('modal-root');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <button class="modal-x" aria-label="Fechar">${ICON.x}</button>${html}</div></div>`;
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  root.querySelector('.modal-backdrop').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) close(); });
  root.querySelector('.modal-x').onclick = close;
  const first = root.querySelector('input,textarea,button.btn-primary');
  if (first) setTimeout(() => first.focus(), 60);
  return { root, close };
}
function confirmModal({ title, body, confirmLabel = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    const { root, close } = openModal(`
      <div class="modal-head"><span class="modal-ico ${danger ? 'danger' : ''}">${danger ? ICON.warn : ICON.shield}</span>
      <div><h3>${esc(title)}</h3><p>${esc(body)}</p></div></div>
      <div class="modal-actions">
        <button class="btn btn-ghost" data-act="cancel">Cancelar</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${esc(confirmLabel)}</button>
      </div>`);
    root.querySelector('[data-act="cancel"]').onclick = () => { close(); resolve(false); };
    root.querySelector('[data-act="ok"]').onclick = () => { close(); resolve(true); };
  });
}

/* ================= pilha de Desfazer ================= */
const Undo = {
  stack: [],
  seq: 0,
  push(label, undoFn) {
    this.stack.push({ id: ++this.seq, label, at: new Date(), undoFn });
    if (this.stack.length > 30) this.stack.shift();
    this.paint();
  },
  async undoLast() {
    const top = this.stack[this.stack.length - 1];
    if (!top || S.busy.has('undo')) return;
    S.busy.add('undo'); this.paint();
    try {
      const r = await top.undoFn();
      if (r === false || (r && r.ok === false)) throw new Error((r && (r.error || r.message)) || 'O motor recusou a reversão.');
      this.stack.pop();
      addHistory('undo', `Desfeito: ${top.label}`);
      toast('Alteração desfeita', top.label, 'success');
      await refreshCatalog(true);
      rerender();
    } catch (e) {
      toast('Não consegui desfazer', `${top.label} — ${e.message}`, 'error');
    } finally { S.busy.delete('undo'); this.paint(); }
  },
  async undoTo(id) {
    while (this.stack.length && this.stack[this.stack.length - 1].id >= id) {
      const before = this.stack.length;
      await this.undoLast();
      if (this.stack.length === before) break; // falhou: para
    }
  },
  paint() {
    const btn = $('btn-undo'); if (!btn) return;
    const top = this.stack[this.stack.length - 1];
    btn.disabled = !top || S.busy.has('undo');
    btn.classList.toggle('armed', !!top);
    $('undo-label').textContent = top ? `Desfazer: ${top.label}` : 'Desfazer';
    const c = $('undo-count');
    c.textContent = this.stack.length;
    c.classList.toggle('hidden', !this.stack.length);
  },
};

/* ================= componentes ================= */
const panel = (title, body, { cls = '', right = '', code = '' } = {}) => `
  <section class="panel ${cls}">
    <header class="panel-head"><h3>${code ? `<span class="panel-code mono">${esc(code)}</span>` : ''}${esc(title)}</h3><div class="panel-right">${right}</div></header>
    <div class="panel-body">${body}</div>
  </section>`;
const screenHead = (title, sub, right = '') => `
  <div class="screen-head">
    <div><h2>${title}</h2><p class="mono">${esc(sub)}</p></div>
    <div class="screen-head-right">${right}</div>
  </div>`;
const empty = (text) => `<div class="empty mono">${esc(text)}</div>`;
const spinner = (text = 'CARREGANDO…') => `<div class="loading mono"><span class="spin"></span>${esc(text)}</div>`;
// Stale-while-revalidate por painel: se já há dado em cache, pinta na hora e
// revalida atrás; spinner só na primeira carga. Timeout de UI: se o motor
// não responder em 25s, mostra erro amigável em vez de girar para sempre.
const _swrInflight = new Set();
async function swrLoad(key, fetcher, paint) {
  const cached = S.cache[key];
  if (cached !== undefined) paint(cached);
  if (_swrInflight.has(key)) return cached;
  _swrInflight.add(key);
  try {
    const fresh = await Promise.race([
      fetcher(),
      new Promise((resolve) => setTimeout(() => resolve({ __timeout: true }), 25000)),
    ]);
    if (fresh && fresh.__timeout) {
      if (cached === undefined) paint(null, 'O Windows demorou para responder. Troque de aba e volte, ou tente de novo.');
      return cached;
    }
    S.cache[key] = fresh;
    paint(fresh);
    return fresh;
  } finally {
    _swrInflight.delete(key);
  }
}
const toggle = (on, attrs = '', label = 'Alternar') => `
  <button class="tgl ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(label)}" ${attrs}><span class="tgl-knob"></span></button>`;
const meter = (pct, cls = '') => `<div class="meter ${cls}"><i style="width:${pct == null ? 0 : clamp(pct, 0, 100)}%"></i></div>`;
const segMeter = (pct, n = 14) => {
  const filled = pct == null ? 0 : Math.round(clamp(pct, 0, 100) / 100 * n);
  return `<div class="seg-meter">${Array.from({ length: n }, (_, i) => `<i class="${i < filled ? 'f' : ''} ${pct >= 85 && i < filled ? 'hot' : ''}"></i>`).join('')}</div>`;
};
const statCard = (label, value, sub = '', icon = '') => `
  <div class="stat-card">${icon ? `<span class="stat-ico">${ICON[icon] || ''}</span>` : ''}
    <div><small class="mono">${esc(label)}</small><b>${value}</b>${sub ? `<span class="stat-sub">${esc(sub)}</span>` : ''}</div></div>`;
function sparkline(values, { w = 220, h = 36, max = 100, color = '#60A5FA' } = {}) {
  const vals = values.filter((v) => typeof v === 'number');
  if (vals.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line x1="0" y1="${h - 2}" x2="${w}" y2="${h - 2}" class="spark-base"/></svg>`;
  const top = max || Math.max(...vals, 1);
  const pts = vals.map((v, i) => [i / (vals.length - 1) * w, h - 3 - clamp(v / top, 0, 1) * (h - 8)]);
  const line = pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <polygon points="0,${h} ${line} ${w},${h}" fill="${color}" opacity="0.14"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.8"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="2.6" fill="${color}"/></svg>`;
}
function requireLicense() {
  if (licensed()) return true;
  toast('Licença necessária', 'Ative sua licença para aplicar alterações.', 'warn');
  navigate('auth');
  return false;
}
function busyBtn(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin sm"></span>${esc(label || 'Processando…')}`; }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}

/* ================= catálogo ================= */
const CAT_CODE = { Sistema: 'SYS', Jogo: 'GPU', Energia: 'CPU', Privacidade: 'PRV', 'Manutenção': 'MNT', Ferramentas: 'TL', Hardware: 'HW', Input: 'INP', 'Memória': 'RAM', Rede: 'NET' };
const CAT_COLOR = { Sistema: '#60A5FA', Jogo: '#F472B6', Energia: '#F59E0B', Privacidade: '#A78BFA', 'Manutenção': '#34D399', Ferramentas: '#94A3B8', Hardware: '#FB923C', Input: '#38BDF8', 'Memória': '#2DD4BF', Rede: '#22D3EE' };
const allOpts = () => (S.catalog ? [...(S.catalog.recommended || []), ...(S.catalog.optional || [])] : []);
const optById = (id) => allOpts().find((o) => o.id === id);
const isApplied = (o) => !!(o && o.status && o.status.level === 'APPLIED');
function optCode(o) {
  const list = allOpts().filter((x) => x.category === o.category);
  const idx = list.findIndex((x) => x.id === o.id) + 1;
  return `${CAT_CODE[o.category] || 'OPT'}-${String(idx).padStart(2, '0')}`;
}
function score() {
  const rec = S.catalog?.recommended || [];
  if (!rec.length) return null;
  const applied = rec.filter(isApplied).length;
  return { pct: Math.round(applied / rec.length * 100), applied, total: rec.length, pending: rec.length - applied };
}
async function ensureCatalog() {
  if (S.catalog) return S.catalog;
  if (!S.catalogLoading) {
    S.catalogLoading = call(api.getCatalog).then((r) => {
      S.catalogLoading = null;
      if (r && r.ok && r.catalog) { S.catalog = r.catalog; return S.catalog; }
      return null;
    });
  }
  return S.catalogLoading;
}
async function refreshCatalog(silent = false) {
  if (S.catalogLoading) return S.catalogLoading;
  const r = await call(api.getCatalog);
  if (r && r.ok && r.catalog) S.catalog = r.catalog;
  else if (!silent) toast('Catálogo indisponível', (r && r.error) || 'O motor não respondeu.', 'error');
  return S.catalog;
}

/* ================= ações de otimização ================= */
function resultError(r, fallback) {
  if (!r) return fallback;
  if (r.code === 'license_required') return 'Licença necessária para aplicar alterações.';
  return r.error || r.message || (r.result && r.result.message) || fallback;
}
async function doApply(id, btn) {
  if (!requireLicense() || S.busy.has('opt:' + id)) return;
  const o = optById(id);
  if (o && o.kind === 'guide') return showGuide(o);
  S.busy.add('opt:' + id); busyBtn(btn, true, 'Aplicando…');
  const r = await call(api.applyOptimization, id);
  S.busy.delete('opt:' + id);
  const res = r && r.result;
  if (r && r.ok && res && res.ok) {
    addHistory('apply', o ? o.name : id);
    Undo.push(o ? o.name : id, async () => {
      const u = await call(api.removeOptimization, id);
      if (!u || !u.ok) return { ok: false, error: resultError(u, 'Falha ao remover.') };
      return { ok: true };
    });
    toast('Otimização aplicada', o ? o.name : id, 'success');
  } else {
    addHistory('apply', o ? o.name : id, 'error', (res && (res.reason || res.message)) || resultError(r, ''),
      res ? [{ id, name: res.name || (o ? o.name : id), status: res.status || 'failed', reason: res.reason || res.message || '' }] : null);
    toast('Não foi possível aplicar', resultError(r, 'O motor recusou a alteração.'), 'error');
    if (res && res.admin) offerAdmin();
  }
  await refreshCatalog(true); rerender();
}
async function doRemove(id, btn) {
  if (!requireLicense() || S.busy.has('opt:' + id)) return;
  const o = optById(id);
  S.busy.add('opt:' + id); busyBtn(btn, true, 'Removendo…');
  const r = await call(api.removeOptimization, id);
  S.busy.delete('opt:' + id);
  if (r && r.ok) {
    addHistory('remove', o ? o.name : id);
    Undo.push(`Remoção de ${o ? o.name : id}`, async () => {
      const u = await call(api.applyOptimization, id);
      return u && u.ok && u.result && u.result.ok ? { ok: true } : { ok: false, error: resultError(u, 'Falha ao reaplicar.') };
    });
    toast('Otimização removida', o ? o.name : id, 'success');
  } else toast('Não foi possível remover', resultError(r, 'O motor recusou.'), 'error');
  await refreshCatalog(true); rerender();
}
function showGuide(o) {
  const steps = (o.steps || []).map((s, i) => `<li><b class="mono">${String(i + 1).padStart(2, '0')}</b><span>${esc(s)}</span></li>`).join('');
  const links = (o.links || []).map((l) => `<button class="btn btn-ghost btn-sm" data-link="${esc(typeof l === 'string' ? l : l.url || '')}">${esc(typeof l === 'string' ? l : l.label || l.url || 'Abrir')}</button>`).join('');
  const { root } = openModal(`
    <div class="modal-head"><span class="modal-ico">${ICON.eye}</span>
      <div><h3>${esc(o.name)}</h3><p>${esc(o.summary || '')}</p></div></div>
    ${steps ? `<ol class="guide-steps">${steps}</ol>` : empty('Sem passos detalhados no catálogo.')}
    ${links ? `<div class="modal-actions">${links}</div>` : ''}`, { wide: true });
  $$('[data-link]', root).forEach((b) => b.onclick = () => { if (/^https:\/\//.test(b.dataset.link)) window.open(b.dataset.link, '_blank'); });
}
async function offerAdmin() {
  const ok = await confirmModal({ title: 'Precisa de administrador', body: 'Esta alteração exige privilégios de administrador. Reiniciar o Honest Boost como administrador?', confirmLabel: 'Reiniciar como admin' });
  if (ok) { const r = await call(api.restartAsAdmin); if (!r || !r.ok) toast('Não reiniciou', resultError(r, ''), 'error'); }
}
async function undoBatch(ids) {
  const failed = [];
  for (const id of [...ids].reverse()) {
    const r = await call(api.removeOptimization, id);
    if (!r || !r.ok) failed.push(id);
  }
  if (failed.length) return { ok: false, error: `${failed.length} item(ns) não reverteram.` };
  return { ok: true };
}
async function registerPerfUndo(label, beforeIds) {
  const r = await call(api.getPerfHistory);
  const entries = (r && r.entries) || [];
  const fresh = entries.find((e) => !beforeIds.has(e.id) && !e.undone);
  if (!fresh) return false;
  Undo.push(label, async () => {
    const u = await call(api.undoPerfChange, fresh.id);
    if (!u || !u.ok) return { ok: false, error: resultError(u, 'Falha ao reverter.') };
    const res = u.result || {};
    if (res.unsupported && res.unsupported.length) toast('Reversão parcial', `Sem reversão automática: ${res.unsupported.join(', ')}`, 'warn');
    return { ok: true };
  });
  return true;
}
async function perfIdsBefore() {
  const r = await call(api.getPerfHistory);
  return new Set(((r && r.entries) || []).map((e) => e.id));
}
function progressModal(title) {
  const { root, close } = openModal(`
    <div class="modal-head"><span class="modal-ico">${ICON.bolt}</span>
      <div><h3>${esc(title)}</h3><p class="mono" id="prog-label">PREPARANDO…</p></div></div>
    <div class="prog-track"><i id="prog-fill"></i></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="prog-cancel">Cancelar</button></div>`);
  return {
    set(done, total, label) {
      const f = root.querySelector('#prog-fill'); const l = root.querySelector('#prog-label');
      if (f) f.style.width = total ? `${clamp(done / total * 100, 0, 100)}%` : '8%';
      if (l) l.textContent = label || `${done}/${total}`;
    },
    onCancel(fn) { const b = root.querySelector('#prog-cancel'); if (b) b.onclick = fn; },
    close,
  };
}
async function doApplyRecommended(btn) {
  if (!requireLicense() || S.busy.has('recommended')) return;
  S.busy.add('recommended'); busyBtn(btn, true, 'Otimizando…');
  const prog = progressModal('Executando otimização recomendada');
  prog.onCancel(() => call(api.cancelBatch));
  const off = api.onOptProgress ? api.onOptProgress((p) => {
    if (p.phase === 'scan') prog.set(0, 0, 'ESCANEANDO SISTEMA…');
    else prog.set(p.done || 0, p.total || 0, `APLICANDO ${p.done || 0}/${p.total || 0}${p.id ? ' · ' + p.id : ''}`);
  }) : null;
  const before = await perfIdsBefore();
  const r = await call(api.applyRecommended);
  if (off) off(); prog.close();
  S.busy.delete('recommended');
  const res = r && r.result;
  if (r && r.ok && res) {
    const appliedIds = res.appliedIds || (res.results || []).filter((x) => x.ok).map((x) => x.id);
    const sum = batchSummary(res);
    addHistory('recommended', `Otimização recomendada (${res.applied || appliedIds.length} aplicadas${res.failed ? ` · ${res.failed} falharam` : ''})`, res.failed ? 'error' : 'success', sum.detail, sum.items);
    if (!(await registerPerfUndo('Otimização recomendada', before)) && appliedIds.length) {
      Undo.push('Otimização recomendada', () => undoBatch(appliedIds));
    }
    toast(res.cancelled ? 'Otimização cancelada' : 'Otimização concluída',
      sum.toastBody(res.applied || appliedIds.length, res.adminBlocked ? ` · ${res.adminBlocked} pedem admin` : ''),
      res.failed ? 'warn' : 'success');
    if (res.adminBlocked) offerAdmin();
  } else toast('Otimização falhou', resultError(r, 'O motor não respondeu.'), 'error');
  await refreshCatalog(true); rerender();
}
const PRESETS = [
  { id: 'balanced', name: 'Equilibrado', short: 'EQUILIB.', desc: 'diário · silencioso', icon: 'gauge' },
  { id: 'competitive', name: 'Competitivo', short: 'COMPETIT.', desc: 'fps máx · pronto pra ranked', icon: 'trophy' },
  { id: 'max-performance', name: 'Extremo', short: 'EXTREMO', desc: 'total · sem freio', icon: 'bolt' },
  { id: 'streaming', name: 'Streaming', short: 'STREAM', desc: 'live estável', icon: 'monitor' },
  { id: 'laptop', name: 'Notebook', short: 'NOTEBOOK', desc: 'bateria + performance', icon: 'power' },
];
async function doApplyPreset(presetId, btn) {
  if (!requireLicense() || S.busy.has('preset')) return;
  const meta = PRESETS.find((p) => p.id === presetId);
  S.busy.add('preset'); busyBtn(btn, true, 'Aplicando…');
  const before = await perfIdsBefore();
  const r = await call(api.applyPreset, presetId);
  S.busy.delete('preset');
  const res = r && r.result;
  if (r && r.ok && res) {
    S.preset = presetId; ls.set('hb.preset', presetId);
    const sum = batchSummary(res);
    addHistory('preset', `Preset ${meta ? meta.name : presetId} (${res.applied || 0} aplicadas${res.failed ? ` · ${res.failed} falharam` : ''})`, res.failed ? 'error' : 'success', sum.detail, sum.items);
    if (!(await registerPerfUndo(`Preset ${meta ? meta.name : presetId}`, before)) && res.appliedIds?.length) {
      Undo.push(`Preset ${meta ? meta.name : presetId}`, () => undoBatch(res.appliedIds));
    }
    toast(`Preset ${meta ? meta.name : presetId} aplicado`, sum.toastBody(res.applied || 0), res.failed ? 'warn' : 'success');
    if (res.adminBlocked) offerAdmin();
  } else toast('Preset falhou', resultError(r, 'O motor não respondeu.'), 'error');
  await refreshCatalog(true); rerender();
}
async function doBatch(ids, label, btn) {
  if (!requireLicense() || !ids.length || S.busy.has('batch')) return;
  S.busy.add('batch'); busyBtn(btn, true, 'Aplicando…');
  const r = await call(api.applyBatch, ids);
  S.busy.delete('batch');
  const res = r && r.result;
  if (r && r.ok && res) {
    const okIds = (res.results || []).filter((x) => x.ok).map((x) => x.id);
    const sum = batchSummary(res);
    addHistory('apply', `${label} (${res.applied || okIds.length} aplicadas${res.failed ? ` · ${res.failed} falharam` : ''})`, res.failed ? 'error' : 'success', sum.detail, sum.items);
    if (okIds.length) Undo.push(label, () => undoBatch(okIds));
    toast(label, sum.toastBody(res.applied || okIds.length), res.failed ? 'warn' : 'success');
    if (res.adminBlocked) offerAdmin();
  } else toast('Falhou', resultError(r, 'O motor não respondeu.'), 'error');
  await refreshCatalog(true); rerender();
}

/* ================= telemetria ================= */
function teleMetric(id, label, icon, color) {
  return `<div class="tele-metric" id="tele-${id}">
    <div class="tele-top"><span class="tele-label mono">${ICON[icon]}${esc(label)}</span><span class="tele-sub mono" data-sub>—</span></div>
    <div class="tele-value"><b data-val>—</b><span data-unit></span></div>
    <div data-meter></div><div data-spark></div></div>`;
}
function buildTelemetry() {
  $('tele-body').innerHTML =
    teleMetric('cpu', 'CPU', 'cpu', '#60A5FA') + teleMetric('gpu', 'GPU', 'monitor', '#A78BFA')
    + teleMetric('ram', 'RAM', 'ram', '#38BDF8') + teleMetric('net', 'REDE', 'wifi', '#F59E0B')
    + teleMetric('temp', 'TEMP GPU', 'temp', '#FB923C');
}
function paintTele(id, { val, unit = '', sub = '—', pct = null, hist = [], color = '#60A5FA', max = 100 }) {
  const el = $(`tele-${id}`); if (!el) return;
  el.querySelector('[data-val]').textContent = val;
  el.querySelector('[data-unit]').textContent = unit;
  el.querySelector('[data-sub]').textContent = sub;
  el.querySelector('[data-meter]').innerHTML = segMeter(pct);
  el.querySelector('[data-spark]').innerHTML = sparkline(hist, { color, max });
}
function paintTelemetry() {
  const s = S.snapshot; if (!s) return;
  const cpu = s.cpu?.usage;
  paintTele('cpu', { val: cpu == null ? '—' : Math.round(cpu), unit: '%', sub: `${s.cpu?.cores || '—'} núcleos`, pct: cpu, hist: S.hist.cpu, color: '#60A5FA' });
  const gpuOk = s.gpu && s.gpu.usageOk;
  paintTele('gpu', { val: gpuOk ? Math.round(s.gpu.usage) : '—', unit: gpuOk ? '%' : '', sub: s.gpu?.name && s.gpu.name !== 'Desconhecida' ? s.gpu.name.slice(0, 26) : 'sem leitura', pct: gpuOk ? s.gpu.usage : null, hist: S.hist.gpu, color: '#A78BFA' });
  const ram = s.ram?.pct;
  paintTele('ram', { val: ram == null ? '—' : Math.round(ram), unit: '%', sub: s.ram ? `${fmtGB(s.ram.used)}/${fmtGB(s.ram.total)} GB` : '—', pct: ram, hist: S.hist.ram, color: '#38BDF8' });
  const rx = s.network?.rxMBps, tx = s.network?.txMBps;
  paintTele('net', { val: rx == null ? '—' : rx.toFixed(1).replace('.', ','), unit: 'MB/s ↓', sub: tx == null ? '—' : `↑ ${tx.toFixed(1).replace('.', ',')} MB/s`, pct: rx == null ? null : clamp(rx * 2, 0, 100), hist: S.hist.net, color: '#F59E0B', max: null });
  const temp = typeof s.gpuTemp === 'number' ? s.gpuTemp : null;
  paintTele('temp', { val: temp == null ? '—' : temp, unit: temp == null ? '' : '°C', sub: temp == null ? 'aguardando sensor' : temp > 80 ? 'crítica' : temp > 65 ? 'normal' : 'baixa', pct: temp, hist: S.hist.temp, color: '#FB923C' });
}
function setTelemetry(on) {
  document.body.classList.toggle('tele-off', !on);
  ls.set('hb.telemetry', on ? '1' : '0');
}

/* ================= mídia local (SMTC) ================= */
const fmtClock = (sec) => {
  if (sec == null || isNaN(sec)) return '—';
  const t = Math.max(0, Math.floor(sec));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
function mediaPosition(m) {
  if (!m || m.positionSec == null) return null;
  let pos = m.positionSec;
  // Timeline do Windows é uma foto: se tocando, avança pelo relógio local.
  const base = m.timelineUpdatedAt || S.mediaAt;
  if (m.playing && base) pos += Math.max(0, (Date.now() - base) / 1000);
  if (m.durationSec) pos = Math.min(pos, m.durationSec);
  return pos;
}
function buildMediaCard() {
  const el = $('media-card'); if (!el) return;
  el.innerHTML = `
    <div class="media-head">
      <span class="media-label mono">${ICON.music}TOCANDO AGORA</span>
      <span class="media-source mono" id="media-source"></span>
    </div>
    <div class="media-main">
      <span class="media-art" id="media-art">${ICON.music}</span>
      <div class="media-copy">
        <div class="media-title" id="media-title">Nada tocando</div>
        <div class="media-artist" id="media-artist">Abra o Spotify ou um vídeo</div>
      </div>
    </div>
    <div class="media-progress"><i id="media-bar"></i></div>
    <div class="media-times mono"><span id="media-pos">—</span><span id="media-dur">—</span></div>
    <div class="media-controls">
      <button class="media-btn" id="media-prev" aria-label="Anterior" data-tip="Anterior">${ICON.prev}</button>
      <button class="media-btn main" id="media-toggle" aria-label="Play ou pause" data-tip="Play/Pause · Ctrl+Alt+M">${ICON.play}</button>
      <button class="media-btn" id="media-next" aria-label="Próxima" data-tip="Próxima">${ICON.next}</button>
    </div>`;
  $('media-prev').onclick = () => mediaDo('previous');
  $('media-toggle').onclick = () => mediaDo('toggle');
  $('media-next').onclick = () => mediaDo('next');
  paintMedia();
}
function paintMedia() {
  const m = S.media;
  const title = $('media-title'); if (!title) return;
  const artist = $('media-artist'), source = $('media-source'), art = $('media-art');
  const toggleBtn = $('media-toggle');
  if (!m) {
    title.textContent = 'Nada tocando';
    artist.textContent = 'Abra o Spotify ou um vídeo';
    source.textContent = '';
    art.classList.remove('playing');
    toggleBtn.innerHTML = ICON.play;
  } else {
    title.textContent = m.title || 'Sem título';
    title.title = m.title || '';
    artist.textContent = [m.artist, m.album].filter(Boolean).join(' · ') || '—';
    source.textContent = (m.sourceApp || '').replace(/\.exe$/i, '').toUpperCase();
    art.classList.toggle('playing', !!m.playing);
    toggleBtn.innerHTML = m.playing ? ICON.pause : ICON.play;
  }
  paintMediaProgress();
}
function paintMediaProgress() {
  const bar = $('media-bar'); if (!bar) return;
  const m = S.media;
  const pos = mediaPosition(m);
  const pct = m && m.durationSec && pos != null ? clamp((pos / m.durationSec) * 100, 0, 100) : 0;
  bar.style.width = pct + '%';
  $('media-pos').textContent = fmtClock(pos);
  $('media-dur').textContent = fmtClock(m ? m.durationSec : null);
}
async function pollMedia() {
  if (!api.getMediaNow) return;
  const r = await call(api.getMediaNow);
  if (r && r.ok) { S.media = r.session || null; S.mediaAt = Date.now(); paintMedia(); }
}
async function mediaDo(action) {
  if (!api.mediaControl) return;
  const r = await call(api.mediaControl, action);
  if (r && r.session !== undefined) { S.media = r.session || null; S.mediaAt = Date.now(); paintMedia(); }
  else pollMedia();
}

/* ================= shell ================= */
function buildRail() {
  $('rail-nav').innerHTML = NAV.map((g) => `
    <div class="rail-group mono">${esc(g.group)}</div>
    ${g.items.map((i) => `<button class="rail-item" data-nav="${i.id}" data-tip="${esc(i.label)}" data-tip-sub="${esc(i.tip)}" aria-label="${esc(i.label)}">
      ${ICON[i.icon]}<span class="rail-label">${esc(i.label)}</span>
      ${i.badge ? `<span class="rail-badge mono" id="rail-badge-${i.badge}"></span>` : ''}</button>`).join('')}`).join('');
  $$('[data-nav]').forEach((b) => b.onclick = () => navigate(b.dataset.nav));
  paintRailBadges(); paintAccount();
}
function paintRailBadges() {
  const b = $('rail-badge-history'); if (!b) return;
  const n = Undo.stack.length;
  b.textContent = n || '';
  b.classList.toggle('hidden', !n);
}
function paintAccount() {
  const el = $('rail-account'); if (!el) return;
  if (licensed()) {
    const nick = S.auth.user?.nickname || 'Conta ativa';
    el.innerHTML = `<span class="avatar">${esc(nick.slice(0, 1).toUpperCase())}</span>
      <span class="account-copy"><b>${esc(nick)}</b><small class="mono">${esc(planLabel(S.auth.tier || S.auth.info?.tier))}${S.auth.offline ? ' · OFFLINE' : ''}</small></span>`;
  } else {
    el.innerHTML = `<span class="avatar locked">${ICON.lock}</span>
      <span class="account-copy"><b>Sem licença</b><small class="mono">ATIVAR →</small></span>`;
  }
  $('license-banner').classList.toggle('hidden', licensed());
}
const SCREENS = {};
function navigate(id) {
  if (!SCREENS[id]) id = 'dashboard';
  S.screen = id;
  $$('.rail-item').forEach((b) => {
    const on = b.dataset.nav === id;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const meta = NAV_FLAT.find((i) => i.id === id);
  $('crumb-group').textContent = (meta?.group || '').toUpperCase();
  $('crumb-title').textContent = (meta?.label || '').toUpperCase();
  document.title = `${meta?.label || 'Honest Boost'} — Honest Boost`;
  if (api.setLiveMode) api.setLiveMode(id === 'monitor' || id === 'internet');
  rerender();
  $('screen').scrollTop = 0;
}
function rerender() {
  const el = $('screen');
  const fn = SCREENS[S.screen] || SCREENS.dashboard;
  el.innerHTML = '';
  el.classList.remove('screen-in'); void el.offsetWidth; el.classList.add('screen-in');
  try { fn(el); } catch (e) { el.innerHTML = panel('Erro ao montar a tela', empty(String(e.message || e))); }
  Undo.paint(); paintRailBadges();
}

/* ================= DASHBOARD ================= */
function optRow(o, { compact = false } = {}) {
  const applied = isApplied(o);
  const color = CAT_COLOR[o.category] || '#60A5FA';
  return `<div class="opt-row ${applied ? 'applied' : ''}" data-opt="${esc(o.id)}">
    <span class="opt-code mono" style="--cat:${color}">${esc(optCode(o))}</span>
    <span class="opt-ico" style="--cat:${color}">${ICON[o.category === 'Energia' ? 'power' : o.category === 'Jogo' ? 'game' : o.category === 'Privacidade' ? 'eye' : o.category === 'Rede' ? 'wifi' : 'bolt']}</span>
    <div class="opt-copy"><b>${esc(o.name)}</b><p>${esc(o.summary || '')}</p>
      ${compact ? '' : `<div class="opt-tags mono">
        <span class="tag">${esc(o.category || '')}</span>
        <span class="tag risk-${esc(String(o.risk || 'LOW').toLowerCase())}">RISCO ${esc(o.risk === 'MEDIUM' ? 'MÉDIO' : 'BAIXO')}</span>
        ${o.admin ? '<span class="tag tag-admin">ADMIN</span>' : ''}
        ${o.kind === 'guide' ? '<span class="tag">GUIA</span>' : ''}
        <span class="tag ${applied ? 'tag-on' : ''}">${esc(o.status?.label || (applied ? 'Aplicado' : 'Pendente'))}</span>
      </div>`}
    </div>
    <span class="opt-state mono ${applied ? 'on' : ''}">${applied ? 'ATIVO' : 'PENDENTE'}</span>
    ${o.kind === 'guide'
      ? `<button class="btn btn-ghost btn-sm" data-guide="${esc(o.id)}">Ver guia</button>`
      : toggle(applied, `data-opt-toggle="${esc(o.id)}" ${licensed() ? '' : 'disabled'}`, `${applied ? 'Remover' : 'Aplicar'} ${o.name}`)}
  </div>`;
}
function bindOptRows(root) {
  $$('[data-opt-toggle]', root).forEach((t) => t.onclick = () => {
    const o = optById(t.dataset.optToggle);
    if (o && isApplied(o)) doRemove(o.id, t); else doApply(t.dataset.optToggle, t);
  });
  $$('[data-guide]', root).forEach((b) => b.onclick = () => { const o = optById(b.dataset.guide); if (o) showGuide(o); });
}
SCREENS.dashboard = (el) => {
  const s = S.snapshot;
  const sc = score();
  const rec = [...(S.catalog?.recommended || [])].sort((a, b) => Number(isApplied(a)) - Number(isApplied(b)));
  const cDrive = s?.disk?.space?.find((d) => d.device === 'C:');
  el.innerHTML = `
    ${screenHead('Dash<span>board</span>', 'SYS.OPTIMIZATION // MÓDULO 01', `
      <div class="head-meta mono">
        <span>BUILD <b>${esc(S.info?.version ? 'v' + S.info.version : '—')}</b></span>
        <span>UPTIME <b>${esc(s?.os?.uptime?.label || '—')}</b></span>
        <span>RESTORE POINT <b>${S.recovery?.count ? 'OK · ' + esc(fmtDate(S.recovery.createdAt)) : 'SEM SNAPSHOT'}</b></span>
      </div>`)}
    <div class="status-strip mono">
      <span><i class="strip-dot"></i>PROCESSOS <b>${s?.processes?.count || '—'}</b></span>
      <span>PLANO DE ENERGIA <b>${esc(S.powerPlan || '—')}</b></span>
      <span>DISCO C: LIVRE <b>${cDrive ? fmtGB(cDrive.free) + ' GB' : '—'}</b></span>
      <span>WINDOWS <b>${esc(s?.windows?.state || '—')}</b></span>
      <span>PRESET ATIVO <b>${esc((PRESETS.find((p) => p.id === S.preset)?.name || 'Personalizado').toUpperCase())}</b></span>
      <span class="strip-live"><i class="live-dot"></i>TELEMETRIA LOCAL</span>
    </div>
    <section class="panel score-panel">
        <div class="panel-body">
          <div class="hero-top">
            <span class="hero-pill"><i></i>Score de otimização</span>
            ${sc ? `<span class="hero-pend mono">${sc.pending} PENDENTES</span>` : ''}
          </div>
          <h3 class="hero-title">Seu Windows.<span class="hl">Sem freio.</span></h3>
          <p class="hero-sub">Cada ajuste aplicado, medido e reversível — o Desfazer fica sempre à vista, no topo.</p>
          ${sc ? `
          <div class="score-main">
            <div class="score-ring">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle class="ring-track" cx="60" cy="60" r="52"/>
                <circle class="ring-fill" cx="60" cy="60" r="52" stroke-dasharray="${(sc.pct / 100 * 326.7).toFixed(1)} 326.7"/>
              </svg>
              <div class="score-num"><b id="score-num" data-target="${sc.pct}">0</b><span class="mono">/ 100</span></div>
            </div>
            <div class="score-side">
              <div class="score-frac mono"><b>${sc.applied}/${sc.total}</b> ajustes ativos</div>
              ${segMeter(sc.pct, 20)}
              <div class="seg-labels mono"><span>0 · STOCK</span><span>50</span><span>100 · MÁXIMO</span></div>
              <div class="score-mini">
                <div><small class="mono">PENDENTES</small><b>${sc.pending}</b></div>
                <div><small class="mono">APLICADAS</small><b>${sc.applied}/${sc.total}</b></div>
                <div><small class="mono">PRESET</small><b>${esc((PRESETS.find((p) => p.id === S.preset)?.name || 'Personalizado').toUpperCase())}</b></div>
              </div>
            </div>
          </div>
          <button id="dash-optimize" class="btn btn-cta" ${licensed() ? '' : 'disabled'}>▶ Executar otimização</button>`
          : spinner('ESCANEANDO CATÁLOGO…')}
        </div>
      </section>
    <div class="dash-grid">
        ${panel('Preset de performance', `
          <div class="preset-row">
            ${PRESETS.slice(0, 3).map((p) => `
              <button class="preset-card ${S.preset === p.id ? 'on' : ''}" data-preset="${p.id}" ${licensed() ? '' : 'disabled'} aria-pressed="${S.preset === p.id}">
                <span class="preset-ico">${ICON[p.icon]}</span><b class="mono">${p.short}</b><small>${esc(p.desc)}</small>
              </button>`).join('')}
          </div>
          <p class="hint">Aplicar um preset registra tudo no histórico — o botão Desfazer reverte.</p>`, { code: 'PRESET' })}
        ${panel('Carga CPU — últimos 60s', `
          <div class="cpu-chart" id="cpu-chart"></div>
          <div class="seg-labels mono"><span>-60S</span><span>-30S</span><span>AGORA</span></div>`,
          { code: 'CPU', right: `<span class="mono chart-meta" id="cpu-meta"></span>` })}
    </div>
    ${panel('Otimizações recomendadas', S.catalog ? `
      <div class="progress-line"><i style="width:${sc ? sc.pct : 0}%"></i></div>
      <div class="opt-list">${rec.map((o) => optRow(o, { compact: true })).join('')}</div>`
      : spinner('CARREGANDO RECOMENDAÇÕES…'),
      { code: 'REC', cls: 'dash-recs', right: `<button class="link-btn mono" data-goto="optimizations">Ver todas →</button>` })}
    <div class="dash-bottom">
      ${panel('Últimas operações', S.history.length
        ? `<div class="mini-list">${S.history.slice(0, 6).map((h) => `<div class="mini-row"><span class="dot ${h.status === 'error' ? 'err' : 'ok'}"></span><b>${esc(h.label)}</b><span class="mono">${esc(fmtDate(h.date))}</span></div>`).join('')}</div>`
        : empty('NENHUMA OPERAÇÃO AINDA'), { code: 'LOG' })}
      ${panel('Processos — maior memória', `
        <input id="proc-search" class="input" type="search" placeholder="Buscar processo…" aria-label="Buscar processo">
        <div id="proc-list" class="mini-list"></div>`, { code: 'PROC' })}
      ${panel('Controles rápidos', `
        <div class="switch-row"><div><b>Modo Seguro</b><p>Bloqueia ajustes de risco médio</p></div>${toggle(S.safeMode, 'id="dash-safe"', 'Modo Seguro')}</div>
        <div class="switch-row"><div><b>Animações</b><p>Movimento da interface</p></div>${toggle(!document.body.classList.contains('no-anim'), 'id="dash-anim"', 'Animações')}</div>
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="qa-ram">Liberar RAM</button>
          <button class="btn btn-ghost btn-sm" id="qa-flush">Flush DNS</button>
          <button class="btn btn-ghost btn-sm" id="qa-explorer">Reiniciar Explorer</button>
        </div>`, { code: 'CTRL' })}
    </div>`;
  // score count-up
  const num = $('score-num');
  if (num) {
    const target = Number(num.dataset.target) || 0;
    const t0 = performance.now();
    const tick = (t) => { const p = clamp((t - t0) / 900, 0, 1); num.textContent = Math.round(target * (1 - Math.pow(1 - p, 3))); if (p < 1 && document.contains(num)) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  paintCpuChart();
  bindOptRows(el);
  $$('[data-preset]', el).forEach((b) => b.onclick = () => doApplyPreset(b.dataset.preset, b));
  $$('[data-goto]', el).forEach((b) => b.onclick = () => navigate(b.dataset.goto));
  const opt = $('dash-optimize'); if (opt) opt.onclick = () => doApplyRecommended(opt);
  const safe = $('dash-safe'); if (safe) safe.onclick = () => setSafeMode(!S.safeMode);
  const anim = $('dash-anim'); if (anim) anim.onclick = () => setAnimations(document.body.classList.contains('no-anim'));
  const ram = $('qa-ram'); if (ram) ram.onclick = () => doFreeRam(ram);
  const flush = $('qa-flush'); if (flush) flush.onclick = () => doApply('flushdns', flush);
  const exp = $('qa-explorer'); if (exp) exp.onclick = async () => { const r = await call(api.restartExplorer); toast(r?.ok ? 'Explorer reiniciado' : 'Falhou', r?.message || r?.error || '', r?.ok ? 'success' : 'error'); };
  const search = $('proc-search');
  const paintProcs = () => {
    const q = (search?.value || '').toLowerCase();
    const items = (S.snapshot?.processes?.items || []).filter((p) => p.name.toLowerCase().includes(q)).slice(0, 8);
    $('proc-list').innerHTML = items.length
      ? items.map((p) => `<div class="mini-row"><b>${esc(p.name)}</b><span class="mono">${p.memoryKB ? Math.round(p.memoryKB / 1024) + ' MB' : '—'}</span></div>`).join('')
      : empty('SEM PROCESSOS LISTADOS');
  };
  if (search) search.oninput = paintProcs;
  paintProcs();
  if (!S.catalog) ensureCatalog().then(() => { if (S.screen === 'dashboard') rerender(); });
};
function paintCpuChart() {
  const el = $('cpu-chart'); if (!el) return;
  const hist = S.hist.cpu.slice(-40);
  const bars = Array.from({ length: 40 }, (_, i) => hist[hist.length - 40 + i]);
  const vals = hist.filter((v) => typeof v === 'number');
  el.innerHTML = bars.map((v) => v == null
    ? '<i class="ghost"></i>'
    : `<i class="${v >= 85 ? 'hot' : v >= 60 ? 'warm' : ''}" style="height:${clamp(v, 3, 100)}%"></i>`).join('');
  const meta = $('cpu-meta');
  if (meta) meta.textContent = vals.length ? `PICO ${Math.round(Math.max(...vals))}% · MÉDIA ${Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)}%` : 'COLETANDO…';
}
async function setSafeMode(on) {
  const r = await call(api.setSafeMode, on);
  if (r && r.ok) { S.safeMode = !!r.safeMode; toast(`Modo Seguro ${S.safeMode ? 'ligado' : 'desligado'}`, S.safeMode ? 'Ajustes de risco médio ficam bloqueados.' : '', 'success'); }
  else toast('Falhou', resultError(r, ''), 'error');
  rerender();
}
function setAnimations(on) {
  document.body.classList.toggle('no-anim', !on);
  ls.set('hb.animations', on ? '1' : '0');
  rerender();
}
async function doFreeRam(btn) {
  busyBtn(btn, true, 'Liberando…');
  const r = await call(api.freeRam);
  busyBtn(btn, false);
  if (r && r.ok) { addHistory('apply', 'Liberar RAM'); toast('RAM liberada', r.message || `${r.result?.freedMB ?? ''} MB`, 'success'); }
  else toast('Falhou', resultError(r, ''), 'error');
}

/* ================= OTIMIZAÇÕES ================= */
SCREENS.optimizations = (el) => {
  const cats = ['Todas', 'Recomendadas', ...new Set(allOpts().map((o) => o.category))];
  const tab = S.cache.optTab || 'Todas';
  const q = (S.cache.optQuery || '').toLowerCase();
  let list = allOpts();
  if (tab === 'Recomendadas') list = list.filter((o) => o.tier === 'recommended');
  else if (tab !== 'Todas') list = list.filter((o) => o.category === tab);
  if (q) list = list.filter((o) => `${o.name} ${o.summary} ${o.category}`.toLowerCase().includes(q));
  const selected = S.cache.optSelected || (S.cache.optSelected = new Set());
  el.innerHTML = `
    ${screenHead('Otimizações', 'CATÁLOGO VALIDADO // APLIQUE, REMOVA, DESFAÇA', `
      <button class="btn btn-ghost" id="opt-admin">${ICON.shield} Admin</button>
      <button class="btn btn-primary" id="opt-recommended" ${licensed() ? '' : 'disabled'}>▶ Recomendadas</button>`)}
    <div class="toolbar">
      <div class="tabs" role="tablist">${cats.map((c) => `<button class="tab ${tab === c ? 'on' : ''}" data-tab="${esc(c)}" role="tab" aria-selected="${tab === c}">${esc(c)}</button>`).join('')}</div>
      <label class="search-box">${ICON.search}<input id="opt-search" type="search" placeholder="Buscar ajuste…" value="${esc(S.cache.optQuery || '')}" aria-label="Buscar otimização"></label>
    </div>
    ${selected.size ? `<div class="selection-bar mono"><b>${selected.size} selecionada(s)</b>
      <button class="btn btn-primary btn-sm" id="opt-apply-selected" ${licensed() ? '' : 'disabled'}>Aplicar selecionadas</button>
      <button class="btn btn-ghost btn-sm" id="opt-clear-selected">Limpar</button></div>` : ''}
    ${panel(tab === 'Todas' ? 'Todos os ajustes' : tab, S.catalog
      ? (list.length ? `<div class="opt-list full">${list.map((o) => `
          <div class="opt-wrap">
            <label class="opt-check"><input type="checkbox" data-select="${esc(o.id)}" ${selected.has(o.id) ? 'checked' : ''} ${o.kind === 'guide' || isApplied(o) ? 'disabled' : ''} aria-label="Selecionar ${esc(o.name)}"></label>
            ${optRow(o)}
            <button class="btn btn-ghost btn-sm explain-btn" data-explain="${esc(o.id)}">${ICON.spark} Explica pra mim</button>
          </div>`).join('')}</div>` : empty('NENHUM AJUSTE ENCONTRADO'))
      : spinner('ESCANEANDO CATÁLOGO…'), { code: 'OPT', right: `<span class="mono">${list.length} ITENS</span>` })}`;
  $$('[data-tab]', el).forEach((b) => b.onclick = () => { S.cache.optTab = b.dataset.tab; rerender(); });
  const search = $('opt-search');
  search.oninput = () => { S.cache.optQuery = search.value; const pos = search.selectionStart; rerender(); const n = $('opt-search'); n.focus(); n.setSelectionRange(pos, pos); };
  $$('[data-select]', el).forEach((c) => c.onchange = () => { c.checked ? selected.add(c.dataset.select) : selected.delete(c.dataset.select); rerender(); });
  const applySel = $('opt-apply-selected');
  if (applySel) applySel.onclick = async () => { const ids = [...selected]; selected.clear(); await doBatch(ids, `${ids.length} otimizações selecionadas`, applySel); };
  const clearSel = $('opt-clear-selected');
  if (clearSel) clearSel.onclick = () => { selected.clear(); rerender(); };
  $('opt-recommended').onclick = (e) => doApplyRecommended(e.currentTarget);
  $('opt-admin').onclick = () => offerAdmin();
  bindOptRows(el);
  $$('[data-explain]', el).forEach((b) => b.onclick = () => explainOpt(b.dataset.explain, b));
  if (!S.catalog) ensureCatalog().then(() => { if (S.screen === 'optimizations') rerender(); });
};
async function explainOpt(id, btn) {
  const o = optById(id); if (!o) return;
  busyBtn(btn, true, 'Pensando…');
  const r = await call(api.aiChat, {
    messages: [{ role: 'user', content: `Explique em português, de forma curta e direta, a otimização "${o.name}" (${o.summary || ''}). O que ela faz, qual o risco real (${o.risk || 'baixo'}) e o ganho esperado. Sem inventar números.` }],
  });
  busyBtn(btn, false);
  const text = r && (r.text || r.reply);
  if (r && r.ok && text) {
    openModal(`<div class="modal-head"><span class="modal-ico">${ICON.spark}</span>
      <div><h3>${esc(o.name)}</h3><p>Explicação da IA</p></div></div>
      <div class="ai-text">${esc(text).replace(/\n/g, '<br>')}</div>`, { wide: true });
  } else toast('IA indisponível', aiErrorText(r), 'warn');
}
function aiErrorText(r) {
  if (!r) return 'Sem resposta do backend.';
  if (r.code === 'ai_not_configured') return 'IA ainda não configurada no servidor.';
  if (r.code === 'no_license') return 'Ative sua licença para usar a IA.';
  if (r.code === 'ai_quota') return 'Cota diária de IA esgotada.';
  return r.message || r.error || 'Erro inesperado.';
}

/* ================= PERFORMANCE ================= */
SCREENS.performance = (el) => {
  const s = S.snapshot;
  el.innerHTML = `
    ${screenHead('Performance', 'PRESETS // BENCHMARK // JOGOS // LATÊNCIA', `
      <button class="btn btn-primary" id="perf-boost" ${licensed() ? '' : 'disabled'}>▶ Boost recomendado</button>`)}
    <div class="preset-grid">
      ${PRESETS.map((p) => `<button class="preset-big ${S.preset === p.id ? 'on' : ''}" data-preset="${p.id}" ${licensed() ? '' : 'disabled'} aria-pressed="${S.preset === p.id}">
        <span class="preset-ico">${ICON[p.icon]}</span><b>${esc(p.name)}</b><small>${esc(p.desc)}</small>
        ${S.preset === p.id ? '<span class="tag tag-on mono">ATIVO</span>' : ''}</button>`).join('')}
    </div>
    <div class="grid-2">
      ${panel('Benchmark', `<div id="bench-body">${spinner('CARREGANDO HISTÓRICO…')}</div>`, { code: 'BENCH',
        right: `<button class="btn btn-primary btn-sm" id="bench-run">Rodar benchmark</button>` })}
      ${panel('Modo Torneio', `<div id="tournament-body">${spinner()}</div>`, { code: 'TOUR' })}
    </div>
    <div class="grid-2">
      ${panel('Auto-Boost por jogo', `<div id="games-body">${spinner('DETECTANDO JOGOS…')}</div>`, { code: 'GAME' })}
      ${panel('GPU · MSI Mode + driver', `<div id="gpu-body">${spinner('CONSULTANDO GPU…')}</div>`, { code: 'GPU' })}
    </div>
    <div class="grid-2">
      ${panel('Teste de mouse (Hz)', `
        <div id="mouse-pad" class="mouse-pad" tabindex="0" aria-label="Área de teste do mouse: mova o mouse aqui dentro">
          <span class="mono">MOVA O MOUSE AQUI</span><b id="mouse-hz">— Hz</b>
          <small class="mono" id="mouse-meta">pico — · estabilidade —</small>
        </div>
        <p class="hint">Medição local pelos eventos do ponteiro. Dois cliques resetam.</p>`, { code: 'MOUSE' })}
      ${panel('Histórico de performance', `<div id="perf-history">${spinner()}</div>`, { code: 'HIST' })}
    </div>
    <div class="stat-row">
      ${statCard('CPU', s?.cpu?.usage == null ? '—' : Math.round(s.cpu.usage) + '%', s?.cpu?.model?.slice(0, 34) || '', 'cpu')}
      ${statCard('RAM', s?.ram?.pct == null ? '—' : Math.round(s.ram.pct) + '%', s?.ram ? `${fmtGB(s.ram.used)}/${fmtGB(s.ram.total)} GB` : '', 'ram')}
      ${statCard('GPU', s?.gpu?.usageOk ? Math.round(s.gpu.usage) + '%' : '—', s?.gpu?.name?.slice(0, 34) || 'sem leitura', 'monitor')}
      ${statCard('CPU LIVRE', s?.cpu?.usage == null ? '—' : Math.round(100 - s.cpu.usage) + '%', 'margem p/ o jogo', 'gauge')}
    </div>`;
  $('perf-boost').onclick = (e) => doApplyRecommended(e.currentTarget);
  $$('[data-preset]', el).forEach((b) => b.onclick = () => doApplyPreset(b.dataset.preset, b));
  $('bench-run').onclick = (e) => runBenchmark(e.currentTarget);
  loadBenchmark(); loadTournament(); loadGames(); loadGpu(); loadPerfHistory(); bindMouseTest();
};
async function loadBenchmark() {
  if (S.cache.bench) paintBenchmark();
  const r = await call(api.getBenchmarkHistory);
  S.cache.bench = (r && r.entries) || [];
  paintBenchmark();
}
function paintBenchmark() {
  const el = $('bench-body'); if (!el) return;
  const entries = S.cache.bench || [];
  const last = entries[0], prev = entries[1];
  if (!last) { el.innerHTML = empty('NENHUM BENCHMARK AINDA — RODE O PRIMEIRO'); return; }
  const delta = prev ? last.totalScore - prev.totalScore : null;
  el.innerHTML = `
    <div class="bench-score"><b>${esc(last.totalScore)}</b><span class="mono">PONTOS</span>
      ${delta != null ? `<span class="delta ${delta >= 0 ? 'up' : 'down'} mono">${delta >= 0 ? '▲ +' : '▼ '}${delta} vs anterior</span>` : ''}</div>
    <div class="bench-bars">
      ${[['CPU', last.cpu?.score], ['RAM', last.ram?.score], ['DISCO', last.disk?.score]].map(([l, v]) => `
        <div class="bench-row"><span class="mono">${l}</span>${meter(v == null ? null : clamp(v / 10, 0, 100))}<b class="mono">${v ?? '—'}</b></div>`).join('')}
    </div>
    <p class="hint mono">${esc(fmtDate(last.at))} · ${esc(last.cpu?.model?.slice(0, 40) || '')}</p>
    <div class="quick-actions">
      <button class="btn btn-ghost btn-sm" id="bench-copy">Copiar resultado</button>
      <button class="btn btn-ghost btn-sm" id="bench-img">Copiar imagem</button>
    </div>
    ${entries.length > 1 ? `<div class="mini-list">${entries.slice(0, 5).map((e) => `<div class="mini-row"><b>${esc(e.totalScore)} pts</b><span class="mono">${esc(fmtDate(e.at))}</span></div>`).join('')}</div>` : ''}`;
  $('bench-copy').onclick = async () => {
    const text = `Honest Boost Benchmark — ${last.totalScore} pontos (CPU ${last.cpu?.score ?? '—'} · RAM ${last.ram?.score ?? '—'} · Disco ${last.disk?.score ?? '—'})`;
    try { await navigator.clipboard.writeText(text); toast('Resultado copiado', text, 'success'); }
    catch { toast('Não consegui copiar', text, 'warn'); }
  };
  $('bench-img').onclick = () => copyBenchImage(last);
}
async function copyBenchImage(entry) {
  try {
    const c = document.createElement('canvas'); c.width = 880; c.height = 460;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 880, 460);
    g.addColorStop(0, '#0D1017'); g.addColorStop(1, '#12244d');
    x.fillStyle = g; x.fillRect(0, 0, 880, 460);
    x.strokeStyle = 'rgba(96,165,250,.5)'; x.lineWidth = 3; x.strokeRect(14, 14, 852, 432);
    x.fillStyle = '#60A5FA'; x.font = '700 26px monospace'; x.fillText('// HONEST BOOST BENCHMARK', 48, 76);
    x.fillStyle = '#fff'; x.font = '800 150px sans-serif'; x.fillText(String(entry.totalScore), 44, 250);
    x.fillStyle = '#93C5FD'; x.font = '700 30px monospace'; x.fillText('PONTOS', 52, 300);
    x.fillStyle = '#E2E8F0'; x.font = '500 30px monospace';
    x.fillText(`CPU ${entry.cpu?.score ?? '—'}   RAM ${entry.ram?.score ?? '—'}   DISCO ${entry.disk?.score ?? '—'}`, 48, 380);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Imagem copiada', 'Cole onde quiser compartilhar.', 'success');
  } catch { toast('Não consegui copiar a imagem', 'Use "Copiar resultado".', 'warn'); }
}
async function runBenchmark(btn) {
  if (S.busy.has('bench')) return;
  S.busy.add('bench'); busyBtn(btn, true, 'Medindo…');
  const r = await call(api.runBenchmark);
  S.busy.delete('bench'); busyBtn(btn, false);
  if (r && r.ok) { addHistory('benchmark', `Benchmark: ${r.result?.totalScore} pts`); toast('Benchmark concluído', `${r.result?.totalScore} pontos`, 'success'); await loadBenchmark(); }
  else toast('Benchmark falhou', resultError(r, ''), 'error');
}
async function loadTournament() {
  return swrLoad('tournament', () => call(api.getTournamentStatus), (r, err) => paintTournament(r, err));
}
function paintTournament(r, err) {
  const el = $('tournament-body'); if (!el) return;
  if (!r) { el.innerHTML = empty(err || 'MODO TORNEIO INDISPONÍVEL'); return; }
  const active = !!(r && r.active);
  el.innerHTML = `
    <div class="switch-row"><div><b>Modo Torneio ${active ? '<span class="tag tag-on mono">ATIVO</span>' : ''}</b>
      <p>Preset extremo + plano máximo + notificações silenciadas. Tudo reversível.</p></div>
      ${toggle(active, 'id="tournament-toggle"', 'Modo Torneio')}</div>
    ${active && r.state?.startedAt ? `<p class="hint mono">DESDE ${esc(fmtTime(new Date(r.state.startedAt)))}</p>` : ''}`;
  $('tournament-toggle').onclick = async (e) => {
    const t = e.currentTarget;
    if (!active && !requireLicense()) return;
    busyBtn(t, true, '…');
    const res = await call(active ? api.tournamentOff : api.tournamentOn);
    if (res && res.ok) {
      addHistory('tournament', active ? 'Modo Torneio desligado' : 'Modo Torneio ligado');
      if (!active) Undo.push('Modo Torneio', async () => { const u = await call(api.tournamentOff); return u && u.ok ? { ok: true } : { ok: false, error: resultError(u, '') }; });
      toast(active ? 'Modo Torneio desligado' : 'Modo Torneio ligado', '', 'success');
    } else toast('Falhou', resultError(res, ''), 'error');
    delete S.cache.tournament;
    loadTournament(); refreshCatalog(true);
  };
}
async function loadGames() {
  return swrLoad('games', () => call(api.listGames), (r, err) => paintGames(r, err));
}
function paintGames(r, err) {
  const el = $('games-body'); if (!el) return;
  if (!r || !r.ok) { el.innerHTML = empty(err || 'JOGOS INDISPONÍVEIS'); return; }
  el.innerHTML = `
    <div class="switch-row"><div><b>Detecção automática</b><p>Aplica o preset do jogo ao abrir e reverte ao fechar</p></div>
      ${toggle(r.enabled, 'id="games-enabled"', 'Auto-Boost por jogo')}</div>
    <div class="mini-list games-list">
      ${(r.games || []).map((g) => `<div class="game-row">
        <span class="dot ${g.running ? 'ok' : ''}"></span>
        <div class="game-copy"><b>${esc(g.name)}</b><small class="mono">${esc(g.exe)}${g.running ? ' · RODANDO' : ''}</small></div>
        <select class="select" data-game="${esc(g.exe)}" aria-label="Preset para ${esc(g.name)}">
          <option value="none" ${!g.presetId ? 'selected' : ''}>Sem preset</option>
          ${PRESETS.map((p) => `<option value="${p.id}" ${g.presetId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select></div>`).join('')}
    </div>`;
  $('games-enabled').onclick = async () => {
    const res = await call(api.setGamesEnabled, !r.enabled);
    if (res && res.ok) toast(`Auto-Boost ${res.enabled ? 'ligado' : 'desligado'}`, '', 'success');
    loadGames();
  };
  $$('[data-game]', el).forEach((sel) => sel.onchange = async () => {
    const res = await call(api.setGameProfile, sel.dataset.game, sel.value === 'none' ? null : sel.value);
    toast(res && res.ok ? 'Perfil salvo' : 'Falhou', sel.dataset.game, res && res.ok ? 'success' : 'error');
  });
}
async function loadGpu() {
  return swrLoad('gpuPanel',
    async () => {
      const [msi, drv] = await Promise.all([call(api.getGpuMsiStatus), call(api.getGpuDriverInfo)]);
      return { msi, drv };
    },
    (data, err) => paintGpu(data, err));
}
function paintGpu(data, err) {
  const el = $('gpu-body'); if (!el) return;
  if (!data) { el.innerHTML = empty(err || 'GPU INDISPONÍVEL'); return; }
  const { msi, drv } = data;
  const gpus = (msi && msi.gpus) || [];
  const drivers = (drv && drv.gpus) || [];
  el.innerHTML = `
    ${gpus.length ? gpus.map((g) => `<div class="switch-row">
      <div><b>${esc(g.name)}</b><p>MSI Mode ${g.msiEnabled ? 'ativo' : 'inativo'} · prioridade ${esc(g.devicePriorityLabel || '—')} · vale após reiniciar</p></div>
      ${toggle(g.msiEnabled, `data-msi="${esc(g.pnp)}" data-on="${g.msiEnabled ? 1 : 0}"`, `MSI Mode ${g.name}`)}</div>`).join('')
      : empty('NENHUMA GPU COM MSI DETECTADA')}
    ${drivers.map((d) => `<div class="driver-row">
      <div><b>${esc(d.name)}</b><p class="mono">DRIVER ${esc(d.driverVersion || '—')} · ${d.driverDate ? esc(fmtDate(d.driverDate)) : 'sem data'}${d.ageDays != null ? ` · ${d.ageDays} dias` : ''}</p></div>
      ${d.veryOld ? '<span class="tag risk-medium mono">DESATUALIZADO</span>' : '<span class="tag tag-on mono">EM DIA</span>'}
      ${d.officialDriverUrl ? `<button class="btn btn-ghost btn-sm" data-driver="${esc(d.officialDriverUrl)}">Driver oficial</button>` : ''}
    </div>`).join('')}`;
  $$('[data-msi]', el).forEach((t) => t.onclick = async () => {
    if (!requireLicense()) return;
    const enable = t.dataset.on !== '1';
    const before = await perfIdsBefore();
    busyBtn(t, true, '…');
    const r = await call(api.setGpuMsiMode, t.dataset.msi, enable);
    if (r && r.ok) {
      addHistory('msi', `MSI Mode ${enable ? 'ligado' : 'desligado'}`);
      await registerPerfUndo(`MSI Mode ${enable ? 'ligado' : 'desligado'}`, before);
      toast('MSI Mode atualizado', 'Reinicie o PC para valer.', 'success');
    } else { toast('Falhou', resultError(r, 'Pode exigir administrador.'), 'error'); offerAdmin(); }
    delete S.cache.gpuPanel;
    loadGpu();
  });
  $$('[data-driver]', el).forEach((b) => b.onclick = () => { if (/^https:\/\//.test(b.dataset.driver)) window.open(b.dataset.driver, '_blank'); });
}
async function loadPerfHistory() {
  return swrLoad('perfHist', () => call(api.getPerfHistory), (r, err) => paintPerfHistory(r, err));
}
function paintPerfHistory(r, err) {
  const el = $('perf-history'); if (!el) return;
  if (!r) { el.innerHTML = empty(err || 'HISTÓRICO INDISPONÍVEL'); return; }
  const entries = (r && r.entries) || [];
  el.innerHTML = entries.length ? `<div class="mini-list">${entries.slice(0, 10).map((e) => `
    <div class="mini-row"><div><b>${esc(e.label || e.kind)}</b><small class="mono">${esc(fmtDate(e.at))}${e.undone ? ' · DESFEITO' : ''}</small></div>
      ${e.undone ? '' : `<button class="btn btn-ghost btn-sm" data-perf-undo="${esc(e.id)}">Desfazer</button>`}</div>`).join('')}</div>`
    : empty('NENHUMA ALTERAÇÃO DE PERFORMANCE REGISTRADA');
  $$('[data-perf-undo]', el).forEach((b) => b.onclick = async () => {
    busyBtn(b, true, 'Revertendo…');
    const u = await call(api.undoPerfChange, b.dataset.perfUndo);
    if (u && u.ok) { addHistory('undo', 'Desfazer pelo histórico de performance'); toast('Revertido', '', 'success'); }
    else toast('Falhou', resultError(u, ''), 'error');
    delete S.cache.perfHist;
    loadPerfHistory(); refreshCatalog(true);
  });
}
function bindMouseTest() {
  const pad = $('mouse-pad'); if (!pad) return;
  let stamps = [];
  pad.addEventListener('pointermove', (e) => {
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) stamps.push(ev.timeStamp);
    const cutoff = performance.now() - 1000;
    stamps = stamps.filter((t) => t > cutoff);
    if (stamps.length > 4) {
      const gaps = [];
      for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1]);
      gaps.sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)] || 0;
      const hz = median > 0 ? Math.round(1000 / median) : 0;
      const p95gap = gaps[Math.floor(gaps.length * 0.05)] || median;
      const peak = p95gap > 0 ? Math.round(1000 / p95gap) : 0;
      const stable = gaps.filter((g) => Math.abs(g - median) / median < 0.1).length / gaps.length * 100;
      $('mouse-hz').textContent = `${hz} Hz`;
      $('mouse-meta').textContent = `pico ${peak} Hz · estabilidade ${Math.round(stable)}%`;
    }
  });
  pad.addEventListener('dblclick', () => { stamps = []; $('mouse-hz').textContent = '— Hz'; $('mouse-meta').textContent = 'pico — · estabilidade —'; });
}

/* ================= LIMPEZA ================= */
const CLEAN_GROUPS = [
  { id: 'windows', label: 'Windows', items: [
    ['temp-files', 'Arquivos temporários', 'Temporários do sistema e do usuário'],
    ['prefetch', 'Prefetch', 'Cache de inicialização de programas'],
    ['wu-cache', 'Cache do Windows Update', 'Downloads de atualizações antigas'],
    ['thumbnails', 'Miniaturas', 'Cache de thumbnails do Explorer'],
    ['error-logs', 'Logs de erro', 'Relatórios de falha do Windows'],
    ['dns-cache', 'Cache DNS', 'Resoluções de nome em cache'],
    ['clipboard', 'Área de transferência', 'Conteúdo copiado atualmente'],
    ['recycle-bin', 'Lixeira', 'Esvazia a Lixeira do Windows'],
  ]},
  { id: 'browsers', label: 'Navegadores', items: [
    ['chrome-cache', 'Cache do Chrome', 'Arquivos temporários de navegação'],
    ['chrome-cookies', 'Cookies do Chrome', 'Sessões e preferências de sites'],
    ['chrome-history', 'Histórico do Chrome', 'Histórico de navegação'],
    ['edge-cache', 'Cache do Edge', 'Arquivos temporários de navegação'],
    ['edge-cookies', 'Cookies do Edge', 'Sessões e preferências de sites'],
    ['firefox-cache', 'Cache do Firefox', 'Arquivos temporários de navegação'],
    ['firefox-cookies', 'Cookies do Firefox', 'Sessões e preferências de sites'],
    ['opera-cache', 'Cache do Opera', 'Arquivos temporários de navegação'],
    ['brave-cache', 'Cache do Brave', 'Arquivos temporários de navegação'],
  ]},
  { id: 'apps', label: 'Apps e jogos', items: [
    ['discord-cache', 'Cache do Discord', 'Mídia e temporários do Discord'],
    ['steam-cache', 'Cache da Steam', 'Downloads e temporários da Steam'],
    ['epic-cache', 'Cache da Epic', 'Temporários da Epic Games'],
    ['battlecache', 'Cache Battle.net', 'Temporários do Battle.net'],
    ['adobe-cache', 'Cache Adobe', 'Temporários de apps Adobe'],
    ['office-cache', 'Cache do Office', 'Temporários do Microsoft Office'],
  ]},
  { id: 'advanced', label: 'Avançado', items: [
    ['winsxs', 'WinSxS', 'Componentes antigos do Windows'],
    ['component-store', 'Component Store', 'Limpeza de componentes (DISM)'],
    ['user-temp', 'Temp do usuário', 'Pasta temporária do perfil'],
    ['system-temp', 'Temp do sistema', 'Pasta temporária do Windows'],
    ['msi-cache', 'Cache MSI', 'Instaladores em cache'],
    ['delivery-opt', 'Delivery Optimization', 'Cache de distribuição de updates'],
    ['directx-shader', 'Shaders DirectX', 'Cache de shaders de jogos'],
    ['nvidia-cache', 'Cache NVIDIA', 'Shaders e temporários NVIDIA'],
    ['amd-cache', 'Cache AMD', 'Shaders e temporários AMD'],
  ]},
];
const SCHEDULE_CATS = ['temp-files', 'thumbnails', 'dns-cache', 'chrome-cache', 'edge-cache', 'firefox-cache', 'discord-cache', 'steam-cache', 'epic-cache', 'directx-shader', 'nvidia-cache', 'amd-cache', 'user-temp'];
SCREENS.cleaning = (el) => {
  const tab = S.cache.cleanTab || 'windows';
  const selected = S.cache.cleanSelected || (S.cache.cleanSelected = new Set());
  const classes = S.cache.cleanClasses || {};
  const group = CLEAN_GROUPS.find((g) => g.id === tab);
  el.innerHTML = `
    ${screenHead('Limpeza', 'CACHE // TEMPORÁRIOS // DISCO // MEMÓRIA RAM', `
      <button class="btn btn-primary" id="clean-selected" ${licensed() && selected.size ? '' : 'disabled'}>Limpar selecionados (${selected.size})</button>`)}
    <div class="toolbar">
      <div class="tabs" role="tablist">
        ${CLEAN_GROUPS.map((g) => `<button class="tab ${tab === g.id ? 'on' : ''}" data-ctab="${g.id}" role="tab" aria-selected="${tab === g.id}">${g.label}</button>`).join('')}
        <button class="tab ${tab === 'disk' ? 'on' : ''}" data-ctab="disk" role="tab">Mapa de disco</button>
        <button class="tab ${tab === 'memory' ? 'on' : ''}" data-ctab="memory" role="tab" aria-selected="${tab === 'memory'}">Memória RAM</button>
        <button class="tab ${tab === 'schedule' ? 'on' : ''}" data-ctab="schedule" role="tab">Agendada</button>
      </div>
    </div>
    <div id="clean-body"></div>`;
  $$('[data-ctab]', el).forEach((b) => b.onclick = () => { S.cache.cleanTab = b.dataset.ctab; rerender(); });
  $('clean-selected').onclick = (e) => cleanMany([...selected], e.currentTarget);
  const body = $('clean-body');
  if (tab === 'disk') return renderDiskTools(body);
  if (tab === 'memory') return renderMemoryPanel(body);
  if (tab === 'schedule') return renderSchedule(body);
  body.innerHTML = panel(group.label, `
    <div class="clean-list">
      ${group.items.map(([id, title, desc]) => {
        const cls = classes[id] || {};
        return `<div class="clean-row">
          <label class="opt-check"><input type="checkbox" data-clean-select="${id}" ${selected.has(id) ? 'checked' : ''} aria-label="Selecionar ${esc(title)}"></label>
          <span class="opt-ico">${ICON.trash}</span>
          <div class="opt-copy"><b>${esc(title)}</b><p>${esc(desc)}</p>
            <div class="opt-tags mono">
              ${cls.admin ? '<span class="tag tag-admin">ADMIN</span>' : ''}
              ${cls.risky ? '<span class="tag risk-medium">CONFIRMAÇÃO NATIVA</span>' : ''}
              ${S.cache.cleaned?.has(id) ? '<span class="tag tag-on">LIMPO NESTA SESSÃO</span>' : ''}
            </div></div>
          <button class="btn btn-ghost btn-sm" data-clean="${id}" ${licensed() ? '' : 'disabled'}>Limpar</button>
        </div>`;
      }).join('')}
    </div>
    <p class="hint">Limpeza não entra no Desfazer — arquivo apagado não volta. Itens com confirmação nativa pedem aprovação numa janela do Windows.</p>`,
    { code: 'CLEAN', right: `<button class="link-btn mono" id="clean-select-all">selecionar tudo</button>` });
  $$('[data-clean-select]', body).forEach((c) => c.onchange = () => { c.checked ? selected.add(c.dataset.cleanSelect) : selected.delete(c.dataset.cleanSelect); rerender(); });
  $$('[data-clean]', body).forEach((b) => b.onclick = () => cleanMany([b.dataset.clean], b));
  $('clean-select-all').onclick = () => { group.items.forEach(([id]) => selected.add(id)); rerender(); };
  if (!S.cache.cleanClasses) {
    const ids = CLEAN_GROUPS.flatMap((g) => g.items.map((i) => i[0]));
    call(api.classifyClean, ids).then((r) => {
      if (r && r.ok) { S.cache.cleanClasses = r.classes || {}; if (S.screen === 'cleaning') rerender(); }
    });
  }
};
async function cleanMany(ids, btn) {
  if (!requireLicense() || !ids.length || S.busy.has('clean')) return;
  const classes = S.cache.cleanClasses || {};
  const risky = ids.filter((id) => classes[id]?.risky);
  if (risky.length) {
    const ok = await confirmModal({ title: 'Itens sensíveis na seleção', danger: true, confirmLabel: 'Continuar',
      body: `${risky.length} item(ns) apagam dados como cookies, histórico ou Lixeira e pedirão confirmação nativa. Continuar?` });
    if (!ok) return;
  }
  S.busy.add('clean'); busyBtn(btn, true, 'Limpando…');
  S.cache.cleaned = S.cache.cleaned || new Set();
  let done = 0; const failures = [];
  for (const id of ids) {
    const r = await call(classes[id]?.risky ? api.cleanRisky : api.cleanItem, id);
    if (r && r.ok) { done++; S.cache.cleaned.add(id); S.cache.cleanSelected?.delete(id); }
    else if (!(r && r.canceled)) failures.push(id);
  }
  S.busy.delete('clean');
  addHistory('clean', `Limpeza: ${done}/${ids.length} itens`, failures.length ? 'error' : 'success');
  toast('Limpeza concluída', `${done} de ${ids.length} itens${failures.length ? ` · ${failures.length} falharam (admin?)` : ''}`, failures.length ? 'warn' : 'success');
  rerender();
}
/* ================= PAINEL DE MEMÓRIA (RAM) =================
   Aba "Memória RAM" da Limpeza. Números vêm de memory:snapshot (contadores
   do Windows); sensor ausente mostra "—", nunca estimativa. Cada ação mede
   antes/depois no motor e o resultado real (deltas assinados) fica no log
   da sessão abaixo das ações. */
const MEM_ACTIONS_UI = [
  { id: 'purge-standby', api: 'purgeStandbyCache', icon: 'ram', title: 'Liberar standby cache',
    desc: 'Purge da lista standby via NtSetSystemInformation (MemoryPurgeStandbyList). Exige administrador.',
    btn: 'Liberar standby', admin: true,
    confirm: { title: 'Liberar o standby cache?', confirmLabel: 'Liberar standby',
      body: 'O standby é cache útil: arquivos e programas recentes voltam rápido por ele. Liberar não acelera o PC por si só e pode deixar tudo mais lento por um tempo, enquanto o Windows recarrega do disco. Faz sentido antes de um jogo/benchmark ou com standby gigante causando travamentos. Continuar?' } },
  { id: 'trim-working-sets', api: 'trimIdleWorkingSets', icon: 'activity', title: 'Trim de processos ociosos',
    desc: 'EmptyWorkingSet só em processos com CPU ~zero (duas amostras) e ≥32 MB. Críticos, o app em foco e o Honest Boost ficam fora. Nada é fechado.',
    btn: 'Trimar ociosos',
    confirm: { title: 'Trimar working sets ociosos?', confirmLabel: 'Trimar',
      body: 'As páginas dos processos ociosos saem da RAM (viram standby/modificada). Ao voltar para um deles, ele pode recarregar páginas e dar um breve engasgo. Nenhum processo é encerrado e nenhum dado é apagado. Continuar?' } },
  { id: 'clear-clipboard', api: 'clearClipboard', icon: 'copy', title: 'Limpar área de transferência',
    desc: 'Apaga o conteúdo copiado agora (mede bytes de texto/formatos antes). Não apaga o histórico do Win+V.',
    btn: 'Limpar clipboard', danger: true,
    confirm: { title: 'Limpar a área de transferência?', confirmLabel: 'Continuar', danger: true,
      body: 'O texto/imagem copiado atualmente será perdido. Depois desta confirmação o Windows ainda pede a confirmação nativa. Continuar?' } },
  { id: 'empty-recycle-bin', api: 'emptyRecycleBin', icon: 'trash', title: 'Esvaziar Lixeira',
    desc: 'Mede itens/tamanho, esvazia e mede de novo. Libera espaço em DISCO, não RAM. Também existe na aba Windows.',
    btn: 'Esvaziar Lixeira', danger: true,
    confirm: { title: 'Esvaziar a Lixeira?', confirmLabel: 'Continuar', danger: true,
      body: 'Os arquivos da Lixeira serão apagados de forma irreversível. Depois desta confirmação o Windows ainda pede a confirmação nativa. Continuar?' } },
];
const memMB = (bytes) => (bytes == null || isNaN(bytes) ? '—'
  : `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: Math.abs(bytes) >= 100 * 1048576 ? 0 : 1 })} MB`);
const memGB = (bytes) => (bytes == null || isNaN(bytes) ? '—'
  : `${(bytes / 1073741824).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`);
function memStatsHtml(s) {
  if (!s) return spinner('MEDINDO MEMÓRIA…');
  const total = s.totalBytes || 0;
  const restAvail = (s.availableBytes != null && s.standbyBytes != null && s.freeZeroBytes != null)
    ? Math.max(0, s.availableBytes - s.standbyBytes - s.freeZeroBytes) : null;
  const segs = [
    ['Em uso', s.usedBytes, 'used'],
    ['Standby cache', s.standbyBytes, 'standby'],
    ['Livre + zero', s.freeZeroBytes, 'free'],
    ['Outro disponível', restAvail, 'rest'],
  ].filter(([, v]) => v != null && total > 0);
  const segSum = segs.reduce((a, [, v]) => a + v, 0) || 1;
  return `
    <div class="stat-row mem-stat-row">
      ${statCard('RAM EM USO', s.usedPct == null ? '—' : `${String(s.usedPct).replace('.', ',')}%`, `${memGB(s.usedBytes)} de ${memGB(s.totalBytes)}`, 'ram')}
      ${statCard('DISPONÍVEL', memGB(s.availableBytes), 'standby + livre, reutilizável', 'check')}
      ${statCard('STANDBY CACHE', memGB(s.standbyBytes), s.standbyBytes == null ? 'contador indisponível' : 'cache de arquivos/programas', 'layers')}
      ${statCard('COMMIT', s.commitPct == null ? '—' : `${Math.round(s.commitPct)}%`, s.committedBytes == null ? '' : `${memGB(s.committedBytes)} de ${memGB(s.commitLimitBytes)}`, 'gauge')}
    </div>
    ${segs.length ? `<div class="mem-bar" role="img" aria-label="Composição da memória física">
      ${segs.map(([, v, cls]) => `<i class="mem-seg ${cls}" style="width:${(v / segSum * 100).toFixed(2)}%"></i>`).join('')}
    </div>
    <div class="mem-legend mono">${segs.map(([label, v, cls]) => `<span><i class="mem-dot ${cls}"></i>${esc(label.toUpperCase())} <b>${memGB(v)}</b> · ${total ? Math.round(v / total * 100) : '—'}%</span>`).join('')}</div>` : ''}
    <div class="kv-grid sm">
      ${[['Lista modificada', memMB(s.modifiedBytes)], ['Cache residente', memMB(s.cacheResidentBytes)],
         ['Standby core', memMB(s.standbyCoreBytes)], ['Standby normal', memMB(s.standbyNormalBytes)],
         ['Standby reserve', memMB(s.standbyReserveBytes)], ['Pool paginado', memMB(s.poolPagedBytes)],
         ['Pool não paginado', memMB(s.poolNonpagedBytes)],
         ['Administrador', s.admin ? 'sim' : 'não']]
        .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v)}</b></div>`).join('')}
    </div>
    <p class="hint">“Em uso” = total − disponível (inclui a lista modificada). Standby não é memória desperdiçada: o Windows reutiliza na hora quando um programa pede RAM. Medido às ${esc(fmtTime(new Date(s.at)))} pelos contadores do Windows.</p>`;
}
function memMetaText(id, s) {
  if (!s) return 'MEDINDO…';
  if (id === 'purge-standby') return s.standbyBytes == null ? 'STANDBY —' : `STANDBY ATUAL ${memMB(s.standbyBytes).toUpperCase()}`;
  if (id === 'trim-working-sets') return `DISPONÍVEL ${memGB(s.availableBytes).toUpperCase()}`;
  if (id === 'clear-clipboard') {
    const c = s.clipboard;
    if (!c) return 'CLIPBOARD —';
    if (!c.formats) return 'CLIPBOARD VAZIO';
    return `CLIPBOARD ${c.formats} FORMATO(S)${c.textBytes != null ? ` · TEXTO ${memMB(c.textBytes).toUpperCase()}` : ''}${c.hasImage ? ' · IMAGEM' : ''}${c.hasFiles ? ' · ARQUIVOS' : ''}`;
  }
  if (id === 'empty-recycle-bin') {
    const b = s.recycleBin;
    if (!b || b.count == null) return 'LIXEIRA —';
    return `LIXEIRA ${b.count} ITEM(NS) · ${memMB(b.bytes).toUpperCase()}${b.truncated ? ' (PARCIAL)' : ''}`;
  }
  return '';
}
function paintMemoryStats() {
  const s = S.cache.memSnap || null;
  const box = $('mem-stats');
  if (box) box.innerHTML = memStatsHtml(s);
  MEM_ACTIONS_UI.forEach((a) => {
    const el = document.querySelector(`[data-mem-meta="${a.id}"]`);
    if (el) el.textContent = memMetaText(a.id, s);
  });
}
function paintMemoryResults() {
  const box = $('mem-results');
  if (!box) return;
  const rows = S.cache.memResults || [];
  box.innerHTML = rows.length ? rows.map((r) => `
    <div class="mem-result ${r.ok ? 'ok' : 'err'}">
      <div class="mem-result-head"><span class="dot ${r.ok ? 'ok' : 'err'}"></span><b>${esc(r.label)}</b>
        <span class="mono">${esc(fmtTime(r.at))}</span></div>
      ${(r.lines || []).map((l) => `<p class="mono">${esc(l)}</p>`).join('')}
    </div>`).join('')
    : empty('NENHUMA AÇÃO DE MEMÓRIA NESTA SESSÃO');
}
async function loadMemorySnapshot() {
  if (S.cache.memFetching || !api.getMemorySnapshot) return;
  S.cache.memFetching = true;
  try {
    const r = await call(api.getMemorySnapshot);
    if (r && r.ok && r.snapshot) { S.cache.memSnap = r.snapshot; S.admin = !!r.snapshot.admin; }
  } finally {
    S.cache.memFetching = false;
    if (S.screen === 'cleaning' && S.cache.cleanTab === 'memory') paintMemoryStats();
  }
}
async function doMemoryAction(actionId, btn) {
  const a = MEM_ACTIONS_UI.find((x) => x.id === actionId);
  if (!a || !requireLicense() || S.busy.has('memory')) return;
  if (a.admin && !S.admin) { offerAdmin(); return; }
  const ok = await confirmModal(a.confirm);
  if (!ok) return;
  S.busy.add('memory'); busyBtn(btn, true, 'Medindo e executando…');
  const r = await call(api[a.api]);
  S.busy.delete('memory'); busyBtn(btn, false);
  if (r && r.canceled) { toast('Ação cancelada', a.title, 'info'); return; }
  const lines = (r && r.result && r.result.lines) || [];
  S.cache.memResults = S.cache.memResults || [];
  S.cache.memResults.unshift({ at: new Date(), label: a.title, ok: !!(r && r.ok), lines });
  S.cache.memResults = S.cache.memResults.slice(0, 12);
  addHistory('clean', a.title, r && r.ok ? 'success' : 'error', (r && (r.message || r.error)) || '');
  if (r && r.ok) toast(a.title, r.message || '', 'success');
  else {
    toast('Não foi possível', (r && (r.error || r.message)) || 'O motor recusou a ação.', 'error');
    if (r && r.code === 'admin_required') offerAdmin();
  }
  paintMemoryResults();
  loadMemorySnapshot();
}
function renderMemoryPanel(body) {
  if (S.cache.memTimer) { clearInterval(S.cache.memTimer); S.cache.memTimer = null; }
  body.innerHTML = `
    ${panel('Memória física', '<div id="mem-stats"></div>', { code: 'RAM',
      right: `<button class="btn btn-ghost btn-sm" id="mem-refresh">${ICON.refresh} Medir agora</button>` })}
    ${S.admin ? '' : `<div class="mem-admin-banner">
      <span class="opt-ico">${ICON.shield}</span>
      <div><b>Sem privilégios de administrador</b>
      <p>Liberar o standby cache exige elevação (o Windows nega o purge sem ela). Trim, clipboard e Lixeira funcionam sem admin — o trim pode não alcançar processos de outros usuários/sistema.</p></div>
      <button class="btn btn-ghost btn-sm" id="mem-admin">Reiniciar como admin</button>
    </div>`}
    ${panel('Ações de memória', `
      <div class="clean-list">
        ${MEM_ACTIONS_UI.map((a) => `
        <div class="clean-row mem-action-row">
          <span class="opt-ico mem-ico">${ICON[a.icon] || ICON.ram}</span>
          <div class="opt-copy"><b>${esc(a.title)}</b><p>${esc(a.desc)}</p>
            <div class="opt-tags mono">
              ${a.admin ? '<span class="tag tag-admin">ADMIN</span>' : ''}
              ${a.danger ? '<span class="tag risk-medium">CONFIRMAÇÃO NATIVA</span>' : ''}
              <span class="tag" data-mem-meta="${a.id}">MEDINDO…</span>
            </div></div>
          <button class="btn ${a.danger ? 'btn-danger' : 'btn-ghost'} btn-sm" data-mem-action="${a.id}"
            ${licensed() && !(a.admin && !S.admin) ? '' : 'disabled'}
            ${a.admin && !S.admin ? 'title="Exige administrador"' : ''}>${esc(a.btn)}</button>
        </div>`).join('')}
      </div>
      <p class="hint">Toda ação mede antes/depois e mostra a variação real — inclusive negativa, se outro processo alocar memória no intervalo. Limpeza de memória não entra no Desfazer: cache liberado se reconstrói sozinho; clipboard/Lixeira não voltam.</p>`,
      { code: 'MEM-ACT' })}
    ${panel('Resultados medidos (sessão)', '<div id="mem-results"></div>', { code: 'MEM-LOG' })}`;
  $('mem-refresh').onclick = () => loadMemorySnapshot();
  const adm = $('mem-admin'); if (adm) adm.onclick = () => offerAdmin();
  $$('[data-mem-action]', body).forEach((b) => b.onclick = () => doMemoryAction(b.dataset.memAction, b));
  paintMemoryStats();
  paintMemoryResults();
  loadMemorySnapshot();
  S.cache.memTimer = setInterval(() => {
    if (!document.contains(body) || S.screen !== 'cleaning' || S.cache.cleanTab !== 'memory') {
      clearInterval(S.cache.memTimer); S.cache.memTimer = null; return;
    }
    if (!document.hidden && !S.busy.has('memory')) loadMemorySnapshot();
  }, 6000);
}

function renderDiskTools(body) {
  body.innerHTML = `
    <div class="grid-2">
      ${panel('Mapa de disco', `
        <div class="form-row"><input id="disk-root" class="input mono" value="C:\\" aria-label="Pasta raiz da varredura">
          <button class="btn btn-primary btn-sm" id="disk-scan">Escanear</button>
          <button class="btn btn-ghost btn-sm hidden" id="disk-cancel">Cancelar</button></div>
        <div id="disk-progress" class="hint mono"></div>
        <div id="disk-result">${S.cache.diskScan ? diskScanHtml(S.cache.diskScan) : empty('ESCANEIE PARA VER O QUE OCUPA ESPAÇO')}</div>`, { code: 'DISK' })}
      ${panel('Arquivos grandes e duplicados', `
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="files-large">Grandes (≥100 MB)</button>
          <button class="btn btn-ghost btn-sm" id="files-dup">Duplicados (≥1 MB)</button>
        </div>
        <div id="files-result">${empty('SOMENTE LEITURA — NADA É APAGADO AQUI')}</div>`, { code: 'FILES' })}
    </div>`;
  const root = () => $('disk-root').value.trim() || 'C:\\';
  $('disk-scan').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Escaneando…');
    $('disk-cancel').classList.remove('hidden');
    const off = api.onDiskScanProgress ? api.onDiskScanProgress((p) => {
      const el = $('disk-progress');
      if (el) el.textContent = `${(p.entriesScanned || 0).toLocaleString('pt-BR')} itens · ${fmtBytes(p.totalBytes)}`;
    }) : null;
    const r = await call(api.scanDisk, { rootPath: root(), topN: 40 });
    if (off) off();
    if (r && r.ok) { S.cache.diskScan = r.result; $('disk-result').innerHTML = diskScanHtml(r.result); }
    else toast('Varredura falhou', resultError(r, ''), 'error');
    rerender();
  };
  $('disk-cancel').onclick = () => call(api.cancelDiskScan);
  $('files-large').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Procurando…');
    const r = await call(api.listLargeFiles, { rootPath: root(), limit: 50 });
    busyBtn(e.currentTarget, false);
    $('files-result').innerHTML = r && r.ok
      ? `<div class="mini-list">${(r.result.files || []).map((f) => `<div class="mini-row"><b class="path">${esc(f.path)}</b><span class="mono">${fmtBytes(f.size)}</span></div>`).join('') || empty('NENHUM ARQUIVO GRANDE')}</div>`
      : empty('FALHOU: ' + (resultError(r, '') || ''));
  };
  $('files-dup').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Comparando…');
    const r = await call(api.listDuplicateFiles, { rootPath: root(), limit: 30 });
    busyBtn(e.currentTarget, false);
    $('files-result').innerHTML = r && r.ok
      ? `<p class="hint mono">${r.result.totalGroups || 0} GRUPOS · ${fmtBytes(r.result.totalWastedBytes)} DESPERDIÇADOS</p>
         <div class="mini-list">${(r.result.groups || []).map((g) => `<div class="dup-group">
           <b class="mono">${fmtBytes(g.size)} × ${g.files.length}</b>
           ${g.files.map((f) => `<span class="path">${esc(f)}</span>`).join('')}</div>`).join('') || empty('SEM DUPLICADOS')}</div>`
      : empty('FALHOU: ' + (resultError(r, '') || ''));
  };
}
function diskScanHtml(res) {
  const top = res.top || [];
  const max = top[0]?.size || 1;
  return `<p class="hint mono">${esc(res.root)} · ${fmtBytes(res.totalBytes)} · ${(res.filesScanned || 0).toLocaleString('pt-BR')} arquivos${res.truncated ? ' · VARREDURA LIMITADA' : ''}${res.cancelled ? ' · CANCELADA' : ''}</p>
    <div class="disk-map">${top.slice(0, 24).map((t) => `
      <div class="disk-row"><span class="path">${esc(t.path)}</span>${meter(t.size / max * 100)}<b class="mono">${fmtBytes(t.size)}</b></div>`).join('')}</div>`;
}
async function renderSchedule(body) {
  body.innerHTML = panel('Limpeza agendada', spinner(), { code: 'SCHED' });
  const r = await call(api.getSchedule);
  const sch = (r && r.schedule) || { enabled: false, frequency: 'weekly', categories: [] };
  const cats = new Set(sch.categories || []);
  const nameOf = (id) => CLEAN_GROUPS.flatMap((g) => g.items).find((i) => i[0] === id)?.[1] || id;
  body.innerHTML = panel('Limpeza agendada', `
    <div class="switch-row"><div><b>Limpeza automática</b><p>Roda ao abrir o app quando vencer. Nunca inclui itens sensíveis.</p></div>
      ${toggle(sch.enabled, 'id="sched-enabled"', 'Limpeza agendada')}</div>
    <div class="form-row"><label class="mono" for="sched-freq">FREQUÊNCIA</label>
      <select id="sched-freq" class="select">
        ${[['daily', 'Diária'], ['weekly', 'Semanal'], ['monthly', 'Mensal']].map(([v, l]) => `<option value="${v}" ${sch.frequency === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></div>
    <div class="chip-grid">${SCHEDULE_CATS.map((id) => `
      <button class="chip ${cats.has(id) ? 'on' : ''}" data-sched-cat="${id}" aria-pressed="${cats.has(id)}">${esc(nameOf(id))}</button>`).join('')}</div>
    ${sch.lastRunAt ? `<p class="hint mono">ÚLTIMA EXECUÇÃO ${esc(fmtDate(sch.lastRunAt))}${sch.lastResult ? ` · ${sch.lastResult.cleaned}/${sch.lastResult.total} itens` : ''}</p>` : '<p class="hint mono">NUNCA EXECUTOU</p>'}
    <div class="quick-actions"><button class="btn btn-primary btn-sm" id="sched-save">Salvar agenda</button></div>`, { code: 'SCHED' });
  let enabled = sch.enabled;
  $('sched-enabled').onclick = (e) => { enabled = !enabled; e.currentTarget.classList.toggle('on', enabled); e.currentTarget.setAttribute('aria-checked', enabled); };
  $$('[data-sched-cat]', body).forEach((c) => c.onclick = () => {
    cats.has(c.dataset.schedCat) ? cats.delete(c.dataset.schedCat) : cats.add(c.dataset.schedCat);
    c.classList.toggle('on'); c.setAttribute('aria-pressed', cats.has(c.dataset.schedCat));
  });
  $('sched-save').onclick = async (e) => {
    if (enabled && !requireLicense()) return;
    busyBtn(e.currentTarget, true, 'Salvando…');
    const res = await call(api.setSchedule, { enabled, frequency: $('sched-freq').value, categories: [...cats] });
    busyBtn(e.currentTarget, false);
    toast(res && res.ok ? 'Agenda salva' : 'Falhou', resultError(res, ''), res && res.ok ? 'success' : 'error');
  };
}

/* ================= MONITOR / SERVIÇOS ================= */
SCREENS.monitor = (el) => {
  const s = S.snapshot;
  el.innerHTML = `
    ${screenHead('Monitor', 'PROCESSOS // INICIALIZAÇÃO // HARDWARE', `
      <button class="btn btn-ghost" id="mon-refresh">${ICON.refresh} Atualizar</button>
      <button class="btn btn-ghost" id="mon-diag">Diagnóstico completo</button>`)}
    <div class="stat-row">
      ${statCard('PROCESSOS', s?.processes?.count || '—', 'em execução', 'activity')}
      ${statCard('NÚCLEOS', s?.cpu?.cores || '—', s?.cpu?.model?.slice(0, 34) || '', 'cpu')}
      ${statCard('UPTIME', esc(s?.os?.uptime?.label || '—'), 'desde o boot', 'clock')}
      ${statCard('RAM LIVRE', s?.ram ? fmtGB(s.ram.free) + ' GB' : '—', s?.ram ? `de ${fmtGB(s.ram.total)} GB` : '', 'ram')}
    </div>
    <div class="grid-2">
      ${panel('Processos — maior memória', `
        <input id="mon-search" class="input" type="search" placeholder="Buscar processo…" aria-label="Buscar processo">
        <div id="mon-procs" class="mini-list"></div>`, { code: 'PROC' })}
      ${panel('Inicialização do Windows', `
        ${(s?.startup?.length)
          ? `<div class="mini-list">${s.startup.slice(0, 14).map((n) => `<div class="mini-row"><b>${esc(n)}</b><span class="mono">BOOT</span></div>`).join('')}</div>
             <p class="hint">Programas registrados para abrir com o Windows (leitura do registro).</p>`
          : empty('NENHUM ITEM DE INICIALIZAÇÃO DETECTADO')}`, { code: 'BOOT' })}
    </div>
    ${panel('Saúde dos discos (SMART)', `<div id="disk-health">${spinner('LENDO SMART…')}</div>`, { code: 'SMART' })}
    ${panel('Sistema', `<div class="kv-grid">
      ${[['Hostname', s?.os?.hostname], ['Plataforma', s?.os?.platform], ['Arquitetura', s?.os?.arch],
         ['Build', s?.os?.release], ['GPU', s?.gpu?.name], ['Plano de energia', S.powerPlan],
         ['Defender', s?.windows?.state], ['Licença', licensed() ? planLabel(S.auth.tier) : 'não ativada']]
        .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v || '—')}</b></div>`).join('')}
    </div>`, { code: 'SYS' })}`;
  $('mon-refresh').onclick = async () => { await pollSnapshot(); rerender(); };
  $('mon-diag').onclick = showDiagnostic;
  const search = $('mon-search');
  const paint = () => {
    const q = (search.value || '').toLowerCase();
    const items = (S.snapshot?.processes?.items || []).filter((p) => p.name.toLowerCase().includes(q));
    $('mon-procs').innerHTML = items.length
      ? items.map((p) => `<div class="mini-row"><b>${esc(p.name)}</b><span class="mono">PID ${p.pid ?? '—'} · ${p.memoryKB ? Math.round(p.memoryKB / 1024) + ' MB' : '—'}</span></div>`).join('')
      : empty('SEM PROCESSOS LISTADOS');
  };
  search.oninput = paint; paint();
  loadDiskHealth();
};
async function loadDiskHealth() {
  return swrLoad('diskHealth', () => call(api.getDiskHealth), (r, err) => paintDiskHealth(r, err));
}
function paintDiskHealth(r, err) {
  const el = $('disk-health'); if (!el) return;
  if (!r) { el.innerHTML = empty(err || 'SMART INDISPONÍVEL NESTE SISTEMA'); return; }
  const disks = (r && r.disks) || [];
  el.innerHTML = disks.length ? `<div class="disk-health-grid">${disks.map((d) => `
    <div class="health-card">
      <div class="health-top"><b>${esc(d.model || 'Disco')}</b>
        <span class="tag ${/healthy|ok|good/i.test(d.health || '') ? 'tag-on' : 'risk-medium'} mono">${esc(d.health || 'SEM LEITURA')}</span></div>
      <div class="kv-grid sm">
        ${[['Tipo', d.mediaType], ['Barramento', d.busType], ['Capacidade', d.sizeBytes ? fmtBytes(d.sizeBytes) : null],
           ['Temperatura', d.temperatureC != null ? d.temperatureC + '°C' : null],
           ['Vida restante', d.lifeRemainingPct != null ? d.lifeRemainingPct + '%' : null],
           ['Desgaste', d.wearPct != null ? d.wearPct + '%' : null],
           ['Horas ligado', d.powerOnHours != null ? d.powerOnHours.toLocaleString('pt-BR') + 'h' : null],
           ['Erros leitura/escrita', (d.readErrors != null || d.writeErrors != null) ? `${d.readErrors ?? '—'}/${d.writeErrors ?? '—'}` : null]]
          .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v ?? '—')}</b></div>`).join('')}
      </div>
      ${d.lifeRemainingPct != null ? meter(d.lifeRemainingPct) : ''}
    </div>`).join('')}</div>`
    : empty('SMART INDISPONÍVEL NESTE SISTEMA');
}
async function showDiagnostic() {
  const { root } = openModal(`<div class="modal-head"><span class="modal-ico">${ICON.activity}</span>
    <div><h3>Diagnóstico completo</h3><p>Hardware e Windows, direto do motor</p></div></div>
    <div id="diag-body">${spinner('COLETANDO…')}</div>`, { wide: true });
  const r = await call(api.getDiagnostic);
  const d = r && r.diagnostic;
  const body = root.querySelector('#diag-body');
  if (!d) { body.innerHTML = empty('DIAGNÓSTICO INDISPONÍVEL'); return; }
  const rows = [
    ['CPU', d.cpu ? `${d.cpu.name} · ${d.cpu.cores} núcleos/${d.cpu.threads} threads` : null],
    ['GPU', (d.gpu || []).map((g) => g.name).join(' · ')],
    ['RAM', d.ram ? `${d.ram.totalGB} GB · ${(d.ram.sticks || []).map((s) => `${Math.round(s.capacity / 1e9)}GB@${s.speed || '?'}MT/s`).join(' + ')}` : null],
    ['Armazenamento', (d.storage || []).map((s) => `${s.letter} ${s.freeGB}/${s.totalGB} GB livres`).join(' · ')],
    ['Monitores', (d.monitors || []).map((m) => `${m.resolution || ''} ${m.refreshRate ? m.refreshRate + 'Hz' : ''}`).join(' · ')],
    ['Windows', d.windows ? `${d.windows.version} (build ${d.windows.build})` : null],
    ['Plano de energia', d.powerPlan?.name],
    ['Game DVR', d.gameDVR ? (d.gameDVR.enabled ? 'ligado' : 'desligado') : null],
    ['Aceleração do mouse', d.mouseAccel ? (d.mouseAccel.enabled ? 'ligada' : 'desligada') : null],
  ];
  body.innerHTML = `<div class="kv-grid">${rows.map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v || '—')}</b></div>`).join('')}</div>`;
}
/* ================= SERVIÇOS DO WINDOWS (gerenciador real) =================
 * Lista real via services:list (CIM no motor). Iniciar/parar/reiniciar e
 * mudar inicialização passam por confirmação, exigem licença + admin
 * (autoridade no main) e entram na pilha de Desfazer. Serviço protegido
 * (blocklist no motor) mostra cadeado: não para, não reinicia e não muda
 * inicialização — só pode ser iniciado se estiver parado. */
const SVC_STARTUP_OPTIONS = [
  ['automatic', 'Automático'],
  ['automatic-delayed', 'Automático (atrasado)'],
  ['manual', 'Manual'],
  ['disabled', 'Desativado'],
];
function svcState() {
  if (!S.cache.svc) {
    S.cache.svc = { list: null, error: null, loading: false, q: '', status: 'all', startup: 'all', scroll: 0 };
  }
  return S.cache.svc;
}
const svcNorm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const svcByName = (name) => (svcState().list || []).find((s) => s.name === name) || null;
function svcFiltered() {
  const st = svcState();
  const q = svcNorm(st.q.trim());
  return (st.list || []).filter((s) => {
    if (st.status === 'running' && s.status !== 'running') return false;
    if (st.status === 'stopped' && s.status !== 'stopped') return false;
    if (st.status === 'other' && (s.status === 'running' || s.status === 'stopped')) return false;
    if (st.status === 'protected' && !s.protected) return false;
    if (st.startup !== 'all' && s.startup !== st.startup) return false;
    if (q && !svcNorm(`${s.name} ${s.displayName} ${s.description}`).includes(q)) return false;
    return true;
  });
}
function svcRowHtml(s) {
  const busy = S.busy.has('svc:' + s.name);
  const running = s.status === 'running';
  const stopped = s.status === 'stopped';
  const cannotStop = running && !s.canStop;
  const stopTitle = s.protected
    ? `Protegido: ${s.protectionReason}`
    : cannotStop ? 'O Windows não permite parar este serviço.' : 'Parar serviço';
  const startupOptions = [...SVC_STARTUP_OPTIONS];
  if (!startupOptions.some(([v]) => v === s.startup)) {
    startupOptions.push([s.startup, s.startupLabel]);
  }
  return `<div class="svc-row ${s.protected ? 'protected' : ''}" data-svc-row="${esc(s.name)}">
    <span class="dot ${running ? 'ok' : stopped ? '' : 'warn'}"></span>
    <div class="svc-copy">
      <b>${esc(s.displayName)}${s.protected ? `<span class="svc-lock" title="Serviço protegido — ${esc(s.protectionReason)}">${ICON.lock}</span>` : ''}</b>
      <small class="mono">${esc(s.name)}${s.pid ? ` · PID ${s.pid}` : ''}</small>
      ${s.description ? `<p title="${esc(s.description)}">${esc(s.description)}</p>` : ''}
      ${s.protected ? `<p class="svc-protected-note">${ICON.lock} Protegido: ${esc(s.protectionReason)}</p>` : ''}
    </div>
    <div class="svc-meta">
      <span class="tag ${running ? 'tag-on' : ''} mono">${esc(s.statusLabel.toUpperCase())}</span>
      <label class="svc-startup-label mono" for="svc-startup-${esc(s.name)}">INICIALIZAÇÃO</label>
      <select id="svc-startup-${esc(s.name)}" class="select svc-startup" data-svc-startup data-svc-name="${esc(s.name)}"
        ${busy ? 'disabled' : ''} title="${s.protected ? `Protegido: ${esc(s.protectionReason)} Só pode voltar para Automático.` : 'Tipo de inicialização'}"
        aria-label="Inicialização de ${esc(s.displayName)}">
        ${startupOptions.map(([v, label]) => `<option value="${esc(v)}" ${v === s.startup ? 'selected' : ''} ${s.protected && v !== 'automatic' && v !== 'automatic-delayed' && v !== s.startup ? 'disabled' : ''}>${esc(label)}</option>`).join('')}
      </select>
    </div>
    <div class="svc-actions">
      <button class="btn btn-ghost btn-sm" data-svc-action="start" data-svc-name="${esc(s.name)}"
        ${busy || running ? 'disabled' : ''} title="Iniciar serviço">${ICON.play} Iniciar</button>
      <button class="btn btn-ghost btn-sm" data-svc-action="stop" data-svc-name="${esc(s.name)}"
        ${busy || stopped || s.protected || cannotStop ? 'disabled' : ''} title="${esc(stopTitle)}">${ICON.pause} Parar</button>
      <button class="btn btn-ghost btn-sm" data-svc-action="restart" data-svc-name="${esc(s.name)}"
        ${busy || s.protected || cannotStop ? 'disabled' : ''} title="${esc(s.protected || cannotStop ? stopTitle : 'Reiniciar serviço')}">${ICON.refresh} Reiniciar</button>
    </div>
  </div>`;
}
function paintSvcList() {
  const st = svcState();
  const listEl = $('svc-list'); if (!listEl) return;
  const all = st.list || [];
  const setStat = (id, v) => { const n = $(id); if (n) n.textContent = v; };
  setStat('svc-stat-total', st.list ? all.length : '—');
  setStat('svc-stat-running', st.list ? all.filter((s) => s.status === 'running').length : '—');
  setStat('svc-stat-stopped', st.list ? all.filter((s) => s.status === 'stopped').length : '—');
  setStat('svc-stat-protected', st.list ? all.filter((s) => s.protected).length : '—');
  if (st.loading && !st.list) { listEl.innerHTML = spinner('LENDO SERVIÇOS DO WINDOWS…'); return; }
  if (st.error && !st.list) {
    listEl.innerHTML = `${empty('NÃO CONSEGUI LISTAR OS SERVIÇOS')}<p class="hint">${esc(st.error)}</p>
      <div class="quick-actions"><button class="btn btn-primary btn-sm" id="svc-retry">Tentar de novo</button></div>`;
    const retry = $('svc-retry');
    if (retry) retry.onclick = () => loadServices(true);
    return;
  }
  const rows = svcFiltered();
  const count = $('svc-count');
  if (count) count.textContent = `${rows.length} de ${all.length} serviços`;
  listEl.innerHTML = rows.length
    ? rows.map(svcRowHtml).join('')
    : empty('NENHUM SERVIÇO COM ESSE FILTRO');
}
async function loadServices(force = false) {
  const st = svcState();
  if (st.loading || (st.list && !force)) { paintSvcList(); return; }
  st.loading = true; st.error = null; paintSvcList();
  const r = await call(api.listServices);
  st.loading = false;
  if (r && r.ok && Array.isArray(r.services)) {
    st.list = r.services;
    logEvent(`Serviços listados: ${r.services.length} no Windows`, 'ok');
  } else {
    st.error = resultError(r, 'O motor não respondeu ao listar serviços.');
    if (!st.list) toast('Falha ao listar serviços', st.error, 'error');
  }
  paintSvcList();
}
function svcCacheUpdate(service) {
  if (!service || !service.name) return;
  const st = svcState();
  if (!st.list) return;
  const i = st.list.findIndex((s) => s.name === service.name);
  if (i >= 0) st.list[i] = service; else st.list.push(service);
}
/* Execução crua (sem confirmação/histórico): usada pelo fluxo normal e
 * pelas closures de Desfazer. Atualiza cache + lista se a tela estiver aberta. */
async function execServiceAction(name, action, force = false) {
  S.busy.add('svc:' + name); paintSvcList();
  const r = await call(api.serviceAction, name, action, { force });
  S.busy.delete('svc:' + name);
  if (r && r.service) svcCacheUpdate(r.service);
  paintSvcList();
  return r;
}
async function execServiceStartup(name, startup) {
  S.busy.add('svc:' + name); paintSvcList();
  const r = await call(api.setServiceStartup, name, startup);
  S.busy.delete('svc:' + name);
  if (r && r.service) svcCacheUpdate(r.service);
  paintSvcList();
  return r;
}
function svcGate(action) {
  if (!requireLicense()) return false;
  if (!S.admin) {
    toast('Precisa de administrador', 'Listar é livre, mas gerenciar serviços exige o Honest Boost elevado.', 'warn');
    offerAdmin();
    return false;
  }
  if (S.safeMode && action !== 'start' && action !== 'automatic' && action !== 'automatic-delayed') {
    toast('Modo Seguro ligado', 'Parar/reiniciar e deixar manual/desativado ficam bloqueados. Desligue o Modo Seguro para continuar.', 'warn');
    return false;
  }
  return true;
}
async function doServiceAction(svc, action, force = false) {
  if (!svc || S.busy.has('svc:' + svc.name)) return;
  if (!svcGate(action)) return;
  if (!force) {
    const verb = { start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar' }[action];
    const ok = await confirmModal({
      title: `${verb} serviço?`,
      body: `${svc.displayName} (${svc.name}) — agora: ${svc.statusLabel}, inicialização ${svc.startupLabel}.`
        + (action === 'stop' ? ' A função dele para até você iniciar de novo (dá para desfazer).' : '')
        + (action === 'restart' ? ' Ele para e volta em seguida; quem usa o serviço pode cair por alguns segundos.' : ''),
      confirmLabel: verb,
      danger: action !== 'start',
    });
    if (!ok) { logEvent(`Cancelado: ${verb.toLowerCase()} ${svc.name}`); return; }
  }
  const r = await execServiceAction(svc.name, action, force);
  if (r && r.ok) {
    const label = `${{ start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar' }[action]} ${svc.displayName}`;
    addHistory('service', label);
    if (!r.already && action !== 'restart' && !svc.protected) {
      const inverse = action === 'start' ? 'stop' : 'start';
      Undo.push(label, async () => {
        const u = await execServiceAction(svc.name, inverse, false);
        return u && u.ok ? { ok: true } : { ok: false, error: resultError(u, 'Falha ao reverter o serviço.') };
      });
    }
    toast(r.message || label, svc.protected && action === 'start'
      ? 'Serviço protegido: sem Desfazer de parada (ele não pode ser parado).'
      : action === 'restart' ? 'Reiniciar não entra no Desfazer (não muda estado persistente).' : 'Dá para desfazer no botão Desfazer.',
    'success');
    return;
  }
  if (r && r.code === 'has_dependents' && !force) {
    const deps = (r.dependents || []).join(', ');
    const ok = await confirmModal({
      title: 'Outros serviços dependem deste',
      body: `Parar ${svc.displayName} também para: ${deps}. Forçar mesmo assim?`,
      confirmLabel: 'Forçar parada',
      danger: true,
    });
    if (ok) return doServiceAction(svcByName(svc.name) || svc, action, true);
    logEvent(`Cancelado (dependentes): ${svc.name}`, 'err');
    return;
  }
  addHistory('service', `${action} ${svc.displayName}`, 'error', resultError(r, ''));
  toast('Não foi possível', resultError(r, 'O Windows recusou o comando.'), 'error');
  if (r && r.code === 'admin_required') offerAdmin();
}
async function doServiceStartup(svc, startup) {
  if (!svc || svc.startup === startup || S.busy.has('svc:' + svc.name)) { paintSvcList(); return; }
  if (!svcGate(startup)) { paintSvcList(); return; }
  const label = (SVC_STARTUP_OPTIONS.find(([v]) => v === startup) || [startup, startup])[1];
  const ok = await confirmModal({
    title: 'Mudar inicialização?',
    body: `${svc.displayName} (${svc.name}): ${svc.startupLabel} → ${label}.`
      + (startup === 'disabled' ? ' Desativado, ele não inicia nem manualmente até você mudar de volta (dá para desfazer).' : ' Vale a partir do próximo boot; o estado atual não muda.'),
    confirmLabel: 'Aplicar',
    danger: startup === 'disabled',
  });
  if (!ok) { logEvent(`Cancelado: inicialização de ${svc.name}`); paintSvcList(); return; }
  const r = await execServiceStartup(svc.name, startup);
  if (r && r.ok) {
    addHistory('service', `Inicialização de ${svc.displayName}: ${svc.startupLabel} → ${label}`);
    const previous = r.previous && r.previous.startup;
    if (!r.already && previous && previous !== 'unknown' && !svc.protected) {
      Undo.push(`Inicialização de ${svc.displayName}`, async () => {
        const u = await execServiceStartup(svc.name, previous);
        return u && u.ok ? { ok: true } : { ok: false, error: resultError(u, 'Falha ao restaurar a inicialização.') };
      });
    }
    toast(r.message || 'Inicialização alterada', svc.protected
      ? 'Serviço protegido: sem Desfazer (reverter seria deixar manual/desativado).'
      : 'Dá para desfazer no botão Desfazer.', 'success');
    return;
  }
  addHistory('service', `Inicialização de ${svc.displayName}`, 'error', resultError(r, ''));
  toast('Não foi possível', resultError(r, 'O Windows recusou a alteração.'), 'error');
  if (r && r.code === 'admin_required') offerAdmin();
  paintSvcList();
}
SCREENS.services = (el) => {
  const st = svcState();
  el.innerHTML = `
    ${screenHead('Serviços', 'GERENCIADOR DO WINDOWS // TEMPO REAL', `
      <button class="btn btn-ghost" id="svc-refresh">${ICON.refresh} Atualizar</button>`)}
    <div class="stat-row">
      ${statCard('TOTAL', '<span id="svc-stat-total">—</span>', 'serviços do Windows', 'gear')}
      ${statCard('EM EXECUÇÃO', '<span id="svc-stat-running">—</span>', 'rodando agora', 'activity')}
      ${statCard('PARADOS', '<span id="svc-stat-stopped">—</span>', 'sem processo', 'pause')}
      ${statCard('PROTEGIDOS', '<span id="svc-stat-protected">—</span>', 'críticos · com cadeado', 'lock')}
    </div>
    ${!S.admin ? `<div class="svc-banner warn">${ICON.lock}
      <p><b>Sem privilégios de administrador.</b> Listar e buscar é livre; iniciar, parar, reiniciar e mudar a inicialização exigem o Honest Boost elevado.</p>
      <button class="btn btn-primary btn-sm" id="svc-admin">Reiniciar como admin</button></div>` : ''}
    ${S.safeMode ? `<div class="svc-banner">${ICON.shield}
      <p><b>Modo Seguro ligado.</b> Parar/reiniciar e deixar manual/desativado ficam bloqueados; iniciar e voltar para automático continuam livres.</p></div>` : ''}
    ${panel('Serviços do Windows', `
      <div class="svc-toolbar">
        <input id="svc-search" class="input" type="search" placeholder="Buscar por nome, exibição ou descrição…"
          aria-label="Buscar serviço" value="${esc(st.q)}">
        <select id="svc-status-filter" class="select" aria-label="Filtrar por estado">
          <option value="all" ${st.status === 'all' ? 'selected' : ''}>Todos os estados</option>
          <option value="running" ${st.status === 'running' ? 'selected' : ''}>Em execução</option>
          <option value="stopped" ${st.status === 'stopped' ? 'selected' : ''}>Parados</option>
          <option value="other" ${st.status === 'other' ? 'selected' : ''}>Pausados/pendentes</option>
          <option value="protected" ${st.status === 'protected' ? 'selected' : ''}>Só protegidos</option>
        </select>
        <select id="svc-startup-filter" class="select" aria-label="Filtrar por inicialização">
          <option value="all" ${st.startup === 'all' ? 'selected' : ''}>Toda inicialização</option>
          ${SVC_STARTUP_OPTIONS.map(([v, label]) => `<option value="${v}" ${st.startup === v ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <span id="svc-count" class="svc-count mono"></span>
      </div>
      <div id="svc-list" class="svc-list"></div>
      <p class="hint">Leitura real do Windows (CIM). Serviços com cadeado são críticos (RPC, Plug and Play, energia, perfil, segurança, DHCP/DNS etc.):
        o Honest Boost não para, não reinicia e não deixa a inicialização manual/desativada — só inicia se estiverem parados e volta a inicialização para Automático.
        Parar/iniciar e mudar inicialização entram no <b>Desfazer</b> e no log de eventos.</p>`, { code: 'SVC' })}`;
  $('svc-refresh').onclick = () => loadServices(true);
  const adminBtn = $('svc-admin');
  if (adminBtn) adminBtn.onclick = () => offerAdmin();
  const search = $('svc-search');
  search.oninput = () => { st.q = search.value; paintSvcList(); };
  $('svc-status-filter').onchange = (e) => { st.status = e.target.value; paintSvcList(); };
  $('svc-startup-filter').onchange = (e) => { st.startup = e.target.value; paintSvcList(); };
  const listEl = $('svc-list');
  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-svc-action]');
    if (!btn || btn.disabled) return;
    doServiceAction(svcByName(btn.dataset.svcName), btn.dataset.svcAction);
  });
  listEl.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-svc-startup]');
    if (!sel) return;
    doServiceStartup(svcByName(sel.dataset.svcName), sel.value);
  });
  el.onscroll = () => { if (S.screen === 'services') st.scroll = el.scrollTop; };
  paintSvcList();
  if (st.scroll) requestAnimationFrame(() => { el.scrollTop = st.scroll; });
  loadServices(false);
};

/* ================= INTERNET ================= */
SCREENS.internet = (el) => {
  const s = S.snapshot;
  const netOpts = allOpts().filter((o) => /dns|rede|nagle|network/i.test(`${o.id} ${o.name} ${o.category}`));
  el.innerHTML = `
    ${screenHead('Internet', 'PING // JITTER // DNS', `
      <button class="btn btn-ghost" id="net-flush">Flush DNS</button>
      <button class="btn btn-primary" id="net-optimize" ${licensed() ? '' : 'disabled'}>Otimizar rede</button>`)}
    <div class="stat-row">
      ${statCard('DOWNLOAD', s?.network ? s.network.rxMBps.toFixed(1).replace('.', ',') + ' MB/s' : '—', 'agora', 'wifi')}
      ${statCard('UPLOAD', s?.network ? s.network.txMBps.toFixed(1).replace('.', ',') + ' MB/s' : '—', 'agora', 'upload')}
      ${statCard('PING MÉDIO', S.cache.pingAvg != null ? Math.round(S.cache.pingAvg) + ' ms' : '—', 'radar de servidores', 'activity')}
      ${statCard('DNS ATUAL', esc(S.cache.dnsCurrent || '—'), 'servidor primário', 'globe')}
    </div>
    <div class="grid-2">
      ${panel('Radar de ping', `<div id="ping-body">${S.cache.ping ? pingHtml(S.cache.ping) : empty('TESTE OS SERVIDORES DE JOGO')}</div>`,
        { code: 'PING', right: `<button class="btn btn-primary btn-sm" id="ping-run">Testar</button>` })}
      ${panel('Qualidade da conexão', `
        <div class="form-row"><input id="net-host" class="input mono" value="1.1.1.1" aria-label="Host do teste">
          <select id="net-count" class="select" aria-label="Quantidade de pacotes">
            <option value="10">10 pacotes</option><option value="20" selected>20 pacotes</option><option value="30">30 pacotes</option>
          </select>
          <button class="btn btn-primary btn-sm" id="net-quality">Medir</button></div>
        <div id="net-quality-body">${empty('LATÊNCIA, JITTER E PERDA REAIS')}</div>`, { code: 'QUAL' })}
    </div>
    ${panel('DNS — ranking testado na sua conexão', `<div id="dns-body">${S.cache.dns ? dnsHtml(S.cache.dns) : empty('MEÇA E TROQUE EM 1 CLIQUE (COM DESFAZER)')}</div>`,
      { code: 'DNS', right: `<button class="btn btn-primary btn-sm" id="dns-rank">Medir DNS</button>
        <button class="btn btn-ghost btn-sm" id="dns-restore">Restaurar</button>` })}
    ${panel('Otimizações de rede', netOpts.length
      ? `<div class="opt-list">${netOpts.map((o) => optRow(o, { compact: true })).join('')}</div>`
      : spinner('CARREGANDO CATÁLOGO…'), { code: 'NET' })}`;
  $('net-flush').onclick = (e) => doApply('flushdns', e.currentTarget);
  $('net-optimize').onclick = (e) => doBatch(['flushdns', 'system-responsiveness'].filter((id) => optById(id)), 'Otimização de rede', e.currentTarget);
  $('ping-run').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Testando…');
    const r = await call(api.testPingRadar);
    busyBtn(e.currentTarget, false);
    if (r && r.ok) {
      S.cache.ping = r.results || [];
      const pings = S.cache.ping.map((x) => x.result?.ping).filter((v) => typeof v === 'number');
      S.cache.pingAvg = pings.length ? pings.reduce((a, b) => a + b, 0) / pings.length : null;
      $('ping-body').innerHTML = pingHtml(S.cache.ping);
    } else toast('Radar falhou', resultError(r, ''), 'error');
  };
  $('net-quality').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Medindo…');
    const r = await call(api.testNetQuality, { host: $('net-host').value.trim() || '1.1.1.1', count: Number($('net-count').value) });
    busyBtn(e.currentTarget, false);
    $('net-quality-body').innerHTML = r && r.ok ? `
      <div class="kv-grid">
        ${[['Latência média', r.avgMs != null ? Math.round(r.avgMs) + ' ms' : null],
           ['Mín / Máx', (r.minMs != null && r.maxMs != null) ? `${Math.round(r.minMs)} / ${Math.round(r.maxMs)} ms` : null],
           ['Jitter', r.jitterMs != null ? r.jitterMs.toFixed(1).replace('.', ',') + ' ms' : null],
           ['Perda', r.lossPct != null ? r.lossPct.toFixed(0) + `% (${r.lost}/${r.sent})` : null]]
          .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v ?? '—')}</b></div>`).join('')}
      </div>` : empty('MEDIÇÃO FALHOU');
  };
  $('dns-rank').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Medindo…');
    const r = await call(api.rankDns);
    busyBtn(e.currentTarget, false);
    if (r && r.ok) {
      S.cache.dns = r;
      S.cache.dnsCurrent = (r.currentServers || [])[0] || null;
      $('dns-body').innerHTML = dnsHtml(r); bindDns();
    } else toast('Medição de DNS falhou', resultError(r, ''), 'error');
  };
  $('dns-restore').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Restaurando…');
    const r = await call(api.restoreDns);
    busyBtn(e.currentTarget, false);
    toast(r && r.ok ? 'DNS restaurado' : 'Falhou', r?.message || resultError(r, ''), r && r.ok ? 'success' : 'error');
  };
  bindOptRows(el); bindDns();
  if (!S.catalog) ensureCatalog().then(() => { if (S.screen === 'internet') rerender(); });
};
function pingHtml(results) {
  return `<div class="mini-list">${results.map((x) => {
    const r = x.result || {};
    return `<div class="mini-row"><div><b>${esc(x.location || x.id)}</b><small class="mono">${esc(x.host || '')}</small></div>
      <span class="ping-val mono ${esc(r.quality || '')}">${r.ping != null ? Math.round(r.ping) + ' ms' : 'offline'}</span></div>`;
  }).join('')}</div>`;
}
function dnsHtml(r) {
  return `<div class="mini-list">${(r.ranking || []).map((d) => `
    <div class="mini-row"><div><b>${esc(d.name)}</b><small class="mono">${esc((d.servers || []).join(' · '))}${d.current ? ' · ATUAL' : ''}</small></div>
      <span class="mono">${d.resolveMs != null ? Math.round(d.resolveMs) + ' ms' : 'sem resposta'}</span>
      ${d.current ? '<span class="tag tag-on mono">EM USO</span>' : `<button class="btn btn-ghost btn-sm" data-dns="${esc(d.id)}" ${licensed() ? '' : 'disabled'}>Usar</button>`}
    </div>`).join('')}</div>`;
}
function bindDns() {
  $$('[data-dns]').forEach((b) => b.onclick = async () => {
    if (!requireLicense()) return;
    busyBtn(b, true, 'Trocando…');
    const r = await call(api.setDns, { providerId: b.dataset.dns });
    if (r && r.ok) {
      addHistory('dns', `DNS trocado para ${r.provider || b.dataset.dns}`);
      Undo.push('Troca de DNS', async () => { const u = await call(api.restoreDns); return u && u.ok ? { ok: true } : { ok: false, error: resultError(u, '') }; });
      toast('DNS atualizado', r.message || '', 'success');
      S.cache.dns = null; rerender();
    } else { busyBtn(b, false); toast('Falhou', resultError(r, 'Pode exigir administrador.'), 'error'); offerAdmin(); }
  });
}

/* ================= SEGURANÇA ================= */
SCREENS.security = (el) => {
  el.innerHTML = `
    ${screenHead('Segurança', 'DEFENDER // INTEGRIDADE // DEBLOAT')}
    <div class="grid-2">
      ${panel('Microsoft Defender', `<div id="defender-body">${spinner('CONSULTANDO DEFENDER…')}</div>`,
        { code: 'DEF', right: `<button class="btn btn-primary btn-sm" id="defender-scan">Varredura rápida</button>` })}
      ${panel('Reparo do Windows', `
        <p class="hint">Verificação de arquivos do sistema (SFC + DISM) e limpeza de temporários, em lote reversível onde aplicável.</p>
        <div class="quick-actions">
          <button class="btn btn-primary btn-sm" id="sec-repair" ${licensed() ? '' : 'disabled'}>Reparar agora</button>
          <button class="btn btn-ghost btn-sm" data-goto="restoration">Pontos de restauração</button>
        </div>`, { code: 'FIX' })}
    </div>
    ${panel('Debloat — apps pré-instalados', `<div id="debloat-body">${spinner('ESCANEANDO APPS…')}</div>`, { code: 'BLOAT' })}`;
  $$('[data-goto]', el).forEach((b) => b.onclick = () => navigate(b.dataset.goto));
  $('sec-repair').onclick = (e) => doBatch(['sfc-dism', 'temp-cleanup'].filter((id) => optById(id)), 'Reparo do Windows', e.currentTarget);
  $('defender-scan').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Varrendo… (pode demorar)');
    const r = await call(api.runDefenderQuickScan);
    busyBtn(e.currentTarget, false);
    addHistory('defender', 'Varredura rápida do Defender', r && r.ok ? 'success' : 'error');
    toast(r && r.ok ? 'Varredura concluída' : 'Varredura falhou', resultError(r, ''), r && r.ok ? 'success' : 'error');
    loadDefender();
  };
  loadDefender(); loadDebloat();
  if (!S.catalog) ensureCatalog();
};
async function loadDefender() {
  return swrLoad('defender', () => call(api.getDefenderStatus), (r, err) => paintDefender(r, err));
}
function paintDefender(r, err) {
  const el = $('defender-body'); if (!el) return;
  if (!r) { el.innerHTML = empty(err || 'DEFENDER INDISPONÍVEL'); return; }
  S.defender = r;
  el.innerHTML = r && r.ok ? `<div class="kv-grid">
      ${[['Proteção em tempo real', r.realTime ? 'Ligada' : 'Desligada'],
         ['Serviço', r.amService || '—'],
         ['Última varredura rápida', r.quickScan ? fmtDate(r.quickScan) : '—'],
         ['Assinaturas', r.signatures ? fmtDate(r.signatures) : '—']]
        .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v)}</b></div>`).join('')}
    </div>` : empty('DEFENDER INDISPONÍVEL');
}
async function loadDebloat() {
  return swrLoad('bloat', () => call(api.scanBloatware), (r, err) => paintDebloat(r, err));
}
function paintDebloat(r, err) {
  const el = $('debloat-body'); if (!el) return;
  if (!r) { el.innerHTML = empty(err || 'ESCANEAMENTO INDISPONÍVEL'); return; }
  const list = (r && r.list) || [];
  const selected = S.cache.bloatSelected || (S.cache.bloatSelected = new Set());
  el.innerHTML = list.length ? `
    <div class="clean-list">${list.map((a) => `<div class="clean-row">
      <label class="opt-check"><input type="checkbox" data-bloat="${esc(a.id)}" ${selected.has(a.id) ? 'checked' : ''} ${a.installed ? '' : 'disabled'} aria-label="Selecionar ${esc(a.name)}"></label>
      <div class="opt-copy"><b>${esc(a.name)}</b><p>${esc(a.desc || '')}</p></div>
      <span class="tag ${a.installed ? 'risk-medium' : 'tag-on'} mono">${a.installed ? 'INSTALADO' : 'AUSENTE'}</span>
    </div>`).join('')}</div>
    <div class="quick-actions"><button class="btn btn-danger btn-sm" id="bloat-remove" ${licensed() && selected.size ? '' : 'disabled'}>
      Remover selecionados (${selected.size})</button></div>
    <p class="hint">Remoção de apps UWP não entra no Desfazer (reinstale pela Microsoft Store se precisar).</p>`
    : empty('NENHUM APP DA LISTA DETECTADO');
  // Checkbox só repinta a partir do cache — antes cada clique re-escaneava
  // todos os pacotes UWP no PowerShell.
  $$('[data-bloat]', el).forEach((c) => c.onchange = () => { c.checked ? selected.add(c.dataset.bloat) : selected.delete(c.dataset.bloat); paintDebloat(S.cache.bloat); });
  const btn = $('bloat-remove');
  if (btn) btn.onclick = async () => {
    if (!requireLicense()) return;
    const ok = await confirmModal({ title: 'Remover apps?', danger: true, confirmLabel: 'Remover',
      body: `${selected.size} app(s) serão desinstalados para o seu usuário.` });
    if (!ok) return;
    busyBtn(btn, true, 'Removendo…');
    const res = await call(api.removeBloatware, [...selected]);
    selected.clear();
    delete S.cache.bloat;
    addHistory('clean', `Debloat: ${res?.removed ?? 0} apps removidos`, res && res.ok ? 'success' : 'error');
    toast(res && res.ok ? 'Apps removidos' : 'Falhou', res?.message || resultError(res, ''), res && res.ok ? 'success' : 'error');
    loadDebloat();
  };
}

/* ================= RESTAURAÇÃO / HISTÓRICO ================= */
SCREENS.restoration = (el) => {
  el.innerHTML = `
    ${screenHead('Restauração', 'SNAPSHOT DE REGISTRO // PONTO DO WINDOWS // BACKUP')}
    <div class="grid-2">
      ${panel('Snapshot do Honest Boost', `
        <div class="kv-grid">
          <div class="kv"><small class="mono">ALTERAÇÕES REGISTRADAS</small><b>${S.recovery?.count ?? '—'}</b></div>
          <div class="kv"><small class="mono">ÚLTIMO SNAPSHOT</small><b>${S.recovery?.createdAt ? esc(fmtDate(S.recovery.createdAt)) : '—'}</b></div>
        </div>
        <p class="hint">Antes de cada otimização, o motor guarda o estado anterior do registro. Restaurar volta tudo ao estado original.</p>
        <div class="quick-actions">
          <button class="btn btn-danger btn-sm" id="restore-registry">Restaurar registro</button>
          <button class="btn btn-ghost btn-sm" id="restore-point">Criar ponto do Windows</button>
        </div>`, { code: 'SNAP' })}
      ${panel('Backup de configurações', `
        <p class="hint">Exporte ou importe seu perfil (preset e preferências) e sincronize com a conta nas Configurações.</p>
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="profile-export">${ICON.download} Exportar perfil</button>
          <button class="btn btn-ghost btn-sm" id="profile-import">${ICON.upload} Importar perfil</button>
          <button class="btn btn-ghost btn-sm" id="backup-settings">Backup rápido</button>
          <button class="btn btn-ghost btn-sm" id="restore-backup">Restaurar backup</button>
        </div>
        <div id="backup-result"></div>`, { code: 'BKP' })}
    </div>
    ${panel('Pilha de Desfazer (sessão)', undoStackHtml(), { code: 'UNDO' })}`;
  $('restore-registry').onclick = async (e) => {
    const ok = await confirmModal({ title: 'Restaurar registro?', danger: true, confirmLabel: 'Restaurar',
      body: 'Todas as alterações de registro feitas pelo Honest Boost voltam ao estado original.' });
    if (!ok) return;
    busyBtn(e.currentTarget, true, 'Restaurando…');
    const r = await call(api.restoreRegistry);
    busyBtn(e.currentTarget, false);
    const res = r && r.result;
    addHistory('restore', 'Restauração do registro', r && r.ok ? 'success' : 'error');
    toast(r && r.ok ? 'Registro restaurado' : 'Falhou',
      res ? `${res.restored ?? 0} itens restaurados${res.failures?.length ? ` · ${res.failures.length} falhas` : ''}` : resultError(r, ''),
      r && r.ok ? 'success' : 'error');
    refreshCatalog(true);
  };
  $('restore-point').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Criando…');
    const r = await call(api.createRestorePoint, 'Honest Boost — manual');
    busyBtn(e.currentTarget, false);
    toast(r && r.ok ? 'Ponto de restauração criado' : 'Falhou', r?.result?.message || resultError(r, 'Pode exigir administrador.'), r && r.ok ? 'success' : 'error');
    if (!(r && r.ok)) offerAdmin();
  };
  $('profile-export').onclick = async () => {
    const profile = { preset: S.preset, theme: document.documentElement.dataset.theme, safeMode: S.safeMode, exportedAt: new Date().toISOString() };
    const r = await call(api.exportProfile, profile);
    if (r && r.ok) toast('Perfil exportado', r.filePath || '', 'success');
    else if (!(r && r.canceled)) toast('Falhou', resultError(r, ''), 'error');
  };
  $('profile-import').onclick = async () => {
    const r = await call(api.importProfile);
    if (r && r.ok && r.profile) {
      if (r.profile.preset) { S.preset = r.profile.preset; ls.set('hb.preset', S.preset); }
      toast('Perfil importado', 'Preset restaurado do arquivo.', 'success'); rerender();
    } else if (!(r && r.canceled)) toast('Falhou', resultError(r, ''), 'error');
  };
  $('backup-settings').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Salvando…');
    const r = await call(api.backupSettings);
    busyBtn(e.currentTarget, false);
    $('backup-result').innerHTML = `<p class="hint mono">${esc(r?.result?.message || resultError(r, ''))}</p>`;
  };
  $('restore-backup').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Lendo…');
    const r = await call(api.restoreBackup);
    busyBtn(e.currentTarget, false);
    $('backup-result').innerHTML = `<p class="hint mono">${esc(r?.result?.message || resultError(r, ''))}</p>`;
  };
  bindUndoStack(el);
};
function undoStackHtml() {
  if (!Undo.stack.length) return empty('NADA PARA DESFAZER NESTA SESSÃO');
  return `<div class="mini-list">${[...Undo.stack].reverse().map((u) => `
    <div class="mini-row"><div><b>${esc(u.label)}</b><small class="mono">${esc(fmtTime(u.at))}</small></div>
      <button class="btn btn-ghost btn-sm" data-undo-to="${u.id}">Reverter até aqui</button></div>`).join('')}</div>`;
}
function bindUndoStack(root) {
  $$('[data-undo-to]', root).forEach((b) => b.onclick = async () => { await Undo.undoTo(Number(b.dataset.undoTo)); rerender(); });
}
SCREENS.history = (el) => {
  const q = (S.cache.histQuery || '').toLowerCase();
  const list = S.history.filter((h) => !q || `${h.label} ${h.type} ${h.detail || ''} ${(h.items || []).map((i) => `${i.name} ${i.reason || ''}`).join(' ')}`.toLowerCase().includes(q));
  el.innerHTML = `
    ${screenHead('Histórico', 'AUDITORIA LOCAL // DESFAZER EM CADEIA', `
      <button class="btn btn-ghost" id="hist-clear">Limpar histórico</button>`)}
    ${panel('Pilha de Desfazer', undoStackHtml(), { code: 'UNDO' })}
    ${panel('Operações', `
      <input id="hist-search" class="input" type="search" placeholder="Buscar operação…" value="${esc(S.cache.histQuery || '')}" aria-label="Buscar no histórico">
      <div class="mini-list hist-list">${list.slice(0, 60).map((h) => {
        const fails = (h.items || []).filter((i) => i.status !== 'applied');
        const oks = (h.items || []).filter((i) => i.status === 'applied');
        const expand = (h.items && h.items.length)
          ? `<details class="hist-detail"><summary>${oks.length} aplicadas${fails.length ? ` · ${fails.length} com problema — ver motivo` : ''}</summary>
              ${oks.length ? `<small>✓ ${esc(oks.map((i) => i.name).join(', '))}</small>` : ''}
              ${fails.map((i) => `<small class="hist-fail">✗ <b>${esc(i.name)}</b> — ${esc(i.reason || 'sem motivo registrado')}</small>`).join('')}
            </details>`
          : (h.detail ? `<small>${esc(h.detail)}</small>` : '');
        return `
        <div class="mini-row"><span class="dot ${h.status === 'error' ? 'err' : 'ok'}"></span>
          <div><b>${esc(h.label)}</b>${expand}</div>
          <span class="mono">${esc(fmtDate(h.date))} ${esc(fmtTime(new Date(h.date)))}</span></div>`;
      }).join('')
        || empty('NENHUMA OPERAÇÃO REGISTRADA')}</div>`, { code: 'AUDIT', right: `<span class="mono">${list.length} REGISTROS</span>` })}`;
  const search = $('hist-search');
  search.oninput = () => { S.cache.histQuery = search.value; const pos = search.selectionStart; rerender(); const n = $('hist-search'); n.focus(); n.setSelectionRange(pos, pos); };
  $('hist-clear').onclick = async () => {
    const ok = await confirmModal({ title: 'Limpar histórico?', body: 'Apaga o registro local de operações. Não desfaz alterações.', confirmLabel: 'Limpar', danger: true });
    if (ok) { S.history = []; ls.set('hb.history', []); rerender(); }
  };
  bindUndoStack(el);
};

/* ================= IA ================= */
function aiContext() {
  const s = S.snapshot || {};
  const rec = S.catalog?.recommended || [];
  return {
    cpu: { modelo: s.cpu?.model, nucleos: s.cpu?.cores, usoPct: s.cpu?.usage != null ? Math.round(s.cpu.usage) : null },
    gpu: { modelo: s.gpu?.name, usoPct: s.gpu?.usageOk ? Math.round(s.gpu.usage) : null, tempC: s.gpuTemp ?? null },
    ram: { totalGB: s.ram ? Number(fmtGB(s.ram.total).replace(',', '.')) : null, usoPct: s.ram?.pct != null ? Math.round(s.ram.pct) : null },
    discos: (s.disk?.space || []).map((d) => ({ unidade: d.device, totalGB: Number(fmtGB(d.size).replace(',', '.')), livreGB: Number(fmtGB(d.free).replace(',', '.')) })),
    processosTopMemoria: (s.processes?.items || []).slice(0, 8).map((p) => ({ executavel: p.name, memoriaMB: p.memoryKB ? Math.round(p.memoryKB / 1024) : null })),
    processosTotal: s.processes?.count ?? null,
    sistema: { plataforma: s.os?.platform, arquitetura: s.os?.arch, uptimeHoras: s.os?.uptime ? Math.round(s.os.uptime.seconds / 360) / 10 : null },
    planoEnergia: S.powerPlan,
    otimizacoes: {
      aplicadas: allOpts().filter(isApplied).map((o) => o.name),
      recomendadasPendentes: rec.filter((o) => !isApplied(o)).map((o) => o.name),
      totalCatalogo: allOpts().length,
    },
    benchmark: S.cache.bench?.[0] ? { total: S.cache.bench[0].totalScore, cpu: S.cache.bench[0].cpu?.score, ram: S.cache.bench[0].ram?.score, disco: S.cache.bench[0].disk?.score } : null,
    // Últimas operações COM falhas e motivos: sem isso a IA só podia
    // responder "os dados não incluem qual operação falhou".
    ultimasOperacoes: S.history.slice(0, 6).map((h) => ({
      quando: h.date, operacao: h.label, resultado: h.status === 'error' ? 'com falhas' : 'ok',
      aplicadas: (h.items || []).filter((i) => i.status === 'applied').map((i) => i.name).slice(0, 15),
      falhas: (h.items || []).filter((i) => i.status !== 'applied')
        .map((i) => ({ otimizacao: i.name, motivo: String(i.reason || '').slice(0, 240) })),
      ...(h.items && h.items.length ? {} : (h.detail ? { detalhe: String(h.detail).slice(0, 300) } : {})),
    })),
  };
}
SCREENS.ai = (el) => {
  el.innerHTML = `
    ${screenHead('Assistente IA', 'DIAGNÓSTICO // CHAT COM CONTEXTO DA MÁQUINA', `
      <span class="mono ai-status" id="ai-status">VERIFICANDO…</span>`)}
    <div class="grid-ai">
      ${panel('Diagnóstico inteligente', `
        <p class="hint">A IA lê um resumo do seu PC (sem dados pessoais) e diz o que está pesando e o que otimizar primeiro.</p>
        <textarea id="ai-question" class="input" rows="2" maxlength="500" placeholder="Pergunta opcional — ex.: por que meu FPS cai no CS2?" aria-label="Pergunta para o diagnóstico"></textarea>
        <div class="quick-actions"><button class="btn btn-primary" id="ai-diagnose">Diagnosticar meu PC</button></div>
        <div id="ai-diag-result"></div>`, { code: 'DIAG' })}
      ${panel('Chat', `
        <div id="ai-messages" class="ai-messages">
          ${S.aiChat.length ? S.aiChat.map((m) => `<div class="ai-msg ${m.role}"><span class="mono">${m.role === 'user' ? 'VOCÊ' : 'IA'}</span><p>${esc(m.content).replace(/\n/g, '<br>')}</p></div>`).join('')
            : empty('PERGUNTE QUALQUER COISA SOBRE SEU PC')}
        </div>
        <div class="form-row">
          <input id="ai-input" class="input" placeholder="Ex.: meu PC trava no Valorant, o que faço?" aria-label="Mensagem para a IA">
          <button class="btn btn-primary" id="ai-send">Enviar</button>
        </div>`, { code: 'CHAT' })}
    </div>`;
  loadAiStatus();
  $('ai-diagnose').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Analisando…');
    await ensureCatalog();
    const r = await call(api.aiDiagnose, { context: aiContext(), question: $('ai-question').value.trim() || undefined });
    busyBtn(e.currentTarget, false);
    const text = r && (r.text || r.reply);
    $('ai-diag-result').innerHTML = r && r.ok && text
      ? `<div class="ai-text">${esc(text).replace(/\n/g, '<br>')}</div>`
      : `<div class="ai-text warn">${esc(aiErrorText(r))}</div>`;
    loadAiStatus(true);
  };
  const send = async () => {
    const input = $('ai-input');
    const text = input.value.trim();
    if (!text || S.busy.has('ai')) return;
    S.busy.add('ai');
    S.aiChat.push({ role: 'user', content: text });
    input.value = ''; rerender();
    await ensureCatalog();
    const r = await call(api.aiChat, {
      messages: S.aiChat.slice(-12),
      context: aiContext(),
    });
    S.busy.delete('ai');
    const reply = r && (r.text || r.reply);
    S.aiChat.push({ role: 'assistant', content: r && r.ok && reply ? reply : aiErrorText(r) });
    if (S.screen === 'ai') { rerender(); const m = $('ai-messages'); if (m) m.scrollTop = m.scrollHeight; }
    loadAiStatus(true);
  };
  $('ai-send').onclick = send;
  $('ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
};
async function loadAiStatus(force = false) {
  if (!force && S.cache.aiStatus && Date.now() - S.cache.aiStatusAt < 60000) return paintAiStatus();
  const r = await call(api.aiStatus);
  S.cache.aiStatus = r; S.cache.aiStatusAt = Date.now();
  paintAiStatus();
}
function paintAiStatus() {
  const el = $('ai-status'); if (!el) return;
  const r = S.cache.aiStatus;
  if (!r) { el.textContent = 'IA INDISPONÍVEL'; return; }
  if (r.code === 'no_license') el.textContent = 'IA · REQUER LICENÇA';
  else if (r.ok && r.configured) el.textContent = `IA ATIVA${r.quota ? ` · ${r.quota.remaining}/${r.quota.limit} HOJE` : ''}`;
  else el.textContent = 'IA NÃO CONFIGURADA NO SERVIDOR';
}

/* ================= CONFIGURAÇÕES / LICENÇA ================= */
SCREENS.settings = (el) => {
  const theme = document.documentElement.dataset.theme;
  el.innerHTML = `
    ${screenHead('Configurações', 'PREFERÊNCIAS // CONTA // SOBRE')}
    <div class="grid-2">
      ${panel('Aparência e comportamento', `
        <div class="switch-row"><div><b>Tema</b><p>Escuro é o visual do console; claro mantém legibilidade</p></div>
          <div class="segmented">
            <button class="seg ${theme === 'dark' ? 'on' : ''}" data-theme-set="dark">Escuro</button>
            <button class="seg ${theme === 'light' ? 'on' : ''}" data-theme-set="light">Claro</button>
          </div></div>
        <div class="switch-row"><div><b>Animações</b><p>Movimento e brilhos da interface</p></div>
          ${toggle(!document.body.classList.contains('no-anim'), 'id="set-anim"', 'Animações')}</div>
        <div class="switch-row"><div><b>Coluna de telemetria</b><p>Métricas ao vivo à direita</p></div>
          ${toggle(!document.body.classList.contains('tele-off'), 'id="set-tele"', 'Telemetria')}</div>
        <div class="switch-row"><div><b>Iniciar com o Windows</b><p>Abre o Honest Boost no boot</p></div>
          ${toggle(!!S.cache.autostart, 'id="set-autostart"', 'Iniciar com o Windows')}</div>
        <div class="switch-row"><div><b>Janela mini</b><p>Telemetria flutuante sempre visível</p></div>
          <button class="btn btn-ghost btn-sm" id="set-mini">Alternar mini</button></div>
        <div class="switch-row"><div><b>Pausar música em jogo</b><p>Pausa o Spotify/player quando um jogo abre e retoma ao fechar · Ctrl+Alt+M play/pause</p></div>
          ${toggle(!!S.cache.mediaAutoPause, 'id="set-media-autopause"', 'Pausar música em jogo')}</div>`, { code: 'UI' })}
      ${panel('Segurança', `
        <div class="switch-row"><div><b>Modo Seguro</b><p>Bloqueia ajustes de risco médio e limpeza sensível</p></div>
          ${toggle(S.safeMode, 'id="set-safe"', 'Modo Seguro')}</div>
        <div class="switch-row"><div><b>Administrador</b><p>${S.admin ? 'Rodando como administrador' : 'Sem privilégios elevados'}</p></div>
          ${S.admin ? '<span class="tag tag-on mono">ADMIN</span>' : '<button class="btn btn-ghost btn-sm" id="set-admin">Reiniciar como admin</button>'}</div>
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="set-logs">Ver logs</button>
          <button class="btn btn-danger btn-sm" id="set-reset">Resetar preferências</button>
        </div>`, { code: 'SEC' })}
    </div>
    <div class="grid-2">
      ${panel('Sincronização na conta', `
        <p class="hint">Tema, preset, Modo Seguro, perfis de jogo e agenda — salvos na sua licença.</p>
        <div class="quick-actions">
          <button class="btn btn-primary btn-sm" id="sync-push" ${licensed() ? '' : 'disabled'}>Enviar para a conta</button>
          <button class="btn btn-ghost btn-sm" id="sync-pull" ${licensed() ? '' : 'disabled'}>Baixar da conta</button>
        </div>
        <div id="sync-result"></div>`, { code: 'SYNC' })}
      ${panel('Sobre e atualizações', `
        <div class="kv-grid">
          ${[['Versão', S.info?.version ? 'v' + S.info.version : '—'],
             ['Plataforma', S.info?.platform || S.snapshot?.os?.platform || '—'],
             ['Windows', S.info?.windows || S.snapshot?.os?.release || '—'],
             ['Arquitetura', S.info?.arch || S.snapshot?.os?.arch || '—']]
            .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b>${esc(v)}</b></div>`).join('')}
        </div>
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="set-update">Verificar atualizações</button>
          <span class="hint mono" id="update-status">${S.update ? esc(S.update) : ''}</span>
        </div>
        <p class="hint mono">ATALHOS · CTRL+K comandos · CTRL+Z desfazer · CTRL+ALT+B boost · CTRL+ALT+M play/pause · F5 atualizar</p>`, { code: 'APP' })}
    </div>`;
  $$('[data-theme-set]', el).forEach((b) => b.onclick = () => setTheme(b.dataset.themeSet));
  $('set-anim').onclick = () => setAnimations(document.body.classList.contains('no-anim'));
  $('set-tele').onclick = () => { setTelemetry(document.body.classList.contains('tele-off')); rerender(); };
  $('set-safe').onclick = () => setSafeMode(!S.safeMode);
  $('set-mini').onclick = async () => { const r = await call(api.toggleMini); toast(r && r.ok ? (r.visible ? 'Mini aberta' : 'Mini fechada') : 'Falhou', '', r && r.ok ? 'success' : 'error'); };
  const adm = $('set-admin'); if (adm) adm.onclick = () => offerAdmin();
  $('set-autostart').onclick = async () => {
    const r = await call(api.setAutostart, !S.cache.autostart);
    if (r && r.ok) { S.cache.autostart = !!r.openAtLogin; toast(`Iniciar com o Windows ${S.cache.autostart ? 'ligado' : 'desligado'}`, '', 'success'); }
    else toast('Falhou', resultError(r, ''), 'error');
    rerender();
  };
  if (S.cache.autostart == null) call(api.getAutostart).then((r) => { S.cache.autostart = !!(r && r.openAtLogin); if (S.screen === 'settings') rerender(); });
  $('set-media-autopause').onclick = async () => {
    const next = !S.cache.mediaAutoPause;
    const r = await call(api.setMediaSettings, { autoPauseOnGame: next });
    if (r && r.ok) {
      S.cache.mediaAutoPause = !!r.settings.autoPauseOnGame;
      toast(`Pausar música em jogo ${S.cache.mediaAutoPause ? 'ligado' : 'desligado'}`, '', 'success');
    } else toast('Falhou', resultError(r, ''), 'error');
    rerender();
  };
  if (S.cache.mediaAutoPause == null && api.getMediaSettings) {
    call(api.getMediaSettings).then((r) => {
      S.cache.mediaAutoPause = !!(r && r.ok && r.settings && r.settings.autoPauseOnGame);
      if (S.screen === 'settings') rerender();
    });
  }
  $('set-logs').onclick = showLogs;
  $('set-reset').onclick = async () => {
    const ok = await confirmModal({ title: 'Resetar preferências?', danger: true, confirmLabel: 'Resetar',
      body: 'Tema, histórico local e preferências voltam ao padrão. Licença e otimizações não são afetadas.' });
    if (!ok) return;
    ['hb.theme', 'hb.telemetry', 'hb.animations', 'hb.history', 'hb.preset', 'hb.onboarded'].forEach((k) => ls.del(k));
    S.history = []; S.preset = 'custom';
    toast('Preferências resetadas', '', 'success'); rerender();
  };
  $('set-update').onclick = async (e) => {
    busyBtn(e.currentTarget, true, 'Verificando…');
    const r = await call(api.checkForUpdates);
    busyBtn(e.currentTarget, false);
    S.update = r && r.ok ? (r.available ? `Nova versão ${r.version || ''} disponível` : 'Você está na versão mais recente') : (r?.error || 'Sem resposta');
    $('update-status').textContent = S.update;
    if (r && r.available) {
      const ok = await confirmModal({ title: 'Atualização disponível', body: `Versão ${r.version || 'nova'} pronta para instalar.`, confirmLabel: 'Instalar agora' });
      if (ok) await call(api.installUpdate);
    }
  };
  $('sync-push').onclick = (e) => syncPush(e.currentTarget);
  $('sync-pull').onclick = (e) => syncPull(e.currentTarget);
};
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  ls.set('hb.theme', theme);
  rerender();
}
function showLogs() {
  const lines = [
    ...S.log.map((e) => `${fmtTime(e.at)} ${e.text}`),
    '--- histórico ---',
    ...S.history.slice(0, 50).map((h) => `${h.date} [${h.status}] ${h.label}`),
  ].join('\n');
  const { root } = openModal(`<div class="modal-head"><span class="modal-ico">${ICON.clock}</span>
    <div><h3>Logs da sessão</h3><p>Eventos e operações recentes</p></div></div>
    <pre class="log-pre mono">${esc(lines)}</pre>
    <div class="modal-actions"><button class="btn btn-primary" id="logs-copy">Copiar logs</button></div>`, { wide: true });
  root.querySelector('#logs-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(lines); toast('Logs copiados', '', 'success'); }
    catch { toast('Não consegui copiar', '', 'warn'); }
  };
}
async function collectSyncSettings() {
  const games = await call(api.listGames);
  const schedule = await call(api.getSchedule);
  const profiles = {};
  (games?.games || []).forEach((g) => { if (g.presetId) profiles[g.exe] = g.presetId; });
  return {
    v: 1, theme: document.documentElement.dataset.theme,
    telemetry: !document.body.classList.contains('tele-off'),
    animations: !document.body.classList.contains('no-anim'),
    preset: S.preset, safeMode: S.safeMode,
    gamesEnabled: !!games?.enabled, gameProfiles: profiles,
    schedule: schedule?.schedule ? { enabled: schedule.schedule.enabled, frequency: schedule.schedule.frequency, categories: schedule.schedule.categories } : null,
  };
}
async function syncPush(btn) {
  busyBtn(btn, true, 'Enviando…');
  const settings = await collectSyncSettings();
  const cur = await call(api.syncGet);
  const r = await call(api.syncPut, { settings, baseUpdatedAt: cur?.updatedAt });
  busyBtn(btn, false);
  $('sync-result').innerHTML = `<p class="hint mono">${r && r.ok ? 'SINCRONIZADO · ' + esc(fmtDate(r.updatedAt)) : esc(aiErrorText(r))}</p>`;
  if (r && r.ok) toast('Configurações sincronizadas', '', 'success');
}
async function syncPull(btn) {
  busyBtn(btn, true, 'Baixando…');
  const r = await call(api.syncGet);
  busyBtn(btn, false);
  if (!r || !r.ok || !r.settings) { $('sync-result').innerHTML = `<p class="hint mono">${esc(aiErrorText(r))}</p>`; return; }
  const ok = await confirmModal({ title: 'Aplicar configurações da conta?', body: 'Tema, preset, Modo Seguro, perfis de jogo e agenda serão substituídos pelos da conta.', confirmLabel: 'Aplicar' });
  if (!ok) return;
  const s = r.settings;
  if (s.theme) { document.documentElement.dataset.theme = s.theme; ls.set('hb.theme', s.theme); }
  if (s.preset) { S.preset = s.preset; ls.set('hb.preset', s.preset); }
  if (typeof s.telemetry === 'boolean') setTelemetry(s.telemetry);
  if (typeof s.animations === 'boolean') { document.body.classList.toggle('no-anim', !s.animations); ls.set('hb.animations', s.animations ? '1' : '0'); }
  if (typeof s.safeMode === 'boolean') await call(api.setSafeMode, s.safeMode).then((x) => { if (x && x.ok) S.safeMode = !!x.safeMode; });
  if (typeof s.gamesEnabled === 'boolean') await call(api.setGamesEnabled, s.gamesEnabled);
  for (const [exe, presetId] of Object.entries(s.gameProfiles || {})) await call(api.setGameProfile, exe, presetId);
  if (s.schedule) await call(api.setSchedule, s.schedule);
  toast('Configurações aplicadas', '', 'success');
  rerender();
}
SCREENS.auth = (el) => {
  const info = S.auth?.info || {};
  const days = info.expiryDate ? Math.max(0, Math.ceil((new Date(info.expiryDate) - Date.now()) / 86400000)) : null;
  el.innerHTML = `
    ${screenHead('Licença', 'CONTA // ATIVAÇÃO // DISPOSITIVOS')}
    <div class="grid-2">
      ${licensed() ? panel('Conta ativa', `
        <div class="account-hero">
          <span class="avatar big">${esc((S.auth.user?.nickname || 'H').slice(0, 1).toUpperCase())}</span>
          <div><b>${esc(S.auth.user?.nickname || 'Conta Honest Boost')}</b>
            <p class="mono">${esc(planLabel(S.auth.tier || info.tier))}${S.auth.offline ? ' · MODO OFFLINE' : ''}</p></div>
          <span class="tag tag-on mono">ATIVA</span>
        </div>
        <div class="kv-grid">
          ${[['Chave', info.licenseIdMasked || info.licenseId || '—'],
             ['Validade', info.lifetime ? 'Vitalícia' : info.expiryDate ? `${fmtDate(info.expiryDate)}${days != null ? ` · ${days} dias` : ''}` : '—'],
             ['Dispositivos', info.machineLimit != null ? `${info.machinesUsed ?? '—'}/${info.machineLimit}` : '—'],
             ['Offline até', info.offlineUntil ? fmtDate(info.offlineUntil) : '—']]
            .map(([k, v]) => `<div class="kv"><small class="mono">${esc(k.toUpperCase())}</small><b class="mono">${esc(v)}</b></div>`).join('')}
        </div>
        <div class="quick-actions">
          <button class="btn btn-ghost btn-sm" id="auth-copy">${ICON.copy} Copiar chave mascarada</button>
          <button class="btn btn-ghost btn-sm" id="auth-plans">Ver planos</button>
          <button class="btn btn-danger btn-sm" id="auth-logout">Desconectar</button>
        </div>`, { code: 'ACC' })
      : panel('Ativar licença', `
        <p class="hint">Cole sua chave HB- para liberar otimizações, IA e sincronização. A chave fica cifrada no seu PC e nunca aparece na tela.</p>
        <div class="form-row">
          <input id="auth-key" class="input mono" type="password" placeholder="HB-XXXX-XXXX-XXXX" autocomplete="off" aria-label="Chave de licença">
          <button class="btn btn-primary" id="auth-activate">${ICON.key} Ativar</button>
        </div>
        <div id="auth-error"></div>
        <div class="quick-actions"><button class="btn btn-ghost btn-sm" id="auth-plans">Não tenho licença — ver planos</button></div>`, { code: 'KEY' })}
      ${panel('O que a licença libera', `
        <ul class="feature-list">
          ${['Todas as otimizações e presets', 'Botão Desfazer e rollback completo', 'Assistente IA com diagnóstico', 'Auto-Boost por jogo e Modo Torneio', 'Sincronização de configurações na conta', 'Limpeza agendada e mapa de disco']
            .map((f) => `<li>${ICON.check}<span>${esc(f)}</span></li>`).join('')}
        </ul>`, { code: 'PRO' })}
    </div>`;
  const plans = $('auth-plans'); if (plans) plans.onclick = () => call(api.openPlans);
  const activate = $('auth-activate');
  if (activate) {
    const submit = async () => {
      const key = $('auth-key').value.trim();
      if (!key) { $('auth-error').innerHTML = `<p class="form-error">Cole sua chave de licença.</p>`; return; }
      busyBtn(activate, true, 'Validando…');
      const r = await call(api.authenticateWithKey, key);
      busyBtn(activate, false);
      if (r && r.ok) {
        S.auth = r; paintAccount();
        toast('Licença ativada', `Bem-vindo, ${r.user?.nickname || ''}!`, 'success');
        logEvent('Licença ativada', 'ok');
        navigate('dashboard');
      } else {
        $('auth-error').innerHTML = `<p class="form-error">${esc(authErrorText(r))}</p>`;
      }
    };
    activate.onclick = submit;
    $('auth-key').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }
  const copy = $('auth-copy');
  if (copy) copy.onclick = async () => {
    try { await navigator.clipboard.writeText(info.licenseIdMasked || info.licenseId || ''); toast('Chave mascarada copiada', '', 'success'); } catch {}
  };
  const logout = $('auth-logout');
  if (logout) logout.onclick = async () => {
    const ok = await confirmModal({ title: 'Desconectar licença?', body: 'O app volta ao modo de visualização neste PC.', confirmLabel: 'Desconectar', danger: true });
    if (!ok) return;
    await call(api.logout);
    S.auth = { ok: false };
    paintAccount(); toast('Licença desconectada', '', 'warn'); rerender();
  };
};
function authErrorText(r) {
  const map = {
    key_not_found: 'Chave não encontrada. Confira se colou inteira.',
    key_expired: 'Esta licença expirou.',
    key_revoked: 'Esta licença foi revogada.',
    key_suspended: 'Esta licença está suspensa.',
    device_limit_reached: 'Limite de dispositivos atingido para esta licença.',
    missing_key: 'Cole sua chave de licença.',
    no_stored_key: 'Nenhuma chave guardada neste PC.',
  };
  return map[r?.code] || r?.error || 'Não foi possível validar a chave.';
}

/* ================= paleta de comandos ================= */
function openPalette() {
  const root = $('palette-root');
  const commands = [
    ...NAV_FLAT.map((i) => ({ label: i.label, sub: i.group, icon: i.icon, run: () => navigate(i.id) })),
    { label: 'Executar otimização recomendada', sub: 'Ação', icon: 'bolt', run: () => doApplyRecommended(null) },
    { label: 'Desfazer última alteração', sub: 'Ação', icon: 'restore', run: () => Undo.undoLast() },
    { label: 'Liberar RAM', sub: 'Ação', icon: 'ram', run: () => doFreeRam(null) },
    { label: 'Painel de memória (RAM)', sub: 'Limpeza', icon: 'ram', run: () => { S.cache.cleanTab = 'memory'; navigate('cleaning'); } },
    { label: 'Flush DNS', sub: 'Ação', icon: 'wifi', run: () => doApply('flushdns', null) },
    { label: 'Reiniciar Explorer', sub: 'Ação', icon: 'refresh', run: () => call(api.restartExplorer) },
    { label: 'Rodar benchmark', sub: 'Performance', icon: 'gauge', run: () => { navigate('performance'); setTimeout(() => runBenchmark($('bench-run')), 300); } },
    { label: 'Alternar janela mini', sub: 'Ação', icon: 'monitor', run: () => call(api.toggleMini) },
    ...allOpts().slice(0, 33).map((o) => ({ label: o.name, sub: `Otimização · ${o.category}`, icon: 'bolt', run: () => { navigate('optimizations'); S.cache.optQuery = o.name; rerender(); } })),
  ];
  root.innerHTML = `<div class="modal-backdrop palette-backdrop">
    <div class="palette" role="dialog" aria-modal="true" aria-label="Paleta de comandos">
      <label class="palette-search">${ICON.search}
        <input id="palette-input" placeholder="Buscar tela, ação ou otimização…" aria-label="Buscar comando"></label>
      <div id="palette-list" class="palette-list"></div>
      <div class="palette-foot mono">↑↓ NAVEGAR · ENTER EXECUTAR · ESC FECHAR</div>
    </div></div>`;
  const input = $('palette-input');
  let filtered = commands, active = 0;
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const paint = () => {
    $('palette-list').innerHTML = filtered.slice(0, 12).map((c, i) => `
      <button class="palette-item ${i === active ? 'on' : ''}" data-idx="${i}">
        ${ICON[c.icon] || ICON.bolt}<b>${esc(c.label)}</b><span class="mono">${esc(c.sub)}</span></button>`).join('')
      || empty('NENHUM COMANDO');
    $$('.palette-item', root).forEach((b) => b.onclick = () => { const c = filtered[Number(b.dataset.idx)]; close(); c && c.run(); });
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, Math.min(filtered.length, 12) - 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); paint(); }
    else if (e.key === 'Enter') { const c = filtered[active]; close(); c && c.run(); }
  };
  document.addEventListener('keydown', onKey);
  root.querySelector('.palette-backdrop').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) close(); });
  input.oninput = () => {
    const q = input.value.toLowerCase();
    filtered = commands.filter((c) => `${c.label} ${c.sub}`.toLowerCase().includes(q));
    active = 0; paint();
  };
  paint();
  setTimeout(() => input.focus(), 50);
}
function openNotifications() {
  const { root } = openModal(`<div class="modal-head"><span class="modal-ico">${ICON.bell}</span>
    <div><h3>Notificações</h3><p>Eventos desta sessão</p></div></div>
    <div class="mini-list">${S.notifications.length
      ? S.notifications.map((n) => `<div class="mini-row"><span class="dot ${n.kind === 'error' ? 'err' : n.kind === 'success' ? 'ok' : 'warn'}"></span>
          <div><b>${esc(n.title)}</b>${n.body ? `<small>${esc(n.body)}</small>` : ''}</div>
          <span class="mono">${esc(fmtTime(n.at))}</span></div>`).join('')
      : empty('NENHUMA NOTIFICAÇÃO')}</div>
    <div class="modal-actions"><button class="btn btn-ghost" id="notify-clear">Limpar</button></div>`);
  root.querySelector('#notify-clear').onclick = () => { S.notifications = []; paintNotifyBadge(); openNotifications(); };
}

/* ================= onboarding ================= */
function maybeOnboard() {
  if (ls.get('hb.onboarded', false)) return;
  const steps = [
    ['bolt', 'Bem-vindo ao Honest Boost', 'Console de otimização do Windows: score real, ajustes validados e rollback seguro em tudo.'],
    ['gauge', 'Score e presets', 'O dashboard mostra quantas otimizações recomendadas já estão ativas. Um clique executa o pacote inteiro.'],
    ['restore', 'Desfazer sempre visível', 'Toda alteração entra na pilha do botão Desfazer, no topo. Mexeu, não gostou, reverteu.'],
    ['spark', 'IA que conhece seu PC', 'Diagnóstico e chat com contexto da sua máquina — sem dados pessoais, direto do seu plano.'],
  ];
  let i = 0;
  const root = $('onboard-root');
  const paint = () => {
    const [icon, title, desc] = steps[i];
    root.innerHTML = `<div class="modal-backdrop"><div class="onboard" role="dialog" aria-modal="true" aria-label="Tour de boas-vindas">
      <span class="onboard-ico">${ICON[icon]}</span><h3>${esc(title)}</h3><p>${esc(desc)}</p>
      <div class="onboard-dots">${steps.map((_, d) => `<i class="${d === i ? 'on' : ''}"></i>`).join('')}</div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="onboard-skip">Pular tour</button>
        <button class="btn btn-primary" id="onboard-next">${i === steps.length - 1 ? 'Começar' : 'Próximo'}</button>
      </div></div></div>`;
    root.querySelector('#onboard-skip').onclick = done;
    root.querySelector('#onboard-next').onclick = () => { i++; i >= steps.length ? done() : paint(); };
  };
  const done = () => { ls.set('hb.onboarded', true); root.innerHTML = ''; };
  paint();
}

/* ================= polling / boot ================= */
let _snapshotInFlight = false;
async function pollSnapshot() {
  if (_snapshotInFlight) return;
  _snapshotInFlight = true;
  let r;
  try { r = await call(api.getSnapshot); } finally { _snapshotInFlight = false; }
  if (!r || !r.ok || !r.snapshot) return;
  S.snapshot = r.snapshot;
  const push = (arr, v) => { if (typeof v === 'number') { arr.push(v); if (arr.length > 40) arr.shift(); } };
  push(S.hist.cpu, r.snapshot.cpu?.usage);
  push(S.hist.ram, r.snapshot.ram?.pct);
  if (r.snapshot.gpu?.usageOk) push(S.hist.gpu, r.snapshot.gpu.usage);
  push(S.hist.net, r.snapshot.network?.rxMBps);
  if (typeof r.snapshot.gpuTemp === 'number') push(S.hist.temp, r.snapshot.gpuTemp);
  paintTelemetry();
  if (S.screen === 'dashboard') paintCpuChart();
  // dados lentos do dashboard no máximo a cada 60s
  if (Date.now() - S.lastSlowFetch > 60000) {
    S.lastSlowFetch = Date.now();
    call(api.getPowerPlan).then((p) => { if (p && p.ok) S.powerPlan = p.name; });
    call(api.getRecoveryStatus).then((p) => { if (p && p.ok) S.recovery = p.status; });
  }
}
function wireShell() {
  $('btn-mini').innerHTML = ICON.monitor;
  $('btn-tele').innerHTML = ICON.activity;
  $('btn-palette').innerHTML = ICON.cmd;
  $('btn-notify').insertAdjacentHTML('afterbegin', ICON.bell);
  $('btn-theme').innerHTML = ICON.moon;
  $('btn-refresh').innerHTML = ICON.refresh;
  $('btn-undo').onclick = () => Undo.undoLast();
  $('btn-mini').onclick = async () => { const r = await call(api.toggleMini); if (!(r && r.ok)) toast('Mini indisponível', resultError(r, ''), 'warn'); };
  $('btn-tele').onclick = () => setTelemetry(document.body.classList.contains('tele-off'));
  $('btn-palette').onclick = openPalette;
  $('btn-notify').onclick = openNotifications;
  $('btn-theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  $('btn-refresh').onclick = async () => { await Promise.all([pollSnapshot(), refreshCatalog(true)]); rerender(); toast('Dados atualizados', '', 'success'); };
  $('lb-activate').onclick = () => navigate('auth');
  $('lb-plans').onclick = () => call(api.openPlans);
  $('log-clear').onclick = () => { S.log = []; paintLog(); };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/input|textarea|select/i.test(document.activeElement?.tagName || '')) { e.preventDefault(); Undo.undoLast(); }
    else if (e.key === 'F5') { e.preventDefault(); $('btn-refresh').click(); }
  });
  if (api.onUpdateStatus) api.onUpdateStatus((p) => {
    if (!p) return;
    if (p.stage === 'available') { S.update = `Nova versão ${p.version || ''} disponível`; toast('Atualização disponível', p.version || '', 'info'); }
    else if (p.stage === 'downloaded') toast('Atualização pronta', 'Instale em Configurações.', 'success');
    else if (p.stage === 'error') logEvent('Falha ao verificar atualizações', 'err');
  });
  if (api.onMediaEvent) api.onMediaEvent((p) => {
    if (!p) return;
    logEvent(p.type === 'auto-paused' ? `Música pausada para ${p.game || 'o jogo'}` : 'Música retomada', 'ok');
    pollMedia();
  });
  if (api.onGameBoostEvent) api.onGameBoostEvent((p) => {
    if (!p) return;
    logEvent(p.type === 'started' ? `Jogo detectado: ${p.game?.name || ''}` : `Jogo fechado: ${p.game?.name || ''}`, 'ok');
    if (S.screen === 'performance') loadGames();
  });
}
let booted = false;
async function boot() {
  if (booted) return; booted = true;
  const fill = $('boot-fill'), status = $('boot-status');
  const step = (pct, text) => { if (fill) fill.style.width = pct + '%'; if (status) status.textContent = text; };
  // preferências antes do primeiro paint
  document.documentElement.dataset.theme = ls.get('hb.theme', 'dark') === 'light' ? 'light' : 'dark';
  if (ls.get('hb.animations', '1') === '0') document.body.classList.add('no-anim');
  if (ls.get('hb.telemetry', '1') === '0') document.body.classList.add('tele-off');
  // fonte da marca depois do paint (fallback Segoe UI; CSP permite Google Fonts)
  setTimeout(() => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@400;600;700&display=swap';
    document.head.appendChild(l);
  }, 900);
  step(20, 'CONECTANDO AO MOTOR…');
  const [info, auth, safe, admin] = await Promise.all([
    call(api.getInfo), call(api.authenticateWithKey), call(api.getSafeMode), call(api.isAdmin),
  ]);
  S.info = info?.info || null;
  S.auth = auth && auth.ok ? auth : { ok: false, code: auth?.code };
  S.safeMode = !!(safe && safe.safeMode);
  S.admin = !!(admin && admin.admin);
  step(55, 'COLETANDO TELEMETRIA…');
  buildRail(); buildTelemetry(); buildMediaCard(); wireShell(); paintLog();
  $('rail-version').textContent = S.info?.version ? 'v' + S.info.version : '';
  step(80, 'MONTANDO CONSOLE…');
  navigate('dashboard');
  // Telemetria e catálogo chegam atrás do primeiro paint (SWR): a janela
  // abre na hora e os painéis preenchem conforme os dados chegam.
  pollSnapshot().then(() => { if (S.screen === 'dashboard') rerender(); });
  ensureCatalog().then(() => { if (S.screen === 'dashboard' || S.screen === 'optimizations') rerender(); });
  step(100, 'PRONTO');
  logEvent(`Honest Boost iniciado — ${S.info?.version ? 'v' + S.info.version : ''}`, 'ok');
  logEvent(licensed() ? `Licença ativa (${planLabel(S.auth.tier)})` : 'Modo de visualização — sem licença', licensed() ? 'ok' : 'warn');
  setTimeout(() => {
    $('boot').classList.add('done');
    $('app').classList.remove('hidden');
    setTimeout(() => $('boot').remove(), 500);
    setTimeout(maybeOnboard, 1200);
  }, 350);
  setInterval(() => { if (!document.hidden) pollSnapshot(); }, 1500);
  pollMedia();
  setInterval(() => { if (!document.hidden) pollMedia(); }, 2000);
  setInterval(() => { if (!document.hidden && S.media && S.media.playing) paintMediaProgress(); }, 500);
  setTimeout(() => call(api.checkForUpdates), 8000);
}
document.addEventListener('DOMContentLoaded', boot);

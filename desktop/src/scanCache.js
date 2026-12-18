'use strict';
// ============================================================
// scanCache.js — Honest Boost
// Cache em memória para leituras caras do Windows (PowerShell/CIM).
//
// Problema: cada troca de aba re-disparava scans de segundos (Defender
// ~13s, Win32_LogicalDisk/OperatingSystem >20s no PC de referência,
// winget list por ferramenta). Resultado: telas presas em "ESCANEANDO…".
//
// Semântica:
// - fresh (idade < ttl): devolve o cache, zero spawn.
// - stale (ttl <= idade < staleTtl): devolve o cache NA HORA e revalida
//   em segundo plano (stale-while-revalidate) — a aba nunca espera.
// - expirado/sem cache: aguarda a leitura, mas chamadas concorrentes
//   compartilham a MESMA Promise (dedupe).
// - erro na revalidação mantém o valor antigo; erro sem cache propaga.
// - invalidate(prefixo) após ações que mudam o estado lido.
// ============================================================

const _entries = new Map(); // key -> { value, at, ttl, staleTtl, inflight }

function _refresh(key, entry, fn) {
  if (entry.inflight) return entry.inflight;
  entry.inflight = (async () => {
    try {
      const value = await fn();
      entry.value = value;
      entry.at = Date.now();
      entry.hasValue = true;
      return value;
    } finally {
      entry.inflight = null;
    }
  })();
  return entry.inflight;
}

/**
 * @param {string} key
 * @param {number} ttlMs       janela "fresco" (sem revalidar)
 * @param {() => Promise<any>} fn  leitura cara
 * @param {object} [opts] { staleMs: janela SWR após o ttl (padrão 10x ttl),
 *                          force: ignora cache e aguarda leitura nova }
 */
async function cached(key, ttlMs, fn, opts = {}) {
  let entry = _entries.get(key);
  if (!entry) {
    entry = { value: undefined, hasValue: false, at: 0, inflight: null };
    _entries.set(key, entry);
  }
  const staleMs = opts.staleMs != null ? opts.staleMs : ttlMs * 10;
  const age = Date.now() - entry.at;

  if (!opts.force && entry.hasValue) {
    if (age < ttlMs) return entry.value;
    if (age < ttlMs + staleMs) {
      // SWR: responde já, revalida atrás. Erro de revalidação não derruba
      // quem já recebeu o valor antigo.
      _refresh(key, entry, fn).catch(() => {});
      return entry.value;
    }
  }
  return _refresh(key, entry, fn);
}

/** Invalida chaves que começam com o prefixo (ou todas, sem argumento). */
function invalidate(prefix) {
  if (!prefix) { _entries.clear(); return; }
  for (const key of [..._entries.keys()]) {
    if (key.startsWith(prefix)) _entries.delete(key);
  }
}

/** Só para testes/diagnóstico. */
function _stats() {
  return [..._entries.entries()].map(([key, e]) => ({
    key, ageMs: e.hasValue ? Date.now() - e.at : null, inflight: !!e.inflight,
  }));
}

module.exports = { cached, invalidate, _stats };

'use strict';
/**
 * Regressão: "9 aplicadas · 1 falhou" sem dizer qual nem por quê.
 * Garante que toda falha sai do motor com {id, name, status, reason}
 * amigável e que o resumo `failures` do lote carrega nome+motivo —
 * é dele que toast, histórico (Operações) e contexto da IA leem.
 * Rodar: node desktop/test/failure-reason.test.js
 */
const assert = require('assert');
const Module = require('module');
const { friendlyReason, summarizeRaw } = require('../src/failureReason');

let passed = 0;
function check(label, fn) {
  const r = fn();
  if (r && typeof r.then === 'function') return r.then(() => { passed++; console.log(`ok - ${label}`); });
  passed++; console.log(`ok - ${label}`);
  return Promise.resolve();
}

(async () => {
  await check('traduções amigáveis dos erros comuns', () => {
    assert.match(friendlyReason('Access is denied. (0x80070005)'), /administrador/);
    assert.match(friendlyReason('Erro 1060: o serviço especificado não existe'), /serviço.*não existe/i);
    assert.match(friendlyReason("'winget' não é reconhecido como um comando interno"), /winget/);
    assert.match(friendlyReason('Command timed out after 30000ms'), /timeout/i);
    assert.match(friendlyReason('reg add HKLM\\Software falhou'), /registro/);
    assert.match(friendlyReason('', { admin: true }), /administrador/);
    assert.match(friendlyReason('', { safeBlocked: true }), /Modo Seguro/);
    assert.match(friendlyReason('', { cancelled: true }), /Cancelado/);
  });

  await check('erro cru resumido: 1ª linha, sem stack, truncado, nunca vazio', () => {
    const raw = 'Falha ao aplicar: Algo quebrou\n    at fn (C:\\app\\x.js:1:2)\n    at main (y.js:3:4)';
    assert.strictEqual(summarizeRaw(raw), 'Algo quebrou');
    assert.ok(summarizeRaw('x'.repeat(500)).length <= 240);
    assert.ok(friendlyReason('').length > 10);
    assert.ok(friendlyReason(null).length > 10);
  });

  // Motor com catálogo falso: 1 ok, 1 lança "access denied", 1 admin, 1 skip.
  const fakeCatalog = {
    RECOMMENDED: [], ALL: [],
    getById(id) {
      return {
        ok1: { id: 'ok1', name: 'Desativar telemetria', apply: async () => ({}) },
        negada: { id: 'negada', name: 'Plano de energia máximo', apply: async () => { throw new Error('Access is denied.\n    at x (y.js:1:1)'); } },
        adm: { id: 'adm', name: 'Serviço X', admin: true, apply: async () => ({}) },
        skip: { id: 'skip', name: 'VRAM Intel', condition: () => false, apply: async () => ({}) },
      }[id] || null;
    },
  };
  const origLoad = Module._load;
  Module._load = function (request, ...args) {
    if (request === './catalog') return fakeCatalog;
    if (request === './systemAnalyzer') return { fullSystemScan: async () => ({}) };
    if (request === './registry') return { restoreSnapshot: async () => ({}), getSnapshotStatus: async () => ({}) };
    return origLoad.call(this, request, ...args);
  };
  delete require.cache[require.resolve('../src/optimizationEngine')];
  const engine = require('../src/optimizationEngine');
  Module._load = origLoad;

  await check('lote com falhas: nome+status+motivo em todo resultado', async () => {
    const res = await engine.applyBatch(['ok1', 'negada', 'adm', 'skip', 'sumiu'], { admin: false });
    assert.strictEqual(res.applied, 1);
    assert.strictEqual(res.failed, 4);
    for (const r of res.results) {
      assert.ok(r.name, `sem nome: ${r.id}`);
      assert.ok(r.status, `sem status: ${r.id}`);
      if (!r.ok) assert.ok(r.reason && r.reason.length > 10, `sem motivo: ${r.id}`);
    }
    const negada = res.failures.find((f) => f.id === 'negada');
    assert.strictEqual(negada.name, 'Plano de energia máximo');
    assert.match(negada.reason, /administrador/);
    assert.ok(!/at x \(y\.js/.test(negada.reason), 'stack vazou pro motivo');
    assert.strictEqual(res.failures.length, 4);
  });

  await check('cancelado também tem nome e motivo', async () => {
    const res = await engine.applyBatch(['ok1', 'negada'], { isCancelled: () => true });
    assert.strictEqual(res.results[1].name, 'Plano de energia máximo');
    assert.match(res.results[1].reason, /Cancelado/);
  });

  console.log(`\n${passed} testes passaram`);
})().catch((e) => { console.error(e); process.exit(1); });

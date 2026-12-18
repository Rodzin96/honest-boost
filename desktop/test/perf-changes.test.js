'use strict';
/* Contrato das mudanças de Performance, Defender, rede e radar de ping.
 * Injeta um stub de 'electron' (userData em pasta temporária própria) para
 * carregar catalog.js e perfHistory.js fora do Electron. Não altera registro,
 * serviços ou energia: só lê arquivos-fonte e exercita o histórico em disco temporário.
 *
 * Rodar:  node desktop/test/perf-changes.test.js
 */

const Module = require('module');
const os = require('os');
const fs = require('fs');
const path = require('path');

const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-perf-test-'));

// --- stub de electron ------------------------------------------------------
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'electron') return '__electron_stub__';
  return origResolve.call(this, request, ...rest);
};
const stub = new Module('__electron_stub__');
stub.exports = { app: { getPath: () => USER_DATA } };
stub.loaded = true;
require.cache['__electron_stub__'] = stub;

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, pass: true, detail: detail === undefined ? '' : String(detail) });
  } catch (err) {
    results.push({ name, pass: false, detail: `${err.name}: ${err.message}` });
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// --- presets ↔ catálogo ----------------------------------------------------
const catalog = require('../src/catalog');
const presets = require('../src/presets');

check('todo ID de preset existe no catálogo e é executável', () => {
  const missing = [];
  const guides = [];
  for (const [key, p] of Object.entries(presets.PRESETS)) {
    for (const id of p.optimizations) {
      const r = catalog.getById(id);
      if (!r) missing.push(`${key}:${id}`);
      else if (r.kind === 'guide') guides.push(`${key}:${id}`);
    }
  }
  assert(missing.length === 0, `IDs inexistentes: ${missing.join(', ')}`);
  assert(guides.length === 0, `presets apontam para guias manuais: ${guides.join(', ')}`);
  return `${Object.keys(presets.PRESETS).length} presets verificados`;
});

check('preset "Jogos Competitivos" mantém as otimizações de MPO e latência', () => {
  const ids = presets.PRESETS.competitive.optimizations;
  assert(ids.includes('mpo-disable') && ids.includes('system-responsiveness'), 'ids esperados ausentes');
});

// --- desfazer: nunca pelo restore global ------------------------------------
check('perf:undo não chama restoreRegistry (restore global desfaria outras otimizações)', () => {
  const main = read('main.js');
  const start = main.indexOf("ipcMain.handle('perf:undo'");
  assert(start >= 0, "handler 'perf:undo' não encontrado");
  const end = main.indexOf('\n});', start);
  const body = main.slice(start, end);
  assert(!/restoreRegistry\s*\(/.test(body), 'perf:undo chama restoreRegistry()');
  assert(/recipe\.revert/.test(body), 'perf:undo deve usar o revert próprio da receita');
  return 'usa recipe.revert por item';
});

check('perf:undo só marca como desfeita quando nada ficou pendente', () => {
  const main = read('main.js');
  assert(/const pending = failed\.length > 0 \|\| needAdmin\.length > 0;/.test(main), 'condição de pendência ausente');
  return 'falha/admin mantêm a entrada';
});

// --- histórico persistido ----------------------------------------------------
const perfHistory = require('../src/perfHistory');

check('histórico registra, lista e marca como desfeita', () => {
  const e = perfHistory.record({ kind: 'preset', label: 'Preset: teste', detail: '2 otimizações', undo: { type: 'recipes', ids: ['a', 'b'] } });
  assert(perfHistory.find(e.id) && perfHistory.find(e.id).undone === false, 'entrada não encontrada ou já marcada');
  assert(perfHistory.list()[0].id === e.id, 'lista deve trazer a mais recente primeiro');
  perfHistory.markUndone(e.id, { unsupported: ['x'] });
  const after = perfHistory.find(e.id);
  assert(after.undone === true && after.unsupported[0] === 'x', 'markUndone não gravou');
  return 'ok';
});

// --- Modo MSI ----------------------------------------------------------------
check('Modo MSI ativo grava prioridade alta (3), não baixa (1)', () => {
  const src = read('src/gpuMsi.js');
  assert(/DevicePriority -Type DWord -Value 3/.test(src), 'prioridade alta (3) não gravada');
  assert(!/DevicePriority -Type DWord -Value 1/.test(src), 'ainda grava prioridade 1 (baixa)');
  return 'valor 3';
});

check('Modo MSI registra o estado anterior antes de alterar', () => {
  const src = read('src/gpuMsi.js');
  const prevIdx = src.indexOf('$prevMsi');
  const setIdx = src.indexOf('Set-ItemProperty -Path $path -Name MSISupported');
  assert(prevIdx > 0 && setIdx > prevIdx, 'estado anterior deve ser lido antes da escrita');
  return 'lê antes de escrever';
});

// --- tráfego de rede ---------------------------------------------------------
check('leitura de tráfego não soma todos os adaptadores via typeperf', () => {
  const src = read('src/realtimeMonitor.js');
  const tp = src.match(/typeperf\.exe'\), \[[^\]]*\]/);
  assert(tp, 'chamada typeperf não encontrada');
  assert(!/Network Interface/.test(tp[0]), 'typeperf ainda inclui Network Interface(*)');
  assert(/Get-NetRoute -DestinationPrefix '0\.0\.0\.0\/0'/.test(src), 'adaptador da rota padrão não é usado');
  return 'rota padrão';
});

// --- radar de ping -----------------------------------------------------------
check('radar de ping não rotula hosts como servidores de jogo', () => {
  const { GAME_SERVERS } = require('../src/pingRadar');
  const bad = GAME_SERVERS.filter((s) => s.location && !/referência|AWS|Discord|Cloudflare|Google/.test(s.location));
  assert(bad.length === 0, `rótulos sem indicação de referência: ${bad.map((s) => s.location).join(', ')}`);
  return `${GAME_SERVERS.length} destinos`;
});

// --- limpeza: nada de análise/score/jogos/loja remanescente -------------------
check('módulos de saúde, benchmark e loja foram removidos', () => {
  const gone = ['src/healthAnalyzer.js', 'src/benchmarkEngine.js', 'test/benchmark.test.js'];
  const present = gone.filter((f) => fs.existsSync(path.join(ROOT, f)));
  assert(present.length === 0, `ainda existem: ${present.join(', ')}`);
  return 'removidos';
});

check('preload não expõe canais removidos', () => {
  const pre = read('preload.js');
  for (const token of ['getHealthAnalysis', 'runBenchmark', 'installApp', 'scanGames']) {
    assert(!pre.includes(token), `preload ainda expõe ${token}`);
  }
  return 'limpo';
});

// --- resultado -----------------------------------------------------------------
let failed = 0;
for (const r of results) {
  if (!r.pass) failed++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  ->  ${r.detail}`);
}
console.log(`\nRESULTADO: ${results.length - failed}/${results.length} passaram`);

try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch {}
process.exit(failed ? 1 : 0);

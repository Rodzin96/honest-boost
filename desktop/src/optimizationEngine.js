/**
 * desktop/src/optimizationEngine.js — Aplica otimizações do catálogo VALIDADO
 * executeRecipe: calls the recipe's apply(), honoring admin requirement & conditions.
 * applyRecommended / applyAll: batch applies with per-item results.
 */
const catalog = require('./catalog');
const { fullSystemScan } = require('./systemAnalyzer');
const registry = require('./registry');
const { friendlyReason } = require('./failureReason');

function isApplicable(recipe) {
  // Convenção real do catalog.js: guias usam kind:'guide' (apply nulo);
  // todo o resto com apply() é executável (kind:'apply' ou indefinido).
  return !!recipe && recipe.kind !== 'guide' && typeof recipe.apply === 'function';
}

// Todo resultado sai daqui com {id, name, status, message} e, em falha,
// `reason` amigável pt-BR — é o que toast, histórico e IA exibem. Antes
// vários caminhos retornavam sem `name` e o renderer descartava o resto,
// então "1 falhou" nunca dizia qual nem por quê.
function recipeResult(recipe, id, ok, status, message, flags = {}) {
  const out = { ok, id, name: recipe ? recipe.name : id, status, message, ...flags };
  if (!ok) out.reason = friendlyReason(message, flags);
  return out;
}

async function executeRecipe(id, options = {}) {
  const recipe = catalog.getById(id);
  if (!recipe) return recipeResult(null, id, false, 'failed', 'Otimização não encontrada no catálogo.');

  if (!isApplicable(recipe)) {
    return recipeResult(recipe, id, false, 'skipped', `“${recipe.name}” é um guia/ferramenta externa — aplique manualmente.`, { manual: true });
  }

  if (recipe.admin && !options.admin) {
    return recipeResult(recipe, id, false, 'blocked', 'Esta otimização requer execução como administrador.', { admin: true });
  }

  // Modo Seguro: bloqueia receitas de risco MEDIUM. É a única diferença entre
  // o modo normal e o seguro, e o motivo é explícito no resultado.
  if (options.safeMode && recipe.risk === 'MEDIUM') {
    return recipeResult(recipe, id, false, 'blocked', 'Bloqueada pelo Modo Seguro (risco médio).', { safeBlocked: true });
  }

  if (recipe.condition) {
    try {
      // applyBatch injeta um único scan compartilhado; chamada isolada escaneia.
      const system = options.system || await fullSystemScan();
      if (!recipe.condition(system)) {
        return recipeResult(recipe, id, false, 'skipped', 'Não aplicável a este hardware/sistema.', { skipped: true });
      }
    } catch {
      // Condição não verificável NÃO pode virar apply às cegas (ex.: gravar a
      // chave Intel de VRAM num PC AMD). Pula com motivo explícito.
      return recipeResult(recipe, id, false, 'skipped', 'Não foi possível verificar se esta otimização se aplica a este hardware — pulada por segurança.', { skipped: true });
    }
  }

  try {
    const result = await recipe.apply() || {};
    // Uma receita pode reportar falha explícita (ex.: DISM recusou todos os
    // pacotes) — não anunciar sucesso nesse caso.
    if (result.ok === false) {
      return recipeResult(recipe, id, false, 'failed', result.message || 'A otimização não pôde ser aplicada.');
    }
    return recipeResult(recipe, id, true, 'applied', result.message || 'Otimização aplicada com sucesso.');
  } catch (error) {
    return recipeResult(recipe, id, false, 'failed', error && error.message ? error.message : String(error));
  }
}

async function applyBatch(rawIds, options = {}) {
  // Sem duplicatas: aplicar a mesma receita 2x no lote só gera snapshot e
  // efeitos colaterais repetidos.
  const ids = [...new Set(rawIds || [])];
  // Um único scan compartilhado para todas as conditions (antes: 1 scan
  // completo por receita → "Otimizar Agora" levava minutos).
  let sharedSystem = options.system || null;
  const needsScan = !sharedSystem && ids.some((id) => {
    const r = catalog.getById(id);
    return r && r.condition;
  });
  if (needsScan) {
    // Fase visível no modal + teto de 120s: scan travado não congela o batch
    // (prossegue sem conditions em vez de pendurar para sempre).
    if (typeof options.onProgress === 'function') {
      try { options.onProgress({ phase: 'scan', done: 0, total: ids.length, id: null }); } catch {}
    }
    try {
      sharedSystem = await Promise.race([
        fullSystemScan(),
        new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('scan-timeout')), 120000); if (t.unref) t.unref(); }),
      ]);
    } catch { sharedSystem = null; }
  }
  const results = [];
  for (let i = 0; i < ids.length; i++) {
    if (typeof options.isCancelled === 'function' && options.isCancelled()) {
      for (let j = i; j < ids.length; j++) {
        results.push(recipeResult(catalog.getById(ids[j]), ids[j], false, 'cancelled', 'Cancelado pelo usuário.', { cancelled: true }));
      }
      break;
    }
    if (typeof options.onProgress === 'function') {
      try { options.onProgress({ done: i, total: ids.length, id: ids[i] }); } catch {}
    }
    results.push(await executeRecipe(ids[i], { ...options, system: sharedSystem }));
  }
  if (typeof options.onProgress === 'function') {
    try { options.onProgress({ done: ids.length, total: ids.length, id: null }); } catch {}
  }
  const okCount = results.filter(r => r.ok).length;
  return {
    ok: results.every(r => r.ok),
    applied: okCount,
    failed: results.length - okCount,
    adminBlocked: results.filter(r => !r.ok && r.admin).length,
    skipped: results.filter(r => !r.ok && r.skipped).length,
    safeBlocked: results.filter(r => !r.ok && r.safeBlocked).length,
    // Falhas já resumidas (nome + motivo) para toast/histórico/IA não
    // precisarem reinterpretar `results` — e nunca descartarem o motivo.
    failures: results.filter(r => !r.ok).map(r => ({ id: r.id, name: r.name, status: r.status, reason: r.reason })),
    results
  };
}

async function applyRecommended(options = {}) {
  // 1-clique = só ajustes rápidos. Receitas `slow` (SFC/DISM 30min, downloads
  // winget) ficam como opt-in individual — era isso que travava o modal.
  return applyBatch(
    catalog.RECOMMENDED.filter(r => isApplicable(r) && !r.slow).map(r => r.id),
    options
  );
}

async function applyAll(options = {}) {
  // Como o 1-clique: receitas `slow` (SFC/DISM, downloads winget, gpedit)
  // ficam fora do lote — são opt-in individual.
  return applyBatch(
    catalog.ALL.filter(r => isApplicable(r) && !r.slow).map(r => r.id),
    options
  );
}

// Rollback via snapshot de registros (receitas de alta reversibilidade não-registradas ficam manuais)
async function restoreRegistry() {
  const status = await registry.restoreSnapshot();
  return status;
}

async function getRollbackInfo() {
  return registry.getSnapshotStatus();
}

module.exports = {
  executeRecipe,
  applyBatch,
  applyRecommended,
  applyAll,
  restoreRegistry,
  getRollbackInfo
};
/**
 * preload.js — API segura exposta ao renderer (Honest Boost Desktop v3.1)
 *
 * Contrato único: cada método espelha EXATAMENTE um handler no main.js.
 * Verificado por test/contract.test.js. Nada de Node é exposto ao renderer.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const hbDesktop = {
  // ===== App =====
  getInfo: () => ipcRenderer.invoke('app:info'),
  isAdmin: () => ipcRenderer.invoke('app:is-admin'),
  restartAsAdmin: () => ipcRenderer.invoke('app:restart-admin'),
  openPlans: () => ipcRenderer.invoke('app:open-plans'),
  checkForUpdates: () => ipcRenderer.invoke('app:check-updates'),
  installUpdate: () => ipcRenderer.invoke('app:install-update'),
  onUpdateStatus: (cb) => {
    const listener = (_event, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  // Sem argumento: revalida a chave guardada (cifrada) no main. Com chave:
  // valida e guarda no main. O renderer nunca recebe a chave completa.
  authenticateWithKey: (key) => ipcRenderer.invoke('app:auth', key),
  logout: () => ipcRenderer.invoke('app:logout'),

  // ===== Modo Seguro (autoridade: main) =====
  getSafeMode: () => ipcRenderer.invoke('settings:get-safe-mode'),
  setSafeMode: (enabled) => ipcRenderer.invoke('settings:set-safe-mode', enabled === true),

  // ===== Notificação =====
  notify: (title, body) => ipcRenderer.invoke('notify', { title, body }),

  // ===== Diagnóstico =====
  getDiagnostic: () => ipcRenderer.invoke('system:diagnostic'),

  // ===== Snapshot em tempo real =====
  getSnapshot: () => ipcRenderer.invoke('system:snapshot'),
  // Avisa o main para coletar métricas pesadas com mais frequência enquanto o
  // usuário está nas telas que mostram valores ao vivo (Monitor/Internet).
  setLiveMode: (on) => ipcRenderer.send('monitor:live-mode', !!on),

  // ===== Catálogo (CATÁLOGO VALIDADO) =====
  getCatalog: () => ipcRenderer.invoke('catalog:list'),
  getRecommendationReport: () => ipcRenderer.invoke('catalog:report'),

  // ===== Aplicação de otimizações =====
  // Licença e Modo Seguro vivem no main: nenhuma chamada de escrita carrega
  // safeMode nem prova de licença — o main recusa sem licença válida.
  applyOptimization: (id) => ipcRenderer.invoke('opt:apply', id),
  applyBatch: (ids) => ipcRenderer.invoke('opt:apply-batch', ids),
  applyRecommended: () => ipcRenderer.invoke('opt:apply-recommended'),
  cancelBatch: () => ipcRenderer.invoke('opt:cancel-batch'),
  onOptProgress: (cb) => {
    const listener = (_event, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('opt:progress', listener);
    return () => ipcRenderer.removeListener('opt:progress', listener);
  },
  applyPreset: (presetId) => ipcRenderer.invoke('opt:apply-preset', presetId),
  removeOptimization: (id) => ipcRenderer.invoke('opt:remove', id),

  // ===== Limpeza =====
  // Canais genéricos recusam itens destrutivos no main, sempre.
  cleanItem: (id) => ipcRenderer.invoke('clean:item', id),
  cleanSelected: (ids) => ipcRenderer.invoke('clean:selected', ids),
  // Caminho explícito para itens destrutivos: o main exige licença, Modo
  // Seguro desligado e confirmação em diálogo nativo antes de apagar.
  cleanRiskySafe: (id) => ipcRenderer.invoke('clean:risky', id),
  cleanRisky: (id) => ipcRenderer.invoke('clean:risky', id),
  // A classificação (admin/risky) é decidida no backend; a UI consulta para
  // não divergir e nunca chamar o canal errado.
  classifyClean: (ids) => ipcRenderer.invoke('clean:classify', ids),

  // ===== RAM =====
  freeRam: () => ipcRenderer.invoke('system:free-ram'),
  // Painel de memória: leitura livre; cada ação é um método nomeado com o id
  // fixo da allowlist do main (memory:action) — sem passthrough genérico.
  // purgeStandbyCache exige admin; clearClipboard/emptyRecycleBin são
  // destrutivas (Modo Seguro + confirmação nativa no main).
  getMemorySnapshot: () => ipcRenderer.invoke('memory:snapshot'),
  purgeStandbyCache: () => ipcRenderer.invoke('memory:action', 'purge-standby'),
  trimIdleWorkingSets: () => ipcRenderer.invoke('memory:action', 'trim-working-sets'),
  clearClipboard: () => ipcRenderer.invoke('memory:action', 'clear-clipboard'),
  emptyRecycleBin: () => ipcRenderer.invoke('memory:action', 'empty-recycle-bin'),

  // ===== Explorer =====
  restartExplorer: () => ipcRenderer.invoke('system:restart-explorer'),

  // ===== Rollback / Recuperação =====
  getRecoveryStatus: () => ipcRenderer.invoke('recovery:status'),
  restoreRegistry: () => ipcRenderer.invoke('recovery:restore-registry'),
  createRestorePoint: (description) => ipcRenderer.invoke('recovery:create-restore-point', description),
  backupSettings: () => ipcRenderer.invoke('recovery:backup-settings'),
  restoreBackup: () => ipcRenderer.invoke('recovery:restore-backup'),

  // ===== Debloater de Apps UWP =====
  scanBloatware: () => ipcRenderer.invoke('debloat:scan'),
  removeBloatware: (ids) => ipcRenderer.invoke('debloat:remove', ids),

  // ===== Microsoft Defender =====
  getDefenderStatus: () => ipcRenderer.invoke('defender:status'),
  runDefenderQuickScan: () => ipcRenderer.invoke('defender:quick-scan'),

  // ===== Plano de energia =====
  getPowerPlan: () => ipcRenderer.invoke('system:power-plan'),

  // ===== Gerenciador de serviços do Windows =====
  // listServices(): leitura livre. serviceAction(name, 'start'|'stop'|
  // 'restart', {force?}) e setServiceStartup(name, 'automatic'|
  // 'automatic-delayed'|'manual'|'disabled'|'boot'|'system') exigem
  // licença + admin no main; serviços críticos são recusados lá.
  listServices: () => ipcRenderer.invoke('services:list'),
  serviceAction: (name, action, opts) => ipcRenderer.invoke('services:action',
    { name, action, force: !!(opts && opts.force) }),
  setServiceStartup: (name, startup) => ipcRenderer.invoke('services:set-startup', { name, startup }),

  // ===== Radar de Ping =====
  testPingRadar: () => ipcRenderer.invoke('ping:test-all'),

  // ===== GPU MSI Mode =====
  getGpuMsiStatus: () => ipcRenderer.invoke('gpu:msi-status'),
  setGpuMsiMode: (pnpId, enable) => ipcRenderer.invoke('gpu:msi-set', pnpId, enable),

  // ===== Desfazer alterações de Performance =====
  getPerfHistory: () => ipcRenderer.invoke('perf:history'),
  undoPerfChange: (id) => ipcRenderer.invoke('perf:undo', id),

  // ===== Smart Game Booster =====
  getWatcherStatus: () => ipcRenderer.invoke('watcher:status'),
  toggleGameWatcher: (enable) => ipcRenderer.invoke('watcher:toggle', enable),
  onGameBoostEvent: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('game:boost-event', handler);
    return () => ipcRenderer.removeListener('game:boost-event', handler);
  },

  // ===== Perfil Import/Export =====
  exportProfile: (profileData) => ipcRenderer.invoke('profile:export', profileData),
  importProfile: () => ipcRenderer.invoke('profile:import'),

  // ===== Autostart =====
  getAutostart: () => ipcRenderer.invoke('autostart:get'),
  setAutostart: (enable) => ipcRenderer.invoke('autostart:set', enable),

  // ===== Benchmark (medição livre; histórico em userData) =====
  runBenchmark: () => ipcRenderer.invoke('bench:run'),
  getBenchmarkHistory: () => ipcRenderer.invoke('bench:history'),

  // ===== Auto-Boost por jogo =====
  // listGames: jogos conhecidos + rodando/ativo + preset associado.
  // setGameProfile(exe, presetId|null): null/'none' remove a associação.
  listGames: () => ipcRenderer.invoke('games:list'),
  setGameProfile: (exe, presetId) => ipcRenderer.invoke('games:set-profile', exe, presetId),
  setGamesEnabled: (enable) => ipcRenderer.invoke('games:set-enabled', enable === true),

  // ===== Mapa de disco / arquivos (somente leitura) =====
  // opts: { rootPath, maxDepth?, maxEntries?, topN?/limit?, minSizeBytes? }
  scanDisk: (opts) => ipcRenderer.invoke('disk:scan', opts),
  cancelDiskScan: () => ipcRenderer.invoke('disk:cancel'),
  onDiskScanProgress: (cb) => {
    const listener = (_event, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('disk:scan-progress', listener);
    return () => ipcRenderer.removeListener('disk:scan-progress', listener);
  },
  listLargeFiles: (opts) => ipcRenderer.invoke('files:large', opts),
  listDuplicateFiles: (opts) => ipcRenderer.invoke('files:duplicates', opts),

  // ===== Saúde do disco (SMART) e driver de GPU =====
  getDiskHealth: () => ipcRenderer.invoke('disk:health'),
  getGpuDriverInfo: () => ipcRenderer.invoke('gpu:driver-info'),

  // ===== Rede avançada =====
  // testNetQuality({host?, count?}): latência/jitter/perda reais.
  // setDns({providerId} | {servers}): exige licença + admin no main.
  testNetQuality: (opts) => ipcRenderer.invoke('net:quality', opts),
  rankDns: () => ipcRenderer.invoke('net:dns-rank'),
  setDns: (opts) => ipcRenderer.invoke('net:dns-set', opts),
  restoreDns: () => ipcRenderer.invoke('net:dns-restore'),

  // ===== Limpeza agendada (padrão desligado) =====
  // setSchedule({enabled?, frequency?: 'daily'|'weekly'|'monthly', categories?: string[]})
  getSchedule: () => ipcRenderer.invoke('schedule:get'),
  setSchedule: (cfg) => ipcRenderer.invoke('schedule:set', cfg),

  // ===== Mini telemetria flutuante =====
  // toggleMini(force?): sem argumento alterna; true abre, false fecha.
  toggleMini: (force) => ipcRenderer.invoke('mini:toggle', typeof force === 'boolean' ? force : undefined),
  onMiniSnapshot: (cb) => {
    const listener = (_event, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('mini:snapshot', listener);
    return () => ipcRenderer.removeListener('mini:snapshot', listener);
  },

  // ===== Modo Torneio =====
  tournamentOn: () => ipcRenderer.invoke('tournament:on'),
  tournamentOff: () => ipcRenderer.invoke('tournament:off'),
  getTournamentStatus: () => ipcRenderer.invoke('tournament:status'),

  // ===== Mídia local (SMTC — Spotify/YouTube/qualquer player) =====
  // Sem login e sem licença: é o player do próprio PC.
  // getMediaNow() -> {ok, session|null}
  // mediaControl('play'|'pause'|'toggle'|'next'|'previous')
  getMediaNow: () => ipcRenderer.invoke('media:now'),
  mediaControl: (action) => ipcRenderer.invoke('media:control', action),
  getMediaSettings: () => ipcRenderer.invoke('media:get-settings'),
  setMediaSettings: (cfg) => ipcRenderer.invoke('media:set-settings', cfg),
  onMediaEvent: (cb) => {
    const listener = (_event, payload) => { try { cb(payload); } catch {} };
    ipcRenderer.on('media:event', listener);
    return () => ipcRenderer.removeListener('media:event', listener);
  },

  // ===== IA + sincronização de configurações (conta) =====
  // A chave de licença NUNCA passa por aqui: o main autentica com a
  // chave guardada (DPAPI) e devolve só a resposta do backend.
  // aiChat({messages, context?}) / aiDiagnose({context, question?})
  // aiStatus() -> {ok, configured, providers, quota}
  // syncGet() -> {ok, settings, updatedAt}
  // syncPut({settings, baseUpdatedAt?}) -> {ok, settings, updatedAt}
  // Erros: {ok:false, code, message} — incl. no_license,
  // ai_not_configured (503), ai_quota (429), sync_conflict (409).
  aiChat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  aiDiagnose: (payload) => ipcRenderer.invoke('ai:diagnose', payload),
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  syncGet: () => ipcRenderer.invoke('sync:get'),
  syncPut: (payload) => ipcRenderer.invoke('sync:put', payload)
};

contextBridge.exposeInMainWorld('hbDesktop', hbDesktop);

// Listeners que o renderer pode assinar (menu -> UI) — reservado para o futuro.
const registry = {};
module.exports = { registry };

/**
 * main.js — Honest Boost Desktop v3.1 (Refatorado, Catálogo VALIDADO)
 *
 * Processo principal: cria a janela, expõe IPC seguro ao renderer e
 * encaminha para os módulos (systemAnalyzer, registry, catalog,
 * recommendationEngine, optimizationEngine). Nenhum comando de
 * otimização é executado aqui — apenas delegação.
 */
const { app, BrowserWindow, ipcMain, shell, dialog, Notification, Menu, Tray, safeStorage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

// Módulos próprios
const systemAnalyzer = require('./src/systemAnalyzer');
const registry = require('./src/registry');
const catalog = require('./src/catalog');
const recommendationEngine = require('./src/recommendationEngine');
const optimizationEngine = require('./src/optimizationEngine');
const debloater = require('./src/debloater');
const pingRadar = require('./src/pingRadar');
const gameWatcher = require('./src/gameWatcher');
const gpuMsi = require('./src/gpuMsi');
const presets = require('./src/presets');
const perfHistory = require('./src/perfHistory');
const persist = require('./src/persist');
const benchmark = require('./src/benchmark');
const diskMap = require('./src/diskMap');
const diskHealth = require('./src/diskHealth');
const netTools = require('./src/netTools');
const mediaControl = require('./src/mediaControl');
const servicesManager = require('./src/servicesManager');
const memoryPanel = require('./src/memoryPanel');
const scanCache = require('./src/scanCache');

// Instância única: abrir o app de novo só traz a janela existente para a
// frente. Sem isso, duas instâncias (ex.: uma elevada e outra não)
// disputavam os arquivos e o instalador não conseguia fechar o app.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    try { showMainWindow(); } catch {}
  });
}

// Catálogo/diagnóstico em cache (scanCache): aba abre na hora com o dado
// fresco; qualquer mutação invalida para o status pós-apply ser real.
function invalidateCatalog() {
  scanCache.invalidate('catalog:');
  scanCache.invalidate('system:diagnostic');
  scanCache.invalidate('recovery:status');
  scanCache.invalidate('system:power-plan');
  try { systemAnalyzer.invalidateSystemScan(); } catch {}
}

let mainWindow = null;
const POWERCFG = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'powercfg.exe');

// ==================== Utilitários ====================
function isWindows() {
  return process.platform === 'win32';
}

/* O resultado de "sou admin?" não muda durante a sessão, mas a checagem sobe um
 * processo (`net session`) que bloqueia o event loop por ~50-150ms. Ela era
 * chamada no app:info de todo boot e em cada otimização. Agora é memoizada. */
let _isAdminCache = null;
function isAdmin() {
  if (_isAdminCache !== null) return _isAdminCache;
  if (!isWindows()) { _isAdminCache = false; return false; }
  try {
    const { execSync } = require('child_process');
    execSync('net session', { stdio: 'ignore' });
    _isAdminCache = true;
  } catch {
    _isAdminCache = false;
  }
  return _isAdminCache;
}

function showNotification(title, body) {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
}

// ==================== Janela ====================
function createWindow() {
  mainWindow = new BrowserWindow({
    // Layout novo = rail fixo (64px) + workspace fluido. A janela padrão
    // acompanha a maioria dos notebooks 1080p/1440p; o mínimo de 1100px
    // garante que os painéis não fiquem espremidos.
    width: 1380,
    height: 880,
    minWidth: 1100,
    minHeight: 700,
    title: 'Honest Boost — Otimizador Honesto',
    // Mesmo fundo do --bg-primary do design system v5: evita o flash branco
    // entre a criação da janela e o primeiro paint do renderer.
    backgroundColor: '#050505',
    autoHideMenuBar: true,
    // Aparece imediatamente com o fundo do app (sem flash branco). A tela só
    // espera o ready-to-show em casos de pintura lenta; ver abaixo.
    show: true,
    // icon.ico vai empacotado na raiz do app. O caminho antigo apontava para
    // ../public/logo.svg, que não existe dentro do asar em produção.
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Corretor ortográfico nunca é usado; desligá-lo economiza um dicionário
      // e um processo de verificação por sessão.
      spellcheck: false,
      // Reduz timers/animações do renderer quando a janela está minimizada ou
      // atrás de outra (padrão do Electron, mas explícito para não regredir).
      backgroundThrottling: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // Allowlist de esquema: sem isto, qualquer URL não-file:// (inclusive
  // ms-msdt:, search-ms:, file: em outro host) ia direto para o shell do
  // Windows, abrindo caminho para execução de comandos via protocolo.
  const EXTERNAL_SCHEMES = new Set(['https:', 'mailto:']);
  function openExternalSafe(url) {
    try {
      const parsed = new URL(url);
      if (EXTERNAL_SCHEMES.has(parsed.protocol)) shell.openExternal(url);
      else console.warn('Navegação externa bloqueada (esquema não permitido):', parsed.protocol);
    } catch {
      console.warn('Navegação externa bloqueada (URL inválida)');
    }
  }

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    // Só esconde na bandeja se ela existir de fato: sem bandeja (ícone
    // ausente em dev, falha de criação), esconder deixaria o app
    // invisível e sem caminho de volta — nesse caso fecha/encerra.
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
      showNotification('Honest Boost', 'Aplicativo minimizado na bandeja do sistema.');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

let tray = null;
let isQuitting = false;

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Menu da bandeja reconstruível: o estado do Modo Torneio muda o rótulo.
// Presets aplicam direto no main (applyPresetById), sem depender do
// renderer estar visível — antes o item só mandava 'menu:apply-preset'
// para uma janela possivelmente escondida e nada acontecia.
function buildTrayMenu() {
  const presetItems = Object.entries(presets.PRESETS)
    .filter(([id, preset]) => id !== 'custom' && preset.optimizations.length)
    .map(([id, preset]) => ({
      label: preset.name,
      click: async () => {
        if (assertLicensed()) {
          showNotification('Honest Boost', 'Ative sua licença para aplicar presets.');
          showMainWindow();
          return;
        }
        const r = await applyPresetById(id, { source: 'tray' });
        if (!r.ok) showNotification('Honest Boost', r.error || 'Falha ao aplicar o preset.');
      },
    }));
  const tournamentOn = !!(loadTournamentState() && loadTournamentState().active);
  return Menu.buildFromTemplate([
    { label: 'Abrir Honest Boost', click: showMainWindow },
    { type: 'separator' },
    { label: 'Aplicar preset', submenu: presetItems },
    {
      label: tournamentOn ? 'Desligar Modo Torneio' : 'Modo Torneio',
      click: async () => {
        if (tournamentOn) { await tournamentOffCore(); return; }
        if (assertLicensed()) {
          showNotification('Honest Boost', 'Ative sua licença para o Modo Torneio.');
          showMainWindow();
          return;
        }
        const r = await tournamentOnCore();
        if (!r.ok) showNotification('Honest Boost', r.error || 'Falha no Modo Torneio.');
      },
    },
    {
      label: 'Liberar RAM Agora',
      click: async () => {
        if (assertLicensed()) {
          showNotification('Honest Boost', 'Ative sua licença para liberar RAM.');
          showMainWindow();
          return;
        }
        try {
          const beforeBytes = os.freemem();
          const psCmd = '& { $cnt = 0; Get-Process | ForEach-Object { try { $_.MinWorkingSet = $_.MinWorkingSet; $cnt++ } catch {} }; Write-Output $cnt }';
          await new Promise((resolve) => {
            execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { windowsHide: true, timeout: 15000 }, resolve);
          });
          const afterBytes = os.freemem();
          const freedMB = Math.max(0, Math.round((afterBytes - beforeBytes) / 1048576));
          showNotification('Honest Boost', freedMB > 0 ? `${freedMB} MB de RAM liberados.` : 'Memória verificada.');
        } catch {}
      },
    },
    {
      label: miniWindow && !miniWindow.isDestroyed() ? 'Fechar mini telemetria' : 'Mini telemetria',
      click: () => toggleMiniWindow(),
    },
    { type: 'separator' },
    {
      label: 'Fechar Honest Boost',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
}

function refreshTrayMenu() {
  if (tray) { try { tray.setContextMenu(buildTrayMenu()); } catch {} }
}

function createTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, 'icon.ico');
  try {
    tray = new Tray(iconPath);
    tray.setToolTip('Honest Boost — Performance Intelligence');
    tray.setContextMenu(buildTrayMenu());
    tray.on('double-click', showMainWindow);
  } catch (e) {
    tray = null;
    console.warn('Tray icon error:', e.message);
  }
}

// ==================== IPC ====================
// App info
ipcMain.handle('app:info', () => ({
  ok: true,
  info: {
    platform: process.platform,
    windows: isWindows(),
    version: app.getVersion(),
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    admin: isAdmin()
  }
}));

// Auto-update real via electron-updater (GitHub Releases).
// Em dev (não empacotado) ou sem releases publicadas, falha com mensagem
// amigável em vez de quebrar. Download em background + avisa para reiniciar.
let _updaterWired = false;
function wireUpdater() {
  if (_updaterWired) return;
  _updaterWired = true;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => {
      if (mainWindow) mainWindow.webContents.send('update:status', { stage: 'checking' });
    });
    autoUpdater.on('update-available', (info) => {
      if (mainWindow) mainWindow.webContents.send('update:status', { stage: 'available', version: info.version });
      showNotification('Honest Boost', `Atualização ${info.version} encontrada — baixando em segundo plano.`);
    });
    autoUpdater.on('download-progress', (p) => {
      if (mainWindow) mainWindow.webContents.send('update:status', { stage: 'progress', percent: Math.round(p.percent || 0) });
    });
    autoUpdater.on('update-downloaded', (info) => {
      if (mainWindow) mainWindow.webContents.send('update:status', { stage: 'downloaded', version: info.version });
      showNotification('Honest Boost', 'Atualização pronta — reinicie para aplicar.');
    });
    autoUpdater.on('error', (err) => {
      if (mainWindow) mainWindow.webContents.send('update:status', { stage: 'error', message: String((err && err.message) || err).slice(0, 160) });
    });
  } catch (e) { /* electron-updater ausente — atualizações desativadas */ }
}

ipcMain.handle('app:check-updates', async () => {
  if (!app.isPackaged) return { ok: false, dev: true, error: 'Verificação disponível apenas no app instalado.' };
  try {
    wireUpdater();
    const { autoUpdater } = require('electron-updater');
    const res = await autoUpdater.checkForUpdates();
    const info = res && res.updateInfo;
    if (info && info.version && info.version !== app.getVersion()) {
      return { ok: true, available: true, version: info.version, message: `Nova versão ${info.version} — baixando…` };
    }
    return { ok: true, available: false, message: 'Você já está na versão mais recente.' };
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/no published versions|not found|404/i.test(msg)) {
      return { ok: true, available: false, message: 'Nenhuma atualização publicada ainda.' };
    }
    return { ok: false, error: msg.slice(0, 200) };
  }
});

ipcMain.handle('app:install-update', async () => {
  try {
    const { autoUpdater } = require('electron-updater');
    // Fecha de verdade antes de instalar: sem isQuitting, o handler de
    // close esconderia a janela na bandeja e o instalador encontraria o
    // app aberto (arquivos travados). Destrói bandeja/janelas e, se algo
    // segurar o processo, força a saída após o instalador ser lançado.
    isQuitting = true;
    try { globalShortcut.unregisterAll(); } catch {}
    try { if (tray) { tray.destroy(); tray = null; } } catch {}
    for (const win of BrowserWindow.getAllWindows()) {
      try { win.removeAllListeners('close'); win.destroy(); } catch {}
    }
    autoUpdater.quitAndInstall(false, true);
    setTimeout(() => { try { app.exit(0); } catch {} }, 4000);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 200) };
  }
});

// Auth — validação REAL contra o site (POST /api/app/auth).
// Chaves hb_* são verificadas online e retornam plano + expiração
// verdadeiros do banco (api_keys.expires_at). Sem trial local.
const PRODUCTION_API_BASE = 'https://honest-boost.onrender.com';
// Em app empacotado a URL é FIXA: uma variável de ambiente não pode
// redirecionar o envio da chave de licença para outro servidor. O override
// só existe em dev (não empacotado) e apenas com https:.
function resolveApiBase() {
  if (app.isPackaged) return PRODUCTION_API_BASE;
  const override = process.env.HONEST_BOOST_API_BASE_URL;
  if (!override) return PRODUCTION_API_BASE;
  try {
    const parsed = new URL(override);
    if (parsed.protocol === 'https:') return override.replace(/\/+$/, '');
    console.warn('HONEST_BOOST_API_BASE_URL ignorada: override exige https:.');
  } catch {
    console.warn('HONEST_BOOST_API_BASE_URL ignorada: URL inválida.');
  }
  return PRODUCTION_API_BASE;
}
const API_BASE = resolveApiBase();

// ==================== Licença e Modo Seguro (autoridade: main) ====================
// O estado de licença vive AQUI, não no renderer: nenhum handler de escrita
// executa sem assertLicensed() passar. A chave é guardada cifrada com
// safeStorage (DPAPI no Windows) em userData e nunca volta completa ao
// renderer — só a máscara. A graça offline é de no máximo 14 dias desde a
// última validação online bem-sucedida.
const OFFLINE_GRACE_MS = 14 * 24 * 60 * 60 * 1000;
let _licenseLoaded = false;
let _licenseKey = null;        // só em memória, no main
let _licenseInfo = null;       // info pública (mascarada) da última validação
let _licenseValidatedAt = 0;   // timestamp da última validação online OK
let _safeModeLoaded = false;
let _safeMode = false;
let _safeModeConfigured = false;

function licenseStateFile() { return path.join(app.getPath('userData'), 'license-state.json'); }
function preferencesFile() { return path.join(app.getPath('userData'), 'preferences.json'); }

function maskKey(key) {
  const clean = String(key || '').trim();
  if (clean.length <= 4) return '••••';
  return `••••-••••-${clean.slice(-4)}`;
}

function loadLicenseState() {
  if (_licenseLoaded) return;
  _licenseLoaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(licenseStateFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      _licenseInfo = raw.info && typeof raw.info === 'object' ? raw.info : null;
      _licenseValidatedAt = Number(raw.validatedAt) || 0;
      if (raw.keyEnc && safeStorage.isEncryptionAvailable()) {
        try { _licenseKey = safeStorage.decryptString(Buffer.from(raw.keyEnc, 'base64')); }
        catch { _licenseKey = null; }
      }
    }
  } catch { /* sem estado salvo: primeira execução */ }
}

function persistLicenseState() {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    let keyEnc = null;
    if (_licenseKey && safeStorage.isEncryptionAvailable()) {
      keyEnc = safeStorage.encryptString(_licenseKey).toString('base64');
    }
    // Sem safeStorage disponível a chave NÃO é gravada em texto puro: fica só
    // em memória nesta sessão e o usuário reativa no próximo boot.
    const tmp = licenseStateFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({
      v: 1, keyEnc, info: _licenseInfo, validatedAt: _licenseValidatedAt,
    }), { mode: 0o600 });
    fs.renameSync(tmp, licenseStateFile());
  } catch (e) {
    console.warn('Não foi possível persistir o estado da licença:', e.message);
  }
}

function clearLicenseState({ keepKey = false } = {}) {
  loadLicenseState();
  _licenseInfo = null;
  _licenseValidatedAt = 0;
  if (!keepKey) _licenseKey = null;
  persistLicenseState();
}

function licenseExpiryOk(info) {
  if (!info) return false;
  if (info.lifetime) return true;
  if (!info.expiryDate) return true;
  const exp = new Date(info.expiryDate).getTime();
  return Number.isNaN(exp) || exp > Date.now();
}

function isLicensedInMain() {
  loadLicenseState();
  if (!_licenseInfo || !_licenseValidatedAt) return false;
  if (!licenseExpiryOk(_licenseInfo)) return false;
  return (Date.now() - _licenseValidatedAt) <= OFFLINE_GRACE_MS;
}

// Retorna null se licenciado; senão o objeto de erro pronto para o handler.
function assertLicensed() {
  if (isLicensedInMain()) return null;
  loadLicenseState();
  const expiredGrace = _licenseInfo && _licenseValidatedAt &&
    (Date.now() - _licenseValidatedAt) > OFFLINE_GRACE_MS;
  return {
    ok: false,
    code: 'license_required',
    error: expiredGrace
      ? 'Licença precisa ser revalidada online (graça offline de 14 dias expirada). Conecte-se à internet e reabra o app.'
      : 'Ative sua licença para aplicar alterações no sistema. A visualização é livre.',
  };
}

function publicLicenseInfo() {
  if (!_licenseInfo) return null;
  return {
    ..._licenseInfo,
    licenseId: _licenseInfo.licenseIdMasked || '••••',
    offlineUntil: _licenseValidatedAt ? new Date(_licenseValidatedAt + OFFLINE_GRACE_MS).toISOString() : null,
  };
}

function loadSafeMode() {
  if (_safeModeLoaded) return;
  _safeModeLoaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(preferencesFile(), 'utf8'));
    if (raw && typeof raw.safeMode === 'boolean') {
      _safeMode = raw.safeMode;
      _safeModeConfigured = true;
    }
  } catch { /* sem preferência salva ainda */ }
}

function getSafeMode() {
  loadSafeMode();
  return _safeMode;
}

ipcMain.handle('settings:get-safe-mode', () => {
  loadSafeMode();
  return { ok: true, safeMode: _safeMode, configured: _safeModeConfigured };
});

ipcMain.handle('settings:set-safe-mode', (event, enabled) => {
  loadSafeMode();
  _safeMode = enabled === true;
  _safeModeConfigured = true;
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = preferencesFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, safeMode: _safeMode }), { mode: 0o600 });
    fs.renameSync(tmp, preferencesFile());
  } catch (e) {
    return { ok: false, error: 'Não foi possível salvar o Modo Seguro: ' + e.message, safeMode: _safeMode };
  }
  return { ok: true, safeMode: _safeMode, configured: true };
});

// ID estável por máquina (arquivo em userData — sobrevive a reinstalações do
// perfil e não muda como hostname). Usado no limite de máquinas do plano.
function getMachineId() {
  try {
    const dir = app.getPath('userData');
    const file = path.join(dir, 'machine-id');
    if (fs.existsSync(file)) {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (saved) return saved;
    }
    const id = require('crypto').randomUUID();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, id);
    return id;
  } catch {
    return os.hostname() + '-' + process.platform;
  }
}

async function validateKeyOnline(key) {
  // Até 2 tentativas: o plano free do Render dorme e o cold start pode
  // estourar o 1º timeout — a 2ª costuma responder com ele já acordado.
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const resp = await fetch(`${API_BASE}/api/app/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, deviceInfo: { machineId: getMachineId(), hostname: os.hostname(), platform: process.platform, arch: os.arch() } }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      // 401 + código conhecido = chave realmente inválida.
      // Qualquer outra coisa (404/5xx/rede) = servidor fora do ar → modo
      // offline (mantém última sessão, nunca desloga por culpa do servidor).
      if (resp.status === 401 && data.error) {
        const friendly = {
          key_not_found: 'Chave não encontrada. Confira a digitação ou compre uma licença.',
          key_expired: 'Esta chave expirou. Renove para continuar usando.',
          key_revoked: 'Esta chave foi revogada. Fale com o suporte.',
          key_suspended: 'Esta chave está suspensa. Fale com o suporte.',
          user_not_found: 'Conta vinculada à chave não existe mais.',
          missing_key: 'Digite a chave de licença.',
          database_not_ready: 'Servidor iniciando — tente novamente em instantes.',
        }[data.error] || `Falha na validação (${data.error}).`;
        return { ok: false, error: friendly, code: data.error };
      }
      if (resp.status === 403 && data.error === 'device_limit_reached') {
        const max = Number(data.max) || '?', used = Number(data.used) || '?';
        return { ok: false, error: `Limite de máquinas atingido (${used}/${max}). Remova um dispositivo no dashboard (Meu perfil → Dispositivos) ou fale com o suporte.`, code: data.error };
      }
      return { ok: false, error: `Servidor de licenças indisponível (HTTP ${resp.status}). Tente mais tarde.`, offline: true, code: `http_${resp.status}` };
    }
    return { ok: true, data };
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      // Rede/timeout na 1ª tentativa: tenta de novo (cold start); na 2ª, offline.
      if (attempt < 2) continue;
      return { ok: false, error: 'Sem conexão com o servidor de licenças. Verifique a internet e tente de novo.', offline: true, detail: e.message };
    }
  }
  return { ok: false, error: 'Sem conexão com o servidor de licenças.', offline: true, detail: lastErr && lastErr.message };
}

const PLAN_LABELS = { basic: 'Básico', pro: 'Pro', starter: 'Starter', premium: 'Pro', trial: 'Trial' };

// Contrato: authenticateWithKey(key?) — com chave, valida e guarda (cifrada)
// no main; sem chave, revalida a chave guardada (boot/migração). O renderer
// nunca recebe a chave completa, só info mascarada. Offline com validação
// recente (<=14 dias) mantém o acesso; hb.info do renderer não vale nada.
ipcMain.handle('app:auth', async (event, key) => {
  loadLicenseState();
  const providedKey = typeof key === 'string' ? key.trim() : '';
  const keyToValidate = providedKey || _licenseKey || '';
  if (!keyToValidate) {
    return { ok: false, code: 'no_stored_key', error: 'Digite a chave de licença.' };
  }
  const isStoredKey = !providedKey || providedKey === _licenseKey;
  const res = await validateKeyOnline(keyToValidate);
  if (!res.ok) {
    if (res.offline) {
      if (isLicensedInMain() && isStoredKey) {
        return { ok: true, offline: true, tier: _licenseInfo.tier || null, info: publicLicenseInfo() };
      }
      // Chave nova (ou migrada do localStorage) sem rede: guarda cifrada como
      // pendente para o renderer poder apagar o texto puro; sem validação,
      // assertLicensed() continua recusando escrita.
      if (providedKey && providedKey !== _licenseKey) {
        _licenseKey = providedKey;
        _licenseInfo = null;
        _licenseValidatedAt = 0;
        persistLicenseState();
      }
      return { ok: false, offline: true, error: 'Sem conexão com o servidor de licenças. Verifique a internet e tente de novo.' };
    }
    // Chave guardada foi recusada pelo servidor (inválida/expirada/revogada/
    // limite de máquinas): derruba a validação local. Mantém a chave cifrada
    // só no limite de máquinas, para tentar de novo após liberar um PC.
    if (isStoredKey) {
      clearLicenseState({ keepKey: res.code === 'device_limit_reached' });
    }
    return { ok: false, error: res.error, code: res.code || null };
  }
  const { user, expiresAt, tier, lifetime, machines } = res.data;
  const plan = PLAN_LABELS[tier] || (tier ? tier.charAt(0).toUpperCase() + tier.slice(1) : 'Trial');
  _licenseKey = keyToValidate;
  _licenseInfo = {
    name: (user && (user.nickname || user.username)) || 'Usuário',
    plan, tier: tier || null,
    licenseIdMasked: maskKey(keyToValidate),
    expiryDate: expiresAt || null,
    lifetime: lifetime === true,
    machineLimit: Number(machines && machines.max) || 3,
    machinesUsed: Number(machines && machines.used) || 1,
  };
  _licenseValidatedAt = Date.now();
  persistLicenseState();
  return { ok: true, tier, user: { nickname: _licenseInfo.name }, info: publicLicenseInfo() };
});

ipcMain.handle('app:open-plans', async () => {
  const url = `${API_BASE}/planos.html`;
  // App elevado: shell.openExternal falha em silêncio quando o navegador
  // roda sem elevação. explorer.exe abre a URL no contexto do usuário.
  try {
    await new Promise((resolve, reject) => {
      execFile('explorer.exe', [url], { windowsHide: true, timeout: 10000 }, (err) => {
        // explorer.exe retorna código 1 mesmo abrindo a URL com sucesso.
        if (err && err.code !== 1) reject(err); else resolve();
      });
    });
  } catch {
    await shell.openExternal(url);
  }
  return { ok: true };
});

ipcMain.handle('app:logout', async () => {
  clearLicenseState();
  return { ok: true };
});

// Reinicia o app elevado (para aplicar otimizações que exigem admin).
// Correções vs 1ª versão: (1) em dev passa o caminho ABSOLUTO do app
// ('.' relativo quebrava pois o cwd do processo elevado ≠ atual);
// (2) aguarda o UAC: só fecha a instância atual se a elevada realmente
// iniciou (negar o UAC não fecha mais o app).
ipcMain.handle('app:restart-admin', async () => {
  try {
    if (isAdmin()) return { ok: false, error: 'already-admin' };
    const exe = process.execPath;
    const isDevElectron = /electron(\.exe)?$/i.test(exe);
    const args = isDevElectron ? [app.getAppPath()] : [];
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const psCmd = `Start-Process -FilePath ${q(exe)}` +
      (args.length ? ` -ArgumentList ${args.map(q).join(',')}` : '') +
      ` -Verb RunAs`;
    const code = await new Promise((resolve) => {
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCmd],
        { windowsHide: true, timeout: 120000 },
        (err) => resolve(err ? (err.code ?? 1) : 0));
    });
    if (code !== 0) return { ok: false, error: 'launch-cancelled' };
    setTimeout(() => { app.quit(); }, 600);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('app:is-admin', async () => ({ ok: true, admin: isAdmin() }));

// Notificação
ipcMain.handle('notify', (event, { title, body }) => {
  showNotification(title, body);
  return { ok: true };
});

// Diagnóstico completo
ipcMain.handle('system:diagnostic', async () => {
  try {
    const diagnostic = await scanCache.cached('system:diagnostic', 60000,
      () => systemAnalyzer.fullSystemScan());
    return { ok: true, diagnostic };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Catálogo VALIDADO + status ao vivo
ipcMain.handle('catalog:list', async () => {
  try {
    const data = await scanCache.cached('catalog:list', 45000,
      () => recommendationEngine.getCatalog());
    return { ok: true, catalog: data };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('catalog:report', async () => {
  try {
    const report = await scanCache.cached('catalog:report', 45000,
      () => recommendationEngine.getRecommendationReport());
    return { ok: true, report };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});


// ==================== Ponto de restauração automático ====================
// Antes desta frente NENHUM caminho de apply criava ponto de restauração
// (só o botão manual em recovery:create-restore-point). Agora lote grande
// (preset/batch/recomendadas com >= 5 itens) tenta criar um antes, com
// throttle de 24h — o próprio Windows limita Checkpoint-Computer a 1 a
// cada 24h por padrão (SystemRestorePointCreationFrequency), então tentar
// de novo só geraria erro e espera. Falha aqui NUNCA bloqueia o apply:
// o retorno diz o que aconteceu e a UI pode mostrar.
const RESTORE_POINT_FILE = 'restore-point-state.json';
const RESTORE_POINT_THROTTLE_MS = 24 * 60 * 60 * 1000;
const LARGE_BATCH_MIN = 5;

function runPsRaw(script, timeout) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') }));
  });
}

async function createRestorePointCore(description) {
  if (!isWindows()) return { ok: false, error: 'Ponto de restauração disponível apenas no Windows.' };
  if (!isAdmin()) return { ok: false, error: 'Criar ponto de restauração exige administrador.' };
  const desc = String(description || 'Honest Boost').replace(/'/g, "''").slice(0, 100);
  await runPsRaw(`Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue; vssadmin resize shadowstorage /for=C: /on=C: /maxsize=10% | Out-Null; Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue`, 60000);
  let r = await runPsRaw(`Checkpoint-Computer -Description '${desc}' -RestorePointType 'MODIFY_SETTINGS'`, 180000);
  if (r.err && /desabilitad|disabled/i.test(r.errOut || '')) {
    await new Promise((res) => setTimeout(res, 4000));
    await runPsRaw(`Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue`, 30000);
    r = await runPsRaw(`Checkpoint-Computer -Description '${desc}' -RestorePointType 'MODIFY_SETTINGS'`, 180000);
  }
  if (r.err) {
    const msg = (r.errOut || r.err.message || '').slice(0, 220);
    if (/privilege|privilégio|administrator|administrador/i.test(msg)) {
      return { ok: false, error: 'Criar ponto de restauração exige o app aberto como administrador (botão direito no app → Executar como administrador).' };
    }
    if (/desabilitad|disabled/i.test(msg)) {
      return { ok: false, error: 'A Proteção do Sistema do Windows está desligada neste PC, então o Windows recusou o ponto. Ative em Configurações → Sistema → Sobre → Proteção do sistema → unidade C: → Configurar → Ativar proteção do sistema. Depois tente de novo.' };
    }
    return { ok: false, error: 'O Windows recusou criar o ponto de restauração. Confira se a Proteção do Sistema está ativada para a unidade C: e se o app está aberto como administrador.' };
  }
  try {
    persist.writeJson(RESTORE_POINT_FILE, { lastCreatedAt: new Date().toISOString(), description: desc });
  } catch {}
  return { ok: true, timestamp: new Date().toISOString() };
}

/** Tenta criar ponto de restauração antes de lote grande (throttle 24h). */
async function ensureRestorePointBeforeBatch(reason, itemCount) {
  if (!isWindows()) return { created: false, skipped: 'nao-windows' };
  if (itemCount < LARGE_BATCH_MIN) return { created: false, skipped: 'lote-pequeno' };
  if (!isAdmin()) return { created: false, skipped: 'sem-admin' };
  const state = persist.readJson(RESTORE_POINT_FILE, null);
  const last = state && state.lastCreatedAt ? new Date(state.lastCreatedAt).getTime() : 0;
  if (last && Date.now() - last < RESTORE_POINT_THROTTLE_MS) {
    return { created: false, skipped: 'recente', lastCreatedAt: state.lastCreatedAt };
  }
  const r = await createRestorePointCore(`Honest Boost — antes de ${reason}`);
  return r.ok
    ? { created: true, timestamp: r.timestamp }
    : { created: false, skipped: 'falhou', error: r.error };
}

// ==================== Núcleos reutilizáveis de aplicação ====================
// Preset e "recomendadas" são usados por IPC, bandeja, atalho global,
// Auto-Boost por jogo e Modo Torneio — um caminho só, com o mesmo
// registro no perfHistory (é o que o Desfazer reverte). Quem chama é
// responsável por assertLicensed() antes (handlers/bandeja/atalho fazem).
// "9 aplicadas · 1 falhou: Nome — motivo" em vez de só a contagem.
function batchFailureText(result) {
  const failures = (result && result.failures) || [];
  if (!failures.length) return '';
  const first = failures[0];
  const rest = failures.length > 1 ? ` (+${failures.length - 1} no Histórico do app)` : '';
  return ` · ${failures.length} falhou: ${first.name} — ${first.reason}${rest}`;
}
async function applyPresetById(presetId, opts = {}) {
  const preset = presets.PRESETS[presetId];
  if (!preset) return { ok: false, error: 'Preset não encontrado.' };
  const ids = preset.optimizations || [];
  // Auto-Boost por jogo passa restorePoint:false — criar ponto de
  // restauração no meio da abertura do jogo é justamente o que não se quer.
  const restorePoint = opts.restorePoint === false
    ? { created: false, skipped: 'desativado-pelo-chamador' }
    : await ensureRestorePointBeforeBatch(`preset ${preset.name}`, ids.length);
  const result = await optimizationEngine.applyBatch(ids, { admin: isAdmin(), safeMode: getSafeMode() });
  const applied = (result.results || []).filter((r) => r.ok).map((r) => r.id);
  let historyId = null;
  if (applied.length && opts.recordHistory !== false) {
    const entry = perfHistory.record({
      kind: 'preset',
      label: `Preset: ${preset.name}`,
      detail: `${applied.length} otimizações${opts.source ? ` (${opts.source})` : ''}${batchFailureText(result)}`,
      undo: { type: 'recipes', ids: applied },
    });
    historyId = entry.id;
  }
  if (opts.notify !== false) {
    showNotification('Honest Boost', `Preset "${preset.name}" aplicado — ${result.applied || 0} otimizações${batchFailureText(result)}`);
  }
  return { ok: true, result: { ...result, preset: preset.name, presetId, appliedIds: applied, historyId, restorePoint } };
}

let _boostRunning = false;
let _batchCancel = false;
async function applyRecommendedCore(onProgress) {
  if (_boostRunning) return { ok: false, error: 'Um Boost já está em andamento.' };
  _boostRunning = true;
  _batchCancel = false;
  try {
    const restorePoint = await ensureRestorePointBeforeBatch('otimizações recomendadas', LARGE_BATCH_MIN);
    const result = await optimizationEngine.applyRecommended({
      admin: isAdmin(),
      safeMode: getSafeMode(),
      onProgress: typeof onProgress === 'function' ? onProgress : undefined,
      isCancelled: () => _batchCancel,
    });
    const cancelled = (result.results || []).filter((r) => r.cancelled).length;
    const applied = (result.results || []).filter((r) => r.ok).map((r) => r.id);
    if (applied.length) {
      perfHistory.record({
        kind: 'preset', label: 'Boost (recomendadas)',
        detail: `${applied.length} otimizações${batchFailureText(result)}`, undo: { type: 'recipes', ids: applied },
      });
    }
    return { ok: true, result: { ...result, cancelled, appliedIds: applied, restorePoint } };
  } finally {
    _boostRunning = false;
    _batchCancel = false;
  }
}

// ===== Otimizações =====
// Licença e Modo Seguro são autoridade do main: o renderer não manda mais
// safeMode nem decide se pode escrever — assertLicensed() e getSafeMode()
// leem o estado persistido aqui.
ipcMain.handle('opt:apply', async (event, id) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const result = await optimizationEngine.executeRecipe(id, { admin: isAdmin(), safeMode: getSafeMode() });
    invalidateCatalog();
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('opt:apply-batch', async (event, ids) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const list = Array.isArray(ids) ? ids : [];
    const restorePoint = await ensureRestorePointBeforeBatch('lote de otimizações', list.length);
    const result = await optimizationEngine.applyBatch(list, { admin: isAdmin(), safeMode: getSafeMode() });
    invalidateCatalog();
    return { ok: true, result: { ...result, restorePoint } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('opt:cancel-batch', async () => {
  _batchCancel = true;
  return { ok: true };
});

ipcMain.handle('opt:apply-recommended', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const send = (p) => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('opt:progress', p);
        }
      } catch {}
    };
    const r = await applyRecommendedCore(send);
    invalidateCatalog();
    if (r.ok && !r.result.cancelled) {
      showNotification('Honest Boost', `${r.result.applied || 0} otimizações recomendadas aplicadas${batchFailureText(r.result) || '!'}`);
    }
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('opt:remove', async (event, id) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const recipe = catalog.getById(id);
    if (!recipe) return { ok: false, error: 'Otimização não encontrada.' };
    if (recipe.kind === 'guide') return { ok: false, error: 'Guias manuais não podem ser removidos pelo app.' };
    if (recipe.admin && !isAdmin()) return { ok: false, error: 'Requer administrador.' };

    // Se a receita tem revert, usa; senão restaura snapshot do registry
    if (typeof recipe.revert === 'function') {
      const result = await recipe.revert();
      invalidateCatalog();
      return { ok: true, result: { message: result?.message || 'Removido.' } };
    }
    // Fallback: restoreRegistry (desfaz alterações de registro capturadas)
    const result = await optimizationEngine.restoreRegistry();
    invalidateCatalog();
    return { ok: true, result: { message: 'Revertido via snapshot do registro.' } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Recovery =====
ipcMain.handle('recovery:status', async () => {
  try {
    const status = await scanCache.cached('recovery:status', 30000,
      () => optimizationEngine.getRollbackInfo());
    return { ok: true, status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('recovery:restore-registry', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const result = await optimizationEngine.restoreRegistry();
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Snapshot em tempo real =====
const sysMonitor = require('./src/realtimeMonitor');
ipcMain.handle('system:snapshot', async () => {
  try {
    const snap = sysMonitor.systemSnapshot();
    return { ok: true, snapshot: snap };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
// Monitor/Internet mostram valores ao vivo: nessas telas a coleta pesada passa
// de 15s para 4s. Nas demais, o app fica em ritmo econômico.
ipcMain.on('monitor:live-mode', (event, on) => {
  try { sysMonitor.setLiveMode(!!on); } catch {}
});

// ===== Presets =====
ipcMain.handle('opt:apply-preset', async (event, presetId) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const r = await applyPresetById(presetId, { source: 'app' });
    invalidateCatalog();
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// A classificação vive no backend (systemAnalyzer), que é a autoridade. A UI
// consulta para não divergir: um item marcado como perigoso na tela precisa
// exigir consentimento de fato, e vice-versa.
ipcMain.handle('clean:classify', async (event, ids) => {
  try {
    const list = Array.isArray(ids) ? ids : [];
    const out = {};
    for (const id of list) out[id] = systemAnalyzer.classifyCleanItem(String(id));
    return { ok: true, classes: out };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Limpeza =====
// cleanItem valida elevação; o consentimento para itens destrutivos é dado
// só pelo diálogo nativo do main em clean:risky. Os canais genéricos
// (clean:item/clean:selected) recusam itens risky sempre.
ipcMain.handle('clean:item', async (event, id) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const info = systemAnalyzer.classifyCleanItem(String(id));
    if (!info.known) return { ok: false, error: `Ação não reconhecida: ${id}` };
    // Item destrutivo NUNCA passa pelo canal genérico, com ou sem Modo
    // Seguro: consentimento só pelo diálogo nativo em clean:risky.
    if (info.risky) {
      return { ok: false, code: 'risky_requires_confirmation', error: 'Item destrutivo: exige confirmação explícita.' };
    }
    const res = await systemAnalyzer.cleanItem(id, { admin: isAdmin(), riskAccepted: false });
    return { ok: res.ok, message: res.ok ? `Item ${id} limpo.` : res.error };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('clean:selected', async (event, ids) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const list = Array.isArray(ids) ? ids : [];
    const admin = isAdmin();
    let okCount = 0;
    let riskyBlocked = 0;
    const failures = [];
    for (const id of list) {
      const info = systemAnalyzer.classifyCleanItem(String(id));
      if (!info.known) {
        failures.push({ id, error: 'Ação não reconhecida.' });
        continue;
      }
      if (info.risky) {
        riskyBlocked++;
        failures.push({ id, error: 'Item destrutivo: exige confirmação explícita individual.' });
        continue;
      }
      const res = await systemAnalyzer.cleanItem(id, { admin, riskAccepted: false });
      if (res.ok) okCount++;
      else failures.push({ id, error: res.error });
    }
    return {
      ok: true,
      result: { cleaned: okCount, total: list.length, failed: list.length - okCount, riskyBlocked, failures },
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Caminho explícito para itens destrutivos: licença + Modo Seguro do main +
// diálogo NATIVO de confirmação antes de executar. A confirmação da UI do
// renderer não é mais aceita como consentimento.
ipcMain.handle('clean:risky', async (event, id) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const info = systemAnalyzer.classifyCleanItem(String(id));
    if (!info.known) return { ok: false, error: `Ação não reconhecida: ${id}` };
    if (!info.risky) return { ok: false, error: `"${id}" não é um item destrutivo - use clean:item.` };
    if (getSafeMode()) return { ok: false, error: 'Bloqueado pelo Modo Seguro: item apaga dados do usuário.' };
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancelar', 'Apagar mesmo assim'],
      defaultId: 0,
      cancelId: 0,
      title: 'Limpeza destrutiva',
      message: `Apagar "${id}" de forma irreversível?`,
      detail: 'Esta ação apaga dados do usuário (ex.: cookies, histórico, lixeira, logs de eventos) e não pode ser desfeita.',
    });
    if (choice.response !== 1) return { ok: false, canceled: true, error: 'Limpeza cancelada.' };
    const res = await systemAnalyzer.cleanItem(id, { admin: isAdmin(), riskAccepted: true });
    return { ok: res.ok, message: res.ok ? `Item ${id} limpo.` : res.error };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== RAM =====
// Liberação real de memória via API nativa do Windows (redução de Working Sets dos processos).
ipcMain.handle('system:free-ram', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const beforeBytes = os.freemem();
    let processCount = 0;
    if (isWindows()) {
      const psCmd = '& { $cnt = 0; Get-Process | ForEach-Object { try { $_.MinWorkingSet = $_.MinWorkingSet; $cnt++ } catch {} }; Write-Output $cnt }';
      await new Promise((resolve) => {
        execFile(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-Command', psCmd],
          { windowsHide: true, timeout: 15000 },
          (err, stdout) => {
            if (!err && stdout) {
              const parsed = parseInt(String(stdout).trim(), 10);
              if (!isNaN(parsed)) processCount = parsed;
            }
            resolve();
          }
        );
      });
    }
    const afterBytes = os.freemem();
    const freedMB = Math.max(0, Math.round((afterBytes - beforeBytes) / (1024 * 1024)));
    const beforeGB = (beforeBytes / 1073741824).toFixed(1);
    const afterGB = (afterBytes / 1073741824).toFixed(1);

    return {
      ok: true,
      message: freedMB > 0
        ? `${freedMB} MB de RAM liberados (${processCount} processos otimizados).`
        : `Memória verificada: ${afterGB} GB livres no Windows.`,
      result: { before: beforeBytes, after: afterBytes, freedMB, processCount, beforeGB, afterGB }
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Painel de memória (RAM) =====
// Leitura é livre (visualização); ação exige licença. A allowlist de ações
// vive em src/memoryPanel.js (MEMORY_ACTIONS): o renderer só manda o id, e
// qualquer id fora da lista é recusado aqui antes de tocar o sistema.
// Destrutivas (clipboard/Lixeira) seguem o padrão de clean:risky: Modo
// Seguro bloqueia e a confirmação que vale é o diálogo NATIVO abaixo.
// Purge de standby exige admin — sem elevação, erro claro (admin_required),
// sem tentar e falhar em silêncio.
let memoryActionBusy = false;
ipcMain.handle('memory:snapshot', async () => {
  try {
    const snapshot = await memoryPanel.getMemorySnapshot({ admin: isAdmin() });
    return { ok: true, snapshot };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('memory:action', async (event, action) => {
  const denied = assertLicensed(); if (denied) return denied;
  const meta = memoryPanel.MEMORY_ACTIONS[action];
  if (!meta) return { ok: false, error: `Ação de memória não reconhecida: ${action}` };
  if (memoryActionBusy) return { ok: false, code: 'busy', error: 'Outra ação de memória já está rodando. Aguarde terminar.' };
  if (meta.admin && !isAdmin()) {
    return {
      ok: false, code: 'admin_required',
      error: 'Liberar o standby cache exige administrador: o Windows só aceita o purge com privilégio elevado. Reinicie o Honest Boost como administrador e tente de novo.',
    };
  }
  if (meta.destructive) {
    if (getSafeMode()) return { ok: false, error: 'Bloqueado pelo Modo Seguro: esta ação apaga dados do usuário.' };
    const isRecycle = action === 'empty-recycle-bin';
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancelar', isRecycle ? 'Esvaziar mesmo assim' : 'Limpar mesmo assim'],
      defaultId: 0,
      cancelId: 0,
      title: isRecycle ? 'Esvaziar a Lixeira' : 'Limpar área de transferência',
      message: isRecycle
        ? 'Esvaziar a Lixeira de forma irreversível?'
        : 'Limpar o conteúdo copiado atualmente?',
      detail: isRecycle
        ? 'Os arquivos da Lixeira serão apagados de vez e não poderão ser restaurados.'
        : 'O texto/imagem copiado será perdido (o histórico do Win+V não é apagado).',
    });
    if (choice.response !== 1) return { ok: false, canceled: true, error: 'Ação cancelada.' };
  }
  memoryActionBusy = true;
  try {
    const result = await memoryPanel.runMemoryAction(action, {
      admin: isAdmin(),
      excludePids: [process.pid],
    });
    return { ok: result.ok, code: result.code, error: result.error, message: result.message, result };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    memoryActionBusy = false;
  }
});

// ===== Explorer =====
// Antes: relançava com execSync (trava o main p/ sempre, pois o explorer não sai).
// Agora: kill sync + relançamento detached sem bloquear.
ipcMain.handle('system:restart-explorer', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const { execSync, spawn } = require('child_process');
    try { execSync('taskkill /F /IM explorer.exe', { windowsHide: true, stdio: 'ignore', timeout: 15000 }); } catch {}
    setTimeout(() => {
      try {
        const child = spawn('explorer.exe', [], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      } catch {}
    }, 1200);
    return { ok: true, message: 'Explorador reiniciado.' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Recovery estendida =====
// Antes: wbadmin systemstatebackup (10–60min, exige destino, SEM timeout →
// congelava o app). Agora: ponto de restauração real via Checkpoint-Computer
// (segundos), assíncrono e com timeout.
ipcMain.handle('recovery:create-restore-point', async (event, description) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const r = await createRestorePointCore(description || 'Honest Boost');
    if (!r.ok) return { ok: false, error: r.error };
    showNotification('Honest Boost', 'Ponto de restauração criado.');
    return { ok: true, result: { message: `Ponto "${description || 'Honest Boost'}" criado com sucesso.`, timestamp: r.timestamp } };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 220) };
  }
});

ipcMain.handle('recovery:backup-settings', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const path = require('path');
    const fs = require('fs');
    // NOTA: main process não tem localStorage (a versão anterior lançava
    // ReferenceError e o backup SEMPRE falhava). Aqui persiste o carimbo da
    // sessão; preferências visuais ficam no renderer (localStorage).
    const backupDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Honest Boost', 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const settings = {
      preset: 'custom',
      createdAt: new Date().toISOString(),
      version: app.getVersion(),
    };
    const file = path.join(backupDir, `backup-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
    return { ok: true, result: { message: 'Backup salvo.', file } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('recovery:restore-backup', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const path = require('path');
    const fs = require('fs');
    const backupDir = path.join(process.env.LOCALAPPDATA, 'Honest Boost', 'backups');
    const files = fs.readdirSync(backupDir).filter(f => f.endsWith('.json')).sort().reverse();
    if (files.length === 0) return { ok: false, error: 'Nenhum backup encontrado.' };
    const latest = path.join(backupDir, files[0]);
    const data = JSON.parse(fs.readFileSync(latest, 'utf8'));
    return { ok: true, result: { message: 'Backup restaurado.', data } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Debloater =====
ipcMain.handle('debloat:scan', async () => {
  try {
    const list = await debloater.scanBloatware();
    return { ok: true, list };
  } catch (e) {
    return { ok: false, error: e.message, list: [] };
  }
});

ipcMain.handle('debloat:remove', async (event, packageIds) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    return await debloater.removeBloatware(packageIds);
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Radar de Ping =====
ipcMain.handle('ping:test-all', async () => {
  try {
    const results = await pingRadar.testAllServers();
    return { ok: true, results };
  } catch (e) {
    return { ok: false, error: e.message, results: [] };
  }
});

// ===== GPU MSI Mode =====
ipcMain.handle('gpu:msi-status', async () => {
  try {
    const gpus = await gpuMsi.getGpuMsiStatus();
    return { ok: true, gpus };
  } catch (e) {
    return { ok: false, error: e.message, gpus: [] };
  }
});

ipcMain.handle('gpu:msi-set', async (event, pnpId, enable) => {
  const denied = assertLicensed(); if (denied) return denied;
  if (!isAdmin()) return { ok: false, error: 'Alterar o Modo MSI exige administrador.' };
  try {
    const r = await gpuMsi.setGpuMsiMode(pnpId, enable);
    if (r.ok) {
      perfHistory.record({
        kind: 'msi',
        label: `Modo MSI ${enable ? 'ativado' : 'desativado'}`,
        detail: 'GPU — reinicialização necessária',
        undo: { type: 'msi', pnp: r.pnp, prev: r.prev },
      });
    }
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Desfazer alterações de Performance =====
ipcMain.handle('perf:history', () => {
  try { return { ok: true, entries: perfHistory.list() }; }
  catch (e) { return { ok: false, error: e.message, entries: [] }; }
});

ipcMain.handle('perf:undo', async (event, id) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const entry = perfHistory.find(id);
    if (!entry) return { ok: false, error: 'Registro não encontrado.' };
    if (entry.undone) return { ok: false, error: 'Esta alteração já foi desfeita.' };
    const undo = entry.undo || {};

    if (undo.type === 'msi') {
      if (!isAdmin()) return { ok: false, error: 'Desfazer o Modo MSI exige administrador.' };
      const r = await gpuMsi.revertGpuMsiMode(undo.pnp, undo.prev);
      if (r.ok) perfHistory.markUndone(id);
      return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error };
    }

    if (undo.type === 'tournament') {
      const r = await tournamentOffCore();
      // tournamentOffCore já marca a entrada como desfeita.
      return r.ok || r.restored
        ? { ok: r.ok, result: r.restored, error: r.ok ? undefined : 'Parte do Modo Torneio não pôde ser revertida (ver detalhes).' }
        : { ok: false, error: r.error || 'Falha ao desfazer o Modo Torneio.' };
    }

    if (undo.type === 'recipes') {
      // Reverte item a item, na ordem inversa, usando só o revert da própria
      // receita. NÃO usamos o restoreRegistry global: ele desfaria também as
      // otimizações que não fazem parte deste preset.
      const { reverted, unsupported, needAdmin, failed } = await revertRecipes(undo.ids || []);
      // Falha ou falta de permissão mantém a entrada pendente para nova tentativa.
      // Itens sem revert próprio não bloqueiam: ficam listados como não reversíveis.
      const pending = failed.length > 0 || needAdmin.length > 0;
      if (!pending) {
        perfHistory.markUndone(id, { unsupported });
      }
      return {
        ok: !pending,
        result: { reverted: reverted.length, unsupported, needAdmin, failed },
      };
    }

    return { ok: false, error: 'Tipo de alteração desconhecido.' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});


// ===== Microsoft Defender =====
// Estado real (proteção em tempo real, última verificação, definições) e
// verificação rápida. Não há cache de "protegido" aqui: se o Defender não
// responder, o renderer recebe o erro.
const defender = require('./src/defender');
ipcMain.handle('defender:status', async () => {
  try { return await defender.getDefenderStatus(); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('defender:quick-scan', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try { return await defender.runQuickScan(); }
  catch (e) { return { ok: false, error: e.message }; }
});

// ===== Plano de energia ativo (somente leitura) =====
ipcMain.handle('system:power-plan', async () => {
  try {
    return await scanCache.cached('system:power-plan', 30000, () => new Promise((resolve) => {
      execFile('powercfg', ['/getactivescheme'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
        if (err) return resolve({ ok: false, error: 'Não foi possível ler o plano de energia.' });
        const m = String(stdout || '').match(/\(([^)]+)\)\s*$/m);
        resolve({ ok: true, name: m ? m[1].trim() : 'Desconhecido' });
      });
    }));
  } catch {
    return { ok: false, error: 'Não foi possível ler o plano de energia.' };
  }
});

// ===== Gerenciador de serviços do Windows =====
// Listar é leitura livre (sem licença/admin). Iniciar/parar/reiniciar e
// mudar inicialização exigem licença + admin; o módulo repete as
// validações (allowlist de ação/tipo, regex de nome, blocklist de
// serviços críticos). Modo Seguro bloqueia parar/reiniciar e deixar
// manual/desativado — iniciar e voltar para automático continuam livres
// (é o caminho de volta do Desfazer na maioria dos casos).
ipcMain.handle('services:list', async () => {
  try { return await servicesManager.listServices(); }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('services:action', async (event, payload) => {
  const denied = assertLicensed(); if (denied) return denied;
  const name = payload && typeof payload.name === 'string' ? payload.name : '';
  const action = payload && typeof payload.action === 'string' ? payload.action : '';
  if (!servicesManager.ACTIONS.includes(action)) {
    return { ok: false, code: 'invalid_action', error: 'Ação de serviço não permitida.' };
  }
  if (!isAdmin()) {
    return { ok: false, code: 'admin_required', error: 'Gerenciar serviços exige administrador. Reinicie o Honest Boost como administrador (botão direito no app → Executar como administrador).' };
  }
  if (getSafeMode() && action !== 'start') {
    return { ok: false, code: 'safe_mode', error: 'Modo Seguro ligado: parar/reiniciar serviços fica bloqueado. Desligue o Modo Seguro para continuar.' };
  }
  try {
    return await servicesManager.serviceAction(name, action, { admin: true, force: payload.force === true });
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('services:set-startup', async (event, payload) => {
  const denied = assertLicensed(); if (denied) return denied;
  const name = payload && typeof payload.name === 'string' ? payload.name : '';
  const startup = payload && typeof payload.startup === 'string' ? payload.startup : '';
  if (!servicesManager.STARTUP_MODES.includes(startup)) {
    return { ok: false, code: 'invalid_startup', error: 'Tipo de inicialização não permitido.' };
  }
  if (!isAdmin()) {
    return { ok: false, code: 'admin_required', error: 'Alterar a inicialização de serviços exige administrador. Reinicie o Honest Boost como administrador (botão direito no app → Executar como administrador).' };
  }
  if (getSafeMode() && (startup === 'manual' || startup === 'disabled')) {
    return { ok: false, code: 'safe_mode', error: 'Modo Seguro ligado: deixar serviço manual/desativado fica bloqueado. Desligue o Modo Seguro para continuar.' };
  }
  try {
    return await servicesManager.setStartup(name, startup, { admin: true });
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Smart Game Booster =====
ipcMain.handle('watcher:status', () => {
  return { ok: true, status: gameWatcher.getStatus() };
});

ipcMain.handle('watcher:toggle', (event, enable) => {
  if (enable) {
    const denied = assertLicensed();
    if (denied) return { ...denied, status: gameWatcher.getStatus() };
  }
  // Mesmo caminho de games:set-enabled: persiste a preferência e usa o
  // handler de evento com Auto-Boost por jogo.
  return setGamesEnabledCore(!!enable);
});

// ===== Profile Import/Export =====
ipcMain.handle('profile:export', async (event, profileData) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const { filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar Perfil do Honest Boost',
      defaultPath: 'meu-perfil.hbprofile',
      filters: [{ name: 'Honest Boost Profile (*.hbprofile)', extensions: ['hbprofile', 'json'] }]
    });
    if (!filePath) return { ok: false, canceled: true };
    const fs = require('fs');
    fs.writeFileSync(filePath, JSON.stringify(profileData, null, 2), 'utf8');
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('profile:import', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const { filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar Perfil do Honest Boost',
      filters: [{ name: 'Honest Boost Profile (*.hbprofile, *.json)', extensions: ['hbprofile', 'json'] }],
      properties: ['openFile']
    });
    if (!filePaths || filePaths.length === 0) return { ok: false, canceled: true };
    const fs = require('fs');
    const content = fs.readFileSync(filePaths[0], 'utf8');
    const parsed = JSON.parse(content);
    return { ok: true, profile: parsed, filePath: filePaths[0] };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ===== Autostart =====
ipcMain.handle('autostart:get', () => {
  try {
    const settings = app.getLoginItemSettings();
    return { ok: true, openAtLogin: settings.openAtLogin };
  } catch (e) {
    return { ok: false, openAtLogin: false };
  }
});

ipcMain.handle('autostart:set', (event, openAtLogin) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(openAtLogin) });
    return { ok: true, openAtLogin: Boolean(openAtLogin) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});


// ============================================================
// FEATURES (remodelação) — benchmark, Auto-Boost por jogo, mapa de
// disco, arquivos grandes/duplicados, SMART, driver GPU, rede,
// limpeza agendada, mini telemetria e Modo Torneio.
// Regra de licença: handler que ALTERA o sistema exige
// assertLicensed(). Leitura/medição (bench, scan, health, rank) é
// livre, como o resto da visualização. Desfazer/desligar (torneio
// off, DNS restore, watcher off) também não exige licença — mesmo
// padrão do watcher:toggle existente: ninguém fica preso num estado
// aplicado porque a licença venceu.
// ============================================================

// ---------- Benchmark ----------
let _benchRunning = false;
ipcMain.handle('bench:run', async () => {
  if (_benchRunning) return { ok: false, error: 'Um benchmark já está em andamento.' };
  _benchRunning = true;
  try {
    const result = await benchmark.runBenchmark();
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    _benchRunning = false;
  }
});

ipcMain.handle('bench:history', () => {
  try { return { ok: true, entries: benchmark.history() }; }
  catch (e) { return { ok: false, error: e.message, entries: [] }; }
});

// ---------- Auto-Boost por jogo ----------
// O gameWatcher existente só elevava a prioridade do processo para
// High. Agora cada jogo conhecido pode ter um preset associado: ao
// detectar o jogo abrindo, o main aplica o preset (sem ponto de
// restauração — não se cria restore point no meio da abertura do
// jogo) e registra no perfHistory para o Desfazer reverter.
const GAME_PROFILES_FILE = 'game-profiles.json';
const _autoBoostApplying = new Set();

function loadGameConfig() {
  const raw = persist.readJson(GAME_PROFILES_FILE, null) || {};
  const profiles = {};
  if (raw.profiles && typeof raw.profiles === 'object') {
    for (const [exe, presetId] of Object.entries(raw.profiles)) {
      if (presets.PRESETS[presetId] && presetId !== 'custom') profiles[exe] = presetId;
    }
  }
  return { enabled: raw.enabled !== false, profiles };
}

function saveGameConfig(cfg) {
  persist.writeJson(GAME_PROFILES_FILE, cfg);
}

// ---------- Mídia local (SMTC) + auto-pausa em jogo ----------
const MEDIA_SETTINGS_FILE = 'media-settings.json';
let _mediaPausedByApp = null; // exe do jogo que causou a pausa

function loadMediaSettings() {
  const raw = persist.readJson(MEDIA_SETTINGS_FILE, null) || {};
  return { autoPauseOnGame: raw.autoPauseOnGame === true };
}
function saveMediaSettings(cfg) {
  persist.writeJson(MEDIA_SETTINGS_FILE, { autoPauseOnGame: !!cfg.autoPauseOnGame });
}
function sendMediaEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('media:event', payload);
  }
}
async function mediaAutoPause(game) {
  if (!loadMediaSettings().autoPauseOnGame || _mediaPausedByApp) return;
  try {
    const now = await mediaControl.getNow({ force: true });
    if (now.ok && now.session && now.session.playing) {
      const r = await mediaControl.control('pause');
      if (r.ok) {
        _mediaPausedByApp = game.exe;
        showNotification('Honest Boost — Mídia', `Música pausada para ${game.name}. Retoma ao fechar o jogo.`);
        sendMediaEvent({ type: 'auto-paused', game: game.name });
      }
    }
  } catch {}
}
async function mediaAutoResume(game) {
  if (!_mediaPausedByApp || _mediaPausedByApp !== game.exe) return;
  _mediaPausedByApp = null;
  if (!loadMediaSettings().autoPauseOnGame) return;
  try {
    const r = await mediaControl.control('play');
    if (r.ok) {
      showNotification('Honest Boost — Mídia', 'Música retomada.');
      sendMediaEvent({ type: 'auto-resumed', game: game.name });
    }
  } catch {}
}

ipcMain.handle('media:now', async () => {
  try { return await mediaControl.getNow(); }
  catch (e) { return { ok: false, error: e.message, session: null }; }
});
ipcMain.handle('media:control', async (event, action) => {
  // Controle local do próprio PC: sem licença, mas só allowlist.
  if (!mediaControl.ACTIONS.has(action)) return { ok: false, error: 'invalid_action' };
  try {
    const r = await mediaControl.control(action);
    if (r.ok && (action === 'play' || action === 'toggle')) _mediaPausedByApp = null;
    return r;
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('media:get-settings', () => ({ ok: true, settings: loadMediaSettings() }));
ipcMain.handle('media:set-settings', (event, cfg) => {
  try {
    const next = { autoPauseOnGame: !!(cfg && cfg.autoPauseOnGame) };
    saveMediaSettings(next);
    if (next.autoPauseOnGame) startGameWatcher();
    else { _mediaPausedByApp = null; maybeStopGameWatcher(); }
    return { ok: true, settings: next };
  } catch (e) { return { ok: false, error: e.message }; }
});

function onGameEvent(evt) {
  if (evt.type === 'started') {
    mediaAutoPause(evt.game);
    if (!assertLicensed() && loadGameConfig().enabled) {
      showNotification('Honest Boost — Game Booster', `${evt.game.name} iniciado. Prioridade de CPU elevada.`);
    }
    const presetId = loadGameConfig().profiles[evt.game.exe];
    if (presetId && !assertLicensed() && !_autoBoostApplying.has(evt.game.exe)) {
      _autoBoostApplying.add(evt.game.exe);
      applyPresetById(presetId, { source: `auto-boost ${evt.game.name}`, restorePoint: false, notify: false })
        .then((r) => {
          if (r.ok) showNotification('Honest Boost — Auto-Boost', `Preset "${r.result.preset}" aplicado para ${evt.game.name}.`);
        })
        .catch(() => {})
        .finally(() => _autoBoostApplying.delete(evt.game.exe));
    }
  }
  if (evt.type === 'stopped') mediaAutoResume(evt.game);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('game:boost-event', evt);
  }
}

function startGameWatcher() {
  // Elevar prioridade é feature licenciada; detectar jogo para a
  // auto-pausa de mídia não é. O watcher roda se qualquer um pedir.
  const elevate = !assertLicensed() && loadGameConfig().enabled;
  gameWatcher.startWatcher(onGameEvent, { elevate });
}
function maybeStopGameWatcher() {
  const gamesWanted = !assertLicensed() && loadGameConfig().enabled;
  if (!gamesWanted && !loadMediaSettings().autoPauseOnGame) gameWatcher.stopWatcher();
  else startGameWatcher();
}

function setGamesEnabledCore(enable) {
  const cfg = loadGameConfig();
  cfg.enabled = !!enable;
  try { saveGameConfig(cfg); } catch {}
  if (enable) startGameWatcher();
  else maybeStopGameWatcher();
  return { ok: true, enabled: cfg.enabled, status: gameWatcher.getStatus() };
}

ipcMain.handle('games:list', async () => {
  try {
    const cfg = loadGameConfig();
    const running = await gameWatcher.checkRunningGames();
    const runningExes = new Set(running.map((g) => g.exe));
    const status = gameWatcher.getStatus();
    return {
      ok: true,
      enabled: cfg.enabled,
      status,
      presets: Object.entries(presets.PRESETS)
        .filter(([id]) => id !== 'custom')
        .map(([id, preset]) => ({ id, name: preset.name })),
      games: gameWatcher.SUPPORTED_GAMES.map((g) => ({
        exe: g.exe,
        name: g.name,
        running: runningExes.has(g.exe),
        active: !!(status.activeGame && status.activeGame.exe === g.exe),
        presetId: cfg.profiles[g.exe] || null,
      })),
    };
  } catch (e) {
    return { ok: false, error: e.message, games: [] };
  }
});

ipcMain.handle('games:set-profile', (event, exe, presetId) => {
  const denied = assertLicensed(); if (denied) return denied;
  try {
    const game = gameWatcher.SUPPORTED_GAMES.find((g) => g.exe === exe);
    if (!game) return { ok: false, error: 'Jogo não reconhecido.' };
    const cfg = loadGameConfig();
    if (!presetId || presetId === 'none') {
      delete cfg.profiles[exe];
    } else {
      if (!presets.PRESETS[presetId] || presetId === 'custom') {
        return { ok: false, error: 'Preset não encontrado.' };
      }
      cfg.profiles[exe] = presetId;
    }
    saveGameConfig(cfg);
    return { ok: true, exe, presetId: cfg.profiles[exe] || null };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('games:set-enabled', (event, enable) => {
  if (enable) {
    const denied = assertLicensed();
    if (denied) return { ...denied, status: gameWatcher.getStatus() };
  }
  return setGamesEnabledCore(!!enable);
});

// ---------- Mapa de disco / arquivos (somente leitura) ----------
let _diskJobToken = null;

async function runDiskJob(event, fn) {
  if (_diskJobToken) return { ok: false, error: 'Uma varredura de disco já está em andamento.' };
  const token = { cancelled: false };
  _diskJobToken = token;
  const onProgress = (progress) => {
    try {
      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send('disk:scan-progress', progress);
      }
    } catch {}
  };
  try {
    const result = await fn(token, onProgress);
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if (_diskJobToken === token) _diskJobToken = null;
  }
}

function diskOpts(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  return {
    rootPath: typeof o.rootPath === 'string' && o.rootPath.trim() ? o.rootPath.trim() : null,
    maxDepth: o.maxDepth, maxEntries: o.maxEntries, topN: o.topN,
    minSizeBytes: o.minSizeBytes, limit: o.limit,
  };
}

ipcMain.handle('disk:scan', async (event, opts) => {
  const o = diskOpts(opts);
  if (!o.rootPath) return { ok: false, error: 'Informe a pasta/drive para mapear (rootPath).' };
  return runDiskJob(event, (token, onProgress) =>
    diskMap.scanDisk(o.rootPath, { maxDepth: o.maxDepth, maxEntries: o.maxEntries, topN: o.topN, token, onProgress }));
});

ipcMain.handle('disk:cancel', () => {
  if (_diskJobToken) _diskJobToken.cancelled = true;
  return { ok: true, cancelling: !!_diskJobToken };
});

ipcMain.handle('files:large', async (event, opts) => {
  const o = diskOpts(opts);
  if (!o.rootPath) return { ok: false, error: 'Informe a pasta para procurar (rootPath).' };
  return runDiskJob(event, (token, onProgress) =>
    diskMap.largeFiles(o.rootPath, { minSizeBytes: o.minSizeBytes, limit: o.limit, maxEntries: o.maxEntries, maxDepth: o.maxDepth, token, onProgress }));
});

ipcMain.handle('files:duplicates', async (event, opts) => {
  const o = diskOpts(opts);
  if (!o.rootPath) return { ok: false, error: 'Informe a pasta para procurar (rootPath).' };
  return runDiskJob(event, (token, onProgress) =>
    diskMap.duplicateFiles(o.rootPath, { minSizeBytes: o.minSizeBytes, limit: o.limit, maxEntries: o.maxEntries, maxDepth: o.maxDepth, token, onProgress }));
});

// ---------- Saúde do disco (SMART) e driver de GPU ----------
ipcMain.handle('disk:health', async () => {
  try { return await diskHealth.getDiskHealth(); }
  catch (e) { return { ok: false, error: e.message, disks: [] }; }
});

ipcMain.handle('gpu:driver-info', async () => {
  try { return await diskHealth.getGpuDriverInfo(); }
  catch (e) { return { ok: false, error: e.message, gpus: [] }; }
});

// ---------- Rede avançada ----------
ipcMain.handle('net:quality', async (event, opts) => {
  try { return await netTools.netQuality(opts && typeof opts === 'object' ? opts : {}); }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('net:dns-rank', async () => {
  try { return await netTools.dnsRank(); }
  catch (e) { return { ok: false, error: e.message, ranking: [] }; }
});

ipcMain.handle('net:dns-set', async (event, opts) => {
  const denied = assertLicensed(); if (denied) return denied;
  if (!isAdmin()) return { ok: false, error: 'Trocar o DNS exige administrador. Reinicie o Honest Boost como administrador.' };
  try { return await netTools.setDns(opts && typeof opts === 'object' ? opts : {}); }
  catch (e) { return { ok: false, error: e.message }; }
});

// Desfazer não exige licença (só admin, que o Windows impõe de qualquer
// forma) — mesmo princípio do watcher desligar livre.
ipcMain.handle('net:dns-restore', async () => {
  if (!isAdmin()) return { ok: false, error: 'Restaurar o DNS exige administrador. Reinicie o Honest Boost como administrador.' };
  try { return await netTools.restoreDns(); }
  catch (e) { return { ok: false, error: e.message }; }
});

// ---------- Limpeza agendada ----------
// Padrão DESLIGADO. Ao abrir o app, se estiver vencida, roda as
// categorias configuradas pelo mesmo fluxo clean existente — itens
// destrutivos (risky) são recusados na configuração e nunca rodam
// sozinhos; itens admin só rodam se o app estiver elevado.
const SCHEDULE_FILE = 'clean-schedule.json';
const SCHEDULE_INTERVALS = { daily: 86400000, weekly: 7 * 86400000, monthly: 30 * 86400000 };

function loadSchedule() {
  const raw = persist.readJson(SCHEDULE_FILE, null) || {};
  return {
    enabled: raw.enabled === true,
    frequency: SCHEDULE_INTERVALS[raw.frequency] ? raw.frequency : 'weekly',
    categories: Array.isArray(raw.categories) ? raw.categories.filter((c) => typeof c === 'string') : [],
    lastRunAt: raw.lastRunAt || null,
    lastResult: raw.lastResult || null,
    log: Array.isArray(raw.log) ? raw.log.slice(-20) : [],
  };
}

function saveSchedule(cfg) {
  persist.writeJson(SCHEDULE_FILE, cfg);
}

async function runScheduledClean() {
  const cfg = loadSchedule();
  if (!cfg.enabled || !cfg.categories.length) return { ok: false, skipped: 'desativado' };
  if (assertLicensed()) return { ok: false, skipped: 'sem-licenca' };
  const admin = isAdmin();
  let cleaned = 0;
  const failures = [];
  for (const id of cfg.categories) {
    const info = systemAnalyzer.classifyCleanItem(String(id));
    if (!info.known || info.risky) { failures.push({ id, error: 'Item não permitido no agendamento.' }); continue; }
    const res = await systemAnalyzer.cleanItem(id, { admin, riskAccepted: false });
    if (res.ok) cleaned++;
    else failures.push({ id, error: res.error });
  }
  const result = { at: new Date().toISOString(), cleaned, total: cfg.categories.length, failures };
  cfg.lastRunAt = result.at;
  cfg.lastResult = result;
  cfg.log = [...cfg.log, result].slice(-20);
  try { saveSchedule(cfg); } catch {}
  if (cleaned > 0) showNotification('Honest Boost', `Limpeza agendada concluída: ${cleaned} item(ns).`);
  return { ok: true, result };
}

function checkScheduledCleanOnBoot() {
  try {
    const cfg = loadSchedule();
    if (!cfg.enabled || !cfg.categories.length) return;
    const last = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : 0;
    const due = !last || (Date.now() - last >= SCHEDULE_INTERVALS[cfg.frequency]);
    if (!due) return;
    // Espera o app assentar; não compete com o boot/janela.
    setTimeout(() => { runScheduledClean().catch(() => {}); }, 15000);
  } catch {}
}

ipcMain.handle('schedule:get', () => {
  try { return { ok: true, schedule: loadSchedule() }; }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('schedule:set', (event, cfg) => {
  const input = cfg && typeof cfg === 'object' ? cfg : {};
  // Ligar o agendamento exige licença; desligar é sempre permitido.
  if (input.enabled === true) {
    const denied = assertLicensed(); if (denied) return denied;
  }
  try {
    const current = loadSchedule();
    const frequency = input.frequency === undefined ? current.frequency : input.frequency;
    if (!SCHEDULE_INTERVALS[frequency]) {
      return { ok: false, error: 'Frequência inválida (use daily, weekly ou monthly).' };
    }
    let categories = current.categories;
    if (input.categories !== undefined) {
      if (!Array.isArray(input.categories)) return { ok: false, error: 'categories deve ser uma lista de ids de limpeza.' };
      categories = [...new Set(input.categories.map(String))];
      const invalid = categories.filter((id) => {
        const info = systemAnalyzer.classifyCleanItem(id);
        return !info.known || info.risky;
      });
      if (invalid.length) {
        return { ok: false, error: `Itens não permitidos no agendamento (desconhecidos ou destrutivos): ${invalid.join(', ')}` };
      }
    }
    const next = {
      ...current,
      enabled: input.enabled === undefined ? current.enabled : input.enabled === true,
      frequency,
      categories,
    };
    if (next.enabled && !next.categories.length) {
      return { ok: false, error: 'Escolha ao menos uma categoria para ligar a limpeza agendada.' };
    }
    saveSchedule(next);
    return { ok: true, schedule: next };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- Mini janela de telemetria ----------
let miniWindow = null;
let _miniTimer = null;

function pushMiniSnapshot() {
  try {
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send('mini:snapshot', sysMonitor.systemSnapshot());
    }
  } catch {}
}

function toggleMiniWindow(force) {
  const visible = !!(miniWindow && !miniWindow.isDestroyed());
  if (visible && force !== true) {
    miniWindow.close();
    return { ok: true, visible: false };
  }
  if (!visible && force === false) return { ok: true, visible: false };
  if (visible) { miniWindow.focus(); return { ok: true, visible: true }; }
  miniWindow = new BrowserWindow({
    width: 248,
    height: 252,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#05080e',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  miniWindow.loadFile(path.join(__dirname, 'mini.html'));
  miniWindow.webContents.once('did-finish-load', pushMiniSnapshot);
  _miniTimer = setInterval(pushMiniSnapshot, 1000);
  miniWindow.on('closed', () => {
    miniWindow = null;
    if (_miniTimer) { clearInterval(_miniTimer); _miniTimer = null; }
    refreshTrayMenu();
  });
  refreshTrayMenu();
  return { ok: true, visible: true };
}

ipcMain.handle('mini:toggle', (event, force) => {
  try { return toggleMiniWindow(typeof force === 'boolean' ? force : undefined); }
  catch (e) { return { ok: false, error: e.message }; }
});

// ---------- Modo Torneio ----------
// Liga: preset extremo existente (max-performance, que já inclui o
// plano Desempenho Final) + garantia de plano de alto desempenho +
// silêncio de notificações. Sobre o silêncio: o Focus Assist não tem
// API/registro suportado e estável (o estado vive num blob do
// CloudStore); o caminho seguro e reversível é ToastEnabled=0 em
// HKCU\...\PushNotifications, que desliga os toasts do usuário. O
// estado anterior (plano + ToastEnabled + receitas aplicadas) fica
// persistido para o Desfazer/tournament:off devolver exatamente o
// que havia, mesmo após reiniciar o app.
const TOURNAMENT_FILE = 'tournament-state.json';
const HIGH_PERF_GUID = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const ULTIMATE_GUID = 'e9a42b02-d5df-448d-aa00-03f14749eb61';
const REG_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
const TOAST_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications';

function loadTournamentState() {
  const raw = persist.readJson(TOURNAMENT_FILE, null);
  return raw && typeof raw === 'object' ? raw : null;
}

function saveTournamentState(state) {
  persist.writeJson(TOURNAMENT_FILE, state);
}

function execFileP(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') });
    });
  });
}

async function getActivePowerPlan() {
  if (!isWindows()) return null;
  const r = await execFileP(POWERCFG, ['/getactivescheme'], 8000);
  if (r.err) return null;
  const guid = (r.out.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i) || [])[1] || null;
  const name = (r.out.match(/\(([^)]+)\)\s*$/m) || [])[1] || null;
  return guid ? { guid: guid.toLowerCase(), name: name ? name.trim() : null } : null;
}

async function setPowerPlan(guid) {
  if (!/^[0-9a-f-]{36}$/i.test(String(guid || ''))) return false;
  const r = await execFileP(POWERCFG, ['/setactive', String(guid).toLowerCase()], 8000);
  return !r.err;
}

async function readToastEnabled() {
  if (!isWindows()) return { exists: false, value: null };
  const r = await execFileP(REG_EXE, ['query', TOAST_KEY, '/v', 'ToastEnabled'], 8000);
  if (r.err) return { exists: false, value: null };
  const m = r.out.match(/ToastEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i);
  return m ? { exists: true, value: parseInt(m[1], 16) } : { exists: false, value: null };
}

async function writeToastEnabled(previous) {
  if (!isWindows()) return false;
  if (previous && previous.exists) {
    const r = await execFileP(REG_EXE, ['add', TOAST_KEY, '/v', 'ToastEnabled', '/t', 'REG_DWORD', '/d', String(previous.value), '/f'], 8000);
    return !r.err;
  }
  const r = await execFileP(REG_EXE, ['delete', TOAST_KEY, '/v', 'ToastEnabled', '/f'], 8000);
  return !r.err;
}

/** Reverte receitas pelo revert próprio, ordem inversa (padrão do perf:undo). */
async function revertRecipes(ids) {
  const reverted = [];
  const unsupported = [];
  const needAdmin = [];
  const failed = [];
  for (const rid of [...(ids || [])].reverse()) {
    const recipe = catalog.getById(rid);
    const name = recipe ? recipe.name : rid;
    if (!recipe || typeof recipe.revert !== 'function') { unsupported.push(name); continue; }
    if (recipe.admin && !isAdmin()) { needAdmin.push(name); continue; }
    try {
      await recipe.revert();
      reverted.push(name);
    } catch (e) {
      failed.push(`${name}: ${e.message}`);
    }
  }
  return { reverted, unsupported, needAdmin, failed };
}

async function tournamentOnCore() {
  const existing = loadTournamentState();
  if (existing && existing.active) {
    return { ok: true, alreadyOn: true, state: existing };
  }
  const previousPowerPlan = await getActivePowerPlan();
  const previousToast = await readToastEnabled();

  const presetRes = await applyPresetById('max-performance', { source: 'torneio', notify: false, recordHistory: false });
  if (!presetRes.ok) return presetRes;
  const appliedIds = presetRes.result.appliedIds || [];

  // O preset já ativa o Desempenho Final; se por algum motivo o plano
  // ativo não for alto desempenho/final, força o Alto Desempenho.
  let powerPlanStep = { action: 'mantido-pelo-preset', active: await getActivePowerPlan() };
  if (isWindows() && (!powerPlanStep.active ||
      ![HIGH_PERF_GUID, ULTIMATE_GUID].includes(powerPlanStep.active.guid))) {
    const okSet = await setPowerPlan(HIGH_PERF_GUID);
    powerPlanStep = { action: okSet ? 'alto-desempenho-ativado' : 'falhou', active: await getActivePowerPlan() };
  }

  let notificationsStep = { action: 'nao-windows' };
  if (isWindows()) {
    const r = await execFileP(REG_EXE, ['add', TOAST_KEY, '/v', 'ToastEnabled', '/t', 'REG_DWORD', '/d', '0', '/f'], 8000);
    notificationsStep = { action: r.err ? 'falhou' : 'toasts-desligados', via: 'ToastEnabled' };
  }

  const entry = perfHistory.record({
    kind: 'tournament',
    label: 'Modo Torneio',
    detail: `${appliedIds.length} otimizações + plano de energia + notificações`,
    undo: { type: 'tournament' },
  });

  const state = {
    active: true,
    startedAt: new Date().toISOString(),
    presetId: 'max-performance',
    appliedIds,
    historyId: entry.id,
    previous: { powerPlan: previousPowerPlan, toastEnabled: previousToast },
    steps: {
      preset: { applied: presetRes.result.applied || 0, restorePoint: presetRes.result.restorePoint },
      powerPlan: powerPlanStep,
      notifications: notificationsStep,
    },
  };
  saveTournamentState(state);
  refreshTrayMenu();
  showNotification('Honest Boost', 'Modo Torneio ligado.');
  return { ok: true, state, result: presetRes.result };
}

async function tournamentOffCore() {
  const state = loadTournamentState();
  if (!state || !state.active) {
    return { ok: false, error: 'Modo Torneio não está ativo.' };
  }
  const revert = await revertRecipes(state.appliedIds || []);

  let powerPlanRestored = false;
  if (state.previous && state.previous.powerPlan && state.previous.powerPlan.guid) {
    powerPlanRestored = await setPowerPlan(state.previous.powerPlan.guid);
  }
  let notificationsRestored = false;
  if (isWindows()) {
    notificationsRestored = await writeToastEnabled(state.previous && state.previous.toastEnabled);
  }

  if (state.historyId) {
    try { perfHistory.markUndone(state.historyId); } catch {}
  }
  const next = { active: false, endedAt: new Date().toISOString(), lastState: state };
  saveTournamentState(next);
  refreshTrayMenu();
  showNotification('Honest Boost', 'Modo Torneio desligado — estado anterior restaurado.');
  return {
    ok: revert.failed.length === 0 && revert.needAdmin.length === 0,
    restored: {
      recipes: revert,
      powerPlan: powerPlanRestored ? state.previous.powerPlan : null,
      notifications: notificationsRestored,
    },
  };
}

ipcMain.handle('tournament:on', async () => {
  const denied = assertLicensed(); if (denied) return denied;
  try { const r = await tournamentOnCore(); invalidateCatalog(); return r; }
  catch (e) { return { ok: false, error: e.message }; }
});

// Desligar/restaurar não exige licença (ver regra no topo do bloco).
ipcMain.handle('tournament:off', async () => {
  try { const r = await tournamentOffCore(); invalidateCatalog(); return r; }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('tournament:status', () => {
  const state = loadTournamentState();
  return { ok: true, active: !!(state && state.active), state };
});


// ============================================================
// IA + sincronização de configurações (ponte desktop -> backend)
// ------------------------------------------------------------
// A chave de licença vive SÓ aqui (memória + DPAPI via safeStorage,
// ver bloco de licença acima). O renderer chama aiChat/aiDiagnose/
// aiStatus/syncGet/syncPut sem nunca ver a chave: quem monta o
// Authorization: Bearer é este processo, contra a mesma API_BASE de
// produção usada na validação da licença. IA e sync são leitura/
// escrita da CONTA, então exigem licença ativa (assertLicensed) —
// sem chave/licença o retorno é { ok:false, code:'no_license' } e
// nenhuma requisição sai da máquina.
// ============================================================
const AI_CONTEXT_MAX_CHARS = 8000;
const AI_MAX_MESSAGES = 20;
const AI_MAX_MESSAGE_CHARS = 4000;
const AI_MAX_TOTAL_CHARS = 12000;
const SYNC_SETTINGS_MAX_BYTES = 60 * 1024;

// Defesa em profundidade no contexto enviado à IA: mesmo que o
// renderer monte um snapshot resumido, o main remove qualquer campo
// pessoal que apareça (hostname, usuário, caminhos, serial, MAC/IP)
// antes de a requisição sair. Só estrutura/dados de hardware passam.
const AI_CONTEXT_DENY_KEY = /^(hostname|host|username|user|userName|home|homeDir|path|paths|serial|serialNumber|mac|macAddress|ip|ipAddress|machineId|deviceId|license|key|token|email|name_of_user)$/i;
function scrubAiContext(value, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 60).map((v) => scrubAiContext(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (AI_CONTEXT_DENY_KEY.test(k)) continue;
      out[String(k).slice(0, 60)] = scrubAiContext(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // Caminho pessoal embutido em texto (C:\Users\..., /home/...) não sai.
    if (/[A-Za-z]:\\Users\\|\/home\/|\/Users\//.test(value)) return '[removido]';
    return value.slice(0, 500);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  return null;
}

function sanitizeAiMessages(raw) {
  if (!Array.isArray(raw)) return null;
  const messages = [];
  let total = 0;
  for (const item of raw.slice(-AI_MAX_MESSAGES)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const content = typeof item.content === 'string' ? item.content.trim().slice(0, AI_MAX_MESSAGE_CHARS) : '';
    if (!content) continue;
    total += content.length;
    if (total > AI_MAX_TOTAL_CHARS) return null;
    messages.push({ role: item.role, content });
  }
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;
  return messages;
}

function sanitizeAiContext(raw) {
  if (raw == null) return undefined;
  const scrubbed = typeof raw === 'string'
    ? (/[A-Za-z]:\\Users\\|\/home\/|\/Users\//.test(raw) ? null : raw.slice(0, AI_CONTEXT_MAX_CHARS))
    : scrubAiContext(raw);
  if (scrubbed == null) return null;
  try {
    if (JSON.stringify(scrubbed).length > AI_CONTEXT_MAX_CHARS) return null;
  } catch { return null; }
  return scrubbed;
}

/** Erro padrão da ponte: code estável + message/error legíveis. */
function accountApiError(code, message, extra = {}) {
  return { ok: false, code, message, error: message, ...extra };
}

/**
 * Chamada autenticada ao backend com a chave guardada no main.
 * Timeout gracioso (AbortController); GET tenta 2x (cold start do
 * Render), POST nunca repete — repetir um chat poderia gastar cota
 * em dobro se o servidor processou e a resposta se perdeu.
 */
async function accountApi(pathname, { method = 'GET', body, timeoutMs = 30000 } = {}) {
  loadLicenseState();
  if (!_licenseKey) {
    return accountApiError('no_license', 'Ative sua licença para usar a IA e a sincronização. A visualização é livre.');
  }
  const denied = assertLicensed();
  if (denied) {
    return accountApiError('no_license', denied.error || 'Licença inativa. Reative para usar a IA e a sincronização.');
  }
  const attempts = method === 'GET' ? 2 : 1;
  let lastNetworkError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(`${API_BASE}${pathname}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          // A chave só existe neste processo — nunca volta ao renderer.
          Authorization: `Bearer ${_licenseKey}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data && data.ok !== false) return data;
      const code = (data && (data.code || data.error)) || `http_${resp.status}`;
      const message = (data && (data.message || data.error)) ||
        (resp.status === 401 || resp.status === 403
          ? 'Licença recusada pelo servidor. Reative sua chave em Autenticação.'
          : `Servidor respondeu HTTP ${resp.status}. Tente novamente em instantes.`);
      // Preserva quota/resetAt/settings do backend (ai_quota, sync_conflict).
      const { ok: _ok, ...rest } = data && typeof data === 'object' ? data : {};
      return accountApiError(code, message, { ...rest, status: resp.status });
    } catch (e) {
      clearTimeout(timer);
      lastNetworkError = e;
      if (attempt < attempts) continue;
      const timedOut = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
      return accountApiError(
        timedOut ? 'timeout' : 'network',
        timedOut
          ? 'O servidor demorou demais para responder (pode estar acordando). Tente de novo em instantes.'
          : 'Sem conexão com o servidor. Verifique a internet e tente de novo.',
      );
    }
  }
  return accountApiError('network', 'Sem conexão com o servidor.', { detail: lastNetworkError && lastNetworkError.message });
}

ipcMain.handle('ai:chat', async (event, payload) => {
  const input = payload && typeof payload === 'object' ? payload : {};
  const messages = sanitizeAiMessages(input.messages);
  if (!messages) {
    return accountApiError('invalid_input', 'Envie ao menos uma mensagem do usuário (histórico curto, até 20 mensagens).');
  }
  const context = sanitizeAiContext(input.context);
  if (input.context != null && context == null) {
    return accountApiError('invalid_input', 'Contexto inválido ou grande demais.');
  }
  return accountApi('/api/ai/chat', {
    method: 'POST', timeoutMs: 60000,
    body: context === undefined ? { messages } : { messages, context },
  });
});

ipcMain.handle('ai:diagnose', async (event, payload) => {
  const input = payload && typeof payload === 'object' ? payload : {};
  const context = sanitizeAiContext(input.context);
  if (context == null || context === undefined) {
    return accountApiError('invalid_input', 'Envie o resumo do PC (context) para o diagnóstico.');
  }
  const question = typeof input.question === 'string' ? input.question.trim().slice(0, AI_MAX_MESSAGE_CHARS) : '';
  return accountApi('/api/ai/diagnose', {
    method: 'POST', timeoutMs: 60000,
    body: question ? { context, question } : { context },
  });
});

ipcMain.handle('ai:status', async () => accountApi('/api/ai/status', { timeoutMs: 30000 }));

ipcMain.handle('sync:get', async () => accountApi('/api/sync/settings', { timeoutMs: 30000 }));

ipcMain.handle('sync:put', async (event, payload) => {
  const input = payload && typeof payload === 'object' ? payload : {};
  const settings = input.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return accountApiError('invalid_input', 'settings deve ser um objeto JSON de preferências.');
  }
  let serialized;
  try { serialized = JSON.stringify(settings); } catch {
    return accountApiError('invalid_input', 'settings não é serializável em JSON.');
  }
  if (Buffer.byteLength(serialized, 'utf8') > SYNC_SETTINGS_MAX_BYTES) {
    return accountApiError('payload_too_large', 'Configurações grandes demais para sincronizar (limite de 60KB).');
  }
  const body = { settings };
  if (typeof input.baseUpdatedAt === 'string' && input.baseUpdatedAt) {
    body.baseUpdatedAt = input.baseUpdatedAt;
  }
  return accountApi('/api/sync/settings', { method: 'PUT', timeoutMs: 30000, body });
});

// Menu (simples; sem autoUpdater obrigatório para não quebrar build)
function createMenu() {
  const template = [
    {
      label: 'Arquivo',
      submenu: [
        { label: 'Sair', role: 'quit' }
      ]
    },
    {
      label: 'Otimizações',
      submenu: [
        { label: 'Aplicar Recomendadas', click: () => mainWindow && mainWindow.webContents.send('menu:apply-recommended') },
        { type: 'separator' },
        { label: 'Restaurar Registro', click: () => mainWindow && mainWindow.webContents.send('menu:restore-registry') }
      ]
    },
    {
      label: 'Ajuda',
      submenu: [
        { label: 'Site Oficial', click: () => shell.openExternal('https://honestboost.com.br') },
        { label: 'Documentação', click: () => shell.openExternal('https://honestboost.com.br/docs') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ==================== App Lifecycle ====================
// AUMID explícito: as notificações (incluindo as do auto-update) só aparecem
// no Windows quando o processo tem um App User Model ID consistente.
if (process.platform === 'win32') app.setAppUserModelId('com.honestboost.desktop');

// Ctrl+Alt+B = Boost (recomendadas) de qualquer lugar. Sem licença, só
// traz a janela para a frente — nunca aplica nada.
function registerBoostShortcut() {
  try {
    const registered = globalShortcut.register('Control+Alt+B', async () => {
      if (assertLicensed()) {
        showMainWindow();
        showNotification('Honest Boost', 'Ative sua licença para usar o Boost (Ctrl+Alt+B).');
        return;
      }
      const r = await applyRecommendedCore(null).catch((e) => ({ ok: false, error: e.message }));
      if (r.ok) {
        showNotification('Honest Boost', `Boost aplicado: ${r.result.applied || 0} otimizações.`);
      } else {
        showNotification('Honest Boost', r.error || 'Falha no Boost.');
      }
    });
    if (!registered) console.warn('Atalho Ctrl+Alt+B indisponível (outro app pode estar usando).');
  } catch (e) {
    console.warn('Falha ao registrar atalho global:', e.message);
  }
}

// Ctrl+Alt+M = play/pause da mídia local (SMTC/tecla multimídia).
// Sem licença: é o player do próprio usuário.
function registerMediaShortcut() {
  try {
    const registered = globalShortcut.register('Control+Alt+M', async () => {
      const r = await mediaControl.control('toggle').catch(() => ({ ok: false }));
      if (r.ok) _mediaPausedByApp = null;
    });
    if (!registered) console.warn('Atalho Ctrl+Alt+M indisponível (outro app pode estar usando).');
  } catch (e) {
    console.warn('Falha ao registrar atalho de mídia:', e.message);
  }
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  createWindow();
  createMenu();
  try { createTray(); } catch {}
  try {
    // Game Booster altera prioridade de processos: só sobe com licença
    // válida e se o usuário não desligou (games:set-enabled persiste).
    if ((!assertLicensed() && loadGameConfig().enabled) || loadMediaSettings().autoPauseOnGame) startGameWatcher();
  } catch {}
  try { registerBoostShortcut(); } catch {}
  try { registerMediaShortcut(); } catch {}
  try { checkScheduledCleanOnBoot(); } catch {}
  try { wireUpdater(); } catch {}
  // Pré-aquece os scans das abas em segundo plano, escalonado: quando o
  // usuário trocar de aba, o dado já está em cache (sem "ESCANEANDO…").
  // Começa depois da abertura para não competir com o primeiro paint.
  if (isWindows()) {
    const warm = [
      () => scanCache.cached('catalog:list', 45000, () => recommendationEngine.getCatalog()),
      () => debloater.scanBloatware(),
      () => defender.getDefenderStatus(),
      () => servicesManager.listServices(),
      () => diskHealth.getDiskHealth(),
      () => gpuMsi.getGpuMsiStatus(),
      () => diskHealth.getGpuDriverInfo(),
    ];
    warm.forEach((fn, i) => {
      setTimeout(() => { try { Promise.resolve(fn()).catch(() => {}); } catch {} }, 4000 + i * 2500);
    });
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Sair pelo menu (role quit), pela bandeja ou pelo SO: marca isQuitting
// ANTES de fechar janelas, senão o handler de close esconderia a janela
// na bandeja e o app nunca fecharia de verdade.
app.on('before-quit', () => {
  isQuitting = true;
  try { if (tray) { tray.destroy(); tray = null; } } catch {}
  try { globalShortcut.unregisterAll(); } catch {}
  try { gameWatcher.stopWatcher(); } catch {}
  try { mediaControl.shutdown(); } catch {}
  if (_miniTimer) { clearInterval(_miniTimer); _miniTimer = null; }
});

app.on('window-all-closed', () => {
  // Com bandeja ativa e sem intenção de sair, o app continua vivo na
  // bandeja (a janela principal normalmente só esconde; isto cobre o
  // caso de ela ser destruída com a mini aberta/fechada depois).
  if (!isQuitting && tray) return;
  if (process.platform !== 'darwin') app.quit();
});

// ==================== Rede de segurança ====================
// Um erro não tratado no processo principal fecha o app inteiro. Exemplo real:
// a coleta em background do monitor chama execFile e, quando o spawn é negado
// pelo SO (EPERM, antivírus, política), o erro sobe como exceção não capturada
// e derruba o Honest Boost. Um otimizador que fecha sozinho no meio de uma
// alteração é pior que um que reporta falha.
process.on('uncaughtException', (err) => {
  console.error('✗ Exceção não tratada (o app continua rodando):', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('✗ Promise rejeitada sem tratamento:', reason && reason.stack ? reason.stack : reason);
});

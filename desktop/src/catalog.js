/**
 * desktop/src/catalog.js — Catálogo de Otimizações VALIDADAS
 *
 * Baseado na auditoria das dicas do canal Leozito (03/2025 – 09/2026):
 *   - RECOMMENDED (16): efeito real comprovado.
 *   - OPTIONAL (17): efeito real, porém pequeno ou dependente de teste/hardware.
 *
 * Cada receita pode ser:
 *   kind: 'apply'  -> o app executa a mudança (registro/comando/serviço).
 *   kind: 'guide'  -> mudança externa (BIOS, ferramenta, jogo); o app mostra o passo a passo.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { app } = require('electron');
const { regAdd, regQuery, restorePaths } = require('./registry');

const SYS32 = (name) =>
  path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);

const SYSTEM32 = SYS32('');
const POWERCFG = path.join(SYSTEM32, 'powercfg.exe');
const SC = path.join(SYSTEM32, 'sc.exe');
const SFC = path.join(SYSTEM32, 'sfc.exe');
const DISMEXE = path.join(SYSTEM32, 'Dism.exe');
const IPCONFIG = path.join(SYSTEM32, 'ipconfig.exe');
const BCDEDIT = path.join(SYSTEM32, 'bcdedit.exe');
const POWERSHELL = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'
);

const GAMES_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games';
const SYSPROFILE_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile';
const PACKAGES_DIR = path.join(SYSTEM32, '..', 'servicing', 'Packages');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function run(exe, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, {
      windowsHide: true,
      timeout: opts.timeout || 180000,
      maxBuffer: 8 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, code: err.code, signal: err.signal, stdout: stdout || '', stderr: stderr || err.message });
      else resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function ps(script, opts) {
  return run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], opts);
}

async function regHex(key, name) {
  try {
    const out = await regQuery(key, name);
    const hexMatch = out.match(/0x([0-9a-f]+)/i);
    if (hexMatch) return parseInt(hexMatch[1], 16);
    const decMatch = out.match(/REG_DWORD\s+(\d+)/i);
    if (decMatch) return parseInt(decMatch[1], 10);
    const bareMatch = out.match(/\b(\d{1,10})\s*$/m);
    if (bareMatch) return parseInt(bareMatch[1], 10);
    return null;
  } catch {
    return null;
  }
}

async function regStr(key, name) {
  try {
    const out = await regQuery(key, name);
    const m = out.match(/REG_\w+\s+(.*)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Estado persistente das receitas (snapshots fora do registro)
// ---------------------------------------------------------------------------
function stateFile(name) {
  return path.join(app.getPath('userData'), name);
}

async function readStateJson(name) {
  try {
    return JSON.parse(await fs.promises.readFile(stateFile(name), 'utf8'));
  } catch {
    return null;
  }
}

async function writeStateJson(name, data) {
  try {
    await fs.promises.writeFile(stateFile(name), JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function deleteStateJson(name) {
  try { await fs.promises.unlink(stateFile(name)); } catch {}
}

// ---------------------------------------------------------------------------
// Serviços do Windows
//
// A saída do sc.exe é LOCALIZADA: em pt-BR os rótulos são ESTADO e
// TIPO_DE_INICIO (os valores RUNNING/STOPPED/DISABLED continuam em inglês).
// O regex antigo só aceitava STATE, então em Windows pt-BR nenhum serviço era
// detectado: status sempre "indisponível" e services-safe-disable não
// desativava nada (mas reportava sucesso). Validado no PC do usuário
// (Windows 11 25H2 pt-BR, 2026-12-18).
// ---------------------------------------------------------------------------
function parseScState(stdout) {
  const m = String(stdout || '').match(/(?:STATE|ESTADO)\s*:\s*\d+\s+([A-Z_]+)/i);
  return m ? m[1].toUpperCase() : null;
}

const SC_START_TYPES = { 0: 'boot', 1: 'system', 2: 'auto', 3: 'demand', 4: 'disabled' };

function parseScStartType(stdout) {
  const m = String(stdout || '').match(/(?:START_TYPE|TIPO_DE_INICIO)\s*:\s*(\d+)\s+\w+(\s+\(DELAYED\))?/i);
  if (!m) return null;
  if (m[1] === '2' && m[2]) return 'delayed-auto';
  return SC_START_TYPES[m[1]] || null;
}

async function scState(name) {
  const r = await run(SC, ['query', name]);
  return r.ok ? parseScState(r.stdout) : null;
}

// Tipo de início atual ('auto'|'delayed-auto'|'demand'|'disabled'|...),
// ou null se o serviço não existe nesta edição do Windows.
async function scStartType(name) {
  const r = await run(SC, ['qc', name]);
  return r.ok ? parseScStartType(r.stdout) : null;
}

// Snapshot do tipo de início anterior (primeira captura vence, igual ao
// snapshot de registro): sem isso o revert chutava um padrão que nem sempre
// era o original — ex.: RemoteRegistry/RemoteAccess nascem Disabled e o
// revert antigo os deixava em Manual (mais expostos que o original).
const SERVICES_SNAPSHOT = 'services-snapshot.json';

async function captureServiceStart(name) {
  const snap = (await readStateJson(SERVICES_SNAPSHOT)) || {};
  if (snap[name]) return snap[name];
  const current = await scStartType(name);
  if (!current) return null;
  snap[name] = current;
  await writeStateJson(SERVICES_SNAPSHOT, snap);
  return current;
}

async function popServiceStart(name) {
  const snap = (await readStateJson(SERVICES_SNAPSHOT)) || {};
  const saved = snap[name] || null;
  if (saved) {
    delete snap[name];
    if (Object.keys(snap).length) await writeStateJson(SERVICES_SNAPSHOT, snap);
    else await deleteStateJson(SERVICES_SNAPSHOT);
  }
  return saved;
}

// Desativa de verdade e CONFERE o resultado: serviço protegido/recusado pelo
// sc config não pode virar "sucesso" silencioso.
async function disableService(name) {
  const before = await captureServiceStart(name);
  if (!before) return { name, ok: true, existed: false };
  // run() nunca rejeita: resolve com { ok:false } quando o comando falha.
  await run(SYS32('net.exe'), ['stop', name, '/y']);
  const cfg = await run(SC, ['config', name, 'start=', 'disabled']);
  const after = await scStartType(name);
  return { name, ok: cfg.ok && after === 'disabled', existed: true, before, after };
}

async function enableService(name, fallbackStartType = 'demand', startNow = false) {
  const exists = await scStartType(name);
  if (!exists) return { name, ok: true, existed: false };
  const saved = await popServiceStart(name);
  const startType = saved || fallbackStartType;
  const cfg = await run(SC, ['config', name, 'start=', startType]);
  if (startNow && cfg.ok) await run(SYS32('net.exe'), ['start', name]);
  return { name, ok: cfg.ok, existed: true, startType };
}

// Status honesto de um conjunto de serviços: "parado" NÃO é "desativado"
// (RemoteRegistry, PhoneSvc, SCardSvr e RemoteAccess já nascem parados no
// Windows 11 — o status antigo marcava APPLIED num PC recém-instalado).
async function servicesStatus(names) {
  const infos = [];
  for (const name of names) {
    infos.push({ name, startType: await scStartType(name) });
  }
  const existing = infos.filter((i) => i.startType);
  if (!existing.length) {
    return { level: 'NA', label: 'N/A', detail: 'Serviço indisponível nesta edição do Windows.' };
  }
  const disabled = existing.filter((i) => i.startType === 'disabled');
  const detail = existing.map((i) => `${i.name}: ${i.startType}`).join(' · ');
  if (disabled.length === existing.length) return { level: 'APPLIED', label: 'Aplicado', detail };
  if (disabled.length) return { level: 'PARTIAL', label: 'Parcial', detail };
  return { level: 'OFF', label: 'Não aplicado', detail };
}

// ---------------------------------------------------------------------------
// winget — IDs conferidos no PC do usuário (2026-12-18):
//   SpaceSniffer = UderzoSoftware.SpaceSniffer (JeroenK.SpaceSniffer NÃO existe)
//   Process Lasso = BitSum.ProcessLasso (Bitsum.* com -e NÃO encontra)
//   VC++ AIO = abbodi1406.vcredist (TechPowerUp.VisualCppRedistAIO NÃO existe)
// ---------------------------------------------------------------------------
// Um único `winget list` responde por todos os ids (antes: um spawn de
// winget por ferramenta, até 90s de timeout cada, em série no catálogo).
// Cache de 10min + dedupe; install/uninstall invalidam.
let _wingetListCache = null; // { at, ids:Set<string> }
let _wingetListInFlight = null;

async function _wingetInstalledIds() {
  if (_wingetListCache && Date.now() - _wingetListCache.at < 10 * 60 * 1000) {
    return _wingetListCache.ids;
  }
  if (_wingetListInFlight) return _wingetListInFlight;
  _wingetListInFlight = (async () => {
    const r = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
      'winget list --accept-source-agreements --disable-interactivity'], { timeout: 30000 });
    const ids = new Set();
    if (r.stdout) {
      for (const token of r.stdout.split(/\s+/)) {
        if (/^[A-Za-z0-9][\w.-]*\.[\w.-]+$/.test(token)) ids.add(token.toLowerCase());
      }
    }
    // Só cacheia leitura que respondeu; falha tenta de novo na próxima.
    if (r.ok || ids.size) _wingetListCache = { at: Date.now(), ids };
    return ids;
  })().finally(() => { _wingetListInFlight = null; });
  return _wingetListInFlight;
}

async function wingetInstalled(id) {
  const ids = await _wingetInstalledIds();
  return ids.has(String(id).toLowerCase());
}

async function wingetInstall(id) {
  _wingetListCache = null;
  const r = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
    `winget install -e --id ${id} --silent --disable-interactivity --accept-source-agreements --accept-package-agreements`],
    { timeout: 600000 });
  // "já instalado" é sucesso: a mensagem é localizada e o código de saída
  // específico é -1978335189 (nenhuma atualização aplicável).
  const already = /already installed|já está instalado|ja esta instalado/i.test(r.stdout + r.stderr)
    || r.code === -1978335189;
  return { ok: r.ok || already, already, stdout: r.stdout, stderr: r.stderr };
}

async function wingetUninstall(id) {
  _wingetListCache = null;
  const r = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
    `winget uninstall -e --id ${id} --silent --disable-interactivity --accept-source-agreements`],
    { timeout: 300000 });
  return { ok: r.ok, stdout: r.stdout, stderr: r.stderr };
}

// Monta pares {path,name} para restorePaths a partir de listas simples
const RP = (pathName, ...names) => names.map((name) => ({ path: pathName, name }));

// ---------------------------------------------------------------------------
// Snapshot do plano de energia ativo
//
// powercfg não tem snapshot como o registro, e o revert antigo caía sempre no
// plano "Equilibrado" — quem estava em Alto Desempenho era rebaixado. Guardamos
// o GUID do plano ativo antes de trocar para poder devolver exatamente o estado
// anterior.
// ---------------------------------------------------------------------------
const BALANCED_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';
const ULTIMATE_TEMPLATE_GUID = 'e9a42b02-d5df-448d-aa00-03f14749eb61';
const POWERPLAN_SNAPSHOT = 'powerplan-snapshot.json';

// A saída do powercfg é LOCALIZADA ("GUID do Esquema de Energia: ... (Nome)"
// em pt-BR). Os regexes antigos exigiam "Power Scheme GUID:", então em
// Windows pt-BR: (1) o snapshot do plano anterior nunca era salvo e o revert
// rebaixava o usuário para Equilibrado; (2) o GUID do esquema duplicado não
// era lido, o /setactive apontava para o GUID-modelo (inexistente) e o plano
// NUNCA era ativado — mas cada Aplicar criava um esquema órfão novo. O PC do
// usuário acumulou ~50 esquemas "Desempenho Máximo" assim (2026-12-18).
// Os parsers abaixo leem GUID + nome entre parênteses, sem depender do idioma.
function parsePowerSchemes(stdout) {
  const schemes = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = line.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*\(([^)]*)\)\s*(\*)?/i);
    if (m) schemes.push({ guid: m[1].toLowerCase(), name: m[2].trim(), active: !!m[3] });
  }
  return schemes;
}

function isUltimateScheme(scheme) {
  return !!scheme && /ultimate|desempenho\s+(máximo|maximo|final)/i.test(scheme.name);
}

async function listPowerSchemes() {
  const r = await run(POWERCFG, ['/list']);
  return r.ok ? parsePowerSchemes(r.stdout) : [];
}

async function readActiveScheme() {
  const r = await run(POWERCFG, ['/getactivescheme']);
  const schemes = parsePowerSchemes(r.stdout);
  return schemes[0] || null;
}

async function savePowerPlanSnapshot(activeGuid) {
  // Não sobrescreve um snapshot existente: se o usuário clicar em Aplicar
  // duas vezes, o segundo clique gravaria o próprio plano de desempenho e o
  // revert devolveria o plano errado. O snapshot é apagado no revert, então
  // um ciclo aplicar→reverter→aplicar captura o plano certo de novo.
  if (await readStateJson(POWERPLAN_SNAPSHOT)) return;
  if (!activeGuid) return;
  await writeStateJson(POWERPLAN_SNAPSHOT, { guid: activeGuid, createdAt: new Date().toISOString() });
}

// ---------------------------------------------------------------------------
// Pacotes de Group Policy (gpedit.msc no Windows Home)
//
// /PackagePath exige o .mum real. O nome segue o padrão do DISM:
//   <base>~<token>~<arch>~<idioma>~<versão>.mum
// Ex.: Microsoft-Windows-GroupPolicy-ClientTools-Package~31bf3856ad364e35~
//      amd64~pt-BR~10.0.26100.9168.mum
// A versão é o ÚLTIMO campo e o idioma pode ser vazio (pacote neutro, `~~`).
// ---------------------------------------------------------------------------
function compareVersionParts(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Interpreta um nome de pacote do DISM.
 * @returns {{version: string, locale: string}|null} null se não for do pacote pedido.
 */
function parsePackageName(fileName, base) {
  if (!fileName || !fileName.toLowerCase().endsWith('.mum')) return null;
  if (!fileName.toLowerCase().startsWith(base.toLowerCase() + '~')) return null;
  const fields = fileName.slice(0, -4).split('~'); // remove ".mum"
  const version = fields[fields.length - 1];
  // Versão do Windows: começa com dígito e usa pontos (ex.: 10.0.26100.9168).
  if (!/^\d+(\.\d+)*$/.test(version)) return null;
  const locale = fields[fields.length - 2] || '';
  return { version, locale };
}

/**
 * Escolhe o .mum a instalar entre os candidatos.
 * Prioridade: maior versão; em empate, o pacote neutro de idioma (`~~`).
 */
async function findPackageMum(base) {
  let entries;
  try {
    entries = await fs.promises.readdir(PACKAGES_DIR);
  } catch {
    return null;
  }
  let best = null;
  for (const entry of entries) {
    const info = parsePackageName(entry, base);
    if (!info) continue;
    const better =
      !best ||
      compareVersionParts(info.version, best.version) > 0 ||
      (compareVersionParts(info.version, best.version) === 0 && !info.locale && best.locale);
    if (better) best = { ...info, path: path.join(PACKAGES_DIR, entry) };
  }
  return best ? best.path : null;
}

// Todos os .mum relevantes de um pacote: maior versão POR IDIOMA (neutro,
// pt-BR, en-US...). Instalar só o neutro — como fazia a versão anterior —
// pode não bastar no Windows Home: os scripts conhecidos instalam também os
// pacotes de idioma e as variantes WOW64.
async function findPackageMums(base) {
  let entries;
  try {
    entries = await fs.promises.readdir(PACKAGES_DIR);
  } catch {
    return [];
  }
  const byLocale = new Map();
  for (const entry of entries) {
    const info = parsePackageName(entry, base);
    if (!info) continue;
    const prev = byLocale.get(info.locale);
    if (!prev || compareVersionParts(info.version, prev.version) > 0) {
      byLocale.set(info.locale, { ...info, path: path.join(PACKAGES_DIR, entry) });
    }
  }
  return [...byLocale.values()].map((i) => i.path);
}

const GPEDIT_ALL_PACKAGES = [
  'Microsoft-Windows-GroupPolicy-ClientTools-Package',
  'Microsoft-Windows-GroupPolicy-ClientExtensions-Package',
  'Microsoft-Windows-GroupPolicy-ClientTools-WOW64-Package',
  'Microsoft-Windows-GroupPolicy-ClientExtensions-WOW64-Package'
];

// Edições que já trazem gpedit.msc de fábrica. Nelas o apply é desnecessário
// e o revert antigo REMOVIA os pacotes legítimos de Group Policy.
async function windowsEditionId() {
  return regStr('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'EditionID');
}

function editionHasGpedit(editionId) {
  return /professional|enterprise|education|server/i.test(String(editionId || ''));
}

function gpeditMscExists() {
  try {
    return fs.existsSync(path.join(SYSTEM32, 'gpedit.msc'));
  } catch {
    return false;
  }
}

// DISM também é localizado: "Estado : Habilitado/Desabilitado" em pt-BR.
// O parser antigo só aceitava "State : Disabled" → status sempre errado.
function parseDismFeatureState(stdout) {
  const m = String(stdout || '').match(/(?:State|Estado)\s*:\s*(.+)$/m);
  if (!m) return null;
  const raw = m[1].trim();
  if (/disabled|desabilitado/i.test(raw)) return 'disabled';
  if (/enabled|habilitado/i.test(raw)) return 'enabled';
  return raw;
}

// ---------------------------------------------------------------------------
// Steam — launch options de verdade ficam no localconfig.vdf do usuário,
// NÃO no registro. O valor HKCU\...\Steam\Apps\730\LaunchOptions que a
// receita antiga escrevia é ignorado pelo Steam (conferido no PC do usuário:
// registro com as opções, localconfig.vdf com LaunchOptions vazio).
// ---------------------------------------------------------------------------
function vdfUnescape(s) {
  return String(s).replace(/\\(.)/g, '$1');
}

function vdfEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// Localiza o bloco "apps" → "<appid>" e devolve [início, fim] do conteúdo
// entre as chaves do bloco do app, ou null.
function vdfAppBlockSpan(content, appId) {
  const appsMatch = content.match(/"apps"\s*\{/i);
  if (!appsMatch) return null;
  const appsOpen = appsMatch.index + appsMatch[0].length - 1;
  let appsDepth = 0;
  let appsEnd = content.length;
  for (let j = appsOpen; j < content.length; j++) {
    if (content[j] === '{') appsDepth++;
    else if (content[j] === '}') {
      appsDepth--;
      if (appsDepth === 0) { appsEnd = j; break; }
    }
  }
  // Procura "<appid>" { SOMENTE dentro do bloco apps.
  const appRe = new RegExp(`"${appId}"\\s*\\{`);
  const rest = content.slice(appsOpen + 1, appsEnd);
  const appMatch = rest.match(appRe);
  if (!appMatch) return null;
  const openBrace = appsOpen + 1 + appMatch.index + appMatch[0].length - 1;
  let depth = 0;
  for (let j = openBrace; j < content.length; j++) {
    if (content[j] === '{') depth++;
    else if (content[j] === '}') {
      depth--;
      if (depth === 0) return [openBrace + 1, j];
    }
  }
  return null;
}

function vdfGetLaunchOptions(content, appId) {
  const span = vdfAppBlockSpan(content, appId);
  if (!span) return null;
  const block = content.slice(span[0], span[1]);
  const m = block.match(/"LaunchOptions"\s+"((?:\\.|[^"\\])*)"/i);
  return m ? vdfUnescape(m[1]) : null;
}

// Devolve o conteúdo com LaunchOptions definido (cria o bloco do app se
// preciso), ou null se a estrutura do VDF não foi reconhecida.
function vdfSetLaunchOptions(content, appId, value) {
  const span = vdfAppBlockSpan(content, appId);
  if (!span) return null;
  const block = content.slice(span[0], span[1]);
  const line = `"LaunchOptions"\t\t"${vdfEscape(value)}"`;
  let newBlock;
  if (/"LaunchOptions"\s+"(?:\\.|[^"\\])*"/i.test(block)) {
    newBlock = block.replace(/"LaunchOptions"\s+"(?:\\.|[^"\\])*"/i, line);
  } else {
    newBlock = block.replace(/\s*$/, `\n\t\t\t\t\t${line}\n\t\t\t\t`);
  }
  return content.slice(0, span[0]) + newBlock + content.slice(span[1]);
}

async function steamLocalConfigFiles() {
  const steamPath = await regStr('HKCU\\Software\\Valve\\Steam', 'SteamPath');
  if (!steamPath) return [];
  // SteamPath vem com barras normais ("c:/program files (x86)/steam");
  // path.join do Windows aceita os dois separadores.
  const userdata = path.join(steamPath, 'userdata');
  let dirs = [];
  try {
    dirs = await fs.promises.readdir(userdata, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const d of dirs) {
    if (!d.isDirectory() || d.name === '0') continue;
    const file = path.join(userdata, d.name, 'config', 'localconfig.vdf');
    if (fs.existsSync(file)) files.push(file);
  }
  return files;
}

async function isSteamRunning() {
  const r = await run(SYS32('tasklist.exe'), ['/FI', 'IMAGENAME eq steam.exe', '/NH']);
  return r.ok && /steam\.exe/i.test(r.stdout);
}

function guide(id, name, category, summary, steps, links = []) {
  return {
    id, name, tier: null, kind: 'guide', category,
    summary, steps, links,
    admin: false,
    reversible: true,
    risk: 'LOW',
    evidence: 'Aplicação manual/documentada.',
    apply: null,
    status: async () => ({ level: 'MANUAL', label: 'Guia', detail: 'Aplique manualmente seguindo os passos.' })
  };
}

// A chave DedicatedSegmentSize é da Intel (HKLM\SOFTWARE\Intel): GPU
// integrada AMD não lê esse valor, então a condição é só Intel.
function hasIntegratedGpu(system) {
  if (!system || !Array.isArray(system.gpu)) return false;
  return system.gpu.some(g => /intel|iris|uhd graphics/i.test(String(g.name || '')));
}

let recallStatusCache = null;

const PERFBOOST_SNAPSHOT = 'perfboost-snapshot.json';
const CS2_SNAPSHOT = 'cs2-launchoptions-snapshot.json';
const MEMCOMP_SNAPSHOT = 'memory-compression-snapshot.json';

// Índice AC atual do PERFBOOSTMODE via `powercfg /query`: as opções possíveis
// vêm como 000..006 e os índices atuais AC/DC como 0x0000000N (nessa ordem),
// em qualquer idioma. O primeiro hex é o AC.
function parsePerfBoostAc(stdout) {
  const hexes = [...String(stdout || '').matchAll(/0x([0-9a-f]{8})/gi)].map((m) => parseInt(m[1], 16));
  return hexes.length ? hexes[0] : null;
}

async function perfBoostAcValue() {
  const r = await run(POWERCFG, ['/query', 'scheme_current', 'SUB_PROCESSOR', 'PERFBOOSTMODE']);
  return r.ok ? parsePerfBoostAc(r.stdout) : null;
}

// ---------------------------------------------------------------------------
// RECOMMENDED — 16 (funcionam de verdade)
// ---------------------------------------------------------------------------
const RECOMMENDED = [
  {
    id: 'visual-effects',
    name: 'Efeitos visuais — melhor desempenho',
    category: 'Sistema',
    admin: false,
    risk: 'LOW',
    reversible: true,
    evidence: 'Desativa animações e transparência do Windows. Ganho real, porém pequeno — vale em PCs fracos.',
    summary: 'Marca “Melhor desempenho” nas opções visuais (equivalente ao item 1 da auditoria).',
    async apply() {
      await regAdd('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting', 'REG_DWORD', '2');
      return { message: 'Efeitos visuais ajustados para melhor desempenho. Saia e entre na sessão para aplicar por completo.' };
    },
    async revert() {
      const r = await restorePaths(RP('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting'));
      return { message: r.restored ? 'Efeitos visuais restaurados ao original.' : 'Nada a desfazer (valor não foi alterado pelo app).' };
    },
    async status() {
      const v = await regHex('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', 'VisualFXSetting');
      return v === 2
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'VisualFXSetting = 2' }
        : { level: 'OFF', label: 'Não aplicado', detail: v == null ? 'Usando o padrão' : `VisualFXSetting = ${v}` };
    }
  },
  {
    id: 'game-dvr',
    name: 'Desativar Game DVR / Xbox Game Bar',
    category: 'Jogo',
    admin: false,
    risk: 'LOW',
    reversible: true,
    evidence: 'Remove o overhead de gravação em segundo plano que pode causar stuttering (item 14 da auditoria).',
    summary: 'Desliga a captura de tela do Xbox Game Bar (e as otimizações de tela cheia globais, FSEBehaviorMode=2).',
    async apply() {
      await regAdd('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled', 'REG_DWORD', '0');
      await regAdd('HKCU\\System\\GameConfigStore', 'GameDVR_Enabled', 'REG_DWORD', '0');
      await regAdd('HKCU\\System\\GameConfigStore', 'GameDVR_FSEBehaviorMode', 'REG_DWORD', '2');
      await regAdd('HKCU\\System\\GameConfigStore', 'GameDVR_HonorUserFSEBehaviorMode', 'REG_DWORD', '1');
      return { message: 'Game DVR desativado.' };
    },
    async revert() {
      const r = await restorePaths([
        ...RP('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled'),
        ...RP('HKCU\\System\\GameConfigStore', 'GameDVR_Enabled', 'GameDVR_FSEBehaviorMode', 'GameDVR_HonorUserFSEBehaviorMode'),
      ]);
      return { message: r.restored ? 'Game DVR restaurado ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const enabled = await regHex('HKCU\\System\\GameConfigStore', 'GameDVR_Enabled');
      const capture = await regHex('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled');
      if (enabled === 0 && capture === 0) return { level: 'APPLIED', label: 'Aplicado', detail: 'Gravação desligada' };
      if (enabled === 0 || capture === 0) return { level: 'PARTIAL', label: 'Parcial', detail: `GameDVR_Enabled=${enabled ?? 'padrão'} · AppCaptureEnabled=${capture ?? 'padrão'}` };
      return { level: 'OFF', label: 'Não aplicado', detail: 'Game DVR ativo (ou sem valor definido)' };
    }
  },
  {
    id: 'power-plan-ultimate',
    name: 'Plano de energia — Desempenho Final',
    category: 'Energia',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Expoõe e ativa o plano “Desempenho final”. Ajuda em desktops; em notebook apenas consome mais bateria (item 21 da auditoria).',
    summary: 'Cria/ativa o esquema e9a42b02-d5df-448d-aa00-03f14749eb61.',
    async apply() {
      const schemes = await listPowerSchemes();
      const active = schemes.find((sc) => sc.active) || await readActiveScheme();
      if (isUltimateScheme(active)) {
        return { message: `Plano “${active.name}” já está ativo — nada a fazer.` };
      }
      await savePowerPlanSnapshot(active && active.guid);
      // Reaproveita um esquema Ultimate já existente em vez de duplicar de
      // novo a cada clique (era assim que dezenas de cópias se acumulavam).
      let target = schemes.find(isUltimateScheme);
      let createdGuid = null;
      if (!target) {
        const d = await run(POWERCFG, ['-duplicatescheme', ULTIMATE_TEMPLATE_GUID]);
        const created = parsePowerSchemes(d.stdout)[0];
        if (!d.ok || !created) {
          return { ok: false, message: 'Não foi possível criar o plano Desempenho Final (powercfg recusou).' };
        }
        target = created;
        createdGuid = created.guid;
        const snap = (await readStateJson(POWERPLAN_SNAPSHOT)) || {};
        snap.createdGuid = createdGuid;
        await writeStateJson(POWERPLAN_SNAPSHOT, snap);
      }
      const a = await run(POWERCFG, ['/setactive', target.guid]);
      if (!a.ok) return { ok: false, message: 'Esquema criado/encontrado, mas o Windows recusou ativá-lo.' };
      return { message: `Plano “${target.name}” ativado.` };
    },
    async revert() {
      // Devolve o plano que estava ativo antes do apply (salvo no snapshot).
      // Só cai no Equilibrado quando não há snapshot — ex.: o plano foi
      // aplicado por uma versão anterior do app.
      const snap = await readStateJson(POWERPLAN_SNAPSHOT);
      const previous = snap && typeof snap.guid === 'string' ? snap.guid : null;
      const target = previous || BALANCED_GUID;
      const r = await run(POWERCFG, ['/setactive', target]);
      if (!r.ok) {
        return { message: 'Não foi possível restaurar automaticamente — escolha o plano em Opções de Energia.' };
      }
      // Remove o esquema que ESTE app criou (não mexe em esquemas do usuário)
      // e apaga o snapshot para o próximo ciclo capturar o plano certo.
      if (snap && snap.createdGuid && snap.createdGuid !== target) {
        await run(POWERCFG, ['/delete', snap.createdGuid]);
      }
      await deleteStateJson(POWERPLAN_SNAPSHOT);
      return {
        message: previous
          ? 'Plano de energia anterior restaurado.'
          : 'Plano de energia restaurado para Equilibrado (não havia registro do anterior).'
      };
    },
    async status() {
      const active = await readActiveScheme();
      if (!active) return { level: 'OFF', label: 'Não aplicado', detail: 'Esquema padrão' };
      // "Alto desempenho" NÃO é o Desempenho Final: só o Ultimate conta.
      return isUltimateScheme(active)
        ? { level: 'APPLIED', label: 'Aplicado', detail: active.name }
        : { level: 'OFF', label: 'Não aplicado', detail: `Ativo: ${active.name}` };
    }
  },
  {
    id: 'hibernation-off',
    name: 'Desativar hibernação',
    category: 'Energia',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Desliga a hibernação e remove o hiberfil.sys (vários GB liberados). Perca o “início rápido” (item 7 da auditoria).',
    summary: 'powercfg -h off',
    async apply() {
      const r = await run(POWERCFG, ['-h', 'off']);
      if (!r.ok) {
        const st = await this.status();
        if (st.level !== 'APPLIED') return { ok: false, message: 'Não foi possível desativar a hibernação (requer administrador).' };
      }
      return { message: 'Hibernação desativada.' };
    },
    async revert() {
      const r = await run(POWERCFG, ['-h', 'on']);
      return r.ok
        ? { message: 'Hibernação reativada.' }
        : { message: 'Não foi possível reativar — rode powercfg -h on como administrador.' };
    },
    async status() {
      const v = await regHex('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power', 'HibernateEnabled');
      return v === 0
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'Hibernação desligada' }
        : { level: 'OFF', label: 'Não aplicado', detail: v == null ? 'Padrão (não verificável)' : 'Hibernação ainda ativa' };
    }
  },
  {
    id: 'telemetry',
    name: 'Reduzir telemetria da Microsoft',
    category: 'Privacidade',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Para e desabilita DiagTrack/dmwappushservice e define AllowTelemetry=0 (item 35 da auditoria).',
    summary: 'Desativa o serviço de telemetria (Connected User Experiences and Telemetry).',
    async apply() {
      const results = [await disableService('DiagTrack'), await disableService('dmwappushservice')];
      await regAdd('HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', 'AllowTelemetry', 'REG_DWORD', '0');
      await regAdd('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection', 'AllowTelemetry', 'REG_DWORD', '0');
      const failed = results.filter((r) => r.existed && !r.ok).map((r) => r.name);
      if (failed.length) {
        return { ok: false, message: `Políticas aplicadas, mas o Windows recusou desativar: ${failed.join(', ')}.` };
      }
      return { message: 'Telemetria desativada.' };
    },
    async revert() {
      const r = await restorePaths([
        ...RP('HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', 'AllowTelemetry'),
        ...RP('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection', 'AllowTelemetry'),
      ]);
      await enableService('DiagTrack', 'auto', true);
      await enableService('dmwappushservice', 'demand', false);
      return { message: r.restored ? 'Telemetria restaurada (serviços e políticas revertidos).' : 'Serviços restaurados; políticas não haviam sido alteradas pelo app.' };
    },
    async status() {
      return servicesStatus(['DiagTrack', 'dmwappushservice']);
    }
  },
  {
    id: 'flushdns',
    name: 'Limpar cache DNS',
    category: 'Manutenção',
    admin: false,
    reversible: false,
    risk: 'LOW',
    evidence: 'Só tem efeito se o cache DNS estava corrompido; é inofensivo (item 36 da auditoria).',
    summary: 'ipconfig /flushdns — ação pontual, sem estado persistente.',
    async apply() {
      const r = await run(IPCONFIG, ['/flushdns']);
      return r.ok
        ? { message: 'Cache DNS limpo.' }
        : { ok: false, message: 'Não foi possível limpar o cache DNS.' };
    },
    async revert() {
      return { message: 'Ação pontual — não há o que reverter.' };
    },
    async status() {
      return { level: 'NA', label: 'Manutenção', detail: 'Ação pontual — rode novamente quando quiser.' };
    }
  },
  {
    id: 'sfc-dism',
    name: 'Reparar arquivos do sistema (SFC + DISM)',
    category: 'Manutenção',
    admin: true,
    reversible: false,
    slow: true, // até ~30min — fora do 1-clique; rode individualmente
    risk: 'LOW',
    evidence: 'Reparo real de arquivos corrompidos. Útil quando o PC já apresenta erros (item 33 da auditoria).',
    summary: 'DISM /Online /Cleanup-Image /RestoreHealth e depois sfc /scannow. Pode demorar vários minutos.',
    async apply() {
      // Ordem recomendada pela Microsoft: DISM repara a imagem primeiro,
      // depois o SFC usa essa imagem para reparar os arquivos.
      const dism = await run(DISMEXE, ['/Online', '/Cleanup-Image', '/RestoreHealth'], { timeout: 900000 });
      const sfc = await run(SFC, ['/scannow'], { timeout: 900000 });
      const notes = [
        dism.ok ? 'DISM concluído.' : `DISM: ${(dism.stderr || dism.stdout).slice(0, 200)}`,
        sfc.ok ? 'SFC concluído.' : `SFC: ${(sfc.stderr || sfc.stdout).slice(0, 200)}`
      ];
      return { ok: dism.ok && sfc.ok, message: notes.join(' ') };
    },
    async revert() {
      return { message: 'Reparo de arquivos — não há o que reverter.' };
    },
    async status() {
      return { level: 'NA', label: 'Manutenção', detail: 'Executa sob demanda (pode levar minutos).' };
    }
  },
  {
    id: 'recall-off',
    name: 'Desativar Recall (IA de captura de tela)',
    category: 'Privacidade',
    admin: true,
    reversible: true,
    risk: 'LOW',
    evidence: 'Desliga o recurso de IA que grava a tela em Windows 11 24H2+ (item 34 da auditoria).',
    summary: 'DISM /Online /Disable-Feature /FeatureName:recall',
    async apply() {
      // execFile não passa por shell: aspas viram parte do argumento e o DISM
      // não encontra o recurso. O nome vai puro. /NoRestart evita o DISM
      // parar pedindo reinicialização (travaria até o timeout).
      const r = await run(DISMEXE, ['/Online', '/Disable-Feature', '/FeatureName:Recall', '/NoRestart'], { timeout: 600000 });
      recallStatusCache = null;
      if (!r.ok) {
        if (/0x800f080c|unknown feature|recurso desconhecido|não.*encontrado/i.test(r.stdout + r.stderr)) {
          return { message: 'Recurso “Recall” não existe nesta versão do Windows — nada a desativar.' };
        }
        return { ok: false, message: 'O DISM recusou desativar o Recall. Verifique em Configurações > Privacidade.' };
      }
      return { message: 'Recall desativado (pode pedir reinicialização para concluir).' };
    },
    async revert() {
      const r = await run(DISMEXE, ['/Online', '/Enable-Feature', '/FeatureName:Recall', '/NoRestart'], { timeout: 600000 });
      recallStatusCache = null;
      return r.ok
        ? { message: 'Recall reativado.' }
        : { message: 'Reversão tentada — se o recurso não existia aqui, nada muda.' };
    },
    async status() {
      // DISM é lento: cache de 60s para a listagem do catálogo não travar.
      if (recallStatusCache && Date.now() - recallStatusCache.at < 60000) return recallStatusCache.value;
      const r = await run(DISMEXE, ['/Online', '/Get-FeatureInfo', '/FeatureName:Recall'], { timeout: 120000 });
      const state = parseDismFeatureState(r.stdout);
      let value;
      if (!r.ok && /0x800f080c|unknown feature|recurso desconhecido/i.test(r.stdout + r.stderr)) {
        value = { level: 'NA', label: 'N/A', detail: 'Recurso não disponível nesta versão.' };
      } else if (state === 'disabled') {
        value = { level: 'APPLIED', label: 'Aplicado', detail: 'Recall desligado' };
      } else if (state === 'enabled') {
        value = { level: 'OFF', label: 'Não aplicado', detail: 'Recall habilitado' };
      } else {
        value = { level: 'OFF', label: 'Não aplicado', detail: 'Não verificado' };
      }
      recallStatusCache = { at: Date.now(), value };
      return value;
    }
  },
  {
    id: 'perfboost-mode',
    name: 'Modo de aumento do processador — Agressivo',
    category: 'Energia',
    admin: true,
    reversible: true,
    risk: 'MEDIUM',
    evidence: 'Re-exibe “modo de aumento do processador” e define Agressivo (item 41 da auditoria).',
    summary: 'powercfg -attributes SUB_PROCESSOR PERFBOOSTMODE -ATTRIB_HIDE + valor Agressivo (AC).',
    async apply() {
      // Guarda o valor AC anterior para o revert devolver o original
      // (antes o revert chutava 1 = Ativado, mesmo se o usuário usava outro).
      const previous = await perfBoostAcValue();
      const snap = await readStateJson(PERFBOOST_SNAPSHOT);
      if (!snap && previous != null) await writeStateJson(PERFBOOST_SNAPSHOT, { ac: previous });
      const unhide = await run(POWERCFG, ['-attributes', 'SUB_PROCESSOR', 'PERFBOOSTMODE', '-ATTRIB_HIDE']);
      const set = await run(POWERCFG, ['/setacvalueindex', 'scheme_current', 'SUB_PROCESSOR', 'PERFBOOSTMODE', '2']);
      await run(POWERCFG, ['/setactive', 'scheme_current']);
      if (!set.ok) return { ok: false, message: 'O Windows recusou alterar o modo de boost (requer administrador e CPU compatível).' };
      return { message: 'Boost do processador configurado como Agressivo (AC).' };
    },
    async revert() {
      const snap = await readStateJson(PERFBOOST_SNAPSHOT);
      const target = snap && Number.isInteger(snap.ac) ? snap.ac : 1;
      const set = await run(POWERCFG, ['/setacvalueindex', 'scheme_current', 'SUB_PROCESSOR', 'PERFBOOSTMODE', String(target)]);
      await run(POWERCFG, ['/setactive', 'scheme_current']);
      if (set.ok) await deleteStateJson(PERFBOOST_SNAPSHOT);
      return { message: `Boost do processador restaurado para o valor anterior (${target}).` };
    },
    async status() {
      // Não existe "powercfg /getacvalueindex" (parâmetro inválido): o valor
      // atual sai do /query, onde os índices atuais AC/DC vêm em hex.
      const v = await perfBoostAcValue();
      if (v == null) return { level: 'OFF', label: 'Não aplicado', detail: 'Padrão (não verificado)' };
      return v === 2
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'Agressivo (2)' }
        : { level: 'OFF', label: 'Não aplicado', detail: `Valor atual: ${v}` };
    }
  },

// ---------- GUIAS convertidos para APPLY real ----------
  {
    id: 'msconfig-cores',
    name: 'Boot — usar todos os núcleos (BCDEdit)',
    category: 'Sistema',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'BCDEdit define numproc para todos os núcleos. Por padrão o Windows já usa todos; isto garante a configuração (item 4 da auditoria).',
    summary: 'bcdedit /set {current} numproc <nº de processadores lógicos>. Revert: bcdedit /deletevalue numproc.',
    async apply() {
      // numproc 0 NÃO é um valor válido/documentado (a receita antiga gravava
      // 0). O equivalente ao msconfig é o número de processadores lógicos.
      const cores = os.cpus().length;
      const r = await run(BCDEDIT, ['/set', '{current}', 'numproc', String(cores)]);
      if (!r.ok) return { ok: false, message: 'O BCDEdit recusou a alteração (requer administrador; Secure Boot pode bloquear).' };
      return { message: `Boot configurado para ${cores} processadores lógicos via BCDEdit. Reinicie.` };
    },
    async revert() {
      const r = await run(BCDEDIT, ['/deletevalue', '{current}', 'numproc']);
      return r.ok
        ? { message: 'Valor numproc removido (volta ao padrão). Reinicie.' }
        : { message: 'Não foi possível remover numproc — pode já estar no padrão.' };
    },
    async status() {
      const r = await run(BCDEDIT, ['/enum', '{current}']);
      const m = r.stdout.match(/numproc\s+(\d+)/i);
      if (!m) return { level: 'OFF', label: 'Não aplicado', detail: 'Padrão do Windows (já usa todos)' };
      return Number(m[1]) === os.cpus().length
        ? { level: 'APPLIED', label: 'Aplicado', detail: `numproc = ${m[1]} (todos os núcleos)` }
        : { level: 'PARTIAL', label: 'Parcial', detail: `numproc = ${m[1]} de ${os.cpus().length} processadores` };
    }
  },
  guide('bios-settings', 'Ajustes de BIOS/hardware — informações',
    'Hardware',
    'Configurações de BIOS (XMP/EXPO, SVM, Above 4G/Re-BAR, Fast Boot) só podem ser feitas na BIOS — o software não acessa. Mostramos o que habilitar.',
    [
      'Reinicie e entre no Setup da BIOS/UEFI (F2, Del ou F10, conforme a placa).',
      'Ative o perfil de memória XMP (Intel) ou EXPO (AMD) para a RAM rodar na frequência anunciada.',
      'Ative SVM/AMD-V ou VT-x/VT-d se você usa virtualização ou emuladores.',
      'Ative Above 4G Decoding e Re-Size BAR se a placa de vídeo suportar.',
      'Ative Fast Boot e salve com F10.'
    ]
  ),
  {
    id: 'spacesniffer',
    name: 'SpaceSniffer — instalar analisador de disco',
    category: 'Ferramentas',
    admin: true,
    risk: 'LOW',
    slow: true, // download winget — fora do 1-clique
    reversible: true,
    evidence: 'Ferramenta portátil para visualizar ocupação de disco. Instala via winget (item 16 da auditoria).',
    summary: 'Instala SpaceSniffer via winget. Remove com "Remover".',
    async apply() {
      const r = await wingetInstall('UderzoSoftware.SpaceSniffer');
      if (!r.ok) return { ok: false, message: 'Instalação via winget falhou; baixe manualmente de https://www.uderzo.it/main_products/space_sniffer/' };
      return { message: r.already ? 'SpaceSniffer já estava instalado.' : 'SpaceSniffer instalado.' };
    },
    async revert() {
      const r = await wingetUninstall('UderzoSoftware.SpaceSniffer');
      return { message: r.ok ? 'SpaceSniffer removido.' : 'Não foi possível remover o SpaceSniffer via winget.' };
    },
    async status() {
      return await wingetInstalled('UderzoSoftware.SpaceSniffer')
        ? { level: 'APPLIED', label: 'Instalado', detail: 'SpaceSniffer presente' }
        : { level: 'OFF', label: 'Não instalado', detail: 'Clique em Aplicar para instalar' };
    }
  },
  {
    id: 'process-lasso',
    name: 'Process Lasso — instalar gerenciador de prioridade',
    category: 'Ferramentas',
    admin: true,
    risk: 'LOW',
    slow: true, // download winget — fora do 1-clique
    reversible: true,
    evidence: 'Gerencia prioridade/afinidade de processos automaticamente. Instala via winget (item 20 da auditoria).',
    summary: 'Instala Process Lasso (Bitsum) via winget.',
    async apply() {
      const r = await wingetInstall('BitSum.ProcessLasso');
      if (!r.ok) return { ok: false, message: 'Instalação via winget falhou; baixe em https://bitsum.com/' };
      return { message: r.already ? 'Process Lasso já estava instalado.' : 'Process Lasso instalado.' };
    },
    async revert() {
      const r = await wingetUninstall('BitSum.ProcessLasso');
      return { message: r.ok ? 'Process Lasso removido.' : 'Não foi possível remover o Process Lasso via winget.' };
    },
    async status() {
      return await wingetInstalled('BitSum.ProcessLasso')
        ? { level: 'APPLIED', label: 'Instalado', detail: 'Process Lasso presente' }
        : { level: 'OFF', label: 'Não instalado', detail: 'Clique em Aplicar para instalar' };
    }
  },
  {
    id: 'runtimes-throttlestop',
    name: 'VC++ Runtimes + DirectX — instalar pacotes essenciais',
    category: 'Ferramentas',
    admin: true,
    risk: 'LOW',
    slow: true, // downloads winget — fora do 1-clique
    reversible: false,
    evidence: 'Visual C++ Runtimes e DirectX End-User Runtime são pré-requisitos reais para jogos. Instala via winget (item 37 da auditoria).',
    summary: 'Instala todos os VC++ Runtimes (abbodi1406.vcredist) e DirectX via winget.',
    async apply() {
      const vc = await wingetInstall('abbodi1406.vcredist');
      const dx = await wingetInstall('Microsoft.DirectX');
      const notes = [
        vc.ok ? 'VC++ Runtimes OK' : 'VC++ Runtimes falhou',
        dx.ok ? 'DirectX OK' : 'DirectX falhou'
      ];
      return { ok: vc.ok && dx.ok, message: notes.join(' | ') };
    },
    async revert() {
      return { message: 'Runtimes são pré-requisitos de jogos — não são removidos pelo app.' };
    },
    async status() {
      const hasVC = await wingetInstalled('abbodi1406.vcredist');
      const hasDX = await wingetInstalled('Microsoft.DirectX');
      if (hasVC && hasDX) return { level: 'APPLIED', label: 'Instalado', detail: 'VC++ Runtimes + DirectX presentes' };
      if (hasVC || hasDX) return { level: 'PARTIAL', label: 'Parcial', detail: `VC++: ${hasVC ? 'OK' : 'faltando'} | DirectX: ${hasDX ? 'OK' : 'faltando'}` };
      return { level: 'OFF', label: 'Não instalado', detail: 'Clique em Aplicar para instalar' };
    }
  },
  {
    id: 'gpedit-enable',
    name: 'Ativar gpedit.msc (Windows Home) via DISM',
    category: 'Sistema',
    admin: true,
    risk: 'LOW',
    slow: true, // DISM minutos — fora do 1-clique
    reversible: true,
    evidence: 'Adiciona pacotes de Group Policy ao Windows Home via DISM (item 40 da auditoria).',
    summary: 'Instala pacotes Microsoft-Windows-GroupPolicy via DISM. Revert remove os pacotes.',
    async apply() {
      const edition = await windowsEditionId();
      if (editionHasGpedit(edition) || gpeditMscExists()) {
        return { message: `O gpedit.msc já está disponível nesta edição (${edition || 'Windows'}) — nada a instalar.` };
      }
      const results = [];
      for (const base of GPEDIT_ALL_PACKAGES) {
        // O DISM não expande curingas em /PackagePath: é preciso o caminho de
        // um arquivo .mum real. Instalamos a maior versão de cada idioma
        // (neutro + pt-BR/en-US) e as variantes WOW64, como os scripts
        // conhecidos — só o pacote neutro pode não bastar no Home.
        const mums = await findPackageMums(base);
        if (!mums.length) {
          results.push(`${base}: não encontrado em servicing\\Packages`);
          continue;
        }
        let okCount = 0;
        for (const mum of mums) {
          const r = await run(DISMEXE, ['/Online', '/Add-Package', `/PackagePath:${mum}`, '/NoRestart'], { timeout: 600000 });
          if (r.ok) okCount++;
        }
        results.push(`${base}: ${okCount}/${mums.length} pacotes`);
      }
      const available = gpeditMscExists();
      return {
        ok: available,
        message: available
          ? `gpedit.msc ativado. ${results.join(' | ')}`
          : `O DISM não concluiu a ativação do gpedit.msc. ${results.join(' | ')}`
      };
    },
    async revert() {
      const edition = await windowsEditionId();
      if (editionHasGpedit(edition)) {
        // NUNCA remover os pacotes legítimos de um Pro/Enterprise.
        return { message: `Edição ${edition} já traz o gpedit.msc de fábrica — nada a remover.` };
      }
      const list = await run(DISMEXE, ['/Online', '/Get-Packages'], { timeout: 300000 });
      // Nome real do pacote inclui a versão — usar só o nome-base não remove nada.
      const installed = (list.stdout.match(/Microsoft-Windows-GroupPolicy-[^\s:]+/gi) || [])
        .map((n) => n.trim())
        .filter((n, i, arr) => arr.indexOf(n) === i);
      if (!installed.length) {
        return { message: 'Nenhum pacote de Group Policy instalado — nada a remover.' };
      }
      const removed = [];
      for (const name of installed) {
        const r = await run(DISMEXE, ['/Online', '/Remove-Package', `/PackageName:${name}`, '/NoRestart'], { timeout: 600000 });
        removed.push(r.ok ? name : `${name}: falhou`);
      }
      return { message: `Pacotes de Group Policy removidos: ${removed.join(', ')}.` };
    },
    async status() {
      // Checar o arquivo é instantâneo; o Get-Packages antigo levava dezenas
      // de segundos a cada abertura do catálogo.
      if (gpeditMscExists()) {
        return { level: 'APPLIED', label: 'Disponível', detail: 'gpedit.msc presente' };
      }
      const edition = await windowsEditionId();
      return { level: 'OFF', label: 'Não disponível', detail: `Edição ${edition || 'desconhecida'} — execute Aplicar para instalar via DISM` };
    }
  },
  {
    id: 'cs2-cvars',
    name: 'CS2 — opções de inicialização otimizadas (Steam)',
    category: 'Jogo',
    admin: false,
    risk: 'LOW',
    reversible: true,
    evidence: 'Define launch options do CS2 no localconfig.vdf do Steam (o registro é ignorado pelo Steam): -high -novid -nojoy -fullscreen +fps_max 0 +cl_allow_animated_avatars 0 +battery_saver 0 +engine_low_latency_sleep_after_client_tick 1 +r_drawtracers_firstperson 0 (item 45 da auditoria).',
    summary: 'Escreve launch options no localconfig.vdf do Steam para CS2 (appid 730). Feche o Steam antes de aplicar.',
    async apply() {
      const opts = '-high -novid -nojoy -fullscreen +fps_max 0 +cl_allow_animated_avatars 0 +battery_saver 0 +engine_low_latency_sleep_after_client_tick 1 +r_drawtracers_firstperson 0';
      // Com o Steam aberto ele sobrescreve o localconfig.vdf ao sair e a
      // alteração se perde — melhor recusar com instrução clara.
      if (await isSteamRunning()) {
        return { ok: false, message: 'Feche o Steam antes de aplicar (ele sobrescreve as launch options ao sair).' };
      }
      const files = await steamLocalConfigFiles();
      if (!files.length) {
        return { ok: false, message: 'Steam não encontrado (sem localconfig.vdf) — abra o Steam uma vez e tente de novo.' };
      }
      const snapshot = (await readStateJson(CS2_SNAPSHOT)) || {};
      let changed = 0;
      for (const file of files) {
        const content = await fs.promises.readFile(file, 'utf8');
        const previous = vdfGetLaunchOptions(content, '730');
        if (previous == null && !vdfAppBlockSpan(content, '730')) continue; // CS2 nunca aberto nesta conta
        if (!(file in snapshot)) snapshot[file] = previous;
        const updated = vdfSetLaunchOptions(content, '730', opts);
        if (updated && updated !== content) {
          await fs.promises.writeFile(file, updated, 'utf8');
          changed++;
        }
      }
      await writeStateJson(CS2_SNAPSHOT, snapshot);
      if (!changed) {
        return { ok: false, message: 'CS2 não encontrado nas contas do Steam deste PC — abra o jogo uma vez e tente de novo.' };
      }
      return { message: 'Opções de inicialização do CS2 aplicadas no Steam.' };
    },
    async revert() {
      if (await isSteamRunning()) {
        return { message: 'Feche o Steam antes de reverter (ele sobrescreve as launch options ao sair).' };
      }
      const snapshot = await readStateJson(CS2_SNAPSHOT);
      if (!snapshot || !Object.keys(snapshot).length) {
        return { message: 'Nada a desfazer (as launch options não foram alteradas pelo app).' };
      }
      let restored = 0;
      for (const [file, previous] of Object.entries(snapshot)) {
        try {
          const content = await fs.promises.readFile(file, 'utf8');
          const updated = vdfSetLaunchOptions(content, '730', previous || '');
          if (updated) {
            await fs.promises.writeFile(file, updated, 'utf8');
            restored++;
          }
        } catch {}
      }
      await deleteStateJson(CS2_SNAPSHOT);
      return { message: restored ? 'Launch options do CS2 restauradas ao original.' : 'Não foi possível restaurar as launch options.' };
    },
    async status() {
      const files = await steamLocalConfigFiles();
      if (!files.length) return { level: 'NA', label: 'N/A', detail: 'Steam não encontrado neste PC.' };
      for (const file of files) {
        try {
          const content = await fs.promises.readFile(file, 'utf8');
          const v = vdfGetLaunchOptions(content, '730');
          if (v && v.includes('engine_low_latency_sleep_after_client_tick')) {
            return { level: 'APPLIED', label: 'Aplicado', detail: 'Launch options otimizadas ativas' };
          }
          if (v) return { level: 'OFF', label: 'Não aplicado', detail: `Atual: ${v}` };
        } catch {}
      }
      return { level: 'OFF', label: 'Não aplicado', detail: 'Padrão do Steam' };
    }
  }
];

// ---------------------------------------------------------------------------
// OPTIONAL — 17 (condicionais: testar individualmente)
// ---------------------------------------------------------------------------
const OPTIONAL = [
  guide('parkcontrol', 'ParkControl — desempenho máximo',
    'Ferramentas',
    'Ajuda mais em notebooks com throttle; em CPUs modernas o efeito é pequeno (item 2 da auditoria).',
    [
      'Baixe o ParkControl (Bitsum).',
      'Em “Performance profile” selecione Performance.',
      'Clique em “Turn on” e em “Apply”.',
      'Faça o teste e reverta se não notar diferença a favor.'
    ],
    [{ label: 'Baixar ParkControl', url: 'https://bitsum.com/parkcontrol/' }]
  ),
  {
    id: 'services-safe-disable',
    name: 'Serviços desnecessários (conjunto seguro)',
    category: 'Sistema',
    admin: true,
    risk: 'MEDIUM',
    reversible: true,
    evidence: 'Inofensivo na maioria das máquinas; ganho pequeno. Excluídos desta lista: Server, SysMain, Windows Search — que podem quebrar o sistema.',
    summary: 'Desativa: Registro Remoto, Telefonia, Cartão Inteligente e Roteamento & Acesso Remoto.',
    async apply() {
      const targets = ['RemoteRegistry', 'PhoneSvc', 'SCardSvr', 'RemoteAccess'];
      const results = [];
      for (const name of targets) results.push(await disableService(name));
      const applied = results.filter((r) => r.existed && r.ok).map((r) => r.name);
      const failed = results.filter((r) => r.existed && !r.ok).map((r) => r.name);
      if (failed.length) {
        return { ok: false, message: `Desativados: ${applied.join(', ') || 'nenhum'}. Recusados pelo Windows: ${failed.join(', ')}.` };
      }
      return { message: `Desativados: ${applied.join(', ') || 'nenhum serviço encontrado'}.` };
    },
    async revert() {
      // Devolve o tipo de início ORIGINAL de cada serviço (snapshot), não um
      // "Manual" chutado: RemoteRegistry/RemoteAccess nascem Disabled.
      for (const name of ['RemoteRegistry', 'PhoneSvc', 'SCardSvr', 'RemoteAccess']) {
        await enableService(name, 'demand', false);
      }
      return { message: 'Serviços restaurados ao tipo de início original.' };
    },
    async status() {
      return servicesStatus(['RemoteRegistry', 'PhoneSvc', 'SCardSvr', 'RemoteAccess']);
    }
  },
  {
    id: 'games-task-regs',
    name: 'Hardware de jogos — classe Games (GPU 8)',
    category: 'Jogo',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Ramo real do agendador multimídia, mas efeito mínimo/nulo em muitos PCs. Vale teste (item 12 da auditoria).',
    summary: 'GPU=8, PRIORITY=6, SCHEDULING=HIGH, SFIO=HIGH.',
    async apply() {
      await regAdd(GAMES_KEY, 'GPU Priority', 'REG_DWORD', '8');
      await regAdd(GAMES_KEY, 'Priority', 'REG_DWORD', '6');
      await regAdd(GAMES_KEY, 'Scheduling Category', 'REG_SZ', 'High');
      await regAdd(GAMES_KEY, 'SFIO Priority', 'REG_SZ', 'High');
      return { message: 'Classe Games configurada (GPU=8).' };
    },
    async revert() {
      const r = await restorePaths(RP(GAMES_KEY, 'GPU Priority', 'Priority', 'Scheduling Category', 'SFIO Priority'));
      return { message: r.restored ? 'Classe Games restaurada ao original.' : 'Nada a desfazer (não foi alterada pelo app).' };
    },
    async status() {
      const gpu = await regHex(GAMES_KEY, 'GPU Priority');
      const prio = await regHex(GAMES_KEY, 'Priority');
      const sched = await regStr(GAMES_KEY, 'Scheduling Category');
      const sfio = await regStr(GAMES_KEY, 'SFIO Priority');
      const hits = [gpu === 8, prio === 6, sched === 'High', sfio === 'High'].filter(Boolean).length;
      const detail = `GPU=${gpu ?? 'padrão'} · Priority=${prio ?? 'padrão'} · Scheduling=${sched ?? 'padrão'} · SFIO=${sfio ?? 'padrão'}`;
      if (hits === 4) return { level: 'APPLIED', label: 'Aplicado', detail };
      if (hits > 0) return { level: 'PARTIAL', label: 'Parcial', detail };
      return { level: 'OFF', label: 'Não aplicado', detail };
    }
  },
  {
    id: 'system-responsiveness',
    name: 'SystemResponsiveness = 1',
    category: 'Jogo',
    admin: true,
    risk: 'MEDIUM',
    reversible: true,
    evidence: 'Pode favorecer o jogo, mas pode causar travadas de áudio/fundo. Default é 20; reverta em caso de stutter (item 13 da auditoria).',
    summary: 'Reduz o percentual reservado ao sistema em segundo plano.',
    async apply() {
      await regAdd(SYSPROFILE_KEY, 'SystemResponsiveness', 'REG_DWORD', '1');
      return { message: 'SystemResponsiveness = 1. Teste; se travar áudio/fundo, reaplique “Reverter tudo”.' };
    },
    async revert() {
      const r = await restorePaths(RP(SYSPROFILE_KEY, 'SystemResponsiveness'));
      return { message: r.restored ? 'SystemResponsiveness restaurado (padrão 20).' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const v = await regHex(SYSPROFILE_KEY, 'SystemResponsiveness');
      return v === 1
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'SystemResponsiveness = 1' }
        : { level: 'OFF', label: 'Não aplicado', detail: v == null ? 'Default (20)' : `Atual: ${v}` };
    }
  },
  {
    id: 'memory-compression',
    name: 'Desativar Memory Compression',
    category: 'Memória',
    admin: true,
    risk: 'MEDIUM',
    reversible: true,
    evidence: 'Recurso real; só muda resultado em máquinas com pouca RAM. Teste (item 17 da auditoria).',
    summary: 'Disable-MMAgent -mc (revert devolve o estado anterior).',
    async apply() {
      const cur = await currentMemoryCompression();
      if (cur == null) return { ok: false, message: 'Não foi possível verificar o estado da compressão de memória (Get-MMAgent falhou).' };
      // Snapshot do estado anterior (primeira captura vence). A receita antiga
      // ALTERNava o estado: aplicar duas vezes desfazia, e o revert alternava
      // de novo — impossível saber o resultado.
      const snap = await readStateJson(MEMCOMP_SNAPSHOT);
      if (!snap) await writeStateJson(MEMCOMP_SNAPSHOT, { enabled: cur });
      if (!cur) return { message: 'Compressão de memória já estava desativada.' };
      const r = await ps('Disable-MMAgent -mc');
      if (!r.ok) return { ok: false, message: 'O Windows recusou desativar a compressão de memória (requer administrador).' };
      return { message: 'Compressão de memória desativada. Reinicie para aplicar.' };
    },
    async revert() {
      const snap = await readStateJson(MEMCOMP_SNAPSHOT);
      if (!snap) return { message: 'Nada a desfazer (não foi alterado pelo app).' };
      const r = await ps(snap.enabled ? 'Enable-MMAgent -mc' : 'Disable-MMAgent -mc');
      if (r.ok) await deleteStateJson(MEMCOMP_SNAPSHOT);
      return { message: `Compressão de memória restaurada para ${snap.enabled ? 'ligada' : 'desligada'} (estado anterior). Reinicie.` };
    },
    async status() {
      const on = await currentMemoryCompression();
      if (on == null) return { level: 'NA', label: 'N/A', detail: 'Não foi possível verificar (Get-MMAgent).' };
      return on
        ? { level: 'OFF', label: 'Não aplicado', detail: 'Compressão de memória ligada (padrão do Windows)' }
        : { level: 'APPLIED', label: 'Aplicado', detail: 'Compressão de memória desligada' };
    }
  },
  {
    id: 'ndu-disable',
    name: 'Serviço Ndu (medição de dados)',
    category: 'Sistema',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Desligar economiza quase nada; ganho desprezível (item 18 da auditoria).',
    summary: 'sc config Ndu start= disabled',
    async apply() {
      const r = await disableService('Ndu');
      if (r.existed && !r.ok) return { ok: false, message: 'O Windows recusou desativar o Ndu.' };
      return { message: r.existed ? 'Ndu desativado.' : 'Serviço Ndu não existe nesta edição — nada a fazer.' };
    },
    async revert() {
      await enableService('Ndu', 'demand', false);
      return { message: 'Ndu restaurado ao tipo de início original.' };
    },
    async status() {
      return servicesStatus(['Ndu']);
    }
  },
  {
    id: 'igpu-vram',
    name: 'VRAM dedicada para GPU integrada (DedicatedSegmentSize)',
    category: 'Hardware',
    admin: true,
    risk: 'MEDIUM',
    reversible: true,
    evidence: 'Em Intel/AMD modernos o BIOS/UMA domina a alocação; registro muda pouco ou nada (item 19 da auditoria).',
    summary: 'Só com GPU integrada Intel. 512 se tiver 8 GB+ de RAM; senão 128.',
    condition: (system) => hasIntegratedGpu(system),
    async apply() {
      const ramGB = os.totalmem() / 1024 / 1024 / 1024;
      const value = ramGB >= 8 ? 512 : 128;
      await regAdd('HKLM\\SOFTWARE\\Intel', 'DedicatedSegmentSize', 'REG_DWORD', String(value));
      return { message: `DedicatedSegmentSize = ${value} (${ramGB >= 8 ? '8 GB+' : 'menos de 8 GB'} de RAM).` };
    },
    async revert() {
      const r = await restorePaths(RP('HKLM\\SOFTWARE\\Intel', 'DedicatedSegmentSize'));
      return { message: r.restored ? 'VRAM dedicada restaurada ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const v = await regHex('HKLM\\SOFTWARE\\Intel', 'DedicatedSegmentSize');
      return v != null && v > 0
        ? { level: 'APPLIED', label: 'Aplicado', detail: `DedicatedSegmentSize = ${v}` }
        : { level: 'OFF', label: 'Não aplicado', detail: 'Sem valor definido' };
    }
  },
  {
    id: 'mpo-disable',
    name: 'Desativar Multi-Plane Overlay (MPO)',
    category: 'Jogo',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Corrige stutter/flicker em alguns PCs. Sem sintoma = sem ganho; teste (item 22 da auditoria).',
    summary: 'HKLM\\...\\GraphicsDrivers\\DisableMultiplaneOverlay = 1',
    async apply() {
      await regAdd('HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers', 'DisableMultiplaneOverlay', 'REG_DWORD', '1');
      return { message: 'MPO desativado. Reinicie e teste o jogo; reverta se não notar diferença.' };
    },
    async revert() {
      const r = await restorePaths(RP('HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers', 'DisableMultiplaneOverlay'));
      return { message: r.restored ? 'MPO restaurado ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const v = await regHex('HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers', 'DisableMultiplaneOverlay');
      return v === 1
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'MPO desligado' }
        : { level: 'OFF', label: 'Não aplicado', detail: 'MPO ativo (padrão)' };
    }
  },
  {
    id: 'dynamic-tick',
    name: 'Timer do sistema — dynamic tick off',
    category: 'Sistema',
    admin: true,
    risk: 'LOW',
    reversible: true,
    evidence: 'Reduz overhead do timer; efeito micro e aumenta consumo em idle. Inofensivo, porém despercebível (item 24 da auditoria).',
    summary: 'bcdedit /set disabledynamictick yes',
    async apply() {
      const r = await run(BCDEDIT, ['/set', '{current}', 'disabledynamictick', 'yes']);
      if (!r.ok) return { ok: false, message: 'O BCDEdit recusou a alteração (requer administrador; Secure Boot pode bloquear).' };
      return { message: 'Dynamic tick desativado. Reinicie.' };
    },
    async revert() {
      const r = await run(BCDEDIT, ['/deletevalue', '{current}', 'disabledynamictick']);
      return r.ok
        ? { message: 'Dynamic tick restaurado ao padrão. Reinicie.' }
        : { message: 'Não foi possível remover disabledynamictick — pode já estar no padrão.' };
    },
    async status() {
      const r = await run(BCDEDIT, ['/enum', '{current}']);
      return /disabledynamictick\s+yes/i.test(r.stdout) || /disabledynamictick.*yes/i.test(r.stdout)
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'dynamic tick off' }
        : { level: 'OFF', label: 'Não aplicado', detail: 'Padrão do Windows' };
    }
  },
  guide('steam-launch', 'Opções de inicialização Steam',
    'Jogo',
    '-high (prioridade alta) real porém pequeno; fps_max 0 limitado pelo monitor (item 27 da auditoria).',
    [
      'Steam → biblioteca → jogo → Propriedades → Opções de inicialização.',
      'Cole: -high -novid -nojoy -fullscreen +fps_max 0',
      'Teste; reverte removendo -high se houver instabilidade.'
    ]
  ),
  {
    id: 'games-task-gpu31',
    name: 'Classe Games — variante agressiva (GPU 31)',
    category: 'Jogo',
    admin: true,
    risk: 'MEDIUM',
    reversible: true,
    evidence: 'GPU=31 não é “melhor” que 8; sem ganho comprovado (item 28 da auditoria). Alternativa para quem testar.',
    summary: 'Aplica GPU=31 (máximo) na classe Games.',
    async apply() {
      await regAdd(GAMES_KEY, 'GPU Priority', 'REG_DWORD', '31');
      return { message: 'GPU Priority = 31 (variante agressiva). Teste e compare com o valor 8.' };
    },
    async revert() {
      const r = await restorePaths(RP(GAMES_KEY, 'GPU Priority'));
      return { message: r.restored ? 'GPU Priority restaurado ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const v = await regHex(GAMES_KEY, 'GPU Priority');
      return v === 31
        ? { level: 'APPLIED', label: 'Aplicado', detail: 'GPU Priority = 31' }
        : { level: 'OFF', label: 'Não aplicado', detail: v == null ? 'Padrão' : `Atual: ${v}` };
    }
  },
  guide('cs2-launch', 'Opções de inicialização CS2',
    'Jogo',
    '-high tem efeito real pequeno; fps_max 0 só ajuda sem VSync (item 29 da auditoria).',
    [
      'Steam → CS2 → Propriedades → Opções de inicialização.',
      'Cole: -high -nojoy +fps_max 0',
      'Teste em treino antes de usar em partida ranqueada.'
    ]
  ),
  {
    id: 'temp-cleanup',
    name: 'Limpar arquivos temporários',
    category: 'Manutenção',
    admin: true,
    reversible: false,
    risk: 'LOW',
    evidence: 'Libera espaço; Prefetch e SoftwareDistribution ficam de fora de propósito (item 31 da auditoria).',
    summary: 'Remove %TEMP% e C:\\Windows\\Temp. Não mexe em Prefetch.',
    async apply() {
      // Mede o tamanho RECURSIVO antes de apagar (a versão antiga somava só
      // o Length dos itens de topo — pastas contam 0 — e subestimava tudo).
      const script =
        "[System.Collections.ArrayList]$dirs=@([System.IO.Path]::GetTempPath(),'C:\\Windows\\Temp');$freed=0;" +
        "foreach($d in $dirs){if(Test-Path $d){" +
        "$freed+=(Get-ChildItem -Path $d -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum;" +
        "Get-ChildItem -Path $d -Force -ErrorAction SilentlyContinue | ForEach-Object { try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue } catch {} }}};" +
        "[math]::Round($freed/1MB,1)";
      const r = await ps(script, { timeout: 300000 });
      if (!r.ok) return { ok: false, message: 'A limpeza de temporários falhou.' };
      const freed = (r.stdout || '').trim();
      return { message: `Limpeza concluída${freed ? ` (cerca de ${freed} MB removidos)` : ''}.` };
    },
    async revert() {
      return { message: 'Arquivos temporários removidos não são restauráveis.' };
    },
    async status() {
      return { level: 'NA', label: 'Manutenção', detail: 'Ação pontual — rode quando quiser liberar espaço.' };
    }
  },
  {
    id: 'mouse-accel-off',
    name: 'Desativar aceleração do mouse',
    category: 'Input',
    admin: false,
    risk: 'LOW',
    reversible: true,
    evidence: 'Consistência 1:1 real; NÃO reduz input lag nem polling rate — muda a sensação (item 38 da auditoria).',
    summary: 'MouseSpeed=0 e barreiras de aceleração zeradas.',
    async apply() {
      await regAdd('HKCU\\Control Panel\\Mouse', 'MouseSpeed', 'REG_SZ', '0');
      await regAdd('HKCU\\Control Panel\\Mouse', 'MouseThreshold1', 'REG_SZ', '0');
      await regAdd('HKCU\\Control Panel\\Mouse', 'MouseThreshold2', 'REG_SZ', '0');
      return { message: 'Aceleração do mouse desativada. Saia e entre na sessão para aplicar por completo.' };
    },
    async revert() {
      const r = await restorePaths(RP('HKCU\\Control Panel\\Mouse', 'MouseSpeed', 'MouseThreshold1', 'MouseThreshold2'));
      return { message: r.restored ? 'Mouse restaurado ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const speed = await regStr('HKCU\\Control Panel\\Mouse', 'MouseSpeed');
      const t1 = await regStr('HKCU\\Control Panel\\Mouse', 'MouseThreshold1');
      const t2 = await regStr('HKCU\\Control Panel\\Mouse', 'MouseThreshold2');
      const hits = [speed, t1, t2].filter((v) => v === '0').length;
      const detail = `MouseSpeed=${speed ?? 'padrão'} · Threshold1=${t1 ?? 'padrão'} · Threshold2=${t2 ?? 'padrão'}`;
      if (hits === 3) return { level: 'APPLIED', label: 'Aplicado', detail };
      if (hits > 0) return { level: 'PARTIAL', label: 'Parcial', detail };
      return { level: 'OFF', label: 'Não aplicado', detail };
    }
  },
  guide('winscript', 'WinScript — debloat do Windows',
    'Ferramentas',
    'Debloater open source real, mas remove funcionalidades por atacado. Leia o que marca (item 39 da auditoria).',
    [
      'Baixe o WinScript de fonte oficial (GitHub).',
      'Revise TUDO o que estiver marcado antes de rodar.',
      'Prefira o rollback do próprio app em vez de desmarcar vários ajustes de uma vez.'
    ],
    [{ label: 'WinScript (GitHub)', url: 'https://github.com/farshed/winscript' }]
  ),
  guide('msi-utility', 'MSI Utility — modo MSI para dispositivos',
    'Ferramentas',
    'Pode ajudar periféricos de alta taxa de polling; efeito difícil de medir (item 42 da auditoria).',
    [
      'Baixe o MSI Mode Utility v3 e rode como administrador.',
      'Ative MSI para mouse/teclado de alta polling rate.',
      'Reinicie e teste; reverta se não notar diferença.'
    ],
    [{ label: 'MSI Mode Utility v3 (Guru3D)', url: 'https://forums.guru3d.com/threads/windows-interrupt-affinity-policy-tool-msi-mode-v3.378044/' }]
  ),
  {
    id: 'mousekeys',
    name: 'Desativar MouseKeys (acessibilidade)',
    category: 'Sistema',
    admin: false,
    risk: 'LOW',
    reversible: true,
    evidence: 'Configuração de acessibilidade; sem impacto real perceptível em gameplay (item 44 da auditoria).',
    summary: 'HKCU\\Control Panel\\Accessibility\\MouseKeys → Flags sem o bit de ativação.',
    async apply() {
      // O valor real é "Flags" (REG_SZ numérico); o bit 0 (1) liga o
      // MouseKeys. A receita antiga criava um valor "MouseKeys" que o
      // Windows ignora — não desligava nada, mas o status dizia "Aplicado".
      // Flags padrão = 62 (bit 0 desligado). Preservamos os outros bits.
      const raw = await regStr('HKCU\\Control Panel\\Accessibility\\MouseKeys', 'Flags');
      const flags = raw != null && /^\d+$/.test(raw) ? parseInt(raw, 10) : 62;
      await regAdd('HKCU\\Control Panel\\Accessibility\\MouseKeys', 'Flags', 'REG_SZ', String(flags & ~1));
      return { message: 'MouseKeys desativado.' };
    },
    async revert() {
      const r = await restorePaths(RP('HKCU\\Control Panel\\Accessibility\\MouseKeys', 'Flags'));
      return { message: r.restored ? 'MouseKeys restaurado ao original.' : 'Nada a desfazer (não foi alterado pelo app).' };
    },
    async status() {
      const raw = await regStr('HKCU\\Control Panel\\Accessibility\\MouseKeys', 'Flags');
      const flags = raw != null && /^\d+$/.test(raw) ? parseInt(raw, 10) : null;
      if (flags == null) return { level: 'APPLIED', label: 'Aplicado', detail: 'MouseKeys desligado (padrão, sem Flags)' };
      return (flags & 1) === 0
        ? { level: 'APPLIED', label: 'Aplicado', detail: `MouseKeys desligado (Flags=${flags})` }
        : { level: 'OFF', label: 'Não aplicado', detail: `MouseKeys ligado (Flags=${flags})` };
    }
  }
];

// ---------------------------------------------------------------------------
// Memory Compression helper
// ---------------------------------------------------------------------------
async function currentMemoryCompression() {
  const r = await ps('Get-MMAgent | Select-Object -ExpandProperty MemoryCompression', { timeout: 30000 });
  if (!r.ok) return null;
  if (/true/i.test(r.stdout || '')) return true;
  if (/false/i.test(r.stdout || '')) return false;
  return null;
}

// ---------------------------------------------------------------------------
// Montagem do catálogo
// ---------------------------------------------------------------------------
RECOMMENDED.forEach((r) => { r.tier = 'recommended'; });
OPTIONAL.forEach((r) => { r.tier = 'optional'; });

const ALL = [...RECOMMENDED, ...OPTIONAL];

function getById(id) {
  return ALL.find((r) => r.id === id) || null;
}

module.exports = {
  RECOMMENDED,
  OPTIONAL,
  ALL,
  getById,
  // Expostos para teste: parsers puros (saídas localizadas pt-BR/en-US),
  // resolução do .mum do gpedit-enable e edição do localconfig.vdf do Steam.
  findPackageMum,
  findPackageMums,
  parsePackageName,
  parsePowerSchemes,
  isUltimateScheme,
  parseScState,
  parseScStartType,
  parseDismFeatureState,
  parsePerfBoostAc,
  vdfGetLaunchOptions,
  vdfSetLaunchOptions,
  editionHasGpedit
};
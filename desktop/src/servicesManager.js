'use strict';
/**
 * desktop/src/servicesManager.js — Gerenciador real de serviços do Windows.
 *
 * Leitura: PowerShell + CIM (Win32_Service) com saída JSON estruturada
 * (independente do idioma do Windows — nada de parsear texto localizado
 * do sc.exe). Inclui nome, display name, descrição, estado, tipo de
 * inicialização (com detecção de "automático atrasado" via registro),
 * PID e AcceptStop.
 *
 * Escrita: Start/Stop/Restart-Service via PowerShell e `sc.exe config`
 * para o tipo de inicialização. Toda escrita exige admin (checado no
 * main e repetido aqui) e passa pela blocklist de serviços críticos:
 * serviço protegido NÃO pode ser parado, reiniciado nem ficar com a
 * inicialização manual/desativada — só pode ser iniciado se estiver
 * parado e ter a inicialização voltada para automático.
 *
 * Segurança de injeção: nome de serviço validado por regex estrita,
 * ações/tipos por allowlist, processos via execFile (sem shell) e o
 * nome chega ao PowerShell por variável de ambiente, nunca interpolado
 * no script. Dependentes em execução bloqueiam parar/reiniciar; forçar
 * exige confirmação explícita na UI e é recusado se algum dependente
 * for protegido.
 */
const path = require('path');
const { execFile } = require('child_process');
const scanCache = require('./scanCache');

const SYSTEM32 = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32')
  : 'C:\\Windows\\System32';
const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SC_EXE = path.join(SYSTEM32, 'sc.exe');

const ACTIONS = ['start', 'stop', 'restart'];
const STARTUP_MODES = ['automatic', 'automatic-delayed', 'manual', 'disabled', 'boot', 'system'];
const SC_START = {
  automatic: 'auto',
  'automatic-delayed': 'delayed-auto',
  manual: 'demand',
  disabled: 'disabled',
  boot: 'boot',
  system: 'system',
};

// Nome de serviço do SCM: sem barra invertida/barra, sem curingas de
// PowerShell (* ? [ ]), sem aspas/`$()` de interpolação além do `$` literal
// de instâncias nomeadas (ex.: MSSQL$INSTANCIA), sem começar com '-'
// (viraria opção do sc.exe). Espaço interno é aceito (existe serviço de
// terceiros assim) porque o nome nunca entra em linha de comando de shell:
// vai por argv do execFile ou por variável de ambiente.
const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.\-$() ]{0,254}$/;
function validServiceName(name) {
  return typeof name === 'string'
    && SERVICE_NAME_RE.test(name)
    && !name.endsWith(' ')
    && !name.includes('  ')
    && !name.includes('$('); // subexpressão do PowerShell, mesmo via env
}

/**
 * Blocklist conservadora: parar/desativar qualquer um destes pode travar
 * o boot, derrubar a sessão, a rede ou a segurança do Windows. A UI mostra
 * cadeado + motivo. Chave = nome em minúsculas.
 */
const PROTECTED_SERVICES = {
  rpcss: 'RPC é a base de comunicação entre processos do Windows; sem ele o sistema trava.',
  rpceptmapper: 'Mapeador de endpoints RPC; essencial para os serviços do Windows se encontrarem.',
  dcomlaunch: 'Inicializador DCOM; parar derruba componentes centrais do Windows.',
  plugplay: 'Plug and Play detecta e configura hardware; sem ele dispositivos param de funcionar.',
  power: 'Gerencia energia e suspensão do sistema.',
  umpo: 'Serviço de energia em modo usuário; ligado ao gerenciamento de energia.',
  winmgmt: 'Instrumentação do Windows (WMI); dezenas de ferramentas e o próprio sistema dependem dele.',
  profsvc: 'Carrega o perfil do usuário no logon; sem ele você não entra na sua conta.',
  usermanager: 'Gerencia sessões e usuários; ligado ao logon.',
  samss: 'Gerenciador de contas de segurança (SAM); base das contas locais.',
  lsass: 'Autoridade de segurança local; parar derruba o logon e a sessão.',
  eventlog: 'Registro de eventos do Windows; vários serviços dependem dele.',
  schedule: 'Agendador de Tarefas; o Windows usa para manutenção e atualizações.',
  gpsvc: 'Cliente de Diretiva de Grupo; aplica políticas do sistema.',
  brokerinfrastructure: 'Infraestrutura de tarefas em segundo plano do Windows.',
  systemeventsbroker: 'Coordena eventos do sistema para aplicativos.',
  coremessagingregistrar: 'Mensageria central do Windows (CoreMessaging).',
  staterespository: 'Repositório de estado de aplicativos do Windows.',
  camsvc: 'Gerenciador de acesso a recursos (câmera, microfone, localização).',
  lsm: 'Gerenciador de sessão local; controla as sessões de usuário.',
  sens: 'Notificação de eventos do sistema (logon, rede, energia).',
  appinfo: 'Informações de Aplicativo; sem ele o “Executar como administrador” (UAC) quebra.',
  cryptsvc: 'Serviços de criptografia; validação de assinaturas e certificados.',
  keyiso: 'Isolamento de chave CNG; guarda chaves privadas do sistema.',
  vaultsvc: 'Gerenciador de credenciais do Windows.',
  ngcsvc: 'Contêiner de credenciais do Windows Hello (PIN/biometria).',
  ngcctnrsvc: 'Contêiner de credenciais do Windows Hello (PIN/biometria).',
  bfe: 'Mecanismo de Filtragem Base; o firewall e a segurança de rede dependem dele.',
  mpssvc: 'Firewall do Windows Defender.',
  windefend: 'Antivírus do Microsoft Defender.',
  wdnissvc: 'Inspeção de rede do Microsoft Defender.',
  securityhealthservice: 'Serviço de segurança do Windows (central de segurança).',
  dhcp: 'Cliente DHCP; parar pode fazer o PC perder o endereço IP da rede.',
  dnscache: 'Cache DNS; parar quebra a resolução de nomes de sites e jogos.',
  nlasvc: 'Reconhecimento de local de rede; identifica a rede conectada.',
  netprofm: 'Lista de redes; perfis público/privado da conexão.',
  wcmsvc: 'Gerenciador de conexões do Windows.',
  wlansvc: 'Configuração automática de WLAN; parar derruba o Wi-Fi.',
  lanmanworkstation: 'Estação de trabalho; acesso a pastas e drives de rede.',
  netlogon: 'Logon de rede; autenticação em domínio.',
  trustedinstaller: 'Instalador de Módulos do Windows; desativar quebra atualizações e reparos do sistema.',
  sppsvc: 'Proteção de Software; ativação e licenciamento do Windows.',
};
function protectionReason(name) {
  if (!validServiceName(name)) return null;
  return PROTECTED_SERVICES[String(name).toLowerCase()] || null;
}
function isProtected(name) {
  return protectionReason(name) !== null;
}

const STATUS_MAP = {
  running: ['running', 'Em execução'],
  stopped: ['stopped', 'Parado'],
  paused: ['paused', 'Pausado'],
  'start pending': ['start-pending', 'Iniciando…'],
  'stop pending': ['stop-pending', 'Parando…'],
  'continue pending': ['continue-pending', 'Retomando…'],
  'pause pending': ['pause-pending', 'Pausando…'],
};
const STARTUP_MAP = {
  auto: ['automatic', 'Automático'],
  manual: ['manual', 'Manual'],
  disabled: ['disabled', 'Desativado'],
  boot: ['boot', 'Boot'],
  system: ['system', 'Sistema'],
};
const STARTUP_LABEL = {
  automatic: 'Automático',
  'automatic-delayed': 'Automático (atrasado)',
  manual: 'Manual',
  disabled: 'Desativado',
  boot: 'Boot',
  system: 'Sistema',
  unknown: 'Desconhecido',
};

/** Normaliza um registro bruto do CIM para o formato da UI. */
function normalizeService(raw) {
  if (!raw || !validServiceName(raw.Name)) return null;
  const [status, statusLabel] = STATUS_MAP[String(raw.State || '').toLowerCase()] || ['unknown', String(raw.State || 'Desconhecido')];
  let [startup] = STARTUP_MAP[String(raw.StartMode || '').toLowerCase()] || ['unknown'];
  if (startup === 'automatic' && raw.DelayedAutoStart) startup = 'automatic-delayed';
  const pid = Number(raw.ProcessId);
  const reason = protectionReason(raw.Name);
  return {
    name: raw.Name,
    displayName: String(raw.DisplayName || raw.Name),
    description: raw.Description ? String(raw.Description).replace(/\s+/g, ' ').trim() : '',
    status,
    statusLabel,
    startup,
    startupLabel: STARTUP_LABEL[startup] || startup,
    pid: Number.isFinite(pid) && pid > 0 ? pid : null,
    canStop: raw.AcceptStop === true,
    protected: !!reason,
    protectionReason: reason,
  };
}

/**
 * Parse robusto da saída JSON do PowerShell: tolera BOM, avisos antes do
 * JSON e objeto único (ConvertTo-Json sem array quando há 1 item).
 */
function parseServicesJson(stdout) {
  const text = String(stdout || '').replace(/^﻿/, '').trim();
  if (!text) return [];
  const start = Math.min(...['[', '{'].map((c) => {
    const i = text.indexOf(c);
    return i === -1 ? Infinity : i;
  }));
  if (!Number.isFinite(start)) throw new Error('Resposta inesperada do PowerShell ao listar serviços.');
  const parsed = JSON.parse(text.slice(start));
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map(normalizeService).filter(Boolean);
}

function run(file, args, { timeoutMs = 30000, env = null, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer,
      env: env ? { ...process.env, ...env } : process.env,
    }, (err, stdout, stderr) => {
      resolve({
        err: err || null,
        code: err && typeof err.code === 'number' ? err.code : (err ? null : 0),
        timedOut: !!(err && err.killed),
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

// UTF-8 explícito: sem isto, display names/descrições acentuados (pt-BR)
// voltam corrompidos pela codepage do console.
const PS_PREAMBLE = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; ";

const LIST_SCRIPT = PS_PREAMBLE + `
$items = Get-CimInstance Win32_Service | ForEach-Object {
  $delayed = $false
  if ($_.StartMode -eq 'Auto') {
    try { $delayed = [bool](Get-ItemProperty -Path ('HKLM:\\SYSTEM\\CurrentControlSet\\Services\\' + $_.Name) -Name DelayedAutoStart -ErrorAction Stop).DelayedAutoStart } catch {}
  }
  [pscustomobject]@{
    Name = $_.Name; DisplayName = $_.DisplayName; Description = $_.Description
    State = $_.State; StartMode = $_.StartMode; DelayedAutoStart = $delayed
    ProcessId = [int]$_.ProcessId; AcceptStop = [bool]$_.AcceptStop
  }
}
@($items) | ConvertTo-Json -Compress -Depth 3`;

const GET_SCRIPT = PS_PREAMBLE + `
$svc = Get-CimInstance Win32_Service -Filter ("Name='" + $env:HB_SVC_NAME + "'")
if (-not $svc) { 'null'; return }
$delayed = $false
if ($svc.StartMode -eq 'Auto') {
  try { $delayed = [bool](Get-ItemProperty -Path ('HKLM:\\SYSTEM\\CurrentControlSet\\Services\\' + $svc.Name) -Name DelayedAutoStart -ErrorAction Stop).DelayedAutoStart } catch {}
}
[pscustomobject]@{
  Name = $svc.Name; DisplayName = $svc.DisplayName; Description = $svc.Description
  State = $svc.State; StartMode = $svc.StartMode; DelayedAutoStart = $delayed
  ProcessId = [int]$svc.ProcessId; AcceptStop = [bool]$svc.AcceptStop
} | ConvertTo-Json -Compress -Depth 3`;

const DEPENDENTS_SCRIPT = PS_PREAMBLE + `
try {
  $svc = Get-Service -Name $env:HB_SVC_NAME -ErrorAction Stop
  $deps = @($svc.DependentServices | Where-Object { $_.Status -ne 'Stopped' } | ForEach-Object { $_.Name })
  [pscustomobject]@{ ok = $true; dependents = $deps } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}`;

const ACTION_SCRIPT = PS_PREAMBLE + `
try {
  $name = $env:HB_SVC_NAME
  $action = $env:HB_SVC_ACTION
  $force = $env:HB_SVC_FORCE -eq '1'
  $svc = Get-Service -Name $name -ErrorAction Stop
  $deps = @($svc.DependentServices | Where-Object { $_.Status -ne 'Stopped' } | ForEach-Object { $_.Name })
  if (($action -eq 'stop' -or $action -eq 'restart') -and $deps.Count -gt 0 -and -not $force) {
    [pscustomobject]@{ ok = $false; code = 'has_dependents'; dependents = $deps } | ConvertTo-Json -Compress
    return
  }
  if ($action -eq 'start') {
    if ($svc.Status -ne 'Running') { Start-Service -Name $name -ErrorAction Stop }
  } elseif ($action -eq 'stop') {
    if ($svc.Status -ne 'Stopped') {
      if ($force) { Stop-Service -Name $name -Force -ErrorAction Stop }
      else { Stop-Service -Name $name -ErrorAction Stop }
    }
  } elseif ($action -eq 'restart') {
    Restart-Service -Name $name -Force:$force -ErrorAction Stop
  }
  $svc.Refresh()
  [pscustomobject]@{ ok = $true; state = $svc.Status.ToString(); dependents = $deps } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ ok = $false; code = 'ps_error'; error = $_.Exception.Message } | ConvertTo-Json -Compress
}`;

function notWindows() {
  return { ok: false, code: 'not_windows', error: 'Gerenciador de serviços disponível apenas no Windows.' };
}
function adminRequired() {
  return {
    ok: false,
    code: 'admin_required',
    error: 'Esta ação exige administrador. Reinicie o Honest Boost como administrador (botão direito no app → Executar como administrador) e tente de novo.',
  };
}

/** Classifica mensagens de erro do Windows (pt-BR ou inglês). */
function classifyError(message) {
  const m = String(message || '');
  if (/acesso negado|access is denied|access denied|privil[eé]gio|privilege/i.test(m)) return 'admin_required';
  if (/desativad|disabled/i.test(m)) return 'disabled';
  if (/depend/i.test(m)) return 'has_dependents';
  if (/n[aã]o foi encontrado|n[aã]o existe|cannot find|does not exist|no service/i.test(m)) return 'not_found';
  if (/tempo limite|timed out|timeout/i.test(m)) return 'timeout';
  return 'windows_error';
}

const SC_ERRORS = {
  5: ['admin_required', 'Acesso negado pelo Windows. Reinicie o Honest Boost como administrador.'],
  87: ['invalid_param', 'O Windows recusou o parâmetro de inicialização.'],
  1051: ['has_dependents', 'Outros serviços em execução dependem deste. Pare os dependentes primeiro.'],
  1053: ['timeout', 'O serviço não respondeu a tempo ao comando.'],
  1056: ['already_running', 'O serviço já está em execução.'],
  1058: ['disabled', 'O serviço está desativado. Mude a inicialização para Manual ou Automático antes de iniciar.'],
  1060: ['not_found', 'Serviço não encontrado no Windows.'],
  1062: ['not_running', 'O serviço não está em execução.'],
  1068: ['dependency_failed', 'Um serviço do qual este depende falhou ao iniciar.'],
  1069: ['logon_failed', 'Falha de logon da conta do serviço.'],
  1072: ['marked_for_deletion', 'O serviço está marcado para exclusão; reinicie o Windows para concluir.'],
  1075: ['dependency_missing', 'Um serviço do qual este depende não existe ou foi excluído.'],
};

async function runPsJson(script, { timeoutMs = 30000, env = null, maxBuffer } = {}) {
  const r = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeoutMs, env, maxBuffer });
  if (r.timedOut) {
    return { ok: false, code: 'timeout', error: `O Windows demorou mais de ${Math.round(timeoutMs / 1000)}s para responder. Tente atualizar a lista.` };
  }
  const text = r.stdout.replace(/^﻿/, '').trim();
  if (!text) {
    const detail = r.stderr.trim().slice(0, 300);
    return { ok: false, code: classifyError(detail), error: detail || 'O PowerShell não retornou dados.' };
  }
  try {
    const start = Math.min(...['[', '{'].map((c) => {
      const i = text.indexOf(c);
      return i === -1 ? Infinity : i;
    }));
    return { ok: true, data: JSON.parse(text.slice(Number.isFinite(start) ? start : 0)), raw: r.stdout };
  } catch {
    return { ok: false, code: 'parse_error', error: 'Não consegui interpretar a resposta do Windows ao consultar serviços.' };
  }
}

/** Lista todos os serviços (somente leitura; não exige admin nem licença). */
async function listServices() {
  if (process.platform !== 'win32') return notWindows();
  return scanCache.cached('services:list', 45 * 1000, _listServicesNow);
}

async function _listServicesNow() {
  const r = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LIST_SCRIPT],
    { timeoutMs: 45000, maxBuffer: 16 * 1024 * 1024 });
  if (r.timedOut) return { ok: false, code: 'timeout', error: 'O Windows demorou mais de 45s para listar os serviços. Tente de novo.' };
  if (r.err && !r.stdout.trim()) {
    const detail = r.stderr.trim().slice(0, 300);
    return { ok: false, code: classifyError(detail), error: detail || 'Falha ao listar serviços do Windows.' };
  }
  try {
    const services = parseServicesJson(r.stdout)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
    return { ok: true, services, count: services.length, fetchedAt: new Date().toISOString() };
  } catch (e) {
    return { ok: false, code: 'parse_error', error: e.message };
  }
}

/** Lê um serviço pelo nome. Retorna {ok, service|null}. */
async function getService(name) {
  if (process.platform !== 'win32') return notWindows();
  if (!validServiceName(name)) return { ok: false, code: 'invalid_name', error: 'Nome de serviço inválido.' };
  const r = await runPsJson(GET_SCRIPT, { timeoutMs: 20000, env: { HB_SVC_NAME: name } });
  if (!r.ok) {
    // 'null' (não encontrado) não é JSON de objeto: runPsJson falha no parse.
    if (r.code === 'parse_error') return { ok: true, service: null };
    return r;
  }
  return { ok: true, service: normalizeService(r.data) };
}

async function runningDependents(name) {
  const r = await runPsJson(DEPENDENTS_SCRIPT, { timeoutMs: 20000, env: { HB_SVC_NAME: name } });
  if (!r.ok) return r;
  if (!r.data || r.data.ok !== true) {
    const msg = (r.data && r.data.error) || 'Falha ao consultar serviços dependentes.';
    return { ok: false, code: classifyError(msg), error: msg };
  }
  const deps = Array.isArray(r.data.dependents) ? r.data.dependents : (r.data.dependents ? [r.data.dependents] : []);
  return { ok: true, dependents: deps.filter(validServiceName) };
}

/**
 * Inicia/para/reinicia um serviço.
 * opts: { admin: boolean, force?: boolean } — force só após a UI confirmar
 * a lista de dependentes; dependente protegido recusa mesmo com force.
 * Retorna previous (estado antes) para a pilha de Desfazer da UI.
 */
async function serviceAction(name, action, opts = {}) {
  scanCache.invalidate('services:');
  if (process.platform !== 'win32') return notWindows();
  if (!validServiceName(name)) return { ok: false, code: 'invalid_name', error: 'Nome de serviço inválido.' };
  if (!ACTIONS.includes(action)) return { ok: false, code: 'invalid_action', error: 'Ação de serviço não permitida.' };
  if (opts.admin !== true) return adminRequired();

  const reason = protectionReason(name);
  if (reason && action !== 'start') {
    return {
      ok: false, code: 'protected',
      error: `Serviço protegido: ${reason} O Honest Boost não para, reinicia nem altera a inicialização dele.`,
    };
  }

  const before = await getService(name);
  if (!before.ok) return before;
  if (!before.service) return { ok: false, code: 'not_found', error: `Serviço "${name}" não encontrado no Windows.` };
  const previous = { status: before.service.status, startup: before.service.startup };

  if (action === 'start' && before.service.status === 'running') {
    return { ok: true, already: true, service: before.service, previous, message: 'O serviço já estava em execução.' };
  }
  if (action === 'stop' && before.service.status === 'stopped') {
    return { ok: true, already: true, service: before.service, previous, message: 'O serviço já estava parado.' };
  }
  if ((action === 'start' || action === 'restart') && before.service.startup === 'disabled') {
    return {
      ok: false, code: 'disabled', service: before.service, previous,
      error: 'O serviço está desativado. Mude a inicialização para Manual ou Automático antes de iniciar.',
    };
  }
  if ((action === 'stop' || action === 'restart') && before.service.status === 'running' && !before.service.canStop) {
    return {
      ok: false, code: 'cannot_stop', service: before.service, previous,
      error: 'O Windows não permite parar este serviço (ele não aceita comando de parada).',
    };
  }

  const force = opts.force === true;
  if (force && (action === 'stop' || action === 'restart')) {
    const deps = await runningDependents(name);
    if (!deps.ok) return { ...deps, service: before.service, previous };
    const protectedDeps = deps.dependents.filter(isProtected);
    if (protectedDeps.length) {
      return {
        ok: false, code: 'protected_dependent', dependents: deps.dependents,
        service: before.service, previous,
        error: `Não dá para forçar: serviço(s) protegido(s) dependem deste (${protectedDeps.join(', ')}).`,
      };
    }
  }

  const r = await runPsJson(ACTION_SCRIPT, {
    timeoutMs: 60000,
    env: { HB_SVC_NAME: name, HB_SVC_ACTION: action, HB_SVC_FORCE: force ? '1' : '0' },
  });
  if (!r.ok) return { ...r, service: before.service, previous };
  const data = r.data || {};
  if (data.ok !== true) {
    if (data.code === 'has_dependents') {
      const deps = Array.isArray(data.dependents) ? data.dependents : (data.dependents ? [data.dependents] : []);
      return {
        ok: false, code: 'has_dependents', dependents: deps.filter(validServiceName),
        service: before.service, previous,
        error: 'Outros serviços em execução dependem deste.',
      };
    }
    const msg = String(data.error || 'O Windows recusou o comando.').slice(0, 400);
    const code = classifyError(msg);
    return {
      ok: false, code: code === 'admin_required' ? 'admin_required' : code,
      error: code === 'admin_required' ? adminRequired().error : msg,
      service: before.service, previous,
    };
  }

  const after = await getService(name);
  const service = (after.ok && after.service) || before.service;
  const expected = action === 'stop' ? 'stopped' : 'running';
  if (service.status !== expected) {
    return {
      ok: false, code: 'unexpected_state', service, previous,
      error: `Comando enviado, mas o serviço está "${service.statusLabel}". Atualize a lista em alguns segundos.`,
    };
  }
  const verb = { start: 'iniciado', stop: 'parado', restart: 'reiniciado' }[action];
  return { ok: true, service, previous, message: `Serviço ${verb}: ${service.displayName}.` };
}

/**
 * Muda o tipo de inicialização via sc.exe config.
 * Retorna previous.startup para a pilha de Desfazer da UI.
 */
async function setStartup(name, startup, opts = {}) {
  scanCache.invalidate('services:');
  if (process.platform !== 'win32') return notWindows();
  if (!validServiceName(name)) return { ok: false, code: 'invalid_name', error: 'Nome de serviço inválido.' };
  if (!STARTUP_MODES.includes(startup)) return { ok: false, code: 'invalid_startup', error: 'Tipo de inicialização não permitido.' };
  if (opts.admin !== true) return adminRequired();

  // Protegido: nunca manual/desativado/boot/sistema. Voltar para
  // automático é permitido (conserta um crítico que algo desativou) —
  // nesse caso a UI não empilha Desfazer, pois reverter seria desativar.
  const reason = protectionReason(name);
  if (reason && startup !== 'automatic' && startup !== 'automatic-delayed') {
    return {
      ok: false, code: 'protected',
      error: `Serviço protegido: ${reason} O Honest Boost não deixa a inicialização dele manual nem desativada.`,
    };
  }

  const before = await getService(name);
  if (!before.ok) return before;
  if (!before.service) return { ok: false, code: 'not_found', error: `Serviço "${name}" não encontrado no Windows.` };
  const previous = { status: before.service.status, startup: before.service.startup };
  if (before.service.startup === startup) {
    return { ok: true, already: true, service: before.service, previous, message: 'A inicialização já estava assim.' };
  }

  const r = await run(SC_EXE, ['config', name, 'start=', SC_START[startup]], { timeoutMs: 20000 });
  if (r.timedOut) return { ok: false, code: 'timeout', error: 'O Windows demorou para aplicar a inicialização. Atualize a lista.', service: before.service, previous };
  if (r.code !== 0) {
    const [code, message] = SC_ERRORS[r.code] || ['windows_error', `O Windows recusou a alteração (sc.exe código ${r.code}).`];
    return { ok: false, code, error: message, service: before.service, previous };
  }

  const after = await getService(name);
  const service = (after.ok && after.service) || before.service;
  if (service.startup !== startup) {
    return {
      ok: false, code: 'unexpected_state', service, previous,
      error: `Comando enviado, mas a inicialização continua "${service.startupLabel}". Atualize a lista.`,
    };
  }
  return {
    ok: true, service, previous,
    message: `Inicialização de ${service.displayName}: ${STARTUP_LABEL[previous.startup] || previous.startup} → ${service.startupLabel}.`,
  };
}

module.exports = {
  ACTIONS,
  STARTUP_MODES,
  PROTECTED_SERVICES,
  validServiceName,
  isProtected,
  protectionReason,
  normalizeService,
  parseServicesJson,
  classifyError,
  listServices,
  getService,
  serviceAction,
  setStartup,
};

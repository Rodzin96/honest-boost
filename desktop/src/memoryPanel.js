/**
 * desktop/src/memoryPanel.js — Painel de memória (RAM) do Honest Boost.
 *
 * Leitura real via contadores do Windows (Win32_PerfFormattedData_PerfOS_Memory,
 * os mesmos números do Gerenciador de Tarefas / Monitor de Recursos):
 * disponível, standby cache (core + normal + reserve), lista modificada,
 * livre+zero, cache residente e commit. Nada é estimado: campo que o Windows
 * não devolver vira null e a UI mostra "—".
 *
 * Ações (allowlist fechada — o renderer nunca manda comando, só o id):
 *  - purge-standby: NtSetSystemInformation(SystemMemoryListInformation=80,
 *    MemoryPurgeStandbyList=4) via P/Invoke em PowerShell, com os privilégios
 *    SeProfileSingleProcessPrivilege/SeIncreaseQuotaPrivilege habilitados no
 *    token. Exige administrador (o main barra antes; aqui o erro real de
 *    privilégio/NTSTATUS também é propagado, sem maquiagem).
 *  - trim-working-sets: EmptyWorkingSet só em processos ociosos de verdade
 *    (CPU ~zero entre duas amostras de 700ms, working set >= 32 MB), fora da
 *    denylist de processos críticos, do processo em primeiro plano e do
 *    próprio Honest Boost.
 *  - clear-clipboard: mede o conteúdo (bytes de texto/formatos, nunca o
 *    conteúdo), limpa e confere que esvaziou.
 *  - empty-recycle-bin: mede tamanho/itens via Shell.Application, esvazia com
 *    Clear-RecycleBin e mede de novo (MB de DISCO, não de RAM).
 *
 * Toda ação mede antes/depois e devolve deltas ASSINADOS: se outro processo
 * alocou memória no intervalo, o delta pode ser negativo e é mostrado assim.
 */
'use strict';

const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';

// Allowlist única das ações de memória. admin/destructive são a autoridade
// que o main consulta (licença, Modo Seguro, confirmação nativa).
const MEMORY_ACTIONS = {
  'purge-standby': { admin: true, destructive: false, label: 'Liberar standby cache' },
  'trim-working-sets': { admin: false, destructive: false, label: 'Trim de processos ociosos' },
  'clear-clipboard': { admin: false, destructive: true, label: 'Limpar área de transferência' },
  'empty-recycle-bin': { admin: false, destructive: true, label: 'Esvaziar Lixeira' },
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const MB = 1024 * 1024;
function fmtMB(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const mb = bytes / MB;
  const abs = Math.abs(mb);
  const txt = abs >= 100
    ? Math.round(mb).toLocaleString('pt-BR')
    : mb.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${txt} MB`;
}
function fmtGB(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  return `${(bytes / (1024 * MB)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`;
}

// Roda um script PowerShell fixo (nunca montado com entrada do renderer) e
// devolve o JSON da última linha. Erro do script vira exceção com a mensagem
// real; timeout mata o processo (execFile) em vez de travar o main.
function runPsJson(script, { timeout = 20000, sta = false } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
    if (sta) args.push('-STA');
    args.push('-Command', script);
    execFile(POWERSHELL, args, { windowsHide: true, timeout, maxBuffer: 4 * MB }, (err, stdout, stderr) => {
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1];
      if (last) {
        try {
          const parsed = JSON.parse(last);
          if (parsed && parsed.ok === false && parsed.error) return reject(new Error(parsed.error));
          return resolve(parsed);
        } catch { /* cai para o erro abaixo */ }
      }
      if (err) {
        const detail = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).pop();
        return reject(new Error(detail || err.message));
      }
      return reject(new Error('PowerShell não devolveu dados de memória.'));
    });
  });
}

// Trecho compartilhado: mede clipboard (só tamanhos/formatos, nunca conteúdo)
// e Lixeira (Shell.Application). Usado no snapshot e nas ações destrutivas.
const PS_MEASURE_EXTRAS = `
function Measure-Clipboard {
  $out = [ordered]@{ formats = 0; textBytes = $null; hasImage = $false; hasFiles = $false }
  try {
    Add-Type -AssemblyName PresentationCore -ErrorAction Stop
    $do = [System.Windows.Clipboard]::GetDataObject()
    if ($null -ne $do) {
      $fmts = @($do.GetFormats())
      $out.formats = $fmts.Count
      if ($do.GetDataPresent([System.Windows.DataFormats]::UnicodeText)) {
        $t = [string]$do.GetData([System.Windows.DataFormats]::UnicodeText)
        $out.textBytes = [System.Text.Encoding]::Unicode.GetByteCount($t)
      }
      $out.hasImage = [bool]$do.GetDataPresent([System.Windows.DataFormats]::Bitmap)
      $out.hasFiles = [bool]$do.GetDataPresent([System.Windows.DataFormats]::FileDrop)
    }
  } catch { return $null }
  return [pscustomobject]$out
}
function Measure-RecycleBin {
  $script:binVisited = 0
  $script:binTruncated = $false
  function Sum-Folder($folder, $depth) {
    $sum = [double]0
    if ($depth -gt 32) { $script:binTruncated = $true; return $sum }
    foreach ($item in @($folder.Items())) {
      $script:binVisited++
      if ($script:binVisited -gt 100000) { $script:binTruncated = $true; break }
      try {
        if ($item.IsFolder) { $sum += Sum-Folder $item.GetFolder ($depth + 1) }
        else { $sum += [double]$item.Size }
      } catch { $script:binTruncated = $true }
    }
    return $sum
  }
  try {
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.Namespace(0xA)
    if ($null -eq $bin) { return $null }
    $items = @($bin.Items())
    $bytes = [double]0
    foreach ($item in $items) {
      $script:binVisited++
      try {
        if ($item.IsFolder) { $bytes += Sum-Folder $item.GetFolder 1 }
        else { $bytes += [double]$item.Size }
      } catch { $script:binTruncated = $true }
    }
    return [pscustomobject]@{ count = $items.Count; bytes = $bytes; truncated = [bool]$script:binTruncated }
  } catch { return $null }
}
`;

const PS_SNAPSHOT = `
$ErrorActionPreference = 'SilentlyContinue'
${PS_MEASURE_EXTRAS}
$m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
# Win32_OperatingSystem levou >20s no PC de referência e só servia para o
# total de RAM — que o Node já sabe (os.totalmem). Não consultar.
# Contador ausente vira null (a UI mostra "-"), nunca zero inventado.
function Prop($obj, $name) {
  if ($null -ne $obj -and $obj.PSObject.Properties[$name] -and $null -ne $obj.$name) { return [double]$obj.$name }
  return $null
}
[pscustomobject]@{
  totalBytes = $null
  availableBytes = Prop $m 'AvailableBytes'
  standbyCoreBytes = Prop $m 'StandbyCacheCoreBytes'
  standbyNormalBytes = Prop $m 'StandbyCacheNormalPriorityBytes'
  standbyReserveBytes = Prop $m 'StandbyCacheReserveBytes'
  modifiedBytes = Prop $m 'ModifiedPageListBytes'
  freeZeroBytes = Prop $m 'FreeAndZeroPageListBytes'
  cacheResidentBytes = Prop $m 'SystemCacheResidentBytes'
  committedBytes = Prop $m 'CommittedBytes'
  commitLimitBytes = Prop $m 'CommitLimit'
  commitPct = Prop $m 'PercentCommittedBytesInUse'
  poolPagedBytes = Prop $m 'PoolPagedBytes'
  poolNonpagedBytes = Prop $m 'PoolNonpagedBytes'
  clipboard = Measure-Clipboard
  recycleBin = Measure-RecycleBin
} | ConvertTo-Json -Compress -Depth 4
`;

function normalizeSnapshot(raw, admin) {
  const totalBytes = num(raw && raw.totalBytes) || os.totalmem();
  // Disponível: contador do Windows; fallback honesto é o freemem do Node
  // (que no Windows também é a memória disponível, standby incluído).
  const availableBytes = num(raw && raw.availableBytes) ?? os.freemem();
  const standbyParts = [num(raw?.standbyCoreBytes), num(raw?.standbyNormalBytes), num(raw?.standbyReserveBytes)];
  const standbyBytes = standbyParts.every((v) => v != null)
    ? standbyParts.reduce((a, b) => a + b, 0)
    : null;
  const usedBytes = totalBytes != null && availableBytes != null
    ? Math.max(0, totalBytes - availableBytes)
    : null;
  return {
    at: new Date().toISOString(),
    platform: process.platform,
    admin: !!admin,
    totalBytes,
    availableBytes,
    usedBytes,
    usedPct: totalBytes && usedBytes != null ? Math.round((usedBytes / totalBytes) * 1000) / 10 : null,
    standbyBytes,
    standbyCoreBytes: standbyParts[0],
    standbyNormalBytes: standbyParts[1],
    standbyReserveBytes: standbyParts[2],
    modifiedBytes: num(raw?.modifiedBytes),
    freeZeroBytes: num(raw?.freeZeroBytes),
    cacheResidentBytes: num(raw?.cacheResidentBytes),
    committedBytes: num(raw?.committedBytes),
    commitLimitBytes: num(raw?.commitLimitBytes),
    commitPct: num(raw?.commitPct),
    poolPagedBytes: num(raw?.poolPagedBytes),
    poolNonpagedBytes: num(raw?.poolNonpagedBytes),
    clipboard: raw && raw.clipboard ? {
      formats: num(raw.clipboard.formats),
      textBytes: num(raw.clipboard.textBytes),
      hasImage: !!raw.clipboard.hasImage,
      hasFiles: !!raw.clipboard.hasFiles,
    } : null,
    recycleBin: raw && raw.recycleBin ? {
      count: num(raw.recycleBin.count),
      bytes: num(raw.recycleBin.bytes),
      truncated: !!raw.recycleBin.truncated,
    } : null,
  };
}

let snapshotInFlight = null;
let snapshotCache = null; // { at, admin, value }
async function getMemorySnapshot({ admin = false, force = false } = {}) {
  if (!IS_WIN) return normalizeSnapshot(null, admin);
  if (!force && snapshotCache && snapshotCache.admin === !!admin
      && Date.now() - snapshotCache.at < 3000) {
    return snapshotCache.value;
  }
  if (snapshotInFlight && !force) return snapshotInFlight;
  const job = (async () => {
    try {
      const raw = await runPsJson(PS_SNAPSHOT, { timeout: 15000, sta: true });
      return normalizeSnapshot(raw, admin);
    } catch {
      // Contador indisponível: devolve só o que o Node mede, resto null.
      return normalizeSnapshot(null, admin);
    }
  })();
  snapshotInFlight = job;
  try {
    const value = await job;
    snapshotCache = { at: Date.now(), admin: !!admin, value };
    return value;
  } finally { if (snapshotInFlight === job) snapshotInFlight = null; }
}

// ===== Purge do standby cache (NtSetSystemInformation) =====
const PS_PURGE_STANDBY = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HbMemoryNative {
  [DllImport("ntdll.dll")]
  static extern int NtSetSystemInformation(int infoClass, IntPtr info, int length);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  static extern bool LookupPrivilegeValue(string systemName, string name, out long luid);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TokenPrivileges newState, uint length, IntPtr previous, IntPtr returnLength);
  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [StructLayout(LayoutKind.Sequential)]
  struct TokenPrivileges { public uint Count; public long Luid; public uint Attributes; }
  // 0 = privilegio habilitado. 1300 (ERROR_NOT_ALL_ASSIGNED) = o token nao
  // possui o privilegio: processo sem elevacao de administrador.
  public static int EnablePrivilege(string name) {
    IntPtr token;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) return Marshal.GetLastWin32Error();
    try {
      long luid;
      if (!LookupPrivilegeValue(null, name, out luid)) return Marshal.GetLastWin32Error();
      TokenPrivileges tp = new TokenPrivileges();
      tp.Count = 1; tp.Luid = luid; tp.Attributes = 2; // SE_PRIVILEGE_ENABLED
      AdjustTokenPrivileges(token, false, ref tp, (uint)Marshal.SizeOf(tp), IntPtr.Zero, IntPtr.Zero);
      return Marshal.GetLastWin32Error();
    } finally { CloseHandle(token); }
  }
  // SystemMemoryListInformation (80) + MemoryPurgeStandbyList (4): o mesmo
  // caminho do RAMMap "Empty Standby List". Retorna o NTSTATUS bruto.
  public static int PurgeStandbyList() {
    IntPtr p = Marshal.AllocHGlobal(4);
    try {
      Marshal.WriteInt32(p, 4);
      return NtSetSystemInformation(80, p, 4);
    } finally { Marshal.FreeHGlobal(p); }
  }
}
'@
  $privProfile = [HbMemoryNative]::EnablePrivilege('SeProfileSingleProcessPrivilege')
  $privQuota = [HbMemoryNative]::EnablePrivilege('SeIncreaseQuotaPrivilege')
  $ntStatus = 0
  if ($privProfile -eq 0) { $ntStatus = [HbMemoryNative]::PurgeStandbyList() }
  [pscustomobject]@{ privProfile = $privProfile; privQuota = $privQuota; ntStatus = $ntStatus } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`;

// ===== Trim de working sets de processos ociosos =====
// __EXCLUDE_PIDS__ é substituído só por inteiros validados no JS (pid do app).
const PS_TRIM_IDLE = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HbTrimNative {
  [DllImport("psapi.dll", SetLastError = true)]
  static extern bool EmptyWorkingSet(IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll")]
  static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  public static int ForegroundPid() {
    uint pid = 0;
    GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    return (int)pid;
  }
  // PROCESS_QUERY_INFORMATION (0x0400) | PROCESS_SET_QUOTA (0x0100)
  public static int Trim(int pid) {
    IntPtr h = OpenProcess(0x0500, false, pid);
    if (h == IntPtr.Zero) return Marshal.GetLastWin32Error();
    try {
      if (!EmptyWorkingSet(h)) return Marshal.GetLastWin32Error();
      return 0;
    } finally { CloseHandle(h); }
  }
}
'@
  $excludeNames = @('System','Registry','smss','csrss','wininit','winlogon','services','lsass','svchost','dwm','explorer','fontdrvhost','Memory Compression','Secure System','Idle','spoolsv','SearchIndexer','MsMpEng')
  $excludePids = @(__EXCLUDE_PIDS__)
  $foregroundPid = [HbTrimNative]::ForegroundPid()
  $minWs = 32MB
  function Sample-Procs {
    $map = @{}
    foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
      try {
        if ($p.WorkingSet64 -lt $minWs) { continue }
        $map[[int]$p.Id] = [pscustomobject]@{
          id = [int]$p.Id; name = [string]$p.ProcessName
          ws = [double]$p.WorkingSet64
          cpuMs = [double]$p.TotalProcessorTime.TotalMilliseconds
          start = [string]$p.StartTime.Ticks
        }
      } catch {}
    }
    return $map
  }
  $first = Sample-Procs
  Start-Sleep -Milliseconds 700
  $second = Sample-Procs
  $candidates = @()
  foreach ($id in $second.Keys) {
    $now = $second[$id]
    $before = $first[$id]
    if ($null -eq $before) { continue }
    if ($before.start -ne $now.start) { continue }
    if ($excludeNames -contains $now.name) { continue }
    if ($excludePids -contains $id) { continue }
    if ($id -eq $PID -or $id -eq $foregroundPid) { continue }
    $cpuDelta = $now.cpuMs - $before.cpuMs
    if ($cpuDelta -gt 20) { continue }
    $candidates += [pscustomobject]@{ id = $id; name = $now.name; ws = $now.ws; cpuDeltaMs = [math]::Round($cpuDelta, 1) }
  }
  $candidates = @($candidates | Sort-Object ws -Descending | Select-Object -First 80)
  $trimmed = @()
  $failed = 0
  foreach ($c in $candidates) {
    $rc = [HbTrimNative]::Trim([int]$c.id)
    if ($rc -ne 0) { $failed++; continue }
    $afterWs = $null
    try { $afterWs = [double](Get-Process -Id $c.id -ErrorAction Stop).WorkingSet64 } catch {}
    $trimmed += [pscustomobject]@{ name = $c.name; id = $c.id; wsBefore = $c.ws; wsAfter = $afterWs }
  }
  [pscustomobject]@{
    candidates = $candidates.Count
    trimmedCount = $trimmed.Count
    failedCount = $failed
    foregroundPid = $foregroundPid
    trimmed = @($trimmed | Select-Object -First 12)
    wsBeforeBytes = [double](($trimmed | Measure-Object wsBefore -Sum).Sum)
    wsAfterBytes = [double](($trimmed | Where-Object { $null -ne $_.wsAfter } | Measure-Object wsAfter -Sum).Sum)
    wsAfterMeasured = @($trimmed | Where-Object { $null -ne $_.wsAfter }).Count
  } | ConvertTo-Json -Compress -Depth 4
} catch {
  [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const PS_CLEAR_CLIPBOARD = `
$ErrorActionPreference = 'Stop'
${PS_MEASURE_EXTRAS}
try {
  $before = Measure-Clipboard
  Add-Type -AssemblyName PresentationCore -ErrorAction Stop
  [System.Windows.Clipboard]::Clear()
  Start-Sleep -Milliseconds 150
  $after = Measure-Clipboard
  [pscustomobject]@{ before = $before; after = $after } | ConvertTo-Json -Compress -Depth 4
} catch {
  [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const PS_EMPTY_RECYCLE = `
$ErrorActionPreference = 'Stop'
${PS_MEASURE_EXTRAS}
try {
  $before = Measure-RecycleBin
  if ($null -ne $before -and $before.count -gt 0) {
    Clear-RecycleBin -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300
  }
  $after = Measure-RecycleBin
  [pscustomobject]@{ before = $before; after = $after } | ConvertTo-Json -Compress -Depth 4
} catch {
  [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const snapSubset = (s) => ({
  at: s.at,
  totalBytes: s.totalBytes,
  availableBytes: s.availableBytes,
  usedBytes: s.usedBytes,
  usedPct: s.usedPct,
  standbyBytes: s.standbyBytes,
  modifiedBytes: s.modifiedBytes,
  freeZeroBytes: s.freeZeroBytes,
});

/**
 * Executa uma ação da allowlist medindo antes/depois.
 * @param {string} action id em MEMORY_ACTIONS
 * @param {{admin?: boolean, excludePids?: number[]}} opts
 * @returns {Promise<{ok:boolean, code?:string, error?:string, message?:string,
 *   action:string, before?:object, after?:object, delta?:object,
 *   detail?:object, lines?:string[]}>}
 */
async function runMemoryAction(action, { admin = false, excludePids = [] } = {}) {
  const meta = MEMORY_ACTIONS[action];
  if (!meta) return { ok: false, action, error: `Ação de memória não reconhecida: ${action}` };
  if (!IS_WIN) {
    return { ok: false, action, code: 'unsupported_platform', error: 'Painel de memória disponível apenas no Windows.' };
  }
  if (meta.admin && !admin) {
    return {
      ok: false, action, code: 'admin_required',
      error: 'Liberar o standby cache exige administrador: o Windows só aceita o purge (NtSetSystemInformation) com privilégio elevado. Reinicie o Honest Boost como administrador e tente de novo.',
    };
  }

  const before = await getMemorySnapshot({ admin, force: true });
  let detail = {};
  let failure = null;

  try {
    if (action === 'purge-standby') {
      const r = await runPsJson(PS_PURGE_STANDBY, { timeout: 30000 });
      detail = { privProfile: num(r.privProfile), privQuota: num(r.privQuota), ntStatus: num(r.ntStatus) };
      if (detail.privProfile !== 0) {
        failure = {
          code: 'admin_required',
          error: `O Windows negou o privilégio SeProfileSingleProcessPrivilege (erro ${detail.privProfile}). Isso acontece sem elevação: reinicie o Honest Boost como administrador.`,
        };
      } else if (detail.ntStatus !== 0) {
        const hex = `0x${(detail.ntStatus >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
        failure = { code: 'ntstatus', error: `NtSetSystemInformation recusou o purge do standby (NTSTATUS ${hex}). Nada foi liberado.` };
      }
    } else if (action === 'trim-working-sets') {
      const pids = [...new Set(excludePids.filter((p) => Number.isInteger(p) && p > 0))];
      const script = PS_TRIM_IDLE.replace('__EXCLUDE_PIDS__', pids.length ? pids.join(',') : '0');
      const r = await runPsJson(script, { timeout: 45000 });
      detail = {
        candidates: num(r.candidates) || 0,
        trimmedCount: num(r.trimmedCount) || 0,
        failedCount: num(r.failedCount) || 0,
        wsBeforeBytes: num(r.wsBeforeBytes),
        wsAfterBytes: num(r.wsAfterBytes),
        wsAfterMeasured: num(r.wsAfterMeasured) || 0,
        trimmed: Array.isArray(r.trimmed) ? r.trimmed.map((t) => ({
          name: String(t.name || ''), id: num(t.id),
          wsBefore: num(t.wsBefore), wsAfter: num(t.wsAfter),
        })) : [],
      };
      if (detail.candidates > 0 && detail.trimmedCount === 0) {
        failure = {
          code: admin ? 'trim_failed' : 'admin_required',
          error: admin
            ? `Nenhum dos ${detail.candidates} processos ociosos aceitou o trim (EmptyWorkingSet negado).`
            : `Nenhum dos ${detail.candidates} processos ociosos aceitou o trim sem elevação. Reiniciar como administrador alcança processos de outros usuários/sistema.`,
        };
      }
    } else if (action === 'clear-clipboard') {
      const r = await runPsJson(PS_CLEAR_CLIPBOARD, { timeout: 20000, sta: true });
      detail = { clipboardBefore: r.before || null, clipboardAfter: r.after || null };
      const afterFormats = num(r.after && r.after.formats);
      if (afterFormats == null) {
        failure = { code: 'verify_failed', error: 'Não consegui conferir a área de transferência depois de limpar.' };
      } else if (afterFormats > 0) {
        failure = { code: 'partial', error: `A área de transferência ainda tem ${afterFormats} formato(s) após a limpeza (outro app pode ter recopiado).` };
      }
    } else if (action === 'empty-recycle-bin') {
      const r = await runPsJson(PS_EMPTY_RECYCLE, { timeout: 90000, sta: true });
      detail = { recycleBefore: r.before || null, recycleAfter: r.after || null };
      const afterCount = num(r.after && r.after.count);
      if (afterCount == null) {
        failure = { code: 'verify_failed', error: 'Não consegui medir a Lixeira depois de esvaziar.' };
      } else if (afterCount > 0) {
        failure = { code: 'partial', error: `A Lixeira ainda tem ${afterCount} item(ns) — algum arquivo pode estar em uso ou exigir administrador.` };
      }
    }
  } catch (e) {
    failure = { code: 'action_failed', error: e.message };
  }

  const after = await getMemorySnapshot({ admin, force: true });
  const delta = {
    // Assinados de propósito: variação real medida, sem clamp para zero.
    availableBytes: before.availableBytes != null && after.availableBytes != null
      ? after.availableBytes - before.availableBytes : null,
    standbyFreedBytes: before.standbyBytes != null && after.standbyBytes != null
      ? before.standbyBytes - after.standbyBytes : null,
    usedBytes: before.usedBytes != null && after.usedBytes != null
      ? after.usedBytes - before.usedBytes : null,
  };

  const lines = [];
  let message = '';
  if (action === 'purge-standby') {
    lines.push(`Standby cache: ${fmtMB(before.standbyBytes)} → ${fmtMB(after.standbyBytes)} (liberados ${fmtMB(delta.standbyFreedBytes)})`);
    lines.push(`Disponível: ${fmtGB(before.availableBytes)} → ${fmtGB(after.availableBytes)} (variação ${fmtMB(delta.availableBytes)})`);
    message = failure ? failure.error
      : `Standby liberado: ${fmtMB(delta.standbyFreedBytes)} saíram do cache (disponível variou ${fmtMB(delta.availableBytes)}).`;
  } else if (action === 'trim-working-sets') {
    const wsFreed = detail.wsBeforeBytes != null && detail.wsAfterBytes != null && detail.wsAfterMeasured === detail.trimmedCount
      ? detail.wsBeforeBytes - detail.wsAfterBytes : null;
    detail.wsFreedBytes = wsFreed;
    lines.push(`Processos ociosos candidatos: ${detail.candidates || 0} · trim aplicado: ${detail.trimmedCount || 0} · negados: ${detail.failedCount || 0}`);
    if (wsFreed != null) lines.push(`Working sets: ${fmtMB(detail.wsBeforeBytes)} → ${fmtMB(detail.wsAfterBytes)} (saíram da RAM ${fmtMB(wsFreed)}, viram standby/modificada)`);
    lines.push(`Disponível: ${fmtGB(before.availableBytes)} → ${fmtGB(after.availableBytes)} (variação ${fmtMB(delta.availableBytes)})`);
    for (const t of (detail.trimmed || []).slice(0, 6)) {
      lines.push(`· ${t.name} (PID ${t.id}): ${fmtMB(t.wsBefore)} → ${fmtMB(t.wsAfter)}`);
    }
    message = failure ? failure.error
      : detail.trimmedCount === 0
        ? 'Nenhum processo ocioso acima de 32 MB encontrado — nada para trimar.'
        : `Trim em ${detail.trimmedCount} processo(s) ocioso(s)${wsFreed != null ? `: ${fmtMB(wsFreed)} de working set saíram da RAM` : ''}.`;
  } else if (action === 'clear-clipboard') {
    const b = detail.clipboardBefore || {};
    const a = detail.clipboardAfter || {};
    const textFreed = num(b.textBytes);
    lines.push(`Formatos na área de transferência: ${num(b.formats) ?? '—'} → ${num(a.formats) ?? '—'}`);
    if (textFreed != null) lines.push(`Texto copiado medido antes: ${fmtMB(textFreed)} (${textFreed.toLocaleString('pt-BR')} bytes UTF-16)`);
    if (b.hasImage) lines.push('Havia uma imagem copiada (tamanho não medido — só o formato).');
    if (b.hasFiles) lines.push('Havia arquivos copiados (referência, não o conteúdo).');
    message = failure ? failure.error
      : (num(b.formats) === 0
        ? 'A área de transferência já estava vazia.'
        : `Área de transferência limpa${textFreed != null ? ` (${fmtMB(textFreed)} de texto)` : ''}. O histórico do Win+V não é apagado por esta ação.`);
  } else if (action === 'empty-recycle-bin') {
    const b = detail.recycleBefore || {};
    const a = detail.recycleAfter || {};
    const freed = num(b.bytes) != null && num(a.bytes) != null ? b.bytes - a.bytes : null;
    detail.freedBytes = freed;
    lines.push(`Lixeira: ${num(b.count) ?? '—'} item(ns), ${fmtMB(num(b.bytes))} → ${num(a.count) ?? '—'} item(ns), ${fmtMB(num(a.bytes))}`);
    if (b.truncated || a.truncated) lines.push('Medição parcial: Lixeira grande demais para somar tudo (limite de 100 mil itens visitados).');
    lines.push('É espaço em disco liberado, não RAM.');
    message = failure ? failure.error
      : (num(b.count) === 0
        ? 'A Lixeira já estava vazia.'
        : `Lixeira esvaziada: ${fmtMB(freed)} de disco liberados (${num(b.count)} item(ns)).`);
  }

  return {
    ok: !failure,
    ...(failure ? { code: failure.code, error: failure.error } : {}),
    action,
    message,
    before: snapSubset(before),
    after: snapSubset(after),
    delta,
    detail,
    lines,
  };
}

module.exports = {
  MEMORY_ACTIONS,
  getMemorySnapshot,
  runMemoryAction,
  // Exportados para validação local (sem Windows) dos cálculos/formatos.
  _internals: { fmtMB, fmtGB, normalizeSnapshot, snapSubset },
};

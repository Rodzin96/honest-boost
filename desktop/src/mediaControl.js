'use strict';
// ============================================================
// mediaControl.js — Honest Boost
// Controle de mídia local via Windows SMTC (System Media
// Transport Controls): lê a sessão atual (Spotify, Chrome/
// YouTube, qualquer player) e envia play/pause/próxima/
// anterior — sem login e sem API externa.
//
// Como: um processo PowerShell persistente (sessão interativa
// do usuário) faz a interop WinRT com
// GlobalSystemMediaTransportControlsSessionManager e responde
// 1 linha JSON por comando recebido no stdin:
//   NOW | PLAY | PAUSE | TOGGLE | NEXT | PREV | QUIT
// Processo persistente evita spawnar PowerShell a cada poll
// (a interop WinRT leva ~1s para aquecer). Ele morre sozinho
// após IDLE_MS sem uso e é morto em qualquer timeout.
//
// Fallback: sem sessão SMTC (ou Try* retornando false), os
// comandos viram teclas de mídia (keybd_event), que o Windows
// entrega ao player atual — mesmo efeito do teclado multimídia.
//
// Thumbnail: NÃO lida. Testado no Windows 11 real: o stream da
// capa (IRandomAccessStreamWithContentType) volta como
// __ComObject sem métodos projetados no PowerShell e a leitura
// trava; a UI usa ícone. Título/artista/status/timeline e os
// controles funcionam (validado na sessão interativa; na
// sessão 0 de serviço o SMTC nem existe — o app roda na
// sessão do usuário, então está coberto).
// ============================================================
const { spawn } = require('child_process');

const IDLE_MS = 60 * 1000;        // mata o PS após 1 min sem comandos
const CMD_TIMEOUT_MS = 6000;      // teto por comando (interop lenta no 1º uso)
const CACHE_MS = 1800;            // cache da leitura (UI faz poll de 2s)

const ACTIONS = new Set(['play', 'pause', 'toggle', 'next', 'previous']);

// Script do processo persistente. Sem interpolação de dados do
// usuário: os comandos são palavras fixas da allowlist acima.
const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$script:ready = $false
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  })[0]
  $script:ready = $true
} catch {}
function Await($op, $type) {
  $m = $script:asTask.MakeGenericMethod($type)
  $t = $m.Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  return $t.Result
}
function Get-Session {
  if (-not $script:ready) { return $null }
  try {
    $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    return $mgr.GetCurrentSession()
  } catch { return $null }
}
function Send-MediaKey([byte]$vk) {
  try {
    if (-not ('HbMediaKeys' -as [type])) {
      Add-Type -Namespace Hb -Name MediaKeys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);'
    }
    [Hb.MediaKeys]::keybd_event($vk, 0, 0, [System.UIntPtr]::Zero)
    [Hb.MediaKeys]::keybd_event($vk, 0, 2, [System.UIntPtr]::Zero)
    return $true
  } catch { return $false }
}
function Read-Now {
  $session = Get-Session
  if ($null -eq $session) { return @{ ok = $true; session = $null } }
  try {
    $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $playback = $session.GetPlaybackInfo()
    $timeline = $session.GetTimelineProperties()
    $updated = $null
    try { $updated = $timeline.LastUpdatedTime.ToUnixTimeMilliseconds() } catch {}
    return @{ ok = $true; session = @{
      title = [string]$props.Title
      artist = [string]$props.Artist
      album = [string]$props.AlbumTitle
      status = [string]$playback.PlaybackStatus
      sourceApp = [string]$session.SourceAppUserModelId
      positionSec = [math]::Round($timeline.Position.TotalSeconds, 1)
      durationSec = [math]::Round($timeline.EndTime.TotalSeconds, 1)
      timelineUpdatedAt = $updated
    } }
  } catch {
    return @{ ok = false; error = 'read_failed' }
  }
}
function Do-Control([string]$action) {
  $session = Get-Session
  $done = $false
  if ($null -ne $session) {
    try {
      $op = $null
      switch ($action) {
        'PLAY'   { $op = $session.TryPlayAsync() }
        'PAUSE'  { $op = $session.TryPauseAsync() }
        'TOGGLE' {
          $st = [string]$session.GetPlaybackInfo().PlaybackStatus
          if ($st -eq 'Playing') { $op = $session.TryPauseAsync() } else { $op = $session.TryPlayAsync() }
        }
        'NEXT'   { $op = $session.TrySkipNextAsync() }
        'PREV'   { $op = $session.TrySkipPreviousAsync() }
      }
      if ($null -ne $op) { $done = [bool](Await $op ([bool])) }
    } catch { $done = $false }
  }
  if (-not $done) {
    $vk = switch ($action) { 'NEXT' { 0xB0 } 'PREV' { 0xB1 } default { 0xB3 } }
    $done = Send-MediaKey ([byte]$vk)
    return @{ ok = [bool]$done; via = 'media-key' }
  }
  return @{ ok = $true; via = 'smtc' }
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $cmd = $line.Trim().ToUpperInvariant()
  if ($cmd -eq 'QUIT') { break }
  $result = switch ($cmd) {
    'NOW'    { Read-Now }
    'PLAY'   { Do-Control 'PLAY' }
    'PAUSE'  { Do-Control 'PAUSE' }
    'TOGGLE' { Do-Control 'TOGGLE' }
    'NEXT'   { Do-Control 'NEXT' }
    'PREV'   { Do-Control 'PREV' }
    default  { @{ ok = $false; error = 'unknown_command' } }
  }
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}
`;

let proc = null;
let procBuffer = '';
let pending = null;          // { resolve, timer } — 1 comando por vez
let queue = Promise.resolve();
let idleTimer = null;
let cache = { at: 0, value: null };
let inFlightNow = null;

function killProc() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (proc) {
    try { proc.stdin.write('QUIT\n'); } catch {}
    const p = proc;
    proc = null;
    setTimeout(() => { try { p.kill(); } catch {} }, 400).unref?.();
  }
  if (pending) {
    const { resolve, timer } = pending;
    pending = null;
    clearTimeout(timer);
    resolve({ ok: false, error: 'media_process_closed' });
  }
}

function ensureProc() {
  if (proc && !proc.killed) return proc;
  const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  proc = spawn('powershell', [
    '-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', encoded,
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  procBuffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    procBuffer += chunk;
    let idx;
    while ((idx = procBuffer.indexOf('\n')) >= 0) {
      const line = procBuffer.slice(0, idx).trim();
      procBuffer = procBuffer.slice(idx + 1);
      if (!line || !pending) continue;
      const { resolve, timer } = pending;
      pending = null;
      clearTimeout(timer);
      try { resolve(JSON.parse(line)); }
      catch { resolve({ ok: false, error: 'media_bad_response' }); }
    }
  });
  proc.on('error', () => killProc());
  proc.on('exit', () => {
    if (proc) { proc = null; }
    if (pending) {
      const { resolve, timer } = pending;
      pending = null;
      clearTimeout(timer);
      resolve({ ok: false, error: 'media_process_closed' });
    }
  });
  return proc;
}

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(killProc, IDLE_MS);
  idleTimer.unref?.();
}

function sendCommand(cmd) {
  // Serializa: o protocolo é 1 resposta por comando, na ordem.
  const run = () => new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'windows_only' });
    let p;
    try { p = ensureProc(); } catch { return resolve({ ok: false, error: 'media_spawn_failed' }); }
    armIdle();
    const timer = setTimeout(() => {
      // Interop travou: mata o processo (próximo comando sobe um novo)
      // e resolve com erro em vez de pendurar a UI.
      if (pending && pending.timer === timer) pending = null;
      killProc();
      resolve({ ok: false, error: 'media_timeout' });
    }, CMD_TIMEOUT_MS);
    timer.unref?.();
    pending = { resolve, timer };
    try { p.stdin.write(cmd + '\n'); }
    catch {
      pending = null;
      clearTimeout(timer);
      killProc();
      resolve({ ok: false, error: 'media_write_failed' });
    }
  });
  queue = queue.then(run, run);
  return queue;
}

function normalizeSession(s) {
  if (!s || typeof s !== 'object') return null;
  const status = String(s.status || '');
  return {
    title: String(s.title || '').slice(0, 300),
    artist: String(s.artist || '').slice(0, 200),
    album: String(s.album || '').slice(0, 200),
    status,                                   // Playing|Paused|Stopped|...
    playing: status === 'Playing',
    sourceApp: String(s.sourceApp || '').slice(0, 120),
    positionSec: typeof s.positionSec === 'number' ? s.positionSec : null,
    durationSec: typeof s.durationSec === 'number' && s.durationSec > 0 ? s.durationSec : null,
    timelineUpdatedAt: typeof s.timelineUpdatedAt === 'number' ? s.timelineUpdatedAt : null,
    // Controls.* do WinRT trava via interop PowerShell (testado);
    // deriva do status — os botões seguem funcionais via Try*/tecla.
    canPlay: status !== 'Playing',
    canPause: status === 'Playing',
    canNext: true,
    canPrevious: true,
  };
}

/** Sessão atual (cache de ~1,8s; force ignora o cache). */
async function getNow({ force = false } = {}) {
  if (process.platform !== 'win32') return { ok: true, session: null };
  if (!force && cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  if (inFlightNow) return inFlightNow;
  inFlightNow = sendCommand('NOW')
    .then((r) => {
      const value = r && r.ok
        ? { ok: true, session: normalizeSession(r.session) }
        : { ok: false, error: (r && r.error) || 'media_unavailable', session: null };
      if (value.ok) cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => { inFlightNow = null; });
  return inFlightNow;
}

const CMD_BY_ACTION = { play: 'PLAY', pause: 'PAUSE', toggle: 'TOGGLE', next: 'NEXT', previous: 'PREV' };

/** play|pause|toggle|next|previous (allowlist). Devolve a sessão fresca. */
async function control(action) {
  if (!ACTIONS.has(action)) return { ok: false, error: 'invalid_action' };
  if (process.platform !== 'win32') return { ok: false, error: 'windows_only' };
  const r = await sendCommand(CMD_BY_ACTION[action]);
  cache = { at: 0, value: null };
  // Dá um respiro para o player atualizar a sessão antes de reler.
  await new Promise((res) => setTimeout(res, 350));
  const now = await getNow({ force: true });
  return {
    ok: !!(r && r.ok),
    via: r && r.via ? r.via : null,
    error: r && r.ok ? null : ((r && r.error) || 'media_control_failed'),
    session: now.session,
  };
}

function shutdown() { killProc(); }

module.exports = { getNow, control, shutdown, ACTIONS };

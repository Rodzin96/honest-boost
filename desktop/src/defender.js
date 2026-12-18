'use strict';
// ============================================================
// defender.js — Honest Boost
// Estado real do Microsoft Defender e verificação rápida sob demanda.
// Fonte: cmdlets Get-MpComputerStatus / Start-MpScan. Se o Defender não estiver
// disponível (outro antivírus ativo, serviço parado), o erro é devolvido ao
// renderer em vez de ser apresentado como "protegido".
// ============================================================
const { execFile } = require('child_process');
const scanCache = require('./scanCache');

function runPs(script, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        ok: !err,
        out: String(stdout || '').trim(),
        error: err ? String(stderr || err.message || 'falha').trim().slice(0, 240) : null,
      })
    );
  });
}

/**
 * Lê o estado do Defender. Datas saem em ISO 8601 (o ConvertTo-Json do PS 5.1
 * produziria "/Date(…)/", difícil de ler).
 */
async function getDefenderStatus() {
  if (process.platform !== 'win32') return { ok: false, error: 'Requer Windows' };
  // Get-MpComputerStatus levou ~13s no PC de referência: cache 3min + SWR
  // para a aba Segurança abrir na hora nas visitas seguintes.
  return scanCache.cached('defender:status', 3 * 60 * 1000, _getDefenderStatusNow);
}

async function _getDefenderStatusNow() {
  const script = `
    try {
      $s = Get-MpComputerStatus -ErrorAction Stop
      [pscustomobject]@{
        amService = [bool]$s.AMServiceEnabled
        realTime  = [bool]$s.RealTimeProtectionEnabled
        quickScan = if ($s.QuickScanEndTime) { $s.QuickScanEndTime.ToString('o') } else { $null }
        signatures = if ($s.AntivirusSignatureLastUpdated) { $s.AntivirusSignatureLastUpdated.ToString('o') } else { $null }
      } | ConvertTo-Json -Compress
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `;
  const res = await runPs(script, 20000);
  if (!res.ok) return { ok: false, error: res.error || 'Falha ao consultar o Defender.' };
  if (!res.out || res.out.startsWith('ERR:')) {
    return { ok: false, error: res.out ? res.out.slice(4, 240) : 'Defender indisponível.' };
  }
  try {
    const d = JSON.parse(res.out);
    return {
      ok: true,
      amService: !!d.amService,
      realTime: !!d.realTime,
      quickScan: d.quickScan || null,
      signatures: d.signatures || null,
    };
  } catch {
    return { ok: false, error: 'Resposta inesperada do Defender.' };
  }
}

/**
 * Verificação rápida. Start-MpScan bloqueia até terminar, então o timeout é
 * alto; a UI mostra progresso enquanto espera.
 */
async function runQuickScan() {
  if (process.platform !== 'win32') return { ok: false, error: 'Requer Windows' };
  const res = await runPs('Start-MpScan -ScanType QuickScan -ErrorAction Stop; Write-Output OK', 30 * 60 * 1000);
  scanCache.invalidate('defender:');
  if (!res.ok || !res.out.includes('OK')) {
    return { ok: false, error: res.error || 'A verificação não foi concluída.' };
  }
  return { ok: true };
}

module.exports = { getDefenderStatus, runQuickScan };

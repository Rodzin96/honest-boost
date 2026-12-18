'use strict';
// ============================================================
// gpuMsi.js — Honest Boost
// Message-Signaled Interrupts (MSI) para placas de vídeo PCI.
//
// Valores (convenção do MSI Utility, verificar no hardware antes de distribuir):
//   MSISupported  DWORD  1 = MSI ligado, 0 = desligado (ausente = padrão do Windows)
//   DevicePriority DWORD 0 = indefinida, 1 = baixa, 2 = normal, 3 = alta
//
// Toda escrita grava antes o valor anterior (prev). O revert restaura esse
// valor — ou remove a chave, se ela não existia. Mudança exige administrador
// (HKLM) e só passa a valer após reiniciar o Windows.
// ============================================================
const { execFile } = require('child_process');
const scanCache = require('./scanCache');

const PRIORITY_LABELS = { 0: 'Indefinida', 1: 'Baixa', 2: 'Normal', 3: 'Alta' };

function runPs(script, timeout = 10000) {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout },
      (err, stdout) => resolve({ ok: !err, out: String(stdout || '').trim() })
    );
  });
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

// PNP ID estrito de dispositivo PCI: sem isto, um pnpId como
// "PCI\..\..\SOFTWARE\..." escapava da subárvore Enum e gravava
// MSISupported/DevicePriority em chave arbitrária do HKLM (app elevado).
// Formato real: PCI\VEN_10DE&DEV_2684&SUBSYS_XXXX&REV_A1\4&1A2B&0&0019
const PNP_ID_RE = /^PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}(&SUBSYS_[0-9A-F]{8})?(&REV_[0-9A-F]{2})?\\[0-9A-F]+(&[0-9A-F]+)*$/i;
function isValidPnpId(pnpId) {
  return typeof pnpId === 'string' && PNP_ID_RE.test(pnpId);
}
const msiPath = (pnp) => `HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\${pnp}\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties`;

/**
 * Consulta o status MSI atual de todas as placas de vídeo PCI instaladas.
 */
async function getGpuMsiStatus() {
  if (process.platform !== 'win32') return [];
  return scanCache.cached('gpu:msi', 2 * 60 * 1000, _getGpuMsiStatusNow);
}

async function _getGpuMsiStatusNow() {

  const script = `
    $gpus = Get-CimInstance Win32_VideoController | Where-Object { $_.PNPDeviceID -like 'PCI*' }
    foreach ($gpu in $gpus) {
      $pnp = $gpu.PNPDeviceID
      $path = "HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$pnp\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties"
      $msi = (Get-ItemProperty -Path $path -Name MSISupported -ErrorAction SilentlyContinue).MSISupported
      $priority = (Get-ItemProperty -Path $path -Name DevicePriority -ErrorAction SilentlyContinue).DevicePriority
      Write-Output "$($gpu.Name)|$pnp|$msi|$priority"
    }
  `;

  const res = await runPs(script);
  if (!res.ok || !res.out) return [];

  const lines = res.out.split(/\r?\n/).filter(Boolean);
  return lines.map((line) => {
    const [name, pnp, msi, priority] = line.split('|');
    const prio = priority === '' || priority === undefined ? null : Number(priority);
    return {
      name,
      pnp,
      msiEnabled: msi === '1',
      // Ausente = o Windows usa o padrão; não inventamos um valor.
      devicePriority: prio,
      devicePriorityLabel: prio === null ? 'Padrão do Windows' : (PRIORITY_LABELS[prio] || String(prio)),
    };
  });
}

/**
 * Liga ou desliga o MSI da GPU. Devolve o valor anterior para o rollback.
 * @param {string} pnpId Identificador PNP do dispositivo PCI
 * @param {boolean} enable true liga (prioridade alta), false desliga
 */
async function setGpuMsiMode(pnpId, enable = true) {
  if (process.platform !== 'win32') return { ok: false, error: 'Requer Windows' };
  if (!isValidPnpId(pnpId)) return { ok: false, error: 'Dispositivo PCI inválido' };

  const msiVal = enable ? 1 : 0;
  const script = `
    $pnp = ${psQuote(pnpId)}
    $path = ${psQuote(msiPath(pnpId))}
    $prevMsi = (Get-ItemProperty -Path $path -Name MSISupported -ErrorAction SilentlyContinue).MSISupported
    $prevPri = (Get-ItemProperty -Path $path -Name DevicePriority -ErrorAction SilentlyContinue).DevicePriority
    Write-Output ("PREV|" + $prevMsi + "|" + $prevPri)
    if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
    Set-ItemProperty -Path $path -Name MSISupported -Type DWord -Value ${msiVal} -Force
    ${enable ? 'Set-ItemProperty -Path $path -Name DevicePriority -Type DWord -Value 3 -Force' : ''}
    Write-Output "OK"
  `;

  const res = await runPs(script);
  scanCache.invalidate('gpu:msi');
  if (!res.ok || !res.out.includes('OK')) {
    return { ok: false, error: 'Falha ao alterar o registro. Execute o Honest Boost como administrador.' };
  }
  const prevLine = res.out.split(/\r?\n/).find((l) => l.startsWith('PREV|')) || 'PREV||';
  const [, pm, pp] = prevLine.split('|');
  const prev = {
    msi: pm === '' || pm === undefined ? null : Number(pm),
    priority: pp === '' || pp === undefined ? null : Number(pp),
  };
  return {
    ok: true,
    pnp: pnpId,
    prev,
    message: enable
      ? 'Modo MSI ativado (prioridade alta). Reinicie o Windows para aplicar.'
      : 'Modo MSI desativado. Reinicie o Windows para aplicar.',
  };
}

/**
 * Restaura o MSI ao valor anterior registrado em prev. Chave ausente antes →
 * remove a chave (volta ao padrão do Windows).
 */
async function revertGpuMsiMode(pnpId, prev) {
  if (process.platform !== 'win32') return { ok: false, error: 'Requer Windows' };
  if (!isValidPnpId(pnpId)) return { ok: false, error: 'Dispositivo PCI inválido' };
  if (!prev || typeof prev !== 'object') return { ok: false, error: 'Estado anterior ausente' };

  const restoreLine = (name, value) => (value === null || value === undefined)
    ? `if (Test-Path $path) { Remove-ItemProperty -Path $path -Name ${name} -ErrorAction SilentlyContinue }`
    : `if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }; Set-ItemProperty -Path $path -Name ${name} -Type DWord -Value ${Number(value)} -Force`;

  const script = `
    $path = ${psQuote(msiPath(pnpId))}
    ${restoreLine('MSISupported', prev.msi)}
    ${restoreLine('DevicePriority', prev.priority)}
    Write-Output "OK"
  `;
  const res = await runPs(script);
  scanCache.invalidate('gpu:msi');
  if (!res.ok || !res.out.includes('OK')) {
    return { ok: false, error: 'Falha ao restaurar o registro. Execute como administrador.' };
  }
  return { ok: true, message: 'Modo MSI restaurado ao estado anterior. Reinicie o Windows para aplicar.' };
}

module.exports = {
  isValidPnpId,
  getGpuMsiStatus,
  setGpuMsiMode,
  revertGpuMsiMode,
  PRIORITY_LABELS,
};

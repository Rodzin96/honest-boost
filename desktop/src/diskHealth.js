'use strict';
// ============================================================
// diskHealth.js — Honest Boost
// Saúde do SSD/HDD via SMART (Get-PhysicalDisk +
// Get-StorageReliabilityCounter) e driver de GPU instalado
// (Win32_VideoController). Somente leitura, via PowerShell com
// execFile + timeout + JSON. Campo que o Windows não expõe volta
// null — nunca inventamos temperatura/desgaste/horas.
// ============================================================
const path = require('path');
const { execFile } = require('child_process');
const scanCache = require('./scanCache');

const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';

function runPsJson(script, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || '').trim().slice(0, 300) || err.message));
      const text = String(stdout || '').trim();
      if (!text) return resolve([]);
      try {
        const parsed = JSON.parse(text);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (e) {
        reject(new Error('Resposta inválida do PowerShell: ' + e.message));
      }
    });
  });
}

const numOrNull = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const strOrNull = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

async function getDiskHealth() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Saúde SMART disponível apenas no Windows.', disks: [] };
  }
  return scanCache.cached('disk:health', 5 * 60 * 1000, _getDiskHealthNow);
}

async function _getDiskHealthNow() {
  // Get-StorageReliabilityCounter exige elevação em algumas máquinas;
  // sem admin ele pode vir vazio — os campos viram null, sem inventar.
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Get-PhysicalDisk | ForEach-Object {',
    '  $d = $_',
    '  $r = $d | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue',
    '  [pscustomobject]@{',
    '    FriendlyName = $d.FriendlyName',
    '    MediaType = [string]$d.MediaType',
    '    HealthStatus = [string]$d.HealthStatus',
    '    OperationalStatus = [string]($d.OperationalStatus -join ",")',
    '    Size = $d.Size',
    '    BusType = [string]$d.BusType',
    '    Temperature = if ($r) { $r.Temperature } else { $null }',
    '    TemperatureMax = if ($r) { $r.TemperatureMax } else { $null }',
    '    Wear = if ($r) { $r.Wear } else { $null }',
    '    PowerOnHours = if ($r) { $r.PowerOnHours } else { $null }',
    '    ReadErrorsTotal = if ($r) { $r.ReadErrorsTotal } else { $null }',
    '    WriteErrorsTotal = if ($r) { $r.WriteErrorsTotal } else { $null }',
    '    ReadLatencyMax = if ($r) { $r.ReadLatencyMax } else { $null }',
    '    WriteLatencyMax = if ($r) { $r.WriteLatencyMax } else { $null }',
    '  }',
    '} | ConvertTo-Json -Depth 3',
  ].join('\n');
  try {
    const rows = await runPsJson(script, 25000);
    const disks = rows.map((r) => {
      const wear = numOrNull(r.Wear);
      return {
        model: strOrNull(r.FriendlyName),
        mediaType: strOrNull(r.MediaType),
        health: strOrNull(r.HealthStatus),
        operationalStatus: strOrNull(r.OperationalStatus),
        busType: strOrNull(r.BusType),
        sizeBytes: numOrNull(r.Size),
        temperatureC: numOrNull(r.Temperature),
        temperatureMaxC: numOrNull(r.TemperatureMax),
        // Wear = % de vida consumida reportada pelo contador (0-100).
        wearPct: wear,
        lifeRemainingPct: wear === null ? null : Math.max(0, Math.min(100, 100 - wear)),
        powerOnHours: numOrNull(r.PowerOnHours),
        readErrors: numOrNull(r.ReadErrorsTotal),
        writeErrors: numOrNull(r.WriteErrorsTotal),
        readLatencyMaxMs: numOrNull(r.ReadLatencyMax),
        writeLatencyMaxMs: numOrNull(r.WriteLatencyMax),
      };
    });
    return { ok: true, disks };
  } catch (e) {
    return { ok: false, error: e.message, disks: [] };
  }
}

const VENDOR_DRIVERS = [
  { vendor: 'NVIDIA', match: /nvidia|geforce|rtx|gtx|quadro/i, url: 'https://www.nvidia.com/en-us/geforce/drivers/' },
  { vendor: 'AMD', match: /amd|radeon/i, url: 'https://www.amd.com/en/support/download/drivers.html' },
  { vendor: 'Intel', match: /intel/i, url: 'https://www.intel.com/content/www/us/en/support/detect.html' },
];

/** Aceita ISO, /Date(ms)/ do ConvertTo-Json antigo e CIM yyyyMMddHHmmss. */
function parseDriverDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const dotNet = s.match(/\/Date\((\d+)\)\//);
  if (dotNet) return new Date(Number(dotNet[1]));
  const cim = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (cim) return new Date(Date.UTC(+cim[1], +cim[2] - 1, +cim[3], +cim[4], +cim[5], +cim[6]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function getGpuDriverInfo() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Driver de GPU disponível apenas no Windows.', gpus: [] };
  }
  return scanCache.cached('gpu:driver', 10 * 60 * 1000, _getGpuDriverInfoNow);
}

async function _getGpuDriverInfoNow() {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Get-CimInstance Win32_VideoController | ForEach-Object {',
    '  [pscustomobject]@{',
    '    Name = $_.Name',
    '    DriverVersion = $_.DriverVersion',
    '    DriverDate = if ($_.DriverDate) { $_.DriverDate.ToString("yyyy-MM-ddTHH:mm:ss") } else { $null }',
    '    AdapterRAM = $_.AdapterRAM',
    '    PNPDeviceID = $_.PNPDeviceID',
    '    Status = $_.Status',
    '  }',
    '} | ConvertTo-Json -Depth 3',
  ].join('\n');
  try {
    const rows = await runPsJson(script, 20000);
    const now = Date.now();
    const gpus = rows.map((r) => {
      const name = strOrNull(r.Name);
      const date = parseDriverDate(r.DriverDate);
      const ageDays = date ? Math.max(0, Math.floor((now - date.getTime()) / 86400000)) : null;
      const vendor = VENDOR_DRIVERS.find((v) => name && v.match.test(name)) || null;
      return {
        name,
        driverVersion: strOrNull(r.DriverVersion),
        driverDate: date ? date.toISOString() : null,
        ageDays,
        veryOld: ageDays !== null && ageDays > 180,
        vendor: vendor ? vendor.vendor : null,
        officialDriverUrl: vendor ? vendor.url : null,
        adapterRamBytes: numOrNull(r.AdapterRAM),
        pnpDeviceId: strOrNull(r.PNPDeviceID),
        status: strOrNull(r.Status),
      };
    });
    return { ok: true, gpus };
  } catch (e) {
    return { ok: false, error: e.message, gpus: [] };
  }
}

module.exports = { getDiskHealth, getGpuDriverInfo, parseDriverDate };

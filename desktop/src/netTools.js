'use strict';
// ============================================================
// netTools.js — Honest Boost
// Rede avançada com medição real:
//  - qualidade: ping repetido parseado (latência, jitter = variação
//    média entre amostras consecutivas, perda de pacotes).
//  - ranking de DNS: tempo real de resolução contra cada servidor
//    (dns.Resolver direto no servidor, sem cache do Windows).
//  - troca de DNS em 1 clique com backup do anterior em userData
//    para desfazer (Set-DnsClientServerAddress; exige admin — a
//    checagem de licença/admin fica no main, como nos outros
//    handlers; aqui só validamos IP/interface antes de montar PS).
// ============================================================
const dns = require('dns');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');
const persist = require('./persist');

const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';
const PING_EXE = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'ping.exe')
  : 'ping';

const DNS_PROVIDERS = {
  cloudflare: { id: 'cloudflare', name: 'Cloudflare', servers: ['1.1.1.1', '1.0.0.1'] },
  google: { id: 'google', name: 'Google', servers: ['8.8.8.8', '8.8.4.4'] },
  quad9: { id: 'quad9', name: 'Quad9', servers: ['9.9.9.9', '149.112.112.112'] },
};
const DNS_BACKUP_FILE = 'dns-backup.json';
// Domínio de referência para medir resolução (existe e responde A).
const DNS_TEST_DOMAIN = 'example.com';

function runPs(script, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || '').trim().slice(0, 300) || err.message));
      resolve(String(stdout || '').trim());
    });
  });
}

const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/;
function validHost(host) {
  const h = String(host || '').trim();
  return h.length > 0 && h.length <= 253 && HOST_RE.test(h) && !h.includes('..');
}

/**
 * Qualidade da conexão: ping repetido.
 * opts: { host='1.1.1.1', count=20 (5..50) }
 */
function netQuality(opts = {}) {
  const host = validHost(opts.host) ? String(opts.host).trim() : '1.1.1.1';
  const count = Math.min(50, Math.max(5, Math.floor(Number(opts.count)) || 20));
  const args = process.platform === 'win32'
    ? ['-n', String(count), '-w', '1000', host]
    : ['-c', String(count), '-W', '1', host];
  return new Promise((resolve) => {
    execFile(PING_EXE, args, { windowsHide: true, timeout: count * 1200 + 5000 }, (err, stdout) => {
      const text = String(stdout || '');
      const times = [];
      const re = /(?:tempo|time)[=<]([\d.]+)\s*ms/gi;
      let m;
      while ((m = re.exec(text)) !== null) times.push(parseFloat(m[1]));
      const received = times.length;
      const lost = Math.max(0, count - received);
      if (!received) {
        return resolve({
          ok: false, host, sent: count, received: 0, lost, lossPct: 100,
          avgMs: null, minMs: null, maxMs: null, jitterMs: null, stdevMs: null,
          samples: [], error: 'Nenhuma resposta do host (timeout/perda total).',
        });
      }
      const avg = times.reduce((a, b) => a + b, 0) / received;
      let jitter = 0;
      for (let i = 1; i < times.length; i++) jitter += Math.abs(times[i] - times[i - 1]);
      jitter = times.length > 1 ? jitter / (times.length - 1) : 0;
      const variance = times.reduce((s, t) => s + (t - avg) ** 2, 0) / received;
      resolve({
        ok: true, host, sent: count, received, lost,
        lossPct: Math.round((lost / count) * 1000) / 10,
        avgMs: Math.round(avg * 10) / 10,
        minMs: Math.min(...times),
        maxMs: Math.max(...times),
        jitterMs: Math.round(jitter * 10) / 10,
        stdevMs: Math.round(Math.sqrt(variance) * 10) / 10,
        samples: times,
      });
    });
  });
}

function measureDnsServer(server, tries = 3) {
  return new Promise((resolve) => {
    const resolver = new dns.Resolver({ timeout: 3000, tries: 1 });
    try { resolver.setServers([server]); } catch { return resolve(null); }
    const samples = [];
    let done = 0;
    const next = () => {
      if (done >= tries) {
        if (!samples.length) return resolve(null);
        samples.sort((a, b) => a - b);
        return resolve({
          medianMs: Math.round(samples[Math.floor(samples.length / 2)]),
          samplesMs: samples.map((s) => Math.round(s)),
        });
      }
      done++;
      const t0 = process.hrtime.bigint();
      resolver.resolve4(DNS_TEST_DOMAIN, (err) => {
        if (!err) samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
        next();
      });
    };
    next();
  });
}

/** Ranking: DNS conhecidos + o(s) atual(is), medidos de verdade. */
async function dnsRank() {
  const current = dns.getServers().filter((s) => net.isIP(s) === 4);
  const entries = [
    ...Object.values(DNS_PROVIDERS).map((p) => ({
      id: p.id, name: p.name, servers: p.servers, primary: p.servers[0], current: false,
    })),
  ];
  for (const server of current) {
    if (!entries.some((e) => e.servers.includes(server))) {
      entries.push({ id: 'current', name: 'Atual (DHCP/manual)', servers: current, primary: server, current: true });
      break;
    }
  }
  for (const e of entries) e.current = e.servers.some((s) => current.includes(s));
  const measured = await Promise.all(entries.map(async (e) => {
    const r = await measureDnsServer(e.primary);
    return {
      ...e,
      resolveMs: r ? r.medianMs : null,
      samplesMs: r ? r.samplesMs : [],
      reachable: !!r,
      testDomain: DNS_TEST_DOMAIN,
    };
  }));
  measured.sort((a, b) => (a.resolveMs === null ? Infinity : a.resolveMs) - (b.resolveMs === null ? Infinity : b.resolveMs));
  return { ok: true, currentServers: current, ranking: measured };
}

/** Interfaces ativas com DNS IPv4 configurado (para backup/troca). */
async function listDnsInterfaces() {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Get-DnsClientServerAddress -AddressFamily IPv4 |',
    '  Where-Object { $_.InterfaceAlias -notmatch "Loopback" } |',
    '  ForEach-Object { [pscustomobject]@{',
    '    InterfaceIndex = $_.InterfaceIndex',
    '    InterfaceAlias = $_.InterfaceAlias',
    '    ServerAddresses = @($_.ServerAddresses)',
    '  } } | ConvertTo-Json -Depth 3',
  ].join('\n');
  const text = await runPs(script, 30000);
  if (!text) return [];
  const parsed = JSON.parse(text);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .filter((r) => Number.isInteger(Number(r.InterfaceIndex)))
    .map((r) => ({
      interfaceIndex: Number(r.InterfaceIndex),
      interfaceAlias: String(r.InterfaceAlias || ''),
      servers: (Array.isArray(r.ServerAddresses) ? r.ServerAddresses : [r.ServerAddresses])
        .filter((s) => net.isIP(String(s)) === 4).map(String),
    }));
}

function validServers(servers) {
  if (!Array.isArray(servers) || !servers.length || servers.length > 2) return null;
  const clean = servers.map((s) => String(s).trim());
  return clean.every((s) => net.isIP(s) === 4) ? clean : null;
}

/**
 * Troca o DNS das interfaces ativas. opts: { providerId } ou { servers }.
 * Salva o estado anterior (por interface) ANTES de trocar, uma única
 * vez por troca, para net:dns-restore devolver exatamente o que havia
 * (lista vazia = DHCP → restore usa -ResetServerAddresses).
 */
async function setDns(opts = {}) {
  if (process.platform !== 'win32') return { ok: false, error: 'Troca de DNS disponível apenas no Windows.' };
  let servers = null;
  let provider = null;
  if (opts.providerId && DNS_PROVIDERS[opts.providerId]) {
    provider = DNS_PROVIDERS[opts.providerId];
    servers = provider.servers;
  } else {
    servers = validServers(opts.servers);
  }
  if (!servers) return { ok: false, error: 'Informe um provedor conhecido (cloudflare/google/quad9) ou 1-2 servidores IPv4 válidos.' };

  const interfaces = await listDnsInterfaces();
  if (!interfaces.length) return { ok: false, error: 'Nenhuma interface de rede ativa encontrada.' };

  persist.writeJson(DNS_BACKUP_FILE, {
    savedAt: new Date().toISOString(), interfaces,
  });

  // Só entram no script inteiros e IPs já validados acima.
  const serverList = servers.map((s) => `'${s}'`).join(',');
  const lines = ['$ErrorActionPreference = "Stop"'];
  for (const iface of interfaces) {
    lines.push(`Set-DnsClientServerAddress -InterfaceIndex ${iface.interfaceIndex} -ServerAddresses @(${serverList})`);
  }
  lines.push('Clear-DnsClientCache');
  await runPs(lines.join('\n'), 30000);
  return {
    ok: true,
    provider: provider ? provider.id : null,
    servers,
    interfaces: interfaces.map((i) => i.interfaceAlias),
    previous: interfaces,
    message: `DNS alterado para ${servers.join(', ')} em ${interfaces.length} interface(s).`,
  };
}

/** Desfaz a troca usando o backup salvo por setDns. */
async function restoreDns() {
  if (process.platform !== 'win32') return { ok: false, error: 'Restaurar DNS disponível apenas no Windows.' };
  const backup = persist.readJson(DNS_BACKUP_FILE, null);
  if (!backup || !Array.isArray(backup.interfaces) || !backup.interfaces.length) {
    return { ok: false, error: 'Nenhum DNS anterior salvo para restaurar.' };
  }
  const lines = ['$ErrorActionPreference = "Stop"'];
  for (const iface of backup.interfaces) {
    const idx = Number(iface.interfaceIndex);
    if (!Number.isInteger(idx)) continue;
    const servers = validServers(iface.servers);
    if (servers) {
      lines.push(`Set-DnsClientServerAddress -InterfaceIndex ${idx} -ServerAddresses @(${servers.map((s) => `'${s}'`).join(',')})`);
    } else {
      // Estava em DHCP (sem servidor manual): volta para automático.
      lines.push(`Set-DnsClientServerAddress -InterfaceIndex ${idx} -ResetServerAddresses`);
    }
  }
  lines.push('Clear-DnsClientCache');
  await runPs(lines.join('\n'), 30000);
  return {
    ok: true,
    restored: backup.interfaces,
    message: 'DNS anterior restaurado.',
  };
}

module.exports = { DNS_PROVIDERS, netQuality, dnsRank, setDns, restoreDns, listDnsInterfaces };

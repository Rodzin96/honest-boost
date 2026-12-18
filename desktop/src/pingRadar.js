'use strict';
// ============================================================
// pingRadar.js — Honest Boost
// Diagnóstico de Ping e Rota para Datacenters de Jogos no Brasil
// ============================================================
const { execFile } = require('child_process');
const path = require('path');

const PING_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ping.exe');

// Destinos de REFERÊNCIA para medir latência até a região de São Paulo. Não são
// garantidamente os servidores usados pelos jogos: o nome diz o que o host é.
const GAME_SERVERS = [
  { id: 'valve-ref', location: 'Valve (CS2) · referência', host: '155.133.248.1' },
  { id: 'riot-ref', location: 'Riot (LoL/Valorant) · referência', host: 'br.leagueoflegends.com' },
  { id: 'aws-sa-east-1', location: 'AWS sa-east-1 (São Paulo)', host: 'dynamodb.sa-east-1.amazonaws.com' },
  { id: 'discord', location: 'Discord', host: 'discord.com' },
  { id: 'cloudflare', location: 'Cloudflare 1.1.1.1', host: '1.1.1.1' },
  { id: 'google', location: 'Google DNS 8.8.8.8', host: '8.8.8.8' }
];

function pingHost(host, count = 2, timeoutMs = 1500) {
  return new Promise((resolve) => {
    execFile(
      PING_EXE,
      ['-n', String(count), '-w', String(timeoutMs), host],
      { windowsHide: true, timeout: timeoutMs * count + 2000 },
      (err, stdout) => {
        const text = String(stdout || '');
        const times = [];
        const timeRegex = /(?:tempo|time)[=<](\d+)ms/gi;
        let match;
        while ((match = timeRegex.exec(text)) !== null) {
          times.push(parseInt(match[1], 10));
        }

        if (times.length === 0) {
          resolve({
            ok: false,
            ping: null,
            min: null,
            max: null,
            jitter: null,
            status: 'Inacessível / Timeout',
            quality: 'offline'
          });
          return;
        }

        const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
        const min = Math.min(...times);
        const max = Math.max(...times);
        const jitter = max - min;

        let quality = 'excellent';
        let status = 'Excelente (<20ms)';
        if (avg > 70) {
          quality = 'bad';
          status = 'Alto (>70ms)';
        } else if (avg > 40) {
          quality = 'regular';
          status = 'Moderado (40-70ms)';
        } else if (avg > 20) {
          quality = 'good';
          status = 'Bom (20-40ms)';
        }

        resolve({
          ok: true,
          ping: avg,
          min,
          max,
          jitter,
          quality,
          status
        });
      }
    );
  });
}

/**
 * Executa o radar de ping em paralelo para todos os servidores da lista.
 */
async function testAllServers() {
  const promises = GAME_SERVERS.map(async (server) => {
    const result = await pingHost(server.host);
    return {
      ...server,
      result
    };
  });

  return await Promise.all(promises);
}

module.exports = {
  GAME_SERVERS,
  pingHost,
  testAllServers
};

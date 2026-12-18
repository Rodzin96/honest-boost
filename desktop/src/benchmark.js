'use strict';
// ============================================================
// benchmark.js — Honest Boost
// Benchmark rápido e REAL de CPU/RAM/disco, medido nesta máquina:
//  - CPU: loop de cálculo cronometrado em chunks com setImmediate
//    (o main não trava; cada chunk dura ~40ms).
//  - RAM: alocação + escrita/leitura de um Buffer grande em chunks.
//  - Disco: arquivo temporário em os.tmpdir() (%TEMP% no Windows),
//    escrita/leitura sequencial com fsync, apagado no fim.
// Os "scores" são unidades arbitrárias derivadas das métricas
// brutas, comparáveis entre execuções NESTA máquina/versão do app
// (não são comparáveis com benchmarks de terceiros). As métricas
// brutas vão junto no retorno para a UI mostrar o dado real.
// Limitação honesta: a leitura de disco pode vir do cache de
// páginas do Windows (o Node não expõe FILE_FLAG_NO_BUFFERING),
// então readMBps pode ser maior que a velocidade física do SSD.
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const persist = require('./persist');

const HISTORY_FILE = 'bench-history.json';
const MAX_HISTORY = 20;

const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));

async function benchCpu(targetMs = 900) {
  const chunkMs = 40;
  let iterations = 0;
  let acc = 0;
  const started = process.hrtime.bigint();
  let elapsedMs = 0;
  while (elapsedMs < targetMs) {
    const chunkStart = process.hrtime.bigint();
    // Trabalho misto: ponto flutuante + inteiro, sem otimização trivial
    // do JIT eliminar o loop (o resultado é acumulado e retornado).
    let local = acc;
    for (let i = 1; i <= 20000; i++) {
      local += Math.sqrt(i * 1.7) * Math.sin(i % 360);
      local = (local * 1103515245 + 12345) % 2147483648;
    }
    acc = local;
    iterations += 20000;
    const chunkElapsed = Number(process.hrtime.bigint() - chunkStart) / 1e6;
    elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    if (chunkElapsed >= 1) await yieldLoop();
  }
  const opsPerSec = Math.round(iterations / (elapsedMs / 1000));
  return {
    iterations,
    elapsedMs: Math.round(elapsedMs),
    opsPerSec,
    // Score = centenas de milhares de iterações/s (escala comparável
    // à dos scores de RAM/disco para a média geométrica fazer sentido).
    score: Math.round(opsPerSec / 100000),
    checksum: Math.round(acc % 1000000),
    model: (os.cpus()[0] && os.cpus()[0].model) || null,
    cores: os.cpus().length,
    singleThread: true,
  };
}

async function benchRam() {
  // 256MB, ou menos se a máquina estiver com pouca RAM livre.
  const wanted = 256 * 1024 * 1024;
  const size = Math.max(32 * 1024 * 1024, Math.min(wanted, Math.floor(os.freemem() / 4)));
  const chunk = 8 * 1024 * 1024;
  let buf = Buffer.alloc(size);

  let t0 = process.hrtime.bigint();
  for (let off = 0; off < size; off += chunk) {
    buf.fill((off / chunk) % 251, off, Math.min(off + chunk, size));
    await yieldLoop();
  }
  const writeMs = Number(process.hrtime.bigint() - t0) / 1e6;

  t0 = process.hrtime.bigint();
  let checksum = 0;
  for (let off = 0; off < size; off += chunk) {
    const end = Math.min(off + chunk, size);
    for (let i = off; i < end; i += 4096) checksum += buf[i];
    await yieldLoop();
  }
  const readMs = Number(process.hrtime.bigint() - t0) / 1e6;

  const mb = size / 1048576;
  const writeMBps = Math.round(mb / (writeMs / 1000));
  const readMBps = Math.round(mb / (readMs / 1000));
  buf = null; // libera para o GC
  return {
    sizeMB: Math.round(mb),
    writeMBps,
    readMBps,
    writeMs: Math.round(writeMs),
    readMs: Math.round(readMs),
    checksum,
    totalGB: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    // Score ancorado na escrita (a leitura amostrada é parcial por design).
    score: Math.round(writeMBps / 10),
  };
}

async function benchDisk(sizeMB = 128) {
  const size = sizeMB * 1024 * 1024;
  const chunk = Buffer.alloc(4 * 1024 * 1024, 0x5a);
  const file = path.join(
    os.tmpdir(),
    `hb-bench-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  let handle = null;
  try {
    handle = await fs.promises.open(file, 'w');
    let t0 = process.hrtime.bigint();
    let written = 0;
    while (written < size) {
      const n = Math.min(chunk.length, size - written);
      await handle.write(chunk, 0, n, written);
      written += n;
    }
    await handle.sync(); // fsync: mede escrita de verdade, não só cache
    const writeMs = Number(process.hrtime.bigint() - t0) / 1e6;
    await handle.close();
    handle = null;

    handle = await fs.promises.open(file, 'r');
    const readBuf = Buffer.alloc(4 * 1024 * 1024);
    t0 = process.hrtime.bigint();
    let read = 0;
    for (;;) {
      const { bytesRead } = await handle.read(readBuf, 0, readBuf.length, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    const readMs = Number(process.hrtime.bigint() - t0) / 1e6;
    await handle.close();
    handle = null;

    const writeMBps = Math.round(sizeMB / (writeMs / 1000));
    const readMBps = Math.round(sizeMB / (readMs / 1000));
    return {
      sizeMB,
      bytesWritten: written,
      bytesRead: read,
      writeMBps,
      readMBps,
      writeMs: Math.round(writeMs),
      readMs: Math.round(readMs),
      dir: os.tmpdir(),
      readMayBeCached: true,
      score: Math.round(writeMBps / 2),
    };
  } finally {
    if (handle) { try { await handle.close(); } catch {} }
    try { await fs.promises.unlink(file); } catch {}
  }
}

function loadHistory() {
  const data = persist.readJson(HISTORY_FILE, []);
  return Array.isArray(data) ? data : [];
}

/** Executa os três testes em sequência e persiste no histórico. */
async function runBenchmark() {
  const cpu = await benchCpu();
  const ram = await benchRam();
  const disk = await benchDisk();
  // Média geométrica: um gargalo derruba o total, como deve ser.
  const totalScore = Math.round(Math.cbrt(Math.max(1, cpu.score) * Math.max(1, ram.score) * Math.max(1, disk.score)));
  const entry = {
    id: `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    at: new Date().toISOString(),
    cpu, ram, disk, totalScore,
  };
  const history = loadHistory();
  history.push(entry);
  try { persist.writeJson(HISTORY_FILE, history.slice(-MAX_HISTORY)); } catch {}
  return entry;
}

/** Mais recentes primeiro. */
function history() {
  return loadHistory().slice().reverse();
}

module.exports = { runBenchmark, history, benchCpu, benchRam, benchDisk };

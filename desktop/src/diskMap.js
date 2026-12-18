'use strict';
// ============================================================
// diskMap.js — Honest Boost
// Mapa de disco + arquivos grandes + duplicados. SOMENTE LEITURA:
// nada aqui apaga ou move arquivo (exclusão é outra frente).
// Varredura assíncrona iterativa com yields (setImmediate) para não
// travar o main/UI, limites duros de profundidade/entradas e
// cancelamento cooperativo via token { cancelled: boolean }.
// Links simbólicos/junctions são pulados (evita loop e contagem
// dupla); erros de permissão são contados, não escondidos.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));

function clampInt(v, def, min, max) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

async function assertDirectory(rootPath) {
  const root = path.resolve(String(rootPath || ''));
  const st = await fs.promises.stat(root); // lança se não existir
  if (!st.isDirectory()) throw new Error(`"${root}" não é uma pasta.`);
  return root;
}

/**
 * Varredura base compartilhada. Chama onFile({path,size}) para cada
 * arquivo e acumula tamanhos por diretório ancestral (dentro da raiz).
 */
async function walk(root, opts, onFile) {
  const maxDepth = clampInt(opts.maxDepth, 12, 1, 32);
  const maxEntries = clampInt(opts.maxEntries, 80000, 100, 500000);
  const token = opts.token || { cancelled: false };
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  const dirSizes = new Map(); // dir -> bytes (arquivos abaixo dele, na raiz)
  let filesScanned = 0;
  let dirsScanned = 0;
  let entriesScanned = 0;
  let errors = 0;
  let skippedLinks = 0;
  let totalBytes = 0;
  let truncated = false;
  let lastProgressAt = Date.now();

  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    if (token.cancelled) break;
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      errors++;
      continue;
    }
    dirsScanned++;
    if (!dirSizes.has(dir)) dirSizes.set(dir, 0);

    for (const entry of entries) {
      if (token.cancelled) break;
      entriesScanned++;
      if (entriesScanned >= maxEntries) { truncated = true; break; }
      const full = path.join(dir, entry.name);
      try {
        if (entry.isSymbolicLink()) { skippedLinks++; continue; }
        if (entry.isDirectory()) {
          if (depth + 1 <= maxDepth) stack.push({ dir: full, depth: depth + 1 });
          else truncated = true;
          continue;
        }
        if (!entry.isFile()) continue;
        const st = await fs.promises.lstat(full);
        filesScanned++;
        totalBytes += st.size;
        // Acumula nos ancestrais até a raiz (inclusive).
        let anc = dir;
        for (;;) {
          dirSizes.set(anc, (dirSizes.get(anc) || 0) + st.size);
          if (anc === root) break;
          const parent = path.dirname(anc);
          if (parent === anc) break;
          anc = parent;
        }
        if (onFile) onFile({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        errors++;
      }
      if (entriesScanned % 2000 === 0) await yieldLoop();
      if (onProgress && Date.now() - lastProgressAt >= 250) {
        lastProgressAt = Date.now();
        try {
          onProgress({ root, entriesScanned, filesScanned, dirsScanned, totalBytes, cancelled: !!token.cancelled });
        } catch {}
      }
    }
    if (truncated) break;
    await yieldLoop();
  }

  return {
    root, totalBytes, filesScanned, dirsScanned, entriesScanned,
    errors, skippedLinks, truncated, cancelled: !!token.cancelled, dirSizes,
  };
}

/**
 * Mapa de disco: maiores itens (pastas e arquivos) sob a raiz.
 * opts: { maxDepth=12, maxEntries=80000, topN=60, onProgress, token }
 */
async function scanDisk(rootPath, opts = {}) {
  const root = await assertDirectory(rootPath);
  const topN = clampInt(opts.topN, 60, 1, 500);
  const largestFiles = [];
  const stats = await walk(root, opts, (f) => {
    largestFiles.push(f);
    // Mantém só os maiores em memória (poda periódica).
    if (largestFiles.length > topN * 20) {
      largestFiles.sort((a, b) => b.size - a.size);
      largestFiles.length = topN * 2;
    }
  });
  largestFiles.sort((a, b) => b.size - a.size);

  const dirs = [...stats.dirSizes.entries()]
    .filter(([dir]) => dir !== root)
    .map(([dir, size]) => ({ path: dir, size, isDir: true }));
  const files = largestFiles.slice(0, topN).map((f) => ({ path: f.path, size: f.size, isDir: false }));
  const top = [...dirs, ...files].sort((a, b) => b.size - a.size).slice(0, topN);

  const { dirSizes, ...rest } = stats;
  return { ...rest, top, largestFiles: files };
}

/**
 * Maiores arquivos acima do limiar.
 * opts: { minSizeBytes=100MB, limit=100, maxEntries=150000, maxDepth, onProgress, token }
 */
async function largeFiles(rootPath, opts = {}) {
  const root = await assertDirectory(rootPath);
  const minSizeBytes = clampInt(opts.minSizeBytes, 100 * 1024 * 1024, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(opts.limit, 100, 1, 1000);
  const found = [];
  const stats = await walk(root, { maxEntries: 150000, ...opts }, (f) => {
    if (f.size >= minSizeBytes) found.push(f);
  });
  found.sort((a, b) => b.size - a.size);
  const { dirSizes, ...rest } = stats;
  return {
    ...rest,
    minSizeBytes,
    totalFound: found.length,
    files: found.slice(0, limit).map((f) => ({
      path: f.path, size: f.size, modifiedAt: new Date(f.mtimeMs).toISOString(),
    })),
  };
}

function hashFile(file, { partial = false } = {}) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.promises.stat(file).then(async (st) => {
      try {
        if (partial && st.size > 128 * 1024) {
          // Triagem: tamanho + primeiros 64KB + últimos 64KB.
          hash.update(String(st.size));
          const handle = await fs.promises.open(file, 'r');
          try {
            const head = Buffer.alloc(64 * 1024);
            const tail = Buffer.alloc(64 * 1024);
            await handle.read(head, 0, head.length, 0);
            await handle.read(tail, 0, tail.length, st.size - tail.length);
            hash.update(head); hash.update(tail);
          } finally { await handle.close(); }
          return resolve(hash.digest('hex'));
        }
        const stream = fs.createReadStream(file);
        stream.on('data', (d) => hash.update(d));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
      } catch (e) { reject(e); }
    }, reject);
  });
}

/**
 * Duplicados: agrupa por tamanho, hasheia (parcial → total) só os
 * candidatos grandes. Somente listagem.
 * opts: { minSizeBytes=1MB, limit=50 grupos, maxEntries=150000,
 *         maxHashed=2000, onProgress, token }
 */
async function duplicateFiles(rootPath, opts = {}) {
  const root = await assertDirectory(rootPath);
  const minSizeBytes = clampInt(opts.minSizeBytes, 1024 * 1024, 1, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(opts.limit, 50, 1, 500);
  const maxHashed = clampInt(opts.maxHashed, 2000, 10, 20000);
  const token = opts.token || { cancelled: false };

  const bySize = new Map();
  const stats = await walk(root, { maxEntries: 150000, ...opts, token }, (f) => {
    if (f.size < minSizeBytes) return;
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push(f.path);
  });

  const candidates = [...bySize.entries()].filter(([, files]) => files.length > 1);
  let hashed = 0;
  let hashTruncated = false;
  const groups = [];

  for (const [size, files] of candidates) {
    if (token.cancelled) break;
    // Triagem por hash parcial, confirmação por hash total.
    const byPartial = new Map();
    for (const file of files) {
      if (token.cancelled) break;
      if (hashed >= maxHashed) { hashTruncated = true; break; }
      hashed++;
      try {
        const h = await hashFile(file, { partial: true });
        if (!byPartial.has(h)) byPartial.set(h, []);
        byPartial.get(h).push(file);
      } catch { /* arquivo sumiu/sem permissão: fora da lista */ }
      if (hashed % 20 === 0) await yieldLoop();
    }
    for (const partialGroup of byPartial.values()) {
      if (partialGroup.length < 2 || token.cancelled) continue;
      const byFull = new Map();
      for (const file of partialGroup) {
        if (token.cancelled) break;
        try {
          const h = await hashFile(file, { partial: false });
          if (!byFull.has(h)) byFull.set(h, []);
          byFull.get(h).push(file);
        } catch {}
        await yieldLoop();
      }
      for (const [hash, dupes] of byFull.entries()) {
        if (dupes.length < 2) continue;
        groups.push({
          size, hash, files: dupes,
          wastedBytes: size * (dupes.length - 1),
        });
      }
    }
    if (hashTruncated) break;
  }

  groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
  const { dirSizes, ...rest } = stats;
  return {
    ...rest,
    cancelled: !!token.cancelled,
    minSizeBytes,
    candidateGroups: candidates.length,
    hashedFiles: hashed,
    hashTruncated,
    totalGroups: groups.length,
    totalWastedBytes: groups.reduce((s, g) => s + g.wastedBytes, 0),
    groups: groups.slice(0, limit),
  };
}

module.exports = { scanDisk, largeFiles, duplicateFiles };

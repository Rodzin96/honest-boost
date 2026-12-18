'use strict';
// ============================================================
// persist.js — Honest Boost
// Persistência JSON simples em userData (mesmo padrão de
// perfHistory.js), com escrita atômica tmp+rename. Fora do
// Electron (testes em Node puro) cai para um diretório temporário
// em vez de quebrar no require('electron').
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

function userDataDir() {
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch { /* fora do Electron */ }
  return path.join(os.tmpdir(), 'honest-boost-userdata');
}

function filePath(name) {
  // Só nome de arquivo simples: nada de separadores vindos de fora.
  const safe = path.basename(String(name || ''));
  return path.join(userDataDir(), safe);
}

function readJson(name, fallback) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath(name), 'utf8'));
    return data === null || data === undefined ? fallback : data;
  } catch {
    return fallback;
  }
}

function writeJson(name, data) {
  const dir = userDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = filePath(name);
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  return target;
}

module.exports = { userDataDir, filePath, readJson, writeJson };

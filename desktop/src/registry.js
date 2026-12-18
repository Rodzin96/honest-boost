/**
 * desktop/src/registry.js — Módulo SEGURO de Registry
 * Elimina command injection usando execFile com argumentos separados
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const REG = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');

// Snapshot para rollback
let snapshot = null;

function snapshotFile() {
  return path.join(app.getPath('userData'), 'registry-snapshot.json');
}

async function loadSnapshot() {
  if (snapshot) return snapshot;
  try {
    snapshot = JSON.parse(await fs.promises.readFile(snapshotFile(), 'utf8'));
  } catch {
    snapshot = { createdAt: new Date().toISOString(), values: {} };
  }
  return snapshot;
}

async function saveSnapshot() {
  if (!snapshot) return;
  const tmpFile = snapshotFile() + '.tmp';
  try {
    await fs.promises.writeFile(tmpFile, JSON.stringify(snapshot, null, 2), 'utf8');
    await fs.promises.rename(tmpFile, snapshotFile());
  } catch (err) {
    console.error('Failed to save registry snapshot atomically:', err);
  }
}

function regCmd(args) {
  return new Promise((resolve, reject) => {
    execFile(REG, args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve((stdout || '').trim());
    });
  });
}

async function snapshotValue(pathName, valueName) {
  const snap = await loadSnapshot();
  const key = `${pathName}|${valueName}`;
  if (snap.values[key]) return snap.values[key];
  
  try {
    const output = await regCmd(['query', pathName, '/v', valueName]);
    const line = output.split(/\r?\n/).find(l => l.includes('REG_')) || '';
    const match = line.match(/^\s*(.*?)\s+(REG_\S+)\s+(.*)$/);
    snap.values[key] = match
      ? { pathName, valueName, exists: true, type: match[2], data: match[3] }
      : { pathName, valueName, exists: false };
  } catch (err) {
    // Só "não localizado" significa que o valor não existe. Qualquer outro
    // erro (acesso negado, hive indisponível) NÃO pode virar exists:false —
    // senão o restorePaths apagaria um valor que já existia antes do app.
    if (/unable to find|não pôde localizar|nao pode localizar|não foi possível localizar/i.test(err.message || '')) {
      snap.values[key] = { pathName, valueName, exists: false };
    } else {
      throw err;
    }
  }
  await saveSnapshot();
  return snap.values[key];
}

async function regAdd(pathName, valueName, type, data) {
  await snapshotValue(pathName, valueName);
  await regCmd(['add', pathName, '/v', valueName, '/t', type, '/d', String(data), '/f']);
  return true;
}

async function regQuery(pathName, valueName) {
  return regCmd(['query', pathName, '/v', valueName]);
}

async function regDelete(pathName, valueName) {
  await snapshotValue(pathName, valueName);
  await regCmd(['delete', pathName, '/v', valueName, '/f']);
  return true;
}

async function getSnapshotStatus() {
  const snap = await loadSnapshot();
  return { count: Object.keys(snap.values).length, createdAt: snap.createdAt };
}

// Restaura APENAS as chaves listadas (desfazer em 1 clique por otimização).
// Usa o snapshot capturado automaticamente por regAdd/regDelete: se o valor
// existia, volta o original; se foi criado pelo app, é removido. Sem entrada
// no snapshot = o app não mexeu → pula (nunca apaga o que não fez).
async function restorePaths(pairs) {
  const snap = await loadSnapshot();
  let restored = 0;
  const skipped = [];
  for (const { path: pathName, name: valueName } of pairs) {
    const entry = snap.values[`${pathName}|${valueName}`];
    if (!entry) { skipped.push(valueName); continue; }
    try {
      if (entry.exists) {
        await regCmd(['add', entry.pathName, '/v', entry.valueName, '/t', entry.type, '/d', String(entry.data), '/f']);
      } else {
        await regCmd(['delete', entry.pathName, '/v', entry.valueName, '/f']);
      }
      delete snap.values[`${pathName}|${valueName}`];
      restored++;
    } catch (err) {
      // Valor criado pelo app e já removido manualmente: o estado desejado
      // (ausente) já vale — conta como restaurado e limpa o snapshot.
      if (!entry.exists && /unable to find|não pôde localizar|nao pode localizar|não foi possível localizar/i.test(err.message || '')) {
        delete snap.values[`${pathName}|${valueName}`];
        restored++;
      } else {
        skipped.push(valueName);
      }
    }
  }
  await saveSnapshot();
  return { restored, skipped };
}

async function restoreSnapshot() {
  const snap = await loadSnapshot();
  const entries = Object.values(snap.values);
  const failures = [];
  
  for (const item of entries) {
    try {
      if (item.exists) {
        await regCmd(['add', item.pathName, '/v', item.valueName, '/t', item.type, '/d', String(item.data), '/f']);
      } else {
        await regCmd(['delete', item.pathName, '/v', item.valueName, '/f']);
      }
    } catch (error) {
      if (item.exists || !/unable to find|não pôde localizar|nao pode localizar|não foi possível localizar/i.test(error.message || '')) {
        failures.push(item.valueName);
      }
    }
  }
  
  if (!failures.length) {
    snapshot = { createdAt: new Date().toISOString(), values: {} };
    await saveSnapshot();
  }
  
  return { ok: failures.length === 0, restored: entries.length - failures.length, failures };
}

module.exports = {
  regAdd, regQuery, regDelete,
  getSnapshotStatus, restoreSnapshot, restorePaths,
  snapshotValue
};

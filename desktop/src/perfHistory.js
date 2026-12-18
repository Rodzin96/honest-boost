'use strict';
// ============================================================
// perfHistory.js — Honest Boost
// Registro das alterações de Performance (presets e Modo MSI) para desfazer.
// Cada entrada guarda como reverter: ids de receitas que de fato foram
// aplicadas (ok=true), ou o estado anterior do MSI. Persiste em userData.
// ============================================================
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_ENTRIES = 30;

function filePath() {
  return path.join(app.getPath('userData'), 'perf-history.json');
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save(list) {
  try {
    fs.writeFileSync(filePath(), JSON.stringify(list.slice(-MAX_ENTRIES), null, 2));
  } catch {
    // Sem histórico gravado o app continua; o usuário só não verá a opção de desfazer.
  }
}

/** Registra uma alteração aplicada. Retorna a entrada gravada. */
function record({ kind, label, detail = '', undo }) {
  const list = load();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    kind,
    label,
    detail,
    undo,
    undone: false,
  };
  list.push(entry);
  save(list);
  return entry;
}

/** Mais recentes primeiro. */
function list() {
  return load().slice().reverse();
}

function find(id) {
  return load().find((e) => e.id === id) || null;
}

function markUndone(id, extra = {}) {
  const all = load();
  const i = all.findIndex((e) => e.id === id);
  if (i < 0) return;
  all[i] = { ...all[i], undone: true, undoneAt: new Date().toISOString(), ...extra };
  save(all);
}

module.exports = { record, list, find, markUndone };

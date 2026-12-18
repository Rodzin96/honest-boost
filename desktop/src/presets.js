'use strict';
// ============================================================
// presets.js — Honest Boost
// Presets de otimização: mapeamento para o CATÁLOGO VALIDADO (catalog.js).
// Cada preset só lista IDs de receitas existentes; aplicar um preset passa
// pelo mesmo caminho de qualquer otimização (snapshot + rollback).
//
// Regras (validação 2026-12-18):
// - Instalar software de terceiros (SpaceSniffer, Process Lasso, runtimes)
//   NÃO entra em preset: é download/instalação (receitas `slow`), opt-in
//   individual — não algo que um clique em "Performance Máxima" deva fazer.
// - temp-cleanup não entra: a lista `cleaning` de cada preset já limpa
//   temporários (temp-files); duplicar só apagava duas vezes.
// - O preset Notebook não ativa o plano Desempenho Final (só drena bateria,
//   como a própria evidência da receita diz).
// ============================================================

const PRESETS = {
  'max-performance': {
    name: 'Performance Máxima',
    icon: '🚀',
    desc: 'Otimizações de desempenho em lote (sem instalar programas). Ideal para máquinas dedicadas a jogos.',
    optimizations: [
      'telemetry',
      'visual-effects',
      'services-safe-disable',
      'ndu-disable',
      'power-plan-ultimate',
      'hibernation-off',
      'perfboost-mode',
      'game-dvr',
      'cs2-cvars',
      'system-responsiveness',
      'flushdns',
    ],
    cleaning: ['temp-files', 'prefetch', 'wu-cache', 'thumbnails', 'dns-cache', 'clipboard', 'logs', 'error-reports'],
  },
  'balanced': {
    name: 'Equilibrado',
    icon: '⚖️',
    desc: 'Otimizações seguras que melhoram desempenho sem afetar funcionalidade do Windows.',
    optimizations: [
      'telemetry',
      'visual-effects',
      'power-plan-ultimate',
      'game-dvr',
      'flushdns',
    ],
    cleaning: ['temp-files', 'prefetch', 'wu-cache', 'thumbnails', 'dns-cache'],
  },
  'streaming': {
    name: 'Streaming',
    icon: '📺',
    desc: 'Otimizado para transmitir jogos — mais CPU/RAM para o encoder.',
    optimizations: [
      'telemetry',
      'visual-effects',
      'power-plan-ultimate',
      'flushdns',
    ],
    cleaning: ['temp-files', 'prefetch', 'wu-cache', 'thumbnails', 'dns-cache'],
  },
  'competitive': {
    name: 'Jogos Competitivos',
    icon: '🏆',
    desc: 'Latência mínima e prioridade máxima para jogos competitivos.',
    optimizations: [
      'telemetry',
      'visual-effects',
      'services-safe-disable',
      'power-plan-ultimate',
      'game-dvr',
      'cs2-cvars',
      'system-responsiveness',
      'mpo-disable',
      'games-task-gpu31',
      'perfboost-mode',
      'flushdns',
    ],
    cleaning: ['temp-files', 'prefetch', 'wu-cache', 'thumbnails', 'dns-cache', 'clipboard', 'logs'],
  },
  'laptop': {
    name: 'Notebook',
    icon: '💻',
    desc: 'Equilíbrio entre desempenho e consumo em notebooks.',
    optimizations: [
      'telemetry',
      'visual-effects',
      'flushdns',
      'igpu-vram',
    ],
    cleaning: ['temp-files', 'prefetch', 'wu-cache', 'thumbnails', 'dns-cache'],
  },
  'custom': {
    name: 'Personalizado',
    icon: '⚙️',
    desc: 'Sem preset aplicado — escolha manualmente.',
    optimizations: [],
    cleaning: [],
  },
};

module.exports = {
  PRESETS,
};

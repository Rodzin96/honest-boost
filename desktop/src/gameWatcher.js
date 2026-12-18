'use strict';
// ============================================================
// gameWatcher.js — Honest Boost
// Smart Game Booster: monitora a inicialização de jogos e eleva
// a prioridade de CPU para 'High' automaticamente.
// ============================================================
const { execFile } = require('child_process');

const SUPPORTED_GAMES = [
  { exe: 'cs2.exe', name: 'Counter-Strike 2' },
  { exe: 'VALORANT-Win64-Shipping.exe', name: 'Valorant' },
  { exe: 'League of Legends.exe', name: 'League of Legends' },
  { exe: 'FortniteClient-Win64-Shipping.exe', name: 'Fortnite' },
  { exe: 'r5apex.exe', name: 'Apex Legends' },
  { exe: 'Overwatch.exe', name: 'Overwatch' },
  { exe: 'RainbowSix.exe', name: 'Rainbow Six Siege' },
  { exe: 'RainbowSix_Vulkan.exe', name: 'Rainbow Six Siege (Vulkan)' },
  { exe: 'RobloxPlayerBeta.exe', name: 'Roblox' },
  { exe: 'javaw.exe', name: 'Minecraft' },
  { exe: 'GTA5.exe', name: 'GTA V' },
  { exe: 'FiveM.exe', name: 'FiveM' },
  { exe: 'Cyberpunk2077.exe', name: 'Cyberpunk 2077' },
  { exe: 'eldenring.exe', name: 'Elden Ring' },
  { exe: 'RocketLeague.exe', name: 'Rocket League' }
];

let activeGame = null;
let watcherTimer = null;
let isEnabled = false;

function setProcessPriority(exeName, priority = 'High') {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const processBaseName = exeName.replace(/\.exe$/i, '');
  const psCmd = `Get-Process -Name '${processBaseName}' -ErrorAction SilentlyContinue | ForEach-Object { try { $_.PriorityClass = '${priority}' } catch {} }`;

  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { windowsHide: true, timeout: 5000 },
      () => resolve(true)
    );
  });
}

function checkRunningGames() {
  if (process.platform !== 'win32') return Promise.resolve([]);

  return new Promise((resolve) => {
    execFile(
      'tasklist',
      ['/NH', '/FO', 'CSV'],
      { windowsHide: true, timeout: 6000 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const text = String(stdout).toLowerCase();
        const detected = [];

        for (const game of SUPPORTED_GAMES) {
          if (text.includes(`"${game.exe.toLowerCase()}"`)) {
            detected.push(game);
          }
        }
        resolve(detected);
      }
    );
  });
}

/**
 * Inicia o monitor de jogos em segundo plano.
 * @param {(event: { type: 'started' | 'stopped', game: object }) => void} onGameEvent
 */
function startWatcher(onGameEvent = () => {}, opts = {}) {
  const elevate = opts.elevate !== false;
  if (watcherTimer) clearInterval(watcherTimer);
  isEnabled = true;

  watcherTimer = setInterval(async () => {
    if (!isEnabled) return;
    try {
      const running = await checkRunningGames();
      if (running.length > 0) {
        const currentGame = running[0];
        if (!activeGame || activeGame.exe !== currentGame.exe) {
          activeGame = currentGame;
          if (elevate) await setProcessPriority(currentGame.exe, 'High');
          onGameEvent({ type: 'started', game: currentGame });
        }
      } else {
        if (activeGame) {
          const oldGame = activeGame;
          activeGame = null;
          onGameEvent({ type: 'stopped', game: oldGame });
        }
      }
    } catch {}
  }, 4500);
}

function stopWatcher() {
  isEnabled = false;
  if (watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
  activeGame = null;
}

function getStatus() {
  return {
    enabled: isEnabled,
    activeGame
  };
}

module.exports = {
  SUPPORTED_GAMES,
  startWatcher,
  stopWatcher,
  getStatus,
  setProcessPriority,
  checkRunningGames
};

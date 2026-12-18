'use strict';
// ============================================================
// debloater.js — Honest Boost
// Gerenciador seguro de remoção de bloatware UWP da Microsoft
// Lista apenas pacotes comprovadamente seguros de remover.
// ============================================================
const { execFile } = require('child_process');
const scanCache = require('./scanCache');

const SAFE_BLOATWARE_CATALOG = [
  { id: 'Microsoft.BingNews', name: 'Notícias da Microsoft', desc: 'Feed de notícias em segundo plano', category: 'Informação' },
  { id: 'Microsoft.BingWeather', name: 'Clima da Microsoft', desc: 'Previsão do tempo e widget de clima', category: 'Informação' },
  { id: 'Microsoft.GetHelp', name: 'Obter Ajuda', desc: 'Central de ajuda interativa do Windows', category: 'Suporte' },
  { id: 'Microsoft.Getstarted', name: 'Dicas do Windows', desc: 'Notificações de dicas para iniciantes', category: 'Suporte' },
  { id: 'Microsoft.MicrosoftOfficeHub', name: 'Aplicativo Office / Copilot Hub', desc: 'Atalho promocional para Office 365', category: 'Produtividade' },
  { id: 'Microsoft.MicrosoftSolitaireCollection', name: 'Coleção Solitaire', desc: 'Jogos de cartas com anúncios embutidos', category: 'Jogos' },
  { id: 'Microsoft.People', name: 'Contatos', desc: 'Aplicativo de catálogo de contatos', category: 'Produtividade' },
  { id: 'Microsoft.Todos', name: 'Microsoft To Do', desc: 'Lista de tarefas pessoais', category: 'Produtividade' },
  { id: 'Microsoft.WindowsFeedbackHub', name: 'Hub de Comentários', desc: 'Envio de telemetria e feedback de uso', category: 'Telemetria' },
  { id: 'Microsoft.WindowsMaps', name: 'Mapas do Windows', desc: 'Mapas offline e serviço de localização', category: 'Utilitários' },
  { id: 'Microsoft.ZuneMusic', name: 'Media Player Legado', desc: 'Reprodutor de música antigo', category: 'Mídia' },
  { id: 'Microsoft.ZuneVideo', name: 'Filmes e TV', desc: 'Loja e reprodutor de vídeos da Microsoft', category: 'Mídia' },
  { id: 'Clipchamp.Clipchamp', name: 'Clipchamp Video Editor', desc: 'Editor de vídeo da web pré-instalado', category: 'Mídia' },
  { id: 'Microsoft.YourPhone', name: 'Vincular ao Celular', desc: 'Sincronização de notificações de smartphone', category: 'Conectividade' }
];

function runPs(command, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          out: String(stdout || '').trim(),
          err: err ? (stderr || err.message) : null
        });
      }
    );
  });
}

/**
 * Escaneia quais dos aplicativos do catálogo seguro estão instalados atualmente na máquina.
 */
async function scanBloatware() {
  if (process.platform !== 'win32') {
    return SAFE_BLOATWARE_CATALOG.map((item) => ({ ...item, installed: false }));
  }
  // Cache 5min + SWR: trocar de aba (ou clicar num checkbox) não pode
  // re-escanear os pacotes UWP toda vez.
  return scanCache.cached('debloat:scan', 5 * 60 * 1000, _scanBloatwareNow);
}

async function _scanBloatwareNow() {
  const script = `Get-AppxPackage | Select-Object -ExpandProperty Name`;
  const res = await runPs(script, 20000);

  if (!res.ok) {
    return SAFE_BLOATWARE_CATALOG.map((item) => ({ ...item, installed: false }));
  }

  const installedNames = new Set(res.out.split(/\r?\n/).map((s) => s.trim().toLowerCase()));

  return SAFE_BLOATWARE_CATALOG.map((item) => {
    const isInstalled = installedNames.has(item.id.toLowerCase());
    return {
      ...item,
      installed: isInstalled
    };
  });
}

/**
 * Remove com segurança um ou mais pacotes UWP selecionados pelo usuário.
 * @param {string[]} packageIds Lista de identificadores de pacotes
 */
async function removeBloatware(packageIds) {
  if (!Array.isArray(packageIds) || packageIds.length === 0) {
    return { ok: true, removed: 0, message: 'Nenhum item selecionado.' };
  }

  // Filtra estritamente pelos IDs presentes no catálogo seguro (evita qualquer injeção)
  const validIds = packageIds.filter((id) =>
    SAFE_BLOATWARE_CATALOG.some((safe) => safe.id.toLowerCase() === String(id).toLowerCase())
  );

  if (validIds.length === 0) {
    return { ok: false, error: 'Nenhum pacote válido para remoção.' };
  }

  let removedCount = 0;
  const errors = [];

  for (const pkgId of validIds) {
    // Sanitização para evitar caracteres especiais
    const cleanId = pkgId.replace(/[^a-zA-Z0-9.]/g, '');
    const script = `Get-AppxPackage -Name "${cleanId}" | Remove-AppxPackage`;
    const res = await runPs(script, 20000);
    if (res.ok) {
      removedCount++;
    } else {
      errors.push(`${cleanId}: ${res.err}`);
    }
  }

  scanCache.invalidate('debloat:');
  return {
    ok: removedCount > 0,
    removed: removedCount,
    total: validIds.length,
    errors,
    message: `${removedCount} de ${validIds.length} aplicativos removidos com sucesso.`
  };
}

module.exports = {
  SAFE_BLOATWARE_CATALOG,
  scanBloatware,
  removeBloatware
};

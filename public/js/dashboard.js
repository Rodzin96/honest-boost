/* js/dashboard.js — Dashboard logic for logged-in users */

(function () {
  'use strict';

  let currentUser = null;
  let keys = [];
  let maxActiveKeys = 1;
  let hasLicense = false;

  const sidebar = document.getElementById('sidebar');
  const themeToggle = document.getElementById('theme-toggle');
  const themeIcon = document.getElementById('theme-icon');
  const logoutBtn = document.getElementById('logout-btn');
  const generateKeyBtn = document.getElementById('generate-key-btn');
  const keysList = document.getElementById('keys-list');
  const keysCount = document.getElementById('keys-count');
  const keyModal = document.getElementById('key-modal');
  const closeModalBtns = document.querySelectorAll('#close-modal, #close-modal-btn');
  const copyKeyBtn = document.getElementById('copy-key-btn');
  const generatedKeyEl = document.getElementById('generated-key');
  const keyExpiresEl = document.getElementById('key-expires');

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    setupTheme();
    setupNavigation();
    setupLogout();
    setupKeyGeneration();
    setupModal();
    setupDelegatedActions();

    const authInfo = await checkAuth();
    if (!authInfo.authenticated) {
      window.location.href = '/login.html?next=' + encodeURIComponent(window.location.pathname);
      return;
    }

    currentUser = authInfo.user || null;
    updateUI();
    showEmailVerificationBanner();
    await loadKeys();
    await loadMachines();
    renderUsageFallback();
    renderActivityFallback();
  }

  function setupTheme() {
    // Remodelacao cinematografica: tema escuro unico, sem toggle.
    applyTheme('dark');
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (themeIcon) themeIcon.textContent = theme === 'dark' ? 'dark_mode' : 'light_mode';
    localStorage.setItem('hb-theme', theme);
  }

  function setupNavigation() {
    document.querySelectorAll('.nav-item').forEach(item => {
      item.addEventListener('click', () => {
        navigateTo(item.dataset.panel);
      });
    });
  }

  function navigateTo(panelId) {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));

    const navItem = document.querySelector('.nav-item[data-panel="' + panelId + '"]');
    if (navItem) navItem.classList.add('active');

    const panel = document.getElementById('panel-' + panelId);
    if (panel) panel.classList.add('active');
  }

  function setupLogout() {
    if (!logoutBtn) return;
    logoutBtn.addEventListener('click', async () => {
      try {
        await api('/api/logout', { method: 'POST' });
      } catch (e) {
        /* ignore */
      }
      window.location.href = '/login.html';
    });
  }

  function setupKeyGeneration() {
    if (!generateKeyBtn) return;
    generateKeyBtn.addEventListener('click', generateKey);
  }

  function updateGenerateButton() {
    if (!generateKeyBtn) return;
    if (hasLicense) {
      generateKeyBtn.innerHTML = '<span class="material-symbols-rounded">add</span> Gerar nova key';
    } else {
      generateKeyBtn.innerHTML = '<span class="material-symbols-rounded">shopping_cart</span> Ver planos';
    }
  }

  async function generateKey() {
    // Sem licença ativa não há trial: direciona para os planos.
    if (!hasLicense) {
      window.location.href = '/planos.html';
      return;
    }
    const activeKeys = keys.filter(k => k.status === 'active').length;
    if (activeKeys >= maxActiveKeys) {
      window.alert('Você já possui ' + maxActiveKeys + ' key(s) ativa(s). Revogue uma antes de gerar outra.');
      return;
    }

    generateKeyBtn.disabled = true;
    generateKeyBtn.innerHTML = '<span class="material-symbols-rounded">progress_activity</span> Gerando...';

    try {
      const result = await api('/api/keys', { method: 'POST' });
      if (result.ok) {
        if (Number(result.maxActive) > 0) maxActiveKeys = Number(result.maxActive);
        showKeyModal(result.key, result.expiresAt, result.type);
        await loadKeys();
      } else if (result.error === 'license_required') {
        hasLicense = false;
        updateGenerateButton();
        window.alert('Você precisa de uma licença ativa para gerar keys.');
        window.location.href = '/planos.html';
      } else {
        window.alert(window.HB?.errorMessage ? window.HB.errorMessage(result, 'Erro ao gerar key.') : (result.error || 'Erro ao gerar key.'));
      }
    } catch (e) {
      window.alert('Erro de conexão. Tente novamente.');
    }

    generateKeyBtn.disabled = false;
    updateGenerateButton();
  }

  function showKeyModal(key, expiresAt, keyType) {
    if (!generatedKeyEl || !keyModal) return;
    generatedKeyEl.textContent = key;
    const expires = new Date(expiresAt);
    const now = new Date();
    const diff = expires - now;
    const hours = Math.max(0, Math.floor(diff / (1000 * 60 * 60)));
    const minutes = Math.max(0, Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60)));
    if (keyExpiresEl) keyExpiresEl.textContent = hours + 'h ' + minutes + 'min';
    const typeLabel = document.getElementById('key-type-label');
    if (typeLabel) typeLabel.textContent = keyType === 'premium' ? 'Premium (1 ano)' : String(keyType || 'Licença');
    keyModal.classList.add('open');
  }

  function setupModal() {
    closeModalBtns.forEach(btn => {
      btn.addEventListener('click', () => keyModal.classList.remove('open'));
    });

    if (keyModal) {
      keyModal.addEventListener('click', (e) => {
        if (e.target === keyModal) keyModal.classList.remove('open');
      });
    }

    if (copyKeyBtn) {
      copyKeyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(generatedKeyEl.textContent).then(() => {
          copyKeyBtn.innerHTML = '<span class="material-symbols-rounded">check</span> Copiado';
          setTimeout(() => {
            copyKeyBtn.innerHTML = '<span class="material-symbols-rounded">content_copy</span> Copiar';
          }, 1800);
        });
      });
    }
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
    return response.json();
  }

  async function checkAuth() {
    try {
      return await api('/api/me');
    } catch (e) {
      return { authenticated: false };
    }
  }

  function updateUI() {
    if (!currentUser) return;

    // "nickname" is the display name chosen at registration; "username" is
    // the account's email (used for login, not meant to be shown as the
    // person's name in the UI).
    const displayName = currentUser.nickname || currentUser.username || 'Usuário';
    const email = currentUser.username || '—';
    const initial = displayName.charAt(0).toUpperCase();
    const createdAt = currentUser.createdAt ? new Date(currentUser.createdAt) : null;
    const createdText = createdAt && !isNaN(createdAt.getTime())
      ? createdAt.toLocaleDateString('pt-BR')
      : '—';
    const memberSince = createdAt && !isNaN(createdAt.getTime())
      ? createdAt.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' })
      : '—';

    setText('user-avatar', initial);
    setText('user-name', displayName);
    setText('account-avatar', initial);
    setText('account-name', displayName);
    setText('account-email', email);
    setText('detail-username', displayName);
    setText('detail-email', email);
    setText('detail-role', currentUser.role === 'admin' ? 'Administrador' : 'Usuário');
    setText('detail-created', createdText);
    setText('stat-member-since', memberSince);
    setText('stat-optimizations', '—');
  }

  // Contas novas só liberam licença/keys depois de confirmar o e-mail.
  function showEmailVerificationBanner() {
    if (!currentUser || currentUser.emailVerified || currentUser.role === 'admin') return;
    if (document.getElementById('email-verify-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'email-verify-banner';
    banner.className = 'email-verify-banner';
    banner.setAttribute('role', 'alert');
    banner.style.cssText = 'display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:16px;padding:14px 16px;border:1px solid #b45309;border-radius:12px;background:rgba(245,158,11,.12);';
    const text = document.createElement('span');
    text.textContent = 'Confirme seu e-mail para liberar sua licença e gerar keys. Confira sua caixa de entrada (e o spam).';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reenviar e-mail de confirmação';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const out = await api('/api/resend-verification', { method: 'POST', body: JSON.stringify({}) });
        text.textContent = out && out.verificationEmailSent
          ? 'E-mail de confirmação reenviado. O link vale por 24 horas.'
          : 'Não foi possível reenviar agora. Tente de novo em alguns minutos.';
      } catch (e) {
        text.textContent = 'Erro de conexão ao reenviar. Tente de novo.';
      }
      btn.disabled = false;
    });
    banner.append(text, btn);
    const host = document.querySelector('main') || document.body;
    host.prepend(banner);
  }

  async function loadKeys() {
    try {
      const result = await api('/api/keys');
      if (result.ok) {
        hasLicense = !!result.license || (currentUser && currentUser.role === 'admin');
        if (Number(result.maxActive) > 0) maxActiveKeys = Number(result.maxActive);
        updateGenerateButton();
        keys = (result.keys || []).map(normalizeKey);
        renderKeys();
        const activeCount = keys.filter(k => k.status === 'active').length;
        setText('stat-active-keys', String(activeCount));
        setText('keys-count', hasLicense ? activeCount + '/' + maxActiveKeys : String(activeCount));
        renderUsageFromKeys();
      }
    } catch (e) {
      renderKeysError();
    }
  }

  function normalizeKey(key) {
    return {
      id: key.id,
      prefix: key.key_prefix || key.prefix || 'hb_****',
      createdAt: key.created_at || key.createdAt || null,
      expiresAt: key.expires_at || key.expiresAt || null,
      lastUsedAt: key.last_used_at || key.lastUsedAt || null,
      status: key.status || 'active',
      keyType: key.key_type || key.keyType || 'trial'
    };
  }

  function renderKeys() {
    if (!keysList) return;

    if (keys.length === 0) {
      keysList.innerHTML = [
        '<div class="empty-state">',
        '<span class="material-symbols-rounded">key_off</span>',
        hasLicense ? '<p>Nenhuma key ativa</p>' : '<p>Nenhuma licença ativa</p>',
        hasLicense
          ? '<p style="font-size:0.85rem;">Gere uma nova key para começar.</p>'
          : '<p style="font-size:0.85rem;">Adquira um plano para gerar keys de ativação.</p>',
        '</div>'
      ].join('');
      return;
    }

    keysList.innerHTML = keys.map(function (key) {
      const typeLabel = key.keyType === 'premium' ? 'Premium' : 'Trial';
      const typeBadge = '<span class="key-type-badge ' + escapeHtml(key.keyType) + '">' + typeLabel + '</span>';
      return [
        '<div class="key-item ' + escapeHtml(key.status) + '">',
        '<div class="key-info">',
        '<div class="key-prefix">' + escapeHtml(key.prefix) + '... ' + typeBadge + '</div>',
        '<div class="key-meta">',
        '<span><span class="material-symbols-rounded" style="font-size:14px;">schedule</span> ' + escapeHtml(formatDate(key.createdAt)) + '</span>',
        key.expiresAt ? '<span><span class="material-symbols-rounded" style="font-size:14px;">timer_off</span> ' + escapeHtml(formatDate(key.expiresAt)) + '</span>' : '',
        key.lastUsedAt ? '<span><span class="material-symbols-rounded" style="font-size:14px;">touch_app</span> ' + escapeHtml(formatDate(key.lastUsedAt)) + '</span>' : '',
        '</div>',
        '</div>',
        '<div class="key-status">',
        '<span class="status-badge ' + escapeHtml(key.status) + '">' + escapeHtml(getStatusLabel(key.status)) + '</span>',
        key.status === 'active'
          ? '<button class="btn btn-outlined js-revoke-key" data-key-id="' + escapeAttr(String(key.id || '')) + '" style="padding:0.55rem 0.85rem;" title="Revogar key"><span class="material-symbols-rounded" style="font-size:16px;">delete</span></button>'
          : '',
        '</div>',
        '</div>'
      ].join('');
    }).join('');
  }

  function renderKeysError() {
    if (!keysList) return;
    keysList.innerHTML = [
      '<div class="empty-state">',
      '<span class="material-symbols-rounded">error</span>',
      '<p>Não foi possível carregar suas keys</p>',
      '<p style="font-size:0.85rem;">Tente recarregar a página.</p>',
      '</div>'
    ].join('');
  }

  async function revokeKey(keyId) {
    if (!window.confirm('Revogar esta key? O app não poderá mais usá-la.')) return;

    try {
      const result = await api('/api/keys/' + encodeURIComponent(keyId), { method: 'DELETE' });
      if (result.ok) await loadKeys();
      else window.alert('Não foi possível revogar a key.');
    } catch (e) {
      window.alert('Erro ao revogar key.');
    }
  }

  function escapeAttr(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function loadMachines() {
    var list = document.getElementById('devices-list');
    if (!list) return;
    try {
      const result = await api('/api/machines');
      if (!result.ok) throw new Error('load_failed');
      renderMachines(result.devices || []);
    } catch (e) {
      list.innerHTML = [
        '<div class="empty-state">',
        '<span class="material-symbols-rounded">error</span>',
        '<p>Não foi possível carregar os dispositivos</p>',
        '<p style="font-size:0.85rem;">Tente recarregar a página.</p>',
        '</div>'
      ].join('');
    }
  }

  function renderMachines(groups) {
    var list = document.getElementById('devices-list');
    if (!list) return;
    var total = groups.reduce(function (n, g) { return n + (g.machines || []).length; }, 0);
    if (!total) {
      list.innerHTML = [
        '<div class="empty-state">',
        '<span class="material-symbols-rounded">devices</span>',
        '<p>Nenhum dispositivo ativado</p>',
        '<p style="font-size:0.85rem;">Ative o app com sua chave para vê-lo aqui.</p>',
        '</div>'
      ].join('');
      return;
    }
    list.innerHTML = groups.map(function (g) {
      if (!g.machines || !g.machines.length) return '';
      return [
        '<div class="keys-limit" style="margin-top:0.6rem;">' + escapeHtml(g.label) + ' <span style="opacity:.65;">(' + escapeHtml(g.kind === 'license' ? 'licença' : 'key') + (g.detail ? ' • ' + escapeHtml(g.detail) : '') + ')</span></div>',
        g.machines.map(function (m) {
          return [
            '<div class="key-item active">',
            '<div class="key-info">',
            '<div class="key-prefix"><span class="material-symbols-rounded" style="font-size:18px;">computer</span> ' + escapeHtml(m.hostname || 'PC desconhecido') + '</div>',
            '<div class="key-meta">',
            '<span><span class="material-symbols-rounded" style="font-size:14px;">dns</span> ' + escapeHtml(m.platform || '—') + '</span>',
            '<span><span class="material-symbols-rounded" style="font-size:14px;">touch_app</span> visto ' + escapeHtml(formatDate(m.last_seen)) + '</span>',
            '</div>',
            '</div>',
            '<div class="key-status">',
            '<button class="btn btn-outlined js-remove-device" data-key-ref="' + escapeAttr(String(g.ref || '')) + '" data-machine-id="' + escapeAttr(String(m.machine_id || '')) + '" style="padding:0.55rem 0.85rem;" title="Remover dispositivo e liberar vaga"><span class="material-symbols-rounded" style="font-size:16px;">delete</span></button>',
            '</div>',
            '</div>'
          ].join('');
        }).join('')
      ].join('');
    }).join('');
  }

  async function removeMachine(keyRef, machineId) {
    if (!window.confirm('Remover este dispositivo? Ele precisará ativar a chave de novo.')) return;
    try {
      const result = await api('/api/machines', {
        method: 'DELETE',
        body: { keyRef: keyRef, machineId: machineId }
      });
      if (result.ok) await loadMachines();
      else window.alert('Não foi possível remover o dispositivo.');
    } catch (e) {
      window.alert('Erro ao remover dispositivo.');
    }
  }

  // Delegação de eventos: substitui onclick inline, que interpolava dados
  // vindos do cliente (machine_id/hostname) num literal JS dentro do atributo.
  // Valores em data-* são decodificados pelo parser e lidos via dataset,
  // sem nunca virarem código.
  let delegatedActionsReady = false;
  function setupDelegatedActions() {
    if (delegatedActionsReady) return;
    delegatedActionsReady = true;
    document.addEventListener('click', function (ev) {
      var revoke = ev.target.closest ? ev.target.closest('.js-revoke-key') : null;
      if (revoke) {
        revokeKey(revoke.dataset.keyId);
        return;
      }
      var remove = ev.target.closest ? ev.target.closest('.js-remove-device') : null;
      if (remove) {
        removeMachine(remove.dataset.keyRef, remove.dataset.machineId);
        return;
      }
      var nav = ev.target.closest ? ev.target.closest('.js-nav-panel') : null;
      if (nav) navigateTo(nav.dataset.panel);
    });
  }

  function renderUsageFromKeys() {
    const total = keys.length;
    const active = keys.filter(k => k.status === 'active').length;
    const expired = keys.filter(k => keyExpired(k)).length;
    const revoked = keys.filter(k => k.status === 'revoked').length;
    const lastUsed = keys
      .map(k => k.lastUsedAt)
      .filter(Boolean)
      .sort()
      .pop();

    setText('usage-opts-total', '—');
    setText('usage-opts-unique', '—');
    setText('usage-opts-last', 'Sem endpoint disponível');
    setText('usage-keys-total', String(total));
    setText('usage-keys-active', String(active));
    setText('usage-keys-expired', String(expired));
    setText('usage-keys-revoked', String(revoked));

    renderActivityFromKeys(lastUsed);
  }

  function renderUsageFallback() {
    setText('usage-opts-total', '—');
    setText('usage-opts-unique', '—');
    setText('usage-opts-last', 'Sem dados');
    setText('usage-keys-total', '0');
    setText('usage-keys-active', '0');
    setText('usage-keys-expired', '0');
    setText('usage-keys-revoked', '0');
  }

  function renderActivityFallback() {
    const list = document.getElementById('activity-list');
    if (!list) return;
    list.innerHTML = [
      '<div class="empty-state">',
      '<span class="material-symbols-rounded">info</span>',
      '<p>Atividade detalhada ainda não está disponível nesta versão.</p>',
      '<p style="font-size:0.85rem;">As informações exibidas abaixo serão baseadas nas suas keys quando possível.</p>',
      '</div>'
    ].join('');
  }

  function renderActivityFromKeys(lastUsed) {
    const list = document.getElementById('activity-list');
    if (!list) return;

    const items = [];
    const activeCount = keys.filter(k => k.status === 'active').length;
    items.push({ icon: 'key', title: 'Resumo de keys ativas', time: activeCount + ' em uso no momento' });

    if (lastUsed) {
      items.push({ icon: 'touch_app', title: 'Último uso registrado', time: formatDate(lastUsed) });
    }

    const newest = keys
      .map(k => k.createdAt)
      .filter(Boolean)
      .sort()
      .pop();

    if (newest) {
      items.push({ icon: 'schedule', title: 'Key mais recente gerada', time: formatDate(newest) });
    }

    if (!items.length) {
      renderActivityFallback();
      return;
    }

    list.innerHTML = items.map(function (item) {
      return [
        '<div class="activity-item">',
        '<div class="activity-icon"><span class="material-symbols-rounded">' + escapeHtml(item.icon) + '</span></div>',
        '<div class="activity-info">',
        '<div class="activity-action">' + escapeHtml(item.title) + '</div>',
        '<div class="activity-time">' + escapeHtml(item.time) + '</div>',
        '</div>',
        '</div>'
      ].join('');
    }).join('');
  }

  function getStatusLabel(status) {
    const labels = {
      active: 'Ativa',
      expired: 'Expirada',
      revoked: 'Revogada'
    };
    return labels[status] || status;
  }

  function keyExpired(key) {
    return Boolean(key.expiresAt) && new Date(key.expiresAt).getTime() < Date.now();
  }

  function formatDate(dateStr) {
    if (!dateStr) return '—';
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

})();

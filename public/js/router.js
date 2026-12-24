import { api } from './lib/api.js';
import { $, esc } from './lib/dom.js';
import { keyByTag, loadData, state, syncData } from './state.js';
import { app, shell } from './ui/shell.js';
import { renderLogin, renderResetComplete, renderSetup } from './views/auth.js';
import { bindKeyDetail, viewKeyDetail } from './views/key-detail.js';
import { bindKeys, viewKeys } from './views/keys.js';
import { bindServicesSection, viewServicesHome } from './views/services.js';
import { bindSettings, swapSettingsSection, viewSettings } from './views/settings.js';

const SETTINGS_SECTIONS = ['account', 'security', 'tokens', 'catalog', 'users', 'sso', 'email'];
const ADMIN_SECTIONS = ['users', 'sso', 'email'];
const RETURN_TO = 'keeyo-return-to';

const listScroll = {};
let current = { key: '', page: '' };

export function rememberRoute() {
  try { sessionStorage.setItem(RETURN_TO, location.hash); } catch {}
}

function recallRoute() {
  try {
    const hash = sessionStorage.getItem(RETURN_TO) || '';
    sessionStorage.removeItem(RETURN_TO);
    if (!location.hash && hash.startsWith('#/')) history.replaceState(null, '', hash);
  } catch {}
}

export async function boot() {
  current = { key: '', page: '' };
  recallRoute();
  try {
    const status = await api('/status');
    state.sso = status.sso || { enabled: false };
    state.resetAvailable = !!status.resetAvailable;
    const resetMatch = location.hash.match(/^#\/reset\/([A-Za-z0-9_-]{20,100})$/);
    if (resetMatch) return renderResetComplete(resetMatch[1]);
    if (status.needsSetup) return renderSetup();
    if (!status.authenticated) return renderLogin();
    await loadData();
    render();
  } catch (err) {
    app.innerHTML = `<div class="boot-splash"><p>Could not reach the Keeyo server.<br><span class="muted small">${esc(err.message)}</span></p>
      <button class="btn" id="boot-retry">Retry</button></div>`;
    $('#boot-retry').addEventListener('click', () => location.reload());
  }
}

export function parseRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [page, id] = hash.split('/');
  if (page === 'keys' && id) return { page: 'key', tag: Number(id) };
  if (page === 'services') return { page: 'services' };
  if (page === 'settings' && id === 'services') return { page: 'services' };
  if (page === 'settings') return { page: 'settings', section: id || 'account' };
  return { page: 'keys' };
}

function settingsSection(section) {
  const allowed = SETTINGS_SECTIONS.includes(section) && (state.me.isAdmin || !ADMIN_SECTIONS.includes(section));
  return allowed ? section : 'account';
}

export function render() {
  if (!state.me) return;
  const route = parseRoute();
  if (route.page === 'settings') route.section = settingsSection(route.section);
  const key = route.page === 'key' ? keyByTag(route.tag) : null;
  if (route.page === 'key' && !key) {
    location.replace('#/keys');
    return;
  }

  const previous = current;
  current = { key: `${route.page}:${route.tag || route.section || ''}`, page: route.page };
  const moved = current.key !== previous.key;
  if (moved) listScroll[previous.page] = window.scrollY;

  if (key) {
    shell(viewKeyDetail(key), 'keys', moved);
    bindKeyDetail(key);
  } else if (route.page === 'settings') {
    if (previous.page === 'settings' && $('.settings-main')) swapSettingsSection(route.section);
    else shell(viewSettings(route.section), 'settings', moved);
    bindSettings(route.section);
  } else if (route.page === 'services') {
    shell(viewServicesHome(), 'services', moved);
    bindServicesSection();
  } else {
    shell(viewKeys(), 'keys', moved);
    bindKeys();
  }

  if (moved) window.scrollTo(0, previous.page === 'key' ? listScroll[route.page] || 0 : 0);
}

history.scrollRestoration = 'manual';
window.addEventListener('hashchange', render);

export async function refresh() {
  await syncData();
  render();
}

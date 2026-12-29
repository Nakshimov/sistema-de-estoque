'use strict';

/* Núcleo: estado, utilidades, API, diálogos e sincronização. */

const OPERATOR_KEY = 'estoque.operador.v1';

function readStoredOperator() {
  try {
    return localStorage.getItem(OPERATOR_KEY) || '';
  } catch {
    return '';
  }
}

function storeOperator(value) {
  try {
    if (value) localStorage.setItem(OPERATOR_KEY, value);
    else localStorage.removeItem(OPERATOR_KEY);
  } catch {
    /* armazenamento local indisponível (modo privado/restrito) */
  }
}

export const state = {
  user: null,
  products: [],
  categories: [],
  people: [],
  summary: null,
  recentMovements: [],
  units: [],
  decimalUnits: [],
  colors: [],

  movements: [],
  movementsTotal: 0,
  movementsLoading: false,
  movementFilter: { q: '', kind: 'all', status: 'all' },

  productFilter: { q: '', category: 'all' },

  draft: null,
  operator: readStoredOperator(),

  connected: false,
  lastSync: null,
  ready: false,
  route: 'painel',
  focusAfterRender: null,
};

export function createDraft(kind = 'in', productId = null) {
  return {
    kind,
    productId,
    quantity: '',
    reason: '',
    person: state.operator || '',
    note: '',
  };
}

state.draft = createDraft('in');

/* ------------------------------------------------------------------ */
/* DOM e formatação                                                    */
/* ------------------------------------------------------------------ */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

export function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export const fmt = {
  number: new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }),
  dateTime: new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }),
  date: new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
  dateShort: new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }),
  time: new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  weekday: new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }),
};

export function num(value) {
  return fmt.number.format(Number(value) || 0);
}

const FALLBACK_DECIMAL_UNITS = ['kg', 'g', 'L', 'ml', 'm'];

export function isDecimalUnit(unit) {
  const list = Array.isArray(state.decimalUnits) && state.decimalUnits.length
    ? state.decimalUnits
    : FALLBACK_DECIMAL_UNITS;
  return list.includes(unit);
}

/** Converte texto digitado (vírgula ou ponto) em número com até 3 casas. */
export function parseQuantityInput(value, { decimal = true } = {}) {
  let raw = String(value ?? '').trim();
  if (!raw) return NaN;
  raw = raw.replace(',', '.');
  // Mesmo formato aceito no servidor: evita notação científica, hexadecimal
  // e espaços internos que o Number() interpretaria de forma inesperada.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return NaN;
  const number = Number(raw);
  if (!Number.isFinite(number)) return NaN;
  const rounded = Math.round(number * 1000) / 1000;
  if (Math.abs(rounded - number) > 1e-9) return NaN;
  if (!decimal && !Number.isInteger(number)) return NaN;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Formata uma quantidade para dentro de um input de texto (vírgula). */
export function quantityInput(value) {
  const number = Math.round((Number(value) || 0) * 1000) / 1000;
  let text = number.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  if (text === '-0') text = '0';
  return text.replace('.', ',');
}

export function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

export function parseIsoDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function relativeTime(iso) {
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return '—';
  const diff = Date.now() - timestamp;
  if (diff < 45000) return 'agora';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'ontem';
  if (days < 7) return `há ${days} dias`;
  return fmt.dateShort.format(new Date(timestamp));
}

export function dayLabel(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, today)) return `Hoje · ${fmt.dateShort.format(date)}`;
  if (sameDay(date, yesterday)) return `Ontem · ${fmt.dateShort.format(date)}`;
  const label = fmt.weekday.format(date);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function highlightPrefix(text, query) {
  const plain = normalize(text);
  const normalizedQuery = normalize(query);
  if (!normalizedQuery || !plain.startsWith(normalizedQuery)) return esc(text);
  return `<mark>${esc(String(text).slice(0, normalizedQuery.length))}</mark>${esc(String(text).slice(normalizedQuery.length))}`;
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

/* ------------------------------------------------------------------ */
/* Ícones                                                              */
/* ------------------------------------------------------------------ */

export const icons = {
  box: '<path d="M21 8.4v7.2L12 21l-9-5.4V8.4L12 3l9 5.4Z"/><path d="M3 8.4 12 14l9-5.6M12 14v7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  arrowIn: '<path d="M12 4v13m0 0 5-5m-5 5-5-5"/><path d="M5 20h14"/>',
  arrowOut: '<path d="M12 20V7m0 0 5 5m-5-5-5 5"/><path d="M5 4h14"/>',
  alert: '<path d="M12 8v5"/><path d="M12 17h.01"/><circle cx="12" cy="12" r="9"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 12h8"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/>',
  upload: '<path d="M12 16V5m0 0-5 5m5-5 5 5"/><path d="M5 19h14"/>',
  tag: '<path d="M3.5 12.1V5.6a2.1 2.1 0 0 1 2.1-2.1h6.5a2 2 0 0 1 1.4.6l7.3 7.3a2 2 0 0 1 0 2.8l-6.2 6.2a2 2 0 0 1-2.8 0L4.1 13.5a2 2 0 0 1-.6-1.4Z"/><circle cx="8.1" cy="8.1" r="1.3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>',
  adjust: '<path d="M4 6h7M15 6h5M4 12h3M11 12h9M4 18h10M18 18h2"/><circle cx="13" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>',
  print: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  download: '<path d="M12 4v11m0 0 4-4m-4 4-4-4"/><path d="M5 20h14"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
};

export function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
}

export function categoryChip(item) {
  const name = item?.category_name;
  if (!name) return '<span class="chip is-empty">Sem categoria</span>';
  const color = /^#[0-9a-f]{6}$/i.test(item.category_color || '') ? item.category_color : '#6b7066';
  return `<span class="chip"><span class="chip-dot" style="--dot:${color}"></span>${esc(name)}</span>`;
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

export async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    const error = new Error('Sem conexão com o servidor. Verifique a rede e tente novamente.');
    error.status = 0;
    throw error;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || 'Não foi possível concluir a operação.');
    error.status = response.status;

    // Sessão expirada, usuário excluído ou senha alterada em outro lugar.
    // O login inválido também retorna 401, por isso fica de fora.
    if (response.status === 401 && path !== '/api/auth/login') {
      state.user = null;
      clearData();
      window.dispatchEvent(new CustomEvent('estoque:unauthorized'));
    }
    throw error;
  }
  return data;
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

export async function login(username, password) {
  const data = await api('/api/auth/login', { method: 'POST', body: { username, password } });
  state.user = data.user;
  // Usuário logado vira o responsável padrão neste computador
  if (state.user?.name) setOperator(state.user.name);
  return data.user;
}

export async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // Mesmo sem resposta do servidor, a sessão local é encerrada.
  }
  state.user = null;
  clearData();
  navigate('login');
}

export function clearData() {
  state.products = [];
  state.categories = [];
  state.people = [];
  state.summary = null;
  state.recentMovements = [];
  state.movements = [];
  state.movementsTotal = 0;
  state.movementsLoading = false;
  state.movementFilter = { q: '', kind: 'all', status: 'all' };
  state.productFilter = { q: '', category: 'all' };
  state.draft = createDraft('in');
  state.connected = false;
  state.lastSync = null;
  state.ready = false;
}

export async function getMe() {
  const data = await api('/api/auth/me');
  state.user = data.user;
  // Usuário logado vira o responsável padrão neste computador
  if (state.user?.name) setOperator(state.user.name);
  return data.user;
}

export function isAuthenticated() {
  return Boolean(state.user);
}

export function isAdmin() {
  return state.user?.role === 'admin';
}

export function isSupervisor() {
  return state.user?.role === 'supervisor';
}

export function isAdminOrSupervisor() {
  const role = state.user?.role;
  return role === 'admin' || role === 'supervisor';
}

/* ------------------------------------------------------------------ */
/* Dados                                                               */
/* ------------------------------------------------------------------ */

export function findProduct(id) {
  const numeric = Number(id);
  return state.products.find((product) => product.id === numeric) || null;
}

export function findExactProduct(text, field) {
  const key = normalize(text);
  if (!key) return null;
  return state.products.find((product) => normalize(
    field === 'barcode' ? product.barcode : product.name
  ) === key) || null;
}

export function applyBootstrap(data) {
  state.products = data.products || [];
  state.categories = data.categories || [];
  state.people = data.people || [];
  state.summary = data.summary || null;
  state.recentMovements = data.recentMovements || [];
  state.units = data.units || [];
  state.decimalUnits = data.decimalUnits || [];
  state.colors = data.colors || [];
  state.lastSync = new Date();
  state.ready = true;

  // Atualiza o usuário logado a partir do bootstrap
  if (data.user) {
    state.user = data.user;
  } else {
    state.user = null;
  }

  if (state.draft?.productId && !state.products.some((product) => product.id === state.draft.productId)) {
    state.draft.productId = null;
  }
  if (state.draft && !state.draft.person && state.user) {
    state.draft.person = state.user.name;
  }

  const datalist = document.getElementById('people-list');
  if (datalist) {
    datalist.innerHTML = state.people
      .map((person) => `<option value="${esc(person.person)}"></option>`)
      .join('');
  }
}

let syncHandler = null;

export function setSyncHandler(handler) {
  syncHandler = handler;
}

export async function syncNow({ full = false } = {}) {
  const data = await api('/api/bootstrap');
  applyBootstrap(data);
  updateChrome();
  if (syncHandler) await syncHandler({ full });
}

/* ------------------------------------------------------------------ */
/* Navegação                                                           */
/* ------------------------------------------------------------------ */

export function navigate(route, params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, value);
  }
  const hash = `#/${route}${search.toString() ? `?${search}` : ''}`;
  if (location.hash === hash) {
    // Já está na rota certa, mas o hash não muda e o evento hashchange não
    // dispara sozinho. Avisa o app para redesenhar com o estado atual (ex.:
    // produto recém-escolhido para movimentação e foco pendente).
    window.dispatchEvent(new CustomEvent('estoque:routechange'));
    return;
  }
  location.hash = hash;
}

export function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const route = ['login', 'painel', 'produtos', 'movimentacoes', 'categorias', 'usuarios', 'backup', 'auditoria'].includes(path) ? path : 'painel';
  return { route, params: new URLSearchParams(query) };
}

export function applyRouteParams(route, params) {
  if (route === 'produtos') {
    state.productFilter.category = params.get('categoria') || 'all';
  }
  if (route === 'movimentacoes' && params.has('produto')) {
    const product = findProduct(params.get('produto'));
    const tipo = params.get('tipo');
    if (product) {
      const kind = tipo === 'out' || tipo === 'adjust' ? tipo : 'in';
      state.draft = createDraft(kind, product.id);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Operador deste computador                                           */
/* ------------------------------------------------------------------ */

export function setOperator(name) {
  const previous = state.operator;
  state.operator = String(name || '').trim().slice(0, 80);
  storeOperator(state.operator);

  if (state.draft && (!state.draft.person || state.draft.person === previous)) {
    state.draft.person = state.operator;
  }

  const personInput = document.getElementById('mov-person');
  if (personInput && (!personInput.value || personInput.value === previous)) {
    personInput.value = state.operator;
  }
  updateOperatorChrome();
}

export function updateOperatorChrome() {
  // Mantido por compatibilidade; o responsável agora segue o usuário logado.
  const personInput = document.getElementById('mov-person');
  if (personInput && (!personInput.value || personInput.value === 'Definir nome')) {
    personInput.value = state.operator || '';
  }
}

export function updateUserChrome() {
  const userBtn = document.getElementById('user-btn');
  const userName = document.getElementById('user-name');
  const userAvatar = document.getElementById('user-avatar');
  const changePasswordBtn = document.getElementById('change-password-btn');

  if (state.user) {
    if (userBtn) {
      userBtn.hidden = false;
      if (userName) userName.textContent = state.user.name;
      if (userAvatar) userAvatar.textContent = initials(state.user.name);
    }
    if (changePasswordBtn) changePasswordBtn.hidden = false;
  } else {
    if (userBtn) userBtn.hidden = true;
    if (changePasswordBtn) changePasswordBtn.hidden = true;
  }
}

export function updateChrome() {
  const admin = isAdmin();
  const adminOrSupervisor = isAdminOrSupervisor();
  for (const link of $$('[data-route]')) {
    const active = link.dataset.route === state.route;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    // Administradores e supervisores veem a tela de Usuários.
    if (link.dataset.route === 'usuarios') {
      link.hidden = !adminOrSupervisor;
    }
    // Backup e Auditoria são visíveis para admin e supervisor.
    if (link.dataset.route === 'backup' || link.dataset.route === 'auditoria') {
      link.hidden = !adminOrSupervisor;
    }
  }

  const low = state.summary?.lowStockCount || 0;
  const badge = document.getElementById('nav-low');
  if (badge) {
    badge.hidden = low === 0;
    badge.textContent = String(low);
  }

  const sync = document.getElementById('sync');
  const syncText = document.getElementById('sync-text');
  if (sync) {
    // Na tela de login não há conexão de eventos para reportar.
    sync.hidden = state.route === 'login';
    sync.classList.toggle('offline', !state.connected);
  }
  if (syncText) {
    if (!state.connected) syncText.textContent = 'Reconectando…';
    else if (state.lastSync) syncText.textContent = `Ao vivo · ${fmt.time.format(state.lastSync)}`;
    else syncText.textContent = 'Conectado';
  }

  updateOperatorChrome();
  updateUserChrome();
}

/* ------------------------------------------------------------------ */
/* Avisos                                                              */
/* ------------------------------------------------------------------ */

export function toast(type, title, message = '') {
  const container = document.getElementById('toasts');
  if (!container) return;

  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.innerHTML = `
    <span class="toast-icon">${icon(type === 'success' ? 'check' : 'alert', 18)}</span>
    <div class="toast-body">
      <strong>${esc(title)}</strong>
      ${message ? `<p>${esc(message)}</p>` : ''}
    </div>
    <button type="button" class="toast-close" aria-label="Fechar aviso">×</button>`;
  container.appendChild(element);

  let timer = setTimeout(dismiss, 4800);
  function dismiss() {
    clearTimeout(timer);
    element.classList.add('is-out');
    setTimeout(() => element.remove(), 220);
  }

  element.querySelector('.toast-close').addEventListener('click', dismiss);
  element.addEventListener('mouseenter', () => clearTimeout(timer));
  element.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, 2600); });

  while (container.children.length > 4) container.firstElementChild.remove();
}

/* ------------------------------------------------------------------ */
/* Diálogos                                                            */
/* ------------------------------------------------------------------ */

export function openDialog(dialog) {
  document.getElementById('overlays').appendChild(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
  return dialog;
}

export function closeDialog(dialog) {
  if (!dialog.open) {
    dialog.remove();
    return;
  }
  dialog.classList.add('is-closing');
  setTimeout(() => {
    if (dialog.open) dialog.close();
  }, 150);
}

export function closeOpenDialogs() {
  for (const dialog of document.querySelectorAll('#overlays dialog[open]')) {
    closeDialog(dialog);
  }
}

export function enableBackdropClose(dialog) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog(dialog);
  });
}

export function confirmAction({ title, message, confirmLabel = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const dialog = document.createElement('dialog');
    dialog.className = 'modal-dialog';
    dialog.innerHTML = `
      <div class="modal">
        <h2>${esc(title)}</h2>
        <p>${esc(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-result="cancel">Cancelar</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-result="confirm">${esc(confirmLabel)}</button>
        </div>
      </div>`;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeDialog(dialog);
      resolve(value);
    };

    dialog.addEventListener('click', (event) => {
      const button = event.target.closest('[data-result]');
      if (button) finish(button.dataset.result === 'confirm');
      else if (event.target === dialog) finish(false);
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });

    openDialog(dialog);
    dialog.querySelector(danger ? '[data-result="cancel"]' : '[data-result="confirm"]').focus();
  });
}

export function setLoading(button, loading, label = 'Salvando…') {
  if (!button) return;
  if (loading) {
    button.dataset.label = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Alterar senha do usuário logado                                      */
/* ------------------------------------------------------------------ */

export function openChangePasswordDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog';
  dialog.innerHTML = `
    <div class="modal">
      <h2>Alterar senha</h2>
      <p>Informe sua senha atual e a nova senha. Mínimo de 4 caracteres.</p>
      <form id="change-password-form" novalidate>
        <div class="field">
          <label for="cp-current">Senha atual</label>
          <input id="cp-current" type="password" autocomplete="current-password" minlength="4" required>
        </div>
        <div class="field">
          <label for="cp-new">Nova senha</label>
          <input id="cp-new" type="password" autocomplete="new-password" minlength="4" required>
        </div>
        <div class="field">
          <label for="cp-confirm">Confirmar nova senha</label>
          <input id="cp-confirm" type="password" autocomplete="new-password" minlength="4" required>
        </div>
        <p class="form-error" id="cp-error" role="alert" hidden></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-close>Cancelar</button>
          <button type="submit" class="btn btn-primary">Alterar senha</button>
        </div>
      </form>
    </div>`;

  openDialog(dialog);
  enableBackdropClose(dialog);

  for (const button of dialog.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => closeDialog(dialog));
  }

  const form = dialog.querySelector('#change-password-form');
  const currentInput = dialog.querySelector('#cp-current');
  const newInput = dialog.querySelector('#cp-new');
  const confirmInput = dialog.querySelector('#cp-confirm');
  const errorBox = dialog.querySelector('#cp-error');
  const submitBtn = form.querySelector('button[type="submit"]');

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  currentInput.focus();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const currentPassword = currentInput.value;
    const newPassword = newInput.value;
    const confirmPassword = confirmInput.value;

    if (!currentPassword) return showError('Informe a senha atual.');
    if (!newPassword || newPassword.length < 4) return showError('A nova senha deve ter pelo menos 4 caracteres.');
    if (newPassword !== confirmPassword) return showError('As senhas não coincidem.');
    if (newPassword === currentPassword) return showError('A nova senha deve ser diferente da atual.');

    setLoading(submitBtn, true, 'Alterando…');
    try {
      await api('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
      toast('success', 'Senha alterada', 'Sua senha foi alterada com sucesso.');
      closeDialog(dialog);
    } catch (error) {
      showError(error.message || 'Não foi possível alterar a senha.');
    } finally {
      setLoading(submitBtn, false);
    }
  });
}

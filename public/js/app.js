'use strict';

import {
  state, parseRoute, applyRouteParams, setSyncHandler, updateChrome, syncNow,
  findProduct, createDraft, navigate, api, toast, confirmAction, clearData,
  num, fmt, relativeTime, closeOpenDialogs, esc, setLoading,
  openDialog, closeDialog, enableBackdropClose, parseIsoDate,
  login, logout, getMe, isAuthenticated, isAdmin, isAdminOrSupervisor, openChangePasswordDialog,
} from './core.js';
import { dashboardView, bindDashboard } from './views/dashboard.js';
import { productsView, bindProducts, refreshProductsTable } from './views/products.js';
import { movementsView, bindMovements, refreshMovementsView } from './views/movements.js';
import { categoriesView, bindCategories, openCategoryDialog } from './views/categories.js';
import { usersView, bindUsers } from './views/users.js';
import { backupView, bindBackup } from './views/backup.js';
import { auditView, bindAudit, refreshAuditView } from './views/audit.js';
import { openProductDrawer } from './product-drawer.js';
import { renderChart } from './chart.js';

const TITLES = {
  login: 'Login',
  painel: 'Painel',
  produtos: 'Produtos',
  movimentacoes: 'Movimentações',
  categorias: 'Categorias',
  usuarios: 'Usuários',
  auditoria: 'Auditoria',
  backup: 'Backup',
};

const PROTECTED_ROUTES = ['painel', 'produtos', 'movimentacoes', 'categorias', 'usuarios', 'backup', 'auditoria'];

let viewAbort = new AbortController();

function beginView() {
  viewAbort.abort();
  viewAbort = new AbortController();
  return viewAbort.signal;
}

/* ------------------------------------------------------------------ */
/* Renderização                                                        */
/* ------------------------------------------------------------------ */

function renderBoot() {
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="boot">
      <div class="boot-inner">
        <div class="spinner" aria-hidden="true"></div>
        <p>Carregando o estoque…</p>
      </div>
    </div>`;
}

function renderBootError() {
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="boot">
      <div class="boot-inner">
        <div class="empty-icon">${'!'}</div>
        <h1>Servidor não encontrado</h1>
        <p>Confira se a janela do servidor do estoque está aberta neste computador e tente novamente.</p>
        <button type="button" class="btn btn-primary" id="retry-boot">Tentar novamente</button>
      </div>
    </div>`;
  document.getElementById('retry-boot').addEventListener('click', () => location.reload());
}

function loginView() {
  return `
    <main class="login-page">
      <div class="login-card">
        <div class="login-header">
          <svg class="login-icon" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 3.4 24 8.8v10.4L14 24.6 4 19.2V8.8L14 3.4Z"/>
            <path d="M4 8.8 14 14.2l10-5.4M14 14.2v10.4"/>
            <path d="M9.1 6.1 19.2 11.5v4.9"/>
          </svg>
          <h1>Entrar no Estoque</h1>
          <p>Use suas credenciais para acessar o sistema.</p>
        </div>
        <form id="login-form" novalidate>
          <div class="field">
            <label for="login-username">Usuário</label>
            <input id="login-username" type="text" autocomplete="username" required placeholder="seu.usuario">
          </div>
          <div class="field">
            <label for="login-password">Senha</label>
            <input id="login-password" type="password" autocomplete="current-password" required placeholder="••••••••">
          </div>
          <p class="form-error" id="login-error" role="alert" hidden></p>
          <button type="submit" class="btn btn-primary btn-block">Entrar</button>
        </form>
      </div>
    </main>`;
}

function renderCurrentView() {
  const route = state.route;
  document.title = `${TITLES[route] || 'Estoque'} · Estoque`;

  const view = document.getElementById('view');
  if (!view) return;

  const signal = beginView();

  let html;
  if (route === 'login') {
    html = loginView();
  } else if (!isAuthenticated()) {
    navigate('login');
    return;
  } else {
    html = route === 'painel'
      ? dashboardView()
      : route === 'produtos'
        ? productsView()
        : route === 'movimentacoes'
          ? movementsView()
          : route === 'categorias'
            ? categoriesView()
            : route === 'usuarios'
              ? usersView()
              : route === 'auditoria'
                ? auditView()
                : backupView();
  }

  view.innerHTML = `<div class="page">${html}</div>`;
  updateChrome();

  if (route === 'login') {
    bindLogin(signal);
  } else if (route === 'painel') {
    bindDashboard();
  } else if (route === 'produtos') {
    bindProducts(signal);
  } else if (route === 'movimentacoes') {
    bindMovements(signal);
  } else if (route === 'categorias') {
    bindCategories(signal);
  } else if (route === 'usuarios') {
    bindUsers();
  } else if (route === 'auditoria') {
    bindAudit(signal);
  } else if (route === 'backup') {
    bindBackup();
  }

  if (state.focusAfterRender) {
    const target = document.querySelector(state.focusAfterRender);
    state.focusAfterRender = null;
    if (target) {
      target.focus();
      target.select?.();
    }
  }
}

setSyncHandler(async ({ full }) => {
  const route = state.route;

  if (full || route === 'painel') {
    renderCurrentView();
    return;
  }

  if (route === 'movimentacoes') {
    await refreshMovementsView();
    return;
  }

  if (route === 'produtos') {
    const active = document.activeElement;
    if (active && (active.id === 'product-search' || active.id === 'product-category')) {
      refreshProductsTable();
      return;
    }
    renderCurrentView();
    return;
  }

  if (route === 'categorias') {
    const active = document.activeElement;
    if (active && active.closest('#category-form')) return;
    renderCurrentView();
    return;
  }

  if (route === 'auditoria') {
    const active = document.activeElement;
    if (active && active.closest('.audit-filters')) {
      refreshAuditView();
      return;
    }
    renderCurrentView();
    return;
  }

  renderCurrentView();
});

/* ------------------------------------------------------------------ */
/* Ações globais                                                       */
/* ------------------------------------------------------------------ */

async function deleteProductFlow(product) {
  if (!isAdminOrSupervisor()) {
    toast('error', 'Acesso restrito', 'Apenas o administrador ou supervisor pode excluir produtos.');
    return;
  }
  const confirmed = await confirmAction({
    title: `Excluir “${product.name}”?`,
    message: 'O histórico de entradas e saídas deste produto também será apagado. Não é possível desfazer.',
    confirmLabel: 'Excluir produto',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/products/${product.id}`, { method: 'DELETE' });
    toast('success', 'Produto excluído', `${product.name} saiu do estoque.`);
    await syncNow({ full: true });
  } catch (error) {
    toast('error', 'Não foi possível excluir', error.message);
  }
}

async function fetchMovementById(id) {
  // Tenta primeiro nas listas locais (mais rápido, evita requisição)
  let movement = state.movements.find((item) => item.id === id)
    || state.recentMovements.find((item) => item.id === id);
  if (movement) return movement;

  // Se não estiver local, busca diretamente no servidor
  try {
    const data = await api(`/api/movements/${id}`);
    return data;
  } catch {
    return null;
  }
}

async function cancelMovementFlow(id) {
  if (!isAdminOrSupervisor()) {
    toast('error', 'Acesso restrito', 'Apenas o administrador ou supervisor pode cancelar movimentações.');
    return;
  }

  let movement;
  try {
    movement = await fetchMovementById(id);
  } catch {
    movement = null;
  }

  if (!movement) {
    toast('error', 'Movimentação não encontrada', 'Atualize a página e tente novamente.');
    return;
  }
  if (movement.voided_at) {
    toast('error', 'Movimentação já cancelada', 'Atualize a página para ver a situação atual.');
    return;
  }

  const kindLabel = movement.kind === 'adjust'
    ? 'Ajuste'
    : movement.kind === 'in'
      ? 'Entrada'
      : 'Saída';
  const quantityLabel = movement.kind === 'adjust'
    ? `${kindLabel} de ${movement.quantity > 0 ? '+' : '−'}${num(Math.abs(movement.quantity))} ${movement.unit} (contagem ${num(movement.counted_quantity ?? 0)} ${movement.unit})`
    : `${kindLabel} de ${num(movement.quantity)} ${movement.unit}`;
  const person = movement.person ?? movement.user_name ?? '';

  const occurredDate = parseIsoDate(movement.occurred_at);
  const occurredLabel = occurredDate ? fmt.dateTime.format(occurredDate) : '—';
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog';
  dialog.innerHTML = `
    <div class="modal">
      <h2>Cancelar movimentação?</h2>
      <p>${esc(quantityLabel)} de “${esc(movement.product_name)}”, por ${esc(person)}, em ${occurredLabel}. O estoque será recalculado e o registro continuará no histórico como cancelado.</p>
      <form id="cancel-movement-form" novalidate autocomplete="off">
        <div class="field">
          <label for="cancel-reason">Motivo do cancelamento <span class="req">*</span></label>
          <input id="cancel-reason" type="text" maxlength="200" placeholder="Ex.: Lançamento duplicado, quantidade errada…">
        </div>
        <p class="form-error" id="cancel-error" role="alert" hidden></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-close>Voltar</button>
          <button type="submit" class="btn btn-danger">Cancelar movimentação</button>
        </div>
      </form>
    </div>`;

  openDialog(dialog);
  enableBackdropClose(dialog);

  const form = dialog.querySelector('#cancel-movement-form');
  const reasonInput = dialog.querySelector('#cancel-reason');
  const errorBox = dialog.querySelector('#cancel-error');
  const submitBtn = form.querySelector('button[type="submit"]');

  for (const button of dialog.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => closeDialog(dialog));
  }

  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = false;
  };

  reasonInput.focus();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const reason = reasonInput.value.trim();
    if (!reason) {
      showError('Informe o motivo do cancelamento.');
      reasonInput.focus();
      return;
    }

    setLoading(submitBtn, true, 'Cancelando…');
    try {
      await api(`/api/movements/${id}/cancel`, { method: 'POST', body: { reason } });
      toast('success', 'Movimentação cancelada', `O estoque de ${movement.product_name} foi recalculado.`);
      closeDialog(dialog);
      await syncNow();
    } catch (error) {
      showError(error.message);
    } finally {
      setLoading(submitBtn, false);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Impressão (lista de contagem e relatório de reposição)              */
/* ------------------------------------------------------------------ */

function printHeader(title, subtitle) {
  return `
    <header class="print-head">
      <div>
        <p class="print-brand">Estoque · controle de estoque</p>
        <h1>${esc(title)}</h1>
        <p class="print-sub">${esc(subtitle)}</p>
      </div>
      <div class="print-meta">
        <span>Emitido em ${esc(fmt.dateTime.format(new Date()))}</span>
        ${state.user?.name ? `<span>Por ${esc(state.user.name)}</span>` : ''}
      </div>
    </header>`;
}

function countSheetPrintHtml() {
  const products = [...state.products].sort((a, b) => {
    const catA = a.category_name || 'Sem categoria';
    const catB = b.category_name || 'Sem categoria';
    return catA.localeCompare(catB, 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR');
  });
  const rows = products.map((product) => `
    <tr>
      <td class="mono">${product.barcode ? esc(product.barcode) : ''}</td>
      <td>${esc(product.name)}</td>
      <td>${esc(product.category_name || 'Sem categoria')}</td>
      <td>${esc(product.unit)}</td>
      <td class="num">${num(product.stock)}</td>
      <td class="blank"></td>
      <td class="blank"></td>
    </tr>`).join('');

  return `
    <div class="print-page">
      ${printHeader('Lista de contagem', `${num(products.length)} produto${products.length === 1 ? '' : 's'} para conferência do estoque`)}
      <table class="print-table">
        <thead>
          <tr>
            <th>Código</th>
            <th>Produto</th>
            <th>Categoria</th>
            <th>Un.</th>
            <th class="num">Estoque atual</th>
            <th class="count-col">Quantidade contada</th>
            <th>Observações</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="7">Nenhum produto cadastrado.</td></tr>'}</tbody>
      </table>
      <footer class="print-foot">
        <span>Conferido por: ________________________________</span>
        <span>Data: ____ / ____ / ________</span>
      </footer>
    </div>`;
}

function replenishmentPrintHtml() {
  const items = state.products
    .filter((product) => product.min_stock > 0 && product.stock <= product.min_stock)
    .map((product) => ({
      ...product,
      deficit: Math.round((product.min_stock - product.stock) * 1000) / 1000,
    }))
    .sort((a, b) => (b.deficit - a.deficit) || a.name.localeCompare(b.name, 'pt-BR'));

  const rows = items.map((product, index) => `
    <tr>
      <td class="num">${index + 1}</td>
      <td class="mono">${product.barcode ? esc(product.barcode) : ''}</td>
      <td>${esc(product.name)}</td>
      <td>${esc(product.category_name || 'Sem categoria')}</td>
      <td class="num">${num(product.stock)} ${esc(product.unit)}</td>
      <td class="num">${num(product.min_stock)} ${esc(product.unit)}</td>
      <td class="num"><strong>${num(product.deficit)} ${esc(product.unit)}</strong></td>
    </tr>`).join('');

  return `
    <div class="print-page">
      ${printHeader('Relatório de reposição', `${num(items.length)} ite${items.length === 1 ? 'm' : 'ns'} abaixo do estoque mínimo`)}
      <table class="print-table">
        <thead>
          <tr>
            <th class="num">#</th>
            <th>Código</th>
            <th>Produto</th>
            <th>Categoria</th>
            <th class="num">Estoque atual</th>
            <th class="num">Mínimo</th>
            <th class="num">A repor</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="7">Nenhum produto abaixo do estoque mínimo.</td></tr>'}</tbody>
      </table>
      <footer class="print-foot">
        <span>Total de itens: ${num(items.length)}</span>
        <span>Conferido por: ________________________________</span>
      </footer>
    </div>`;
}

function printSheet(kind) {
  const sheet = document.getElementById('print-sheet');
  if (!sheet) return;
  sheet.innerHTML = kind === 'replenishment' ? replenishmentPrintHtml() : countSheetPrintHtml();
  window.print();
}

async function deleteCategoryFlow(category) {
  if (!isAdminOrSupervisor()) {
    toast('error', 'Acesso restrito', 'Apenas o administrador ou supervisor pode excluir categorias.');
    return;
  }
  const linked = Number(category.product_count) || 0;
  const confirmed = await confirmAction({
    title: `Excluir “${category.name}”?`,
    message: linked
      ? `${linked} produto${linked === 1 ? '' : 's'} desta categoria ficar${linked === 1 ? 'á' : 'ão'} sem categoria. O histórico é mantido.`
      : 'Esta categoria não tem produtos. O histórico é mantido.',
    confirmLabel: 'Excluir categoria',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/categories/${category.id}`, { method: 'DELETE' });
    toast('success', 'Categoria excluída', `${category.name} foi removida.`);
    await syncNow({ full: true });
  } catch (error) {
    toast('error', 'Não foi possível excluir', error.message);
  }
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  if (action === 'new-product') {
    if (!isAdminOrSupervisor()) return;
    openProductDrawer({ prefillName: target.dataset.name || '' });
    return;
  }

  if (action === 'edit-product') {
    if (!isAdminOrSupervisor()) return;
    const product = findProduct(target.dataset.id);
    if (product) openProductDrawer({ product });
    return;
  }

  if (action === 'delete-product') {
    if (!isAdminOrSupervisor()) return;
    const product = findProduct(target.dataset.id);
    if (product) deleteProductFlow(product);
    return;
  }

  if (action === 'move-product' || action === 'repor') {
    const product = findProduct(target.dataset.id);
    if (!product) return;
    state.draft = createDraft(action === 'repor' ? 'in' : (target.dataset.kind || 'in'), product.id);
    state.focusAfterRender = '#mov-qty';
    navigate('movimentacoes');
    return;
  }

  if (action === 'cancel-movement' || action === 'delete-movement') {
    if (!isAdminOrSupervisor()) return;
    await cancelMovementFlow(Number(target.dataset.id));
    return;
  }

  if (action === 'print-count-sheet') {
    printSheet('count');
    return;
  }

  if (action === 'print-replenishment') {
    printSheet('replenishment');
    return;
  }

  if (action === 'edit-category') {
    if (!isAdminOrSupervisor()) return;
    const category = state.categories.find((item) => item.id === Number(target.dataset.id));
    if (category) openCategoryDialog(category);
    return;
  }

  if (action === 'delete-category') {
    if (!isAdminOrSupervisor()) return;
    const category = state.categories.find((item) => item.id === Number(target.dataset.id));
    if (category) deleteCategoryFlow(category);
    return;
  }

  if (action === 'logout') {
    closeEvents();
    (async () => { await logout(); })();
  }

  if (action === 'change-password') {
    openChangePasswordDialog();
  }
});

/* ------------------------------------------------------------------ */
/* Login binding                                                       */
/* ------------------------------------------------------------------ */

function bindLogin(signal) {
  const form = document.getElementById('login-form');
  if (!form) return;

  const usernameInput = document.getElementById('login-username');
  const passwordInput = document.getElementById('login-password');
  const errorBox = document.getElementById('login-error');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      errorBox.textContent = 'Informe usuário e senha.';
      errorBox.hidden = false;
      return;
    }

    const submit = form.querySelector('button[type="submit"]');
    const originalText = submit.textContent;
    submit.disabled = true;
    submit.textContent = 'Entrando…';

    try {
      await login(username, password);
      state.route = 'painel';
      await syncNow({ full: true });
      connectEvents();
      toast('success', 'Bem-vindo!', `Olá, ${state.user.name}.`);
      navigate('painel');
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      passwordInput.value = '';
      passwordInput.focus();
    } finally {
      submit.disabled = false;
      submit.textContent = originalText;
    }
  }, { signal });

  usernameInput.focus();
}

/* ------------------------------------------------------------------ */
/* Sincronização em tempo real                                         */
/* ------------------------------------------------------------------ */

let syncTimer = null;
let openedOnce = false;
let eventSource = null;

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncNow().catch(() => {
      // O EventSource já sinaliza a reconexão na barra lateral.
    });
  }, 220);
}

function closeEvents() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  state.connected = false;
}

function connectEvents() {
  closeEvents();
  const source = new EventSource('/api/events');
  eventSource = source;

  source.addEventListener('ready', () => {
    state.connected = true;
    updateChrome();
  });

  source.addEventListener('change', (event) => {
    // Se a licença foi bloqueada/liberada, recarrega a página para mostrar a
    // tela correta (desativado ou sistema normal).
    try {
      const data = JSON.parse(event.data || '{}');
      if (data.type === 'licenca') {
        location.reload();
        return;
      }
    } catch {
      /* evento sem dados válidos: segue com a sincronização normal */
    }
    // Sempre sincroniza: o custo de uma busca extra é menor do que perder
    // uma alteração feita em outro computador.
    scheduleSync();
  });

  source.addEventListener('unauthorized', () => {
    window.dispatchEvent(new CustomEvent('estoque:unauthorized'));
  });

  source.onopen = () => {
    state.connected = true;
    updateChrome();
    if (openedOnce) scheduleSync();
    openedOnce = true;
  };

  source.onerror = () => {
    state.connected = false;
    updateChrome();
  };
}

function updateRelativeTimes() {
  if (document.hidden) return;
  for (const element of document.querySelectorAll('[data-time]')) {
    element.textContent = relativeTime(element.dataset.time);
  }
}

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const chart = document.getElementById('chart');
    if (chart && state.summary) renderChart(chart, state.summary.daily);
  }, 150);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.ready) scheduleSync();
});

/* ------------------------------------------------------------------ */
/* Sessão expirada / encerrada                                         */
/* ------------------------------------------------------------------ */

window.addEventListener('estoque:unauthorized', () => {
  closeEvents();
  clearTimeout(syncTimer);
  state.user = null;
  clearData();
  updateChrome();
  if (state.route !== 'login') navigate('login');
  else renderCurrentView();
});

/* ------------------------------------------------------------------ */
/* Inicialização                                                       */
/* ------------------------------------------------------------------ */

function handleRouteChange() {
  // Âncoras como "#view" (link de pular para o conteúdo) não são rotas.
  if (location.hash && !location.hash.startsWith('#/')) return;
  closeOpenDialogs();
  const { route, params } = parseRoute();

  // Se já autenticado e tentando acessar login, redireciona para painel
  if (isAuthenticated() && route === 'login') {
    navigate('painel');
    return;
  }

  // Se já está na rota de login, renderiza a tela de entrada
  if (route === 'login') {
    state.route = route;
    applyRouteParams(route, params);
    renderCurrentView();
    return;
  }

  // Se não está autenticado e tentando acessar rota protegida, redireciona para login
  if (!isAuthenticated() && PROTECTED_ROUTES.includes(route)) {
    navigate('login');
    return;
  }

  state.route = route;
  applyRouteParams(route, params);
  renderCurrentView();
}

async function init() {
  renderBoot();

  // Tenta restaurar sessão existente
  try {
    await getMe();
  } catch {
    // Sessão inválida ou não existe, continua sem usuário
    state.user = null;
  }

  const { route, params } = parseRoute();
  state.route = route;
  applyRouteParams(route, params);

  // Adiciona listener de rota ANTES de sincronizar, para capturar redirecionamentos.
  // O evento próprio cobre navigate() para a rota em que já estamos.
  window.addEventListener('hashchange', handleRouteChange);
  window.addEventListener('estoque:routechange', handleRouteChange);

  // Os dados só são carregados com sessão ativa; sem login, a tela de
  // entrada aparece sem expor o estoque.
  if (isAuthenticated()) {
    try {
      await syncNow({ full: true });
    } catch (error) {
      if (error.status === 401) {
        state.user = null;
      } else {
        renderBootError();
        return;
      }
    }
  }

  // Processa a rota atual (necessário porque hashchange só dispara em mudanças)
  handleRouteChange();

  // SSE só faz sentido com sessão ativa; na tela de login fica desligado
  if (isAuthenticated()) connectEvents();
  setInterval(updateRelativeTimes, 60000);
}

init();

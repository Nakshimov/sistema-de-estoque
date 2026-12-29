'use strict';

/* Auditoria: histórico de ações administrativas e de estoque (admin e supervisor). */

import {
  state, esc, num, icon, api, toast, fmt, isAdminOrSupervisor as isAdmin,
} from '../core.js';

const ACTION_OPTIONS = [
  ['auth.login', 'Login'],
  ['auth.login_failed', 'Falha de login'],
  ['auth.logout', 'Logout'],
  ['user.create', 'Usuário criado'],
  ['user.update', 'Usuário atualizado'],
  ['user.password', 'Senha alterada'],
  ['user.delete', 'Usuário excluído'],
  ['category.create', 'Categoria criada'],
  ['category.update', 'Categoria atualizada'],
  ['category.delete', 'Categoria excluída'],
  ['product.create', 'Produto criado'],
  ['product.update', 'Produto atualizado'],
  ['product.delete', 'Produto excluído'],
  ['movement.create', 'Movimentação'],
  ['movement.cancel', 'Cancelamento'],
  ['stock.adjust', 'Ajuste de inventário'],
  ['backup.create', 'Backup criado'],
  ['backup.cleanup', 'Limpeza do histórico'],
  ['backup.delete', 'Backup excluído'],
  ['backup.restore', 'Restauração'],
];

const ACTION_LABELS = Object.fromEntries(ACTION_OPTIONS);

function actionTone(action) {
  if (/failed|delete|cancel/i.test(action)) return 'danger';
  if (/adjust|update/i.test(action)) return 'warn';
  if (/login$|create$|logout/i.test(action)) return 'ok';
  return 'neutral';
}

function actionLabel(action) {
  return ACTION_LABELS[action] || action || '—';
}

function prettyDetails(raw) {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return String(raw);
  }
}

const auditState = {
  items: [],
  total: 0,
  loading: false,
  error: false,
  filter: { q: '', action: '' },
  token: 0,
};

function auditFiltered() {
  return Boolean(auditState.filter.q || auditState.filter.action);
}

export function auditView() {
  if (!isAdmin()) {
    return `
      <header class="page-head">
        <div>
          <h1>Auditoria</h1>
          <p class="lede">Histórico de ações do sistema.</p>
        </div>
      </header>
      <section class="panel">
        <div class="empty">
          <div class="empty-icon">${icon('alert')}</div>
          <h3>Acesso restrito</h3>
          <p>Apenas o administrador ou supervisor pode consultar a auditoria.</p>
        </div>
      </section>`;
  }

  const options = ACTION_OPTIONS
    .map(([value, label]) => `<option value="${value}" ${auditState.filter.action === value ? 'selected' : ''}>${esc(label)}</option>`)
    .join('');

  return `
    <header class="page-head">
      <div>
        <h1>Auditoria</h1>
        <p class="lede">Registro de logins, cadastros, movimentações, ajustes, cancelamentos e backups.</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-secondary" data-action="audit-refresh">${icon('refresh')}Atualizar</button>
      </div>
    </header>

    <section class="panel audit-panel">
      <header class="panel-head">
        <h2>Registros</h2>
        <div class="history-filters audit-filters">
          <div class="search search-sm">
            ${icon('search', 15)}
            <input id="audit-search" type="search" placeholder="Filtrar por usuário, resumo ou ação" aria-label="Filtrar auditoria" autocomplete="off" value="${esc(auditState.filter.q)}">
          </div>
          <select id="audit-action" aria-label="Filtrar por ação">
            <option value="" ${auditState.filter.action === '' ? 'selected' : ''}>Todas as ações</option>
            ${options}
          </select>
        </div>
      </header>

      <div class="table-wrap">
        <table class="data-table audit-table">
          <thead>
            <tr>
              <th class="col-time">Data e hora</th>
              <th class="col-audit-user">Usuário</th>
              <th class="col-kind">Ação</th>
              <th>Detalhes</th>
            </tr>
          </thead>
          <tbody id="audit-body">
            <tr><td colspan="4"><div class="empty"><div class="spinner"></div><p>Carregando auditoria…</p></div></td></tr>
          </tbody>
        </table>
      </div>

      <footer class="panel-foot" id="audit-foot" hidden></footer>
    </section>`;
}

export function bindAudit(signal) {
  if (!isAdmin() || !document.getElementById('audit-body')) return;

  const search = document.getElementById('audit-search');
  const actionSelect = document.getElementById('audit-action');
  let timer = null;

  search?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      auditState.filter.q = search.value;
      loadAudit({ reset: true });
    }, 220);
  });

  actionSelect?.addEventListener('change', () => {
    auditState.filter.action = actionSelect.value;
    loadAudit({ reset: true });
  });

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;

    if (action === 'audit-more') {
      loadAudit();
      return;
    }
    if (action === 'audit-retry' || action === 'audit-refresh') {
      loadAudit({ reset: true });
      return;
    }
    if (action === 'audit-clear-filters') {
      auditState.filter = { q: '', action: '' };
      if (search) search.value = '';
      if (actionSelect) actionSelect.value = '';
      loadAudit({ reset: true });
    }
  }, { signal });

  loadAudit({ reset: true });
}

export async function refreshAuditView() {
  if (!isAdmin() || !document.getElementById('audit-body')) return;
  await loadAudit({ reset: true });
}

export async function loadAudit({ reset = false } = {}) {
  if (reset) {
    auditState.items = [];
    auditState.total = 0;
  }

  const token = ++auditState.token;
  auditState.loading = true;
  auditState.error = false;

  const body = document.getElementById('audit-body');
  if (body && reset) {
    body.innerHTML = '<tr><td colspan="4"><div class="empty"><div class="spinner"></div><p>Carregando auditoria…</p></div></td></tr>';
  }

  const params = new URLSearchParams({
    limit: '80',
    offset: String(auditState.items.length),
  });
  if (auditState.filter.action) params.set('action', auditState.filter.action);
  if (auditState.filter.q) params.set('q', auditState.filter.q);

  try {
    const data = await api(`/api/audit?${params.toString()}`);
    if (token !== auditState.token) return;
    auditState.items = auditState.items.concat(data.items || []);
    auditState.total = Number(data.total) || 0;
  } catch (error) {
    if (token === auditState.token) {
      auditState.error = true;
      toast('error', 'Não foi possível carregar a auditoria', error.message);
    }
  } finally {
    if (token === auditState.token) {
      auditState.loading = false;
      renderAudit();
    }
  }
}

function auditRow(item) {
  const date = new Date(item.at);
  const when = Number.isFinite(date.getTime()) ? fmt.dateTime.format(date) : '—';
  const userName = item.user_name || 'Sistema';
  const username = item.username ? `@${item.username}` : '';
  const details = prettyDetails(item.details);
  const detailsHtml = details
    ? `<details class="audit-details"><summary>Ver detalhes</summary><pre>${esc(details)}</pre></details>`
    : '';

  return `
    <tr>
      <td class="col-time time-cell">${esc(when)}</td>
      <td class="col-audit-user">
        <div class="audit-user">
          <strong>${esc(userName)}</strong>
          ${username ? `<span class="mono">${esc(username)}</span>` : ''}
        </div>
      </td>
      <td class="col-kind">
        <span class="audit-badge tone-${actionTone(item.action)}" title="${esc(item.action)}">${esc(actionLabel(item.action))}</span>
      </td>
      <td class="audit-summary">
        <span>${esc(item.summary || '—')}</span>
        ${detailsHtml}
      </td>
    </tr>`;
}

function auditEmptyRow() {
  if (auditState.error) {
    return `
      <tr><td colspan="4">
        <div class="empty">
          <div class="empty-icon">${icon('alert')}</div>
          <h3>Não foi possível carregar a auditoria</h3>
          <p>Verifique a conexão com o servidor e tente novamente.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-action="audit-retry">Tentar novamente</button>
        </div>
      </td></tr>`;
  }

  if (auditFiltered()) {
    return `
      <tr><td colspan="4">
        <div class="empty">
          <div class="empty-icon">${icon('search')}</div>
          <h3>Nenhum registro encontrado</h3>
          <p>Tente outro termo ou limpe os filtros.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-action="audit-clear-filters">Limpar filtros</button>
        </div>
      </td></tr>`;
  }

  return `
    <tr><td colspan="4">
      <div class="empty">
        <div class="empty-icon">${icon('history')}</div>
        <h3>Nenhum registro de auditoria ainda</h3>
        <p>As ações administrativas e de estoque aparecem aqui em ordem cronológica.</p>
      </div>
    </td></tr>`;
}

function renderAudit() {
  const body = document.getElementById('audit-body');
  if (!body) return;

  body.innerHTML = auditState.items.length
    ? auditState.items.map(auditRow).join('')
    : auditEmptyRow();

  const foot = document.getElementById('audit-foot');
  if (!foot) return;

  if (!auditState.items.length) {
    foot.hidden = true;
    foot.innerHTML = '';
    return;
  }

  foot.hidden = false;
  foot.innerHTML = `
    <span class="history-summary">Mostrando ${num(auditState.items.length)} de ${num(auditState.total)} registro${auditState.total === 1 ? '' : 's'}</span>
    ${auditState.items.length < auditState.total
      ? '<button type="button" class="btn btn-secondary btn-sm" data-action="audit-more">Carregar mais</button>'
      : ''}`;
}

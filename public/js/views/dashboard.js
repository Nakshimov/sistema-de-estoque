'use strict';

import { state, fmt, num, esc, icon, relativeTime, categoryChip, isAdminOrSupervisor as isAdmin, parseIsoDate } from '../core.js';
import { renderChart } from '../chart.js';

export function dashboardView() {
  const summary = state.summary;
  if (!summary) return '';

  const empty = state.products.length === 0;
  const head = `
    <header class="page-head">
      <div>
        <h1>Painel</h1>
        <p class="lede">${empty
          ? 'Comece cadastrando o primeiro produto do estoque.'
          : `Visão geral do estoque · atualizado ${relativeTime(summary.generatedAt)}`}</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-secondary" data-action="print-count-sheet" title="Imprimir lista de contagem do estoque">${icon('print')}Lista de contagem</button>
        ${isAdmin() ? `<button type="button" class="btn btn-secondary" data-action="new-product">${icon('plus')}Novo produto</button>` : ''}
        <a class="btn btn-primary" href="#/movimentacoes">${icon('arrowIn')}Registrar movimentação</a>
      </div>
    </header>`;

  if (empty) {
    return head + ledger(summary) + onboarding();
  }

  return head + ledger(summary) + `
    <div class="dash-grid">
      <section class="panel chart-panel">
        <header class="panel-head">
          <h2>Movimento dos últimos 14 dias</h2>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch in"></span>Entradas</span>
            <span class="legend-item"><span class="legend-swatch out"></span>Saídas</span>
          </div>
        </header>
        <div class="chart-wrap">
          <div class="chart" id="chart"></div>
        </div>
      </section>
      ${lowStockPanel(summary)}
    </div>
    ${recentPanel()}
  `;
}

function ledger(summary) {
  return `
    <section class="ledger" aria-label="Resumo do estoque">
      <div class="ledger-item">
        <span class="ledger-label">Produtos</span>
        <strong class="ledger-value">${num(summary.productCount)}</strong>
        <span class="ledger-note">em ${num(summary.categoryCount)} categoria${summary.categoryCount === 1 ? '' : 's'}</span>
      </div>
      <div class="ledger-item">
        <span class="ledger-label">Unidades em estoque</span>
        <strong class="ledger-value">${num(summary.totalUnits)}</strong>
        <span class="ledger-note${summary.lowStockCount ? ' is-warn' : ''}">${summary.lowStockCount
          ? `${num(summary.lowStockCount)} abaixo do mínimo`
          : 'Tudo acima do mínimo'}</span>
      </div>
      <div class="ledger-item">
        <span class="ledger-label">Entradas hoje</span>
        <strong class="ledger-value">${num(summary.todayIn)}</strong>
        <span class="ledger-note">${num(summary.todayEntries)} registro${summary.todayEntries === 1 ? '' : 's'}</span>
      </div>
      <div class="ledger-item">
        <span class="ledger-label">Saídas hoje</span>
        <strong class="ledger-value">${num(summary.todayOut)}</strong>
        <span class="ledger-note">${num(summary.todayExits)} registro${summary.todayExits === 1 ? '' : 's'}</span>
      </div>
    </section>`;
}

function lowStockPanel(summary) {
  const items = summary.lowStock || [];
  const rows = items.map((product) => {
    const minStock = Number(product.min_stock) || 0;
    const stock = Number(product.stock) || 0;
    const deficit = product.deficit !== undefined ? Number(product.deficit) : Math.max(minStock - stock, 0);
    return `
      <div class="low-row">
        <div class="low-main">
          <strong>${esc(product.name)}</strong>
          <span>${esc(product.category_name || 'Sem categoria')} · mínimo ${num(minStock)} ${esc(product.unit)} · faltam ${num(deficit)} ${esc(product.unit)}</span>
        </div>
        <div class="low-stock">
          <strong>${num(stock)}</strong>
          <span>${esc(product.unit)}</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="repor" data-id="${product.id}">Repor</button>
      </div>`;
  }).join('');

  return `
    <section class="panel low-panel">
      <header class="panel-head">
        <div class="panel-title">
          <h2>Precisa repor</h2>
          <span class="count-pill">${num(summary.lowStockCount)}</span>
        </div>
        <div class="panel-actions">
          <a class="btn btn-secondary btn-sm" href="/api/export/replenishment.csv" download title="Baixar relatório de reposição em CSV">${icon('download', 15)}CSV</a>
          <button type="button" class="btn btn-secondary btn-sm" data-action="print-replenishment" title="Imprimir relatório de reposição">${icon('print', 15)}Imprimir</button>
        </div>
      </header>
      ${rows
        ? `<div class="low-list">${rows}</div>`
        : `<div class="low-empty">
            ${icon('check', 20)}
            <span>Nenhum produto abaixo do mínimo.</span>
          </div>`}
    </section>`;
}

function recentQty(movement) {
  const kind = movement.kind === 'out' || movement.kind === 'adjust' ? movement.kind : 'in';
  if (kind === 'adjust') {
    const delta = Number(movement.quantity) || 0;
    const sign = delta > 0 ? '+' : (delta < 0 ? '−' : '');
    return { kind, sign, text: `${sign}${num(Math.abs(delta))} ${esc(movement.unit)}`, label: 'ajuste' };
  }
  return {
    kind,
    sign: kind === 'in' ? '+' : '−',
    text: `${kind === 'in' ? '+' : '−'}${num(movement.quantity)} ${esc(movement.unit)}`,
    label: kind === 'in' ? 'entrada' : 'saída',
  };
}

function recentPanel() {
  const rows = state.recentMovements.map((movement) => {
    const meta = recentQty(movement);
    const person = movement.person ?? movement.user_name ?? '';
    const note = movement.reason || movement.note || '';
    const iconName = meta.kind === 'in' ? 'arrowIn' : meta.kind === 'out' ? 'arrowOut' : 'adjust';
    const date = parseIsoDate(movement.occurred_at);
    const dateTitle = date ? fmt.dateTime.format(date) : '—';
    return `
      <div class="movement-row">
        <span class="move-icon ${meta.kind}">${icon(iconName, 15)}</span>
        <div class="move-main">
          <strong>${esc(movement.product_name)}</strong>
          <span>${esc(person)} · ${meta.label}${note ? ` · ${esc(note)}` : ''}${movement.voided_at ? ' · cancelada' : ''}</span>
        </div>
        <span class="move-qty ${meta.kind}">${meta.text}</span>
        <time class="move-time" data-time="${movement.occurred_at}" datetime="${movement.occurred_at}" title="${dateTitle}">${relativeTime(movement.occurred_at)}</time>
      </div>`;
  }).join('');

  return `
    <section class="panel recent-panel">
      <header class="panel-head">
        <h2>Últimas movimentações</h2>
        <a class="link-more" href="#/movimentacoes">Ver histórico ${icon('chevronRight', 14)}</a>
      </header>
      ${rows || `
        <div class="empty">
          <div class="empty-icon">${icon('arrowIn')}</div>
          <h3>Nenhuma movimentação ainda</h3>
          <p>As entradas, saídas e ajustes aparecem aqui com horário e o nome de quem movimentou.</p>
          <a class="btn btn-secondary btn-sm" href="#/movimentacoes">Registrar a primeira</a>
        </div>`}
    </section>`;
}

function onboarding() {
  return `
    <section class="panel onboard">
      <div class="onboard-main">
        <span class="onboard-mark">${icon('box', 26)}</span>
        <h2>Seu estoque começa aqui</h2>
        <p>${isAdmin()
          ? 'Cadastre produtos com nome e código de barras, registre cada entrada e saída com horário e responsável, e organize tudo por categorias.'
          : 'Ainda não há produtos cadastrados. Peça ao administrador para cadastrar os primeiros itens.'}</p>
        ${isAdmin() ? `
        <div class="onboard-actions">
          <button type="button" class="btn btn-primary" data-action="new-product">${icon('plus')}Cadastrar produto</button>
          <a class="btn btn-secondary" href="#/categorias">Criar categorias</a>
        </div>` : ''}
      </div>
      <ol class="steps">
        <li><span>1</span><div><strong>Organize por categoria</strong><p>Crie categorias como Bebidas, Limpeza ou Ferramentas.</p></div></li>
        <li><span>2</span><div><strong>Cadastre os produtos</strong><p>Nome, código de barras, unidade e estoque mínimo.</p></div></li>
        <li><span>3</span><div><strong>Registre as movimentações</strong><p>Cada entrada e saída guarda data, hora e quem movimentou.</p></div></li>
      </ol>
    </section>`;
}

export function bindDashboard() {
  const chart = document.getElementById('chart');
  if (chart && state.summary) renderChart(chart, state.summary.daily);
}

export { categoryChip };

'use strict';

import { state, esc, num, icon, normalize, relativeTime, fmt, categoryChip, isAdminOrSupervisor, parseIsoDate } from '../core.js';

export function productsView() {
  const list = filteredProducts();
  const totalUnits = state.products.reduce((sum, product) => sum + product.stock, 0);

  return `
    <header class="page-head">
      <div>
        <h1>Produtos</h1>
        <p class="lede" id="products-lede">${num(state.products.length)} produto${state.products.length === 1 ? '' : 's'} · ${num(totalUnits)} unidades em estoque</p>
      </div>
      <div class="head-actions">
        <a class="btn btn-secondary" href="/api/export/products.csv" download title="Exportar produtos em CSV compatível com Excel">${icon('download')}Exportar CSV</a>
        <button type="button" class="btn btn-secondary" data-action="print-count-sheet" title="Imprimir lista de contagem do estoque">${icon('print')}Lista de contagem</button>
        ${isAdminOrSupervisor() ? `<button type="button" class="btn btn-primary" data-action="new-product">${icon('plus')}Novo produto</button>` : ''}
      </div>
    </header>

    <div class="toolbar">
      <div class="search">
        ${icon('search')}
        <input id="product-search" type="search" placeholder="Buscar por nome ou código de barras" aria-label="Buscar produtos" autocomplete="off" value="${esc(state.productFilter.q)}">
      </div>
      <select id="product-category" aria-label="Filtrar por categoria">
        ${categoryOptions(state.productFilter.category)}
      </select>
      <a class="btn btn-secondary btn-sm" href="/api/export/count-sheet.csv" download title="Baixar lista de contagem em CSV">${icon('download', 15)}Contagem em CSV</a>
      <span class="toolbar-meta" id="products-count">${countLabel(list.length)}</span>
    </div>

    <section class="panel">
      <div class="table-wrap">
        <table class="data-table products-table">
          <thead>
            <tr>
              <th>Produto</th>
              <th class="col-category">Categoria</th>
              <th class="num">Estoque</th>
              <th class="num col-min">Mínimo</th>
              <th class="col-last">Última mov.</th>
              <th class="actions"><span class="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody id="products-body">${productsRows(list)}</tbody>
        </table>
      </div>
    </section>`;
}

function categoryOptions(selected) {
  const options = [`<option value="all">Todas as categorias</option>`];
  for (const category of state.categories) {
    options.push(
      `<option value="${category.id}" ${String(selected) === String(category.id) ? 'selected' : ''}>${esc(category.name)}</option>`
    );
  }
  if (state.products.some((product) => !product.category_id)) {
    options.push(`<option value="none" ${selected === 'none' ? 'selected' : ''}>Sem categoria</option>`);
  }
  return options.join('');
}

function filteredProducts() {
  const query = normalize(state.productFilter.q);
  const category = state.productFilter.category;

  return state.products.filter((product) => {
    if (category === 'none') {
      if (product.category_id) return false;
    } else if (category !== 'all' && String(product.category_id) !== String(category)) {
      return false;
    }
    if (!query) return true;
    return normalize(product.name).includes(query)
      || normalize(product.barcode || '').includes(query);
  });
}

function countLabel(visible) {
  const filtered = state.productFilter.q || state.productFilter.category !== 'all';
  if (!state.products.length) return 'Nenhum produto';
  return filtered
    ? `${num(visible)} de ${num(state.products.length)} produtos`
    : `${num(visible)} produto${visible === 1 ? '' : 's'}`;
}

function productsRows(list) {
  if (!list.length) return emptyRow();
  return list.map(productRow).join('');
}

function productRow(product) {
  const low = product.min_stock > 0 && product.stock <= product.min_stock;
  const lastDate = parseIsoDate(product.last_movement_at);
  const lastMovement = lastDate
    ? `<span title="${fmt.dateTime.format(lastDate)}">${relativeTime(product.last_movement_at)}</span>`
    : '—';

  return `
    <tr>
      <td>
        <div class="cell-product">
          <strong>${esc(product.name)}</strong>
          <span class="cell-code${product.barcode ? '' : ' is-empty'}">${product.barcode ? esc(product.barcode) : 'sem código de barras'}</span>
          <span class="only-mobile mobile-category">${categoryChip(product)}</span>
        </div>
      </td>
      <td class="col-category">${categoryChip(product)}</td>
      <td class="num">
        <div class="stock-cell">
          <span class="stock${low ? ' is-low' : ''}"><strong>${num(product.stock)}</strong><span>${esc(product.unit)}</span></span>
          ${low ? '<span class="badge badge-low">Repor</span>' : ''}
        </div>
      </td>
      <td class="num col-min muted">${product.min_stock ? num(product.min_stock) : '—'}</td>
      <td class="col-last muted">${lastMovement}</td>
      <td class="actions">
        <button type="button" class="icon-btn" data-action="move-product" data-id="${product.id}" data-kind="in" title="Registrar movimentação" aria-label="Movimentar ${esc(product.name)}">${icon('arrowIn')}</button>
        ${isAdminOrSupervisor() ? `
        <button type="button" class="icon-btn" data-action="edit-product" data-id="${product.id}" title="Editar produto" aria-label="Editar ${esc(product.name)}">${icon('edit')}</button>
        <button type="button" class="icon-btn danger" data-action="delete-product" data-id="${product.id}" title="Excluir produto" aria-label="Excluir ${esc(product.name)}">${icon('trash')}</button>` : ''}
      </td>
    </tr>`;
}

function emptyRow() {
  if (!state.products.length) {
    return `
      <tr>
        <td colspan="6">
          <div class="empty">
            <div class="empty-icon">${icon('box')}</div>
            <h3>Nenhum produto cadastrado</h3>
            <p>${isAdminOrSupervisor()
              ? 'Cadastre o primeiro produto com nome e código de barras para começar a controlar as entradas e saídas.'
              : 'Ainda não há produtos cadastrados. Peça ao administrador para cadastrar os primeiros itens.'}</p>
            ${isAdminOrSupervisor() ? `<button type="button" class="btn btn-primary btn-sm" data-action="new-product">${icon('plus')}Cadastrar produto</button>` : ''}
          </div>
        </td>
      </tr>`;
  }

  return `
    <tr>
      <td colspan="6">
        <div class="empty">
          <div class="empty-icon">${icon('search')}</div>
          <h3>Nenhum produto encontrado</h3>
          <p>Tente outro nome ou código de barras, ou limpe os filtros.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-action="clear-product-filters">Limpar filtros</button>
        </div>
      </td>
    </tr>`;
}

export function refreshProductsTable() {
  const body = document.getElementById('products-body');
  if (!body) return;

  const list = filteredProducts();
  body.innerHTML = productsRows(list);

  const count = document.getElementById('products-count');
  if (count) count.textContent = countLabel(list.length);

  const lede = document.getElementById('products-lede');
  if (lede) {
    const totalUnits = state.products.reduce((sum, product) => sum + product.stock, 0);
    lede.textContent = `${num(state.products.length)} produto${state.products.length === 1 ? '' : 's'} · ${num(totalUnits)} unidades em estoque`;
  }
}

export function bindProducts(signal) {
  const search = document.getElementById('product-search');
  const category = document.getElementById('product-category');
  let timer = null;

  search?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.productFilter.q = search.value;
      refreshProductsTable();
    }, 120);
  });

  category?.addEventListener('change', () => {
    state.productFilter.category = category.value;
    refreshProductsTable();
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-action="clear-product-filters"]')) return;
    state.productFilter.q = '';
    state.productFilter.category = 'all';
    if (search) search.value = '';
    if (category) category.value = 'all';
    refreshProductsTable();
    search?.focus();
  }, { signal });
}

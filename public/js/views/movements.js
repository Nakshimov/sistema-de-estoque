'use strict';

import {
  state, esc, num, icon, normalize, fmt, dayLabel, localDateKey, api, toast,
  syncNow, findProduct, findExactProduct, createDraft, highlightPrefix, categoryChip,
  setLoading, isAdminOrSupervisor as isAdmin, isDecimalUnit, parseQuantityInput,
  parseIsoDate,
} from '../core.js';
import { openProductDrawer } from '../product-drawer.js';

let historyError = false;
let loadToken = 0;

const KIND_LABELS = { in: 'Entrada', out: 'Saída', adjust: 'Ajuste' };

function kindHint(kind) {
  if (kind === 'in') return 'Soma ao estoque do produto.';
  if (kind === 'out') return 'Retira do estoque do produto.';
  return 'Corrige o estoque para a quantidade contada, com motivo.';
}

function submitLabel(kind) {
  if (kind === 'in') return 'Registrar entrada';
  if (kind === 'out') return 'Registrar saída';
  return 'Registrar ajuste';
}

function exportHref() {
  const params = new URLSearchParams();
  if (state.movementFilter.kind !== 'all') params.set('kind', state.movementFilter.kind);
  if (state.movementFilter.q) params.set('q', state.movementFilter.q);
  if (state.movementFilter.status !== 'all') params.set('status', state.movementFilter.status);
  const query = params.toString();
  return `/api/export/movements.csv${query ? `?${query}` : ''}`;
}

function qtyHintText(product) {
  if (!product) return 'Selecione o produto para saber se aceita casas decimais.';
  return isDecimalUnit(product.unit)
    ? `Aceita até 3 casas decimais (${product.unit}). Ex.: 1,5`
    : `Somente números inteiros (${product.unit}).`;
}

function applyQtyInputMode(product, qtyInput, hintEl) {
  if (!qtyInput) return;
  const decimal = product ? isDecimalUnit(product.unit) : false;
  qtyInput.inputMode = decimal ? 'decimal' : 'numeric';
  if (hintEl) hintEl.textContent = qtyHintText(product);
}

export function movementsView() {
  const draft = state.draft || createDraft('in');
  const selected = findProduct(draft.productId);
  const kind = draft.kind === 'out' || draft.kind === 'adjust' ? draft.kind : 'in';
  const isAdjust = kind === 'adjust';

  return `
    <header class="page-head">
      <div>
        <h1>Movimentações</h1>
        <p class="lede">Registre entradas, saídas e ajustes de inventário. O horário, o responsável e o motivo ficam gravados no histórico.</p>
      </div>
    </header>

    <section class="panel movement-panel">
      <form id="movement-form" novalidate autocomplete="off">
        <div class="movement-head">
          <div class="segmented" role="group" aria-label="Tipo de movimentação">
            <button type="button" data-kind="in" aria-pressed="${kind === 'in'}">${icon('arrowIn', 15)}Entrada</button>
            <button type="button" data-kind="out" aria-pressed="${kind === 'out'}">${icon('arrowOut', 15)}Saída</button>
            <button type="button" data-kind="adjust" aria-pressed="${isAdjust}">${icon('adjust', 15)}Ajuste</button>
          </div>
          <p class="movement-hint" id="movement-hint">${kindHint(kind)}</p>
        </div>

        <div class="movement-grid">
          <div class="field col-span-2">
            <label for="mov-name">Produto <span class="req">*</span></label>
            <div class="combo">
              <input id="mov-name" type="text" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="mov-name-list" placeholder="Digite o nome do produto" value="${selected ? esc(selected.name) : ''}">
              <div class="combo-list" id="mov-name-list" role="listbox" aria-label="Sugestões de produtos" hidden></div>
            </div>
          </div>

          <div class="field">
            <label for="mov-barcode">Código de barras</label>
            <div class="combo">
              <input id="mov-barcode" class="mono" type="text" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="mov-barcode-list" placeholder="Bipe ou digite" value="${selected?.barcode ? esc(selected.barcode) : ''}">
              <div class="combo-list" id="mov-barcode-list" role="listbox" aria-label="Sugestões por código de barras" hidden></div>
            </div>
          </div>

          <div class="field">
            <label for="mov-qty"><span id="mov-qty-label">${isAdjust ? 'Quantidade contada' : 'Quantidade'} <span class="req">*</span></span></label>
            <input id="mov-qty" type="text" inputmode="${selected && isDecimalUnit(selected.unit) ? 'decimal' : 'numeric'}" autocomplete="off" placeholder="0" aria-describedby="mov-qty-hint" value="${esc(draft.quantity)}">
            <span class="hint" id="mov-qty-hint">${qtyHintText(selected)}</span>
          </div>

          <div class="field">
            <label for="mov-person">Responsável</label>
            <input id="mov-person" type="text" value="${esc(state.user?.name || '')}" readonly aria-readonly="true">
            <span class="hint">Registrado automaticamente com o usuário logado.</span>
          </div>

          <div class="field col-span-2" id="mov-reason-field" ${isAdjust ? '' : 'hidden'}>
            <label for="mov-reason">Motivo do ajuste <span class="req">*</span></label>
            <input id="mov-reason" type="text" maxlength="200" placeholder="Ex.: Contagem mensal, avaria, perda, erro de lançamento…" value="${esc(draft.reason || '')}">
          </div>

          <div class="field col-span-2 field-note">
            <label for="mov-note">Observação <span class="opt">opcional</span></label>
            <input id="mov-note" type="text" maxlength="300" placeholder="Nota fiscal, destino, complemento do motivo…" value="${esc(draft.note)}">
          </div>

          <div class="field field-submit">
            <button type="submit" class="btn ${kind === 'out' ? 'btn-danger' : 'btn-primary'}" id="mov-submit">${submitLabel(kind)}</button>
          </div>
        </div>

        <div class="picked ${selected ? 'is-selected' : 'is-empty'}" id="picked">${pickedHtml(selected)}</div>
        <p class="form-error" id="movement-error" role="alert" hidden></p>
      </form>
    </section>

    <section class="panel history-panel">
      <header class="panel-head">
        <h2>Histórico</h2>
        <div class="history-filters">
          <div class="search search-sm">
            ${icon('search', 15)}
            <input id="history-search" type="search" placeholder="Filtrar por produto ou código" aria-label="Filtrar histórico" value="${esc(state.movementFilter.q)}">
          </div>
          <select id="history-kind" aria-label="Filtrar por tipo">
            <option value="all" ${state.movementFilter.kind === 'all' ? 'selected' : ''}>Tudo</option>
            <option value="in" ${state.movementFilter.kind === 'in' ? 'selected' : ''}>Entradas</option>
            <option value="out" ${state.movementFilter.kind === 'out' ? 'selected' : ''}>Saídas</option>
            <option value="adjust" ${state.movementFilter.kind === 'adjust' ? 'selected' : ''}>Ajustes</option>
          </select>
          <select id="history-status" aria-label="Filtrar por situação">
            <option value="all" ${state.movementFilter.status === 'all' ? 'selected' : ''}>Todas</option>
            <option value="active" ${state.movementFilter.status === 'active' ? 'selected' : ''}>Ativas</option>
            <option value="voided" ${state.movementFilter.status === 'voided' ? 'selected' : ''}>Canceladas</option>
          </select>
          <a class="btn btn-secondary btn-sm" id="history-export" href="${exportHref()}" download title="Exportar histórico em CSV compatível com Excel">${icon('download', 15)}CSV</a>
        </div>
      </header>

      <div class="table-wrap">
        <table class="data-table history-table">
          <thead>
            <tr>
              <th class="col-time">Hora</th>
              <th>Produto</th>
              <th class="col-kind">Tipo</th>
              <th class="num">Qtd.</th>
              <th class="col-person">Responsável</th>
              <th class="col-note">Observação</th>
              <th class="actions"><span class="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody id="history-body">
            <tr><td colspan="7"><div class="empty"><div class="spinner"></div><p>Carregando histórico…</p></div></td></tr>
          </tbody>
        </table>
      </div>

      <footer class="panel-foot" id="history-foot" hidden></footer>
    </section>`;
}

function pickedHtml(product) {
  if (!product) {
    return `
      <span class="picked-icon">${icon('scan', 17)}</span>
      <p>Digite o nome ou o código de barras para localizar o produto.</p>`;
  }

  const label = state.draft?.kind === 'out' ? 'Disponível' : 'Estoque atual';
  return `
    <span class="picked-icon">${icon('box', 17)}</span>
    <div class="picked-main">
      <strong>${esc(product.name)}</strong>
      <span>${categoryChip(product)}${product.barcode ? `<span class="mono">${esc(product.barcode)}</span>` : ''}</span>
    </div>
    <div class="picked-stock">
      <span>${label}</span>
      <strong>${num(product.stock)} <small>${esc(product.unit)}</small></strong>
    </div>
    <button type="button" class="icon-btn" data-clear-product aria-label="Limpar produto selecionado" title="Limpar produto">${icon('close', 16)}</button>`;
}

function comboOption(product, query, field, index) {
  const name = field === 'name' ? highlightPrefix(product.name, query) : esc(product.name);
  return `
    <button type="button" class="combo-option" role="option" id="combo-opt-${field}-${index}" data-index="${index}" aria-selected="false">
      <span class="combo-main">
        <span class="combo-name">${name}</span>
        <span class="combo-sub">
          ${product.barcode ? `<span class="combo-code">${esc(product.barcode)}</span>` : ''}
          <span class="combo-cat">${esc(product.category_name || 'Sem categoria')}</span>
        </span>
      </span>
      <span class="combo-stock">${num(product.stock)} <small>${esc(product.unit)}</small></span>
    </button>`;
}

function attachCombo({ input, list, field, signal, onPick }) {
  if (!input || !list) return;

  let options = [];
  let activeIndex = -1;
  let isOpen = false;

  const close = () => {
    isOpen = false;
    activeIndex = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };

  const open = () => {
    isOpen = true;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const pick = (product) => {
    close();
    onPick(product);
  };

  const setActive = (index) => {
    const items = Array.from(list.querySelectorAll('.combo-option'));
    if (!items.length) return;
    activeIndex = (index + items.length) % items.length;
    items.forEach((item, itemIndex) => {
      const selected = itemIndex === activeIndex;
      item.classList.toggle('is-active', selected);
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    input.setAttribute('aria-activedescendant', items[activeIndex].id);
    items[activeIndex].scrollIntoView({ block: 'nearest' });
  };

  const build = () => {
    const query = normalize(input.value);
    if (!query) {
      close();
      return;
    }

    options = state.products
      .filter((product) => normalize(
        field === 'barcode' ? (product.barcode || '') : product.name
      ).startsWith(query))
      .slice(0, 8);

    if (!options.length) {
      list.innerHTML = `
        <div class="combo-empty">
          Nenhum produto começa com “${esc(input.value)}”.
          ${isAdmin() ? `<button type="button" class="link-btn" data-quick-product="${esc(input.value)}">Cadastrar este produto</button>` : ''}
        </div>`;
      open();
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      return;
    }

    list.innerHTML = options
      .map((product, index) => comboOption(product, input.value, field, index))
      .join('');
    open();
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
  };

  input.addEventListener('input', build);

  input.addEventListener('keydown', (event) => {
    if (!isOpen) {
      if (event.key === 'Enter') {
        const exact = findExactProduct(input.value, field);
        if (exact) {
          event.preventDefault();
          pick(exact);
        }
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (options[activeIndex]) {
        pick(options[activeIndex]);
      } else {
        const exact = findExactProduct(input.value, field);
        if (exact) pick(exact);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      close();
    }
  });

  list.addEventListener('mousedown', (event) => event.preventDefault());

  list.addEventListener('click', (event) => {
    const quick = event.target.closest('[data-quick-product]');
    if (quick) {
      event.preventDefault();
      close();
      openProductDrawer({
        prefillName: field === 'name' ? quick.dataset.quickProduct : '',
        prefillBarcode: field === 'barcode' ? quick.dataset.quickProduct : '',
        selectForMovement: true,
      });
      return;
    }

    const option = event.target.closest('.combo-option');
    if (!option) return;
    const product = options[Number(option.dataset.index)];
    if (product) pick(product);
  });

  document.addEventListener('pointerdown', (event) => {
    if (!isOpen) return;
    if (!input.closest('.combo')?.contains(event.target)) close();
  }, { signal });
}

export function bindMovements(signal) {
  const form = document.getElementById('movement-form');
  if (!form) return;

  const nameInput = document.getElementById('mov-name');
  const barcodeInput = document.getElementById('mov-barcode');
  const qtyInput = document.getElementById('mov-qty');
  const qtyLabel = document.getElementById('mov-qty-label');
  const qtyHint = document.getElementById('mov-qty-hint');
  const personInput = document.getElementById('mov-person');
  const reasonField = document.getElementById('mov-reason-field');
  const reasonInput = document.getElementById('mov-reason');
  const noteInput = document.getElementById('mov-note');
  const errorBox = document.getElementById('movement-error');
  const submit = document.getElementById('mov-submit');
  const historySearch = document.getElementById('history-search');
  const historyKind = document.getElementById('history-kind');
  const historyStatus = document.getElementById('history-status');
  const historyExport = document.getElementById('history-export');

  const refreshExport = () => {
    if (historyExport) historyExport.setAttribute('href', exportHref());
  };

  const updatePicked = () => {
    const container = document.getElementById('picked');
    if (!container) return;
    const product = findProduct(state.draft.productId);
    form.dataset.pickedId = product ? String(product.id) : '';
    container.className = `picked ${product ? 'is-selected' : 'is-empty'}`;
    container.innerHTML = pickedHtml(product);
    applyQtyInputMode(product, qtyInput, qtyHint);
  };

  const selectProduct = (product) => {
    state.draft.productId = product.id;
    state.draft.quantity = qtyInput.value;
    nameInput.value = product.name;
    barcodeInput.value = product.barcode || '';
    updatePicked();
    qtyInput.focus();
    qtyInput.select?.();
  };

  const setKind = (kind) => {
    state.draft.kind = kind;
    for (const button of form.querySelectorAll('[data-kind]')) {
      button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
    }
    const hint = document.getElementById('movement-hint');
    if (hint) hint.textContent = kindHint(kind);
    if (qtyLabel) {
      qtyLabel.innerHTML = `${kind === 'adjust' ? 'Quantidade contada' : 'Quantidade'} <span class="req">*</span>`;
    }
    if (reasonField) reasonField.hidden = kind !== 'adjust';
    if (submit) {
      submit.textContent = submitLabel(kind);
      submit.classList.toggle('btn-primary', kind !== 'out');
      submit.classList.toggle('btn-danger', kind === 'out');
    }
    updatePicked();
  };

  const showError = (message) => {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = false;
  };

  const clearError = () => {
    if (!errorBox) return;
    errorBox.hidden = true;
    errorBox.textContent = '';
  };

  updatePicked();

  for (const button of form.querySelectorAll('[data-kind]')) {
    button.addEventListener('click', () => setKind(button.dataset.kind));
  }

  nameInput.addEventListener('input', () => {
    state.draft.productId = null;
    state.draft.quantity = qtyInput.value;
    barcodeInput.value = '';
    updatePicked();
    clearError();
  });

  barcodeInput.addEventListener('input', () => {
    state.draft.productId = null;
    state.draft.quantity = qtyInput.value;
    nameInput.value = '';
    updatePicked();
    clearError();
  });

  qtyInput.addEventListener('input', () => {
    state.draft.quantity = qtyInput.value;
    clearError();
  });

  reasonInput?.addEventListener('input', () => {
    state.draft.reason = reasonInput.value;
    clearError();
  });

  noteInput.addEventListener('input', () => {
    state.draft.note = noteInput.value;
  });

  attachCombo({
    input: nameInput,
    list: document.getElementById('mov-name-list'),
    field: 'name',
    signal,
    onPick: selectProduct,
  });

  attachCombo({
    input: barcodeInput,
    list: document.getElementById('mov-barcode-list'),
    field: 'barcode',
    signal,
    onPick: selectProduct,
  });

  form.addEventListener('click', (event) => {
    if (!event.target.closest('[data-clear-product]')) return;
    state.draft.productId = null;
    nameInput.value = '';
    barcodeInput.value = '';
    updatePicked();
    nameInput.focus();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    const kind = state.draft.kind === 'out' || state.draft.kind === 'adjust' ? state.draft.kind : 'in';
    const product = findProduct(state.draft.productId)
      || findExactProduct(nameInput.value, 'name')
      || findExactProduct(barcodeInput.value, 'barcode');

    if (!product) {
      showError('Selecione um produto já cadastrado ou cadastre um novo pelo campo de busca.');
      nameInput.focus();
      return;
    }

    const decimal = isDecimalUnit(product.unit);
    const quantity = parseQuantityInput(qtyInput.value, { decimal });

    if (kind === 'adjust') {
      if (!Number.isFinite(quantity) || quantity < 0) {
        showError(decimal
          ? 'Informe a quantidade contada (0 ou mais, com até 3 casas decimais).'
          : 'Informe a quantidade contada (número inteiro, 0 ou mais).');
        qtyInput.focus();
        return;
      }
    } else if (!Number.isFinite(quantity) || quantity <= 0) {
      showError(decimal
        ? 'Informe uma quantidade maior que zero, com até 3 casas decimais.'
        : 'Informe uma quantidade inteira maior que zero.');
      qtyInput.focus();
      return;
    }

    const reason = (reasonInput?.value || '').trim();
    if (kind === 'adjust' && !reason) {
      showError('Informe o motivo do ajuste.');
      reasonInput?.focus();
      return;
    }

    const person = (state.user?.name || '').trim();
    if (!person) {
      showError('Sessão sem usuário identificado. Entre novamente no sistema.');
      return;
    }

    if (kind === 'out' && quantity > product.stock) {
      showError(`Estoque insuficiente: há ${num(product.stock)} ${product.unit} de “${product.name}”.`);
      qtyInput.focus();
      return;
    }

    const loadingLabel = kind === 'in'
      ? 'Registrando entrada…'
      : kind === 'out'
        ? 'Registrando saída…'
        : 'Registrando ajuste…';
    setLoading(submit, true, loadingLabel);

    try {
      if (kind === 'adjust') {
        const result = await api('/api/inventory/adjust', {
          method: 'POST',
          body: {
            productId: product.id,
            countedQuantity: quantity,
            reason,
            note: noteInput.value.trim(),
            person,
          },
        });

        if (result.unchanged) {
          toast(
            'success',
            'Contagem registrada',
            `${product.name}: sem diferença (${num(result.stock)} ${product.unit}). Motivo: ${reason}.`
          );
        } else {
          const delta = Number(result.delta) || 0;
          const sign = delta > 0 ? '+' : '−';
          toast(
            'success',
            'Ajuste registrado',
            `${product.name}: ${sign}${num(Math.abs(delta))} ${product.unit} · contagem ${num(result.stock)} ${product.unit}. Motivo: ${reason}.`
          );
        }
      } else {
        const result = await api('/api/movements', {
          method: 'POST',
          body: {
            productId: product.id,
            kind,
            quantity,
            person,
            note: noteInput.value.trim(),
          },
        });

        toast(
          'success',
          kind === 'in' ? 'Entrada registrada' : 'Saída registrada',
          `${product.name}: ${kind === 'in' ? '+' : '−'}${num(quantity)} ${product.unit}. Estoque agora: ${num(result.stock)} ${product.unit}.`
        );
      }

      state.draft = createDraft(kind, null);
      nameInput.value = '';
      barcodeInput.value = '';
      qtyInput.value = '';
      if (reasonInput) reasonInput.value = '';
      noteInput.value = '';
      updatePicked();
      clearError();

      await syncNow();
      nameInput.focus();
      flashLatestMovement();
    } catch (error) {
      showError(error.message);
    } finally {
      setLoading(submit, false);
    }
  });

  let searchTimer = null;

  historySearch?.addEventListener('input', () => {
    refreshExport();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.movementFilter.q = historySearch.value;
      refreshExport();
      loadMovements({ reset: true });
    }, 220);
  });

  historyKind?.addEventListener('change', () => {
    state.movementFilter.kind = historyKind.value;
    refreshExport();
    loadMovements({ reset: true });
  });

  historyStatus?.addEventListener('change', () => {
    state.movementFilter.status = historyStatus.value;
    refreshExport();
    loadMovements({ reset: true });
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="history-more"]')) {
      loadMovements();
      return;
    }
    if (event.target.closest('[data-action="history-retry"]')) {
      loadMovements({ reset: true });
      return;
    }
    if (event.target.closest('[data-action="clear-history-filters"]')) {
      state.movementFilter = { q: '', kind: 'all', status: 'all' };
      if (historySearch) historySearch.value = '';
      if (historyKind) historyKind.value = 'all';
      if (historyStatus) historyStatus.value = 'all';
      refreshExport();
      loadMovements({ reset: true });
    }
  }, { signal });

  loadMovements({ reset: true });
}

export async function refreshMovementsView() {
  const form = document.getElementById('movement-form');
  if (!form) return;

  const nameInput = document.getElementById('mov-name');
  const barcodeInput = document.getElementById('mov-barcode');
  const product = findProduct(state.draft.productId);
  const previousPicked = form.dataset.pickedId || '';

  // Produto selecionado excluído em outro computador: limpa os campos que
  // ainda mostravam o nome/código antigo. Se o produto só mudou de nome ou
  // código, atualiza os campos. Enquanto o usuário digita um produto novo
  // (sem produto selecionado), não mexe no texto.
  if (previousPicked) {
    if (product) {
      if (nameInput && nameInput.value !== product.name) nameInput.value = product.name;
      if (barcodeInput && barcodeInput.value !== (product.barcode || '')) {
        barcodeInput.value = product.barcode || '';
      }
    } else {
      if (nameInput) nameInput.value = '';
      if (barcodeInput) barcodeInput.value = '';
    }
  }
  form.dataset.pickedId = product ? String(product.id) : '';

  const picked = document.getElementById('picked');
  if (picked) {
    picked.className = `picked ${product ? 'is-selected' : 'is-empty'}`;
    picked.innerHTML = pickedHtml(product);
  }
  applyQtyInputMode(
    product,
    document.getElementById('mov-qty'),
    document.getElementById('mov-qty-hint')
  );

  const exportLink = document.getElementById('history-export');
  if (exportLink) exportLink.setAttribute('href', exportHref());

  await loadMovements({ reset: true });
}

export async function loadMovements({ reset = false } = {}) {
  if (reset) {
    state.movements = [];
    state.movementsTotal = 0;
  }

  const token = ++loadToken;
  state.movementsLoading = true;
  historyError = false;

  const body = document.getElementById('history-body');
  if (body && reset) {
    body.innerHTML = '<tr><td colspan="7"><div class="empty"><div class="spinner"></div><p>Carregando histórico…</p></div></td></tr>';
  }

  const params = new URLSearchParams({
    limit: '60',
    offset: String(state.movements.length),
  });
  if (state.movementFilter.kind !== 'all') params.set('kind', state.movementFilter.kind);
  if (state.movementFilter.q) params.set('q', state.movementFilter.q);
  if (state.movementFilter.status !== 'all') params.set('status', state.movementFilter.status);

  try {
    const data = await api(`/api/movements?${params.toString()}`);
    if (token !== loadToken) return;
    state.movements = state.movements.concat(data.items);
    state.movementsTotal = data.total;
  } catch (error) {
    if (token === loadToken) {
      historyError = true;
      toast('error', 'Não foi possível carregar o histórico', error.message);
    }
  } finally {
    if (token === loadToken) {
      state.movementsLoading = false;
      renderHistory();
    }
  }
}

function historyRows(items) {
  let lastDay = '';
  let html = '';

  for (const movement of items) {
    const date = parseIsoDate(movement.occurred_at);
    if (!date) {
      // Data inválida/ausente: renderiza a linha sem agrupamento por dia.
      html += movementRow(movement);
      continue;
    }
    const key = localDateKey(date);
    if (key !== lastDay) {
      lastDay = key;
      html += `<tr class="day-row"><td colspan="7">${esc(dayLabel(date))}</td></tr>`;
    }
    html += movementRow(movement);
  }

  return html;
}

function movementRow(movement) {
  const date = parseIsoDate(movement.occurred_at);
  const timeLabel = date ? fmt.time.format(date) : '—';
  const kind = movement.kind === 'out' || movement.kind === 'adjust' ? movement.kind : 'in';
  const isIn = kind === 'in';
  const isOut = kind === 'out';
  const isAdjust = kind === 'adjust';
  const voided = Boolean(movement.voided_at);
  const person = movement.person ?? movement.user_name ?? '';

  const badgeClass = isAdjust ? 'badge-adjust' : (isIn ? 'badge-in' : 'badge-out');
  const badge = `<span class="badge ${badgeClass}">${KIND_LABELS[kind]}</span>${voided ? ' <span class="badge badge-voided">Cancelada</span>' : ''}`;

  let qtyHtml;
  if (isAdjust) {
    const delta = Number(movement.quantity) || 0;
    const sign = delta > 0 ? '+' : (delta < 0 ? '−' : '');
    const cls = delta > 0 ? 'is-in' : (delta < 0 ? 'is-out' : 'is-adjust');
    const counted = movement.counted_quantity !== null && movement.counted_quantity !== undefined
      ? `<span class="qty-sub">contagem ${num(movement.counted_quantity)} ${esc(movement.unit)}</span>`
      : '';
    qtyHtml = `<span class="qty ${cls}">${sign}${num(Math.abs(delta))}</span> <span class="qty-unit">${esc(movement.unit)}</span>${counted}`;
  } else {
    const sign = isIn ? '+' : '−';
    const cls = isIn ? 'is-in' : 'is-out';
    qtyHtml = `<span class="qty ${cls}">${sign}${num(movement.quantity)}</span> <span class="qty-unit">${esc(movement.unit)}</span>`;
  }

  const noteParts = [];
  if (movement.reason) noteParts.push(`<span class="note-reason">Motivo: ${esc(movement.reason)}</span>`);
  if (movement.note) noteParts.push(esc(movement.note));
  const noteHtml = noteParts.length ? noteParts.join(' · ') : '—';
  const noteTitle = [
    movement.reason ? `Motivo: ${movement.reason}` : '',
    movement.note || '',
  ].filter(Boolean).join(' · ');

  const mobileNoteParts = [];
  if (movement.reason) mobileNoteParts.push(`<span class="note-reason">Motivo: ${esc(movement.reason)}</span>`);
  if (movement.note) mobileNoteParts.push(esc(movement.note));
  if (voided) {
    const voidDate = parseIsoDate(movement.voided_at);
    const when = voidDate ? fmt.dateTime.format(voidDate) : '—';
    mobileNoteParts.push(`<span class="void-inline">Cancelada em ${when}${movement.voided_by_name ? ` por ${esc(movement.voided_by_name)}` : ''}${movement.void_reason ? ` · ${esc(movement.void_reason)}` : ''}</span>`);
  }

  const action = isAdmin() && !voided
    ? `<button type="button" class="icon-btn danger" data-action="cancel-movement" data-id="${movement.id}" title="Cancelar movimentação" aria-label="Cancelar movimentação de ${esc(movement.product_name)}">${icon('ban')}</button>`
    : '';

  let voidRow = '';
  if (voided) {
    const voidDate = parseIsoDate(movement.voided_at);
    const when = voidDate ? fmt.dateTime.format(voidDate) : '—';
    voidRow = `
      <tr class="void-row">
        <td colspan="7"><span class="void-badge">Cancelada</span> em ${when}${movement.voided_by_name ? ` por ${esc(movement.voided_by_name)}` : ''}${movement.void_reason ? ` · Motivo: ${esc(movement.void_reason)}` : ''}</td>
      </tr>`;
  }

  return `
    <tr class="${voided ? 'is-voided' : ''}">
      <td class="col-time time-cell" title="${date ? fmt.dateTime.format(date) : '—'}">${timeLabel}</td>
      <td>
        <div class="cell-product">
          <strong>${esc(movement.product_name)}</strong>
          <span class="cell-code">${movement.barcode ? esc(movement.barcode) : 'sem código'}</span>
          <span class="only-mobile cell-person">${esc(person)}</span>
          ${mobileNoteParts.length ? `<span class="only-mobile cell-note">${mobileNoteParts.join(' · ')}</span>` : ''}
        </div>
      </td>
      <td class="col-kind">${badge}</td>
      <td class="num">${qtyHtml}</td>
      <td class="col-person">${esc(person)}</td>
      <td class="col-note note-cell" title="${esc(noteTitle)}">${noteHtml}</td>
      <td class="actions">${action}</td>
    </tr>${voidRow}`;
}

function historyEmptyRow() {
  if (historyError) {
    return `
      <tr><td colspan="7">
        <div class="empty">
          <div class="empty-icon">${icon('alert')}</div>
          <h3>Não foi possível carregar o histórico</h3>
          <p>Verifique a conexão com o servidor e tente novamente.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-action="history-retry">Tentar novamente</button>
        </div>
      </td></tr>`;
  }

  const filtered = state.movementFilter.q
    || state.movementFilter.kind !== 'all'
    || state.movementFilter.status !== 'all';
  if (filtered) {
    return `
      <tr><td colspan="7">
        <div class="empty">
          <div class="empty-icon">${icon('search')}</div>
          <h3>Nenhuma movimentação encontrada</h3>
          <p>Tente outro produto, tipo ou situação, ou limpe os filtros do histórico.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-action="clear-history-filters">Limpar filtros</button>
        </div>
      </td></tr>`;
  }

  return `
    <tr><td colspan="7">
      <div class="empty">
        <div class="empty-icon">${icon('arrowIn')}</div>
        <h3>Nenhuma movimentação ainda</h3>
        <p>As entradas, saídas e ajustes registrados aparecem aqui, com data, hora e o nome de quem movimentou.</p>
      </div>
    </td></tr>`;
}

function renderHistory() {
  const body = document.getElementById('history-body');
  if (!body) return;

  body.innerHTML = state.movements.length ? historyRows(state.movements) : historyEmptyRow();

  const foot = document.getElementById('history-foot');
  if (!foot) return;

  if (!state.movements.length) {
    foot.hidden = true;
    foot.innerHTML = '';
    return;
  }

  foot.hidden = false;
  foot.innerHTML = `
    <span class="history-summary">Mostrando ${num(state.movements.length)} de ${num(state.movementsTotal)} movimentaç${state.movementsTotal === 1 ? 'ão' : 'ões'}</span>
    ${state.movements.length < state.movementsTotal
      ? '<button type="button" class="btn btn-secondary btn-sm" data-action="history-more">Carregar mais</button>'
      : ''}`;
}

function flashLatestMovement() {
  setTimeout(() => {
    const first = document.querySelector('#history-body tr:not(.day-row):not(.void-row)');
    if (!first) return;
    first.classList.add('is-flash');
    setTimeout(() => first.classList.remove('is-flash'), 1700);
  }, 40);
}

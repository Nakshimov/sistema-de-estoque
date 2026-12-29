'use strict';

import {
  state, esc, icon, api, toast, syncNow, openDialog, closeDialog,
  enableBackdropClose, setLoading, createDraft, navigate, isAdminOrSupervisor as isAdmin,
  isDecimalUnit, parseQuantityInput, quantityInput, num,
} from './core.js';

function qtyHint(base, unit) {
  return isDecimalUnit(unit)
    ? `${base} Aceita até 3 casas decimais (${unit}).`
    : `${base} Somente números inteiros (${unit}).`;
}

function categoryOptions(selectedId) {
  const options = ['<option value="">Sem categoria</option>'];
  for (const category of state.categories) {
    options.push(
      `<option value="${category.id}" ${String(selectedId) === String(category.id) ? 'selected' : ''}>${esc(category.name)}</option>`
    );
  }
  return options.join('');
}

function unitOptions(selected) {
  return state.units
    .map((unit) => `<option value="${esc(unit)}" ${unit === selected ? 'selected' : ''}>${esc(unit)}</option>`)
    .join('');
}

export function openProductDrawer({ product = null, prefillName = '', prefillBarcode = '', selectForMovement = false } = {}) {
  if (!isAdmin()) {
    toast('error', 'Acesso restrito', 'Apenas o administrador ou supervisor pode cadastrar ou editar produtos.');
    return;
  }
  const isEdit = Boolean(product);
  const responsible = state.user?.name || state.operator || '';
  const initialUnit = product?.unit || 'un';
  const initialDecimal = isDecimalUnit(initialUnit);
  const dialog = document.createElement('dialog');
  dialog.className = 'drawer';

  dialog.innerHTML = `
    <form class="drawer-form" id="product-form" novalidate autocomplete="off">
      <div class="drawer-head">
        <div>
          <h2>${isEdit ? 'Editar produto' : 'Novo produto'}</h2>
          <p>${isEdit
            ? 'Atualize os dados cadastrais. O estoque só muda por movimentações.'
            : 'Cadastre o produto e, se quiser, já registre a quantidade inicial.'}</p>
        </div>
        <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('close', 17)}</button>
      </div>

      <div class="drawer-body">
        <div class="field">
          <label for="pf-name">Nome do produto <span class="req">*</span></label>
          <input id="pf-name" type="text" maxlength="120" placeholder="Ex.: Café torrado 500 g" value="${esc(product?.name || prefillName)}">
        </div>

        <div class="field">
          <label for="pf-barcode">Código de barras <span class="opt">opcional</span></label>
          <input id="pf-barcode" class="mono" type="text" maxlength="64" placeholder="Bipe ou digite o código" value="${esc(product?.barcode || prefillBarcode)}">
          <span class="hint">Serve para bipar no leitor e para localizar o produto.</span>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="pf-category">Categoria</label>
            <select id="pf-category">${categoryOptions(product?.category_id)}</select>
            <button type="button" class="link-btn" data-inline-toggle>+ Nova categoria</button>
            <div class="inline-add" id="pf-inline" hidden>
              <input id="pf-inline-name" type="text" maxlength="60" placeholder="Nome da categoria" aria-label="Nome da nova categoria">
              <button type="button" class="btn btn-secondary btn-sm" data-inline-save>Criar</button>
            </div>
            <span class="error-text" id="pf-inline-error"></span>
          </div>

          <div class="field">
            <label for="pf-unit">Unidade</label>
            <select id="pf-unit">${unitOptions(product?.unit || 'un')}</select>
            <span class="hint">Como o item é contado.</span>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="pf-min">Estoque mínimo</label>
            <input id="pf-min" type="text" inputmode="${initialDecimal ? 'decimal' : 'numeric'}" autocomplete="off" placeholder="0" value="${esc(quantityInput(product?.min_stock ?? 0))}">
            <span class="hint" id="pf-min-hint">${esc(qtyHint('Avisa quando o estoque chegar neste número.', initialUnit))}</span>
          </div>

          ${isEdit ? `
            <div class="field">
              <span class="field-label">Estoque atual</span>
              <div class="stock-readout"><strong>${num(product.stock)}</strong><span>${esc(product.unit)}</span></div>
              <span class="hint">Use as movimentações para alterar.</span>
            </div>` : `
            <div class="field">
              <label for="pf-initial">Quantidade inicial <span class="opt">opcional</span></label>
              <input id="pf-initial" type="text" inputmode="${initialDecimal ? 'decimal' : 'numeric'}" autocomplete="off" placeholder="0" value="0">
              <span class="hint" id="pf-initial-hint">${esc(qtyHint('Cria uma entrada agora.', initialUnit))}</span>
            </div>`}
        </div>

        ${isEdit ? '' : `
          <div class="field">
            <label for="pf-person">Responsável pela entrada inicial</label>
            <input id="pf-person" type="text" value="${esc(responsible)}" readonly aria-readonly="true">
            <span class="hint">Registrado automaticamente com o usuário logado.</span>
          </div>`}

        <div class="field">
          <label for="pf-notes">Observações <span class="opt">opcional</span></label>
          <textarea id="pf-notes" maxlength="500" placeholder="Local de armazenamento, fornecedor, validade…">${esc(product?.notes || '')}</textarea>
        </div>

        <p class="form-error" id="pf-error" role="alert" hidden></p>
      </div>

      <div class="drawer-foot">
        <button type="button" class="btn btn-secondary" data-close>Cancelar</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Salvar alterações' : 'Cadastrar produto'}</button>
      </div>
    </form>`;

  openDialog(dialog);
  enableBackdropClose(dialog);

  for (const button of dialog.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => closeDialog(dialog));
  }

  const form = dialog.querySelector('#product-form');
  const nameInput = dialog.querySelector('#pf-name');
  const barcodeInput = dialog.querySelector('#pf-barcode');
  const categorySelect = dialog.querySelector('#pf-category');
  const unitSelect = dialog.querySelector('#pf-unit');
  const minInput = dialog.querySelector('#pf-min');
  const minHint = dialog.querySelector('#pf-min-hint');
  const notesInput = dialog.querySelector('#pf-notes');
  const errorBox = dialog.querySelector('#pf-error');
  const initialInput = dialog.querySelector('#pf-initial');
  const initialHint = dialog.querySelector('#pf-initial-hint');
  const personInput = dialog.querySelector('#pf-person');
  const inline = dialog.querySelector('#pf-inline');
  const inlineName = dialog.querySelector('#pf-inline-name');
  const inlineError = dialog.querySelector('#pf-inline-error');
  const inlineSave = dialog.querySelector('[data-inline-save]');

  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = false;
    errorBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  dialog.querySelector('[data-inline-toggle]').addEventListener('click', () => {
    inline.hidden = false;
    inlineName.focus();
  });

  async function createInlineCategory() {
    inlineError.textContent = '';
    const name = inlineName.value.trim();
    if (!name) {
      inlineError.textContent = 'Informe o nome da categoria.';
      return;
    }

    inlineSave.disabled = true;
    try {
      const color = state.colors[state.categories.length % state.colors.length] || '#2f6b4f';
      const category = await api('/api/categories', {
        method: 'POST',
        body: { name, color },
      });
      await syncNow();
      categorySelect.innerHTML = categoryOptions(category.id);
      inline.hidden = true;
      inlineName.value = '';
      toast('success', 'Categoria criada', category.name);
    } catch (error) {
      inlineError.textContent = error.message;
    } finally {
      inlineSave.disabled = false;
    }
  }

  inlineSave.addEventListener('click', createInlineCategory);
  inlineName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createInlineCategory();
    } else if (event.key === 'Escape') {
      inline.hidden = true;
    }
  });

  function applyUnitMode() {
    const unit = unitSelect.value;
    const decimal = isDecimalUnit(unit);
    if (minInput) {
      minInput.inputMode = decimal ? 'decimal' : 'numeric';
      if (minHint) minHint.textContent = qtyHint('Avisa quando o estoque chegar neste número.', unit);
    }
    if (initialInput) {
      initialInput.inputMode = decimal ? 'decimal' : 'numeric';
      if (initialHint) initialHint.textContent = qtyHint('Cria uma entrada agora.', unit);
    }
  }

  unitSelect.addEventListener('change', applyUnitMode);

  setTimeout(() => {
    nameInput.focus();
    nameInput.select();
  }, 60);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const name = nameInput.value.trim();
    if (!name) {
      showError('Informe o nome do produto.');
      nameInput.focus();
      return;
    }

    const unit = unitSelect.value;
    const decimal = isDecimalUnit(unit);
    const minRaw = minInput.value.trim() === '' ? '0' : minInput.value;
    const minStock = parseQuantityInput(minRaw, { decimal });
    if (!Number.isFinite(minStock) || minStock < 0) {
      showError(decimal
        ? 'Informe um estoque mínimo válido (0 ou mais, com até 3 casas decimais).'
        : 'Informe um estoque mínimo inteiro (0 ou mais).');
      minInput.focus();
      return;
    }

    let initialQuantity = 0;
    if (!isEdit) {
      const initialRaw = initialInput && initialInput.value.trim() !== '' ? initialInput.value : '0';
      initialQuantity = parseQuantityInput(initialRaw, { decimal });
      if (!Number.isFinite(initialQuantity) || initialQuantity < 0) {
        showError(decimal
          ? 'Informe uma quantidade inicial válida (0 ou mais, com até 3 casas decimais).'
          : 'Informe uma quantidade inicial inteira (0 ou mais).');
        initialInput?.focus();
        return;
      }
    }

    const person = (state.user?.name || (personInput ? personInput.value.trim() : '')).trim();
    if (!isEdit && initialQuantity > 0 && !person) {
      showError('Não foi possível identificar o usuário logado.');
      return;
    }

    const payload = {
      name,
      barcode: barcodeInput.value.trim(),
      categoryId: categorySelect.value || null,
      unit,
      minStock,
      notes: notesInput.value,
    };

    if (!isEdit) {
      payload.initialQuantity = initialQuantity;
      payload.person = person;
    }

    const submit = form.querySelector('button[type="submit"]');
    setLoading(submit, true, isEdit ? 'Salvando…' : 'Cadastrando…');

    try {
      const saved = isEdit
        ? await api(`/api/products/${product.id}`, { method: 'PATCH', body: payload })
        : await api('/api/products', { method: 'POST', body: payload });

      toast(
        'success',
        isEdit ? 'Produto atualizado' : 'Produto cadastrado',
        isEdit ? `${saved.name} foi atualizado.` : `${saved.name} já está no estoque.`
      );

      closeDialog(dialog);

      if (!isEdit && selectForMovement) {
        state.draft = createDraft(state.draft?.kind || 'in', saved.id);
        state.draft.person = person || state.operator || '';
        state.focusAfterRender = '#mov-qty';
      }

      await syncNow({ full: !selectForMovement });

      if (!isEdit && selectForMovement) navigate('movimentacoes');
    } catch (error) {
      showError(error.message);
      if (/código/i.test(error.message)) {
        barcodeInput.focus();
        barcodeInput.select();
      }
    } finally {
      setLoading(submit, false);
    }
  });
}

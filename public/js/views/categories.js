'use strict';

import {
  state, esc, num, icon, api, toast, syncNow, openDialog, closeDialog,
  enableBackdropClose, setLoading, isAdminOrSupervisor as isAdmin,
} from '../core.js';

let selectedColor = null;

function currentColor() {
  if (!selectedColor || !state.colors.includes(selectedColor)) {
    selectedColor = state.colors[0] || '#2f6b4f';
  }
  return selectedColor;
}

export function categoriesView() {
  const admin = isAdmin();
  const rows = state.categories.map(categoryRow).join('');
  const uncategorized = state.products.filter((product) => !product.category_id);

  return `
    <header class="page-head">
      <div>
        <h1>Categorias</h1>
        <p class="lede">Separe os produtos por tipo. Cada produto pode ter uma categoria.</p>
      </div>
    </header>

    ${admin ? `
    <section class="panel">
      <form class="category-form" id="category-form" novalidate>
        <div class="field">
          <label for="category-name">Nova categoria</label>
          <input id="category-name" type="text" maxlength="60" autocomplete="off" placeholder="Ex.: Bebidas, Limpeza, Ferramentas">
        </div>
        <div class="field">
          <span class="field-label">Cor</span>
          <div class="swatches" role="radiogroup" aria-label="Cor da categoria">
            ${state.colors.map((color, index) => `
              <button type="button" class="swatch" role="radio" aria-checked="${color === currentColor()}" aria-label="Cor ${index + 1}" style="background:${color}" data-color="${color}"></button>`).join('')}
          </div>
        </div>
        <button type="submit" class="btn btn-primary">Adicionar categoria</button>
        <p class="form-error" id="category-error" role="alert" hidden></p>
      </form>
    </section>` : ''}

    <section class="panel categories-panel">
      <header class="panel-head">
        <h2>Todas as categorias</h2>
        <span class="count-pill">${num(state.categories.length)}</span>
      </header>
      <ul class="cat-list">
        ${rows || `
          <li class="cat-row">
            <span class="cat-dot" style="background:var(--line-strong)"></span>
            <div class="cat-main">
              <strong>Nenhuma categoria criada</strong>
              <span>${admin ? 'Use o formulário acima para criar a primeira.' : 'Aguarde o administrador cadastrar as categorias.'}</span>
            </div>
          </li>`}
        ${uncategorized.length ? `
          <li class="cat-row">
            <span class="cat-dot" style="background:var(--line-strong)"></span>
            <div class="cat-main">
              <strong>Sem categoria</strong>
              <span>${num(uncategorized.length)} produto${uncategorized.length === 1 ? '' : 's'} sem categoria</span>
            </div>
            <div class="cat-actions">
              <a class="btn btn-quiet btn-sm" href="#/produtos?categoria=none">Ver produtos</a>
            </div>
          </li>` : ''}
      </ul>
    </section>`;
}

function categoryRow(category) {
  const color = /^#[0-9a-f]{6}$/i.test(category.color) ? category.color : '#6b7066';
  return `
    <li class="cat-row">
      <span class="cat-dot" style="background:${color}"></span>
      <div class="cat-main">
        <strong>${esc(category.name)}</strong>
        <span>${category.product_count
          ? `${num(category.product_count)} produto${category.product_count === 1 ? '' : 's'} · ${num(category.units)} un em estoque`
          : 'Nenhum produto ainda'}</span>
      </div>
      <div class="cat-actions">
        <a class="btn btn-quiet btn-sm" href="#/produtos?categoria=${category.id}">Ver produtos</a>
        ${isAdmin() ? `
        <button type="button" class="icon-btn" data-action="edit-category" data-id="${category.id}" title="Editar categoria" aria-label="Editar ${esc(category.name)}">${icon('edit')}</button>
        <button type="button" class="icon-btn danger" data-action="delete-category" data-id="${category.id}" title="Excluir categoria" aria-label="Excluir ${esc(category.name)}">${icon('trash')}</button>` : ''}
      </div>
    </li>`;
}

export function bindCategories(signal) {
  const form = document.getElementById('category-form');
  if (!form) return;

  const input = document.getElementById('category-name');
  const errorBox = document.getElementById('category-error');

  form.addEventListener('click', (event) => {
    const swatch = event.target.closest('.swatch');
    if (!swatch) return;
    selectedColor = swatch.dataset.color;
    for (const item of form.querySelectorAll('.swatch')) {
      item.setAttribute('aria-checked', String(item === swatch));
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const name = input.value.trim();
    if (!name) {
      errorBox.textContent = 'Informe o nome da categoria.';
      errorBox.hidden = false;
      input.focus();
      return;
    }

    const submit = form.querySelector('button[type="submit"]');
    setLoading(submit, true, 'Adicionando…');

    try {
      const category = await api('/api/categories', {
        method: 'POST',
        body: { name, color: currentColor() },
      });
      toast('success', 'Categoria criada', `${category.name} já pode ser usada nos produtos.`);
      input.value = '';
      selectedColor = state.colors[0] || null;
      state.focusAfterRender = '#category-name';
      await syncNow({ full: true });
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      setLoading(submit, false);
    }
  });

  // Mantém o foco no campo após uma sincronização que não redesenha a tela.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && document.activeElement === input) {
      event.preventDefault();
      form.requestSubmit();
    }
  }, { signal });
}

export function openCategoryDialog(category) {
  if (!isAdmin()) {
    toast('error', 'Acesso restrito', 'Apenas o administrador ou supervisor pode editar categorias.');
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog';
  let dialogColor = category.color || state.colors[0] || '#2f6b4f';

  dialog.innerHTML = `
    <div class="modal">
      <h2>Editar categoria</h2>
      <p>Ajuste o nome ou a cor usada para identificar a categoria.</p>
      <form id="category-edit-form" novalidate>
        <div class="field">
          <label for="ce-name">Nome</label>
          <input id="ce-name" type="text" maxlength="60" autocomplete="off" value="${esc(category.name)}">
        </div>
        <div class="field">
          <span class="field-label">Cor</span>
          <div class="swatches" role="radiogroup" aria-label="Cor da categoria">
            ${state.colors.map((color, index) => `
              <button type="button" class="swatch" role="radio" aria-checked="${color === dialogColor}" aria-label="Cor ${index + 1}" style="background:${color}" data-color="${color}"></button>`).join('')}
          </div>
        </div>
        <p class="form-error" id="ce-error" role="alert" hidden></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-close>Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar alterações</button>
        </div>
      </form>
    </div>`;

  openDialog(dialog);
  enableBackdropClose(dialog);

  for (const button of dialog.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => closeDialog(dialog));
  }

  dialog.addEventListener('click', (event) => {
    const swatch = event.target.closest('.swatch');
    if (!swatch) return;
    dialogColor = swatch.dataset.color;
    for (const item of dialog.querySelectorAll('.swatch')) {
      item.setAttribute('aria-checked', String(item === swatch));
    }
  });

  const form = dialog.querySelector('#category-edit-form');
  const nameInput = dialog.querySelector('#ce-name');
  const errorBox = dialog.querySelector('#ce-error');
  nameInput.focus();
  nameInput.select();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;

    const name = nameInput.value.trim();
    if (!name) {
      errorBox.textContent = 'Informe o nome da categoria.';
      errorBox.hidden = false;
      nameInput.focus();
      return;
    }

    const submit = form.querySelector('button[type="submit"]');
    setLoading(submit, true, 'Salvando…');

    try {
      await api(`/api/categories/${category.id}`, {
        method: 'PATCH',
        body: { name, color: dialogColor },
      });
      toast('success', 'Categoria atualizada', `${name} foi salva.`);
      closeDialog(dialog);
      await syncNow({ full: true });
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      setLoading(submit, false);
    }
  });
}

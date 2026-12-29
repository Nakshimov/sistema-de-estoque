'use strict';

/* Gerenciamento de usuários — visível apenas para administradores. */

import {
  state, esc, num, icon, api, toast, openDialog, closeDialog,
  enableBackdropClose, setLoading, confirmAction, fmt, isAdmin, isAdminOrSupervisor, parseIsoDate,
} from '../core.js';

export function usersView() {
  if (!isAdminOrSupervisor()) {
    return `
      <header class="page-head">
        <div>
          <h1>Usuários</h1>
          <p class="lede">Gerenciamento de contas do sistema.</p>
        </div>
      </header>
      <section class="panel">
        <div class="empty">
          <div class="empty-icon">${icon('user')}</div>
          <h3>Acesso restrito</h3>
          <p>Apenas o administrador ou supervisor pode criar e gerenciar usuários do sistema.</p>
        </div>
      </section>`;
  }

  const podeCriarAdmin = isAdmin();

  return `
    <header class="page-head">
      <div>
        <h1>Usuários</h1>
        <p class="lede">Crie contas para a equipe. Cada pessoa entra com o seu próprio login e senha, e as movimentações ficam registradas no nome dela.</p>
      </div>
      <button type="button" class="btn btn-primary" data-action="new-user">${icon('plus')}Novo usuário</button>
    </header>

    <section class="panel">
      <header class="panel-head">
        <h2>Contas do sistema</h2>
        <span class="count-pill" id="users-count">…</span>
      </header>
      <div class="table-wrap">
        <table class="data-table users-table">
          <thead>
            <tr>
              <th>Usuário</th>
              <th>Nome</th>
              <th>Papel</th>
              <th>Criada em</th>
              <th class="actions"><span class="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody id="users-body">
            <tr><td colspan="5"><div class="empty"><p>Carregando…</p></div></td></tr>
          </tbody>
        </table>
      </div>
    </section>`;
}

function roleBadge(role) {
  if (role === 'admin') return '<span class="badge badge-warn">Administrador</span>';
  if (role === 'supervisor') return '<span class="badge badge-warn">Supervisor</span>';
  return '<span class="badge badge-in">Funcionário</span>';
}

function userRow(user, currentUserId) {
  const isSelf = user.id === currentUserId;
  const createdDate = parseIsoDate(user.created_at);
  const created = createdDate ? fmt.dateTime.format(createdDate) : '—';
  return `
    <tr>
      <td>
        <div class="cell-product">
          <strong>${esc(user.name)}</strong>
          <span class="cell-code">${esc(user.username)}</span>
        </div>
      </td>
      <td>${esc(user.name)}</td>
      <td>${roleBadge(user.role)}${isSelf ? ' <span class="muted" style="font-size:11.5px;">(você)</span>' : ''}</td>
      <td class="muted">${created}</td>
      <td class="actions">
        <button type="button" class="icon-btn" data-action="edit-user" data-id="${user.id}" title="Editar usuário" aria-label="Editar ${esc(user.name)}">${icon('edit')}</button>
        <button type="button" class="icon-btn danger" data-action="delete-user" data-id="${user.id}" title="${isSelf ? 'Você não pode excluir a própria conta' : 'Excluir usuário'}" aria-label="Excluir ${esc(user.name)}" ${isSelf ? 'disabled' : ''}>${icon('trash')}</button>
      </td>
    </tr>`;
}

export function bindUsers() {
  if (!isAdminOrSupervisor()) return;

  const body = document.getElementById('users-body');
  const count = document.getElementById('users-count');
  if (!body) return;

  let users = [];

  async function load() {
    try {
      const data = await api('/api/users');
      users = data.items || [];
      render();
    } catch (error) {
      body.innerHTML = `<tr><td colspan="5"><div class="empty"><p>${esc(error.message || 'Não foi possível carregar os usuários.')}</p></div></td></tr>`;
    }
  }

  function render() {
    if (count) count.textContent = num(users.length);
    if (!users.length) {
      body.innerHTML = '<tr><td colspan="5"><div class="empty"><p>Nenhum usuário cadastrado.</p></div></td></tr>';
      return;
    }
    body.innerHTML = users.map((user) => userRow(user, state.user?.id)).join('');
  }

  body.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const id = Number(button.dataset.id);
    const user = users.find((item) => item.id === id);

    if (button.dataset.action === 'edit-user' && user) {
      openUserDialog(user);
    }
    if (button.dataset.action === 'delete-user' && user) {
      deleteFlow(user);
    }
  });

  const newBtn = document.querySelector('[data-action="new-user"]');
  if (newBtn) newBtn.addEventListener('click', () => openUserDialog(null));

  async function deleteFlow(user) {
    const ok = await confirmAction({
      title: 'Excluir usuário',
      message: `Excluir "${user.name}"? As movimentações registradas por essa pessoa serão mantidas no histórico. Esta ação não pode ser desfeita.`,
      confirmLabel: 'Excluir usuário',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/users/${user.id}`, { method: 'DELETE' });
      toast('success', 'Usuário excluído', `${user.name} não pode mais entrar no sistema.`);
      await load();
    } catch (error) {
      toast('error', 'Erro', error.message);
    }
  }

  function openUserDialog(user) {
    const isEdit = Boolean(user);
    const supervisorOnly = !isAdmin();
    const dialog = document.createElement('dialog');
    dialog.className = 'modal-dialog';
    dialog.innerHTML = `
      <div class="modal">
        <h2>${isEdit ? 'Editar usuário' : 'Novo usuário'}</h2>
        <p>${isEdit
          ? 'Altere o nome, o papel ou a senha. Deixe a senha em branco para mantê-la atual.'
          : 'Crie a conta com login, nome, senha inicial e papel da pessoa.'}</p>
        <form id="user-form" novalidate>
          <div class="field">
            <label for="uf-username">Login</label>
            <input id="uf-username" type="text" maxlength="40" autocomplete="off" placeholder="Ex.: maria.silva" value="${isEdit ? esc(user.username) : ''}" ${isEdit ? 'disabled' : ''}>
          </div>
          <div class="field">
            <label for="uf-name">Nome completo</label>
            <input id="uf-name" type="text" maxlength="80" autocomplete="off" placeholder="Ex.: Maria Silva" value="${isEdit ? esc(user.name) : ''}">
          </div>
          <div class="field">
            <label for="uf-password">${isEdit ? 'Nova senha' : 'Senha'}</label>
            <input id="uf-password" type="password" maxlength="72" autocomplete="new-password" placeholder="${isEdit ? 'Deixe em branco para não alterar' : 'Mínimo 4 caracteres'}" ${isEdit && user.id === state.user?.id ? 'disabled' : ''}>
            ${isEdit && user.id === state.user?.id ? '<span class="muted" style="display:block;margin-top:4px;font-size:11.5px;">Para mudar a sua senha, use o botão “Alterar senha” no menu do usuário.</span>' : ''}
          </div>
          <div class="field">
            <label for="uf-role">Papel</label>
            <select id="uf-role"${supervisorOnly ? ' disabled' : ''}>
              <option value="funcionario"${isEdit && user.role === 'funcionario' ? ' selected' : ''}>Funcionário</option>
              ${supervisorOnly ? '' : `<option value="supervisor"${isEdit && user.role === 'supervisor' ? ' selected' : ''}>Supervisor</option>
              <option value="admin"${isEdit && user.role === 'admin' ? ' selected' : ''}>Administrador</option>`}
            </select>
            ${supervisorOnly ? '<span class="muted" style="display:block;margin-top:4px;font-size:11.5px;">Supervisores só podem criar funcionários.</span>' : ''}
          </div>
          <p class="form-error" id="uf-error" role="alert" hidden></p>
          <div class="modal-actions">
            <button type="button" class="btn btn-secondary" data-close>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salvar alterações' : 'Criar usuário'}</button>
          </div>
        </form>
      </div>`;

    openDialog(dialog);
    enableBackdropClose(dialog);

    for (const button of dialog.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => closeDialog(dialog));
    }

    const form = dialog.querySelector('#user-form');
    const usernameInput = dialog.querySelector('#uf-username');
    const nameInput = dialog.querySelector('#uf-name');
    const passwordInput = dialog.querySelector('#uf-password');
    const roleSelect = dialog.querySelector('#uf-role');
    const errorBox = dialog.querySelector('#uf-error');
    const submit = form.querySelector('button[type="submit"]');

    // Impede que o admin rebaixe o próprio papel
    if (isEdit && user.id === state.user?.id) roleSelect.disabled = true;

    (isEdit ? nameInput : usernameInput).focus();

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.hidden = true;

      const name = nameInput.value.trim();
      const password = passwordInput.value;
      const role = roleSelect.value;

      if (!isEdit && !usernameInput.value.trim()) {
        errorBox.textContent = 'Informe o login.';
        errorBox.hidden = false;
        usernameInput.focus();
        return;
      }
      if (!name) {
        errorBox.textContent = 'Informe o nome completo.';
        errorBox.hidden = false;
        nameInput.focus();
        return;
      }
      if (password && password.length < 4) {
        errorBox.textContent = 'A senha deve ter pelo menos 4 caracteres.';
        errorBox.hidden = false;
        passwordInput.focus();
        return;
      }
      if (!isEdit && !password) {
        errorBox.textContent = 'Informe uma senha inicial.';
        errorBox.hidden = false;
        passwordInput.focus();
        return;
      }

      setLoading(submit, true, isEdit ? 'Salvando…' : 'Criando…');
      try {
        if (isEdit) {
          await api(`/api/users/${user.id}`, { method: 'PATCH', body: { name, role: roleSelect.disabled ? undefined : role } });
          if (password) {
            await api('/api/auth/password', { method: 'POST', body: { userId: user.id, newPassword: password } });
          }
          toast('success', 'Usuário atualizado', `Os dados de ${name} foram salvos.`);
        } else {
          await api('/api/users', {
            method: 'POST',
            body: { username: usernameInput.value.trim(), name, password, role },
          });
          toast('success', 'Usuário criado', `${name} já pode entrar com o novo login.`);
        }
        closeDialog(dialog);
        await load();
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      } finally {
        setLoading(submit, false);
      }
    });
  }

  load();
}
'use strict';

/* Backup em JSON legível, restauração pela tela, cópia externa e retenção (4 meses). */

import {
  state, esc, num, icon, api, toast, fmt, confirmAction, setLoading, isAdmin, isAdminOrSupervisor,
} from '../core.js';

function formatSize(bytes) {
  if (bytes < 1024) return `${num(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function formatWhen(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return fmt.dateTime.format(date);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(file);
  });
}

export function backupView() {
  const canRestore = isAdmin();

  if (!isAdminOrSupervisor()) {
    return `
      <header class="page-head">
        <div>
          <h1>Backup</h1>
          <p class="lede">Cópias de segurança do sistema.</p>
        </div>
      </header>
      <section class="panel">
        <div class="empty">
          <div class="empty-icon">${icon('alert')}</div>
          <h3>Acesso restrito</h3>
          <p>Apenas o administrador ou supervisor pode gerenciar backups.</p>
        </div>
      </section>`;
  }

  return `
    <header class="page-head">
      <div>
        <h1>Backup</h1>
        <p class="lede">Cópia completa do sistema em arquivo JSON legível: usuários, categorias, produtos com estoque e o histórico de movimentações.</p>
      </div>
      <div class="head-actions">
        ${canRestore ? `<button type="button" class="btn btn-secondary" data-action="restore-upload">${icon('upload')}Restaurar de arquivo</button>` : ''}
        <button type="button" class="btn btn-primary" data-action="create-backup">${icon('plus')}Fazer backup agora</button>
      </div>
    </header>
    ${canRestore ? '<input type="file" id="restore-file" accept=".json,.db,.sqlite,.sqlite3,application/json,application/octet-stream" hidden>' : ''}

    <section class="panel" id="backup-status-panel">
      <header class="panel-head">
        <h2>Backup automático e operação</h2>
        <span class="count-pill" id="backup-status-pill">…</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <tbody id="backup-status-body">
            <tr><td colspan="2"><div class="empty"><p>Carregando…</p></div></td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel" id="retention-panel">
      <header class="panel-head">
        <h2>Histórico e retenção</h2>
        <span class="count-pill" id="retention-total">…</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <tbody id="retention-body">
            <tr><td colspan="2"><div class="empty"><p>Carregando…</p></div></td></tr>
          </tbody>
        </table>
      </div>
      <div class="modal-actions" style="margin-top:14px;">
        <button type="button" class="btn btn-secondary" data-action="run-cleanup">${icon('refresh')}Verificar e limpar agora</button>
      </div>
    </section>

    <section class="panel">
      <header class="panel-head">
        <h2>Backups criados</h2>
        <span class="count-pill" id="backups-count">…</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Arquivo</th>
              <th>Tipo</th>
              <th>Formato</th>
              <th class="num">Tamanho</th>
              <th>Criado em</th>
              <th class="actions"><span class="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody id="backups-body">
            <tr><td colspan="6"><div class="empty"><p>Carregando…</p></div></td></tr>
          </tbody>
        </table>
      </div>
      <p class="muted" style="margin-top:12px;font-size:12.5px;line-height:1.55;">
        Os backups novos são arquivos <strong>JSON legíveis</strong> — podem ser abertos em qualquer editor de texto,
        copiados para pendrive ou outra pasta e restaurados por esta tela. O arquivo inclui os hashes das senhas
        dos usuários; guarde-o em local seguro. Backups antigos em <code>.db</code>
        também podem ser restaurados. Somente o administrador pode restaurar backups.
        Ao restaurar, o sistema guarda antes uma cópia do estado atual em
        <code>data\\estoque-antes-restauracao-&lt;data-hora&gt;.json</code>, aplica o backup e encerra todas as sessões
        (é necessário fazer login novamente). Também é possível restaurar com o servidor parado usando
        <code>node scripts\\restaurar-backup.mjs &lt;arquivo&gt;</code>.
      </p>
    </section>`;
}

export function bindBackup() {
  if (!isAdminOrSupervisor()) return;

  const statusBody = document.getElementById('backup-status-body');
  const statusPill = document.getElementById('backup-status-pill');
  const retentionBody = document.getElementById('retention-body');
  const retentionTotal = document.getElementById('retention-total');
  const backupsBody = document.getElementById('backups-body');
  const backupsCount = document.getElementById('backups-count');
  const restoreInput = document.getElementById('restore-file');
  const uploadBtn = document.querySelector('[data-action="restore-upload"]');
  if (!retentionBody) return;

  const KIND_LABELS = {
    manual: 'Manual',
    auto: 'Automático (retenção)',
    weekly: 'Automático (semanal)',
  };

  async function load() {
    try {
      const data = await api('/api/backups');
      renderStatus(data.status);
      renderRetention(data.retention);
      renderBackups(data.items || []);
    } catch (error) {
      retentionBody.innerHTML = `<tr><td colspan="2"><div class="empty"><p>${esc(error.message || 'Falha ao carregar.')}</p></div></td></tr>`;
    }
  }

  function renderStatus(status) {
    if (!status || !statusBody) return;
    if (statusPill) statusPill.textContent = status.weeklyEnabled ? 'Automático ativo' : 'Automático desativado';

    const lastBackup = status.lastBackup
      ? `<code style="font-size:12px;">${esc(status.lastBackup.name)}</code> · ${formatWhen(status.lastBackup.createdAt)}`
      : 'Nenhum backup criado ainda';

    const weekly = status.weeklyEnabled
      ? `Ativo — um backup a cada 7 dias. Último: ${status.lastWeeklyBackupAt
        ? formatWhen(status.lastWeeklyBackupAt)
        : 'nenhum ainda'}`
      : 'Desativado (ESTOQUE_BACKUP_WEEKLY=0)';

    const keep = status.keepWeeks > 0
      ? `Mantém ${num(status.keepWeeks)} semana${status.keepWeeks === 1 ? '' : 's'} de backups automáticos; backups manuais não são apagados`
      : 'Desativada (0 semanas)';

    let external;
    if (!status.copyDir) {
      external = 'Não configurada — defina a variável <code>ESTOQUE_BACKUP_COPY_DIR</code> no computador servidor para copiar os backups para outra pasta, pendrive ou rede';
    } else {
      const last = status.lastExternalCopyAt
        ? status.lastExternalCopyOk
          ? `Última cópia: ${formatWhen(status.lastExternalCopyAt)} (${esc(status.lastExternalCopyName || '')})`
          : `<strong style="color:var(--red)">Falha na última cópia (${formatWhen(status.lastExternalCopyAt)}): ${esc(status.lastExternalCopyError || 'erro desconhecido')}</strong>`
        : 'Nenhuma cópia externa realizada ainda';
      external = `<code style="font-size:12px;">${esc(status.copyDir)}</code><br><span class="muted">${last}</span>`;
    }

    const rows = [
      ['Backup semanal automático', weekly],
      ['Último backup', lastBackup],
      ['Retenção de backups', keep],
      ['Cópia externa', external],
      ['Formato', 'JSON legível e restaurável pela tela; backups <code>.db</code> antigos continuam aceitos'],
    ];

    statusBody.innerHTML = rows.map(([label, value]) => `
      <tr>
        <td class="muted" style="width:30%;">${esc(label)}</td>
        <td>${value}</td>
      </tr>`).join('');
  }

  function renderRetention(r) {
    if (!r) return;
    if (retentionTotal) retentionTotal.textContent = num(r.total);

    const rows = [
      ['Movimentações no histórico', `${num(r.total)} registro(s)`],
      ['Movimentação mais antiga', r.oldest ? formatWhen(r.oldest) : '—'],
      ['Limite de retenção', `${r.months} meses (corte em ${formatWhen(r.cutoff)})`],
      ['Acima do limite', r.expired > 0
        ? `<strong style="color:var(--red)">${num(r.expired)}</strong> registro(s) serão arquivados e removidos na próxima limpeza`
        : 'Nenhum registro acima do limite'],
      ['Última verificação', formatWhen(r.lastCleanupAt)],
    ];

    retentionBody.innerHTML = rows.map(([label, value]) => `
      <tr>
        <td class="muted" style="width:45%;">${esc(label)}</td>
        <td>${value}</td>
      </tr>`).join('');
  }

  function renderBackups(items) {
    if (backupsCount) backupsCount.textContent = num(items.length);
    if (!items.length) {
      backupsBody.innerHTML = '<tr><td colspan="6"><div class="empty"><p>Nenhum backup criado ainda. Use “Fazer backup agora”.</p></div></td></tr>';
      return;
    }
    backupsBody.innerHTML = items.map((item) => {
      const isJson = item.format === 'json';
      return `
      <tr>
        <td><code style="font-size:12px;">${esc(item.name)}</code></td>
        <td><span class="badge ${item.kind === 'manual' ? 'badge-in' : 'badge-warn'}">${esc(KIND_LABELS[item.kind] || item.kind)}</span></td>
        <td><span class="badge ${isJson ? 'badge-in' : 'badge-warn'}" title="${isJson ? 'Backup em JSON legível' : 'Backup SQLite de versão anterior'}">${isJson ? 'JSON' : 'SQLite'}</span></td>
        <td class="num muted">${formatSize(item.size)}</td>
        <td class="muted">${formatWhen(item.createdAt)}</td>
        <td class="actions">
          <a class="icon-btn" href="/api/backups/${encodeURIComponent(item.name)}/download" download title="Baixar backup" aria-label="Baixar ${esc(item.name)}">${icon('arrowOut')}</a>
          ${isAdmin() ? `<button type="button" class="icon-btn" data-action="restore-backup" data-name="${esc(item.name)}" title="Restaurar este backup" aria-label="Restaurar ${esc(item.name)}">${icon('refresh')}</button>` : ''}
          <button type="button" class="icon-btn danger" data-action="delete-backup" data-name="${esc(item.name)}" title="Excluir backup" aria-label="Excluir ${esc(item.name)}">${icon('trash')}</button>
        </td>
      </tr>`;
    }).join('');
  }

  function announceRestored(result, label) {
    const safety = result?.safetyBackup
      ? ` Cópia do estado anterior: ${result.safetyBackup.name}.`
      : '';
    toast('success', 'Backup restaurado', `${label} foi aplicado.${safety} Faça login novamente.`);
    // O servidor encerra todas as sessões e avisa os clientes; por garantia,
    // esta aba também volta para o login mesmo que o SSE esteja desconectado.
    // Se o SSE já derrubou a sessão, não dispara de novo (evita redesenhar o
    // formulário de login enquanto a pessoa começa a digitar).
    setTimeout(() => {
      if (state.user) window.dispatchEvent(new CustomEvent('estoque:unauthorized'));
    }, 1500);
  }

  async function restoreFromServer(name) {
    if (!isAdmin()) {
      toast('error', 'Acesso restrito', 'Apenas o administrador pode restaurar backups.');
      return;
    }
    const ok = await confirmAction({
      title: 'Restaurar backup',
      message: `Substituir TODOS os dados atuais pelos dados de ${name}? O sistema guarda antes uma cópia do estado atual, aplica o backup e encerra todas as sessões; você precisará entrar com a senha que existia no backup.`,
      confirmLabel: 'Restaurar backup',
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api('/api/backups/restore', { method: 'POST', body: { name } });
      announceRestored(result, name);
    } catch (error) {
      toast('error', 'Não foi possível restaurar', error.message);
    }
  }

  backupsBody.addEventListener('click', async (event) => {
    const restoreButton = event.target.closest('[data-action="restore-backup"]');
    if (restoreButton) {
      await restoreFromServer(restoreButton.dataset.name);
      return;
    }

    const button = event.target.closest('[data-action="delete-backup"]');
    if (!button) return;
    const name = button.dataset.name;
    const ok = await confirmAction({
      title: 'Excluir backup',
      message: `Excluir o arquivo ${name}? Esta ação não pode ser desfeita.`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
      toast('success', 'Backup excluído', name);
      await load();
    } catch (error) {
      toast('error', 'Erro', error.message);
    }
  });

  uploadBtn?.addEventListener('click', () => restoreInput?.click());

  restoreInput?.addEventListener('change', async () => {
    const file = restoreInput.files?.[0];
    restoreInput.value = '';
    if (!file) return;
    if (!isAdmin()) {
      toast('error', 'Acesso restrito', 'Apenas o administrador pode restaurar backups.');
      return;
    }
    if (file.size > 64 * 1024 * 1024) {
      toast('error', 'Arquivo grande demais', 'Use um arquivo de backup de até 64 MB.');
      return;
    }
    const ok = await confirmAction({
      title: 'Restaurar de arquivo',
      message: `Substituir TODOS os dados atuais pelos dados do arquivo ${file.name}? Aceita backups JSON novos ou .db antigos. O sistema guarda antes uma cópia do estado atual e encerra todas as sessões; você precisará entrar com a senha que existia no backup.`,
      confirmLabel: 'Restaurar backup',
      danger: true,
    });
    if (!ok) return;

    setLoading(uploadBtn, true, 'Restaurando…');
    try {
      const base64 = await fileToBase64(file);
      const result = await api('/api/backups/restore', {
        method: 'POST',
        body: { upload: { fileName: file.name, base64 } },
      });
      announceRestored(result, file.name);
    } catch (error) {
      toast('error', 'Não foi possível restaurar', error.message);
    } finally {
      setLoading(uploadBtn, false);
    }
  });

  document.querySelector('[data-action="create-backup"]')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    setLoading(btn, true, 'Criando…');
    try {
      const backup = await api('/api/backups', { method: 'POST' });
      if (backup.externalCopy && !backup.externalCopy.ok) {
        toast('error', 'Backup criado, mas a cópia externa falhou', `${backup.name}: ${backup.externalCopy.error}`);
      } else {
        toast(
          'success',
          'Backup criado',
          backup.externalCopy?.ok ? `${backup.name} · copiado para ${backup.externalCopy.dir}` : backup.name
        );
      }
      await load();
    } catch (error) {
      toast('error', 'Erro', error.message);
    } finally {
      setLoading(btn, false);
    }
  });

  document.querySelector('[data-action="run-cleanup"]')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const ok = await confirmAction({
      title: 'Limpar histórico',
      message: 'Será criado um backup automático e, em seguida, as movimentações com mais de 4 meses serão removidas do histórico (ficam preservadas no backup e o estoque atual não muda). Continuar?',
      confirmLabel: 'Verificar e limpar',
    });
    if (!ok) return;
    setLoading(btn, true, 'Limpando…');
    try {
      const result = await api('/api/backups/cleanup', { method: 'POST' });
      if (result.purged > 0) {
        toast('success', 'Histórico limpo', `${result.purged} movimentação(ões) arquivadas em ${result.backup?.name}.`);
      } else {
        toast('success', 'Nada a limpar', 'Nenhuma movimentação acima do limite de 4 meses.');
      }
      await load();
    } catch (error) {
      toast('error', 'Erro', error.message);
    } finally {
      setLoading(btn, false);
    }
  });

  load();
}

const DIA_MS = 24 * 60 * 60 * 1000;
const MENSAGEM_PADRAO = 'Sistema desativado. Entre em contato com o fornecedor.';
const AUTO_LIBERAR_DIAS_PADRAO = 14;
const COOKIE_ADMIN = 'estoque_admin';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/status') {
        if (request.method !== 'GET') return json({ error: 'Método não permitido.' }, 405);
        return await status(env, url);
      }
      if (url.pathname === '/admin') {
        if (request.method !== 'GET' && request.method !== 'POST') {
          return json({ error: 'Método não permitido.' }, 405);
        }
        return await admin(request, env, url);
      }
      if (url.pathname === '/health') {
        return json({ ok: true });
      }
      return json({ error: 'Não encontrado.' }, 404);
    } catch (error) {
      console.error('[estoque-licenca] erro:', error);
      return json({ error: 'Erro interno.' }, 500);
    }
  },
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function html(body, status = 200, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...extraHeaders,
    },
  });
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function iguais(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

function lerCookie(cookieHeader, nome) {
  for (const part of String(cookieHeader || '').split(';')) {
    const [chave, ...rest] = part.trim().split('=');
    if (chave === nome) return rest.join('=');
  }
  return '';
}

function cookieHeader(token, maxAge = 31536000) {
  return `${COOKIE_ADMIN}=${token}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

const FORMATADOR_DATA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatarData(ms) {
  const numero = Number(ms);
  if (!ms || !Number.isFinite(numero)) return '—';
  const data = new Date(numero);
  if (Number.isNaN(data.getTime())) return '—';
  try {
    return FORMATADOR_DATA.format(data);
  } catch {
    return data.toISOString();
  }
}

function tempoRelativo(ms, agora) {
  const numero = Number(ms);
  if (!ms || !Number.isFinite(numero)) return '';
  const diff = Math.max(0, agora - numero);
  const minutos = Math.floor(diff / 60000);
  if (minutos < 1) return 'agora';
  if (minutos < 60) return `há ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 48) return `há ${horas} h`;
  const dias = Math.floor(horas / 24);
  return `há ${dias} dia${dias === 1 ? '' : 's'}`;
}

/* ------------------------------------------------------------------ */
/* Banco (D1)                                                          */
/* ------------------------------------------------------------------ */

async function getConfig(env) {
  const { results } = await env.DB.prepare('SELECT chave, valor FROM config').all();
  const map = Object.fromEntries((results || []).map((row) => [row.chave, row.valor]));
  const dias = Number(map.auto_liberar_dias);
  return {
    globalAtivo: map.global_ativo !== '0',
    mensagemBloqueio: String(map.mensagem_bloqueio || '').trim() || MENSAGEM_PADRAO,
    autoLiberarDias: Number.isFinite(dias) && dias >= 0 ? Math.floor(dias) : AUTO_LIBERAR_DIAS_PADRAO,
  };
}

async function setConfig(env, chave, valor) {
  await env.DB.prepare(
    `INSERT INTO config (chave, valor) VALUES (?, ?)
     ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`
  ).bind(chave, String(valor)).run();
}

/* ------------------------------------------------------------------ */
/* Endpoint de checagem (chamado pelo servidor do cliente)             */
/* ------------------------------------------------------------------ */

async function status(env, url) {
  const id = String(url.searchParams.get('id') || '').trim();
  const nome = String(url.searchParams.get('nome') || '').trim().slice(0, 120);
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) {
    return json({ error: 'Identificador inválido.' }, 400);
  }

  const agora = Date.now();
  const config = await getConfig(env);

  let inst = await env.DB.prepare('SELECT * FROM instalacoes WHERE id = ?').bind(id).first();
  if (!inst) {
    const liberarEm = config.autoLiberarDias > 0 ? agora + config.autoLiberarDias * DIA_MS : null;
    await env.DB.prepare(
      `INSERT INTO instalacoes
         (id, nome, bloqueado, mensagem, permanente, liberar_em, ultimo_contato, criado_em, atualizado_em)
       VALUES (?, ?, 0, '', 0, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`
    ).bind(id, nome, liberarEm, agora, agora, agora).run();
    inst = await env.DB.prepare('SELECT * FROM instalacoes WHERE id = ?').bind(id).first();
  }
  if (!inst) {
    return json({ error: 'Não foi possível registrar a instalação.' }, 500);
  }

  let permanente = inst.permanente ? 1 : 0;
  if (
    !inst.bloqueado &&
    !permanente &&
    inst.liberar_em &&
    agora >= Number(inst.liberar_em)
  ) {
    permanente = 1;
  }

  await env.DB.prepare(
    `UPDATE instalacoes
        SET nome = ?, ultimo_contato = ?, permanente = ?, atualizado_em = ?
      WHERE id = ?`
  ).bind(nome || inst.nome || '', agora, permanente, agora, id).run();

  const ativo = config.globalAtivo && !inst.bloqueado;
  const mensagem = ativo
    ? null
    : (String(inst.mensagem || '').trim() || config.mensagemBloqueio);

  return json({
    ativo,
    mensagem,
    permanente: ativo && permanente === 1,
    verificadoEm: agora,
  });
}

/* ------------------------------------------------------------------ */
/* Painel administrativo                                               */
/* ------------------------------------------------------------------ */

async function admin(request, env, url) {
  if (!env.ADMIN_TOKEN) {
    return html(paginaSimples('ADMIN_TOKEN não configurado no Worker.'), 503);
  }

  const tokenQuery = url.searchParams.get('token');
  if (tokenQuery) {
    if (!iguais(tokenQuery, env.ADMIN_TOKEN)) {
      return html(paginaLogin('Token inválido.'), 401);
    }
    return new Response(null, {
      status: 303,
      headers: {
        'Set-Cookie': cookieHeader(env.ADMIN_TOKEN),
        Location: '/admin',
      },
    });
  }

  const autorizacao = request.headers.get('Authorization') || '';
  const tokenBearer = autorizacao.startsWith('Bearer ') ? autorizacao.slice(7).trim() : '';
  const tokenCookie = lerCookie(request.headers.get('Cookie') || '', COOKIE_ADMIN);
  const autenticado = (tokenBearer && iguais(tokenBearer, env.ADMIN_TOKEN))
    || (tokenCookie && iguais(tokenCookie, env.ADMIN_TOKEN));

  if (!autenticado) {
    if (request.method === 'POST') {
      const form = await request.formData();
      if (String(form.get('acao') || '') === 'login') {
        const token = String(form.get('token') || '').trim();
        if (iguais(token, env.ADMIN_TOKEN)) {
          return new Response(null, {
            status: 303,
            headers: {
              'Set-Cookie': cookieHeader(token),
              Location: '/admin',
            },
          });
        }
        return html(paginaLogin('Token inválido.'), 401);
      }
    }
    return html(paginaLogin(''), 401);
  }

  if (request.method === 'POST') {
    const form = await request.formData();
    const acao = String(form.get('acao') || '');
    if (acao === 'logout') {
      return new Response(null, {
        status: 303,
        headers: {
          'Set-Cookie': cookieHeader('', 0),
          Location: '/admin',
        },
      });
    }
    await executarAcao(env, form);
    return new Response(null, { status: 303, headers: { Location: '/admin' } });
  }

  return html(await renderAdmin(env));
}

function lerDias(valor) {
  const texto = String(valor ?? '').trim();
  if (!texto) return null;
  const numero = Number(texto);
  if (!Number.isFinite(numero) || numero < 0) return null;
  return Math.min(3650, Math.floor(numero));
}

async function executarAcao(env, form) {
  const acao = String(form.get('acao') || '');
  const id = String(form.get('id') || '').trim();
  const agora = Date.now();

  switch (acao) {
    case 'bloquear':
      if (!id) return;
      // O prazo automático é preservado: enquanto bloqueada ele não dispara,
      // e volta a valer se a instalação for desbloqueada.
      await env.DB.prepare(
        'UPDATE instalacoes SET bloqueado = 1, atualizado_em = ? WHERE id = ?'
      ).bind(agora, id).run();
      break;
    case 'desbloquear':
      if (!id) return;
      await env.DB.prepare(
        'UPDATE instalacoes SET bloqueado = 0, atualizado_em = ? WHERE id = ?'
      ).bind(agora, id).run();
      break;
    case 'vitalicio':
      if (!id) return;
      await env.DB.prepare(
        'UPDATE instalacoes SET bloqueado = 0, permanente = 1, liberar_em = NULL, atualizado_em = ? WHERE id = ?'
      ).bind(agora, id).run();
      break;
    case 'cancelar_vitalicio':
      if (!id) return;
      await env.DB.prepare(
        'UPDATE instalacoes SET permanente = 0, atualizado_em = ? WHERE id = ?'
      ).bind(agora, id).run();
      break;
    case 'definir_prazo': {
      if (!id) return;
      const dias = lerDias(form.get('dias'));
      if (dias === null) return;
      const liberarEm = dias > 0 ? agora + dias * DIA_MS : null;
      await env.DB.prepare(
        'UPDATE instalacoes SET liberar_em = ?, atualizado_em = ? WHERE id = ?'
      ).bind(liberarEm, agora, id).run();
      break;
    }
    case 'bloquear_todos':
      await setConfig(env, 'global_ativo', '0');
      break;
    case 'liberar_todos':
      await setConfig(env, 'global_ativo', '1');
      break;
    case 'salvar_config': {
      const dias = lerDias(form.get('auto_dias'));
      const mensagem = String(form.get('mensagem') || '').trim().slice(0, 300) || MENSAGEM_PADRAO;
      if (dias !== null) await setConfig(env, 'auto_liberar_dias', String(dias));
      await setConfig(env, 'mensagem_bloqueio', mensagem);
      break;
    }
  }
}

function paginaSimples(mensagem) {
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Estoque · Licenças</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}p{font-size:1.05rem}</style>
</head>
<body><p>${esc(mensagem)}</p></body>
</html>`;
}

function paginaLogin(erro) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Estoque · Controle de licenças</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #eef2f0; color: #1c2a24;
  }
  .card {
    width: min(420px, 100%); background: #fff; border: 1px solid #d9e2dd; border-radius: 14px;
    padding: 28px; box-shadow: 0 10px 30px rgba(20, 40, 30, .08);
  }
  h1 { margin: 0 0 6px; font-size: 1.3rem; }
  p.sub { margin: 0 0 22px; color: #5b6b63; font-size: .92rem; }
  label { display: block; font-size: .88rem; font-weight: 600; margin-bottom: 6px; }
  input[type=password] {
    width: 100%; padding: 11px 12px; border: 1px solid #c4d0ca; border-radius: 9px;
    font-size: 1rem; margin-bottom: 16px;
  }
  input:focus { outline: 2px solid #2f6b4f; outline-offset: 1px; border-color: transparent; }
  button {
    width: 100%; padding: 12px; border: 0; border-radius: 9px; background: #2f6b4f; color: #fff;
    font-size: 1rem; font-weight: 600; cursor: pointer;
  }
  button:hover { background: #255640; }
  .erro { color: #b42318; font-size: .9rem; margin: 0 0 14px; }
</style>
</head>
<body>
  <form class="card" method="POST" action="/admin">
    <h1>Controle de licenças</h1>
    <p class="sub">Estoque · acesso restrito ao fornecedor</p>
    <input type="hidden" name="acao" value="login">
    <label for="token">Token de administrador</label>
    <input id="token" type="password" name="token" autocomplete="current-password" autofocus required>
    ${erro ? `<p class="erro">${esc(erro)}</p>` : ''}
    <button type="submit">Entrar</button>
  </form>
</body>
</html>`;
}

async function renderAdmin(env) {
  const agora = Date.now();
  const config = await getConfig(env);
  const { results } = await env.DB.prepare(
    'SELECT * FROM instalacoes ORDER BY ultimo_contato DESC, criado_em DESC'
  ).all();
  const instalacoes = results || [];

  const total = instalacoes.length;
  const bloqueadas = instalacoes.filter((item) => item.bloqueado || !config.globalAtivo).length;
  const vitalicias = instalacoes.filter((item) => !item.bloqueado && item.permanente).length;

  const linhas = instalacoes.map((item) => {
    const bloqueadoIndividual = Boolean(item.bloqueado);
    const bloqueadoGlobal = !config.globalAtivo;
    const bloqueado = bloqueadoIndividual || bloqueadoGlobal;
    const vitalicio = Boolean(item.permanente);
    let statusLabel = 'Ativo';
    let statusClass = 'ok';
    if (bloqueado) {
      statusLabel = bloqueadoIndividual ? 'Bloqueado' : 'Bloqueado (global)';
      statusClass = 'bad';
    } else if (vitalicio) {
      statusLabel = 'Vitalício';
      statusClass = 'vital';
    }

    let prazoTexto = '—';
    if (vitalicio) {
      prazoTexto = 'Vitalício (sem checagens)';
    } else if (item.liberar_em) {
      const restamDias = Math.max(0, Math.ceil((Number(item.liberar_em) - agora) / DIA_MS));
      prazoTexto = `${formatarData(item.liberar_em)} (${restamDias === 0 ? 'libera na próxima checagem' : `em ${restamDias} dia${restamDias === 1 ? '' : 's'}`})`;
      if (bloqueadoIndividual) prazoTexto += ' · não libera enquanto bloqueado';
    }

    const acoes = [];
    if (bloqueadoIndividual) {
      acoes.push(`<form method="POST" action="/admin">
        <input type="hidden" name="acao" value="desbloquear">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <button class="btn" type="submit">Desbloquear</button>
      </form>`);
    } else if (!vitalicio) {
      acoes.push(`<form method="POST" action="/admin">
        <input type="hidden" name="acao" value="bloquear">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <button class="btn danger" type="submit">Bloquear</button>
      </form>`);
    }
    if (vitalicio) {
      acoes.push(`<form method="POST" action="/admin" class="inline">
        <input type="hidden" name="acao" value="cancelar_vitalicio">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <button class="btn ghost" type="submit" title="Só funciona se o PC ainda não recebeu a confirmação de vitalício">Cancelar vitalício</button>
      </form>`);
    } else {
      acoes.push(`<form method="POST" action="/admin">
        <input type="hidden" name="acao" value="vitalicio">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <button class="btn vital" type="submit">Liberar vitalício</button>
      </form>`);
      acoes.push(`<form method="POST" action="/admin" class="inline prazo">
        <input type="hidden" name="acao" value="definir_prazo">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <input type="number" name="dias" min="0" max="3650" placeholder="dias" aria-label="Dias para liberar automaticamente">
        <button class="btn ghost" type="submit">Definir prazo</button>
      </form>`);
    }

    return `<tr>
      <td>
        <div class="nome">${esc(item.nome || 'Sem nome')}</div>
        <code>${esc(item.id)}</code>
        ${item.mensagem ? `<div class="msg">Mensagem: ${esc(item.mensagem)}</div>` : ''}
      </td>
      <td><span class="badge ${statusClass}">${esc(statusLabel)}</span></td>
      <td>
        <div>${esc(formatarData(item.ultimo_contato))}</div>
        <div class="rel">${esc(tempoRelativo(item.ultimo_contato, agora))}</div>
      </td>
      <td>${esc(prazoTexto)}</td>
      <td><div class="acoes">${acoes.join('')}</div></td>
    </tr>`;
  }).join('');

  const corpoTabela = linhas || `<tr><td colspan="5" class="vazio">Nenhuma instalação se conectou ainda.</td></tr>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Estoque · Controle de licenças</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: #eef2f0; color: #1c2a24;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    padding: 24px 16px 48px;
  }
  .wrap { max-width: 1080px; margin: 0 auto; }
  header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 20px; }
  h1 { font-size: 1.35rem; margin: 0; }
  h1 small { display: block; font-size: .8rem; font-weight: 500; color: #5b6b63; margin-top: 3px; }
  .card {
    background: #fff; border: 1px solid #d9e2dd; border-radius: 14px; padding: 18px 20px;
    margin-bottom: 16px; box-shadow: 0 4px 16px rgba(20, 40, 30, .05);
  }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .stat { background: #fff; border: 1px solid #d9e2dd; border-radius: 12px; padding: 14px 16px; }
  .stat .n { font-size: 1.45rem; font-weight: 700; line-height: 1.1; }
  .stat .l { font-size: .8rem; color: #5b6b63; margin-top: 4px; }
  .linha { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
  .config { display: grid; grid-template-columns: 150px 1fr auto; gap: 10px; align-items: end; }
  .config label { display: block; font-size: .8rem; font-weight: 600; color: #44554d; margin-bottom: 4px; }
  input[type=number], input[type=text] {
    width: 100%; padding: 9px 10px; border: 1px solid #c4d0ca; border-radius: 8px; font-size: .95rem;
  }
  input:focus { outline: 2px solid #2f6b4f; outline-offset: 1px; border-color: transparent; }
  .btn {
    padding: 8px 12px; border: 1px solid #c4d0ca; border-radius: 8px; background: #fff; color: #1c2a24;
    font-size: .85rem; font-weight: 600; cursor: pointer; white-space: nowrap;
  }
  .btn:hover { background: #f4f7f5; }
  .btn.danger { border-color: #e7b4ae; color: #9a2a1f; }
  .btn.danger:hover { background: #fdf1ef; }
  .btn.vital { border-color: #b7c8e8; color: #274b8c; }
  .btn.vital:hover { background: #f0f5ff; }
  .btn.ghost { color: #5b6b63; }
  .tabela-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: .9rem; }
  th { text-align: left; font-size: .78rem; color: #5b6b63; font-weight: 600; padding: 8px 10px; border-bottom: 1px solid #e3eae6; white-space: nowrap; }
  td { padding: 12px 10px; border-bottom: 1px solid #edf2ef; vertical-align: top; }
  tr:last-child td { border-bottom: 0; }
  td code { font-size: .78rem; color: #5b6b63; background: #f2f6f4; padding: 2px 6px; border-radius: 5px; }
  .nome { font-weight: 600; }
  .rel { color: #7a8a82; font-size: .8rem; margin-top: 2px; }
  .msg { color: #7a8a82; font-size: .8rem; margin-top: 4px; }
  .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: .78rem; font-weight: 700; white-space: nowrap; }
  .badge.ok { background: #e6f4ec; color: #1f6b46; }
  .badge.bad { background: #fdecea; color: #9a2a1f; }
  .badge.vital { background: #eaf0fb; color: #274b8c; }
  .acoes { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .acoes form { margin: 0; }
  form.prazo { display: inline-flex; gap: 4px; align-items: center; }
  form.prazo input { width: 68px; padding: 7px 8px; }
  .vazio { text-align: center; color: #7a8a82; padding: 26px; }
  .nota { font-size: .8rem; color: #7a8a82; margin-top: 8px; }
  .logout { margin: 0; }
  @media (max-width: 720px) {
    .config { grid-template-columns: 1fr; }
    th, td { padding: 10px 8px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Controle de licenças <small>Estoque · bloqueio remoto por instalação</small></h1>
    <form class="logout" method="POST" action="/admin">
      <input type="hidden" name="acao" value="logout">
      <button class="btn ghost" type="submit">Sair</button>
    </form>
  </header>

  <div class="stats">
    <div class="stat"><div class="n">${total}</div><div class="l">instalações conhecidas</div></div>
    <div class="stat"><div class="n">${bloqueadas}</div><div class="l">bloqueadas</div></div>
    <div class="stat"><div class="n">${vitalicias}</div><div class="l">vitalícias</div></div>
    <div class="stat"><div class="n">${config.globalAtivo ? 'Ativo' : 'Bloqueado'}</div><div class="l">interruptor geral</div></div>
  </div>

  <div class="card linha">
    <div>
      <strong>Interruptor geral</strong>
      <div class="rel">${config.globalAtivo ? 'Todas as instalações não bloqueadas estão funcionando.' : 'Todas as instalações estão bloqueadas, inclusive as novas.'}</div>
    </div>
    ${config.globalAtivo
      ? `<form method="POST" action="/admin"><input type="hidden" name="acao" value="bloquear_todos"><button class="btn danger" type="submit">Bloquear todos</button></form>`
      : `<form method="POST" action="/admin"><input type="hidden" name="acao" value="liberar_todos"><button class="btn" type="submit">Liberar todos</button></form>`}
  </div>

  <div class="card">
    <form method="POST" action="/admin">
      <input type="hidden" name="acao" value="salvar_config">
      <div class="config">
        <div>
          <label for="auto_dias">Liberação automática (dias)</label>
          <input id="auto_dias" type="number" name="auto_dias" min="0" max="3650" value="${esc(config.autoLiberarDias)}">
        </div>
        <div>
          <label for="mensagem">Mensagem exibida quando bloqueado</label>
          <input id="mensagem" type="text" name="mensagem" maxlength="300" value="${esc(config.mensagemBloqueio)}">
        </div>
        <button class="btn" type="submit">Salvar</button>
      </div>
      <div class="nota">0 desativa a liberação automática. O prazo em dias vale para instalações novas; para as já existentes, use o campo "dias" na linha de cada uma.</div>
    </form>
  </div>

  <div class="card">
    <div class="tabela-wrap">
      <table>
        <thead>
          <tr>
            <th>Instalação</th>
            <th>Status</th>
            <th>Último contato</th>
            <th>Liberação automática</th>
            <th>Ações</th>
          </tr>
        </thead>
        <tbody>${corpoTabela}</tbody>
      </table>
    </div>
    <div class="nota">A checagem é diária (e ao ligar o servidor). Bloqueio e liberação valem na próxima checagem. Bloquear não apaga o prazo automático, mas ele não dispara enquanto a instalação estiver bloqueada. "Liberar vitalício" faz o sistema parar de checar após receber a confirmação e não pode ser desfeito remotamente depois disso.</div>
  </div>
</div>
</body>
</html>`;
}

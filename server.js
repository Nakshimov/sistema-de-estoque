'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const store = require('./src/db');
const log = require('./src/logger');
const licenca = require('./src/licenca');

const rawPort = String(process.env.PORT ?? '').trim();
const parsedPort = rawPort === '' ? 3000 : Number(rawPort);
const PORT = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 3000;
if (rawPort !== '' && PORT !== parsedPort) {
  log.warn(`[estoque] PORT inválida (${rawPort}); usando a porta ${PORT}.`);
}
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 1024 * 1024;
const MAX_RESTORE_BODY = 96 * 1024 * 1024;
const SESSION_COOKIE = 'estoque_session';
const sseClients = new Set();

const initialAdmin = store.ensureInitialAdmin();
if (initialAdmin) {
  log.warn('[estoque] banco sem usuários: administrador inicial criado (usuário admin, senha admin123). Troque a senha após o primeiro acesso.');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------------ */
/* Auth helpers                                                        */
/* ------------------------------------------------------------------ */

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name) cookies[name] = rest.join('=');
  }
  return cookies;
}

function setSessionCookie(res, sessionId, expiresAt) {
  const date = new Date(expiresAt);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sessionId}; Path=/; HttpOnly; SameSite=Lax; Expires=${date.toUTCString()}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

async function getUserFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies[SESSION_COOKIE];
  if (!sessionId) return null;
  return store.getSession(sessionId);
}

function requireAuth(user) {
  if (!user) throw new store.AppError(401, 'Faça login para continuar.');
  return user;
}

function requireAdmin(user) {
  requireAuth(user);
  if (user.role !== 'admin') throw new store.AppError(403, 'Apenas o administrador pode realizar esta ação.');
  return user;
}

function requireAdminOrSupervisor(user) {
  requireAuth(user);
  if (user.role !== 'admin' && user.role !== 'supervisor') {
    throw new store.AppError(403, 'Apenas o administrador ou supervisor pode realizar esta ação.');
  }
  return user;
}

function requireAdminOnly(user) {
  requireAuth(user);
  if (user.role !== 'admin') {
    throw new store.AppError(403, 'Apenas o administrador pode gerenciar usuários.');
  }
  return user;
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  if (res.writableEnded || res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function sendBlockedPage(req, res) {
  const message = escapeHtml(licenca.mensagem());
  const body = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>Sistema desativado</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #f3f5f4; color: #1c2a24; text-align: center;
  }
  main { max-width: 440px; background: #fff; border: 1px solid #d9e2dd; border-radius: 14px; padding: 32px 28px; box-shadow: 0 8px 24px rgba(20, 40, 30, .07); }
  h1 { margin: 0 0 12px; font-size: 1.4rem; }
  p { margin: 0; color: #44554d; line-height: 1.5; }
  small { display: block; margin-top: 18px; color: #7a8a82; font-size: .82rem; }
</style>
</head>
<body>
  <main>
    <h1>Sistema desativado</h1>
    <p>${message}</p>
    <small>Esta tela volta ao normal automaticamente quando o acesso for reativado.</small>
  </main>
</body>
</html>`;
  res.writeHead(503, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Retry-After': '60',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function fileStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sendCsv(res, fileName, content) {
  if (res.writableEnded || res.headersSent) return;
  const body = Buffer.from(content, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let tooLarge = false;
    let size = 0;
    const chunks = [];
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        // Não destrói a conexão: o restante do corpo é descartado e a
        // resposta 413 em JSON ainda consegue chegar ao cliente.
        settle(reject, new store.AppError(413, 'Os dados enviados são grandes demais.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return settle(resolve, {});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return settle(reject, new store.AppError(400, 'Formato de dados inválido.'));
        }
        settle(resolve, parsed);
      } catch {
        settle(reject, new store.AppError(400, 'Não foi possível ler os dados enviados.'));
      }
    });
    req.on('error', (error) => settle(reject, error));
    req.on('aborted', () => settle(reject, new store.AppError(400, 'Conexão interrompida.')));
  });
}

function broadcast(type) {
  const payload = `event: change\ndata: ${JSON.stringify({ type, at: Date.now() })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

function isKnownApiPath(pathname) {
  switch (pathname) {
    case '/api/bootstrap':
    case '/api/auth/password':
    case '/api/users':
    case '/api/categories':
    case '/api/products':
    case '/api/movements':
    case '/api/movements/adjust':
    case '/api/inventory/adjust':
    case '/api/audit':
    case '/api/backups':
    case '/api/backups/cleanup':
    case '/api/backups/restore':
    case '/api/events':
    case '/api/export/products.csv':
    case '/api/export/movements.csv':
    case '/api/export/replenishment.csv':
    case '/api/export/count-sheet.csv':
      return true;
    default:
      return /^\/api\/users\/\d+$/.test(pathname)
        || /^\/api\/categories\/\d+$/.test(pathname)
        || /^\/api\/products\/\d+$/.test(pathname)
        || /^\/api\/movements\/\d+(?:\/cancel)?$/.test(pathname)
        || /^\/api\/backups\/[\w.-]+(?:\/download)?$/.test(pathname);
  }
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method;

  // Public endpoints (no auth required)
  if (pathname === '/api/auth/login') {
    if (method !== 'POST') throw new store.AppError(405, 'Método não permitido.');
    return handleLogin(req, res);
  }
  if (pathname === '/api/auth/logout') {
    if (method !== 'POST') throw new store.AppError(405, 'Método não permitido.');
    return handleLogout(req, res);
  }
  if (pathname === '/api/auth/me') {
    if (method !== 'GET') throw new store.AppError(405, 'Método não permitido.');
    return handleMe(req, res);
  }

  // All other endpoints require authentication
  const user = await getUserFromRequest(req);
  if (!user) throw new store.AppError(401, 'Faça login para continuar.');

  if (pathname === '/api/bootstrap' && method === 'GET') {
    const bootstrap = store.getBootstrap();
    return sendJson(res, 200, {
      ...bootstrap,
      user: { id: user.user_id, username: user.username, name: user.name, role: user.role },
    });
  }

  if (pathname === '/api/users') {
    if (method === 'GET') {
      requireAdminOnly(user);
      return sendJson(res, 200, { items: store.listUsers() });
    }
    if (method === 'POST') {
      requireAdminOrSupervisor(user);
      const newUser = store.createUser(await readBody(req), user);
      broadcast('users');
      return sendJson(res, 201, newUser);
    }
  }

  let match = pathname.match(/^\/api\/users\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    if (method === 'PATCH' || method === 'PUT') {
      // Somente admin pode editar qualquer usuário; outros editam a si mesmos.
      if (user.role !== 'admin' && user.user_id !== id) {
        throw new store.AppError(403, 'Você só pode editar seu próprio usuário.');
      }
      const body = await readBody(req);
      // Impede não-admin de alterar o cargo (mesmo de si mesmo).
      if (
        user.role !== 'admin'
        && body.role !== undefined && body.role !== null && body.role !== ''
        && body.role !== user.role
      ) {
        throw new store.AppError(403, 'Apenas o administrador pode alterar o cargo.');
      }
      const updated = store.updateUser(id, body, user);
      broadcast('users');
      return sendJson(res, 200, updated);
    }
    if (method === 'DELETE') {
      requireAdminOnly(user);
      if (id === user.user_id) throw new store.AppError(400, 'Você não pode excluir seu próprio usuário.');
      const result = store.deleteUser(id, user);
      broadcast('users');
      return sendJson(res, 200, result);
    }
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    const body = await readBody(req);
    let targetId = user.user_id;
    if (body.userId !== undefined && body.userId !== null && body.userId !== '') {
      let parsedId = NaN;
      if (typeof body.userId === 'number') parsedId = body.userId;
      else if (typeof body.userId === 'string' && /^[1-9]\d*$/.test(body.userId.trim())) {
        parsedId = Number(body.userId.trim());
      }
      if (!Number.isSafeInteger(parsedId) || parsedId <= 0) {
        throw new store.AppError(400, 'Usuário inválido.');
      }
      targetId = parsedId;
    }
    // Somente admin pode alterar senha de outro usuário.
    if (user.role !== 'admin' && targetId !== user.user_id) {
      throw new store.AppError(403, 'Você só pode alterar sua própria senha.');
    }
    const result = store.changePassword(targetId, body.currentPassword, body.newPassword, user, user.session_id);
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/categories') {
    if (method === 'GET') {
      return sendJson(res, 200, { items: store.listCategories() });
    }
    if (method === 'POST') {
      requireAdminOrSupervisor(user);
      const category = store.createCategory(await readBody(req), user);
      broadcast('categories');
      return sendJson(res, 201, category);
    }
  }

  match = pathname.match(/^\/api\/categories\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    if (method === 'PATCH' || method === 'PUT') {
      requireAdminOrSupervisor(user);
      const category = store.updateCategory(id, await readBody(req), user);
      broadcast('categories');
      return sendJson(res, 200, category);
    }
    if (method === 'DELETE') {
      requireAdminOrSupervisor(user);
      const result = store.deleteCategory(id, user);
      broadcast('categories');
      broadcast('products');
      return sendJson(res, 200, result);
    }
  }

  if (pathname === '/api/products') {
    if (method === 'GET') {
      return sendJson(res, 200, { items: store.listProducts() });
    }
    if (method === 'POST') {
      requireAdminOrSupervisor(user);
      const body = await readBody(req);
      // O responsável pela entrada inicial é sempre o usuário logado.
      body.userId = user.user_id;
      const product = store.createProduct(body, user);
      broadcast('products');
      return sendJson(res, 201, product);
    }
  }

  match = pathname.match(/^\/api\/products\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    if (method === 'GET') {
      return sendJson(res, 200, store.getProduct(id));
    }
    if (method === 'PATCH' || method === 'PUT') {
      requireAdminOrSupervisor(user);
      const product = store.updateProduct(id, await readBody(req), user);
      broadcast('products');
      return sendJson(res, 200, product);
    }
    if (method === 'DELETE') {
      requireAdminOrSupervisor(user);
      const result = store.deleteProduct(id, user);
      broadcast('products');
      broadcast('movements');
      return sendJson(res, 200, result);
    }
  }

  if (pathname === '/api/movements') {
    if (method === 'GET') {
      return sendJson(res, 200, store.listMovements({
        limit: searchParams.get('limit') || 50,
        offset: searchParams.get('offset') || 0,
        kind: searchParams.get('kind') || '',
        q: searchParams.get('q') || '',
        userId: searchParams.get('userId') || '',
        status: searchParams.get('status') || '',
      }));
    }
    if (method === 'POST') {
      const body = await readBody(req);
      body.userId = user.session_user_id;
      const result = store.createMovement(body);
      broadcast('movements');
      broadcast('products');
      return sendJson(res, 201, result);
    }
  }

  if ((pathname === '/api/inventory/adjust' || pathname === '/api/movements/adjust') && method === 'POST') {
    const body = await readBody(req);
    body.userId = user.session_user_id;
    const result = store.adjustStock(body, user);
    broadcast('movements');
    broadcast('products');
    return sendJson(res, 200, result);
  }

  match = pathname.match(/^\/api\/movements\/(\d+)$/);
  if (match && method === 'GET') {
    const id = Number(match[1]);
    const movement = store.getMovementById(id);
    if (!movement) {
      return sendJson(res, 404, { error: 'Movimentação não encontrada.' });
    }
    return sendJson(res, 200, movement);
  }

  match = pathname.match(/^\/api\/movements\/(\d+)\/cancel$/);
  if (match && method === 'POST') {
    requireAdminOrSupervisor(user);
    const body = await readBody(req);
    const result = store.cancelMovement(Number(match[1]), body.reason, user);
    broadcast('movements');
    broadcast('products');
    return sendJson(res, 200, result);
  }

  match = pathname.match(/^\/api\/movements\/(\d+)$/);
  if (match && method === 'DELETE') {
    requireAdminOrSupervisor(user);
    const body = await readBody(req);
    const result = store.cancelMovement(Number(match[1]), body.reason, user);
    broadcast('movements');
    broadcast('products');
    return sendJson(res, 200, result);
  }

  /* Auditoria -------------------------------------------------------- */

  if (pathname === '/api/audit' && method === 'GET') {
    requireAdminOrSupervisor(user);
    return sendJson(res, 200, store.listAudit({
      limit: searchParams.get('limit') || 100,
      offset: searchParams.get('offset') || 0,
      action: searchParams.get('action') || '',
      q: searchParams.get('q') || '',
    }));
  }

  /* Exportação CSV --------------------------------------------------- */

  if (method === 'GET' && pathname.startsWith('/api/export/')) {
    const stamp = fileStamp();
    if (pathname === '/api/export/products.csv') {
      return sendCsv(res, `estoque-produtos-${stamp}.csv`, store.exportProductsCsv());
    }
    if (pathname === '/api/export/movements.csv') {
      return sendCsv(res, `estoque-movimentacoes-${stamp}.csv`, store.exportMovementsCsv({
        kind: searchParams.get('kind') || '',
        q: searchParams.get('q') || '',
        userId: searchParams.get('userId') || '',
        status: searchParams.get('status') || '',
      }));
    }
    if (pathname === '/api/export/replenishment.csv') {
      return sendCsv(res, `estoque-reposicao-${stamp}.csv`, store.exportReplenishmentCsv());
    }
    if (pathname === '/api/export/count-sheet.csv') {
      return sendCsv(res, `estoque-contagem-${stamp}.csv`, store.exportCountSheetCsv());
    }
  }

  /* Backups ---------------------------------------------------------- */

  if (pathname === '/api/backups') {
    requireAdminOrSupervisor(user);
    if (method === 'GET') {
      return sendJson(res, 200, {
        items: store.listBackups(),
        retention: store.getRetentionInfo(),
        status: store.getBackupStatus(),
      });
    }
    if (method === 'POST') {
      const backup = store.createBackupFile('manual');
      log.info(`[estoque] backup manual criado por ${user.username}: ${backup.name}`);
      store.recordAudit(user, {
        action: 'backup.create',
        entityType: 'backup',
        entityId: backup.name,
        summary: `Backup manual criado: ${backup.name}`,
        details: {
          size: backup.size,
          externalCopy: backup.externalCopy
            ? { ok: backup.externalCopy.ok, dir: backup.externalCopy.dir, error: backup.externalCopy.error || null }
            : null,
        },
      });
      reportBackupSideEffects(backup);
      broadcast('backups');
      return sendJson(res, 201, backup);
    }
  }

  if (pathname === '/api/backups/cleanup' && method === 'POST') {
    requireAdminOrSupervisor(user);
    const result = store.runRetention();
    store.recordAudit(user, {
      action: 'backup.cleanup',
      entityType: 'backup',
      entityId: result.backup?.name || '',
      summary: result.purged > 0
        ? `Limpeza do histórico: ${result.purged} movimentação(ões) arquivadas`
        : 'Limpeza do histórico: nada a remover',
      details: { purged: result.purged, backup: result.backup?.name || null },
    });
    if (result.purged > 0) {
      log.info(`[estoque] limpeza manual: ${result.purged} movimentação(ões) arquivadas em ${result.backup?.name}`);
      reportBackupSideEffects(result.backup);
    }
    broadcast('backups');
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/backups/restore' && method === 'POST') {
    // Restaurar troca usuários e senhas: é exclusivo do administrador.
    requireAdmin(user);
    const body = await readBody(req, MAX_RESTORE_BODY);
    const restoreOptions = { actor: user };
    let result;
    if (typeof body.name === 'string' && body.name) {
      const { full } = store.resolveBackupPath(body.name);
      result = store.restoreBackupFile(full, restoreOptions);
    } else if (body.upload && typeof body.upload === 'object') {
      const base64 = typeof body.upload.base64 === 'string' ? body.upload.base64 : '';
      if (!base64) throw new store.AppError(400, 'Arquivo de backup vazio.');
      let buffer;
      try {
        buffer = Buffer.from(base64, 'base64');
      } catch {
        throw new store.AppError(400, 'Não foi possível ler o arquivo de backup enviado.');
      }
      result = store.restoreUploadedBackup(buffer, body.upload.fileName, restoreOptions);
    } else if (body.format === store.BACKUP_FORMAT) {
      result = store.restoreSnapshotObject(body, restoreOptions);
    } else {
      throw new store.AppError(400, 'Informe um backup para restaurar.');
    }

    const sourceLabel = result.source?.format === 'sqlite' ? 'SQLite legado' : 'JSON';
    log.info(`[estoque] backup restaurado por ${user.username} (${sourceLabel})${result.safetyBackup ? `; cópia anterior: ${result.safetyBackup.name}` : ''}`);
    sendJson(res, 200, result);
    // Sessões foram encerradas pela restauração: os clientes conectados
    // sincronizam ao receber o evento, recebem 401 e voltam para o login.
    broadcast('restore');
    return;
  }

  match = pathname.match(/^\/api\/backups\/([\w.-]+)\/download$/);
  if (match && method === 'GET') {
    requireAdminOrSupervisor(user);
    const { name, full } = store.resolveBackupPath(match[1]);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      throw new store.AppError(404, 'Backup não encontrado.');
    }
    const isJson = name.endsWith('.json');
    res.writeHead(200, {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="estoque-backup-${name}"`,
      'Cache-Control': 'no-store',
    });
    const stream = fs.createReadStream(full);
    stream.on('error', () => { try { res.end(); } catch { /* já encerrado */ } });
    stream.pipe(res);
    return;
  }

  match = pathname.match(/^\/api\/backups\/([\w.-]+)$/);
  if (match && method === 'DELETE') {
    requireAdminOrSupervisor(user);
    const result = store.deleteBackupFile(match[1]);
    store.recordAudit(user, {
      action: 'backup.delete',
      entityType: 'backup',
      entityId: result.name,
      summary: `Backup excluído: ${result.name}`,
    });
    broadcast('backups');
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/events' && method === 'GET') {
    // SSE endpoint - requires authentication
    return handleEvents(req, res);
  }

  if (isKnownApiPath(pathname)) {
    throw new store.AppError(405, 'Método não permitido.');
  }

  throw new store.AppError(404, 'Recurso não encontrado.');
}

async function handleLogin(req, res) {
  const { username, password } = await readBody(req);
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    return sendJson(res, 400, { error: 'Informe usuário e senha.' });
  }
  const authenticated = store.authenticate(username, password);
  if (!authenticated) {
    return sendJson(res, 401, { error: 'Usuário ou senha inválidos.' });
  }
  const { sessionId, expiresAt } = store.createSession(authenticated.id);
  setSessionCookie(res, sessionId, expiresAt);
  return sendJson(res, 200, {
    user: { id: authenticated.id, username: authenticated.username, name: authenticated.name, role: authenticated.role }
  });
}

async function handleLogout(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies[SESSION_COOKIE];
  if (sessionId) {
    const session = store.getSession(sessionId);
    store.deleteSession(sessionId);
    if (session) {
      store.recordAudit(session, {
        action: 'auth.logout',
        entityType: 'user',
        entityId: session.user_id,
        summary: `Logout de ${session.name} (${session.username})`,
      });
    }
  }
  clearSessionCookie(res);
  return sendJson(res, 200, { ok: true });
}

async function handleMe(req, res) {
  const user = await getUserFromRequest(req);
  if (!user) {
    return sendJson(res, 200, { user: null });
  }
  return sendJson(res, 200, {
    user: { id: user.user_id, username: user.username, name: user.name, role: user.role }
  });
}

function handleEvents(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies[SESSION_COOKIE];

  // Rejeita imediatamente se não houver sessão válida, em vez de esperar o
  // próximo heartbeat (25 s). Evita conexões SSE órfãs e economiza recursos.
  const session = sessionId ? store.getSession(sessionId, { cleanup: false }) : null;
  if (!session) {
    return sendJson(res, 401, { error: 'Faça login para continuar.' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  res.write(`event: ready\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
  sseClients.add(res);

  const cleanup = () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  };

  const heartbeat = setInterval(() => {
    // Revalida a sessão periodicamente: logout, troca de senha ou exclusão
    // do usuário encerram o canal em vez de deixar a aba com dados antigos.
    const session = sessionId ? store.getSession(sessionId, { cleanup: false }) : null;
    if (!session) {
      try {
        res.write('event: unauthorized\ndata: {}\n\n');
      } catch { /* conexão já encerrada */ }
      cleanup();
      try { res.end(); } catch { /* conexão já encerrada */ }
      return;
    }

    try {
      res.write(': keep-alive\n\n');
    } catch {
      cleanup();
    }
  }, 25000);

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

function isSafeStaticPath(relative) {
  if (!relative || relative.includes('\0')) return false;
  const segments = relative.split(/[\\/]+/);
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (segment.includes(':') || /[. ]$/.test(segment)) return false;
    const device = segment.split('.')[0].trim().toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(device)) return false;
  }
  return true;
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }

  const relative = (pathname === '/' ? '/index.html' : pathname).replace(/^\/+/, '');
  if (!isSafeStaticPath(relative)) {
    return sendJson(res, 404, { error: 'Arquivo não encontrado.' });
  }
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 404, { error: 'Arquivo não encontrado.' });
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      return sendJson(res, 404, { error: 'Arquivo não encontrado.' });
    }
    try {
      const extension = path.extname(filePath).toLowerCase();
      const isFont = extension === '.woff2';
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
        'Content-Length': content.length,
        'Cache-Control': isFont ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (serveError) {
      log.error('[estoque] erro ao servir arquivo estático:', serveError);
      sendJson(res, 500, { error: 'Não foi possível carregar o arquivo.' });
    }
  });
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

function reportBackupSideEffects(backup) {
  if (!backup) return;
  if (backup.externalCopy) {
    if (backup.externalCopy.ok) {
      log.info(`[estoque] backup copiado para ${backup.externalCopy.destination}`);
    } else {
      log.error(`[estoque] falha ao copiar backup para ${backup.externalCopy.dir}: ${backup.externalCopy.error}`);
    }
  }
  if (backup.pruned?.length) {
    log.info(`[estoque] backups automáticos antigos removidos: ${backup.pruned.join(', ')}`);
  }
}

function runWeeklyBackupCheck() {
  try {
    const result = store.runWeeklyBackupIfNeeded();
    if (!result.created) return;
    log.info(`[estoque] backup semanal criado: ${result.backup.name}`);
    reportBackupSideEffects(result.backup);
    broadcast('backups');
  } catch (error) {
    log.error('[estoque] erro no backup semanal:', error.message);
  }
}

function runRetentionCheck(label = '') {
  try {
    const result = store.runRetention();
    if (result.purged > 0) {
      log.info(`[estoque] retenção${label}: ${result.purged} movimentação(ões) arquivadas em ${result.backup?.name}`);
      reportBackupSideEffects(result.backup);
    }
  } catch (error) {
    log.error(`[estoque] erro na retenção${label}:`, error.message);
  }
}

licenca.aoMudar(() => broadcast('licenca'));

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(res, 400, { error: 'Endereço inválido.' });
  }

  if (licenca.estaBloqueado()) {
    if (url.pathname.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return sendJson(res, 503, { error: licenca.mensagem() });
    }
    return sendBlockedPage(req, res);
  }

  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((error) => {
      if (error instanceof store.AppError) {
        return sendJson(res, error.status, { error: error.message });
      }
      log.error('[estoque] erro inesperado:', error);
      sendJson(res, 500, { error: 'Erro interno no servidor. Tente novamente.' });
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendJson(res, 400, { error: 'Endereço inválido.' });
  }

  try {
    serveStatic(req, res, pathname);
  } catch (error) {
    log.error('[estoque] erro ao servir arquivo estático:', error);
    sendJson(res, 404, { error: 'Arquivo não encontrado.' });
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    log.error(`\n  A porta ${PORT} já está em uso.`);
    log.error('  Feche o outro programa ou defina outra porta. Exemplo no PowerShell:');
    log.error('  $env:PORT=3001; npm start');
    log.error('');
    process.exit(1);
  }
  log.error('[estoque] erro no servidor:', error);
  process.exit(1);
});

licenca.iniciar();

server.listen(PORT, HOST, () => {
  const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
  const addresses = [];
  if (!loopbackOnly) {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries || []) {
        if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
      }
    }
  }

  // Backup semanal automático e retenção do histórico.
  const weeklyTimer = setInterval(runWeeklyBackupCheck, 60 * 60 * 1000);
  weeklyTimer.unref();
  const retentionTimer = setInterval(() => runRetentionCheck(' periódica'), 6 * 60 * 60 * 1000);
  retentionTimer.unref();

  runWeeklyBackupCheck();
  runRetentionCheck(' no boot');

  const backupStatus = store.getBackupStatus();

  log.info('');
  log.info('  ESTOQUE  ·  servidor no ar');
  log.info('');
  log.info(`  Neste computador    http://localhost:${PORT}`);
  if (loopbackOnly) {
    log.info('  Acesso pela rede     desativado (somente este computador)');
  } else {
    for (const address of addresses) {
      log.info(`  Na rede             http://${address}:${PORT}`);
    }
    log.info(`  Na rede (nome)      http://${os.hostname()}:${PORT}`);
  }
  log.info(`  Banco de dados      ${store.DB_PATH}`);
  log.info(`  Log                 ${log.LOG_FILE}`);
  log.info(`  Backup semanal      ${backupStatus.weeklyEnabled
    ? `ativo (guarda ${backupStatus.keepWeeks} semana${backupStatus.keepWeeks === 1 ? '' : 's'})`
    : 'desativado'}`);
  if (backupStatus.copyDir) {
    log.info(`  Cópia de backup     ${backupStatus.copyDir}`);
  }
  log.info('');
  log.info('  Deixe esta janela aberta enquanto o sistema estiver em uso.');
  log.info('  Para encerrar, pressione Ctrl+C.');
  log.info('');
});

let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('[estoque] encerrando servidor...');
  for (const client of sseClients) {
    try { client.end(); } catch { /* já encerrado */ }
  }
  sseClients.clear();
  server.close(() => {
    store.close();
    log.info('[estoque] servidor encerrado.');
    process.exit(code);
  });
  setTimeout(() => {
    store.close();
    process.exit(code);
  }, 2000).unref();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (error) => {
  log.error('[estoque] exceção não tratada:', error);
  shutdown(1);
});
process.on('unhandledRejection', (reason) => {
  log.error('[estoque] promessa rejeitada sem tratamento:', reason);
});

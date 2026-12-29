'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const csv = require('./csv');

const DATA_DIR = process.env.ESTOQUE_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'estoque.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    role       TEXT NOT NULL CHECK (role IN ('admin', 'supervisor', 'funcionario')),
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id        TEXT PRIMARY KEY,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    name_key   TEXT NOT NULL UNIQUE,
    color      TEXT NOT NULL DEFAULT '#2f6b4f',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    name_key    TEXT NOT NULL,
    barcode     TEXT,
    barcode_key TEXT UNIQUE,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    unit        TEXT NOT NULL DEFAULT 'un',
    min_stock   REAL NOT NULL DEFAULT 0,
    stock_base  REAL NOT NULL DEFAULT 0,
    notes       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_products_name_key ON products(name_key);
  CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);

  CREATE TABLE IF NOT EXISTS movements (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id       INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('in', 'out', 'adjust')),
    quantity         REAL NOT NULL,
    counted_quantity REAL,
    reason           TEXT NOT NULL DEFAULT '',
    note             TEXT NOT NULL DEFAULT '',
    occurred_at      TEXT NOT NULL,
    voided_at        TEXT,
    voided_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    void_reason      TEXT NOT NULL DEFAULT '',
    CHECK ((kind = 'adjust' AND quantity <> 0) OR (kind IN ('in', 'out') AND quantity > 0))
  );

  CREATE INDEX IF NOT EXISTS idx_movements_product ON movements(product_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_movements_time ON movements(occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_movements_user ON movements(user_id);

  CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL,
    user_id     INTEGER,
    username    TEXT NOT NULL DEFAULT '',
    user_name   TEXT NOT NULL DEFAULT '',
    action      TEXT NOT NULL,
    entity_type TEXT NOT NULL DEFAULT '',
    entity_id   TEXT NOT NULL DEFAULT '',
    summary     TEXT NOT NULL DEFAULT '',
    details     TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
`);

/* Migração: base de saldo por produto. Quando a retenção arquiva
   movimentações antigas, o efeito líquido delas é incorporado aqui para
   que o estoque atual não mude. */
{
  const columns = db.prepare(`PRAGMA table_info(products)`).all();
  if (!columns.some((column) => column.name === 'stock_base')) {
    db.exec('ALTER TABLE products ADD COLUMN stock_base REAL NOT NULL DEFAULT 0');
  }
}

/* Migração do histórico de movimentações: adiciona ajuste de inventário,
   quantidades decimais, motivo, cancelamento (void) e preserva o usuário
   como NULL quando a conta é excluída. Bancos antigos são reconstruídos
   sem perder nenhuma linha. */
{
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movements'`).get();
  if (row) {
    const columns = new Set(db.prepare('PRAGMA table_info(movements)').all().map((column) => column.name));
    const needsRebuild =
      !columns.has('counted_quantity') ||
      !columns.has('reason') ||
      !columns.has('voided_at') ||
      !columns.has('voided_by') ||
      !columns.has('void_reason') ||
      !row.sql.includes("'adjust'") ||
      !row.sql.includes('ON DELETE SET NULL');
    if (needsRebuild) {
      const col = (name, fallback) => (columns.has(name) ? name : fallback);
      db.exec(`
        PRAGMA foreign_keys = OFF;
        BEGIN;
        CREATE TABLE movements_new (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id       INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
          user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
          kind             TEXT NOT NULL CHECK (kind IN ('in', 'out', 'adjust')),
          quantity         REAL NOT NULL,
          counted_quantity REAL,
          reason           TEXT NOT NULL DEFAULT '',
          note             TEXT NOT NULL DEFAULT '',
          occurred_at      TEXT NOT NULL,
          voided_at        TEXT,
          voided_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
          void_reason      TEXT NOT NULL DEFAULT '',
          CHECK ((kind = 'adjust' AND quantity <> 0) OR (kind IN ('in', 'out') AND quantity > 0))
        );
        INSERT INTO movements_new (
          id, product_id, user_id, kind, quantity, counted_quantity, reason, note,
          occurred_at, voided_at, voided_by, void_reason
        )
          SELECT id, product_id, user_id, kind, quantity,
                 ${col('counted_quantity', 'NULL')}, ${col('reason', "''")}, note,
                 occurred_at, ${col('voided_at', 'NULL')}, ${col('voided_by', 'NULL')},
                 ${col('void_reason', "''")}
            FROM movements;
        DROP TABLE movements;
        ALTER TABLE movements_new RENAME TO movements;
        CREATE INDEX IF NOT EXISTS idx_movements_product ON movements(product_id, occurred_at DESC);
        CREATE INDEX IF NOT EXISTS idx_movements_time ON movements(occurred_at DESC);
        CREATE INDEX IF NOT EXISTS idx_movements_user ON movements(user_id);
        CREATE INDEX IF NOT EXISTS idx_movements_voided ON movements(voided_at);
        COMMIT;
        PRAGMA foreign_keys = ON;
      `);
    }
  }
}

/* Índice criado depois da migração: bancos antigos ainda não têm voided_at. */
db.exec('CREATE INDEX IF NOT EXISTS idx_movements_voided ON movements(voided_at);');

/* Migração: adiciona o papel 'supervisor' à CHECK constraint da tabela users.
   Bancos antigos só aceitam 'admin' e 'funcionario'. */
{
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`).get();
  if (row && !row.sql.includes("'supervisor'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE users_new (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        username   TEXT NOT NULL UNIQUE,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('admin', 'supervisor', 'funcionario')),
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO users_new (id, username, name, role, password_hash, created_at)
        SELECT id, username, name, role, password_hash, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }
}

const UNITS = ['un', 'cx', 'pct', 'kg', 'g', 'L', 'ml', 'm', 'par'];
/* Unidades que aceitam quantidades fracionadas (até 3 casas decimais). */
const DECIMAL_UNITS = ['kg', 'g', 'L', 'ml', 'm'];
const CATEGORY_COLORS = [
  '#2f6b4f', '#b4553a', '#a8791f', '#2f6570', '#7c3a4b',
  '#46518c', '#6b7233', '#5c5f5a', '#a8556f', '#8a7448',
];
const ROLES = ['admin', 'supervisor', 'funcionario'];
const MAX_PASSWORD_LENGTH = 200;
const MAX_PBKDF2_ITERATIONS = 2000000;

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function cleanBarcode(value) {
  const code = String(value ?? '').trim();
  return code ? code.slice(0, 64) : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(input, message = 'Dados inválidos.') {
  if (!isPlainObject(input)) throw new AppError(400, message);
  return input;
}

function toInteger(value, fallback, label, { min = 0, max = 1000000000 } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) number = Number(value.trim());
  else number = NaN;
  if (!Number.isSafeInteger(number)) {
    throw new AppError(400, `${label} precisa ser um número inteiro.`);
  }
  if (number < min) throw new AppError(400, `${label} não pode ser menor que ${min}.`);
  if (number > max) throw new AppError(400, `${label} é grande demais.`);
  return number;
}

function roundQty(value) {
  const number = Number(value) || 0;
  const rounded = Math.round(number * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function isDecimalUnit(unit) {
  return DECIMAL_UNITS.includes(unit);
}

function toQuantity(value, fallback, label, { min = 0, max = 1000000000, decimal = true } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  let number;
  if (typeof value === 'number') {
    number = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw new AppError(400, `${label} precisa ser um número.`);
    if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text)) {
      throw new AppError(400, `${label} precisa ser um número.`);
    }
    number = Number(text.replace(',', '.'));
  } else {
    throw new AppError(400, `${label} precisa ser um número.`);
  }
  if (!Number.isFinite(number)) throw new AppError(400, `${label} precisa ser um número.`);
  if (!decimal && !Number.isInteger(number)) {
    throw new AppError(400, `${label} precisa ser um número inteiro para esta unidade.`);
  }
  const rounded = roundQty(number);
  if (decimal && Math.abs(rounded - number) > 1e-9) {
    throw new AppError(400, `${label} aceita no máximo 3 casas decimais.`);
  }
  if (rounded < min) throw new AppError(400, `${label} não pode ser menor que ${min}.`);
  if (rounded > max) throw new AppError(400, `${label} é grande demais.`);
  return rounded;
}

function toId(value, label = 'Registro') {
  let id = NaN;
  if (typeof value === 'number') id = value;
  else if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) id = Number(value.trim());
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(404, `${label} não encontrado.`);
  return id;
}

function filterId(value, label) {
  let id = NaN;
  if (typeof value === 'number') id = value;
  else if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) id = Number(value.trim());
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, `${label} inválido.`);
  return id;
}

function pageLimit(value, fallback, max) {
  const text = String(value ?? '').trim();
  const number = /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(number)) return fallback;
  return Math.min(Math.max(number, 1), max);
}

function pageOffset(value) {
  const text = String(value ?? '').trim();
  const number = /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(number)) return 0;
  return Math.max(number, 0);
}

function nowIso() {
  return new Date().toISOString();
}

function toIsoDate(value, label) {
  let date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'string' && value.trim()) date = new Date(value.trim());
  else if (typeof value === 'number' && Number.isFinite(value)) date = new Date(value);
  else throw new AppError(400, `${label} inválida.`);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) throw new AppError(400, `${label} inválida.`);
  return date.toISOString();
}

/* ------------------------------------------------------------------ */
/* Auth helpers                                                         */
/* ------------------------------------------------------------------ */

const SESSION_DAYS = 30;
const SESSION_ID_BYTES = 24;
const PBKDF2_ITERATIONS = 180000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = 'sha256';

function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new AppError(400, 'Senha inválida.');
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** Valida e decodifica um hash de senha no formato pbkdf2_sha256$iterações$salt$hash. */
function parsePasswordHash(storedHash) {
  if (typeof storedHash !== 'string' || storedHash.length > 512) return null;
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return null;
  if (!/^\d{1,9}$/.test(parts[1])) return null;
  const iterations = Number(parts[1]);
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[2]) || !/^[A-Za-z0-9+/]+={0,2}$/.test(parts[3])) return null;
  const salt = Buffer.from(parts[2], 'base64');
  const hash = Buffer.from(parts[3], 'base64');
  if (salt.length < 8 || salt.length > 64 || hash.length < 16 || hash.length > 64) return null;
  if (salt.toString('base64') !== parts[2] || hash.toString('base64') !== parts[3]) return null;
  return { iterations, salt, hash };
}

function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  const parsed = parsePasswordHash(storedHash);
  if (!parsed) return false;
  try {
    const testHash = crypto.pbkdf2Sync(
      password, parsed.salt, parsed.iterations, parsed.hash.length, PBKDF2_DIGEST
    );
    return crypto.timingSafeEqual(parsed.hash, testHash);
  } catch {
    return false;
  }
}

let dummyPasswordHash = null;

/** Hash fictício usado para gastar o mesmo tempo quando o usuário não existe. */
function getDummyPasswordHash() {
  if (!dummyPasswordHash) {
    const salt = Buffer.alloc(16, 0x5a);
    const hash = crypto.pbkdf2Sync('estoque-dummy-password', salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST);
    dummyPasswordHash = `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt.toString('base64')}$${hash.toString('base64')}`;
  }
  return dummyPasswordHash;
}

function validateNewPassword(password, message) {
  if (typeof password !== 'string' || password.length < 4) {
    throw new AppError(400, message);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new AppError(400, 'A senha é grande demais.');
  }
  if (!password.trim()) {
    throw new AppError(400, 'A senha não pode conter apenas espaços.');
  }
  return password;
}

function generateSessionId() {
  return crypto.randomBytes(SESSION_ID_BYTES).toString('base64url');
}

function sessionExpiry() {
  const date = new Date();
  date.setDate(date.getDate() + SESSION_DAYS);
  return date.toISOString();
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Statements                                                          */
/* ------------------------------------------------------------------ */

const stmt = {
  insertCategory: db.prepare(
    'INSERT INTO categories (name, name_key, color, created_at) VALUES (?, ?, ?, ?)'
  ),
  updateCategory: db.prepare(
    'UPDATE categories SET name = ?, name_key = ?, color = ? WHERE id = ?'
  ),
  deleteCategory: db.prepare('DELETE FROM categories WHERE id = ?'),
  categoryById: db.prepare('SELECT * FROM categories WHERE id = ?'),
  categoryByKey: db.prepare('SELECT * FROM categories WHERE name_key = ?'),

  insertUser: db.prepare(
    'INSERT INTO users (username, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
  ),
  updateUser: db.prepare(
    'UPDATE users SET name = ?, role = ? WHERE id = ?'
  ),
  updateUserPassword: db.prepare(
    'UPDATE users SET password_hash = ? WHERE id = ?'
  ),
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  userById: db.prepare('SELECT id, username, name, role, created_at FROM users WHERE id = ?'),
  userByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  listUsers: db.prepare('SELECT id, username, name, role, created_at FROM users ORDER BY username COLLATE NOCASE'),

  insertSession: db.prepare(
    'INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ),
  deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
  deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  deleteOtherUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?'),
  sessionById: db.prepare(`
    SELECT s.id as session_id, s.user_id as session_user_id, s.expires_at, u.id as user_id, u.username, u.name, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `),
  cleanExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),

  insertProduct: db.prepare(`
    INSERT INTO products (name, name_key, barcode, barcode_key, category_id, unit, min_stock, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  updateProduct: db.prepare(`
    UPDATE products
       SET name = ?, name_key = ?, barcode = ?, barcode_key = ?, category_id = ?,
           unit = ?, min_stock = ?, notes = ?, updated_at = ?
     WHERE id = ?
  `),
  deleteProduct: db.prepare('DELETE FROM products WHERE id = ?'),
  productById: db.prepare(`
    SELECT p.*, c.name AS category_name, c.color AS category_color,
           ROUND(p.stock_base + COALESCE((SELECT SUM(CASE m.kind
                                                        WHEN 'in' THEN m.quantity
                                                        WHEN 'out' THEN -m.quantity
                                                        ELSE m.quantity END)
                       FROM movements m WHERE m.product_id = p.id AND m.voided_at IS NULL), 0), 3) AS stock,
           (SELECT MAX(m.occurred_at) FROM movements m
             WHERE m.product_id = p.id AND m.voided_at IS NULL) AS last_movement_at
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id = ?
  `),
  productByBarcode: db.prepare('SELECT * FROM products WHERE barcode_key = ?'),
  productStock: db.prepare(`
    SELECT ROUND(p.stock_base + COALESCE((SELECT SUM(CASE m.kind
                                                       WHEN 'in' THEN m.quantity
                                                       WHEN 'out' THEN -m.quantity
                                                       ELSE m.quantity END)
                                      FROM movements m WHERE m.product_id = p.id AND m.voided_at IS NULL), 0), 3) AS stock
      FROM products p WHERE p.id = ?
  `),
  insertMovement: db.prepare(`
    INSERT INTO movements (product_id, user_id, kind, quantity, counted_quantity, reason, note, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `),
  voidMovement: db.prepare(`
    UPDATE movements
       SET voided_at = ?, voided_by = ?, void_reason = ?
     WHERE id = ? AND voided_at IS NULL
  `),
  movementById: db.prepare(`
    SELECT m.*, p.name AS product_name, p.unit,
           COALESCE(u.name, 'Usuário removido') AS user_name,
           COALESCE(vu.name, '') AS voided_by_name
    FROM movements m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN users vu ON vu.id = m.voided_by
    WHERE m.id = ?
  `),
  movementTotal: db.prepare('SELECT COUNT(*) AS total FROM movements WHERE voided_at IS NULL'),
  auditUserById: db.prepare('SELECT id, username, name FROM users WHERE id = ?'),
  insertAudit: db.prepare(`
    INSERT INTO audit_log (at, user_id, username, user_name, action, entity_type, entity_id, summary, details)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
};

const productSelect = `
  SELECT p.id, p.name, p.barcode, p.category_id, p.unit, p.min_stock, p.stock_base, p.notes,
         p.created_at, p.updated_at,
         c.name AS category_name, c.color AS category_color,
         ROUND(p.stock_base + COALESCE((SELECT SUM(CASE m.kind
                                                     WHEN 'in' THEN m.quantity
                                                     WHEN 'out' THEN -m.quantity
                                                     ELSE m.quantity END)
                     FROM movements m WHERE m.product_id = p.id AND m.voided_at IS NULL), 0), 3) AS stock,
         (SELECT MAX(m.occurred_at) FROM movements m
           WHERE m.product_id = p.id AND m.voided_at IS NULL) AS last_movement_at
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
`;

/* ------------------------------------------------------------------ */
/* Auditoria                                                            */
/* ------------------------------------------------------------------ */

function auditActor(actor) {
  const rawId = actor ? (actor.user_id ?? actor.id ?? null) : null;
  let userId = rawId === null || rawId === undefined || rawId === '' ? null : Number(rawId);
  if (!Number.isInteger(userId) || userId <= 0) userId = null;
  let username = actor && actor.username ? String(actor.username) : '';
  let name = actor && actor.name ? String(actor.name) : '';
  if (userId && (!username || !name)) {
    const row = stmt.auditUserById.get(userId);
    if (row) {
      if (!username) username = row.username;
      if (!name) name = row.name;
    }
  }
  return { userId, username, name };
}

function recordAudit(actor, { action, entityType = '', entityId = '', summary = '', details = null }) {
  const who = auditActor(actor);
  let detailsText = '';
  if (details !== null && details !== undefined) {
    detailsText = typeof details === 'string' ? details : JSON.stringify(details);
  }
  stmt.insertAudit.run(
    nowIso(),
    who.userId,
    who.username.slice(0, 120),
    who.name.slice(0, 200),
    String(action || '').slice(0, 80),
    String(entityType || '').slice(0, 60),
    String(entityId ?? '').slice(0, 120),
    String(summary || '').slice(0, 500),
    detailsText.slice(0, 4000)
  );
}

function listAudit({ limit = 100, offset = 0, action = '', q = '' } = {}) {
  const where = [];
  const params = [];
  if (action) {
    where.push('action = ?');
    params.push(String(action));
  }
  if (q) {
    const like = `%${String(q).trim().replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    where.push(`(username LIKE ? ESCAPE '\\' OR user_name LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\'
      OR details LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like, like);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = pageLimit(limit, 100, 500);
  const safeOffset = pageOffset(offset);
  const items = db.prepare(`
    SELECT id, at, user_id, username, user_name, action, entity_type, entity_id, summary, details
      FROM audit_log
      ${clause}
     ORDER BY at DESC, id DESC
     LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset);
  const total = db.prepare(`SELECT COUNT(*) AS total FROM audit_log ${clause}`).get(...params).total;
  return { items, total, limit: safeLimit, offset: safeOffset };
}

/* ------------------------------------------------------------------ */
/* Users & Sessions                                                     */
/* ------------------------------------------------------------------ */

function listUsers() {
  return stmt.listUsers.all();
}

function getUser(id) {
  const user = stmt.userById.get(toId(id, 'Usuário'));
  if (!user) throw new AppError(404, 'Usuário não encontrado.');
  return user;
}

const INITIAL_ADMIN = { username: 'admin', name: 'Administrador', role: 'admin', password: 'admin123' };

/** Cria o administrador padrão somente quando o banco ainda não tem usuários. */
function ensureInitialAdmin() {
  const total = db.prepare('SELECT COUNT(*) AS total FROM users').get().total;
  if (total > 0) return null;
  return createUser(INITIAL_ADMIN, { role: 'admin', id: 0, username: 'sistema', name: 'Sistema' });
}

function countAdmins() {
  return db.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").get().total;
}

function createUser(input, actor) {
  requireObject(input);
  if (actor.role !== 'admin' && actor.role !== 'supervisor') {
    throw new AppError(403, 'Apenas o administrador ou supervisor pode criar usuários.');
  }
  if (typeof input.username !== 'string') throw new AppError(400, 'Informe o nome de usuário.');
  const username = cleanText(input.username, 50).toLowerCase();
  if (!username) throw new AppError(400, 'Informe o nome de usuário.');
  if (!/^[a-z0-9_.-]+$/.test(username)) throw new AppError(400, 'Nome de usuário inválido. Use apenas letras, números, ponto, _ e -.');
  if (stmt.userByUsername.get(username)) throw new AppError(409, 'Este nome de usuário já existe.');

  if (typeof input.name !== 'string') throw new AppError(400, 'Informe o nome completo.');
  const name = cleanText(input.name, 80);
  if (!name) throw new AppError(400, 'Informe o nome completo.');

  // Supervisor só pode criar funcionários. Admin pode criar qualquer papel.
  let role = 'funcionario';
  if (actor.role === 'admin' && input.role !== undefined && input.role !== null && input.role !== '') {
    if (typeof input.role !== 'string' || !ROLES.includes(input.role)) {
      throw new AppError(400, 'Papel de usuário inválido.');
    }
    role = input.role;
  } else if (actor.role === 'supervisor' && input.role !== undefined && input.role !== null && input.role !== '' && input.role !== 'funcionario') {
    throw new AppError(403, 'O supervisor só pode criar contas de funcionário.');
  }

  const password = validateNewPassword(input.password, 'A senha deve ter pelo menos 4 caracteres.');
  const passwordHash = hashPassword(password);
  return transaction(() => {
    const info = stmt.insertUser.run(username, name, role, passwordHash, nowIso());
    const created = stmt.userById.get(Number(info.lastInsertRowid));
    recordAudit(actor, {
      action: 'user.create',
      entityType: 'user',
      entityId: created.id,
      summary: `Usuário criado: ${created.name} (${created.username}, ${created.role})`,
    });
    return created;
  });
}

function updateUser(id, input, actor) {
  requireObject(input);
  const user = stmt.userById.get(toId(id, 'Usuário'));
  if (!user) throw new AppError(404, 'Usuário não encontrado.');

  const actorId = actor.user_id ?? actor.id;
  // Supervisor pode editar seu próprio usuário, mas não o de outros.
  if (actor.role !== 'admin' && actorId !== user.id) {
    throw new AppError(403, 'Você só pode editar seu próprio usuário.');
  }

  const rawName = input.name === undefined ? user.name : input.name;
  if (typeof rawName !== 'string') throw new AppError(400, 'Informe o nome completo.');
  const name = cleanText(rawName, 80);
  if (!name) throw new AppError(400, 'Informe o nome completo.');

  let role = user.role;
  const roleProvided = input.role !== undefined && input.role !== null && input.role !== '';
  if (roleProvided) {
    if (typeof input.role !== 'string' || !ROLES.includes(input.role)) {
      throw new AppError(400, 'Papel de usuário inválido.');
    }
    if (actor.role !== 'admin') {
      if (input.role !== user.role) {
        throw new AppError(403, 'Apenas o administrador pode alterar o cargo.');
      }
    } else {
      role = input.role;
    }
  }
  if (user.role === 'admin' && role !== 'admin' && countAdmins() <= 1) {
    throw new AppError(400, 'É necessário manter pelo menos um administrador.');
  }

  return transaction(() => {
    stmt.updateUser.run(name, role, user.id);
    const updated = stmt.userById.get(user.id);
    recordAudit(actor, {
      action: 'user.update',
      entityType: 'user',
      entityId: user.id,
      summary: `Usuário atualizado: ${updated.name} (${updated.username})`,
      details: {
        before: { name: user.name, role: user.role },
        after: { name: updated.name, role: updated.role },
      },
    });
    return updated;
  });
}

function changePassword(id, currentPassword, newPassword, actor, currentSessionId = null) {
  const user = stmt.userById.get(toId(id, 'Usuário'));
  if (!user) throw new AppError(404, 'Usuário não encontrado.');

  const actorId = actor.user_id ?? actor.id;
  const isSelf = actorId === user.id;
  // Supervisor não pode alterar senha de outros usuários.
  if (actor.role !== 'admin' && !isSelf) {
    throw new AppError(403, 'Você só pode alterar sua própria senha.');
  }

  // Trocar a própria senha exige informar a senha atual (mesmo para admin).
  // Admin só pode trocar a senha de OUTROS sem informar a senha atual.
  if (isSelf) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw new AppError(400, 'Informe a senha atual.');
    }
    const fullUser = stmt.userByUsername.get(user.username);
    if (!fullUser || !verifyPassword(currentPassword, fullUser.password_hash)) {
      // 400 (e não 401) para não confundir com sessão expirada no cliente.
      throw new AppError(400, 'Senha atual incorreta.');
    }
  }

  const password = validateNewPassword(newPassword, 'A nova senha deve ter pelo menos 4 caracteres.');
  const passwordHash = hashPassword(password);
  return transaction(() => {
    stmt.updateUserPassword.run(passwordHash, user.id);

    // Troca de senha encerra as outras sessões daquele usuário.
    if (isSelf && currentSessionId) {
      stmt.deleteOtherUserSessions.run(user.id, currentSessionId);
    } else {
      stmt.deleteUserSessions.run(user.id);
    }

    recordAudit(actor, {
      action: 'user.password',
      entityType: 'user',
      entityId: user.id,
      summary: isSelf
        ? `Senha alterada pelo próprio usuário ${user.username}`
        : `Senha de ${user.username} redefinida pelo administrador`,
    });

    return { ok: true };
  });
}

function deleteUser(id, actor) {
  if (actor.role !== 'admin') throw new AppError(403, 'Apenas o administrador pode excluir usuários.');
  const user = stmt.userById.get(toId(id, 'Usuário'));
  if (!user) throw new AppError(404, 'Usuário não encontrado.');
  const actorId = actor.user_id ?? actor.id;
  if (user.id === actorId) throw new AppError(400, 'Você não pode excluir seu próprio usuário.');
  if (user.role === 'admin' && countAdmins() <= 1) {
    throw new AppError(400, 'É necessário manter pelo menos um administrador.');
  }

  return transaction(() => {
    stmt.deleteUserSessions.run(user.id);
    stmt.deleteUser.run(user.id);
    recordAudit(actor, {
      action: 'user.delete',
      entityType: 'user',
      entityId: user.id,
      summary: `Usuário excluído: ${user.name} (${user.username})`,
      details: { username: user.username, name: user.name, role: user.role },
    });
    return { name: user.name, username: user.username };
  });
}

function authenticate(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') {
    recordAudit(null, {
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: '',
      summary: 'Falha de login: credenciais em formato inválido',
    });
    return null;
  }
  const login = username.trim().toLowerCase().slice(0, 200);
  const user = login ? stmt.userByUsername.get(login) : null;
  // Verifica sempre um hash PBKDF2, mesmo para usuário inexistente, para que
  // o tempo de resposta não revele quais logins estão cadastrados.
  const passwordOk = verifyPassword(password, user ? user.password_hash : getDummyPasswordHash());
  if (!user || !passwordOk) {
    recordAudit(login ? { username: login } : null, {
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: login,
      summary: `Falha de login para "${cleanText(login, 50) || '?'}"`,
    });
    return null;
  }
  recordAudit(user, {
    action: 'auth.login',
    entityType: 'user',
    entityId: user.id,
    summary: `Login de ${user.name} (${user.username})`,
  });
  return user;
}

function createSession(userId) {
  const id = toId(userId, 'Usuário');
  stmt.cleanExpiredSessions.run(nowIso());
  const sessionId = generateSessionId();
  const expiresAt = sessionExpiry();
  stmt.insertSession.run(sessionId, id, expiresAt, nowIso());
  return { sessionId, expiresAt };
}

function getSession(sessionId, { cleanup = true } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  if (cleanup) stmt.cleanExpiredSessions.run(nowIso());
  const session = stmt.sessionById.get(sessionId);
  if (!session) return null;
  const expiresMs = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    stmt.deleteSession.run(sessionId);
    return null;
  }
  return session;
}

function deleteSession(sessionId) {
  if (typeof sessionId === 'string' && sessionId) stmt.deleteSession.run(sessionId);
}

function deleteUserSessions(userId) {
  stmt.deleteUserSessions.run(toId(userId, 'Usuário'));
}

/* ------------------------------------------------------------------ */
/* Categories                                                          */
/* ------------------------------------------------------------------ */

function listCategories() {
  return db.prepare(`
    SELECT c.id, c.name, c.color, c.created_at,
           (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count,
           (SELECT ROUND(COALESCE(SUM(ROUND(p.stock_base + COALESCE((SELECT SUM(CASE m.kind
                                                             WHEN 'in' THEN m.quantity
                                                             WHEN 'out' THEN -m.quantity
                                                             ELSE m.quantity END)
                                                             FROM movements m
                                                            WHERE m.product_id = p.id AND m.voided_at IS NULL), 0), 3)), 0), 3)
              FROM products p
             WHERE p.category_id = c.id) AS units
      FROM categories c
     ORDER BY c.name COLLATE NOCASE
  `).all();
}

function createCategory(input, actor) {
  requireObject(input);
  if (typeof input.name !== 'string') throw new AppError(400, 'Informe o nome da categoria.');
  const name = cleanText(input.name, 60);
  if (!name) throw new AppError(400, 'Informe o nome da categoria.');
  const nameKey = normalize(name);
  if (stmt.categoryByKey.get(nameKey)) {
    throw new AppError(409, `A categoria "${name}" já existe.`);
  }
  const color = CATEGORY_COLORS.includes(input.color) ? input.color : CATEGORY_COLORS[0];
  return transaction(() => {
    const info = stmt.insertCategory.run(name, nameKey, color, nowIso());
    const created = stmt.categoryById.get(Number(info.lastInsertRowid));
    recordAudit(actor, {
      action: 'category.create',
      entityType: 'category',
      entityId: created.id,
      summary: `Categoria criada: ${created.name}`,
    });
    return created;
  });
}

function updateCategory(id, input, actor) {
  requireObject(input);
  const category = stmt.categoryById.get(toId(id, 'Categoria'));
  if (!category) throw new AppError(404, 'Categoria não encontrada.');

  const rawName = input.name === undefined ? category.name : input.name;
  if (typeof rawName !== 'string') throw new AppError(400, 'Informe o nome da categoria.');
  const name = cleanText(rawName, 60);
  if (!name) throw new AppError(400, 'Informe o nome da categoria.');
  const nameKey = normalize(name);
  const clash = stmt.categoryByKey.get(nameKey);
  if (clash && clash.id !== category.id) {
    throw new AppError(409, `A categoria "${name}" já existe.`);
  }
  const color = CATEGORY_COLORS.includes(input.color) ? input.color : category.color;
  return transaction(() => {
    stmt.updateCategory.run(name, nameKey, color, category.id);
    const updated = stmt.categoryById.get(category.id);
    recordAudit(actor, {
      action: 'category.update',
      entityType: 'category',
      entityId: category.id,
      summary: `Categoria atualizada: ${category.name} → ${updated.name}`,
      details: {
        before: { name: category.name, color: category.color },
        after: { name: updated.name, color: updated.color },
      },
    });
    return updated;
  });
}

function deleteCategory(id, actor) {
  const category = stmt.categoryById.get(toId(id, 'Categoria'));
  if (!category) throw new AppError(404, 'Categoria não encontrada.');
  return transaction(() => {
    const linked = db.prepare('SELECT COUNT(*) AS total FROM products WHERE category_id = ?').get(category.id).total;
    stmt.deleteCategory.run(category.id);
    recordAudit(actor, {
      action: 'category.delete',
      entityType: 'category',
      entityId: category.id,
      summary: `Categoria excluída: ${category.name}`,
      details: { name: category.name, productsMoved: linked },
    });
    return { name: category.name, productsMoved: linked };
  });
}

/* ------------------------------------------------------------------ */
/* Products                                                            */
/* ------------------------------------------------------------------ */

function listProducts() {
  return db.prepare(`${productSelect} ORDER BY p.name COLLATE NOCASE`).all();
}

function getProduct(id) {
  const product = stmt.productById.get(toId(id, 'Produto'));
  if (!product) throw new AppError(404, 'Produto não encontrado.');
  return product;
}

function validateProductInput(input, existing = null) {
  requireObject(input);
  const rawName = input.name === undefined ? existing?.name : input.name;
  if (typeof rawName !== 'string') throw new AppError(400, 'Informe o nome do produto.');
  const name = cleanText(rawName, 120);
  if (!name) throw new AppError(400, 'Informe o nome do produto.');

  if (input.barcode !== undefined && input.barcode !== null && typeof input.barcode !== 'string') {
    throw new AppError(400, 'Código de barras inválido.');
  }
  const barcode = input.barcode === undefined
    ? (existing ? existing.barcode : null)
    : cleanBarcode(input.barcode);
  const barcodeKey = barcode ? normalize(barcode) : null;
  if (barcodeKey) {
    const clash = stmt.productByBarcode.get(barcodeKey);
    if (clash && clash.id !== existing?.id) {
      throw new AppError(409, `O código ${barcode} já pertence ao produto "${clash.name}".`);
    }
  }

  let categoryId = existing ? existing.category_id : null;
  if (input.categoryId !== undefined) {
    categoryId = input.categoryId === null || input.categoryId === '' ? null : toId(input.categoryId, 'Categoria');
  }
  if (categoryId !== null && !stmt.categoryById.get(categoryId)) {
    throw new AppError(400, 'A categoria escolhida não existe.');
  }

  if (input.unit !== undefined && typeof input.unit !== 'string') {
    throw new AppError(400, 'Unidade de medida inválida.');
  }
  const unit = input.unit === undefined
    ? (existing ? existing.unit : 'un')
    : input.unit.trim();
  if (!UNITS.includes(unit)) {
    throw new AppError(400, 'Unidade de medida inválida.');
  }

  // Trocar para unidade inteira só é seguro se saldo, mínimo e histórico
  // inteiros forem compatíveis; senão o produto ficaria com valores
  // fracionados que a nova unidade não aceita.
  if (existing && existing.unit !== unit && !isDecimalUnit(unit)) {
    const fractional = db.prepare(`
      SELECT 1 AS found
        FROM products p
       WHERE p.id = ?
         AND (
           ABS(p.stock_base - ROUND(p.stock_base)) > 1e-9
           OR ABS(p.min_stock - ROUND(p.min_stock)) > 1e-9
           OR EXISTS (
             SELECT 1
               FROM movements m
              WHERE m.product_id = p.id
                AND (
                  ABS(m.quantity - ROUND(m.quantity)) > 1e-9
                  OR (m.counted_quantity IS NOT NULL
                      AND ABS(m.counted_quantity - ROUND(m.counted_quantity)) > 1e-9)
                )
           )
         )
       LIMIT 1
    `).get(existing.id);
    if (fractional) {
      throw new AppError(
        400,
        'Não é possível usar uma unidade que só aceita números inteiros: o produto tem quantidades fracionadas no estoque ou no histórico.'
      );
    }
  }

  const minStock = toQuantity(
    input.minStock === undefined ? (existing ? existing.min_stock : 0) : input.minStock,
    0,
    'Estoque mínimo',
    { min: 0, decimal: isDecimalUnit(unit) }
  );

  if (input.notes !== undefined && input.notes !== null && typeof input.notes !== 'string') {
    throw new AppError(400, 'Observações inválidas.');
  }
  const notes = input.notes === undefined
    ? (existing ? existing.notes : '')
    : cleanMultiline(input.notes, 500);

  return { name, barcode, barcodeKey, categoryId, unit, minStock, notes };
}

function createProduct(input, actor) {
  requireObject(input);
  const data = validateProductInput(input);
  const initialQuantity = toQuantity(
    input.initialQuantity ?? 0,
    0,
    'Quantidade inicial',
    { min: 0, decimal: isDecimalUnit(data.unit) }
  );
  let userId = null;
  if (initialQuantity > 0) {
    const provided = input.userId !== undefined && input.userId !== null && input.userId !== '';
    userId = provided ? toId(input.userId, 'Usuário') : null;
    if (!userId && actor) {
      const actorId = actor.user_id ?? actor.id ?? null;
      if (actorId) userId = toId(actorId, 'Usuário');
    }
    if (!userId) {
      throw new AppError(400, 'Informe o usuário para registrar a entrada inicial.');
    }
    if (!stmt.auditUserById.get(userId)) {
      throw new AppError(404, 'Usuário não encontrado.');
    }
  }

  return transaction(() => {
    const timestamp = nowIso();
    const info = stmt.insertProduct.run(
      data.name, normalize(data.name), data.barcode, data.barcodeKey,
      data.categoryId, data.unit, data.minStock, data.notes, timestamp, timestamp
    );
    const id = Number(info.lastInsertRowid);
    if (initialQuantity > 0) {
      stmt.insertMovement.run(
        id, userId, 'in', initialQuantity, null, '', 'Estoque inicial', timestamp
      );
    }
    const product = getProduct(id);
    recordAudit(actor, {
      action: 'product.create',
      entityType: 'product',
      entityId: id,
      summary: `Produto criado: ${product.name} (${product.unit})`,
      details: {
        name: product.name,
        unit: product.unit,
        min_stock: product.min_stock,
        initialQuantity,
      },
    });
    return product;
  });
}

function updateProduct(id, input, actor) {
  requireObject(input);
  const existing = getProduct(id);
  const data = validateProductInput(input, existing);
  return transaction(() => {
    stmt.updateProduct.run(
      data.name, normalize(data.name), data.barcode, data.barcodeKey,
      data.categoryId, data.unit, data.minStock, data.notes, nowIso(), existing.id
    );
    const updated = getProduct(existing.id);
    recordAudit(actor, {
      action: 'product.update',
      entityType: 'product',
      entityId: existing.id,
      summary: `Produto atualizado: ${updated.name}`,
      details: {
        before: {
          name: existing.name,
          unit: existing.unit,
          min_stock: existing.min_stock,
          barcode: existing.barcode,
          category_id: existing.category_id,
          notes: existing.notes,
        },
        after: {
          name: updated.name,
          unit: updated.unit,
          min_stock: updated.min_stock,
          barcode: updated.barcode,
          category_id: updated.category_id,
          notes: updated.notes,
        },
      },
    });
    return updated;
  });
}

function deleteProduct(id, actor) {
  const product = getProduct(id);
  return transaction(() => {
    stmt.deleteProduct.run(product.id);
    recordAudit(actor, {
      action: 'product.delete',
      entityType: 'product',
      entityId: product.id,
      summary: `Produto excluído: ${product.name}`,
      details: { name: product.name, unit: product.unit, stock: product.stock },
    });
    return { name: product.name };
  });
}

/* ------------------------------------------------------------------ */
/* Movements                                                           */
/* ------------------------------------------------------------------ */

function movementWhere({ kind = '', q = '', userId = '', status = '' } = {}) {
  const where = [];
  const params = [];

  if (kind === 'in' || kind === 'out' || kind === 'adjust') {
    where.push('m.kind = ?');
    params.push(kind);
  }
  if (q) {
    const like = `%${escapeLike(normalize(q))}%`;
    where.push("(p.name_key LIKE ? ESCAPE '\\' OR p.barcode_key LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  if (userId !== '' && userId !== null && userId !== undefined) {
    where.push('m.user_id = ?');
    params.push(filterId(userId, 'Usuário do filtro'));
  }
  if (status === 'active') {
    where.push('m.voided_at IS NULL');
  } else if (status === 'voided') {
    where.push('m.voided_at IS NOT NULL');
  }

  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const MOVEMENT_SELECT = `
  SELECT m.id, m.product_id, m.user_id, m.kind, m.quantity, m.counted_quantity, m.reason,
         m.note, m.occurred_at, m.voided_at, m.voided_by, m.void_reason,
         p.name AS product_name, p.barcode, p.unit,
         COALESCE(u.name, 'Usuário removido') AS user_name,
         COALESCE(vu.name, '') AS voided_by_name
    FROM movements m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN users vu ON vu.id = m.voided_by
`;

/** Busca uma movimentação específica pelo ID, incluindo dados do produto e usuários. */
function getMovementById(id) {
  const movement = stmt.movementById.get(toId(id, 'Movimentação'));
  return movement || null;
}

function listMovements({ limit = 50, offset = 0, kind = '', q = '', userId = '', status = '' } = {}) {
  const { clause, params } = movementWhere({ kind, q, userId, status });
  const safeLimit = pageLimit(limit, 50, 200);
  const safeOffset = pageOffset(offset);

  const items = db.prepare(`
    ${MOVEMENT_SELECT}
    ${clause}
    ORDER BY m.occurred_at DESC, m.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset);

  const total = db.prepare(`
    SELECT COUNT(*) AS total
      FROM movements m
      JOIN products p ON p.id = m.product_id
      ${clause}
  `).get(...params).total;

  return { items, total, limit: safeLimit, offset: safeOffset };
}

function createMovement(input, { occurredAt = null } = {}) {
  requireObject(input);
  const productId = toId(input.productId ?? input.product_id, 'Produto');
  const userId = toId(input.userId ?? input.user_id, 'Usuário');
  const kind = input.kind === 'out' ? 'out' : input.kind === 'in' ? 'in' : null;
  if (!kind) throw new AppError(400, 'Escolha entrada ou saída.');

  const rawQuantity = input.quantity;
  if (rawQuantity === undefined || rawQuantity === null || rawQuantity === '') {
    throw new AppError(400, 'Informe a quantidade.');
  }
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw new AppError(400, 'Observação inválida.');
  }
  const note = cleanMultiline(input.note, 300);
  const timestamp = occurredAt === null || occurredAt === undefined || occurredAt === ''
    ? nowIso()
    : toIsoDate(occurredAt, 'Data da movimentação');

  return transaction(() => {
    const product = stmt.productById.get(productId);
    if (!product) throw new AppError(404, 'Produto não encontrado.');
    if (!stmt.auditUserById.get(userId)) throw new AppError(404, 'Usuário não encontrado.');

    const quantity = toQuantity(rawQuantity, 0, 'Quantidade', {
      min: 0,
      decimal: isDecimalUnit(product.unit),
    });
    if (!(quantity > 0)) throw new AppError(400, 'Informe a quantidade.');

    const stock = roundQty(stmt.productStock.get(productId).stock);
    if (kind === 'out' && quantity > stock) {
      throw new AppError(
        409,
        `Estoque insuficiente: há ${csv.quantityText(stock)} ${product.unit} de "${product.name}".`
      );
    }

    const info = stmt.insertMovement.run(
      productId, userId, kind, quantity, null, '', note, timestamp
    );
    const id = Number(info.lastInsertRowid);
    const stockAfter = roundQty(stock + (kind === 'in' ? quantity : -quantity));

    recordAudit({ user_id: userId }, {
      action: 'movement.create',
      entityType: 'movement',
      entityId: id,
      summary: `${kind === 'in' ? 'Entrada' : 'Saída'} de ${csv.quantityText(quantity)} ${product.unit} em ${product.name}`,
      details: { productId, kind, quantity, note, stockBefore: stock, stockAfter },
    });

    return {
      movement: {
        id,
        product_id: productId,
        product_name: product.name,
        unit: product.unit,
        kind,
        quantity,
        counted_quantity: null,
        reason: '',
        note,
        occurred_at: timestamp,
        voided_at: null,
        voided_by: null,
        void_reason: '',
      },
      stock: stockAfter,
    };
  });
}

/** Ajuste de inventário: registra a quantidade contada e o motivo. */
function adjustStock(input, actor) {
  requireObject(input);
  const productId = toId(input.productId ?? input.product_id, 'Produto');
  const userId = toId(
    input.userId ?? input.user_id ?? actor?.user_id ?? actor?.id,
    'Usuário'
  );
  if (typeof input.reason !== 'string') throw new AppError(400, 'Informe o motivo do ajuste.');
  const reason = cleanText(input.reason, 200);
  if (!reason) throw new AppError(400, 'Informe o motivo do ajuste.');

  const rawCounted = input.countedQuantity ?? input.counted_quantity;
  if (rawCounted === undefined || rawCounted === null || rawCounted === '') {
    throw new AppError(400, 'Informe a quantidade contada.');
  }
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw new AppError(400, 'Observação inválida.');
  }
  const note = cleanMultiline(input.note, 300);
  const timestamp = input.occurredAt === undefined || input.occurredAt === null || input.occurredAt === ''
    ? nowIso()
    : toIsoDate(input.occurredAt, 'Data do ajuste');

  return transaction(() => {
    const product = stmt.productById.get(productId);
    if (!product) throw new AppError(404, 'Produto não encontrado.');
    if (!stmt.auditUserById.get(userId)) throw new AppError(404, 'Usuário não encontrado.');

    const counted = toQuantity(rawCounted, 0, 'Quantidade contada', {
      min: 0,
      decimal: isDecimalUnit(product.unit),
    });
    const previousStock = roundQty(stmt.productStock.get(productId).stock);
    const delta = roundQty(counted - previousStock);
    let movement = null;

    if (delta !== 0) {
      const info = stmt.insertMovement.run(
        productId, userId, 'adjust', delta, counted, reason, note, timestamp
      );
      movement = {
        id: Number(info.lastInsertRowid),
        product_id: productId,
        product_name: product.name,
        unit: product.unit,
        kind: 'adjust',
        quantity: delta,
        counted_quantity: counted,
        reason,
        note,
        occurred_at: timestamp,
        voided_at: null,
        voided_by: null,
        void_reason: '',
      };
    }

    recordAudit(actor || { user_id: userId }, {
      action: 'stock.adjust',
      entityType: 'product',
      entityId: productId,
      summary: delta === 0
        ? `Contagem sem diferença em ${product.name}: ${csv.quantityText(counted)} ${product.unit} (${reason})`
        : `Ajuste de estoque em ${product.name}: ${csv.quantityText(previousStock)} → ${csv.quantityText(counted)} ${product.unit} (${csv.quantityText(delta)})`,
      details: {
        productId,
        productName: product.name,
        unit: product.unit,
        previousStock,
        countedQuantity: counted,
        delta,
        reason,
        note,
        movementId: movement ? movement.id : null,
      },
    });

    return {
      unchanged: delta === 0,
      stock: counted,
      previousStock,
      delta,
      movement,
    };
  });
}

/** Cancela uma movimentação (não apaga): mantém o histórico e registra auditoria. */
function cancelMovement(id, reason, actor) {
  if (actor && actor.role && actor.role !== 'admin' && actor.role !== 'supervisor') {
    throw new AppError(403, 'Apenas o administrador ou supervisor pode cancelar movimentações.');
  }
  return transaction(() => {
    const movement = stmt.movementById.get(toId(id, 'Movimentação'));
    if (!movement) throw new AppError(404, 'Movimentação não encontrada.');
    if (movement.voided_at) throw new AppError(409, 'Esta movimentação já foi cancelada.');

    const defaultReason = actor && actor.role === 'supervisor'
      ? 'Cancelada pelo supervisor'
      : 'Cancelada pelo administrador';
    const text = (typeof reason === 'string' ? cleanText(reason, 200) : '') || defaultReason;
    const product = stmt.productById.get(movement.product_id);
    if (!product) throw new AppError(404, 'Produto não encontrado.');

    const stock = roundQty(stmt.productStock.get(movement.product_id).stock);
    const effect = movement.kind === 'in'
      ? movement.quantity
      : movement.kind === 'out'
        ? -movement.quantity
        : movement.quantity;
    const nextStock = roundQty(stock - effect);

    if (nextStock < 0) {
      throw new AppError(
        409,
        `Não é possível cancelar: o estoque de "${product.name}" ficaria negativo.`
      );
    }

    const timestamp = nowIso();
    const actorId = actor ? (actor.user_id ?? actor.id ?? null) : null;
    const info = stmt.voidMovement.run(timestamp, actorId, text, movement.id);
    if (Number(info.changes) === 0) {
      throw new AppError(409, 'Esta movimentação já foi cancelada.');
    }

    recordAudit(actor, {
      action: 'movement.cancel',
      entityType: 'movement',
      entityId: movement.id,
      summary: `Movimentação #${movement.id} cancelada: ${movement.kind === 'adjust' ? 'Ajuste' : movement.kind === 'in' ? 'Entrada' : 'Saída'} de ${csv.quantityText(movement.quantity)} ${product.unit} em ${product.name}`,
      details: {
        movementId: movement.id,
        productId: product.id,
        productName: product.name,
        kind: movement.kind,
        quantity: movement.quantity,
        countedQuantity: movement.counted_quantity,
        reason: text,
        stockBefore: stock,
        stockAfter: nextStock,
      },
    });

    return {
      cancelled: true,
      id: movement.id,
      productId: movement.product_id,
      productName: product.name,
      kind: movement.kind,
      quantity: movement.quantity,
      unit: product.unit,
      reason: text,
      voidedAt: timestamp,
      voidedBy: actorId,
      stock: nextStock,
    };
  });
}

/** Compatibilidade: "excluir" movimentação agora significa cancelá-la. */
function deleteMovement(id, reason, actor) {
  return cancelMovement(id, reason, actor);
}

/* ------------------------------------------------------------------ */
/* Aggregates                                                          */
/* ------------------------------------------------------------------ */

function listPeople() {
  return db.prepare(`
    SELECT u.name AS person, COUNT(m.id) AS uses
      FROM users u
      LEFT JOIN movements m ON m.user_id = u.id AND m.voided_at IS NULL
     GROUP BY u.id, u.name
     ORDER BY uses DESC, u.name COLLATE NOCASE
     LIMIT 40
  `).all();
}

function getSummary(products) {
  const now = new Date();
  const todayStart = startOfLocalDay(now);
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const windowStart = new Date(todayStart);
  windowStart.setDate(windowStart.getDate() - 13);

  const windowRows = db.prepare(`
    SELECT occurred_at, kind, quantity
      FROM movements
     WHERE occurred_at >= ? AND voided_at IS NULL AND kind IN ('in', 'out')
  `).all(windowStart.toISOString());

  const days = [];
  const index = new Map();
  for (let i = 0; i < 14; i += 1) {
    const day = new Date(windowStart);
    day.setDate(day.getDate() + i);
    const key = localDateKey(day);
    const entry = { date: key, in: 0, out: 0 };
    days.push(entry);
    index.set(key, entry);
  }

  let todayIn = 0;
  let todayOut = 0;
  let yesterdayIn = 0;
  let yesterdayOut = 0;
  let todayEntries = 0;
  let todayExits = 0;
  const todayKey = localDateKey(now);
  const yesterdayKey = localDateKey(yesterdayStart);

  for (const row of windowRows) {
    const date = new Date(row.occurred_at);
    const key = localDateKey(date);
    const bucket = index.get(key);
    if (bucket) bucket[row.kind] += row.quantity;

    if (key === todayKey) {
      if (row.kind === 'in') { todayIn += row.quantity; todayEntries += 1; }
      else { todayOut += row.quantity; todayExits += 1; }
    } else if (key === yesterdayKey) {
      if (row.kind === 'in') yesterdayIn += row.quantity;
      else yesterdayOut += row.quantity;
    }
  }

  for (const day of days) {
    day.in = roundQty(day.in);
    day.out = roundQty(day.out);
  }

  const lowStock = products
    .filter((product) => product.min_stock > 0 && product.stock <= product.min_stock)
    .map((product) => ({
      id: product.id,
      name: product.name,
      barcode: product.barcode || null,
      stock: roundQty(product.stock),
      min_stock: roundQty(product.min_stock),
      deficit: roundQty(product.min_stock - product.stock),
      unit: product.unit,
      category_name: product.category_name,
      category_color: product.category_color,
    }))
    .sort((a, b) => (a.stock - a.min_stock) - (b.stock - b.min_stock) || a.name.localeCompare(b.name, 'pt-BR'));

  return {
    productCount: products.length,
    totalUnits: roundQty(products.reduce((sum, product) => sum + product.stock, 0)),
    categoryCount: db.prepare('SELECT COUNT(*) AS total FROM categories').get().total,
    movementCount: stmt.movementTotal.get().total,
    todayIn: roundQty(todayIn),
    todayOut: roundQty(todayOut),
    todayEntries,
    todayExits,
    yesterdayIn: roundQty(yesterdayIn),
    yesterdayOut: roundQty(yesterdayOut),
    lowStock,
    lowStockCount: lowStock.length,
    daily: days,
    generatedAt: now.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Relatórios e exportação CSV                                         */
/* ------------------------------------------------------------------ */

function listReplenishment() {
  return listProducts()
    .filter((product) => product.min_stock > 0 && product.stock <= product.min_stock)
    .map((product) => ({
      id: product.id,
      name: product.name,
      barcode: product.barcode || null,
      category_name: product.category_name || '',
      unit: product.unit,
      stock: roundQty(product.stock),
      min_stock: roundQty(product.min_stock),
      deficit: roundQty(product.min_stock - product.stock),
      notes: product.notes || '',
    }))
    .sort((a, b) => (b.deficit - a.deficit) || a.name.localeCompare(b.name, 'pt-BR'));
}

function exportProductsCsv() {
  const products = listProducts();
  const headers = [
    'ID', 'Produto', 'Categoria', 'Código de barras', 'Unidade',
    'Estoque atual', 'Estoque mínimo', 'Observações', 'Última movimentação',
  ];
  const rows = products.map((product) => [
    product.id,
    csv.safeText(product.name),
    csv.safeText(product.category_name || ''),
    csv.safeText(product.barcode || ''),
    product.unit,
    csv.quantityText(product.stock),
    csv.quantityText(product.min_stock),
    csv.safeText(product.notes || ''),
    csv.dateTimeBr(product.last_movement_at),
  ]);
  return csv.build(headers, rows);
}

function exportMovementsCsv(filters = {}) {
  const { clause, params } = movementWhere(filters);
  const items = db.prepare(`
    ${MOVEMENT_SELECT}
    ${clause}
    ORDER BY m.occurred_at DESC, m.id DESC
  `).all(...params);
  const kindLabel = { in: 'Entrada', out: 'Saída', adjust: 'Ajuste' };
  const headers = [
    'ID', 'Data e hora', 'Produto', 'Código de barras', 'Unidade', 'Tipo',
    'Quantidade', 'Quantidade contada', 'Motivo do ajuste', 'Observação',
    'Responsável', 'Situação', 'Cancelada em', 'Cancelada por', 'Motivo do cancelamento',
  ];
  const rows = items.map((movement) => [
    movement.id,
    csv.dateTimeBr(movement.occurred_at),
    csv.safeText(movement.product_name),
    csv.safeText(movement.barcode || ''),
    movement.unit,
    kindLabel[movement.kind] || movement.kind,
    csv.quantityText(movement.quantity),
    movement.counted_quantity === null || movement.counted_quantity === undefined
      ? ''
      : csv.quantityText(movement.counted_quantity),
    csv.safeText(movement.reason || ''),
    csv.safeText(movement.note || ''),
    csv.safeText(movement.user_name || ''),
    movement.voided_at ? 'Cancelada' : 'Ativa',
    movement.voided_at ? csv.dateTimeBr(movement.voided_at) : '',
    csv.safeText(movement.voided_by_name || ''),
    csv.safeText(movement.void_reason || ''),
  ]);
  return csv.build(headers, rows);
}

function exportReplenishmentCsv() {
  const items = listReplenishment();
  const headers = [
    'Código de barras', 'Produto', 'Categoria', 'Unidade',
    'Estoque atual', 'Estoque mínimo', 'Quantidade a repor',
  ];
  const rows = items.map((item) => [
    csv.safeText(item.barcode || ''),
    csv.safeText(item.name),
    csv.safeText(item.category_name || ''),
    item.unit,
    csv.quantityText(item.stock),
    csv.quantityText(item.min_stock),
    csv.quantityText(item.deficit),
  ]);
  return csv.build(headers, rows);
}

function exportCountSheetCsv() {
  const products = listProducts().sort((a, b) => {
    const catA = a.category_name || 'Sem categoria';
    const catB = b.category_name || 'Sem categoria';
    return catA.localeCompare(catB, 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR');
  });
  const headers = [
    'Código de barras', 'Produto', 'Categoria', 'Unidade',
    'Estoque atual', 'Quantidade contada', 'Observações',
  ];
  const rows = products.map((product) => [
    csv.safeText(product.barcode || ''),
    csv.safeText(product.name),
    csv.safeText(product.category_name || ''),
    product.unit,
    csv.quantityText(product.stock),
    '',
    '',
  ]);
  return csv.build(headers, rows);
}

function getBootstrap() {
  const products = listProducts();
  return {
    products,
    categories: listCategories(),
    people: listPeople(),
    summary: getSummary(products),
    recentMovements: listMovements({ limit: 8, status: 'active' }).items,
    serverTime: nowIso(),
    units: UNITS,
    decimalUnits: [...DECIMAL_UNITS],
    colors: CATEGORY_COLORS,
  };
}

/* ------------------------------------------------------------------ */
/* Backups e retenção do histórico                                      */
/* ------------------------------------------------------------------ */

const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const RETENTION_MONTHS = 4;
const BACKUP_FORMAT = 'estoque-backup';
const BACKUP_VERSION = 1;
const BACKUP_FILE_RE = /^(manual|auto|weekly)-\d{8}-\d{6}\.(json|db)$/;
const MAX_BACKUP_FILE_BYTES = 64 * 1024 * 1024;

fs.mkdirSync(BACKUPS_DIR, { recursive: true });

db.exec(`
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Identificador da instalação usado pela licença remota. Fica no banco local
// para que apagar o banco apague a instalação; backups não o carregam e uma
// restauração nunca altera o identificador do computador atual.
const LICENCA_META_KEY = 'licenca_instalacao_id';

function metaGet(key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function metaSet(key, value) {
  db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}

function backupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function retentionCutoff(date = new Date()) {
  const cutoff = new Date(date);
  const day = cutoff.getDate();
  cutoff.setDate(1);
  cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
  const lastDay = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate();
  cutoff.setDate(Math.min(day, lastDay));
  return cutoff;
}

const BACKUP_KEEP_WEEKS_DEFAULT = 12;

function backupKeepWeeks() {
  const raw = process.env.ESTOQUE_BACKUP_KEEP_WEEKS;
  if (raw === undefined || raw === '') return BACKUP_KEEP_WEEKS_DEFAULT;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return BACKUP_KEEP_WEEKS_DEFAULT;
  return Math.floor(value);
}

function getBackupCopyDir() {
  const value = String(process.env.ESTOQUE_BACKUP_COPY_DIR || '').trim();
  return value || null;
}

function copyBackupToExternalDir(filePath, name) {
  const dir = getBackupCopyDir();
  if (!dir) return null;

  try {
    fs.mkdirSync(dir, { recursive: true });
    const destination = path.join(dir, name);
    fs.copyFileSync(filePath, destination);
    const sourceSize = fs.statSync(filePath).size;
    const destSize = fs.statSync(destination).size;
    if (sourceSize !== destSize) {
      throw new Error('o arquivo copiado ficou com tamanho diferente do original');
    }
    metaSet('lastExternalCopyAt', nowIso());
    metaSet('lastExternalCopyName', name);
    metaSet('lastExternalCopyError', '');
    return { ok: true, dir, name, destination };
  } catch (error) {
    metaSet('lastExternalCopyAt', nowIso());
    metaSet('lastExternalCopyName', name);
    metaSet('lastExternalCopyError', error.message);
    return { ok: false, dir, name, error: error.message };
  }
}

function removeOldAutomaticFiles(dir) {
  const keepWeeks = backupKeepWeeks();
  if (keepWeeks <= 0) return [];
  const cutoff = Date.now() - keepWeeks * 7 * 24 * 60 * 60 * 1000;
  const removed = [];
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }

  for (const name of names) {
    if (!/^(auto|weekly)-\d{8}-\d{6}\.(json|db)$/.test(name)) continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
      fs.unlinkSync(full);
      removed.push(name);
    } catch {
      /* arquivo em uso ou já removido: tenta de novo na próxima vez */
    }
  }
  return removed;
}

function pruneOldAutomaticBackups() {
  const removed = removeOldAutomaticFiles(BACKUPS_DIR);
  const copyDir = getBackupCopyDir();
  if (copyDir && fs.existsSync(copyDir)) {
    for (const name of removeOldAutomaticFiles(copyDir)) {
      removed.push(`externo:${name}`);
    }
  }
  return removed;
}

/* ------------------------------------------------------------------ */
/* Formato de backup: JSON legível e restaurável                       */
/* ------------------------------------------------------------------ */

function buildSnapshot(date = new Date()) {
  const data = {
    users: db.prepare(`
      SELECT id, username, name, role, password_hash, created_at
        FROM users ORDER BY id
    `).all(),
    categories: db.prepare(`
      SELECT id, name, name_key, color, created_at
        FROM categories ORDER BY id
    `).all(),
    products: db.prepare(`
      SELECT id, name, name_key, barcode, barcode_key, category_id, unit,
             min_stock, stock_base, notes, created_at, updated_at
        FROM products ORDER BY id
    `).all(),
    movements: db.prepare(`
      SELECT id, product_id, user_id, kind, quantity, counted_quantity, reason, note,
             occurred_at, voided_at, voided_by, void_reason
        FROM movements ORDER BY id
    `).all(),
    audit: db.prepare(`
      SELECT id, at, user_id, username, user_name, action, entity_type, entity_id, summary, details
        FROM audit_log ORDER BY id
    `).all(),
    meta: db.prepare('SELECT key, value FROM meta WHERE key <> ? ORDER BY key').all(LICENCA_META_KEY),
  };

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'Estoque',
    createdAt: date.toISOString(),
    counts: {
      users: data.users.length,
      categories: data.categories.length,
      products: data.products.length,
      movements: data.movements.length,
      audit: data.audit.length,
    },
    data,
  };
}

function writeSnapshotFile(filePath, snapshot) {
  const text = `${JSON.stringify(snapshot, null, 2)}\n`;
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tempPath, text, 'utf8');
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* ignora */ }
    throw error;
  }
}

function backupText(value, label, { max = 2000, allowEmpty = false } = {}) {
  if (value === null || value === undefined) {
    if (allowEmpty) return '';
    throw new AppError(400, `Backup inválido: ${label} vazio.`);
  }
  if (typeof value !== 'string') throw new AppError(400, `Backup inválido: ${label} inválido.`);
  if (!allowEmpty && !value.trim()) throw new AppError(400, `Backup inválido: ${label} vazio.`);
  if (value.length > max) throw new AppError(400, `Backup inválido: ${label} grande demais.`);
  return value;
}

function backupInt(value, label, { nullable = false, min = null, max = null, fallback = null } = {}) {
  if (value === null || value === undefined || value === '') {
    if (fallback !== null) return fallback;
    if (nullable) return null;
    throw new AppError(400, `Backup inválido: ${label} não informado.`);
  }
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) number = Number(value.trim());
  else number = NaN;
  if (
    !Number.isSafeInteger(number)
    || (min !== null && number < min)
    || (max !== null && number > max)
  ) {
    throw new AppError(400, `Backup inválido: ${label} inválido.`);
  }
  return number;
}

/** Quantidade de backup: aceita até 3 casas decimais (compatível com inteiros antigos). */
function backupQty(value, label, { nullable = false, min = null, max = null, fallback = null } = {}) {
  if (value === null || value === undefined || value === '') {
    if (fallback !== null) return fallback;
    if (nullable) return null;
    throw new AppError(400, `Backup inválido: ${label} não informado.`);
  }
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) number = Number(value.trim());
  else number = NaN;
  if (!Number.isFinite(number)) throw new AppError(400, `Backup inválido: ${label} inválido.`);
  const rounded = roundQty(number);
  if (Math.abs(rounded - number) > 1e-6) {
    throw new AppError(400, `Backup inválido: ${label} inválido.`);
  }
  if (min !== null && rounded < min) throw new AppError(400, `Backup inválido: ${label} inválido.`);
  if (max !== null && rounded > max) throw new AppError(400, `Backup inválido: ${label} inválido.`);
  return rounded;
}

function backupDate(value, label, { nullable = false, defaultNow = false } = {}) {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) {
    if (nullable) return null;
    if (defaultNow) return nowIso();
    throw new AppError(400, `Backup inválido: ${label} não informada.`);
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError(400, `Backup inválido: ${label} inválida.`);
  }
  const date = new Date(typeof value === 'string' ? value.trim() : value);
  if (!Number.isFinite(date.getTime())) {
    throw new AppError(400, `Backup inválido: ${label} inválida.`);
  }
  return date.toISOString();
}

/** Valida e normaliza um snapshot JSON, gerando uma cópia segura para aplicar. */
function normalizeSnapshot(raw, sourceFormat = 'json') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'O arquivo não é um backup válido do Estoque.');
  }
  if (raw.format !== BACKUP_FORMAT) {
    throw new AppError(400, 'O arquivo não é um backup do sistema Estoque.');
  }
  let version = NaN;
  if (typeof raw.version === 'number') version = raw.version;
  else if (typeof raw.version === 'string' && /^[1-9]\d*$/.test(raw.version.trim())) version = Number(raw.version.trim());
  if (!Number.isInteger(version) || version < 1) {
    throw new AppError(400, 'Backup inválido: versão desconhecida.');
  }
  if (version > BACKUP_VERSION) {
    throw new AppError(400, 'Este backup foi criado por uma versão mais nova do sistema e não pode ser restaurado aqui.');
  }
  const data = raw.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new AppError(400, 'Backup inválido: dados ausentes.');
  }
  const arrays = {};
  for (const key of ['users', 'categories', 'products', 'movements', 'meta']) {
    if (!Array.isArray(data[key])) throw new AppError(400, `Backup inválido: seção ${key} ausente.`);
    arrays[key] = data[key];
  }
  if (data.audit !== undefined && !Array.isArray(data.audit)) {
    throw new AppError(400, 'Backup inválido: seção audit inválida.');
  }
  arrays.audit = Array.isArray(data.audit) ? data.audit : [];

  const createdAt = backupDate(raw.createdAt, 'data de criação do backup', { defaultNow: true });
  const seen = {
    users: new Set(),
    categories: new Set(),
    products: new Set(),
    movements: new Set(),
    audit: new Set(),
  };
  const uniqueId = (section, value, label) => {
    const id = backupInt(value, label, { min: 1 });
    if (seen[section].has(id)) throw new AppError(400, `Backup inválido: ${label} duplicado.`);
    seen[section].add(id);
    return id;
  };
  const isRow = (row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row);

  const usernames = new Set();
  const users = arrays.users.map((row, index) => {
    const label = `usuário #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválido.`);
    const role = ROLES.includes(row.role) ? row.role : null;
    if (!role) throw new AppError(400, `Backup inválido: papel do ${label} inválido.`);
    const passwordHash = backupText(row.password_hash, `senha do ${label}`, { max: 512 });
    if (!parsePasswordHash(passwordHash)) {
      throw new AppError(400, `Backup inválido: senha do ${label} inválida.`);
    }
    const username = cleanText(backupText(row.username, `login do ${label}`, { max: 120 }), 120).toLowerCase();
    if (!username) throw new AppError(400, `Backup inválido: login do ${label} vazio.`);
    if (usernames.has(username)) throw new AppError(400, `Backup inválido: login de usuário duplicado (${username}).`);
    usernames.add(username);
    const name = cleanText(backupText(row.name, `nome do ${label}`, { max: 200 }), 200);
    if (!name) throw new AppError(400, `Backup inválido: nome do ${label} vazio.`);
    return {
      id: uniqueId('users', row.id, `id do ${label}`),
      username,
      name,
      role,
      password_hash: passwordHash,
      created_at: backupDate(row.created_at, `data do ${label}`, { defaultNow: true }),
    };
  });
  if (!users.length) throw new AppError(400, 'Backup inválido: não há usuários.');
  if (!users.some((user) => user.role === 'admin')) {
    throw new AppError(400, 'Backup inválido: é necessário pelo menos um usuário administrador.');
  }
  const userIds = new Set(users.map((user) => user.id));

  const categoryKeys = new Set();
  const categories = arrays.categories.map((row, index) => {
    const label = `categoria #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválida.`);
    const name = cleanText(backupText(row.name, `nome da ${label}`, { max: 200 }), 200);
    if (!name) throw new AppError(400, `Backup inválido: nome da ${label} vazio.`);
    const nameKey = normalize(name);
    if (categoryKeys.has(nameKey)) {
      throw new AppError(400, `Backup inválido: categoria duplicada (${name}).`);
    }
    categoryKeys.add(nameKey);
    const rawColor = row.color === undefined || row.color === null || row.color === '' ? CATEGORY_COLORS[0] : row.color;
    const color = typeof rawColor === 'string' && CATEGORY_COLORS.includes(rawColor) ? rawColor : CATEGORY_COLORS[0];
    return {
      id: uniqueId('categories', row.id, `id da ${label}`),
      name,
      name_key: nameKey,
      color,
      created_at: backupDate(row.created_at, `data da ${label}`, { defaultNow: true }),
    };
  });
  const categoryIds = new Set(categories.map((category) => category.id));

  const barcodeKeys = new Set();
  const products = arrays.products.map((row, index) => {
    const label = `produto #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválido.`);
    const name = cleanText(backupText(row.name, `nome do ${label}`, { max: 200 }), 200);
    if (!name) throw new AppError(400, `Backup inválido: nome do ${label} vazio.`);
    let barcode = null;
    if (row.barcode !== null && row.barcode !== undefined && row.barcode !== '') {
      barcode = cleanBarcode(backupText(row.barcode, `código de barras do ${label}`, { max: 100 }));
      if (!barcode) barcode = null;
    }
    const barcodeKey = barcode ? normalize(barcode) : null;
    if (barcodeKey) {
      if (barcodeKeys.has(barcodeKey)) {
        throw new AppError(400, `Backup inválido: código de barras duplicado no ${label}.`);
      }
      barcodeKeys.add(barcodeKey);
    }
    const categoryId = backupInt(row.category_id, `categoria do ${label}`, { nullable: true, min: 1 });
    if (categoryId !== null && !categoryIds.has(categoryId)) {
      throw new AppError(400, `Backup inválido: categoria do ${label} não existe.`);
    }
    const rawUnit = row.unit === undefined || row.unit === null || row.unit === '' ? 'un' : row.unit;
    if (typeof rawUnit !== 'string' || !UNITS.includes(rawUnit.trim())) {
      throw new AppError(400, `Backup inválido: unidade do ${label} inválida.`);
    }
    const unit = rawUnit.trim();
    const decimal = isDecimalUnit(unit);
    const minStock = backupQty(row.min_stock, `estoque mínimo do ${label}`, { min: 0, max: 1000000000, fallback: 0 });
    if (!decimal && !Number.isInteger(minStock)) {
      throw new AppError(400, `Backup inválido: estoque mínimo do ${label} inválido para a unidade ${unit}.`);
    }
    const stockBase = backupQty(row.stock_base, `base de saldo do ${label}`, { min: -1000000000, max: 1000000000, fallback: 0 });
    if (!decimal && !Number.isInteger(stockBase)) {
      throw new AppError(400, `Backup inválido: base de saldo do ${label} inválida para a unidade ${unit}.`);
    }
    return {
      id: uniqueId('products', row.id, `id do ${label}`),
      name,
      name_key: normalize(name),
      barcode,
      barcode_key: barcodeKey,
      category_id: categoryId,
      unit,
      min_stock: minStock,
      stock_base: stockBase,
      notes: backupText(row.notes, `observações do ${label}`, { max: 100000, allowEmpty: true }),
      created_at: backupDate(row.created_at, `data do ${label}`, { defaultNow: true }),
      updated_at: backupDate(row.updated_at, `atualização do ${label}`, { defaultNow: true }),
    };
  });
  const productIds = new Set(products.map((product) => product.id));
  const productUnits = new Map(products.map((product) => [product.id, product.unit]));

  const movements = arrays.movements.map((row, index) => {
    const label = `movimentação #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválida.`);
    const kind = row.kind === 'in' || row.kind === 'out' || row.kind === 'adjust' ? row.kind : null;
    if (!kind) throw new AppError(400, `Backup inválido: tipo da ${label} inválido.`);
    const quantity = backupQty(row.quantity, `quantidade da ${label}`, {
      min: -1000000000,
      max: 1000000000,
    });
    if (kind === 'adjust' ? quantity === 0 : quantity <= 0) {
      throw new AppError(400, `Backup inválido: quantidade da ${label} inválida.`);
    }
    const productId = backupInt(row.product_id, `produto da ${label}`, { min: 1 });
    if (!productIds.has(productId)) {
      throw new AppError(400, `Backup inválido: produto da ${label} não existe.`);
    }
    const productUnit = productUnits.get(productId);
    const decimal = isDecimalUnit(productUnit);
    if (!decimal && !Number.isInteger(quantity)) {
      throw new AppError(400, `Backup inválido: quantidade da ${label} inválida para a unidade ${productUnit}.`);
    }
    const countedQuantity = backupQty(row.counted_quantity, `quantidade contada da ${label}`, {
      nullable: true, min: 0, max: 1000000000,
    });
    if (countedQuantity !== null && !decimal && !Number.isInteger(countedQuantity)) {
      throw new AppError(400, `Backup inválido: quantidade contada da ${label} inválida para a unidade ${productUnit}.`);
    }
    const userId = backupInt(row.user_id, `usuário da ${label}`, { nullable: true, min: 1 });
    if (userId !== null && !userIds.has(userId)) {
      throw new AppError(400, `Backup inválido: usuário da ${label} não existe.`);
    }
    const voidedBy = backupInt(row.voided_by, `cancelado por da ${label}`, { nullable: true, min: 1 });
    if (voidedBy !== null && !userIds.has(voidedBy)) {
      throw new AppError(400, `Backup inválido: cancelado por da ${label} não existe.`);
    }
    return {
      id: uniqueId('movements', row.id, `id da ${label}`),
      product_id: productId,
      user_id: userId,
      kind,
      quantity,
      counted_quantity: countedQuantity,
      reason: backupText(row.reason, `motivo da ${label}`, { max: 100000, allowEmpty: true }),
      note: backupText(row.note, `observação da ${label}`, { max: 100000, allowEmpty: true }),
      occurred_at: backupDate(row.occurred_at, `data da ${label}`),
      voided_at: backupDate(row.voided_at, `cancelamento da ${label}`, { nullable: true }),
      voided_by: voidedBy,
      void_reason: backupText(row.void_reason, `motivo do cancelamento #${index + 1}`, { max: 100000, allowEmpty: true }),
    };
  });

  const meta = [];
  const metaKeys = new Set();
  arrays.meta.forEach((row, index) => {
    const label = `configuração #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválida.`);
    const key = backupText(row.key, `chave da ${label}`, { max: 200 });
    if (key === LICENCA_META_KEY) return;
    if (metaKeys.has(key)) throw new AppError(400, `Backup inválido: ${label} duplicada (${key}).`);
    metaKeys.add(key);
    let value;
    if (row.value === null || row.value === undefined) value = '';
    else if (typeof row.value === 'string') value = row.value;
    else if (typeof row.value === 'number' && Number.isFinite(row.value)) value = String(row.value);
    else throw new AppError(400, `Backup inválido: valor da ${label} inválido.`);
    if (value.length > 4000) throw new AppError(400, `Backup inválido: valor da ${label} grande demais.`);
    meta.push({ key, value });
  });

  const audit = arrays.audit.map((row, index) => {
    const label = `auditoria #${index + 1}`;
    if (!isRow(row)) throw new AppError(400, `Backup inválido: ${label} inválida.`);
    let entityId = '';
    if (row.entity_id !== null && row.entity_id !== undefined) {
      if (typeof row.entity_id === 'string') entityId = row.entity_id;
      else if (typeof row.entity_id === 'number' && Number.isFinite(row.entity_id)) entityId = String(row.entity_id);
      else throw new AppError(400, `Backup inválido: id da entidade da ${label} inválido.`);
    }
    return {
      id: uniqueId('audit', row.id, `id da ${label}`),
      at: backupDate(row.at, `data da ${label}`, { defaultNow: true }),
      user_id: backupInt(row.user_id, `usuário da ${label}`, { nullable: true, min: 1 }),
      username: backupText(row.username, `login da ${label}`, { max: 120, allowEmpty: true }),
      user_name: backupText(row.user_name, `nome da ${label}`, { max: 200, allowEmpty: true }),
      action: backupText(row.action, `ação da ${label}`, { max: 80 }),
      entity_type: backupText(row.entity_type, `entidade da ${label}`, { max: 60, allowEmpty: true }),
      entity_id: entityId.slice(0, 120),
      summary: backupText(row.summary, `resumo da ${label}`, { max: 500, allowEmpty: true }),
      details: backupText(row.details, `detalhes da ${label}`, { max: 100000, allowEmpty: true }),
    };
  });

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'Estoque',
    createdAt,
    counts: {
      users: users.length,
      categories: categories.length,
      products: products.length,
      movements: movements.length,
      audit: audit.length,
    },
    data: { users, categories, products, movements, audit, meta },
    sourceFormat,
  };
}

function readSqliteBackup(filePath) {
  let source = null;
  try {
    source = new DatabaseSync(filePath, { readOnly: true });
    const integrity = source.prepare('PRAGMA integrity_check').all();
    const firstValue = integrity.length === 1 ? Object.values(integrity[0])[0] : '';
    if (String(firstValue).toLowerCase() !== 'ok') {
      throw new AppError(400, 'O backup está corrompido (falhou na verificação de integridade).');
    }
    const tables = new Set(
      source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    );
    for (const required of ['users', 'categories', 'products', 'movements']) {
      if (!tables.has(required)) {
        throw new AppError(400, `O arquivo não parece ser um backup do Estoque (falta a tabela ${required}).`);
      }
    }
    const columnsOf = (table) => new Set(
      source.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name)
    );
    const productColumns = columnsOf('products');
    const hasStockBase = productColumns.has('stock_base');
    const hasMeta = tables.has('meta');
    const movementColumns = columnsOf('movements');
    const hasCounted = movementColumns.has('counted_quantity');
    const hasReason = movementColumns.has('reason');
    const hasVoidedAt = movementColumns.has('voided_at');
    const hasVoidedBy = movementColumns.has('voided_by');
    const hasVoidReason = movementColumns.has('void_reason');
    const hasAudit = tables.has('audit_log');

    const data = {
      users: source.prepare('SELECT * FROM users ORDER BY id').all().map((row) => ({
        id: row.id,
        username: row.username,
        name: row.name,
        role: row.role,
        password_hash: row.password_hash,
        created_at: row.created_at,
      })),
      categories: source.prepare('SELECT * FROM categories ORDER BY id').all().map((row) => ({
        id: row.id,
        name: row.name,
        name_key: row.name_key,
        color: row.color ?? '#2f6b4f',
        created_at: row.created_at,
      })),
      products: source.prepare('SELECT * FROM products ORDER BY id').all().map((row) => ({
        id: row.id,
        name: row.name,
        name_key: row.name_key,
        barcode: row.barcode ?? null,
        barcode_key: row.barcode_key ?? null,
        category_id: row.category_id ?? null,
        unit: row.unit,
        min_stock: row.min_stock,
        stock_base: hasStockBase ? (row.stock_base ?? 0) : 0,
        notes: row.notes ?? '',
        created_at: row.created_at,
        updated_at: row.updated_at,
      })),
      movements: source.prepare('SELECT * FROM movements ORDER BY id').all().map((row) => ({
        id: row.id,
        product_id: row.product_id,
        user_id: row.user_id ?? null,
        kind: row.kind,
        quantity: row.quantity,
        counted_quantity: hasCounted ? (row.counted_quantity ?? null) : null,
        reason: hasReason ? (row.reason ?? '') : '',
        note: row.note ?? '',
        occurred_at: row.occurred_at,
        voided_at: hasVoidedAt ? (row.voided_at ?? null) : null,
        voided_by: hasVoidedBy ? (row.voided_by ?? null) : null,
        void_reason: hasVoidReason ? (row.void_reason ?? '') : '',
      })),
      audit: hasAudit
        ? source.prepare(`
            SELECT id, at, user_id, username, user_name, action, entity_type, entity_id, summary, details
              FROM audit_log ORDER BY id
          `).all().map((row) => ({
            id: row.id,
            at: row.at,
            user_id: row.user_id ?? null,
            username: row.username ?? '',
            user_name: row.user_name ?? '',
            action: row.action,
            entity_type: row.entity_type ?? '',
            entity_id: row.entity_id === null || row.entity_id === undefined ? '' : String(row.entity_id),
            summary: row.summary ?? '',
            details: row.details ?? '',
          }))
        : [],
      meta: hasMeta
        ? source.prepare('SELECT key, value FROM meta WHERE key <> ? ORDER BY key').all(LICENCA_META_KEY).map((row) => ({
          key: row.key,
          value: row.value,
        }))
        : [],
    };

    const stat = fs.statSync(filePath);
    return normalizeSnapshot({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: stat.mtime.toISOString(),
      data,
    }, 'sqlite');
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, 'O arquivo não é um backup válido do Estoque.');
  } finally {
    if (source) {
      try { source.close(); } catch { /* ignora */ }
    }
  }
}

function readSnapshotFile(filePath) {
  if (!fs.existsSync(filePath)) throw new AppError(404, 'Backup não encontrado.');
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new AppError(400, 'O caminho do backup não é um arquivo.');
  if (stat.size === 0) throw new AppError(400, 'O arquivo de backup está vazio.');
  if (stat.size > MAX_BACKUP_FILE_BYTES) throw new AppError(413, 'Arquivo de backup grande demais.');

  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.equals(Buffer.from('SQLite format 3\0', 'latin1'))) {
    return readSqliteBackup(filePath);
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new AppError(400, 'O arquivo não é um backup válido do Estoque (JSON inválido).');
  }
  return normalizeSnapshot(raw, 'json');
}

function applySnapshot(snapshot) {
  const data = snapshot.data;
  const currentInstallId = metaGet(LICENCA_META_KEY);
  try {
    return transaction(() => {
      db.exec(`
        DELETE FROM sessions;
        DELETE FROM audit_log;
        DELETE FROM movements;
        DELETE FROM products;
        DELETE FROM categories;
        DELETE FROM users;
        DELETE FROM meta;
      `);
      try {
        db.exec("DELETE FROM sqlite_sequence WHERE name IN ('users', 'categories', 'products', 'movements', 'audit_log')");
      } catch {
        /* sqlite_sequence só existe quando há AUTOINCREMENT */
      }

      const insertUser = db.prepare(`
        INSERT INTO users (id, username, name, role, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const row of data.users) {
        insertUser.run(row.id, row.username, row.name, row.role, row.password_hash, row.created_at);
      }

      const insertCategory = db.prepare(`
        INSERT INTO categories (id, name, name_key, color, created_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const row of data.categories) {
        insertCategory.run(row.id, row.name, row.name_key, row.color, row.created_at);
      }

      const insertProduct = db.prepare(`
        INSERT INTO products (id, name, name_key, barcode, barcode_key, category_id, unit,
                              min_stock, stock_base, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of data.products) {
        insertProduct.run(
          row.id, row.name, row.name_key, row.barcode, row.barcode_key, row.category_id,
          row.unit, row.min_stock, row.stock_base, row.notes, row.created_at, row.updated_at
        );
      }

      const insertMovement = db.prepare(`
        INSERT INTO movements (
          id, product_id, user_id, kind, quantity, counted_quantity, reason, note,
          occurred_at, voided_at, voided_by, void_reason
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of data.movements) {
        insertMovement.run(
          row.id, row.product_id, row.user_id, row.kind, row.quantity,
          row.counted_quantity ?? null, row.reason ?? '', row.note ?? '', row.occurred_at,
          row.voided_at ?? null, row.voided_by ?? null, row.void_reason ?? ''
        );
      }

      const insertAudit = db.prepare(`
        INSERT INTO audit_log (id, at, user_id, username, user_name, action, entity_type, entity_id, summary, details)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of data.audit || []) {
        insertAudit.run(
          row.id, row.at, row.user_id ?? null, row.username ?? '', row.user_name ?? '',
          row.action, row.entity_type ?? '', row.entity_id ?? '', row.summary ?? '', row.details ?? ''
        );
      }

      const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
      for (const row of data.meta) {
        if (row.key === LICENCA_META_KEY) continue;
        insertMeta.run(row.key, row.value);
      }
      if (currentInstallId) {
        insertMeta.run(LICENCA_META_KEY, currentInstallId);
      }

      const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
      if (fkErrors.length) {
        throw new AppError(400, 'O backup contém referências inválidas entre usuários, produtos ou movimentações.');
      }

      return { ...snapshot.counts };
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, 'Os dados do backup são inválidos ou estão em conflito e não puderam ser restaurados.');
  }
}

function createSafetySnapshot() {
  const stamp = backupTimestamp();
  let name = `estoque-antes-restauracao-${stamp}.json`;
  let target = path.join(DATA_DIR, name);
  let counter = 1;
  while (fs.existsSync(target)) {
    name = `estoque-antes-restauracao-${stamp}-${counter}.json`;
    target = path.join(DATA_DIR, name);
    counter += 1;
  }
  const snapshot = buildSnapshot();
  writeSnapshotFile(target, snapshot);
  const stat = fs.statSync(target);
  return { name, path: target, size: stat.size, createdAt: snapshot.createdAt };
}

function restoreSnapshotInternal(snapshot, { safety = true, actor = null } = {}) {
  const safetyBackup = safety ? createSafetySnapshot() : null;
  const restored = applySnapshot(snapshot);
  metaSet('lastRestoreAt', nowIso());
  recordAudit(actor, {
    action: 'backup.restore',
    entityType: 'backup',
    entityId: snapshot.createdAt || '',
    summary: `Backup restaurado (${snapshot.sourceFormat || 'json'}) com ${snapshot.counts.products} produtos e ${snapshot.counts.movements} movimentações`,
    details: {
      source: snapshot.sourceFormat || 'json',
      createdAt: snapshot.createdAt,
      counts: snapshot.counts,
      safetyBackup: safetyBackup ? safetyBackup.name : null,
    },
  });
  return {
    ok: true,
    restored,
    safetyBackup,
    source: {
      format: snapshot.sourceFormat,
      createdAt: snapshot.createdAt,
      counts: snapshot.counts,
    },
  };
}

/** Inspeciona um backup JSON ou SQLite legado sem alterar nada. */
function inspectBackupFile(filePath) {
  const snapshot = readSnapshotFile(filePath);
  return {
    format: snapshot.sourceFormat,
    version: snapshot.version,
    createdAt: snapshot.createdAt,
    counts: { ...snapshot.counts },
  };
}

/** Restaura um backup JSON (novo) ou SQLite (legado) a partir de um arquivo. */
function restoreBackupFile(filePath, options = {}) {
  const snapshot = readSnapshotFile(filePath);
  return restoreSnapshotInternal(snapshot, options);
}

/** Restaura um snapshot recebido diretamente como objeto JSON. */
function restoreSnapshotObject(raw, options = {}) {
  const snapshot = normalizeSnapshot(raw, 'json');
  return restoreSnapshotInternal(snapshot, options);
}

/** Restaura um arquivo enviado pelo navegador (JSON ou SQLite legado). */
function restoreUploadedBackup(buffer, fileName = '', options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError(400, 'Arquivo de backup vazio.');
  }
  if (buffer.length > MAX_BACKUP_FILE_BYTES) {
    throw new AppError(413, 'Arquivo de backup grande demais.');
  }
  const tempPath = path.join(DATA_DIR, `.restore-upload-${crypto.randomBytes(8).toString('hex')}.tmp`);
  fs.writeFileSync(tempPath, buffer);
  try {
    const snapshot = readSnapshotFile(tempPath);
    const result = restoreSnapshotInternal(snapshot, options);
    return {
      ...result,
      source: {
        ...result.source,
        fileName: cleanText(fileName, 120) || null,
      },
    };
  } finally {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* ignora */ }
  }
}

/**
 * Cria um snapshot JSON legível do banco inteiro (usuários, categorias,
 * produtos com saldo e movimentações) em data/backups/.
 * Se ESTOQUE_BACKUP_COPY_DIR estiver definido, copia o arquivo para lá
 * (pasta de rede, pendrive, outro computador etc.).
 */
function createBackupFile(kind = 'manual', date = new Date()) {
  if (!['manual', 'auto', 'weekly'].includes(kind)) kind = 'manual';
  let stampDate = date instanceof Date && Number.isFinite(date.getTime()) ? new Date(date.getTime()) : new Date();
  let name = `${kind}-${backupTimestamp(stampDate)}.json`;
  let target = path.join(BACKUPS_DIR, name);
  // Dois backups do mesmo tipo no mesmo segundo não podem se sobrescrever:
  // avança o carimbo em segundos até encontrar um nome livre.
  let guard = 0;
  while (fs.existsSync(target)) {
    guard += 1;
    if (guard > 86400) throw new AppError(500, 'Não foi possível gerar um nome único para o backup.');
    stampDate = new Date(stampDate.getTime() + 1000);
    name = `${kind}-${backupTimestamp(stampDate)}.json`;
    target = path.join(BACKUPS_DIR, name);
  }
  const snapshot = buildSnapshot(stampDate);
  writeSnapshotFile(target, snapshot);
  const stat = fs.statSync(target);
  const externalCopy = copyBackupToExternalDir(target, name);
  const pruned = pruneOldAutomaticBackups();
  return { name, size: stat.size, createdAt: stampDate.toISOString(), kind, format: 'json', externalCopy, pruned };
}

function localDateKeyToUtcMs(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Gera no máximo um backup semanal: cria quando ainda não há registro ou
 * quando passaram 7 dias desde o último backup semanal (data local).
 * A verificação roda ao iniciar o servidor e de hora em hora.
 */
function runWeeklyBackupIfNeeded(date = new Date()) {
  if (process.env.ESTOQUE_BACKUP_WEEKLY === '0') {
    return { created: false, disabled: true };
  }
  const today = localDateKey(date);
  const lastDate = metaGet('lastWeeklyBackupDate');
  const todayMs = localDateKeyToUtcMs(today);
  const lastMs = localDateKeyToUtcMs(lastDate);
  if (lastMs !== null && todayMs !== null) {
    const elapsedDays = Math.floor((todayMs - lastMs) / (24 * 60 * 60 * 1000));
    if (elapsedDays < 0) {
      // Relógio voltou para trás: não cria backups repetidos a cada hora.
      return { created: false, disabled: false, reason: 'clock-rollback' };
    }
    if (elapsedDays < 7) {
      return { created: false, disabled: false, reason: 'already-done' };
    }
  }

  const backup = createBackupFile('weekly', date);
  metaSet('lastWeeklyBackupDate', today);
  metaSet('lastWeeklyBackupAt', date.toISOString());
  return { created: true, disabled: false, backup };
}

function getBackupStatus() {
  const backups = listBackups();
  const latest = backups[0] || null;
  const lastExternalCopyAt = metaGet('lastExternalCopyAt');
  const lastExternalCopyError = metaGet('lastExternalCopyError') || '';
  return {
    weeklyEnabled: process.env.ESTOQUE_BACKUP_WEEKLY !== '0',
    lastWeeklyBackupDate: metaGet('lastWeeklyBackupDate'),
    lastWeeklyBackupAt: metaGet('lastWeeklyBackupAt'),
    keepWeeks: backupKeepWeeks(),
    lastBackup: latest
      ? { name: latest.name, createdAt: latest.createdAt, kind: latest.kind, size: latest.size, format: latest.format }
      : null,
    copyDir: getBackupCopyDir(),
    lastExternalCopyAt,
    lastExternalCopyName: metaGet('lastExternalCopyName'),
    lastExternalCopyOk: lastExternalCopyAt ? !lastExternalCopyError : null,
    lastExternalCopyError: lastExternalCopyError || null,
  };
}

function listBackups() {
  let names;
  try {
    names = fs.readdirSync(BACKUPS_DIR);
  } catch {
    return [];
  }
  const items = [];
  for (const name of names) {
    if (!BACKUP_FILE_RE.test(name)) continue;
    try {
      const stat = fs.statSync(path.join(BACKUPS_DIR, name));
      if (!stat.isFile()) continue;
      const kind = name.startsWith('auto-')
        ? 'auto'
        : name.startsWith('weekly-')
          ? 'weekly'
          : 'manual';
      const format = name.endsWith('.json') ? 'json' : 'sqlite';
      items.push({ name, size: stat.size, createdAt: stat.mtime.toISOString(), kind, format });
    } catch {
      /* arquivo removido durante a listagem: ignora */
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
}

function resolveBackupPath(name) {
  const base = path.basename(String(name || ''));
  if (!BACKUP_FILE_RE.test(base)) {
    throw new AppError(400, 'Nome de backup inválido.');
  }
  const full = path.join(BACKUPS_DIR, base);
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new AppError(404, 'Backup não encontrado.');
  }
  if (!stat.isFile()) throw new AppError(404, 'Backup não encontrado.');
  return { name: base, full };
}

function deleteBackupFile(name) {
  const { name: base, full } = resolveBackupPath(name);
  try {
    fs.unlinkSync(full);
  } catch (error) {
    if (error.code === 'ENOENT') throw new AppError(404, 'Backup não encontrado.');
    throw error;
  }
  return { name: base };
}

function getRetentionInfo() {
  const cutoff = retentionCutoff();
  const total = db.prepare('SELECT COUNT(*) AS total FROM movements').get().total;
  const expired = db.prepare('SELECT COUNT(*) AS total FROM movements WHERE occurred_at < ?')
    .get(cutoff.toISOString()).total;
  const oldest = db.prepare('SELECT MIN(occurred_at) AS at FROM movements').get().at;
  return {
    months: RETENTION_MONTHS,
    cutoff: cutoff.toISOString(),
    lastCleanupAt: metaGet('lastCleanupAt'),
    total,
    expired,
    oldest,
  };
}

/**
 * Remove do histórico as movimentações com mais de RETENTION_MONTHS meses.
 * Antes de apagar, cria um backup automático para que nada se perca.
 */
function runRetention() {
  const cutoff = retentionCutoff();
  const cutoffIso = cutoff.toISOString();
  const expired = db.prepare('SELECT COUNT(*) AS total FROM movements WHERE occurred_at < ?')
    .get(cutoffIso).total;

  if (expired === 0) {
    metaSet('lastCleanupAt', nowIso());
    return { purged: 0, backup: null };
  }

  const backup = createBackupFile('auto');

  // Antes de remover o histórico antigo, transfere o efeito líquido dessas
  // movimentações para a base de saldo de cada produto. Assim o estoque
  // atual permanece exatamente o mesmo.
  const purged = transaction(() => {
    const nets = db.prepare(`
      SELECT product_id,
             SUM(CASE
                   WHEN voided_at IS NOT NULL THEN 0
                   WHEN kind = 'in' THEN quantity
                   WHEN kind = 'out' THEN -quantity
                   ELSE quantity
                 END) AS net
        FROM movements
       WHERE occurred_at < ?
       GROUP BY product_id
    `).all(cutoffIso);
    const addToBase = db.prepare('UPDATE products SET stock_base = ROUND(stock_base + ?, 3) WHERE id = ?');
    for (const row of nets) {
      addToBase.run(roundQty(row.net), row.product_id);
    }
    const info = db.prepare('DELETE FROM movements WHERE occurred_at < ?').run(cutoffIso);
    return Number(info.changes);
  });

  metaSet('lastCleanupAt', nowIso());
  return { purged, backup };
}

let isClosed = false;

function close() {
  if (isClosed) return;
  isClosed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* banco pode já estar fechado ou em uso */
  }
  try {
    db.close();
  } catch {
    /* ignora fechamento duplicado */
  }
}

module.exports = {
  AppError,
  DB_PATH,
  UNITS,
  DECIMAL_UNITS,
  CATEGORY_COLORS,
  normalize,
  isDecimalUnit,
  roundQty,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  getMovementById,
  listMovements,
  createMovement,
  adjustStock,
  cancelMovement,
  deleteMovement,
  listReplenishment,
  exportProductsCsv,
  exportMovementsCsv,
  exportReplenishmentCsv,
  exportCountSheetCsv,
  getBootstrap,
  listPeople,
  listUsers,
  getUser,
  ensureInitialAdmin,
  createUser,
  updateUser,
  changePassword,
  deleteUser,
  authenticate,
  createSession,
  getSession,
  deleteSession,
  deleteUserSessions,
  listAudit,
  recordAudit,
  BACKUPS_DIR,
  RETENTION_MONTHS,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  createBackupFile,
  listBackups,
  deleteBackupFile,
  resolveBackupPath,
  inspectBackupFile,
  restoreBackupFile,
  restoreSnapshotObject,
  restoreUploadedBackup,
  getRetentionInfo,
  runRetention,
  runWeeklyBackupIfNeeded,
  getBackupStatus,
  backupKeepWeeks,
  LICENCA_META_KEY,
  metaGet,
  metaSet,
  close,
};

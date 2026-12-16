'use strict';

/* Log em arquivo com rotação simples. O console continua recebendo a mesma
   saída de antes; o arquivo guarda data/hora e nível para diagnóstico quando
   o servidor roda em segundo plano (Agendador de Tarefas). */

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

const DATA_DIR = process.env.ESTOQUE_DATA_DIR || path.join(__dirname, '..', 'data');
const LOG_DIR = process.env.ESTOQUE_LOG_DIR || path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'estoque.log');
const ARCHIVES = 4;

function maxBytes() {
  const value = Number(process.env.ESTOQUE_LOG_MAX_BYTES);
  if (Number.isFinite(value) && value >= 64 * 1024) return Math.floor(value);
  return 2 * 1024 * 1024;
}

try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
} catch {
  /* se não for possível criar a pasta, o log em arquivo é ignorado */
}

function rotateIfNeeded() {
  if (!fs.existsSync(LOG_FILE)) return;
  const size = fs.statSync(LOG_FILE).size;
  if (size < maxBytes()) return;

  const oldest = `${LOG_FILE}.${ARCHIVES}`;
  if (fs.existsSync(oldest)) fs.rmSync(oldest, { force: true });
  for (let index = ARCHIVES - 1; index >= 1; index -= 1) {
    const from = `${LOG_FILE}.${index}`;
    const to = `${LOG_FILE}.${index + 1}`;
    if (fs.existsSync(from)) fs.renameSync(from, to);
  }
  fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
}

function write(level, args) {
  if (level === 'ERROR') console.error(...args);
  else if (level === 'WARN') console.warn(...args);
  else console.log(...args);

  try {
    rotateIfNeeded();
    const text = util.format(...args);
    const line = `[${new Date().toISOString()}] [${level}] ${text}\n`;
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    /* nunca derruba o servidor por falha de log */
  }
}

module.exports = {
  LOG_DIR,
  LOG_FILE,
  info: (...args) => write('INFO', args),
  warn: (...args) => write('WARN', args),
  error: (...args) => write('ERROR', args),
};

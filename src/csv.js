'use strict';

/* Geração de CSV no padrão amigável ao Excel em português:
   UTF-8 com BOM, separador ponto e vírgula, quebra de linha CRLF e
   quantidades com vírgula decimal. Textos digitados por usuários recebem
   proteção contra interpretação de fórmulas pelo Excel. */

function quantityText(value) {
  const number = Math.round((Number(value) || 0) * 1000) / 1000;
  let text = number.toFixed(3);
  text = text.replace(/0+$/, '').replace(/\.$/, '');
  if (text === '-0') text = '0';
  return text.replace('.', ',');
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dateTimeBr(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Protege textos contra fórmulas do Excel/Calc (CSV injection). */
function safeText(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return text;
}

function escapeCell(value) {
  const text = String(value ?? '');
  if (/[";\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function build(headers, rows) {
  const lines = [headers.map(escapeCell).join(';')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

module.exports = {
  quantityText,
  dateTimeBr,
  safeText,
  escapeCell,
  build,
};

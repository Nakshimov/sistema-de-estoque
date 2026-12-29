'use strict';

import { fmt, num, localDateKey } from './core.js';

export function renderChart(container, daily) {
  if (!container) return;

  const hasData = daily.some((day) => day.in > 0 || day.out > 0);
  if (!hasData) {
    container.innerHTML = '<div class="chart-empty">Sem movimentações nos últimos 14 dias. Registre uma entrada ou saída para ver o gráfico.</div>';
    return;
  }

  const width = Math.max(300, Math.floor(container.clientWidth || 720));
  const height = width < 480 ? 172 : 200;
  const left = 34;
  const right = 5;
  const top = 14;
  const bottom = 28;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;

  const rawMax = Math.max(...daily.map((day) => Math.max(day.in, day.out)));
  const max = Math.max(4, Math.ceil(rawMax / 4) * 4);
  const band = plotWidth / daily.length;
  const barWidth = Math.max(3, Math.min(9, band / 3.2));
  const showEvery = band < 34 ? 2 : 1;
  const todayKey = localDateKey(new Date());

  const parts = [
    `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Entradas e saídas por dia nos últimos 14 dias">`,
  ];

  for (let index = 0; index <= 4; index += 1) {
    const value = (max / 4) * index;
    const y = top + plotHeight - (value / max) * plotHeight;
    parts.push(
      `<line class="chart-grid-line" x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" ${index === 0 ? '' : 'stroke-dasharray="2 4"'} />`
    );
    parts.push(
      `<text class="chart-axis-label" x="${left - 8}" y="${y + 3.2}" text-anchor="end">${num(value)}</text>`
    );
  }

  daily.forEach((day, index) => {
    const center = left + band * index + band / 2;
    const inHeight = (day.in / max) * plotHeight;
    const outHeight = (day.out / max) * plotHeight;
    const date = new Date(`${day.date}T12:00:00`);
    const dataValida = Number.isFinite(date.getTime());
    const isToday = day.date === todayKey;
    const showLabel = (isToday || index % showEvery === 0) && dataValida;
    const label = showLabel ? String(date.getDate()).padStart(2, '0') : '';

    const dayTitle = `${dataValida ? fmt.dateShort.format(date) : '—'} · ${num(day.in)} entradas · ${num(day.out)} saídas`;
    parts.push(`<g class="chart-day${isToday ? ' is-today' : ''}">`);
    parts.push(`<title>${dayTitle}</title>`);
    parts.push(
      `<rect class="chart-hit" x="${left + band * index}" y="${top}" width="${band}" height="${plotHeight}" />`
    );
    parts.push(
      `<rect class="chart-bar" x="${(center - barWidth - 1).toFixed(1)}" y="${(top + plotHeight - inHeight).toFixed(1)}" width="${barWidth}" height="${inHeight.toFixed(1)}" rx="2" fill="var(--green)" />`
    );
    parts.push(
      `<rect class="chart-bar" x="${(center + 1).toFixed(1)}" y="${(top + plotHeight - outHeight).toFixed(1)}" width="${barWidth}" height="${outHeight.toFixed(1)}" rx="2" fill="var(--red)" />`
    );
    if (label) {
      parts.push(
        `<text class="chart-day-label" x="${center.toFixed(1)}" y="${height - 8}">${label}</text>`
      );
    }
    if (isToday) {
      parts.push(
        `<circle class="chart-today-dot" cx="${center.toFixed(1)}" cy="${height - 3}" r="1.6" />`
      );
    }
    parts.push('</g>');
  });

  parts.push('</svg>');
  container.innerHTML = parts.join('');
}

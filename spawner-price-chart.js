import sharp from 'sharp';

export const chartRanges = { '24h': 86400000, '7d': 604800000, '30d': 2592000000 };
const colors = {
  skeleton: '#e5e7eb', creeper: '#65d66e', pig: '#f48fb1', spider: '#f04b59',
  'iron-golem': '#d6ad83', 'zombified-piglin': '#ee927e', blaze: '#f6c453',
  cow: '#b59a83', zombie: '#74ad70',
};
const extraColors = ['#7dd3fc', '#c4b5fd', '#f9a8d4', '#fbbf24'];
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const compact = n => {
  for (const [v, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (n >= v) return '$' + Number((n / v).toFixed(1)) + suffix;
  }
  return '$' + Math.round(n);
};

// Each series contains recorded changes and the current price. The old price
// on the first change establishes the starting value for the selected range.
export function priceSeries(types, audit, side, start, now) {
  return types.map(t => {
    const changes = audit.filter(a => a.key === t.key && a.side.toLowerCase() === side && a.changed_at >= start && a.changed_at <= now)
      .sort((a, b) => a.changed_at - b.changed_at || a.id - b.id);
    const current = side === 'buy' ? t.quick_buy : t.quick_sell;
    const points = [{ time: start, price: changes[0]?.old_price ?? current }];
    for (const change of changes) {
      points.push({ time: change.changed_at, price: change.old_price }, { time: change.changed_at, price: change.new_price });
    }
    points.push({ time: now, price: current });
    return { key: t.key, name: t.name, points, changes: changes.length };
  });
}

export async function renderPriceChart(series, range, side, now = Date.now()) {
  const requestedStart = now - chartRanges[range];
  const first = Math.min(now, ...series.map(s => s.points[0]?.time ?? now));
  const start = Math.min(now - 1, Math.max(requestedStart, first));
  const width = 720, plotLeft = 80, right = 690, top = 56, bottom = 244;
  const values = series.flatMap(s => s.points.map(p => p.price));
  const min = Math.min(...values), high = Math.max(...values, 1);
  const padding = Math.max((high - min) * .08, high * .015, 1);
  const low = Math.max(0, min - padding), ceiling = high + padding;
  const y = v => bottom - (v - low) / (ceiling - low) * (bottom - top);
  const x = t => plotLeft + (t - start) / (now - start) * (right - plotLeft);
  const label = (x, y, text, size = 12, fill = '#aeb4bf', anchor = 'start', weight = 400) =>
    `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${escape(text)}</text>`;
  const height = Math.max(340, 290 + Math.ceil(series.length / 3) * 19);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 720 ${height}" font-family="Arial, sans-serif">
  <rect width="720" height="${height}" rx="12" fill="#242529"/>`;
  svg += label(22, 29, 'All spawners · ' + (side === 'buy' ? 'Buy' : 'Sell') + ' prices', 19, '#f2f3f5', 'start', 700);
  svg += label(690, 28, range + ' · per spawner', 13, '#aeb4bf', 'end');
  for (let i = 0; i <= 4; i++) {
    const value = low + (ceiling - low) * i / 4, pos = y(value);
    svg += `<path d="M ${plotLeft} ${pos} H ${right}" stroke="#414349" stroke-width="1"/>`;
    svg += label(plotLeft - 10, pos + 4, compact(value), 12, '#aeb4bf', 'end');
  }
  for (let i = 0; i <= 4; i++) {
    const time = start + (now - start) * i / 4, pos = x(time);
    const date = new Date(time);
    const tick = new Intl.DateTimeFormat('en-GB', range === '24h' || now - start < 86400000
      ? { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }
      : { day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' }).format(date);
    svg += `<path d="M ${pos} ${top} V ${bottom}" stroke="#36383e" stroke-width="1"/>`;
    svg += label(pos, bottom + 19, tick, 11, '#aeb4bf', 'middle');
  }
  series.forEach((s, index) => {
    const color = colors[s.key] ?? extraColors[index % extraColors.length];
    const path = s.points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.time).toFixed(2)} ${y(p.price).toFixed(2)}`).join(' ');
    const last = s.points.at(-1);
    svg += `<path d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/><circle cx="${x(last.time)}" cy="${y(last.price)}" r="3.5" fill="${color}"/>`;
    const lx = 24 + (index % 3) * 230, ly = 294 + Math.floor(index / 3) * 19;
    svg += `<circle cx="${lx + 4}" cy="${ly - 4}" r="4" fill="${color}"/>` + label(lx + 14, ly, s.name.replace(/ Spawner$/i, ''), 12, '#e3e5e8');
  });
  if (!series.some(s => s.changes)) svg += label(690, 280, 'No recorded price changes in this range', 11, '#aeb4bf', 'end');
  svg += '</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

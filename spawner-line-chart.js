import sharp from 'sharp';

const colors = { skeleton: '#e5e7eb', creeper: '#65d66e', pig: '#f48fb1', spider: '#f04b59',
  'iron-golem': '#d6ad83', 'zombified-piglin': '#ee927e', blaze: '#f6c453', cow: '#b59a83', zombie: '#74ad70' };
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const money = n => {
  for (const [v, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (Math.abs(n) >= v) return '$' + Number((n / v).toFixed(2)) + suffix;
  }
  return '$' + Math.round(n);
};

// Keep observations at their actual times and carry the last known price forward.
export function observedPrices(type, audit, samples, side, start, now) {
  const events = samples.filter(s => s.key === type.key && s.side === side)
    .map(s => ({ time: s.sampled_at, price: s.price, order: 0 }));
  for (const a of audit.filter(a => a.key === type.key && a.side.toLowerCase() === side)) {
    events.push({ time: a.changed_at, price: a.old_price, order: 1 },
      { time: a.changed_at, price: a.new_price, order: 2 });
  }
  const current = side === 'buy' ? type.quick_buy : type.quick_sell;
  events.push({ time: now, price: current, order: 3 });
  events.sort((a, b) => a.time - b.time || a.order - b.order);
  const prior = events.filter(e => e.time <= start).at(-1);
  const points = prior ? [{ time: start, price: prior.price }] : [];
  for (const e of events) {
    if (e.time <= start || e.time > now) continue;
    if (!points.length || points.at(-1).price !== e.price) points.push({ time: e.time, price: e.price });
  }
  if (points.length && points.at(-1).time < now) points.push({ time: now, price: current });
  return points;
}

// Preview data never enters the price tables or trade calculations.
export function samplePreviewPrices(type, side, start, now) {
  const base = side === 'buy' ? type.quick_buy : type.quick_sell;
  const changes = [0, .018, -.012, .008, -.025, -.01, .022, .006, .035, .012, .025, 0];
  return changes.map((change, i) => ({
    time: start + (now - start) * i / (changes.length - 1),
    price: Math.max(1, Math.round(base * (1 + change))),
  }));
}

function niceStep(value) {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  const ratio = value / power;
  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * power;
}

export async function renderSpawnerLineChart(type, points, side, range, start, now) {
  const color = colors[type.key] ?? '#54c9ef';
  const left = 24, right = 610, top = 32, bottom = 274;
  // Zoom to the observed period when the requested range predates the data.
  const firstTime = points[0]?.time ?? now;
  const axisStart = firstTime < now ? Math.max(start, firstTime) : start;
  const partial = axisStart > start;
  const values = points.map(p => p.price);
  const min = Math.min(...values), max = Math.max(...values);
  const padding = Math.max((max - min) * .12, max * .015, 1);
  const step = niceStep((max - min + padding * 2) / 4);
  const low = Math.max(0, Math.floor((min - padding) / step) * step);
  const high = Math.max(low + step * 2, Math.ceil((max + padding) / step) * step);
  const x = t => left + (t - axisStart) / Math.max(1, now - axisStart) * (right - left);
  const y = p => bottom - (p - low) / (high - low) * (bottom - top);
  const label = (x, y, text, anchor = 'start', fill = '#b7bdc8', size = 14, weight = 400) =>
    '<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" fill="' + fill +
    '" font-size="' + size + '" font-weight="' + weight + '">' + escape(text) + '</text>';
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="318" font-family="Arial,sans-serif">' +
    '<rect x="1" y="1" width="718" height="316" rx="12" fill="#202226" stroke="#42454b" stroke-width="2"/>';
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4, pos = y(value);
    svg += '<path d="M ' + left + ' ' + pos + ' H ' + right + '" stroke="#3b3e44"/>';
    svg += label(right + 8, pos + 5, money(value));
  }
  if (partial) svg += label(left, 19, 'Available history', 'start', '#b7bdc8', 12);
  const date = new Intl.DateTimeFormat('en-GB', range === '24h' || now - axisStart < 86400000
    ? { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }
    : { day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' });
  for (let i = 0; i <= 4; i++) {
    const time = axisStart + (now - axisStart) * i / 4;
    svg += label(x(time), 299, i === 4 ? 'Now' : date.format(new Date(time)), i === 0 ? 'start' : i === 4 ? 'end' : 'middle', '#b7bdc8', 13);
  }
  // Connect recorded prices with a continuous line.
  let path = '';
  points.forEach((p, i) => {
    path += i ? ' L ' + x(p.time).toFixed(2) + ' ' + y(p.price).toFixed(2)
      : 'M ' + x(p.time).toFixed(2) + ' ' + y(p.price).toFixed(2);
  });
  if (path) svg += '<path d="' + path + '" fill="none" stroke="' + color + '" stroke-width="3" stroke-linejoin="round"/>';
  const last = points.at(-1);
  if (last && points.length === 1) {
    const pos = y(last.price);
    svg += '<path d="M ' + left + ' ' + pos + ' H ' + right + '" stroke="' + color +
      '" stroke-width="2" stroke-dasharray="5 6" opacity=".65"/>';
  }
  if (last) {
    const cy = y(last.price), badgeY = Math.max(8, Math.min(bottom - 28, cy - 14));
    svg += '<circle cx="' + right + '" cy="' + cy + '" r="5" fill="' + color + '"/>';
    svg += '<rect x="' + (right - 100) + '" y="' + badgeY + '" width="91" height="27" rx="5" fill="' + color + '"/>';
    svg += label(right - 54, badgeY + 19, money(last.price), 'middle', '#202226', 15, 700);
  }
  if (points.length < 2 || points.every(p => p.time === now)) {
    svg += label(34, 45, 'Collecting price history', 'start', '#b7bdc8', 14);
  }
  svg += '</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

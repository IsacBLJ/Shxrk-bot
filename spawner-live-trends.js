const markers = { skeleton: '⚪', creeper: '🟢', pig: '🩷', spider: '🔴', blaze: '🟡',
  'iron-golem': '🟤', 'zombified-piglin': '🟠', cow: '🟣', zombie: '🟩' };
const levels = '▁▂▃▄▅▆▇█';
const shortPrice = n => {
  for (const [v, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (n >= v) return '$' + Number((n / v).toFixed(2)) + suffix;
  }
  return '$' + Math.round(n);
};

// Each row uses its own vertical scale. Missing observations remain blank.
export function livePriceTrends(types, audit, samples, side, start, now, slots = 18) {
  return types.map(t => {
    const events = samples.filter(s => s.key === t.key && s.side === side)
      .map(s => ({ time: s.sampled_at, price: s.price, order: 0 }));
    for (const a of audit.filter(a => a.key === t.key && a.side.toLowerCase() === side)) {
      events.push({ time: a.changed_at, price: a.old_price, order: 1 },
        { time: a.changed_at, price: a.new_price, order: 2 });
    }
    const current = side === 'buy' ? t.quick_buy : t.quick_sell;
    events.push({ time: now, price: current, order: 3 });
    events.sort((a, b) => a.time - b.time || a.order - b.order);
    const points = [];
    let cursor = 0, known;
    for (let i = 0; i < slots; i++) {
      const time = start + (now - start) * i / (slots - 1);
      while (cursor < events.length && events[cursor].time <= time) known = events[cursor++].price;
      points.push(known);
    }
    const knownPoints = points.filter(Number.isFinite);
    const min = Math.min(...knownPoints), max = Math.max(...knownPoints);
    const spark = points.map(p => !Number.isFinite(p) ? '·' : max === min ? '─'
      : levels[Math.round((p - min) / (max - min) * (levels.length - 1))]).join('');
    return { key: t.key, name: t.name.replace(/ Spawner$/i, ''), spark, current,
      marker: markers[t.key] ?? '🔵' };
  });
}

export function formatLivePriceTrends(trends, side, range, now) {
  const rows = trends.map(t => `${t.marker} **${t.name}** · \`${t.spark}\` · **${shortPrice(t.current)}**`);
  return `### ${side === 'buy' ? 'Buy' : 'Sell'} price trends · ${range}\n` +
    (rows.join('\n') || 'No spawners available.') +
    `\n-# Each line has its own scale · · = no data · Updated <t:${Math.floor(now / 1000)}:R>`;
}

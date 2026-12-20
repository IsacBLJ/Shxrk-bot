export function parseShortDuration(value, maxMs) {
  const match = /^(\d+)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|d|days?|w|weeks?)$/i.exec((value ?? '').trim());
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const multiplier = /^(s|sec|secs|seconds?)$/.test(unit) ? 1000
    : /^(m|min|mins|minutes?)$/.test(unit) ? 60_000
      : /^(h|hrs?|hours?)$/.test(unit) ? 3_600_000
        : /^(d|days?)$/.test(unit) ? 86_400_000 : 604_800_000;
  const ms = Number(match[1]) * multiplier;
  return Number.isSafeInteger(ms) && ms > 0 && ms <= maxMs ? ms : null;
}

export function scheduleAt(timestamp, callback) {
  let timer;
  let cancelled = false;
  function arm() {
    if (cancelled) return;
    const remaining = timestamp - Date.now();
    timer = setTimeout(() => {
      if (timestamp > Date.now()) arm();
      else if (!cancelled) callback();
    }, Math.min(Math.max(0, remaining), 2_147_000_000));
    timer.unref?.();
  }
  arm();
  return () => { cancelled = true; clearTimeout(timer); };
}

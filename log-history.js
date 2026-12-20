import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('log-history.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS log_scans (
  scan_key TEXT PRIMARY KEY, newest_id TEXT, before_id TEXT, complete INTEGER NOT NULL DEFAULT 0
)`);
const active = new Map();

export async function scanLogHistory(guild, channelId, namespace, consume) {
  const key = `${namespace}:${guild.id}:${channelId}`;
  if (active.has(key)) return active.get(key);
  const task = (async () => {
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.messages || channel.guildId !== guild.id) throw new Error('Log channel unavailable');
    let state = db.prepare('SELECT * FROM log_scans WHERE scan_key = ?').get(key);
    const save = (newest, before, complete) => db.prepare(`INSERT INTO log_scans VALUES (?,?,?,?)
      ON CONFLICT(scan_key) DO UPDATE SET newest_id=excluded.newest_id, before_id=excluded.before_id, complete=excluded.complete`)
      .run(key, newest, before, complete ? 1 : 0);
    if (!state?.complete) {
      let newest = state?.newest_id ?? null;
      let before = state?.before_id ?? null;
      for (;;) {
        const messages = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
        if (!newest) newest = messages.first()?.id ?? null;
        for (const message of messages.values()) consume(message);
        before = messages.last()?.id ?? before;
        const complete = messages.size < 100;
        save(newest, before, complete);
        if (complete) return;
      }
    }
    const boundary = state.newest_id ? BigInt(state.newest_id) : 0n;
    let newest = state.newest_id;
    let before;
    for (;;) {
      const messages = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
      if (!before && messages.first()) newest = messages.first().id;
      for (const message of messages.values()) if (BigInt(message.id) > boundary) consume(message);
      const last = messages.last();
      if (messages.size < 100 || !last || BigInt(last.id) <= boundary) break;
      before = last.id;
    }
    save(newest, null, true);
  })();
  active.set(key, task);
  try { return await task; } finally { active.delete(key); }
}

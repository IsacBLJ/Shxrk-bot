import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

let database;
export const XP_PER_SHORT_MESSAGE = 5;
export const XP_PER_LONG_MESSAGE = 15;
export const XP_COOLDOWN_MS = 15_000;

function countsDatabase() {
  if (!database) {
    database = new DatabaseSync(fileURLToPath(new URL('./message-counts.sqlite', import.meta.url)));
    database.exec(`CREATE TABLE IF NOT EXISTS message_counts (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    )`);
    database.exec(`CREATE TABLE IF NOT EXISTS message_xp (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      xp INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    )`);
    database.exec(`CREATE TABLE IF NOT EXISTS message_reaction_xp_awards (
      guild_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      awarded_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, message_id, user_id)
    )`);
    database.exec(`CREATE TABLE IF NOT EXISTS message_xp_cooldowns (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      last_awarded_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    )`);
    database.exec(`CREATE TABLE IF NOT EXISTS message_voice_time (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      seconds INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    )`);
  }
  return database;
}

export function countMessage(guildId, userId) {
  countsDatabase().prepare(`INSERT INTO message_counts VALUES (?, ?, 1)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET count = count + 1`).run(guildId, userId);
}

export function messageXpForContent(content) {
  const letterCount = String(content ?? '').match(/\p{L}/gu)?.length ?? 0;
  return letterCount >= 4 ? XP_PER_LONG_MESSAGE : XP_PER_SHORT_MESSAGE;
}

function awardXpInsideTransaction(database, guildId, userId, amount, now) {
  const cooldown = database.prepare(`SELECT last_awarded_at FROM message_xp_cooldowns
    WHERE guild_id = ? AND user_id = ?`).get(guildId, userId);
  if (cooldown && now - cooldown.last_awarded_at < XP_COOLDOWN_MS) return null;
  database.prepare(`INSERT INTO message_xp_cooldowns (guild_id, user_id, last_awarded_at)
    VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET last_awarded_at = excluded.last_awarded_at`)
    .run(guildId, userId, now);
  return database.prepare(`INSERT INTO message_xp VALUES (?, ?, ?)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = xp + excluded.xp
    RETURNING xp`).get(guildId, userId, amount).xp;
}

export function awardXpWithCooldown(guildId, userId, amount) {
  if (!guildId || !userId || !Number.isInteger(amount) || amount <= 0) return null;
  const database = countsDatabase();
  database.exec('BEGIN IMMEDIATE');
  try {
    const totalXp = awardXpInsideTransaction(database, guildId, userId, amount, Date.now());
    database.exec('COMMIT');
    return totalXp;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function addReactionXpOnce(guildId, userId, messageId, amount) {
  if (!guildId || !userId || !messageId || !Number.isInteger(amount) || amount <= 0) return null;
  const database = countsDatabase();
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = database.prepare(`INSERT OR IGNORE INTO message_reaction_xp_awards
      (guild_id, message_id, user_id, awarded_at) VALUES (?, ?, ?, ?)`)
      .run(guildId, messageId, userId, Date.now());
    if (result.changes === 0) {
      database.exec('COMMIT');
      return null;
    }
    const totalXp = awardXpInsideTransaction(database, guildId, userId, amount, Date.now());
    database.exec('COMMIT');
    return totalXp;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function getMessageCount(guildId, userId) {
  return countsDatabase().prepare('SELECT count FROM message_counts WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId)?.count ?? 0;
}

export function addVoiceTimeSeconds(guildId, userId, seconds) {
  if (!guildId || !userId || !Number.isInteger(seconds) || seconds <= 0) return;
  countsDatabase().prepare(`INSERT INTO message_voice_time VALUES (?, ?, ?)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET seconds = seconds + excluded.seconds`)
    .run(guildId, userId, seconds);
}

export function getVoiceTimeSeconds(guildId, userId) {
  return countsDatabase().prepare('SELECT seconds FROM message_voice_time WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId)?.seconds ?? 0;
}

export function getMessageXp(guildId, userId) {
  return countsDatabase().prepare('SELECT xp FROM message_xp WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId)?.xp ?? 0;
}

export function setMessageXp(guildId, userId, xp) {
  if (!guildId || !userId || !Number.isSafeInteger(xp) || xp < 0) return false;
  const db = countsDatabase();
  if (xp === 0) db.prepare('DELETE FROM message_xp WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
  else db.prepare(`INSERT INTO message_xp (guild_id, user_id, xp) VALUES (?, ?, ?)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp`).run(guildId, userId, xp);
  return true;
}

export function clearUserActivityData(guildId, userId) {
  const db = countsDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['message_counts', 'message_xp', 'message_reaction_xp_awards', 'message_xp_cooldowns', 'message_voice_time']) {
      db.prepare(`DELETE FROM ${table} WHERE guild_id = ? AND user_id = ?`).run(guildId, userId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function clearGuildActivityData(guildId) {
  const db = countsDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['message_counts', 'message_xp', 'message_reaction_xp_awards', 'message_xp_cooldowns', 'message_voice_time']) {
      db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(guildId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getActivityLeaderboardRows(guildId, metric) {
  const tableByMetric = { level: ['message_xp', 'xp'], messages: ['message_counts', 'count'], voice: ['message_voice_time', 'seconds'] };
  const [table, column] = tableByMetric[metric] ?? [];
  if (!table) return [];
  return countsDatabase().prepare(`SELECT user_id, ${column} AS score FROM ${table} WHERE guild_id = ? AND ${column} > 0`)
    .all(guildId);
}

export function getXpRank(guildId, userId, xp) {
  if (xp === 0) return null;
  return countsDatabase().prepare(`SELECT COUNT(*) + 1 AS rank FROM message_xp
    WHERE guild_id = ? AND (xp > ? OR (xp = ? AND user_id < ?))`)
    .get(guildId, xp, xp, userId).rank;
}

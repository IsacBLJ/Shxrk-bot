import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const levelUpCosts = Array.from({ length: 100 }, (_, level) =>
  5 * level ** 2 + 50 * level + 100);
const defaultActivityRoles = [
  { level: 5, id: '1576281568299716919' },
  { level: 10, id: '1528909390005145741' },
  { level: 20, id: '1528909421575667753' },
  { level: 30, id: '1528913270839181372' },
  { level: 40, id: '1528913501081309379' },
  { level: 50, id: '1528912491537760387' },
  { level: 60, id: '1528913363525173269' },
  { level: 80, id: '1528913421553111230' },
  { level: 100, id: '1576282042168254695' },
];
let database;

function roleDatabase() {
  if (!database) {
    database = new DatabaseSync(fileURLToPath(new URL('./activity-roles.sqlite', import.meta.url)));
    database.exec(`CREATE TABLE IF NOT EXISTS activity_role_rewards (
      guild_id TEXT NOT NULL,
      level INTEGER NOT NULL,
      role_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, level),
      UNIQUE (guild_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS activity_role_guilds (
      guild_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS activity_level_channels (
      guild_id TEXT NOT NULL,
      channel_type TEXT NOT NULL CHECK (channel_type IN ('commands', 'levels')),
      channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_type)
    );
    CREATE TABLE IF NOT EXISTS activity_xp_blacklist (
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS activity_voice_channels (
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS activity_log_channels (
      guild_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS moderation_log_channels (
      guild_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS moderation_message_snapshots (
      message_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      channel_id TEXT,
      channel_name TEXT,
      author_json TEXT NOT NULL,
      content TEXT,
      observed_at INTEGER NOT NULL
    );`);
  }
  return database;
}

function ensureGuildRewards(guildId) {
  const db = roleDatabase();
  if (db.prepare('SELECT 1 FROM activity_role_guilds WHERE guild_id = ?').get(guildId)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare('INSERT OR IGNORE INTO activity_role_rewards (guild_id, level, role_id) VALUES (?, ?, ?)');
    for (const reward of defaultActivityRoles) insert.run(guildId, reward.level, reward.id);
    db.prepare('INSERT OR IGNORE INTO activity_role_guilds (guild_id) VALUES (?)').run(guildId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getActivityRoleLevels() {
  return defaultActivityRoles.map(({ level }) => level);
}

export function getActivityRoleRewards(guildId) {
  ensureGuildRewards(guildId);
  return roleDatabase().prepare('SELECT level, role_id FROM activity_role_rewards WHERE guild_id = ? ORDER BY level')
    .all(guildId);
}

export function setActivityRoleReward(guildId, level, roleId) {
  ensureGuildRewards(guildId);
  if (!getActivityRoleLevels().includes(level)) return false;
  const existing = roleDatabase().prepare('SELECT level FROM activity_role_rewards WHERE guild_id = ? AND role_id = ?')
    .get(guildId, roleId);
  if (existing && existing.level !== level) return false;
  roleDatabase().prepare(`INSERT INTO activity_role_rewards (guild_id, level, role_id) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, level) DO UPDATE SET role_id = excluded.role_id`).run(guildId, level, roleId);
  return true;
}

export function clearActivityRoleReward(guildId, level) {
  ensureGuildRewards(guildId);
  return roleDatabase().prepare('DELETE FROM activity_role_rewards WHERE guild_id = ? AND level = ?')
    .run(guildId, level).changes > 0;
}

export function getActivityChannels(guildId) {
  const rows = roleDatabase().prepare('SELECT channel_type, channel_id FROM activity_level_channels WHERE guild_id = ?')
    .all(guildId);
  return Object.fromEntries(rows.map(({ channel_type: type, channel_id: channelId }) => [type, channelId]));
}

export function setActivityChannel(guildId, type, channelId) {
  if (!['commands', 'levels'].includes(type)) return false;
  if (channelId === null) {
    roleDatabase().prepare('DELETE FROM activity_level_channels WHERE guild_id = ? AND channel_type = ?')
      .run(guildId, type);
    return true;
  }
  roleDatabase().prepare(`INSERT INTO activity_level_channels (guild_id, channel_type, channel_id)
    VALUES (?, ?, ?) ON CONFLICT(guild_id, channel_type) DO UPDATE SET channel_id = excluded.channel_id`)
    .run(guildId, type, channelId);
  return true;
}

export function getActivityXpBlacklist(guildId) {
  return roleDatabase().prepare('SELECT channel_id FROM activity_xp_blacklist WHERE guild_id = ? ORDER BY channel_id')
    .all(guildId).map(({ channel_id: channelId }) => channelId);
}

export function setActivityXpBlacklist(guildId, channelIds) {
  const uniqueIds = [...new Set(channelIds)];
  if (uniqueIds.length > 10 || uniqueIds.some((id) => typeof id !== 'string' || !/^\d{17,20}$/.test(id))) return false;
  const db = roleDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM activity_xp_blacklist WHERE guild_id = ?').run(guildId);
    const insert = db.prepare('INSERT INTO activity_xp_blacklist (guild_id, channel_id) VALUES (?, ?)');
    for (const channelId of uniqueIds) insert.run(guildId, channelId);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function isActivityXpBlacklisted(guildId, channelId) {
  return Boolean(roleDatabase().prepare('SELECT 1 FROM activity_xp_blacklist WHERE guild_id = ? AND channel_id = ?')
    .get(guildId, channelId));
}

export function getActivityVoiceChannels(guildId) {
  return roleDatabase().prepare('SELECT channel_id FROM activity_voice_channels WHERE guild_id = ? ORDER BY channel_id')
    .all(guildId).map(({ channel_id: channelId }) => channelId);
}

export function setActivityVoiceChannels(guildId, channelIds) {
  const uniqueIds = [...new Set(channelIds)];
  if (uniqueIds.length > 15 || uniqueIds.some((id) => typeof id !== 'string' || !/^\d{17,20}$/.test(id))) return false;
  const db = roleDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM activity_voice_channels WHERE guild_id = ?').run(guildId);
    const insert = db.prepare('INSERT INTO activity_voice_channels (guild_id, channel_id) VALUES (?, ?)');
    for (const channelId of uniqueIds) insert.run(guildId, channelId);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function isActivityVoiceChannelEnabled(guildId, channelId) {
  return Boolean(roleDatabase().prepare('SELECT 1 FROM activity_voice_channels WHERE guild_id = ? AND channel_id = ?')
    .get(guildId, channelId));
}

export function getActivityLogChannel(guildId) {
  return roleDatabase().prepare('SELECT channel_id FROM activity_log_channels WHERE guild_id = ?')
    .get(guildId)?.channel_id ?? null;
}

export function setActivityLogChannel(guildId, channelId) {
  if (!guildId || (channelId !== null && (typeof channelId !== 'string' || !/^\d{17,20}$/.test(channelId)))) return false;
  if (channelId === null) {
    roleDatabase().prepare('DELETE FROM activity_log_channels WHERE guild_id = ?').run(guildId);
    return true;
  }
  roleDatabase().prepare(`INSERT INTO activity_log_channels (guild_id, channel_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id`).run(guildId, channelId);
  return true;
}

export function getModerationLogChannel(guildId) {
  return roleDatabase().prepare('SELECT channel_id FROM moderation_log_channels WHERE guild_id = ?')
    .get(guildId)?.channel_id ?? null;
}

export function setModerationLogChannel(guildId, channelId) {
  if (!guildId || (channelId !== null && (typeof channelId !== 'string' || !/^\d{17,20}$/.test(channelId)))) return false;
  if (channelId === null) {
    const db = roleDatabase();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM moderation_log_channels WHERE guild_id = ?').run(guildId);
      db.prepare('DELETE FROM moderation_message_snapshots WHERE guild_id = ?').run(guildId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return true;
  }
  roleDatabase().prepare(`INSERT INTO moderation_log_channels (guild_id, channel_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id`).run(guildId, channelId);
  return true;
}

export function getModerationMessageSnapshot(messageId, expiresBefore = Date.now() - 2 * 60 * 60 * 1000) {
  const db = roleDatabase();
  const snapshot = db.prepare(`SELECT guild_id, channel_id, channel_name, author_json, content, observed_at
    FROM moderation_message_snapshots WHERE message_id = ?`).get(messageId);
  if (!snapshot) return null;
  if (snapshot.observed_at < expiresBefore || !getModerationLogChannel(snapshot.guild_id)) {
    db.prepare('DELETE FROM moderation_message_snapshots WHERE message_id = ?').run(messageId);
    return null;
  }
  return {
    guildId: snapshot.guild_id,
    channelId: snapshot.channel_id,
    channelName: snapshot.channel_name,
    author: JSON.parse(snapshot.author_json),
    content: snapshot.content,
    rememberedAt: snapshot.observed_at,
  };
}

export function saveModerationMessageSnapshot(snapshot, maxCount = 10000) {
  if (!getModerationLogChannel(snapshot.guildId)) return false;
  const db = roleDatabase();
  db.prepare(`INSERT INTO moderation_message_snapshots
    (message_id, guild_id, channel_id, channel_name, author_json, content, observed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET guild_id=excluded.guild_id, channel_id=excluded.channel_id,
      channel_name=excluded.channel_name, author_json=excluded.author_json, content=excluded.content,
      observed_at=excluded.observed_at`).run(snapshot.messageId, snapshot.guildId, snapshot.channelId,
    snapshot.channelName, JSON.stringify(snapshot.author), snapshot.content, snapshot.rememberedAt);
  db.prepare(`DELETE FROM moderation_message_snapshots WHERE message_id IN (
    SELECT message_id FROM moderation_message_snapshots ORDER BY observed_at DESC, rowid DESC LIMIT -1 OFFSET ?
  )`).run(maxCount);
  return true;
}

export function deleteModerationMessageSnapshot(messageId) {
  return roleDatabase().prepare('DELETE FROM moderation_message_snapshots WHERE message_id = ?')
    .run(messageId).changes > 0;
}

export function pruneModerationMessageSnapshots(expiresBefore = Date.now() - 2 * 60 * 60 * 1000, maxCount = 10000) {
  const db = roleDatabase();
  db.prepare(`DELETE FROM moderation_message_snapshots
    WHERE observed_at < ? OR guild_id NOT IN (SELECT guild_id FROM moderation_log_channels)`).run(expiresBefore);
  db.prepare(`DELETE FROM moderation_message_snapshots WHERE message_id IN (
    SELECT message_id FROM moderation_message_snapshots ORDER BY observed_at DESC, rowid DESC LIMIT -1 OFFSET ?
  )`).run(maxCount);
}

export function getActivityProgress(xp) {
  let level = 0;
  let remainingXp = xp;
  for (const cost of levelUpCosts) {
    if (remainingXp < cost) break;
    remainingXp -= cost;
    level += 1;
  }
  return { level, remainingXp, nextLevelCost: levelUpCosts[level] };
}

export function getXpForActivityLevel(level) {
  if (!Number.isInteger(level) || level < 0 || level > levelUpCosts.length) return null;
  return levelUpCosts.slice(0, level).reduce((total, cost) => total + cost, 0);
}

export function getNextActivityRole(guild, level) {
  const reward = getActivityRoleRewards(guild.id).find(({ level: rewardLevel }) => rewardLevel > level);
  if (!reward) return null;
  return {
    level: reward.level,
    roleId: reward.role_id,
    name: guild.roles.cache.get(reward.role_id)?.name ?? 'Unavailable role',
  };
}

export async function awardActivityRoles(member, level) {
  if (!member) return;
  for (const reward of getActivityRoleRewards(member.guild.id)) {
    const role = member.guild.roles.cache.get(reward.role_id);

    if (!role?.editable || role.permissions.bitfield !== 0n) {
      console.error(`Activity role ${reward.role_id} at level ${reward.level} must be assignable by the bot and have no server-wide permissions.`);
      continue;
    }
    const shouldHaveRole = level >= reward.level;
    const hasRole = member.roles.cache.has(role.id);
    if (shouldHaveRole === hasRole) continue;
    try {
      if (shouldHaveRole) await member.roles.add(role, `Reached activity level ${reward.level}`);
      else await member.roles.remove(role, `Activity level changed below level ${reward.level}`);
    } catch (error) {
      console.error(`Could not sync activity reward role ${role.id} for member ${member.id}.`, error.code ?? error.message ?? '');
    }
  }
}

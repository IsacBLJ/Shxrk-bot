import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { ContainerBuilder, MessageFlags, SeparatorBuilder, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';

const db = new DatabaseSync(fileURLToPath(new URL('./member-stats.sqlite', import.meta.url)));
db.exec(`CREATE TABLE IF NOT EXISTS member_joins (
  guild_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id, joined_at)
); CREATE INDEX IF NOT EXISTS member_joins_time ON member_joins (guild_id, joined_at);
CREATE TABLE IF NOT EXISTS join_tracking (guild_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL);`);

const emojiFile = new URL('./stats-emojis.json', import.meta.url);
const emojis = existsSync(emojiFile) ? JSON.parse(readFileSync(emojiFile, 'utf8')) : {};
const icon = (key, fallback) => emojis[key]?.id ? `<:${emojis[key].name}:${emojis[key].id}>` : fallback;
const insert = db.prepare('INSERT OR IGNORE INTO member_joins (guild_id, user_id, joined_at) VALUES (?, ?, ?)');
const startTracking = db.prepare('INSERT OR IGNORE INTO join_tracking (guild_id, started_at) VALUES (?, ?)');
const DAY = 86400000;
const berlinParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = timestamp => berlinParts.format(timestamp);

export const statsCommand = new SlashCommandBuilder().setName('stats').setDescription('View server statistics.')
  .addSubcommand(sub => sub.setName('joins').setDescription('Show member joins today and over the last 7 and 30 days.'));

export function recordMemberJoin(member) {
  if (!member?.guild?.id || !member.id || member.user?.bot || !Number.isFinite(member.joinedTimestamp)) return false;
  startTracking.run(member.guild.id, Date.now());
  return Boolean(insert.run(member.guild.id, member.id, member.joinedTimestamp).changes);
}

export async function seedMemberJoins(guild, cachedMembers = null) {
  startTracking.run(guild.id, Date.now());
  const members = cachedMembers ?? await guild.members.fetch();
  db.exec('BEGIN');
  try {
    for (const member of members.values()) recordMemberJoin(member);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return members.size;
}

export function getJoinStats(guildId, now = Date.now()) {
  const rows = db.prepare('SELECT joined_at FROM member_joins WHERE guild_id = ? AND joined_at >= ? AND joined_at <= ?')
    .all(guildId, now - 30 * DAY, now);
  const todayKey = dayKey(now);
  return { today: rows.filter(row => dayKey(row.joined_at) === todayKey).length,
    last7: rows.filter(row => row.joined_at >= now - 7 * DAY).length, last30: rows.length };
}

export function joinStatsPanel(guildId, now = Date.now()) {
  const stats = getJoinStats(guildId, now);
  const started = db.prepare('SELECT started_at FROM join_tracking WHERE guild_id = ?').get(guildId)?.started_at;
  const text = content => new TextDisplayBuilder().setContent(content);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(text(`## ${icon('joins', '👋')} Member Joins`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(text(`${icon('today', '📅')} **Today** · ${stats.today.toLocaleString('en-US')}\n${icon('week', '🗓️')} **Last 7 days** · ${stats.last7.toLocaleString('en-US')}\n${icon('month', '📊')} **Last 30 days** · ${stats.last30.toLocaleString('en-US')}`))
    .addTextDisplayComponents(text('-# Today uses German time · Rejoins count as joins.' +
      (!started || now - started < 30 * DAY ? '\n-# Earlier joins include current members only.' : '')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: { parse: [] } };
}

export async function handleStatsInteraction(i) {
  if (!i.isChatInputCommand() || i.commandName !== 'stats') return false;
  if (!i.guildId || i.options.getSubcommand() !== 'joins') {
    await i.reply({ content: 'Use /stats joins in a server.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.reply(joinStatsPanel(i.guildId));
  return true;
}

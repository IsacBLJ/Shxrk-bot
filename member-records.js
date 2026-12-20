import { DatabaseSync } from 'node:sqlite';
import { AuditLogEvent, PermissionFlagsBits } from 'discord.js';
import { getModerationLogChannel } from './activity-roles.js';
import { scanLogHistory } from './log-history.js';

const db = new DatabaseSync('member-records.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS member_records (
  id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL
);`);
db.exec(`CREATE TABLE IF NOT EXISTS recovered_member_records (
  message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
  actor_id TEXT, action TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL
)`);

async function recoverCommandActors(guild) {
  const channelId = getModerationLogChannel(guild.id);
  if (!channelId) return;
  try {
    await scanLogHistory(guild, channelId, 'moderation', (message) => {
      if (message.author.id !== guild.client.user.id) return;
      for (const embed of message.embeds) {
        const title = embed.title ?? '';
        const labels = { 'Member banned': 'Banned', 'Member unbanned': 'Unbanned', 'Member kicked': 'Kicked',
          'Member softbanned': 'Softbanned', 'Member unsoftbanned': 'Unsoftbanned', 'Member timeout removed': 'Timeout removed' };
        const action = labels[title] ?? (title.startsWith('Member timed out') ? 'Timed out' : null);
        const target = embed.fields.find((f) => ['Target', 'Member'].includes(f.name))?.value.match(/<@!?(\d+)>|\((\d{17,20})\)/);
        const actor = embed.author?.name?.match(/<@!?(\d+)>|\((\d{17,20})\)/);
        if (!action || !target || !actor) continue;
        const time = embed.timestamp ? Date.parse(embed.timestamp) : message.createdTimestamp;
        db.prepare('INSERT OR IGNORE INTO recovered_member_records VALUES (?,?,?,?,?,?,?)')
          .run(message.id, guild.id, target[1] ?? target[2], actor[1] ?? actor[2], action,
            embed.fields.find((f) => f.name === 'Details')?.value ?? null, time);
      }
    });
  } catch (error) { console.error('Could not recover command attribution.', error.code ?? error.message); }
}

export function recordPunishment(guildId, userId, actorId, action, reason) {
  db.prepare('INSERT INTO member_records (guild_id,user_id,actor_id,action,reason,created_at) VALUES (?,?,?,?,?,?)')
    .run(guildId, userId, actorId, action, reason ?? null, Date.now());
}

export async function getMemberRecords(guild, userId) {
  await recoverCommandActors(guild);
  const records = db.prepare('SELECT * FROM member_records WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC')
    .all(guild.id, userId).map((r) => ({
      action: r.action,
      actor: r.actor_id === guild.client.user.id ? null : r.actor_id,
      source: r.actor_id === guild.client.user.id && r.reason?.startsWith('Legit poll') ? 'Are we legit (automatic)' : null,
      reason: r.reason, time: r.created_at,
    }));
  for (const row of db.prepare('SELECT * FROM recovered_member_records WHERE guild_id = ? AND user_id = ?').all(guild.id, userId)) {
    const duplicate = records.some((r) => r.action === row.action && Math.abs(r.time - row.created_at) < 60_000);
    if (!duplicate) records.push({ action: row.action, actor: row.actor_id === guild.client.user.id ? null : row.actor_id,
      source: row.actor_id === guild.client.user.id ? 'Automatic action' : null, reason: row.reason, time: row.created_at });
  }
  try {
    const strikes = new DatabaseSync('staff-strikes.sqlite', { readOnly: true });
    try {
      for (const row of strikes.prepare('SELECT * FROM strikes WHERE guild_id = ? AND member_id = ?').all(guild.id, userId)) {
        records.push({ action: row.removed_by ? 'Staff strike removed' : 'Staff strike', actor: row.issuer_id,
          reason: row.reason, time: Number((BigInt(row.id) >> 22n) + 1420070400000n) });
      }
    } finally { strikes.close(); }
  } catch { /* The staff strike database may not exist yet. */ }
  let auditAvailable = false;
  if (guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    auditAvailable = true;
    await Promise.all([AuditLogEvent.MemberBanAdd, AuditLogEvent.MemberKick, AuditLogEvent.MemberUpdate].map(async (type) => {
      try {
        let before;
        for (let page = 0; page < 3; page++) {
          const logs = await guild.fetchAuditLogs({ type, limit: 100, ...(before ? { before } : {}) });
          for (const entry of logs.entries.values()) {
            if (entry.targetId !== userId) continue;
            const timeout = type === AuditLogEvent.MemberUpdate && entry.changes?.some((c) => c.key === 'communication_disabled_until');
            if (type === AuditLogEvent.MemberUpdate && !timeout) continue;
            const action = type === AuditLogEvent.MemberBanAdd ? 'Banned' : type === AuditLogEvent.MemberKick ? 'Kicked'
              : entry.changes.find((c) => c.key === 'communication_disabled_until')?.new ? 'Timed out' : 'Timeout removed';
            const duplicate = records.some((r) => r.action === action && Math.abs(r.time - entry.createdTimestamp) < 60_000);
            if (!duplicate) records.push({ action, actor: entry.executorId === guild.client.user.id ? null : entry.executorId,
              source: entry.executorId === guild.client.user.id ? 'Bot action (command user unavailable)' : null,
              reason: entry.reason, time: entry.createdTimestamp });
          }
          if (logs.entries.size < 100) break;
          before = logs.entries.last()?.id;
        }
      } catch { auditAvailable = false; }
    }));
  }
  return { records: records.sort((a, b) => b.time - a.time), auditAvailable };
}

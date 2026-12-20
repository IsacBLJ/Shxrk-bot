import { DatabaseSync } from 'node:sqlite';
import { getTicketLogChannels } from './ticket-points.js';
import { scanLogHistory } from './log-history.js';

const db = new DatabaseSync('member-ticket-history.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS member_tickets (
  ticket_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, owner_id TEXT NOT NULL,
  name TEXT NOT NULL, type TEXT NOT NULL, opened_at INTEGER NOT NULL, closed_at INTEGER
)`);
const report = (type) => ['report_member', 'report_staff'].includes(type);
export const ticketTypeLabel = (type) => ({
  support: 'Support', claim_giveaway: 'Claim Giveaway', sponsor_giveaway: 'Sponsor Giveaway',
  report_member: 'Report Member', report_staff: 'Report Staff', advertisement: 'Advertisement', spawner: 'Spawner',
})[type] ?? type;

export function saveOpenedTicket(channel, info) {
  db.prepare(`INSERT OR IGNORE INTO member_tickets (ticket_id,guild_id,owner_id,name,type,opened_at)
    VALUES (?,?,?,?,?,?)`).run(channel.id, channel.guildId, info.owner, channel.name, info.type, channel.createdTimestamp);
}
export function saveClosedTicket(channel) {
  db.prepare('UPDATE member_tickets SET name = ?, closed_at = ? WHERE ticket_id = ?')
    .run(channel.name, Date.now(), channel.id);
}

export async function getMemberTickets(guild, userId, includeReports) {
  await recoverTicketHistory(guild, includeReports);
  const channels = await guild.channels.fetch().catch(() => null);
  return db.prepare('SELECT * FROM member_tickets WHERE guild_id = ? AND owner_id = ? ORDER BY opened_at DESC')
    .all(guild.id, userId).filter((row) => includeReports || !report(row.type))
    .map((row) => ({ ...row, active: channels ? channels.has(row.ticket_id) : guild.channels.cache.has(row.ticket_id) }));
}

async function recoverTicketHistory(guild, includeReports) {
  // Recover still-open tickets created before history tracking was added.
  for (const channel of guild.channels.cache.values()) {
    if (!channel.topic?.startsWith('control-ticket:v1;')) continue;
    const info = Object.fromEntries(channel.topic.split(';').slice(1).map((part) => part.split('=')));
    if (info.owner && info.type && (includeReports || !report(info.type))) saveOpenedTicket(channel, info);
  }
  // Older closed tickets may still be available in the configured ticket logs.
  const logs = getTicketLogChannels(guild.id);
  for (const channelId of new Set([logs.general_channel_id, ...(includeReports ? [logs.report_channel_id] : [])].filter(Boolean))) {
    try {
      await scanLogHistory(guild, channelId, 'tickets', (message) => {
          if (message.author.id !== guild.client.user.id) return;
          for (const embed of message.embeds) {
            if (!['Ticket Opened', 'Ticket Closed'].includes(embed.title)) continue;
            const d = embed.description ?? '';
            const owner = d.match(/\*\*Opened by:\*\* <@!?(\d+)>/)?.[1];
            if (!owner) continue;
            const id = d.match(/\*\*Ticket ID:\*\* `(\d+)`/)?.[1];
            const label = d.match(/\*\*Category:\*\* ([^\n]+)/)?.[1];
            const type = ['support','claim_giveaway','sponsor_giveaway','report_member','report_staff','advertisement']
              .find((t) => ticketTypeLabel(t) === label);
            if (!id || !type || (!includeReports && report(type))) continue;
            const name = d.match(/\[#([^\]]+)\]/)?.[1] ?? guild.channels.cache.get(id)?.name ?? `Ticket ${id}`;
            const opened = Number((BigInt(id) >> 22n) + 1420070400000n);
            db.prepare(`INSERT INTO member_tickets (ticket_id,guild_id,owner_id,name,type,opened_at,closed_at)
              VALUES (?,?,?,?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET
              closed_at = COALESCE(member_tickets.closed_at, excluded.closed_at)`)
              .run(id, guild.id, owner, name, type, opened, embed.title === 'Ticket Closed' ? (embed.timestamp ? Date.parse(embed.timestamp) : message.createdTimestamp) : null);
          }
      });
    } catch (error) { console.error('Could not recover ticket history.', error.code ?? error.message); }
  }
}

export async function searchTicketHistory(guild, { memberId, ticketId, type, status, includeReports, viewer }) {
  await guild.channels.fetch();
  await recoverTicketHistory(guild, includeReports);
  const rows = db.prepare('SELECT * FROM member_tickets WHERE guild_id = ? ORDER BY opened_at DESC').all(guild.id);
  return rows.flatMap(row => {
    if ((!includeReports && report(row.type)) || (memberId && row.owner_id !== memberId) ||
      (ticketId && row.ticket_id !== ticketId) || (type && row.type !== type)) return [];
    const channel = guild.channels.cache.get(row.ticket_id);
    const active = Boolean(channel && !row.closed_at);
    if (active && !channel.permissionsFor(viewer)?.has('ViewChannel')) return [];
    if ((status === 'open' && !active) || (status === 'closed' && active)) return [];
    return [{ ...row, active }];
  });
}

export function readOpenGiveaway(message, botId, now = Date.now()) {
  if (!botId || message.author?.id !== botId || !message.guildId ||
      !message.components?.some(row => row.components?.some(b =>
        b.customId === 'giveaway:join:' + message.id && !b.disabled))) return null;
  const embed = message.embeds?.[0];
  const field = name => embed?.fields?.find(f => f.name === name)?.value;
  const match = /(?:^|\n\n)\*\*Duration:\*\* <t:(\d+):R>\n\*\*Host:\*\* <@(\d+)>\n\*\*Mode:\*\* (Standard|Split or Steal)$/.exec(embed?.description ?? '');
  const slots = Number(field('Winner Slots')), entries = Number(field('Entries'));
  if (!match || !embed.title || field('Winner(s)') || !Number.isSafeInteger(slots) || slots < 1 ||
      !Number.isSafeInteger(entries) || entries < 0) return null;
  const ends = Number(match[1]) * 1000;
  if (!Number.isSafeInteger(ends) || ends <= now) return null;
  const each = /^(.*) \((.+) Each\)$/.exec(embed.title);
  return { message_id: message.id, guild_id: message.guildId, channel_id: message.channelId,
    host_id: match[2], prize: each?.[1] ?? embed.title, each_prize: each?.[2] ?? null,
    description: embed.description.slice(0,match.index) || null, ends_at: ends,
    mode: match[3] === 'Standard' ? 'standard' : 'split_or_steal', winner_slots: slots,
    claim_time: field('Claimtime') ?? null, created_at: message.createdTimestamp, entries };
}

export function recoverPost(db, message, botId) {
  const g = readOpenGiveaway(message, botId);
  if (!g) return null;
  const known = db.prepare('SELECT count(*) n FROM giveaway_entries WHERE message_id=?').get(g.message_id).n;
  const inserted = db.prepare(`INSERT OR IGNORE INTO giveaways
    (message_id,guild_id,channel_id,host_id,prize,each_prize,description,ends_at,mode,winner_slots,claim_time,created_at,missing_entries)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(g.message_id,g.guild_id,g.channel_id,g.host_id,g.prize,g.each_prize,
      g.description,g.ends_at,g.mode,g.winner_slots,g.claim_time,g.created_at,Math.max(0,g.entries-known));
  if (!inserted.changes) return null;
  return db.prepare('SELECT * FROM giveaways WHERE message_id=?').get(message.id);
}

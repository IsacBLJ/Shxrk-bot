import { createHash } from 'node:crypto';
import { CDN, Routes, MessageFlags } from 'discord.js';

const cdn = new CDN();
export const denial = 'Ur not allowed to make this ticket! Try find out why it says this on your own';
export function initTags(db) {
  db.exec('CREATE TABLE IF NOT EXISTS spawner_tag_rules (guild_id TEXT NOT NULL, source TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(guild_id,source))');
}
export function displayed(user) {
  const p = user?.primary_guild;
  return p?.identity_enabled === true && p.identity_guild_id && p.tag
    ? { source: p.identity_guild_id, tag: p.tag, badge: p.badge ?? null } : null;
}
const rules = (db, guild) => db.prepare('SELECT source, tag FROM spawner_tag_rules WHERE guild_id=?').all(guild);
export async function allowed(db, guild, id) {
  if (!rules(db, guild.id).length) return true;
  try {
    const user = await guild.client.rest.get(Routes.user(id));
    if (user.id !== id) return false;
    const tag = displayed(user);
    return !tag || !rules(db, guild.id).some(r => r.source === tag.source);
  } catch (error) {
    console.warn('Spawner admission unavailable', error.code);
    return false;
  }
}
export async function scan(guild) {
  const tags = new Map();
  let after = '0';
  for (;;) {
    const members = await guild.client.rest.get(Routes.guildMembers(guild.id), {
      query: new URLSearchParams({ after, limit: '1000' }),
    });
    for (const { user } of members) {
      const t = displayed(user);
      if (!t || user.bot) continue;
      if (!tags.has(t.source)) tags.set(t.source, { ...t, count: 0 });
      tags.get(t.source).count++;
    }
    if (members.length < 1000) return tags;
    const last = members.at(-1).user.id;
    if (BigInt(last) <= BigInt(after)) throw new Error('Incomplete scan');
    after = last;
  }
}

const sessions = new Map();
const running = new Set();
const row = (...components) => ({ type: 1, components });
async function loadBadge(t) {
  const url = cdn.guildTagBadge(t.source, t.badge, { extension: 'png', size: 64 });
  const result = await fetch(url, {signal: AbortSignal.timeout(3500)});
  if (!result.ok) throw new Error('Badge unavailable');
  return Buffer.from(await result.arrayBuffer());
}

// Discord select options require emoji IDs. Only import visible badges.
let emojiQueue = Promise.resolve();
async function decorate(options, visible, manager, fetchBadge) {
  if (!manager || !visible.some(t => t.badge)) return;
  const job = emojiQueue.then(async () => {
    const emojis = await manager.fetch();
    const byName = new Map([...emojis.values()].map(e => [e.name, e]));
    let slots = Math.min(1950 - emojis.size, 200 - [...byName.keys()].filter(n => n?.startsWith('tagbadge_')).length);
    for (const [index,t] of visible.entries()) {
      if (!t.badge) continue;
      const name = 'tagbadge_' + createHash('sha256').update(t.badge).digest('hex').slice(0,20);
      let emoji = byName.get(name);
      if (!emoji && slots > 0) {
        try {
          emoji = await manager.create({name, attachment: await fetchBadge(t)});
          byName.set(name, emoji);
          slots--;
        } catch { continue; }
      }
      if (emoji) options[index].emoji = {id: emoji.id, name};
    }
  });
  emojiQueue = job.catch(() => {});
  await emojiQueue;
}

async function panel(db, session, mode, page, notice, fetchBadge, manager) {
  const { guild, tags, key } = session;
  const query = session.query || '';
  const blocked = rules(db, guild);
  const items = (mode === 'remove' ? blocked.map(r => tags.get(r.source) ?? r)
    : [...tags.values()].filter(t => !blocked.some(r => r.source === t.source)))
    .filter(t => t.tag.toLowerCase().includes(query.toLowerCase()))
    .sort((a,b) => a.tag.localeCompare(b.tag) || a.source.localeCompare(b.source));
  const removing = mode === 'remove';
  const size = !removing && query ? 10 : 6;
  const pages = Math.ceil(items.length / size) || 1;
  page = Math.max(0, Math.min(page, pages - 1));
  const prefix = 'tagmod:' + key + ':';
  const button = (label, action, disabled = false) => ({ type: 2, style: 2, label, custom_id: prefix + action + ':' + label, disabled });
  const dropdown = !removing && Boolean(query);
  const components = [];
  if (dropdown && items.length) components.push(row({
    type: 3, custom_id: prefix + mode + ':' + page + ':select',
    placeholder: removing ? 'Select a tag to unblock' : 'Select a tag to block',
    options: items.slice(page * size, (page + 1) * size).map(t => ({
      label: t.tag + ' · ' + (t.count ?? 0) + ' wearing', value: t.source,
      description: 'Server ID ' + t.source,
    })),
  }));
  components.push(row(button('Available', 'add:0', mode === 'add'), button('Blocked', 'remove:0', mode === 'remove'),
    button('Previous', mode + ':' + (page-1), page === 0), button('Next', mode + ':' + (page+1), page === pages-1),
    button('Rescan', 'scan:0')));
  components.push(row(button('Search', mode + ':0'), button('Clear search', mode + ':0', !query)));
  const display = content => ({ type: 10, content });
  const separator = { type: 14, divider: true, spacing: 1 };
  const select = dropdown && items.length ? components.shift() : null;
  const [tabs, tools] = components;
  tabs.components[removing ? 1 : 0].style = 1;
  tools.components[0].style = 1;
  const heading = removing ? 'Blocked tags' : 'Available tags';
  const hint = removing ? 'Press Unblock to allow that tag again.'
    : query ? 'Select a tag to blacklist it.' : 'Press Blacklist to prevent members wearing that tag from opening new tickets.';
  const visible = items.slice(page * size, (page + 1) * size);
  const icons = select ? select.components[0].options : visible.map(() => ({}));
  await decorate(icons, visible, manager, fetchBadge);
  const lines = [
    display('## 🛡️ Spawner AutoMod\n**' + tags.size + '** tags detected  ·  **' + blocked.length + '** blocked'),
    separator, tabs,
    display('### ' + heading + '  ·  ' + items.length + '\n' +
      (query ? 'Search results for **' + query.replace(/[\x60*_~|<>]/g, '') + '**\n' : '') +
      (items.length ? hint : query ? 'No matches. Clear search or try another letter.' :
        removing ? 'No tags are blocked.' : 'No available tags. Rescan to check again.')),
    ...(select ? [select] : visible.map((t, index) => {
      const emoji = icons[index].emoji;
      const icon = emoji ? '<:' + emoji.name + ':' + emoji.id + '> ' : '';
      const description = display(icon + '**' + t.tag.replace(/([*_~`|])/g, '\\$1') + '**  ·  ' + (t.count ?? 0) + ' wearing\n-# Server ID ' + t.source);
      return { type: 9, components: [description],
        accessory: {type: 2, style: removing ? 3 : 4, label: removing ? 'Unblock' : 'Blacklist',
          custom_id: prefix + mode + ':' + page + (removing ? ':unblock:' : ':block:') + t.source} };
    })),
    tools,
    display('-# Page ' + (page + 1) + ' of ' + pages + ' · Search matches any part of a tag.'),
    separator,
    display('-# Check the server ID when names match. Blocks stay with that server if its tag changes.'),
  ];
  if (notice) lines.push(display('**' + notice + '**'));
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
    components: [{ type: 17, accent_color: removing ? 0xe87c54 : 0xd4af37, components: lines }] };
}
export async function handleTags(i, db, canManage, save, fetchBadge = loadBadge) {
  const start = i.isChatInputCommand() && i.commandName === 'spawner' && i.options.getSubcommand() === 'automod';
  if (!start && !i.customId?.startsWith('tagmod:')) return false;
  const reply = content => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!i.guild || !canManage(i.member, i.guildId)) {
    await reply('Only spawner managers and bot admins can use this panel.'); return true;
  }
  const [, key, mode, page, action, target] = (i.customId ?? '').split(':');
  let session = sessions.get(key);
  if (!start && (!session || session.owner !== i.user.id || session.guild !== i.guildId)) {
    await reply('Open your own panel with /spawner automod.'); return true;
  }
  if (action === 'Search') {
    await i.showModal({
      custom_id: 'tagmod:' + key + ':' + mode + ':0:query',
      title: 'Search tags',
      components: [row({ type: 4, style: 1, custom_id: 'query', label: 'Enter part of a tag',
        placeholder: 'Example: s', max_length: 32, required: false, ...(session.query ? { value: session.query } : {}) })],
    });
    return true;
  }
  let notice = '';
  if (start || mode === 'scan') {
    if (running.has(i.guildId)) { await reply('A scan is already running.'); return true; }
    running.add(i.guildId);
    try {
      if (start) await i.deferReply({ flags: MessageFlags.Ephemeral });
      else await i.deferUpdate();
      session = { owner: i.user.id, guild: i.guildId, key: i.id, tags: await scan(i.guild) };
      sessions.set(i.id, session);
      setTimeout(() => sessions.delete(i.id), 900000).unref();
    } catch {
      await i.editReply({ flags: MessageFlags.IsComponentsV2, components: [{ type: 10, content: 'Scan failed. Check Server Members Intent and retry /spawner automod. Existing rules are unchanged.' }] });
      return true;
    } finally { running.delete(i.guildId); }
  } else {
    await i.deferUpdate();
    if (action === 'query') session.query = i.fields.getTextInputValue('query').trim();
    if (['Clear search', 'Blocked', 'Available'].includes(action)) session.query = '';
    const source = action === (mode === 'remove' ? 'unblock' : 'block') ? target : i.values?.[0];
    if (source) {
      if (mode === 'add' && session.tags.has(source)) {
        db.prepare('INSERT OR IGNORE INTO spawner_tag_rules VALUES (?,?,?)').run(i.guildId, source, session.tags.get(source).tag);
        notice = 'Blocked for new tickets.';
      } else if (mode === 'remove') {
        db.prepare('DELETE FROM spawner_tag_rules WHERE guild_id=? AND source=?').run(i.guildId, source);
        notice = 'Unblocked.';
      }
      if (notice) await save(i.guild).catch(() => { notice += ' Backup failed.'; });
    }
  }
  await i.editReply(await panel(db, session, mode === 'remove' ? mode : 'add', Number(page) || 0, notice, fetchBadge, i.client?.application?.emojis));
  return true;
}

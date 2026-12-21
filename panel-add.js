import { AttachmentBuilder, ContainerBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';
import { getTicketPrimaryStaffRole } from './ticket-points.js';
import { openBaseJoinTicket, ticketCenterPanel } from './tickets.js';
import { postSpawnerPanelTemplate } from './spawner-market.js';
import { postApplicationPanelToChannel } from './applications.js';
import { serverInfoPanel } from './server-info.js';
import { DatabaseSync } from 'node:sqlite';
import { randomInt } from 'node:crypto';

const GOLD = 0xd4af37;
const noPings = { parse: [] };
let panelDb;
function savedPanelsDb() {
  if (!panelDb) {
    panelDb = new DatabaseSync('panel-add.sqlite');
    panelDb.exec(`CREATE TABLE IF NOT EXISTS saved_panels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, label TEXT NOT NULL,
      definition TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS saved_panels_guild ON saved_panels(guild_id, id);
    CREATE TABLE IF NOT EXISTS panel_overrides (
      guild_id TEXT NOT NULL, panel_id TEXT NOT NULL, title TEXT, body TEXT,
      PRIMARY KEY (guild_id, panel_id)
    );
    CREATE TABLE IF NOT EXISTS panel_number_ids (
      guild_id TEXT NOT NULL, panel_id TEXT NOT NULL, number_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, panel_id), UNIQUE (guild_id, number_id)
    );
    CREATE TABLE IF NOT EXISTS panel_messages (
      guild_id TEXT NOT NULL, panel_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS panel_assets (
      panel_id INTEGER PRIMARY KEY, filename TEXT NOT NULL, data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS panel_asset_images (
      panel_id INTEGER NOT NULL, position INTEGER NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (panel_id, position)
    );
    INSERT OR IGNORE INTO panel_asset_images (panel_id, position, filename, data)
      SELECT panel_id, 0, filename, data FROM panel_assets;
    CREATE TABLE IF NOT EXISTS panel_joins (
      panel_id INTEGER NOT NULL, user_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
      PRIMARY KEY (panel_id, user_id)
    );`);
  }
  return panelDb;
}
export function savePanelDefinition(guild, user, definition) {
  const firstText = list => {
    for (const component of list ?? []) {
      if (component.type === 10) return component.content?.split('\n')[0];
      const nested = firstText(component.components);
      if (nested) return nested;
    }
  };
  const label = (definition.title || definition.text?.split('\n')[0] || definition.source?.embeds?.[0]?.title || firstText(definition.source?.components) ||
    definition.template || 'Custom panel').replace(/[*#<>]/g, '').trim().slice(0, 80) || 'Custom panel';
  const result = savedPanelsDb().prepare('INSERT INTO saved_panels (guild_id, label, definition, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(guild, label, JSON.stringify(definition), user, Date.now());
  return { id: Number(result.lastInsertRowid), label };
}
export function getSavedPanel(guild, id) {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const row = savedPanelsDb().prepare('SELECT * FROM saved_panels WHERE guild_id = ? AND id = ?').get(guild, id);
  return row ? { ...row, definition: JSON.parse(row.definition) } : null;
}
export function panelChoices(guild, query = '') {
  return panelIds(guild, query).map(item => ({
    name: item.name, value: item.value.startsWith('builtin:') ? item.value.slice(8) : item.value
  }));
}
export function panelIds(guild, query = '') {
  const search = query.trim().toLowerCase();
  const overrides = new Map(savedPanelsDb().prepare('SELECT panel_id, title FROM panel_overrides WHERE guild_id = ?').all(guild)
    .map(row => [row.panel_id, row.title]));
  const saved = savedPanelsDb().prepare('SELECT id, label FROM saved_panels WHERE guild_id = ? ORDER BY id DESC').all(guild)
    .map(row => {
      const value = 'saved:' + row.id;
      const title = overrides.get(value) || row.label;
      return { name: ('Saved · ' + title).slice(0, 100), value, search: title + ' ' + row.label };
    });
  const builtIn = Object.entries(templates).map(([key, item]) => {
    const value = 'builtin:' + key;
    const title = overrides.get(value) || item.label;
    return { name: title.slice(0, 100), value, search: title + ' ' + item.label };
  });
  return [...saved, ...builtIn].filter(item => (item.search + ' ' + item.value).toLowerCase().includes(search))
    .slice(0, 25).map(({ name, value }) => ({ name, value }));
}
function validPanelId(guild, id) {
  if (id?.startsWith('builtin:')) return Object.hasOwn(templates, id.slice(8));
  return /^saved:\d+$/.test(id ?? '') && !!getSavedPanel(guild, Number(id.slice(6)));
}
function resolvePanelId(guild, id) {
  if (!/^\d{16}$/.test(id ?? '')) return id;
  return savedPanelsDb().prepare('SELECT panel_id FROM panel_number_ids WHERE guild_id = ? AND number_id = ?')
    .get(guild, id)?.panel_id ?? null;
}
function numericPanelId(guild, id) {
  const db = savedPanelsDb();
  const existing = db.prepare('SELECT number_id FROM panel_number_ids WHERE guild_id = ? AND panel_id = ?').get(guild, id);
  if (existing) return existing.number_id;
  const insert = db.prepare('INSERT OR IGNORE INTO panel_number_ids (guild_id, panel_id, number_id) VALUES (?, ?, ?)');
  for (;;) {
    const number = String(randomInt(10000000, 100000000)) + String(randomInt(10000000, 100000000));
    if (insert.run(guild, id, number).changes) return number;
    const concurrent = db.prepare('SELECT number_id FROM panel_number_ids WHERE guild_id = ? AND panel_id = ?').get(guild, id);
    if (concurrent) return concurrent.number_id;
  }
}
function panelOverride(guild, id) {
  return savedPanelsDb().prepare('SELECT title, body FROM panel_overrides WHERE guild_id = ? AND panel_id = ?').get(guild, id);
}
function rememberPanel(guild, id, message) {
  if (!id || !message?.id) return;
  savedPanelsDb().prepare('INSERT OR REPLACE INTO panel_messages VALUES (?, ?, ?, ?)')
    .run(guild, id, message.channelId ?? message.channel?.id, message.id);
}
export function applyPanelEdit(payload, title, body) {
  const plain = value => value?.toJSON ? plain(value.toJSON()) : Array.isArray(value) ? value.map(plain) :
    value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)])) : value;
  const data = plain(payload);
  if (data.flags & MessageFlags.IsComponentsV2) {
    const texts = [];
    const visit = list => {
      for (const component of list ?? []) {
        if (component.type === 10) texts.push(component);
        visit(component.components);
      }
    };
    visit(data.components);
    const first = texts[0];
    if (first && (title != null || body != null)) {
      const lines = first.content.split('\n');
      const oldTitle = /^#{1,3} /.test(lines[0]) ? lines.shift() : '';
      if (body != null && oldTitle && !lines.length && texts[1]) {
        first.content = title != null ? '## ' + title : oldTitle;
        texts[1].content = body;
      } else {
        first.content = [title != null ? '## ' + title : oldTitle, body ?? lines.join('\n')].filter(Boolean).join('\n');
      }
    }
  } else if (data.embeds?.length) {
    if (title != null) data.embeds[0].title = title;
    if (body != null) data.embeds[0].description = body;
  }
  data.allowedMentions = noPings;
  return data;
}
export const panelIdCheckCommand = new SlashCommandBuilder().setName('idcheck')
  .setDescription('Find the ID of a panel.')
  .addStringOption(o => o.setName('panel').setDescription('Select a panel').setRequired(true).setAutocomplete(true));
export const editPanelCommand = new SlashCommandBuilder().setName('editpanel')
  .setDescription('Edit a saved panel or panel template.')
  .addStringOption(o => o.setName('id').setDescription('Panel ID from /idcheck').setRequired(true))
  .addStringOption(o => o.setName('title').setDescription('New panel title').setMaxLength(256))
  .addStringOption(o => o.setName('text').setDescription('New panel text').setMaxLength(3000));

export const basePostCommand = new SlashCommandBuilder().setName('basepost')
  .setDescription('Post a build listing with a Join button.')
  .addStringOption(o => o.setName('title').setDescription('Name of the build').setRequired(true).setMaxLength(256))
  .addStringOption(o => o.setName('price').setDescription('Build price, for example 2b').setRequired(true).setMaxLength(100))
  .addStringOption(o => o.setName('designed-by').setDescription('Designer mentions or user IDs').setMaxLength(500))
  .addStringOption(o => o.setName('additional-info').setDescription('Extra information about the build').setMaxLength(2000))
  .addAttachmentOption(o => o.setName('image').setDescription('First build screenshot'));
for (let n = 2; n <= 10; n++) {
  basePostCommand.addAttachmentOption(o => o.setName('image' + n).setDescription('Build screenshot ' + n));
}

export function basePostPayload(guild, id) {
  const saved = getSavedPanel(guild, id);
  if (!saved?.definition.basepost) throw new Error('Choose a valid build listing.');
  const listing = saved.definition.basepost;
  const override = panelOverride(guild, 'saved:' + id);
  const assets = savedPanelsDb().prepare('SELECT filename, data FROM panel_asset_images WHERE panel_id = ? ORDER BY position').all(id);
  const details = ['**Price** · ' + listing.price,
    listing.designers ? '**Designed by** · ' + listing.designers : null].filter(Boolean).join('\n');
  const info = override?.body ?? listing.info;
  const components = [{ type: 10, content: '## ' + (override?.title ?? saved.definition.title) + '\n' + details }];
  if (info) components.push({ type: 10, content: '**Additional info**\n' + info });
  if (assets.length) components.push({ type: 12, items: assets.map(asset => ({ media: { url: 'attachment://' + asset.filename } })) });
  return {
    flags: MessageFlags.IsComponentsV2,
    ...(assets.length ? { files: assets.map(asset => new AttachmentBuilder(Buffer.from(asset.data), { name: asset.filename })) } : {}),
    components: [{ type: 17, accent_color: GOLD, components },
      { type: 1, components: [{ type: 2, style: 3, label: 'Join', custom_id: 'basepost:join:' + id }] }],
    allowedMentions: noPings
  };
}

function basePostEditPayload(guild, id, legacy = false) {
  const payload = basePostPayload(guild, id);
  return { ...payload, attachments: [], ...(legacy ? { content: null, embeds: [] } : {}) };
}

async function downloadBasePostImage(image, position) {
  const formats = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const extension = formats[image.contentType?.split(';')[0]];
  if (!extension || image.size > 8 * 1024 * 1024) throw new Error('Use PNG, JPEG, WebP or GIF images under 8 MB each.');
  const url = new URL(image.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) throw new Error('Use Discord image attachments.');
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error('Could not download an image.');
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > 8 * 1024 * 1024) throw new Error('Use images under 8 MB each.');
  return { position, filename: 'build-' + (position + 1) + '.' + extension, data };
}

export async function refreshLegacyBasePosts(client, guild) {
  const db = savedPanelsDb();
  const rows = db.prepare(`SELECT m.channel_id, m.message_id, p.id, p.definition FROM panel_messages m
    JOIN saved_panels p ON m.guild_id = p.guild_id AND m.panel_id = 'saved:' || p.id
    WHERE m.guild_id = ?`).all(guild);
  let updated = 0;
  for (const row of rows) {
    if (!JSON.parse(row.definition).basepost) continue;
    try {
      const channel = await client.channels.fetch(row.channel_id);
      if (channel?.guildId !== guild || !channel.messages) continue;
      const message = await channel.messages.fetch(row.message_id);
      if (message.author.id !== client.user.id || message.flags.has(MessageFlags.IsComponentsV2)) continue;
      await message.edit(basePostEditPayload(guild, row.id, true));
      updated++;
    } catch (error) {
      console.warn('Could not update a build listing.', error.code ?? error.message);
    }
  }
  return updated;
}

const openingBaseTickets = new Set();
function baseListingReference(guild, id, channel, message) {
  if (!guild || !/^\d+$/.test(channel ?? '') || !/^\d+$/.test(message ?? '')) return null;
  const saved = getSavedPanel(guild, id);
  if (!saved?.definition.basepost) return null;
  const tracked = savedPanelsDb().prepare('SELECT 1 FROM panel_messages WHERE guild_id = ? AND panel_id = ? AND channel_id = ? AND message_id = ?')
    .get(guild, 'saved:' + id, channel, message);
  return tracked ? saved : null;
}

export function forgetDeletedBasePanel(guildId, messageId) {
  if (!guildId || !messageId) return;
  savedPanelsDb().prepare(`DELETE FROM panel_messages WHERE guild_id = ? AND message_id = ?
    AND panel_id IN (SELECT 'saved:' || id FROM saved_panels WHERE guild_id = ? AND json_type(definition, '$.basepost') IS NOT NULL)`)
    .run(guildId, messageId, guildId);
}

export async function availableBaseListings(guild, member = null) {
  const rows = savedPanelsDb().prepare(`SELECT p.id, p.definition, m.channel_id, m.message_id, o.title
    FROM saved_panels p JOIN panel_messages m ON m.guild_id = p.guild_id AND m.panel_id = 'saved:' || p.id
    LEFT JOIN panel_overrides o ON o.guild_id = p.guild_id AND o.panel_id = m.panel_id
    WHERE p.guild_id = ? ORDER BY p.id DESC`).all(guild.id);
  const listings = new Map();
  for (const row of rows) {
    const definition = JSON.parse(row.definition);
    if (!definition.basepost || listings.has(row.id)) continue;
    try {
      const channel = await guild.channels.fetch(row.channel_id);
      if (!channel?.isTextBased()) continue;
      if (member && !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)) continue;
      const message = await channel.messages.fetch({ message: row.message_id, force: true });
      if (message.author?.id !== guild.client.user.id) continue;
      listings.set(row.id, { id: row.id, title: row.title || definition.title,
        price: definition.basepost.price, channelId: row.channel_id, messageId: row.message_id });
    } catch (error) {
      if ([10008, 10003].includes(error.code)) forgetDeletedBasePanel(guild.id, row.message_id);
    }
  }
  return [...listings.values()];
}

export async function handleBasePost(i) {
  if (i.customId?.startsWith('basepost:') && (i.isButton?.() || i.isModalSubmit?.())) {
    const [, action, rawId, rawChannel, rawMessage] = i.customId.split(':');
    const id = Number(rawId);
    const channel = action === 'join' ? i.channelId : rawChannel;
    const message = action === 'join' ? i.message?.id : rawMessage;
    const saved = baseListingReference(i.guildId, id, channel, message);
    if (!saved) {
      await i.reply({ content: 'This listing is unavailable.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const suffix = [id, channel, message].join(':');
    if (action === 'join' && i.isButton()) {
      const listing = saved.definition.basepost;
      const price = panelOverride(i.guildId, 'saved:' + id)?.title ?? saved.definition.title;
      await i.reply({ flags: MessageFlags.Ephemeral, allowedMentions: noPings,
        content: '**' + price + '**\nDo you agree to the price of **' + listing.price + '**? (Not negotiable)',
        components: [{ type: 1, components: [
          { type: 2, style: 3, label: 'Yes', custom_id: 'basepost:agree:' + suffix },
          { type: 2, style: 4, label: 'No', custom_id: 'basepost:decline:' + suffix }
        ] }] });
      return true;
    }
    if (action === 'decline' && i.isButton()) {
      await i.update({ content: 'No ticket was opened.', components: [] });
      return true;
    }
    if (action === 'agree' && i.isButton()) {
      await i.showModal(new ModalBuilder().setCustomId('basepost:ign:' + suffix).setTitle('Base Join')
        .addComponents({ type: 1, components: [{ type: 4, custom_id: 'ign', label: 'Minecraft IGN', style: TextInputStyle.Short,
          required: true, min_length: 1, max_length: 32 }] }));
      return true;
    }
    if (action === 'ign' && i.isModalSubmit()) {
      const ign = i.fields.getTextInputValue('ign').trim();
      if (!/^[a-zA-Z0-9_.-]{1,32}$/.test(ign)) {
        await i.reply({ content: 'Enter a valid Minecraft IGN.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const lock = i.guildId + ':' + i.user.id;
      if (openingBaseTickets.has(lock)) {
        await i.reply({ content: 'Your Base Join ticket is already being opened.', flags: MessageFlags.Ephemeral });
        return true;
      }
      openingBaseTickets.add(lock);
      try {
        const override = panelOverride(i.guildId, 'saved:' + id);
        const url = 'https://discord.com/channels/' + i.guildId + '/' + channel + '/' + message;
        const ticket = await openBaseJoinTicket(i, { title: override?.title ?? saved.definition.title,
          price: saved.definition.basepost.price, ign, url });
        if (ticket) savedPanelsDb().prepare('INSERT OR IGNORE INTO panel_joins VALUES (?, ?, ?)').run(id, i.user.id, Date.now());
      } finally { openingBaseTickets.delete(lock); }
      return true;
    }
    return false;
  }
  if (i.commandName !== 'basepost' || !i.isChatInputCommand()) return false;
  if (!i.guildId || !hasBotAdminRole(i.member, i.guildId)) {
    await i.reply({ content: 'You need the bot admin role to post listings.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  let id, posted = false;
  try {
    const title = i.options.getString('title').trim();
    const price = i.options.getString('price').trim();
    const rawDesigners = i.options.getString('designed-by');
    const designers = [...new Set((rawDesigners ?? '').match(/\d{17,20}/g) ?? [])].map(user => '<@' + user + '>').join(' ');
    if (rawDesigners && !designers) throw new Error('Enter designer mentions or user IDs.');
    const info = i.options.getString('additional-info')?.trim() || null;
    const images = Array.from({ length: 10 }, (_, n) => i.options.getAttachment(n ? 'image' + (n + 1) : 'image'))
      .filter(Boolean);
    if (images.reduce((sum, image) => sum + image.size, 0) > 25 * 1024 * 1024) {
      throw new Error('Use images totaling 25 MB or less.');
    }
    const assets = await Promise.all(images.map(downloadBasePostImage));
    if (assets.reduce((sum, asset) => sum + asset.data.length, 0) > 25 * 1024 * 1024) throw new Error('Use images totaling 25 MB or less.');
    id = savePanelDefinition(i.guildId, i.user.id, { title, basepost: { price, designers, info } }).id;
    const insertAsset = savedPanelsDb().prepare('INSERT INTO panel_asset_images VALUES (?, ?, ?, ?)');
    for (const asset of assets) insertAsset.run(id, asset.position, asset.filename, asset.data);
    const message = await i.channel.send(basePostPayload(i.guildId, id));
    posted = true;
    rememberPanel(i.guildId, 'saved:' + id, message);
    await i.editReply('Build listing posted and saved to /paneladd.');
  } catch (error) {
    if (id && !posted) {
      savedPanelsDb().prepare('DELETE FROM panel_assets WHERE panel_id = ?').run(id);
      savedPanelsDb().prepare('DELETE FROM panel_asset_images WHERE panel_id = ?').run(id);
      savedPanelsDb().prepare('DELETE FROM saved_panels WHERE guild_id = ? AND id = ?').run(i.guildId, id);
    }
    await i.editReply(posted ? 'Listing posted, but tracking could not be saved.' :
      /^(Enter designer|Use a|Use an|Could not download)/.test(error.message) ? error.message : 'Could not post the build listing.');
  }
  return true;
}

export async function handlePanelManagement(i) {
  if (!['idcheck', 'editpanel'].includes(i.commandName)) return false;
  if (!i.guildId || !hasBotAdminRole(i.member, i.guildId)) {
    if (i.isAutocomplete()) await i.respond([]);
    else await i.reply({ content: 'You need the bot admin role to manage panels.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (i.isAutocomplete()) {
    await i.respond(panelIds(i.guildId, i.options.getFocused()));
    return true;
  }
  if (!i.isChatInputCommand()) return false;
  if (i.commandName === 'idcheck') {
    const id = resolvePanelId(i.guildId, i.options.getString('panel'));
    await i.reply({ content: validPanelId(i.guildId, id) ? 'Panel ID · `' + numericPanelId(i.guildId, id) + '`' : 'Select a valid panel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const id = resolvePanelId(i.guildId, i.options.getString('id')?.trim());
  const title = i.options.getString('title');
  const body = i.options.getString('text');
  if (!validPanelId(i.guildId, id) || (title == null && body == null)) {
    await i.editReply('Enter a valid panel ID and a title or text.');
    return true;
  }
  const previous = panelOverride(i.guildId, id);
  savedPanelsDb().prepare('INSERT OR REPLACE INTO panel_overrides VALUES (?, ?, ?, ?)')
    .run(i.guildId, id, title ?? previous?.title ?? null, body ?? previous?.body ?? null);
  const rows = savedPanelsDb().prepare('SELECT channel_id, message_id FROM panel_messages WHERE guild_id = ? AND panel_id = ?')
    .all(i.guildId, id);
  let updated = 0;
  for (const row of rows) {
    try {
      const channel = await i.client.channels.fetch(row.channel_id);
      if (channel?.guildId !== i.guildId || !channel.messages) continue;
      const message = await channel.messages.fetch(row.message_id);
      if (message.author.id !== i.client.user.id) continue;
      let payload = message.flags.has(MessageFlags.IsComponentsV2)
        ? { flags: MessageFlags.IsComponentsV2, components: message.components.map(c => c.toJSON()) }
        : { embeds: message.embeds.map(e => e.toJSON()), components: message.components.map(c => c.toJSON()) };
      const listing = id.startsWith('saved:') && getSavedPanel(i.guildId, Number(id.slice(6)))?.definition.basepost;
      if (listing) {
        payload = basePostEditPayload(i.guildId, Number(id.slice(6)), !message.flags.has(MessageFlags.IsComponentsV2));
      } else payload = applyPanelEdit(payload, title, body);
      await message.edit(payload);
      updated++;
    } catch { /* Deleted or inaccessible messages can be skipped. */ }
  }
  await i.editReply('Panel saved. Updated ' + updated + ' tracked message(s).' +
    (updated < rows.length ? ' Some messages were unavailable.' : ''));
  return true;
}
const templates = {
  rename: { label: 'Ticket rename', text: '✏️ <@USER> renamed this ticket to **NAME**.', compact: true },
  oi: { label: '!oi · Ticket inactivity', title: 'Ticket Inactivity', text: 'Hey, staff are checking whether you’re still interested in your order. Press Still looking for trade? to continue the trade, or Cancel Trade to close the ticket.' },
  ticket: { label: 'Ticket center', title: 'Ticket Center', text: 'Choose a category to open a ticket.' },
  claim: { label: 'Ticket claimed', text: '<@USER> claimed this ticket.', compact: true },
  unclaim: { label: 'Ticket unclaimed', text: '<@USER> unclaimed this ticket.', compact: true },
  close: { label: 'Ticket closed', text: '🔒 Ticket closed by <@USER>.', compact: true },
  closerequest: { label: 'Close request', title: 'Close Request', text: '<@USER> has requested to close this ticket. Confirm if resolved.' },
  stockboard: { label: 'Spawner stockboard', title: 'Spawner Stockboard', text: '**Total spawners in stock** · 0' },
  rating: { label: 'Trade rating', title: 'Rate the trade', text: 'Customer, select a star rating for your Spawner Team experience and add a reason.' },
  spawner: { label: 'Spawner ticket', title: 'Spawner ticket', text: '**Buyer** · <@USER> | **Seller** · Trusted Spawner' },
  application: { label: 'Application', title: 'Applications', text: 'Review submitted applications.' },
  welcome: { label: 'Welcome', title: 'Welcome!', text: 'Welcome to the server, <@USER>!' },
  goodbye: { label: 'Goodbye', title: 'Goodbye', text: '<@USER> has left the server.' },
  giveaway: { label: 'Giveaway', title: 'Giveaway', text: '**Duration** · 1 hour' },
  moderation: { label: 'Moderation', title: 'Moderation', text: '**Member** · <@USER>\n**Reason** · Reason' },
  rank: { label: 'Rank', title: 'Rank', text: '**Level** · 0' },
  poll: { label: 'Poll', title: 'Poll', text: 'Enter your poll question.' },
  serverinfo: { label: 'Server info', title: 'Server information', text: 'Server details' },
  spawnerprices: { label: 'Spawner prices' },
  spawnerrules: { label: 'Spawner rules' },
  taxboard: { label: 'Tax board', title: 'Tax Board', text: '**Pending tax** · 0' },
  tradehistory: { label: 'Spawner trade history', title: 'Spawner Trade History', text: 'Trade history' },
  pricehistory: { label: 'Spawner price history', title: 'Spawner Price History', text: 'Price history' },
  traderprofile: { label: 'Trader profile', title: 'Trader Profile', text: 'Trader details' },
  toptraders: { label: 'Top traders', title: 'Top Traders', text: 'Completed trades' },
  spawnercalc: { label: 'Spawner calculator', title: 'Spawner Calculator', text: '**Quantity** · 1' },
  ticketsearch: { label: 'Ticket search', title: 'Ticket Search', text: 'Ticket history' },
  ticketopen: { label: 'Ticket opened', text: '🎫 Ticket opened.', compact: true },
  ticketcancel: { label: 'Ticket cancelled', text: '🔒 Ticket cancelled.', compact: true },
  keptopen: { label: 'Ticket kept open', text: '🔓 The close request was dismissed.', compact: true },
  closecountdown: { label: 'Ticket closing', text: '🔒 Ticket closed · Deleting in 5 seconds.', compact: true },
  claimstatus: { label: 'Claim status', text: '<@USER> claimed this ticket.', compact: true },
  ratingreview: { label: 'Ticket staff rating', title: 'Ticket Staff Rating', text: '**Rating** · ⭐⭐⭐⭐⭐' },
  applicationaccepted: { label: 'Application accepted', title: 'Application accepted', text: 'Your application has been accepted.' },
  applicationdenied: { label: 'Application denied', title: 'Application denied', text: 'Your application has been denied.' },
  applicationreview: { label: 'Application review', title: 'Application Review', text: 'Review the submitted answers.' },
  levelup: { label: 'Level up', title: 'Level Up!', text: '🎉 <@USER> reached **Level 1**!' },
  rankcard: { label: 'Rank card', title: 'Rank', text: '**Level** · 0\n**Total XP** · 0' },
  leaderboard: { label: 'Level leaderboard', title: 'Level Leaderboard', text: 'No entries yet.' },
  messageleaderboard: { label: 'Message leaderboard', title: 'Message Leaderboard', text: 'No entries yet.' },
  vcleaderboard: { label: 'VC leaderboard', title: 'VC Leaderboard', text: 'No entries yet.' },
  multileaderboard: { label: 'Multi leaderboard', title: 'Leaderboard', text: 'Select a leaderboard.' },
  points: { label: 'Ticket points', title: 'Your Points', text: '**Lifetime** · 0' },
  giveawaywin: { label: 'Giveaway winner', text: '🎉 Congratulations <@USER>! You won the giveaway.', compact: true },
  giveawayclaim: { label: 'Giveaway claim', title: 'Giveaway prize claim', text: '<@USER> is here to claim their prize.' },
  giveawaylog: { label: 'Giveaway log', title: 'Giveaway Log', text: 'Giveaway details' },
  ban: { label: 'Ban', title: 'Member Banned', text: '**Member** · <@USER>\n**Reason** · None' },
  unban: { label: 'Unban', title: 'Member Unbanned', text: '**Member** · <@USER>' },
  kick: { label: 'Kick', title: 'Member Kicked', text: '**Member** · <@USER>\n**Reason** · None' },
  timeout: { label: 'Timeout', title: 'Member Timed Out', text: '**Member** · <@USER>\n**Reason** · None' },
  removetimeout: { label: 'Remove timeout', title: 'Timeout Removed', text: '**Member** · <@USER>' },
  softban: { label: 'Softban', title: 'Member Softbanned', text: '**Member** · <@USER>' },
  unsoftban: { label: 'Unsoftban', title: 'Softban Removed', text: '**Member** · <@USER>' },
  afk: { label: 'AFK', title: 'AFK', text: '💤 <@USER> is AFK.' },
  afkreturn: { label: 'AFK return', title: 'Welcome back', text: '<@USER> is no longer AFK.' },
  lock: { label: 'Channel lock', title: 'Channel Locked', text: 'This channel has been locked.' },
  unlock: { label: 'Channel unlock', title: 'Channel Unlocked', text: 'This channel has been unlocked.' },
  slowmode: { label: 'Slowmode', title: 'Slowmode Updated', text: 'Channel slowmode updated.' },
  pingprotect: { label: 'Ping protection', title: 'Ping Protection', text: '<@USER> cannot be pinged.' },
  legit: { label: 'Are we legit?', title: 'Are we legit? 🏆', text: '✅ = Yes\n❌ = No' },
  pollresults: { label: 'Poll results', title: 'Poll Results', text: '**Votes** · 0' },
  reminder: { label: 'Reminder', title: 'Reminder', text: 'Your reminder.' },
  reactionroles: { label: 'Reaction roles', title: 'Reaction Roles', text: 'Choose a role.' },
  welcomeconfig: { label: 'Welcome configuration', title: 'Welcome & Goodbye', text: 'Configure welcome and goodbye messages.' },
  commanddenied: { label: 'Permission denied', text: 'You dont have permission to use this please ask a Admin to give u permission.', compact: true },
};

export const panelAddCommand = new SlashCommandBuilder().setName('paneladd')
  .setDescription('Send a custom or existing panel to this channel.')
  .addStringOption(o => o.setName('title').setDescription('Panel title').setMaxLength(256))
  .addStringOption(o => o.setName('text').setDescription('Panel text').setMaxLength(3000))
  .addStringOption(o => o.setName('template').setDescription('Choose a saved panel or built-in panel').setAutocomplete(true))
  .addStringOption(o => o.setName('source').setDescription('Link to any existing bot panel in this server').setMaxLength(200));

export function panelAddPayload({ title, text, template, source } = {}) {
  const example = templates[template];
  if (source) {
    const data = structuredClone(source);
    const disable = component => {
      delete component.id;
      if (component.type === 2 || [3, 5, 6, 7, 8].includes(component.type)) component.disabled = true;
      for (const child of component.components ?? []) disable(child);
      if (component.accessory) disable(component.accessory);
    };
    if (data.v2) {
      const components = data.components ?? [];
      components.forEach(disable);
      if (components[0]?.type === 17) components[0].accent_color = GOLD;
      const findText = list => {
        for (const component of list) {
          if (component.type === 10) return component;
          const found = findText(component.components ?? []);
          if (found) return found;
        }
      };
      if (title || text) {
        const first = findText(components);
        const content = [title ? '## ' + title : null, text || null].filter(Boolean).join('\n');
        if (first) first.content = content;
        else components.unshift({ type: 10, content });
      }
      return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: noPings };
    }
    const embeds = (data.embeds ?? []).map(embed => ({ ...embed, color: GOLD }));
    if (!embeds.length) throw new Error('The source has no panel.');
    if (title) embeds[0].title = title;
    if (text) embeds[0].description = text;
    const components = data.components ?? [];
    components.forEach(disable);
    return { embeds, ...(components.length ? { components } : {}), allowedMentions: noPings };
  }
  const heading = title ?? example?.title;
  const body = text ?? example?.text;
  if (!heading && !body) throw new Error('Enter a title, text, or valid template.');
  if (example?.compact && !title) {
    return { embeds: [{ color: GOLD, description: body }], allowedMentions: noPings };
  }
  const content = [heading ? '## ' + heading : null, body].filter(Boolean).join('\n');
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: noPings,
    components: [new ContainerBuilder().setAccentColor(GOLD).addTextDisplayComponents(new TextDisplayBuilder().setContent(content))] };
}

export async function handlePanelAdd(i) {
  if (i.commandName !== 'paneladd') return false;
  if (!i.guildId || !hasBotAdminRole(i.member, i.guildId)) {
    if (i.isAutocomplete()) await i.respond([]);
    else await i.reply({ content: 'You need the bot admin role to post panels.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (i.isAutocomplete()) {
    const query = i.options.getFocused().toLowerCase();
    await i.respond(panelChoices(i.guildId, query));
    return true;
  }
  if (!i.isChatInputCommand()) return false;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    let title = i.options.getString('title')?.trim() || null;
    let text = i.options.getString('text')?.trim() || null;
    let selection = i.options.getString('template');
    if (/^\d{16}$/.test(selection ?? '')) {
      selection = resolvePanelId(i.guildId, selection);
      if (!selection) throw new Error('Choose a valid panel ID.');
      if (selection.startsWith('builtin:')) selection = selection.slice(8);
    }
    const link = i.options.getString('source');
    const saved = /^saved:\d+$/.test(selection ?? '') ? getSavedPanel(i.guildId, Number(selection.slice(6))) : null;
    if (selection?.startsWith('saved:') && !saved) throw new Error('Choose a saved panel from this server.');
    if (saved && link) throw new Error('Choose a template or a source message.');
    if (saved) {
      title ??= saved.definition.title;
      text ??= saved.definition.text;
    }
    if (saved?.definition.basepost) {
      if (i.options.getString('title') || i.options.getString('text')) throw new Error('Choose /editpanel to change a saved build listing.');
      const message = await i.channel.send(basePostPayload(i.guildId, saved.id));
      rememberPanel(i.guildId, 'saved:' + saved.id, message);
      await i.editReply('Build listing posted.');
      return true;
    }
    const template = saved ? saved.definition.template : selection;
    if (template && !templates[template]) throw new Error('Choose a valid template.');
    if (link && template) throw new Error('Choose a template or a source message.');
    const panelId = saved ? 'saved:' + saved.id : template ? 'builtin:' + template : null;
    const overrides = panelId && panelOverride(i.guildId, panelId);
    const sendTracked = async payload => {
      const message = await i.channel.send(overrides ? applyPanelEdit(payload, overrides.title, overrides.body) : payload);
      rememberPanel(i.guildId, panelId, message);
      return message;
    };
    const panelChannel = { id: i.channel.id, send: sendTracked };
    const live = ['ticket', 'application', 'serverinfo', 'spawnerprices', 'stockboard', 'spawnerrules', 'oi'];
    if (template && live.includes(template) && !title && !text) {
      if (template === 'ticket') {
        const role = getTicketPrimaryStaffRole(i.guildId);
        if (!role || role === i.guildId) throw new Error('Choose a primary staff role in /configurestaffrole first.');
        await sendTracked({ flags: MessageFlags.IsComponentsV2, components: [ticketCenterPanel(role, i.guildId)], allowedMentions: noPings });
      } else if (template === 'application') await postApplicationPanelToChannel(panelChannel, i.guild);
      else if (template === 'serverinfo') await sendTracked(serverInfoPanel(i.guild, await i.guild.fetchOwner().catch(() => null)));
      else await postSpawnerPanelTemplate(panelChannel, i.guildId, template);
      await i.editReply('Panel posted.');
      return true;
    }
    let source = saved?.definition.source;
    if (link) {
      const match = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)$/.exec(link.trim());
      if (!match || match[1] !== i.guildId) throw new Error('Use a message link from this server.');
      const channel = await i.client.channels.fetch(match[2]);
      if (!channel || channel.guildId !== i.guildId || !channel.messages ||
          !channel.permissionsFor(i.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
        throw new Error('You cannot access that source message.');
      }
      const message = await channel.messages.fetch(match[3]);
      if (message.author?.id !== i.client.user.id) throw new Error('The source must be a panel sent by this bot.');
      source = { v2: message.flags.has(MessageFlags.IsComponentsV2), components: message.components.map(c => c.toJSON()),
        embeds: message.embeds.map(e => e.toJSON()) };
    }
    const defaultText = template === 'rename' ? '✏️ <@' + i.user.id + '> renamed this ticket to **' + i.channel.name + '**.'
      : templates[template]?.text;
    const payload = panelAddPayload({ title, text: (text ?? defaultText)?.replaceAll('<@USER>', '<@' + i.user.id + '>'), template, source });
    const message = await sendTracked(payload);
    let created;
    if (!saved && (title || text || link)) {
      try {
        created = savePanelDefinition(i.guildId, i.user.id, { title, text, template, source });
        rememberPanel(i.guildId, 'saved:' + created.id, message);
      } catch {
        await i.editReply('Panel posted, but it could not be saved. Check the bot’s database permissions.');
        return true;
      }
    }
    await i.editReply((created ? 'Panel posted and saved as **' + created.label.replace(/\*/g, '') + '**.' : 'Panel posted.') +
      (source?.components?.length ? ' Copied controls are disabled.' : ''));
  } catch (error) {
    await i.editReply(error.message?.startsWith('Use a message') || error.message?.startsWith('Use a claimed') ||
      error.message?.startsWith('Choose a private') || error.message?.startsWith('Choose a primary') || error.message?.startsWith('You cannot') ||
      error.message?.startsWith('The source') || error.message?.startsWith('Enter a') || error.message?.startsWith('Choose')
      ? error.message : 'Could not post the panel. Check the message link and channel permissions.');
  }
  return true;
}

import { initTags, handleTags, allowed as tagAllowed, denial as tagDenial } from './spawner-tags.js';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { brandedPanelEmbed } from './panel-brand.js';
import { hasBotAdminRole } from './admin-role.js';
import { chartRanges } from './spawner-price-chart.js';
import { observedPrices, renderSpawnerLineChart } from './spawner-line-chart.js';
import { spawnerGuideCommand, handleSpawnerGuide } from './spawner-guide.js';
import { stockCommands, initStockboard, handleStockInteraction, tickStockChecks, reportedStock, saveMemberStock, forceStockTotal, removeStockTotal, sendTargetedStockCheck, stockResetTime, stockChecksEnabled, setStockChecksEnabled, requestRemainingStock, recoverRemainingStockPrompts, stockBoardPanel,
  sendTicketStockBoard, refreshTicketStockBoards, refreshStockBoards, removeLegacyTicketStockButtons } from './stockboard.js';
import { getTicketLogChannels, tryClearTicketClaim } from './ticket-points.js';
import { saveConfiguration } from './configuration-backup.js';
import { taxBoardCommand, forceTaxCommand, taxHistoryCommand, traderProfileCommand, taxRemindCommand,
  initSpawnerTax, handleSpawnerTaxInteraction, recordSpawnerTax, recoverSpawnerTax, refreshTaxBoards } from './spawner-tax.js';
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, ContainerBuilder, EmbedBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder,
  RoleSelectMenuBuilder, SectionBuilder, SeparatorBuilder, TextDisplayBuilder, ThumbnailBuilder,
  MessageFlags, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';

const db = new DatabaseSync(fileURLToPath(new URL('./spawner-market.sqlite', import.meta.url)));
const settingsBackupTopic = 'control-bot:spawner-settings:v1';
const settingsStorage = new Map();
const settingsWrites = new Map();
const settingColumns = ['layout', 'manager_role', 'primary_role', 'trusted_role', 'blacklist_role', 'stock_blacklist_role', 'stock_checks_enabled',
  'log_channel', 'price_log_channel', 'tax_proof_channel', 'trusted_channel', 'team_channel'];

function spawnerSettingsSnapshot(guildId) {
  const settings = db.prepare('SELECT * FROM market_settings WHERE guild_id = ?').get(guildId);
  return { version: 1, guildId, settings: settings ?? null,
    categories: db.prepare('SELECT kind, side, category_id FROM spawner_ticket_categories WHERE guild_id = ?').all(guildId) };
}

export function restoreSpawnerSettingsSnapshot(guildId, snapshot) {
  if (snapshot?.version !== 1 || snapshot.guildId !== guildId || !Array.isArray(snapshot.categories)) return false;
  transaction(() => {
    if (snapshot.settings) {
      const columns = settingColumns.filter(c => Object.hasOwn(snapshot.settings, c));
      if (columns.length) db.prepare('INSERT INTO market_settings (guild_id, ' + columns.join(', ') +
        ') VALUES (?, ' + columns.map(() => '?').join(', ') + ') ON CONFLICT(guild_id) DO UPDATE SET ' +
        columns.map(c => c + ' = excluded.' + c).join(', '))
        .run(guildId, ...columns.map(c => snapshot.settings[c]));
    }
    db.prepare('DELETE FROM spawner_ticket_categories WHERE guild_id = ?').run(guildId);
    const insert = db.prepare('INSERT INTO spawner_ticket_categories (guild_id, kind, side, category_id) VALUES (?, ?, ?, ?)');
    for (const c of snapshot.categories) {
      if (['trusted', 'team'].includes(c.kind) && ['buy', 'sell'].includes(c.side) && /^\d{17,20}$/.test(c.category_id))
        insert.run(guildId, c.kind, c.side, c.category_id);
    }
  });
  return true;
}

async function openSpawnerSettingsStorage(guild, create = false) {
  if (settingsStorage.has(guild.id)) return settingsStorage.get(guild.id);
  const channels = await guild.channels.fetch();
  let channel = channels.find(c => c?.type === ChannelType.GuildText && c.topic === settingsBackupTopic);
  if (!channel && create) channel = await guild.channels.create({
    name: 'bot-spawner-settings', type: ChannelType.GuildText, topic: settingsBackupTopic,
    permissionOverwrites: [
      { id: guild.id, deny: ['ViewChannel'] },
      { id: guild.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
      { id: guild.ownerId, allow: ['ViewChannel', 'ReadMessageHistory'] },
    ],
  });
  if (!channel) return null;
  const messages = await channel.messages.fetch({ limit: 100 });
  const message = messages.find(m => m.author.id === guild.client.user.id && m.content.startsWith('spawner-settings:v1\n'));
  if (message) restoreSpawnerSettingsSnapshot(guild.id, JSON.parse(message.content.slice('spawner-settings:v1\n'.length)));
  const storage = { channel, message: message ?? null };
  settingsStorage.set(guild.id, storage);
  return storage;
}

export async function restoreSpawnerSettings(client, guildId) {
  const guild = await client.guilds.fetch(guildId);
  return openSpawnerSettingsStorage(guild);
}

async function backupSpawnerSettings(guild) {
  const previous = settingsWrites.get(guild.id) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    const storage = await openSpawnerSettingsStorage(guild, true);
    const content = 'spawner-settings:v1\n' + JSON.stringify(spawnerSettingsSnapshot(guild.id));
    storage.message = storage.message
      ? await storage.message.edit({ content, allowedMentions: { parse: [] } })
      : await storage.channel.send({ content, allowedMentions: { parse: [] } });
  });
  settingsWrites.set(guild.id, write);
  try { await write; } finally { if (settingsWrites.get(guild.id) === write) settingsWrites.delete(guild.id); }
}
const spawnerLogColumns = { trade: 'log_channel', price: 'price_log_channel', tax: 'tax_proof_channel' };
export function getSpawnerLogChannel(guildId, kind) {
  const column = spawnerLogColumns[kind];
  if (!column) throw new Error('Unknown spawner log');
  return db.prepare('SELECT ' + column + ' AS channel FROM market_settings WHERE guild_id = ?').get(guildId)?.channel ?? null;
}
export function setSpawnerLogChannel(guildId, kind, channelId) {
  const column = spawnerLogColumns[kind];
  if (!column) throw new Error('Unknown spawner log');
  db.prepare('INSERT INTO market_settings (guild_id, ' + column + ') VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET ' +
    column + ' = excluded.' + column).run(guildId, channelId);
}
export async function postSpawnerPanelTemplate(channel, guild, template) {
  if (template === 'spawnerprices') {
    const message = await channel.send(await marketPageWithChart(guild));
    db.prepare('INSERT OR REPLACE INTO market_panels (channel_id, message_id, guild_id) VALUES (?, ?, ?)')
      .run(channel.id, message.id, guild);
    return true;
  }
  if (template === 'stockboard') {
    const message = await channel.send(stockBoardPanel(db, guild, spawnerIcon));
    db.prepare('INSERT OR IGNORE INTO stock_boards VALUES (?, ?, ?)').run(guild, channel.id, message.id);
    return true;
  }
  if (template === 'spawnerrules') { await channel.send(spawnerRulesPanel()); return true; }
  if (template === 'oi') {
    const post = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND ticket_id = ? AND kind = 'team' AND status = 'claimed'")
      .get(guild, channel.id);
    if (!post) throw new Error('Use a claimed Spawner Team ticket for the live !oi panel.');
    await channel.send(idleNotice(post, false, true));
    return true;
  }
  return false;
}
async function createMarketSpawnerTicket(guild, options) {
  const { createSpawnerOrderTicket } = await import('./tickets.js');
  const channel = await createSpawnerOrderTicket(guild, options);
  db.prepare('INSERT OR IGNORE INTO spawner_ticket_activity (guild_id, key, channel_id, opened_at) VALUES (?, ?, ?, ?)')
    .run(guild.id, options.key, channel.id, Date.now());
  void refreshStockEditorPanels(guild.client, guild.id).catch(error => console.warn('Could not refresh stock panels.', error.code ?? error.message));
  try { await sendTicketStockBoard(db, guild.id, channel, options.key, spawnerIcon); }
  catch (error) { console.warn('Could not send ticket stockboard.', error.code ?? error.message); }
  return channel;
}
initSpawnerTax(db);
initStockboard(db);
initTags(db);
db.exec(`
  CREATE TABLE IF NOT EXISTS spawners (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL,
    quick_buy INTEGER NOT NULL, quick_sell INTEGER NOT NULL, stock INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, key)
  );
  CREATE TABLE IF NOT EXISTS spawner_prices (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, hour INTEGER NOT NULL, price INTEGER NOT NULL,
    PRIMARY KEY (guild_id, key, hour)
  );
  CREATE TABLE IF NOT EXISTS market_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    key TEXT NOT NULL, side TEXT NOT NULL, quantity INTEGER NOT NULL, remaining INTEGER NOT NULL,
    minimum INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS market_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, buy_id INTEGER NOT NULL,
    sell_id INTEGER NOT NULL, quantity INTEGER NOT NULL, expires INTEGER NOT NULL,
    buyer_ok INTEGER NOT NULL DEFAULT 0, seller_ok INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, price INTEGER, UNIQUE(buy_id, sell_id)
  );
  CREATE TABLE IF NOT EXISTS quick_fulfillment (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    key TEXT NOT NULL, side TEXT NOT NULL, quantity INTEGER NOT NULL, price INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
  );
  CREATE TABLE IF NOT EXISTS market_settings (guild_id TEXT PRIMARY KEY, log_channel TEXT);
  CREATE TABLE IF NOT EXISTS market_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    key TEXT NOT NULL, side TEXT NOT NULL, quantity INTEGER NOT NULL, minimum INTEGER NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS market_panels (
    channel_id TEXT NOT NULL, message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, page INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS spawner_ticket_links (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, channel_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, key, channel_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_ticket_activity (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, channel_id TEXT NOT NULL, opened_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_stock_editor_channels (
    guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, PRIMARY KEY (guild_id, channel_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_stock_editor_messages (
    guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, position INTEGER NOT NULL,
    message_id TEXT NOT NULL, signature TEXT NOT NULL DEFAULT '', PRIMARY KEY (guild_id, channel_id, position)
  );
  CREATE TABLE IF NOT EXISTS market_order_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, kind TEXT NOT NULL,
    source_id INTEGER NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL, side TEXT NOT NULL,
    quantity INTEGER NOT NULL, ign TEXT NOT NULL, ticket_id TEXT, channel_id TEXT NOT NULL,
    message_id TEXT, claimed_by TEXT, status TEXT NOT NULL DEFAULT 'waiting',
    UNIQUE(guild_id, kind, source_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_ticket_price_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, post_id INTEGER NOT NULL,
    price_each INTEGER NOT NULL, status TEXT NOT NULL, message_id TEXT, close_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS spawner_ticket_price_offers_pending
    ON spawner_ticket_price_offers(guild_id, post_id, status);
  CREATE TABLE IF NOT EXISTS spawner_ticket_categories (
    guild_id TEXT NOT NULL, kind TEXT NOT NULL, side TEXT NOT NULL, category_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, kind, side)
  );
  CREATE TABLE IF NOT EXISTS spawner_completion_answers (
    trade_id INTEGER NOT NULL, user_id TEXT NOT NULL, vouch TEXT, trusted TEXT, more TEXT,
    PRIMARY KEY (trade_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_trade_ratings (
    trade_id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    staff_id TEXT, stars INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL,
    log_sent INTEGER NOT NULL DEFAULT 0, dm_sent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS spawner_staff_igns (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, ign TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS spawner_price_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, key TEXT NOT NULL,
    side TEXT NOT NULL, old_price INTEGER NOT NULL, new_price INTEGER NOT NULL,
    actor_id TEXT NOT NULL, changed_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS spawner_chart_samples (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, side TEXT NOT NULL, bucket INTEGER NOT NULL,
    sampled_at INTEGER NOT NULL, price INTEGER NOT NULL,
    PRIMARY KEY (guild_id, key, side, bucket)
  );
`);
try { db.exec('ALTER TABLE market_panels ADD COLUMN page INTEGER NOT NULL DEFAULT 0'); }
catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }
try { db.exec('ALTER TABLE market_settings ADD COLUMN layout TEXT'); }
catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }
for (const [table, column, definition] of [
  ['market_panels', 'chart_range', "TEXT NOT NULL DEFAULT '24h'"],
  ['market_panels', 'chart_side', "TEXT NOT NULL DEFAULT 'buy'"],
  ['market_panels', 'chart_key', "TEXT NOT NULL DEFAULT 'skeleton'"],
  ['market_settings', 'manager_role', 'TEXT'], ['market_settings', 'primary_role', 'TEXT'],
  ['market_settings', 'trusted_role', 'TEXT'],
  ['market_settings', 'blacklist_role', 'TEXT'],
  ['market_settings', 'stock_blacklist_role', 'TEXT'],
  ['market_settings', 'stock_checks_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  ['market_settings', 'price_log_channel', 'TEXT'],
  ['market_settings', 'trusted_channel', 'TEXT'], ['market_settings', 'team_channel', 'TEXT'],
  ['market_settings', 'tax_proof_channel', 'TEXT'],
  ['market_drafts', 'ign', "TEXT NOT NULL DEFAULT 'Not provided'"],
  ['market_drafts', 'route', "TEXT NOT NULL DEFAULT 'trusted'"],
  ['market_order_posts', 'response_due', 'INTEGER'],
  ['market_order_posts', 'idle_due', 'INTEGER'],
  ['market_order_posts', 'idle_ticket_notice', 'INTEGER NOT NULL DEFAULT 0'],
  ['market_order_posts', 'idle_dm_notice', 'INTEGER NOT NULL DEFAULT 0'],
  ['market_order_posts', 'requeue_at', 'INTEGER'],
  ['market_order_posts', 'requeue_notice', 'INTEGER NOT NULL DEFAULT 0'],
  ['market_order_posts', 'customer_confirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['market_order_posts', 'staff_confirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['market_order_posts', 'trade_staff_id', 'TEXT'],
  ['market_order_posts', 'created_at', 'INTEGER'],
  ['market_order_posts', 'closed_at', 'INTEGER'],
  ['market_order_posts', 'price_each', 'INTEGER'],
  ['market_order_posts', 'middleman_requested', 'INTEGER NOT NULL DEFAULT 0'],
  ['spawners', 'hidden', 'INTEGER NOT NULL DEFAULT 0'],
  ['spawners', 'minimum_quantity', 'INTEGER NOT NULL DEFAULT 8'],
]) {
  try { db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition); }
  catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }
}
db.exec(`CREATE TRIGGER IF NOT EXISTS market_post_created AFTER INSERT ON market_order_posts
  WHEN NEW.created_at IS NULL BEGIN
    UPDATE market_order_posts SET created_at = unixepoch() * 1000 WHERE id = NEW.id;
  END;
  CREATE TRIGGER IF NOT EXISTS market_post_closed AFTER UPDATE OF status ON market_order_posts
  WHEN NEW.status IN ('fulfilled', 'cancelled', 'filled') AND OLD.status NOT IN ('fulfilled', 'cancelled', 'filled') BEGIN
    UPDATE market_order_posts SET closed_at = unixepoch() * 1000 WHERE id = NEW.id;
  END;`);
db.exec(`INSERT OR IGNORE INTO spawner_ticket_activity (guild_id, key, channel_id, opened_at)
  SELECT guild_id, key, channel_id, 0 FROM spawner_ticket_links;
  INSERT OR IGNORE INTO spawner_ticket_activity (guild_id, key, channel_id, opened_at)
  SELECT guild_id, key, ticket_id, COALESCE(created_at, 0) FROM market_order_posts WHERE ticket_id IS NOT NULL;`);
db.exec(`UPDATE market_order_posts SET customer_confirmed = 0
  WHERE status = 'claimed' AND customer_confirmed = 1
    AND NOT EXISTS (SELECT 1 FROM spawner_trade_ratings r WHERE r.trade_id = market_order_posts.id)`);
try {
  db.exec('ALTER TABLE quick_fulfillment ADD COLUMN stock_reserved INTEGER NOT NULL DEFAULT 0');
  // Older pending buy orders already deducted their stock.
  db.exec("UPDATE quick_fulfillment SET stock_reserved = CASE WHEN side = 'buy' THEN 1 ELSE -1 END WHERE status = 'pending'");
} catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }

const HOUR = 3600000, DAY = 24 * HOUR, OFFER_TIME = 4 * HOUR;
db.prepare("UPDATE market_order_posts SET idle_due = NULL, requeue_at = NULL WHERE kind = 'trusted'").run();
db.prepare("UPDATE market_order_posts SET idle_due = COALESCE(response_due, ?) WHERE kind = 'team' AND status = 'claimed' AND idle_due IS NULL AND idle_ticket_notice = 0 AND idle_dm_notice = 0")
  .run(Date.now() + DAY);
const defaults = [
  ['skeleton', 'Skeleton Spawner', 16000000, 17000000, 15000000],
  ['iron-golem', 'Iron Golem Spawner', 76500000, 89500000, 63500000],
  ['zombified-piglin', 'Zombified Piglin Spawner', 172500000, 197500000, 147500000],
  ['creeper', 'Creeper Spawner', 51000000, 58500000, 43500000],
  ['blaze', 'Blaze Spawner', 212500000, 275000000, 150000000],
  ['cow', 'Cow Spawner', 95000000, 120000000, 70000000],
  ['pig', 'Pig Spawner', 32500000, 40000000, 25000000],
  ['zombie', 'Zombie Spawner', 72500000, 100000000, 45000000],
  ['spider', 'Spider Spawner', 187500000, 275000000, 100000000],
];
const noPings = { parse: [], repliedUser: false };
export function getTrustedSpawnerTicketIds(guildId) {
  return new Set(db.prepare("SELECT ticket_id FROM market_order_posts WHERE guild_id = ? AND kind = 'trusted' AND status = 'claimed' AND ticket_id IS NOT NULL")
    .all(guildId).map(row => row.ticket_id));
}
export function getSpawnerTicketPanelSettings(guildId) {
  return new Map(db.prepare("SELECT id, ticket_id, kind, side, quantity, key, trade_staff_id FROM market_order_posts WHERE guild_id = ? AND ticket_id IS NOT NULL AND status IN ('claimed', 'waiting')")
    .all(guildId).map(row => [row.ticket_id, { ...row, name: getType(guildId, row.key)?.name ?? row.key, icon: spawnerIcon(guildId, row.key) }]));
}
const privateFlag = MessageFlags.Ephemeral;
const money = n => '$' + (n / 1000000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 3 }) + 'm';
const abbreviatedPrice = n => {
  const [scale, suffix] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
    .find(([value]) => Math.abs(n) >= value) ?? [1, ''];
  return '$' + (n / scale).toLocaleString('en-US', {
    minimumFractionDigits: suffix ? 1 : 0, maximumFractionDigits: 3,
  }) + suffix;
};
const compactMoney = n => {
  const [scale, suffix] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']].find(([scale]) => n >= scale) ?? [1, ''];
  return '$' + (n / scale).toLocaleString('en-US', { maximumFractionDigits: 12 }) + suffix;
};
const hour = () => Math.floor(Date.now() / HOUR) * HOUR;
const spawnerIcons = {
  skeleton: '💀', 'iron-golem': '🗿', 'zombified-piglin': '🐷', creeper: '💥',
  blaze: '🔥', cow: '🐄', pig: '🐖', zombie: '🧟', spider: '🕷️',
};
const emojiFile = new URL('./spawner-server-emojis.json', import.meta.url);
const serverEmojis = existsSync(emojiFile) ? JSON.parse(readFileSync(emojiFile, 'utf8')) : {};
const applicationEmojiFile = new URL('./spawner-emojis.json', import.meta.url);
const applicationSpawners = existsSync(applicationEmojiFile) ? JSON.parse(readFileSync(applicationEmojiFile, 'utf8')) : {};
const spawnerPanelIcon = guild => {
  const emoji = applicationSpawners.panel ?? (serverEmojis.guildId === guild ? serverEmojis.panelEmoji : null);
  return emoji ? `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>` : '📦';
};
const spawnerIcon = (guild, key) => {
  const emoji = applicationSpawners[key] ?? (serverEmojis.guildId === guild ? serverEmojis.emojis?.[key] : null);
  return emoji ? `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>` : (spawnerIcons[key] ?? '📦');
};
const tradeEmojiFile = new URL('./trade-emojis.json', import.meta.url);
const tradeEmojis = existsSync(tradeEmojiFile) ? JSON.parse(readFileSync(tradeEmojiFile, 'utf8')) : {};
const tradeEmoji = (key, fallback) => tradeEmojis[key]?.id ? `<:${tradeEmojis[key].name}:${tradeEmojis[key].id}>` : fallback;
const marketLayout = guild => db.prepare('SELECT layout FROM market_settings WHERE guild_id = ?').get(guild)?.layout ?? 'dropdown';
export function setMarketLayout(guild, layout) {
  if (!['dropdown', 'buttons'].includes(layout)) throw new Error('Invalid market layout');
  db.prepare('INSERT INTO market_settings (guild_id, layout) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET layout = excluded.layout')
    .run(guild, layout);
}
const marketEmbed = (title, description = '') => brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
  .setTitle(title).setDescription(description));
function marketPayload(data) {
  if (!data.embeds?.length) return data;
  const { embeds, components = [], ...rest } = data;
  const embed = embeds[0].toJSON();
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## ' + embed.title + '\n' + embed.description));
  if (components.length) panel.addActionRowComponents(...components);
  return { ...rest, flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
const privateReply = (i, data) => {
  const payload = marketPayload(data);
  return i.reply({ ...payload, flags: privateFlag | (payload.flags ?? 0), allowedMentions: noPings });
};
function updateMarket(i, data) {
  const legacy = i.message?.flags && !i.message.flags.has(MessageFlags.IsComponentsV2);
  return i.update(legacy ? { ...data, content: null, embeds: [] } : data);
}
const button = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder()
  .setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style).setDisabled(disabled);
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const getType = (guild, key) => db.prepare('SELECT * FROM spawners WHERE guild_id = ? AND key = ?').get(guild, key);
const types = guild => db.prepare('SELECT * FROM spawners WHERE guild_id = ? ORDER BY rowid').all(guild);
export function sortSpawnerStockPanels(spawners, counts) {
  return [...spawners].sort((a, b) => (counts.get(a.key) ?? 0) - (counts.get(b.key) ?? 0) || a.name.localeCompare(b.name));
}
function stockEditorTypes(guild) {
  const counts = new Map(db.prepare('SELECT key, COUNT(*) AS count FROM spawner_ticket_activity WHERE guild_id = ? GROUP BY key')
    .all(guild).map(row => [row.key, row.count]));
  return sortSpawnerStockPanels(types(guild).filter(type => !type.hidden), counts);
}
export function stockEditorPanel(guild, type, stock) {
  const panel = new ContainerBuilder().setAccentColor(0x20bd80)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## ' + spawnerIcon(guild, type.key) + ' ' + type.name +
      '\n🛒 **Buy price:** ' + abbreviatedPrice(type.quick_buy) + '\n💰 **Sell price:** ' + abbreviatedPrice(type.quick_sell) +
      '\n🔄 **Available for:** Buy & Sell\n**Stock:** ' + stock.toLocaleString('en-US')))
    .addActionRowComponents(row(
      button('stock:own:' + guild + ':' + type.key, 'Your Stock', ButtonStyle.Success),
      button('market:stockedit:sell:' + type.key, 'Set Sell Price'),
      button('market:stockedit:buy:' + type.key, 'Set Buy Price'),
      button('market:stocktrade:' + type.key, 'Buy/Sell', ButtonStyle.Primary)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
const stockEditorLocks = new Map();
export function refreshStockEditorPanels(client, guild, force = false) {
  if (!client) return Promise.resolve();
  const previous = stockEditorLocks.get(guild) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const channels = db.prepare('SELECT channel_id FROM spawner_stock_editor_channels WHERE guild_id = ?').all(guild);
    if (!channels.length) return;
    const list = stockEditorTypes(guild), stock = reportedStock(db, guild);
    for (const { channel_id: channelId } of channels) {
      try {
        const channel = await client.channels.fetch(channelId);
        if (channel?.guildId !== guild || !channel.isSendable()) continue;
        const slots = db.prepare('SELECT * FROM spawner_stock_editor_messages WHERE guild_id = ? AND channel_id = ? ORDER BY position')
          .all(guild, channelId);
        for (let position = 0; position < Math.max(list.length, slots.length); position++) {
          const type = list[position], slot = slots[position];
          const payload = type ? stockEditorPanel(guild, type, stock.get(type.key) ?? 0) : {
            flags: MessageFlags.IsComponentsV2, components: [new ContainerBuilder().setAccentColor(0x20bd80)
              .addTextDisplayComponents(new TextDisplayBuilder().setContent('Spawner unavailable.'))], allowedMentions: noPings,
          };
          const signature = JSON.stringify(payload);
          if (!force && slot?.signature === signature) continue;
          let message;
          if (slot) {
            try { message = await channel.messages.fetch(slot.message_id); }
            catch (error) { if (error.code !== 10008) throw error; }
          }
          if (message) await message.edit(payload);
          else message = await channel.send(payload);
          db.prepare(`INSERT INTO spawner_stock_editor_messages VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(guild_id, channel_id, position) DO UPDATE SET message_id = excluded.message_id, signature = excluded.signature`)
            .run(guild, channelId, position, message.id, signature);
        }
      } catch (error) { console.warn('Could not refresh spawner stock panel.', error.code ?? error.message); }
    }
  });
  stockEditorLocks.set(guild, task);
  return task.finally(() => { if (stockEditorLocks.get(guild) === task) stockEditorLocks.delete(guild); });
}
async function postStockEditor(i) {
  if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
    await privateReply(i, { content: 'Only spawner managers or bot admins can post stock panels.' }); return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  seed(i.guildId);
  db.prepare('INSERT OR IGNORE INTO spawner_stock_editor_channels VALUES (?, ?)').run(i.guildId, i.channelId);
  await refreshStockEditorPanels(i.client, i.guildId, true);
  const count = db.prepare('SELECT COUNT(*) AS n FROM spawner_stock_editor_messages WHERE guild_id = ? AND channel_id = ?')
    .get(i.guildId, i.channelId).n;
  await i.editReply(count ? 'Stock panels saved in this channel · ' + count + ' panel(s).' :
    'Could not post stock panels. Check my View Channel, Send Messages and Embed Links permissions.');
}
function stockView(guild, key, page = 0) {
  const type = getType(guild, key);
  const entries = db.prepare(`SELECT s.user_id, s.quantity, i.ign FROM stock_inventory s
    LEFT JOIN spawner_staff_igns i ON i.guild_id = s.guild_id AND i.user_id = s.user_id
    WHERE s.guild_id = ? AND s.key = ? AND s.quantity > 0 ORDER BY s.quantity DESC, s.user_id`).all(guild, key);
  const pages = Math.max(1, Math.ceil(entries.length / 20));
  page = Math.max(0, Math.min(Number(page) || 0, pages - 1));
  const lines = entries.slice(page * 20, page * 20 + 20).map(e => `<@${e.user_id}> · **${e.quantity}** · IGN: ${e.ign ?? 'Not set'}`);
  const panel = new ContainerBuilder().setAccentColor(0x20bd80).addTextDisplayComponents(new TextDisplayBuilder().setContent(
    '## ' + (type?.name ?? key) + ' Stock\n**Total** · ' + (reportedStock(db, guild).get(key) ?? 0).toLocaleString('en-US') +
    '\n' + (lines.join('\n') || 'No stock reported.') + (pages > 1 ? '\n-# Page ' + (page + 1) + '/' + pages : '')));
  if (pages > 1) panel.addActionRowComponents(row(
    button('market:stockpage:' + key + ':' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('market:stockpage:' + key + ':' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
const spawnerRoles = guild => db.prepare('SELECT manager_role, primary_role, trusted_role, blacklist_role, stock_blacklist_role FROM market_settings WHERE guild_id = ?').get(guild) ?? {};
const hasRole = (member, role) => Boolean(role && member?.roles?.cache?.has(role));
async function isSpawnerBlacklisted(i) {
  const role = i.guildId && spawnerRoles(i.guildId).blacklist_role;
  if (!role) return false;
  if (i.member?.roles?.cache) return hasRole(i.member, role);
  const member = await i.guild?.members?.fetch(i.user.id);
  return hasRole(member, role) || Array.isArray(i.member?.roles) && i.member.roles.includes(role);
}
async function rejectSpawnerBlacklist(i) {
  if (!await isSpawnerBlacklisted(i)) return false;
  await privateReply(i, { content: 'You are blacklisted from opening spawner tickets.' });
  return true;
}
export function canConfigureSpawner(member, guild) {
  const roles = spawnerRoles(guild);
  return hasBotAdminRole(member, guild) || hasRole(member, roles.manager_role) || hasRole(member, roles.primary_role);
}
export const canManageSpawner = (member, guild) => hasBotAdminRole(member, guild) || hasRole(member, spawnerRoles(guild).manager_role);
const getOrder = id => db.prepare('SELECT * FROM market_orders WHERE id = ?').get(id);
const getOffer = id => db.prepare('SELECT * FROM market_offers WHERE id = ?').get(id);
const keyFor = name => name.toLowerCase().trim().replace(/ spawner$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

function seed(guild) {
  const insert = db.prepare('INSERT OR IGNORE INTO spawners (guild_id, key, name, price, quick_buy, quick_sell) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [key, name, price, buy, sell] of defaults) insert.run(guild, key, name, price, buy, sell);
  snapshot(guild);
}
function snapshot(guild) {
  db.prepare('INSERT OR IGNORE INTO spawner_prices (guild_id, key, hour, price) SELECT guild_id, key, ?, price FROM spawners WHERE guild_id = ?')
    .run(hour(), guild);
}
const CHART_INTERVAL = 5 * 60 * 1000;
function sampleChartPrices(guild, now = Date.now()) {
  const bucket = Math.floor(now / CHART_INTERVAL);
  const insert = db.prepare('INSERT OR IGNORE INTO spawner_chart_samples (guild_id, key, side, bucket, sampled_at, price) VALUES (?, ?, ?, ?, ?, ?)');
  for (const t of types(guild)) {
    insert.run(guild, t.key, 'buy', bucket, now, t.quick_buy);
    insert.run(guild, t.key, 'sell', bucket, now, t.quick_sell);
  }
  db.prepare('DELETE FROM spawner_chart_samples WHERE guild_id = ? AND sampled_at < ?').run(guild, now - 31 * DAY);
}
function priceInput(input) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmb])?$/i.exec((input || '').trim().replace(/^\$/, ''));
  if (!match) return null;
  const value = Number(match[1]) * ({ k: 1000, m: 1000000, b: 1000000000 }[match[2]?.toLowerCase()] ?? 1);
  return Number.isSafeInteger(value) && value > 0 && value <= 1000000000 ? value : null;
}
const quantity = value => /^\d+$/.test(String(value).trim()) && Number(value) >= 1 && Number(value) <= 100000 ? Number(value) : null;
export const spawnerMinimum = type => Math.max(1, Number(type?.minimum_quantity) || 8);
export const belowSpawnerMinimum = (type, qty) => Number.isInteger(qty) && qty < spawnerMinimum(type);
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function typeOption(o) {
  return o.setName('spawner').setDescription('Spawner type').setRequired(true).setAutocomplete(true);
}
function namedTypeOption(o) {
  return o.setName('type').setDescription('Spawner type').setRequired(true).setAutocomplete(true);
}
export function spawnerRulesPanel() {
  const text = content => new TextDisplayBuilder().setContent(content);
  const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(text('## ⚠️ SPAWNER TEAM — RULES & GUIDELINES\nAll Spawner Team members are expected to follow these rules. Breaking them may result in removal from the team, a server ban, or a permanent blacklist.'))
    .addSeparatorComponents(divider());
  const sections = [
    ['💰 1. Trading Limits', [
      'Never exceed the **64B64 trading limit**.',
      'All trades must follow official server guidelines.',
      'Bypassing trading restrictions is prohibited.',
    ]],
    ['🚫 2. Scamming', [
      'Scamming or dishonest trading will not be tolerated.',
      'Evidence will be collected and reviewed for reported incidents.',
      'Confirmed scammers may be banned and blacklisted.',
      'Always complete trades as agreed.',
    ]],
    ['📊 3. Official Pricing', [
      "Only use the team's approved spawner prices.",
      'Undercutting or overpricing is not allowed.',
      'Changing prices without permission is prohibited.',
    ]],
    ['⚖️ 4. Team Conduct', [
      'Treat all players and staff with respect.',
      'Never abuse your position or take advantage of customers.',
      'Ask higher staff if you are unsure about a rule or price.',
    ]],
  ];
  for (const [heading, rules] of sections) {
    panel.addTextDisplayComponents(text('### ' + heading + '\n' + rules.map(rule => '> • ' + rule).join('\n')))
      .addSeparatorComponents(divider());
  }
  panel.addTextDisplayComponents(text('### 🔒 FINAL NOTICE\nThese rules apply to every team member. Violations may result in team removal, server bans, or permanent blacklisting.\n\n**Follow the rules. Keep trades fair. Protect the team’s reputation.**'));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: { parse: [] } };
}

export const marketCommands = [
  spawnerGuideCommand,
  ...stockCommands,
  new SlashCommandBuilder().setName('stockforce').setDescription('Manage spawner stock and checks.')
    .addSubcommand(s => s.setName('set').setDescription('Set stock for a member or the whole team.')
      .addIntegerOption(o => o.setName('amount').setDescription('New stock amount').setRequired(true).setMinValue(0).setMaxValue(10000000))
      .addStringOption(namedTypeOption)
      .addUserOption(o => o.setName('member').setDescription('Whose stock to set. Leave blank to set the team total.')))
    .addSubcommand(s => {
      s.setName('check').setDescription('Send a stock check to selected staff members.');
      for (let n = 1; n <= 5; n++) s.addUserOption(o => o.setName(n === 1 ? 'member' : 'member' + n)
        .setDescription('Member to receive the stock check').setRequired(n === 1));
      return s;
    }),
  new SlashCommandBuilder().setName('stockremove').setDescription('Remove stock from a spawner type.')
    .addIntegerOption(o => o.setName('amount').setDescription('Amount to remove').setRequired(true).setMinValue(1).setMaxValue(10000000))
    .addStringOption(namedTypeOption),
  taxBoardCommand,
  forceTaxCommand,
  taxHistoryCommand,
  traderProfileCommand,
  taxRemindCommand,
  new SlashCommandBuilder().setName('setign').setDescription('Save your Spawner Team Minecraft IGN.')
    .addStringOption(o => o.setName('ign').setDescription('Your Minecraft username').setRequired(true).setMaxLength(32)),
  new SlashCommandBuilder().setName('spawnerrules').setDescription('Post the Spawner Team rules and guidelines in this channel.'),
  new SlashCommandBuilder().setName('market').setDescription('Close spawner market tickets.')
    .addSubcommand(sub => sub.setName('close').setDescription('Close all tickets in one market category.')
      .addStringOption(o => o.setName('category').setDescription('Market category').setRequired(true).addChoices(
        { name: 'Trusted Buy', value: 'trusted-buy' }, { name: 'Trusted Sell', value: 'trusted-sell' },
        { name: 'Spawner Team Buy', value: 'team-buy' }, { name: 'Spawner Team Sell', value: 'team-sell' }))
      .addStringOption(o => o.setName('reason').setDescription('Reason sent to customers').setRequired(true).setMaxLength(500)))
    .addSubcommand(sub => sub.setName('wipe').setDescription('Close all spawner market tickets.')
      .addStringOption(o => o.setName('reason').setDescription('Reason sent to customers').setRequired(true).setMaxLength(500))),
  ...['buy', 'sell'].map(side => new SlashCommandBuilder().setName(side)
    .setDescription('Open a spawner ' + side + ' ticket.').addStringOption(typeOption)),
  new SlashCommandBuilder().setName('configurespawner').setDescription('Open the spawner marketplace settings panel.'),
  new SlashCommandBuilder().setName('tradehistory').setDescription('View spawner trade history.')
    .addUserOption(option => option.setName('member').setDescription('Member to view; defaults to yourself.').setRequired(false)),
  new SlashCommandBuilder().setName('toptraders').setDescription('Show the spawner trade leaderboard.'),
  new SlashCommandBuilder().setName('pricehistory').setDescription('View recorded spawner price changes.')
    .addStringOption(namedTypeOption)
    .addStringOption(o => o.setName('side').setDescription('Price history to show').setRequired(false)
      .addChoices({ name: 'Buy and sell', value: 'both' }, { name: 'Buy', value: 'Buy' },
        { name: 'Sell', value: 'Sell' }, { name: 'Reference', value: 'Reference' })),
  new SlashCommandBuilder().setName('spawnercalc').setDescription('Calculate a spawner trade price.')
    .addStringOption(namedTypeOption)
    .addIntegerOption(o => o.setName('how-many').setDescription('Number of spawners').setRequired(true).setMinValue(1).setMaxValue(100000))
    .addStringOption(o => o.setName('sell-or-buy').setDescription('Are you selling to us or buying from us?').setRequired(true)
      .addChoices({ name: 'Sell (you sell to us – we pay you)', value: 'sell' },
        { name: 'Buy (you buy from us – you pay us)', value: 'buy' })),
  new SlashCommandBuilder().setName('spawner').setDescription('Manage spawner prices and panels.')
    .addSubcommand(sub => sub.setName('automod').setDescription('Scan server tags and manage spawner ticket restrictions.'))
    .addSubcommand(sub => sub.setName('cmds').setDescription('List spawner slash and prefix commands.'))
    .addSubcommand(sub => sub.setName('stockpanel').setDescription('Post the live stock and price controls in this channel.'))
    .addSubcommand(sub => sub.setName('buy').setDescription('Set the Buy price on the spawner panel.')
      .addStringOption(namedTypeOption)
      .addStringOption(o => o.setName('price').setDescription('Price per spawner, e.g. 17m').setRequired(true)))
    .addSubcommand(sub => sub.setName('sell').setDescription('Set the Sell price on the spawner panel.')
      .addStringOption(namedTypeOption)
      .addStringOption(o => o.setName('price').setDescription('Price per spawner, e.g. 15m').setRequired(true))),
  new SlashCommandBuilder().setName('spawnerprice').setDescription('Manage spawner prices.')
    .addSubcommand(sub => sub.setName('set').setDescription('Update a price on the spawner panel.')
      .addStringOption(namedTypeOption)
      .addStringOption(o => o.setName('side').setDescription('Buy or Sell as shown on the panel').setRequired(true)
        .addChoices({ name: 'Buy (member buys)', value: 'buy' }, { name: 'Sell (member sells)', value: 'sell' }))
      .addStringOption(o => o.setName('amount').setDescription('Price per spawner, e.g. 15m').setRequired(true))),
  new SlashCommandBuilder().setName('spawnerhide').setDescription('Hide a spawner and close its linked tickets.')
    .addStringOption(namedTypeOption),
];

export function resolveSpawner(guild, input) {
  const normalized = keyFor(String(input ?? '').replace(/-/g, ' '));
  const aliases = { skelly: 'skeleton', golem: 'iron-golem', piglin: 'zombified-piglin', 'zombie-piglin': 'zombified-piglin' };
  return getType(guild, aliases[normalized] ?? normalized) ?? null;
}

function setSpawnerPrice(guild, type, side, input) {
  const amount = priceInput(input);
  if (!amount) throw new Error('Enter a valid price such as 15m.');
  // Buy and Sell on the public panel are from the member's perspective.
  const column = side === 'buy' ? 'quick_buy' : side === 'sell' ? 'quick_sell' : null;
  if (!column) throw new Error('Choose buy or sell.');
  const buy = column === 'quick_buy' ? amount : type.quick_buy;
  const sell = column === 'quick_sell' ? amount : type.quick_sell;
  if (sell > buy) throw new Error('The panel sell price cannot be higher than its buy price.');
  db.prepare('UPDATE spawners SET ' + column + ' = ? WHERE guild_id = ? AND key = ?').run(amount, guild, type.key);
  return amount;
}

export function spawnerOfferTotals(price, quantity, side) {
  const total = price * quantity;
  const tax = side === 'sell' ? Math.round(total * 0.02) : 0;
  return { total, tax, afterTax: total - tax };
}

function priceOfferPanel(post, offer, state = 'pending') {
  const type = getType(post.guild_id, post.key);
  const { total, tax, afterTax } = spawnerOfferTotals(offer.price_each, post.quantity, post.side);
  const name = type?.name.replace(/ Spawner$/, '') ?? post.key;
  const details = `**${name}** · ${abbreviatedPrice(offer.price_each)} per\n**Quantity** · ${post.quantity.toLocaleString('en-US')}\n**New total** · ${abbreviatedPrice(total)}` +
    (post.side === 'sell' ? `\n**Tax (2%)** · ${abbreviatedPrice(tax)}\n**Total after tax** · ${abbreviatedPrice(afterTax)}` : '');
  const heading = state === 'accepted' ? '## ✅ New price accepted' : state === 'cancelled'
    ? '## ❌ New price declined' : '## Spawner price updated';
  const intro = state === 'accepted' ? `<@${post.user_id}> agreed to the new price.` : state === 'cancelled'
    ? `<@${post.user_id}> declined the new price. This ticket closes <t:${Math.floor(offer.close_at / 1000)}:R>.`
    : `Hello <@${post.user_id}>, we have updated the price for this trade. Please accept the new price or cancel the ticket.`;
  const panel = new ContainerBuilder().setAccentColor(state === 'cancelled' ? 0xed4245 : state === 'accepted' ? 0x20bd80 : 0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(heading + '\n' + intro))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(details));
  if (state === 'pending') panel.addActionRowComponents(row(
    button('market:priceaccept:' + offer.id, 'Accept', ButtonStyle.Success),
    button('market:pricecancel:' + offer.id, 'Cancel', ButtonStyle.Danger)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

async function offerChangedPrices(client, guild, key, changes) {
  const sides = new Map(changes.map(change => [change.side.toLowerCase(), change.value]));
  const posts = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND key = ? AND status = 'claimed' AND ticket_id IS NOT NULL")
    .all(guild, key);
  for (const post of posts) {
    const price = sides.get(post.kind === 'trusted' ? 'reference' : post.side);
    if (!Number.isFinite(price)) continue;
    const existing = db.prepare("SELECT * FROM spawner_ticket_price_offers WHERE post_id = ? AND status IN ('pending', 'closing') ORDER BY id DESC LIMIT 1").get(post.id);
    if (existing?.status === 'closing' || existing?.price_each === price) continue;
    if (price === post.price_each && !existing) continue;
    const offer = transaction(() => {
      db.prepare("UPDATE spawner_ticket_price_offers SET status = 'superseded' WHERE post_id = ? AND status = 'pending'").run(post.id);
      if (price === post.price_each) return null;
      const result = db.prepare("INSERT INTO spawner_ticket_price_offers (guild_id, post_id, price_each, status, created_at) VALUES (?, ?, ?, 'pending', ?)")
        .run(guild, post.id, price, Date.now());
      return db.prepare('SELECT * FROM spawner_ticket_price_offers WHERE id = ?').get(Number(result.lastInsertRowid));
    });
    try {
      const channel = await client.channels.fetch(post.ticket_id);
      if (channel?.guildId !== guild || !channel.isSendable()) throw new Error('Ticket unavailable');
      if (existing?.message_id) {
        const old = await channel.messages.fetch(existing.message_id).catch(() => null);
        if (old) await old.edit({ components: [new ContainerBuilder().setAccentColor(0x747f8d)
          .addTextDisplayComponents(new TextDisplayBuilder().setContent('This price update has been replaced.'))], allowedMentions: noPings });
      }
      if (!offer) continue;
      const message = await channel.send(priceOfferPanel(post, offer));
      db.prepare('UPDATE spawner_ticket_price_offers SET message_id = ? WHERE id = ?').run(message.id, offer.id);
    } catch (error) {
      console.error('Could not send spawner price offer.', post.ticket_id, error.code ?? error.message);
    }
  }
}

const closingPriceTickets = new Set();
async function closeDeclinedPriceOffers(client, guild) {
  const offers = db.prepare("SELECT o.*, p.ticket_id, p.kind, p.source_id FROM spawner_ticket_price_offers o JOIN market_order_posts p ON p.id = o.post_id WHERE o.guild_id = ? AND o.status = 'closing' AND o.close_at <= ?")
    .all(guild, Date.now());
  for (const offer of offers) {
    if (closingPriceTickets.has(offer.id)) continue;
    closingPriceTickets.add(offer.id);
    try {
      const channel = await client.channels.fetch(offer.ticket_id).catch(error => {
        if (error.code === 10003) return null;
        throw error;
      });
      if (channel && channel.guildId !== guild) continue;
      if (channel) {
        const { closeUnansweredSpawnerTicket } = await import('./tickets.js');
        if (!await closeUnansweredSpawnerTicket(channel, 'Customer declined the updated spawner price')) continue;
      }
      transaction(() => {
        db.prepare("UPDATE market_order_posts SET status = 'cancelled', idle_due = NULL WHERE id = ? AND status = 'claimed'").run(offer.post_id);
        if (offer.kind === 'team') {
          const order = db.prepare("SELECT * FROM quick_fulfillment WHERE id = ? AND status = 'pending'").get(offer.source_id);
          if (order?.side === 'buy' && order.stock_reserved) {
            db.prepare('UPDATE spawners SET stock = stock + ? WHERE guild_id = ? AND key = ?')
              .run(order.quantity, order.guild_id, order.key);
          }
          db.prepare("UPDATE quick_fulfillment SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(offer.source_id);
        }
        else {
          db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ? AND status = 'open'").run(offer.source_id);
          db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)").run(offer.source_id, offer.source_id);
        }
        db.prepare("UPDATE spawner_ticket_price_offers SET status = 'closed' WHERE id = ?").run(offer.id);
      });
      await removeOrderCard(client, guild, offer.kind, offer.source_id);
    } catch (error) { console.error('Could not close declined price ticket.', error.code ?? error.message); }
    finally { closingPriceTickets.delete(offer.id); }
  }
}

async function logPriceChanges(client, guild, type, actorId, changes) {
  const changed = changes.filter(change => change.old !== change.value && Number.isFinite(change.old));
  if (!changed.length) return;
  const at = Date.now();
  const insert = db.prepare('INSERT INTO spawner_price_audit (guild_id, key, side, old_price, new_price, actor_id, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const change of changed) insert.run(guild, type.key, change.side, change.old, change.value, actorId, at);
  void offerChangedPrices(client, guild, type.key, changed)
    .catch(error => console.error('Could not notify spawner tickets.', error.code ?? error.message));
  const settings = db.prepare('SELECT price_log_channel, log_channel FROM market_settings WHERE guild_id = ?').get(guild);
  const channelId = settings?.price_log_channel ?? settings?.log_channel;
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    if (channel?.guildId !== guild || !channel.isSendable()) throw new Error('Price log channel unavailable');
    const panel = new ContainerBuilder().setAccentColor(0xd4af37)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${tradeEmoji('price', '💰')} Spawner Price Changed\n**Spawner** · ${type.name}\n**Changed by** · <@${actorId}>`))
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(changed.map(change =>
        `**${change.side}** · ${money(change.old)} → ${money(change.value)}`).join('\n')))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# <t:${Math.floor(at / 1000)}:F>`));
    await channel.send({ flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings });
  } catch (error) { console.error('Could not send spawner price log.', error.code ?? error.message); }
}

async function hideSpawner(client, guild, type, user) {
  db.prepare('UPDATE spawners SET hidden = 1 WHERE guild_id = ? AND key = ?').run(guild.id, type.key);
  await refreshMarketPanels(client, guild.id);
  const { closeLinkedSpawnerTickets } = await import('./tickets.js');
  const links = db.prepare('SELECT channel_id FROM spawner_ticket_links WHERE guild_id = ? AND key = ?')
    .all(guild.id, type.key).map(row => row.channel_id);
  return closeLinkedSpawnerTickets(guild, type.key, user, links);
}

async function linkTradeTicket(i, key) {
  try {
    const { isOwnedTicket } = await import('./tickets.js');
    if (!isOwnedTicket(i.channel, i.user.id)) return;
    db.prepare('INSERT OR IGNORE INTO spawner_ticket_links (guild_id, key, channel_id) VALUES (?, ?, ?)')
      .run(i.guildId, key, i.channel.id);
  } catch (error) { console.error('Could not link spawner ticket.', error.code ?? error.message); }
}

export async function handleSpawnerMessage(message) {
  if (/^!oi$/i.test(message.content.trim())) {
    if (!message.guildId && !message.guild) return true;
    const reply = content => message.reply({ content, allowedMentions: noPings });
    if (!canConfigureSpawner(message.member, message.guild.id)) {
      await reply('You dont have permission to use this please ask a Admin to give u permission.'); return true;
    }
    const post = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND ticket_id = ? AND kind = 'team' AND status = 'claimed'")
      .get(message.guild.id, message.channelId ?? message.channel?.id);
    if (!post) { await reply('Use !oi in a claimed Spawner Team ticket.'); return true; }
    await sendIdleNotices(message.client, message.channel, post, true);
    return true;
  }
  if (/^!sp$/i.test(message.content.trim())) {
    const bot = `<@${message.client.user.id}>`;
    const panel = new ContainerBuilder().setAccentColor(0xd4af37)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent('## How to switch Spawner prices!'))
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent([
        `- ${bot} type webuy \`price\``,
        `- ${bot} type wesell \`price\``,
        '- `!sp buy <type> <amount>` · Set Buy price',
        '- `!sp sell <type> <amount>` · Set Sell price',
        '- `/spawner buy` / `/spawner sell` · Set prices with slash commands',
      ].join('\n')));
    await message.reply({
      flags: MessageFlags.IsComponentsV2,
      components: [panel],
      allowedMentions: noPings,
    });
    return true;
  }
  const shortcut = /^!sp\s+(buy|sell)\s+(\S+)\s+(\S+)\s*$/i.exec(message.content.trim());
  const match = /^(?:<@!?(\d+)>|@bot)\s+(\S+)\s+(webuy|wesell)\s+(\S+)\s*$/i.exec(message.content.trim());
  if (!shortcut && (!match || (match[1] && match[1] !== message.client.user.id))) return false;
  const reply = content => message.reply({ content, allowedMentions: noPings });
  if (!message.guild || !(shortcut ? canManageSpawner(message.member, message.guild.id) :
      hasRole(message.member, spawnerRoles(message.guild.id).manager_role))) {
    await reply('You dont have permission to use this please ask a Admin to give u permission.');
    return true;
  }
  seed(message.guild.id);
  const type = resolveSpawner(message.guild.id, shortcut ? shortcut[2] : match[2]);
  if (!type) { await reply('Spawner not found.'); return true; }
  // webuy means the server buys from the member, the panel's Sell price.
  const side = shortcut ? shortcut[1].toLowerCase() : match[3].toLowerCase() === 'webuy' ? 'sell' : 'buy';
  try {
    const amount = setSpawnerPrice(message.guild.id, type, side, shortcut ? shortcut[3] : match[4]);
    await logPriceChanges(message.client, message.guild.id, type, message.author?.id ?? message.member?.id, [
      { side: side === 'buy' ? 'Buy' : 'Sell', old: side === 'buy' ? type.quick_buy : type.quick_sell, value: amount },
    ]);
    await refreshMarketPanels(message.client, message.guild.id);
    await reply(type.name + ' · ' + (side === 'sell' ? 'We buy' : 'We sell') + ': ' + money(amount));
  } catch (error) { await reply(error.message); }
  return true;
}

export function marketPage(guild, page = 0, withChart = false) {
  seed(guild);
  const preferred = ['skeleton', 'iron-golem', 'creeper', 'zombified-piglin', 'blaze', 'cow', 'pig', 'zombie', 'spider'];
  const rank = key => preferred.includes(key) ? preferred.indexOf(key) : preferred.length;
  const list = types(guild).filter(t => !t.hidden).sort((a, b) => rank(a.key) - rank(b.key));
  // Leave room for the stock buttons and page controls within Discord's component limit.
  const pageSize = marketLayout(guild) === 'dropdown' ? (withChart ? 5 : 8) : (withChart ? 4 : 6);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = list.slice(page * pageSize, (page + 1) * pageSize);
  const stock = reportedStock(db, guild);
  const stockButton = key => button('market:stock:' + key,
    'Stock (' + (stock.get(key) ?? 0).toLocaleString('en-US') + ')', ButtonStyle.Secondary, true);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37);
  // Discord sizes component containers from their content. Braille blanks retain
  // horizontal space in text displays without adding visible text or new lines.
  const widthPadding = '\u2800'.repeat(64);
  const heading = '## ' + spawnerPanelIcon(guild) + ' Spawner Prices\n' +
    'Spawner Central · Choose Buy or Sell to start a trade.' + widthPadding + '\n' +
    '-# Prices are per spawner.\n\n';
  if (!visible.length) panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(heading + 'No spawners are currently available.'));
  if (visible.length && marketLayout(guild) === 'dropdown') {
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(heading));
    for (const t of visible) panel.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(spawnerIcon(guild, t.key) + ' **' + t.name + '**\n**Buy:** ' +
        money(t.quick_buy) + ' **| Sell:** ' + money(t.quick_sell)))
      .setButtonAccessory(stockButton(t.key)));
    for (const side of ['buy', 'sell']) {
      const options = visible.map(t => {
        const emoji = applicationSpawners[t.key] ?? (serverEmojis.guildId === guild ? serverEmojis.emojis?.[t.key] : null);
        return { label: t.name, value: t.key,
          description: (side === 'buy' ? 'Buy for ' : 'Sell for ') + money(side === 'buy' ? t.quick_buy : t.quick_sell) + ' each',
          ...(emoji ? { emoji: { id: emoji.id, name: emoji.name, animated: emoji.animated } } : {}) };
      });
      if (options.length) panel.addActionRowComponents(row(new StringSelectMenuBuilder()
        .setCustomId('market:select:' + side).setPlaceholder(side === 'buy' ? 'Buy a spawner' : 'Sell a spawner')
        .addOptions(options)));
    }
  } else for (const [index, t] of visible.entries()) {
    if (index && index % 2 === 0) panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    const priceText = spawnerIcon(guild, t.key) + ' **' + t.name + '**\n**Buy:** ' + money(t.quick_buy) +
      ' **| Sell:** ' + money(t.quick_sell);
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      (index === 0 ? heading : '') + priceText));
    panel.addActionRowComponents(row(
        button('market:open:buy:' + t.key, 'Buy', ButtonStyle.Success),
        button('market:open:sell:' + t.key, 'Sell', ButtonStyle.Danger), stockButton(t.key)));
  }
  if (pages > 1) panel.addActionRowComponents(row(
    button('market:page:' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('market:page:indicator', `Page ${page + 1}/${pages}`, ButtonStyle.Secondary, true),
    button('market:page:' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  const nextReset = stockResetTime(db, guild);
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(stockChecksEnabled(db, guild)
    ? '-# Stock checks every 24h · ' + (nextReset ? 'Next check <t:' + Math.floor(nextReset / 1000) + ':R>' : 'Next check not scheduled')
    : '-# Automatic stock checks are off.'));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

export async function marketPageWithChart(guild, page = 0, range = '24h', side = 'buy', chartKey = 'skeleton') {
  if (!Object.hasOwn(chartRanges, range)) range = '24h';
  if (!['buy', 'sell'].includes(side)) side = 'buy';
  const payload = marketPage(guild, page, true);
  if (chartKey === '__all__') chartKey = 'skeleton';
  const now = Date.now(), start = range === 'all' ? 0 : now - chartRanges[range];
  const audit = db.prepare('SELECT * FROM spawner_price_audit WHERE guild_id = ? AND changed_at >= ? ORDER BY changed_at, id')
    .all(guild, start);
  sampleChartPrices(guild, now);
  const samples = db.prepare(`SELECT key, side, sampled_at, price FROM spawner_chart_samples AS s
    WHERE guild_id = ? AND side = ? AND (sampled_at >= ? OR sampled_at = (
      SELECT MAX(p.sampled_at) FROM spawner_chart_samples AS p
      WHERE p.guild_id = s.guild_id AND p.key = s.key AND p.side = s.side AND p.sampled_at < ?
    ))`).all(guild, side, start, start);
  const available = types(guild).filter(t => !t.hidden);
  const selected = available.find(t => t.key === chartKey) ?? available[0];
  const panel = payload.components[0];
  panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  if (selected) {
    const points = observedPrices(selected, audit, samples, side, start, now);
    const image = await renderSpawnerLineChart(selected, points, side, range, start, now);
    const filename = 'spawner-chart-' + now + '.png';
    const chartName = selected.name;
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('### ' + chartName + ' · ' +
      (side === 'buy' ? 'Buy' : 'Sell') + ' price history\n-# Updated <t:' + Math.floor(now / 1000) + ':R>'))
      .addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('market:chartselect')
        .setPlaceholder('Choose a spawner to chart').addOptions(available.slice(0, 24).map(t => ({
          label: t.name, value: t.key, default: t.key === selected?.key,
        })))))
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
        .setURL('attachment://' + filename).setDescription(chartName + ' ' + side + ' price history')));
    payload.files = [new AttachmentBuilder(image, { name: filename })];
  } else panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('No spawners available to chart.'));
  panel.addActionRowComponents(row(
      ...['buy', 'sell'].map(s => button('market:chart:' + range + ':' + s + ':side', s === 'buy' ? 'Buy Chart' : 'Sell Chart',
        s === 'buy' ? ButtonStyle.Success : ButtonStyle.Danger))))
    .addActionRowComponents(row(
      ...Object.keys(chartRanges).map(r => button('market:chart:' + r + ':' + side + ':range', r === 'all' ? 'All' : r, r === range ? ButtonStyle.Primary : ButtonStyle.Secondary, r === range))));
  return payload;
}

function draftModal(side, key, draftId = null, current = '') {
  const modal = new ModalBuilder().setCustomId(draftId ? 'market:minsave:' + draftId : 'market:qty:' + side + ':' + key)
    .setTitle(draftId ? 'Smallest Trade Size' : (side === 'buy' ? 'Buy' : 'Sell') + ' Spawner');
  const input = new TextInputBuilder().setCustomId('value').setLabel(draftId ? 'Minimum quantity per trade' : 'Quantity (1–100,000)')
    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6);
  if (current) input.setValue(String(current));
  modal.addComponents(row(input));
  if (!draftId) modal.addComponents(row(new TextInputBuilder().setCustomId('ign').setLabel('Minecraft IGN')
    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32)));
  return modal;
}

function draftView(draft) {
  const type = getType(draft.guild_id, draft.key);
  if (!type) return null;
  const buy = draft.side === 'buy';
  const serverPrice = draft.route === 'team' ? (buy ? type.quick_buy : type.quick_sell) : type.price;
  const display = text => new TextDisplayBuilder().setContent(text);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37);
  const icon = applicationSpawners[draft.key] ?? (serverEmojis.guildId === draft.guild_id ? serverEmojis.emojis?.[draft.key] : null);
  const title = '## ' + type.name;
  if (icon) panel.addSectionComponents(new SectionBuilder().addTextDisplayComponents(display(title))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL('https://cdn.discordapp.com/emojis/' + icon.id + '.png')));
  else panel.addTextDisplayComponents(display(title));
  panel.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(display('**Quantity:** ' + draft.quantity.toLocaleString('en-US')))
    .setButtonAccessory(button('market:qtyedit:' + draft.id, 'Change Quantity')));
  panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(display('**' + (buy ? 'Buy' : 'Sell') + ' price each:** ' + abbreviatedPrice(serverPrice) +
      '\n**Total value:** ' + abbreviatedPrice(serverPrice * draft.quantity) +
      '\n-# Choose which team should receive your ticket.'))
    .addActionRowComponents(row(button('market:trusted:' + draft.id, 'Trusted ( Slow )', ButtonStyle.Success),
      button('market:quick:' + draft.id, 'Spawner team ( Fast )', ButtonStyle.Success)))
    .addTextDisplayComponents(display('-# Selected: ' + (draft.route === 'team' ? 'Spawner team ( Fast )' : 'Trusted ( Slow )')))
    .addActionRowComponents(row(button('market:post:' + draft.id, 'Open Ticket', ButtonStyle.Success),
      button('market:draftcancel:' + draft.id, 'Cancel', ButtonStyle.Danger)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function getDraft(id, i) {
  return db.prepare('SELECT * FROM market_drafts WHERE id = ? AND guild_id = ? AND user_id = ? AND expires > ?')
    .get(id, i.guildId, i.user.id, Date.now());
}

async function openQuantity(i, side, key) {
  if (await rejectSpawnerBlacklist(i)) return;
  const type = getType(i.guildId, key);
  if (!type || type.hidden) { await privateReply(i, { content: 'That spawner is unavailable.' }); return; }
  const modal = draftModal(side, key);
  modal.setTitle(((side === 'buy' ? 'Buy ' : 'Sell ') + type.name).slice(0, 45));
  await i.showModal(modal);
}

function orderView(guild, user, selected = null, page = 0) {
  const orders = db.prepare("SELECT * FROM market_orders WHERE guild_id = ? AND user_id = ? AND status = 'open' ORDER BY id DESC")
    .all(guild, user);
  const pages = Math.max(1, Math.ceil(orders.length / 10));
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = orders.slice(page * 10, page * 10 + 10);
  const text = visible.map(o => {
    const type = getType(guild, o.key);
    return '**' + o.side.toUpperCase() + ' ' + o.remaining + '/' + o.quantity + ' ' + (type?.name ?? o.key) +
      ' · #' + o.id + '**\n-# Expires <t:' + Math.floor(o.expires / 1000) + ':R> · Minimum ' + o.minimum;
  }).join('\n\n') || 'You have no open orders.';
  const components = [];
  if (visible.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId('market:orderselect:' + page + ':' + user)
      .setPlaceholder('Choose an order to manage').addOptions(visible.map(o => ({
        label: '#' + o.id + ' ' + o.side.toUpperCase() + ' ' + (getType(guild, o.key)?.name ?? o.key),
        value: String(o.id), default: o.id === selected,
      })))));
    if (visible.some(o => o.id === selected)) components.push(row(
      button('market:ordercancel:' + selected, 'Cancel', ButtonStyle.Danger),
      button('market:renew:' + selected, 'Renew 24h'),
      button('market:edit:' + selected, 'Edit quantity', ButtonStyle.Primary)));
  }
  if (pages > 1) components.push(row(button('market:orderpage:' + (page - 1) + ':' + user, 'Previous', ButtonStyle.Secondary, page === 0),
    button('market:orderpage:' + (page + 1) + ':' + user, 'Next', ButtonStyle.Secondary, page === pages - 1)));
  return marketPayload({ embeds: [marketEmbed('Your Open Orders', text + (pages > 1 ? '\n\n-# Page ' + (page + 1) + '/' + pages : ''))],
    components });
}

function offerView(offer, userId) {
  const buy = getOrder(offer.buy_id), sell = getOrder(offer.sell_id);
  const type = getType(offer.guild_id, buy.key);
  const isBuyer = buy.user_id === userId;
  const other = isBuyer ? sell.user_id : buy.user_id;
  const embed = marketEmbed('Trade Offer', 'We found you a ' + (isBuyer ? 'seller' : 'buyer') + ' for your ' + type.name +
    ' order.\n\n**You would:** ' + (isBuyer ? 'BUY' : 'SELL') + ' ' + offer.quantity + ' ' + type.name +
    '\n**Price:** ' + money(offer.price ?? type.price) + ' each (estimate)' +
    '\n**Total:** ' + money((offer.price ?? type.price) * offer.quantity) +
    '\n\n**Counterparty:** <@' + other + '>' +
    '\n**Respond by:** <t:' + Math.floor(offer.expires / 1000) + ':R>' +
    '\n\n-# The final price is locked when both traders accept. Keep your DMs open.');
  const ended = offer.status !== 'pending';
  return marketPayload({ embeds: [embed], components: [row(
    button('market:accept:' + offer.id, 'Accept', ButtonStyle.Success, ended || (isBuyer ? offer.buyer_ok : offer.seller_ok) === 1),
    button('market:deny:' + offer.id, 'Deny', ButtonStyle.Danger, ended),
    button('market:ordercancel:' + (isBuyer ? buy.id : sell.id), 'Cancel My Order', ButtonStyle.Secondary, ended)
  )] });
}

async function dm(client, userId, data) {
  const user = await client.users.fetch(userId);
  return user.send({ ...marketPayload(data), allowedMentions: noPings });
}

async function sendPendingOrderDm(client, userId, kind, id) {
  const description = kind === 'trusted'
    ? 'Hey, your order is currently pending. We’re waiting for a match and will notify you when we find one. Press Cancel below to cancel your order.'
    : 'Hey, your order is currently pending with the Spawner Team. Press Cancel below to cancel your order.';
  try {
    await dm(client, userId, { embeds: [marketEmbed('Order Pending', description)],
      components: [row(
        button('market:dm-qty:' + kind + ':' + id, 'Change Quantity', ButtonStyle.Secondary),
        button('market:dm-cancel:' + kind + ':' + id, 'Cancel', ButtonStyle.Danger))] });
  } catch (error) {
    console.warn('Could not send the pending spawner order DM.', error.code ?? error.message);
  }
}

async function staffLog(client, guild, embed) {
  const channelId = db.prepare('SELECT log_channel FROM market_settings WHERE guild_id = ?').get(guild)?.log_channel;
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    if (channel?.guildId === guild && channel.isSendable()) await channel.send(marketPayload({ embeds: [embed] }));
  } catch (error) { console.error('Could not send spawner market log.', error.code ?? error.message); }
}

function orderCard(post) {
  const type = getType(post.guild_id, post.key);
  const roles = spawnerRoles(post.guild_id);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '## Order #' + String(post.id).padStart(4, '0') + '\n**' +
      ({ waiting: post.kind === 'trusted' ? 'Waiting for a trusted spawner' : 'Waiting for the spawner team', claimed: 'In progress', fulfilled: 'Completed', cancelled: 'Cancelled' }[post.status] ?? post.status) + '**'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**' + (post.side === 'buy' ? 'Buying' : 'Selling') + '** ' + post.quantity.toLocaleString('en-US') + 'x ' +
      spawnerIcon(post.guild_id, post.key) + ' ' + (type?.name.replace(/ Spawner$/, '') ?? post.key) +
      '\n**Customer** <@' + post.user_id + '>\n**IGN** ' + post.ign +
      (post.ticket_id ? '\n**Ticket** <#' + post.ticket_id + '>' : '\n**Ticket** 🔒 No Access') +
      (post.claimed_by ? '\n**Claimed by** <@' + post.claimed_by + '>' : '')));
  if (post.status === 'waiting') panel.addActionRowComponents(row(
    button('market:claimorder:' + post.id, 'Claim Order', ButtonStyle.Primary)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

async function publishOrderCard(i, draft, kind, sourceId) {
  const column = kind === 'team' ? 'team_channel' : 'trusted_channel';
  const channelId = db.prepare('SELECT ' + column + ' FROM market_settings WHERE guild_id = ?').get(i.guildId)?.[column];
  if (!channelId) return;
  const linked = i.channelId && db.prepare('SELECT 1 FROM spawner_ticket_links WHERE guild_id = ? AND key = ? AND channel_id = ?')
    .get(i.guildId, draft.key, i.channelId);
  db.prepare(`INSERT OR IGNORE INTO market_order_posts
    (guild_id, kind, source_id, user_id, key, side, quantity, ign, ticket_id, channel_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(i.guildId, kind, sourceId, draft.user_id, draft.key, draft.side, draft.quantity, draft.ign,
      linked ? i.channelId : null, channelId);
  const post = db.prepare('SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = ? AND source_id = ?')
    .get(i.guildId, kind, sourceId);
  if (post.message_id) return;
  try {
    const channel = await i.client.channels.fetch(post.channel_id);
    if (channel?.guildId !== i.guildId || !channel.isSendable()) throw new Error('Order channel unavailable');
    const message = await channel.send(orderCard(post));
    db.prepare('UPDATE market_order_posts SET message_id = ? WHERE id = ?').run(message.id, post.id);
  } catch (error) { console.error('Could not post spawner order card.', error.code ?? error.message); }
}

async function openDirectMarketTicket(i, draft, kind, sourceId) {
  const roles = spawnerRoles(i.guildId);
  const supportRole = kind === 'team' ? roles.primary_role : roles.trusted_role;
  const result = db.prepare(`INSERT INTO market_order_posts
    (guild_id, kind, source_id, user_id, key, side, quantity, ign, channel_id, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'creating')`)
    .run(i.guildId, kind, sourceId, draft.user_id, draft.key, draft.side, draft.quantity, draft.ign, i.guildId);
  const postId = Number(result.lastInsertRowid);
  const currentType = getType(i.guildId, draft.key);
  const priceEach = kind === 'team' ? currentType?.[draft.side === 'buy' ? 'quick_buy' : 'quick_sell'] : currentType?.price;
  db.prepare('UPDATE market_order_posts SET price_each = ? WHERE id = ?').run(priceEach ?? null, postId);
  try {
    const ticket = await createMarketSpawnerTicket(i.guild, {
      customerId: draft.user_id, supportRoleId: supportRole, orderId: postId,
      key: draft.key, name: getType(i.guildId, draft.key)?.name ?? draft.key,
      side: draft.side, quantity: draft.quantity, ign: draft.ign,
      price: kind === 'team'
        ? getType(i.guildId, draft.key)?.[draft.side === 'buy' ? 'quick_buy' : 'quick_sell']
        : getType(i.guildId, draft.key)?.price,
      icon: spawnerIcon(i.guildId, draft.key), route: kind,
      parentId: ticketCategoryId(i.guildId, kind, draft.side), pingSupport: true,
    });
    db.prepare('UPDATE market_order_posts SET ticket_id = ?, status = ?, idle_due = ?, channel_id = ? WHERE id = ?')
      .run(ticket.id, 'claimed', kind === 'team' ? Date.now() + DAY : null, ticket.id, postId);
    try {
      await dm(i.client, draft.user_id, {
        embeds: [marketEmbed('Ticket Opened', kind === 'team'
          ? 'Your Spawner Team ticket is open.'
          : 'Your trusted spawner ticket is open.')],
        components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to Ticket')
          .setURL('https://discord.com/channels/' + i.guildId + '/' + ticket.id))]
      });
    } catch (error) { console.warn('Could not send spawner ticket DM.', error.code ?? error.message); }
    return ticket;
  } catch (error) {
    db.prepare("UPDATE market_order_posts SET status = 'cancelled' WHERE id = ?").run(postId);
    if (kind === 'team') db.prepare("UPDATE quick_fulfillment SET status = 'cancelled' WHERE id = ?").run(sourceId);
    else db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ?").run(sourceId);
    throw error;
  }
}

async function finishOrderCard(client, guild, kind, sourceId, status) {
  const post = db.prepare('SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = ? AND source_id = ?')
    .get(guild, kind, sourceId);
  if (!post) return;
  db.prepare('UPDATE market_order_posts SET status = ? WHERE id = ?').run(status, post.id);
  if (!post.message_id) return;
  try {
    const channel = await client.channels.fetch(post.channel_id);
    const message = await channel.messages.fetch(post.message_id);
    await message.edit(orderCard({ ...post, status }));
  } catch (error) { console.error('Could not update spawner order card.', error.code ?? error.message); }
}

async function removeOrderCard(client, guild, kind, sourceId) {
  const post = db.prepare('SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = ? AND source_id = ?')
    .get(guild, kind, sourceId);
  if (!post) return;
  db.prepare("UPDATE market_order_posts SET status = 'cancelled', requeue_at = NULL, idle_due = NULL WHERE id = ?").run(post.id);
  if (!post.message_id) return;
  try {
    const channel = await client.channels.fetch(post.channel_id);
    if (channel?.guildId === guild) await (await channel.messages.fetch(post.message_id)).delete();
  } catch (error) {
    if (![10003, 10008].includes(error.code)) console.error('Could not remove cancelled order card.', error.code ?? error.message);
  }
}

async function closeMarketTickets(client, guild, actor, reason, category = null) {
  const { closeMarketTicket } = await import('./tickets.js');
  let parentId = null;
  if (category) {
    const [kind, side] = category.split('-');
    parentId = ticketCategoryId(guild.id, kind, side);
    if (!parentId) throw new Error('That market category is not configured in /configurespawner.');
  }
  const channels = await guild.channels.fetch();
  const tickets = [...channels.values()].filter(channel => {
    if (!channel?.topic?.startsWith('control-ticket:v1;') || !/(?:^|;)type=spawner(?:;|$)/.test(channel.topic)) return false;
    const orderId = /(?:^|;)order=(\d+)(?:;|$)/.exec(channel.topic)?.[1];
    if (!orderId) return false;
    if (!category) return true;
    const post = db.prepare('SELECT kind, side FROM market_order_posts WHERE guild_id = ? AND id = ?')
      .get(guild.id, Number(orderId));
    return post ? post.kind + '-' + post.side === category : channel.parentId === parentId;
  });
  let closed = 0, failed = 0;
  for (let n = 0; n < tickets.length; n += 3) {
    await Promise.all(tickets.slice(n, n + 3).map(async channel => {
      try {
        if (!await closeMarketTicket(channel, actor, reason)) { failed++; return; }
        closed++;
        const post = db.prepare('SELECT * FROM market_order_posts WHERE guild_id = ? AND ticket_id = ?').get(guild.id, channel.id);
        if (!post) return;
        transaction(() => {
          if (post.kind === 'team') {
            db.prepare("UPDATE quick_fulfillment SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(post.source_id);
          } else {
            db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ? AND status = 'open'").run(post.source_id);
            db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)")
              .run(post.source_id, post.source_id);
          }
        });
        await removeOrderCard(client, guild.id, post.kind, post.source_id);
      } catch (error) {
        failed++;
        console.error('Could not close market ticket.', channel.id, error.code ?? error.message);
      }
    }));
  }
  return { closed, failed };
}

let matching = false;
async function matchOrders(client) {
  if (matching) return;
  matching = true;
  try {
    const now = Date.now();
    db.prepare(`UPDATE market_orders SET status = 'expired' WHERE status = 'open' AND expires <= ?
      AND NOT EXISTS (SELECT 1 FROM market_order_posts p WHERE p.kind = 'trusted' AND p.source_id = market_orders.id
        AND p.guild_id = market_orders.guild_id AND (p.status = 'claimed' OR (p.status = 'waiting' AND p.ticket_id IS NOT NULL)))`).run(now);
    db.prepare("UPDATE market_offers SET status = 'expired' WHERE status = 'pending' AND expires <= ?").run(now);
    const pairs = db.prepare(`SELECT b.id AS buy_id, s.id AS sell_id FROM market_orders b
      JOIN market_orders s ON b.guild_id = s.guild_id AND b.key = s.key AND b.user_id <> s.user_id
      WHERE b.side = 'buy' AND s.side = 'sell' AND b.status = 'open' AND s.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM market_order_posts p WHERE p.kind = 'trusted' AND p.guild_id = b.guild_id
        AND p.source_id IN (b.id, s.id) AND (p.status = 'claimed' OR (p.status = 'waiting' AND p.ticket_id IS NOT NULL)))
      AND NOT EXISTS (SELECT 1 FROM market_offers f WHERE f.buy_id = b.id AND f.sell_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM market_offers f WHERE f.status = 'pending'
        AND (f.buy_id = b.id OR f.sell_id = s.id) AND f.expires > ?)
      ORDER BY b.id, s.id LIMIT 50`).all(now + OFFER_TIME - 60000);
    for (const pair of pairs) {
      const buy = getOrder(pair.buy_id), sell = getOrder(pair.sell_id);
      const qty = Math.min(buy.remaining, sell.remaining);
      if (qty < Math.max(buy.minimum, sell.minimum)) continue;
      const result = db.prepare("INSERT OR IGNORE INTO market_offers (guild_id, buy_id, sell_id, quantity, expires, status) VALUES (?, ?, ?, ?, ?, 'pending')")
        .run(buy.guild_id, buy.id, sell.id, qty, now + OFFER_TIME);
      if (!result.changes) continue;
      const offer = getOffer(Number(result.lastInsertRowid));
      try {
        await dm(client, buy.user_id, offerView(offer, buy.user_id));
        await dm(client, sell.user_id, offerView(offer, sell.user_id));
      } catch {
        db.prepare("UPDATE market_offers SET status = 'dm_failed' WHERE id = ?").run(offer.id);
        await dm(client, buy.user_id, { embeds: [marketEmbed('Trade unavailable', 'A match could not be delivered to both traders. Keep DMs open and renew your order.')] }).catch(() => {});
      }
    }
  } finally { matching = false; }
}

async function acceptOffer(i, id, accept) {
  const result = transaction(() => {
    const offer = getOffer(id);
    if (!offer || offer.status !== 'pending' || offer.expires <= Date.now()) return { error: 'This offer has ended.' };
    const buy = getOrder(offer.buy_id), sell = getOrder(offer.sell_id);
    if (!buy || !sell || ![buy.user_id, sell.user_id].includes(i.user.id)) return { error: 'This offer is not yours.' };
    if (buy.status !== 'open' || sell.status !== 'open' || buy.expires <= Date.now() || sell.expires <= Date.now() ||
        buy.remaining < offer.quantity || sell.remaining < offer.quantity) {
      db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE id = ?").run(id);
      return { error: 'The orders are no longer available for this quantity.' };
    }
    if (!accept) {
      db.prepare("UPDATE market_offers SET status = 'denied' WHERE id = ?").run(id);
      return { offer: getOffer(id), buy, sell, state: 'denied' };
    }
    const column = i.user.id === buy.user_id ? 'buyer_ok' : 'seller_ok';
    db.prepare('UPDATE market_offers SET ' + column + ' = 1 WHERE id = ?').run(id);
    const updated = getOffer(id);
    if (!updated.buyer_ok || !updated.seller_ok) return { offer: updated, buy, sell, state: 'waiting' };
    const type = getType(offer.guild_id, buy.key);
    for (const order of [buy, sell]) {
      const remaining = order.remaining - offer.quantity;
      db.prepare('UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?')
        .run(remaining, remaining ? 'open' : 'filled', order.id);
    }
    db.prepare("UPDATE market_offers SET status = 'agreed', price = ? WHERE id = ?").run(type.price, id);
    return { offer: getOffer(id), buy, sell, state: 'agreed' };
  });
  if (result.error) { await privateReply(i, { content: result.error }); return; }
  const { offer, buy, sell, state } = result;
  const message = state === 'agreed' ? 'Both traders accepted. Trade ' + offer.quantity + ' ' + getType(offer.guild_id, buy.key).name +
    ' at ' + money(offer.price) + ' each. Coordinate the in-game exchange with your counterparty.' :
    state === 'denied' ? 'Trade denied. Your order remains open for other matches.' : 'Accepted. Waiting for the other trader.';
  await privateReply(i, { embeds: [marketEmbed(state === 'agreed' ? 'Trade Agreed' : state === 'denied' ? 'Trade Denied' : 'Trade Accepted', message)] });
  if (state !== 'waiting') {
    const other = i.user.id === buy.user_id ? sell.user_id : buy.user_id;
    await dm(i.client, other, { embeds: [marketEmbed(state === 'agreed' ? 'Trade Agreed' : 'Trade Denied', message)] }).catch(() => {});
    if (state === 'agreed') await staffLog(i.client, offer.guild_id, marketEmbed('Trade Agreed',
      'Offer #' + id + ' · <@' + buy.user_id + '> buying from <@' + sell.user_id + '>\n' +
      offer.quantity + ' ' + getType(offer.guild_id, buy.key).name + ' · ' + money(offer.price) + ' each'));
    if (state === 'agreed') {
      for (const order of [buy, sell]) {
        if (getOrder(order.id)?.status === 'filled') await finishOrderCard(i.client, offer.guild_id, 'trusted', order.id, 'fulfilled');
      }
    }
  }
}

function quickOrder(draft) {
  return transaction(() => {
    if (!db.prepare('SELECT 1 FROM market_drafts WHERE id = ?').get(draft.id)) return null;
    const type = getType(draft.guild_id, draft.key);
    if (!type) return null;
    const price = draft.side === 'buy' ? type.quick_buy : type.quick_sell;
    const result = db.prepare('INSERT INTO quick_fulfillment (guild_id, user_id, key, side, quantity, price) VALUES (?, ?, ?, ?, ?, ?)')
      .run(draft.guild_id, draft.user_id, draft.key, draft.side, draft.quantity, price);
    db.prepare('DELETE FROM market_drafts WHERE id = ?').run(draft.id);
    return { id: Number(result.lastInsertRowid), price, name: type.name };
  });
}

function settingsPanel(guild, owner, page = 0, notice = '', admin = false) {
  const list = types(guild), pages = Math.max(1, Math.ceil(list.length / 25));
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = list.slice(page * 25, (page + 1) * 25);
  const logSettings = db.prepare('SELECT log_channel, price_log_channel, tax_proof_channel FROM market_settings WHERE guild_id = ?').get(guild) ?? {};
  const log = logSettings.log_channel;
  const layout = marketLayout(guild);
  const display = text => new TextDisplayBuilder().setContent(text);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('## Spawner Market Settings\n' +
      'Manage spawner prices, stock, panel layout and trade logs.' + (notice ? '\n-# ' + notice : '')))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(display('**Spawner prices & stock**\nSelect a spawner to edit its prices and available stock.'))
    .addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('spawner-settings:edit:' + owner)
    .setPlaceholder('Edit a spawner').addOptions(visible.map(t => ({
        label: t.name, value: t.key, description: (t.hidden ? 'Hidden · ' : '') + 'Buy ' + money(t.quick_buy) + ' · Sell ' + money(t.quick_sell),
      })))))
    .addActionRowComponents(row(button('spawner-settings:add:' + owner, 'Add spawner', ButtonStyle.Success),
      button('spawner-settings:minimums:' + owner, 'Minimum quantities', ButtonStyle.Secondary)));
  if (pages > 1) panel.addActionRowComponents(row(
    button('spawner-settings:page:' + owner + ':' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('spawner-settings:page:' + owner + ':' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(display('**Public panel layout**\nCurrent layout · **' + (layout === 'dropdown' ? 'Dropdowns' : 'Buttons') + '**'))
    .addActionRowComponents(row(
      button('spawner-settings:layout:' + owner + ':dropdown', 'Dropdowns', layout === 'dropdown' ? ButtonStyle.Primary : ButtonStyle.Secondary, layout === 'dropdown'),
      button('spawner-settings:layout:' + owner + ':buttons', 'Buttons', layout === 'buttons' ? ButtonStyle.Primary : ButtonStyle.Secondary, layout === 'buttons')))
    .addTextDisplayComponents(display('**Log channels** · Set in `/configurelogs`\n' +
      '**Trades:** ' + (log ? '<#' + log + '>' : 'Not set') + '\n' +
      '**Price changes:** ' + (logSettings.price_log_channel ? '<#' + logSettings.price_log_channel + '>' : 'Uses trade log channel') + '\n' +
      '**Tax proofs:** ' + (logSettings.tax_proof_channel ? '<#' + logSettings.tax_proof_channel + '>' : 'Not set')))
    .addActionRowComponents(row(
      button('spawner-settings:post:' + owner, 'Post spawner panel', ButtonStyle.Success),
      button('spawner-settings:hide:' + owner, 'Hide spawners', ButtonStyle.Secondary),
      button('spawner-settings:ticket-categories:' + owner, 'Ticket categories', ButtonStyle.Primary)));
  if (admin) panel
    .addTextDisplayComponents(display('**Daily restock checks** · ' + (stockChecksEnabled(db, guild) ? 'On' : 'Off')))
    .addActionRowComponents(row(button('spawner-settings:stock-toggle:' + owner,
      stockChecksEnabled(db, guild) ? 'Turn daily checks off' : 'Turn daily checks on', ButtonStyle.Secondary),
      button('spawner-settings:roles:' + owner, 'Spawner roles', ButtonStyle.Primary)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function minimumSettings(guild, owner, page = 0, notice = '') {
  const list = types(guild), pages = Math.max(1, Math.ceil(list.length / 25));
  page = Math.max(0, Math.min(page, pages - 1));
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Spawner Minimum Quantities\nSelect a spawner to set its minimum trade quantity.' +
      (notice ? '\n-# ' + notice : '')));
  const visible = list.slice(page * 25, (page + 1) * 25);
  if (visible.length) panel.addActionRowComponents(row(new StringSelectMenuBuilder()
    .setCustomId('spawner-settings:minimum-type:' + owner).setPlaceholder('Choose a spawner')
    .addOptions(visible.map(t => ({ label: t.name, value: t.key, description: 'Minimum: ' + spawnerMinimum(t) })))));
  if (pages > 1) panel.addActionRowComponents(row(
    button('spawner-settings:minimum-page:' + owner + ':' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('spawner-settings:minimum-page:' + owner + ':' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function orderChannelSettings(guild, owner, notice = '') {
  const settings = db.prepare('SELECT trusted_channel, team_channel FROM market_settings WHERE guild_id = ?').get(guild) ?? {};
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Spawner Order Channels' + (notice ? '\n-# ' + notice : '')));
  for (const [kind, label, column] of [
    ['trusted', 'Trusted order channel', 'trusted_channel'], ['team', 'Spawner team order channel', 'team_channel'],
  ]) {
    const picker = new ChannelSelectMenuBuilder().setCustomId('spawner-settings:order-channel:' + owner + ':' + kind)
      .setPlaceholder('Choose ' + label.toLowerCase()).setChannelTypes(ChannelType.GuildText);
    if (settings[column]) picker.setDefaultChannels(settings[column]);
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('**' + label + '**\n' +
      (settings[column] ? '<#' + settings[column] + '>' : 'Not set')))
      .addActionRowComponents(row(picker));
  }
  panel.addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

export function ticketCategoryId(guild, kind, side) {
  return db.prepare('SELECT category_id FROM spawner_ticket_categories WHERE guild_id = ? AND kind = ? AND side = ?')
    .get(guild, kind, side)?.category_id ?? null;
}

function ticketCategorySettings(guild, owner, notice = '') {
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Spawner Ticket Categories' + (notice ? '\n-# ' + notice : '')));
  for (const [kind, label] of [['trusted', 'Trusted'], ['team', 'Spawner Team']]) {
    for (const side of ['buy', 'sell']) {
      const current = ticketCategoryId(guild, kind, side);
      const picker = new ChannelSelectMenuBuilder().setCustomId('spawner-settings:ticket-category:' + owner + ':' + kind + ':' + side)
        .setPlaceholder('Choose ' + label + ' ' + side + ' category').setChannelTypes(ChannelType.GuildCategory);
      if (current) picker.setDefaultChannels(current);
      panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        '**' + label + ' · ' + (side === 'buy' ? 'Buy' : 'Sell') + '**\n' + (current ? '<#' + current + '>' : 'Not set')))
        .addActionRowComponents(row(picker));
    }
  }
  panel.addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function roleSettings(guild, owner, notice = '') {
  const roles = spawnerRoles(guild);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Spawner Roles' + (notice ? '\n-# ' + notice : '')))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Spawner Roles\n' +
      '**Spawner Manager Role**\n' + (roles.manager_role ? '<@&' + roles.manager_role + '>' : 'Not set') +
      '\n-# Can manage prices, visibility and public panels.'))
    .addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('spawner-settings:manager:' + owner)
      .setPlaceholder('Choose spawner manager role').setMinValues(1).setMaxValues(1)))
    .addActionRowComponents(row(button('spawner-settings:clear-manager:' + owner, 'Clear manager', ButtonStyle.Secondary, !roles.manager_role)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Primary Spawner Team Role**\n' +
      (roles.primary_role ? '<@&' + roles.primary_role + '>' : 'Not set') + '\n-# Can view and resolve pending server trades.'))
    .addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('spawner-settings:primary:' + owner)
      .setPlaceholder('Choose primary spawner team role').setMinValues(1).setMaxValues(1)))
    .addActionRowComponents(row(button('spawner-settings:clear-primary:' + owner, 'Clear primary', ButtonStyle.Secondary, !roles.primary_role)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Trusted Spawner Role**\n' +
      (roles.trusted_role ? '<@&' + roles.trusted_role + '>' : 'Not set') + '\n-# Can access new market tickets. Trusted orders ping this role.'))
    .addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('spawner-settings:trusted-role:' + owner)
      .setPlaceholder('Choose trusted spawner role').setMinValues(1).setMaxValues(1)))
    .addActionRowComponents(row(button('spawner-settings:clear-trusted-role:' + owner, 'Clear trusted', ButtonStyle.Secondary, !roles.trusted_role)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Spawner Blacklist Role**\n' +
      (roles.blacklist_role ? '<@&' + roles.blacklist_role + '>' : 'Not set') + '\n-# Members with this role cannot open spawner tickets.'))
    .addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('spawner-settings:blacklist-role:' + owner)
      .setPlaceholder('Choose spawner blacklist role').setMinValues(1).setMaxValues(1)))
    .addActionRowComponents(row(button('spawner-settings:clear-blacklist-role:' + owner, 'Clear blacklist role', ButtonStyle.Secondary, !roles.blacklist_role)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Restock Check Blacklist Role**\n' +
      (roles.stock_blacklist_role ? '<@&' + roles.stock_blacklist_role + '>' : 'Not set') + '\n-# Members with this role will not receive stock check DMs.'))
    .addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('spawner-settings:stock-blacklist:' + owner)
      .setPlaceholder('Choose restock check blacklist role').setMinValues(1).setMaxValues(1)))
    .addActionRowComponents(row(button('spawner-settings:clear-stock-blacklist:' + owner, 'Clear restock blacklist', ButtonStyle.Secondary, !roles.stock_blacklist_role)))
    .addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function visibilitySettings(guild, owner, page = 0) {
  const list = types(guild), pages = Math.max(1, Math.ceil(list.length / 25));
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = list.slice(page * 25, (page + 1) * 25);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Hide Spawners\n' +
      'Select spawners to hide from the public market. Clear selections to unhide them.\n' +
      visible.map(t => (t.hidden ? '🔒 ' : '👁️ ') + t.name).join('\n')));
  if (visible.length) panel.addActionRowComponents(row(new StringSelectMenuBuilder()
    .setCustomId('spawner-settings:visibility:' + owner + ':' + page).setPlaceholder('Select hidden spawners')
    .setMinValues(0).setMaxValues(visible.length)
    .addOptions(visible.map(t => ({ label: t.name, value: t.key, default: Boolean(t.hidden) })))));
  if (pages > 1) panel.addActionRowComponents(row(
    button('spawner-settings:hide:' + owner + ':' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('spawner-settings:hide:' + owner + ':' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function settingsModal(owner, type = null) {
  const modal = new ModalBuilder().setCustomId('spawner-settings:save:' + owner + ':' + (type?.key ?? 'new'))
    .setTitle(type ? 'Edit Spawner' : 'Add Spawner');
  const fields = [
    ['name', 'Spawner name', type?.name.replace(/ Spawner$/, '') ?? '', 40],
    ['price', 'Peer market price (e.g. 16m)', type ? type.price / 1000000 + 'm' : '', 20],
    ['webuy', 'Server buys for (e.g. 15m)', type ? type.quick_sell / 1000000 + 'm' : '', 20],
    ['wesell', 'Server sells for (e.g. 17m)', type ? type.quick_buy / 1000000 + 'm' : '', 20],
    ['stock', 'Available stock', String(type?.stock ?? 0), 8],
  ];
  for (const [id, label, value, max] of fields) {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short)
      .setRequired(true).setMaxLength(max);
    if (value) input.setValue(value);
    modal.addComponents(row(input));
  }
  return modal;
}

function pendingSettings(guild, owner, selected = null, notice = '', showBack = true) {
  const trades = db.prepare("SELECT * FROM quick_fulfillment WHERE guild_id = ? AND status = 'pending' ORDER BY id LIMIT 25").all(guild);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Pending Server Trades\n' +
      (trades.map(t => '#' + t.id + ' · ' + (t.side === 'buy' ? 'Buy' : 'Sell') + ' ' + t.quantity + ' ' +
        (getType(guild, t.key)?.name ?? t.key) + ' · <@' + t.user_id + '>').join('\n') || 'No pending trades.') +
      (notice ? '\n-# ' + notice : '')));
  if (trades.length) panel.addActionRowComponents(row(new StringSelectMenuBuilder()
    .setCustomId('spawner-settings:trade:' + owner).setPlaceholder('Choose a pending trade')
    .addOptions(trades.map(t => ({ label: 'Trade #' + t.id, value: String(t.id), default: String(t.id) === selected })))));
  if (trades.some(t => String(t.id) === selected)) panel.addActionRowComponents(row(
    button('spawner-settings:fulfill:' + owner + ':' + selected, 'Mark fulfilled', ButtonStyle.Success),
    button('spawner-settings:cancel:' + owner + ':' + selected, 'Cancel trade', ButtonStyle.Danger)));
  if (showBack) panel.addActionRowComponents(row(button('spawner-settings:back:' + owner, 'Back to settings')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

async function handleSpawnerSettings(i) {
  if (!i.customId?.startsWith('spawner-settings:')) return false;
  const [, action, owner, arg] = i.customId.split(':');
  if (['order-channels', 'order-channel', 'pending', 'trade', 'fulfill', 'cancel'].includes(action)) {
    await privateReply(i, { content: 'Spawner trades now use tickets. Manage the trade inside its ticket.' }); return true;
  }
  const admin = Boolean(i.guildId && hasBotAdminRole(i.member, i.guildId));
  const manage = Boolean(i.guildId && canManageSpawner(i.member, i.guildId));
  if (!i.guildId || owner !== i.user.id || !canConfigureSpawner(i.member, i.guildId)) {
    await privateReply(i, { content: 'Only the authorized member who opened this panel can use it.' }); return true;
  }
  const roleActions = ['roles', 'manager', 'primary', 'trusted-role', 'blacklist-role', 'clear-manager', 'clear-primary', 'clear-trusted-role', 'clear-blacklist-role',
    'stock-blacklist', 'clear-stock-blacklist', 'stock-toggle'];
  const teamActions = ['pending', 'trade', 'fulfill', 'cancel', 'back'];
  if ((roleActions.includes(action) && !admin) || (!manage && !teamActions.includes(action))) {
    await privateReply(i, { content: 'You do not have permission to change these spawner settings.' }); return true;
  }
  const main = (page = 0, notice = '') => manage
    ? settingsPanel(i.guildId, owner, page, notice, admin) : pendingSettings(i.guildId, owner, null, notice, false);
  const update = async payload => {
    if (i.isModalSubmit() && !i.isFromMessage?.()) await privateReply(i, payload);
    else await updateMarket(i, payload);
    if (['manager', 'primary', 'trusted-role', 'blacklist-role', 'clear-manager', 'clear-primary',
      'clear-trusted-role', 'clear-blacklist-role', 'stock-blacklist', 'clear-stock-blacklist', 'stock-toggle', 'log', 'price-log', 'tax-proof', 'layout'].includes(action)) {
      try { await backupSpawnerSettings(i.guild); }
      catch (error) {
        console.error('Could not back up spawner settings.', error.code ?? error.message);
        await i.followUp({ content: 'Settings were saved locally but could not be backed up. Check Manage Channels and the bot-spawner-settings channel.', flags: MessageFlags.Ephemeral });
      }
    }
  };
  if (action === 'add' && i.isButton()) { await i.showModal(settingsModal(owner)); return true; }
  if (action === 'minimums' && i.isButton()) { await update(minimumSettings(i.guildId, owner)); return true; }
  if (action === 'minimum-page' && i.isButton()) { await update(minimumSettings(i.guildId, owner, Number(arg) || 0)); return true; }
  if (action === 'minimum-type' && i.isStringSelectMenu()) {
    const type = getType(i.guildId, i.values[0]);
    if (!type) { await privateReply(i, { content: 'Spawner not found.' }); return true; }
    await i.showModal(new ModalBuilder().setCustomId('spawner-settings:minimum-save:' + owner + ':' + type.key)
      .setTitle('Minimum quantity').addComponents(row(new TextInputBuilder().setCustomId('value')
        .setLabel('Minimum quantity (1–100,000)').setStyle(TextInputStyle.Short).setRequired(true)
        .setValue(String(spawnerMinimum(type))).setMaxLength(6))));
    return true;
  }
  if (action === 'minimum-save' && i.isModalSubmit()) {
    const type = getType(i.guildId, arg), min = quantity(i.fields.getTextInputValue('value'));
    if (!type || !min) { await privateReply(i, { content: 'Enter a whole number from 1 to 100,000.' }); return true; }
    db.prepare('UPDATE spawners SET minimum_quantity = ? WHERE guild_id = ? AND key = ?').run(min, i.guildId, type.key);
    await update(minimumSettings(i.guildId, owner, Math.floor(types(i.guildId).findIndex(t => t.key === type.key) / 25),
      type.name + ' minimum saved.'));
    return true;
  }
  if (action === 'edit' && i.isStringSelectMenu()) {
    const type = getType(i.guildId, i.values[0]);
    if (!type) { await privateReply(i, { content: 'Spawner not found.' }); return true; }
    await i.showModal(settingsModal(owner, type)); return true;
  }
  if (action === 'save' && i.isModalSubmit()) {
    const field = key => i.fields.getTextInputValue(key).trim();
    const name = field('name').replace(/ spawner$/i, '') + ' Spawner';
    const key = arg === 'new' ? keyFor(name) : arg;
    const price = priceInput(field('price')), buy = priceInput(field('wesell')), sell = priceInput(field('webuy'));
    const stockText = field('stock'), stock = Number(stockText);
    if (!key || !price || !buy || !sell || sell > buy || !/^\d+$/.test(stockText) || stock > 10000000) {
      await privateReply(i, { content: 'Use valid prices, a server buy price no higher than its sell price, and stock from 0 to 10,000,000.' }); return true;
    }
    if (arg === 'new' && getType(i.guildId, key)) {
      await privateReply(i, { content: 'That spawner already exists. Select it to edit.' }); return true;
    }
    if (arg !== 'new' && !getType(i.guildId, key)) {
      await privateReply(i, { content: 'Spawner not found.' }); return true;
    }
    const previous = getType(i.guildId, key);
    db.prepare(`INSERT INTO spawners (guild_id, key, name, price, quick_buy, quick_sell, stock) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, key) DO UPDATE SET name = excluded.name, price = excluded.price,
      quick_buy = excluded.quick_buy, quick_sell = excluded.quick_sell, stock = excluded.stock`)
      .run(i.guildId, key, name, price, buy, sell, stock);
    db.prepare('INSERT OR REPLACE INTO spawner_prices (guild_id, key, hour, price) VALUES (?, ?, ?, ?)').run(i.guildId, key, hour(), price);
    if (previous) await logPriceChanges(i.client, i.guildId, { key, name }, i.user.id, [
      { side: 'Reference', old: previous.price, value: price }, { side: 'Buy', old: previous.quick_buy, value: buy },
      { side: 'Sell', old: previous.quick_sell, value: sell },
    ]);
    await update(main(0, name + ' saved.'));
    void refreshMarketPanels(i.client, i.guildId); return true;
  }
  if (action === 'layout' && i.isButton() && ['dropdown', 'buttons'].includes(arg)) {
    setMarketLayout(i.guildId, arg);
    await update(main(0, 'Layout saved.'));
    void refreshMarketPanels(i.client, i.guildId); return true;
  }
  if (['log', 'price-log', 'tax-proof'].includes(action) && i.isChannelSelectMenu()) {
    const channel = await i.guild.channels.fetch(i.values[0]).catch(() => null);
    if (!channel || channel.guildId !== i.guildId || channel.type !== ChannelType.GuildText) {
      await privateReply(i, { content: 'Choose a text channel in this server.' }); return true;
    }
    const column = action === 'tax-proof' ? 'tax_proof_channel' : action === 'price-log' ? 'price_log_channel' : 'log_channel';
    db.prepare('INSERT INTO market_settings (guild_id, ' + column + ') VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET ' + column + ' = excluded.' + column)
      .run(i.guildId, channel.id);
    await update(main(0, action === 'tax-proof' ? 'Tax proof channel saved.' : action === 'price-log' ? 'Price log channel saved.' : 'Trade log channel saved.')); return true;
  }
  if (action === 'order-channels' && i.isButton()) { await update(orderChannelSettings(i.guildId, owner)); return true; }
  if (action === 'ticket-categories' && i.isButton()) { await update(ticketCategorySettings(i.guildId, owner)); return true; }
  if (action === 'ticket-category' && i.isChannelSelectMenu()) {
    const [, , , kind, side] = i.customId.split(':');
    if (!['trusted', 'team'].includes(kind) || !['buy', 'sell'].includes(side)) return false;
    await i.deferUpdate();
    const category = await i.guild.channels.fetch(i.values[0]).catch(() => null);
    if (!category || category.guildId !== i.guildId || category.type !== ChannelType.GuildCategory) {
      await i.followUp({ content: 'Choose a category in this server.', flags: MessageFlags.Ephemeral }); return true;
    }
    try { await openSpawnerSettingsStorage(i.guild, true); }
    catch (error) {
      console.error('Could not open spawner settings backup.', error.code ?? error.message);
      await i.followUp({ content: 'Could not save. Give the bot Manage Channels and access to bot-spawner-settings.', flags: MessageFlags.Ephemeral });
      return true;
    }
    db.prepare(`INSERT INTO spawner_ticket_categories (guild_id, kind, side, category_id) VALUES (?, ?, ?, ?)
      ON CONFLICT(guild_id, kind, side) DO UPDATE SET category_id = excluded.category_id`)
      .run(i.guildId, kind, side, category.id);
    try {
      await backupSpawnerSettings(i.guild);
      await i.editReply(ticketCategorySettings(i.guildId, owner, 'Ticket category saved and backed up.'));
    } catch (error) {
      console.error('Could not back up spawner categories.', error.code ?? error.message);
      await i.editReply(ticketCategorySettings(i.guildId, owner, 'Saved locally, but the backup failed. Check bot permissions.'));
    }
    return true;
  }
  if (action === 'order-channel' && i.isChannelSelectMenu() && ['trusted', 'team'].includes(arg)) {
    const channel = await i.guild.channels.fetch(i.values[0]).catch(() => null);
    if (!channel || channel.guildId !== i.guildId || channel.type !== ChannelType.GuildText) {
      await privateReply(i, { content: 'Choose a text channel in this server.' }); return true;
    }
    const column = arg === 'trusted' ? 'trusted_channel' : 'team_channel';
    db.prepare('INSERT INTO market_settings (guild_id, ' + column + ') VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET ' +
      column + ' = excluded.' + column).run(i.guildId, channel.id);
    await update(orderChannelSettings(i.guildId, owner, 'Order channel saved.')); return true;
  }
  if (action === 'page' && i.isButton()) { await update(main(Number(arg))); return true; }
  if (action === 'back' && i.isButton()) { await update(main()); return true; }
  if (action === 'roles' && i.isButton()) { await update(roleSettings(i.guildId, owner)); return true; }
  if (action === 'stock-toggle' && i.isButton()) {
    const enabled = !stockChecksEnabled(db, i.guildId);
    setStockChecksEnabled(db, i.guildId, enabled);
    await update(main(0, 'Daily stock checks turned ' + (enabled ? 'on' : 'off') + '.'));
    void refreshMarketPanels(i.client, i.guildId); return true;
  }
  if ((action === 'stock-blacklist' && i.isRoleSelectMenu()) || (action === 'clear-stock-blacklist' && i.isButton())) {
    const role = action === 'clear-stock-blacklist' ? null : i.values[0];
    if (role === i.guildId) { await privateReply(i, { content: 'Choose a role other than @everyone.' }); return true; }
    db.prepare('INSERT INTO market_settings (guild_id, stock_blacklist_role) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET stock_blacklist_role = excluded.stock_blacklist_role')
      .run(i.guildId, role);
    await update(roleSettings(i.guildId, owner, 'Restock blacklist saved.')); return true;
  }
  if ((['manager', 'primary', 'trusted-role', 'blacklist-role'].includes(action) && i.isRoleSelectMenu()) ||
      (['clear-manager', 'clear-primary', 'clear-trusted-role', 'clear-blacklist-role'].includes(action) && i.isButton())) {
    const column = action.includes('blacklist') ? 'blacklist_role' : action.includes('manager') ? 'manager_role' : action.includes('trusted') ? 'trusted_role' : 'primary_role';
    const role = action.startsWith('clear-') ? null : i.values[0];
    if (role === i.guildId) { await privateReply(i, { content: 'Choose a role other than @everyone.' }); return true; }
    db.prepare('INSERT INTO market_settings (guild_id, ' + column + ') VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET ' +
      column + ' = excluded.' + column).run(i.guildId, role);
    await update(roleSettings(i.guildId, owner, 'Role setting saved.')); return true;
  }
  if (action === 'post' && i.isButton()) {
    if (!i.channel?.isSendable()) { await privateReply(i, { content: 'Choose a server text channel where the bot can post.' }); return true; }
    await i.deferUpdate();
    try {
      const message = await i.channel.send(await marketPageWithChart(i.guildId));
      db.prepare('INSERT OR REPLACE INTO market_panels (channel_id, message_id, guild_id) VALUES (?, ?, ?)')
        .run(i.channelId, message.id, i.guildId);
      await i.editReply(main(0, 'Spawner panel posted in <#' + i.channelId + '>.'));
    } catch (error) {
      console.error('Could not post spawner panel.', error.code ?? error.message);
      await i.editReply(main(0, 'Could not post the panel. Check the bot’s channel permissions.'));
    }
    return true;
  }
  if (action === 'hide' && i.isButton()) { await update(visibilitySettings(i.guildId, owner, Number(arg) || 0)); return true; }
  if (action === 'visibility' && i.isStringSelectMenu()) {
    const page = Math.max(0, Number(arg) || 0), visible = types(i.guildId).slice(page * 25, (page + 1) * 25);
    const selected = new Set(i.values);
    transaction(() => {
      const save = db.prepare('UPDATE spawners SET hidden = ? WHERE guild_id = ? AND key = ?');
      for (const t of visible) save.run(selected.has(t.key) ? 1 : 0, i.guildId, t.key);
    });
    await update(visibilitySettings(i.guildId, owner, page));
    void refreshMarketPanels(i.client, i.guildId); return true;
  }
  if (action === 'pending' && i.isButton()) { await update(pendingSettings(i.guildId, owner)); return true; }
  if (action === 'trade' && i.isStringSelectMenu()) {
    await update(pendingSettings(i.guildId, owner, i.values[0], '', manage)); return true;
  }
  if (['fulfill', 'cancel'].includes(action) && i.isButton()) {
    const fulfilled = action === 'fulfill';
    const trade = transaction(() => {
      const t = db.prepare("SELECT * FROM quick_fulfillment WHERE id = ? AND guild_id = ? AND status = 'pending'").get(Number(arg), i.guildId);
      if (!t) return null;
    if (!fulfilled && t.side === 'buy' && t.stock_reserved) {
        db.prepare('UPDATE spawners SET stock = stock + ? WHERE guild_id = ? AND key = ?').run(t.quantity, i.guildId, t.key);
      }
    if (fulfilled && t.stock_reserved === -1) {
      db.prepare('UPDATE spawners SET stock = stock + ? WHERE guild_id = ? AND key = ?').run(t.quantity, i.guildId, t.key);
    }
      db.prepare('UPDATE quick_fulfillment SET status = ? WHERE id = ?').run(fulfilled ? 'fulfilled' : 'cancelled', t.id);
      return t;
    });
    await update(pendingSettings(i.guildId, owner, null, trade ? 'Trade #' + arg + ' updated.' : 'Trade is no longer pending.', manage));
    if (trade) await finishOrderCard(i.client, i.guildId, 'team', trade.id, fulfilled ? 'fulfilled' : 'cancelled');
    if (trade) await dm(i.client, trade.user_id, { embeds: [marketEmbed('Quick Trade Updated',
      'Trade #' + arg + ' was marked ' + (fulfilled ? 'fulfilled' : 'cancelled') + '.')] }).catch(() => {});
    return true;
  }
  await privateReply(i, { content: 'This settings control is no longer available. Open /configurespawner again.' });
  return true;
}


const tradeChecklistHeading = '## Rate the trade';

function completionChecklist(id, customerId) {
  const confirmations = db.prepare('SELECT customer_confirmed, staff_confirmed FROM market_order_posts WHERE id = ?').get(id) ?? {};
  const rating = db.prepare('SELECT stars, reason FROM spawner_trade_ratings WHERE trade_id = ? AND customer_id = ?').get(id, customerId);
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(tradeChecklistHeading +
      '\nCustomer, select a star rating for your Spawner Team experience to unlock Customer Confirm.'))
    .addActionRowComponents(row(...[1, 2, 3, 4, 5].map(stars => new ButtonBuilder()
      .setCustomId(`market:trade-rate:${id}:${stars}`).setLabel(String(stars))
      .setEmoji(tradeEmojis.star?.id ? { id: tradeEmojis.star.id, name: tradeEmojis.star.name } : '⭐')
      .setStyle(rating?.stars === stars ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(Boolean(confirmations.customer_confirmed)))));
  if (rating && !confirmations.customer_confirmed) container.addActionRowComponents(row(
    new ButtonBuilder().setCustomId(`market:trade-rate-reason:${id}:${rating.stars}`)
      .setLabel(rating.reason ? 'Edit reason' : 'Add reason (optional)').setStyle(ButtonStyle.Secondary)));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Final confirmation**\n-# Customer · ' +
      (confirmations.customer_confirmed ? 'Confirmed' : rating ? 'Ready' : 'Awaiting rating') + '  |  Team · ' +
      (confirmations.staff_confirmed ? 'Confirmed' : 'Pending')));
  container.addActionRowComponents(row(
    new ButtonBuilder().setCustomId(`market:trade-confirm:${id}:customer`).setLabel('Customer Confirm')
      .setStyle(ButtonStyle.Success).setDisabled(!rating || Boolean(confirmations.customer_confirmed)),
    new ButtonBuilder().setCustomId(`market:trade-confirm:${id}:team`).setLabel('Team Confirm')
      .setStyle(ButtonStyle.Primary).setDisabled(Boolean(confirmations.staff_confirmed))));
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: noPings };
}

const publishingRatings = new Set();
const ratingAttempts = new Map();
async function publishTradeRating(client, guild, id, staffId) {
  const lock = guild + ':' + id;
  if (publishingRatings.has(lock)) return;
  publishingRatings.add(lock);
  ratingAttempts.set(lock, Date.now());
  try { await publishTradeRatingUnlocked(client, guild, id, staffId); }
  finally { publishingRatings.delete(lock); }
}
function retryTradeRatings(client, guild) {
  const pending = db.prepare(`SELECT r.trade_id, r.staff_id FROM spawner_trade_ratings r
    JOIN market_order_posts p ON p.id = r.trade_id
    WHERE r.guild_id = ? AND p.customer_confirmed = 1 AND r.staff_id IS NOT NULL AND (r.log_sent = 0 OR r.dm_sent = 0)`).all(guild);
  for (const rating of pending) {
    if (Date.now() - (ratingAttempts.get(guild + ':' + rating.trade_id) ?? 0) < 15 * 60 * 1000) continue;
    void publishTradeRating(client, guild, rating.trade_id, rating.staff_id)
      .catch(error => console.warn('Could not retry spawner rating.', error.code ?? error.message));
  }
}
async function publishTradeRatingUnlocked(client, guild, id, staffId) {
  const rating = db.prepare('SELECT * FROM spawner_trade_ratings WHERE trade_id = ? AND guild_id = ?').get(id, guild);
  if (!rating) return;
  const post = db.prepare('SELECT * FROM market_order_posts WHERE id = ? AND guild_id = ?').get(id, guild);
  const target = rating.staff_id ?? staffId ?? post?.trade_staff_id ?? post?.claimed_by;
  if (!target || target === rating.customer_id) return;
  db.prepare('UPDATE spawner_trade_ratings SET staff_id = ? WHERE trade_id = ?').run(target, id);
  const text = '**Rating** · ' + tradeEmoji('star', '⭐').repeat(rating.stars) + ' (' + rating.stars + '/5)\n' +
    '**Customer** · <@' + rating.customer_id + '>\n**Spawner Team** · <@' + target + '>\n' +
    '**Trade** · #' + String(id).padStart(4, '0') + '\n**Reason** · ' + (rating.reason || 'No reason provided').replace(/@/g, '@\u200b');
  if (!rating.log_sent) {
    try {
      const logId = db.prepare('SELECT log_channel FROM market_settings WHERE guild_id = ?').get(guild)?.log_channel;
      const channel = logId && await client.channels.fetch(logId);
      if (!channel || channel.guildId !== guild || !channel.isSendable()) throw new Error('Trade log channel not configured or unavailable');
      await channel.send(marketPayload({ embeds: [marketEmbed('Spawner Trade Rating', text)] }));
      db.prepare('UPDATE spawner_trade_ratings SET log_sent = 1 WHERE trade_id = ?').run(id);
    } catch (error) { console.warn('Could not send spawner rating log.', error.code ?? error.message); }
  }
  if (!rating.dm_sent) {
    try {
      await dm(client, target, { embeds: [marketEmbed('You received a trade rating', text)] });
      db.prepare('UPDATE spawner_trade_ratings SET dm_sent = 1 WHERE trade_id = ?').run(id);
    } catch (error) { console.warn('Could not DM spawner rating.', error.code ?? error.message); }
  }
}

export async function refreshTradeChecklists(client, guildId) {
  const posts = db.prepare("SELECT id, ticket_id, user_id FROM market_order_posts WHERE guild_id = ? AND status = 'claimed' AND ticket_id IS NOT NULL").all(guildId);
  let updated = 0;
  for (const post of posts) {
    try {
      const channel = await client.channels.fetch(post.ticket_id);
      if (!channel?.messages || channel.guildId !== guildId) continue;
      const messages = await channel.messages.fetch({ limit: 100 });
      for (const message of messages.values()) {
        if (message.author?.id !== client.user?.id) continue;
        const components = JSON.stringify(message.components);
        if (!components.includes(`market:trade-confirm:${post.id}:`)) continue;
        if (components.includes('unlock Customer Confirm') && components.includes(`market:trade-confirm:${post.id}:customer`) &&
            (!tradeEmojis.star?.id || components.includes(tradeEmojis.star.id)) && !components.includes('Do you have more?')) continue;
        await message.edit(completionChecklist(post.id, post.user_id));
        updated++;
      }
    } catch (error) {
      console.error('Could not refresh a trade checklist.', error.code ?? error.message);
    }
  }
  return updated;
}

async function handleTradeControl(i, action, rawId, field, value, checklistOwner) {
  const id = Number(rawId);
  const post = i.guildId && Number.isSafeInteger(id) && id > 0
    ? db.prepare("SELECT * FROM market_order_posts WHERE id = ? AND guild_id = ? AND ticket_id = ? AND status = 'claimed'")
      .get(id, i.guildId, i.channelId) : null;
  const reject = async content => { await privateReply(i, { content }); return true; };
  if (!post) return reject('This trade is no longer active.');
  const roles = spawnerRoles(i.guildId);
  const customer = i.user.id === post.user_id;
  const botAdmin = hasBotAdminRole(i.member, i.guildId);
  const manager = canManageSpawner(i.member, i.guildId);
  const trader = botAdmin || !customer && (manager || (post.kind === 'team' ? hasRole(i.member, roles.primary_role)
    : post.claimed_by ? i.user.id === post.claimed_by : hasRole(i.member, roles.trusted_role)));
  const forceClose = action === 'trade-force-close' || action === 'trade-force-close-reason';
  if (forceClose && !botAdmin && !hasRole(i.member, roles.trusted_role)) return reject('Only the Trusted Spawner team or bot admins can force close a trade.');
  if (!forceClose && !customer && !trader) return reject('Only the customer and assigned spawner staff can use these controls.');
  if ((action === 'trade-cancel' || action === 'trade-cancel-reason') && !customer && !botAdmin) {
    return reject('Only the customer can cancel this trade.');
  }
  if (action === 'trade-blacklist' && i.isButton()) {
    if (!roles.blacklist_role) return reject('Set the Spawner Blacklist Role in /configurespawner first.');
    if (await isSpawnerBlacklisted(i)) return reject('You already have the Spawner Blacklist Role.');
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const role = i.guild.roles.cache.get(roles.blacklist_role) ?? await i.guild.roles.fetch(roles.blacklist_role);
      if (!role || role.managed || role.id === i.guildId || !role.editable) throw new Error('Role cannot be assigned');
      const member = i.member?.roles?.add ? i.member : await i.guild.members.fetch(i.user.id);
      await member.roles.add(role.id, 'Spawner blacklist button used by member');
      await i.editReply('You have been blacklisted from opening spawner tickets.');
    } catch (error) {
      console.error('Could not assign spawner blacklist role.', error.code ?? error.message);
      await i.editReply('I could not assign the blacklist role. Check my Manage Roles permission and role position.');
    }
    return true;
  }
  if (action === 'trade-force-complete' && !manager) return reject('Only spawner managers can force complete a trade.');
  if (action === 'trade-answer' || action === 'trade-trust-report') return reject('This checklist has been replaced. Open Mark Complete for the rating panel.');
  if (action === 'trade-rate' || action === 'trade-rate-reason') {
    const stars = Number(field);
    if (!customer || !Number.isInteger(stars) || stars < 1 || stars > 5) return reject('Only the customer can rate this trade.');
    if (db.prepare('SELECT customer_confirmed FROM market_order_posts WHERE id = ?').get(id)?.customer_confirmed) {
      return reject('Your rating has already been confirmed.');
    }
    if (action === 'trade-rate' && i.isButton()) {
      const staffId = post.trade_staff_id ?? post.claimed_by ?? null;
      db.prepare(`INSERT INTO spawner_trade_ratings
        (trade_id, guild_id, customer_id, staff_id, stars, reason, created_at) VALUES (?, ?, ?, ?, ?, '', ?)
        ON CONFLICT(trade_id) DO UPDATE SET stars = excluded.stars
        WHERE spawner_trade_ratings.customer_id = excluded.customer_id`)
        .run(id, i.guildId, i.user.id, staffId === i.user.id ? null : staffId, stars, Date.now());
      await i.update(completionChecklist(id, post.user_id));
      return true;
    }
    const savedRating = db.prepare('SELECT reason FROM spawner_trade_ratings WHERE trade_id = ? AND customer_id = ?')
      .get(id, i.user.id);
    if (!savedRating) return reject('Select a star rating first.');
    if (action === 'trade-rate-reason' && i.isButton()) {
      const input = new TextInputBuilder().setCustomId('reason').setLabel('Reason for your rating')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000);
      if (savedRating.reason) input.setValue(savedRating.reason);
      await i.showModal(new ModalBuilder().setCustomId(`market:trade-rate-reason:${id}:${stars}`)
        .setTitle('Reason for your rating').addComponents(row(input)));
      return true;
    }
    if (action !== 'trade-rate-reason' || !i.isModalSubmit()) return reject('This rating control is unavailable.');
    const reason = i.fields.getTextInputValue('reason').trim();
    db.prepare('UPDATE spawner_trade_ratings SET reason = ? WHERE trade_id = ? AND customer_id = ?')
      .run(reason, id, i.user.id);
    if (i.isFromMessage?.()) await i.update(completionChecklist(id, post.user_id));
    else await privateReply(i, { content: 'Your rating reason was saved.' });
    return true;
  }
  if (action === 'trade-complete' && i.isButton()) {
    if (!customer && (hasRole(i.member, roles.primary_role) || hasRole(i.member, roles.trusted_role))) {
      db.prepare('UPDATE market_order_posts SET trade_staff_id = COALESCE(trade_staff_id, ?) WHERE id = ?').run(i.user.id, id);
    }
    await i.reply(completionChecklist(id, post.user_id));
    return true;
  }
  if (action === 'trade-confirm' && i.isButton()) {
    if (field === 'customer' && !customer || field === 'team' && !trader ||
      !['customer', 'team', 'shared', i.user.id].includes(field)) return reject('Only the matching side can use this confirmation button.');
    if (field !== 'team' && !db.prepare('SELECT 1 FROM spawner_trade_ratings WHERE trade_id = ? AND customer_id = ?').get(id, post.user_id)) {
      return reject('The customer must select a star rating first.');
    }
    action = 'trade-complete';
  }
  const reasonActions = ['trade-cancel', 'trade-report', 'trade-force-close'];
  if (i.isButton() && reasonActions.includes(action)) {
    const modal = new ModalBuilder().setCustomId('market:' + action + '-reason:' + id)
      .setTitle(action === 'trade-report' ? 'Report Trade Issue' : 'Close Trade')
      .addComponents(row(new TextInputBuilder().setCustomId('reason').setLabel('Reason')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)));
    await i.showModal(modal);
    return true;
  }
  if (i.isModalSubmit() && reasonActions.some(value => action === value + '-reason')) action = action.slice(0, -7);
  else if (!i.isButton()) return reject('This trade control is no longer available.');
  if (!['trade-complete', 'trade-cancel', 'trade-middleman', 'trade-report', 'trade-force-close', 'trade-force-complete'].includes(action)) {
    return reject('Unknown trade control.');
  }
  if (action === 'trade-middleman' || action === 'trade-report') {
    if (action === 'trade-middleman' && post.middleman_requested) return reject('A middleman has already been requested.');
    const logId = getTicketLogChannels(i.guildId).report_channel_id;
    if (!logId) return reject('Set the high-staff log channel with /configurelogs first.');
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const log = await i.client.channels.fetch(logId);
      if (!log || log.guildId !== i.guildId || !log.isSendable()) throw new Error('Log channel unavailable');
      const reason = i.isModalSubmit() ? i.fields.getTextInputValue('reason') || 'None' : 'None';
      await log.send({ embeds: [marketEmbed(action === 'trade-report' ? 'Trade Issue Reported' : 'Middleman Requested',
        'Trade #' + String(id).padStart(4, '0') + '\nBy: <@' + i.user.id + '>\nTicket: <#' + i.channelId + '>\nReason: ' +
        reason.replace(/@/g, '@\u200b'))], allowedMentions: noPings });
      if (action === 'trade-middleman') db.prepare('UPDATE market_order_posts SET middleman_requested = 1 WHERE id = ?').run(id);
      await i.editReply(action === 'trade-report' ? 'Issue sent to high staff.' : 'Middleman request sent to high staff.');
    } catch (error) {
      console.error('Could not log trade request.', error.code ?? error.message);
      await i.editReply('I could not send the request to high staff. Check the log channel and my permissions.');
    }
    return true;
  }
  if (notifyingClaims.has(-id)) return reject('This trade is already being closed.');
  let completed = action === 'trade-force-complete';
  if (action === 'trade-complete') {
    if (db.prepare("SELECT 1 FROM spawner_ticket_price_offers WHERE post_id = ? AND status IN ('pending', 'closing')").get(id)) {
      return reject('The customer must accept the updated price before this trade can be completed.');
    }
    const column = customer ? 'customer_confirmed' : 'staff_confirmed';
    db.prepare('UPDATE market_order_posts SET ' + column + ' = 1 WHERE id = ?').run(id);
    if (!customer && trader) {
      db.prepare('UPDATE market_order_posts SET trade_staff_id = COALESCE(trade_staff_id, ?) WHERE id = ?').run(i.user.id, id);
    }
    const updated = db.prepare('SELECT * FROM market_order_posts WHERE id = ?').get(id);
    completed = Boolean(updated.customer_confirmed && updated.staff_confirmed);
    if (!completed) {
      if (customer || updated.customer_confirmed) void publishTradeRating(i.client, i.guildId, id, customer ? undefined : i.user.id)
        .catch(error => console.warn('Could not publish rating.', error.code ?? error.message));
      await i.update(completionChecklist(id, post.user_id));
      return true;
    }
  }
  notifyingClaims.add(-id);
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const reason = completed ? 'Trade completed' : (i.isModalSubmit() ? i.fields.getTextInputValue('reason') : '') || 'Trade cancelled';
    const { closeMarketTicket } = await import('./tickets.js');
    const channel = await i.client.channels.fetch(post.ticket_id);
    if (!channel || !await closeMarketTicket(channel, i.user, reason)) {
      await i.editReply('The ticket remains open. Check the ticket log settings and try again.');
      return true;
    }
    transaction(() => {
      db.prepare('UPDATE market_order_posts SET status = ?, idle_due = NULL, requeue_at = NULL WHERE id = ?')
        .run(completed ? 'fulfilled' : 'cancelled', id);
      if (completed) {
        recordSpawnerTax(db, db.prepare('SELECT * FROM market_order_posts WHERE id = ?').get(id));
      }
      if (post.kind === 'team') {
        const order = db.prepare("SELECT * FROM quick_fulfillment WHERE id = ? AND status = 'pending'").get(post.source_id);
        if (order) {
          if ((!completed && order.side === 'buy' && order.stock_reserved) || (completed && order.stock_reserved === -1)) {
            db.prepare('UPDATE spawners SET stock = stock + ? WHERE guild_id = ? AND key = ?')
              .run(order.quantity, order.guild_id, order.key);
          }
          db.prepare('UPDATE quick_fulfillment SET status = ? WHERE id = ?').run(completed ? 'fulfilled' : 'cancelled', order.id);
        }
      } else {
        db.prepare("UPDATE market_orders SET status = ?, remaining = CASE WHEN ? THEN 0 ELSE remaining END WHERE id = ? AND status = 'open'")
          .run(completed ? 'filled' : 'cancelled', completed ? 1 : 0, post.source_id);
        db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)")
          .run(post.source_id, post.source_id);
      }
    });
    if (completed) void refreshTaxBoards(i.client, db, i.guildId)
      .catch(error => console.error('Could not refresh tax boards after trade completion.', error.code ?? error.message));
    if (completed) {
      const finished = db.prepare('SELECT * FROM market_order_posts WHERE id = ?').get(id);
      const trader = finished.trade_staff_id ?? finished.claimed_by;
      void publishTradeRating(i.client, i.guildId, id, trader).catch(error => console.warn('Could not publish rating.', error.code ?? error.message));
      if (trader && trader !== finished.user_id) {
        void requestRemainingStock(i.client, db, i.guildId, id, trader, finished.key)
          .catch(error => console.warn('Could not request remaining stock.', error.code ?? error.message));
      }
    }
    await i.editReply(completed ? 'Trade completed and ticket closed.' : 'Trade cancelled and ticket closed.')
      .catch(error => { if (error.code !== 10008 && error.code !== 10003) throw error; });
  } finally { notifyingClaims.delete(-id); }
  return true;
}

function canViewTradeHistory(i, target) {
  return target === i.user.id || canConfigureSpawner(i.member, i.guildId) || hasRole(i.member, spawnerRoles(i.guildId).trusted_role);
}

function priceHistoryPanel(guild, type, side = 'both', requestedPage = 0) {
  const filter = side === 'both' ? " AND side IN ('Buy', 'Sell')" : ' AND side = ?';
  const args = side === 'both' ? [guild, type.key] : [guild, type.key, side];
  const where = ' FROM spawner_price_audit WHERE guild_id = ? AND key = ?' + filter;
  const snapshots = side === 'Reference' && !db.prepare('SELECT COUNT(*) AS n' + where).get(...args).n;
  const count = snapshots
    ? db.prepare('SELECT COUNT(*) AS n FROM spawner_prices WHERE guild_id = ? AND key = ?').get(guild, type.key).n
    : db.prepare('SELECT COUNT(*) AS n' + where).get(...args).n;
  const pages = Math.max(1, Math.ceil(count / 5));
  const page = Math.max(0, Math.min(Number(requestedPage) || 0, pages - 1));
  const entries = snapshots
    ? db.prepare("SELECT 'Reference' AS side, NULL AS old_price, price AS new_price, hour AS changed_at FROM spawner_prices WHERE guild_id = ? AND key = ? ORDER BY hour DESC LIMIT 5 OFFSET ?")
      .all(guild, type.key, page * 5)
    : db.prepare('SELECT side, old_price, new_price, changed_at' + where + ' ORDER BY changed_at DESC, id DESC LIMIT 5 OFFSET ?')
      .all(...args, page * 5);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## ${tradeEmoji('chart', '📈')} ${type.name} Price History\n**Buy** · ${compactMoney(type.quick_buy)}  |  **Sell** · ${compactMoney(type.quick_sell)}` +
      (side === 'Reference' ? `\n**Reference** · ${compactMoney(type.price)}` : '')))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(entries.length
    ? entries.map(entry => `**${entry.side}** · ` + (entry.old_price == null ? compactMoney(entry.new_price)
      : `${compactMoney(entry.old_price)} → ${compactMoney(entry.new_price)}`) + ` · <t:${Math.floor(entry.changed_at / 1000)}:R>`).join('\n')
    : 'No recorded price changes yet.'));
  if (pages > 1) panel.addActionRowComponents(row(
    button(`market:prices:${type.key}:${side}:${page - 1}`, 'Previous', ButtonStyle.Secondary, page === 0),
    button(`market:prices:${type.key}:${side}:${page + 1}`, 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Page ${page + 1} / ${pages}`));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function topTradersPanel(guild, requestedPage = 0) {
  const ranking = db.prepare(`WITH participants AS (
    SELECT id, user_id AS trader FROM market_order_posts WHERE guild_id = ? AND status = 'fulfilled'
    UNION
    SELECT id, claimed_by FROM market_order_posts WHERE guild_id = ? AND status = 'fulfilled' AND kind = 'team' AND claimed_by IS NOT NULL
    UNION
    SELECT id, trade_staff_id FROM market_order_posts WHERE guild_id = ? AND status = 'fulfilled' AND kind = 'team' AND trade_staff_id IS NOT NULL
  ) SELECT trader, COUNT(*) AS trades FROM participants GROUP BY trader ORDER BY trades DESC, trader ASC`).all(guild, guild, guild);
  const pages = Math.max(1, Math.ceil(ranking.length / 10));
  const page = Math.max(0, Math.min(Number(requestedPage) || 0, pages - 1));
  const entries = ranking.slice(page * 10, page * 10 + 10);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## 🏆 Top Spawner Traders\nRanked by completed trades.'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(entries.length
    ? entries.map((entry, index) => `**${page * 10 + index + 1}.** <@${entry.trader}> · **${entry.trades}** trade${entry.trades === 1 ? '' : 's'}`).join('\n')
    : 'No completed trades yet.'));
  if (pages > 1) panel.addActionRowComponents(row(
    button('market:top:' + (page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
    button('market:top:' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${tradeEmoji('chart', '📈')} Page ${page + 1} / ${pages}`));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

function calculatorPanel(guild, type, count, side) {
  const each = side === 'buy' ? type.quick_buy : type.quick_sell;
  const total = each * count;
  const format = compactMoney;
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## ${spawnerIcon(guild, type.key)} Spawner Calculator\n**${type.name}** · ${side === 'buy' ? 'Buying from us' : 'Selling to us'}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Quantity** · ${count.toLocaleString('en-US')}\n**Price each** · ${format(each)}\n**Total** · ${format(total)}` +
      (side === 'sell' ? `\n**Tax (2%)** · ${format(Math.round(total * 0.02))}\n**Total after tax** · ${format(Math.round(total * 0.98))}` : '')));
  return { flags: MessageFlags.IsComponentsV2 | privateFlag, components: [panel], allowedMentions: noPings };
}

function tradeHistoryPanel(guild, target, owner, requestedPage = 0) {
  const where = 'guild_id = ? AND (user_id = ? OR claimed_by = ? OR trade_staff_id = ?)';
  const args = [guild, target, target, target];
  const count = db.prepare('SELECT COUNT(*) AS count FROM market_order_posts WHERE ' + where).get(...args).count;
  const pages = Math.max(1, Math.ceil(count / 5));
  const page = Math.max(0, Math.min(Number(requestedPage) || 0, pages - 1));
  const trades = db.prepare('SELECT * FROM market_order_posts WHERE ' + where + ' ORDER BY id DESC LIMIT 5 OFFSET ?').all(...args, page * 5);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${tradeEmoji('history', '📜')} Spawner Trade History\n<@${target}> · ${count} trade${count === 1 ? '' : 's'}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  if (!trades.length) panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('No spawner trades found.'));
  for (const trade of trades) {
    const type = getType(guild, trade.key)?.name ?? trade.key;
    const date = trade.closed_at ?? trade.created_at;
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${tradeEmoji('trade', '📦')} **Trade #${String(trade.id).padStart(4, '0')} · ${type}**\n` +
      `**Customer** · <@${trade.user_id}>\n**Trade** · ${trade.side === 'buy' ? 'Buying' : 'Selling'} ${trade.quantity.toLocaleString('en-US')}` +
      (Number.isFinite(trade.price_each) ? ` · ${money(trade.price_each)} each · ${money(trade.price_each * trade.quantity)} total` : '') +
      `\n**Status** · ${trade.status}` + (date ? ` · <t:${Math.floor(date / 1000)}:R>` : '') +
      (trade.claimed_by || trade.trade_staff_id ? `\n**Spawner team** · <@${trade.claimed_by ?? trade.trade_staff_id}>` : '')));
  }
  if (pages > 1) panel.addActionRowComponents(row(
    button(`market:history:${owner}:${target}:${page - 1}`, 'Previous', ButtonStyle.Secondary, page === 0),
    button(`market:history:${owner}:${target}:${page + 1}`, 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${tradeEmoji('chart', '📈')} Page ${page + 1} / ${pages}`));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

export async function handleSpawnerInteraction(i) {
  if (await handleTags(i, db, canManageSpawner, saveConfiguration)) return true;
  if (await handleSpawnerGuide(i)) return true;
  if (i.isChatInputCommand() && i.commandName === 'stockforce' && i.options.getSubcommand() === 'check') {
    if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'Only spawner managers or bot admins can send stock checks.' }); return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const members = [...new Set(['member', 'member2', 'member3', 'member4', 'member5']
      .map(name => i.options.getUser(name)?.id).filter(Boolean))];
    const result = await sendTargetedStockCheck(i.client, db, i.guildId, members);
    let backupFailed = false;
    if (result.sent || result.failed) {
      try { await saveConfiguration(i.guild); } catch { backupFailed = true; }
    }
    await i.editReply(result.error ?? 'Stock check DMs sent: ' + result.sent + ' · Failed: ' + result.failed + ' · Ineligible: ' + result.skipped +
      (backupFailed ? ' · Restart backup failed.' : ''));
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'stockremove') {
    if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'Only spawner managers or bot admins can remove stock.' }); return true;
    }
    seed(i.guildId);
    const type = resolveSpawner(i.guildId, i.options.getString('type', true));
    const amount = i.options.getInteger('amount', true);
    if (!type || !Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) {
      await privateReply(i, { content: 'Choose a valid spawner and an amount from 1 to 10,000,000.' }); return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const { removed, remaining } = removeStockTotal(db, i.guildId, type.key, amount, i.user.id);
    const results = await Promise.allSettled([
      refreshStockBoards(i.client, db, i.guildId, spawnerIcon), refreshMarketPanels(i.client, i.guildId), saveConfiguration(i.guild),
    ]);
    const failed = results.some(result => result.status === 'rejected');
    await i.editReply('Removed **' + removed.toLocaleString('en-US') + '** **' + type.name + '** spawners. Remaining total: **' + remaining.toLocaleString('en-US') + '**.' +
      (failed ? ' Some panel refreshes or the restart backup failed. Check the bot logs.' : ' Panels updated.'));
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'stockforce') {
    if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'Only spawner managers or bot admins can set stock.' }); return true;
    }
    seed(i.guildId);
    const type = resolveSpawner(i.guildId, i.options.getString('type', true));
    const amount = i.options.getInteger('amount', true);
    if (!type || !Number.isSafeInteger(amount) || amount < 0 || amount > 10000000) {
      await privateReply(i, { content: 'Choose a valid spawner and an amount from 0 to 10,000,000.' }); return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const target = i.options.getUser('member');
    if (target) {
      const member = await i.guild.members.fetch(target.id).catch(() => null);
      if (!member || target.bot) {
        await i.editReply('Choose a non-bot member of this server.'); return true;
      }
      saveMemberStock(db, i.guildId, target.id, type.key, amount);
    } else {
      forceStockTotal(db, i.guildId, type.key, amount, i.user.id);
    }
    const results = await Promise.allSettled([
      refreshStockBoards(i.client, db, i.guildId, spawnerIcon), refreshMarketPanels(i.client, i.guildId), saveConfiguration(i.guild),
    ]);
    const failed = results.some(result => result.status === 'rejected');
    const scope = target ? 'stock for <@' + target.id + '>' : 'total stock';
    await i.editReply('**' + type.name + '** ' + scope + ' set to **' + amount.toLocaleString('en-US') + '**.' +
      (failed ? ' Some panel refreshes or the restart backup failed. Check the bot logs.' : ' Panels updated.'));
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'spawner' && i.options.getSubcommand() === 'stockpanel') {
    await postStockEditor(i); return true;
  }
  if (await handleStockInteraction(i, db, canManageSpawner, spawnerIcon,
    () => refreshMarketPanels(i.client, i.guildId ?? i.customId?.split(':')[2]))) return true;
  if (await handleSpawnerTaxInteraction(i, db, canManageSpawner)) return true;
  if (await handleSpawnerSettings(i)) return true;
  if (i.isChatInputCommand() && i.commandName === 'setign') {
    const roles = i.guildId ? spawnerRoles(i.guildId) : {};
    if (!i.guildId || !(hasRole(i.member, roles.primary_role) || hasRole(i.member, roles.trusted_role) || canManageSpawner(i.member, i.guildId))) {
      await privateReply(i, { content: 'Only spawner staff can set their IGN.' }); return true;
    }
    const ign = i.options.getString('ign', true).trim();
    if (!ign || !/^[a-zA-Z0-9_.-]{1,32}$/.test(ign)) {
      await privateReply(i, { content: 'Enter a valid Minecraft IGN.' }); return true;
    }
    db.prepare('INSERT INTO spawner_staff_igns (guild_id, user_id, ign) VALUES (?, ?, ?) ON CONFLICT(guild_id, user_id) DO UPDATE SET ign = excluded.ign')
      .run(i.guildId, i.user.id, ign);
    void refreshTicketStockBoards(i.client, db, i.guildId, spawnerIcon);
    await privateReply(i, { content: 'Your Minecraft IGN has been saved as **' + ign + '**.' });
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'spawnerrules') {
    if (!i.guildId || !canConfigureSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'Only the Spawner Team or bot admins can post these rules.' });
      return true;
    }
    await i.reply(spawnerRulesPanel());
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'pricehistory') {
    if (!i.guildId) { await privateReply(i, { content: 'Use /pricehistory in a server.' }); return true; }
    seed(i.guildId);
    const type = resolveSpawner(i.guildId, i.options.getString('type', true));
    const side = i.options.getString('side') ?? 'both';
    if (!type || type.hidden || !['both', 'Buy', 'Sell', 'Reference'].includes(side)) {
      await privateReply(i, { content: 'Choose an available spawner and price side.' }); return true;
    }
    await i.reply(priceHistoryPanel(i.guildId, type, side));
    return true;
  }
  if (i.isChatInputCommand() && ['toptraders', 'spawnercalc'].includes(i.commandName)) {
    if (!i.guildId) { await privateReply(i, { content: 'Use this command in a server.' }); return true; }
    seed(i.guildId);
    if (i.commandName === 'toptraders') {
      await i.reply(topTradersPanel(i.guildId));
    } else {
      const type = resolveSpawner(i.guildId, i.options.getString('type', true));
      const count = quantity(i.options.getInteger('how-many', true));
      const side = i.options.getString('sell-or-buy', true);
      if (!type || type.hidden || !count || !['buy', 'sell'].includes(side)) {
        await privateReply(i, { content: 'Choose an available spawner, quantity and buy or sell.' }); return true;
      }
      await i.reply(calculatorPanel(i.guildId, type, count, side));
    }
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'tradehistory') {
    if (!i.guildId) { await privateReply(i, { content: 'Use /tradehistory in a server.' }); return true; }
    const target = i.options.getUser('member')?.id ?? i.user.id;
    if (!canViewTradeHistory(i, target)) { await privateReply(i, { content: 'Only spawner staff can view another member’s trade history.' }); return true; }
    await i.reply({ ...tradeHistoryPanel(i.guildId, target, i.user.id), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'market') {
    if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'You do not have permission to close market tickets.' }); return true;
    }
    const sub = i.options.getSubcommand();
    const category = sub === 'close' ? i.options.getString('category', true) : null;
    if (!['close', 'wipe'].includes(sub) || (sub === 'close' && !['trusted-buy', 'trusted-sell', 'team-buy', 'team-sell'].includes(category))) {
      await privateReply(i, { content: 'Choose a valid market category.' }); return true;
    }
    const reason = i.options.getString('reason', true);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await closeMarketTickets(i.client, i.guild, i.user, reason, category);
      await i.editReply('Market tickets closed: ' + result.closed + '. Failed: ' + result.failed + '.');
    } catch (error) {
      await i.editReply(error.message ?? 'Could not close market tickets.');
    }
    return true;
  }
  if (i.isAutocomplete() && ['buy', 'sell', 'spawner', 'spawnerprice', 'spawnerhide', 'spawnercalc', 'pricehistory', 'stockforce', 'stockremove'].includes(i.commandName)) {
    if (!i.guildId) { await i.respond([]); return true; }
    seed(i.guildId);
    const input = String(i.options.getFocused()).toLowerCase();
    await i.respond(types(i.guildId).filter(t => (['spawner', 'spawnerprice', 'stockforce', 'stockremove'].includes(i.commandName) || !t.hidden) && (t.name.toLowerCase().includes(input) || t.key.includes(input)))
      .slice(0, 25).map(t => ({ name: t.name, value: t.key })));
    return true;
  }
  if (i.isChatInputCommand() && ['spawner', 'spawnerprice', 'spawnerhide'].includes(i.commandName)) {
    if (!i.guildId || !canManageSpawner(i.member, i.guildId)) {
      await privateReply(i, { content: 'You dont have permission to use this please ask a Admin to give u permission.' });
      return true;
    }
    seed(i.guildId);
    const type = resolveSpawner(i.guildId, i.options.getString('type', true));
    if (!type) { await privateReply(i, { content: 'Spawner not found.' }); return true; }
    if (i.commandName === 'spawnerprice' || i.commandName === 'spawner') {
      try {
        const side = i.commandName === 'spawner' ? i.options.getSubcommand() : i.options.getString('side', true);
        const amount = setSpawnerPrice(i.guildId, type, side, i.options.getString(i.commandName === 'spawner' ? 'price' : 'amount', true));
        await logPriceChanges(i.client, i.guildId, type, i.user.id, [
          { side: side === 'buy' ? 'Buy' : 'Sell', old: side === 'buy' ? type.quick_buy : type.quick_sell, value: amount },
        ]);
        await privateReply(i, { content: type.name + ' · ' + (side === 'buy' ? 'Buy' : 'Sell') + ': ' + money(amount) });
        void refreshMarketPanels(i.client, i.guildId);
      } catch (error) {
        if (!i.replied) await privateReply(i, { content: error.message });
      }
    } else {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const result = await hideSpawner(i.client, i.guild, type, i.user);
        await i.editReply({ content: type.name + ' hidden. Closed ' + result.closed + ' linked ticket(s).' +
          (result.failed ? ' Could not close ' + result.failed + ' ticket(s); check ticket logs and bot permissions.' : ''), allowedMentions: noPings });
      } catch (error) {
        console.error('Could not finish hiding spawner tickets.', error.code ?? error.message);
        await i.editReply({ content: 'Spawner hidden, but I could not finish closing linked tickets. Check the bot logs.' });
      }
    }
    return true;
  }
  if (i.isChatInputCommand() && ['buy', 'sell', 'configurespawner'].includes(i.commandName)) {
    if (!i.guildId) { await privateReply(i, { content: 'Use the marketplace in a server.' }); return true; }
    seed(i.guildId);
    if (i.commandName === 'configurespawner') {
      if (!canConfigureSpawner(i.member, i.guildId)) {
        await privateReply(i, { content: 'You do not have permission to manage spawners.' }); return true;
      }
      if (!canManageSpawner(i.member, i.guildId)) {
        await privateReply(i, { content: 'Only spawner managers can change these settings.' }); return true;
      }
      const panel = settingsPanel(i.guildId, i.user.id, 0, '', hasBotAdminRole(i.member, i.guildId));
      await privateReply(i, panel);
    } else {
      await openQuantity(i, i.commandName, keyFor(i.options.getString('spawner', true)));
    }
    return true;
  }
  if ((!i.isButton() && !i.isModalSubmit() && !i.isStringSelectMenu()) || !i.customId.startsWith('market:')) return false;
  const [, action, a, b, c, d] = i.customId.split(':');
  if (['priceaccept', 'pricecancel'].includes(action) && i.isButton()) {
    const offerId = Number(a);
    const offer = Number.isSafeInteger(offerId) && db.prepare(
      "SELECT * FROM spawner_ticket_price_offers WHERE id = ? AND guild_id = ? AND status = 'pending'"
    ).get(offerId, i.guildId);
    const post = offer && db.prepare(
      "SELECT * FROM market_order_posts WHERE id = ? AND guild_id = ? AND ticket_id = ? AND status = 'claimed'"
    ).get(offer.post_id, i.guildId, i.channelId);
    if (!post || post.user_id !== i.user.id) {
      await privateReply(i, { content: 'This price offer is no longer available to you.' }); return true;
    }
    const accepted = action === 'priceaccept';
    const closeAt = accepted ? null : Date.now() + 60000;
    const updated = transaction(() => {
      const result = db.prepare("UPDATE spawner_ticket_price_offers SET status = ?, close_at = ? WHERE id = ? AND status = 'pending'")
        .run(accepted ? 'accepted' : 'closing', closeAt, offerId);
      if (!result.changes) return false;
      if (accepted) db.prepare("UPDATE market_order_posts SET price_each = ? WHERE id = ? AND status = 'claimed'").run(offer.price_each, post.id);
      return true;
    });
    if (!updated) { await privateReply(i, { content: 'This price offer has already been handled.' }); return true; }
    await i.update(priceOfferPanel(post, { ...offer, close_at: closeAt }, accepted ? 'accepted' : 'cancelled'));
    if (!accepted) {
      const timer = setTimeout(() => {
        void closeDeclinedPriceOffers(i.client, i.guildId).catch(error => console.error('Price ticket close failed.', error));
      }, 61000);
      timer.unref?.();
    }
    return true;
  }
  if (['stockview', 'stockpage', 'stockedit', 'stockprice-save', 'stocktrade'].includes(action)) {
    const key = action === 'stockedit' || action === 'stockprice-save' ? b : a;
    const type = i.guildId && getType(i.guildId, key);
    if (!type || type.hidden) { await privateReply(i, { content: 'This spawner is unavailable.' }); return true; }
    if (action === 'stockview' && i.isButton()) {
      await i.reply({ ...stockView(i.guildId, key), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }); return true;
    }
    if (action === 'stockpage' && i.isButton()) { await i.update(stockView(i.guildId, key, b)); return true; }
    if (action === 'stocktrade' && i.isButton()) {
      await i.reply({ flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: noPings,
        components: [new ContainerBuilder().setAccentColor(0x20bd80)
          .addTextDisplayComponents(new TextDisplayBuilder().setContent('## ' + type.name + '\nChoose Buy or Sell.'))
          .addActionRowComponents(row(button('market:open:buy:' + key, 'Buy', ButtonStyle.Success),
            button('market:open:sell:' + key, 'Sell', ButtonStyle.Danger)))] }); return true;
    }
    if (['stockedit', 'stockprice-save'].includes(action)) {
      if (!['buy', 'sell'].includes(a) || !canManageSpawner(i.member, i.guildId)) {
        await privateReply(i, { content: 'Only spawner managers or bot admins can change prices.' }); return true;
      }
      if (action === 'stockedit' && i.isButton()) {
        await i.showModal(new ModalBuilder().setCustomId('market:stockprice-save:' + a + ':' + key)
          .setTitle('Set ' + (a === 'buy' ? 'Buy' : 'Sell') + ' Price')
          .addComponents(row(new TextInputBuilder().setCustomId('price').setLabel('Price per spawner')
            .setStyle(TextInputStyle.Short).setRequired(true).setValue(String(type[a === 'buy' ? 'quick_buy' : 'quick_sell'])))));
        return true;
      }
      if (action === 'stockprice-save' && i.isModalSubmit()) {
        try {
          const amount = setSpawnerPrice(i.guildId, type, a, i.fields.getTextInputValue('price'));
          await logPriceChanges(i.client, i.guildId, type, i.user.id, [{ side: a === 'buy' ? 'Buy' : 'Sell',
            old: type[a === 'buy' ? 'quick_buy' : 'quick_sell'], value: amount }]);
          await privateReply(i, { content: type.name + ' · Price saved: ' + abbreviatedPrice(amount) });
          void refreshMarketPanels(i.client, i.guildId);
        } catch (error) { await privateReply(i, { content: error.message }); }
        return true;
      }
    }
    return false;
  }
  if (['team-claim', 'team-unclaim'].includes(action) && i.isButton()) {
    const id = Number(a);
    const post = i.guildId && Number.isSafeInteger(id) && db.prepare(
      "SELECT * FROM market_order_posts WHERE id = ? AND guild_id = ? AND ticket_id = ? AND kind = 'team' AND status = 'claimed'"
    ).get(id, i.guildId, i.channelId);
    if (!post) { await privateReply(i, { content: 'This spawner ticket is no longer active.' }); return true; }
    const unclaiming = action === 'team-unclaim';
    const botAdmin = hasBotAdminRole(i.member, i.guildId);
    if (unclaiming && post.trade_staff_id !== i.user.id && !botAdmin) {
      await privateReply(i, { content: 'Only the staff member who claimed this ticket can unclaim it.' }); return true;
    }
    if (!unclaiming && post.trade_staff_id) {
      await privateReply(i, { content: 'This ticket has already been claimed.' }); return true;
    }
    if (!unclaiming && (post.user_id === i.user.id ||
        (!hasRole(i.member, spawnerRoles(i.guildId).primary_role) && !hasBotAdminRole(i.member, i.guildId)))) {
      await privateReply(i, { content: 'Only the Spawner Team can claim this ticket.' }); return true;
    }
    await i.deferUpdate();
    const result = unclaiming
      ? db.prepare("UPDATE market_order_posts SET trade_staff_id = NULL WHERE id = ? AND trade_staff_id = ? AND status = 'claimed'").run(id, post.trade_staff_id)
      : db.prepare("UPDATE market_order_posts SET trade_staff_id = ? WHERE id = ? AND trade_staff_id IS NULL AND status = 'claimed'").run(i.user.id, id);
    if (!result.changes) {
      await i.followUp({ content: 'The ticket claim has changed. Please try again.', flags: MessageFlags.Ephemeral }); return true;
    }
    const { tryClaimSpawnerTicket, setSpawnerTicketClaimStatus, sendTicketClaimStatus } = await import('./tickets.js');
    if (unclaiming) tryClearTicketClaim(i.channelId, post.trade_staff_id);
    else {
      await tryClaimSpawnerTicket(i.channel, i.user.id);
    }
    const components = i.message.components.map(c => c.toJSON());
    components.forEach(component => setSpawnerTicketClaimStatus(component, unclaiming ? null : i.user.id));
    const markClaimed = component => {
      if (component.custom_id === 'market:' + action + ':' + id) {
        component.custom_id = 'market:' + (unclaiming ? 'team-claim:' : 'team-unclaim:') + id;
        component.label = unclaiming ? 'Claim' : 'Unclaim'; component.disabled = false; return true;
      }
      return (component.components ?? []).some(markClaimed) || (component.accessory && markClaimed(component.accessory));
    };
    components.forEach(markClaimed);
    await i.editReply({ components, allowedMentions: noPings });
    const notifyRole = unclaiming ? spawnerRoles(i.guildId).primary_role : null;
    await sendTicketClaimStatus(i.channel, i.user.id, !unclaiming, notifyRole)
      .catch(error => console.warn('Could not send spawner claim status.', error.code ?? error.message));
    await i.followUp({ content: unclaiming ? 'You unclaimed this spawner ticket.' : 'You claimed this spawner ticket.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'prices' && i.isButton() && i.guildId) {
    const type = getType(i.guildId, a);
    if (!type || !['both', 'Buy', 'Sell', 'Reference'].includes(b)) {
      await privateReply(i, { content: 'Price history is unavailable.' }); return true;
    }
    await i.update(priceHistoryPanel(i.guildId, type, b, Number(c)));
    return true;
  }
  if (action === 'top' && i.isButton() && i.guildId) {
    await i.update(topTradersPanel(i.guildId, Number(a)));
    return true;
  }
  if (action === 'history' && i.isButton()) {
    if (!i.guildId || a !== i.user.id || !canViewTradeHistory(i, b)) {
      await privateReply(i, { content: 'You cannot view this trade history.' }); return true;
    }
    await i.update(tradeHistoryPanel(i.guildId, b, a, Number(c)));
    return true;
  }
  if (action.startsWith('trade-')) return handleTradeControl(i, action, a, b, c, d);
  if (['claimorder', 'accept', 'deny', 'orderpage', 'orderselect', 'ordercancel', 'renew', 'edit', 'editsave'].includes(action)) {
    await privateReply(i, { content: 'Spawner trades now use tickets. Please open a ticket from the spawner panel.' }); return true;
  }
  if (['idle-renew', 'idle-cancel'].includes(action) && i.isButton()) {
    const id = Number(a);
    const post = Number.isSafeInteger(id) && id > 0
      ? db.prepare("SELECT * FROM market_order_posts WHERE id = ? AND kind = 'team' AND status = 'claimed'").get(id) : null;
    if (!post || post.user_id !== i.user.id || (i.guildId && (i.guildId !== post.guild_id || i.channelId !== post.ticket_id))) {
      await privateReply(i, { content: 'This order is no longer available to you.' }); return true;
    }
    if (action === 'idle-renew') {
      db.prepare('UPDATE market_order_posts SET requeue_at = NULL, idle_due = ?, idle_ticket_notice = 0, idle_dm_notice = 0 WHERE id = ?')
        .run(Date.now() + DAY, id);
      await i.update(marketPayload({ embeds: [marketEmbed('Ticket Kept Open', 'Your ticket will stay open. We will remind you again after 24 hours of inactivity.')], components: [] }));
      return true;
    }
    if (notifyingClaims.has(-id)) {
      await privateReply(i, { content: 'This order is already being cancelled.' }); return true;
    }
    notifyingClaims.add(-id);
    try {
      await i.deferUpdate();
      const channel = await i.client.channels.fetch(post.ticket_id);
      if (!channel || channel.guildId !== post.guild_id) return true;
      const { closeUnansweredSpawnerTicket } = await import('./tickets.js');
      if (!await closeUnansweredSpawnerTicket(channel, 'Order cancelled by the customer')) return true;
      transaction(() => {
        db.prepare("UPDATE market_order_posts SET status = 'cancelled', idle_due = NULL WHERE id = ?").run(id);
        if (post.kind === 'team') {
          db.prepare("UPDATE quick_fulfillment SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(post.source_id);
        } else {
          db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ? AND status = 'open'").run(post.source_id);
          db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)")
            .run(post.source_id, post.source_id);
        }
      });
      await removeOrderCard(i.client, post.guild_id, post.kind, post.source_id);
      if (!i.guildId) await i.editReply(marketPayload({ embeds: [marketEmbed('Order Cancelled', 'Your order was cancelled.')], components: [] }));
    } finally { notifyingClaims.delete(-id); }
    return true;
  }
  if (['dm-qty', 'dm-qtysave'].includes(action) && ['trusted', 'team'].includes(a)) {
    const id = Number(b);
    const order = Number.isSafeInteger(id) && id > 0 && (a === 'trusted'
      ? getOrder(id)
      : db.prepare("SELECT * FROM quick_fulfillment WHERE id = ? AND status = 'pending'").get(id));
    const post = order && db.prepare('SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = ? AND source_id = ?')
      .get(order.guild_id, a, id);
    if (!order || order.user_id !== i.user.id || (a === 'trusted' && order.status !== 'open') ||
        (post && post.status !== 'waiting')) {
      await privateReply(i, { content: 'This order is no longer available to edit.' }); return true;
    }
    if (action === 'dm-qty' && i.isButton()) {
      const modal = new ModalBuilder().setCustomId('market:dm-qtysave:' + a + ':' + id).setTitle('Change Quantity')
        .addComponents(row(new TextInputBuilder().setCustomId('value').setLabel('Quantity (1–100,000)')
          .setStyle(TextInputStyle.Short).setRequired(true).setValue(String(a === 'trusted' ? order.remaining : order.quantity)).setMaxLength(6)));
      await i.showModal(modal); return true;
    }
    if (action === 'dm-qtysave' && i.isModalSubmit()) {
      const qty = quantity(i.fields.getTextInputValue('value'));
      if (qty && belowSpawnerMinimum(getType(order.guild_id, order.key), qty)) {
        await privateReply(i, { content: 'Under minimum.' }); return true;
      }
      if (!qty || (a === 'trusted' && qty < order.minimum)) {
        await privateReply(i, { content: 'Enter a valid quantity that meets your minimum trade size.' }); return true;
      }
      if (a === 'trusted') {
        db.prepare('UPDATE market_orders SET quantity = quantity - remaining + ?, remaining = ? WHERE id = ?').run(qty, qty, id);
        db.prepare("DELETE FROM market_offers WHERE status IN ('pending', 'unavailable') AND (buy_id = ? OR sell_id = ?)").run(id, id);
      } else {
        db.prepare('UPDATE quick_fulfillment SET quantity = ? WHERE id = ?').run(qty, id);
      }
      if (post) {
        db.prepare('UPDATE market_order_posts SET quantity = ? WHERE id = ?').run(qty, post.id);
        if (post.message_id) {
          try {
            const channel = await i.client.channels.fetch(post.channel_id);
            const message = await channel.messages.fetch(post.message_id);
            await message.edit(orderCard({ ...post, quantity: qty }));
          } catch (error) { console.error('Could not update spawner order card.', error.code ?? error.message); }
        }
      }
      const payload = { embeds: [marketEmbed('Order Pending', 'Your order quantity was updated to **' + qty + '**.')],
        components: [row(button('market:dm-qty:' + a + ':' + id, 'Change Quantity', ButtonStyle.Secondary),
          button('market:dm-cancel:' + a + ':' + id, 'Cancel', ButtonStyle.Danger))] };
      await i.update(marketPayload(payload));
      return true;
    }
    return false;
  }
  if (action === 'dm-cancel' && i.isButton() && ['trusted', 'team'].includes(a)) {
    const id = Number(b);
    if (!Number.isSafeInteger(id) || id < 1) {
      await privateReply(i, { content: 'This order is no longer available to cancel.' }); return true;
    }
    const result = transaction(() => {
      const post = db.prepare('SELECT status FROM market_order_posts WHERE kind = ? AND source_id = ? AND user_id = ?')
        .get(a, id, i.user.id);
      if (post && post.status !== 'waiting') return null;
      if (a === 'trusted') {
        const order = getOrder(id);
        if (!order || order.user_id !== i.user.id || order.status !== 'open') return null;
        db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ?").run(id);
        db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)").run(id, id);
        return order;
      }
      const order = db.prepare("SELECT * FROM quick_fulfillment WHERE id = ? AND status = 'pending'").get(id);
      if (!order || order.user_id !== i.user.id) return null;
      db.prepare("UPDATE quick_fulfillment SET status = 'cancelled' WHERE id = ?").run(id);
      if (order.side === 'buy' && order.stock_reserved) {
        db.prepare('UPDATE spawners SET stock = stock + ? WHERE guild_id = ? AND key = ?')
          .run(order.quantity, order.guild_id, order.key);
      }
      return order;
    });
    if (!result) { await i.reply({ content: 'This order is no longer available to cancel.', flags: MessageFlags.Ephemeral }); return true; }
    await i.update(marketPayload({ embeds: [marketEmbed('Order Cancelled', 'Your order was cancelled.')], components: [] }));
    await removeOrderCard(i.client, result.guild_id, a, id);
    return true;
  }
  if (action === 'claimorder' && i.isButton()) {
    const roles = spawnerRoles(i.guildId);
    const post = i.guildId && db.prepare('SELECT * FROM market_order_posts WHERE id = ? AND guild_id = ? AND message_id = ?')
      .get(Number(a), i.guildId, i.message.id);
    if (!post || post.status !== 'waiting') {
      await privateReply(i, { content: 'This order is no longer available to claim.' }); return true;
    }
    const claimRole = post.kind === 'trusted' ? roles.trusted_role : roles.primary_role;
    if (!(hasBotAdminRole(i.member, i.guildId) || hasRole(i.member, claimRole))) {
      await privateReply(i, { content: 'Only the matching spawner role can claim this order.' }); return true;
    }
    const source = post.kind === 'team'
      ? db.prepare('SELECT status FROM quick_fulfillment WHERE id = ? AND guild_id = ?').get(post.source_id, i.guildId)
      : db.prepare('SELECT status FROM market_orders WHERE id = ? AND guild_id = ?').get(post.source_id, i.guildId);
    if (!source || source.status !== (post.kind === 'team' ? 'pending' : 'open')) {
      await privateReply(i, { content: 'This order is no longer active.' }); return true;
    }
    if (!claimRole) {
      await privateReply(i, { content: 'Set the matching spawner role in /configurespawner first.' }); return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (!post.ticket_id && !await tagAllowed(db, i.guild, post.user_id)) {
      await i.editReply(tagDenial); return true;
    }
    const changed = db.prepare("UPDATE market_order_posts SET claimed_by = ?, status = 'creating' WHERE id = ? AND status = 'waiting'")
      .run(i.user.id, post.id);
    if (!changed.changes) { await i.editReply('This order has already been claimed.'); return true; }
    let ticket;
    try {
      if (post.ticket_id) {
        ticket = await i.guild.channels.fetch(post.ticket_id);
        if (!ticket || ticket.guildId !== i.guildId) throw new Error('Ticket unavailable');
        await ticket.permissionOverwrites.edit(i.user.id, {
          ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
        }, { reason: 'Spawner order claimed' });
        const { tryClaimSpawnerTicket } = await import('./tickets.js');
        await tryClaimSpawnerTicket(ticket, i.user.id);
        await ticket.send(marketPayload({ embeds: [marketEmbed('Order Claimed', '<@' + i.user.id + '> has claimed this order.')] }))
          .catch(error => console.warn('Could not update spawner ticket.', error.code ?? error.message));
      } else {
        if (!roles.trusted_role) throw new Error('Set the Trusted Spawner Role first');
        ticket = await createMarketSpawnerTicket(i.guild, {
        customerId: post.user_id, staffId: i.user.id, supportRoleId: roles.trusted_role,
          orderId: post.id, key: post.key, name: getType(i.guildId, post.key)?.name ?? post.key,
          side: post.side, quantity: post.quantity, ign: post.ign,
          price: getType(i.guildId, post.key)?.[post.side === 'buy' ? 'quick_buy' : 'quick_sell'],
          icon: spawnerIcon(i.guildId, post.key), route: post.kind,
          parentId: ticketCategoryId(i.guildId, post.kind, post.side),
        });
      }
    } catch (error) {
      db.prepare("UPDATE market_order_posts SET claimed_by = NULL, status = 'waiting' WHERE id = ? AND status = 'creating'").run(post.id);
      console.error('Could not create spawner order ticket.', error.code ?? error.message);
      await i.editReply('I could not open the ticket. Check my Manage Channels permission and the Spawner Team role.'); return true;
    }
    db.prepare("UPDATE market_order_posts SET ticket_id = ?, status = 'claimed', response_due = NULL, idle_due = ? WHERE id = ?")
      .run(ticket.id, post.kind === 'team' ? Date.now() + DAY : null, post.id);
    try {
      await dm(i.client, post.user_id, {
      embeds: [marketEmbed('Match Found', 'We found a match for you! Please go to your ticket to respond.' +
        (post.kind === 'team' ? ' We’ll remind you if the ticket is inactive for 24 hours.' : ''))],
        components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to Ticket')
          .setURL('https://discord.com/channels/' + i.guildId + '/' + ticket.id))]
      });
    } catch (error) { console.warn('Could not send spawner match DM.', error.code ?? error.message); }
    const claimedCard = orderCard({ ...post, ticket_id: ticket.id, claimed_by: i.user.id, status: 'claimed' });
    let logged = false;
    try {
      const logId = getTicketLogChannels(i.guildId).report_channel_id;
      const logChannel = logId && await i.client.channels.fetch(logId);
      if (logChannel?.guildId === i.guildId && logChannel.isSendable()) {
        await logChannel.send({ ...claimedCard, allowedMentions: noPings });
        logged = true;
      }
    } catch (error) { console.error('Could not log claimed spawner order.', error.code ?? error.message); }
    try {
      if (logged) await i.message.delete();
      else await i.message.edit({ ...claimedCard, allowedMentions: noPings });
    } catch (error) { console.error('Could not update claimed order card.', error.code ?? error.message); }
    await i.editReply({ content: 'Ticket opened: <#' + ticket.id + '>', allowedMentions: noPings }); return true;
  }
  if (action === 'select' && i.isStringSelectMenu() && ['buy', 'sell'].includes(a)) {
    await openQuantity(i, a, i.values[0]); return true;
  }
  if (action === 'trade' && i.isStringSelectMenu()) {
    const [side, key] = i.values[0].split(':');
    if (!['buy', 'sell'].includes(side) || !key) return false;
    await openQuantity(i, side, key); return true;
  }
  if (action === 'open' && i.isButton()) { await openQuantity(i, a, b); return true; }
  if (action === 'chartall' && i.isButton()) {
    const panel = db.prepare('SELECT * FROM market_panels WHERE message_id = ? AND guild_id = ?').get(i.message.id, i.guildId);
    if (!panel) { await privateReply(i, { content: 'Please use the current spawner panel.' }); return true; }
    const key = panel.chart_key === '__all__' ? 'skeleton' : panel.chart_key;
    db.prepare('UPDATE market_panels SET chart_key = ?, chart_range = ? WHERE message_id = ? AND guild_id = ?').run(key, 'all', i.message.id, i.guildId);
    await i.deferUpdate();
    await i.editReply({ ...await marketPageWithChart(i.guildId, panel.page, 'all', panel.chart_side, key), attachments: [] });
    return true;
  }
  if (action === 'chartselect' && i.isStringSelectMenu()) {
    const key = i.values[0];
    const type = getType(i.guildId, key);
    if (!type || type.hidden) { await privateReply(i, { content: 'That spawner is unavailable.' }); return true; }
    const panel = db.prepare('SELECT * FROM market_panels WHERE message_id = ? AND guild_id = ?').get(i.message.id, i.guildId);
    if (!panel) { await privateReply(i, { content: 'Please use the current spawner panel.' }); return true; }
    db.prepare('UPDATE market_panels SET chart_key = ? WHERE message_id = ? AND guild_id = ?').run(key, i.message.id, i.guildId);
    await i.deferUpdate();
    await i.editReply({ ...await marketPageWithChart(i.guildId, panel.page, panel.chart_range, panel.chart_side, key), attachments: [] });
    return true;
  }
  if (action === 'chart' && i.isButton()) {
    const side = i.customId.split(':')[3];
    if (!Object.hasOwn(chartRanges, a) || !['buy', 'sell'].includes(side)) {
      await privateReply(i, { content: 'Please use the updated spawner panel.' }); return true;
    }
    db.prepare('UPDATE market_panels SET chart_range = ?, chart_side = ? WHERE message_id = ? AND guild_id = ?')
      .run(a, side, i.message.id, i.guildId);
    const panel = db.prepare('SELECT page, chart_key FROM market_panels WHERE message_id = ? AND guild_id = ?').get(i.message.id, i.guildId);
    await i.deferUpdate();
    await i.editReply({ ...await marketPageWithChart(i.guildId, panel?.page ?? 0, a, side, panel?.chart_key), attachments: [] }); return true;
  }
  if (action === 'page' && i.isButton()) {
    const page = Math.max(0, Number(a) || 0);
    db.prepare('UPDATE market_panels SET page = ? WHERE message_id = ? AND guild_id = ?').run(page, i.message.id, i.guildId);
    const panel = db.prepare('SELECT chart_range, chart_side, chart_key FROM market_panels WHERE message_id = ? AND guild_id = ?').get(i.message.id, i.guildId);
    await i.deferUpdate();
    await i.editReply({ ...await marketPageWithChart(i.guildId, page, panel?.chart_range, panel?.chart_side, panel?.chart_key), attachments: [] }); return true;
  }
  if (action === 'qty' && i.isModalSubmit()) {
    if (await rejectSpawnerBlacklist(i)) return true;
    const qty = quantity(i.fields.getTextInputValue('value'));
    const ign = i.fields.getTextInputValue('ign').trim();
    const type = getType(i.guildId, b);
    if (!qty || !type || type.hidden) {
      await privateReply(i, { content: 'Enter a whole quantity from 1 to 100,000.' }); return true;
    }
    if (belowSpawnerMinimum(type, qty)) {
      await privateReply(i, { content: 'Under minimum.' }); return true;
    }
    if (!/^[a-zA-Z0-9_. -]{1,32}$/.test(ign)) {
      await privateReply(i, { content: 'Enter a valid Minecraft IGN (up to 32 characters).' }); return true;
    }
    const result = db.prepare('INSERT INTO market_drafts (guild_id, user_id, key, side, quantity, minimum, expires, ign) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(i.guildId, i.user.id, b, a, qty, spawnerMinimum(type), Date.now() + HOUR, ign);
    await privateReply(i, draftView(getDraft(Number(result.lastInsertRowid), i))); return true;
  }
  if (action === 'minsave' && i.isModalSubmit()) {
    const draft = getDraft(a, i), min = quantity(i.fields.getTextInputValue('value'));
    if (draft && min && belowSpawnerMinimum(getType(i.guildId, draft.key), min)) {
      await privateReply(i, { content: 'Under minimum.' }); return true;
    }
    if (!draft || !min || min > draft.quantity) {
      await privateReply(i, { content: 'Enter a minimum between 1 and your order quantity, or reopen the order.' }); return true;
    }
    db.prepare('UPDATE market_drafts SET minimum = ? WHERE id = ?').run(min, draft.id);
    const view = draftView(getDraft(a, i));
    if (i.isFromMessage?.()) await updateMarket(i, view);
    else await privateReply(i, view);
    return true;
  }
  if (action === 'qtysave' && i.isModalSubmit()) {
    const draft = getDraft(a, i), qty = quantity(i.fields.getTextInputValue('value'));
    if (draft && qty && belowSpawnerMinimum(getType(i.guildId, draft.key), qty)) {
      await privateReply(i, { content: 'Under minimum.' }); return true;
    }
    if (!draft || !qty) {
      await privateReply(i, { content: 'Enter a whole quantity from 1 to 100,000, or reopen the order.' }); return true;
    }
    db.prepare('UPDATE market_drafts SET quantity = ?, minimum = MIN(minimum, ?) WHERE id = ?').run(qty, qty, draft.id);
    const view = draftView(getDraft(a, i));
    if (i.isFromMessage?.()) await updateMarket(i, view);
    else await privateReply(i, view);
    return true;
  }
  if (['trusted', 'quick'].includes(action) && i.isButton()) {
    const draft = getDraft(a, i);
    if (!draft || getType(i.guildId, draft.key)?.hidden) {
      await privateReply(i, { content: 'This order form is unavailable. Reopen the spawner panel.' }); return true;
    }
    db.prepare('UPDATE market_drafts SET route = ? WHERE id = ?').run(action === 'quick' ? 'team' : 'trusted', draft.id);
    await updateMarket(i, draftView(getDraft(a, i))); return true;
  }
  if (['post', 'min', 'qtyedit', 'draftcancel'].includes(action) && i.isButton()) {
    const draft = getDraft(a, i);
    if (!draft) { await privateReply(i, { content: 'This order form expired or belongs to someone else.' }); return true; }
    if (action !== 'draftcancel' && getType(i.guildId, draft.key)?.hidden) {
      await privateReply(i, { content: 'This spawner is currently hidden and unavailable for new trades.' }); return true;
    }
    if (action === 'min') { await i.showModal(draftModal(draft.side, draft.key, draft.id, draft.minimum)); return true; }
    if (action === 'qtyedit') {
      const modal = new ModalBuilder().setCustomId('market:qtysave:' + draft.id).setTitle('Change Quantity')
        .addComponents(row(new TextInputBuilder().setCustomId('value').setLabel('Quantity (1–100,000)')
          .setStyle(TextInputStyle.Short).setRequired(true).setValue(String(draft.quantity)).setMaxLength(6)));
      await i.showModal(modal); return true;
    }
    if (action === 'draftcancel') {
      db.prepare('DELETE FROM market_drafts WHERE id = ?').run(draft.id);
      await updateMarket(i, marketPayload({ embeds: [marketEmbed('Order Cancelled', 'Your draft was cancelled.')], components: [] })); return true;
    }
    if (action === 'post') {
      if (await rejectSpawnerBlacklist(i)) return true;
      if (belowSpawnerMinimum(getType(i.guildId, draft.key), draft.quantity)) {
        await privateReply(i, { content: 'Under minimum.' }); return true;
      }
      draft.minimum = Math.max(draft.minimum, spawnerMinimum(getType(i.guildId, draft.key)));
      const roles = spawnerRoles(i.guildId);
      if (!(draft.route === 'team' ? roles.primary_role : roles.trusted_role)) {
        await privateReply(i, { content: 'Set the ' + (draft.route === 'team' ? 'Primary Spawner Team Role' : 'Trusted Spawner Role') + ' in /configurespawner first.' });
        return true;
      }
      await i.deferUpdate();
      if (!await tagAllowed(db, i.guild, draft.user_id)) {
        await i.followUp({ content: tagDenial, flags: MessageFlags.Ephemeral });
        return true;
      }
    }
    if (action === 'post' && draft.route === 'team') {
      const result = quickOrder(draft);
      if (!result) { await privateReply(i, { content: 'This spawner is no longer available.' }); return true; }
      try {
        const ticket = await openDirectMarketTicket(i, draft, 'team', result.id);
        await i.editReply(marketPayload({ embeds: [marketEmbed('Ticket Opened', 'Your ticket is <#' + ticket.id + '>.')], components: [] }));
      } catch (error) {
        console.error('Could not open spawner ticket.', error.code ?? error.message);
        await i.editReply(marketPayload({ embeds: [marketEmbed('Ticket Error', 'I could not open the ticket. Check the trusted role and my channel permissions.')], components: [] }));
      }
      return true;
    }
    const result = transaction(() => {
      if (!getDraft(a, i)) return null;
      const order = db.prepare("INSERT INTO market_orders (guild_id, user_id, key, side, quantity, remaining, minimum, expires, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')")
        .run(draft.guild_id, draft.user_id, draft.key, draft.side, draft.quantity, draft.quantity, draft.minimum, Date.now() + DAY);
      db.prepare('DELETE FROM market_drafts WHERE id = ?').run(draft.id);
      return Number(order.lastInsertRowid);
    });
    if (!result) { await privateReply(i, { content: 'This order has already been submitted.' }); return true; }
    try {
      const ticket = await openDirectMarketTicket(i, draft, 'trusted', result);
      await i.editReply(marketPayload({ embeds: [marketEmbed('Ticket Opened', 'Your ticket is <#' + ticket.id + '>.')], components: [] }));
    } catch (error) {
      console.error('Could not open trusted spawner ticket.', error.code ?? error.message);
      await i.editReply(marketPayload({ embeds: [marketEmbed('Ticket Error', 'I could not open the ticket. Check the trusted role and my channel permissions.')], components: [] }));
    }
    return true;
  }
  if (['accept', 'deny'].includes(action) && i.isButton()) {
    await acceptOffer(i, Number(a), action === 'accept'); return true;
  }
  if (action === 'orderpage' && i.isButton()) {
    if (b !== i.user.id) { await privateReply(i, { content: 'This order list belongs to someone else.' }); return true; }
    await updateMarket(i, orderView(i.guildId, i.user.id, null, Number(a))); return true;
  }
  if (action === 'orderselect' && i.isStringSelectMenu()) {
    if (b !== i.user.id) { await privateReply(i, { content: 'This order list belongs to someone else.' }); return true; }
    await updateMarket(i, orderView(i.guildId, i.user.id, Number(i.values[0]), Number(a))); return true;
  }
  if (['ordercancel', 'renew', 'edit', 'editsave'].includes(action)) {
    const order = getOrder(Number(a));
    if (!order || order.user_id !== i.user.id || (i.guildId && order.guild_id !== i.guildId) || order.status !== 'open') {
      await privateReply(i, { content: 'That open order was not found.' }); return true;
    }
    if (action === 'edit' && i.isButton()) {
      const modal = new ModalBuilder().setCustomId('market:editsave:' + order.id).setTitle('Edit Order Quantity')
        .addComponents(row(new TextInputBuilder().setCustomId('value').setLabel('Remaining quantity')
          .setStyle(TextInputStyle.Short).setRequired(true).setValue(String(order.remaining)).setMaxLength(6)));
      await i.showModal(modal); return true;
    }
    if (action === 'editsave' && i.isModalSubmit()) {
      const qty = quantity(i.fields.getTextInputValue('value'));
      if (!qty || qty < order.minimum) { await privateReply(i, { content: 'Quantity must be at least your minimum trade size.' }); return true; }
      db.prepare('UPDATE market_orders SET quantity = quantity - remaining + ?, remaining = ? WHERE id = ?').run(qty, qty, order.id);
      db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)").run(order.id, order.id);
      await privateReply(i, { embeds: [marketEmbed('Order Updated', 'Order #' + order.id + ' now has ' + qty + ' remaining.')] });
    } else if (action === 'ordercancel' && i.isButton()) {
      db.prepare("UPDATE market_orders SET status = 'cancelled' WHERE id = ?").run(order.id);
      await removeOrderCard(i.client, order.guild_id, 'trusted', order.id);
      db.prepare("UPDATE market_offers SET status = 'unavailable' WHERE status = 'pending' AND (buy_id = ? OR sell_id = ?)").run(order.id, order.id);
      await privateReply(i, { embeds: [marketEmbed('Order Cancelled', 'Order #' + order.id + ' was cancelled.')] });
    } else if (action === 'renew' && i.isButton()) {
      db.prepare('UPDATE market_orders SET expires = ? WHERE id = ?').run(Date.now() + DAY, order.id);
      db.prepare("DELETE FROM market_offers WHERE status = 'dm_failed' AND (buy_id = ? OR sell_id = ?)").run(order.id, order.id);
      await privateReply(i, { embeds: [marketEmbed('Order Renewed', 'Order #' + order.id + ' expires in 24 hours.')] });
    } else return false;
    return true;
  }
  return false;
}

let marketTimer = null;
let lastSnapshotHour = 0;
const notifyingClaims = new Set();

export async function processSpawnerRequeues(client, guildId) {
  const due = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND status = 'claimed' AND requeue_at <= ?")
    .all(guildId, Date.now());
  for (const post of due) {
    if (notifyingClaims.has(-post.id)) continue;
    notifyingClaims.add(-post.id);
    try {
      const source = post.kind === 'team'
        ? db.prepare('SELECT * FROM quick_fulfillment WHERE id = ?').get(post.source_id)
        : getOrder(post.source_id);
      if (!source || source.status !== (post.kind === 'team' ? 'pending' : 'open')) {
        db.prepare('UPDATE market_order_posts SET requeue_at = NULL WHERE id = ?').run(post.id);
        continue;
      }
      let channel;
      try { channel = await client.channels.fetch(post.ticket_id); }
      catch (error) { if (error.code !== 10003) throw error; }
      if (channel) {
        const { closeUnansweredSpawnerTicket } = await import('./tickets.js');
        if (!await closeUnansweredSpawnerTicket(channel, 'Order returned to the queue after renewal')) continue;
      }
      const changed = db.prepare(`UPDATE market_order_posts SET status = 'waiting', ticket_id = NULL,
        claimed_by = NULL, message_id = NULL, requeue_at = NULL, requeue_notice = 1,
        idle_due = NULL, idle_ticket_notice = 0, idle_dm_notice = 0 WHERE id = ? AND status = 'claimed'`).run(post.id);
      if (changed.changes && post.kind === 'trusted') {
        db.prepare("UPDATE market_orders SET expires = ? WHERE id = ? AND status = 'open'").run(Date.now() + DAY, post.source_id);
      }
    } catch (error) { console.error('Could not return spawner order to queue.', error.code ?? error.message); }
    finally { notifyingClaims.delete(-post.id); }
  }
  const waiting = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND status = 'waiting' AND requeue_notice = 1").all(guildId);
  for (let post of waiting) {
    try {
      if (!post.ticket_id) {
        const guild = await client.guilds.fetch(guildId);
        const roles = spawnerRoles(guildId);
        if (!roles.trusted_role) continue;
        const column = post.kind === 'trusted' ? 'trusted_channel' : 'team_channel';
        const orderChannel = db.prepare('SELECT ' + column + ' FROM market_settings WHERE guild_id = ?').get(guildId)?.[column];
        if (post.kind === 'team' && !orderChannel) continue;
        if (!await tagAllowed(db, guild, post.user_id)) continue;
        const ticket = await createMarketSpawnerTicket(guild, {
          customerId: post.user_id, supportRoleId: roles.trusted_role, orderId: post.id, key: post.key,
          name: getType(guildId, post.key)?.name ?? post.key, side: post.side, quantity: post.quantity, ign: post.ign,
          price: post.kind === 'team'
            ? getType(guildId, post.key)?.[post.side === 'buy' ? 'quick_buy' : 'quick_sell']
            : getType(guildId, post.key)?.price,
          icon: spawnerIcon(guildId, post.key), route: post.kind,
          parentId: ticketCategoryId(guildId, post.kind, post.side), pingSupport: post.kind === 'trusted',
        });
        db.prepare('UPDATE market_order_posts SET ticket_id = ?, status = ?, channel_id = ?, idle_due = ? WHERE id = ?')
          .run(ticket.id, post.kind === 'trusted' ? 'claimed' : 'waiting', post.kind === 'trusted' ? ticket.id : orderChannel, post.kind === 'team' ? Date.now() + DAY : null, post.id);
        post = { ...post, ticket_id: ticket.id, status: post.kind === 'trusted' ? 'claimed' : 'waiting', channel_id: post.kind === 'trusted' ? ticket.id : orderChannel };
      }
      if (post.kind === 'team') {
        const channel = await client.channels.fetch(post.channel_id);
        if (channel?.guildId !== guildId || !channel.isSendable()) continue;
        const message = await channel.send(orderCard(post));
        db.prepare('UPDATE market_order_posts SET message_id = ? WHERE id = ?').run(message.id, post.id);
      }
      db.prepare('UPDATE market_order_posts SET requeue_notice = 0 WHERE id = ?').run(post.id);
      try {
        await dm(client, post.user_id, {
          embeds: [marketEmbed(post.kind === 'trusted' ? 'Ticket Reopened' : 'Order Returned to Queue',
            post.kind === 'trusted' ? 'Your trusted ticket has been reopened.' : 'Your order has been sent back to the queue because the previous ticket was inactive.')],
          components: [post.kind === 'trusted'
            ? row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to Ticket').setURL('https://discord.com/channels/' + guildId + '/' + post.ticket_id))
            : row(button('market:dm-qty:' + post.kind + ':' + post.source_id, 'Change Quantity', ButtonStyle.Secondary),
              button('market:dm-cancel:' + post.kind + ':' + post.source_id, 'Cancel Order', ButtonStyle.Danger))]
        });
      } catch (error) { console.warn('Could not send requeued spawner order DM.', error.code ?? error.message); }
    } catch (error) { console.error('Could not publish requeued spawner order.', error.code ?? error.message); }
  }
}

export function recordSpawnerTicketResponse(message) {
  if (!message.guildId || message.author?.bot || message.webhookId) return;
  const roles = spawnerRoles(message.guildId);
  if (hasRole(message.member, roles.primary_role) || hasRole(message.member, roles.trusted_role)) {
    db.prepare("UPDATE market_order_posts SET trade_staff_id = COALESCE(trade_staff_id, ?) WHERE guild_id = ? AND ticket_id = ? AND user_id != ? AND kind != 'team' AND status = 'claimed'")
      .run(message.author.id, message.guildId, message.channelId, message.author.id);
  }
  db.prepare("UPDATE market_order_posts SET idle_due = ?, idle_ticket_notice = 0, idle_dm_notice = 0 WHERE guild_id = ? AND ticket_id = ? AND kind = 'team' AND status = 'claimed' AND requeue_at IS NULL")
    .run(Date.now() + DAY, message.guildId, message.channelId);
}

function idleNotice(post, inDm, manual = false) {
  const controls = [
    button('market:idle-renew:' + post.id, 'Still looking for trade?', ButtonStyle.Success),
    button('market:idle-cancel:' + post.id, 'Cancel Trade', ButtonStyle.Danger),
  ];
  if (inDm) controls.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to Ticket')
    .setURL('https://discord.com/channels/' + post.guild_id + '/' + post.ticket_id));
  return marketPayload({
    embeds: [marketEmbed('Ticket Inactivity', (manual
      ? 'Hey, staff are checking whether you’re still interested in your order. '
      : 'Hey, your ticket has been inactive for 24 hours and no trade has been completed. Are you still interested in your order? ') +
      'Press Still looking for trade? to continue the trade, or Cancel Trade to close the ticket.')],
    components: [row(...controls)],
  });
}

async function sendIdleNotices(client, channel, post, manual = false) {
  if (post.kind !== 'team') return;
  if (manual || !post.idle_ticket_notice) {
    await channel.send(idleNotice(post, false, manual));
    db.prepare('UPDATE market_order_posts SET idle_ticket_notice = 1 WHERE id = ?').run(post.id);
  }
  if (manual || !post.idle_dm_notice) {
    try {
      const user = await client.users.fetch(post.user_id);
      await user.send(idleNotice(post, true, manual));
    } catch (error) { console.warn('Could not send spawner inactivity DM.', error.code ?? error.message); }
    db.prepare('UPDATE market_order_posts SET idle_dm_notice = 1 WHERE id = ?').run(post.id);
  }
}

async function notifyIdleClaims(client, guildId) {
  const posts = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = 'team' AND status = 'claimed' AND requeue_at IS NULL AND idle_due <= ? AND (idle_ticket_notice = 0 OR idle_dm_notice = 0)")
    .all(guildId, Date.now());
  for (const post of posts) {
    if (notifyingClaims.has(post.id)) continue;
    notifyingClaims.add(post.id);
    try {
      const channel = await client.channels.fetch(post.ticket_id);
      if (!channel || channel.guildId !== guildId || !channel.messages) continue;
      // Reconcile messages sent while the bot was offline.
      let before, lastActivity = 0;
      while (true) {
        const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        if (!batch.size) break;
        const messages = [...batch.values()];
        lastActivity = Math.max(lastActivity, ...messages.filter(m => !m.author?.bot && !m.webhookId).map(m => m.createdTimestamp));
        if (lastActivity || messages.some(m => m.createdTimestamp < post.idle_due - DAY) || batch.size < 100) break;
        before = messages[messages.length - 1].id;
      }
      const current = db.prepare('SELECT idle_due, status FROM market_order_posts WHERE id = ?').get(post.id);
      if (current?.status !== 'claimed' || current.idle_due !== post.idle_due) continue;
      if (lastActivity + DAY > Date.now()) {
        db.prepare('UPDATE market_order_posts SET idle_due = ?, idle_ticket_notice = 0, idle_dm_notice = 0 WHERE id = ?')
          .run(lastActivity + DAY, post.id);
        continue;
      }
      await sendIdleNotices(client, channel, post);
    } catch (error) {
      if (error.code !== 10003) console.error('Could not notify idle spawner order.', error.code ?? error.message);
    } finally { notifyingClaims.delete(post.id); }
  }
}
export async function refreshMarketPanels(client, guild) {
  await refreshStockEditorPanels(client, guild);
  const panels = db.prepare('SELECT * FROM market_panels WHERE guild_id = ?').all(guild);
  for (const panel of panels) {
    try {
      const channel = await client.channels.fetch(panel.channel_id);
      if (!channel?.messages || channel.guildId !== guild) continue;
      const message = await channel.messages.fetch(panel.message_id);
      const payload = { ...await marketPageWithChart(guild, panel.page, panel.chart_range, panel.chart_side, panel.chart_key), attachments: [] };
      if (!message.flags?.has(MessageFlags.IsComponentsV2)) {
        await message.edit({ ...payload, content: null, embeds: [] });
      } else await message.edit(payload);
    } catch (error) {
      if (error.code === 10008 || error.code === 10003) {
        db.prepare('DELETE FROM market_panels WHERE message_id = ?').run(panel.message_id);
      } else console.error('Could not refresh spawner prices.', error.code ?? error.message, JSON.stringify(error.rawError?.errors ?? {}));
    }
  }
}

async function migrateSpawnerTeamTickets(client, guildId) {
  const roles = spawnerRoles(guildId);
  if (!roles.primary_role) return false;
  const posts = db.prepare("SELECT * FROM market_order_posts WHERE guild_id = ? AND kind = 'team' AND status IN ('waiting', 'claimed')").all(guildId);
  for (const post of posts) {
    try {
      let ticket = post.ticket_id ? await client.channels.fetch(post.ticket_id).catch(error => {
        if (error.code === 10003) return null;
        throw error;
      }) : null;
      let created = false;
      if (!ticket && post.status === 'waiting') {
        const guild = await client.guilds.fetch(guildId);
        const type = getType(guildId, post.key);
        if (!await tagAllowed(db, guild, post.user_id)) continue;
        ticket = await createMarketSpawnerTicket(guild, {
          customerId: post.user_id, supportRoleId: roles.primary_role, orderId: post.id, key: post.key,
          name: type?.name ?? post.key, side: post.side, quantity: post.quantity, ign: post.ign,
          price: db.prepare('SELECT price FROM quick_fulfillment WHERE id = ?').get(post.source_id)?.price,
          icon: spawnerIcon(guildId, post.key), route: 'team',
          parentId: ticketCategoryId(guildId, 'team', post.side), pingSupport: true,
        });
        created = true;
      }
      if (!ticket || ticket.guildId !== guildId) continue;
      if (!created && !ticket.topic?.includes('support=' + roles.primary_role + ';')) {
        await ticket.permissionOverwrites.edit(roles.primary_role, {
          ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
        }, { reason: 'Give Spawner Team access to the ticket' });
        if (ticket.topic?.includes('type=spawner')) {
          await ticket.setTopic(ticket.topic.replace(/support=[^;]+/, 'support=' + roles.primary_role));
        }
      }
      if (!created && post.status === 'waiting') {
        await ticket.send({ content: '<@&' + roles.primary_role + '> Spawner Team ticket opened.',
          allowedMentions: { parse: [], roles: [roles.primary_role] } });
      }
      db.prepare(`UPDATE market_order_posts SET ticket_id = ?, status = 'claimed', channel_id = ?,
        requeue_at = NULL, idle_due = COALESCE(idle_due, ?) WHERE id = ?`)
        .run(ticket.id, ticket.id, Date.now() + DAY, post.id);
      if (post.message_id && post.channel_id !== ticket.id) {
        try {
          const queue = await client.channels.fetch(post.channel_id);
          if (queue?.guildId === guildId) await (await queue.messages.fetch(post.message_id)).delete();
        } catch (error) {
          if (![10003, 10008].includes(error.code)) throw error;
        }
      }
      db.prepare('UPDATE market_order_posts SET message_id = NULL WHERE id = ?').run(post.id);
    } catch (error) {
      console.error('Could not migrate Spawner Team ticket ' + post.id + '.', error.code ?? error.message);
      return false;
    }
  }
  return true;
}

export function restoreSpawnerMarket(client, guild) {
  seed(guild);
  const recoveredTax = recoverSpawnerTax(db, guild);
  if (recoveredTax) console.log(`Recovered ${recoveredTax} completed spawner trade tax entries.`);
  void removeLegacyTicketStockButtons(client, guild).catch(error =>
    console.warn('Could not update old ticket stock controls.', error.code ?? error.message));
  void refreshStockEditorPanels(client, guild, true).catch(error => console.warn('Could not restore stock panels.', error.code ?? error.message));
  void refreshMarketPanels(client, guild);
  void refreshStockBoards(client, db, guild, spawnerIcon);
  void recoverRemainingStockPrompts(client, db, guild).catch(error =>
    console.warn('Could not recover remaining-stock prompts.', error.code ?? error.message));
  void refreshTaxBoards(client, db, guild);
  void refreshTradeChecklists(client, guild).then(count => {
    if (count) console.log(`Refreshed ${count} trade checklist(s).`);
  }).catch(error => console.error('Could not restore trade checklists.', error.code ?? error.message));
  if (marketTimer) clearInterval(marketTimer);
  let teamTicketsMigrated = false;
  let lastChartBucket = 0;
  let lastTaxRefresh = Date.now();
  const tick = async () => {
    retryTradeRatings(client, guild);
    await closeDeclinedPriceOffers(client, guild);
    void tickStockChecks(client, db, guild, spawnerIcon, () => refreshMarketPanels(client, guild))
      .catch(error => console.error('Stock check failed.', error.code ?? error.message));
    if (!teamTicketsMigrated) teamTicketsMigrated = await migrateSpawnerTeamTickets(client, guild);
    let refresh = false;
    const bucket = Math.floor(Date.now() / CHART_INTERVAL);
    if (bucket !== lastChartBucket) {
      lastChartBucket = bucket;
      sampleChartPrices(guild);
      refresh = true;
    }
    if (hour() !== lastSnapshotHour) {
      lastSnapshotHour = hour();
      snapshot(guild);
      refresh = true;
    }
    if (refresh) await refreshMarketPanels(client, guild);
    if (Date.now() - lastTaxRefresh >= 300000) {
      await refreshTaxBoards(client, db, guild);
      await recoverRemainingStockPrompts(client, db, guild);
      lastTaxRefresh = Date.now();
    }
    db.prepare('DELETE FROM market_drafts WHERE expires <= ?').run(Date.now());
    await notifyIdleClaims(client, guild);
  };
  void tick().catch(error => console.error('Could not restore spawner market.', error.code ?? error.message));
  marketTimer = setInterval(() => {
    void tick().catch(error => console.error('Spawner market update failed.', error.code ?? error.message));
  }, 30000);
  marketTimer.unref?.();
}

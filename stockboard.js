import { saveConfiguration } from './configuration-backup.js';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, ModalBuilder,
  SectionBuilder, SeparatorBuilder, SlashCommandBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';

const INTERVAL = 24 * 60 * 60 * 1000;
const noPings = { parse: [] };
const testDrafts = new Map();
const stockPromptSends = new Set();
export const stockCommands = [
  new SlashCommandBuilder().setName('stockboard').setDescription('Post the Spawner Team stock board.'),
  new SlashCommandBuilder().setName('stockcheck').setDescription('Send a stock check to the Spawner Team and Trusted members now.'),
];
export function initStockboard(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_rounds (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, started INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS stock_target_checks (round_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(round_id, user_id));
    CREATE TABLE IF NOT EXISTS stock_schedule (guild_id TEXT PRIMARY KEY, next_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS stock_drafts (round_id INTEGER NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL,
      quantity INTEGER NOT NULL, PRIMARY KEY(round_id, user_id, key));
    CREATE TABLE IF NOT EXISTS stock_submissions (round_id INTEGER NOT NULL, user_id TEXT NOT NULL, submitted INTEGER NOT NULL,
      PRIMARY KEY(round_id, user_id));
    CREATE TABLE IF NOT EXISTS stock_boards (guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS stock_inventory (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL,
      quantity INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(guild_id, user_id, key));
    CREATE TABLE IF NOT EXISTS stock_force_adjustments (guild_id TEXT NOT NULL, key TEXT NOT NULL,
      delta INTEGER NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(guild_id, key));
    CREATE TABLE IF NOT EXISTS stock_migrations (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS stock_trade_prompts (guild_id TEXT NOT NULL, trade_id INTEGER NOT NULL,
      user_id TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(guild_id, trade_id));
    CREATE TABLE IF NOT EXISTS stock_ticket_boards (guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      message_id TEXT PRIMARY KEY, key TEXT NOT NULL, page INTEGER NOT NULL);
  `);
  if (!db.prepare('PRAGMA table_info(stock_drafts)').all().some(column => column.name === 'edited_at')) {
    db.exec('ALTER TABLE stock_drafts ADD COLUMN edited_at INTEGER NOT NULL DEFAULT 0');
  }
  // Preserve the currently published round when upgrading an existing database.
  db.exec(`INSERT OR IGNORE INTO stock_inventory (guild_id, user_id, key, quantity, updated_at)
    SELECT r.guild_id, d.user_id, d.key, d.quantity, s.submitted FROM stock_drafts d
    JOIN stock_rounds r ON r.id = d.round_id
    JOIN stock_submissions s ON s.round_id = d.round_id AND s.user_id = d.user_id
    WHERE NOT EXISTS (SELECT 1 FROM stock_migrations WHERE name = 'inventory-v1')
      AND r.id = (SELECT MAX(r2.id) FROM stock_rounds r2 WHERE r2.guild_id = r.guild_id);
    INSERT OR IGNORE INTO stock_migrations VALUES ('inventory-v1');`);
  if (!db.prepare("SELECT 1 FROM stock_migrations WHERE name = 'daily-check-v1'").get()) {
    db.exec(`UPDATE stock_schedule SET next_at = COALESCE(
      (SELECT MAX(started) + 86400000 FROM stock_rounds WHERE stock_rounds.guild_id = stock_schedule.guild_id),
      next_at + 43200000);
      INSERT INTO stock_migrations VALUES ('daily-check-v1');`);
  }
}
const types = (db, guild) => db.prepare('SELECT key, name, hidden FROM spawners WHERE guild_id = ? ORDER BY rowid').all(guild);
const roles = (db, guild) => db.prepare('SELECT primary_role, trusted_role, stock_blacklist_role, stock_checks_enabled FROM market_settings WHERE guild_id = ?').get(guild) ?? {};
export const stockChecksEnabled = (db, guild) => roles(db, guild).stock_checks_enabled !== 0;
export function setStockChecksEnabled(db, guild, enabled) {
  db.prepare('INSERT INTO market_settings (guild_id, stock_checks_enabled) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET stock_checks_enabled = excluded.stock_checks_enabled')
    .run(guild, enabled ? 1 : 0);
  if (enabled) db.prepare('INSERT INTO stock_schedule VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET next_at = excluded.next_at')
    .run(guild, Date.now() + INTERVAL);
}
const eligible = (member, role) => Boolean(member && !member.user.bot &&
  !(role.stock_blacklist_role && member.roles.cache.has(role.stock_blacklist_role)) &&
  ((role.primary_role && member.roles.cache.has(role.primary_role)) || (role.trusted_role && member.roles.cache.has(role.trusted_role))));
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const reply = (i, content) => i.reply({ content, ...(i.guildId ? { flags: MessageFlags.Ephemeral } : {}), allowedMentions: noPings });
async function backUpStock(interaction, guildId) {
  try {
    const guild = await interaction.client.guilds.fetch(guildId);
    await saveConfiguration(guild);
  } catch (error) {
    console.error('Stock backup failed.', error.code ?? error.message);
    if (interaction.followUp) await interaction.followUp({ content: 'Stock was saved on this host, but the restart backup failed. Ask an admin to check the bot configuration backup channel and permissions.',
      flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}
const latest = (db, guild) => db.prepare(`SELECT * FROM stock_rounds r WHERE guild_id = ? AND NOT EXISTS
  (SELECT 1 FROM stock_target_checks t WHERE t.round_id = r.id) ORDER BY id DESC LIMIT 1`).get(guild);
export function currentStockCheck(db, guild, user) {
  return db.prepare(`SELECT * FROM stock_rounds r WHERE guild_id = ? AND (
    NOT EXISTS (SELECT 1 FROM stock_target_checks t WHERE t.round_id = r.id) OR
    EXISTS (SELECT 1 FROM stock_target_checks t WHERE t.round_id = r.id AND t.user_id = ?))
    ORDER BY id DESC LIMIT 1`).get(guild, user);
}
const groups = list => Array.from({ length: Math.ceil(list.length / 5) }, (_, n) => list.slice(n * 5, n * 5 + 5));

export function reportedStock(db, guild) {
  const rows = db.prepare('SELECT key, SUM(quantity) AS quantity FROM stock_inventory WHERE guild_id = ? GROUP BY key').all(guild);
  const result = new Map(rows.map(r => [r.key, r.quantity]));
  for (const { key, delta } of db.prepare('SELECT key, delta FROM stock_force_adjustments WHERE guild_id = ?').all(guild))
    result.set(key, Math.max(0, (result.get(key) ?? 0) + delta));
  return result;
}

export function forceStockTotal(db, guild, key, quantity, actor) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 10000000) throw new RangeError('Invalid stock quantity');
  writeStockTotal(db, guild, key, quantity, actor);
}

function writeStockTotal(db, guild, key, quantity, actor) {
  const raw = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS total FROM stock_inventory WHERE guild_id = ? AND key = ?').get(guild, key).total;
  db.prepare(`INSERT INTO stock_force_adjustments (guild_id, key, delta, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, key) DO UPDATE SET delta = excluded.delta, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(guild, key, quantity - raw, actor, Date.now());
}

export function removeStockTotal(db, guild, key, amount, actor) {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) throw new RangeError('Invalid stock quantity');
  const current = reportedStock(db, guild).get(key) ?? 0;
  const removed = Math.min(current, amount);
  const remaining = current - removed;
  writeStockTotal(db, guild, key, remaining, actor);
  return { removed, remaining };
}

export function saveMemberStock(db, guild, user, key, quantity, now = Date.now()) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 10000000) throw new RangeError('Invalid stock quantity');
  db.prepare(`INSERT INTO stock_inventory (guild_id, user_id, key, quantity, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id, key) DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at`)
    .run(guild, user, key, quantity, now);
  // Keep the published total nonnegative when a later member update reduces stock.
  db.prepare(`UPDATE stock_force_adjustments SET delta = -(SELECT COALESCE(SUM(quantity), 0) FROM stock_inventory
    WHERE guild_id = ? AND key = ?) WHERE guild_id = ? AND key = ? AND delta < -(SELECT COALESCE(SUM(quantity), 0)
    FROM stock_inventory WHERE guild_id = ? AND key = ?)` ).run(guild, key, guild, key, guild, key);
}
function remainingPrompt(guild, trade, name) {
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: noPings, components: [
    new ContainerBuilder().setAccentColor(0xd4af37)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Trade complete\nHow many **' + name + '** do you have left? Update your stock for trade #' + String(trade).padStart(4, '0') + '.'))
      .addActionRowComponents(row(button('stock:remaining:' + guild + ':' + trade, 'Update remaining stock', ButtonStyle.Primary)))
  ] };
}
export async function requestRemainingStock(client, db, guildId, trade, user, key) {
  if (!user) return false;
  const type = types(db, guildId).find(t => t.key === key);
  if (!type) return false;
  db.prepare("INSERT OR IGNORE INTO stock_trade_prompts VALUES (?, ?, ?, ?, 'pending', ?)").run(guildId, trade, user, key, Date.now());
  const prompt = db.prepare('SELECT * FROM stock_trade_prompts WHERE guild_id = ? AND trade_id = ?').get(guildId, trade);
  const lock = guildId + ':' + trade;
  if (prompt?.status !== 'pending' || prompt.user_id !== user || stockPromptSends.has(lock)) return false;
  stockPromptSends.add(lock);
  try {
    const guild = await client.guilds.fetch(guildId);
    const member = await guild.members.fetch(user);
    if (member?.id !== user || !eligible(member, roles(db, guildId))) return false;
    await member.send(remainingPrompt(guildId, trade, type.name));
    db.prepare("UPDATE stock_trade_prompts SET status = 'sent' WHERE guild_id = ? AND trade_id = ? AND status = 'pending'").run(guildId, trade);
    return true;
  } catch (error) {
    console.warn('Remaining stock DM could not be delivered for trade', trade, error.code ?? error.message);
    return false;
  } finally { stockPromptSends.delete(lock); }
}

export async function recoverRemainingStockPrompts(client, db, guildId) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'market_order_posts'").get();
  if (!exists) return;
  const trades = db.prepare(`SELECT id, key, COALESCE(trade_staff_id, claimed_by) AS staff
    FROM market_order_posts WHERE guild_id = ? AND kind IN ('team', 'trusted') AND status = 'fulfilled'
    AND closed_at >= ? AND COALESCE(trade_staff_id, claimed_by) IS NOT NULL
    AND COALESCE(trade_staff_id, claimed_by) != user_id`).all(guildId, Date.now() - 86400000);
  for (const trade of trades) await requestRemainingStock(client, db, guildId, trade.id, trade.staff, trade.key);
}
async function handleRemainingStock(i, db, icon, onChange) {
  const [, action, guildId, rawTrade] = i.customId.split(':');
  const trade = Number(rawTrade);
  const prompt = db.prepare("SELECT * FROM stock_trade_prompts WHERE guild_id = ? AND trade_id = ? AND status IN ('pending', 'sent')").get(guildId, trade);
  if (!prompt || prompt.user_id !== i.user.id) { await reply(i, 'This stock update is unavailable.'); return true; }
  let member;
  try { member = await (await i.client.guilds.fetch(guildId)).members.fetch(i.user.id); } catch {}
  if (!member || member.id !== i.user.id || !eligible(member, roles(db, guildId))) {
    await reply(i, 'Only the trader can update this stock.'); return true;
  }
  const type = types(db, guildId).find(t => t.key === prompt.key);
  if (!type) { await reply(i, 'This spawner is no longer configured.'); return true; }
  if (action === 'remaining' && i.isButton()) {
    const saved = db.prepare('SELECT quantity FROM stock_inventory WHERE guild_id = ? AND user_id = ? AND key = ?').get(guildId, i.user.id, prompt.key);
    const input = new TextInputBuilder().setCustomId('quantity').setLabel('How many do you have left?')
      .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(8).setPlaceholder('Enter remaining quantity');
    if (saved) input.setValue(String(saved.quantity));
    await i.showModal(new ModalBuilder().setCustomId('stock:remaining-save:' + guildId + ':' + trade)
      .setTitle(type.name.slice(0, 45)).addComponents(row(input)));
    return true;
  }
  if (action === 'remaining-save' && i.isModalSubmit()) {
    const raw = i.fields.getTextInputValue('quantity').trim();
    if (!/^\d+$/.test(raw) || Number(raw) > 10000000) {
      await reply(i, 'Enter a whole number from 0 to 10,000,000.'); return true;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare("UPDATE stock_trade_prompts SET status = 'saved' WHERE guild_id = ? AND trade_id = ? AND status IN ('pending', 'sent')").run(guildId, trade);
      if (!changed.changes) { db.exec('ROLLBACK'); await reply(i, 'This stock update was already saved.'); return true; }
      saveMemberStock(db, guildId, i.user.id, prompt.key, Number(raw));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    await reply(i, 'Your remaining stock was saved and the panel will update.');
    await backUpStock(i, guildId);
    void refreshStockBoards(i.client, db, guildId, icon);
    if (onChange) void onChange();
    return true;
  }
  await reply(i, 'This stock update is unavailable.'); return true;
}
export function stockResetTime(db, guild) {
  return db.prepare('SELECT next_at FROM stock_schedule WHERE guild_id = ?').get(guild)?.next_at ?? null;
}

export function stockCheckPanel(db, guild, round, user, submitted = false, newerStocks = 0) {
  const display = text => new TextDisplayBuilder().setContent(text);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('## Stock check\nSet your available quantity for each spawner you own.'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  const list = types(db, guild).filter(t => !t.hidden);
  const saved = new Map(db.prepare('SELECT key, quantity FROM stock_drafts WHERE round_id = ? AND user_id = ?')
    .all(round, user).map(entry => [entry.key, entry.quantity]));
  for (const type of list) {
    panel.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(display('**' + type.name + '**' + (saved.has(type.key) ? ' · ' + saved.get(type.key).toLocaleString('en-US') : '')))
      .setButtonAccessory(button('stock:set:' + guild + ':' + round + ':' + type.key, 'Set stock', ButtonStyle.Secondary).setDisabled(submitted)));
  }
  if (!list.length) panel.addTextDisplayComponents(display('No spawners are currently available.'));
  panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addActionRowComponents(row(button('stock:submit:' + guild + ':' + round, submitted ? 'Submitted' : 'Submit stock',
      ButtonStyle.Success).setDisabled(submitted || !list.length)))
    .addTextDisplayComponents(display('-# ' + (submitted
      ? 'Your stock was submitted.' + (newerStocks ? ' Kept ' + newerStocks + ' newer stock update(s).' : '')
      : 'Leave unfilled spawners at zero · Every 24 hours')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

// A private test panel never writes to the live stock tables.
export function stockTestPanel(db, guild, user, values = new Map(), submitted = false) {
  const payload = stockCheckPanel(db, guild, -1, user, submitted);
  const panel = payload.components[0].toJSON();
  panel.components[0].content = '## Stock check · TEST\nEnter quantities to test the buttons. This will not update the Stockboard.';
  for (const component of panel.components) {
    if (component.type === 9) {
      const key = component.accessory.custom_id.split(':').at(-1);
      component.accessory.custom_id = 'stock:testset:' + guild + ':' + user + ':' + key;
      if (values.has(key)) component.components[0].content += ' · ' + values.get(key).toLocaleString('en-US');
    }
    if (component.type === 1) component.components[0].custom_id = 'stock:testsubmit:' + guild + ':' + user;
  }
  payload.components = [panel];
  return payload;
}

async function handleStockTest(i, db) {
  const [, action, guild, owner, key] = i.customId.split(':');
  if (i.user.id !== owner) { await reply(i, 'This test belongs to another member.'); return true; }
  const sessionKey = guild + ':' + owner;
  let state = testDrafts.get(sessionKey);
  if (!state || state.expires < Date.now()) {
    state = { values: new Map(), expires: Date.now() + 1800000 };
    testDrafts.set(sessionKey, state);
  }
  const type = types(db, guild).find(t => !t.hidden && t.key === key);
  if (action === 'testset' && i.isButton() && type) {
    const input = new TextInputBuilder().setCustomId('quantity').setLabel('Available quantity')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(8).setPlaceholder('Leave blank for zero');
    if (state.values.has(key)) input.setValue(String(state.values.get(key)));
    await i.showModal(new ModalBuilder().setCustomId('stock:testquantity:' + guild + ':' + owner + ':' + key)
      .setTitle(type.name.slice(0, 45)).addComponents(row(input)));
    return true;
  }
  if (action === 'testquantity' && i.isModalSubmit() && type) {
    const raw = i.fields.getTextInputValue('quantity').trim();
    if (raw && (!/^\d+$/.test(raw) || Number(raw) > 10000000)) {
      await reply(i, 'Enter a whole number from 0 to 10,000,000.'); return true;
    }
    if (Number(raw) > 0) state.values.set(key, Number(raw)); else state.values.delete(key);
    await i.update(stockTestPanel(db, guild, owner, state.values)); return true;
  }
  if (action === 'testsubmit' && i.isButton()) {
    await i.update(stockTestPanel(db, guild, owner, state.values, true));
    testDrafts.delete(sessionKey);
    return true;
  }
  await reply(i, 'This test control is unavailable.'); return true;
}

export function stockBoardPanel(db, guild, icon = () => '📦') {
  const round = latest(db, guild);
  const stock = reportedStock(db, guild);
  const count = round ? db.prepare('SELECT COUNT(*) AS count FROM stock_submissions WHERE round_id = ?').get(round.id).count : 0;
  const text = new TextDisplayBuilder().setContent('## 📦 Spawner Stockboard\n' +
    types(db, guild).map(t => icon(guild, t.key) + ' **' + t.name + '** · ' + (stock.get(t.key) ?? 0).toLocaleString('en-US')).join('\n') +
    '\n-# ' + count + ' member' + (count === 1 ? '' : 's') + ' submitted' + (round ? ' · Last check <t:' + Math.floor(round.started / 1000) + ':R>' : ''));
  const panel = new ContainerBuilder().setAccentColor(0xd4af37).addTextDisplayComponents(text);
  const list = types(db, guild).filter(t => !t.hidden);
  // Discord allows at most five action rows in a container.
  for (let n = 0; n < Math.min(list.length, 25); n += 5) {
    panel.addActionRowComponents(row(...list.slice(n, n + 5).map(t =>
      button('stock:own:' + guild + ':' + t.key, ('Your Stock · ' + t.name.replace(/ Spawner$/, '')).slice(0, 80), ButtonStyle.Success))));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
const TICKET_STOCK_PAGE = 25;
export function ticketStockPanel(db, guild, key, icon = () => '📦', page = 0) {
  const type = types(db, guild).find(t => t.key === key);
  const entries = db.prepare(`SELECT s.user_id, s.quantity, i.ign FROM stock_inventory s
    LEFT JOIN spawner_staff_igns i ON i.guild_id = s.guild_id AND i.user_id = s.user_id
    WHERE s.guild_id = ? AND s.key = ? AND s.quantity > 0 ORDER BY s.quantity DESC, s.user_id`).all(guild, key);
  const rawTotal = entries.reduce((sum, entry) => sum + entry.quantity, 0);
  const adjustment = db.prepare('SELECT delta FROM stock_force_adjustments WHERE guild_id = ? AND key = ?').get(guild, key)?.delta ?? 0;
  const total = Math.max(0, rawTotal + adjustment);
  const pages = Math.max(1, Math.ceil(entries.length / TICKET_STOCK_PAGE));
  const current = Math.min(Math.max(0, page), pages - 1);
  const lines = entries.slice(current * TICKET_STOCK_PAGE, (current + 1) * TICKET_STOCK_PAGE)
    .map(entry => '<@' + entry.user_id + '> · **' + entry.quantity.toLocaleString('en-US') + '** · IGN: ' + (entry.ign ?? 'Not set'));
  const content = '## ' + icon(guild, key) + ' ' + (type?.name ?? key) + ' Stockboard\n' +
    '**Total spawners in stock** · ' + total.toLocaleString('en-US') + '\n' +
    (lines.length ? lines.join('\n') : 'No stock has been reported for this spawner.') +
    (adjustment ? '\n-# Admin adjustment · ' + (adjustment > 0 ? '+' : '') + adjustment.toLocaleString('en-US') : '') +
    (pages > 1 ? '\n-# Page ' + (current + 1) + '/' + pages : '');
  const panel = new ContainerBuilder().setAccentColor(0xd4af37).addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  if (pages > 1) panel.addActionRowComponents(row(
    button('stock:ticketpage:' + guild + ':' + key + ':' + (current - 1), 'Previous').setDisabled(current === 0),
    button('stock:ticketpage:' + guild + ':' + key + ':' + (current + 1), 'Next').setDisabled(current === pages - 1)));
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: noPings, components: [panel] };
}
export async function sendTicketStockBoard(db, guild, channel, key, icon) {
  const message = await channel.send(ticketStockPanel(db, guild, key, icon));
  db.prepare('INSERT OR REPLACE INTO stock_ticket_boards VALUES (?, ?, ?, ?, ?)').run(guild, channel.id, message.id, key, 0);
}
// Remove the old ticket-only control even if the local board index was lost on a redeploy.
export async function removeLegacyTicketStockButtons(client, guildId) {
  const guild = await client.guilds.fetch(guildId);
  const channels = await guild.channels.fetch();
  const tickets = [...channels.values()].filter(c => c?.type === 0 &&
    c.topic?.startsWith('control-ticket:v1;') && /(?:^|;)type=spawner(?:;|$)/.test(c.topic));
  for (let n = 0; n < tickets.length; n += 3) {
    await Promise.all(tickets.slice(n, n + 3).map(async channel => {
      try {
        const messages = await channel.messages.fetch({ limit: 50 });
        for (const message of messages.values()) {
          if (message.author.id !== client.user.id || !message.flags.has(MessageFlags.IsComponentsV2)) continue;
          const components = JSON.parse(JSON.stringify(message.components));
          let changed = false;
          function removeButtons(items) {
            return items.flatMap(item => {
              if (item.type === 2 && item.custom_id?.startsWith('stock:own:' + guildId + ':')) {
                changed = true; return [];
              }
              if (item.components) {
                item.components = removeButtons(item.components);
                if (item.type === 1 && !item.components.length) return [];
              }
              return [item];
            });
          }
          const cleaned = removeButtons(components);
          if (changed) await message.edit({ components: cleaned, flags: MessageFlags.IsComponentsV2, allowedMentions: noPings });
        }
      } catch (error) { console.warn('Could not remove an old ticket stock button.', error.code ?? error.message); }
    }));
  }
}
export async function refreshTicketStockBoards(client, db, guild, icon) {
  for (const board of db.prepare('SELECT * FROM stock_ticket_boards WHERE guild_id = ?').all(guild)) {
    try {
      const channel = await client.channels.fetch(board.channel_id);
      if (channel?.guildId !== guild) continue;
      const message = await channel.messages.fetch(board.message_id);
      await message.edit(ticketStockPanel(db, guild, board.key, icon, board.page));
    } catch (error) {
      if ([10003, 10008].includes(error.code)) db.prepare('DELETE FROM stock_ticket_boards WHERE message_id = ?').run(board.message_id);
      else console.warn('Could not refresh ticket stockboard.', error.code ?? error.message);
    }
  }
}
export async function refreshStockBoards(client, db, guild, icon) {
  await refreshTicketStockBoards(client, db, guild, icon);
  for (const board of db.prepare('SELECT * FROM stock_boards WHERE guild_id = ?').all(guild)) {
    try {
      const channel = await client.channels.fetch(board.channel_id);
      if (channel?.guildId !== guild) continue;
      const message = await channel.messages.fetch(board.message_id);
      await message.edit(stockBoardPanel(db, guild, icon));
    } catch (error) {
      if ([10003, 10008].includes(error.code)) db.prepare('DELETE FROM stock_boards WHERE message_id = ?').run(board.message_id);
      else console.warn('Could not refresh stock board.', error.code ?? error.message);
    }
  }
}
export async function startStockCheck(client, db, guildId, icon, onChange) {
  const role = roles(db, guildId);
  if (!role.primary_role || !role.trusted_role) return { error: 'Set both the primary Spawner Team and Trusted roles in /configurespawner first.' };
  const guild = await client.guilds.fetch(guildId);
  const members = await guild.members.fetch();
  const targets = [...members.values()].filter(member => eligible(member, role));
  const now = Date.now();
  const round = Number(db.prepare('INSERT INTO stock_rounds (guild_id, started) VALUES (?, ?)').run(guildId, now).lastInsertRowid);
  db.prepare(`INSERT OR IGNORE INTO stock_drafts (round_id, user_id, key, quantity)
    SELECT ?, user_id, key, quantity FROM stock_inventory WHERE guild_id = ? AND quantity > 0`).run(round, guildId);
  db.prepare('INSERT INTO stock_schedule VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET next_at = excluded.next_at').run(guildId, now + INTERVAL);
  void refreshStockBoards(client, db, guildId, icon);
  if (onChange) void onChange();
  let sent = 0, failed = 0;
  for (const member of targets) {
    try {
      await member.send(stockCheckPanel(db, guildId, round, member.id));
      for (const pending of db.prepare("SELECT * FROM stock_trade_prompts WHERE guild_id = ? AND user_id = ? AND status = 'pending'").all(guildId, member.id)) {
        const type = types(db, guildId).find(t => t.key === pending.key);
        if (type) await member.send(remainingPrompt(guildId, pending.trade_id, type.name)).catch(() => {});
      }
      sent++;
    } catch { failed++; }
  }
  return { sent, failed };
}

export async function sendTargetedStockCheck(client, db, guildId, userIds) {
  const role = roles(db, guildId);
  if (!role.primary_role && !role.trusted_role) return { error: 'Set a Spawner Team or Trusted role in /configurespawner first.' };
  const guild = await client.guilds.fetch(guildId);
  const targets = [];
  let skipped = 0;
  for (const id of new Set(userIds)) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (member?.id === id && eligible(member, role)) targets.push(member); else skipped++;
  }
  if (!targets.length) return { sent: 0, failed: 0, skipped };
  const now = Date.now();
  let round;
  db.exec('BEGIN IMMEDIATE');
  try {
    round = Number(db.prepare('INSERT INTO stock_rounds (guild_id, started) VALUES (?, ?)').run(guildId, now).lastInsertRowid);
    for (const member of targets) {
      db.prepare('INSERT INTO stock_target_checks VALUES (?, ?)').run(round, member.id);
      db.prepare(`INSERT INTO stock_drafts (round_id, user_id, key, quantity, edited_at)
        SELECT ?, user_id, key, quantity, ? FROM stock_inventory WHERE guild_id = ? AND user_id = ? AND quantity > 0`)
        .run(round, now, guildId, member.id);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  let sent = 0, failed = 0;
  for (const member of targets) {
    try { await member.send(stockCheckPanel(db, guildId, round, member.id)); sent++; }
    catch { failed++; }
  }
  return { sent, failed, skipped };
}
export async function tickStockChecks(client, db, guild, icon, onChange) {
  const role = roles(db, guild);
  if (role.stock_checks_enabled === 0 || !role.primary_role || !role.trusted_role) return;
  const schedule = db.prepare('SELECT next_at FROM stock_schedule WHERE guild_id = ?').get(guild);
  if (schedule && schedule.next_at > Date.now()) return;
  if (activeChecks.has(guild)) return;
  activeChecks.add(guild);
  try { await startStockCheck(client, db, guild, icon, onChange); }
  finally { activeChecks.delete(guild); }
}

const activeChecks = new Set();
function entryControls(guild, round, list) {
  const buttons = groups(list).map((_, index) =>
    button('stock:page:' + guild + ':' + round + ':' + index, 'Enter stock ' + (index + 1), ButtonStyle.Primary));
  buttons.push(button('stock:submit:' + guild + ':' + round, 'Submit stock', ButtonStyle.Success));
  return [row(...buttons)];
}
export async function handleStockInteraction(i, db, canManage, icon, onChange) {
  if (i.isChatInputCommand() && ['stockboard', 'stockcheck'].includes(i.commandName)) {
    if (!i.guildId || !canManage(i.member, i.guildId)) {
      await reply(i, 'Only spawner managers or bot admins can manage stock checks.'); return true;
    }
    if (i.commandName === 'stockboard') {
      await i.reply(stockBoardPanel(db, i.guildId, icon));
      const message = await i.fetchReply();
      db.prepare('INSERT OR IGNORE INTO stock_boards VALUES (?, ?, ?)').run(i.guildId, i.channelId, message.id);
    } else {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      if (activeChecks.has(i.guildId)) { await i.editReply('A stock check is already being sent.'); return true; }
      activeChecks.add(i.guildId);
      try {
        const result = await startStockCheck(i.client, db, i.guildId, icon, onChange);
        await i.editReply(result.error ?? 'Stock check DMs sent: ' + result.sent + ' · Failed: ' + result.failed);
      } catch { await i.editReply('Could not send the stock check. Check member access and the bot’s member intent.'); }
      finally { activeChecks.delete(i.guildId); }
    }
    return true;
  }
  if (!i.customId?.startsWith('stock:')) return false;
  if (/^stock:own(?:-save)?:/.test(i.customId)) {
    const [, action, guildId, key] = i.customId.split(':');
    const type = types(db, guildId).find(t => t.key === key && !t.hidden);
    if (!i.guildId || i.guildId !== guildId || !type) {
      await reply(i, 'This stock control is unavailable.'); return true;
    }
    const member = i.member?.roles?.cache ? i.member : await i.guild.members.fetch(i.user.id).catch(() => null);
    if (member?.id !== i.user.id || !eligible(member, roles(db, guildId))) {
      await reply(i, 'Only Spawner Team or Trusted members can update their stock.'); return true;
    }
    if (action === 'own' && i.isButton()) {
      const saved = db.prepare('SELECT quantity FROM stock_inventory WHERE guild_id = ? AND user_id = ? AND key = ?')
        .get(guildId, i.user.id, key);
      const input = new TextInputBuilder().setCustomId('quantity').setLabel('How many do you have?')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(8).setPlaceholder('Enter quantity, or 0');
      if (saved) input.setValue(String(saved.quantity));
      await i.showModal(new ModalBuilder().setCustomId('stock:own-save:' + guildId + ':' + key)
        .setTitle(type.name.slice(0, 45)).addComponents(row(input)));
      return true;
    }
    if (action === 'own-save' && i.isModalSubmit()) {
      const raw = i.fields.getTextInputValue('quantity').trim();
      if (!/^\d+$/.test(raw) || Number(raw) > 10000000) {
        await reply(i, 'Enter a whole number from 0 to 10,000,000.'); return true;
      }
      saveMemberStock(db, guildId, i.user.id, key, Number(raw));
      await reply(i, 'Your ' + type.name + ' stock was saved as ' + Number(raw).toLocaleString('en-US') + '.');
      await backUpStock(i, guildId);
      void refreshStockBoards(i.client, db, guildId, icon);
      if (onChange) void onChange();
      return true;
    }
    await reply(i, 'This stock control is unavailable.'); return true;
  }
  if (i.customId.startsWith('stock:test')) return handleStockTest(i, db);
  if (i.customId.startsWith('stock:ticketpage:') && i.isButton()) {
    const [, , guild, key, rawPage] = i.customId.split(':');
    const board = db.prepare('SELECT * FROM stock_ticket_boards WHERE guild_id = ? AND channel_id = ? AND message_id = ? AND key = ?')
      .get(guild, i.channelId, i.message?.id, key);
    const page = Number(rawPage);
    if (!board || i.guildId !== guild || !Number.isSafeInteger(page) || page < 0) {
      await reply(i, 'This stockboard is unavailable.'); return true;
    }
    db.prepare('UPDATE stock_ticket_boards SET page = ? WHERE message_id = ?').run(page, board.message_id);
    await i.update(ticketStockPanel(db, guild, key, icon, page)); return true;
  }
  if (i.customId.startsWith('stock:remaining')) return handleRemainingStock(i, db, icon, onChange);
  const [, action, guildId, rawRound, rawPage] = i.customId.split(':');
  const round = Number(rawRound);
  const current = currentStockCheck(db, guildId, i.user.id);
  if (!current || current.id !== round) {
    await reply(i, 'This stock check has ended. Use the latest stock check DM.'); return true;
  }
  let member;
  try {
    const guild = await i.client.guilds.fetch(guildId);
    member = await guild.members.fetch(i.user.id);
  } catch { await reply(i, 'I could not verify your server membership.'); return true; }
  if (member.id !== i.user.id || !eligible(member, roles(db, guildId))) {
    await reply(i, 'Only current Spawner Team or Trusted members can submit stock.'); return true;
  }
  if (db.prepare('SELECT 1 FROM stock_submissions WHERE round_id = ? AND user_id = ?').get(round, i.user.id)) {
    await reply(i, 'You already submitted this stock check.'); return true;
  }
  const list = types(db, guildId).filter(t => !t.hidden);
  const page = Number(rawPage);
  const group = groups(list)[page];
  const type = list.find(entry => entry.key === rawPage);
  if (action === 'set' && i.isButton() && type) {
    const saved = db.prepare('SELECT quantity FROM stock_drafts WHERE round_id = ? AND user_id = ? AND key = ?')
      .get(round, i.user.id, type.key)?.quantity;
    const input = new TextInputBuilder().setCustomId('quantity').setLabel('Available quantity')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(8).setPlaceholder('Leave blank for zero');
    if (saved) input.setValue(String(saved));
    const modal = new ModalBuilder().setCustomId('stock:quantity:' + guildId + ':' + round + ':' + type.key)
      .setTitle(type.name.slice(0, 45)).addComponents(row(input));
    await i.showModal(modal); return true;
  }
  if (action === 'quantity' && i.isModalSubmit() && type) {
    const raw = i.fields.getTextInputValue('quantity').trim();
    if (raw && (!/^\d+$/.test(raw) || Number(raw) > 10000000)) {
      await reply(i, 'Enter a whole number from 0 to 10,000,000.'); return true;
    }
    db.prepare(`INSERT INTO stock_drafts (round_id, user_id, key, quantity, edited_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(round_id, user_id, key) DO UPDATE SET quantity=excluded.quantity, edited_at=excluded.edited_at`)
      .run(round, i.user.id, type.key, Number(raw) || 0, Date.now());
    if (i.isFromMessage?.()) await i.update(stockCheckPanel(db, guildId, round, i.user.id));
    else await reply(i, 'Stock quantity saved.');
    await backUpStock(i, guildId);
    return true;
  }
  if (action === 'open' && i.isButton()) {
    if (!list.length) { await reply(i, 'No spawner types are configured.'); return true; }
    await i.reply({ content: 'Enter quantities for each type, then submit your stock. Leave types you do not have blank.',
      components: entryControls(guildId, round, list), flags: i.guildId ? MessageFlags.Ephemeral : undefined, allowedMentions: noPings });
    return true;
  }
  if (action === 'page' && i.isButton() && group) {
    const modal = new ModalBuilder().setCustomId('stock:save:' + guildId + ':' + round + ':' + page)
      .setTitle('Spawner stock · ' + (page + 1) + '/' + groups(list).length);
    for (const type of group) {
      const saved = db.prepare('SELECT quantity FROM stock_drafts WHERE round_id = ? AND user_id = ? AND key = ?')
        .get(round, i.user.id, type.key)?.quantity;
      const input = new TextInputBuilder().setCustomId(type.key).setLabel(type.name.slice(0, 45))
        .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(8).setPlaceholder('Quantity, or leave blank');
      if (saved) input.setValue(String(saved));
      modal.addComponents(row(input));
    }
    await i.showModal(modal); return true;
  }
  if (action === 'save' && i.isModalSubmit() && group) {
    const values = group.map(type => ({ key: type.key, raw: i.fields.getTextInputValue(type.key).trim() }));
    if (values.some(v => v.raw && (!/^\d+$/.test(v.raw) || Number(v.raw) > 10000000))) {
      await reply(i, 'Enter whole numbers from 0 to 10,000,000.'); return true;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const value of values) {
        db.prepare(`INSERT INTO stock_drafts (round_id, user_id, key, quantity, edited_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(round_id, user_id, key) DO UPDATE SET quantity=excluded.quantity, edited_at=excluded.edited_at`)
          .run(round, i.user.id, value.key, Number(value.raw) || 0, Date.now());
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    await i.reply({ content: 'Stock section saved. Fill the other sections, then press Submit stock.',
      components: entryControls(guildId, round, list), flags: i.guildId ? MessageFlags.Ephemeral : undefined, allowedMentions: noPings });
    return true;
  }
  if (action === 'submit' && i.isButton()) {
    let newerStocks = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT OR IGNORE INTO stock_submissions VALUES (?, ?, ?)').run(round, i.user.id, Date.now());
      const quantities = new Map(db.prepare('SELECT key, quantity, edited_at FROM stock_drafts WHERE round_id = ? AND user_id = ?')
        .all(round, i.user.id).map(v => [v.key, v]));
      for (const entry of list) {
        const currentStock = db.prepare('SELECT updated_at FROM stock_inventory WHERE guild_id = ? AND user_id = ? AND key = ?')
          .get(guildId, i.user.id, entry.key);
        // A stockboard or completed-trade update made after this check started is newer.
        const draft = quantities.get(entry.key);
        if (currentStock && currentStock.updated_at > current.started && currentStock.updated_at > (draft?.edited_at ?? 0)) {
          newerStocks++; continue;
        }
        saveMemberStock(db, guildId, i.user.id, entry.key, draft?.quantity ?? 0);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    if (i.message?.flags?.has(MessageFlags.IsComponentsV2)) await i.update(stockCheckPanel(db, guildId, round, i.user.id, true, newerStocks));
    else await reply(i, 'Your stock was submitted. Blank types count as zero.' +
      (newerStocks ? ' Kept ' + newerStocks + ' newer stock update(s).' : ''));
    await backUpStock(i, guildId);
    void refreshStockBoards(i.client, db, guildId, icon);
    if (onChange) void onChange();
    return true;
  }
  await reply(i, 'This stock control is unavailable.'); return true;
}



import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, FileUploadBuilder, LabelBuilder,
  MessageFlags, ModalBuilder, SectionBuilder, SeparatorBuilder, SlashCommandBuilder, TextDisplayBuilder,
} from 'discord.js';
import { randomUUID } from 'node:crypto';

const reminderPreviews = new Map();
const boardRefreshes = new Map();

export const taxBoardCommand = new SlashCommandBuilder().setName('taxboard')
  .setDescription('Post the Spawner Team tax board in this channel.');
export const forceTaxCommand = new SlashCommandBuilder().setName('forcetax')
  .setDescription('Adjust a member’s outstanding spawner tax.')
  .addUserOption(o => o.setName('member').setDescription('Member whose tax to adjust').setRequired(true))
  .addStringOption(o => o.setName('amount').setDescription('Amount, e.g. 25k, 1.5m or 2b').setRequired(true))
  .addStringOption(o => o.setName('action').setDescription('Add or remove tax').setRequired(true)
    .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }));
export const taxHistoryCommand = new SlashCommandBuilder().setName('taxhistory')
  .setDescription('View a member’s spawner tax history.')
  .addUserOption(o => o.setName('member').setDescription('Defaults to yourself').setRequired(false));
export const traderProfileCommand = new SlashCommandBuilder().setName('traderprofile')
  .setDescription('View a spawner trader’s completed trades and tax balance.')
  .addUserOption(o => o.setName('member').setDescription('Defaults to yourself').setRequired(false));
export const taxRemindCommand = new SlashCommandBuilder().setName('taxremind')
  .setDescription('Send tax reminders to everyone who owes tax or selected members.')
  .addBooleanOption(o => o.setName('all').setDescription('Remind everyone with outstanding tax').setRequired(false))
  .addUserOption(o => o.setName('member').setDescription('First member to remind').setRequired(false))
  .addUserOption(o => o.setName('member2').setDescription('Second member to remind').setRequired(false))
  .addUserOption(o => o.setName('member3').setDescription('Third member to remind').setRequired(false))
  .addUserOption(o => o.setName('member4').setDescription('Fourth member to remind').setRequired(false))
  .addUserOption(o => o.setName('member5').setDescription('Fifth member to remind').setRequired(false));

export function initSpawnerTax(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS spawner_tax_entries (
      guild_id TEXT NOT NULL, trade_id INTEGER NOT NULL, user_id TEXT NOT NULL,
      quantity INTEGER NOT NULL, amount INTEGER, PRIMARY KEY (guild_id, trade_id)
    );
    CREATE TABLE IF NOT EXISTS spawner_tax_proofs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      amount INTEGER NOT NULL, status TEXT NOT NULL, channel_id TEXT, message_id TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS spawner_tax_pending ON spawner_tax_proofs(guild_id, user_id) WHERE status = 'pending';
    CREATE TABLE IF NOT EXISTS spawner_tax_boards (
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS spawner_tax_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, amount INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  if (!db.prepare('PRAGMA table_info(spawner_tax_proofs)').all().some(column => column.name === 'ticket_count')) {
    db.exec('ALTER TABLE spawner_tax_proofs ADD COLUMN ticket_count INTEGER NOT NULL DEFAULT 0');
  }
  for (const [table, column, type] of [
    ['spawner_tax_entries', 'created_at', 'INTEGER'], ['spawner_tax_proofs', 'created_at', 'INTEGER'],
    ['spawner_tax_proofs', 'reviewed_at', 'INTEGER'], ['spawner_tax_proofs', 'reviewed_by', 'TEXT'],
  ]) {
    if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === column)) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + type);
    }
  }
  const pending = db.prepare('SELECT guild_id, trade_id, quantity FROM spawner_tax_entries WHERE amount IS NULL').all();
  const update = db.prepare('UPDATE spawner_tax_entries SET amount = ? WHERE guild_id = ? AND trade_id = ? AND amount IS NULL');
  for (const entry of pending) {
    const amount = spawnerTaxAmount(entry.quantity);
    if (amount !== null) update.run(amount, entry.guild_id, entry.trade_id);
  }
}

// Each ticket uses the rate for its quantity tier.
export function spawnerTaxAmount(quantity) {
  if (!Number.isSafeInteger(quantity) || quantity < 0) return null;
  if (quantity < 64) return 0;
  if (quantity < 256) return quantity * 25000;
  if (quantity < 1728) return quantity * 50000;
  return quantity * 62500;
}

export function recordSpawnerTax(db, post) {
  const staff = post.trade_staff_id ?? post.claimed_by;
  if (!['team', 'trusted'].includes(post.kind) || !staff || staff === post.user_id) return false;
  const result = db.prepare('INSERT OR IGNORE INTO spawner_tax_entries (guild_id, trade_id, user_id, quantity, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(post.guild_id, post.id, staff, post.quantity, spawnerTaxAmount(post.quantity), Date.now());
  return Boolean(result.changes);
}

// Recover completed team and trusted trades missed by the tax ledger.
export function recoverSpawnerTax(db, guild) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'market_order_posts'").get()) return 0;
  const posts = db.prepare(`SELECT p.* FROM market_order_posts p
    WHERE p.guild_id = ? AND p.kind IN ('team', 'trusted') AND p.status = 'fulfilled'
      AND COALESCE(p.trade_staff_id, p.claimed_by) IS NOT NULL
      AND COALESCE(p.trade_staff_id, p.claimed_by) != p.user_id
      AND NOT EXISTS (SELECT 1 FROM spawner_tax_entries e WHERE e.guild_id = p.guild_id AND e.trade_id = p.id)`).all(guild);
  return posts.reduce((count, post) => count + Number(recordSpawnerTax(db, post)), 0);
}

function balances(db, guild) {
  return db.prepare(`WITH totals AS (
    SELECT user_id, COALESCE(amount, 0) AS amount, CASE WHEN amount IS NULL THEN 1 ELSE 0 END AS unpriced,
      CASE WHEN amount > 0 THEN 1 ELSE 0 END AS tickets FROM spawner_tax_entries WHERE guild_id = ?
    UNION ALL SELECT user_id, amount, 0, 0 FROM spawner_tax_adjustments WHERE guild_id = ?
  ) SELECT e.user_id, SUM(e.amount) - COALESCE((SELECT SUM(p.amount) FROM spawner_tax_proofs p
      WHERE p.guild_id = ? AND p.user_id = e.user_id AND p.status = 'accepted'), 0) AS balance,
    SUM(e.unpriced) AS unpriced, SUM(e.tickets) - COALESCE((SELECT SUM(p.ticket_count)
      FROM spawner_tax_proofs p WHERE p.guild_id = ? AND p.user_id = e.user_id AND p.status = 'accepted'), 0) AS tickets
    FROM totals e GROUP BY e.user_id ORDER BY balance DESC, e.user_id`).all(guild, guild, guild, guild);
}

export function parseTaxAmount(input) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmbt]?)$/i.exec(String(input ?? '').trim().replace(/^\$/, '').replaceAll(',', ''));
  if (!match) return null;
  const scale = { '': 1, k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[match[2].toLowerCase()];
  const amount = Number(match[1]) * scale;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function adjustSpawnerTax(db, guild, user, actor, amount, action) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !['add', 'remove'].includes(action)) return false;
  const balance = balances(db, guild).find(entry => entry.user_id === user)?.balance ?? 0;
  if ((action === 'remove' && amount > balance) || !Number.isSafeInteger(balance + amount)) return false;
  db.prepare('INSERT INTO spawner_tax_adjustments (guild_id, user_id, actor_id, amount, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(guild, user, actor, action === 'add' ? amount : -amount, Date.now());
  return true;
}

const amountText = amount => {
  const [scale, suffix] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
    .find(([scale]) => Math.abs(amount) >= scale) ?? [1, ''];
  return '$' + (amount / scale).toLocaleString('en-US', { maximumFractionDigits: 12 }) + suffix;
};
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
const privateReply = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const noPings = { parse: [] };

export function taxHistoryRows(db, guild, user) {
  return db.prepare(`SELECT 'Trade' AS kind, amount, created_at AS date, CAST(trade_id AS TEXT) AS detail
      FROM spawner_tax_entries WHERE guild_id = ? AND user_id = ?
    UNION ALL SELECT CASE WHEN amount > 0 THEN 'Added' ELSE 'Removed' END, amount, created_at, actor_id
      FROM spawner_tax_adjustments WHERE guild_id = ? AND user_id = ?
    UNION ALL SELECT 'Payment ' || status, amount, COALESCE(reviewed_at, created_at), reviewed_by
      FROM spawner_tax_proofs WHERE guild_id = ? AND user_id = ?
    ORDER BY date DESC, kind`).all(guild, user, guild, user, guild, user);
}

function taxHistoryPanel(db, guild, user, owner, requested = 0) {
  const entries = taxHistoryRows(db, guild, user);
  const pages = Math.max(1, Math.ceil(entries.length / 5));
  const page = Math.max(0, Math.min(requested, pages - 1));
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## 💰 Tax History\n<@' + user + '>'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  for (const entry of entries.slice(page * 5, page * 5 + 5)) {
    const detail = entry.detail ? (entry.kind === 'Trade' ? 'Trade #' + entry.detail : 'By <@' + entry.detail + '>') : '';
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**' + entry.kind + '** · ' + (entry.amount === null ? 'Unpriced' : amountText(entry.amount)) +
      (detail ? '\n-# ' + detail : '') + (entry.date ? ' · <t:' + Math.floor(entry.date / 1000) + ':R>' : '')));
  }
  if (!entries.length) panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('No tax history yet.'));
  if (pages > 1) panel.addActionRowComponents(row(
    button('spawner-tax:history:' + owner + ':' + user + ':' + (page - 1), 'Back', ButtonStyle.Secondary, page === 0),
    button('spawner-tax:history:' + owner + ':' + user + ':' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Page ' + (page + 1) + '/' + pages));
  return { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: [panel], allowedMentions: noPings };
}

export function traderProfilePanel(db, guild, user) {
  const trades = db.prepare(`SELECT COUNT(*) AS trades, COALESCE(SUM(quantity), 0) AS quantity
    FROM market_order_posts WHERE guild_id = ? AND kind = 'team' AND status = 'fulfilled'
    AND COALESCE(trade_staff_id, claimed_by) = ?`).get(guild, user);
  const tax = balances(db, guild).find(entry => entry.user_id === user)?.balance ?? 0;
  const ign = db.prepare('SELECT ign FROM spawner_staff_igns WHERE guild_id = ? AND user_id = ?').get(guild, user)?.ign;
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## 📦 Trader Profile\n<@' + user + '>'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**IGN** · ' + (ign ?? 'Not set') + '\n**Completed team trades** · ' + trades.trades.toLocaleString('en-US') +
      '\n**Spawner quantity** · ' + trades.quantity.toLocaleString('en-US') +
      '\n**Outstanding tax** · ' + amountText(Math.max(0, tax))));
  return { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: [panel], allowedMentions: noPings };
}

export function taxBoardPanel(db, guild, requested = 0) {
  const entries = balances(db, guild).filter(entry => entry.balance > 0 || entry.unpriced > 0);
  // Show recent tax-free completions without creating a payable balance.
  const freeTrades = db.prepare(`SELECT user_id, COUNT(*) AS count FROM spawner_tax_entries
    WHERE guild_id = ? AND amount = 0 AND created_at >= ? GROUP BY user_id`).all(guild, Date.now() - 86400000);
  for (const free of freeTrades) {
    const existing = entries.find(entry => entry.user_id === free.user_id);
    if (existing) existing.free = free.count;
    else entries.push({ user_id: free.user_id, balance: 0, tickets: 0, unpriced: 0, free: free.count });
  }
  const pages = Math.max(1, Math.ceil(entries.length / 5));
  const page = Math.max(0, Math.min(requested, pages - 1));
  const total = entries.reduce((sum, entry) => sum + entry.balance, 0);
  const tickets = entries.reduce((sum, entry) => sum + Math.max(0, entry.tickets), 0);
  const display = text => new TextDisplayBuilder().setContent(text);
  const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('## 💰 Tax Board\n**' + entries.length + '** staff · **' + tickets +
      '** taxed tickets · **' + amountText(total) + '** total'))
    .addSeparatorComponents(divider());
  for (const entry of entries.slice(page * 5, page * 5 + 5)) {
    panel.addSectionComponents(new SectionBuilder().addTextDisplayComponents(display(
      '**' + amountText(entry.balance) + '** · <@' + entry.user_id + '>\n-# ' +
      Math.max(0, entry.tickets) + ' taxed ticket' + (entry.tickets === 1 ? '' : 's') +
      (entry.free ? ' · ' + entry.free + ' tax-free completed in 24h' : '') +
      (entry.unpriced ? ' · ' + entry.unpriced + ' awaiting rate review' : '')))
      .setButtonAccessory(button('spawner-tax:paid:' + entry.user_id, entry.balance > 0 ? 'I paid' : 'No tax', ButtonStyle.Success, entry.balance <= 0)));
  }
  if (!entries.length) panel.addTextDisplayComponents(display('No outstanding tax.'));
  panel.addActionRowComponents(row(
    button('spawner-tax:page:' + (page - 1), 'Back', ButtonStyle.Secondary, page === 0),
    button('spawner-tax:page:' + page, 'Page ' + (page + 1) + '/' + pages, ButtonStyle.Secondary, true),
    button('spawner-tax:page:' + (page + 1), 'Next', ButtonStyle.Secondary, page === pages - 1)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}

export async function refreshTaxBoards(client, db, guild) {
  const previous = boardRefreshes.get(guild) ?? Promise.resolve();
  const refresh = previous.catch(() => {}).then(() => refreshTaxBoardsNow(client, db, guild));
  boardRefreshes.set(guild, refresh);
  try { await refresh; } finally { if (boardRefreshes.get(guild) === refresh) boardRefreshes.delete(guild); }
}

async function refreshTaxBoardsNow(client, db, guild) {
  // Reconcile completed trades before rendering, including trades completed before a restart.
  recoverSpawnerTax(db, guild);
  await clearResolvedTaxProofs(client, db, guild);
  for (const board of db.prepare('SELECT * FROM spawner_tax_boards WHERE guild_id = ?').all(guild)) {
    try {
      const channel = await client.channels.fetch(board.channel_id);
      if (!channel || channel.guildId !== guild) continue;
      const message = await channel.messages.fetch(board.message_id);
      const payload = taxBoardPanel(db, guild);
      // Older boards used embeds. Discord requires them to be cleared when converting to V2.
      if (!message.flags?.has?.(MessageFlags.IsComponentsV2)) {
        payload.content = null;
        payload.embeds = [];
      }
      await message.edit(payload);
    } catch (error) {
      if (error.code === 10008 || error.code === 10003) db.prepare('DELETE FROM spawner_tax_boards WHERE message_id = ?').run(board.message_id);
      else console.warn('Could not refresh tax board.', error.code ?? error.message);
    }
  }
}

async function clearResolvedTaxProofs(client, db, guild) {
  const proofs = db.prepare(`SELECT id, channel_id, message_id FROM spawner_tax_proofs
    WHERE guild_id = ? AND status IN ('accepted', 'denied') AND channel_id IS NOT NULL AND message_id IS NOT NULL`).all(guild);
  for (const proof of proofs) {
    try {
      const channel = await client.channels.fetch(proof.channel_id);
      if (!channel || channel.guildId !== guild || !channel.isTextBased()) continue;
      await channel.messages.delete(proof.message_id);
      db.prepare('UPDATE spawner_tax_proofs SET message_id = NULL WHERE id = ?').run(proof.id);
    } catch (error) {
      if (error.code === 10008 || error.code === 10003) {
        db.prepare('UPDATE spawner_tax_proofs SET message_id = NULL WHERE id = ?').run(proof.id);
      } else console.warn('Could not remove resolved tax proof.', error.code ?? error.message);
    }
  }
}

export async function handleSpawnerTaxInteraction(i, db, canPost) {
  if (i.isChatInputCommand() && i.commandName === 'taxremind') {
    if (!i.guildId || !canPost(i.member, i.guildId)) {
      await privateReply(i, 'Only spawner managers or bot admins can send tax reminders.'); return true;
    }
    const all = i.options.getBoolean('all') ?? false;
    const selected = ['member', 'member2', 'member3', 'member4', 'member5']
      .map(name => i.options.getUser(name)?.id).filter(Boolean);
    if ((all && selected.length) || (!all && !selected.length)) {
      await privateReply(i, 'Choose All = True, or select members with All = False.'); return true;
    }
    const owing = new Map(balances(db, i.guildId).filter(entry => entry.balance > 0).map(entry => [entry.user_id, entry.balance]));
    const targets = all ? [...owing.keys()] : [...new Set(selected)];
    const pending = new Set(db.prepare("SELECT user_id FROM spawner_tax_proofs WHERE guild_id = ? AND status = 'pending'")
      .all(i.guildId).map(row => row.user_id));
    const recipients = targets.filter(id => owing.has(id) && !pending.has(id)).map(id => ({ id, amount: owing.get(id) }));
    if (!recipients.length) { await privateReply(i, 'No selected members have outstanding tax without a pending proof.'); return true; }
    const now = Date.now();
    for (const [key, preview] of reminderPreviews) if (preview.expires <= now) reminderPreviews.delete(key);
    const key = randomUUID();
    reminderPreviews.set(key, { guild: i.guildId, owner: i.user.id, recipients, expires: now + 300_000 });
    const lines = recipients.map(r => '<@' + r.id + '> · ' + amountText(r.amount) + ' · ID ' + r.id);
    await i.reply({ content: 'Review these tax reminder recipients before sending (' + recipients.length + ').\n' +
      lines.slice(0, 15).join('\n') + (lines.length > 15 ? '\nFull list attached.' : '') +
      (targets.length > recipients.length ? '\nMembers with no tax or pending proofs were excluded.' : ''),
    flags: MessageFlags.Ephemeral, allowedMentions: noPings,
    ...(lines.length > 15 ? { files: [{ attachment: Buffer.from(lines.join('\n')), name: 'tax-reminder-recipients.txt' }] } : {}),
    components: [row(button('spawner-tax:remind-confirm:' + key, 'Confirm DMs', ButtonStyle.Success),
      button('spawner-tax:remind-cancel:' + key, 'Cancel', ButtonStyle.Secondary))] });
    return true;
  }
  if (i.isChatInputCommand() && ['taxhistory', 'traderprofile'].includes(i.commandName)) {
    if (!i.guildId) { await privateReply(i, 'Use this command in a server.'); return true; }
    const target = i.options.getUser('member') ?? i.user;
    if (target.id !== i.user.id && !canPost(i.member, i.guildId)) {
      await privateReply(i, 'Only spawner managers or bot admins can use this for other members.'); return true;
    }
    if (i.commandName === 'taxhistory') {
      await i.reply(taxHistoryPanel(db, i.guildId, target.id, i.user.id)); return true;
    }
    if (i.commandName === 'traderprofile') {
      await i.reply(traderProfilePanel(db, i.guildId, target.id)); return true;
    }
  }
  if (i.isChatInputCommand() && i.commandName === 'forcetax') {
    if (!i.guildId || !canPost(i.member, i.guildId)) {
      await privateReply(i, 'Only spawner managers or bot admins can adjust tax.'); return true;
    }
    const user = i.options.getUser('member', true);
    const amount = parseTaxAmount(i.options.getString('amount', true));
    const action = i.options.getString('action', true);
    if (!amount || !adjustSpawnerTax(db, i.guildId, user.id, i.user.id, amount, action)) {
      await privateReply(i, 'Enter a valid positive amount. You cannot remove more than the outstanding tax.'); return true;
    }
    await privateReply(i, (action === 'add' ? 'Added ' : 'Removed ') + amountText(amount) + ' ' +
      (action === 'add' ? 'to ' : 'from ') + '<@' + user.id + '>’s tax balance.');
    void refreshTaxBoards(i.client, db, i.guildId);
    return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'taxboard') {
    if (!i.guildId || !canPost(i.member, i.guildId)) {
      await privateReply(i, 'Only spawner managers or bot admins can post the tax board.'); return true;
    }
    recoverSpawnerTax(db, i.guildId);
    await i.reply(taxBoardPanel(db, i.guildId));
    const message = await i.fetchReply();
    db.prepare('INSERT OR IGNORE INTO spawner_tax_boards VALUES (?, ?, ?)').run(i.guildId, i.channelId, message.id);
    return true;
  }
  if (!i.customId?.startsWith('spawner-tax:')) return false;
  if (!i.guildId) { await privateReply(i, 'Use this in the server.'); return true; }
  const [, action, rawId] = i.customId.split(':');
  if (['remind-confirm', 'remind-cancel'].includes(action) && i.isButton()) {
    const preview = reminderPreviews.get(rawId);
    if (!preview || preview.expires <= Date.now() || preview.guild !== i.guildId) {
      await privateReply(i, 'This reminder preview expired. Run /taxremind again.'); return true;
    }
    if (preview.owner !== i.user.id || !canPost(i.member, i.guildId)) {
      await privateReply(i, 'Only the manager who opened this preview can confirm or cancel it.'); return true;
    }
    reminderPreviews.delete(rawId);
    await i.deferUpdate();
    if (action === 'remind-cancel') {
      await i.editReply({ content: 'Tax reminders cancelled.', components: [], attachments: [] }); return true;
    }
    let sent = 0, skipped = 0, failed = 0;
    for (const recipient of preview.recipients) {
      try {
        const member = await i.guild.members.fetch(recipient.id);
        const balance = balances(db, i.guildId).find(entry => entry.user_id === recipient.id)?.balance ?? 0;
        const pending = db.prepare("SELECT id FROM spawner_tax_proofs WHERE guild_id = ? AND user_id = ? AND status = 'pending'")
          .get(i.guildId, recipient.id);
        if (member.id !== recipient.id || member.user.id !== recipient.id || member.guild.id !== i.guildId ||
            member.user.bot || balance !== recipient.amount || balance <= 0 || pending) { skipped++; continue; }
        await member.send({ content: 'Tax reminder from ' + i.guild.name + '\nYou have ' + amountText(balance) +
          ' in outstanding spawner tax. Please submit your payment screenshot using **I paid** on the tax board.',
        allowedMentions: noPings });
        sent++;
      } catch { failed++; }
    }
    await i.editReply({ content: 'Tax reminders sent: ' + sent + ' · Skipped: ' + skipped + ' · Failed: ' + failed +
      ' (DMs closed or member unavailable).', components: [], attachments: [], allowedMentions: noPings });
    return true;
  }
  if (action === 'history' && i.isButton()) {
    const [, , owner, target, requested] = i.customId.split(':');
    if (owner !== i.user.id || (target !== owner && !canPost(i.member, i.guildId))) {
      await privateReply(i, 'You cannot view this tax history.'); return true;
    }
    await i.update(taxHistoryPanel(db, i.guildId, target, owner, Number(requested) || 0)); return true;
  }
  if (action === 'page' && i.isButton()) {
    await i.update(taxBoardPanel(db, i.guildId, Number(rawId) || 0)); return true;
  }
  const balance = () => balances(db, i.guildId).find(b => b.user_id === i.user.id)?.balance ?? 0;
  const pending = () => db.prepare("SELECT id FROM spawner_tax_proofs WHERE guild_id = ? AND user_id = ? AND status = 'pending'").get(i.guildId, i.user.id);
  if (action === 'paid' && i.isButton()) {
    if (rawId && rawId !== i.user.id) {
      await privateReply(i, 'Only the member listed can submit their tax payment proof.'); return true;
    }
    if (pending()) { await privateReply(i, 'Your tax proof is already waiting for review.'); return true; }
    if (balance() <= 0) { await privateReply(i, 'You have no outstanding tax to submit.'); return true; }
    const modal = new ModalBuilder().setCustomId('spawner-tax:upload').setTitle('Submit Tax Payment')
      .addLabelComponents(new LabelBuilder().setLabel('Payment screenshot')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('proof').setRequired(true).setMinValues(1).setMaxValues(1)
          .setFileTypes('image')));
    await i.showModal(modal); return true;
  }
  if (action === 'upload' && i.isModalSubmit()) {
    const file = i.fields.getUploadedFiles('proof', true).first();
    const amount = balance();
    const channelId = db.prepare('SELECT tax_proof_channel FROM market_settings WHERE guild_id = ?').get(i.guildId)?.tax_proof_channel;
    if (!file || !file.contentType?.startsWith('image/') || amount <= 0 || pending() || !channelId) {
      await privateReply(i, 'A screenshot, outstanding balance and configured tax proof channel are required.'); return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const channel = await i.guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isSendable() || channel.guildId !== i.guildId) {
      await i.editReply('The tax proof channel is unavailable.'); return true;
    }
    const ticketCount = Math.max(0, balances(db, i.guildId).find(b => b.user_id === i.user.id)?.tickets ?? 0);
    const result = db.prepare("INSERT OR IGNORE INTO spawner_tax_proofs (guild_id, user_id, amount, ticket_count, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(i.guildId, i.user.id, amount, ticketCount, Date.now());
    if (!result.changes) { await i.editReply('Your tax proof is already waiting for review.'); return true; }
    const id = Number(result.lastInsertRowid);
    try {
      const extension = /\.(png|jpe?g|webp|gif)$/i.exec(file.name ?? '')?.[1]?.toLowerCase() ?? 'png';
      const name = 'tax-proof.' + extension;
      const recipients = [...new Set([i.guild.ownerId, '1475603515509440537', '1269148924518731858', i.user.id])];
      const message = await channel.send({
        content: recipients.map(userId => '<@' + userId + '>').join(' '),
        embeds: [{ color: 0xd4af37, title: 'Tax Payment Proof',
          description: '**Paid by** · <@' + i.user.id + '>\n**Amount** · ' + amountText(amount),
          image: { url: 'attachment://' + name } }],
        files: [{ attachment: file.url, name }],
        components: [row(button('spawner-tax:accept:' + id, 'Accept', ButtonStyle.Success),
          button('spawner-tax:deny:' + id, 'Deny', ButtonStyle.Danger))],
        allowedMentions: { users: recipients, parse: [] },
      });
      db.prepare('UPDATE spawner_tax_proofs SET channel_id = ?, message_id = ? WHERE id = ?').run(channel.id, message.id, id);
      await i.editReply('Your payment proof was sent for review.');
    } catch (error) {
      db.prepare("UPDATE spawner_tax_proofs SET status = 'failed' WHERE id = ?").run(id);
      console.error('Could not send tax proof.', error.code ?? error.message);
      await i.editReply('I could not send your proof. Check the tax proof channel permissions.');
    }
    return true;
  }
  if (['accept', 'deny'].includes(action) && i.isButton()) {
    if (![i.guild.ownerId, '1475603515509440537', '1269148924518731858'].includes(i.user.id)) {
      await privateReply(i, 'Only authorized tax reviewers can review tax proofs.'); return true;
    }
    const proof = db.prepare("SELECT * FROM spawner_tax_proofs WHERE id = ? AND guild_id = ? AND message_id = ? AND status = 'pending'")
      .get(Number(rawId), i.guildId, i.message.id);
    if (!proof) { await privateReply(i, 'This proof has already been reviewed.'); return true; }
    const status = action === 'accept' ? 'accepted' : 'denied';
    const result = db.prepare("UPDATE spawner_tax_proofs SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, i.user.id, Date.now(), proof.id);
    if (!result.changes) { await privateReply(i, 'This proof has already been reviewed.'); return true; }
    await i.deferUpdate();
    await clearResolvedTaxProofs(i.client, db, i.guildId);
    try {
      const user = await i.client.users.fetch(proof.user_id);
      await user.send(status === 'accepted'
        ? 'Your tax removal was accepted. Your submitted balance has been cleared. Keep up the good work and have a nice day!'
        : 'Your tax removal was denied. Please ask the server owner for another review.');
    } catch (error) { console.warn('Could not DM tax proof result.', error.code ?? error.message); }
    if (status === 'accepted') void refreshTaxBoards(i.client, db, i.guildId);
    return true;
  }
  await privateReply(i, 'This tax control is unavailable.'); return true;
}

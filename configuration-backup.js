import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { ChannelType, PermissionFlagsBits } from 'discord.js';

// Only configuration and panel references belong in the Discord backup.
const tables = {
  'activity-roles': ['activity_role_rewards','activity_role_guilds','activity_level_channels','activity_xp_blacklist','activity_voice_channels','activity_log_channels','moderation_log_channels'],
  'admin-role': ['admin_roles','command_denial_channels'],
  applications: ['application_hidden_teams','application_panels','application_questions','application_blacklist_roles','application_required_roles','application_review_dashboards','application_review_settings','application_destinations','application_log_disabled'],
  'channel-controls': ['lock_exempt_roles','protected_members','protected_member_rules'],
  giveaways: ['giveaways','daily_giveaway_settings','quickdrop_giveaway_settings','giveaway_creator_roles','giveaway_sponsor_settings'],
  legit: ['legit_settings','legit_panels'],
  'moderation-commands': ['moderation_allowed_roles','moderation_command_roles'],
  'panel-add': ['saved_panels','panel_overrides','panel_number_ids','panel_messages'],
  'panel-brand': ['cleaned_guilds','red_panels_v1','gold_panels_v1','ticket_centers_v2'],
  'ping-roles': ['ping_role_places','ping_role_latest_panels','ping_role_manager_roles'],
  'server-automod': ['automod_settings','automod_rules'],
  'spawner-market': ['spawner_tag_rules','market_settings','spawner_ticket_categories','market_panels','spawner_stock_editor_channels','spawner_stock_editor_messages','spawners','spawner_staff_igns','stock_inventory','stock_force_adjustments','stock_rounds','stock_schedule','stock_boards','stock_ticket_boards','stock_trade_prompts','spawner_tax_boards','spawner_tax_entries','spawner_tax_proofs','spawner_tax_adjustments',
    'market_orders','market_offers','quick_fulfillment','market_order_posts','spawner_ticket_price_offers',
    'spawner_ticket_activity','spawner_ticket_links','spawner_trade_ratings','spawner_price_audit','spawner_prices','spawner_chart_samples'],
  stickmsg: ['sticky_messages'],
  'staff-strikes': ['staff_settings','staff_log_channels','staff_log_disabled'],
  'ticket-points': ['ticket_settings','ticket_lock_settings','ticket_staff_roles','ticket_primary_staff_roles','ticket_staff_role_slots','ticket_primary_high_staff_roles','ticket_log_channels','ticket_destination_categories','ticket_support_reason_settings'],
  'welcome-goodbye': ['welcome_goodbye_channels'],
};
const topic = 'control-bot:configuration-backup:v1';
// Completed trades and their history are durable records. Keep newer local rows on restore.
const marketHistory = new Set(['market_orders','market_offers','quick_fulfillment','market_order_posts',
  'spawner_ticket_price_offers','spawner_ticket_activity','spawner_ticket_links','spawner_trade_ratings',
  'spawner_price_audit','spawner_prices','spawner_chart_samples','stock_trade_prompts','spawner_tax_entries',
  'spawner_tax_proofs','spawner_tax_adjustments']);
const marker = 'Bot configuration backup v1';
const connections = new Map();
const states = new Map();
const pending = new Map();
const blocked = new Set();
function connection(name, create = false) {
  if (!Object.hasOwn(tables, name)) throw new Error('Unknown configuration database');
  if (connections.has(name)) return connections.get(name);
  const path = fileURLToPath(new URL('./' + name + '.sqlite', import.meta.url));
  if (!create && !existsSync(path)) return null;
  const db = new DatabaseSync(path);
  connections.set(name, db);
  return db;
}
function schema(db, table) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql;
  if (!sql) return null;
  const columns = db.prepare('PRAGMA table_info("' + table + '")').all().map(c => c.name);
  return columns.includes('guild_id') ? { sql, columns } : null;
}
export function configurationSnapshot(guildId) {
  const result = {};
  for (const [name, names] of Object.entries(tables)) {
    const db = connection(name);
    if (!db) continue;
    for (const table of names) {
      const info = schema(db, table);
      if (!info) continue;
      const rows = db.prepare('SELECT * FROM "' + table + '" WHERE guild_id=? ORDER BY rowid').all(guildId);
      result[name + '/' + table] = { ...info, rows };
    }
  }
  const assets = {};
  const panelDb = connection('panel-add');
  if (panelDb && schema(panelDb, 'saved_panels')) {
    for (const table of ['panel_assets', 'panel_asset_images']) {
      const sql = panelDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql;
      if (!sql) continue;
      const rows = panelDb.prepare('SELECT a.* FROM "' + table + '" a JOIN saved_panels p ON p.id=a.panel_id WHERE p.guild_id=?').all(guildId);
      assets[table] = { sql, rows: rows.map(row => ({ ...row, data: Buffer.from(row.data).toString('base64') })) };
    }
  }
  const stockChecks = {};
  const marketDb = connection('spawner-market');
  if (marketDb && schema(marketDb, 'stock_rounds')) {
    for (const table of ['stock_drafts', 'stock_submissions', 'stock_target_checks']) {
      const sql = marketDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql;
      if (!sql) continue;
      const rows = marketDb.prepare('SELECT s.* FROM "' + table + '" s JOIN stock_rounds r ON r.id=s.round_id WHERE r.guild_id=? ORDER BY s.rowid').all(guildId);
      stockChecks[table] = { sql, rows };
    }
  }
  const giveawayData = {};
  const giveawayDb = connection('giveaways');
  if (result['giveaways/giveaways']) {
    for (const table of ['giveaway_entries','giveaway_claims']) {
      giveawayData[table] = giveawayDb.prepare('SELECT e.* FROM ' + table +
        ' e JOIN giveaways g ON g.message_id=e.message_id WHERE g.guild_id=? ORDER BY e.rowid').all(guildId);
    }
  }
  return { version: 1, guildId, tables: result, assets, stockChecks, giveawayData };
}
export function restoreConfigurationSnapshot(guildId, snapshot) {
  if (snapshot?.version !== 1 || snapshot.guildId !== guildId || !snapshot.tables) throw new Error('Invalid configuration backup');
  for (const [key, entry] of Object.entries(snapshot.tables)) {
    const [name, table, extra] = key.split('/');
    if (extra || !tables[name]?.includes(table) || !Array.isArray(entry.rows) ||
        !Array.isArray(entry.columns) || !entry.columns.includes('guild_id') ||
        !entry.columns.every(c => /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(c)) ||
        !new RegExp('^CREATE TABLE (?:IF NOT EXISTS )?["`]?'+table+'["`]?\\s*\\(', 'i').test(entry.sql) ||
        entry.rows.some(row => row.guild_id !== guildId)) throw new Error('Invalid backup table');
  }
  for (const name of Object.keys(tables)) {
    const entries = Object.entries(snapshot.tables).filter(([key]) => key.startsWith(name + '/'));
    if (!entries.length) continue;
    const db = connection(name, true);
    db.exec('BEGIN IMMEDIATE');
    if (name === 'spawner-market' && snapshot.stockChecks && schema(db, 'stock_rounds')) {
      for (const table of ['stock_drafts', 'stock_submissions', 'stock_target_checks']) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
          db.prepare('DELETE FROM "' + table + '" WHERE round_id IN (SELECT id FROM stock_rounds WHERE guild_id=?)').run(guildId);
      }
    }
    if (name === 'panel-add' && snapshot.assets && schema(db, 'saved_panels')) {
      for (const table of ['panel_assets', 'panel_asset_images']) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
          db.exec('DELETE FROM "' + table + '" WHERE panel_id IN (SELECT id FROM saved_panels WHERE guild_id=' + "'" + guildId.replace(/'/g, "''") + "')");
      }
    }
    try {
      for (const [key, entry] of entries) {
        const table = key.split('/')[1];
        if (!schema(db, table)) db.exec(entry.sql);
        const existing = schema(db, table);
        const columns = entry.columns.filter(c => existing.columns.includes(c));
        const merge = name === 'spawner-market' && marketHistory.has(table);
        if (table === 'giveaways') {
          if (!snapshot.giveawayData) throw new Error('Missing giveaway data');
          for (const child of ['giveaway_entries','giveaway_claims'])
            db.prepare('DELETE FROM ' + child + ' WHERE message_id IN (SELECT message_id FROM giveaways WHERE guild_id=?)').run(guildId);
        }
        if (!merge) db.prepare('DELETE FROM "' + table + '" WHERE guild_id=?').run(guildId);
        const insert = db.prepare('INSERT ' + (merge ? 'OR IGNORE ' : '') + 'INTO "' + table + '" (' + columns.map(c => '"' + c + '"').join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')');
        for (const row of entry.rows) insert.run(...columns.map(c => row[c] ?? null));
      }
      if (name === 'giveaways' && snapshot.tables['giveaways/giveaways']) {
        const ids = new Set(snapshot.tables['giveaways/giveaways'].rows.map(row => row.message_id));
        for (const child of ['giveaway_entries','giveaway_claims']) {
          const columns = child === 'giveaway_entries' ? ['message_id','user_id','joined_at'] : ['message_id','user_id','claimed_at','ticket_id'];
          const insert = db.prepare('INSERT INTO ' + child + ' (' + columns.join(',') + ') VALUES (' + columns.map(()=>'?').join(',') + ')');
          for (const row of snapshot.giveawayData[child]) {
            if (!ids.has(row.message_id)) throw new Error('Invalid giveaway owner');
            insert.run(...columns.map(c=>row[c] ?? null));
          }
        }
      }
      if (name === 'panel-add' && snapshot.assets) {
        for (const table of ['panel_assets', 'panel_asset_images']) {
          const asset = snapshot.assets[table];
          if (!asset) continue;
          if (!new RegExp('^CREATE TABLE (?:IF NOT EXISTS )?["` ]?' + table + '["` ]?\\s*\\(', 'i').test(asset.sql) || !Array.isArray(asset.rows))
            throw new Error('Invalid panel asset backup');
          if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) db.exec(asset.sql);
          const columns = db.prepare('PRAGMA table_info("' + table + '")').all().map(c => c.name);
          const insert = db.prepare('INSERT OR REPLACE INTO "' + table + '" (' + columns.map(c => '"' + c + '"').join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')');
          for (const row of asset.rows) {
            if (!db.prepare('SELECT 1 FROM saved_panels WHERE id=? AND guild_id=?').get(row.panel_id, guildId)) throw new Error('Invalid panel asset owner');
            insert.run(...columns.map(c => c === 'data' ? Buffer.from(row.data, 'base64') : row[c] ?? null));
          }
        }
      }
      if (name === 'spawner-market' && snapshot.stockChecks) {
        for (const table of ['stock_drafts', 'stock_submissions', 'stock_target_checks']) {
          const check = snapshot.stockChecks[table];
          if (!check) continue;
          if (!new RegExp('^CREATE TABLE (?:IF NOT EXISTS )?["` ]?' + table + '["` ]?\\s*\\(', 'i').test(check.sql) || !Array.isArray(check.rows))
            throw new Error('Invalid stock check backup');
          if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) db.exec(check.sql);
          const columns = db.prepare('PRAGMA table_info("' + table + '")').all().map(c => c.name);
          const insert = db.prepare('INSERT INTO "' + table + '" (' + columns.map(c => '"' + c + '"').join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')');
          for (const row of check.rows) {
            if (!db.prepare('SELECT 1 FROM stock_rounds WHERE id=? AND guild_id=?').get(row.round_id, guildId)) throw new Error('Invalid stock check owner');
            insert.run(...columns.map(c => c === 'edited_at' ? (row[c] ?? 0) : (row[c] ?? null)));
          }
        }
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}
function digest(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
async function storage(guild, create) {
  if (states.has(guild.id)) return states.get(guild.id);
  const channels = await guild.channels.fetch();
  let channel = channels.find(c => c?.type === ChannelType.GuildText && c.topic === topic);
  if (!channel && create) channel = await guild.channels.create({
    name: 'bot-configuration-backups', type: ChannelType.GuildText, topic,
    permissionOverwrites: [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
      { id: guild.ownerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] },
    ],
  });
  if (!channel) return null;
  const messages = await channel.messages.fetch({ limit: 100 });
  const message = messages.find(m => m.author.id === guild.client.user.id && m.content === marker);
  const state = { channel, message: message ?? null, hash: null };
  states.set(guild.id, state);
  return state;
}
export async function restoreConfiguration(guild) {
  blocked.add(guild.id);
  const state = await storage(guild, false);
  if (!state?.message) { blocked.delete(guild.id); return false; }
  const attachment = state.message.attachments.find(a => a.name === 'configuration.json.gz');
  if (!attachment) throw new Error('Configuration backup attachment missing');
  const response = await fetch(attachment.url);
  if (!response.ok) throw new Error('Configuration backup download failed: ' + response.status);
  const snapshot = JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8'));
  restoreConfigurationSnapshot(guild.id, snapshot);
  state.hash = digest(configurationSnapshot(guild.id));
  blocked.delete(guild.id);
  return true;
}
export async function saveConfiguration(guild) {
  if (blocked.has(guild.id)) throw new Error('Backup restoration failed; refusing to overwrite the backup.');
  const previous = pending.get(guild.id) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    const snapshot = configurationSnapshot(guild.id);
    const hash = digest(snapshot);
    const state = await storage(guild, true);
    if (state.hash === hash) return;
    const file = { attachment: gzipSync(Buffer.from(JSON.stringify(snapshot))), name: 'configuration.json.gz' };
    const options = { content: marker, files: [file], allowedMentions: { parse: [] } };
    state.message = state.message
      ? await state.message.edit({ ...options, attachments: [] })
      : await state.channel.send(options);
    state.hash = hash;
  });
  pending.set(guild.id, write);
  try { await write; } finally { if (pending.get(guild.id) === write) pending.delete(guild.id); }
}
export function startConfigurationBackups(guild) {
  const timer = setInterval(() => {
    void saveConfiguration(guild).catch(error => console.error('Configuration backup failed. Check Manage Channels and backup channel permissions.', error.code ?? error.message));
  }, 30000);
  timer.unref();
  return timer;
}




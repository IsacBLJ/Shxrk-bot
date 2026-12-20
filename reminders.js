import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { parseShortDuration, scheduleAt } from './time-utils.js';

const db = new DatabaseSync(fileURLToPath(new URL('./reminders.sqlite', import.meta.url)));
db.exec('CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, guild_id TEXT, channel_id TEXT, text TEXT NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT \'pending\')');
const timers = new Map();
const maxDuration = 365 * 86_400_000;

export const remindCommand = new SlashCommandBuilder().setName('remind').setDescription('Manage personal reminders.')
  .addSubcommand(s => s.setName('set').setDescription('Set a reminder delivered by DM.')
    .addStringOption(o => o.setName('time').setDescription('When, e.g. 10m, 2h, 1d, 1w').setRequired(true).setMaxLength(12))
    .addStringOption(o => o.setName('message').setDescription('What to remind you about').setRequired(true).setMaxLength(1000)))
  .addSubcommand(s => s.setName('list').setDescription('List your pending reminders.'))
  .addSubcommand(s => s.setName('cancel').setDescription('Cancel one of your reminders.')
    .addIntegerOption(o => o.setName('id').setDescription('Reminder ID from /remind list').setRequired(true).setMinValue(1)));

function arm(client, row) {
  timers.get(row.id)?.();
  timers.set(row.id, scheduleAt(row.due_at, () => {
    timers.delete(row.id);
    void deliver(client, row.id);
  }));
}

async function deliver(client, id) {
  const row = db.prepare("SELECT * FROM reminders WHERE id = ? AND status = 'pending'").get(id);
  if (!row) return;
  const claimed = db.prepare("UPDATE reminders SET status = 'sending' WHERE id = ? AND status = 'pending'").run(id);
  if (!claimed.changes) return;
  try {
    const user = await client.users.fetch(row.user_id);
    const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37).setTitle('⏰ Reminder')
      .setDescription(row.text).setTimestamp(row.due_at));
    await user.send({ embeds: [embed], allowedMentions: { parse: [] } });
    db.prepare("UPDATE reminders SET status = 'sent' WHERE id = ?").run(id);
  } catch (error) {
    db.prepare("UPDATE reminders SET status = 'failed' WHERE id = ?").run(id);
    console.error('Could not deliver a reminder DM.', error.code ?? error.message ?? '');
  }
}

export function restoreReminders(client) {
  db.prepare("UPDATE reminders SET status = 'pending' WHERE status = 'sending'").run();
  const rows = db.prepare("SELECT * FROM reminders WHERE status = 'pending'").all();
  for (const row of rows) arm(client, row);
  return rows.length;
}

export async function handleRemindInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'remind') return false;
  const action = interaction.options.getSubcommand();
  const userId = interaction.user.id;
  const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (action === 'set') {
    const duration = parseShortDuration(interaction.options.getString('time', true), maxDuration);
    const text = interaction.options.getString('message', true).trim();
    if (!duration || !text) {
      await reply('Use a time like `10m`, `2h`, `1d`, or `1w` (maximum 365 days) and enter a message.');
      return true;
    }
    const pending = db.prepare("SELECT COUNT(*) AS count FROM reminders WHERE user_id = ? AND status = 'pending'").get(userId).count;
    if (pending >= 25) { await reply('You can have up to 25 pending reminders.'); return true; }
    const due = Date.now() + duration;
    const result = db.prepare('INSERT INTO reminders (user_id, guild_id, channel_id, text, due_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, interaction.guildId ?? null, interaction.channelId ?? null, text, due);
    arm(interaction.client, { id: Number(result.lastInsertRowid), due_at: due });
    await reply('Reminder #' + result.lastInsertRowid + ' set for <t:' + Math.floor(due / 1000) + ':R>. I’ll DM you.');
  } else if (action === 'list') {
    const rows = db.prepare("SELECT id, text, due_at, status FROM reminders WHERE user_id = ? AND status IN ('pending', 'failed') ORDER BY due_at LIMIT 25").all(userId);
    await reply(rows.length ? rows.map(r => '#' + r.id + ' · ' + (r.status === 'failed' ? 'DM failed' : '<t:' + Math.floor(r.due_at / 1000) + ':R>') + ' · ' + r.text.slice(0, 60)).join('\n').slice(0, 2000) : 'You have no pending reminders.');
  } else if (action === 'cancel') {
    const id = interaction.options.getInteger('id', true);
    const result = db.prepare("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')").run(id, userId);
    if (result.changes) { timers.get(id)?.(); timers.delete(id); }
    await reply(result.changes ? 'Reminder cancelled.' : 'That reminder was not found.');
  }
  return true;
}

import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { parseShortDuration, scheduleAt } from './time-utils.js';

const db = new DatabaseSync(fileURLToPath(new URL('./polls.sqlite', import.meta.url)));
db.exec(`
  CREATE TABLE IF NOT EXISTS polls (
    message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    creator_id TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL,
    ends_at INTEGER NOT NULL, ended INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS poll_votes (
    message_id TEXT NOT NULL, user_id TEXT NOT NULL, choice INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
`);

export const pollCommand = new SlashCommandBuilder().setName('poll').setDescription('Create and manage polls.')
  .addSubcommand(sub => {
    sub.setName('create').setDescription('Post a public poll.')
      .addStringOption(o => o.setName('question').setDescription('Poll question').setRequired(true).setMaxLength(200));
    for (let n = 1; n <= 10; n++) sub.addStringOption(o => o.setName(`option${n}`)
      .setDescription(`Answer option ${n}`).setRequired(n <= 2).setMaxLength(80));
    return sub.addStringOption(o => o.setName('duration').setDescription('Voting time, e.g. 30m, 24h, 7d (default 24h)').setMaxLength(12));
  })
  .addSubcommand(sub => sub.setName('end').setDescription('End a poll early.')
    .addStringOption(o => o.setName('message_id').setDescription('Poll message ID').setRequired(true)));

const timers = new Map();
const queues = new Map();
const maxDuration = 30 * 86_400_000;
const getPoll = id => db.prepare('SELECT * FROM polls WHERE message_id = ?').get(id);

function serialized(id, fn) {
  const task = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(id, task);
  void task.finally(() => { if (queues.get(id) === task) queues.delete(id); }).catch(() => {});
  return task;
}

function pollView(poll) {
  const options = JSON.parse(poll.options);
  const votes = db.prepare('SELECT choice, COUNT(*) AS count FROM poll_votes WHERE message_id = ? GROUP BY choice').all(poll.message_id);
  const counts = new Map(votes.map(row => [row.choice, row.count]));
  const total = votes.reduce((sum, row) => sum + row.count, 0);
  const lines = options.map((option, index) => {
    const count = counts.get(index) ?? 0;
    const percent = total ? Math.round(count / total * 100) : 0;
    const filled = Math.round(percent / 10);
    const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
    return `**${index + 1}. ${option}**\n${bar}  **${percent}%** · ${count} vote${count === 1 ? '' : 's'}`;
  });
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle(`📊 ${poll.question}`)
    .setDescription(`${lines.join('\n\n')}\n\n**Votes:** ${total}\n**${poll.ended ? 'Ended' : 'Ends'}:** <t:${Math.floor(poll.ends_at / 1000)}:R>\n**Created by:** <@${poll.creator_id}>`));
  const buttons = options.map((label, index) => new ButtonBuilder()
    .setCustomId(`poll:vote:${poll.message_id}:${index}`)
    .setLabel(`${index + 1}. ${label}`.slice(0, 80)).setStyle(ButtonStyle.Primary).setDisabled(Boolean(poll.ended)));
  const rows = [];
  for (let index = 0; index < buttons.length; index += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(index, index + 5)));
  }
  return { embeds: [embed], components: rows, allowedMentions: { parse: [] } };
}

async function updatePoll(client, poll) {
  const channel = await client.channels.fetch(poll.channel_id);
  if (!channel?.messages) return;
  const message = await channel.messages.fetch(poll.message_id);
  await message.edit(pollView(poll));
}

async function endPoll(client, id) {
  return serialized(id, async () => {
    const poll = getPoll(id);
    if (!poll || poll.ended) return;
    db.prepare('UPDATE polls SET ended = 1, ends_at = ? WHERE message_id = ?').run(Math.min(Date.now(), poll.ends_at), id);
    timers.get(id)?.();
    timers.delete(id);
    await updatePoll(client, getPoll(id));
  });
}

function armPoll(client, poll) {
  timers.get(poll.message_id)?.();
  timers.set(poll.message_id, scheduleAt(poll.ends_at, () => {
    void endPoll(client, poll.message_id).catch(error => console.error('Could not end poll.', error.code ?? error.message));
  }));
}

export function restorePolls(client) {
  const rows = db.prepare('SELECT * FROM polls WHERE ended = 0').all();
  for (const poll of rows) {
    armPoll(client, poll);
    if (poll.ends_at > Date.now()) void updatePoll(client, poll).catch(error =>
      console.error('Could not refresh poll.', error.code ?? error.message));
  }
  return rows.length;
}

export async function handlePollInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'poll') {
    if (!interaction.guildId || !interaction.channel?.isSendable()) {
      await interaction.reply({ content: 'Use polls in a server text channel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.options.getSubcommand() === 'end') {
      const poll = getPoll(interaction.options.getString('message_id', true));
      if (!poll || poll.guild_id !== interaction.guildId || poll.ended) {
        await interaction.reply({ content: 'That active poll was not found.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await endPoll(interaction.client, poll.message_id);
      await interaction.editReply('Poll ended.');
      return true;
    }
    const question = interaction.options.getString('question', true).trim();
    const options = Array.from({ length: 10 }, (_, n) => interaction.options.getString(`option${n + 1}`)?.trim()).filter(Boolean);
    const duration = parseShortDuration(interaction.options.getString('duration') ?? '24h', maxDuration);
    if (!question || options.length < 2 || new Set(options.map(s => s.toLowerCase())).size !== options.length || !duration) {
      await interaction.reply({ content: 'Use a question, at least two unique options, and a duration up to 30 days (e.g. 2h).', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const poll = { message_id: '', guild_id: interaction.guildId, channel_id: interaction.channelId,
      creator_id: interaction.user.id, question, options: JSON.stringify(options), ends_at: Date.now() + duration, ended: 0 };
    // The message ID is needed for the voting control.
    const message = await interaction.channel.send({ ...pollView(poll), components: [] });
    poll.message_id = message.id;
    db.prepare('INSERT INTO polls (message_id, guild_id, channel_id, creator_id, question, options, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(poll.message_id, poll.guild_id, poll.channel_id, poll.creator_id, question, poll.options, poll.ends_at);
    armPoll(interaction.client, poll);
    await message.edit(pollView(poll));
    await interaction.editReply('Poll posted.');
    return true;
  }
  if ((interaction.isButton() || interaction.isStringSelectMenu()) && interaction.customId.startsWith('poll:vote:')) {
    const [id, buttonChoice] = interaction.customId.slice('poll:vote:'.length).split(':');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await serialized(id, async () => {
      const poll = getPoll(id);
      if (!poll || poll.guild_id !== interaction.guildId || poll.ended || poll.ends_at <= Date.now()) return 'This poll has ended.';
      const choice = Number(buttonChoice ?? interaction.values?.[0]);
      if (!Number.isInteger(choice) || choice < 0 || choice >= JSON.parse(poll.options).length) return 'Invalid vote.';
      db.prepare('INSERT OR REPLACE INTO poll_votes (message_id, user_id, choice) VALUES (?, ?, ?)').run(id, interaction.user.id, choice);
      await updatePoll(interaction.client, poll);
      return 'Your vote was saved.';
    });
    await interaction.editReply(result);
    return true;
  }
  return false;
}

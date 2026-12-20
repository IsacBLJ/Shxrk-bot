import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';

const db = new DatabaseSync(fileURLToPath(new URL('./stickmsg.sqlite', import.meta.url)));
db.exec(`CREATE TABLE IF NOT EXISTS sticky_messages (
  channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, content TEXT NOT NULL,
  embeds TEXT NOT NULL, files TEXT NOT NULL, message_id TEXT
)`);

export const stickmsgCommands = [
  new SlashCommandBuilder().setName('stickmsg').setDescription('Keep a message at the bottom of this channel.')
    .addStringOption(o => o.setName('message').setDescription('Message to stick').setRequired(true).setMaxLength(2000)),
  new SlashCommandBuilder().setName('stickremove').setDescription('Stop the sticky message in this channel.'),
];

const getSticky = id => db.prepare('SELECT * FROM sticky_messages WHERE channel_id = ?').get(id);
const timers = new Map(), queues = new Map(), posting = new Set();
function queue(id, work) {
  const task = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(id, task);
  void task.finally(() => { if (queues.get(id) === task) queues.delete(id); }).catch(() => {});
  return task;
}

function payload(row) {
  return {
    content: row.content || undefined,
    embeds: JSON.parse(row.embeds).map(data => new EmbedBuilder(data)),
    files: JSON.parse(row.files).map(file => new AttachmentBuilder(Buffer.from(file.data, 'base64'), { name: file.name })),
    allowedMentions: { parse: [], repliedUser: false },
  };
}

async function removePrevious(channel, id) {
  if (!id) return;
  try {
    const old = await channel.messages.fetch(id);
    if (old.author.id === channel.client.user.id) await old.delete();
  } catch (error) {
    if (error.code !== 10008) throw error;
  }
}

async function repost(channel) {
  const row = getSticky(channel.id);
  if (!row) return;
  await removePrevious(channel, row.message_id);
  db.prepare('UPDATE sticky_messages SET message_id = NULL WHERE channel_id = ?').run(channel.id);
  await sendSticky(channel, row);
}

async function sendSticky(channel, row) {
  posting.add(channel.id);
  try {
    const message = await channel.send(payload(row));
    db.prepare('UPDATE sticky_messages SET message_id = ? WHERE channel_id = ?').run(message.id, channel.id);
  } finally { posting.delete(channel.id); }
}

// Coalesce bursts while keeping the newest sticky below the latest activity.
export function handleStickyActivity(message) {
  if (!message.guildId || !message.channel?.isSendable()) return;
  const row = getSticky(message.channelId);
  if (!row || (message.author.id === message.client.user?.id && (message.id === row.message_id || posting.has(message.channelId)))) return;
  clearTimeout(timers.get(message.channelId));
  const timer = setTimeout(() => {
    timers.delete(message.channelId);
    void queue(message.channelId, () => repost(message.channel))
      .catch(error => console.error('Could not refresh sticky message.', error.code ?? error.message));
  }, 750);
  timer.unref?.();
  timers.set(message.channelId, timer);
}

async function fromReply(message) {
  const ref = await message.fetchReference();
  if (ref.channelId !== message.channelId) throw new Error('Reply to a message in this channel.');
  const files = [];
  let total = 0;
  for (const attachment of ref.attachments.values()) {
    total += attachment.size;
    if (total > 8 * 1024 * 1024) throw new Error('The replied attachments must total 8 MB or less.');
    const response = await fetch(attachment.url);
    if (!response.ok) throw new Error('Could not copy the replied attachment.');
    const data = Buffer.from(await response.arrayBuffer());
    files.push({ name: attachment.name || 'attachment', data: data.toString('base64') });
  }
  const embeds = ref.embeds.filter(e => e.data?.type === 'rich' || !e.data?.type).map(e => {
    const { title, description, url, color, fields, footer, image, thumbnail, author, timestamp } = e.toJSON();
    return { title, description, url, color, fields, footer, image, thumbnail, author, timestamp };
  });
  if (!ref.content && !files.length && !embeds.length) throw new Error('That message has no text, attachments, or embeds to copy.');
  return { content: ref.content || '', embeds, files };
}

async function setSticky(channel, data) {
  clearTimeout(timers.get(channel.id));
  timers.delete(channel.id);
  return queue(channel.id, async () => {
    const previous = getSticky(channel.id);
    if (previous) await removePrevious(channel, previous.message_id);
    db.prepare(`INSERT OR REPLACE INTO sticky_messages
      (channel_id, guild_id, content, embeds, files, message_id) VALUES (?, ?, ?, ?, ?, NULL)`)
      .run(channel.id, channel.guildId, data.content, JSON.stringify(data.embeds), JSON.stringify(data.files));
    await sendSticky(channel, getSticky(channel.id));
  });
}

async function stopSticky(channel) {
  clearTimeout(timers.get(channel.id));
  timers.delete(channel.id);
  return queue(channel.id, async () => {
    const previous = getSticky(channel.id);
    if (!previous) return false;
    await removePrevious(channel, previous.message_id);
    db.prepare('DELETE FROM sticky_messages WHERE channel_id = ?').run(channel.id);
    return true;
  });
}

export async function handleStickyInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !['stickmsg', 'stickremove'].includes(interaction.commandName)) return false;
  if (!interaction.guildId || !interaction.channel?.isSendable()) {
    await interaction.reply({ content: 'Use this in a server text channel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (interaction.commandName === 'stickremove') {
    const removed = await stopSticky(interaction.channel);
    await interaction.editReply(removed ? 'Sticky message removed.' : 'There is no sticky message in this channel.');
  } else {
    const content = interaction.options.getString('message', true).trim();
    if (!content) { await interaction.editReply('Enter a message to stick.'); return true; }
    await setSticky(interaction.channel, { content, embeds: [], files: [] });
    await interaction.editReply('Sticky message set in this channel.');
  }
  return true;
}

export async function handleStickyPrefix(message) {
  const match = /^!(stickmsg|stickremove)(?:\s+([\s\S]*))?$/i.exec(message.content.trim());
  if (!match || !message.guildId) return false;
  try {
    if (match[1].toLowerCase() === 'stickremove') {
      const removed = await stopSticky(message.channel);
      await message.reply({ content: removed ? 'Sticky message removed.' : 'There is no sticky message in this channel.',
        allowedMentions: { parse: [], repliedUser: false } });
    } else {
      const data = match[2]?.trim() ? { content: match[2].trim().slice(0, 2000), embeds: [], files: [] }
        : message.reference ? await fromReply(message) : null;
      if (!data) throw new Error('Reply to a message with !stickmsg, or use !stickmsg your message.');
      await setSticky(message.channel, data);
    }
  } catch (error) {
    await message.reply({ content: error.message || 'Could not set the sticky message.', allowedMentions: { parse: [], repliedUser: false } });
  }
  return true;
}

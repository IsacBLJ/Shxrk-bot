import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';

const db = new DatabaseSync(fileURLToPath(new URL('./stickmsg.sqlite', import.meta.url)));
export const closeStickyStore = () => db.close();
db.exec(`CREATE TABLE IF NOT EXISTS sticky_messages (
  channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, content TEXT NOT NULL,
  embeds TEXT NOT NULL, files TEXT NOT NULL, message_id TEXT
)`);
for (const [column, definition] of [
  ['components', "TEXT NOT NULL DEFAULT '[]'"], ['components_v2', 'INTEGER NOT NULL DEFAULT 0'], ['source_id', 'TEXT'],
]) {
  if (!db.prepare('PRAGMA table_info(sticky_messages)').all().some(c => c.name === column))
    db.exec('ALTER TABLE sticky_messages ADD COLUMN ' + column + ' ' + definition);
}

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
  const components = JSON.parse(row.components || '[]');
  return {
    ...(row.components_v2 ? { flags: MessageFlags.IsComponentsV2 } : {
      content: row.content || undefined,
      embeds: JSON.parse(row.embeds).map(data => new EmbedBuilder(data)),
    }),
    ...(components.length ? { components } : {}),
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
  let row = getSticky(channel.id);
  if (!row) return;
  if (row.source_id) {
    try {
      const source = await channel.messages.fetch(row.source_id);
      const parts = messageParts(source);
      db.prepare('UPDATE sticky_messages SET content = ?, embeds = ?, components = ?, components_v2 = ? WHERE channel_id = ?')
        .run(parts.content, JSON.stringify(parts.embeds), JSON.stringify(parts.components), parts.componentsV2, channel.id);
      row = getSticky(channel.id);
    } catch (error) { if (error.code !== 10008) console.warn('Could not refresh sticky panel source.', error.code ?? error.message); }
  }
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

function messageParts(ref) {
  const components = ref.components.map(c => c.toJSON());
  const attachments = [...ref.attachments.values()];
  const clean = value => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key, child]) => !(key === 'id' && typeof child === 'number') &&
      !['proxy_url', 'width', 'height', 'content_type'].includes(key))
      .map(([key, child]) => {
        if (key === 'url' && typeof child === 'string') {
          const file = attachments.find(a => a.url === child || a.proxyURL === child);
          if (file) return [key, 'attachment://' + file.name];
        }
        return [key, clean(child)];
      }));
  };
  const embeds = ref.embeds.filter(e => e.data?.type === 'rich' || !e.data?.type).map(e => {
    const { title, description, url, color, fields, footer, image, thumbnail, author, timestamp } = e.toJSON();
    return { title, description, url, color, fields, footer, image, thumbnail, author, timestamp };
  });
  return { content: ref.content || '', embeds, components: clean(components),
    componentsV2: Number(ref.flags?.has(MessageFlags.IsComponentsV2) ?? false) };
}

// Message-bound controls keep using the original panel's identity after a sticky repost.
export function routeStickyPanelInteraction(interaction) {
  if (!interaction.guildId || !interaction.channelId || !interaction.message?.id) return interaction;
  const row = getSticky(interaction.channelId);
  if (!row?.source_id || row.guild_id !== interaction.guildId || row.message_id !== interaction.message.id) return interaction;
  const message = new Proxy(interaction.message, {
    get(target, key) {
      if (key === 'id') return row.source_id;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(interaction, {
    get(target, key) {
      if (key === 'message') return message;
      if (key === 'update') return async options => {
        const result = await target.update(options);
        try {
          const source = await target.channel.messages.fetch(row.source_id);
          await source.edit(options);
        } catch (error) { console.warn('Could not sync sticky panel source.', error.code ?? error.message); }
        return result;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function fromReply(message) {
  const ref = await message.fetchReference();
  if (ref.channelId !== message.channelId) throw new Error('Reply to a message in this channel.');
  const parts = messageParts(ref);
  const interactive = JSON.stringify(parts.components).includes('"custom_id"');
  const own = ref.author.id === message.client.user.id;
  if (interactive && !own) throw new Error('Interactive panels must be from this bot so their buttons can work.');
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
  if (!parts.content && !files.length && !parts.embeds.length && !parts.components.length)
    throw new Error('That message has no text, attachments, or panel to copy.');
  return { ...parts, files, sourceId: own && interactive ? ref.id : null };
}

async function setSticky(channel, data) {
  clearTimeout(timers.get(channel.id));
  timers.delete(channel.id);
  return queue(channel.id, async () => {
    const previous = getSticky(channel.id);
    if (previous) await removePrevious(channel, previous.message_id);
    db.prepare(`INSERT OR REPLACE INTO sticky_messages
      (channel_id, guild_id, content, embeds, files, message_id, components, components_v2, source_id)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
      .run(channel.id, channel.guildId, data.content, JSON.stringify(data.embeds), JSON.stringify(data.files),
        JSON.stringify(data.components ?? []), data.componentsV2 ?? 0, data.sourceId ?? null);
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

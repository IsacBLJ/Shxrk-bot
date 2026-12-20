import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';

const db = new DatabaseSync(fileURLToPath(new URL('./afk.sqlite', import.meta.url)));
db.exec(`
  CREATE TABLE IF NOT EXISTS afk_status (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS afk_returns (
    token TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, reason TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS afk_nicknames (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, original_nick TEXT, afk_nick TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
`);

export const afkCommand = new SlashCommandBuilder().setName('afk').setDescription('Set your AFK status.')
  .addStringOption(option => option.setName('reason').setDescription('Optional AFK reason').setMaxLength(200));

export function getAfk(guildId, userId) {
  return db.prepare('SELECT reason FROM afk_status WHERE guild_id = ? AND user_id = ?').get(guildId, userId)?.reason ?? null;
}

export function setAfk(guildId, userId, reason = '') {
  const clean = reason.trim().slice(0, 200) || 'AFK';
  db.prepare('INSERT OR REPLACE INTO afk_status (guild_id, user_id, reason) VALUES (?, ?, ?)')
    .run(guildId, userId, clean);
  return clean;
}

async function setAfkNickname(member) {
  if (!member?.guild || typeof member.setNickname !== 'function') return;
  const guildId = member.guild.id, userId = member.id;
  if (db.prepare('SELECT 1 FROM afk_nicknames WHERE guild_id = ? AND user_id = ?').get(guildId, userId)) return;
  const prefix = '( AFK ) ';
  const nickname = prefix + member.displayName.slice(0, 32 - prefix.length);
  db.prepare('INSERT OR REPLACE INTO afk_nicknames VALUES (?, ?, ?, ?)').run(guildId, userId, member.nickname ?? null, nickname);
  try { await member.setNickname(nickname, 'Member went AFK'); }
  catch (error) {
    db.prepare('DELETE FROM afk_nicknames WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
    console.warn('Could not set AFK nickname.', error.code ?? error.message);
  }
}

async function interactionMember(interaction) {
  if (typeof interaction.member?.setNickname === 'function') return interaction.member;
  return interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
}

async function restoreAfkNickname(guildId, userId, member) {
  const saved = db.prepare('SELECT * FROM afk_nicknames WHERE guild_id = ? AND user_id = ?').get(guildId, userId);
  if (!saved || typeof member?.setNickname !== 'function') return;
  try {
    // Preserve a nickname the member or a moderator changed while AFK.
    if (member.nickname === saved.afk_nick) await member.setNickname(saved.original_nick, 'Member returned from AFK');
    db.prepare('DELETE FROM afk_nicknames WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
  } catch (error) { console.warn('Could not restore AFK nickname.', error.code ?? error.message); }
}

function returnButton(guildId, userId, reason) {
  const token = randomUUID();
  db.prepare('INSERT INTO afk_returns (token, guild_id, user_id, reason) VALUES (?, ?, ?, ?)')
    .run(token, guildId, userId, reason);
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`afk:return:${token}`)
    .setLabel('Go afk again').setStyle(ButtonStyle.Secondary));
}

const noPings = { parse: [], repliedUser: false };
const safeAfkReason = reason => reason.replace(/[\r\n]+/g, ' ');

function afkPanel(description, reason = null) {
  const safeReason = reason ? safeAfkReason(reason) : null;
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setDescription(`${description}${safeReason ? `\n-# Reason: ${safeReason}` : ''}`));
  return embed;
}

function afkMessage(description, reason = null) {
  return { embeds: [afkPanel(description, reason)], allowedMentions: noPings };
}

export async function handleAfkInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'afk') {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'Use /afk in a server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const reason = setAfk(interaction.guildId, interaction.user.id, interaction.options.getString('reason') ?? '');
    await interaction.reply(afkMessage(`💤 <@${interaction.user.id}> is now AFK.`, reason));
    await setAfkNickname(await interactionMember(interaction));
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith('afk:return:')) {
    const token = interaction.customId.slice('afk:return:'.length);
    const saved = db.prepare('SELECT * FROM afk_returns WHERE token = ?').get(token);
    if (!saved || saved.user_id !== interaction.user.id) {
      await interaction.reply({ content: 'This AFK button is unavailable to you.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (getAfk(saved.guild_id, saved.user_id) !== null) {
      await interaction.reply({ content: 'You are already AFK.', flags: MessageFlags.Ephemeral });
      return true;
    }
    setAfk(saved.guild_id, saved.user_id, saved.reason);
    db.prepare('DELETE FROM afk_returns WHERE token = ?').run(token);
    await interaction.reply({ ...afkMessage(`💤 <@${saved.user_id}> is AFK again.`, saved.reason), flags: MessageFlags.Ephemeral });
    await setAfkNickname(await interactionMember(interaction));
    return true;
  }
  return false;
}

async function clearAfk(guildId, user, channel, member) {
  const reason = getAfk(guildId, user.id);
  if (reason === null) return;
  db.prepare('DELETE FROM afk_status WHERE guild_id = ? AND user_id = ?').run(guildId, user.id);
  const components = [returnButton(guildId, user.id, reason)];
  const payload = { ...afkMessage(`✅ <@${user.id}> is not AFK anymore.`), components };
  void Promise.allSettled([
    ...(channel ? [channel.send(payload)] : []),
    user.send(payload),
  ]);
  await restoreAfkNickname(guildId, user.id, member);
}

export async function handleAfkMessage(message, contentEnabled = true) {
  if (!message.guildId || message.author.bot || message.webhookId || message.system) return false;
  if (contentEnabled) {
    const command = /^!afk(?:\s+([\s\S]*))?$/i.exec(message.content.trim());
    if (command) {
      const reason = setAfk(message.guildId, message.author.id, command[1] ?? '');
      await message.reply(afkMessage(`💤 <@${message.author.id}> is now AFK.`, reason));
      await setAfkNickname(message.member);
      return true;
    }
  }
  await clearAfk(message.guildId, message.author, message.channel, message.member);
  const mentionedIds = new Set(message.mentions?.users?.keys() ?? []);
  // Discord may omit the resolved user collection on partial message data.
  for (const match of (message.content ?? '').matchAll(/<@!?(\d+)>/g)) mentionedIds.add(match[1]);
  const notices = [];
  for (const id of mentionedIds) {
    if (id === message.author.id || message.mentions?.users?.get(id)?.bot) continue;
    const reason = getAfk(message.guildId, id);
    if (reason !== null) notices.push(`💤 <@${id}> is AFK.\n-# Reason: ${safeAfkReason(reason)}`);
  }
  if (notices.length) await message.reply(afkMessage(notices.join('\n\n').slice(0, 4096)));
  return false;
}

export async function handleAfkVoice(oldState, newState) {
  if (oldState.channelId || !newState.channelId || !newState.member || newState.member.user.bot) return;
  const channel = newState.channel?.isSendable() ? newState.channel : null;
  await clearAfk(newState.guild.id, newState.member.user, channel, newState.member);
}

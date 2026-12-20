import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';

let database;

function settingsDatabase() {
  if (!database) {
    database = new DatabaseSync(fileURLToPath(new URL('./welcome-goodbye.sqlite', import.meta.url)));
    database.exec(`CREATE TABLE IF NOT EXISTS welcome_goodbye_channels (
      guild_id TEXT PRIMARY KEY,
      welcome_channel_id TEXT,
      goodbye_channel_id TEXT
    );`);
  }
  return database;
}

export const configureWelcomeGoodbye = new SlashCommandBuilder()
  .setName('configurewg')
  .setDescription('Set up welcome and goodbye messages.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export const configureWb = new SlashCommandBuilder()
  .setName('configurewb')
  .setDescription('Set up welcome and goodbye messages.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

function getChannels(guildId) {
  return settingsDatabase().prepare(`SELECT welcome_channel_id, goodbye_channel_id
    FROM welcome_goodbye_channels WHERE guild_id = ?`).get(guildId) ?? {
    welcome_channel_id: null,
    goodbye_channel_id: null,
  };
}

function setChannel(guildId, kind, channelId) {
  const column = kind === 'welcome' ? 'welcome_channel_id' : 'goodbye_channel_id';
  settingsDatabase().prepare(`INSERT INTO welcome_goodbye_channels (guild_id, ${column}) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET ${column} = excluded.${column}`)
    .run(guildId, channelId);
}

function setupEmbed(guild) {
  const channels = getChannels(guild.id);
  const welcome = channels.welcome_channel_id ? `<#${channels.welcome_channel_id}>` : '*Not set*';
  const goodbye = channels.goodbye_channel_id ? `<#${channels.goodbye_channel_id}>` : '*Not set*';
  return new EmbedBuilder().setColor(0xd4af37)
    .setTitle('Welcome & Goodbye Setup')
    .setDescription(`Choose where each message should go. You can select the same channel for both.\n\n**Welcome channel**\n${welcome}\n\n**Goodbye channel**\n${goodbye}`);
}

function setupComponents(ownerId) {
  const welcomeSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`wg:welcome:${ownerId}`)
    .setPlaceholder('Choose welcome channel')
    .addChannelTypes(ChannelType.GuildText);
  const goodbyeSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`wg:goodbye:${ownerId}`)
    .setPlaceholder('Choose goodbye channel')
    .addChannelTypes(ChannelType.GuildText);
  const clearButtons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wg:clear-welcome:${ownerId}`).setLabel('Clear welcome').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`wg:clear-goodbye:${ownerId}`).setLabel('Clear goodbye').setStyle(ButtonStyle.Secondary),
  );
  return [
    new ActionRowBuilder().addComponents(welcomeSelect),
    new ActionRowBuilder().addComponents(goodbyeSelect),
    clearButtons,
  ];
}

export async function postWelcomeGoodbyeSetup(interaction) {
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to configure welcome and goodbye messages.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({
    embeds: [setupEmbed(interaction.guild)],
    components: setupComponents(interaction.user.id),
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

export async function handleWelcomeGoodbyeInteraction(interaction) {
  const isChannelSelect = interaction.isChannelSelectMenu() && interaction.customId.startsWith('wg:');
  const isClearButton = interaction.isButton() && interaction.customId.startsWith('wg:clear-');
  if (!isChannelSelect && !isClearButton) return false;

  const [namespace, action, ownerId] = interaction.customId.split(':');
  if (namespace !== 'wg' || !interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this setup panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to change these channels.', flags: MessageFlags.Ephemeral });
    return true;
  }

  if (isChannelSelect) {
    if (!['welcome', 'goodbye'].includes(action)) return false;
    const channel = interaction.guild.channels.cache.get(interaction.values[0]);
    if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== interaction.guildId) {
      await interaction.reply({ content: 'Choose a text channel from this server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const botMember = interaction.guild.members.me;
    if (!botMember || !channel.permissionsFor(botMember)?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) {
      await interaction.reply({ content: 'I need View Channel, Send Messages, and Embed Links in that channel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    setChannel(interaction.guildId, action, channel.id);
  } else {
    const kind = action === 'clear-welcome' ? 'welcome' : 'goodbye';
    setChannel(interaction.guildId, kind, null);
  }

  await interaction.update({
    embeds: [setupEmbed(interaction.guild)],
    components: setupComponents(ownerId),
    allowedMentions: { parse: [] },
  });
  return true;
}

async function sendMemberEvent(member, kind) {
  const guildId = member.guild.id;
  const settings = getChannels(guildId);
  const channelId = kind === 'welcome' ? settings.welcome_channel_id : settings.goodbye_channel_id;
  if (!channelId) return false;
  const channel = member.client.channels.cache.get(channelId) ?? await member.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isSendable?.() || channel.type !== ChannelType.GuildText || channel.guildId !== guildId) {
    console.error(`The configured ${kind} channel ${channelId} is unavailable for server ${guildId}.`);
    return false;
  }
  const displayName = member.displayName ?? member.user.globalName ?? member.user.username;
  const avatar = member.user.displayAvatarURL({
    extension: member.user.avatar?.startsWith('a_') ? 'gif' : 'png',
    size: 64,
  });
  const embed = kind === 'welcome'
    ? new EmbedBuilder().setColor(0xd4af37)
      .setTitle('Welcome!')
      .setDescription(`Welcome to **${member.guild.name}**, <@${member.id}>! You are member **#${member.guild.memberCount}**.`)
      .setThumbnail(avatar)
      .setTimestamp()
    : new EmbedBuilder().setColor(0xd4af37)
      .setTitle('Goodbye')
      .setDescription(`**${displayName}** has left **${member.guild.name}**. We are now **${member.guild.memberCount}** members.`)
      .setThumbnail(avatar)
      .setTimestamp();
  await channel.send({ embeds: [brandedPanelEmbed(embed)], allowedMentions: { parse: [] } });
  return true;
}

export function sendWelcomeMessage(member) {
  return sendMemberEvent(member, 'welcome');
}

export function sendGoodbyeMessage(member) {
  return sendMemberEvent(member, 'goodbye');
}

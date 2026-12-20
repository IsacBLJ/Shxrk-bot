import { DatabaseSync } from 'node:sqlite';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, RoleSelectMenuBuilder, SlashCommandBuilder } from 'discord.js';

let database;
const pickerPrefix = 'admin-role:set:';
export const alwaysAllowedUserId = '842450561278148648';

function db() {
  if (!database) {
    database = new DatabaseSync('admin-role.sqlite');
    database.exec('CREATE TABLE IF NOT EXISTS admin_roles (guild_id TEXT PRIMARY KEY, role_id TEXT NOT NULL)');
    database.exec('CREATE TABLE IF NOT EXISTS command_denial_channels (guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL)');
  }
  return database;
}

export function getCommandDenialChannel(guildId) {
  return db().prepare('SELECT channel_id FROM command_denial_channels WHERE guild_id = ?').get(guildId)?.channel_id ?? null;
}

export function setCommandDenialChannel(guildId, channelId) {
  if (!channelId) db().prepare('DELETE FROM command_denial_channels WHERE guild_id = ?').run(guildId);
  else db().prepare(`INSERT INTO command_denial_channels (guild_id, channel_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id`).run(guildId, channelId);
}

export async function denyCommandAccess(context) {
  const isSlash = context.isChatInputCommand?.();
  const text = 'U dont have permission to use this please ask a Admin to give u permission.';
  const commandName = isSlash ? context.commandName : context.content?.trim().match(/^[!?][a-z]+/i)?.[0];
  const subcommand = isSlash ? context.options?.getSubcommand(false)
    : context.content?.trim().match(/^[!?][a-z]+\s+(set|remove|add|create|end|reroll|on|off)\b/i)?.[1];
  const command = `${isSlash ? '/' : ''}${commandName ?? 'Unknown'}${subcommand ? ` ${subcommand}` : ''}`;
  if (isSlash) await context.reply({ content: text, flags: MessageFlags.Ephemeral });
  else await context.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } });
  const channelId = context.guildId && getCommandDenialChannel(context.guildId);
  if (!channelId) return;
  try {
    const channel = await context.guild?.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.isSendable()) throw new Error('Log channel unavailable');
    const user = isSlash ? context.user : context.author;
    const embed = new EmbedBuilder().setColor(0xd4af37).setTitle('Command permission denied')
      .setDescription(`**User**\n<@${user.id}> (${user.id})\n\n**Command**\n\`${command}\`\n\n**Channel**\n<#${context.channelId}>`)
      .setTimestamp();
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Could not send command permission log.', error.code ?? error.message ?? '');
  }
}

export function getAdminRoleId(guildId) {
  return db().prepare('SELECT role_id FROM admin_roles WHERE guild_id = ?').get(guildId)?.role_id ?? null;
}

export function hasBotAdminRole(member, guildId = member?.guild?.id) {
  if (!member || !guildId) return false;
  if (member.id === alwaysAllowedUserId) return true;
  const roleId = getAdminRoleId(guildId);
  return Boolean(roleId && member.roles?.cache?.has(roleId));
}

export async function hasBotPermission(member, guildId, permission) {
  return Boolean(member?.permissions?.has(permission) || hasBotAdminRole(member, guildId));
}

export function grantBotAdminBypass(member, guildId, context = null) {
  if (!hasBotAdminRole(member, guildId)) return false;
  const memberProxy = new Proxy(member, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== 'permissions' || !value || typeof value.has !== 'function') return value;
      return new Proxy(value, {
        get(permissions, permissionProperty) {
          if (permissionProperty === 'has') return () => true;
          return Reflect.get(permissions, permissionProperty, permissions);
        },
      });
    },
  });
  try {
    if (context && 'memberPermissions' in context) {
      Object.defineProperty(context, 'memberPermissions', {
        configurable: true,
        value: { has: () => true },
      });
    }
    if (context && 'member' in context) {
      Object.defineProperty(context, 'member', { configurable: true, value: memberProxy });
    }
  } catch (error) {
    console.error('Could not apply the bot admin-role permission view.', error.message ?? error);
    return false;
  }
  return true;
}

export function adminRoleCommand() {
  return new SlashCommandBuilder().setName('adminrole').setDescription('Choose the role that can manage all bot features.');
}

export function adminRolePanel(guild, ownerId) {
  const currentId = getAdminRoleId(guild.id);
  const currentRole = currentId ? guild.roles.cache.get(currentId) : null;
  const logChannelId = getCommandDenialChannel(guild.id);
  const logPicker = new ChannelSelectMenuBuilder().setCustomId(`admin-role:log:${ownerId}`)
    .setPlaceholder('Choose command permission log channel').setChannelTypes(ChannelType.GuildText);
  if (logChannelId && guild.channels.cache.has(logChannelId)) logPicker.setDefaultChannels(logChannelId);
  return {
    content: `**Bot admin role:** ${currentRole ? `<@&${currentRole.id}>` : '*Not set*'}\nMembers with this role can use all bot features.\n\n**Permission log channel:** ${logChannelId ? `<#${logChannelId}>` : '*Not set*'}`,
    components: [new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId(`${pickerPrefix}${ownerId}`).setPlaceholder('Choose the bot admin role').setMinValues(1).setMaxValues(1),
    ), new ActionRowBuilder().addComponents(logPicker), new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`admin-role:clear-log:${ownerId}`).setLabel('Clear log channel')
        .setStyle(ButtonStyle.Secondary).setDisabled(!logChannelId),
    )], allowedMentions: { parse: [] },
  };
}

function canConfigureAdminRole(interaction) {
  if (!interaction.guild) return false;
  return hasBotAdminRole(interaction.member, interaction.guildId) ||
    (!getAdminRoleId(interaction.guildId) && Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)));
}

export async function handleAdminRoleInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'adminrole') {
    if (!canConfigureAdminRole(interaction)) {
      await denyCommandAccess(interaction);
      return true;
    }
    await interaction.reply({ ...adminRolePanel(interaction.guild, interaction.user.id), flags: MessageFlags.Ephemeral });
    return true;
  }
  if ((interaction.isChannelSelectMenu() && interaction.customId.startsWith('admin-role:log:')) ||
      (interaction.isButton() && interaction.customId.startsWith('admin-role:clear-log:'))) {
    const ownerId = interaction.customId.split(':').at(-1);
    if (interaction.user.id !== ownerId || !canConfigureAdminRole(interaction)) {
      await interaction.reply({ content: 'Only the authorized person who opened this setup can change the log channel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton()) {
      db().prepare('DELETE FROM command_denial_channels WHERE guild_id = ?').run(interaction.guildId);
    } else {
      const channel = interaction.guild.channels.cache.get(interaction.values[0]);
      const bot = interaction.guild.members.me;
      if (!channel || channel.type !== ChannelType.GuildText || !bot || !channel.permissionsFor(bot)?.has([
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
      ])) {
        await interaction.reply({ content: 'Choose a text channel where I can view, send messages, and embed links.', flags: MessageFlags.Ephemeral });
        return true;
      }
      db().prepare(`INSERT INTO command_denial_channels (guild_id, channel_id) VALUES (?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id`).run(interaction.guildId, channel.id);
    }
    await interaction.update(adminRolePanel(interaction.guild, ownerId));
    return true;
  }
  if (!interaction.isRoleSelectMenu() || !interaction.customId.startsWith(pickerPrefix)) return false;
  const ownerId = interaction.customId.slice(pickerPrefix.length);
  if (interaction.user.id !== ownerId || !canConfigureAdminRole(interaction)) {
    await interaction.reply({ content: 'Only the authorized person who opened this setup can change the bot admin role.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const role = interaction.guild.roles.cache.get(interaction.values[0]);
  if (!role || role.id === interaction.guild.id || role.managed) {
    await interaction.reply({ content: 'Choose a regular server role.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const previousRole = getAdminRoleId(interaction.guild.id);
  db().prepare(`INSERT INTO admin_roles (guild_id, role_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(interaction.guild.id, role.id);
  await interaction.update(adminRolePanel(interaction.guild, ownerId));
  const { syncBotAdminTicketAccess } = await import('./tickets.js');
  void syncBotAdminTicketAccess(interaction.guild, previousRole)
    .catch(error => console.warn('Could not sync bot admin ticket access.', error.code ?? error.message));
  return true;
}

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, EmbedBuilder,
  MessageFlags, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { getActivityLogChannel, setActivityLogChannel, getModerationLogChannel, setModerationLogChannel } from './activity-roles.js';
import { getCommandDenialChannel, setCommandDenialChannel, hasBotAdminRole } from './admin-role.js';
import { getApplicationDestinations, isApplicationLogDisabled, setApplicationDestination } from './application-review-ui.js';
import { getTicketLogChannels, getTicketPrimaryHighStaffRole, setTicketLogChannel } from './ticket-points.js';
import { getSpawnerLogChannel, setSpawnerLogChannel } from './spawner-market.js';
import { logChannelId, setStaffLogChannel } from './staff.js';
import { logModerationEvent } from './moderation-logs.js';
import { formatActivityIdentity } from './activity-logs.js';

export const configureLogsCommand = new SlashCommandBuilder().setName('configurelogs')
  .setDescription('Configure log channels for all bot systems.');

const entries = [
  ['moderation', 'Moderation', 'Bans, kicks, timeouts, message edits/deletions, and server changes.'],
  ['permissions', 'Command permissions', 'Who tried a command without permission and which command they used.'],
  ['tickets', 'Ticket logs', 'Ticket opens, closes, claims, renames, member changes, and transcripts.'],
  ['reports', 'Report / high-staff logs', 'Private report tickets, staff ratings, and sensitive ticket events.'],
  ['applications', 'Application logs', 'Application submissions, review decisions, and application tickets.'],
  ['trade', 'Spawner trade logs', 'Spawner trade and order activity.'],
  ['price', 'Spawner price logs', 'Price changes, including who changed the price and the old and new values.'],
  ['tax', 'Spawner tax proofs', 'Tax payment screenshots submitted for owner review.'],
  ['activity', 'Activity logs', 'Ping-role panel changes and members receiving or removing ping roles.'],
];
const known = key => entries.some(([id]) => id === key);
const noClear = ['tickets', 'reports', 'applications'];
const groups = [
  ['server', 'Server', ['moderation', 'permissions', 'activity']],
  ['tickets', 'Tickets', ['tickets', 'reports']],
  ['applications', 'Applications', ['applications']],
  ['spawner', 'Spawner', ['trade', 'price', 'tax']],
];
const groupFor = key => groups.find(([, , keys]) => keys.includes(key)) ?? groups[0];
export function getConfiguredLog(guild, key) {
  if (key === 'moderation') return getModerationLogChannel(guild);
  if (key === 'permissions') return getCommandDenialChannel(guild);
  if (key === 'tickets' || key === 'reports') return getTicketLogChannels(guild)[key === 'tickets' ? 'general_channel_id' : 'report_channel_id'];
  if (key === 'applications') return getApplicationDestinations(guild).log_channel_id;
  if (['trade', 'price', 'tax'].includes(key)) return getSpawnerLogChannel(guild, key);
  if (['promo', 'demo', 'strike', 'clearstaff'].includes(key)) return logChannelId(guild, key) ?? null;
  if (key === 'activity') return getActivityLogChannel(guild);
  return null;
}
export function saveConfiguredLog(guild, key, channel) {
  if (!known(key)) throw new Error('Unknown log type.');
  if (key === 'moderation') return setModerationLogChannel(guild, channel);
  if (key === 'permissions') return setCommandDenialChannel(guild, channel);
  if (key === 'tickets' || key === 'reports') {
    if (!channel) throw new Error('Choose a channel for ticket logs.');
    return setTicketLogChannel(guild, key === 'tickets' ? 'general' : 'report', channel);
  }
  if (key === 'applications') return setApplicationDestination(guild, 'logs', channel);
  if (['trade', 'price', 'tax'].includes(key)) return setSpawnerLogChannel(guild, key, channel);
  if (['promo', 'demo', 'strike', 'clearstaff'].includes(key)) return setStaffLogChannel(guild, key, channel);
  if (key === 'activity') return setActivityLogChannel(guild, channel);
}

export function resetAllLogChannels(guild) {
  for (const [key] of entries) {
    if (key === 'tickets' || key === 'reports') {
      setTicketLogChannel(guild, key === 'tickets' ? 'general' : 'report', null);
    } else saveConfiguredLog(guild, key, null);
  }
  for (const key of ['promo', 'demo', 'strike', 'clearstaff']) setStaffLogChannel(guild, key, null);
}

export function logConfigurationPanel(guildId, owner, selected = 'moderation', notice = '', guild = null) {
  if (!known(selected)) selected = 'moderation';
  const current = getConfiguredLog(guildId, selected);
  const [group, , keys] = groupFor(selected);
  const listing = entries.filter(([key]) => keys.includes(key)).map(([key, name, description]) => {
    const channel = getConfiguredLog(guildId, key);
    return `${key === selected ? '▸ ' : ''}**${name}** · ${channel ? `<#${channel}>` : '*Not set*'}\n-# ${description}`;
  }).join('\n\n');
  const picker = new StringSelectMenuBuilder().setCustomId(`logs-config:type:${owner}`)
    .setPlaceholder('Choose a log type').addOptions(entries.filter(([key]) => keys.includes(key)).map(([value, name, description]) => ({
      value, label: name, description, default: value === selected,
    })));
  const channel = new ChannelSelectMenuBuilder().setCustomId(`logs-config:channel:${owner}:${selected}`)
    .setPlaceholder('Choose a text channel').setChannelTypes(ChannelType.GuildText);
  if (current && guild?.channels.cache.has(current)) channel.setDefaultChannels(current);
  const tabs = new ActionRowBuilder().addComponents(groups.map(([id, name]) => new ButtonBuilder()
    .setCustomId(`logs-config:group:${owner}:${id}`).setLabel(name)
    .setStyle(id === group ? ButtonStyle.Success : ButtonStyle.Secondary)));
  const components = [tabs, new ActionRowBuilder().addComponents(picker), new ActionRowBuilder().addComponents(channel)];
  if (selected === 'applications') {
    const categoryId = getApplicationDestinations(guildId).staff_category_id;
    const category = new ChannelSelectMenuBuilder().setCustomId(`logs-config:staff-category:${owner}:applications`)
      .setPlaceholder('Staff application ticket category').setChannelTypes(ChannelType.GuildCategory);
    if (categoryId && guild?.channels.cache.has(categoryId)) category.setDefaultChannels(categoryId);
    components.push(new ActionRowBuilder().addComponents(category));
  }
  if (!noClear.includes(selected)) {
    components.push(new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`logs-config:clear:${owner}:${selected}`).setLabel('Clear channel')
      .setStyle(ButtonStyle.Secondary).setDisabled(!current)));
  }
  return { embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle('Log Configuration')
    .setDescription(`Choose a section, then select a log and its channel.\n\n${listing}` +
      (selected === 'price' && !current ? '\nUses the trade log channel when unset.' : '') +
      (selected === 'applications' ? `\n\n**Staff ticket category** · ${getApplicationDestinations(guildId).staff_category_id ? `<#${getApplicationDestinations(guildId).staff_category_id}>` : '*Uses builder category*'}\n-# New Staff application tickets are created here.` : '') +
      (selected === 'applications' && !current && !isApplicationLogDisabled(guildId) ? '\nUses the existing default application destination when unset.' : '') +
      (notice ? `\n\n${notice}` : ''))],
    components, allowedMentions: { parse: [] } };
}

export function validateLogChannel(guild, channel, key) {
  if (!channel || channel.guildId !== guild.id || channel.type !== ChannelType.GuildText) return 'Choose a text channel in this server.';
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  if (['tickets', 'reports', 'applications', 'strike'].includes(key)) needed.push(PermissionFlagsBits.AttachFiles);
  if (!guild.members.me || !channel.permissionsFor(guild.members.me)?.has(needed)) {
    return 'I need View Channel, Send Messages and Embed Links, plus Attach Files for ticket and application logs.';
  }
  if (key === 'moderation' && !guild.members.me.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    return 'I need View Audit Log before moderation logging can be enabled.';
  }
  if (['tickets', 'reports', 'applications', 'strike', 'tax'].includes(key) &&
      channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
    return 'Choose a private channel hidden from @everyone.';
  }
  if (key === 'reports') {
    const role = guild.roles.cache.get(getTicketPrimaryHighStaffRole(guild.id));
    if (!role || !channel.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) {
      return 'Give the Primary High Staff Role View Channel access to this channel first.';
    }
  }
  return null;
}

export async function handleConfigureLogs(interaction) {
  const command = interaction.isChatInputCommand() && interaction.commandName === 'configurelogs';
  if (!command && !interaction.customId?.startsWith('logs-config:')) return false;
  if (!interaction.guild || !hasBotAdminRole(interaction.member, interaction.guildId)) {
    await interaction.reply({ content: 'U dont have permission to use this please ask a Admin to give u permission.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (command) {
    await interaction.reply({ ...logConfigurationPanel(interaction.guildId, interaction.user.id, 'moderation', '', interaction.guild), flags: MessageFlags.Ephemeral });
    return true;
  }
  const [, action, owner, key] = interaction.customId.split(':');
  if (action === 'group' && owner === interaction.user.id && interaction.isButton()) {
    const group = groups.find(([id]) => id === key);
    if (group) await interaction.update(logConfigurationPanel(interaction.guildId, owner, group[2][0], '', interaction.guild));
    else await interaction.reply({ content: 'Open /configurelogs again.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (owner !== interaction.user.id || (action !== 'type' && !known(key))) {
    await interaction.reply({ content: 'Open /configurelogs again.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'type' && interaction.isStringSelectMenu() && known(interaction.values[0])) {
    await interaction.update(logConfigurationPanel(interaction.guildId, owner, interaction.values[0], '', interaction.guild));
    return true;
  }
  if (action === 'staff-category' && key === 'applications' && interaction.isChannelSelectMenu()) {
    const category = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
    if (category?.type !== ChannelType.GuildCategory || !interaction.guild.members.me ||
        !category.permissionsFor(interaction.guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels])) {
      await interaction.reply({ content: 'Choose a category where I have View Channel and Manage Channels.', flags: MessageFlags.Ephemeral });
      return true;
    }
    setApplicationDestination(interaction.guildId, 'staff-category', category.id);
    await interaction.update(logConfigurationPanel(interaction.guildId, owner, key, 'Staff ticket category saved.', interaction.guild));
    return true;
  }
  if (action === 'channel' && interaction.isChannelSelectMenu()) {
    const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
    const error = validateLogChannel(interaction.guild, channel, key);
    if (error) {
      await interaction.reply({ content: error, flags: MessageFlags.Ephemeral });
      return true;
    }
    saveConfiguredLog(interaction.guildId, key, channel.id);
    await interaction.update(logConfigurationPanel(interaction.guildId, owner, key, 'Channel saved.', interaction.guild));
    if (key === 'moderation') await logModerationEvent(interaction.client, interaction.guildId, {
      title: 'Moderation log destination set', actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId, details: `Destination: <#${channel.id}>`,
    });
    return true;
  }
  if (action === 'clear' && interaction.isButton() && !noClear.includes(key)) {
    const previous = getConfiguredLog(interaction.guildId, key);
    saveConfiguredLog(interaction.guildId, key, null);
    await interaction.update(logConfigurationPanel(interaction.guildId, owner, key, 'Channel cleared.', interaction.guild));
    if (key === 'moderation' && previous) await logModerationEvent(interaction.client, interaction.guildId, {
      title: 'Moderation log destination cleared', actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId, details: 'Moderation and message logging disabled.',
    }, previous);
    return true;
  }
  return true;
}

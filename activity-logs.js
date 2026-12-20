import { ChannelType, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { getActivityLogChannel } from './activity-roles.js';

export function formatActivityIdentity(subject) {
  if (typeof subject === 'string') return subject;
  const user = subject?.user ?? subject;
  if (!user?.id) return 'Automated activity';
  const name = subject?.displayName ?? user.globalName ?? user.username ?? user.tag ?? 'Unknown';
  return `${name} (${user.id})`;
}

export function activityLogEmbed({ title, actor, member, channelId, details }) {
  const fields = [];
  if (actor) fields.push({ name: 'Actor', value: String(actor).slice(0, 1024) });
  if (member) fields.push({ name: 'Member', value: String(member).slice(0, 1024) });
  if (channelId) fields.push({ name: 'Channel', value: `<#${channelId}>` });
  if (details) fields.push({ name: 'Details', value: String(details).slice(0, 1024) });
  if (!fields.length) fields.push({ name: 'Details', value: 'No additional details.' });
  return new EmbedBuilder().setColor(0xd4af37).setTitle(String(title).slice(0, 256))
    .setTimestamp().addFields(fields);
}

export async function sendLogEmbed(client, guildId, event, destinationId, embedBuilder, logType) {
  if (!destinationId) return false;
  try {
    const channel = client.channels.cache.get(destinationId) ?? await client.channels.fetch(destinationId);
    if (!channel?.isSendable?.() || channel.type !== ChannelType.GuildText || channel.guildId !== guildId) {
      console.error(`Configured ${logType} log channel ${destinationId} is missing, from another server, or not sendable.`);
      return false;
    }
    const botMember = client.guilds.cache.get(guildId)?.members.me;
    if (!botMember || !channel.permissionsFor(botMember)?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) {
      console.error(`The bot cannot send ${logType} logs to channel ${destinationId}.`);
      return false;
    }
    await channel.send({
      embeds: [embedBuilder(event)],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (error) {
    console.error(`Could not send ${logType} log event "${event.title}".`, error.code ?? error.message ?? '');
    return false;
  }
}

export function logActivityEvent(client, guildId, event, destinationOverride = null) {
  return sendLogEmbed(
    client,
    guildId,
    event,
    destinationOverride ?? getActivityLogChannel(guildId),
    activityLogEmbed,
    'activity',
  );
}

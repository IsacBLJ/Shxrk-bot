import {
  EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';
import { logModerationEvent } from './moderation-logs.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { canUseBotCommand } from './command-access.js';
import { getTicketPrimaryStaffRole } from './ticket-points.js';
import { getLegitBanRole, removeLegitCrossVotesForMember } from './legit.js';
import { applySoftban, getSoftbanSnapshot, removeSoftban } from './softban.js';
import { recordPunishment } from './member-records.js';

const moderatorRolePicker = 'moderation-config:roles:';

function isConfigAdmin(member, guildId) {
  return Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild) || hasBotAdminRole(member, guildId));
}

function isModerator(member, guildId, command, nativePermission) {
  return Boolean(canUseBotCommand(member, guildId, command));
}

function configPanel(guild, ownerId, notice = '') {
  const staffRole = getTicketPrimaryStaffRole(guild.id);
  const embed = new EmbedBuilder().setColor(0xd4af37).setTitle('Moderation Command Access')
    .setDescription(`**Ban, unban and kick**\nBot admin role\n\n**Timeout and timeout removal**\nBot admin role or ${staffRole ? `<@&${staffRole}>` : '*Primary Staff Role not set*'}\n\nSet the Primary Staff Role in \`/configurestaffrole\`.${notice ? `\n\n${notice}` : ''}`);
  return { embeds: [embed], components: [],
    allowedMentions: { parse: [] } };
}

export const configureModerationCommand = new SlashCommandBuilder()
  .setName('configuremoderation')
  .setDescription('View moderation access based on the configured bot roles.')
  .setDefaultMemberPermissions(null);

export const moderationSlashCommands = [
  new SlashCommandBuilder().setName('purge').setDescription('Delete recent messages in this channel.')
    .setDefaultMemberPermissions(null)
    .addSubcommand(sub => sub.setName('msg').setDescription('Delete the last number of messages.')
      .addIntegerOption(o => o.setName('amount').setDescription('Number of messages to delete (1–1000)')
        .setRequired(true).setMinValue(1).setMaxValue(1000))),
  new SlashCommandBuilder().setName('ban').setDescription('Ban a member from this server.')
    .setDefaultMemberPermissions(null)
    .addUserOption((option) => option.setName('member').setDescription('Member to ban').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Optional reason').setRequired(false).setMaxLength(900)),
  new SlashCommandBuilder().setName('unban').setDescription('Unban a user by ID.')
    .setDefaultMemberPermissions(null)
    .addStringOption((option) => option.setName('user_id').setDescription('Discord user ID').setRequired(true).setMinLength(17).setMaxLength(20)),
  new SlashCommandBuilder().setName('softban').setDescription('Give a member the ban role and remove their other roles.')
    .setDefaultMemberPermissions(null)
    .addUserOption((option) => option.setName('member').setDescription('Member to softban'))
    .addStringOption((option) => option.setName('user_id').setDescription('Discord user ID, if not selecting a member').setMinLength(17).setMaxLength(20))
    .addStringOption((option) => option.setName('reason').setDescription('Optional reason').setMaxLength(900)),
  new SlashCommandBuilder().setName('unsoftban').setDescription('Remove the ban role from a member.')
    .setDefaultMemberPermissions(null)
    .addUserOption((option) => option.setName('member').setDescription('Member to unsoftban').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Optional reason').setMaxLength(900)),
  new SlashCommandBuilder().setName('timeout').setDescription('Timeout or remove a member timeout.')
    .setDefaultMemberPermissions(null)
    .addSubcommand((subcommand) => subcommand.setName('set').setDescription('Timeout a member.')
      .addUserOption((option) => option.setName('member').setDescription('Member to timeout').setRequired(true))
      .addStringOption((option) => option.setName('duration').setDescription('For example: 30s, 15m, 2h, or 1d').setRequired(true).setMaxLength(20))
      .addStringOption((option) => option.setName('reason').setDescription('Optional reason').setRequired(false).setMaxLength(900)))
    .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove a member timeout.')
      .addUserOption((option) => option.setName('member').setDescription('Member to untimeout').setRequired(true))),
  new SlashCommandBuilder().setName('kick').setDescription('Kick a member from this server.')
    .setDefaultMemberPermissions(null)
    .addUserOption((option) => option.setName('member').setDescription('Member to kick').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Optional reason').setRequired(false).setMaxLength(900)),
];

function parseDuration(input) {
  const match = /^(\d+)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/i.exec(input.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = /^(s|sec|secs|second|seconds)$/.test(unit) ? 1_000
    : /^(m|min|mins|minute|minutes)$/.test(unit) ? 60_000
      : /^(h|hr|hrs|hour|hours)$/.test(unit) ? 3_600_000 : 86_400_000;
  const duration = amount * multiplier;
  return Number.isSafeInteger(duration) && duration > 0 && duration <= 28 * 86_400_000 ? duration : null;
}

function reasonText(reason) { return reason?.trim() || 'No reason provided'; }

function displayDuration(milliseconds) {
  const units = [
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
    ['second', 1_000],
  ];
  const [unit, size] = units.find(([, size]) => milliseconds % size === 0) ?? units.at(-1);
  const amount = Math.floor(milliseconds / size);
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

export async function purgeMessages(guild, channel, member, amount, before = null) {
  if (!guild || !channel?.messages || !canUseBotCommand(member, guild.id, 'purge')) {
    return 'You dont have permission to use this please ask a Admin to give u permission.';
  }
  if (!Number.isInteger(amount) || amount < 1 || amount > 1000) return 'Choose an amount from 1 to 1000.';
  const permissions = channel.permissionsFor?.(guild.members.me);
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages])) {
    return 'I need View Channel, Read Message History and Manage Messages in this channel.';
  }
  let deleted = 0, failed = 0, remaining = amount, cursor = before, fetchFailed = false;
  while (remaining > 0) {
    let messages;
    try { messages = await channel.messages.fetch({ limit: Math.min(100, remaining), ...(cursor ? { before: cursor } : {}), cache: false }); }
    catch { fetchFailed = true; break; }
    if (!messages.size) break;
    const batch = [...messages.values()];
    const next = messages.last()?.id;
    if (!next || next === cursor) break;
    cursor = next;
    remaining -= batch.length;
    const cutoff = Date.now() - 14 * 86400000 + 60000;
    const recent = batch.filter(m => m.createdTimestamp > cutoff);
    const old = batch.filter(m => m.createdTimestamp <= cutoff);
    if (recent.length > 1 && typeof channel.bulkDelete === 'function') {
      try { deleted += (await channel.bulkDelete(recent, false)).size; }
      catch { old.push(...recent); }
    } else old.push(...recent);
    for (const message of old) {
      try { await message.delete(); deleted++; } catch { failed++; }
    }
    if (batch.length < Math.min(100, remaining + batch.length)) break;
  }
  void logModerationEvent(guild.client, guild.id, { title: 'Messages purged', actor: '<@' + member.id + '>',
    details: 'Deleted ' + deleted + ' message(s) in <#' + channel.id + '>.' + (failed ? ' Failed: ' + failed + '.' : '') });
  return 'Deleted ' + deleted + ' message' + (deleted === 1 ? '' : 's') + '.' +
    (failed ? ' Could not delete ' + failed + '.' : '') + (fetchFailed ? ' Could not fetch the remaining messages.' : '');
}

function moderationActionPanel(actor, target, kind, duration, reason) {
  const descriptions = {
    ban: `🔨 <@${actor.id}> banned <@${target.id}>.`,
    unban: `🔓 <@${actor.id}> unbanned <@${target.id}>.`,
    softban: `🔒 <@${target.id}> was softbanned by <@${actor.id}>.`,
    unsoftban: `🔓 <@${target.id}> was unsoftbanned by <@${actor.id}>.`,
    kick: `👢 <@${actor.id}> kicked <@${target.id}>.`,
    timeout: `🔒 <@${actor.id}> timed out <@${target.id}> for **${displayDuration(duration)}**.`,
    'timeout-remove': `🔓 <@${actor.id}> removed the timeout from <@${target.id}>.`,
  };
  const description = descriptions[kind];
  const safeReason = reason?.trim();
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setDescription(`${description}${safeReason ? `\n-# Reason: ${safeReason}` : ''}`));
}

function botCan(guild, permission, target = null) {
  const botMember = guild.members.me;
  if (!botMember?.permissions.has(permission)) return false;
  if (!target) return true;
  return target.id !== guild.ownerId && target.id !== botMember.id && target.roles.highest.comparePositionTo(botMember.roles.highest) < 0;
}

async function logAction(guild, actor, action, target, reason) {
  const labels = { banned: 'Banned', unbanned: 'Unbanned', kicked: 'Kicked', softbanned: 'Softbanned',
    unsoftbanned: 'Unsoftbanned', 'timeout removed': 'Timeout removed' };
  const label = labels[action] ?? (action.startsWith('timed out') ? 'Timed out' : action);
  recordPunishment(guild.id, target.id, actor.id, label, reason);
  await logModerationEvent(guild.client, guild.id, {
    title: `Member ${action}`,
    actor: `<@${actor.id}>`,
    target: `<@${target.id}>`,
    details: reasonText(reason),
    color: action === 'banned' || action === 'kicked' ? 0xed4245 : 0x5865f2,
  });
}

async function performModeration({ guild, actor, member, userId, kind, reason, duration }) {
  const requiredPermission = kind === 'ban' || kind === 'unban' ? PermissionFlagsBits.BanMembers
    : kind === 'kick' ? PermissionFlagsBits.KickMembers : PermissionFlagsBits.ModerateMembers;
  const commandAccess = kind === 'timeout-remove' ? 'timeout' : kind;
  if (!isModerator(actor, guild.id, commandAccess, requiredPermission)) return { ok: false, text: 'You are not allowed to use this moderation command.' };

  if (kind === 'unban') {
    if (!/^\d{17,20}$/.test(userId)) return { ok: false, text: 'Enter a valid Discord user ID.' };
    if (!botCan(guild, PermissionFlagsBits.BanMembers)) return { ok: false, text: 'I need Ban Members permission to unban users.' };
    try {
      await guild.bans.remove(userId, reasonText(reason));
      await logAction(guild, actor, 'unbanned', { id: userId }, reason);
      return {
        ok: true,
        text: `Unbanned user ID ${userId}.`,
        panel: moderationActionPanel(actor, { id: userId }, 'unban', null, reason),
      };
    } catch (error) {
      if (error.code === 10026) return { ok: false, text: 'That user is not banned.' };
      throw error;
    }
  }

  if (kind === 'softban' || kind === 'unsoftban') {
    if (!member || member.user.bot) return { ok: false, text: 'Choose a member from this server.' };
    if (member.id === actor.id) return { ok: false, text: 'You cannot moderate yourself.' };
    const snapshot = kind === 'unsoftban' ? getSoftbanSnapshot(guild.id, member.id) : null;
    const roleId = snapshot?.ban_role_id ?? getLegitBanRole(guild.id);
    const role = guild.roles.cache.get(roleId);
    if ((!role?.editable && !(kind === 'unsoftban' && snapshot && !role)) ||
        !botCan(guild, PermissionFlagsBits.ManageRoles, member)) {
      return { ok: false, text: 'Set an assignable ban role in `/configurelegit`. I need Manage Roles and a higher role than the member.' };
    }
    if (kind === 'softban') {
      if (member.roles.cache.has(role.id)) return { ok: false, text: 'That member already has the ban role.' };
      const retained = await applySoftban(member, role.id, reasonText(reason));
      await logAction(guild, actor, 'softbanned', member.user, reason);
      return { ok: true, text: 'Member softbanned.', panel: moderationActionPanel(actor, member.user, kind, null,
        [reason, retained.length ? `Discord prevented removal of ${retained.length} role(s).` : null].filter(Boolean).join(' · ')) };
    }
    if (!snapshot && (!role || !member.roles.cache.has(role.id))) return { ok: false, text: 'That member does not have the ban role.' };
    const result = await removeSoftban(member, roleId, reasonText(reason));
    await logAction(guild, actor, 'unsoftbanned', member.user, reason);
    const note = result.pending ? `Restored ${result.restored} role(s); ${result.pending} could not be restored. Retry after fixing role permissions.`
      : result.hadSnapshot ? `Restored ${result.restored} role(s).` : 'No saved roles were available for this older softban.';
    return { ok: true, text: 'Member unsoftbanned.', panel: moderationActionPanel(actor, member.user, kind, null,
      [reason, note].filter(Boolean).join(' · ')) };
  }

  if (!member || member.user.bot && kind !== 'unban') return { ok: false, text: 'Choose a member from this server.' };
  const permissions = kind === 'ban' ? PermissionFlagsBits.BanMembers
    : kind === 'kick' ? PermissionFlagsBits.KickMembers : PermissionFlagsBits.ModerateMembers;
  if (!botCan(guild, permissions, member)) {
    return { ok: false, text: 'I need the matching moderation permission, and my role must be higher than the target member.' };
  }
  if (member.id === actor.id) return { ok: false, text: 'You cannot moderate yourself.' };

  if (kind === 'ban') await member.ban({ reason: reasonText(reason) });
  else if (kind === 'kick') await member.kick(reasonText(reason));
  else if (kind === 'timeout-remove') await member.timeout(null, reasonText(reason));
  else await member.timeout(duration, reasonText(reason));
  const action = kind === 'timeout-remove' ? 'timeout removed' : kind === 'timeout' ? `timed out for ${duration}` : kind === 'ban' ? 'banned' : 'kicked';
  await logAction(guild, actor, action, member.user, reason);
  return {
    ok: true,
    text: `${member.user.tag} ${action}.`,
    panel: moderationActionPanel(actor, member.user, kind, duration, reason),
  };
}

export async function handleModerationInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'purge') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await purgeMessages(interaction.guild, interaction.channel, interaction.member,
      interaction.options.getInteger('amount', true));
    await interaction.editReply(result);
    return true;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === configureModerationCommand.name) {
    if (!interaction.guild || !isConfigAdmin(interaction.member, interaction.guildId)) {
      await interaction.reply({ content: 'You need Manage Server or the bot admin role to configure moderation access.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply({ ...configPanel(interaction.guild, interaction.user.id), flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.isRoleSelectMenu() && interaction.customId.startsWith(moderatorRolePicker)) {
    await interaction.reply({ content: 'This selector has been replaced. Open `/configuremoderation` to see the current access rules.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.isChatInputCommand() || !['ban', 'unban', 'softban', 'unsoftban', 'timeout', 'kick'].includes(interaction.commandName)) return false;
  const command = interaction.commandName;
  await interaction.deferReply();
  const action = command === 'timeout' ? interaction.options.getSubcommand() : command;
  const duration = command === 'timeout' && action === 'set'
    ? parseDuration(interaction.options.getString('duration', true)) : null;
  if (command === 'timeout' && action === 'set' && !duration) {
    await interaction.editReply('Use a timeout duration such as `30s`, `15m`, `2h`, or `1d` (maximum 28 days).');
    return true;
  }
  const user = command === 'unban' ? null : interaction.options.getUser('member', command !== 'softban');
  const suppliedId = command === 'softban' ? interaction.options.getString('user_id')?.trim() : null;
  if (command === 'softban' && ((!user && !suppliedId) || (user && suppliedId) || (suppliedId && !/^\d{17,20}$/.test(suppliedId)))) {
    await interaction.editReply('Choose either a member or a valid Discord user ID.');
    return true;
  }
  const targetId = user?.id ?? suppliedId;
  const member = targetId ? await interaction.guild.members.fetch(targetId).catch(() => null) : null;
  const result = await performModeration({
    guild: interaction.guild,
    actor: interaction.member,
    member,
    userId: command === 'unban' ? interaction.options.getString('user_id', true).trim() : targetId,
    kind: command === 'timeout' ? action === 'remove' ? 'timeout-remove' : 'timeout' : command,
    reason: command === 'timeout' && action === 'remove' ? 'Timeout removed by moderator'
      : interaction.options.getString('reason') ?? undefined,
    duration,
  });
  await interaction.editReply(result.panel
    ? { embeds: [result.panel], allowedMentions: { parse: [] } }
    : result.text);
  return true;
}

export async function handleModerationPrefixCommand(message) {
  const purge = /^!purge(?:\s+(\S+))?$/i.exec(message.content.trim());
  if (purge && message.guild && !message.author.bot) {
    const amount = /^\d+$/.test(purge[1] ?? '') ? Number(purge[1]) : 0;
    const result = await purgeMessages(message.guild, message.channel, message.member, amount, message.id);
    if (amount >= 1 && amount <= 1000 && canUseBotCommand(message.member, message.guild.id, 'purge')) {
      await message.delete().catch(() => {});
    }
    const reply = await message.channel.send({ content: result, allowedMentions: { parse: [] } });
    const timer = setTimeout(() => { void reply.delete().catch(() => {}); }, 5000);
    timer.unref?.();
    return true;
  }
  const match = message.content.trim().match(/^([!?])(ban|unban|softban|unsoftban|timeout|to|removeto|rto|kick)\b(?:\s+([\s\S]*))?$/i);
  if (!match || !message.guild || message.author.bot) return false;
  const command = match[2].toLowerCase();
  if (match[1] !== '!' && ['softban', 'unsoftban'].includes(command)) return false;
  const args = (match[3] ?? '').trim();
  const reply = (content, embeds) => message.reply({
    ...(embeds ? { embeds } : { content }),
    allowedMentions: { parse: [], repliedUser: false },
  });
  const mention = args.match(/^<@!?(\d+)>(?:\s+([\s\S]*))?$/);
  const [unbanUserId] = args.match(/^\d{17,20}$/) ?? [];
  let kind;
  let member = null;
  let userId;
  let reason;
  let duration;

  if (command === 'unban') {
    kind = 'unban';
    userId = unbanUserId;
    if (!userId) { await reply('Use `!unban <user ID>` or `?unban <user ID>`.'); return true; }
  } else if (command === 'unsoftban') {
    const parts = args.match(/^(\d{17,20})(?:\s+([\s\S]*))?$/);
    if (!parts) { await reply('Use `!unsoftban <user ID> [reason]`.'); return true; }
    kind = 'unsoftban';
    userId = parts[1];
    reason = parts[2];
    member = await message.guild.members.fetch(userId).catch(() => null);
  } else if (command === 'softban') {
    const parts = args.match(/^(?:<@!?(\d{17,20})>|(\d{17,20}))(?:\s+([\s\S]*))?$/);
    if (!parts) { await reply('Use `!softban @member` or `!softban <user ID>` with an optional reason.'); return true; }
    kind = 'softban';
    userId = parts[1] ?? parts[2];
    reason = parts[3];
    member = await message.guild.members.fetch(userId).catch(() => null);
  } else if (command === 'timeout' || command === 'to') {
    if (!mention) { await reply(`Use !${command} @member duration [reason].`); return true; }
    kind = 'timeout';
    member = await message.guild.members.fetch(mention[1]).catch(() => null);
    const rest = (mention[2] ?? '').trim();
    const parts = rest.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    duration = parts ? parseDuration(parts[1]) : null;
    reason = parts?.[2];
    if (!duration) { await reply('Use a timeout duration such as `30s`, `15m`, `2h`, or `1d` (maximum 28 days).'); return true; }
  } else if (command === 'removeto' || command === 'rto') {
    if (!mention || mention[2]?.trim()) { await reply(`Use !${command} @member.`); return true; }
    kind = 'timeout-remove';
    member = await message.guild.members.fetch(mention[1]).catch(() => null);
    reason = 'Timeout removed by moderator';
  } else {
    if (!mention) { await reply(`Use ${match[1]}${command} @member [reason].`); return true; }
    member = await message.guild.members.fetch(mention[1]).catch(() => null);
    reason = mention[2];
    kind = command;
  }
  const result = await performModeration({ guild: message.guild, actor: message.member, member, userId, kind, reason, duration });
  await reply(result.text, result.panel ? [result.panel] : undefined);
  return true;
}

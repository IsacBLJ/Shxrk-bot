import { DatabaseSync } from 'node:sqlite';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, EmbedBuilder, escapeMarkdown, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { denyCommandAccess } from './admin-role.js';

const strikePrefix = 'staff-strike:';
const configuredStaffRoles = (process.env.STAFF_ROLE_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
const defaultStaffRanks = [
  'trial staff', 'ticket staff', 'helper', 'sr helper', 'moderator',
  'sr moderator', 'admin', 'head admin', 'staff manager',
];
const extraClearStaffRoleId = '1520609802412363776';
const staffChangesChannelId = '1524552378458574888';
const strikeChannelId = process.env.STAFF_STRIKE_CHANNEL_ID?.trim();
const primaryGuildId = process.env.DISCORD_SERVER_ID?.trim();
const logPickerPrefix = 'staff-log:';
const logCommands = { promo: 'Promotions', demo: 'Demotions', strike: 'Strikes', clearstaff: 'Staff role removals' };
const noMentions = { parse: [], repliedUser: false };
let strikes;

function database() {
  if (!strikes) {
    strikes = new DatabaseSync('staff-strikes.sqlite');
    strikes.exec(`CREATE TABLE IF NOT EXISTS strikes (
      id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, member_id TEXT NOT NULL,
      issuer_id TEXT NOT NULL, reason TEXT NOT NULL, removed_by TEXT
    ); CREATE TABLE IF NOT EXISTS staff_settings (
      guild_id TEXT PRIMARY KEY, command_channel_id TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS staff_log_channels (
      guild_id TEXT NOT NULL, command TEXT NOT NULL, channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, command)
    ); CREATE TABLE IF NOT EXISTS staff_log_disabled (
      guild_id TEXT NOT NULL, command TEXT NOT NULL, PRIMARY KEY (guild_id, command)
    )`);
  }
  return strikes;
}

export function logChannelId(guildId, command) {
  const db = database();
  if (db.prepare('SELECT 1 FROM staff_log_disabled WHERE guild_id = ? AND command = ?').get(guildId, command)) return undefined;
  const configured = db.prepare('SELECT channel_id FROM staff_log_channels WHERE guild_id = ? AND command = ?')
    .get(guildId, command)?.channel_id;
  if (configured) return configured;
  if (command === 'promo' || command === 'demo') return staffChangesChannelId;
  if (command !== 'strike') return undefined;
  return (guildId === primaryGuildId ? strikeChannelId : undefined) ??
    db.prepare('SELECT command_channel_id FROM staff_settings WHERE guild_id = ?').get(guildId)?.command_channel_id;
}

export function setStaffLogChannel(guildId, command, channelId) {
  if (!Object.hasOwn(logCommands, command)) throw new Error('Unknown staff log');
  const db = database();
  if (!channelId) {
    db.prepare('DELETE FROM staff_log_channels WHERE guild_id = ? AND command = ?').run(guildId, command);
    db.prepare('INSERT OR IGNORE INTO staff_log_disabled VALUES (?, ?)').run(guildId, command);
  } else {
    db.prepare(`INSERT INTO staff_log_channels (guild_id, command, channel_id) VALUES (?, ?, ?)
      ON CONFLICT(guild_id, command) DO UPDATE SET channel_id = excluded.channel_id`).run(guildId, command, channelId);
    db.prepare('DELETE FROM staff_log_disabled WHERE guild_id = ? AND command = ?').run(guildId, command);
  }
}

function isPrivateStaffChannel(channel) {
  return channel?.type === ChannelType.GuildText &&
    !channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) &&
    channel.permissionsFor(channel.client.user)?.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
    ]);
}

function staffLogPanel(guildId) {
  const content = Object.entries(logCommands).map(([command, label]) => {
    const id = logChannelId(guildId, command);
    return `**${label}** · ${id ? `<#${id}>` : 'No log channel selected'}`;
  }).join('\n');
  const components = Object.entries(logCommands).map(([command, label]) => new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder().setCustomId(`${logPickerPrefix}${command}`)
      .setPlaceholder(`Select a channel for ${label.toLowerCase()}`).addChannelTypes(ChannelType.GuildText),
  ));
  return { content, components };
}

export async function configureStaffChannel(interaction) {
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server to configure staff commands.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!interaction.isChannelSelectMenu()) {
    await interaction.reply({ ...staffLogPanel(interaction.guildId), flags: MessageFlags.Ephemeral });
    return;
  }
  const command = interaction.customId.slice(logPickerPrefix.length);
  if (!interaction.customId.startsWith(logPickerPrefix) || !Object.hasOwn(logCommands, command)) return;
  const channel = await interaction.guild.channels.fetch(interaction.values[0], { force: true }).catch(() => null);
  const canLog = command === 'strike' ? isPrivateStaffChannel(channel) : channel?.isSendable() &&
    channel.permissionsFor(channel.client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
  if (!canLog) {
    const publicChannel = channel?.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel);
    await interaction.reply({ content: command === 'strike'
      ? publicChannel
        ? 'Strike reasons are private. Turn off View Channel for @everyone in the channel you selected, or choose another channel.'
        : 'I need View Channel, Send Messages, and Embed Links in the selected strike channel.'
      : 'Choose a text channel where the bot can send messages.', flags: MessageFlags.Ephemeral });
    return;
  }
  setStaffLogChannel(interaction.guildId, command, channel.id);
  await interaction.update(staffLogPanel(interaction.guildId));
}

function canManageStaff(actor, target) {
  return actor && target && actor.id !== target.id && !target.user.bot &&
    actor.permissions.has(PermissionFlagsBits.ManageRoles) &&
    (actor.id === actor.guild.ownerId || (target.id !== actor.guild.ownerId &&
      actor.roles.highest.comparePositionTo(target.roles.highest) > 0));
}

export async function handleStaffCommand(message) {
  const match = message.content.trim().match(/^!(promo|demo|strike|clearstaff)(?:\s+([\s\S]*))?$/i);
  if (!match) return false;

  const [, rawCommand, args = ''] = match;
  const command = rawCommand.toLowerCase();
  const reply = (content) => message.reply({ content, allowedMentions: noMentions });
  if (!message.member?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await denyCommandAccess(message);
    return true;
  }

  const syntax = {
    promo: /^<@!?(\d+)>\s+([\s\S]+)$/,
    demo: /^<@!?(\d+)>\s+([\s\S]+)$/,
    strike: /^add\s+<@!?(\d+)>\s+([\s\S]+)$/i,
    clearstaff: /^<@!?(\d+)>$/,
  };
  const parsed = syntax[command].exec(args);
  if (!parsed) {
    const usage = { promo: '!promo @person role [reason]', demo: '!demo @person to role [reason]', strike: '!strike add @person reason', clearstaff: '!clearstaff @person' };
    await reply(`Usage: \`${usage[command]}\``);
    return true;
  }

  const [, targetId, input] = parsed;
  const target = await message.guild.members.fetch({ user: targetId, force: true }).catch(() => null);
  if (target?.user.bot) {
    await reply('You mentioned a bot account. Mention a person to use this staff command.');
    return true;
  }
  const isOwner = message.author.id === message.guild.ownerId;
  const ownerSelfPromotion = command === 'promo' && isOwner && target?.id === message.author.id;
  if (!ownerSelfPromotion && !canManageStaff(message.member, target)) {
    await reply('Choose a staff member below your highest role.');
    return true;
  }
  const localConfiguredRoles = configuredStaffRoles.filter((id) => message.guild.roles.cache.has(id));
  const staffRoles = localConfiguredRoles.length ? localConfiguredRoles : defaultStaffRanks.flatMap((name) => {
    const matches = message.guild.roles.cache.filter((role) => role.name.toLowerCase() === name);
    return matches.size === 1 ? [matches.first().id] : [];
  });
  if (command === 'clearstaff') {
    const sharedStaff = message.guild.roles.cache.filter((role) => role.name.toLowerCase() === 'staff');
    const ids = new Set([...staffRoles, extraClearStaffRoleId]);
    if (sharedStaff.size === 1) ids.add(sharedStaff.first().id);
    const roles = [...target.roles.cache.values()].filter((role) => ids.has(role.id));
    if (!roles.length) {
      await reply('That member has no staff roles to clear.');
      return true;
    }
    if (roles.some((role) => !role.editable || (!isOwner &&
        (message.member.roles.highest.comparePositionTo(role) <= 0 || !message.member.permissions.has(role.permissions))))) {
      await reply('You and the bot must be able to manage every staff role being cleared.');
      return true;
    }

    let removed = 0;
    for (const role of roles) {
      try {
        await target.roles.remove(role.id, `Staff roles cleared by ${message.author.id}`);
        removed += 1;
      } catch {
        await reply(`Removed ${removed} of ${roles.length} staff roles. Discord blocked removal of <@&${role.id}>.`);
        return true;
      }
    }
    const result = `Cleared ${removed} staff ${removed === 1 ? 'role' : 'roles'} from <@${target.id}>.`;
    const id = logChannelId(message.guildId, command);
    const logged = !id || id === message.channelId || await sendStaffLog(message, id, result);
    await reply(`${result}${logged ? '' : ' I couldn’t post the log entry.'}`);
    return true;
  }
  if (!staffRoles.length) {
    await reply('No roles from the staff ladder were found in this server.');
    return true;
  }

  if (command === 'strike') {
    if (!staffRoles.some((id) => target.roles.cache.has(id))) {
      await reply('That member does not have a configured staff role.');
    } else {
      await issueStrike(message, target, input.trim(), reply);
    }
    return true;
  }

  const rankInput = (command === 'demo' ? input.replace(/^to\s+/i, '') : input).trim();
  const matches = staffRoles.flatMap((id) => {
    const role = message.guild.roles.cache.get(id);
    if (!role) return [];
    const token = [role.name, `<@&${id}>`, id].find((candidate) =>
      rankInput.slice(0, candidate.length).toLowerCase() === candidate.toLowerCase() &&
      (rankInput.length === candidate.length || /\s/.test(rankInput[candidate.length])));
    return token ? [{ role, token }] : [];
  }).sort((left, right) => right.token.length - left.token.length);
  const current = staffRoles.filter((id) => target.roles.cache.has(id));
  const currentRank = current.length ? staffRoles.indexOf(current.at(-1)) : -1;
  const nextRole = matches[0]?.role;
  const nextRank = staffRoles.indexOf(nextRole?.id);
  if (!nextRole || matches[0].token.length === matches[1]?.token.length ||
      (command === 'promo' ? nextRank <= currentRank : nextRank >= currentRank)) {
    await reply(`Choose a ${command === 'promo' ? 'higher' : 'lower'} role from the staff ladder.`);
    return true;
  }
  const note = rankInput.slice(matches[0].token.length).trim();
  if (note.length > 800) {
    await reply('Use a reason of 800 characters or fewer.');
    return true;
  }

  const changedRoles = [...current.map((id) => message.guild.roles.cache.get(id)), nextRole];
  if (changedRoles.some((role) => !role?.editable)) {
    await reply('The bot needs Manage Roles and its highest role must be above every staff role being changed.');
    return true;
  }
  if (!isOwner && changedRoles.some((role) => message.member.roles.highest.comparePositionTo(role) <= 0 ||
      !message.member.permissions.has(role.permissions))) {
    await reply('Your highest role must be above every staff role being changed, and you must have the permissions those roles grant.');
    return true;
  }

  const auditReason = `Staff ${command === 'promo' ? 'promotion' : 'demotion'} by ${message.author.id}`;
  const reason = note ? `${auditReason}: ${note}`.slice(0, 500) : auditReason;
  try {
    if (!target.roles.cache.has(nextRole.id)) await target.roles.add(nextRole.id, reason);
    for (const id of current) if (id !== nextRole.id) await target.roles.remove(id, reason);
  } catch {
    await reply('Discord could not finish the role change. Check the member’s roles and the bot’s role position.');
    return true;
  }
  const action = command === 'promo' ? 'promoted' : 'demoted';
  const reasonLine = note ? `\n**Reason:** ${escapeMarkdown(note)}` : '';
  const confirmation = `<@${target.id}> ${action} to <@&${nextRole.id}>.${reasonLine}`;
  const destination = logChannelId(message.guildId, command);
  const logConfirmation = destination === message.channelId || await sendStaffLog(message, destination, confirmation,
    `<@${target.id}> ${action} to **${escapeMarkdown(nextRole.name)}**.${reasonLine}`);
  await reply(`${confirmation}${logConfirmation ? '' : ' I couldn’t post the log entry.'}`);
  return true;
}

async function sendStaffLog(message, id, content, crossServerContent = content) {
  try {
    const log = await message.client.channels.fetch(id);
    if (!log?.isSendable()) return false;
    await log.send({ content: log.guildId === message.guildId ? content : crossServerContent, allowedMentions: noMentions });
    return true;
  } catch (error) {
    console.error('Could not log the staff role change.', error.code ?? '');
    return false;
  }
}

async function issueStrike(message, target, reason, reply) {
  if (!reason || reason.length > 1000) {
    await reply('Give a reason between 1 and 1,000 characters.');
    return;
  }
  const id = logChannelId(message.guildId, 'strike');
  const channel = id ? await message.guild.channels.fetch(id, { force: true }).catch(() => null) : null;
  if (!isPrivateStaffChannel(channel)) {
    await reply('Configure a private staff strike channel first.');
    return;
  }

  const db = database();
  const result = db.prepare('INSERT OR IGNORE INTO strikes (id, guild_id, member_id, issuer_id, reason) VALUES (?, ?, ?, ?, ?)')
    .run(message.id, message.guildId, target.id, message.author.id, reason);
  if (!result.changes) return;
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM strikes WHERE guild_id = ? AND member_id = ? AND removed_by IS NULL')
    .get(message.guildId, target.id);
  const timestamp = Math.floor(message.createdTimestamp / 1000);
  const embed = new EmbedBuilder().setTitle('⚠️ Staff Strike Issued').setColor(0xd4af37)
    .setThumbnail(target.displayAvatarURL()).addFields(
      { name: 'Staff Member', value: `<@${target.id}>` },
      { name: 'Issued By', value: `<@${message.author.id}>` },
      { name: 'Strike Count', value: `${count}/3` },
      { name: 'Reason', value: escapeMarkdown(reason).slice(0, 1024) },
    ).setTimestamp(timestamp * 1000);
  const controls = new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Danger)
    .setLabel('Strike Remove').setEmoji('🗑️').setCustomId(`${strikePrefix}${message.id}`));
  try {
    await channel.send({ content: `<@${target.id}>`, embeds: [embed], components: [controls], allowedMentions: { users: [target.id] } });
  } catch {
    db.prepare('DELETE FROM strikes WHERE id = ?').run(message.id);
    await reply('The strike could not be posted. Check the bot’s permissions in the strike channel.');
    return;
  }
  if (channel.id !== message.channelId) await reply('Strike recorded in the private staff channel.');
}

export async function handleStrikeButton(interaction) {
  if (!interaction.customId.startsWith(strikePrefix)) return false;
  await interaction.reply({ content: 'Removing the strike…', flags: MessageFlags.Ephemeral });
  try {
    if (!interaction.guild || !isPrivateStaffChannel(interaction.channel) ||
        interaction.message.author.id !== interaction.client.user.id ||
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
      await interaction.editReply('You need Manage Roles in the staff strike channel.');
      return true;
    }

    const id = interaction.customId.slice(strikePrefix.length);
    const db = database();
    const strike = db.prepare('SELECT member_id, removed_by FROM strikes WHERE id = ? AND guild_id = ?').get(id, interaction.guildId);
    if (!strike || strike.removed_by) {
      await interaction.editReply('This strike is already removed or unavailable.');
      return true;
    }
    const target = await interaction.guild.members.fetch(strike.member_id).catch(() => null);
    if (!canManageStaff(interaction.member, target)) {
      await interaction.editReply('You can only remove strikes for members below your highest role.');
      return true;
    }
    const result = db.prepare('UPDATE strikes SET removed_by = ? WHERE id = ? AND removed_by IS NULL').run(interaction.user.id, id);
    if (!result.changes) {
      await interaction.editReply('This strike has already been removed.');
      return true;
    }
    const embed = EmbedBuilder.from(interaction.message.embeds[0]).setTitle('Staff Strike Removed').setColor(0xd4af37)
      .addFields({ name: 'Removed By', value: `<@${interaction.user.id}>` });
    await interaction.message.edit({ embeds: [embed], components: [], allowedMentions: noMentions });
    await interaction.editReply('Strike removed.');
  } catch (error) {
    console.error('Could not remove staff strike.', error.code ?? '');
    await interaction.editReply('Could not remove the strike. Check permissions and try again.').catch(() => {});
  }
  return true;
}

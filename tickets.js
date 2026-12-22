import { readFileSync } from 'node:fs';
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  ContainerBuilder, EmbedBuilder, LabelBuilder, MessageFlags,
  ModalBuilder, PermissionFlagsBits, SectionBuilder, SeparatorBuilder, SlashCommandBuilder,
  StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { rememberTicketChannel } from './moderation-logs.js';
import { getTicketDestinationCategory, setTicketDestinationCategory } from './ticket-points.js';
import { canUseBotCommand } from './command-access.js';
import { alwaysAllowedUserId, getAdminRoleId, hasBotAdminRole } from './admin-role.js';
import { saveOpenedTicket, saveClosedTicket } from './member-ticket-history.js';
import { isSupportReasonRequired, setSupportReasonRequired, setFirstStaffMessageClaimEnabled, setLockFirstEnabled } from './ticket-points.js';
import { clearTicketCloseRequest, clearTicketMemberLocks, createTicketRating, deleteTicketMemberLock, ensureTicketClaimState, getTicketClaimState, getTicketCloseRequest, getTicketLogChannels, getTicketMemberLocks, getTicketPrimaryHighStaffRole, getTicketPrimaryStaffRole, getTicketRating, getTicketStaffRoles, isFirstStaffMessageClaimEnabled, isLockFirstEnabled, recordTicketPoints, saveTicketMemberLock, saveTicketRating, setTicketCloseRequest, tryClearTicketClaim, tryCreateTicketCloseRequest, trySetTicketClaim } from './ticket-points.js';

const prefix = 'control-ticket:';
const ticketMarker = 'control-ticket:v1';
const baseJoinReviewerId = '1475603515509440537';
const adminTicketAccess = {
  ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
};
function configuredTicketAdminRole(guild) {
  const id = getAdminRoleId(guild.id);
  return id && guild.roles?.cache?.has(id) ? id : null;
}
const emojiConfig = JSON.parse(readFileSync(new URL('./ticket-emojis.json', import.meta.url), 'utf8'));
const ticketCategoryConfig = JSON.parse(readFileSync(new URL('./ticket-categories.json', import.meta.url), 'utf8'));
const ticketGuildMembersReady = new Set();
const ticketsDeleting = new Set();
const ticketsCloseCancelled = new Set();
const closeRequestTimers = new Map();
const ticketRenameRequests = new Set();
const CLOSE_TIMEOUT_HOUR = 60 * 60 * 1000;
const CLOSE_TIMEOUT_WEEK = 7 * 24 * CLOSE_TIMEOUT_HOUR;
const PENDING_CLOSE_REQUEST_MESSAGE = 'A close request is still pending. Use Keep Open to deny it before sending another.';

export function isTicketRenameRequest(channelId) {
  return ticketRenameRequests.has(channelId);
}

const categories = [
  { value: 'support', label: 'Support', description: 'General help, questions, and support.' },
  { value: 'claim_giveaway', label: 'Claim Giveaway', description: 'Claim a giveaway prize.' },
  { value: 'sponsor_giveaway', label: 'Sponsor Giveaway', description: 'Sponsor a giveaway for other people to win money.' },
  { value: 'report_member', label: 'Report Member', description: 'Report a member.' },
  { value: 'report_staff', label: 'Report Staff', description: 'Report a staff member.' },
  { value: 'advertisement', label: 'Advertisement', description: 'Advertising inquiries.' },
  { value: 'base_join', label: 'Base Join', description: 'Choose an available base listing.' },
  { value: 'partnership', label: 'Partnerships', description: 'Apply for a partnership.' },
];
const privateReportTypes = new Set(['report_member', 'report_staff']);
const highStaffTicketTypes = new Set([...privateReportTypes, 'advertisement']);
const hidesClaimButton = type => privateReportTypes.has(type) || type === 'base_join';
const oneOpenTicketPerCategory = new Set(['support', 'advertisement', 'report_member', 'report_staff']);

function ticketDestination(guildId, type) {
  return getTicketDestinationCategory(guildId, type) ??
    (ticketCategoryConfig.guildId === guildId ? ticketCategoryConfig.categories[type] : null) ??
    (['base_join', 'partnership'].includes(type) ? getTicketDestinationCategory(guildId, 'support') ??
      (ticketCategoryConfig.guildId === guildId ? ticketCategoryConfig.categories.support : null) : null);
}
async function fetchTicketCategory(guild, id) {
  if (!id) return null;
  return guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
}

export const ticketDestinationCommands = [
  new SlashCommandBuilder().setName('configuretickets').setDescription('Configure ticket destinations and behavior.'),
  new SlashCommandBuilder().setName('moveticket').setDescription('Move this ticket to a server category.')
    .addChannelOption((option) => option.setName('category').setDescription('Destination category')
      .addChannelTypes(ChannelType.GuildCategory).setRequired(true)),
];

function ticketDestinationPanel(guild, ownerId, selectedType = null) {
  const lines = categories.map(({ value, label }) => {
    const id = ticketDestination(guild.id, value);
    return `**${label}** — ${id ? `<#${id}>` : '*Not set*'}`;
  });
  const picker = new StringSelectMenuBuilder().setCustomId(`ticket-dest:type:${ownerId}`)
    .setPlaceholder('Choose a ticket type').addOptions(categories.map(({ value, label }) => ({
      label, value, default: value === selectedType,
    })));
  const components = [new ActionRowBuilder().addComponents(picker)];
  if (selectedType) {
    const channelPicker = new ChannelSelectMenuBuilder().setCustomId(`ticket-dest:channel:${ownerId}:${selectedType}`)
      .setPlaceholder('Choose the destination category').setChannelTypes(ChannelType.GuildCategory);
    const current = ticketDestination(guild.id, selectedType);
    if (current && guild.channels.cache.get(current)?.type === ChannelType.GuildCategory) channelPicker.setDefaultChannels(current);
    components.push(new ActionRowBuilder().addComponents(channelPicker));
  }
  const first = isFirstStaffMessageClaimEnabled(guild.id);
  const locked = isLockFirstEnabled(guild.id);
  const reason = isSupportReasonRequired(guild.id);
  const toggle = (action, label, enabled) => new ButtonBuilder()
    .setCustomId(`ticket-dest:${action}:${ownerId}:${selectedType ?? 'none'}`)
    .setLabel(`${label}: ${enabled ? 'On' : 'Off'}`).setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
  components.push(new ActionRowBuilder().addComponents(
    toggle('first', 'Ticket first', first), toggle('lock', 'Lock first', locked), toggle('reason', 'Support reason', reason),
  ));
  return { embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle('Ticket Configuration')
    .setDescription(`${lines.join('\n')}\n\nChoose a ticket type, then its destination category.\n\n**Ticket first:** ${first ? 'On' : 'Off'} · **Lock first:** ${locked ? 'On' : 'Off'}\n**Support reason required:** ${reason ? 'On' : 'Off'}`)], components,
    allowedMentions: { parse: [] } };
}

export async function handleTicketDestinationInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'configuretickets') {
    if (!interaction.guild) { await interaction.reply({ content: 'Use this in a server.', flags: MessageFlags.Ephemeral }); return true; }
    await interaction.reply({ ...ticketDestinationPanel(interaction.guild, interaction.user.id), flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.customId?.startsWith('ticket-dest:')) {
    const [, action, ownerId, type] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== ownerId) {
      await interaction.reply({ content: 'Only the person who opened this panel can use it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton() && ['first', 'lock', 'reason'].includes(action)) {
      if (action === 'lock' && !isLockFirstEnabled(interaction.guildId) && !getTicketStaffRoles(interaction.guildId).length) {
        await interaction.reply({ content: 'Add ranked staff roles with `/configurestaffrole` before enabling lock first.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await interaction.deferUpdate();
      if (action === 'first') setFirstStaffMessageClaimEnabled(interaction.guildId, !isFirstStaffMessageClaimEnabled(interaction.guildId));
      if (action === 'lock') setLockFirstEnabled(interaction.guildId, !isLockFirstEnabled(interaction.guildId));
      if (action === 'reason') setSupportReasonRequired(interaction.guildId, !isSupportReasonRequired(interaction.guildId));
      await interaction.editReply(ticketDestinationPanel(interaction.guild, ownerId, categories.some((c) => c.value === type) ? type : null));
      try {
        if (action === 'first') await syncTicketClaimPanels(interaction.guild);
        if (action === 'lock') await syncTicketLockState(interaction.guild);
      } catch (error) {
        console.error('Could not sync ticket settings.', error.code ?? error.message);
        await interaction.followUp({ content: 'Settings saved, but some open tickets could not be updated.', flags: MessageFlags.Ephemeral });
      }
      return true;
    }
    const selected = action === 'type' && interaction.isStringSelectMenu() ? interaction.values[0] : type;
    if (!categories.some(({ value }) => value === selected)) {
      await interaction.reply({ content: 'Open `/configuretickets` again.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (action === 'channel' && interaction.isChannelSelectMenu()) {
      await interaction.deferUpdate();
      const channel = interaction.guild.channels.cache.get(interaction.values[0]) ??
        await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
      if (channel?.type !== ChannelType.GuildCategory || channel.guildId !== interaction.guildId) {
        await interaction.followUp({ content: 'Choose a category from this server.', flags: MessageFlags.Ephemeral });
        return true;
      }
      setTicketDestinationCategory(interaction.guildId, selected, channel.id);
      await interaction.editReply(ticketDestinationPanel(interaction.guild, ownerId, selected));
      return true;
    } else if (action !== 'type' || !interaction.isStringSelectMenu()) return false;
    await interaction.update(ticketDestinationPanel(interaction.guild, ownerId, selected));
    return true;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'moveticket') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await moveTicketToCategory(interaction.channel, interaction.options.getChannel('category', true));
    } catch (error) {
      await interaction.editReply(error.message || 'Could not move this ticket.');
      return true;
    }
    await interaction.deleteReply().catch(() => null);
    return true;
  }
  if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('ticket-move:')) {
    const [, ownerId, channelId] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== ownerId || interaction.channelId !== channelId ||
        !canUseBotCommand(interaction.member, interaction.guildId, 'moveticket')) {
      await interaction.reply({ content: 'U dont have permission to use this please ask a Admin to give u permission.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferUpdate();
    try {
      const destination = interaction.guild.channels.cache.get(interaction.values[0]);
      await moveTicketToCategory(interaction.channel, destination);
      await interaction.message.delete().catch(() => null);
    } catch (error) {
      await interaction.followUp({ content: error.message || 'Could not move this ticket.', flags: MessageFlags.Ephemeral });
    }
    return true;
  }
  return false;
}

async function moveTicketToCategory(channel, destination) {
  const info = ticketInfo(channel);
  if (!info || info.closed) throw new Error('Use this command inside an open ticket.');
  if (destination?.id) destination = await channel.guild.channels.fetch(destination.id).catch(() => null);
  if (destination?.type !== ChannelType.GuildCategory || destination.guildId !== channel.guildId) {
    throw new Error('Choose a category from this server.');
  }
  const bot = channel.guild.members.me;
  if (!bot || !channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageChannels) ||
      !destination.permissionsFor(bot)?.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('I need Manage Channels in the ticket and destination category.');
  }
  await channel.setParent(destination.id, { lockPermissions: false });
}

export async function handleTicketMovePrefix(message) {
  const match = /^!moveticket(?:\s+(\S+))?\s*$/i.exec(message.content.trim());
  if (!match) return false;
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!/^\d{17,20}$/.test(match[1] ?? '')) {
    await reply('Use `!moveticket <category_id>`.');
    return true;
  }
  try {
    const destination = await message.guild.channels.fetch(match[1]).catch(() => null);
    await moveTicketToCategory(message.channel, destination);
  } catch (error) {
    await reply(error.message || 'Could not move this ticket.');
  }
  return true;
}

function parseCloseTimeout(value) {
  const match = String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factor = unit.startsWith('m') ? 60 * 1000
    : unit.startsWith('h') ? CLOSE_TIMEOUT_HOUR
      : unit.startsWith('d') ? 24 * CLOSE_TIMEOUT_HOUR : CLOSE_TIMEOUT_WEEK;
  const milliseconds = Math.round(amount * factor);
  if (!Number.isFinite(milliseconds) || milliseconds < CLOSE_TIMEOUT_HOUR || milliseconds > 30 * 24 * CLOSE_TIMEOUT_HOUR) return null;
  return milliseconds;
}

function closeRequestPanel(ownerId, requesterId, reason, dueAt) {
  const safeReason = String(reason || 'None').replace(/@/g, '@\u200b').replace(/\s*\n\s*/g, ' ');
  const timeoutText = dueAt ? `<t:${Math.floor(dueAt / 1000)}:R>` : 'None (no auto-close)';
  const requestText = requesterId === ownerId
    ? `🔒 **Close Request**\n<@${ownerId}> has requested to close this ticket. Confirm if resolved.\n-# Reason: ${safeReason}\n-# Auto closes: ${timeoutText}`
    : `🔒 **Close Request**\n<@${ownerId}> <@${requesterId}> has requested to close this ticket. Confirm if resolved.\n-# Reason: ${safeReason}\n-# Auto closes: ${timeoutText}`;
  return new ContainerBuilder()
    .setAccentColor(0xd4af37)
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(requestText))
      .setButtonAccessory(new ButtonBuilder()
        .setCustomId(`${prefix}accept-close`)
        .setLabel('✓  Accept & Close')
        .setStyle(ButtonStyle.Success)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(dueAt
        ? `If there is no response, this ticket will close automatically ${timeoutText}.`
        : 'If there is no response, staff may close this ticket manually.'))
      .setButtonAccessory(new ButtonBuilder()
        .setCustomId(`${prefix}keep-open`)
        .setLabel('✕  Keep Open')
        .setStyle(ButtonStyle.Danger)));
}

export const ticketPanel = new SlashCommandBuilder()
  .setName('ticketpanel')
  .setDescription('Post the Ticket Center panel in this channel.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export const ticketCommands = [
  new SlashCommandBuilder().setName('close').setDescription('Close this ticket (staff only).'),
  new SlashCommandBuilder().setName('closerequest').setDescription('Request to close this ticket after a timeout (staff only).')
    .addStringOption((option) => option.setName('reason').setDescription('Optional reason for closing').setRequired(false).setMaxLength(900))
    .addStringOption((option) => option.setName('timeout').setDescription('Optional timeout; blank means no auto-close (examples: 24h, 48h, 1 week)').setRequired(false).setMaxLength(20)),
  new SlashCommandBuilder().setName('rename').setDescription('Rename this ticket (staff only).')
    .addStringOption((option) => option.setName('name').setDescription('New ticket name').setRequired(true)),
  new SlashCommandBuilder().setName('add').setDescription('Add someone to this ticket (staff only).')
    .addUserOption((option) => option.setName('person').setDescription('Person to add').setRequired(true)),
  new SlashCommandBuilder().setName('remove').setDescription('Remove someone from this ticket (staff only).')
    .addUserOption((option) => option.setName('person').setDescription('Person to remove').setRequired(true)),
];

const ticketFallbackEmoji = {
  center: '🎫', support: '🎧', claim_giveaway: '🎁', sponsor_giveaway: '🏆',
  report_member: '🛡️', report_staff: '⚖️', advertisement: '📣', base_join: '🏰', partnership: '🤝',
};

function emojiTag(key, guildId = emojiConfig.guildId) {
  if (!emojiConfig.applicationOwned && guildId !== emojiConfig.guildId) return ticketFallbackEmoji[key] ?? '🎫';
  const id = key === 'center' ? emojiConfig.center : emojiConfig.categories[key];
  if (!id) return ticketFallbackEmoji[key] ?? '🎫';
  const name = key === 'center' ? 'ticket_center' : `ticket_${key}`;
  return id ? `<:${name}:${id}>` : '';
}

function categoryEmoji(category, guildId) {
  if ((!emojiConfig.applicationOwned && guildId !== emojiConfig.guildId) || !emojiConfig.categories[category.value]) return { name: ticketFallbackEmoji[category.value] ?? '🎫' };
  return { id: emojiConfig.categories[category.value], name: `ticket_${category.value}` };
}

export function ticketCenterPanel(supportRoleId, guildId = emojiConfig.guildId) {
  const publicCategories = categories.filter(category => !category.listingOnly);
  const select = new StringSelectMenuBuilder()
    .setCustomId(`${prefix}select:${supportRoleId}`)
    .setPlaceholder('Choose a category…')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(publicCategories.map((category) => ({
      label: category.label,
      description: category.description,
      value: category.value,
      emoji: categoryEmoji(category, guildId),
    })));
  const categoriesText = publicCategories
    .map((category) => `- ${emojiTag(category.value, guildId)} **${category.label}** — ${category.description}`)
    .join('\n');
  return new ContainerBuilder()
    .setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Ticket Center ${emojiTag('center', guildId)}\nChoose the service you need and a staff member will assist you shortly.\n### ${emojiTag('center', guildId)} AVAILABLE CATEGORIES`,
    ))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${categoriesText}\n\n${emojiTag('center', guildId)} **Choose a category below.**`,
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(select));
}

async function resetTicketCategoryDropdown(message, supportRoleId) {
  if (!message?.editable) return;
  try {
    await message.edit({
      components: [ticketCenterPanel(supportRoleId, message.guildId)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error('Could not reset the ticket category dropdown.', error.code ?? error.message ?? '');
  }
}

export async function resetTicketCenterAfterClaim(message, guildId) {
  await resetTicketCategoryDropdown(message, getTicketPrimaryStaffRole(guildId));
}

export function ticketWelcomePanel({ ownerId, supportRoleId, type, answers, mention = true, autoClaim = false }) {
  const category = categories.find((item) => item.value === type) ?? categories[0];
  const openingPing = mention ? type === 'base_join' ? `<@${baseJoinReviewerId}>\n`
    : `<@${ownerId}> <@&${supportRoleId}>\n` : '';
  const panel = new ContainerBuilder()
    .setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${openingPing}## Ticket Guidelines\nThanks for opening a ticket. A staff member will reply here.`,
    ))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Opened by** <@${ownerId}>\n**Category** ${emojiTag(category.value)} ${category.label}`,
    ));
  if (answers && Object.keys(answers).length) {
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(formatFormSummary(type, answers)));
  }
  const ticketButtons = [];
  if (!hidesClaimButton(type)) {
    ticketButtons.push(
      new ButtonBuilder().setCustomId(`${prefix}claim`).setLabel(autoClaim ? 'Auto Claim' : 'Claim')
        .setStyle(autoClaim ? ButtonStyle.Secondary : ButtonStyle.Primary).setDisabled(autoClaim),
    );
  }
  ticketButtons.push(
      new ButtonBuilder().setCustomId(`${prefix}close`).setLabel('Close ticket').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`${prefix}request-close`).setLabel('Request Close').setStyle(ButtonStyle.Primary),
  );
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(...ticketButtons));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [panel],
    allowedMentions: mention && type === 'base_join' ? { users: [baseJoinReviewerId], parse: [] } : mention
      ? { users: [ownerId], roles: [supportRoleId] }
      : { parse: [] },
  };
}

function giveawayPrizeClaimPanel({ ownerId, supportRoleId, prize, payoutAmount, ign, giveawayUrl, createdAt }) {
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle('🎁 Giveaway prize claim')
    .setDescription(`<@${ownerId}> won a giveaway and is here to claim the prize. Staff will sort it out soon.\n\n💸 **Pay msg (tap to copy):** \`/pay ${ign} ${payoutAmount || prize}\``)
    .addFields(
      { name: '🎁 Prize', value: prize, inline: false },
      { name: '🧩 IGN', value: ign, inline: true },
      { name: '🏆 Winner', value: `<@${ownerId}>`, inline: true },
      { name: '🔗 Giveaway', value: `[Jump to it](${giveawayUrl})`, inline: true },
    )
    .setTimestamp(createdAt));
  return {
    content: `<@&${supportRoleId}>`,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}claim`).setLabel('Claim').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${prefix}close`).setLabel('Close').setStyle(ButtonStyle.Danger),
    )],
    allowedMentions: { users: [ownerId], roles: [supportRoleId] },
  };
}

export function makeQuestionsModal(type, supportRoleId, staffMembers = [], reportStaffRoleId = supportRoleId) {
  const modal = new ModalBuilder()
    .setCustomId(`${prefix}form-answers:${type}:${supportRoleId}${type === 'report_staff' ? `:${reportStaffRoleId}` : ''}`)
    .setTitle({
      claim_giveaway: 'Claim a giveaway',
      sponsor_giveaway: 'Sponsor a giveaway',
      report_member: 'Report a member',
      report_staff: 'Report staff',
      advertisement: 'Advertisement request',
      partnership: 'Partnership request',
      support: 'Support request',
    }[type]);
  const addText = (id, label, { long = false, maxLength = 100, required = true } = {}) => {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(required)
      .setMaxLength(maxLength);
    modal.addLabelComponents(new LabelBuilder().setLabel(label).setTextInputComponent(input));
  };
  const addSelect = (id, label, options) => {
    const select = new StringSelectMenuBuilder()
      .setCustomId(id)
      .setPlaceholder('Choose one…')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options.map((option) => ({ label: option, value: option })));
    modal.addLabelComponents(new LabelBuilder().setLabel(label).setStringSelectMenuComponent(select));
  };

  if (type === 'support') {
    addText('reason', 'How can we help you?', { long: true, maxLength: 1000 });
  } else if (type === 'claim_giveaway') {
    addText('ign', 'Your Minecraft IGN', { maxLength: 24 });
    addSelect('alternative', 'Giveaway alternative', ['QuickDrop', 'Daily', 'Other']);
    addText('other', 'If Other, what was it?', { required: false });
    addText('amount', 'How much was the prize?');
    addText('hostedBy', 'Who issued/hosted it?');
  } else if (type === 'sponsor_giveaway') {
    addText('ign', 'Your Minecraft IGN', { maxLength: 24 });
    addText('amount', 'How much are you sponsoring?');
    addSelect('alternative', 'Sponsorship alternative', ['QuickDrop', 'Daily', 'Other']);
    addText('other', 'If Other, what alternative?', { required: false });
  } else if (type === 'report_member') {
    addText('member', 'Member name');
    addText('reason', 'Reason for the report', { long: true, maxLength: 1000 });
    addSelect('proof', 'Do you have valid proof?', ['Yes', 'No']);
  } else if (type === 'report_staff') {
    const staffSelect = new StringSelectMenuBuilder()
      .setCustomId('staff')
      .setPlaceholder('Select staff member(s)')
      .setMinValues(1)
      .setMaxValues(Math.min(10, staffMembers.length))
      .addOptions(staffMembers.slice(0, 25).map((member) => ({
        label: member.displayName.slice(0, 100),
        value: member.id,
        description: member.user.username.slice(0, 100),
      })));
    modal.addLabelComponents(new LabelBuilder()
      .setLabel('Choose staff member(s)')
      .setStringSelectMenuComponent(staffSelect));
    addText('reason', 'Reason for the report', { long: true, maxLength: 1000 });
    addSelect('proof', 'Do you have valid proof?', ['Yes', 'No']);
  } else if (type === 'advertisement') {
    addText('budget', 'What is your advertising budget?');
  } else if (type === 'partnership') {
    addSelect('requirements', 'Do you agree with our requirements?', ['Yes', 'No']);
    addText('members', 'How many members do you have?', { maxLength: 20 });
  }
  return modal;
}

function makeCloseReasonModal() {
  const reason = new TextInputBuilder()
    .setCustomId('reason')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(900)
    .setPlaceholder('Optional. Leave blank to record None.');
  return new ModalBuilder()
    .setCustomId(`${prefix}close-reason`)
    .setTitle('Close ticket')
    .addLabelComponents(new LabelBuilder()
      .setLabel('Closing reason (optional)')
      .setTextInputComponent(reason));
}

function makeCloseRequestReasonModal() {
  const reason = new TextInputBuilder()
    .setCustomId('reason')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(900)
    .setPlaceholder('Optional. Leave blank to record None.');
  const timeout = new TextInputBuilder()
    .setCustomId('timeout')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(20)
    .setPlaceholder('Optional. Leave blank for no auto-close.');
  return new ModalBuilder()
    .setCustomId(`${prefix}close-request-reason`)
    .setTitle('Request ticket closure')
    .addLabelComponents(new LabelBuilder()
      .setLabel('Reason for requesting closure')
      .setTextInputComponent(reason))
    .addLabelComponents(new LabelBuilder()
      .setLabel('Timeout (1 hour to 30 days)')
      .setTextInputComponent(timeout));
}

export async function cacheTicketGuildMembers(guild) {
  const members = await guild.members.fetch();
  ticketGuildMembersReady.add(guild.id);
  return members.size;
}

function formatFormSummary(type, answers) {
  const rows = {
    support: [['Reason', answers.reason]],
    claim_giveaway: [
      ['IGN', answers.ign], ['Alternative', answers.alternative],
      ...(answers.other ? [['Other alternative', answers.other]] : []),
      ['Amount', answers.amount], ['Hosted by', answers.hostedBy],
    ],
    sponsor_giveaway: [
      ['IGN', answers.ign], ['Amount', answers.amount], ['Alternative', answers.alternative],
      ...(answers.other ? [['Other alternative', answers.other]] : []),
    ],
    report_member: [
      ['Member', answers.member], ['Reason', answers.reason], ['Valid proof', answers.proof],
    ],
    report_staff: [
      ['Staff member(s)', answers.staffNames], ['Reason', answers.reason], ['Valid proof', answers.proof],
      ...(answers.ticketUrl ? [['Original ticket', answers.ticketUrl]] : []),
    ],
    advertisement: [['Budget', answers.budget]],
    partnership: [['Agrees to requirements', answers.requirements], ['Member count', answers.members]],
    base_join: [['Base', answers.base], ['Price', answers.price], ['Price accepted', 'Yes'],
      ['Minecraft IGN', answers.ign], ['Base panel', answers.url]],
  }[type] ?? [];
  const labels = {
    claim_giveaway: 'Giveaway Claim Details', sponsor_giveaway: 'Giveaway Sponsor Details',
    report_member: 'Member Report Details', report_staff: 'Staff Report Details', advertisement: 'Advertisement Details',
    support: 'Support Details', base_join: 'Base Join Details', partnership: 'Partnership Details',
  };
  if (!labels[type]) return '';
  const escape = (value) => String(value ?? '').replace(/@/g, '@\u200b');
  return `### ${labels[type]}\n${rows.map(([label, value]) => `**${label}:** ${escape(value)}`).join('\n')}`;
}

function formatFormDetailsForLog(type, answers) {
  return formatFormSummary(type, answers).replace(/^### [^\n]+\n/, '');
}

async function openTicketFromForm(interaction, form, panelMessage = null, giveawayClaim = null) {
  if (highStaffTicketTypes.has(form.type)) {
    form = { ...form, supportRoleId: getTicketPrimaryHighStaffRole(interaction.guildId) };
  }
  const { type, supportRoleId, ownerId, answers } = form;
  const selected = categories.find((category) => category.value === type);
  const guild = interaction.guild;
  const parentCategoryId = ticketDestination(guild.id, type);
  const parentCategory = await fetchTicketCategory(guild, parentCategoryId);
  const botMember = guild.members.me;
  const supportRole = guild.roles.cache.get(supportRoleId);
  if (!ticketLogChannelId(guild.id, type)) {
    await interaction.reply({ content: `Ticket logging is not set up yet. Ask a server manager to use /ticketlogs for the ${privateReportTypes.has(type) ? 'Reports' : 'General'} channel.`, flags: MessageFlags.Ephemeral });
    if (panelMessage) await resetTicketCategoryDropdown(panelMessage, getTicketPrimaryStaffRole(guild.id));
    return null;
  }
  const existing = findOpenTicket(guild, ownerId, type);
  if (existing) {
    await interaction.reply({ content: `You already have an open ${selected.label} ticket: ${existing}`, flags: MessageFlags.Ephemeral });
    if (panelMessage) await resetTicketCategoryDropdown(panelMessage, supportRoleId);
    return null;
  }
  if (!selected || !supportRole || parentCategory?.type !== ChannelType.GuildCategory ||
      parentCategory.guildId !== guild.id ||
      !botMember?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    await interaction.reply({ content: 'I could not open the ticket. Ask a server manager to check the category and my Manage Channels permission.', flags: MessageFlags.Ephemeral });
    if (panelMessage) await resetTicketCategoryDropdown(panelMessage, supportRoleId);
    return null;
  }

  await interaction.reply({ content: 'Creating your ticket…', flags: MessageFlags.Ephemeral });
  if (panelMessage) await resetTicketCategoryDropdown(panelMessage, supportRoleId);
  const safeName = interaction.user.username.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'member';
  let ticket;
  try {
    ticket = await guild.channels.create({
      name: `ticket-${type}-${safeName}${giveawayClaim ? `-${giveawayClaim.messageId.slice(-6)}` : ''}`.slice(0, 100),
      type: ChannelType.GuildText,
      parent: parentCategory,
      topic: `${ticketMarker};owner=${ownerId};support=${supportRoleId};type=${type}`,
      permissionOverwrites: [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        ...(giveawayClaim ? [...new Set([
          getTicketPrimaryStaffRole(guild.id),
          ...getTicketStaffRoles(guild.id).map((role) => role.role_id),
          ...parentCategory.permissionOverwrites.cache.values()
            .filter((overwrite) => overwrite.type === 0 && overwrite.allow.has(PermissionFlagsBits.ViewChannel))
            .map((overwrite) => overwrite.id),
        ])]
          .filter((roleId) => roleId && roleId !== supportRoleId && roleId !== configuredTicketAdminRole(guild))
          .map((roleId) => ({ id: roleId, deny: [PermissionFlagsBits.ViewChannel] })) : []),
        { id: ownerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
        ...(type !== 'base_join' || baseJoinReviewerId !== ownerId ? [{
          id: type === 'base_join' ? baseJoinReviewerId : supportRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
        }] : []),
        ...(type === 'base_join' && alwaysAllowedUserId !== ownerId && alwaysAllowedUserId !== baseJoinReviewerId && guild.members?.cache?.has(alwaysAllowedUserId) ? [{
          id: alwaysAllowedUserId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
        }] : []),
        ...(type === 'partnership' ? [...new Set(getTicketStaffRoles(guild.id).map(role => role.role_id))]
          .filter(id => id && ![guild.id, ownerId, supportRoleId, configuredTicketAdminRole(guild), botMember.id].includes(id))
          .map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] })) : []),
        ...(configuredTicketAdminRole(guild) && configuredTicketAdminRole(guild) !== (type === 'base_join' ? baseJoinReviewerId : supportRoleId) ? [{
          id: configuredTicketAdminRole(guild), allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
        }] : []),
        { id: botMember.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageChannels] },
      ],
      reason: `${selected.label} ticket opened by ${interaction.user.tag}`,
    });
  } catch (error) {
    console.error('Could not create ticket channel.', error.rawError?.code ?? error.code ?? error.status ?? '', error.message ?? '');
    await interaction.editReply('I could not create the ticket channel. Check Manage Channels and the destination category permissions.');
    return null;
  }
  rememberTicketChannel(ticket);
  saveOpenedTicket(ticket, { owner: ownerId, type });

  try {
    const welcome = await ticket.send(giveawayClaim
      ? giveawayPrizeClaimPanel({ ownerId, supportRoleId, ...giveawayClaim, createdAt: Date.now() })
      : ticketWelcomePanel({ ownerId, supportRoleId, type, answers,
        autoClaim: !privateReportTypes.has(type) && isFirstStaffMessageClaimEnabled(guild.id) }));
    await ticket.setTopic(`${ticket.topic};panel=${welcome.id}`);
    await interaction.editReply(`Your ${selected.label} ticket is ready: ${ticket}`);
  } catch (error) {
    console.error('Could not send the ticket welcome message.', error.rawError?.code ?? error.code ?? error.status ?? '', error.message ?? '');
    try {
      const details = giveawayClaim
        ? `\n**Prize:** ${giveawayClaim.prize}\n**IGN:** ${giveawayClaim.ign}\n**Giveaway:** ${giveawayClaim.url}`
        : answers && Object.keys(answers).length
        ? `\n${formatFormSummary(type, answers)}`
        : '';
      await ticket.send({
        content: type === 'base_join' ? `<@${baseJoinReviewerId}>\nThis ticket is open.${details}`
          : `<@${ownerId}> <@&${supportRoleId}>\nThis ticket is open. Please describe what you need help with.${details}`,
        allowedMentions: type === 'base_join' ? { users: [baseJoinReviewerId], parse: [] }
          : { users: [ownerId], roles: [supportRoleId] },
      });
      await interaction.editReply(`Your ${selected.label} ticket is ready: ${ticket}`);
    } catch (fallbackError) {
      console.error('Could not send the fallback ticket message.', fallbackError.rawError?.code ?? fallbackError.code ?? fallbackError.status ?? '', fallbackError.message ?? '');
      await interaction.editReply(`Your ticket channel was created: ${ticket}. Please send your request there; the support team has access.`);
    }
  }
  let openingTranscript = null;
  try {
    openingTranscript = await buildTicketTranscript(ticket, ticketInfo(ticket) ?? form);
  } catch (error) {
    console.error('Could not build the opening ticket transcript.', error.code ?? error.message ?? '');
  }
  const formDetails = giveawayClaim
    ? `**Prize:** ${giveawayClaim.prize}\n**IGN:** ${giveawayClaim.ign}\n**Winner:** <@${ownerId}>\n**Giveaway:** ${giveawayClaim.url}`
    : answers && Object.keys(answers).length ? formatFormDetailsForLog(type, answers) : '';
  try {
    await logTicketEvent(ticket, ticketInfo(ticket) ?? form, 'Ticket Opened', interaction.user,
      formDetails,
      openingTranscript);
  } catch (error) {
    console.error('Could not log the ticket opening event.', error.code ?? error.message ?? '');
  }
  return ticket;
}

export async function openApplicationSupportTicket(guild, applicantId) {
  const supportRoleId = getTicketPrimaryStaffRole(guild.id);
  if (!supportRoleId) return { error: 'Set the Primary Staff Role in /configurestaffrole first.' };
  const user = await guild.client.users.fetch(applicantId);
  let response = '';
  const context = { guild, guildId: guild.id, user,
    reply: async payload => { response = payload.content ?? String(payload); },
    editReply: async payload => { response = payload.content ?? String(payload); } };
  const ticket = await openTicketFromForm(context, { ownerId: applicantId, supportRoleId, type: 'support', answers: {} });
  return ticket ? { ticket } : { error: response || 'Could not open a support ticket.' };
}

export async function createSpawnerReportTicket(interaction, { staffName, reason, ticketUrl }) {
  const supportRoleId = getTicketPrimaryHighStaffRole(interaction.guildId);
  if (!supportRoleId) {
    await interaction.reply({ content: 'Set the Primary High Staff Role in /configurestaffrole first.', flags: MessageFlags.Ephemeral });
    return null;
  }
  const answers = { staffNames: staffName, reason, proof: 'Not provided', ticketUrl };
  const existing = findOpenTicket(interaction.guild, interaction.user.id, 'report_staff');
  if (existing) {
    await existing.send({ components: [new ContainerBuilder().setAccentColor(0xd4af37)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(formatFormSummary('report_staff', answers)))],
      flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
    await interaction.reply({ content: `Your report was added to ${existing}.`, flags: MessageFlags.Ephemeral });
    return existing;
  }
  return openTicketFromForm(interaction, { ownerId: interaction.user.id, supportRoleId, type: 'report_staff', answers });
}

export async function createGiveawayClaimTicket(interaction, { giveaway, ign, supportRoleId }) {
  const url = `https://discord.com/channels/${giveaway.guild_id}/${giveaway.channel_id}/${giveaway.message_id}`;
  return openTicketFromForm(interaction, {
    ownerId: interaction.user.id,
    supportRoleId,
    type: 'claim_giveaway',
    answers: {},
  }, null, {
    messageId: giveaway.message_id,
    prize: giveaway.each_prize ? `${giveaway.prize} (${giveaway.each_prize} Each)` : giveaway.prize,
    payoutAmount: giveaway.each_prize || giveaway.prize,
    ign,
    giveawayUrl: url,
  });
}

export async function openBaseJoinTicket(interaction, { title, price, ign, url }) {
  const supportRoleId = getTicketPrimaryStaffRole(interaction.guildId);
  if (!supportRoleId || supportRoleId === interaction.guildId) {
    await interaction.reply({ content: 'Set the Primary Staff Role in /configurestaffrole first.', flags: MessageFlags.Ephemeral });
    return null;
  }
  return openTicketFromForm(interaction, {
    ownerId: interaction.user.id, supportRoleId, type: 'base_join',
    answers: { base: title, price, ign, url },
  });
}

async function startFormForType(interaction, form) {
  if (form.type === 'report_staff') {
    if (!ticketGuildMembersReady.has(interaction.guildId)) {
      await interaction.reply({ content: 'The staff list is still loading. Try selecting Report Staff again in a few seconds.', flags: MessageFlags.Ephemeral });
      return;
    }
    const reportStaffRoleId = getTicketPrimaryStaffRole(interaction.guildId);
    const reportStaffRole = reportStaffRoleId ? interaction.guild.roles.cache.get(reportStaffRoleId) : null;
    if (!reportStaffRole) {
      await interaction.reply({ content: 'The Primary Staff Team Role is not set, so I cannot build the staff list for this report.', flags: MessageFlags.Ephemeral });
      return;
    }
    const staffMembers = [...interaction.guild.members.cache.values()]
      .filter((member) => member.roles.cache.has(reportStaffRoleId) && !member.user.bot)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    if (!staffMembers.length) {
      await interaction.reply({ content: 'No members with the staff role were found.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (staffMembers.length > 25) {
      await interaction.reply({ content: 'Discord allows 25 choices in this pop-up. The staff role has more than 25 members, so the picker needs paging.', flags: MessageFlags.Ephemeral });
      return;
    }
    return interaction.showModal(makeQuestionsModal(form.type, form.supportRoleId, staffMembers, reportStaffRoleId));
  }
  return interaction.showModal(makeQuestionsModal(form.type, form.supportRoleId));
}

async function showBaseListingPicker(interaction, requestedPage) {
  const { availableBaseListings } = await import('./panel-add.js');
  const listings = await availableBaseListings(interaction.guild, interaction.member);
  if (!listings.length) {
    await interaction.editReply({ content: 'There are no available base listings right now.', components: [] });
    return;
  }
  const page = Math.max(0, Math.min(requestedPage, Math.ceil(listings.length / 25) - 1));
  const pages = Math.ceil(listings.length / 25);
  const picker = new StringSelectMenuBuilder().setCustomId(`${prefix}base-choice:${interaction.user.id}`)
    .setPlaceholder('Choose a base listing').addOptions(listings.slice(page * 25, page * 25 + 25).map(item => ({
      label: String(item.title).slice(0, 100), value: String(item.id),
      description: ('Price: ' + item.price).slice(0, 100),
    })));
  const components = [new ActionRowBuilder().addComponents(picker)];
  if (pages > 1) components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}base-page:${interaction.user.id}:${page - 1}`)
      .setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`${prefix}base-page:${interaction.user.id}:${page + 1}`)
      .setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
  ));
  await interaction.editReply({ content: `Choose an available base listing. · Page ${page + 1}/${pages}`, components });
}

export async function handleTicketForm(interaction) {
  if (!interaction.isModalSubmit()) return false;
  if (interaction.customId === `${prefix}close-request-reason`) {
    const info = ticketInfo(interaction.channel);
    if (!interaction.guild || !info || !memberIsStaff(interaction.member, info, interaction.memberPermissions)) {
      await interaction.reply({ content: 'Only staff can request to close a ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (info.closed || ticketsDeleting.has(interaction.channelId)) {
      await interaction.reply({ content: 'This ticket is already closing or closed.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (getTicketCloseRequest(interaction.channelId)) {
      await interaction.reply({ content: PENDING_CLOSE_REQUEST_MESSAGE, flags: MessageFlags.Ephemeral });
      return true;
    }
    const reason = interaction.fields.getTextInputValue('reason').trim() || 'None';
    const timeoutText = interaction.fields.getTextInputValue('timeout').trim();
    const timeoutMs = timeoutText ? parseCloseTimeout(timeoutText) : 0;
    if (timeoutText && !timeoutMs) {
      await interaction.reply({ content: 'Enter a timeout such as 24h, 48h, or 1 week (from 1 hour to 30 days).', flags: MessageFlags.Ephemeral });
      return true;
    }
    await sendCloseRequest(interaction.channel, info, interaction.user, reason, timeoutMs,
      (content, edit) => edit ? interaction.editReply(content) : interaction.reply({ content, flags: MessageFlags.Ephemeral }));
    return true;
  }
  if (interaction.customId === `${prefix}close-reason`) {
    const info = ticketInfo(interaction.channel);
    if (!interaction.guild || !info) {
      await interaction.reply({ content: 'This is not an active ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const isOwner = interaction.user.id === info.owner;
    const isStaff = memberIsStaff(interaction.member, info, interaction.memberPermissions);
    if (!isStaff && !isOwner) {
      await interaction.reply({ content: 'Only the ticket opener or staff can close this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (ticketsDeleting.has(interaction.channelId)) {
      await interaction.reply({ content: 'This ticket is already being deleted.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const reason = interaction.fields.getTextInputValue('reason').trim() || 'None';
    try {
      await beginTicketClose(interaction.channel, interaction.user,
        (payload) => interaction.reply({ flags: MessageFlags.IsComponentsV2, ...payload }),
        (payload) => interaction.editReply(payload), isStaff, reason);
    } catch (error) {
      await interaction.reply({ content: error.message, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return true;
  }
  if (!interaction.customId.startsWith(`${prefix}form-answers:`)) return false;
  const [, , type, supportRoleId, reportStaffRoleId] = interaction.customId.split(':');
  if (!interaction.guild || !categories.some((category) => category.value === type)) {
    await interaction.reply({ content: 'That ticket form is out of date. Please choose the category again.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const supportRole = interaction.guild.roles.cache.get(supportRoleId);
  if (!supportRole || supportRole.id === interaction.guild.id) {
    await interaction.reply({ content: 'The support role is no longer available. Ask a server manager to update the ticket panel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const answers = {};
  if (type === 'support') {
    answers.reason = interaction.fields.getTextInputValue('reason').trim();
    if (!answers.reason) {
      await interaction.reply({ content: 'Please enter a reason for your support ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
  } else if (type === 'claim_giveaway') {
    answers.ign = interaction.fields.getTextInputValue('ign');
    answers.alternative = interaction.fields.getStringSelectValues('alternative')[0];
    answers.other = interaction.fields.getTextInputValue('other');
    answers.amount = interaction.fields.getTextInputValue('amount');
    answers.hostedBy = interaction.fields.getTextInputValue('hostedBy');
  } else if (type === 'sponsor_giveaway') {
    answers.ign = interaction.fields.getTextInputValue('ign');
    answers.amount = interaction.fields.getTextInputValue('amount');
    answers.alternative = interaction.fields.getStringSelectValues('alternative')[0];
    answers.other = interaction.fields.getTextInputValue('other');
  } else if (type === 'report_member') {
    answers.member = interaction.fields.getTextInputValue('member');
    answers.reason = interaction.fields.getTextInputValue('reason');
    answers.proof = interaction.fields.getStringSelectValues('proof')[0];
  } else if (type === 'report_staff') {
    const ids = interaction.fields.getStringSelectValues('staff');
    const members = ids.map((id) => interaction.guild.members.cache.get(id) ?? null);
    const staffListRoleId = reportStaffRoleId ?? getTicketPrimaryStaffRole(interaction.guildId) ?? supportRoleId;
    if (members.some((member) => !member?.roles.cache.has(staffListRoleId))) {
      await interaction.reply({ content: 'Choose only people with the staff team role, then submit again.', flags: MessageFlags.Ephemeral });
      return true;
    }
    answers.staffNames = members.map((member) => member.displayName).join(', ');
    answers.reason = interaction.fields.getTextInputValue('reason');
    answers.proof = interaction.fields.getStringSelectValues('proof')[0];
  } else if (type === 'advertisement') {
    answers.budget = interaction.fields.getTextInputValue('budget');
  } else if (type === 'partnership') {
    answers.requirements = interaction.fields.getStringSelectValues('requirements')[0];
    answers.members = interaction.fields.getTextInputValue('members').trim();
    if (!/^\d{1,15}$/.test(answers.members)) {
      await interaction.reply({ content: 'Enter a valid member count using numbers only.', flags: MessageFlags.Ephemeral });
      return true;
    }
  }
  await openTicketFromForm(interaction, {
    ownerId: interaction.user.id,
    supportRoleId,
    type,
    answers,
  });
  return true;
}
export async function postTicketPanel(interaction) {
  const botMember = interaction.guild?.members.me;
  if (!interaction.guild ||
      !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to post the ticket panel in this server.', flags: MessageFlags.Ephemeral });
    return;
  }
  const supportRoleId = getTicketPrimaryStaffRole(interaction.guildId);
  const supportRole = supportRoleId ? interaction.guild.roles.cache.get(supportRoleId) : null;
  if (!supportRole || supportRole.id === interaction.guild.id) {
    await interaction.reply({ content: 'Set the Primary Staff Team Role in `/configurestaffrole` first.', flags: MessageFlags.Ephemeral });
    return;
  }

  const destinations = await Promise.all(categories.map(category =>
    fetchTicketCategory(interaction.guild, ticketDestination(interaction.guildId, category.value))));
  const missingTicketCategory = destinations.some(destination =>
    destination?.type !== ChannelType.GuildCategory || destination.guildId !== interaction.guildId);
  if (missingTicketCategory) {
    await interaction.reply({ content: 'One or more ticket categories are missing. Ask a server manager to check the ticket category setup.', flags: MessageFlags.Ephemeral });
    return;
  }

  const botPermissions = interaction.channel?.permissionsFor(botMember);
  if (!botPermissions?.has([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles,
  ])) {
    await interaction.reply({ content: 'I need permission to view and send messages, embed links, and attach files in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }

  const panel = ticketCenterPanel(supportRole.id, interaction.guildId);

  await interaction.reply({
    flags: MessageFlags.IsComponentsV2,
    components: [panel],
    allowedMentions: { parse: [] },
  });
}

function ticketInfo(channel) {
  if (!channel?.topic?.startsWith(`${ticketMarker};`)) return null;
  const fields = Object.fromEntries(channel.topic.slice(ticketMarker.length + 1).split(';')
    .map((part) => part.split('=')));
  return fields.owner && fields.support ? fields : null;
}
export function isOwnedTicket(channel, userId) {
  return Boolean(channel?.id && ticketInfo(channel)?.owner === userId);
}

export function spawnerTicketChannelName(key, quantity) {
  const type = String(key).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'spawner';
  return type.slice(0, 80) + '-' + quantity;
}

export async function createSpawnerOrderTicket(guild, { customerId, staffId, supportRoleId, orderId, key, name, side, quantity, ign, price, icon = '📦', route = 'trusted', parentId, pingSupport = false }) {
  const bot = guild.members.me ?? await guild.members.fetchMe();
  const role = guild.roles.cache.get(supportRoleId) ?? await guild.roles.fetch(supportRoleId).catch(() => null);
  if (!role || role.id === guild.id) throw new Error('Set a valid Primary Spawner Team Role in /configurespawner.');
  const parent = await fetchTicketCategory(guild, parentId);
  if (!parent || parent.type !== ChannelType.GuildCategory || parent.guildId !== guild.id)
    throw new Error('Set a valid ticket category for this route in /configurespawner → Ticket categories.');
  const access = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
  const overwrites = new Map([
    [guild.id, { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] }],
    [supportRoleId, { id: supportRoleId, allow: access }],
    [customerId, { id: customerId, allow: access }],
    [bot.id, { id: bot.id, allow: [...access, PermissionFlagsBits.ManageChannels] }],
  ]);
  const adminRole = configuredTicketAdminRole(guild);
  if (adminRole && adminRole !== supportRoleId) overwrites.set(adminRole, { id: adminRole, allow: access });
  if (staffId) overwrites.set(staffId, { id: staffId, allow: access });
  const channel = await guild.channels.create({
    name: spawnerTicketChannelName(key, quantity),
    type: ChannelType.GuildText,
    parent: parent.id,
    topic: `${ticketMarker};owner=${customerId};support=${supportRoleId};type=spawner;spawner=${key};order=${orderId}`,
    permissionOverwrites: [...overwrites.values()],
    reason: `Spawner ticket #${orderId} opened`,
  });
  const info = ticketInfo(channel);
  rememberTicketChannel(channel);
  saveOpenedTicket(channel, info);
  if (staffId) trySetTicketClaim(channel.id, guild.id, staffId);
  const formatPrice = value => '$' + (value / 1000000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 3 }) + 'm';
  const customer = '<@' + customerId + '>';
  const counterparty = staffId ? '<@' + staffId + '>' : route === 'trusted' ? 'Trusted Spawner' : 'Spawner Team';
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${pingSupport ? `<@&${supportRoleId}>\n` : ''}# Trade #${String(orderId).padStart(4, '0')}${'\u2003'.repeat(26)}\u200b\n` +
      `**Buyer** · ${side === 'buy' ? customer : counterparty}   |   **Seller** · ${side === 'sell' ? customer : counterparty}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Spawner**\n${icon} ${name}\n\n**Quantity** · ${quantity.toLocaleString('en-US')}` +
      (Number.isFinite(price) ? `   |   **Price each** · ${formatPrice(price)}   |   **Total** · ${formatPrice(price * quantity)}` : '') +
      `\n**IGN** · ${ign}\n**Status** · ${staffId || pingSupport ? 'In progress' : 'Waiting for Spawner Team'}` +
      (route === 'team' ? '\n**Inactivity** · Reminder after 24 hours' : '') +
      '\n-# Review these details before completing the in-game trade.'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`market:trade-complete:${orderId}`).setLabel('Mark Complete').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`market:trade-cancel:${orderId}`).setLabel('Cancel Trade').setStyle(ButtonStyle.Danger)))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`market:trade-force-close:${orderId}`).setLabel('Force Close').setStyle(ButtonStyle.Danger)));
  try {
    await channel.send({ flags: MessageFlags.IsComponentsV2, components: [spawnerTradeSideLayout(panel.toJSON(), { side, quantity, price, name, icon, kind: route, id: orderId, trade_staff_id: staffId }) ?? panel],
      allowedMentions: { parse: [], users: [customerId], roles: pingSupport ? [supportRoleId] : [] } });
  } catch (error) { console.error('Could not send spawner ticket panel.', error.code ?? error.message); }
  if (ticketLogChannelId(guild.id, info.type)) {
    await logTicketEvent(channel, info, 'Ticket Opened', { id: staffId ?? customerId },
      `Spawner order #${orderId} · ${side} ${quantity}x ${name} · IGN: ${ign}`);
  }
  return channel;
}

function formatSpawnerAmount(value) {
  if (!Number.isFinite(value)) return 'Unavailable';
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']];
  const [scale, suffix] = units.find(([minimum]) => Math.abs(value) >= minimum) ?? [1, ''];
  return '$' + (value / scale).toLocaleString('en-US', {
    minimumFractionDigits: scale === 1 ? 0 : 1, maximumFractionDigits: Math.log10(scale),
  }) + suffix;
}

export function formatSpawnerPayment(value) {
  if (!Number.isSafeInteger(Math.round(value)) || value < 0) return 'Unavailable';
  let remaining = Math.round(value);
  if (!remaining) return '0';
  const parts = [];
  for (const [scale, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K'], [1, '']]) {
    let group = Math.floor(remaining / scale);
    remaining %= scale;
    if (!group) continue;
    if (group > 999) { parts.push(group + suffix); continue; }
    for (const place of [100, 10, 1]) {
      const digit = Math.floor(group / place) * place;
      if (digit) parts.push(digit + suffix);
      group %= place;
    }
  }
  return parts.join(' + ');
}

function needsSpawnerPaymentBreakdown(value) {
  return Number.isSafeInteger(Math.round(value)) && value >= 0;
}

function addSpawnerPaymentBreakdown(container, side) {
  let changed = false;
  const visit = component => {
    if (component.type === 10 && typeof component.content === 'string' &&
        component.content.includes('**Total** · ')) {
      const match = (side === 'sell'
        ? /\*\*Total after tax\*\* · \$([\d,.]+)([MBTK]?)/i
        : /\*\*Total\*\* · \$([\d,.]+)([MBTK]?)/i).exec(component.content);
      if (match) {
        const amount = Number(match[1].replace(/,/g, '')) * ({ M: 1e6, B: 1e9, T: 1e12, K: 1e3 }[match[2].toUpperCase()] ?? 1);
        const base = component.content.replace(/\n\*\*Pay amount\*\* · [^\n]*/g, '');
        const content = base + (needsSpawnerPaymentBreakdown(amount) ? '\n**Pay amount** · ' + formatSpawnerPayment(amount) : '');
        if (content !== component.content) { component.content = content; changed = true; }
      }
    }
    for (const child of component.components ?? []) visit(child);
  };
  if (['buy', 'sell'].includes(side)) visit(container);
  return changed;
}

export function spawnerTradeSideLayout(container, settings = {}) {
  container = JSON.parse(JSON.stringify(container));
  if (!Array.isArray(container?.components)) return null;
  const texts = [], buttons = [];
  const visit = component => {
    if (component.type === 10) texts.push(component.content ?? '');
    if (component.type === 2) buttons.push(component);
    for (const child of component.components ?? []) visit(child);
    if (component.accessory) visit(component.accessory);
  };
  visit(container);
  const heading = texts.find(t => /^# Trade #\d+/m.test(t));
  const details = texts.find(t => t.includes('**Spawner**'));
  const find = action => buttons.find(b => b.custom_id?.startsWith('market:trade-' + action + ':'));
  const complete = find('complete'), cancel = find('cancel'), forceClose = find('force-close');
  if (!heading || !details || !complete || !cancel || !forceClose || !['buy', 'sell'].includes(settings.side)) return null;
  const orderId = /^# Trade #(\d+)/m.exec(heading)?.[1];
  const lines = texts.flatMap(t => t.split('\n')).filter(Boolean);
  const item = details.split('\n').filter(Boolean)[1] ?? '';
  const name = (settings.name ?? item.replace(/^\S+\s+/, '')).replace(/ Spawner$/i, '');
  const quantityLine = lines.find(l => l.startsWith('**Quantity**')) ?? '';
  const quantity = settings.quantity ?? Number(/·\s*([\d,]+)/.exec(quantityLine)?.[1]?.replace(/,/g, ''));
  let price = settings.price;
  if (!Number.isFinite(price)) {
    const match = /\*\*Price each\*\*\s*·\s*\$([\d,.]+)([MBTK]?)/i.exec(quantityLine);
    if (match) price = Number(match[1].replace(/,/g, '')) * ({ M: 1e6, B: 1e9, T: 1e12, K: 1e3 }[match[2].toUpperCase()] ?? 1);
  }
  if (!orderId || !name || !Number.isFinite(quantity) || !Number.isFinite(price)) return null;
  const ign = lines.find(l => l.startsWith('**IGN**')) ?? '**IGN** · Not provided';
  const parties = heading.split('\n').find(l => l.includes('**Buyer**')) ?? '';
  const mention = heading.split('\n').find(l => /^<@&\d+>$/.test(l));
  const status = lines.filter(l => /^\*\*(Status|Inactivity)\*\*/.test(l)).join('\n');
  const total = price * quantity;
  const section = (content, accessory) => ({ type: 9, components: [{ type: 10, content }], accessory });
  const components = [
    section((mention ? mention + '\n' : '') + '# Spawner ticket - ' + name + ' ' + Number(orderId) + '\n' + parties, complete),
    { type: 14, divider: true, spacing: 1 },
    section(ign + '\n**Quantity** · ' + quantity.toLocaleString('en-US') + ' ' + name, cancel),
    section('**Price each** · ' + formatSpawnerAmount(price) + '\n**Total** · ' + formatSpawnerAmount(total) +
      (settings.side === 'sell' ? '\n**Total after tax** · ' + formatSpawnerAmount(Math.round(total * 0.98)) : '') +
      (needsSpawnerPaymentBreakdown(settings.side === 'sell' ? Math.round(total * 0.98) : total)
        ? '\n**Pay amount** · ' + formatSpawnerPayment(settings.side === 'sell' ? Math.round(total * 0.98) : total) : ''), forceClose),
  ];
  if (status) components.push({ type: 10, content: status });
  for (const button of buttons.filter(b => [prefix + 'claim', prefix + 'unclaim'].includes(b.custom_id))) {
    components.push(section('-# Ticket claim', button));
  }
  const layout = { ...container, components };
  addSpawnerBlacklistButton(layout);
  moveSpawnerCompleteBetweenControls(layout);
  compactSpawnerCompleteSection(layout);
  tightenSpawnerTradePanel(layout);
  addSpawnerTicketType(layout, name);
  addSpawnerTicketThumbnail(layout, settings.icon);
  equalizeSpawnerTradeButtons(layout);
  addSpawnerTeamClaimButton(layout, settings);
  if (settings.kind === 'team') setSpawnerTicketClaimStatus(layout, settings.trade_staff_id);
  return layout;
}

export function setSpawnerTicketClaimStatus(component, staffId) {
  let changed = false;
  if (component.type === 10 && typeof component.content === 'string') {
    const status = '**Status** · ' + (staffId ? 'Claimed by <@' + staffId + '>' : 'In progress');
    const content = component.content.replace(/^\*\*Status\*\* · [^\n]*/m, status);
    if (content !== component.content) { component.content = content; changed = true; }
  }
  for (const child of component.components ?? []) if (setSpawnerTicketClaimStatus(child, staffId)) changed = true;
  if (component.accessory && setSpawnerTicketClaimStatus(component.accessory, staffId)) changed = true;
  return changed;
}

function addSpawnerTeamClaimButton(container, settings) {
  if (settings.kind !== 'team' || !settings.id ||
      !container.components.some(c => c.accessory?.custom_id?.startsWith('market:trade-complete:'))) return false;
  const claimed = Boolean(settings.trade_staff_id);
  const claimId = 'market:team-claim:' + settings.id;
  const unclaimId = 'market:team-unclaim:' + settings.id;
  const customId = claimed ? unclaimId : claimId;
  const existing = container.components.find(c => c.type === 1 && c.components?.some(b => [claimId, unclaimId].includes(b.custom_id)));
  const label = claimed ? 'Unclaim' : 'Claim';
  if (existing) {
    const button = existing.components.find(b => [claimId, unclaimId].includes(b.custom_id));
    if (!button.disabled && button.label === label && button.custom_id === customId) return false;
    button.disabled = false;
    button.label = label;
    button.custom_id = customId;
    return true;
  }
  container.components.push({ type: 1, components: [{
    type: 2, style: ButtonStyle.Primary, custom_id: customId, label, disabled: false,
  }] });
  return true;
}

function addSpawnerTicketType(container, name) {
  if (!name) return false;
  const section = container.components.find(c =>
    c.accessory?.custom_id?.startsWith('market:trade-force-close:') &&
    c.components?.[0]?.content?.startsWith('**Price each**'));
  if (!section) return false;
  const display = section.components[0];
  const lines = display.content.split('\n').filter(line => !line.startsWith('**Type** · '));
  lines.splice(1, 0, '**Type** · ' + name.replace(/ Spawner$/i, ''));
  const content = lines.join('\n');
  if (content === display.content) return false;
  display.content = content;
  return true;
}

function addSpawnerTicketThumbnail(container, icon) {
  const match = /^<(a?):(\w+):(\d+)>$/.exec(icon ?? '');
  if (!match) return false;
  const index = container.components.findIndex(c => c.type === 10 && /# Spawner (?:order|ticket) -/.test(c.content ?? ''));
  if (index < 0) return false;
  const heading = container.components[index];
  const padding = '\u2003'.repeat(18) + '\u200b';
  const content = heading.content.endsWith(padding)
    ? heading.content.slice(0, -padding.length) + '\u2003'.repeat(12) + '\u200b' : heading.content;
  container.components[index] = {
    type: 9, components: [{ type: 10, content }],
    accessory: { type: 11, media: { url: 'https://cdn.discordapp.com/emojis/' + match[3] + (match[1] ? '.gif' : '.png') + '?size=128' },
      description: match[2] },
  };
  return true;
}

function styleSpawnerTicketIdentity(container) {
  let changed = false;
  for (const section of container.components ?? []) {
    if (!section.accessory?.custom_id?.startsWith('market:trade-cancel:')) continue;
    for (const display of section.components ?? []) {
      if (display.type !== 10 || !/^(?:### )?\*\*IGN\*\*/.test(display.content ?? '') ||
          !display.content.includes('**Quantity**')) continue;
      const content = display.content.replace(/^### /, '')
        .replace(/\n(?:\s*\n)*(?:### )?\*\*Quantity\*\*/, '\n**Quantity**');
      if (content === display.content) continue;
      display.content = content;
      changed = true;
    }
  }
  return changed;
}

function tightenSpawnerTradePanel(container) {
  const sections = container.components;
  // Repair older panels whose button sections were left empty after migration.
  const force = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-force-close:') &&
    c.components?.[0]?.content?.startsWith('**Price each**'));
  const complete = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-complete:'));
  const blacklist = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:'));
  const statusIndex = sections.findIndex(c => c.type === 10 && c.content?.startsWith('**Status**'));
  if (force && complete?.components?.[0]?.content === '\u200b' &&
      blacklist?.components?.[0]?.content === '\u200b' && statusIndex >= 0) {
    const [priceLine, ...detailLines] = force.components[0].content.split('\n');
    if (detailLines.length) {
      force.components = [{ type: 10, content: priceLine }];
      complete.components = [{ type: 10, content: detailLines.join('\n') }];
      blacklist.components = [sections[statusIndex]];
      sections.splice(statusIndex, 1);
      return true;
    }
  }
  const priceIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-force-close:') &&
    c.components?.[0]?.content?.startsWith('**Price each**'));
  const completeIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-complete:') &&
    c.components?.[0]?.content?.startsWith('**Status**'));
  const blacklistIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:') &&
    c.components?.[0]?.content === '\u200b');
  let changed = false;
  if ([priceIndex, completeIndex, blacklistIndex].every(index => index >= 0)) {
    const price = sections[priceIndex], complete = sections[completeIndex], blacklist = sections[blacklistIndex];
    const lines = price.components[0].content.split('\n');
    if (lines.length > 1) {
      const compact = [
        { ...price, components: [{ type: 10, content: lines.shift() }] },
        { ...complete, components: [{ type: 10, content: lines.join('\n') }] },
        { ...blacklist, components: complete.components },
      ];
      container.components = sections.flatMap((component, index) =>
        index === priceIndex ? compact : index === completeIndex || index === blacklistIndex ? [] : [component]);
      changed = true;
    }
  }
  const heading = container.components.find(c => c.type === 10 && /# Spawner (?:order|ticket) -/.test(c.content ?? ''));
  const padding = '\u2003'.repeat(18) + '\u200b';
  if (heading && !heading.content.endsWith(padding)) {
    heading.content = heading.content.replace(/\u2003+\u200b$/, '') + padding;
    changed = true;
  }
  return changed;
}

function compactSpawnerCompleteSection(container) {
  const sections = container.components;
  const index = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-complete:') &&
    c.components?.length === 1 && c.components[0].content === '\u200b');
  if (index < 1) return false;
  const previous = sections[index - 1];
  if (previous.type !== 10 || !previous.content?.startsWith('**Status**')) return false;
  sections.splice(index - 1, 2, { type: 9, components: [previous], accessory: sections[index].accessory });
  return true;
}

function moveSpawnerCompleteBetweenControls(container) {
  const sections = container.components;
  const completeIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-complete:'));
  const closeIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-force-close:'));
  const blacklistIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:'));
  if ([completeIndex, closeIndex, blacklistIndex].some(index => index < 0)) return false;
  if (closeIndex < completeIndex && completeIndex < blacklistIndex) return false;
  const complete = sections[completeIndex].accessory;
  const moved = [];
  for (let index = 0; index < sections.length; index++) {
    const component = sections[index];
    if (index === completeIndex) {
      moved.push(...(component.components ?? []));
      continue;
    }
    if (index === blacklistIndex) {
      moved.push({ type: 9, components: [{ type: 10, content: '\u200b' }], accessory: complete });
    }
    moved.push(component);
  }
  container.components = moved;
  return true;
}

function addSpawnerBlacklistButton(container) {
  const serialized = JSON.stringify(container);
  if (!/# Spawner (?:order|ticket) -/.test(serialized)) return false;
  const existing = container.components.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:'));
  if (existing >= 0) {
    const section = container.components[existing];
    if (section.components?.some(c => c.content?.includes('Blacklist yourself from future spawner tickets'))) {
      section.components = [{ type: 10, content: '\u200b' }];
      return true;
    }
    return false;
  }
  const rowIndex = container.components.findIndex(c => c.type === 1 && c.components?.some(b => b.custom_id?.startsWith('market:trade-blacklist:')));
  const description = { type: 10, content: '\u200b' };
  if (rowIndex >= 0) {
    const button = container.components[rowIndex].components.find(b => b.custom_id?.startsWith('market:trade-blacklist:'));
    container.components[rowIndex] = { type: 9, components: [description], accessory: button };
    return true;
  }
  const id = /market:trade-complete:(\d+)/.exec(serialized)?.[1];
  if (!id) return false;
  const button = { type: 2, style: ButtonStyle.Secondary, custom_id: 'market:trade-blacklist:' + id, label: 'Blacklist' };
  const section = { type: 9, components: [description], accessory: button };
  const position = container.components.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-force-close:'));
  container.components.splice(position < 0 ? container.components.length : position + 1, 0, section);
  return true;
}

function revertSpawnerTradeControlOrder(container) {
  const sections = container.components;
  const headingIndex = sections.findIndex(c => c.type === 10 && /# Spawner (?:order|ticket) -/.test(c.content ?? ''));
  const completeIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-complete:'));
  const blacklistIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:'));
  const closeIndex = sections.findIndex(c => c.accessory?.custom_id?.startsWith('market:trade-force-close:'));
  if ([headingIndex, completeIndex, blacklistIndex, closeIndex].some(index => index < 0) ||
      !(blacklistIndex < completeIndex && completeIndex < closeIndex)) return false;
  const complete = sections[completeIndex].accessory;
  const blacklist = sections[blacklistIndex];
  const reordered = sections.flatMap((component, index) => {
    if (index === blacklistIndex || index === completeIndex) return [];
    if (index === headingIndex) return [{ type: 9, components: [component], accessory: complete }];
    if (index === closeIndex) return [component];
    return [component];
  });
  reordered.push(blacklist);
  container.components = reordered;
  return true;
}

function restorePreviousSpawnerControls(container) {
  const sections = container.components;
  const headingIndex = sections.findIndex(c => c.type === 10 && /# Spawner (?:order|ticket) -/.test(c.content ?? ''));
  const priceIndex = sections.findIndex(c => c.type === 10 && c.content?.includes('**Price each**'));
  const completeIndex = sections.findIndex(c => c.type === 1 && c.components?.some(b => b.custom_id?.startsWith('market:trade-complete:')));
  const closeIndex = sections.findIndex(c => c.type === 1 && c.components?.some(b => b.custom_id?.startsWith('market:trade-force-close:')));
  if ([headingIndex, priceIndex, completeIndex, closeIndex].every(index => index >= 0)) {
    const complete = sections[completeIndex].components.find(b => b.custom_id?.startsWith('market:trade-complete:'));
    const close = sections[closeIndex].components.find(b => b.custom_id?.startsWith('market:trade-force-close:'));
    delete complete.emoji;
    complete.label = 'Mark Complete';
    const asSection = (text, accessory) => ({ type: 9, components: [text], accessory });
    container.components = sections.flatMap((component, index) => {
      if (index === completeIndex || index === closeIndex) return [];
      if (index === headingIndex) return [asSection(component, complete)];
      if (index === priceIndex) return [asSection(component, close)];
      return [component];
    });
    return true;
  }
  const header = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-cancel:') && /# Spawner (?:order|ticket) -/.test(JSON.stringify(c)));
  const quantity = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-blacklist:'));
  const price = sections.find(c => c.accessory?.custom_id?.startsWith('market:trade-complete:') && c.accessory.emoji);
  const forceIndex = sections.findIndex(c => c.type === 1 && c.components?.some(b => b.custom_id?.startsWith('market:trade-force-close:')));
  if (!header || !quantity || !price || forceIndex < 0) return false;
  const cancel = header.accessory, blacklist = quantity.accessory, complete = price.accessory;
  const force = sections[forceIndex].components.find(b => b.custom_id?.startsWith('market:trade-force-close:'));
  delete complete.emoji;
  complete.label = 'Mark Complete';
  header.accessory = complete;
  quantity.accessory = cancel;
  price.accessory = force;
  sections.splice(forceIndex, 1, { type: 1, components: [blacklist] });
  return true;
}

function equalizeSpawnerTradeButtons(container) {
  if (!JSON.stringify(container).includes('market:trade-complete:')) return false;
  const wide = '\u2002', thin = '\u2009', hair = '\u200a', guard = '\u200b';
  const labels = {
    'trade-complete': ['Mark Complete', wide],
    'trade-cancel': ['Cancel Trade', wide + thin + wide],
    'trade-report': ['Report Issue', wide + thin + wide + hair],
    'trade-force-close': ['Force Close', wide.repeat(2) + thin.repeat(2)],
    'trade-force-complete': ['Force Complete', wide + hair],
    'trade-blacklist': ['Blacklist', wide.repeat(4) + thin.repeat(2)],
    claim: ['Claim', wide.repeat(4) + thin + hair + thin.repeat(2)],
    unclaim: ['Unclaim', wide.repeat(4) + thin],
  };
  let changed = false;
  const visit = component => {
    if (!component) return;
    if (component.type === 2 && component.custom_id) {
      const id = component.custom_id;
      const action = id.startsWith('market:trade-') ? id.split(':')[1]
        : id === prefix + 'claim' ? 'claim' : id === prefix + 'unclaim' ? 'unclaim' : null;
      const entry = labels[action];
      if (entry) {
        const label = guard + entry[1] + entry[0] + entry[1] + guard;
        if (component.label !== label) { component.label = label; changed = true; }
      }
    }
    for (const child of component.components ?? []) visit(child);
    if (component.accessory) visit(component.accessory);
  };
  visit(container);
  return changed;
}

function ticketLogChannelId(guildId, type) {
  const channels = getTicketLogChannels(guildId);
  return privateReportTypes.has(type) ? channels.report_channel_id : channels.general_channel_id;
}

function transcriptComponentText(components = []) {
  const output = [];
  const visit = (items) => {
    for (const component of items ?? []) {
      const data = component.toJSON?.() ?? component;
      if (data.content) output.push(data.content.replace(/^#{1,6}\s+/gm, ''));
      else if (data.label) output.push(`[${data.label}]`);
      else if (data.placeholder) output.push(`[${data.placeholder}]`);
      if (data.components) visit(data.components);
      if (data.accessory) visit([data.accessory]);
    }
  };
  visit(components);
  return output.join('\n');
}

async function buildTicketTranscript(channel, info, closeDetails = null) {
  const messages = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    const oldestId = [...batch.keys()].reduce((oldest, id) => !oldest || BigInt(id) < BigInt(oldest) ? id : oldest, null);
    if (!oldestId || oldestId === before || batch.size < 100) break;
    before = oldestId;
  }
  messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const configuredStaffRoleIds = new Set(getTicketStaffRoles(channel.guildId).map(({ role_id: id }) => id));
  if (info.support) configuredStaffRoleIds.add(info.support);
  const staffParticipants = new Map();
  for (const message of messages) {
    const authorId = message.author?.id;
    if (!authorId || authorId === info.owner || message.author.bot) continue;
    const member = message.member ?? channel.guild.members.cache.get(authorId);
    if (!member) continue;
    const hasConfiguredStaffRole = member.roles.cache.some((role) => configuredStaffRoleIds.has(role.id));
    if (!hasConfiguredStaffRole && !memberIsStaff(member, info)) continue;
    staffParticipants.set(authorId, {
      id: authorId,
      name: (member.displayName ?? message.author.globalName ?? message.author.username ?? authorId).slice(0, 100),
    });
  }
  const openingDetails = messages.flatMap((message) => [
    message.content ?? '', transcriptComponentText(message.components),
  ]).map((text) => text.match(/(?:^|\n)(?:#{1,6}\s*)?(?:Giveaway Claim Details|Giveaway Sponsor Details|Member Report Details|Staff Report Details|Advertisement Details|Support Details)\n[\s\S]*?(?=\n(?:#{1,6}\s*)?Ticket Rules|$)/)?.[0]?.trim())
    .find(Boolean) ?? '';
  const rows = messages.map((message) => {
    const authorName = message.member?.displayName ?? message.author?.tag ?? message.author?.username ?? 'Unknown user';
    const time = new Date(message.createdTimestamp);
    const dateText = time.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    const contents = [message.content, transcriptComponentText(message.components)].filter(Boolean).join('\n');
    const embeds = message.embeds.map((embed) => [embed.title, embed.description,
      ...(embed.fields ?? []).flatMap((field) => [field.name, field.value])]
      .filter(Boolean).join('\n')).filter(Boolean);
    const attachments = [...message.attachments.values()].map((attachment) => {
      let href = '';
      try {
        const url = new URL(attachment.url);
        if (url.protocol === 'https:') href = url.href;
      } catch { /* Skip malformed attachment URLs. */ }
      return `- ${attachment.name || 'Attachment'}${href ? ` (${href})` : ''} (${Math.ceil(attachment.size / 1024)} KB)`;
    });
    return [
      `[${dateText}] ${authorName}`,
      contents || (!embeds.length && !attachments.length ? '[No text content]' : ''),
      ...embeds.map((embed) => `Embed:\n${embed}`),
      ...(attachments.length ? [`Attachments:\n${attachments.join('\n')}`] : []),
    ].filter(Boolean).join('\n');
  }).join('\n');
  const owner = await channel.guild.members.fetch(info.owner).catch(() => null);
  const ownerName = owner?.displayName ?? owner?.user?.tag ?? info.owner;
  const category = categories.find((item) => item.value === info.type)?.label ?? info.type ?? 'Ticket';
  const transcript = [
    'TICKET TRANSCRIPT',
    `Channel: #${channel.name}`,
    `Ticket ID: ${channel.id}`,
    `Category: ${category}`,
    `Opened by: ${ownerName}`,
    ...(closeDetails ? [
      `Closed by: ${closeDetails.user.tag ?? closeDetails.user.username ?? closeDetails.user.id}`,
      `Reason: ${closeDetails.reason || 'None'}`,
    ] : []),
    `Saved: ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`,
    '',
    rows || 'No messages were found in this ticket.',
  ].join('\n');
  const safeName = channel.name.replace(/[^a-z0-9_-]/gi, '-').slice(0, 60) || 'ticket';
  return {
    attachment: Buffer.from(transcript, 'utf8'),
    filename: `${safeName}-${channel.id}.txt`,
    messageCount: messages.length,
    openingDetails,
    staffParticipants: [...staffParticipants.values()],
  };
}

function ticketEventEmbed(channel, info, event, actor, details = '', transcriptUrl = null) {
  const actorId = typeof actor === 'string' ? actor : actor?.id;
  const actorName = typeof actor === 'string' ? `<@${actor}>` : actor?.tag ?? actor?.username ?? actor?.displayName ?? 'System';
  const category = categories.find((item) => item.value === info.type)?.label ?? info.type ?? 'Ticket';
  const eventColor = event.toLowerCase().includes('close')
    ? 0xed4245
    : event === 'Ticket Renamed' ? 0x57f287
      : event === 'Ticket Opened' ? 0xfee75c
        : 0x5865f2;
  const embed = new EmbedBuilder().setColor(0xd4af37)
    .setTitle(event)
    .setDescription(`**Ticket:** ${transcriptUrl ? `[#${channel.name}](${transcriptUrl})` : `<#${channel.id}>`}\n**Ticket ID:** \`${channel.id}\`\n**Category:** ${category}\n**Opened by:** <@${info.owner}>\n**By:** ${actorId ? `<@${actorId}>` : actorName}`)
    .setTimestamp(new Date());
  if (details && event === 'Ticket Closed') {
    const [closeDetails, formDetails] = details.split('\n\nOpening form answers:\n');
    embed.addFields({ name: 'Close Details', value: closeDetails.slice(0, 1024) });
    if (formDetails) embed.addFields({ name: 'Ticket Form Answers', value: formDetails.slice(0, 1024) });
  } else if (details) {
    embed.addFields({
      name: event === 'Ticket Opened' ? 'Opening Details' : 'Details',
      value: details.slice(0, 1024),
    });
  }
  return embed;
}

function ticketRatingEmbed(rating, staffId = null, stars = null) {
  const staff = rating.staff.find((member) => member.id === staffId);
  const description = !rating.staff.length
    ? 'No staff member sent a message in this ticket, so there is no one to rate.'
    : staff
    ? `How would you rate the help from <@${staff.id}>? Choose **1 to 5 stars**${stars ? ` — **${stars}/5**` : ''}.`
    : 'Pick the staff member who helped you, then rate them from **1 to 5 stars**.';
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle('⭐ How did we do?')
    .setDescription(description)
    .addFields({ name: 'Ticket', value: `#${rating.ticketName} · ${rating.staff.length} staff on this ticket` }));
}

function ticketRatingStaffRow(rating, page = 0) {
  if (!rating.staff.length) return null;
  const picker = new StringSelectMenuBuilder()
    .setCustomId(`${prefix}rating-staff:${rating.ticketId}`)
    .setPlaceholder('Choose staff to rate')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(rating.staff.slice(page * 25, (page + 1) * 25).map(({ id, name }) => ({ label: name, value: id })));
  return new ActionRowBuilder().addComponents(picker);
}

function ticketRatingStaffComponents(rating, page = 0) {
  const rows = [];
  const picker = ticketRatingStaffRow(rating, page);
  if (picker) rows.push(picker);
  const pageCount = Math.ceil(rating.staff.length / 25);
  if (pageCount > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}rating-page:${rating.ticketId}:${page - 1}`)
        .setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
      new ButtonBuilder().setCustomId(`${prefix}rating-page:${rating.ticketId}:${page + 1}`)
        .setLabel(`More staff (${page + 1}/${pageCount})`).setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1),
    ));
  }
  return rows;
}

function ticketRatingStarsRow(ticketId, staffId) {
  return new ActionRowBuilder().addComponents(...[1, 2, 3, 4, 5].map((stars) =>
    new ButtonBuilder()
      .setCustomId(`${prefix}rating-star:${ticketId}:${staffId}:${stars}`)
      .setLabel(`${stars} ⭐`)
      .setStyle(ButtonStyle.Secondary)));
}

function ticketRatingReasonModal(ticketId, staffId, stars) {
  return new ModalBuilder()
    .setCustomId(`${prefix}rating-reason:${ticketId}:${staffId}:${stars}`)
    .setTitle('Add optional feedback')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Reason (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder('Share what went well.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('improvement')
        .setLabel('What should staff improve? (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder('What could the staff member do better?')),
    );
}

async function sendTicketClosureDm(channel, info, transcript, closeDetails = null) {
  const category = categories.find((item) => item.value === info.type)?.label ?? info.type ?? 'Ticket';
  const rating = createTicketRating({
    ticketId: channel.id,
    guildId: channel.guildId,
    ownerId: info.owner,
    ticketName: channel.name,
    category,
    staff: transcript.staffParticipants,
  });
  const opener = await channel.client.users.fetch(info.owner);
  const dm = await opener.createDM();
  await dm.send({
    content: info.type === 'spawner' && closeDetails
      ? `Your market ticket was closed by <@${closeDetails.user.id}>.\n**Reason:** ${closeDetails.reason || 'None'}\nYour transcript is attached.`
      : `Your **${category}** ticket transcript is attached.`,
    files: [new AttachmentBuilder(transcript.attachment, { name: transcript.filename })],
    allowedMentions: { parse: [] },
  });
  await dm.send({
    embeds: [ticketRatingEmbed(rating)],
    components: ticketRatingStaffComponents(rating),
    allowedMentions: { parse: [] },
  });
}

async function deliverTicketRating(client, rating, staffId, stars, reason, improvement) {
  const logChannelId = getTicketLogChannels(rating.guildId).report_channel_id;
  const starsText = `${'⭐'.repeat(stars)} (${stars}/5)`;
  const embed = new EmbedBuilder().setColor(0xd4af37)
    .setTitle('Ticket Staff Rating')
    .setDescription(`**Ticket:** #${rating.ticketName}\n**Category:** ${rating.category}\n**Opened by:** <@${rating.ownerId}>\n**Staff member:** <@${staffId}>`)
    .addFields(
      { name: 'Rating', value: starsText, inline: true },
      { name: 'Reason', value: reason.trim() || 'None' },
      { name: 'What staff can improve', value: improvement.trim() || 'None' },
    )
    .setTimestamp();
  const logResult = (async () => {
    if (!logChannelId) throw new Error('High-staff rating log channel is not set; configure it with /configurelogs.');
    const logChannel = client.channels.cache.get(logChannelId) ?? await client.channels.fetch(logChannelId);
    if (!logChannel?.isSendable() || logChannel.guildId !== rating.guildId) {
      throw new Error('The configured high-staff rating log channel is unavailable.');
    }
    await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  })();
  const staffDmResult = (async () => {
    const staff = client.users.cache.get(staffId) ?? await client.users.fetch(staffId);
    await staff.send({
      content: `Hi, you just got rated by <@${rating.ownerId}>.`,
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  })();
  const [logOutcome, dmOutcome] = await Promise.allSettled([logResult, staffDmResult]);
  if (logOutcome.status === 'rejected') {
    console.error(`Could not log the ticket rating for ${rating.ticketId} to the high-staff channel.`, logOutcome.reason?.code ?? logOutcome.reason?.message ?? '');
  }
  if (dmOutcome.status === 'rejected') {
    console.error(`Could not DM the ticket rating to staff member ${staffId}.`, dmOutcome.reason?.code ?? dmOutcome.reason?.message ?? '');
  }
}

async function writeTicketLog(channel, info, event, actor, details = '', file = null) {
  const destinationId = ticketLogChannelId(channel.guildId, info.type);
  if (!destinationId) throw new Error(`Configure the ${privateReportTypes.has(info.type) ? 'Reports' : 'General'} ticket log channel with /configurelogs first.`);
  const destination = channel.guild.channels.cache.get(destinationId) ?? await channel.guild.channels.fetch(destinationId).catch(() => null);
  if (!destination?.isSendable()) throw new Error('The configured ticket log channel is unavailable.');
  const loggedMessage = await destination.send({
    embeds: [ticketEventEmbed(channel, info, event, actor, details)],
    ...(file ? { files: [new AttachmentBuilder(file.attachment, { name: file.filename })] } : {}),
    allowedMentions: { parse: [] },
  });
  if (event === 'Ticket Closed' && file) {
    const transcript = loggedMessage.attachments.find((attachment) => attachment.name === file.filename);
    if (transcript) {
      await loggedMessage.edit({
        embeds: [ticketEventEmbed(channel, info, event, actor, details, transcript.url)],
        allowedMentions: { parse: [] },
      });
    }
  }
}

function logTicketEvent(channel, info, event, actor, details = '') {
  return writeTicketLog(channel, info, event, actor, details).catch((error) => {
    console.error(`Could not log ticket event “${event}”.`, error.code ?? error.message ?? '');
  });
}

function ticketRenamePanel(user, name) {
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setDescription(`✏️ <@${user.id}> renamed this ticket to **${name}**.`));
}

function findOpenTicket(guild, userId, type) {
  if (!oneOpenTicketPerCategory.has(type)) return null;
  return guild.channels.cache.find((channel) => {
    const info = ticketInfo(channel);
    return info?.owner === userId && info.type === type && !info.closed;
  });
}

function memberIsStaff(member, info, permissions = member?.permissions) {
  return Boolean(hasBotAdminRole(member) || member?.roles?.cache?.has(info.support) ||
    member?.roles?.includes?.(info.support) ||
    permissions?.has?.(PermissionFlagsBits.ManageChannels));
}

const ticketClaimLocks = new Map();

async function withTicketClaimLock(channelId, operation) {
  const previous = ticketClaimLocks.get(channelId);
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  ticketClaimLocks.set(channelId, current);
  if (previous) await previous;
  try {
    return await operation();
  } finally {
    if (ticketClaimLocks.get(channelId) === current) ticketClaimLocks.delete(channelId);
    release();
  }
}

function replaceTopicFields(channel, updates) {
  const parts = (channel.topic ?? '').split(';').filter((part) =>
    !Object.hasOwn(updates, part.split('=')[0]));
  for (const [key, value] of Object.entries(updates)) {
    if (value) parts.push(`${key}=${value}`);
  }
  return parts.join(';');
}

function currentTicketClaimer(channel, info = ticketInfo(channel)) {
  const saved = getTicketClaimState(channel.id);
  return saved ? (saved.claimer_id ?? '') : (info?.claim ?? '');
}

function staffPriority(member, priorities) {
  return [...member.roles.cache.keys()].reduce((highestRank, roleId) => {
    const priority = priorities.get(roleId);
    return priority === undefined ? highestRank : Math.min(highestRank ?? priority, priority);
  }, null);
}

async function restoreTicketMemberLocks(channel) {
  for (const { user_id: userId, original_send_state: originalState } of getTicketMemberLocks(channel.id)) {
    try {
      const overwrite = channel.permissionOverwrites.cache.get(userId);
      if (!overwrite) {
        deleteTicketMemberLock(channel.id, userId);
        continue;
      }
      const sendBit = PermissionFlagsBits.SendMessages;
      const otherAllow = overwrite.allow.bitfield & ~sendBit;
      const otherDeny = overwrite.deny.bitfield & ~sendBit;
      if (originalState === -1 && otherAllow === 0n && otherDeny === 0n) {
        await channel.permissionOverwrites.delete(userId, 'Restoring ticket access after unclaim');
      } else {
        await channel.permissionOverwrites.edit(userId, {
          SendMessages: originalState === 1 ? true : originalState === 0 ? false : null,
        }, { reason: 'Restoring ticket access after unclaim' });
      }
      deleteTicketMemberLock(channel.id, userId);
    } catch (error) {
      console.error(`Could not restore ticket access for member ${userId}.`, error.code ?? error.message ?? '');
    }
  }
}

async function applyTicketFirstLocks(channel, claimerId) {
  if (!isLockFirstEnabled(channel.guildId)) return;
  const info = ticketInfo(channel);
  const configuredRoles = getTicketStaffRoles(channel.guildId);
  if (!info || !configuredRoles.length) return;
  const priorities = new Map(configuredRoles.map(({ role_id: roleId, priority }) => [roleId, priority]));
  const members = await channel.guild.members.fetch().catch(() => channel.guild.members.cache);
  const claimer = members.get(claimerId) ?? await channel.guild.members.fetch(claimerId).catch(() => null);
  const claimerPriority = claimer && staffPriority(claimer, priorities);
  if (claimerPriority === null || claimerPriority === undefined) {
    console.warn(`Ticket lock skipped for ${channel.id}: the claimer has no configured staff rank.`);
    return;
  }
  for (const member of members.values()) {
    if (member.user.bot || member.id === info.owner || member.id === claimerId || hasBotAdminRole(member, channel.guildId)) continue;
    const priority = staffPriority(member, priorities);
    if (priority === null || priority < claimerPriority) continue;
    const existing = getTicketMemberLocks(channel.id).find((lock) => lock.user_id === member.id);
    if (!existing) {
      const overwrite = channel.permissionOverwrites.cache.get(member.id);
      const originalState = overwrite?.allow.has(PermissionFlagsBits.SendMessages) ? 1
        : overwrite?.deny.has(PermissionFlagsBits.SendMessages) ? 0 : -1;
      saveTicketMemberLock(channel.id, member.id, originalState);
    }
    try {
      await channel.permissionOverwrites.edit(member.id, { SendMessages: false }, {
        reason: `Locked below ticket claimer ${claimerId}`,
      });
    } catch (error) {
      console.error(`Could not lock ticket access for member ${member.id}.`, error.code ?? error.message ?? '');
    }
  }
}

function messageComponentJson(message) {
  return message.components.map((component) => component.toJSON?.() ?? component);
}

function withoutClaimButtons(message) {
  const components = messageComponentJson(message);
  const container = components.find((component) => component.type === 17);
  if (!container?.components) return null;
  let changed = false;
  container.components = container.components.map((component) => {
    if (component.type !== 1 || !Array.isArray(component.components)) return component;
    const filtered = component.components.filter((child) =>
      child.custom_id !== `${prefix}claim` && child.custom_id !== `${prefix}unclaim`);
    if (filtered.length !== component.components.length) changed = true;
    return { ...component, components: filtered };
  }).filter((component) => component.type !== 1 || component.components?.length);
  return changed ? components : null;
}

function claimButtonComponents(message, claimed, autoClaim = false) {
  const info = ticketInfo(message.channel);
  if (info && hidesClaimButton(info.type)) return null;
  const components = messageComponentJson(message);
  const container = components.find((component) => component.type === 17);
  if (!container) {
    const row = components.find((component) => component.type === 1 &&
      component.components?.some((child) => child.custom_id === `${prefix}claim` || child.custom_id === `${prefix}unclaim`));
    const button = row?.components?.find((child) => child.custom_id === `${prefix}claim` || child.custom_id === `${prefix}unclaim`);
    if (!button) return null;
    button.custom_id = `${prefix}${claimed ? 'unclaim' : 'claim'}`;
    button.label = claimed ? 'Unclaim' : autoClaim ? 'Auto Claim' : 'Claim';
    button.style = claimed || autoClaim ? ButtonStyle.Secondary : ButtonStyle.Primary;
    button.disabled = !claimed && autoClaim;
    return components;
  }
  let row = container?.components?.find((component) => component.type === 1 &&
    component.components?.some((child) => child.custom_id === `${prefix}claim` || child.custom_id === `${prefix}unclaim`));
  if (!row) {
    row = container?.components?.find((component) => component.type === 1 &&
      component.components?.some((child) => child.custom_id === `${prefix}close`) &&
      component.components?.some((child) => child.custom_id === `${prefix}request-close`));
    if (row && row.components.length < 5) {
      row.components.unshift({ type: 2, style: ButtonStyle.Primary, label: 'Claim', custom_id: `${prefix}claim` });
    }
  }
  const button = row?.components?.find((child) => child.custom_id === `${prefix}claim` || child.custom_id === `${prefix}unclaim`);
  if (!button) return null;
  button.custom_id = `${prefix}${claimed ? 'unclaim' : 'claim'}`;
  button.label = claimed ? 'Unclaim' : autoClaim ? 'Auto Claim' : 'Claim';
  button.style = claimed || autoClaim ? ButtonStyle.Secondary : ButtonStyle.Primary;
  button.disabled = !claimed && autoClaim;
  return components;
}

function ticketClaimStatusPanel(userId, claimed, notifyRoleId = null) {
  const status = claimed ? '🔒 claimed' : '🔓 unclaimed';
  const content = !claimed && notifyRoleId
    ? '🔓 This ticket is now unclaimed by <@' + userId + '>.\n' +
      'Please check with the customer to see if they still need anything. <@&' + notifyRoleId + '>'
    : `<@${userId}> ${status} this ticket.` + '\u2003'.repeat(20);
  return new ContainerBuilder()
    .setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
}

export async function sendTicketClaimStatus(channel, userId, claimed, notifyRoleId = null) {
  await channel.send({
    flags: MessageFlags.IsComponentsV2,
    components: [ticketClaimStatusPanel(userId, claimed, notifyRoleId)],
    allowedMentions: notifyRoleId ? { parse: [], roles: [notifyRoleId] } : { parse: [] },
  });
}

async function updateClaimButton(channel, info, claimed, knownPanel = null, editPanel = null) {
  const panel = knownPanel ?? (info.panel ? await channel.messages.fetch(info.panel).catch(() => null) : null);
  if (!panel) return;
  const components = claimButtonComponents(panel, claimed, isFirstStaffMessageClaimEnabled(channel.guildId));
  if (!components) return;
  if (editPanel) await editPanel({ components, allowedMentions: { parse: [] } });
  else await panel.edit({ components, allowedMentions: { parse: [] } });
}

export async function syncTicketClaimPanels(guild, trustedSpawnerTicketIds = new Set(), spawnerPanelSettings = new Map()) {
  await guild.channels.fetch?.();
  let updated = 0;
  for (const channel of guild.channels.cache.values()) {
    const info = ticketInfo(channel);
    if (!info || channel.type !== ChannelType.GuildText) continue;
    try {
      if (info.type === 'spawner') {
        const removed = await removeSpawnerCloseButtons(channel, trustedSpawnerTicketIds.has(channel.id), spawnerPanelSettings.get(channel.id));
        if (removed) console.log(`Updated ${removed} spawner panel(s) in ${channel.id}.`);
        continue;
      }
      if (hidesClaimButton(info.type)) {
        ensureTicketClaimState(channel.id, guild.id, info.claim || null, info.firstClaim || info.claim || null);
        const savedClaim = getTicketClaimState(channel.id);
        if (privateReportTypes.has(info.type) && savedClaim?.claimer_id && tryClearTicketClaim(channel.id, savedClaim.claimer_id)) {
          await channel.setTopic(replaceTopicFields(channel, {
            claim: '', firstClaim: savedClaim.first_claimer_id ?? info.firstClaim,
          }));
          await restoreTicketMemberLocks(channel);
        }
        let reportPanel = info.panel ? await channel.messages.fetch(info.panel).catch(() => null) : null;
        if (!reportPanel) {
          const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
          reportPanel = recent?.find((message) => {
            const serialized = JSON.stringify(messageComponentJson(message));
            return serialized.includes(`${prefix}close`) && serialized.includes(`${prefix}request-close`);
          }) ?? null;
        }
        const components = reportPanel && withoutClaimButtons(reportPanel);
        if (components) {
          await reportPanel.edit({ components, allowedMentions: { parse: [] } });
          updated += 1;
        }
        continue;
      }
      ensureTicketClaimState(channel.id, guild.id, info.claim || null, info.firstClaim || info.claim || null);
      const savedClaim = getTicketClaimState(channel.id);
      let panel = info.panel ? await channel.messages.fetch(info.panel).catch(() => null) : null;
      if (!panel) {
        const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
        panel = recent?.find((message) => {
          const components = messageComponentJson(message);
          const serialized = JSON.stringify(components);
          return serialized.includes(`${prefix}close`) && serialized.includes(`${prefix}request-close`);
        }) ?? null;
      }
      if (!panel) continue;
      const components = claimButtonComponents(panel, Boolean(savedClaim?.claimer_id),
        isFirstStaffMessageClaimEnabled(guild.id));
      if (!components) continue;
      await panel.edit({ components });
      if (info.panel !== panel.id) await channel.setTopic(replaceTopicFields(channel, { panel: panel.id }));
      updated += 1;
    } catch (error) {
      console.error(`Could not add a claim button to ticket ${channel.id}.`, error.code ?? error.message ?? '');
    }
  }
  return updated;
}

async function removeSpawnerCloseButtons(channel, trusted = false, settings = null) {
  let before;
  let updated = 0;
  for (;;) {
    const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    for (const message of messages.values()) {
      if (message.author.id !== channel.client.user.id) continue;
      let components = JSON.parse(JSON.stringify(messageComponentJson(message)));
      const isTradingGuide = components.some(component => component.type === 17 &&
        component.components?.some(child => child.type === 10 && child.content?.trim() === '# Read before trading'));
      if (isTradingGuide && message.deletable) {
        await message.delete();
        updated++;
        continue;
      }
      if (!message.editable) continue;
      let changed = false;
      if (JSON.stringify(components).includes('market:idle-renew:')) {
        const updateInactivity = component => {
          if (component.custom_id?.startsWith('market:idle-renew:') && component.label !== 'Still looking for trade?') {
            component.label = 'Still looking for trade?';
            changed = true;
          }
          if (typeof component.content === 'string') {
            const content = component.content.replace(/Press (?:Keep Ticket Open|Renew Order) to continue the trade, or Cancel Trade to close the ticket\./g,
              'Press Still looking for trade? to continue the trade, or Cancel Trade to close the ticket.');
            if (content !== component.content) { component.content = content; changed = true; }
          }
          for (const child of component.components ?? []) updateInactivity(child);
          if (component.accessory) updateInactivity(component.accessory);
        };
        components.forEach(updateInactivity);
      }
      components = components.map(component => {
        const sideLayout = component.type === 17 && settings ? spawnerTradeSideLayout(component, settings) : null;
        if (component.type === 17 && settings && !sideLayout && JSON.stringify(component).includes('market:trade-complete:') &&
            !/# Spawner (?:order|ticket) -/.test(JSON.stringify(component))) {
          console.warn('Could not migrate spawner panel in ' + channel.id + '; legacy layout needs inspection.');
        }
        if (sideLayout) changed = true;
        const result = sideLayout ?? component;
        if (result.type === 17 && settings && restorePreviousSpawnerControls(result)) changed = true;
        if (result.type === 17 && settings && addSpawnerBlacklistButton(result)) changed = true;
        if (result.type === 17 && settings && revertSpawnerTradeControlOrder(result)) changed = true;
        if (result.type === 17 && settings && moveSpawnerCompleteBetweenControls(result)) changed = true;
        if (result.type === 17 && settings && compactSpawnerCompleteSection(result)) changed = true;
        if (result.type === 17 && settings && tightenSpawnerTradePanel(result)) changed = true;
        if (result.type === 17 && settings && addSpawnerTicketType(result, settings.name)) changed = true;
        if (result.type === 17 && settings && styleSpawnerTicketIdentity(result)) changed = true;
        if (result.type === 17 && settings && addSpawnerTicketThumbnail(result, settings.icon)) changed = true;
        if (result.type === 17 && equalizeSpawnerTradeButtons(result)) changed = true;
        if (result.type === 17 && settings && addSpawnerTeamClaimButton(result, settings)) changed = true;
        if (result.type === 17 && settings?.kind === 'team' && setSpawnerTicketClaimStatus(result, settings.trade_staff_id)) changed = true;
        if (result.type === 17 && settings && /# Spawner (?:order|ticket) -/.test(JSON.stringify(result)) &&
            addSpawnerPaymentBreakdown(result, settings.side)) changed = true;
        return result;
      });
      const strip = items => items.map(component => {
        if (settings?.kind === 'team' && component.type === 10 &&
            component.content?.includes('**Status** · Waiting for Spawner Team')) {
          changed = true;
          return { ...component, content: component.content.replace('**Status** · Waiting for Spawner Team', '**Status** · In progress') };
        }
        if (component.type === 10 && typeof component.content === 'string' && component.content.includes('# Spawner order - ')) {
          changed = true;
          return { ...component, content: component.content.replace('# Spawner order - ', '# Spawner ticket - ') };
        }
        if (trusted && component.type === 10 && typeof component.content === 'string' &&
            component.content.includes('\n**Inactivity** · Reminder after 24 hours')) {
          changed = true;
          return { ...component, content: component.content.replace('\n**Inactivity** · Reminder after 24 hours', '') };
        }
        if (component.type === 10 && typeof component.content === 'string' &&
            component.content.includes('Use Request Middleman or Report Issue to notify high staff.')) {
          changed = true;
          return { ...component, content: component.content.replace(
            'Use Request Middleman or Report Issue to notify high staff.', 'Use Report Issue to notify high staff.') };
        }
        if (component.type === 1 && Array.isArray(component.components)) {
          const ids = component.components.map(button => button.custom_id);
          const closePair = ids.includes(prefix + 'close') && ids.includes(prefix + 'request-close');
          const middleman = id => typeof id === 'string' && id.startsWith('market:trade-middleman:');
          if (closePair || ids.some(middleman)) {
            changed = true;
            return { ...component, components: component.components.filter(button =>
              !middleman(button.custom_id) && !(closePair && [prefix + 'close', prefix + 'request-close'].includes(button.custom_id))) };
          }
        }
        if (Array.isArray(component.components)) return { ...component, components: strip(component.components) };
        return component;
      }).filter(component => component.type !== 1 || component.components?.length);
      const cleaned = strip(components);
      if (changed) {
        await message.edit({ components: cleaned, allowedMentions: { parse: [] } });
        updated++;
      }
    }
    if (messages.size < 100) break;
    before = messages.last().id;
  }
  return updated;
}

async function syncTicketAdminAccess(channel, info, previousRole = null) {
  const role = configuredTicketAdminRole(channel.guild);
  if (previousRole && previousRole !== role && previousRole !== info.support &&
      channel.permissionOverwrites.cache.has(previousRole)) {
    await channel.permissionOverwrites.delete(previousRole, 'Remove previous bot admin ticket access');
  }
  if (!role || role === info.support) return;
  const current = channel.permissionOverwrites.cache.get(role);
  const required = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
  if (!current?.allow.has(required)) {
    await channel.permissionOverwrites.edit(role, adminTicketAccess, { reason: 'Grant bot admins ticket access' });
  }
}

export async function syncBotAdminTicketAccess(guild, previousRole = null) {
  await guild.channels.fetch?.();
  for (const channel of guild.channels.cache.values()) {
    const info = ticketInfo(channel);
    if (!info || channel.type !== ChannelType.GuildText) continue;
    try { await syncTicketAdminAccess(channel, info, previousRole); }
    catch (error) { console.warn('Could not sync bot admin ticket access.', channel.id, error.code ?? error.message); }
  }
}

export async function syncTicketLockState(guild) {
  let updated = 0;
  for (const channel of guild.channels.cache.values()) {
    let info = ticketInfo(channel);
    if (!info || channel.type !== ChannelType.GuildText) continue;
    try {
      await syncTicketAdminAccess(channel, info);
      const highStaffRoleId = highStaffTicketTypes.has(info.type) ? getTicketPrimaryHighStaffRole(guild.id) : null;
      if (highStaffRoleId && guild.roles.cache.has(highStaffRoleId) && info.support !== highStaffRoleId) {
        if (guild.roles.cache.has(info.support)) {
          await channel.permissionOverwrites.edit(info.support, { ViewChannel: false }, {
            reason: 'Restrict private tickets to the primary high staff role',
          });
        }
        await channel.permissionOverwrites.edit(highStaffRoleId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        }, { reason: 'Grant primary high staff access to private tickets' });
        await channel.setTopic(replaceTopicFields(channel, { support: highStaffRoleId }));
        info = { ...info, support: highStaffRoleId };
      }
      const ticketMediaPermissions = {
        SendMessages: true,
        AttachFiles: true,
        EmbedLinks: true,
      };
      await channel.permissionOverwrites.edit(info.owner, ticketMediaPermissions, {
        reason: 'Ensure ticket opener can send messages, files, and embeds',
      });
      if (guild.roles.cache.has(info.support)) {
        await channel.permissionOverwrites.edit(info.support, ticketMediaPermissions, {
          reason: 'Ensure ticket staff can send messages, files, and embeds',
        });
      }
      await restoreTicketMemberLocks(channel);
      const claimerId = currentTicketClaimer(channel, info);
      if (isLockFirstEnabled(guild.id) && claimerId) await applyTicketFirstLocks(channel, claimerId);
      updated += 1;
    } catch (error) {
      console.error(`Could not sync ticket locks for ${channel.id}.`, error.code ?? error.message ?? '');
    }
  }
  return updated;
}

async function assignTicketClaim(channel, userId, source = 'manual', panelMessage = null, editPanel = null) {
  return withTicketClaimLock(channel.id, async () => {
    const info = ticketInfo(channel);
    if (!info) return false;
    if (isFirstStaffMessageClaimEnabled(channel.guildId) !== (source === 'auto')) return false;
    ensureTicketClaimState(channel.id, channel.guildId, info.claim || null, info.firstClaim || info.claim || null);
    const previous = getTicketClaimState(channel.id);
    if (previous?.claimer_id) return false;
    const result = trySetTicketClaim(channel.id, channel.guildId, userId);
    if (!result) return false;
    const firstClaim = result.first_claimer_id ?? previous?.first_claimer_id ?? userId;
    await channel.setTopic(replaceTopicFields(channel, { claim: userId, firstClaim })).catch((error) => {
      console.error('Could not update the ticket claim topic.', error.code ?? error.message ?? '');
    });
    if (!previous?.first_claimer_id) {
      recordTicketPoints({ guildId: channel.guildId, ticketId: channel.id, actorId: userId,
        claimantId: userId, action: 'first-claim', points: 1 });
    }
    await updateClaimButton(channel, ticketInfo(channel), true, panelMessage, editPanel);
    await sendTicketClaimStatus(channel, userId, true).catch((error) => {
      console.error('Could not send the ticket claim status.', error.code ?? error.message ?? '');
    });
    await logTicketEvent(channel, ticketInfo(channel) ?? info, 'Ticket Claimed', userId,
      source === 'auto' ? 'Claimed by the first staff message.' : 'Claimed from the ticket panel.');
    try {
      await restoreTicketMemberLocks(channel);
      await applyTicketFirstLocks(channel, userId);
    } catch (error) {
      console.error('Could not lock lower-ranked staff in the ticket.', error.code ?? error.message ?? '');
    }
    return true;
  });
}

async function removeTicketClaim(channel, userId, panelMessage = null, editPanel = null, actorId = userId) {
  return withTicketClaimLock(channel.id, async () => {
    const info = ticketInfo(channel);
    if (!info) return false;
    ensureTicketClaimState(channel.id, channel.guildId, info.claim || null, info.firstClaim || info.claim || null);
    const state = getTicketClaimState(channel.id);
    if (state?.claimer_id !== userId || !tryClearTicketClaim(channel.id, userId)) return false;
    await channel.setTopic(replaceTopicFields(channel, { claim: '', firstClaim: state.first_claimer_id ?? info.firstClaim })).catch((error) => {
      console.error('Could not clear the ticket claim topic.', error.code ?? error.message ?? '');
    });
    await restoreTicketMemberLocks(channel);
    await sendTicketClaimStatus(channel, actorId, false).catch((error) => {
      console.error('Could not send the ticket unclaim status.', error.code ?? error.message ?? '');
    });
    await updateClaimButton(channel, ticketInfo(channel) ?? info, false, panelMessage, editPanel);
    await logTicketEvent(channel, ticketInfo(channel) ?? info, 'Ticket Unclaimed', actorId);
    return true;
  });
}

function awardTicketAction(channel, info, actorId, action, points) {
  recordTicketPoints({ guildId: channel.guildId, ticketId: channel.id, actorId,
    claimantId: currentTicketClaimer(channel, info) || null, action, points });
}

export async function handleTicketStaffMessage(message) {
  if (!message.guild || !message.member || message.author.bot) return false;
  if (!isFirstStaffMessageClaimEnabled(message.guildId)) return false;
  const info = ticketInfo(message.channel);
  if (info && privateReportTypes.has(info.type)) return false;
  if (!info || currentTicketClaimer(message.channel, info) || !memberIsStaff(message.member, info)) return false;
  try {
    await assignTicketClaim(message.channel, message.author.id, 'auto');
  } catch (error) {
    console.error('Could not automatically claim the ticket.', error.code ?? error.message ?? '');
  }
  return true;
}

function ticketCountdownPanel(userId, seconds, reason = 'None') {
  const status = seconds === null
    ? 'Closing ticket…'
    : `Deleting in **${seconds}s**`;
  const safeReason = String(reason || 'None').replace(/@/g, '@\u200b').replace(/\s*\n\s*/g, ' ');
  return new ContainerBuilder()
    .setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `🔒 **Ticket Closed**\n<@${userId}> · ${status}${'\u2003'.repeat(20)}🔒\n-# Reason: ${safeReason}`,
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}cancel-close`).setLabel('Cancel Close').setStyle(ButtonStyle.Danger),
    ));
}

async function beginTicketClose(channel, user, sendInitial, editPanel, awardPoints = true, closeReason = 'None') {
  if (ticketsDeleting.has(channel.id)) throw new Error('This ticket is already being deleted.');
  const info = ticketInfo(channel);
  if (!info) throw new Error('This is not a ticket channel.');
  if (!ticketLogChannelId(channel.guildId, info.type)) {
    throw new Error(`Set the ${privateReportTypes.has(info.type) ? 'Reports' : 'General'} log channel with /configurelogs before closing tickets.`);
  }
  ticketsDeleting.add(channel.id);
  ticketsCloseCancelled.delete(channel.id);
  const update = (seconds) => editPanel({
    components: [ticketCountdownPanel(user.id, seconds, closeReason)],
    allowedMentions: { parse: [] },
  });
  try {
    await sendInitial({
      components: [ticketCountdownPanel(user.id, null, closeReason)],
      allowedMentions: { parse: [] },
    });
    if (ticketsCloseCancelled.has(channel.id)) return;
    await update(5);
    for (let seconds = 4; seconds >= 1; seconds -= 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (ticketsCloseCancelled.has(channel.id)) return;
      await update(seconds);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (ticketsCloseCancelled.has(channel.id)) return;
    const transcript = await buildTicketTranscript(channel, info, { user, reason: closeReason });
    if (ticketsCloseCancelled.has(channel.id)) return;
    await channel.delete({ reason: `Ticket closed by ${user.tag ?? user.username ?? user.id}` });
    saveOpenedTicket(channel, info);
    saveClosedTicket(channel);
    clearCloseRequestTimer(channel.id);
    clearTicketCloseRequest(channel.id);
    clearTicketMemberLocks(channel.id);
    if (awardPoints) {
      awardTicketAction(channel, info, user.id, 'close', 2);
    }
    try {
      await writeTicketLog(channel, info, 'Ticket Closed', user,
        `Closed by: <@${user.id}>\nReason: ${closeReason || 'None'}${transcript.openingDetails ? `\n\nOpening form answers:\n${transcript.openingDetails.replace(/^(?:#{1,6}\s*)?(?:Giveaway Claim Details|Giveaway Sponsor Details|Member Report Details|Staff Report Details|Advertisement Details|Support Details)\n/, '')}` : ''}`,
        transcript);
    } catch (error) {
      console.error('Ticket was deleted, but its transcript could not be sent to the log channel.', error.code ?? error.message ?? '');
    }
    try {
      await sendTicketClosureDm(channel, info, transcript, { user, reason: closeReason });
    } catch (error) {
      console.error(`Ticket ${channel.id} was closed, but the opener could not receive the transcript and rating panel.`, error.code ?? error.message ?? '');
    }
    return true;
  } catch (error) {
    console.error('Could not complete the ticket countdown deletion.', error.code ?? error.message ?? '');
    await editPanel({
      components: [new ContainerBuilder().setAccentColor(0xd4af37)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          '## Could not save the transcript or close the ticket\nThis ticket is still open. Check the log channel and my permissions, then try again.',
        ))],
      allowedMentions: { parse: [] },
    }).catch(() => {});
    return false;
  } finally {
    ticketsCloseCancelled.delete(channel.id);
    ticketsDeleting.delete(channel.id);
  }
}

export async function closeUnansweredSpawnerTicket(channel, reason = 'No customer response within 24 hours') {
  let countdown;
  return beginTicketClose(channel, channel.client.user,
    async payload => { countdown = await channel.send({ flags: MessageFlags.IsComponentsV2, ...payload }); },
    payload => countdown?.edit(payload), false, reason);
}

export async function closeMarketTicket(channel, user, reason) {
  const info = ticketInfo(channel);
  if (info?.type !== 'spawner' || !info.order) throw new Error('This is not a market order ticket.');
  let countdown;
  return beginTicketClose(channel, user,
    async payload => { countdown = await channel.send({ flags: MessageFlags.IsComponentsV2, ...payload }); },
    payload => countdown?.edit(payload), false, reason);
}

export async function tryClaimSpawnerTicket(channel, userId) {
  const info = ticketInfo(channel);
  if (info?.type !== 'spawner') return false;
  return trySetTicketClaim(channel.id, channel.guildId, userId);
}

// Only close tickets explicitly linked to this spawner in the bot's ticket topic.
export async function closeLinkedSpawnerTickets(guild, spawnerKey, user, channelIds = []) {
  const channels = await guild.channels.fetch();
  const linked = [...channels.values()].filter(channel => {
    const info = ticketInfo(channel);
    return info && (channelIds.includes(channel.id) || info.spawner === spawnerKey || info.type === `spawner-${spawnerKey}`);
  });
  let closed = 0, failed = 0;
  for (const channel of linked) {
    try {
      let countdown;
      const result = await beginTicketClose(channel, user,
        async payload => { countdown = await channel.send({ flags: MessageFlags.IsComponentsV2, ...payload }); },
        payload => countdown?.edit(payload), false, 'Spawner out of stock');
      if (result) closed++;
      else failed++;
    } catch (error) {
      failed++;
      console.error('Could not close linked spawner ticket.', channel.id, error.code ?? error.message);
    }
  }
  return { closed, failed };
}

function clearCloseRequestTimer(ticketId) {
  const timer = closeRequestTimers.get(ticketId);
  if (timer) clearTimeout(timer);
  closeRequestTimers.delete(ticketId);
}

function scheduleCloseRequestTimeout(channel, request) {
  clearCloseRequestTimer(channel.id);
  if (!request?.due_at) return;
  const timer = setTimeout(async () => {
    closeRequestTimers.delete(channel.id);
    const activeRequest = getTicketCloseRequest(channel.id);
    if (!activeRequest || activeRequest.due_at !== request.due_at) return;
    if (activeRequest.due_at > Date.now()) {
      scheduleCloseRequestTimeout(channel, activeRequest);
      return;
    }
    if (!ticketInfo(channel)) {
      clearTicketCloseRequest(channel.id);
      return;
    }
    let countdownMessage;
    try {
      await beginTicketClose(channel, channel.client.user,
        async (payload) => {
          countdownMessage = await channel.send({ flags: MessageFlags.IsComponentsV2, ...payload });
        },
        (payload) => countdownMessage?.edit(payload),
        false,
        activeRequest.reason || 'None');
    } catch (error) {
      console.error(`Could not automatically close ticket ${channel.id} after its close-request timeout.`, error.code ?? error.message ?? '');
    }
  }, Math.min(2_147_000_000, Math.max(0, request.due_at - Date.now())));
  timer.unref?.();
  closeRequestTimers.set(channel.id, timer);
}

export function restoreTicketCloseRequests(guild) {
  let restored = 0;
  for (const channel of guild.channels.cache.values()) {
    const info = ticketInfo(channel);
    if (!info) continue;
    rememberTicketChannel(channel);
    let request = getTicketCloseRequest(channel.id);
    if (!request) continue;
    if (!request.due_at) continue;
    scheduleCloseRequestTimeout(channel, request);
    restored += 1;
  }
  return restored;
}

async function sendCloseRequest(channel, info, user, reason, timeoutMs, acknowledge) {
  if (info.closed) return acknowledge('This ticket is already closed.');
  if (getTicketCloseRequest(channel.id)) return acknowledge(PENDING_CLOSE_REQUEST_MESSAGE);
  const dueAt = timeoutMs ? Date.now() + timeoutMs : 0;
  if (!tryCreateTicketCloseRequest(channel.id, user.id, reason, dueAt)) {
    return acknowledge(PENDING_CLOSE_REQUEST_MESSAGE);
  }
  await acknowledge(dueAt
    ? `Close request sent. It will close <t:${Math.floor(dueAt / 1000)}:R> unless staff keeps it open.`
    : 'Close request sent with no automatic close timeout.');
  try {
    await channel.send({
      flags: MessageFlags.IsComponentsV2,
      components: [closeRequestPanel(info.owner, user.id, reason, dueAt)],
      allowedMentions: { users: [...new Set([info.owner, user.id])] },
    });
  } catch (error) {
    clearCloseRequestTimer(channel.id);
    clearTicketCloseRequest(channel.id);
    console.error('Could not send the close request.', error.code ?? error.message ?? '');
    await Promise.resolve(acknowledge('I could not send the close request. Check the bot’s channel permissions and try again.', true)).catch(() => {});
    return;
  }
  scheduleCloseRequestTimeout(channel, getTicketCloseRequest(channel.id));
  awardTicketAction(channel, info, user.id, 'close-request', 2);
  const topicWithoutOldRequest = channel.topic.split(';')
    .filter((part) => !part.startsWith('closeRequested='))
    .join(';');
  await channel.setTopic(`${topicWithoutOldRequest};closeRequested=${Date.now()}`).catch((error) => {
    console.error('Could not update the ticket close-request marker.', error.code ?? error.message ?? '');
  });
  await logTicketEvent(channel, info, 'Close Requested', user,
    `Reason: ${String(reason).replace(/@/g, '@\u200b')}\n${dueAt ? `Auto closes: <t:${Math.floor(dueAt / 1000)}:R>` : 'No automatic close timeout.'}`);
}

function normalizeTicketName(value) {
  return value.toLowerCase().trim().replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
}

async function renameTicketChannel(channel, name) {
  if (!channel?.guild || typeof channel.setName !== 'function') {
    throw new Error('This command needs to run in a ticket text channel.');
  }
  const botMember = channel.guild.members.me ?? await channel.guild.members.fetchMe();
  if (!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('I need the Manage Channels permission in this ticket.');
  }
  const startedAt = performance.now();
  ticketRenameRequests.add(channel.id);
  try {
    await channel.setName(name);
  } finally {
    ticketRenameRequests.delete(channel.id);
    const elapsed = Math.round(performance.now() - startedAt);
    if (elapsed > 1000) console.warn(`Discord took ${elapsed} ms to rename ticket channel ${channel.id}.`);
  }
}

function renameFailureMessage(error) {
  const code = Number(error?.code);
  if (error?.name === 'RateLimitError' || Number.isFinite(error?.retryAfter)) {
    const seconds = Math.max(1, Math.ceil(Math.max(error.retryAfter ?? 0, error.timeToReset ?? 0) / 1000));
    return `Discord is limiting channel changes. Try again in about ${seconds} seconds.`;
  }
  if (code === 50013) return 'I need the Manage Channels permission in this ticket.';
  if (code === 50035) return 'That ticket name is not allowed by Discord. Try a shorter name using letters, numbers, or hyphens.';
  if (code === 429) return 'Discord is rate-limiting channel changes. Wait a little and try again.';
  return 'I couldn’t rename the ticket. Check the bot’s Manage Channels permission and try again.';
}

async function applyTicketMemberChange(channel, info, actor, target, action) {
  if (!target || target.bot) return 'Choose a server member, not a bot.';
  if (action === 'add') {
    const targetMember = await channel.guild.members.fetch(target.id).catch(() => null);
    if (!targetMember) return 'That person needs to be a member of this server before I can add them to a ticket.';
    const existing = channel.permissionOverwrites.cache.get(target.id);
    if (existing?.allow.has(PermissionFlagsBits.ViewChannel)) return `${target} already has access to this ticket.`;
    await channel.permissionOverwrites.edit(target.id, {
      ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
    }, { reason: `Added by ${actor.id} to ticket ${channel.id}` });
    awardTicketAction(channel, info, actor.id, 'add', 1);
    await logTicketEvent(channel, info, 'Member Added', actor, `Added <@${target.id}> to the ticket.`);
    return `Added ${target} to the ticket.`;
  }
  if (target.id === info.owner) return 'The ticket opener can’t be removed from their ticket.';
  if (target.id === channel.guild.members.me?.id) return 'I can’t remove myself from the ticket.';
  const targetMember = target.roles?.cache ? target : await channel.guild.members.fetch(target.id).catch(() => null);
  if (targetMember && (targetMember.roles.cache.has(info.support) || targetMember.permissions.has(PermissionFlagsBits.ManageChannels))) {
    return 'Staff access comes from server permissions, so it can’t be removed from one ticket.';
  }
  if (!channel.permissionOverwrites.cache.has(target.id)) return `${target} doesn’t have a ticket-specific access entry.`;
  await channel.permissionOverwrites.delete(target.id, `Removed by ${actor.id} from ticket ${channel.id}`);
  awardTicketAction(channel, info, actor.id, 'remove', 1);
  await logTicketEvent(channel, info, 'Member Removed', actor, `Removed <@${target.id}> from the ticket.`);
  return `Removed ${target}’s ticket-specific access.`;
}

export async function handleTicketCommand(interaction) {
  if (!interaction.isChatInputCommand() || !ticketCommands.some((command) => command.name === interaction.commandName)) return false;
  if (!interaction.guild || !interaction.member) {
    await interaction.reply({ content: 'Use ticket commands inside a server ticket.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const info = ticketInfo(interaction.channel);
  if (!info) {
    await interaction.reply({ content: 'Use this command inside a ticket channel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const staff = memberIsStaff(interaction.member, info, interaction.memberPermissions);
  const respond = async (content, edit = false) => {
    if (edit && interaction.replied) return interaction.editReply({ content });
    if (!interaction.replied && !interaction.deferred) return interaction.reply({ content, flags: MessageFlags.Ephemeral });
    return interaction.editReply({ content });
  };
  if (!staff) {
    await respond('Only staff can use this ticket command.');
    return true;
  }
  const command = interaction.commandName;
  if (command === 'closerequest') {
    if (info.closed) await respond('This ticket is already closed.');
    else if (getTicketCloseRequest(interaction.channelId)) await respond(PENDING_CLOSE_REQUEST_MESSAGE);
    else {
      const reason = interaction.options.getString('reason')?.trim() || 'None';
      const timeoutText = interaction.options.getString('timeout')?.trim();
      const timeoutMs = timeoutText ? parseCloseTimeout(timeoutText) : 0;
      if (timeoutText && !timeoutMs) await respond('Use a timeout such as 24h, 48h, or 1 week (from 1 hour to 30 days).');
      else await sendCloseRequest(interaction.channel, info, interaction.user, reason, timeoutMs,
        (text, edit) => respond(text, edit));
    }
  } else if (command === 'close') {
    if (info.closed) await respond('This ticket is already closed.');
    else await interaction.showModal(makeCloseReasonModal());
  } else if (command === 'rename') {
    const name = normalizeTicketName(interaction.options.getString('name', true));
    if (!name) await respond('Enter a name with at least one letter or number.');
    else {
      await interaction.deferReply();
      const oldName = interaction.channel.name;
      try {
        await renameTicketChannel(interaction.channel, name);
        awardTicketAction(interaction.channel, info, interaction.user.id, 'rename', 1);
      } catch (error) {
        console.error('Could not rename ticket with slash command.', error.code ?? error.message ?? error);
        await respond(renameFailureMessage(error), true);
        return true;
      }
      try {
        await interaction.editReply({ embeds: [ticketRenamePanel(interaction.user, name)], allowedMentions: { parse: [] } });
      } catch (error) {
        console.error('Could not send the public ticket rename panel.', error.code ?? error.message ?? error);
        await interaction.editReply({ content: `Ticket renamed to **${name}**.`, embeds: [], allowedMentions: { parse: [] } })
          .catch((fallbackError) => console.error('Could not send the public rename confirmation.', fallbackError.code ?? fallbackError.message ?? ''));
      }
      void logTicketEvent(interaction.channel, info, 'Ticket Renamed', interaction.user,
        `Renamed from **${oldName}** to **${name}**.`);
    }
  } else {
    const target = interaction.options.getUser('person', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await applyTicketMemberChange(interaction.channel, info, interaction.user,
        target, command);
      await respond(result, true);
    } catch {
      await respond('I couldn’t update ticket access. Check that I have Manage Channels permission.', true);
    }
  }
  return true;
}

export async function handleTicketPrefixCommand(message) {
  if (!message.guild || !message.member || message.author.bot) return false;
  const match = message.content.trim().match(/^!(close|closerequest|rename|add|remove)(?:\s+([\s\S]*))?$/i);
  if (!match) return false;
  const [, rawCommand, args = ''] = match;
  const command = rawCommand.toLowerCase();
  const respond = (payload) => message.reply({
    ...(typeof payload === 'string' ? { content: payload } : payload),
    failIfNotExists: true,
    allowedMentions: { parse: [], repliedUser: false },
  });
  const info = ticketInfo(message.channel);
  if (!info) { await respond('Use this command inside a ticket channel.'); return true; }
  if (!memberIsStaff(message.member, info)) { await respond('Only staff can use this ticket command.'); return true; }
  if (command === 'closerequest') {
    const [timeoutText, ...reasonParts] = args.trim().split(/\s+/);
    const timeoutMs = parseCloseTimeout(timeoutText);
    const reason = reasonParts.join(' ').trim();
    if (!timeoutMs || !reason) {
      await respond('Usage: `!closerequest 24h reason for closing` (timeout can be 24h, 48h, or 1 week).');
      return true;
    }
    await sendCloseRequest(message.channel, info, message.author, reason.slice(0, 900), timeoutMs, async (text, edit) => {
      if (edit) return message.channel.send({ content: text, allowedMentions: { parse: [] } });
      return respond(text);
    });
  } else if (command === 'close') {
    if (info.closed) await respond('This ticket is already closed.');
    else {
      let closeMessage;
      try {
        await beginTicketClose(message.channel, message.author,
          async (payload) => { closeMessage = await message.channel.send({ flags: MessageFlags.IsComponentsV2, ...payload }); },
          (payload) => closeMessage.edit(payload));
      } catch (error) { await respond(error.message); }
    }
  } else if (command === 'rename') {
    const name = normalizeTicketName(args);
    if (!name) await respond('Usage: `!rename new-name`');
    else {
      const oldName = message.channel.name;
      const renameReply = await respond('Renaming ticket…');
      try {
        await renameTicketChannel(message.channel, name);
        awardTicketAction(message.channel, info, message.author.id, 'rename', 1);
      }
      catch (error) {
        console.error('Could not rename ticket with prefix command.', error.code ?? error.message ?? error);
        await renameReply.edit({ content: renameFailureMessage(error), embeds: [], allowedMentions: { parse: [] } });
        return true;
      }
      try {
        await renameReply.edit({ content: '', embeds: [ticketRenamePanel(message.author, name)], allowedMentions: { parse: [] } });
      } catch (error) {
        console.error('Could not reply with the ticket rename panel.', error.code ?? error.message ?? error);
        await renameReply.edit({ content: `Ticket renamed to **${name}**.`, embeds: [], allowedMentions: { parse: [] } })
          .catch((fallbackError) => console.error('Could not reply with the rename confirmation.', fallbackError.code ?? fallbackError.message ?? ''));
      }
      void logTicketEvent(message.channel, info, 'Ticket Renamed', message.author,
        `Renamed from **${oldName}** to **${name}**.`);
    }
  } else {
    const targetId = args.match(/^(?:<@!?(\d+)>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    const targetUser = targetId
      ? await message.client.users.fetch(targetId).catch(() => null)
      : message.mentions.users.first();
    if (!targetUser) await respond(`Usage: \`!${command} @person\` or \`!${command} user-id\`. If you can’t select them in this channel, copy their User ID with Developer Mode and use that.`);
    else {
      try {
        const result = await applyTicketMemberChange(message.channel, info, message.author, targetUser, command);
        await respond(result);
      } catch { await respond('I couldn’t update ticket access. Check that I have Manage Channels permission.'); }
    }
  }
  return true;
}

export async function handleTicketSelect(interaction) {
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith(`${prefix}base-choice:`)) {
    const owner = interaction.customId.slice(`${prefix}base-choice:`.length);
    if (!interaction.guild || interaction.user.id !== owner) {
      await interaction.reply({ content: 'This picker belongs to another member.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferUpdate();
    const { availableBaseListings } = await import('./panel-add.js');
    const listings = await availableBaseListings(interaction.guild, interaction.member);
    const listing = listings.find(item => String(item.id) === interaction.values[0]);
    if (!listing) {
      await interaction.editReply({ content: 'This base listing is no longer available.', components: [] });
      return true;
    }
    const suffix = [listing.id, listing.channelId, listing.messageId].join(':');
    await interaction.editReply({
      content: `**${listing.title}**\nDo you agree to the price of **${listing.price}**? (Not negotiable)`,
      components: [{ type: 1, components: [
        { type: 2, style: 3, label: 'Yes', custom_id: 'basepost:agree:' + suffix },
        { type: 2, style: 4, label: 'No', custom_id: 'basepost:decline:' + suffix },
      ] }],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (!interaction.isStringSelectMenu() || !interaction.customId.startsWith(`${prefix}select:`)) return false;
  if (!interaction.guild || !interaction.member) {
    await interaction.reply({ content: 'Tickets can only be opened inside a server.', flags: MessageFlags.Ephemeral });
    return true;
  }

  const panelRoleId = getTicketPrimaryStaffRole(interaction.guildId) ?? interaction.customId.split(':').at(-1);
  const selected = categories.find((category) => category.value === interaction.values[0]);
  if (selected?.value === 'base_join') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await showBaseListingPicker(interaction, 0);
    await resetTicketCategoryDropdown(interaction.message, panelRoleId);
    return true;
  }
  const isHighStaffTicket = highStaffTicketTypes.has(selected?.value);
  const isPrivateReport = privateReportTypes.has(selected?.value);
  const supportRoleId = isHighStaffTicket
    ? getTicketPrimaryHighStaffRole(interaction.guildId)
    : panelRoleId;
  const supportRole = interaction.guild.roles.cache.get(supportRoleId);
  const parentCategoryId = selected ? ticketDestination(interaction.guildId, selected.value) : null;
  const parentCategory = await fetchTicketCategory(interaction.guild, parentCategoryId);
  const botMember = interaction.guild.members.me;
  if (isHighStaffTicket && !supportRoleId) {
    await interaction.reply({ content: 'Set the Primary High Staff Role in `/configurestaffrole` before opening this ticket.', flags: MessageFlags.Ephemeral });
    await resetTicketCategoryDropdown(interaction.message, panelRoleId);
    return true;
  }
  if (selected && !ticketLogChannelId(interaction.guildId, selected.value)) {
    await interaction.reply({ content: `Ticket logging is not set up yet. Ask a server manager to use /ticketlogs for the ${isPrivateReport ? 'Reports' : 'General'} channel.`, flags: MessageFlags.Ephemeral });
    await resetTicketCategoryDropdown(interaction.message, panelRoleId);
    return true;
  }
  if (!selected || !supportRole || supportRole.id === interaction.guild.id ||
      parentCategory?.type !== ChannelType.GuildCategory || parentCategory.guildId !== interaction.guildId ||
      !botMember?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    await interaction.reply({ content: 'This ticket panel is out of date, or I need Manage Channels permission. Ask a server manager to check the panel setup.', flags: MessageFlags.Ephemeral });
    return true;
  }

  const existing = findOpenTicket(interaction.guild, interaction.user.id, selected.value);
  if (existing) {
    await interaction.reply({ content: `You already have an open ${selected.label} ticket: ${existing}`, flags: MessageFlags.Ephemeral });
    await resetTicketCategoryDropdown(interaction.message, panelRoleId);
    return true;
  }
  const form = {
    ownerId: interaction.user.id,
    supportRoleId: supportRole.id,
    type: selected.value,
    answers: {},
  };
  if (selected.value === 'support' && !isSupportReasonRequired(interaction.guildId)) {
    await openTicketFromForm(interaction, form, interaction.message);
  } else {
    try {
      await startFormForType(interaction, form);
    } finally {
      await resetTicketCategoryDropdown(interaction.message, panelRoleId);
    }
  }
  return true;
}

export async function handleTicketRatingInteraction(interaction) {
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith(`${prefix}rating-staff:`)) {
    const ticketId = interaction.customId.slice(`${prefix}rating-staff:`.length);
    const rating = getTicketRating(ticketId);
    if (!rating || interaction.user.id !== rating.ownerId) {
      await interaction.reply({ content: 'This rating panel is not available to you.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (rating.stars !== null) {
      await interaction.reply({ content: 'You already rated this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const staffId = interaction.values[0];
    if (!rating.staff.some((member) => member.id === staffId)) {
      await interaction.reply({ content: 'Choose a staff member who replied in this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({
      embeds: [ticketRatingEmbed(rating, staffId)],
      components: [ticketRatingStarsRow(ticketId, staffId)],
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith(`${prefix}rating-page:`)) {
    const [, ticketId, pageText] = interaction.customId.slice(prefix.length).split(':');
    const page = Number(pageText);
    const rating = getTicketRating(ticketId);
    const pageCount = rating ? Math.ceil(rating.staff.length / 25) : 0;
    if (!rating || interaction.user.id !== rating.ownerId || !Number.isInteger(page) ||
        page < 0 || page >= pageCount || rating.stars !== null) {
      await interaction.reply({ content: 'This rating panel is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({
      embeds: [ticketRatingEmbed(rating)],
      components: ticketRatingStaffComponents(rating, page),
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith(`${prefix}rating-star:`)) {
    const [, ticketId, staffId, starsText] = interaction.customId.slice(prefix.length).split(':');
    const stars = Number(starsText);
    const rating = getTicketRating(ticketId);
    if (!rating || interaction.user.id !== rating.ownerId || !rating.staff.some((member) => member.id === staffId) ||
        !Number.isInteger(stars) || stars < 1 || stars > 5 || rating.stars !== null) {
      await interaction.reply({ content: 'This rating choice is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.showModal(ticketRatingReasonModal(ticketId, staffId, stars));
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith(`${prefix}rating-reason:`)) {
    const [, ticketId, staffId, starsText] = interaction.customId.slice(prefix.length).split(':');
    const stars = Number(starsText);
    const rating = getTicketRating(ticketId);
    const reason = interaction.fields.getTextInputValue('reason').trim();
    const improvement = interaction.fields.getTextInputValue('improvement').trim();
    if (!rating || interaction.user.id !== rating.ownerId || !rating.staff.some((member) => member.id === staffId) ||
        !Number.isInteger(stars) || stars < 1 || stars > 5) {
      await interaction.reply({ content: 'This rating form is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!saveTicketRating({ ticketId, ownerId: rating.ownerId, staffId, stars, reason, improvement })) {
      await interaction.reply({ content: 'You already rated this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply({ content: 'Thanks for your feedback!', flags: MessageFlags.Ephemeral });
    const staffName = rating.staff.find((member) => member.id === staffId)?.name ?? 'staff member';
    await interaction.message?.edit({
      embeds: [brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
        .setTitle('Thanks for your feedback!')
        .setDescription(`You rated **${staffName}** ${'⭐'.repeat(stars)} (**${stars}/5**).`)
        .addFields({ name: 'Ticket', value: `#${rating.ticketName}` }))],
      components: [],
      allowedMentions: { parse: [] },
    }).catch((error) => {
      console.error(`Could not update the completed ticket rating panel for ${ticketId}.`, error.code ?? error.message ?? '');
    });
    try {
      await deliverTicketRating(interaction.client, rating, staffId, stars, reason, improvement);
    } catch (error) {
      console.error(`Could not deliver the rating for ticket ${ticketId} to the high-staff log and staff member.`, error.code ?? error.message ?? '');
    }
    return true;
  }
  return false;
}

export async function handleTicketButton(interaction) {
  if (!interaction.isButton() || !interaction.customId.startsWith(prefix)) return false;
  if (interaction.customId.startsWith(`${prefix}base-page:`)) {
    const [, , owner, page] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== owner || !Number.isInteger(Number(page))) {
      await interaction.reply({ content: 'This picker is unavailable.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferUpdate();
    await showBaseListingPicker(interaction, Number(page));
    return true;
  }
  if (!interaction.guild || !interaction.member) {
    await interaction.reply({ content: 'Tickets can only be used inside a server.', flags: MessageFlags.Ephemeral });
    return true;
  }

  if (![`${prefix}claim`, `${prefix}unclaim`, `${prefix}close`, `${prefix}request-close`, `${prefix}accept-close`, `${prefix}keep-open`, `${prefix}cancel-close`]
    .includes(interaction.customId)) return false;
  const info = ticketInfo(interaction.channel);
  if (!info) {
    await interaction.reply({ content: 'This button is not in a ticket channel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (hidesClaimButton(info.type) &&
      (interaction.customId === `${prefix}claim` || interaction.customId === `${prefix}unclaim`)) {
    await interaction.reply({ content: 'This ticket type does not use the Claim button.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const isOwner = interaction.user.id === info.owner;
  const isSupport = interaction.member.roles?.cache?.has(info.support) || interaction.member.roles?.includes?.(info.support);
  const canManage = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels);
  const botAdmin = hasBotAdminRole(interaction.member, interaction.guildId);
  const isStaff = isSupport || canManage || botAdmin;
  const claimId = currentTicketClaimer(interaction.channel, info);
  if (interaction.customId === `${prefix}claim` || interaction.customId === `${prefix}unclaim`) {
    if (!isStaff) {
      await interaction.reply({ content: 'Only staff can claim or unclaim this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.customId === `${prefix}unclaim` && !claimId) {
      const refreshed = claimButtonComponents(interaction.message, false,
        isFirstStaffMessageClaimEnabled(interaction.guildId));
      if (refreshed) {
        await interaction.update({ components: refreshed, allowedMentions: { parse: [] } });
      } else {
        await interaction.reply({ content: 'This ticket is already unclaimed.', flags: MessageFlags.Ephemeral });
      }
      return true;
    }
    if (interaction.customId === `${prefix}unclaim` && claimId !== interaction.user.id && !botAdmin) {
      await interaction.reply({
        content: `Only <@${claimId || 'unknown'}> can unclaim this ticket.`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      return true;
    }
    if (interaction.customId === `${prefix}claim` && claimId && claimId !== interaction.user.id) {
      await interaction.reply({ content: `This ticket is claimed by <@${claimId}>.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return true;
    }
    if (interaction.customId === `${prefix}claim` && isFirstStaffMessageClaimEnabled(interaction.guildId)) {
      await interaction.reply({ content: 'Automatic first-staff-message claiming is on. The first staff member to type in this ticket will claim it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const claiming = interaction.customId === `${prefix}claim`;
    const updatedComponents = claimButtonComponents(interaction.message, claiming,
      isFirstStaffMessageClaimEnabled(interaction.guildId));
    if (!updatedComponents) {
      await interaction.reply({ content: 'I could not find the Claim button on this panel. Ask staff to refresh the ticket panel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({ components: updatedComponents, allowedMentions: { parse: [] } });
    try {
      const changed = claiming
        ? await assignTicketClaim(interaction.channel, interaction.user.id, 'manual')
        : await removeTicketClaim(interaction.channel, claimId ?? interaction.user.id, null, null, interaction.user.id);
      if (!changed) {
        const latestInfo = ticketInfo(interaction.channel);
        await updateClaimButton(interaction.channel, latestInfo,
          Boolean(currentTicketClaimer(interaction.channel, latestInfo)), interaction.message).catch(() => {});
        await interaction.followUp({ content: 'The ticket claim changed while you clicked. The button has been refreshed.', flags: MessageFlags.Ephemeral });
        return true;
      }
    } catch (error) {
      console.error('Could not update the ticket claim.', error.code ?? error.message ?? '');
      const latestInfo = ticketInfo(interaction.channel);
      await updateClaimButton(interaction.channel, latestInfo,
        Boolean(currentTicketClaimer(interaction.channel, latestInfo)), interaction.message).catch(() => {});
      await interaction.followUp({ content: 'I could not update the ticket claim.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return true;
    }
    await interaction.followUp({
      content: claiming ? 'Ticket claimed.' : 'Ticket unclaimed.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  if (interaction.customId === `${prefix}cancel-close`) {
    if (!isOwner && !isStaff) {
      await interaction.reply({ content: 'Only the ticket opener or staff can cancel the close countdown.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!ticketsDeleting.has(interaction.channelId)) {
      await interaction.reply({ content: 'There is no active close countdown to cancel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    ticketsCloseCancelled.add(interaction.channelId);
    const updatedTopic = interaction.channel.topic.split(';')
      .filter((part) => !part.startsWith('closeRequested='))
      .join(';');
    await interaction.update({
      components: [new ContainerBuilder().setAccentColor(0xd4af37)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          '❌ **Close Cancelled**\nThis ticket will stay open.',
        ))],
      allowedMentions: { parse: [] },
    });
    await interaction.channel.setTopic(updatedTopic).catch((error) => {
      console.error('Could not clear the ticket close-request marker.', error.code ?? error.message ?? '');
    });
    clearCloseRequestTimer(interaction.channelId);
    clearTicketCloseRequest(interaction.channelId);
    await logTicketEvent(interaction.channel, info, 'Close Cancelled', interaction.user,
      'The close countdown was cancelled. The ticket remains open.');
    return true;
  }
  if (interaction.customId === `${prefix}request-close`) {
    if (!isStaff) {
      await interaction.reply({ content: 'Only staff can request to close this ticket.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (info.closed || ticketsDeleting.has(interaction.channelId)) {
      await interaction.reply({ content: 'This ticket is already closing or closed.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (getTicketCloseRequest(interaction.channelId)) {
      await interaction.reply({ content: PENDING_CLOSE_REQUEST_MESSAGE, flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.showModal(makeCloseRequestReasonModal());
    return true;
  }
  if (interaction.customId === `${prefix}keep-open`) {
    if (!isOwner && !isStaff) {
      await interaction.reply({ content: 'Only the ticket opener or support team can keep this ticket open.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const updatedTopic = interaction.channel.topic.split(';')
      .filter((part) => !part.startsWith('closeRequested='))
      .join(';');
    await interaction.update({
      components: [new ContainerBuilder().setAccentColor(0xd4af37)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `🔓 **Ticket kept open**\n<@${interaction.user.id}> dismissed the close request.`,
        ))],
      allowedMentions: { parse: [] },
    });
    await interaction.channel.setTopic(updatedTopic).catch((error) => {
      console.error('Could not clear the ticket close-request marker.', error.code ?? error.message ?? '');
    });
    clearCloseRequestTimer(interaction.channelId);
    clearTicketCloseRequest(interaction.channelId);
    await logTicketEvent(interaction.channel, info, 'Close Request Kept Open', interaction.user,
      'The close request was dismissed. The ticket remains open.');
    return true;
  }
  if (!isStaff && (interaction.customId === `${prefix}close` || !isOwner)) {
    const message = interaction.customId === `${prefix}close`
      ? 'Only staff can use the Close button.'
      : 'Only the ticket opener or staff can accept the close request.';
    await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
    return true;
  }
  if (info.closed) {
    await interaction.reply({ content: 'This ticket is already closed.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (ticketsDeleting.has(interaction.channelId)) {
    await interaction.reply({ content: 'This ticket is already being deleted.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.customId === `${prefix}close`) {
    await interaction.showModal(makeCloseReasonModal());
    return true;
  }
  const closeRequest = getTicketCloseRequest(interaction.channelId);
  if (!closeRequest) {
    await interaction.reply({ content: 'This close request is no longer pending.', flags: MessageFlags.Ephemeral });
    return true;
  }
  try {
    await beginTicketClose(interaction.channel, interaction.user,
      (payload) => interaction.update(payload),
      (payload) => interaction.editReply(payload), isStaff, closeRequest?.reason || 'None');
  } catch (error) {
    await interaction.reply({ content: error.message, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  return true;
}

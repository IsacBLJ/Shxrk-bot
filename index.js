import { restoreConfiguration, saveConfiguration, startConfigurationBackups } from './configuration-backup.js';
import { ActionRowBuilder, ApplicationFlagsBitField, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, Client, ContainerBuilder, EmbedBuilder, Events, GatewayIntentBits, MessageFlags, Partials, PermissionFlagsBits, REST, RoleSelectMenuBuilder, Routes, SectionBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextDisplayBuilder, ThumbnailBuilder } from 'discord.js';
import { applications, configureApply, handleApplication, handleApplicationAnswer, handleApplicationConfigInteraction, handleApplicationVisibilityCommand, hideApplication, postApplicationPanel, refreshApplicationPanels, recoverApplicationReviewQueue, restoreApplicationClosures, unhideApplication } from './applications.js';
import { applicationReviewCommand, handleApplicationReviewUI, refreshReviewDashboard } from './application-review-ui.js';
import { formatActivityIdentity } from './activity-logs.js';
import { afkCommand, handleAfkInteraction, handleAfkMessage, handleAfkVoice } from './afk.js';
import { pollCommand, handlePollInteraction, restorePolls } from './polls.js';
import { remindCommand, handleRemindInteraction, restoreReminders } from './reminders.js';
import { stickmsgCommands, handleStickyActivity, handleStickyInteraction, handleStickyPrefix } from './stickmsg.js';
import { marketCommands, handleSpawnerInteraction, handleSpawnerMessage, restoreSpawnerMarket, recordSpawnerTicketResponse, getTrustedSpawnerTicketIds, getSpawnerTicketPanelSettings } from './spawner-market.js';
import { logGuildMessageDelete, logGuildMessageEdit, logModerationAuditEntry, logModerationEvent, logReactionCleanup, logVoiceStateChange, rememberGuildMessage, seedRecentGuildMessages } from './moderation-logs.js';
import { addReactionXpOnce, addVoiceTimeSeconds, awardXpWithCooldown, clearGuildActivityData, clearUserActivityData, countMessage, getActivityLeaderboardRows, getMessageCount, getMessageXp, getVoiceTimeSeconds, getXpRank, messageXpForContent, setMessageXp } from './message-counts.js';
import { awardActivityRoles, clearActivityRoleReward, getActivityChannels, getActivityProgress, getActivityRoleLevels, getActivityRoleRewards, getActivityVoiceChannels, getActivityXpBlacklist, getModerationLogChannel, getNextActivityRole, getXpForActivityLevel, isActivityVoiceChannelEnabled, isActivityXpBlacklisted, setActivityChannel, setActivityRoleReward, setActivityVoiceChannels, setActivityXpBlacklist, setModerationLogChannel } from './activity-roles.js';
import { configureStaffChannel, handleStaffCommand, handleStrikeButton } from './staff.js';
import { autocompletePingRole, configurePingRole, editPing, getPingRoleManager, handlePingRoleReaction, handlePingRoleSetupInteraction, pingRoles, postPingRoles, setPing, updatePingRole, recolorPingRolePanel } from './ping-roles.js';
import { cacheTicketGuildMembers, handleTicketButton, handleTicketCommand, handleTicketDestinationInteraction, handleTicketForm, handleTicketMovePrefix, handleTicketPrefixCommand, handleTicketRatingInteraction, handleTicketSelect, handleTicketStaffMessage, isTicketRenameRequest, postTicketPanel, restoreTicketCloseRequests, syncTicketClaimPanels, syncTicketLockState, ticketCommands, ticketDestinationCommands, ticketPanel } from './tickets.js';
import { clearTicketPrimaryHighStaffRole, clearTicketPrimaryStaffRole, getTicketLogChannels, getTicketPointTotals, getTicketPointsLeaderboard, getTicketPrimaryHighStaffRole, getTicketPrimaryStaffRole, getTicketStaffRoleSlotCount, getTicketStaffRoles, removeTicketStaffRole, removeTicketStaffRolePlace, setFirstStaffMessageClaimEnabled, setLockFirstEnabled, setTicketLogChannel, setTicketPrimaryHighStaffRole, setTicketPrimaryStaffRole, setTicketStaffRole, setTicketStaffRoleSlotCount } from './ticket-points.js';
import { brandedPanelEmbed, removeLegacyPanelSignatures, recolorExistingPanels, refreshTicketCenters, recoverTicketPrimaryRole } from './panel-brand.js';
import { panelAddCommand, handlePanelAdd, panelIdCheckCommand, editPanelCommand, handlePanelManagement, basePostCommand, handleBasePost, refreshLegacyBasePosts, forgetDeletedBasePanel } from './panel-add.js';
import { configureWb, configureWelcomeGoodbye, handleWelcomeGoodbyeInteraction, postWelcomeGoodbyeSetup, sendGoodbyeMessage, sendWelcomeMessage } from './welcome-goodbye.js';
import { configureGiveawaysCommand, dailyGiveawayCommand, dailyToggleCommand, getGiveawayCreatorRole, giveawayCommand, handleGiveawayInteraction, handleGiveawayPrefixCommand, handleGiveawaySponsorMessage, quickdropToggleCommand, refreshGiveawayPanels, recoverOpenGiveaways, restoreDailyGiveawaySchedules, restoreGiveawayTimers, restoreQuickdropSchedules } from './giveaways.js';
import { configurePrivacyCommand, handleChannelControlPrefixCommand, handleChannelLockInteraction, handlePingProtectionCommand, handlePingProtectionInteraction, handleProtectedMemberMention, handleSlowmodeInteraction, privacySetupPanel, removeLegacyPingProtectionRules, slowmodeCommand } from './channel-controls.js';
import { adminRoleCommand, denyCommandAccess, grantBotAdminBypass, handleAdminRoleInteraction, hasBotAdminRole } from './admin-role.js';
import { configureLogsCommand, handleConfigureLogs } from './configure-logs.js';
import { formatConfigurationResponses } from './config-format.js';
import { configureModerationCommand, handleModerationInteraction, handleModerationPrefixCommand, moderationSlashCommands } from './moderation-commands.js';
import { searchMemberCommand, handleMemberSearchInteraction, handleMemberSearchMessage } from './search-member.js';
import { helpCommand, handleHelpInteraction, handleHelpMessage, setHelpCommands } from './help.js';
import { handleServerInfo, serverInfoCommand } from './server-info.js';
import { handleStatsInteraction, recordMemberJoin, seedMemberJoins, statsCommand } from './member-stats.js';
import { handleSayInteraction, sayCommand } from './say.js';
import { calcCommand, handleCalcInteraction } from './calculator.js';
import { ticketSearchCommand, handleTicketSearch } from './ticket-search.js';
import { canUseBotCommand, commandRule, grantCommandPermissionView, prefixCommandName } from './command-access.js';
import { roleAllCommand, handleRoleAll } from './role-all.js';
import { roleRemoveCommand, handleRoleRemove } from './role-remove.js';
import { clearLegitReactions, handleLegitInteraction, handleLegitReaction, legitCommands, processLegitVotes, removeLegitVotesForMember } from './legit.js';

const configurationPrefixes = ['logs-config:', 'giveaway-config:', 'apply-config:', 'pingrole-setup:', 'wg:', 'privacy:',
  'channel-lock:', 'staffrole:', 'levelrole:', 'levelchannel:', 'staff-log:', 'moderation-config:', 'ticket-dest:', 'legit-config:'];
const isConfigurationCommand = (name) => Boolean(name && (name.startsWith('configure') ||
  ['ticketlogs', 'moderationlogs'].includes(name)));

function commandAccess(context, name) {
  const rule = commandRule(name);
  if (!rule) return null;
  const extraRole = rule.tier === 'giveaway' ? getGiveawayCreatorRole(context.guildId)
    : rule.tier === 'pingmanager' ? getPingRoleManager(context.guildId) : null;
  return { allowed: canUseBotCommand(context.member, context.guildId, name, extraRole), permission: rule.permission };
}

const token = process.env.DISCORD_TOKEN?.trim();
const serverId = process.env.DISCORD_SERVER_ID?.trim();
const rankEnabled = process.env.CHAT_RANK_ENABLED !== 'false';
const guildMembersIntentEnabled = process.env.DISCORD_GUILD_MEMBERS_INTENT === 'true';
const offlineInteractionTests = process.env.CONTROL_BOT_OFFLINE_TEST === '1';

if (!offlineInteractionTests && (!token || !serverId || !/^\d+$/.test(serverId))) {
  console.error('Set DISCORD_TOKEN and a numeric DISCORD_SERVER_ID in .env.');
  process.exit(1);
}

const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions,
  GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.DirectMessages, GatewayIntentBits.GuildModeration,
  ];
if (guildMembersIntentEnabled) intents.push(GatewayIntentBits.GuildMembers);
let messageContentEnabled = false;
try {
  const application = offlineInteractionTests ? { flags: 0 } : await new REST({ timeout: 5000, retries: 0 }).setToken(token).get(Routes.currentApplication());
  messageContentEnabled = new ApplicationFlagsBitField(application.flags ?? 0).any([
    ApplicationFlagsBitField.Flags.GatewayMessageContent,
    ApplicationFlagsBitField.Flags.GatewayMessageContentLimited,
  ]);
} catch (error) {
  console.error('Could not check whether Discord allows the Message Content intent.', error.code ?? '');
}
if (messageContentEnabled) intents.push(GatewayIntentBits.MessageContent);
else console.log('Prefix commands need Message Content Intent enabled in the Discord Developer Portal.');
console.log(`Prefix command message access: ${messageContentEnabled ? 'enabled' : 'disabled'}.`);

const client = new Client({
  intents,
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
  rest: {
    rejectOnRateLimit: (rateLimitData) => rateLimitData.method === 'PATCH' &&
      rateLimitData.route.startsWith('/channels/') && isTicketRenameRequest(rateLimitData.majorParameter),
  },
});
const voiceXpSessions = new Map();
const resettingActivityGuilds = new Set();
let recentMessageSeedPromise = Promise.resolve();
const XP_PER_REACTION = 1;
const XP_PER_VOICE_MINUTE = 1;
const ping = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('Check whether the bot is responding.');
const rankCommand = new SlashCommandBuilder()
  .setName('rank')
  .setDescription('View your level and XP rank, or check another member.')
  .addUserOption((option) => option.setName('member').setDescription('Member to check; leave blank to check yourself').setRequired(false));
const xpCommand = new SlashCommandBuilder()
  .setName('xp')
  .setDescription('Manage a member’s activity XP.')
  .addSubcommand((subcommand) => subcommand.setName('add').setDescription('Add XP to a member.')
    .addUserOption((option) => option.setName('member').setDescription('Member to change').setRequired(true))
    .addIntegerOption((option) => option.setName('amount').setDescription('Amount of XP to add').setRequired(true).setMinValue(1).setMaxValue(2_000_000_000)))
  .addSubcommand((subcommand) => subcommand.setName('reset').setDescription('Reset all activity data for a member.')
    .addUserOption((option) => option.setName('member').setDescription('Member to reset').setRequired(true)))
  .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove XP from a member.')
    .addUserOption((option) => option.setName('member').setDescription('Member to change').setRequired(true))
    .addIntegerOption((option) => option.setName('amount').setDescription('Amount of XP to remove').setRequired(true).setMinValue(1).setMaxValue(2_000_000_000)));
const setLevelCommand = new SlashCommandBuilder()
  .setName('setlevel')
  .setDescription('Set a member’s level.')
  .addUserOption((option) => option.setName('member').setDescription('Member to set').setRequired(true))
  .addIntegerOption((option) => option.setName('level').setDescription('Level from 0 to 100').setRequired(true).setMinValue(0).setMaxValue(100));
const removeLevelCommand = new SlashCommandBuilder()
  .setName('removelevel')
  .setDescription('Remove levels from a member.')
  .addUserOption((option) => option.setName('member').setDescription('Member to change').setRequired(true))
  .addIntegerOption((option) => option.setName('amount').setDescription('Number of levels to remove').setRequired(true).setMinValue(1).setMaxValue(100));
const xpFullCommand = new SlashCommandBuilder()
  .setName('xpfull')
  .setDescription('Manage activity data for everyone.')
  .addSubcommand((subcommand) => subcommand.setName('reset').setDescription('Reset all member activity data in this server.'));
const activityLeaderboards = [
  new SlashCommandBuilder().setName('levelleaderboard').setDescription('View the level leaderboard.'),
  new SlashCommandBuilder().setName('messageleaderboard').setDescription('View the message leaderboard.'),
  new SlashCommandBuilder().setName('vcleaderboard').setDescription('View the voice time leaderboard.'),
];
const myPoints = new SlashCommandBuilder()
  .setName('mypoints')
  .setDescription('See your activity points.');
const pointsLeaderboard = new SlashCommandBuilder()
  .setName('pointsleaderboard')
  .setDescription('See the top nine ticket point totals in this server.');
const pointPanel = new SlashCommandBuilder()
  .setName('pointpanel')
  .setDescription('Post the public points leaderboard.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const multiLeaderboard = new SlashCommandBuilder()
  .setName('multileaderboard')
  .setDescription('Post a public leaderboard with filters.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const configureStaffRole = new SlashCommandBuilder()
  .setName('configurestaffrole')
  .setDescription('Open the ranked staff role setup panel.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const configureLevel = new SlashCommandBuilder()
  .setName('configurelevel')
  .setDescription('Set or clear the roles awarded at activity levels.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const configurePrivacy = configurePrivacyCommand();
const slowmode = slowmodeCommand();
const pingProtect = new SlashCommandBuilder()
  .setName('pingprotect')
  .setDescription('Stop or allow pings for a member.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addSubcommand((subcommand) => subcommand.setName('set').setDescription('Block pings to a member before messages send.')
    .addUserOption((option) => option.setName('member').setDescription('Member to protect from pings').setRequired(true)))
  .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Allow pings to a protected member again.')
    .addUserOption((option) => option.setName('member').setDescription('Member to remove from ping protection').setRequired(true)));
const ticketLogs = new SlashCommandBuilder()
  .setName('ticketlogs')
  .setDescription('Set private channels for ticket logs and transcripts.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((option) => option.setName('general')
    .setDescription('Private channel for normal ticket logs and transcripts')
    .addChannelTypes(ChannelType.GuildText))
  .addChannelOption((option) => option.setName('reports')
    .setDescription('Private high-staff channel for report tickets')
    .addChannelTypes(ChannelType.GuildText));
const moderationLogs = new SlashCommandBuilder()
  .setName('moderationlogs')
  .setDescription('Set or clear moderation and message deletion logs.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((option) => option.setName('channel')
    .setDescription('Text channel for moderation events; omit to disable')
    .addChannelTypes(ChannelType.GuildText));
const pointsPeriods = { lifetime: 'Lifetime', monthly: 'Monthly', weekly: 'Weekly' };
const staffRolePageSize = 9;
const maxStaffRoleSlots = 20;

function levelRoleSetupContainer(guild, ownerId, editingLevel = null) {
  const rewards = new Map(getActivityRoleRewards(guild.id).map(({ level, role_id: roleId }) => [level, roleId]));
  if (editingLevel !== null) {
    const roleId = rewards.get(editingLevel);
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    return new ContainerBuilder().setAccentColor(0xd4af37)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## Level ${editingLevel} Reward Role\nCurrent role: ${role ? `<@&${role.id}>` : '*Not set or unavailable*'}\nChoose a role the bot can assign.`,
      ))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder().setCustomId(`levelrole:select:${ownerId}:${editingLevel}`)
          .setPlaceholder(`Choose the reward role for Level ${editingLevel}`).setMinValues(1).setMaxValues(1),
      ))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`levelrole:back:${ownerId}`).setLabel('Back').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`levelrole:clear:${ownerId}:${editingLevel}`)
          .setLabel('Clear role').setStyle(ButtonStyle.Danger).setDisabled(!roleId),
      ));
  }
  const channels = getActivityChannels(guild.id);
  const voiceChannels = getActivityVoiceChannels(guild.id);
  const commandChannel = channels.commands ? guild.channels.cache.get(channels.commands) : null;
  const levelChannel = channels.levels ? guild.channels.cache.get(channels.levels) : null;
  const commandChannelLink = commandChannel
    ? `[#${commandChannel.name}](https://discord.com/channels/${guild.id}/${commandChannel.id})`
    : channels.commands ? '*Saved channel unavailable — choose again*' : '*Not set*';
  const levelChannelLink = levelChannel
    ? `[#${levelChannel.name}](https://discord.com/channels/${guild.id}/${levelChannel.id})`
    : channels.levels ? '*Saved channel unavailable — choose again*' : '*Not set*';
  const botMember = guild.members.me;
  const canSendLevelUp = Boolean(levelChannel?.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages));
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        '## Level Configuration\nChoose the channels for rank commands and level-up announcements, then configure the reward roles. Reward levels are fixed at 5, 10, 20, 30, 40, 50, 60, 80, and 100.',
      ))
      .setButtonAccessory(new ButtonBuilder()
        .setCustomId(`levelchannel:blacklist-open:${ownerId}`)
        .setLabel('Blacklist channels')
        .setStyle(ButtonStyle.Secondary)));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Commands channel** · ${commandChannelLink}\nUse /rank and !rank only in this channel.\n**Level announcements** · ${levelChannelLink}${levelChannel ? ` · ${canSendLevelUp ? '✅ Bot can send' : '⚠️ Bot needs Send Messages'}` : ''}\nLevel-up messages will be sent in this channel.`,
  ));
  container.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Voice tracking** · ${voiceChannels.length}/15 channels selected`))
    .setButtonAccessory(new ButtonBuilder()
      .setCustomId(`levelchannel:voice-open:${ownerId}`)
      .setLabel('Set VC channels')
      .setStyle(ButtonStyle.Secondary)));
  for (const [type, label, currentChannel] of [
    ['commands', 'Choose commands channel', commandChannel],
    ['levels', 'Choose level-up channel', levelChannel],
  ]) {
    const channelPicker = new ChannelSelectMenuBuilder()
      .setCustomId(`levelchannel:${type}:${ownerId}`)
      .setPlaceholder(label)
      .setChannelTypes(ChannelType.GuildText)
      .setMinValues(1).setMaxValues(1);
    if (currentChannel?.type === ChannelType.GuildText) channelPicker.setDefaultChannels(currentChannel.id);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(channelPicker));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent('### Level Reward Roles'));
  for (const level of getActivityRoleLevels()) {
    const roleId = rewards.get(level);
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    const roleText = role ? `<@&${role.id}>` : roleId ? '*Deleted role — choose a replacement*' : '*No role set*';
    const editButton = new ButtonBuilder()
      .setCustomId(`levelrole:edit:${ownerId}:${level}`)
      .setLabel(roleId ? 'Edit role' : 'Add role')
      .setStyle(roleId ? ButtonStyle.Secondary : ButtonStyle.Success);
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Level ${level}** · ${roleText}`))
      .setButtonAccessory(editButton));
  }
  return container;
}

function levelXpBlacklistContainer(guild, ownerId) {
  const channelIds = getActivityXpBlacklist(guild.id);
  const validIds = channelIds.filter(id => guild.channels.cache.get(id)?.type === ChannelType.GuildText);
  const selected = validIds.length ? validIds.map((id) => `<#${id}>`).join('\n') : '*No channels selected*';
  const missing = channelIds.length - validIds.length;
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## XP Blacklist Channels\nMessages and reactions in these channels will not award XP. Select up to 10 channels below; submitting a selection replaces the current list.\n\n**Selected (${validIds.length}/10)**\n${selected}${missing ? `\n${missing} saved channel(s) unavailable. Select channels again to replace them.` : ''}`,
    ));
  const picker = new ChannelSelectMenuBuilder()
    .setCustomId(`levelchannel:blacklist-select:${ownerId}`)
    .setPlaceholder('Choose up to 10 channels')
    .setChannelTypes(ChannelType.GuildText)
    .setMinValues(1).setMaxValues(10);
  if (validIds.length) picker.setDefaultChannels(...validIds);
  container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`levelchannel:blacklist-clear:${ownerId}`).setLabel('Clear blacklist')
      .setStyle(ButtonStyle.Danger).setDisabled(channelIds.length === 0),
    new ButtonBuilder().setCustomId(`levelchannel:blacklist-back:${ownerId}`).setLabel('Back')
      .setStyle(ButtonStyle.Secondary),
  ));
  return container;
}

function levelVoiceChannelsContainer(guild, ownerId) {
  const channelIds = getActivityVoiceChannels(guild.id);
  const validIds = channelIds.filter(id => [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(guild.channels.cache.get(id)?.type));
  const selected = validIds.length ? validIds.map((id) => `<#${id}>`).join('\n') : '*No voice channels selected*';
  const missing = channelIds.length - validIds.length;
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Voice XP Channels\nOnly time spent in selected voice channels counts toward VC time and voice XP. Select up to 15 channels below; submitting a selection replaces the current list.\n\n**Selected (${validIds.length}/15)**\n${selected}${missing ? `\n${missing} saved channel(s) unavailable. Select channels again to replace them.` : ''}`,
    ));
  const picker = new ChannelSelectMenuBuilder()
    .setCustomId(`levelchannel:voice-select:${ownerId}`)
    .setPlaceholder('Choose up to 15 voice channels')
    .setChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
    .setMinValues(1).setMaxValues(15);
  if (validIds.length) picker.setDefaultChannels(...validIds);
  container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`levelchannel:voice-clear:${ownerId}`).setLabel('Clear voice channels')
      .setStyle(ButtonStyle.Danger).setDisabled(channelIds.length === 0),
    new ButtonBuilder().setCustomId(`levelchannel:voice-back:${ownerId}`).setLabel('Back')
      .setStyle(ButtonStyle.Secondary),
  ));
  return container;
}

async function handleLevelRoleSetupInteraction(interaction) {
  if ((!interaction.isButton() && !interaction.isRoleSelectMenu() && !interaction.isChannelSelectMenu()) ||
    (!interaction.customId.startsWith('levelrole:') && !interaction.customId.startsWith('levelchannel:'))) return false;
  if (interaction.customId.startsWith('levelchannel:')) {
    const [, action, ownerId] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== ownerId) {
      await interaction.reply({ content: 'Only the person who opened this setup panel can use it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server permission to configure level settings.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (action === 'voice-open') {
      await interaction.update({ components: [levelVoiceChannelsContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'voice-back') {
      await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'voice-clear') {
      setActivityVoiceChannels(interaction.guildId, []);
      syncVoiceXpSessions(interaction.guild);
      await interaction.update({ components: [levelVoiceChannelsContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'voice-select') {
      const selectedChannels = interaction.values
        .map((channelId) => interaction.guild.channels.cache.get(channelId));
      if (selectedChannels.length > 15 || selectedChannels.some((channel) => !channel ||
        ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type))) {
        await interaction.reply({ content: 'Choose up to 15 voice channels from this server.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (!setActivityVoiceChannels(interaction.guildId, selectedChannels.map(({ id }) => id))) {
        await interaction.reply({ content: 'I could not save that voice channel list. Choose up to 15 channels and try again.', flags: MessageFlags.Ephemeral });
        return true;
      }
      syncVoiceXpSessions(interaction.guild);
      await interaction.update({ components: [levelVoiceChannelsContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'blacklist-open') {
      await interaction.update({ components: [levelXpBlacklistContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'blacklist-back') {
      await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'blacklist-clear') {
      setActivityXpBlacklist(interaction.guildId, []);
      await interaction.update({ components: [levelXpBlacklistContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (action === 'blacklist-select') {
      const selectedChannels = interaction.values
        .map((channelId) => interaction.guild.channels.cache.get(channelId));
      if (selectedChannels.length > 10 || selectedChannels.some((channel) => !channel || channel.type !== ChannelType.GuildText)) {
        await interaction.reply({ content: 'Choose up to 10 text channels from this server.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (!setActivityXpBlacklist(interaction.guildId, selectedChannels.map(({ id }) => id))) {
        await interaction.reply({ content: 'I could not save that channel list. Choose up to 10 channels and try again.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await interaction.update({ components: [levelXpBlacklistContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      return true;
    }
    if (!['commands', 'levels'].includes(action) || !interaction.isChannelSelectMenu()) {
      await interaction.reply({ content: 'That level setting is out of date. Run `/configurelevel` again.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const channel = interaction.guild.channels.cache.get(interaction.values[0]);
    if (!channel || channel.type !== ChannelType.GuildText) {
      await interaction.reply({ content: 'Choose a text channel from this server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    setActivityChannel(interaction.guildId, action, channel.id);
    await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
      allowedMentions: { parse: [] } });
    return true;
  }
  const [, action, ownerId, levelText] = interaction.customId.split(':');
  const level = Number(levelText);
  if (!interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this setup panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to configure level roles.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!getActivityRoleLevels().includes(level) && action !== 'back') {
    await interaction.reply({ content: 'That level reward is no longer available. Run `/configurelevel` again.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'edit') {
    await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId, level)],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'back') {
    await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'clear') {
    clearActivityRoleReward(interaction.guildId, level);
    await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'select') {
    const roleId = interaction.values[0];
    const role = interaction.guild.roles.cache.get(roleId) ?? await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!role || role.id === interaction.guild.id || !role.editable || role.permissions.bitfield !== 0n) {
      await interaction.reply({ content: 'Choose a role the bot can assign that has no server-wide permissions.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!setActivityRoleReward(interaction.guildId, level, role.id)) {
      await interaction.reply({ content: 'That role is already assigned to another level. Each level needs its own role.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({ components: [levelRoleSetupContainer(interaction.guild, ownerId)],
      allowedMentions: { parse: [] } });
    return true;
  }
  return false;
}

function pointsLeaderboardEmbed(guildId, period) {
  const leaders = getTicketPointsLeaderboard(guildId, period, 9)
    .filter((entry) => entry[period] > 0);
  const description = leaders.length
    ? leaders.map(({ user_id: userId, [period]: points }, index) =>
      `**${index + 1}.** <@${userId}> — **${points.toLocaleString('en-US')} points**`).join('\n')
    : `No points have been earned for the ${pointsPeriods[period].toLowerCase()} leaderboard yet.`;
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle(`${pointsPeriods[period]} Points Leaderboard`)
    .setDescription(description));
}

function pointsLeaderboardButtons(selected) {
  return new ActionRowBuilder().addComponents(Object.entries(pointsPeriods).map(([period, label]) =>
    new ButtonBuilder().setCustomId(`points-board:${period}`).setLabel(label)
      .setStyle(period === selected ? ButtonStyle.Primary : ButtonStyle.Secondary)));
}

function staffRoleSetupContainer(guild, ownerId, page = 1, selection = null) {
  const configured = getTicketStaffRoles(guild.id);
  const rolesByRank = new Map(configured.map(({ role_id: roleId, priority }) => [priority, roleId]));
  const slotCount = getTicketStaffRoleSlotCount(guild.id);
  const maxPage = Math.max(1, Math.ceil(slotCount / staffRolePageSize));
  const currentPage = Math.max(1, Math.min(maxPage, page));
  const firstSlot = (currentPage - 1) * staffRolePageSize + 1;
  const lastSlot = Math.min(slotCount, firstSlot + staffRolePageSize - 1);
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Staff Role Setup · Page ${currentPage}/${maxPage}\nRank **1** is highest; rank **20** is lowest. Click an empty place to assign a role. The primary staff team role is pinged when a ticket opens.`,
    ));
  for (let slot = firstSlot; slot <= lastSlot; slot += 1) {
    const roleId = rolesByRank.get(slot);
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    const roleText = role ? `**<@&${role.id}>** — ${role.name}` : roleId ? '*Deleted role*' : '*Empty*';
    const accessory = new ButtonBuilder()
      .setCustomId(`staffrole:${roleId ? 'remove' : 'place-open'}:${ownerId}:${slot}`)
      .setLabel(roleId ? `🗑️ ${(role?.name ?? 'Role').slice(0, 60)}` : 'Add role')
      .setStyle(roleId ? ButtonStyle.Danger : ButtonStyle.Secondary);
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${slot}.** ${roleText}`))
      .setButtonAccessory(accessory));
  }
  const primaryId = getTicketPrimaryStaffRole(guild.id);
  const primaryRole = primaryId ? guild.roles.cache.get(primaryId) : null;
  const primaryButton = new ButtonBuilder()
    .setCustomId(`staffrole:${primaryId ? 'clear-primary' : 'add-primary'}:${ownerId}:${currentPage}`)
    .setLabel(primaryId ? 'Clear Primary' : 'Add Primary')
    .setStyle(primaryId ? ButtonStyle.Secondary : ButtonStyle.Success);
  container.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Primary Staff Team Role**\n${primaryRole ? `**<@&${primaryRole.id}>** — ${primaryRole.name}` : '*Not set*'}`,
    ))
    .setButtonAccessory(primaryButton));
  const addPlaceButton = new ButtonBuilder().setCustomId(`staffrole:add-slot:${ownerId}:${currentPage}`)
    .setLabel('Add Role Place').setStyle(ButtonStyle.Success)
    .setDisabled(slotCount >= maxStaffRoleSlots);
  const removePlaceButton = new ButtonBuilder().setCustomId(`staffrole:remove-place-open:${ownerId}:${currentPage}`)
    .setLabel('Remove Role Place').setStyle(ButtonStyle.Danger)
    .setDisabled(slotCount === 0);
  const previousButton = new ButtonBuilder().setCustomId(`staffrole:page:${ownerId}:${currentPage - 1}`)
    .setLabel('‹').setStyle(ButtonStyle.Secondary).setDisabled(currentPage <= 1);
  const highStaffId = getTicketPrimaryHighStaffRole(guild.id);
  const highStaffRole = highStaffId ? guild.roles.cache.get(highStaffId) : null;
  const highStaffButton = new ButtonBuilder()
    .setCustomId(`staffrole:${highStaffId ? 'clear-high-primary' : 'add-high-primary'}:${ownerId}:${currentPage}`)
    .setLabel(highStaffId ? 'Clear High Staff' : 'Add High Staff')
    .setStyle(highStaffId ? ButtonStyle.Secondary : ButtonStyle.Success);
  container.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Primary High Staff Role**\n${highStaffRole ? `**<@&${highStaffRole.id}>** — ${highStaffRole.name}` : '*Not set*'}`,
    ))
    .setButtonAccessory(highStaffButton));
  const nextButton = new ButtonBuilder().setCustomId(`staffrole:page:${ownerId}:${currentPage + 1}`)
    .setLabel('›').setStyle(ButtonStyle.Secondary).setDisabled(currentPage >= maxPage);
  if (!selection) {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      addPlaceButton, removePlaceButton, previousButton, nextButton,
    ));
  }
  if (selection) {
    if (selection.action === 'primary' || selection.action === 'high-primary') {
      const highPrimary = selection.action === 'high-primary';
      const picker = new RoleSelectMenuBuilder()
        .setCustomId(`staffrole:${highPrimary ? 'high-primary-select' : 'primary-select'}:${ownerId}:${currentPage}`)
        .setPlaceholder(highPrimary ? 'Choose the primary high staff role' : 'Choose the primary staff team role')
        .setMinValues(1).setMaxValues(1);
      container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
    } else if (selection.action === 'place') {
      const picker = new RoleSelectMenuBuilder().setCustomId(`staffrole:place-select:${ownerId}:${selection.slot}`)
        .setPlaceholder(`Choose a role for rank ${selection.slot}`)
        .setMinValues(1).setMaxValues(1);
      container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
    } else if (selection.action === 'remove-place') {
      const slotOptions = Array.from({ length: slotCount }, (_, index) => {
        const rank = index + 1;
        const roleId = rolesByRank.get(rank);
        const role = roleId ? guild.roles.cache.get(roleId) : null;
        return { label: `${rank}. ${role?.name ?? (roleId ? 'Deleted role' : 'Empty')}`.slice(0, 100), value: String(rank) };
      });
      const removePicker = new StringSelectMenuBuilder().setCustomId(`staffrole:remove-place-select:${ownerId}:${currentPage}`)
        .setPlaceholder('Choose the numbered place to remove')
        .setMinValues(1).setMaxValues(1).addOptions(slotOptions);
      container.addActionRowComponents(new ActionRowBuilder().addComponents(removePicker));
    }
    container.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`staffrole:cancel:${ownerId}:${currentPage}`).setLabel('Back').setStyle(ButtonStyle.Secondary)));
  }
  return container;
}

async function handleStaffRoleSetupInteraction(interaction) {
  if ((!interaction.isButton() && !interaction.isRoleSelectMenu() && !interaction.isStringSelectMenu()) ||
      !interaction.customId.startsWith('staffrole:')) return false;
  const [, action, ownerId, slotText] = interaction.customId.split(':');
  if (!interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this setup panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to edit staff roles.', flags: MessageFlags.Ephemeral });
    return true;
  }

  if (action === 'place-open' || action === 'remove-place-open') {
    const selectAction = action === 'remove-place-open' ? 'remove-place' : 'place';
    const page = selectAction === 'place' ? Math.ceil(Number(slotText) / staffRolePageSize) : Number(slotText);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, page,
      { action: selectAction, slot: selectAction === 'place' ? slotText : null })],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'add-primary' || action === 'add-high-primary') {
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Number(slotText),
      { action: action === 'add-primary' ? 'primary' : 'high-primary' })], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'add-slot') {
    const currentCount = getTicketStaffRoleSlotCount(interaction.guildId);
    if (currentCount < maxStaffRoleSlots) setTicketStaffRoleSlotCount(interaction.guildId, currentCount + 1);
    const page = Math.ceil(Math.min(currentCount + 1, maxStaffRoleSlots) / staffRolePageSize);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, page)],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'page') {
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Number(slotText))],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'cancel') {
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Number(slotText))],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'remove-place-select') {
    const slot = Number(interaction.values[0]);
    if (!removeTicketStaffRolePlace(interaction.guildId, slot)) {
      await interaction.reply({ content: 'That role place cannot be removed. At least one place must stay.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const maxPage = Math.max(1, Math.ceil(getTicketStaffRoleSlotCount(interaction.guildId) / staffRolePageSize));
    const page = Math.min(Number(slotText) || 1, maxPage);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, page)],
      allowedMentions: { parse: [] } });
    await syncTicketLockState(interaction.guild).catch((error) => {
      console.error('Could not refresh ticket locks after removing a role place.', error.code ?? error.message ?? '');
    });
    return true;
  }
  if (action === 'remove') {
    const slot = Number(slotText);
    const roleEntry = getTicketStaffRoles(interaction.guildId).find(({ priority }) => priority === slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > maxStaffRoleSlots || !roleEntry) {
      await interaction.reply({ content: 'That role place is already empty.', flags: MessageFlags.Ephemeral });
      return true;
    }
    removeTicketStaffRole(interaction.guildId, roleEntry.role_id);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Math.ceil(slot / staffRolePageSize))],
      allowedMentions: { parse: [] } });
    await syncTicketLockState(interaction.guild).catch((error) => {
      console.error('Could not refresh ticket locks after changing staff roles.', error.code ?? error.message ?? '');
    });
    return true;
  }
  if (action === 'place-select' || action === 'primary-select' || action === 'high-primary-select') {
    const role = interaction.guild.roles.cache.get(interaction.values[0]);
    if (!role || role.id === interaction.guild.id) {
      await interaction.reply({ content: 'Choose a staff role, not @everyone.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (action === 'place-select') {
      const currentRoles = getTicketStaffRoles(interaction.guildId);
      if (currentRoles.some(({ role_id: roleId }) => roleId === role.id)) {
        await interaction.reply({ content: 'That role already has a rank place.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const slot = Number(slotText);
      const occupiedRanks = new Set(currentRoles.map(({ priority }) => priority));
      if (!Number.isInteger(slot) || slot < 1 || slot > getTicketStaffRoleSlotCount(interaction.guildId) || occupiedRanks.has(slot)) {
        await interaction.reply({ content: 'That role place is already filled. Choose an empty place.', flags: MessageFlags.Ephemeral });
        return true;
      }
      setTicketStaffRole(interaction.guildId, role.id, slot);
    } else if (action === 'primary-select') {
      setTicketPrimaryStaffRole(interaction.guildId, role.id);
    } else {
      setTicketPrimaryHighStaffRole(interaction.guildId, role.id);
    }
    const page = action === 'place-select' ? Math.ceil(Number(slotText) / staffRolePageSize) : Number(slotText);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, page)],
      allowedMentions: { parse: [] } });
    if (action === 'place-select') {
      await syncTicketLockState(interaction.guild).catch((error) => {
        console.error('Could not refresh ticket locks after changing staff roles.', error.code ?? error.message ?? '');
      });
    }
    return true;
  }
  if (action === 'clear-primary') {
    clearTicketPrimaryStaffRole(interaction.guildId);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Number(slotText))],
      allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'clear-high-primary') {
    clearTicketPrimaryHighStaffRole(interaction.guildId);
    await interaction.update({ components: [staffRoleSetupContainer(interaction.guild, ownerId, Number(slotText))],
      allowedMentions: { parse: [] } });
    return true;
  }
  return false;
}

client.once(Events.ClientReady, async (readyClient) => {
  recentMessageSeedPromise = seedRecentGuildMessages(readyClient, messageContentEnabled)
    .then((count) => {
      console.log(`Restored ${count} recent message snapshots for moderation logs.`);
      return count;
    })
    .catch((error) => {
      console.error('Could not restore recent message snapshots for moderation logs.', error.code ?? error.message ?? '');
      return 0;
    });
  try {
    const configGuild = await readyClient.guilds.fetch(serverId);
    try {
      await restoreConfiguration(configGuild);
      await recoverTicketPrimaryRole(configGuild);
      console.log(getTicketPrimaryStaffRole(configGuild.id)
        ? 'Primary ticket staff role is configured.'
        : 'No primary ticket staff role was found in the backup or existing panels.');
      await saveConfiguration(configGuild);
      console.log('Configuration backup is ready.');
    } catch (error) {
      console.error('Configuration backup or ticket role recovery unavailable.', error.code ?? error.message);
    }
    startConfigurationBackups(configGuild);
    restoreSpawnerMarket(readyClient, serverId);
    console.log(`Restored ${restorePolls(readyClient)} polls and ${restoreReminders(readyClient)} reminders.`);
    const restoredGiveaways = restoreGiveawayTimers(readyClient);
    void recoverOpenGiveaways(configGuild).catch(error=>console.error('Giveaway discovery failed',error.message));
    console.log(`Restored ${restoredGiveaways} giveaway timer${restoredGiveaways === 1 ? '' : 's'}.`);
    const restoredDailyGiveaways = restoreDailyGiveawaySchedules(readyClient);
    console.log(`Restored ${restoredDailyGiveaways} daily giveaway schedule${restoredDailyGiveaways === 1 ? '' : 's'}.`);
    const restoredQuickdrops = restoreQuickdropSchedules(readyClient);
    console.log(`Restored ${restoredQuickdrops} QuickDrop schedule${restoredQuickdrops === 1 ? '' : 's'}.`);
    refreshGiveawayPanels(readyClient).then((refreshedGiveaways) => {
      console.log(`Refreshed ${refreshedGiveaways} giveaway panel${refreshedGiveaways === 1 ? '' : 's'}.`);
    }).catch((error) => console.error('Could not refresh giveaway panels.', error.code ?? error.message ?? ''));
    const server = await readyClient.guilds.fetch(serverId);
    const managedCommands = [
      helpCommand, serverInfoCommand, statsCommand, sayCommand, calcCommand, ticketSearchCommand, panelAddCommand, panelIdCheckCommand, editPanelCommand, basePostCommand, ping, pingProtect, afkCommand, pollCommand, remindCommand, ...stickmsgCommands, ...marketCommands, giveawayCommand, dailyGiveawayCommand, configureGiveawaysCommand, dailyToggleCommand, quickdropToggleCommand,
      rankCommand, xpCommand, setLevelCommand, removeLevelCommand, xpFullCommand,
      ...activityLeaderboards, multiLeaderboard, myPoints, pointsLeaderboard, pointPanel,
      configureStaffRole, configureLevel, ticketLogs, moderationLogs, configureLogsCommand,
      configurePrivacy, slowmode,
      adminRoleCommand(), roleAllCommand, roleRemoveCommand,
      configureModerationCommand, ...moderationSlashCommands, searchMemberCommand,
      configureWelcomeGoodbye, configureWb, configurePingRole, pingRoles, setPing, editPing, applications, configureApply, applicationReviewCommand,
      hideApplication, unhideApplication, ticketPanel, ...ticketCommands, ...ticketDestinationCommands, ...legitCommands,
    ].map((command) => {
      const data = command.toJSON();
      if (isConfigurationCommand(data.name) || commandRule(data.name)) data.default_member_permissions = null;
      return data;
    });
    const managedNames = new Set(managedCommands.map((command) => command.name));
    const existingCommands = await server.commands.fetch();
    const retiredCommands = new Set(['dailysettings', 'quickdropsettings', 'dailyquickdropsettings',
      'configurelock', 'configurepingroles', 'ticketfirst', 'lockfirst', 'activitylogs',
      'spawnerprices', 'spawneradmin', 'myorders', 'spawnerpanel', 'hidespawner', 'hidespawners', 'spawnerconfig']);
    const preservedCommands = [...existingCommands.values()]
      .filter((command) => command.name !== 'configurestaff' && !retiredCommands.has(command.name) && !managedNames.has(command.name))
      .map((command) => command.toJSON());
    setHelpCommands([...preservedCommands, ...managedCommands]);
    await server.commands.set([...preservedCommands, ...managedCommands]);
    await restoreApplicationClosures(readyClient, serverId).catch((error) => {
      console.error('Could not restore application thread closures.', error.code ?? '');
    });
    if (guildMembersIntentEnabled) {
      const ticketGuild = readyClient.guilds.cache.get(serverId);
      if (ticketGuild) {
        const loadMembers = async () => {
          const count = await cacheTicketGuildMembers(ticketGuild);
          await seedMemberJoins(ticketGuild, ticketGuild.members.cache);
          console.log(`Loaded ${count} members for the staff ticket picker.`);
        };
        await loadMembers().catch((error) => {
          console.error('Could not load members for the staff ticket picker.', error.code ?? error.message ?? '');
          setTimeout(() => void loadMembers().catch(retryError =>
            console.error('Could not retry member cache and join history.', retryError.code ?? retryError.message)), 60000).unref();
        });
      }
    }
    const ticketGuild = readyClient.guilds.cache.get(serverId);
    if (ticketGuild) {
      void refreshTicketCenters(ticketGuild).then(count => {
        if (count) console.log(`Updated ${count} ticket centers.`);
      }).catch(error => console.error('Could not refresh ticket centers.', error.code ?? error.message));
      void recolorPingRolePanel(ticketGuild).catch(error => console.warn('Could not recolor the saved reaction roles panel.', error.code ?? error.message));
      void removeLegacyPanelSignatures(ticketGuild).then(count => {
        if (count) console.log(`Removed signatures from ${count} existing bot panels.`);
      }).catch(error => console.error('Could not update old panel signatures.', error.code ?? error.message))
        .then(() => recolorExistingPanels(ticketGuild)).then(count => {
          if (count) console.log(`Recolored ${count} existing bot panels gold.`);
        }).catch(error => console.error('Could not recolor existing panels.', error.code ?? error.message));
      const removedLegacyPingRules = await removeLegacyPingProtectionRules(ticketGuild).catch((error) => {
        console.error('Could not remove legacy AutoMod ping-protection rules.', error.code ?? error.message ?? '');
        return 0;
      });
      if (removedLegacyPingRules) console.log(`Removed ${removedLegacyPingRules} legacy AutoMod ping-protection rule${removedLegacyPingRules === 1 ? '' : 's'}.`);
      const { updated: applicationPanelsUpdated, unavailable: applicationPanelsUnavailable } = await refreshApplicationPanels(readyClient, ticketGuild.id);
      void refreshReviewDashboard(readyClient, ticketGuild.id);
      void recoverApplicationReviewQueue(ticketGuild).catch(error => console.error('Could not recover application reviews.', error.code ?? error.message));
      console.log(`Refreshed ${applicationPanelsUpdated} application panel${applicationPanelsUpdated === 1 ? '' : 's'}${applicationPanelsUnavailable ? `; ${applicationPanelsUnavailable} unavailable` : ''}.`);
      initializeVoiceXpSessions(ticketGuild);
      const restoredCloseRequests = restoreTicketCloseRequests(ticketGuild);
      console.log(`Restored ${restoredCloseRequests} pending ticket close timeout${restoredCloseRequests === 1 ? '' : 's'}.`);
      syncTicketClaimPanels(ticketGuild, getTrustedSpawnerTicketIds(ticketGuild.id), getSpawnerTicketPanelSettings(ticketGuild.id)).then((count) => {
        console.log(`Updated claim buttons on ${count} ticket panels.`);
      }).catch((error) => {
        console.error('Could not update existing ticket claim buttons.', error.code ?? error.message ?? '');
      });
      syncTicketLockState(ticketGuild).then((count) => {
        console.log(`Synced ranked staff locks on ${count} ticket channels.`);
      }).catch((error) => {
        console.error('Could not restore or apply ticket staff locks.', error.code ?? error.message ?? '');
      });
    }
    refreshLegacyBasePosts(readyClient, serverId).then(count => {
      if (count) console.log(`Updated ${count} legacy build listings.`);
    }).catch(error => console.warn('Could not refresh build listings.', error.code ?? error.message));
    console.log(`Online as ${readyClient.user.tag}. Try /ping in your test server.`);
  } catch (error) {
    console.error('Could not register slash commands. Check the server ID and bot installation.', error.code ?? '', error.message ?? error.rawError ?? '');
    client.destroy();
    process.exitCode = 1;
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  const startedAt = performance.now();
  try {
    const access = interaction.isChatInputCommand() ? commandAccess(interaction, interaction.commandName) : null;
    if (access && !access.allowed) {
      await denyCommandAccess(interaction);
      return;
    }
    const isConfiguration = (interaction.isChatInputCommand() && isConfigurationCommand(interaction.commandName)) ||
      (interaction.customId && configurationPrefixes.some((prefix) => interaction.customId.startsWith(prefix)));
    if (isConfiguration && (!interaction.guild || !hasBotAdminRole(interaction.member, interaction.guildId))) {
      if (interaction.isChatInputCommand()) await denyCommandAccess(interaction);
      else await interaction.reply({ content: 'You need the bot admin role to change these settings.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (isConfiguration || interaction.customId?.startsWith('spawner-settings:')) formatConfigurationResponses(interaction);
    if (await handleRoleAll(interaction)) return;
    if (await handleRoleRemove(interaction)) return;
    if (await handleConfigureLogs(interaction)) return;
    if (await handleBasePost(interaction)) return;
    if (await handlePanelManagement(interaction)) return;
    if (await handlePanelAdd(interaction)) return;
    if (await handleHelpInteraction(interaction)) return;
    if (await handleServerInfo(interaction)) return;
    if (await handleStatsInteraction(interaction)) return;
    if (await handleSayInteraction(interaction)) return;
    if (await handleCalcInteraction(interaction)) return;
    if (await handleTicketSearch(interaction)) return;
    if (await handleAfkInteraction(interaction)) return;
    if (await handlePollInteraction(interaction)) return;
    if (await handleRemindInteraction(interaction)) return;
    if (await handleStickyInteraction(interaction)) return;
    if (await handleSpawnerInteraction(interaction)) return;
    if (await handleMemberSearchInteraction(interaction)) return;
    if (await handleAdminRoleInteraction(interaction)) return;
    if (interaction.guild && interaction.commandName !== 'adminrole' &&
        !interaction.customId?.startsWith('admin-role:set:')) {
      grantBotAdminBypass(interaction.member, interaction.guildId, interaction);
      if (access && !hasBotAdminRole(interaction.member, interaction.guildId)) grantCommandPermissionView(interaction, access.permission);
    }
    if (await handleTicketDestinationInteraction(interaction)) return;
    if (await handleLegitInteraction(interaction)) return;
    if (await handleModerationInteraction(interaction)) return;
    if (await handlePingRoleSetupInteraction(interaction)) return;
    if (await handleGiveawayInteraction(interaction)) return;
    if (await handleChannelLockInteraction(interaction)) return;
    if (await handlePingProtectionInteraction(interaction)) return;
    if (await handleSlowmodeInteraction(interaction)) return;
    if (await handleWelcomeGoodbyeInteraction(interaction)) return;
    if (await handleApplicationConfigInteraction(interaction)) return;
    if (await handleApplicationReviewUI(interaction, '1542200461569032314')) return;
    if (await handleTicketForm(interaction)) return;
    if (await handleTicketRatingInteraction(interaction)) return;
    if (await handleLevelRoleSetupInteraction(interaction)) return;
    if (await handleStaffRoleSetupInteraction(interaction)) return;
    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('staff-log:')) {
      await configureStaffChannel(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('multi-board:')) {
      const [, action, kind, pageText] = interaction.customId.split(':');
      const page = Number(pageText);
      if (!interaction.guildId || !Object.hasOwn(activityLeaderboardConfig, kind) || !Number.isInteger(page) || page < 0) {
        await interaction.reply({ content: 'That leaderboard control is out of date. Run `/multileaderboard` again.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (action === 'filter') {
        const view = multiLeaderboardView(interaction.guildId, kind, page);
        await interaction.update({ embeds: [view.embed], components: multiLeaderboardControls(interaction.guildId, kind, page, true),
          allowedMentions: { parse: [] } });
        return;
      }
      if (action === 'page') {
        const view = multiLeaderboardView(interaction.guildId, kind, page);
        await interaction.update({ embeds: [view.embed], components: multiLeaderboardControls(interaction.guildId, kind, page),
          allowedMentions: { parse: [] } });
        return;
      }
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('multi-board:select:')) {
      const [, , pageText] = interaction.customId.split(':');
      const page = Number(pageText);
      const kind = interaction.values[0];
      if (!interaction.guildId || !Object.hasOwn(activityLeaderboardConfig, kind) || !Number.isInteger(page) || page < 0) {
        await interaction.reply({ content: 'That leaderboard filter is out of date.', flags: MessageFlags.Ephemeral });
        return;
      }
      const view = multiLeaderboardView(interaction.guildId, kind, page);
      await interaction.update({ embeds: [view.embed], components: multiLeaderboardControls(interaction.guildId, kind, page),
        allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.isStringSelectMenu() && await handleTicketSelect(interaction)) return;
    if (interaction.isButton() && interaction.customId.startsWith('points-board:')) {
      const period = interaction.customId.slice('points-board:'.length);
      if (!interaction.guildId || !Object.hasOwn(pointsPeriods, period)) {
        await interaction.reply({ content: 'That leaderboard button is out of date. Run `/pointsleaderboard` again.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.update({ embeds: [pointsLeaderboardEmbed(interaction.guildId, period)],
        components: [pointsLeaderboardButtons(period)], allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('activity-board:')) {
      const [, kind, pageText, ownerId] = interaction.customId.split(':');
      const page = Number(pageText);
      if (interaction.user.id !== ownerId) {
        await interaction.reply({ content: 'Only the person who opened this leaderboard can change pages.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (!interaction.guild || !Object.hasOwn(activityLeaderboardConfig, kind) || !Number.isInteger(page) || page < 0) {
        await interaction.reply({ content: 'That leaderboard button is out of date. Run the leaderboard command again.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.update({ embeds: [activityLeaderboardEmbed(interaction.guildId, kind, page)],
        components: [activityLeaderboardButtons(kind, page, interaction.guildId, ownerId)],
        allowedMentions: { parse: [] } });
      return;
    }
    if (await handleXpFullResetButton(interaction)) return;
    if (interaction.isButton() || interaction.isModalSubmit()) {
      if (interaction.isButton() && await handleTicketButton(interaction)) return;
      if (interaction.isButton() && await handleStrikeButton(interaction)) return;
      await handleApplication(interaction);
      return;
    }
    if (interaction.isAutocomplete() && interaction.commandName === editPing.name) {
      await autocompletePingRole(interaction);
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    if (await handleTicketCommand(interaction)) return;
    if (await handleApplicationVisibilityCommand(interaction)) return;
    const channelRestrictedCommands = new Set([
      rankCommand.name, xpCommand.name, setLevelCommand.name, removeLevelCommand.name,
      xpFullCommand.name, ...activityLeaderboards.map((command) => command.name),
    ]);
    const commandChannelId = interaction.guildId ? getActivityChannels(interaction.guildId).commands : null;
    if (!hasBotAdminRole(interaction.member, interaction.guildId) && channelRestrictedCommands.has(interaction.commandName) && commandChannelId &&
      interaction.channelId !== commandChannelId) {
      await interaction.reply({ content: `Not here, please → <#${commandChannelId}>`,
        flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === rankCommand.name) {
      if (!interaction.guild || !rankEnabled) {
        await interaction.reply({ content: 'The level system is unavailable right now.', flags: MessageFlags.Ephemeral });
        return;
      }
      const target = interaction.options.getUser('member') ?? interaction.user;
      const selectedMember = interaction.options.getMember('member') ??
        (target.id === interaction.user.id ? interaction.member : interaction.guild.members.cache.get(target.id));
      const name = selectedMember?.displayName ?? selectedMember?.nick ?? target.globalName ?? target.username;
      await interaction.reply({
        embeds: [rankSummaryEmbed(interaction.guild, target.id, `${name}'s Rank`, '', target.displayAvatarURL({ extension: 'png', size: 128 }))],
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (interaction.commandName === xpCommand.name || interaction.commandName === setLevelCommand.name ||
        interaction.commandName === removeLevelCommand.name || interaction.commandName === xpFullCommand.name) {
      if (!interaction.guild || !rankEnabled || !canUseBotCommand(interaction.member, interaction.guildId, interaction.commandName)) {
        await interaction.reply({ content: 'You need the bot admin role and the level system must be enabled.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (interaction.commandName === xpFullCommand.name) {
        await interaction.reply({
          content: '⚠️ **Reset all activity data for this server?** This clears every member’s XP, levels, message data, VC time, reaction records, cooldowns, and configured level reward roles.',
          components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`xpfull-reset:confirm:${interaction.user.id}`).setLabel('Reset everyone')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`xpfull-reset:cancel:${interaction.user.id}`).setLabel('Cancel')
              .setStyle(ButtonStyle.Secondary),
          )],
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
        return;
      }

      const targetUser = interaction.options.getUser('member', true);
      const member = await fetchActivityMember(interaction.guild, targetUser);
      if (!member) {
        await interaction.reply({ content: 'That user is not a member of this server.', flags: MessageFlags.Ephemeral });
        return;
      }
      const oldXp = getMessageXp(interaction.guildId, member.id);
      if (interaction.commandName === xpCommand.name) {
        const action = interaction.options.getSubcommand();
        if (action === 'reset') {
          clearUserActivityData(interaction.guildId, member.id);
          restartVoiceXpSession(interaction.guild, member);
          await awardActivityRoles(member, 0);
          await interaction.reply({
            content: `Reset ${member}'s XP, level, message data, VC time, reaction records, cooldown, and level reward roles.`,
            flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
          });
          return;
        }
        const amount = interaction.options.getInteger('amount', true);
        const nextXp = action === 'add' ? oldXp + amount : Math.max(0, oldXp - amount);
        if (!Number.isSafeInteger(nextXp) || !setMessageXp(interaction.guildId, member.id, nextXp)) {
          await interaction.reply({ content: 'That XP total is too large to save.', flags: MessageFlags.Ephemeral });
          return;
        }
        await applyLevelProgress(interaction.guild, member, oldXp, nextXp);
        const adjustedAmount = action === 'add' ? amount : oldXp - nextXp;
        await interaction.reply({
          content: `${action === 'add' ? 'Added' : 'Removed'} ${adjustedAmount.toLocaleString('en-US')} XP ${action === 'add' ? 'to' : 'from'} ${member}. New total: **${nextXp.toLocaleString('en-US')} XP** (Level ${getActivityProgress(nextXp).level}).`,
          flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
        });
        return;
      }

      let nextXp;
      if (interaction.commandName === setLevelCommand.name) {
        const level = interaction.options.getInteger('level', true);
        nextXp = getXpForActivityLevel(level);
        if (nextXp === null) {
          await interaction.reply({ content: 'Choose a level from 0 to 100.', flags: MessageFlags.Ephemeral });
          return;
        }
      } else {
        const levelsToRemove = interaction.options.getInteger('amount', true);
        const currentProgress = getActivityProgress(oldXp);
        const newLevel = Math.max(0, currentProgress.level - levelsToRemove);
        const baseXp = getXpForActivityLevel(newLevel);
        const nextLevelCost = getActivityProgress(baseXp).nextLevelCost;
        const retainedProgress = nextLevelCost === undefined ? 0 : Math.min(currentProgress.remainingXp, nextLevelCost - 1);
        nextXp = baseXp + retainedProgress;
      }
      setMessageXp(interaction.guildId, member.id, nextXp);
      await applyLevelProgress(interaction.guild, member, oldXp, nextXp);
      await interaction.reply({
        content: `${member}'s level is now **${getActivityProgress(nextXp).level}** (${nextXp.toLocaleString('en-US')} XP).`,
        flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
      });
      return;
    }
    const leaderboardKinds = new Map(activityLeaderboards.map((command, index) => [command.name,
      [ 'level', 'messages', 'voice' ][index]]));
    if (leaderboardKinds.has(interaction.commandName)) {
      if (!interaction.guild || !rankEnabled) {
        await interaction.reply({ content: 'The level system is unavailable right now.', flags: MessageFlags.Ephemeral });
        return;
      }
      const kind = leaderboardKinds.get(interaction.commandName);
      await interaction.reply({
        embeds: [activityLeaderboardEmbed(interaction.guildId, kind, 0)],
        components: [activityLeaderboardButtons(kind, 0, interaction.guildId, interaction.user.id)],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (interaction.commandName === multiLeaderboard.name) {
      if (!interaction.guild || !rankEnabled || !interaction.channel?.isSendable()) {
        await interaction.reply({ content: 'The level system is unavailable in this channel.', flags: MessageFlags.Ephemeral });
        return;
      }
      const view = multiLeaderboardView(interaction.guildId, 'level', 0);
      await interaction.reply({ embeds: [view.embed], components: multiLeaderboardControls(interaction.guildId, 'level', 0),
        allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === moderationLogs.name) {
      if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to configure moderation logs.', flags: MessageFlags.Ephemeral });
        return;
      }
      const channel = interaction.options.getChannel('channel');
      if (channel && (channel.type !== ChannelType.GuildText || channel.guildId !== interaction.guildId)) {
        await interaction.reply({ content: 'Choose a text channel from this server.', flags: MessageFlags.Ephemeral });
        return;
      }
      const botMember = interaction.guild.members.me;
      if (channel && !botMember?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
        await interaction.reply({ content: 'I need the View Audit Log server permission before moderation logs can be enabled.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (channel && !channel.permissionsFor(botMember)?.has([
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
      ])) {
        await interaction.reply({ content: 'I need View Channel, Send Messages, and Embed Links in the moderation log channel.', flags: MessageFlags.Ephemeral });
        return;
      }
      const previousChannelId = getModerationLogChannel(interaction.guildId);
      if (!setModerationLogChannel(interaction.guildId, channel?.id ?? null)) {
        await interaction.reply({ content: 'I could not save the moderation log channel.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({
        content: channel ? `Moderation and message logs will be sent to ${channel}.` : 'Moderation event logging is disabled.',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      if (channel) {
        await logModerationEvent(interaction.client, interaction.guildId, {
          title: 'Moderation log destination set',
          actor: formatActivityIdentity(interaction.user),
          channelId: interaction.channelId,
          details: `Destination: <#${channel.id}>`,
        });
      } else if (previousChannelId) {
        await logModerationEvent(interaction.client, interaction.guildId, {
          title: 'Moderation log destination cleared',
          actor: formatActivityIdentity(interaction.user),
          channelId: interaction.channelId,
          details: 'Moderation and message logging disabled.',
        }, previousChannelId);
      }
      return;
    }
    if (interaction.commandName === configureWelcomeGoodbye.name || interaction.commandName === configureWb.name) {
      await postWelcomeGoodbyeSetup(interaction);
      return;
    }
    if (interaction.commandName === ticketLogs.name) {
      if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to configure ticket logs.', flags: MessageFlags.Ephemeral });
        return;
      }
      const generalChannel = interaction.options.getChannel('general');
      const reportChannel = interaction.options.getChannel('reports');
      if (!generalChannel && !reportChannel) {
        await interaction.reply({ content: 'Choose a General channel, a Reports channel, or both.', flags: MessageFlags.Ephemeral });
        return;
      }
      const botMember = interaction.guild.members.me;
      const logPermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
      for (const [channel, kind] of [[generalChannel, 'general'], [reportChannel, 'reports']]) {
        if (!channel) continue;
        if (channel.type !== ChannelType.GuildText || channel.guildId !== interaction.guildId) {
          await interaction.reply({ content: 'Choose a text channel from this server.', flags: MessageFlags.Ephemeral });
          return;
        }
        if (channel.permissionsFor(interaction.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
          await interaction.reply({ content: 'Ticket log channels must be private from @everyone.', flags: MessageFlags.Ephemeral });
          return;
        }
        if (!channel.permissionsFor(botMember)?.has(logPermissions)) {
          await interaction.reply({ content: 'I need View Channel, Send Messages, Attach Files, and Embed Links in both log channels.', flags: MessageFlags.Ephemeral });
          return;
        }
        if (kind === 'reports') {
          const highRoleId = getTicketPrimaryHighStaffRole(interaction.guildId);
          const highRole = highRoleId ? interaction.guild.roles.cache.get(highRoleId) : null;
          if (!highRole || !channel.permissionsFor(highRole)?.has(PermissionFlagsBits.ViewChannel)) {
            await interaction.reply({ content: 'Give the Primary High Staff Role View Channel access to the private Reports log channel first.', flags: MessageFlags.Ephemeral });
            return;
          }
        }
      }
      if (generalChannel) setTicketLogChannel(interaction.guildId, 'general', generalChannel.id);
      if (reportChannel) setTicketLogChannel(interaction.guildId, 'report', reportChannel.id);
      const saved = [
        generalChannel && `General logs: ${generalChannel}`,
        reportChannel && `Private report logs: ${reportChannel}`,
      ].filter(Boolean).join('\n');
      await interaction.reply({ content: saved, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === configureStaffRole.name) {
      if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to configure staff ranks.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ components: [staffRoleSetupContainer(interaction.guild, interaction.user.id)],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === configureLevel.name) {
      if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to configure level roles.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ components: [levelRoleSetupContainer(interaction.guild, interaction.user.id)],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === configurePrivacy.name) {
      if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to configure privacy settings.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ components: [privacySetupPanel(interaction.guild, interaction.user.id)],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === myPoints.name) {
      if (!interaction.guildId) {
        await interaction.reply({ content: 'Use this command in a server.', ephemeral: true });
        return;
      }
      const points = getTicketPointTotals(interaction.guildId, interaction.user.id);
      const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37).setTitle('Your Points')
        .addFields(
          { name: 'Lifetime', value: `**${points.lifetime.toLocaleString('en-US')}**`, inline: true },
          { name: 'Monthly', value: `**${points.monthly.toLocaleString('en-US')}**`, inline: true },
          { name: 'Weekly', value: `**${points.weekly.toLocaleString('en-US')}**`, inline: true },
        ));
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === pointsLeaderboard.name) {
      if (!interaction.guildId) {
        await interaction.reply({ content: 'Use this command in a server.', ephemeral: true });
        return;
      }
      await interaction.reply({ embeds: [pointsLeaderboardEmbed(interaction.guildId, 'lifetime')],
        components: [pointsLeaderboardButtons('lifetime')], flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === pointPanel.name) {
      if (!interaction.guild || !interaction.channel?.isSendable() ||
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: 'You need Manage Server permission to post the public points panel.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ embeds: [pointsLeaderboardEmbed(interaction.guildId, 'lifetime')],
        components: [pointsLeaderboardButtons('lifetime')], allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.commandName === applications.name) await postApplicationPanel(interaction);
    if (interaction.commandName === ticketPanel.name) await postTicketPanel(interaction);
    if (interaction.commandName === ping.name) {
      const latency = Number.isFinite(client.ws.ping) ? `${Math.round(client.ws.ping)} ms` : 'connecting';
      await interaction.reply(`Pong! Discord gateway latency: ${latency}.`);
    }
    if (interaction.commandName === pingRoles.name) await postPingRoles(interaction);
    if (interaction.commandName === setPing.name || interaction.commandName === editPing.name) {
      await updatePingRole(interaction);
    }
    const configComponentPrefixes = ['admin-role:', 'giveaway-config:', 'apply-config:', 'pingrole-setup:', 'wg:', 'privacy:',
      'channel-lock:', 'staffrole:', 'levelrole:', 'levelchannel:', 'staff-log:'];
    if (interaction.isChatInputCommand() && interaction.commandName.startsWith('configure') &&
        !interaction.replied && !interaction.deferred) {
      console.error(`Configure command /${interaction.commandName} had no registered handler.`);
      await interaction.reply({ content: 'I received that configure command but could not find its handler. Try again after the bot updates.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (interaction.isChatInputCommand() && !interaction.replied && !interaction.deferred) {
      console.error(`Command /${interaction.commandName} had no registered handler.`);
      await interaction.reply({ content: 'This command is no longer available. Try `/help` for current commands.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (interaction.isRepliable() && interaction.customId && configComponentPrefixes.some((prefix) => interaction.customId.startsWith(prefix)) &&
        !interaction.replied && !interaction.deferred) {
      console.error(`Configure interaction ${interaction.customId} had no registered handler.`);
      await interaction.reply({ content: 'That settings control is out of date. Run its configure command again.', flags: MessageFlags.Ephemeral });
      return;
    }
  } catch (error) {
    console.error(`Could not handle interaction ${interaction.commandName ?? interaction.customId ?? interaction.type}.`, error);
    if (interaction.isChatInputCommand() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: 'That command hit an error. Please try again; the bot logged the failure.', flags: MessageFlags.Ephemeral })
        .catch((replyError) => console.error('Could not send the slash-command error reply.', replyError.code ?? replyError.message ?? ''));
    } else if (interaction.isChatInputCommand() && interaction.deferred && !interaction.replied) {
      await interaction.editReply('That command hit an error. Please try again; the bot logged the failure.')
        .catch((replyError) => console.error('Could not edit the slash-command error reply.', replyError.code ?? replyError.message ?? ''));
    } else if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: 'That button could not be completed. Please try again; the bot logged the failure.', flags: MessageFlags.Ephemeral })
        .catch((replyError) => console.error('Could not send the component interaction error reply.', replyError.code ?? replyError.message ?? ''));
    }
  } finally {
    if (interaction.guildId === serverId && interaction.guild && (interaction.isChatInputCommand() || interaction.customId)) {
      await saveConfiguration(interaction.guild).catch(error => console.error('Configuration backup failed.', error.code ?? error.message));
    }
    const elapsed = performance.now() - startedAt;
    if (interaction.isChatInputCommand() && elapsed > 1500) {
      console.warn(`Slash command /${interaction.commandName} handler took ${Math.round(elapsed)} ms (gateway ping: ${Math.round(client.ws.ping)} ms).`);
    }
  }
});

client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => {
  void logModerationAuditEntry(client, entry, guild).catch((error) => {
    console.error('Could not process a moderation audit log entry.', error.code ?? error.message ?? '');
  });
});
client.on(Events.GuildMemberAdd, (member) => {
  try { recordMemberJoin(member); } catch (error) { console.error('Could not record member join.', error.code ?? error.message); }
  void sendWelcomeMessage(member).catch((error) => {
    console.error(`Could not send a welcome message for member ${member.id}.`, error.code ?? error.message ?? '');
  });
});
client.on(Events.GuildMemberRemove, (member) => {
  void removeLegitVotesForMember(member).catch((error) => console.error('Could not remove legit votes.', error.code ?? error.message ?? ''));
  void sendGoodbyeMessage(member).catch((error) => {
    console.error(`Could not send a goodbye message for member ${member.id}.`, error.code ?? error.message ?? '');
  });
});
client.on(Events.MessageReactionRemoveAll, (message) => {
  clearLegitReactions(message);
  void logReactionCleanup(client, message, 'all').catch((error) => {
    console.error('Could not log cleared message reactions.', error.code ?? error.message ?? '');
  });
});
client.on(Events.MessageReactionRemoveEmoji, (reaction) => {
  clearLegitReactions(reaction.message, reaction.emoji.name);
  void logReactionCleanup(client, reaction.message, 'emoji', reaction.emoji.toString()).catch((error) => {
    console.error('Could not log removed message reaction emoji.', error.code ?? error.message ?? '');
  });
});
client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
  rememberGuildMessage(newMessage, messageContentEnabled);
  void logGuildMessageEdit(client, oldMessage, newMessage, messageContentEnabled).catch((error) => {
    console.error('Could not log a guild message edit.', error.code ?? error.message ?? '');
  });
});
client.on(Events.MessageDelete, (message) => {
  forgetDeletedBasePanel(message.guildId, message.id);
  void recentMessageSeedPromise.then(() =>
    logGuildMessageDelete(client, message, messageContentEnabled)).catch((error) => {
    console.error('Could not log a guild message deletion.', error.code ?? error.message ?? '');
  });
});
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  if (newState.guild.id === serverId) void handleAfkVoice(oldState, newState).catch(error =>
    console.error('Could not update voice AFK status.', error.code ?? error.message ?? ''));
  void logVoiceStateChange(client, oldState, newState).catch((error) => {
    console.error('Could not log a voice state change.', error.code ?? error.message ?? '');
  });
});

client.on(Events.MessageReactionAdd, async (reaction, user) => {
  const results = await Promise.allSettled([
    handlePingRoleReaction(reaction, user, true),
    awardReactionXp(reaction, user),
    handleLegitReaction(reaction, user, true),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') console.error('Could not process a reaction event.', result.reason?.code ?? result.reason?.message ?? '');
  }
});
client.on(Events.MessageReactionRemove, (reaction, user) => {
  void handlePingRoleReaction(reaction, user, false).catch((error) => console.error('Could not handle removed ping role reaction.', error.code ?? error.message ?? ''));
  void handleLegitReaction(reaction, user, false).catch((error) => console.error('Could not handle removed legit reaction.', error.code ?? error.message ?? ''));
});

const legitTimer = setInterval(() => {
  if (client.isReady()) void processLegitVotes(client).catch((error) => console.error('Could not process legit votes.', error.code ?? error.message ?? ''));
}, 60_000);
legitTimer.unref();
async function applyLevelProgress(guild, member, oldXp, newXp) {
  if (!member) return;
  const oldLevel = getActivityProgress(oldXp).level;
  const newLevel = getActivityProgress(newXp).level;
  try {
    await awardActivityRoles(member, newLevel);
  } catch (error) {
    console.error(`Could not assign a level reward to ${member.id}; continuing the level-up announcement.`, error.code ?? error.message ?? '');
  }
  if (newLevel <= oldLevel) return;

  const levelChannelId = getActivityChannels(guild.id).levels;
  if (!levelChannelId) {
    console.warn('A member levelled up, but no level-up channel is configured. Run /configurelevel to select one.');
    return;
  }
  const channel = client.channels.cache.get(levelChannelId) ?? await client.channels.fetch(levelChannelId).catch(() => null);
  if (!channel?.isSendable() || channel.guildId !== guild.id) {
    console.error(`The configured level-up channel ${levelChannelId} is missing, from another server, or not sendable.`);
    return;
  }
  if (!channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
    console.error(`The bot cannot send messages in the configured level-up channel ${levelChannelId}.`);
  }
  const panel = levelUpPanel(guild, member, newXp);
  try {
    await channel.send({
      components: [panel],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [member.id] },
    });
  } catch (error) {
    console.error(`Could not send level-up announcement to channel ${levelChannelId}.`, error.code ?? error.message ?? error);
  }
}

function levelUpPanel(guild, member, totalXp) {
  const level = getActivityProgress(totalXp).level;
  const nextRole = getNextActivityRole(guild, level);
  const nextRoleLine = nextRole
    ? nextRole.roleId
      ? `🎁 **Next level role:** <@&${nextRole.roleId}> · Level ${nextRole.level}`
      : `🎁 **Next level role:** ${nextRole.name} · Level ${nextRole.level}`
    : '🎁 **Next level role:** None configured';
  const avatar = member.user.displayAvatarURL({ extension: 'png', size: 128 });
  const panel = new ContainerBuilder().setAccentColor(0xd4af37);
  panel.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## 🎉 Level Up!\nGG <@${member.id}>! You have reached **Level ${level}**. 🚀`,
    ))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar).setDescription(`${member.displayName}'s avatar`)));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(nextRoleLine));
  return panel;
}

function rankSummaryEmbed(guild, userId, title, description, avatarUrl) {
  const guildId = guild.id;
  const totalXp = getMessageXp(guildId, userId);
  const progress = getActivityProgress(totalXp);
  const rank = getXpRank(guildId, userId, totalXp);
  const rankLabel = rank === null ? 'Unranked' : `Rank #${rank.toLocaleString('en-US')}`;
  const voiceHours = (getVoiceTimeSeconds(guildId, userId) / 3600).toFixed(1);
  const introduction = description.trim() ? `${description.trim()}\n` : '';
  const maxLevel = progress.nextLevelCost === undefined;
  const percent = maxLevel ? 100 : Math.floor(progress.remainingXp / progress.nextLevelCost * 100);
  const filled = Math.round(percent / 12.5);
  const bar = `\`${'▰'.repeat(filled)}${'▱'.repeat(8 - filled)}\` **${percent}%**`;
  const levelProgress = maxLevel
    ? `**Level ${progress.level}** · ${rankLabel}\n${bar}\nMaximum level reached`
    : `**Level ${progress.level}** · ${rankLabel}\n${bar}\n${progress.remainingXp.toLocaleString('en-US')} / ${progress.nextLevelCost.toLocaleString('en-US')} XP · ${(progress.nextLevelCost - progress.remainingXp).toLocaleString('en-US')} to next level`;
  const nextRole = getNextActivityRole(guild, progress.level);
  const roleLine = nextRole
    ? nextRole.name === 'Unavailable role'
      ? `\n🎁 Next reward unlocks at Level ${nextRole.level}`
      : `\n🎁 Next level role: ${nextRole.roleId ? `<@&${nextRole.roleId}>` : `**${nextRole.name}**`} · Level ${nextRole.level}`
    : '';
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle(title)
    .setDescription(`${introduction}Chat and hang out in VC to level up · \`/rank\`\n\n${levelProgress}${roleLine}`)
    .setThumbnail(avatarUrl)
    .addFields(
      { name: '⭐ Total XP', value: totalXp.toLocaleString('en-US'), inline: true },
      { name: '💬 Messages', value: getMessageCount(guildId, userId).toLocaleString('en-US'), inline: true },
      { name: '🎙️ VC time', value: `${voiceHours}h`, inline: true },
    )
    .setTimestamp());
}

const activityLeaderboardConfig = {
  level: { title: 'Level Leaderboard', metric: 'level' },
  messages: { title: 'Message Leaderboard', metric: 'messages' },
  voice: { title: 'VC Time Leaderboard', metric: 'voice' },
  pointsLifetime: { title: 'Lifetime Points Leaderboard', metric: 'points', period: 'lifetime' },
  pointsMonthly: { title: 'Monthly Points Leaderboard', metric: 'points', period: 'monthly' },
  pointsWeekly: { title: 'Weekly Points Leaderboard', metric: 'points', period: 'weekly' },
};

function activityLeaderboardEmbed(guildId, kind, page) {
  const config = activityLeaderboardConfig[kind];
  const rows = getActivityLeaderboardRows(guildId, config.metric).map((row) => ({
    ...row,
    level: kind === 'level' ? getActivityProgress(row.score).level : undefined,
  }));
  rows.sort((a, b) => {
    if (kind === 'level' && a.level !== b.level) return b.level - a.level;
    return b.score - a.score || a.user_id.localeCompare(b.user_id);
  });
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.max(0, Math.min(pageCount - 1, page));
  const entries = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const body = entries.length ? entries.map((entry, index) => {
    const position = currentPage * pageSize + index + 1;
    const value = kind === 'level'
      ? `Level ${entry.level}`
      : kind === 'messages'
        ? `${entry.score.toLocaleString('en-US')} messages`
        : `${(entry.score / 3600).toFixed(1)}h VC time`;
    return `**${position}.** <@${entry.user_id}> — ${value}`;
  }).join('\n') : 'No activity data has been recorded yet.';
  return brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle(config.title)
    .setDescription(`${body}\n\nPage ${currentPage + 1} / ${pageCount}`));
}

function activityLeaderboardButtons(kind, page, guildId, ownerId) {
  const totalRows = getActivityLeaderboardRows(guildId, activityLeaderboardConfig[kind].metric).length;
  const pageCount = Math.max(1, Math.ceil(totalRows / 10));
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`activity-board:${kind}:${page - 1}:${ownerId}`)
      .setLabel('‹ Previous').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`activity-board:${kind}:${page + 1}:${ownerId}`)
      .setLabel('Next ›').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1),
  );
}

function multiLeaderboardView(guildId, kind, page) {
  const config = activityLeaderboardConfig[kind];
  if (!config) return null;
  let entries;
  if (config.metric === 'points') {
    entries = getTicketPointsLeaderboard(guildId, config.period, 5000)
      .filter((entry) => entry[config.period] > 0)
      .map((entry) => ({ userId: entry.user_id, value: `${entry[config.period].toLocaleString('en-US')} points` }));
  } else {
    entries = getActivityLeaderboardRows(guildId, config.metric).map((entry) => ({
      userId: entry.user_id,
      level: kind === 'level' ? getActivityProgress(entry.score).level : undefined,
      score: entry.score,
    }));
    entries.sort((a, b) => {
      if (kind === 'level' && a.level !== b.level) return b.level - a.level;
      return b.score - a.score || a.userId.localeCompare(b.userId);
    });
    entries = entries.map((entry) => ({
      userId: entry.userId,
      value: kind === 'level'
        ? `Level ${entry.level}`
        : kind === 'messages'
          ? `${entry.score.toLocaleString('en-US')} messages`
          : `${(entry.score / 3600).toFixed(1)}h VC time`,
    }));
  }
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize));
  const currentPage = Math.max(0, Math.min(pageCount - 1, page));
  const visibleEntries = entries.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const body = visibleEntries.length
    ? visibleEntries.map((entry, index) => {
      const position = currentPage * pageSize + index + 1;
      return `**${position}.** <@${entry.userId}> — ${entry.value}`;
    }).join('\n')
    : 'No activity data has been recorded yet.';
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
    .setTitle(config.title)
    .setDescription(`${body}\n\nPage ${currentPage + 1} / ${pageCount}`));
  return { embed, currentPage, pageCount };
}

function multiLeaderboardControls(guildId, kind, page, showFilter = false) {
  const view = multiLeaderboardView(guildId, kind, page);
  if (!view) return [];
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`multi-board:page:${kind}:${view.currentPage - 1}`)
      .setLabel('‹ Previous').setStyle(ButtonStyle.Secondary).setDisabled(view.currentPage <= 0),
    new ButtonBuilder().setCustomId(`multi-board:page:${kind}:${view.currentPage + 1}`)
      .setLabel('Next ›').setStyle(ButtonStyle.Secondary).setDisabled(view.currentPage >= view.pageCount - 1),
    new ButtonBuilder().setCustomId(`multi-board:filter:${kind}:${view.currentPage}`)
      .setLabel('Filter').setEmoji('🔎').setStyle(ButtonStyle.Primary),
  );
  if (!showFilter) return [buttons];
  const filter = new StringSelectMenuBuilder().setCustomId(`multi-board:select:${view.currentPage}`)
    .setPlaceholder('Choose a leaderboard')
    .setMinValues(1).setMaxValues(1)
    .addOptions(
      { label: 'Level', value: 'level', description: 'Rank members by level' },
      { label: 'Messages', value: 'messages', description: 'Rank members by message count' },
      { label: 'VC Time', value: 'voice', description: 'Rank members by voice time' },
      { label: 'Points - Lifetime', value: 'pointsLifetime', description: 'Rank members by lifetime ticket points' },
      { label: 'Points - Monthly', value: 'pointsMonthly', description: 'Rank members by monthly ticket points' },
      { label: 'Points - Weekly', value: 'pointsWeekly', description: 'Rank members by weekly ticket points' },
    );
  return [buttons, new ActionRowBuilder().addComponents(filter)];
}

function restartVoiceXpSession(guild, member) {
  const key = `${guild.id}:${member.id}`;
  voiceXpSessions.delete(key);
  const voiceState = guild.voiceStates.cache.get(member.id);
  if (!rankEnabled || member.user.bot || !voiceState?.channelId ||
      !isActivityVoiceChannelEnabled(guild.id, voiceState.channelId)) return;
  voiceXpSessions.set(key, {
    guildId: guild.id, userId: member.id, channelId: voiceState.channelId,
    startedAt: Date.now(), trackedSeconds: 0, awardedMinutes: 0,
  });
}

async function fetchActivityMember(guild, user) {
  return guild.members.cache.get(user.id) ?? await guild.members.fetch(user.id).catch(() => null);
}

async function handleXpFullResetButton(interaction) {
  if (!interaction.isButton() || !interaction.customId.startsWith('xpfull-reset:')) return false;
  const [, action, ownerId] = interaction.customId.split(':');
  if (interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who started this reset can use these buttons.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to reset activity data.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'cancel') {
    await interaction.update({ content: 'Full activity reset cancelled.', components: [], allowedMentions: { parse: [] } });
    return true;
  }
  if (action !== 'confirm') return true;

  const guild = interaction.guild;
  await interaction.update({ content: 'Resetting activity data and level reward roles…', components: [], allowedMentions: { parse: [] } });
  resettingActivityGuilds.add(guild.id);
  let members = null;
  let roleFailures = 0;
  try {
    members = await guild.members.fetch().catch((error) => {
      console.error('Could not fetch all members for the full activity reset.', error.code ?? error.message ?? '');
      return null;
    });
    clearGuildActivityData(guild.id);
    for (const [key, session] of voiceXpSessions) {
      if (session.guildId === guild.id) voiceXpSessions.delete(key);
    }
    if (members) {
      const rewardRoleIds = getActivityRoleRewards(guild.id).map(({ role_id: roleId }) => roleId)
        .filter((roleId) => guild.roles.cache.get(roleId)?.editable);
      for (const member of members.values()) {
        const memberRoleIds = rewardRoleIds.filter((roleId) => member.roles.cache.has(roleId));
        if (!memberRoleIds.length) continue;
        await member.roles.remove(memberRoleIds, 'Full server activity data reset').catch((error) => {
          roleFailures += 1;
          console.error(`Could not remove level reward roles from ${member.id} during full activity reset.`, error.code ?? error.message ?? '');
        });
      }
    }
  } catch (error) {
    roleFailures += 1;
    console.error('The full activity reset did not finish cleanly.', error.code ?? error.message ?? error);
  } finally {
    resettingActivityGuilds.delete(guild.id);
    syncVoiceXpSessions(guild);
  }
  await interaction.editReply(members
    ? `All member XP, levels, message data, VC time, reaction records, cooldowns, and configured level reward roles were reset.${roleFailures ? ' Some roles could not be removed; check the bot’s Manage Roles permission and role order.' : ''}`
    : 'Member activity data was reset, but I could not load everyone to remove all reward roles. Check the bot’s Server Members Intent and Manage Roles permission.');
  return true;
}

async function awardReactionXp(reaction, user) {
  if (!rankEnabled || user.bot || resettingActivityGuilds.has(reaction.message.guildId)) return;
  if (reaction.partial) await reaction.fetch();
  if (reaction.message.partial) await reaction.message.fetch();
  const guild = reaction.message.guild;
  if (!guild || guild.id !== serverId) return;
  if (isActivityXpBlacklisted(guild.id, reaction.message.channelId)) return;
  const oldXp = getMessageXp(guild.id, user.id);
  const newXp = addReactionXpOnce(guild.id, user.id, reaction.message.id, XP_PER_REACTION);
  if (newXp === null) return;
  const member = guild.members.cache.get(user.id) ?? await guild.members.fetch(user.id).catch(() => null);
  await applyLevelProgress(guild, member, oldXp, newXp);
}

async function awardVoiceXp(session, member) {
  if (resettingActivityGuilds.has(session.guildId) || !isActivityVoiceChannelEnabled(session.guildId, session.channelId)) return;
  const elapsedSeconds = Math.floor((Date.now() - session.startedAt) / 1000);
  const secondsToRecord = elapsedSeconds - (session.trackedSeconds ?? 0);
  if (secondsToRecord > 0) {
    addVoiceTimeSeconds(session.guildId, session.userId, secondsToRecord);
    session.trackedSeconds = elapsedSeconds;
  }
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  const minutesToAward = elapsedMinutes - session.awardedMinutes;
  if (minutesToAward <= 0) return;
  const oldXp = getMessageXp(session.guildId, session.userId);
  const newXp = awardXpWithCooldown(session.guildId, session.userId, minutesToAward * XP_PER_VOICE_MINUTE);
  if (newXp === null) return;
  session.awardedMinutes = elapsedMinutes;
  await applyLevelProgress(client.guilds.cache.get(session.guildId), member, oldXp, newXp);
}

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  if (!rankEnabled || newState.guild.id !== serverId || resettingActivityGuilds.has(newState.guild.id)) return;
  const member = newState.member ?? oldState.member;
  if (member?.user.bot) return;
  const key = `${newState.guild.id}:${newState.id}`;
  let session = voiceXpSessions.get(key);
  try {
    if (!newState.channelId || !isActivityVoiceChannelEnabled(newState.guild.id, newState.channelId)) {
      if (session) {
        await awardVoiceXp(session, oldState.member ?? member);
        voiceXpSessions.delete(key);
      }
      return;
    }
    if (!session || session.channelId !== newState.channelId) {
      if (session) await awardVoiceXp(session, oldState.member ?? member);
      session = { guildId: newState.guild.id, userId: newState.id, channelId: newState.channelId, startedAt: Date.now(), trackedSeconds: 0, awardedMinutes: 0 };
      voiceXpSessions.set(key, session);
    }
  } catch (error) {
    console.error('Could not update voice XP.', error.code ?? error.message ?? '');
  }
});

async function awardActiveVoiceXp() {
  for (const [key, session] of voiceXpSessions) {
    if (resettingActivityGuilds.has(session.guildId)) continue;
    const guild = client.guilds.cache.get(session.guildId);
    const state = guild?.voiceStates.cache.get(session.userId);
    if (!state?.channelId) {
      voiceXpSessions.delete(key);
      continue;
    }
    if (!isActivityVoiceChannelEnabled(session.guildId, state.channelId)) {
      voiceXpSessions.delete(key);
      continue;
    }
    if (session.channelId !== state.channelId) {
      voiceXpSessions.set(key, {
        guildId: session.guildId, userId: session.userId, channelId: state.channelId,
        startedAt: Date.now(), trackedSeconds: 0, awardedMinutes: 0,
      });
      continue;
    }
    await awardVoiceXp(session, state.member ?? guild.members.cache.get(session.userId));
  }
}

const voiceXpTimer = setInterval(() => {
  awardActiveVoiceXp().catch((error) => console.error('Could not award voice XP.', error.code ?? error.message ?? ''));
}, 15_000);
voiceXpTimer.unref?.();

function initializeVoiceXpSessions(guild) {
  if (!rankEnabled) return;
  for (const state of guild.voiceStates.cache.values()) {
    if (state.channelId && !state.member?.user.bot && isActivityVoiceChannelEnabled(guild.id, state.channelId)) {
      voiceXpSessions.set(`${guild.id}:${state.id}`, {
        guildId: guild.id, userId: state.id, channelId: state.channelId, startedAt: Date.now(), trackedSeconds: 0, awardedMinutes: 0,
      });
    }
  }
}

function syncVoiceXpSessions(guild) {
  if (!rankEnabled) return;
  for (const [key, session] of voiceXpSessions) {
    if (session.guildId !== guild.id) continue;
    const state = guild.voiceStates.cache.get(session.userId);
    if (!state?.channelId || !isActivityVoiceChannelEnabled(guild.id, state.channelId)) {
      voiceXpSessions.delete(key);
    }
  }
  for (const state of guild.voiceStates.cache.values()) {
    if (!state.channelId || state.member?.user.bot || !isActivityVoiceChannelEnabled(guild.id, state.channelId)) continue;
    const key = `${guild.id}:${state.id}`;
    if (!voiceXpSessions.has(key)) {
      voiceXpSessions.set(key, {
        guildId: guild.id, userId: state.id, channelId: state.channelId, startedAt: Date.now(), trackedSeconds: 0, awardedMinutes: 0,
      });
    }
  }
}

client.on(Events.MessageCreate, async (message) => {
  recordSpawnerTicketResponse(message);
  if (message.guildId === serverId) handleStickyActivity(message);
  if (message.guildId === serverId) {
    try { if (await handleAfkMessage(message, messageContentEnabled)) return; }
    catch (error) { console.error('Could not process AFK message.', error.code ?? error.message ?? ''); }
  }
  if (message.guildId === serverId) handleGiveawaySponsorMessage(message);
  rememberGuildMessage(message, messageContentEnabled);
  try {
    if (message.guild && !message.author.bot && !message.webhookId && !message.system && messageContentEnabled) {
      const access = commandAccess(message, prefixCommandName(message.content));
      if (access && !access.allowed) {
        await denyCommandAccess(message);
        return;
      }
      if (access && !hasBotAdminRole(message.member, message.guildId)) grantCommandPermissionView(message, access.permission);
    }
    if (message.guild) grantBotAdminBypass(message.member, message.guildId, message);
    if (message.guildId && !message.author.bot && !message.webhookId && !message.system) {
      if (messageContentEnabled && await handleSpawnerMessage(message)) return;
      if (messageContentEnabled && await handleHelpMessage(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handleStickyPrefix(message)) return;
      if (messageContentEnabled && await handleMemberSearchMessage(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handleTicketMovePrefix(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handlePingProtectionCommand(message)) return;
      if (messageContentEnabled && await handleModerationPrefixCommand(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handleChannelControlPrefixCommand(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handleProtectedMemberMention(message)) return;
      if (message.guildId === serverId && !resettingActivityGuilds.has(message.guildId)) countMessage(message.guildId, message.author.id);
      if (message.guildId === serverId && messageContentEnabled && await handleGiveawayPrefixCommand(message)) return;
      if (message.guildId === serverId && messageContentEnabled && await handleTicketPrefixCommand(message)) return;
      if (message.guildId === serverId) await handleTicketStaffMessage(message);
      if (messageContentEnabled && await handleStaffCommand(message)) return;
      if (message.guildId !== serverId || !rankEnabled || !messageContentEnabled || resettingActivityGuilds.has(message.guildId)) return;
      const rankCommandMatch = message.content.trim().match(/^!rank(?:\s+<@!?(\d+)>)?$/i);
      if (rankCommandMatch) {
        const commandChannelId = getActivityChannels(message.guildId).commands;
        if (!hasBotAdminRole(message.member, message.guildId) && commandChannelId && message.channelId !== commandChannelId) {
          await message.reply({
            content: `Not here, please → <#${commandChannelId}>`,
            allowedMentions: { parse: [], repliedUser: false },
          });
          return;
        }
        const target = rankCommandMatch[1]
          ? message.mentions.users.get(rankCommandMatch[1])
          : message.author;
        if (!target) {
          await message.reply({ content: 'Usage: `!rank` or `!rank @member`.', allowedMentions: { parse: [], repliedUser: false } });
          return;
        }
        const member = message.guild.members.cache.get(target.id) ?? await message.guild.members.fetch(target.id).catch(() => null);
        const name = member?.displayName ?? target.globalName ?? target.username;
        await message.reply({
          embeds: [rankSummaryEmbed(message.guild, target.id, `${name}'s Rank`, '', target.displayAvatarURL({ extension: 'png', size: 128 }))],
          allowedMentions: { repliedUser: false },
        });
        return;
      }
      if (message.content.trim()) {
        if (!isActivityXpBlacklisted(message.guildId, message.channelId)) {
          const oldXp = getMessageXp(message.guildId, message.author.id);
          const xp = awardXpWithCooldown(message.guildId, message.author.id, messageXpForContent(message.content));
          if (xp !== null) await applyLevelProgress(message.guild, message.member, oldXp, xp);
        }
      }
    }
    await handleApplicationAnswer(message);
  } catch (error) {
    console.error('Could not process a message.', error.code ?? error.message);
  }
});

export async function dispatchOfflineInteraction(interaction) {
  if (!offlineInteractionTests) throw new Error('Offline interaction testing is disabled.');
  return client.listeners(Events.InteractionCreate)[0](interaction);
}

try {
  if (!offlineInteractionTests) await client.login(token);
  else {
    legitTimer.unref();
    voiceXpTimer.unref();
  }
} catch (error) {
  console.error('Could not connect to Discord. Check the bot token and network connection.', error.code ?? '');
  client.destroy();
  process.exitCode = 1;
}

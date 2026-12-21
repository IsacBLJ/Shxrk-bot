import { DatabaseSync } from 'node:sqlite';
import { ActionRowBuilder, AutoModerationActionType, AutoModerationRuleEventType, AutoModerationRuleTriggerType, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, ContainerBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, SlashCommandBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder } from 'discord.js';

let database;

function db() {
  if (!database) {
    database = new DatabaseSync('channel-controls.sqlite');
    database.exec(`
      CREATE TABLE IF NOT EXISTS lock_exempt_roles (
        guild_id TEXT NOT NULL, role_id TEXT NOT NULL, PRIMARY KEY (guild_id, role_id)
      );
      CREATE TABLE IF NOT EXISTS channel_locks (
        channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, snapshot TEXT NOT NULL, locked_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS protected_members (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS protected_member_rules (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, rule_id TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS ping_protection_native_rules (
        guild_id TEXT PRIMARY KEY, rule_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ping_protection_strikes (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
  }
  return database;
}

export function getLockExemptRoles(guildId) {
  return db().prepare('SELECT role_id FROM lock_exempt_roles WHERE guild_id = ? ORDER BY role_id').all(guildId).map((row) => row.role_id);
}

export function configurePrivacyCommand() {
  return new SlashCommandBuilder()
    .setName('configureprivacy')
    .setDescription('Configure channel locks and member ping protection.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
}

export function slowmodeCommand() {
  return new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set or remove slowmode in this channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((subcommand) => subcommand.setName('set').setDescription('Set slowmode in this channel.')
      .addIntegerOption((option) => option.setName('time').setDescription('Slowmode length in seconds (1–21600)')
        .setRequired(true).setMinValue(1).setMaxValue(21600)))
    .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove slowmode from this channel.'));
}

export async function handleSlowmodeInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'slowmode') return false;
  if (!interaction.guild || !interaction.channel?.isTextBased()) {
    await interaction.reply({ content: 'Use this command in a server text channel.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
    await interaction.reply({ content: 'You need Manage Channels permission to change slowmode.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const action = interaction.options.getSubcommand();
  const seconds = action === 'set' ? interaction.options.getInteger('time', true) : 0;
  try {
    await interaction.channel.setRateLimitPerUser(seconds, `Slowmode ${action} by ${interaction.user.tag}`);
    const result = seconds
      ? `Slowmode set to ${seconds} second${seconds === 1 ? '' : 's'} in this channel.`
      : 'Slowmode removed from this channel.';
    await interaction.reply({ content: result, allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Could not set slash-command slowmode.', error.code ?? error.message ?? '');
    await interaction.reply({ content: 'I could not change slowmode here. Check that I have Manage Channels permission.', flags: MessageFlags.Ephemeral });
  }
  return true;
}

export async function removeLegacyPingProtectionRules(guild) {
  const legacyRows = db().prepare('SELECT user_id, rule_id FROM protected_member_rules WHERE guild_id = ?').all(guild.id);
  let removed = 0;
  for (const row of legacyRows) {
    try {
      const rule = await guild.autoModerationRules.fetch(row.rule_id).catch(() => null);
      if (rule) await rule.delete('Replaced by bot-managed ping protection');
      removed++;
    } catch (error) {
      console.error(`Could not remove legacy ping-protection rule ${row.rule_id}.`, error.code ?? error.message ?? '');
    }
  }
  db().prepare('DELETE FROM protected_member_rules WHERE guild_id = ?').run(guild.id);
  return removed;
}

export function privacySetupPanel(guild, ownerId, selectedMemberId = null, notice = '') {
  const ids = getLockExemptRoles(guild.id);
  const names = ids.map((id) => guild.roles.cache.get(id)).filter(Boolean).map((role) => `<@&${role.id}>`);
  const selectedMember = selectedMemberId ? guild.members.cache.get(selectedMemberId) : null;
  const protectedIds = db().prepare('SELECT user_id FROM protected_members WHERE guild_id = ? ORDER BY user_id').all(guild.id).map((row) => row.user_id);
  const protectedNames = protectedIds.map((id) => guild.members.cache.get(id)).filter(Boolean).map((member) => `<@${member.id}>`);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Privacy & Channel Controls\nConfigure who can type during a channel lock and which members are protected from pings.\n\n` +
      `### Lock Exempt Roles\nThese roles can type while a channel is locked.\n**Selected (${names.length})**\n${names.length ? names.join('\n') : '*None selected*'}`,
    ));
  const picker = new RoleSelectMenuBuilder().setCustomId(`channel-lock:roles:${ownerId}`).setPlaceholder('Choose exempt roles')
    .setMinValues(0).setMaxValues(25);
  if (ids.length) picker.setDefaultRoles(...ids);
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`channel-lock:clear:${ownerId}`).setLabel('Clear roles').setStyle(ButtonStyle.Secondary).setDisabled(!ids.length),
  ));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `### Protected Members\nSelect a member, then protect or remove their ping protection.\n**Protected (${protectedNames.length})**\n${protectedNames.length ? protectedNames.join(', ') : '*None*'}\n` +
    `**Selected:** ${selectedMember ? `<@${selectedMember.id}>` : '*None*'}` + (notice ? `\n\n${notice}` : ''),
  ));
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId(`privacy:member:${ownerId}`).setPlaceholder('Select a member')
      .setMinValues(1).setMaxValues(1),
  ));
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`privacy:protect:${ownerId}:${selectedMemberId ?? 'none'}`).setLabel('Protect')
      .setStyle(ButtonStyle.Success).setDisabled(!selectedMemberId),
    new ButtonBuilder().setCustomId(`privacy:remove:${ownerId}:${selectedMemberId ?? 'none'}`).setLabel('Remove protection')
      .setStyle(ButtonStyle.Secondary).setDisabled(!selectedMemberId || !protectedIds.includes(selectedMemberId)),
  ));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `### Channel Commands\n?lock / ?unlock lock or restore the current channel.\n` +
    `Use /slowmode set (time in seconds) or !slowmode set 5 to set slowmode here; use /slowmode remove or !slowmode remove to clear it.`,
  ));
  panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `### Slowmode Settings\nSelect a text channel to set or remove its slowmode. The bot will post the result publicly.`,
  ));
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder().setCustomId(`privacy:slow-channel:${ownerId}`).setPlaceholder('Choose a channel to configure slowmode')
      .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1),
  ));
  return panel;
}

export async function handleChannelLockInteraction(interaction) {
  if (!interaction.isRoleSelectMenu() && !interaction.isButton() && !interaction.isUserSelectMenu() &&
    !interaction.isChannelSelectMenu() && !interaction.isModalSubmit()) return false;
  if (!interaction.customId.startsWith('channel-lock:') && !interaction.customId.startsWith('privacy:')) return false;
  const [, action, ownerId, selectedChannelId] = interaction.customId.split(':');
  if (!interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'slow-modal' && interaction.isModalSubmit()) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
      await interaction.reply({ content: 'You need Manage Channels permission to change slowmode.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const channel = interaction.guild.channels.cache.get(selectedChannelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
      await interaction.reply({ content: 'That text channel is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const value = interaction.fields.getTextInputValue('seconds').trim();
    const seconds = value ? Number(value) : 0;
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600) {
      await interaction.reply({ content: 'Enter 1–21600 seconds, or leave it blank to remove slowmode.', flags: MessageFlags.Ephemeral });
      return true;
    }
    try {
      await channel.setRateLimitPerUser(seconds, `Slowmode configured by ${interaction.user.tag}`);
      const result = seconds
        ? `Slowmode set to ${seconds} second${seconds === 1 ? '' : 's'} in <#${channel.id}>.`
        : `Slowmode removed from <#${channel.id}>.`;
      await interaction.reply({ content: result, allowedMentions: { parse: [] } });
    } catch (error) {
      console.error('Could not configure channel slowmode from privacy panel.', error.code ?? error.message ?? '');
      await interaction.reply({ content: 'I could not change slowmode there. Check that the bot has Manage Channels permission in that channel.', flags: MessageFlags.Ephemeral });
    }
    return true;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to configure privacy settings.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.customId.startsWith('privacy:')) {
    if (action === 'slow-channel' && interaction.isChannelSelectMenu()) {
      const channelId = interaction.values[0];
      const modal = new ModalBuilder().setCustomId(`privacy:slow-modal:${ownerId}:${channelId}`).setTitle('Configure Channel Slowmode')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('seconds')
          .setLabel('Seconds (blank removes slowmode)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(5)
          .setPlaceholder('Example: 5')));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'member' && interaction.isUserSelectMenu()) {
      const selectedMemberId = interaction.values[0];
      await interaction.update({ components: [privacySetupPanel(interaction.guild, ownerId, selectedMemberId)], allowedMentions: { parse: [] } });
      return true;
    }
    if ((action === 'protect' || action === 'remove') && interaction.isButton()) {
      const selectedMemberId = interaction.customId.split(':')[3];
      if (!selectedMemberId || selectedMemberId === 'none') {
        await interaction.reply({ content: 'Select a member first.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await interaction.deferUpdate();
      const result = await changePingProtection(interaction.guild, selectedMemberId,
        action === 'protect' ? 'set' : 'remove', interaction.user.tag);
      await interaction.editReply({ components: [privacySetupPanel(interaction.guild, ownerId, selectedMemberId, result)],
        allowedMentions: { parse: [] } });
      return true;
    }
    return false;
  }
  const statement = db().prepare('DELETE FROM lock_exempt_roles WHERE guild_id = ?');
  statement.run(interaction.guildId);
  const roles = action === 'roles' ? interaction.values.filter((id) => id !== interaction.guildId) : [];
  const insert = db().prepare('INSERT OR IGNORE INTO lock_exempt_roles (guild_id, role_id) VALUES (?, ?)');
  for (const roleId of roles) insert.run(interaction.guildId, roleId);
  await interaction.update({ components: [privacySetupPanel(interaction.guild, ownerId)], allowedMentions: { parse: [] } });
  return true;
}

function serializeOverwrites(channel) {
  return {
    synced: channel.permissionsLocked === true,
    overwrites: channel.permissionOverwrites.cache.map((overwrite) => ({
    id: overwrite.id, type: overwrite.type, allow: overwrite.allow.bitfield.toString(), deny: overwrite.deny.bitfield.toString(),
    })),
  };
}

function memberHasExemptRole(member, exemptRoles) {
  return Boolean(member?.roles?.cache?.some((role) => exemptRoles.has(role.id)));
}

async function lockChannel(message) {
  const channel = message.channel;
  const prior = db().prepare('SELECT channel_id FROM channel_locks WHERE channel_id = ?').get(channel.id);
  if (prior) {
    await message.reply({ content: 'This channel is already locked.', allowedMentions: { parse: [], repliedUser: false } });
    return;
  }
  const exemptRoles = new Set(getLockExemptRoles(message.guildId));
  const snapshot = serializeOverwrites(channel);
  db().prepare('INSERT INTO channel_locks (channel_id, guild_id, snapshot, locked_at) VALUES (?, ?, ?, ?)')
    .run(channel.id, message.guildId, JSON.stringify(snapshot), Date.now());
  const reason = `Channel locked by ${message.author.tag}`;
  try {
    await channel.permissionOverwrites.edit(message.guildId, { SendMessages: false }, { reason });
    for (const overwrite of snapshot.overwrites) {
      if (overwrite.id === message.guildId) continue;
      if (overwrite.type === 0) {
        await channel.permissionOverwrites.edit(overwrite.id, { SendMessages: exemptRoles.has(overwrite.id) }, { reason });
      } else {
        const member = message.guild.members.cache.get(overwrite.id) ??
          await message.guild.members.fetch(overwrite.id).catch(() => null);
        const isBot = overwrite.id === message.client.user.id;
        await channel.permissionOverwrites.edit(overwrite.id, { SendMessages: isBot || memberHasExemptRole(member, exemptRoles) }, { reason });
      }
    }
    for (const roleId of exemptRoles) {
      if (roleId !== message.guildId && !snapshot.overwrites.some((overwrite) => overwrite.id === roleId)) {
        await channel.permissionOverwrites.edit(roleId, { SendMessages: true }, { reason });
      }
    }
    await channel.permissionOverwrites.edit(message.client.user.id, { SendMessages: true }, { reason });
    await message.reply({ content: '🔒 This channel is locked. Use `?unlock` to restore its previous permissions.', allowedMentions: { parse: [], repliedUser: false } });
  } catch (error) {
    if (snapshot.synced) await channel.permissionOverwrites.lockPermissions().catch(() => null);
    else await channel.permissionOverwrites.set(snapshot.overwrites.map((entry) => ({
      id: entry.id, type: entry.type, allow: BigInt(entry.allow), deny: BigInt(entry.deny),
    })), 'Restore permissions after failed lock attempt').catch(() => null);
    db().prepare('DELETE FROM channel_locks WHERE channel_id = ?').run(channel.id);
    throw error;
  }
}

async function unlockChannel(message) {
  const channel = message.channel;
  const row = db().prepare('SELECT snapshot FROM channel_locks WHERE channel_id = ?').get(channel.id);
  if (!row) {
    await message.reply({ content: 'This channel is not locked by the bot.', allowedMentions: { parse: [], repliedUser: false } });
    return;
  }
  const snapshot = JSON.parse(row.snapshot);
  if (snapshot.synced) await channel.permissionOverwrites.lockPermissions();
  else await channel.permissionOverwrites.set(snapshot.overwrites.map((entry) => ({
    id: entry.id, type: entry.type, allow: BigInt(entry.allow), deny: BigInt(entry.deny),
  })), `Channel unlocked by ${message.author.tag}`);
  db().prepare('DELETE FROM channel_locks WHERE channel_id = ?').run(channel.id);
  await message.reply({ content: '🔓 This channel is unlocked and its previous permissions are restored.', allowedMentions: { parse: [], repliedUser: false } });
}

export async function handleChannelControlPrefixCommand(message) {
  if (!message.guild || message.author.bot) return false;
  const content = message.content.trim();
  const lockMatch = content.match(/^\?(lock|unlock)$/i);
  const slowSetMatch = content.match(/^!slowmode\s+set(?:\s+(.+))?$/i);
  const slowRemoveMatch = /^!slowmode\s+remove$/i.test(content);
  if (!lockMatch && !slowSetMatch && !slowRemoveMatch) return false;
  if (!message.member?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    await message.reply({ content: 'You need Manage Channels permission to use this command.', allowedMentions: { parse: [], repliedUser: false } });
    return true;
  }
  if (!message.channel.isTextBased() || ((lockMatch) && message.channel.isThread?.())) {
    await message.reply({ content: 'Use this command in a text channel.', allowedMentions: { parse: [], repliedUser: false } });
    return true;
  }
  try {
    if (lockMatch) {
      if (lockMatch[1].toLowerCase() === 'lock') await lockChannel(message);
      else await unlockChannel(message);
      return true;
    }
    if (slowRemoveMatch) {
      await message.channel.setRateLimitPerUser(0, `Slowmode removed by ${message.author.tag}`);
      await message.reply({ content: 'Slowmode has been removed from this channel.', allowedMentions: { parse: [], repliedUser: false } });
      return true;
    }
    const seconds = Number(slowSetMatch[1]);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 21600) {
      await message.reply({ content: 'Use `!slowmode set <seconds>` (from 1 to 21600 seconds).', allowedMentions: { parse: [], repliedUser: false } });
      return true;
    }
    await message.channel.setRateLimitPerUser(seconds, `Slowmode set by ${message.author.tag}`);
    await message.reply({ content: `Slowmode set to ${seconds} second${seconds === 1 ? '' : 's'} in this channel.`, allowedMentions: { parse: [], repliedUser: false } });
  } catch (error) {
    console.error('Could not apply a channel control command.', error.code ?? error.message ?? '');
    await message.reply({ content: 'I could not change this channel. Check that I have Manage Channels permission.',
      allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
  }
  return true;
}

export function getProtectedMemberIds(guildId) {
  return new Set(db().prepare('SELECT user_id FROM protected_members WHERE guild_id = ?').all(guildId).map(row => row.user_id));
}

// Discord accepts at most ten Rust regex patterns, each up to 260 characters.
export function pingProtectionPatterns(ids) {
  const patterns = [];
  let group = [];
  const format = values => '<@!?(?:' + values.join('|') + ')>';
  for (const id of [...new Set(ids)].sort()) {
    if (!/^\d{1,20}$/.test(id)) throw new Error('Invalid member ID');
    if (group.length && format([...group, id]).length > 260) {
      patterns.push(format(group));
      group = [];
    }
    group.push(id);
  }
  if (group.length) patterns.push(format(group));
  if (patterns.length > 10) throw new Error('Discord AutoMod ping-protection limit reached');
  return patterns;
}

const protectionUpdates = new Map();
function withProtectionLock(guildId, operation) {
  const previous = protectionUpdates.get(guildId) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  protectionUpdates.set(guildId, current);
  return current.finally(() => {
    if (protectionUpdates.get(guildId) === current) protectionUpdates.delete(guildId);
  });
}

async function syncNativePingRule(guild, ids) {
  const patterns = pingProtectionPatterns(ids);
  const saved = db().prepare('SELECT rule_id FROM ping_protection_native_rules WHERE guild_id = ?').get(guild.id);
  const rules = await guild.autoModerationRules.fetch();
  const existing = saved ? rules.get(saved.rule_id) : null;
  if (!patterns.length) {
    if (existing?.enabled) await existing.edit({ enabled: false, reason: 'No protected members remain' });
    return;
  }
  const options = {
    name: 'Ping protection',
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerMetadata: { keywordFilter: [], regexPatterns: patterns },
    actions: [{ type: AutoModerationActionType.BlockMessage, metadata: { customMessage: "This member cannot be pinged." } }],
    enabled: true,
    reason: 'Sync protected members',
  };
  const rule = existing ? await existing.edit(options) : await guild.autoModerationRules.create({
    ...options, triggerType: AutoModerationRuleTriggerType.Keyword,
  });
  db().prepare('INSERT OR REPLACE INTO ping_protection_native_rules (guild_id, rule_id) VALUES (?, ?)').run(guild.id, rule.id);
}

export async function restoreNativePingProtection(guild) {
  return withProtectionLock(guild.id, async () => {
    const ids = getProtectedMemberIds(guild.id);
    if (!ids.size && !db().prepare('SELECT rule_id FROM ping_protection_native_rules WHERE guild_id = ?').get(guild.id)) return;
    await syncNativePingRule(guild, ids);
    await removeLegacyPingProtectionRules(guild);
  });
}

async function changePingProtection(guild, userId, action, actorTag) {
  return withProtectionLock(guild.id, () => changePingProtectionLocked(guild, userId, action, actorTag));
}

async function changePingProtectionLocked(guild, userId, action, actorTag) {
  if (userId === guild.client.user.id) return 'The bot cannot be added to the ping protection list.';
  const exists = db().prepare('SELECT user_id FROM protected_members WHERE guild_id = ? AND user_id = ?').get(guild.id, userId);
  if (['protect', 'set'].includes(action.toLowerCase())) {
    if (exists) return 'That member is already ping-protected.';
    const targetMember = await guild.members.fetch(userId).catch(() => null);
    if (!targetMember) return 'That member must be in this server to enable ping protection.';
    const ids = getProtectedMemberIds(guild.id);
    ids.add(userId);
    try { await syncNativePingRule(guild, ids); }
    catch (error) {
      console.error('Could not update AutoMod ping protection.', error.code ?? error.message);
      return 'Could not enable protection. Check the bot’s Manage Server permission and available AutoMod rule slots.';
    }
    db().prepare('INSERT OR IGNORE INTO protected_members (guild_id, user_id) VALUES (?, ?)').run(guild.id, userId);
    return 'That member is now ping-protected by Discord AutoMod.';
  } else {
    if (!exists) return 'That member was not ping-protected.';
    const ids = getProtectedMemberIds(guild.id);
    ids.delete(userId);
    try { await syncNativePingRule(guild, ids); }
    catch (error) {
      console.error('Could not update AutoMod ping protection.', error.code ?? error.message);
      return 'Could not remove protection. Check the bot’s Manage Server permission.';
    }
    db().prepare('DELETE FROM protected_members WHERE guild_id = ? AND user_id = ?').run(guild.id, userId);
    return exists ? `<@${userId}> can be pinged again.` : 'That member was not ping-protected.';
  }
}

export async function handlePingProtectionCommand(message) {
  if (!message.guild || message.author.bot) return false;
  const match = message.content.trim().match(/^!pingprotect\s+(set|remove)\s+<@!?(\d+)>$/i);
  if (!match) return false;
  if (!message.member?.permissions.has(PermissionFlagsBits.ManageMessages)) {
    await message.reply({ content: 'You need Manage Messages permission to change ping protection.', allowedMentions: { parse: [], repliedUser: false } });
    return true;
  }
  const [, action, userId] = match;
  const result = await changePingProtection(message.guild, userId, action.toLowerCase() === 'set' ? 'protect' : 'remove', message.author.tag);
  await message.reply({ content: result, allowedMentions: { parse: [], repliedUser: false } });
  return true;
}

export async function handlePingProtectionInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'pingprotect') return false;
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
    await interaction.reply({ content: 'You need Manage Messages permission to change ping protection.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const action = interaction.options.getSubcommand();
  const user = interaction.options.getUser('member', true);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await changePingProtection(interaction.guild, user.id, action, interaction.user.tag);
  await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
  return true;
}

export async function handleProtectedMemberMention(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system) return false;
  const protectedIds = db().prepare('SELECT user_id FROM protected_members WHERE guild_id = ?').all(message.guildId).map((row) => row.user_id);
  const targetId = protectedIds.find((id) => message.mentions.users.has(id));
  if (!targetId) return false;
  await message.delete().catch((error) => {
    console.error('Could not delete a ping-protected message. Check Manage Messages permission.', error.code ?? error.message ?? '');
  });
  await warnPingProtection(message.guild, message.channel, message.author.id, message.member);
  return true;
}

export async function handleNativePingProtection(execution) {
  if (execution.action.type !== AutoModerationActionType.BlockMessage) return;
  const saved = db().prepare('SELECT rule_id FROM ping_protection_native_rules WHERE guild_id = ?').get(execution.guild.id);
  if (saved?.rule_id !== execution.ruleId || !execution.channel?.isTextBased()) return;
  await warnPingProtection(execution.guild, execution.channel, execution.userId, execution.member);
}

async function warnPingProtection(guild, channel, userId, member) {
  const strikes = db().prepare(`INSERT INTO ping_protection_strikes (guild_id, user_id, count) VALUES (?, ?, 1)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET count = count + 1 RETURNING count`).get(guild.id, userId).count;
  let warning;
  if (strikes < 3) {
    warning = strikes === 1
      ? `🚫 <@${userId}> You can't ping protected members. This is warning 1/3.`
      : `🚫 <@${userId}> You can't ping protected members. This is warning 2/3. Another violation will result in a 1-day timeout.`;
  } else {
    member ??= await guild.members.fetch(userId).catch(() => null);
    try {
      if (!member) throw new Error('member unavailable');
      await member.timeout(24 * 60 * 60 * 1000, 'Third violation of ping protection');
      warning = `🚫 <@${userId}> You reached 3 ping-protection warnings and have been timed out for 1 day.`;
    } catch (error) {
      console.error('Could not apply the 1-day ping-protection timeout. Check Moderate Members permission and role hierarchy.', error.code ?? error.message ?? '');
      warning = `🚫 <@${userId}> You reached 3 ping-protection warnings, but I couldn't apply the 1-day timeout. Staff need to check my permissions and role position.`;
    }
  }
  await channel.send({
    content: warning,
    allowedMentions: { users: [userId] },
  }).catch((error) => console.error('Could not send ping-protection warning.', error.code ?? error.message ?? ''));
}

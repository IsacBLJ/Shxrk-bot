import { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { formatActivityIdentity, sendLogEmbed } from './activity-logs.js';
import {
  deleteModerationMessageSnapshot,
  getModerationLogChannel,
  getModerationMessageSnapshot,
  pruneModerationMessageSnapshots,
  saveModerationMessageSnapshot,
} from './activity-roles.js';

const auditActionLabels = new Map([
  [AuditLogEvent.GuildUpdate, 'Server settings changed'],
  [AuditLogEvent.ChannelCreate, 'Channel created'],
  [AuditLogEvent.ChannelUpdate, 'Channel updated'],
  [AuditLogEvent.ChannelDelete, 'Channel deleted'],
  [AuditLogEvent.ChannelOverwriteCreate, 'Channel permission overwrite created'],
  [AuditLogEvent.ChannelOverwriteUpdate, 'Channel permission overwrite updated'],
  [AuditLogEvent.ChannelOverwriteDelete, 'Channel permission overwrite deleted'],
  [AuditLogEvent.MemberKick, 'Member kicked'],
  [AuditLogEvent.MemberPrune, 'Members pruned'],
  [AuditLogEvent.MemberBanAdd, 'Member banned'],
  [AuditLogEvent.MemberBanRemove, 'Member unbanned'],
  [AuditLogEvent.MemberUpdate, 'Member updated'],
  [AuditLogEvent.MemberRoleUpdate, 'Member roles changed'],
  [AuditLogEvent.BotAdd, 'Bot added'],
  [AuditLogEvent.RoleCreate, 'Role created'],
  [AuditLogEvent.RoleUpdate, 'Role updated'],
  [AuditLogEvent.RoleDelete, 'Role deleted'],
  [AuditLogEvent.InviteCreate, 'Invite created'],
  [AuditLogEvent.InviteDelete, 'Invite deleted'],
  [AuditLogEvent.WebhookCreate, 'Webhook created'],
  [AuditLogEvent.WebhookUpdate, 'Webhook updated'],
  [AuditLogEvent.WebhookDelete, 'Webhook deleted'],
  [AuditLogEvent.EmojiCreate, 'Emoji created'],
  [AuditLogEvent.EmojiUpdate, 'Emoji updated'],
  [AuditLogEvent.EmojiDelete, 'Emoji deleted'],
  [AuditLogEvent.StickerCreate, 'Sticker created'],
  [AuditLogEvent.StickerUpdate, 'Sticker updated'],
  [AuditLogEvent.StickerDelete, 'Sticker deleted'],
  [AuditLogEvent.MessageBulkDelete, 'Messages bulk deleted'],
  [AuditLogEvent.MessagePin, 'Message pinned'],
  [AuditLogEvent.MessageUnpin, 'Message unpinned'],
  [AuditLogEvent.ThreadCreate, 'Thread created'],
  [AuditLogEvent.ThreadUpdate, 'Thread updated'],
  [AuditLogEvent.ThreadDelete, 'Thread deleted'],
  [AuditLogEvent.AutoModerationRuleCreate, 'AutoMod rule created'],
  [AuditLogEvent.AutoModerationRuleUpdate, 'AutoMod rule updated'],
  [AuditLogEvent.AutoModerationRuleDelete, 'AutoMod rule deleted'],
  [AuditLogEvent.AutoModerationBlockMessage, 'AutoMod blocked a message'],
  [AuditLogEvent.AutoModerationFlagToChannel, 'AutoMod flagged a message'],
  [AuditLogEvent.AutoModerationUserCommunicationDisabled, 'AutoMod timed out a member'],
]);

const userActions = new Set([
  AuditLogEvent.MemberKick,
  AuditLogEvent.MemberBanAdd,
  AuditLogEvent.MemberBanRemove,
  AuditLogEvent.MemberUpdate,
  AuditLogEvent.MemberRoleUpdate,
  AuditLogEvent.BotAdd,
  AuditLogEvent.MessageDelete,
  AuditLogEvent.MessagePin,
  AuditLogEvent.MessageUnpin,
  AuditLogEvent.AutoModerationUserCommunicationDisabled,
]);
const channelActions = new Set([
  AuditLogEvent.ChannelCreate,
  AuditLogEvent.ChannelUpdate,
  AuditLogEvent.ChannelDelete,
  AuditLogEvent.ThreadCreate,
  AuditLogEvent.ThreadUpdate,
  AuditLogEvent.ThreadDelete,
]);
const channelAuditActions = new Set([
  ...channelActions,
  AuditLogEvent.ChannelOverwriteCreate,
  AuditLogEvent.ChannelOverwriteUpdate,
  AuditLogEvent.ChannelOverwriteDelete,
]);
const ticketChannelMutationActions = new Set(channelAuditActions);
const roleActions = new Set([
  AuditLogEvent.RoleCreate,
  AuditLogEvent.RoleUpdate,
  AuditLogEvent.RoleDelete,
]);
const seenEntryIds = new Map();
const ticketChannelIds = new Set();
const seenEntryLifetimeMs = 10 * 60 * 1000;
const recentMessageLifetimeMs = 2 * 60 * 60 * 1000;
const maxRecentGuildMessages = 5000;
const maxRecentHistoryChannels = 100;
const recentHistoryPageSize = 100;
const maxCachedMessageContentLength = 2000;
let nextRecentMessageSweepAt = 0;

function pruneRecentMessageSnapshots() {
  pruneModerationMessageSnapshots(Date.now() - recentMessageLifetimeMs, maxRecentGuildMessages);
}

pruneRecentMessageSnapshots();
const recentMessageCleanupTimer = setInterval(() => {
  try {
    pruneRecentMessageSnapshots();
  } catch (error) {
    console.error('Could not prune expired moderation message snapshots.', error.code ?? error.message ?? '');
  }
}, 60_000);
recentMessageCleanupTimer.unref();

function describeValue(value) {
  if (value === undefined) return 'not set';
  if (value === null) return 'none';
  if (Array.isArray(value)) {
    return value.map((item) => describeValue(item)).join(', ') || 'none';
  }
  if (typeof value === 'object') {
    const name = value.name ?? value.id;
    return name ? `${name}${value.id && name !== value.id ? ` (${value.id})` : ''}` : JSON.stringify(value);
  }
  return String(value);
}

function describeChannelType(value) {
  const names = {
    0: 'Text',
    2: 'Voice',
    4: 'Category',
    5: 'Announcement',
    10: 'Announcement thread',
    11: 'Public thread',
    12: 'Private thread',
    13: 'Stage',
    15: 'Forum',
    16: 'Media',
  };
  return names[value] ?? String(value);
}

function describeChangedValue(key, value, guild) {
  if (value === null) return 'none';
  if (value === undefined) return null;
  if (key === 'type') return describeChannelType(value);
  if (key === 'parent_id') {
    const parent = guild?.channels.cache.get(String(value));
    return parent ? `# ${parent.name}` : 'a category';
  }
  if (key === 'nsfw') return value ? 'Yes' : 'No';
  if (key === 'rate_limit_per_user') return Number(value) === 0 ? 'Off' : `${value} seconds`;
  if (key === 'bitrate') return `${Math.round(Number(value) / 1000)} kbps`;
  if (key === 'user_limit') return Number(value) === 0 ? 'Unlimited' : String(value);
  if (key === 'permission_overwrites' && Array.isArray(value)) return `${value.length} overwrite(s)`;
  return describeValue(value);
}

function changeLabel(key) {
  const labels = {
    communication_disabled_until: 'Timeout until',
    name: 'Name',
    type: 'Type',
    parent_id: 'Category',
    bitrate: 'Bitrate',
    user_limit: 'User limit',
    permission_overwrites: 'Permission overwrites',
    nsfw: 'NSFW',
    rate_limit_per_user: 'Slowmode',
    topic: 'Topic',
    position: 'Position',
  };
  return labels[key] ?? key.replaceAll('_', ' ');
}

const permissionNames = new Map([
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.ManageChannels, 'Manage Channels'],
  [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
  [PermissionFlagsBits.CreateInstantInvite, 'Create Invites'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
  [PermissionFlagsBits.SendMessagesInThreads, 'Send Messages in Threads'],
  [PermissionFlagsBits.CreatePublicThreads, 'Create Public Threads'],
  [PermissionFlagsBits.CreatePrivateThreads, 'Create Private Threads'],
  [PermissionFlagsBits.ManageThreads, 'Manage Threads'],
  [PermissionFlagsBits.ReadMessageHistory, 'Read Message History'],
  [PermissionFlagsBits.ManageMessages, 'Manage Messages'],
  [PermissionFlagsBits.EmbedLinks, 'Embed Links'],
  [PermissionFlagsBits.AttachFiles, 'Attach Files'],
  [PermissionFlagsBits.AddReactions, 'Add Reactions'],
  [PermissionFlagsBits.UseExternalEmojis, 'Use External Emojis'],
  [PermissionFlagsBits.Connect, 'Connect'],
  [PermissionFlagsBits.Speak, 'Speak'],
  [PermissionFlagsBits.Stream, 'Stream'],
]);

function describeOverwriteChanges(entry) {
  const descriptions = [];
  for (const change of entry.changes ?? []) {
    if (!['allow', 'deny'].includes(change?.key) || !Object.hasOwn(change, 'new')) continue;
    try {
      const oldBits = BigInt(change.old ?? 0);
      const newBits = BigInt(change.new ?? 0);
      for (const [permission, name] of permissionNames) {
        const wasSet = (oldBits & permission) !== 0n;
        const isSet = (newBits & permission) !== 0n;
        if (wasSet === isSet) continue;
        const state = change.key === 'allow'
          ? (isSet ? 'allowed' : 'no longer allowed')
          : (isSet ? 'denied' : 'no longer denied');
        descriptions.push(`${name} ${state}`);
        if (descriptions.length === 5) break;
      }
    } catch {
      continue;
    }
    if (descriptions.length === 5) break;
  }
  if (descriptions.length === 5) descriptions.push('Additional permission changes');
  return descriptions.join('\n');
}

function describeChanges(entry, guild) {
  if (entry.action === AuditLogEvent.ChannelCreate) return '';
  if ([AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate,
    AuditLogEvent.ChannelOverwriteDelete].includes(entry.action)) {
    return describeOverwriteChanges(entry);
  }
  const changes = Array.isArray(entry.changes) ? entry.changes : [];
  const descriptions = [];
  if (entry.action === AuditLogEvent.MemberRoleUpdate) {
    for (const change of changes) {
      if (change?.key !== '$add' && change?.key !== '$remove') continue;
      const added = change.key === '$add';
      const roles = change.new;
      if (!Array.isArray(roles)) continue;
      for (const roleData of roles) {
        const roleId = roleData?.id ? String(roleData.id) : null;
        const role = roleId ? guild.roles.cache.get(roleId) : null;
        const roleName = roleData?.name ?? role?.name ?? null;
        const roleDisplay = roleId
          ? `<@&${roleId}>${roleName ? ` (${roleName})` : ''}`
          : roleName ?? 'a role';
        descriptions.push(`Role ${added ? 'added' : 'removed'}: ${roleDisplay}`);
      }
    }
    return descriptions.join('\n');
  }

  for (const change of changes) {
    if (!change || typeof change.key !== 'string') continue;
    const hasOld = Object.hasOwn(change, 'old');
    const hasNew = Object.hasOwn(change, 'new');
    if (!hasNew) continue;
    const oldValue = hasOld ? describeChangedValue(change.key, change.old, guild) : null;
    const newValue = describeChangedValue(change.key, change.new, guild);
    if (newValue === null) continue;
    if (hasOld && Object.is(change.old, change.new)) continue;
    const label = changeLabel(change.key);
    descriptions.push(hasOld && oldValue !== null
      ? `${label}: ${oldValue} → ${newValue}`
      : `${label}: ${newValue}`);
    if (descriptions.length === 8) break;
  }
  return descriptions.join('\n').slice(0, 850);
}

function auditTitle(entry) {
  if (entry.action === AuditLogEvent.MemberUpdate) {
    const timeoutChange = entry.changes?.find(({ key }) => key === 'communication_disabled_until');
    if (timeoutChange) return timeoutChange.new ? 'Member timed out' : 'Member timeout removed';
  }
  if (entry.action === AuditLogEvent.ChannelUpdate &&
      entry.changes?.some((change) => change.key === 'name' && Object.hasOwn(change, 'new'))) return 'Channel renamed';
  const overwriteTitle = channelOverwriteTitle(entry);
  if (overwriteTitle) return overwriteTitle;
  return auditActionLabels.get(entry.action);
}

function deniedLockPermission(change, permission) {
  try {
    const oldDenied = (BigInt(change.old ?? 0) & permission) !== 0n;
    const newDenied = (BigInt(change.new ?? 0) & permission) !== 0n;
    if (!oldDenied && newDenied) return 'locked';
    if (oldDenied && !newDenied) return 'unlocked';
  } catch {
    return null;
  }
  return null;
}

function channelOverwriteTitle(entry) {
  if (![AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate,
    AuditLogEvent.ChannelOverwriteDelete].includes(entry.action)) return null;
  const permissions = [PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads,
    PermissionFlagsBits.Connect];
  for (const change of entry.changes ?? []) {
    if (change.key !== 'deny') continue;
    for (const permission of permissions) {
      const state = deniedLockPermission(change, permission);
      if (state) return state === 'locked' ? 'Channel locked' : 'Channel unlocked';
    }
  }
  return null;
}

function hasReadableIdentity(subject) {
  const user = subject?.user ?? subject;
  return Boolean(subject?.displayName || user?.globalName || user?.username || user?.tag);
}

function identityFor(guild, id, subject, unavailableLabel = 'Unavailable') {
  if (!id) return unavailableLabel;
  const member = guild.members.cache.get(id);
  const cachedUser = guild.client.users?.cache?.get(id);
  const namedSubject = hasReadableIdentity(member) ? member
    : hasReadableIdentity(subject) ? subject?.user ?? subject
      : hasReadableIdentity(cachedUser) ? cachedUser : null;
  const user = namedSubject ?? subject?.user ?? subject ?? cachedUser ?? { id };
  if (!hasReadableIdentity(user)) return `Unknown / unavailable (ID ${id}) (<@${id}>)`;
  return formatActivityIdentity(user);
}

async function auditExecutorIdentity(guild, entry) {
  const id = entry.executorId ?? entry.executor?.id;
  if (!id) return { actor: 'Unknown / unavailable (Discord did not provide an executor)' };
  const member = guild.members.cache.get(id);
  if (hasReadableIdentity(member)) return { actor: identityFor(guild, id, member), actorIconURL: avatarURLFor(member) };
  if (hasReadableIdentity(entry.executor)) {
    return { actor: identityFor(guild, id, entry.executor), actorIconURL: avatarURLFor(entry.executor) };
  }

  const cachedUser = guild.client.users?.cache?.get(id);
  if (hasReadableIdentity(cachedUser)) return { actor: identityFor(guild, id, cachedUser), actorIconURL: avatarURLFor(cachedUser) };
  try {
    const fetchedUser = await guild.client.users.fetch(id, { force: true });
    return { actor: identityFor(guild, id, fetchedUser), actorIconURL: avatarURLFor(fetchedUser) };
  } catch (error) {
    console.error(`Could not resolve moderation log executor ${id}.`, error.code ?? error.message ?? '');
    return { actor: identityFor(guild, id, null, `Unknown / unavailable (name could not be fetched; ID ${id})`) };
  }
}

function avatarURLFor(subject) {
  const avatarSubject = subject?.user ?? subject;
  return typeof avatarSubject?.displayAvatarURL === 'function'
    ? avatarSubject.displayAvatarURL({ extension: 'png', size: 64 })
    : undefined;
}

function targetFor(entry, guild) {
  const action = entry.action;
  const bulkDelete = action === AuditLogEvent.MessageBulkDelete;
  const id = bulkDelete ? (entry.extra?.channel?.id ?? entry.targetId) : entry.targetId;
  if (!id) return 'Not provided by Discord';
  if (userActions.has(action)) return identityFor(guild, id, entry.target);
  if (channelActions.has(action) || bulkDelete) {
    const channel = guild.channels.cache.get(id) ?? entry.target;
    const changedName = action === AuditLogEvent.ChannelUpdate
      ? entry.changes?.find((change) => change.key === 'name' && Object.hasOwn(change, 'new'))?.new
      : null;
    const name = changedName ?? channel?.name;
    const suffix = name ? ` — ${name}` : '';
    return `<#${id}>${suffix} (ID: ${id})`;
  }
  if (roleActions.has(action)) {
    const role = guild.roles.cache.get(id) ?? entry.target;
    const name = role?.name ? ` — ${role.name}` : '';
    return `<@&${id}>${name} (ID: ${id})`;
  }
  if (action === AuditLogEvent.ChannelOverwriteCreate || action === AuditLogEvent.ChannelOverwriteUpdate ||
      action === AuditLogEvent.ChannelOverwriteDelete) {
    const channelId = entry.targetId;
    const channel = guild.channels.cache.get(channelId) ?? entry.target;
    const channelName = channel?.name ? ` — ${channel.name}` : '';
    const subjectId = entry.extra?.id;
    const role = subjectId ? guild.roles.cache.get(String(subjectId)) : null;
    const member = subjectId ? guild.members.cache.get(String(subjectId)) : null;
    const subjectName = role?.name ?? member?.displayName ?? member?.user?.globalName ??
      member?.user?.username ?? entry.extra?.name;
    const subject = subjectName
      ? subjectName.startsWith('@') ? subjectName : `@${subjectName}`
      : 'a role or member';
    return `<#${channelId}>${channelName} — permissions ${action === AuditLogEvent.ChannelOverwriteDelete ? 'removed for' : 'changed for'} ${subject}`;
  }
  return entry.target?.name
    ? `${entry.target.name} (ID: ${id})`
    : `ID: ${id}`;
}

function auditColor(action, title) {
  if (title === 'Channel created' || action === AuditLogEvent.InviteCreate ||
      action === AuditLogEvent.MemberBanRemove || title === 'Member timed out') return 0x57f287;
  if (title === 'Channel deleted' || action === AuditLogEvent.MessageBulkDelete ||
      action === AuditLogEvent.RoleDelete || action === AuditLogEvent.MemberBanAdd ||
      action === AuditLogEvent.MemberKick) return 0xfee75c;
  return 0x5865f2;
}

function auditDescription(entry, guild) {
  if (entry.action === AuditLogEvent.ChannelUpdate) {
    const channelName = entry.changes?.find((change) => change.key === 'name' && Object.hasOwn(change, 'new'))?.new
      ?? guild.channels.cache.get(entry.targetId)?.name
      ?? entry.target?.name
      ?? 'Channel';
    const parentChange = entry.changes?.find((change) => change.key === 'parent_id' && Object.hasOwn(change, 'new'));
    if (parentChange && !Object.is(parentChange.old, parentChange.new)) {
      const parentId = parentChange.new;
      const parent = parentId ? guild.channels.cache.get(String(parentId)) : null;
      return parent
        ? `#${channelName} got moved to #${parent.name}`
        : parentId ? `#${channelName} got moved to a category` : `#${channelName} got moved out of its category`;
    }
  }
  if (channelAuditActions.has(entry.action)) return targetFor(entry, guild);
  if (entry.action === AuditLogEvent.InviteCreate) {
    const code = entry.target?.code ?? entry.changes?.find(({ key }) => key === 'code')?.new;
    const inviteChannelId = entry.target?.channelId ?? entry.target?.channel?.id;
    if (code) return `${code}${inviteChannelId ? ` to <#${inviteChannelId}>` : ''}`;
  }
  return null;
}

function auditFieldForTarget(entry, guild) {
  const label = userActions.has(entry.action) ? 'Member' : roleActions.has(entry.action) ? 'Role' : 'Target';
  return { name: label, value: targetFor(entry, guild) };
}

export function moderationLogEmbed({
  title,
  actor,
  actorIconURL,
  target,
  targetLabel = 'Target',
  channelId,
  channelInline = false,
  details,
  detailsLabel = 'Details',
  description,
  fields: eventFields = [],
  color = 0x5865f2,
}) {
  const fields = [...eventFields];
  const actorValue = String(actor || 'Unknown / unavailable (Discord did not provide an executor)');
  if (target) fields.push({ name: targetLabel, value: String(target).slice(0, 1024) });
  if (channelId) fields.push({ name: 'Channel', value: `<#${channelId}>`, inline: channelInline });
  if (details) {
    const detailLines = String(details).split('\n');
    let detailChunk = '';
    let detailIndex = 0;
    for (const line of detailLines) {
      const parts = line.match(/.{1,1024}/g) ?? [''];
      for (const part of parts) {
        if (detailChunk && detailChunk.length + part.length + 1 > 1024) {
          fields.push({ name: detailIndex ? `${detailsLabel} (continued)` : detailsLabel, value: detailChunk });
          detailIndex += 1;
          detailChunk = '';
        }
        detailChunk = detailChunk ? `${detailChunk}\n${part}` : part;
      }
    }
    if (detailChunk) {
      fields.push({ name: detailIndex ? `${detailsLabel} (continued)` : detailsLabel, value: detailChunk });
    }
  }
  const embed = new EmbedBuilder().setColor(0xd4af37)
    .setAuthor({
      name: actorValue.slice(0, 256),
      ...(actorIconURL ? { iconURL: actorIconURL } : {}),
    })
    .setTitle(String(title).slice(0, 256))
    .setTimestamp();
  if (description) embed.setDescription(String(description).slice(0, 4096));
  if (fields.length) embed.addFields(fields);
  return embed;
}

export async function logModerationEvent(client, guildId, event, destinationOverride = null) {
  try {
    return await sendLogEmbed(
      client,
      guildId,
      event,
      destinationOverride ?? getModerationLogChannel(guildId),
      moderationLogEmbed,
      'moderation',
    );
  } catch (error) {
    console.error('Could not resolve the moderation log destination.', error.code ?? error.message ?? '');
    return false;
  }
}

function clipMessageContent(content) {
  if (content.length <= 320) return content || '[empty message]';
  return `${content.slice(0, 317)}...`;
}

function authorSnapshot(author) {
  if (!author?.id) return null;
  return {
    id: author.id,
    username: author.username ?? author.globalName ?? author.id,
    globalName: author.globalName ?? null,
    bot: Boolean(author.bot),
    avatarURL: avatarURLFor(author),
    display: formatActivityIdentity(author),
  };
}

export function rememberGuildMessage(message, messageContentEnabled = true, observedAt = Date.now()) {
  if (!message?.guildId || !message.id || !getModerationLogChannel(message.guildId)) return false;
  const previous = getRememberedGuildMessage(message.id);
  const author = authorSnapshot(message.author) ?? previous?.author;
  if (!author) return false;

  const availableContent = messageContentEnabled
    ? !message.partial && typeof message.content === 'string'
      ? message.content.slice(0, maxCachedMessageContentLength)
      : previous?.content ?? null
    : null;
  const now = Date.now();
  const saved = saveModerationMessageSnapshot({
    messageId: message.id,
    guildId: message.guildId,
    channelId: message.channelId ?? message.channel?.id ?? previous?.channelId ?? null,
    channelName: message.channel?.name ?? previous?.channelName ?? null,
    author,
    content: availableContent,
    rememberedAt: Number.isFinite(observedAt) ? observedAt : now,
  }, maxRecentGuildMessages);
  if (saved && now >= nextRecentMessageSweepAt) {
    pruneRecentMessageSnapshots();
    nextRecentMessageSweepAt = now + 60_000;
  }
  return saved;
}

function timestampFromSnowflake(id) {
  if (typeof id !== 'string' || !/^\d{17,20}$/.test(id)) return 0;
  return Number((BigInt(id) >> 22n) + 1420070400000n);
}

export async function seedRecentGuildMessages(client, messageContentEnabled = true) {
  const channels = [];
  for (const guild of client.guilds.cache.values()) {
    if (!getModerationLogChannel(guild.id) || !guild.members.me) continue;
    const guildChannels = new Set([
      ...guild.channels.cache.values(),
      ...[...client.channels.cache.values()].filter((channel) => channel.guildId === guild.id),
    ]);
    for (const channel of guildChannels) {
      if (!channel.isTextBased?.() || !channel.messages?.fetch ||
          !channel.permissionsFor(guild.members.me)?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ReadMessageHistory,
          ])) continue;
      channels.push({
        channel,
        lastMessageAt: timestampFromSnowflake(channel.lastMessageId),
      });
    }
  }

  channels.sort((left, right) => right.lastMessageAt - left.lastMessageAt);
  let processedCount = 0;
  let snapshotCount = 0;
  for (const { channel } of channels.slice(0, maxRecentHistoryChannels)) {
    let before;
    while (processedCount < maxRecentGuildMessages) {
      let batch;
      try {
        batch = await channel.messages.fetch({
          limit: Math.min(recentHistoryPageSize, maxRecentGuildMessages - processedCount),
          ...(before ? { before } : {}),
        });
      } catch (error) {
        console.error(`Could not seed recent moderation snapshots from channel ${channel.id}.`, error.code ?? error.message ?? '');
        break;
      }
      if (!batch.size) break;

      processedCount += batch.size;
      const messages = [...batch.values()].sort((left, right) => left.createdTimestamp - right.createdTimestamp);
      for (const message of messages) {
        if (rememberGuildMessage(message, messageContentEnabled)) {
          snapshotCount += 1;
        }
      }

      const oldestMessage = messages[0];
      if (batch.size < recentHistoryPageSize) break;
      before = oldestMessage.id;
    }
    if (processedCount >= maxRecentGuildMessages) break;
  }
  return snapshotCount;
}

export function getRememberedGuildMessage(messageId, now = Date.now()) {
  return getModerationMessageSnapshot(messageId, now - recentMessageLifetimeMs);
}

export function buildMessageEditEvent(oldMessage, newMessage, messageContentEnabled = true) {
  if (!newMessage?.guildId || !newMessage.author || newMessage.author.bot) return null;
  const before = !oldMessage?.partial && typeof oldMessage?.content === 'string' ? oldMessage.content : null;
  const after = !newMessage.partial && typeof newMessage.content === 'string' ? newMessage.content : null;
  if (messageContentEnabled && before !== null && after !== null && before === after) return null;
  if (!messageContentEnabled && !oldMessage?.partial &&
      oldMessage?.editedTimestamp !== undefined && oldMessage.editedTimestamp === newMessage.editedTimestamp) return null;

  const unavailable = messageContentEnabled
    ? '[unavailable; the old or new message was partial]'
    : '[unavailable; Message Content Intent is not enabled]';
  const beforeText = messageContentEnabled && before !== null ? clipMessageContent(before) : unavailable;
  const afterText = messageContentEnabled && after !== null ? clipMessageContent(after) : unavailable;
  const messageUrl = newMessage.id && newMessage.channelId
    ? `https://discord.com/channels/${newMessage.guildId}/${newMessage.channelId}/${newMessage.id}`
    : `Message ID: ${newMessage.id ?? 'unavailable'}`;
  const channelId = newMessage.channelId ?? newMessage.channel?.id;
  const channelName = newMessage.channel?.name;
  return {
    title: 'Message edited',
    actor: formatActivityIdentity(newMessage.author),
    actorIconURL: avatarURLFor(newMessage.author),
    color: 0xd4af37,
    fields: [
      { name: 'Channel', value: channelId ? `<#${channelId}>` : channelName ? `# ${channelName}` : '# unknown', inline: true },
      { name: 'Jump', value: `[go to message](${messageUrl})`, inline: true },
      { name: 'Before', value: beforeText },
      { name: 'After', value: afterText },
    ],
  };
}

export function buildMessageDeleteEvent(message, cachedMessage = null, messageContentEnabled = true) {
  if (!message?.guildId) return null;
  const author = authorSnapshot(message.author) ?? cachedMessage?.author;
  const hasEventContent = !message.partial && typeof message.content === 'string';
  const hasCachedContent = typeof cachedMessage?.content === 'string';
  const content = hasEventContent
    ? clipMessageContent(message.content)
    : hasCachedContent
      ? clipMessageContent(cachedMessage.content)
      : messageContentEnabled
        ? '[unavailable; message content was not present in the delete event or recent message cache]'
        : '[unavailable; Message Content Intent is not enabled]';
  const channelId = message.channelId ?? message.channel?.id ?? cachedMessage?.channelId;
  const channelName = message.channel?.name ?? cachedMessage?.channelName;
  return {
    title: 'Message deleted',
    actor: author?.display ?? (author ? formatActivityIdentity(author) : 'Unknown / unavailable (message author not provided)'),
    actorIconURL: author?.avatarURL ?? avatarURLFor(message.author),
    color: 0xd4af37,
    fields: [
      { name: 'Channel', value: channelId ? `<#${channelId}>` : channelName ? `# ${channelName}` : '# unknown' },
      { name: 'Content', value: content },
    ],
  };
}

export async function logGuildMessageEdit(client, oldMessage, newMessage, messageContentEnabled = true) {
  const guildId = newMessage?.guildId;
  const event = buildMessageEditEvent(oldMessage, newMessage, messageContentEnabled);
  if (!guildId || !event) return false;
  return logModerationEvent(client, guildId, event);
}

export async function logGuildMessageDelete(client, message, messageContentEnabled = true) {
  const cachedMessage = getRememberedGuildMessage(message?.id);
  const event = buildMessageDeleteEvent(message, cachedMessage, messageContentEnabled);
  if (!message?.guildId || !event) return false;
  try {
    return await logModerationEvent(client, message.guildId, event);
  } finally {
    deleteModerationMessageSnapshot(message.id);
  }
}

export function buildVoiceStateChangeEvent(oldState, newState) {
  const guildId = newState?.guild?.id ?? oldState?.guild?.id;
  const member = newState?.member ?? oldState?.member;
  if (!guildId || !member?.id || oldState?.channelId === newState?.channelId) return null;

  const oldChannelId = oldState?.channelId ?? null;
  const newChannelId = newState?.channelId ?? null;
  let description;
  if (!oldChannelId && newChannelId) {
    description = `<@${member.id}> joined <#${newChannelId}>`;
  } else if (oldChannelId && !newChannelId) {
    description = `<@${member.id}> left <#${oldChannelId}>`;
  } else {
    description = `<@${member.id}> moved from <#${oldChannelId}> to <#${newChannelId}>`;
  }
  return {
    title: 'Voice activity',
    actor: formatActivityIdentity(member),
    actorIconURL: avatarURLFor(member),
    description,
    color: 0xd4af37,
  };
}

export async function logVoiceStateChange(client, oldState, newState) {
  const guildId = newState?.guild?.id ?? oldState?.guild?.id;
  const event = buildVoiceStateChangeEvent(oldState, newState);
  if (!guildId || !event) return false;
  return logModerationEvent(client, guildId, event);
}

export async function logModerationAuditEntry(client, entry, guild) {
  if (ticketChannelMutationActions.has(entry.action)) {
    const channelId = entry.targetId;
    const channel = channelId ? guild.channels.cache.get(channelId) ?? entry.target : entry.target;
    const topicChange = entry.changes?.find((change) => change.key === 'topic' && typeof change.new === 'string');
    const isApplicationReview = channel?.topic?.startsWith('staff-application:v1;') ||
      topicChange?.new?.startsWith('staff-application:v1;') ||
      /^(?:staff|builder)-(?:application-\d+|(?:accepted|denied)-\d{13}-\d+)$/i.test(channel?.name ?? '');
    const isLegacyApplicationThread = channel?.isThread?.() &&
      /^(?:staff|builder)-(?:application-\d+|(?:accepted|denied)-\d{13}-\d+)$/i.test(channel.name ?? '');
    if (isApplicationReview || isLegacyApplicationThread) return false;
    const isTicketTopic = channel?.topic?.startsWith('control-ticket:v1;') ||
      topicChange?.new?.startsWith('control-ticket:v1;');
    if (channelId && (ticketChannelIds.has(channelId) || isTicketTopic)) {
      ticketChannelIds.add(channelId);
      return false;
    }
  }
  const title = auditTitle(entry);
  if (!title) return false;
  const destinationId = getModerationLogChannel(guild.id);
  if (!destinationId) return false;
  const now = Date.now();
  for (const [id, seenAt] of seenEntryIds) {
    if (now - seenAt > seenEntryLifetimeMs) seenEntryIds.delete(id);
  }
  if (seenEntryIds.has(entry.id)) return false;
  seenEntryIds.set(entry.id, now);
  if (seenEntryIds.size > 2000) seenEntryIds.delete(seenEntryIds.keys().next().value);

  const details = [];
  if (entry.extra?.count) details.push(`Count: ${entry.extra.count}`);
  if (entry.extra?.removed !== undefined) {
    details.push(`Removed: ${entry.extra.removed} members; inactive for ${entry.extra.days} days`);
  }
  const isCategoryMove = entry.action === AuditLogEvent.ChannelUpdate &&
    entry.changes?.some((change) => change.key === 'parent_id' &&
      Object.hasOwn(change, 'new') && !Object.is(change.old, change.new));
  const changes = entry.action === AuditLogEvent.InviteCreate || isCategoryMove
    ? ''
    : describeChanges(entry, guild);
  if (changes) details.push(changes);
  const executor = await auditExecutorIdentity(guild, entry);
  const channelEvent = channelAuditActions.has(entry.action);
  const fields = [];
  if (!channelEvent && entry.targetId && entry.action !== AuditLogEvent.InviteCreate) {
    fields.push(auditFieldForTarget(entry, guild));
  }
  const isTimeout = entry.action === AuditLogEvent.MemberUpdate &&
    entry.changes?.some(({ key }) => key === 'communication_disabled_until');
  if (entry.reason || isTimeout) {
    fields.push({
      name: 'Reason',
      value: entry.reason ?? 'No reason provided',
    });
  }
  const channelTarget = entry.action === AuditLogEvent.MessageBulkDelete
    ? entry.extra?.channel?.id ?? entry.targetId
    : null;
  return sendLogEmbed(client, guild.id, {
    title,
    ...executor,
    description: auditDescription(entry, guild),
    fields,
    channelId: channelTarget,
    channelInline: true,
    details: details.join('\n') || null,
    color: auditColor(entry.action, title),
  }, destinationId, moderationLogEmbed, 'moderation');
}

export function rememberTicketChannel(channel) {
  if (channel?.id) ticketChannelIds.add(channel.id);
}

export async function logReactionCleanup(client, message, kind, emoji = null) {
  const guildId = message.guildId ?? message.guild?.id;
  if (!guildId) return false;
  const details = kind === 'all'
    ? 'All reactions were cleared. Discord does not provide the acting moderator for this gateway event.'
    : `The ${emoji ?? 'unknown'} reaction was removed from this message. Discord does not provide the acting moderator for this gateway event.`;
  const messageUrl = message.id && message.channelId
    ? `https://discord.com/channels/${guildId}/${message.channelId}/${message.id}`
    : `Message ID: ${message.id ?? 'unavailable'}`;
  return logModerationEvent(client, guildId, {
    title: kind === 'all' ? 'All message reactions cleared' : 'Message reaction emoji removed',
    actor: 'Unknown (Discord does not include the actor for reaction cleanup events)',
    target: message.author
      ? `${formatActivityIdentity(message.author)} (${message.author.id})`
      : `Message ID: ${message.id ?? 'unavailable'}`,
    channelId: message.channelId,
    details: `${details}\n${messageUrl}`,
  });
}

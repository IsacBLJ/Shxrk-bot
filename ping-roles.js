import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, EmbedBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, SectionBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { formatActivityIdentity, logActivityEvent } from './activity-logs.js';
import { brandedPanelEmbed } from './panel-brand.js';

const title = 'React to this message to assign yourself roles';
const maxConfiguredPlaces = 10;
const configuredPlacesPerPage = 5;
const emojiChoicesPerPage = 25;
const commonPingEmojis = ['📢', '🎁', '💸', '🕷️', '🎯', '⭐', '🔔', '🎮', '🎉', '💬', '🎵', '🔥', '✅', '❤️', '🌟'];
const pendingReactionRoleEvents = new Set();
const recentReactionRoleEvents = new Map();
const reactionRoleEventLifetimeMs = 10_000;
const maxRecentReactionRoleEvents = 5000;
const pendingEmojiSelections = new Map();
const pingRoleEntries = [
  { emoji: '📢', name: 'Announcement Ping' },
  { emoji: '🎁', name: 'Giveaway Ping' },
  { emoji: '💸', name: 'Quickdrop Ping' },
  { emoji: '🕷️', name: 'Spawner Prices' },
];

let database;
const pingStorageTopic = 'control-bot:ping-role-settings:v1';
const pingStorageChannels = new Map();
const pingStorageWrites = new Map();

function pingRoleSnapshot(guildId) {
  return {
    version: 1, guildId,
    places: getPingRolePlaces(guildId),
    manager: getPingRoleManager(guildId),
    panel: getLatestPingRolePanel(guildId),
  };
}

export function restorePingRoleSnapshot(guildId, snapshot) {
  if (snapshot?.version !== 1 || snapshot.guildId !== guildId || !Array.isArray(snapshot.places)) return;
  const db = pingRoleDatabase();
  // Keep any local configuration already present.
  if (getPingRolePlaces(guildId).some(p => p.role_id || p.emoji) || getPingRoleManager(guildId) ||
      getLatestPingRolePanel(guildId)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const place = db.prepare('INSERT OR REPLACE INTO ping_role_places (guild_id, slot, role_id, emoji) VALUES (?, ?, ?, ?)');
    for (const p of snapshot.places.slice(0, maxConfiguredPlaces)) {
      if (Number.isInteger(p.slot) && p.slot >= 1 && p.slot <= maxConfiguredPlaces)
        place.run(guildId, p.slot, p.role_id ?? null, p.emoji ?? null);
    }
    if (snapshot.manager) db.prepare('INSERT OR REPLACE INTO ping_role_manager_roles VALUES (?, ?)').run(guildId, snapshot.manager);
    if (snapshot.panel) db.prepare('INSERT OR REPLACE INTO ping_role_latest_panels VALUES (?, ?, ?)')
      .run(guildId, snapshot.panel.channel_id, snapshot.panel.message_id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

async function openPingRoleStorage(guild, allowCreate = false) {
  if (!pingStorageChannels.has(guild.id)) {
    const opening = (async () => {
      const channels = await guild.channels.fetch();
      let channel = channels.find(c => c?.type === ChannelType.GuildText && c.topic === pingStorageTopic);
      if (!channel) {
        if (!allowCreate) throw new Error('Ping role storage has not been created.');
        channel = await guild.channels.create({
          name: 'bot-ping-role-settings', type: ChannelType.GuildText, topic: pingStorageTopic,
          permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory] },
            { id: guild.ownerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] },
          ],
        });
      }
      const messages = await channel.messages.fetch({ limit: 100 });
      const backup = messages.find(m => m.author.id === guild.client.user.id && m.content.startsWith('ping-role-settings:v1\n'));
      if (backup) {
        const snapshot = JSON.parse(backup.content.slice('ping-role-settings:v1\n'.length));
        restorePingRoleSnapshot(guild.id, snapshot);
      }
      return { channel, message: backup ?? null };
    })();
    pingStorageChannels.set(guild.id, opening);
    opening.catch(() => pingStorageChannels.delete(guild.id));
  }
  return pingStorageChannels.get(guild.id);
}

async function persistPingRoleSettings(guild) {
  const previous = pingStorageWrites.get(guild.id) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    const storage = await openPingRoleStorage(guild);
    const content = 'ping-role-settings:v1\n' + JSON.stringify(pingRoleSnapshot(guild.id));
    if (storage.message) storage.message = await storage.message.edit({ content, allowedMentions: { parse: [] } });
    else storage.message = await storage.channel.send({ content, allowedMentions: { parse: [] } });
  });
  pingStorageWrites.set(guild.id, write);
  try { await write; } finally { if (pingStorageWrites.get(guild.id) === write) pingStorageWrites.delete(guild.id); }
}

async function savePingRoleBackup(interaction) {
  try { await persistPingRoleSettings(interaction.guild); return true; }
  catch (error) {
    console.error('Could not persist ping role settings to Discord.', error.code ?? error.message);
    await interaction.followUp({ content: 'Settings could not be backed up. Give the bot Manage Channels and access to bot-ping-role-settings, then try again.', flags: MessageFlags.Ephemeral });
    return false;
  }
}
function pingRoleDatabase() {
  if (!database) {
    database = new DatabaseSync(fileURLToPath(new URL('./ping-roles.sqlite', import.meta.url)));
    database.exec(`CREATE TABLE IF NOT EXISTS ping_role_places (
      guild_id TEXT NOT NULL,
      slot INTEGER NOT NULL,
      role_id TEXT,
      emoji TEXT,
      PRIMARY KEY (guild_id, slot),
      UNIQUE (guild_id, role_id),
      CHECK (slot BETWEEN 1 AND ${maxConfiguredPlaces})
    );
    CREATE TABLE IF NOT EXISTS ping_role_latest_panels (
      guild_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ping_role_manager_roles (
      guild_id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL
    )`);
  }
  return database;
}

function getLatestPingRolePanel(guildId) {
  return pingRoleDatabase().prepare(
    'SELECT channel_id, message_id FROM ping_role_latest_panels WHERE guild_id = ?',
  ).get(guildId) ?? null;
}

function registerLatestPingRolePanel(guildId, channelId, messageId) {
  pingRoleDatabase().prepare(`INSERT INTO ping_role_latest_panels (guild_id, channel_id, message_id)
    VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET
      channel_id = excluded.channel_id, message_id = excluded.message_id`)
    .run(guildId, channelId, messageId);
}

export async function recolorPingRolePanel(guild) {
  const latest = getLatestPingRolePanel(guild.id);
  if (!latest) return false;
  const channel = await guild.channels.fetch(latest.channel_id);
  const message = await channel?.messages?.fetch(latest.message_id);
  if (!message || message.author.id !== guild.client.user.id || !readPanel(message) || !message.embeds[0] ||
      message.embeds[0].color === 0xed4245) return false;
  await message.edit({ embeds: [EmbedBuilder.from(message.embeds[0]).setColor(0xd4af37)], allowedMentions: { parse: [] } });
  return true;
}

export function getPingRoleManager(guildId) {
  return pingRoleDatabase().prepare('SELECT role_id FROM ping_role_manager_roles WHERE guild_id = ?').get(guildId)?.role_id ?? null;
}

function canManagePingRoleSettings(member, guildId) {
  const managerRoleId = getPingRoleManager(guildId);
  return Boolean(member?.permissions?.has(PermissionFlagsBits.ManageRoles) ||
    (managerRoleId && (member?.roles?.cache?.has(managerRoleId) || member?.roles?.includes?.(managerRoleId))));
}

export function getPingRolePlaces(guildId) {
  return pingRoleDatabase().prepare(
    'SELECT slot, role_id, emoji FROM ping_role_places WHERE guild_id = ? ORDER BY slot',
  ).all(guildId);
}

function initializePingRolePlaces(guildId, seedEntries = []) {
  const db = pingRoleDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT slot, role_id, emoji FROM ping_role_places WHERE guild_id = ? ORDER BY slot')
      .all(guildId);
    const hasConfiguration = existing.some((place) => place.role_id || place.emoji);
    const insertSlot = db.prepare('INSERT OR IGNORE INTO ping_role_places (guild_id, slot) VALUES (?, ?)');
    for (let slot = 1; slot <= maxConfiguredPlaces; slot += 1) insertSlot.run(guildId, slot);

    if (!hasConfiguration) {
      const current = db.prepare('SELECT slot, role_id, emoji FROM ping_role_places WHERE guild_id = ? ORDER BY slot')
        .all(guildId);
      const bySlot = new Map(current.map((place) => [place.slot, place]));
      const setSeed = db.prepare(`UPDATE ping_role_places SET role_id = ?, emoji = ?
        WHERE guild_id = ? AND slot = ? AND role_id IS NULL AND emoji IS NULL`);
      for (const [index, entry] of seedEntries.slice(0, maxConfiguredPlaces).entries()) {
        const place = bySlot.get(index + 1);
        if (place?.role_id || place?.emoji) continue;
        if (entry.roleId && db.prepare(
          'SELECT 1 FROM ping_role_places WHERE guild_id = ? AND role_id = ?',
        ).get(guildId, entry.roleId)) continue;
        setSeed.run(entry.roleId ?? null, entry.emoji ?? null, guildId, index + 1);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function savePingRolePlaceRole(guildId, slot, roleId) {
  const db = pingRoleDatabase();
  const duplicateRole = db.prepare(
    'SELECT 1 FROM ping_role_places WHERE guild_id = ? AND role_id = ? AND slot != ?',
  ).get(guildId, roleId, slot);
  if (duplicateRole) return 'duplicate-role';
  const result = db.prepare('UPDATE ping_role_places SET role_id = ? WHERE guild_id = ? AND slot = ?')
    .run(roleId, guildId, slot);
  return result.changes ? 'ok' : 'missing-slot';
}

function savePingRolePlaceEmoji(guildId, slot, emoji) {
  const key = emojiKey(emoji);
  const duplicateEmoji = getPingRolePlaces(guildId)
    .some((entry) => entry.slot !== slot && entry.emoji && emojiKey(entry.emoji) === key);
  if (duplicateEmoji) return 'duplicate-emoji';
  const result = pingRoleDatabase().prepare('UPDATE ping_role_places SET emoji = ? WHERE guild_id = ? AND slot = ?')
    .run(emoji, guildId, slot);
  return result.changes ? 'ok' : 'missing-slot';
}

export const configurePingRole = new SlashCommandBuilder()
  .setName('configurepingrole')
  .setDescription('Configure up to 10 self-assignable ping role and emoji places.')
  .setDefaultMemberPermissions(null);

export const pingRoles = new SlashCommandBuilder()
  .setName('pingroles')
  .setDescription('Post the self-assignable ping roles in this channel.')
  .setDefaultMemberPermissions(null);

export const setPing = new SlashCommandBuilder()
  .setName('setping')
  .setDescription('Add a server role to the ping panel.')
  .setDefaultMemberPermissions(null)
  .addRoleOption((option) => option.setName('role').setDescription('Server role to assign').setRequired(true))
  .addStringOption((option) => option.setName('emoji').setDescription('A Unicode or custom server emoji').setRequired(true))
  .addStringOption((option) => option.setName('message_id').setDescription('Panel message ID if it is farther back in this channel'));

const pendingUpdates = new Set();
export const editPing = new SlashCommandBuilder()
  .setName('editping')
  .setDescription('Change the emoji for a role already on the ping panel.')
  .setDefaultMemberPermissions(null)
  .addStringOption((option) => option.setName('role').setDescription('Role already on the panel').setRequired(true).setAutocomplete(true))
  .addStringOption((option) => option.setName('emoji').setDescription('The new emoji').setRequired(true))
  .addStringOption((option) => option.setName('message_id').setDescription('ID of a specific panel in this channel'));

const customEmojiPattern = /^<a?:[\w]{2,32}:(\d{17,20})>$/;
const emojiKey = (emoji) => emoji.match(customEmojiPattern)?.[1] ?? emoji.replaceAll('\uFE0F', '');

export function prepareConfiguredPingRoleEntries(places) {
  const partial = places.find((place) => Boolean(place.role_id) !== Boolean(place.emoji));
  if (partial) {
    const message = partial.role_id
      ? 'has a role but no emoji'
      : 'has an emoji but no role';
    return { error: `Place ${partial.slot} ${message}. Finish setting both before posting the panel.` };
  }
  const complete = places.filter((place) => place.role_id && place.emoji);
  if (!complete.length) return { error: 'Set at least one role and emoji with `/configurepingrole` before posting the panel.' };
  return {
    entries: complete.map(({ role_id: roleId, emoji }) => ({ roleId, emoji })),
  };
}

export function getPingRoleReactionChanges(entries, reactions) {
  const desiredKeys = new Set(entries.map(({ emoji }) => emojiKey(emoji)));
  return {
    additions: entries
      .filter(({ emoji }) => !reactions.some((reaction) =>
        (reaction.emoji.id ?? emojiKey(reaction.emoji.name ?? '')) === emojiKey(emoji) && reaction.me))
      .map(({ emoji }) => emoji),
    removals: reactions.filter((reaction) => {
      const key = reaction.emoji.id ?? emojiKey(reaction.emoji.name ?? '');
      return reaction.me && !desiredKeys.has(key);
    }),
  };
}

export function pingRoleSetupContainer(guild, ownerId, page = 1, selection = null, places = getPingRolePlaces(guild.id)) {
  const pageCount = Math.max(1, Math.ceil(places.length / configuredPlacesPerPage));
  const currentPage = Math.max(1, Math.min(pageCount, page));
  const firstPlaceIndex = (currentPage - 1) * configuredPlacesPerPage;
  const visiblePlaces = places.slice(firstPlaceIndex, firstPlaceIndex + configuredPlacesPerPage);
  const pageHeading = `## Ping Role Configuration · ${currentPage}/${pageCount}\nEach of the ${maxConfiguredPlaces} places saves its role and emoji independently.`;
  const describePlace = (place) => {
    const role = place.role_id ? guild.roles.cache.get(place.role_id) : null;
    const roleText = role ? `<@&${role.id}> — ${role.name}` : place.role_id ? '*Deleted role — choose a replacement*' : '*No role set*';
    const emojiText = place.emoji ?? '*No emoji set*';
    return `**Place ${place.slot}** · ${roleText}\nEmoji · ${emojiText}`;
  };
  const container = new ContainerBuilder().setAccentColor(0xd4af37);

  if (!selection) {
    const managerRoleId = getPingRoleManager(guild.id);
    const managerRole = managerRoleId ? guild.roles.cache.get(managerRoleId) : null;
    const actionRows = pingRoleSetupActionRows(ownerId, visiblePlaces, currentPage, pageCount);
    const managerPicker = new RoleSelectMenuBuilder().setCustomId(`pingrole-setup:manager-select:${ownerId}`)
      .setPlaceholder('Choose role allowed to manage ping panels').setMinValues(1).setMaxValues(1);
    if (managerRole) managerPicker.setDefaultRoles(managerRole.id);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${pageHeading}\n**Ping panel manager role:** ${managerRole ? `<@&${managerRole.id}>` : '*Manage Roles permission*'}`,
    )).addActionRowComponents(new ActionRowBuilder().addComponents(managerPicker))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pingrole-setup:manager-clear:${ownerId}`)
          .setLabel('Clear manager role').setStyle(ButtonStyle.Secondary).setDisabled(!managerRoleId),
      ));
    for (let index = 0; index < visiblePlaces.length; index += 1) {
      const place = visiblePlaces[index];
      const description = describePlace(place);
      container.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(description))
        .setButtonAccessory(pingRoleRoleButton(ownerId, place)));
      container.addActionRowComponents(actionRows[index]);
    }
    if (!visiblePlaces.length) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(pageHeading));
  } else if (selection.action === 'role') {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(pageHeading))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(visiblePlaces.map(describePlace).join('\n\n')));
    const picker = new RoleSelectMenuBuilder()
      .setCustomId(`pingrole-setup:role-select:${ownerId}:${selection.slot}`)
      .setPlaceholder(`Choose the role for Place ${selection.slot}`)
      .setMinValues(1).setMaxValues(1);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pingrole-setup:back:${ownerId}:${currentPage}`)
        .setLabel('Back').setStyle(ButtonStyle.Secondary),
    ));
  }
  return container;
}

function getPingRoleEmojiChoices(guild, applicationEmojis = []) {
  const unicode = commonPingEmojis.map((emoji, index) => ({
    value: `u-${index}`,
    label: emoji,
    description: 'Unicode emoji',
    emoji: { name: emoji },
  }));
  const custom = [...guild.emojis.cache.values()]
    .filter((emoji) => emoji.available)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((emoji) => ({
      value: `c-${emoji.id}`,
      label: emoji.name.slice(0, 100),
      description: 'Custom server emoji',
      emoji: { id: emoji.id, name: emoji.name, animated: emoji.animated },
    }));
  const serverIds = new Set([...guild.emojis.cache.keys()]);
  const application = [...applicationEmojis.values()]
    .filter((emoji) => emoji.name && !serverIds.has(emoji.id))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((emoji) => ({
      value: `a-${emoji.id}`,
      label: emoji.name.slice(0, 100),
      description: 'Bot application emoji',
      emoji: { id: emoji.id, name: emoji.name, animated: emoji.animated },
    }));
  return [...unicode, ...custom, ...application];
}
const commonEmojiNames = ['announcement megaphone', 'gift present giveaway', 'money wings dollar', 'spider',
  'target bullseye', 'star', 'bell notification', 'controller gaming', 'party celebration', 'chat message',
  'music note', 'fire', 'check yes', 'heart love', 'glowing star'];

export function searchPingRoleEmojis(guild, input, applicationEmojis = []) {
  const query = input.trim();
  if (!query) return [];
  const custom = customEmojiPattern.exec(query);
  const id = custom?.[1] ?? (/^\d{17,20}$/.test(query) ? query : null);
  if (id) return getPingRoleEmojiChoices(guild, applicationEmojis)
    .filter(choice => choice.value === 'c-' + id || choice.value === 'a-' + id);
  const term = query.replace(/^:+|:+$/g, '').toLowerCase();
  return getPingRoleEmojiChoices(guild, applicationEmojis).filter(choice => {
    const unicodeIndex = choice.value.startsWith('u-') ? Number(choice.value.slice(2)) : -1;
    return choice.label.toLowerCase().includes(term) ||
      (unicodeIndex >= 0 && commonEmojiNames[unicodeIndex]?.includes(term));
  });
}

export function pingRoleSetupActionRows(ownerId, places, currentPage, pageCount) {
  const rows = places.map((place) => new ActionRowBuilder().addComponents(
    pingRoleEmojiButton(ownerId, place),
  ));
  const lastRow = rows[rows.length - 1];
  if (lastRow) {
    lastRow.addComponents(
      new ButtonBuilder().setCustomId(`pingrole-setup:page:${ownerId}:${currentPage - 1}`)
        .setLabel('‹').setStyle(ButtonStyle.Secondary).setDisabled(currentPage <= 1),
      new ButtonBuilder().setCustomId(`pingrole-setup:page:${ownerId}:${currentPage + 1}`)
        .setLabel('›').setStyle(ButtonStyle.Secondary).setDisabled(currentPage >= pageCount),
    );
  }
  return rows;
}

function pingRoleRoleButton(ownerId, place) {
  return new ButtonBuilder()
    .setCustomId(`pingrole-setup:role-open:${ownerId}:${place.slot}`)
    .setLabel('Set Role')
    .setStyle(place.role_id ? ButtonStyle.Secondary : ButtonStyle.Success);
}

export function getPingRoleEmojiPage(guild, page = 1) {
  const choices = getPingRoleEmojiChoices(guild);
  const pageCount = Math.max(1, Math.ceil(choices.length / emojiChoicesPerPage));
  const currentPage = Math.max(1, Math.min(pageCount, page));
  const firstOption = (currentPage - 1) * emojiChoicesPerPage;
  return {
    choices: choices.slice(firstOption, firstOption + emojiChoicesPerPage),
    currentPage,
    pageCount,
  };
}

function resolvePingRoleEmojiChoice(guild, value, applicationEmojis = []) {
  const [type, identifier] = value.split('-');
  if (type === 'u') {
    const index = Number(identifier);
    return Number.isInteger(index) ? commonPingEmojis[index] ?? null : null;
  }
  if (type === 'c') {
    const emoji = guild.emojis.cache.get(identifier);
    return emoji?.available ? emoji.toString() : null;
  }
  if (type === 'a') return applicationEmojis.get?.(identifier)?.toString() ?? null;
  return null;
}

export function pingRoleEmojiButton(ownerId, place) {
  const button = new ButtonBuilder()
    .setCustomId(`pingrole-setup:emoji-open:${ownerId}:${place.slot}`)
    .setLabel('Set Emoji')
    .setStyle(place.emoji ? ButtonStyle.Secondary : ButtonStyle.Success);
  if (place.emoji) button.setEmoji(place.emoji);
  return button;
}

function pingRoleEmojiPickerContainer(guild, ownerId, slot, page = 1) {
  const { choices, currentPage, pageCount } = getPingRoleEmojiPage(guild, page);
  const picker = new StringSelectMenuBuilder()
    .setCustomId(`pingrole-setup:emoji-select:${ownerId}:${slot}:${currentPage}`)
    .setPlaceholder('Choose a Unicode or server emoji')
    .setMinValues(1).setMaxValues(1)
    .addOptions(choices);
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Choose Emoji · Place ${slot} · Page ${currentPage}/${pageCount}\nSelect an emoji to preview it, then press **Add Emoji** to save it.`,
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(picker))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-page:${ownerId}:${slot}:${currentPage - 1}`)
        .setLabel('‹').setStyle(ButtonStyle.Secondary).setDisabled(currentPage <= 1),
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-page:${ownerId}:${slot}:${currentPage + 1}`)
        .setLabel('›').setStyle(ButtonStyle.Secondary).setDisabled(currentPage >= pageCount),
      new ButtonBuilder().setCustomId(`pingrole-setup:back:${ownerId}:${Math.ceil(slot / configuredPlacesPerPage)}`)
        .setLabel('Back').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-search:${ownerId}:${slot}`)
        .setLabel('Search').setStyle(ButtonStyle.Primary),
    ));
  return container;
}

function pingRoleEmojiSearchResults(guild, ownerId, slot, query, applicationEmojis) {
  const matches = searchPingRoleEmojis(guild, query, applicationEmojis);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Emoji search · Place ${slot}\n${matches.length ? `${matches.length} match(es). Choose an emoji below.` : 'No matches in this server or this bot application. Check the ID or use an emoji owned by this bot.'}`));
  if (matches.length) panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(`pingrole-setup:emoji-select:${ownerId}:${slot}:1`)
      .setPlaceholder('Choose a matching emoji').addOptions(matches.slice(0, 25))));
  panel.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pingrole-setup:emoji-search:${ownerId}:${slot}`).setLabel('Search again').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`pingrole-setup:emoji-page:${ownerId}:${slot}:1`).setLabel('Browse').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`pingrole-setup:back:${ownerId}:${Math.ceil(slot / configuredPlacesPerPage)}`).setLabel('Back').setStyle(ButtonStyle.Secondary)));
  return panel;
}

function pingRoleEmojiPreviewContainer(ownerId, slot, token, emoji) {
  return new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Preview Emoji · Place ${slot}\n${emoji}\n\nPress **Add Emoji** to save this selection.`,
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-add:${ownerId}:${slot}:${token}`)
        .setLabel('Add Emoji').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-choose:${ownerId}:${slot}:${token}`)
        .setLabel('Choose another').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`pingrole-setup:emoji-back:${ownerId}:${slot}:${token}`)
        .setLabel('Back').setStyle(ButtonStyle.Secondary),
    ));
}

async function openPingRoleSetup(interaction) {
  if (!interaction.guild) {
    await interaction.reply({ content: 'You need Manage Roles or the configured ping panel manager role to configure ping roles.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
  try {
    await openPingRoleStorage(interaction.guild, canManagePingRoleSettings(interaction.member, interaction.guildId));
  } catch (error) {
    console.error('Could not open ping role storage.', error.code ?? error.message);
    await interaction.editReply({ components: [new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent('Could not open persistent ping-role storage. Give the bot Manage Channels and access to bot-ping-role-settings, then try again.'))] });
    return;
  }
  if (!canManagePingRoleSettings(interaction.member, interaction.guildId)) {
    await interaction.editReply({ components: [new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent('You need Manage Roles or the configured ping panel manager role to configure ping roles.'))] });
    return;
  }
  const places = getPingRolePlaces(interaction.guildId);
  const existingPanel = interaction.channel ? await findPanel(interaction.channel) : null;
  if (existingPanel && readPanel(existingPanel)) {
    registerLatestPingRolePanel(interaction.guildId, interaction.channelId, existingPanel.id);
  }
  if (!places.some((place) => place.role_id || place.emoji)) {
    let seeds = [];
    if (existingPanel) {
      seeds = (readPanel(existingPanel) ?? []).slice(0, maxConfiguredPlaces)
        .map(({ roleId, emoji }) => ({ roleId, emoji }));
    } else {
      const roles = await interaction.guild.roles.fetch();
      seeds = pingRoleEntries.flatMap(({ emoji, name }) => {
        const matches = roles.filter((role) => role.name === name);
        return matches.size === 1 ? [{ roleId: matches.first().id, emoji }] : [];
      });
    }
    initializePingRolePlaces(interaction.guildId, seeds);
  } else {
    initializePingRolePlaces(interaction.guildId);
  }
  try { await persistPingRoleSettings(interaction.guild); }
  catch (error) { console.error('Could not back up ping role settings.', error.code ?? error.message); }
  await interaction.editReply({
    components: [pingRoleSetupContainer(interaction.guild, interaction.user.id)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
}

async function updatePingRoleSetup(interaction, ownerId, page = 1) {
  await interaction.deferUpdate();
  await savePingRoleBackup(interaction);
  await interaction.editReply({ components: [pingRoleSetupContainer(interaction.guild, ownerId, page)],
    allowedMentions: { parse: [] } });
}

export async function handlePingRoleSetupInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === configurePingRole.name) {
    await openPingRoleSetup(interaction);
    return true;
  }
  if (!interaction.customId?.startsWith('pingrole-setup:')) return false;
  if (!interaction.isButton() && !interaction.isRoleSelectMenu() &&
      !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return false;

  const [, action, ownerId, slotText, extra] = interaction.customId.split(':');
  if (!interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this setup panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!canManagePingRoleSettings(interaction.member, interaction.guildId)) {
    await interaction.reply({ content: 'You need Manage Roles or the configured ping panel manager role to configure ping roles.', flags: MessageFlags.Ephemeral });
    return true;
  }

  const slot = Number(slotText);
  if (action === 'emoji-search' || action === 'emoji-search-save') {
    if (!Number.isInteger(slot) || !getPingRolePlaces(interaction.guildId).some(place => place.slot === slot)) {
      await interaction.reply({ content: 'That role place no longer exists.', flags: MessageFlags.Ephemeral }); return true;
    }
    if (action === 'emoji-search' && interaction.isButton()) {
      await interaction.showModal(new ModalBuilder().setCustomId(`pingrole-setup:emoji-search-save:${ownerId}:${slot}`)
        .setTitle('Search for an emoji').addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('query').setLabel('Emoji name, code or ID')
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)
            .setPlaceholder('skeleton, :name:, or <:name:123...>'))));
      return true;
    }
    if (action === 'emoji-search-save' && interaction.isModalSubmit()) {
      const query = interaction.fields.getTextInputValue('query');
      await interaction.deferUpdate();
      await interaction.guild.emojis.fetch().catch(() => null);
      const applicationEmojis = await interaction.client.application?.emojis.fetch().catch(() => null);
      await interaction.editReply({ components: [pingRoleEmojiSearchResults(interaction.guild, ownerId, slot, query, applicationEmojis ?? [])],
        allowedMentions: { parse: [] } });
      return true;
    }
  }
  if (action === 'manager-clear' && interaction.isButton()) {
    pingRoleDatabase().prepare('DELETE FROM ping_role_manager_roles WHERE guild_id = ?').run(interaction.guildId);
    await updatePingRoleSetup(interaction, ownerId);
    return true;
  }
  if (action === 'manager-select' && interaction.isRoleSelectMenu()) {
    const role = interaction.guild.roles.cache.get(interaction.values[0]) ??
      await interaction.guild.roles.fetch(interaction.values[0]).catch(() => null);
    if (!role || role.id === interaction.guild.id || role.managed) {
      await interaction.reply({ content: 'Choose a regular server role to manage ping panels.', flags: MessageFlags.Ephemeral });
      return true;
    }
    pingRoleDatabase().prepare(`INSERT INTO ping_role_manager_roles (guild_id, role_id) VALUES (?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(interaction.guildId, role.id);
    await updatePingRoleSetup(interaction, ownerId);
    return true;
  }
  if (action === 'role-open' && interaction.isButton()) {
    if (!Number.isInteger(slot) || !getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      await interaction.reply({ content: 'That role place no longer exists. Reopen `/configurepingrole`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({
      components: [pingRoleSetupContainer(interaction.guild, ownerId,
        Math.ceil(slot / configuredPlacesPerPage), { action: 'role', slot })],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'emoji-open' && interaction.isButton()) {
    if (!Number.isInteger(slot) || !getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      await interaction.reply({ content: 'That role place no longer exists. Reopen `/configurepingrole`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({
      components: [pingRoleEmojiPickerContainer(interaction.guild, ownerId, slot)],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'emoji-page' && interaction.isButton()) {
    const page = Number(extra);
    if (!Number.isInteger(slot) || !Number.isInteger(page) ||
        !getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      await interaction.reply({ content: 'That emoji picker is out of date. Reopen `/configurepingrole`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({
      components: [pingRoleEmojiPickerContainer(interaction.guild, ownerId, slot, page)],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'emoji-select' && interaction.isStringSelectMenu()) {
    if (!Number.isInteger(slot) || !getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      await interaction.reply({ content: 'That role place no longer exists.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const value = interaction.values[0];
    if (value.startsWith('a-')) await interaction.deferUpdate();
    const applicationEmojis = interaction.client.application?.emojis.cache;
    const emoji = resolvePingRoleEmojiChoice(interaction.guild, value, applicationEmojis);
    if (!emoji) {
      if (interaction.deferred) await interaction.followUp({ content: 'That emoji is no longer available. Search again.', flags: MessageFlags.Ephemeral });
      else await interaction.reply({ content: 'That emoji is no longer available. Reopen the emoji picker.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const token = randomUUID();
    pendingEmojiSelections.set(token, { guildId: interaction.guildId, ownerId, slot, emoji });
    await (interaction.deferred ? interaction.editReply({
      components: [pingRoleEmojiPreviewContainer(ownerId, slot, token, emoji)],
      allowedMentions: { parse: [] },
    }) : interaction.update({
      components: [pingRoleEmojiPreviewContainer(ownerId, slot, token, emoji)],
      allowedMentions: { parse: [] },
    }));
    return true;
  }
  if (action === 'emoji-add' && interaction.isButton()) {
    const pending = pendingEmojiSelections.get(extra);
    if (!pending || pending.guildId !== interaction.guildId || pending.ownerId !== ownerId || pending.slot !== slot) {
      await interaction.reply({ content: 'That emoji selection expired. Choose an emoji again.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      pendingEmojiSelections.delete(extra);
      await interaction.reply({ content: 'That role place no longer exists.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const result = savePingRolePlaceEmoji(interaction.guildId, slot, pending.emoji);
    if (result !== 'ok') {
      const message = result === 'duplicate-emoji'
        ? 'That emoji is already assigned to another place.'
        : 'That role place no longer exists.';
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
      return true;
    }
    pendingEmojiSelections.delete(extra);
    await updatePingRoleSetup(interaction, ownerId, Math.ceil(slot / configuredPlacesPerPage));
    await logActivityEvent(interaction.client, interaction.guildId, {
      title: 'Ping role place updated',
      actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId,
      details: `Place ${slot} emoji set to ${pending.emoji}.`,
    });
    const refreshResult = await refreshLatestPingRolePanel(interaction, `Place ${slot} emoji saved.`);
    await reportPingRolePanelRefresh(interaction, refreshResult);
    return true;
  }
  if ((action === 'emoji-choose' || action === 'emoji-back') && interaction.isButton()) {
    pendingEmojiSelections.delete(extra);
    const components = action === 'emoji-choose'
      ? pingRoleEmojiPickerContainer(interaction.guild, ownerId, slot)
      : pingRoleSetupContainer(interaction.guild, ownerId, Math.ceil(slot / configuredPlacesPerPage));
    await interaction.update({ components: [components], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'back' && interaction.isButton()) {
    await interaction.update({
      components: [pingRoleSetupContainer(interaction.guild, ownerId, Number.isInteger(slot) ? slot : 1)],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'page' && interaction.isButton()) {
    await interaction.update({
      components: [pingRoleSetupContainer(interaction.guild, ownerId, slot)],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'role-select' && interaction.isRoleSelectMenu()) {
    if (!Number.isInteger(slot) || !getPingRolePlaces(interaction.guildId).some((place) => place.slot === slot)) {
      await interaction.reply({ content: 'That role place no longer exists.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const role = interaction.guild.roles.cache.get(interaction.values[0]) ??
      await interaction.guild.roles.fetch(interaction.values[0]).catch(() => null);
    if (!role || role.id === interaction.guild.id || !role.editable ||
        !interaction.guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      await interaction.reply({ content: 'Choose a role the bot can assign. The bot needs Manage Roles and must be above it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.user.id !== interaction.guild.ownerId &&
        interaction.member.roles.highest.comparePositionTo(role) <= 0) {
      await interaction.reply({ content: 'Choose a role below your highest role.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const result = savePingRolePlaceRole(interaction.guildId, slot, role.id);
    if (result !== 'ok') {
      const message = result === 'duplicate-role'
        ? 'That role is already assigned to another place.'
        : 'That role place no longer exists.';
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
      return true;
    }
    await updatePingRoleSetup(interaction, ownerId, Math.ceil(slot / configuredPlacesPerPage));
    await logActivityEvent(interaction.client, interaction.guildId, {
      title: 'Ping role place updated',
      actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId,
      details: `Place ${slot} role set to <@&${role.id}>.`,
    });
    const refreshResult = await refreshLatestPingRolePanel(interaction, `Place ${slot} role saved.`);
    await reportPingRolePanelRefresh(interaction, refreshResult);
    return true;
  }
  return true;
}

function readPanel(message) {
  const embed = message.embeds[0];
  if (message.author?.id !== message.client.user.id || embed?.title !== title) return null;

  return (embed.description ?? '').split('\n').flatMap((line) => {
    const match = line.trim().match(/^>\s*(.+?)\s+`-`\s+<@&(\d+)>$/);
    return match ? [{ emoji: match[1], roleId: match[2] }] : [];
  });
}

async function findPanel(channel, messageId) {
  if (messageId) return channel.messages.fetch(messageId).catch(() => null);
  return (await channel.messages.fetch({ limit: 100 })).find((message) => readPanel(message));
}

async function refreshLatestPingRolePanel(interaction, changeDescription) {
  const { guild } = interaction;
  const latest = getLatestPingRolePanel(guild.id);
  if (!latest) return { status: 'untracked' };

  const prepared = prepareConfiguredPingRoleEntries(getPingRolePlaces(guild.id));
  if (prepared.error) {
    console.warn(`Leaving the latest ping panel unchanged: ${prepared.error}`);
    return { status: 'incomplete', message: prepared.error };
  }
  if (pendingUpdates.has(latest.message_id)) {
    return { status: 'busy', message: 'The latest ping panel is already being updated. Try again in a moment.' };
  }

  pendingUpdates.add(latest.message_id);
  try {
    const channel = guild.channels.cache.get(latest.channel_id) ??
      await guild.channels.fetch(latest.channel_id);
    if (!channel?.messages?.fetch) {
      return { status: 'error', message: 'The saved ping panel channel is no longer available.' };
    }
    const panel = await channel.messages.fetch(latest.message_id);
    if (panel.guildId !== guild.id || !readPanel(panel)) {
      return { status: 'error', message: 'The saved latest ping panel is no longer available.' };
    }

    const roles = await guild.roles.fetch();
    const entries = prepared.entries.map(({ roleId, emoji }) => ({ role: roles.get(roleId), emoji }));
    const unavailable = entries.find(({ role }) => !role);
    if (unavailable) {
      return { status: 'error', message: 'A configured role no longer exists. Fix it with `/configurepingrole`.' };
    }
    const reactions = [...panel.reactions.cache.values()];
    const changes = getPingRoleReactionChanges(entries, reactions);
    const addedReactions = [];
    try {
      for (const emoji of changes.additions) addedReactions.push(await panel.react(emoji));

      const description = entries.map(({ role, emoji }) => `> ${emoji} \`-\` <@&${role.id}>`).join('\n');
      await panel.edit({
        embeds: [EmbedBuilder.from(panel.embeds[0]).setDescription(description).setColor(0xd4af37)],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      for (const reaction of addedReactions) {
        await reaction.users.remove(guild.client.user.id).catch((cleanupError) => {
          console.error('Could not roll back a ping panel reaction.', cleanupError.code ?? '');
        });
      }
      throw error;
    }

    let staleReactionFailure = false;
    for (const reaction of changes.removals) {
      try {
        await reaction.users.remove(guild.client.user.id);
      } catch (error) {
        staleReactionFailure = true;
        console.error('Could not remove an obsolete bot reaction from the ping panel.', error.code ?? '');
      }
    }
    await logActivityEvent(interaction.client, guild.id, {
      title: 'Ping roles panel refreshed',
      actor: formatActivityIdentity(interaction.user),
      channelId: panel.channelId,
      details: `${changeDescription} Updated ${entries.length} role/emoji pairs on panel ${panel.id}.${staleReactionFailure ? ' Some obsolete bot reactions could not be removed.' : ''}`,
    });
    return staleReactionFailure
      ? { status: 'warning', message: 'The panel updated, but I could not clear every obsolete bot reaction.' }
      : { status: 'updated' };
  } catch (error) {
    console.error('Could not refresh the latest ping roles panel.', error.code ?? error.message ?? '');
    return { status: 'error', message: 'Your setting was saved, but I could not refresh the latest ping panel.' };
  } finally {
    pendingUpdates.delete(latest.message_id);
  }
}

async function reportPingRolePanelRefresh(interaction, result) {
  if (!['incomplete', 'busy', 'error', 'warning'].includes(result.status)) return;
  await interaction.followUp({ content: result.message, flags: MessageFlags.Ephemeral });
}

export async function autocompletePingRole(interaction) {
  let choices = [];
  if (interaction.guild && interaction.channel?.isSendable() &&
      canManagePingRoleSettings(interaction.member, interaction.guildId)) {
    const messageId = interaction.options.getString('message_id')?.trim();
    const query = interaction.options.getFocused().toLowerCase();
    const panel = await findPanel(interaction.channel, messageId).catch(() => null);
    choices = (panel ? readPanel(panel) ?? [] : []).flatMap(({ roleId }) => {
      const role = interaction.guild.roles.cache.get(roleId);
      return role?.name.toLowerCase().includes(query) ? [{ name: role.name, value: roleId }] : [];
    });
  }
  await interaction.respond(choices.slice(0, 25));
}

export async function updatePingRole(interaction) {
  await interaction.reply({ content: 'Updating the ping roles panel…', flags: MessageFlags.Ephemeral });
  if (!interaction.guild || !interaction.channel?.isSendable() ||
      !canManagePingRoleSettings(interaction.member, interaction.guildId)) {
    await interaction.editReply('Run this in the panel channel with Manage Roles or the configured ping panel manager role.');
    return;
  }

  const editing = interaction.commandName === editPing.name;
  const role = editing
    ? interaction.guild.roles.cache.get(interaction.options.getString('role', true))
    : interaction.options.getRole('role', true);
  const emoji = interaction.options.getString('emoji', true).trim();
  const messageId = interaction.options.getString('message_id')?.trim();
  if (!role) {
    await interaction.editReply('Choose a role from the panel suggestions.');
    return;
  }
  if (interaction.user.id !== interaction.guild.ownerId &&
      interaction.member.roles.highest.comparePositionTo(role) <= 0) {
    await interaction.editReply('Choose a role below your highest role.');
    return;
  }
  if (!role.editable || !interaction.guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.editReply('Choose a role the bot can assign. It needs Manage Roles and must be above that role.');
    return;
  }
  if (!customEmojiPattern.test(emoji) && !/^\p{RGI_Emoji}$/v.test(emoji)) {
    await interaction.editReply('Choose one emoji from the Discord emoji picker.');
    return;
  }
  if (messageId && !/^\d{17,20}$/.test(messageId)) {
    await interaction.editReply('Enter the panel’s numeric message ID.');
    return;
  }

  let lockedPanelId;
  try {
    const messages = interaction.channel.messages;
    const candidate = await findPanel(interaction.channel, messageId);
    if (!candidate || !readPanel(candidate)) {
      await interaction.editReply('No ping panel found here. Run `/pingroles` to post one, or provide the existing panel’s message ID.');
      return;
    }
    if (pendingUpdates.has(candidate.id)) {
      await interaction.editReply('This panel is already being updated. Try again in a moment.');
      return;
    }

    lockedPanelId = candidate.id;
    pendingUpdates.add(lockedPanelId);
    const panel = await messages.fetch({ message: lockedPanelId, force: true });
    const entries = readPanel(panel);
    if (!entries) throw new Error('Panel changed while updating');
    registerLatestPingRolePanel(interaction.guildId, interaction.channelId, panel.id);
    const key = emojiKey(emoji);
    const existing = entries.find((entry) => entry.roleId === role.id);
    if (editing && !existing) {
      await interaction.editReply('That role is no longer on this panel.');
      return;
    }
    if (entries.some((entry) => entry.roleId !== role.id && emojiKey(entry.emoji) === key)) {
      await interaction.editReply('That emoji already gives out another role on this panel.');
      return;
    }

    const oldKey = existing && emojiKey(existing.emoji);
    const description = entries.filter((entry) => entry.roleId !== role.id);
    description.splice(existing ? entries.indexOf(existing) : entries.length, 0, { emoji, roleId: role.id });
    const lines = description.map((entry) => `> ${entry.emoji} \`-\` <@&${entry.roleId}>`).join('\n');
    if (lines.length > 4096 || description.length > 20) {
      await interaction.editReply('This panel has reached Discord’s limit for reactions or embed text.');
      return;
    }

    const oldReaction = panel.reactions.cache.find((reaction) =>
      (reaction.emoji.id ?? emojiKey(reaction.emoji.name ?? '')) === oldKey);
    const originalEmbed = panel.embeds[0];
    await panel.edit({ embeds: [EmbedBuilder.from(originalEmbed).setDescription(lines)] });
    try {
      await panel.react(emoji);
    } catch (error) {
      await panel.edit({ embeds: [originalEmbed] });
      throw error;
    }

    await logActivityEvent(interaction.client, interaction.guildId, {
      title: existing ? 'Ping panel emoji edited' : 'Ping panel role added',
      actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId,
      details: `${existing ? 'Changed' : 'Added'} ${emoji} → <@&${role.id}> on panel ${panel.id}.`,
    });
    if (oldReaction && oldKey !== key) {
      try {
        await oldReaction.remove();
      } catch {
        await interaction.editReply(`Updated <@&${role.id}> to ${emoji}. I need Manage Messages here to clear the old reaction.`);
        return;
      }
    }
    await interaction.editReply(`Updated the panel. ${emoji} now gives <@&${role.id}>.`);
  } catch (error) {
    console.error('Could not update the ping panel.', error.code ?? '');
    await interaction.editReply('Could not update the panel. Check that the emoji is available to the bot and it can add reactions here.');
  } finally {
    if (lockedPanelId) pendingUpdates.delete(lockedPanelId);
  }
}

export async function postPingRoles(interaction) {
  await interaction.reply({ content: 'Posting the ping roles panel…', flags: MessageFlags.Ephemeral });

  try {
    if (interaction.guild) await openPingRoleStorage(interaction.guild,
      canManagePingRoleSettings(interaction.member, interaction.guildId));
    if (!interaction.guild || !interaction.channel?.isSendable() ||
        !canManagePingRoleSettings(interaction.member, interaction.guildId)) {
      await interaction.editReply('Run this in a server channel where you can manage roles.');
      return;
    }

    const roles = await interaction.guild.roles.fetch();
    const configuredPlaces = getPingRolePlaces(interaction.guildId);
    const prepared = prepareConfiguredPingRoleEntries(configuredPlaces);
    if (prepared.error) {
      await interaction.editReply(prepared.error);
      return;
    }
    const entries = prepared.entries.map(({ roleId, emoji }) => ({
      emoji,
      role: roles.get(roleId),
    }));
    const unavailable = entries.find(({ role }) => !role);
    if (unavailable) {
      await interaction.editReply('One of the configured roles no longer exists. Fix it with `/configurepingrole`.');
      return;
    }

    const lines = [];
    for (const { emoji, role } of entries) {
      if (!role.editable || !interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) {
        await interaction.editReply(`Give the bot Manage Roles and place its role above **${role.name}**.`);
        return;
      }

      lines.push(`> ${emoji} \`-\` <@&${role.id}>`);
    }

    const embed = brandedPanelEmbed(new EmbedBuilder().setTitle(title).setDescription(lines.join('\n')).setColor(0xd4af37));
    const panel = await interaction.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });

    try {
      for (const { emoji } of entries) await panel.react(emoji);
    } catch (error) {
      await panel.delete();
      throw error;
    }

    registerLatestPingRolePanel(interaction.guildId, interaction.channelId, panel.id);
    await persistPingRoleSettings(interaction.guild).catch(error =>
      console.error('Could not back up the latest ping role panel.', error.code ?? error.message));
    await interaction.editReply('Ping roles panel posted.');
    await logActivityEvent(interaction.client, interaction.guildId, {
      title: 'Ping roles panel posted',
      actor: formatActivityIdentity(interaction.user),
      channelId: interaction.channelId,
      details: `Posted panel ${panel.id} with ${entries.length} role/emoji pairs.`,
    });
  } catch (error) {
    console.error('Could not post the ping roles panel.', error.code ?? '');
    await interaction.editReply('Could not post the panel. Check that the bot can send messages, embed links, and add reactions here.');
  }
}

export async function handlePingRoleReaction(reaction, user, added) {
  if (user.bot || user.id === reaction.client.user?.id) return;
  const { message } = reaction;
  if (!message.guild || (!message.partial && !readPanel(message))) return;

  let eventKey;
  try {
    const currentMessage = await message.fetch(true);
    const key = reaction.emoji.id ?? emojiKey(reaction.emoji.name ?? '');
    const roleId = readPanel(currentMessage)?.find((entry) => emojiKey(entry.emoji) === key)?.roleId;
    if (!roleId) return;

    const eventAction = added ? 'add' : 'remove';
    const oppositeAction = added ? 'remove' : 'add';
    const eventBase = `${message.guild.id}:${message.id}:${user.id}:${roleId}:`;
    eventKey = `${eventBase}${eventAction}`;
    const now = Date.now();
    for (const [recentKey, handledAt] of recentReactionRoleEvents) {
      if (now - handledAt > reactionRoleEventLifetimeMs) recentReactionRoleEvents.delete(recentKey);
    }
    if (pendingReactionRoleEvents.has(eventKey) || recentReactionRoleEvents.has(eventKey)) return;
    pendingReactionRoleEvents.add(eventKey);

    const member = await message.guild.members.fetch(user.id);
    if (member.user.bot) {
      pendingReactionRoleEvents.delete(eventKey);
      return;
    }

    try {
      if (added) await member.roles.add(roleId, 'Ping role reaction added');
      else await member.roles.remove(roleId, 'Ping role reaction removed');
    } catch (error) {
      pendingReactionRoleEvents.delete(eventKey);
      throw error;
    }
    pendingReactionRoleEvents.delete(eventKey);
    recentReactionRoleEvents.delete(`${eventBase}${oppositeAction}`);
    recentReactionRoleEvents.set(eventKey, now);
    while (recentReactionRoleEvents.size > maxRecentReactionRoleEvents) {
      recentReactionRoleEvents.delete(recentReactionRoleEvents.keys().next().value);
    }

    const role = message.guild.roles.cache.get(roleId);
    try {
      await logActivityEvent(reaction.client, message.guild.id, {
        title: added ? 'Ping role assigned' : 'Ping role removed',
        actor: formatActivityIdentity(user),
        member: formatActivityIdentity(member),
        channelId: message.channelId,
        details: `${added ? 'Added' : 'Removed'} ${role ? `<@&${role.id}> (${role.name})` : `<@&${roleId}>`} via reaction on panel ${message.id}.`,
      });
    } catch (error) {
      console.error('Could not log a ping-role reaction.', error.code ?? error.message ?? '');
    }
  } catch (error) {
    if (eventKey) pendingReactionRoleEvents.delete(eventKey);
    console.error('Could not update a ping role.', error.code ?? '');
  }
}

import { recoverPost } from './giveaway-recovery.js';
import { saveConfiguration } from './configuration-backup.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder,
  ChannelType, ContainerBuilder, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder,
  PermissionFlagsBits, RoleSelectMenuBuilder, SeparatorBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextDisplayBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { createGiveawayClaimTicket, resetTicketCenterAfterClaim } from './tickets.js';
import { getTicketPrimaryHighStaffRole } from './ticket-points.js';
import { hasBotAdminRole } from './admin-role.js';

const database = new DatabaseSync(fileURLToPath(new URL('./giveaways.sqlite', import.meta.url)));
const applicationEmojiConfig = JSON.parse(readFileSync(new URL('./application-emojis.json', import.meta.url), 'utf8'));
const ticketCategoryConfig = JSON.parse(readFileSync(new URL('./ticket-categories.json', import.meta.url), 'utf8'));

export function getGiveawayCreatorRole(guildId) {
  return database.prepare('SELECT role_id FROM giveaway_creator_roles WHERE guild_id = ?').get(guildId)?.role_id ?? null;
}
database.exec(`
  CREATE TABLE IF NOT EXISTS giveaways (
    message_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    each_prize TEXT,
    mode TEXT NOT NULL,
    winner_slots INTEGER NOT NULL,
    minimum_entries INTEGER NOT NULL DEFAULT 0,
    minimum_type TEXT NOT NULL DEFAULT 'members',
    ends_at INTEGER NOT NULL,
    claim_time TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    winner_ids TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    duration_text TEXT NOT NULL DEFAULT '',
    announcement_id TEXT
  );
  CREATE TABLE IF NOT EXISTS giveaway_entries (
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS giveaway_claims (
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    ticket_id TEXT,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS daily_giveaway_settings (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    channel_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    each_prize TEXT,
    winner_slots INTEGER NOT NULL,
    mode TEXT NOT NULL,
    duration_text TEXT NOT NULL,
    claim_time TEXT NOT NULL,
    daily_time TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
    ping_enabled INTEGER NOT NULL DEFAULT 0,
    ping_role_id TEXT,
    streak_day INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS quickdrop_giveaway_settings (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    channel_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    each_prize TEXT,
    winner_slots INTEGER NOT NULL,
    mode TEXT NOT NULL,
    duration_text TEXT NOT NULL,
    claim_time TEXT NOT NULL,
    daily_time TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
    ping_enabled INTEGER NOT NULL DEFAULT 0,
    ping_role_id TEXT,
    streak_day INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS giveaway_creator_roles (
    guild_id TEXT PRIMARY KEY,
    role_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS giveaway_sponsor_settings (
    guild_id TEXT PRIMARY KEY,
    channel_ids TEXT NOT NULL DEFAULT '[]',
    ticket_channel_id TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS giveaway_sponsor_messages (
    channel_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL
  );
`);
try {
  database.exec('ALTER TABLE giveaway_sponsor_settings ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
database.prepare("UPDATE daily_giveaway_settings SET timezone = 'Europe/Berlin'").run();
database.prepare("UPDATE quickdrop_giveaway_settings SET timezone = 'Europe/Berlin'").run();
try {
  database.exec('ALTER TABLE giveaway_claims ADD COLUMN ticket_id TEXT');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
try {
  database.exec("ALTER TABLE giveaways ADD COLUMN minimum_type TEXT NOT NULL DEFAULT 'members'");
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
try {
  database.exec("ALTER TABLE giveaways ADD COLUMN duration_text TEXT NOT NULL DEFAULT ''");
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
try {
  database.exec('ALTER TABLE giveaways ADD COLUMN announcement_id TEXT');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
try {
  database.exec('ALTER TABLE giveaways ADD COLUMN each_prize TEXT');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
try {
  database.exec('ALTER TABLE giveaways ADD COLUMN description TEXT');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}
if (!database.prepare('PRAGMA table_info(giveaways)').all().some(c => c.name === 'missing_entries'))
  database.exec('ALTER TABLE giveaways ADD COLUMN missing_entries INTEGER NOT NULL DEFAULT 0');
for (const table of ['daily_giveaway_settings', 'quickdrop_giveaway_settings']) {
  for (const [column, definition] of [['ping_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['ping_role_id', 'TEXT'], ['streak_day', 'INTEGER NOT NULL DEFAULT 0']]) {
    try { database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`); }
    catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }
  }
}

export const giveawayCommand = new SlashCommandBuilder()
  .setName('giveaway')
  .setDescription('Create and manage giveaways.')
  .addSubcommand((subcommand) => subcommand.setName('create').setDescription('Post a new giveaway.')
    .addStringOption((option) => option.setName('prize').setDescription('Total prize pool, or full prize for one winner').setRequired(true).setMaxLength(100))
    .addIntegerOption((option) => option.setName('winners').setDescription('Number of winner slots').setRequired(true).setMinValue(1).setMaxValue(25))
    .addStringOption((option) => option.setName('mode').setDescription('Giveaway mode').setRequired(true)
      .addChoices({ name: 'Standard', value: 'standard' }, { name: 'Split or Steal', value: 'split_or_steal' }))
    .addStringOption((option) => option.setName('duration').setDescription('Length: 30sec, 10min, 2h, 3d, 1w, or 1y').setRequired(true).setMaxLength(20))
    .addStringOption((option) => option.setName('claimtime').setDescription('Claim window shown to winners, e.g. 24h').setRequired(true).setMaxLength(20))
    .addStringOption((option) => option.setName('each').setDescription('Prize amount per winner; required when there are multiple winners').setRequired(false).setMaxLength(100))
    .addStringOption((option) => option.setName('description').setDescription('Optional text shown below the prize amount').setRequired(false).setMaxLength(500)))
  .addSubcommand((subcommand) => subcommand.setName('end').setDescription('End a giveaway and draw its winners.')
    .addStringOption((option) => option.setName('message_id').setDescription('Giveaway message ID').setRequired(true)))
  .addSubcommand((subcommand) => subcommand.setName('reroll').setDescription('Draw a replacement winner from a completed giveaway.')
    .addStringOption((option) => option.setName('message_id').setDescription('Giveaway message ID').setRequired(true)));

export const dailyToggleCommand = new SlashCommandBuilder()
  .setName('dailytoggle')
  .setDescription('Turn the automatic daily giveaway on or off.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((option) => option.setName('state').setDescription('Enable or disable the daily giveaway')
    .setRequired(true).addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }));

export const dailyGiveawayCommand = new SlashCommandBuilder()
  .setName('dailygiveaway')
  .setDescription('Post daily giveaways using the configured daily settings.')
  .addIntegerOption(option => option.setName('count').setDescription('Number of giveaways, each lasting 24 hours longer')
    .setMinValue(1).setMaxValue(25));

export const quickdropToggleCommand = new SlashCommandBuilder()
  .setName('quickdroptoggle')
  .setDescription('Turn the automatic QuickDrop giveaway on or off.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((option) => option.setName('state').setDescription('Enable or disable the QuickDrop schedule')
    .setRequired(true).addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }));

export const configureGiveawaysCommand = new SlashCommandBuilder()
  .setName('configuregiveaways')
  .setDescription('Configure daily and QuickDrop giveaways.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

const recoveredMessageId = '1584856208907702303';
const GIFT_EMOJI_ID = '1581363396366835802';
const CLAIM_GIVEAWAY_EMOJI_ID = applicationEmojiConfig.giveaway_claim;
const GIFT_THUMBNAIL_NAME = 'giveaway-present.png';
const giftThumbnailPath = fileURLToPath(new URL(`./${GIFT_THUMBNAIL_NAME}`, import.meta.url));
const giftThumbnailAttachment = () => new AttachmentBuilder(giftThumbnailPath, { name: GIFT_THUMBNAIL_NAME });
const buttonId = (messageId) => `giveaway:join:${messageId}`;
const endTimers = new Map();
const claimExpiryTimers = new Map();
const dailyGiveawayTimers = new Map();
const quickdropGiveawayTimers = new Map();

function parseDuration(input) {
  const match = /^(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)$/i.exec(input.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unitText = match[2].toLowerCase();
  const unit = /^(s|sec|secs|second|seconds)$/.test(unitText) ? 1_000
    : /^(m|min|mins|minute|minutes)$/.test(unitText) ? 60_000
      : /^(h|hr|hrs|hour|hours)$/.test(unitText) ? 3_600_000
        : /^(d|day|days)$/.test(unitText) ? 86_400_000
          : /^(w|week|weeks)$/.test(unitText) ? 604_800_000 : 31_536_000_000;
  const duration = amount * unit;
  return Number.isSafeInteger(duration) && duration > 0 && duration <= 100 * 31_536_000_000 ? duration : null;
}

function displayClaimTime(input) {
  const match = /^(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)$/i.exec(input.trim());
  if (!match) return input;
  const amount = Number(match[1]);
  const unitText = match[2].toLowerCase();
  const unit = /^(s|sec|secs|second|seconds)$/.test(unitText) ? 'Second'
    : /^(m|min|mins|minute|minutes)$/.test(unitText) ? 'Minute'
      : /^(h|hr|hrs|hour|hours)$/.test(unitText) ? 'Hour'
        : /^(d|day|days)$/.test(unitText) ? 'Day'
          : /^(w|week|weeks)$/.test(unitText) ? 'Week' : 'Year';
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

function entryCount(messageId) {
  return database.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE message_id = ?').get(messageId).count;
}

function giveawayPrizeLabel(giveaway) {
  return giveaway.each_prize ? `${giveaway.prize} (${giveaway.each_prize} Each)` : giveaway.prize;
}

function giveawayEmbed(giveaway, count, winnerIds = []) {
  const ended = giveaway.status !== 'active';
  const endTime = giveaway.ends_at || Date.now();
  const hostLabel = ended ? 'Hosted' : 'Host';
  const claimDuration = parseDuration(giveaway.claim_time ?? '');
  const claimDeadline = claimDuration ? endTime + claimDuration : null;
  const embed = new EmbedBuilder().setColor(0xd4af37).setTitle(giveawayPrizeLabel(giveaway))
    .setDescription([
      ...(giveaway.description ? [giveaway.description, ''] : []),
      `**Duration:** ${ended ? 'Ended ' : ''}<t:${Math.floor(endTime / 1000)}:R>`,
      `**${hostLabel}:** <@${giveaway.host_id}>`,
      `**Mode:** ${giveaway.mode === 'split_or_steal' ? 'Split or Steal' : 'Standard'}`,
    ].join('\n'))
    .setThumbnail(`attachment://${GIFT_THUMBNAIL_NAME}`);
  if (ended) {
    embed.addFields(
      { name: 'Entries', value: String(count), inline: true },
    );
    const winners = winnerIds.length ? winnerIds.map((id) => `<@${id}>`).join('\n') : 'No eligible entrants';
    embed.addFields({ name: 'Winner(s)', value: winners, inline: true });
    if (giveaway.claim_time) embed.addFields({
      name: claimDeadline && claimDeadline <= Date.now() ? 'Claimtime Ended' : 'Claimtime ending',
      value: claimDeadline ? `<t:${Math.floor(claimDeadline / 1000)}:R>` : giveaway.claim_time,
      inline: false,
    });
  } else {
    embed.addFields(
      { name: 'Entries', value: String(count), inline: true },
      { name: 'Winner Slots', value: String(giveaway.winner_slots), inline: true },
    );
    if (giveaway.missing_entries && giveaway.message_id !== recoveredMessageId) embed.addFields({ name: 'Entry recovery', value:
      'Please join again if you entered before recovery. The original list could not be verified. Automatic draw paused for host review.' });
    if (giveaway.claim_time) embed.addFields({ name: 'Claimtime', value: displayClaimTime(giveaway.claim_time), inline: false });
  }
  return brandedPanelEmbed(embed);
}

function giveawayButton(messageId, active, enabled = true) {
  if (!active) return claimButton(messageId, 'Claim Giveaway', enabled);
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(buttonId(messageId)).setLabel('Join').setStyle(ButtonStyle.Primary)
    .setEmoji({ id: GIFT_EMOJI_ID }).setDisabled(!enabled));
}

function claimButton(messageId, label = 'Claim', enabled = true) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`giveaway:claim:${messageId}`).setLabel(label).setStyle(ButtonStyle.Success)
    .setEmoji(CLAIM_GIVEAWAY_EMOJI_ID
      ? { id: CLAIM_GIVEAWAY_EMOJI_ID, name: 'giveaway_claim' } : { name: '✅' })
    .setDisabled(!enabled));
}

function leaveGiveawayButton(messageId, userId) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`giveaway:leave:${messageId}:${userId}`)
    .setLabel('Leave Giveaway')
    .setStyle(ButtonStyle.Danger));
}

function isClaimTimeOpen(giveaway) {
  const claimDuration = parseDuration(giveaway.claim_time ?? '');
  return Boolean(claimDuration && giveaway.ends_at + claimDuration > Date.now());
}

function winnerAnnouncementText(giveaway, winnerIds) {
  const winners = winnerIds.map((id) => `<@${id}>`).join(' ');
  return `Congratulations ${winners} You won **${giveawayPrizeLabel(giveaway)}**!`;
}

async function syncGiveawayAnnouncement(client, giveaway, winnerIds, createIfMissing = false) {
  if (!winnerIds.length) return null;
  const channel = await client.channels.fetch(giveaway.channel_id);
  if (!channel?.isTextBased() || !channel.messages || !channel.isSendable()) return null;
  const components = [claimButton(giveaway.message_id, 'Claim', isClaimTimeOpen(giveaway))];
  if (giveaway.announcement_id) {
    try {
      const message = await channel.messages.fetch(giveaway.announcement_id);
      await message.edit({ content: winnerAnnouncementText(giveaway, winnerIds), components,
        allowedMentions: { users: winnerIds } });
      return message.id;
    } catch (error) {
      if (error.code !== 10008 || !createIfMissing) throw error;
    }
  }
  if (!createIfMissing) return null;
  const message = await channel.send({
    content: winnerAnnouncementText(giveaway, winnerIds),
    reply: { messageReference: giveaway.message_id, failIfNotExists: false },
    components,
    allowedMentions: { users: winnerIds } });
  database.prepare('UPDATE giveaways SET announcement_id = ? WHERE message_id = ?').run(message.id, giveaway.message_id);
  giveaway.announcement_id = message.id;
  return message.id;
}

function retryGiveawayPanelRefresh(client) {
  const retry = setTimeout(() => { void refreshGiveawayPanels(client); }, 5_000);
  retry.unref();
}

function drawWinners(messageId, winnerSlots, minimumEntries, excludedIds = []) {
  const ids = database.prepare('SELECT user_id FROM giveaway_entries WHERE message_id = ?').all(messageId).map((row) => row.user_id);
  if (ids.length < minimumEntries) return [];
  const excluded = new Set(excludedIds);
  const eligible = ids.filter((id) => !excluded.has(id));
  for (let i = eligible.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [eligible[i], eligible[j]] = [eligible[j], eligible[i]];
  }
  return eligible.slice(0, Math.min(winnerSlots, eligible.length));
}

async function finishGiveaway(client, giveaway) {
  const winnerIds = drawWinners(giveaway.message_id, giveaway.winner_slots, giveaway.minimum_entries);
  const changed = database.prepare("UPDATE giveaways SET status = 'ended', winner_ids = ? WHERE message_id = ? AND status = 'active'")
    .run(JSON.stringify(winnerIds), giveaway.message_id).changes;
  if (!changed) return;
  giveaway.status = 'ended';
  scheduleClaimtimeExpiry(client, giveaway);
  try {
    const channel = await client.channels.fetch(giveaway.channel_id);
    const message = channel?.isTextBased() && channel.messages
      ? await channel.messages.fetch(giveaway.message_id) : null;
    if (message) {
      await message.edit({ embeds: [giveawayEmbed(giveaway, entryCount(giveaway.message_id), winnerIds)],
        components: [giveawayButton(giveaway.message_id, false, winnerIds.length > 0 && isClaimTimeOpen(giveaway))],
        allowedMentions: { parse: [] } });
    }
  } catch (error) {
    if (error.code !== 10008) {
      console.error(`Could not update ended giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
      retryGiveawayPanelRefresh(client);
    }
  }
  if (winnerIds.length) {
    try {
      await syncGiveawayAnnouncement(client, giveaway, winnerIds, true);
    } catch (error) {
      console.error(`Could not announce winners for giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
    }
  }
}

function scheduleGiveawayEnd(client, giveaway) {
  const previous = endTimers.get(giveaway.message_id);
  if (previous) clearTimeout(previous);
  if (giveaway.missing_entries) return;
  const delay = Math.max(0, giveaway.ends_at - Date.now());
  const timer = setTimeout(() => {
    endTimers.delete(giveaway.message_id);
    if (giveaway.ends_at > Date.now()) scheduleGiveawayEnd(client, giveaway);
    else void finishGiveaway(client, giveaway).then(()=>checkpoint(client.guilds?.cache.get(giveaway.guild_id))).catch(error=>console.error('Giveaway end failed',error.message));
  }, Math.min(delay, 2_147_000_000));
  endTimers.set(giveaway.message_id, timer);
}

function scheduleClaimtimeExpiry(client, giveaway) {
  if (!giveaway.claim_time || giveaway.status !== 'ended') return;
  const claimDuration = parseDuration(giveaway.claim_time);
  if (!claimDuration) return;
  const deadline = giveaway.ends_at + claimDuration;
  if (deadline <= Date.now()) return;
  const previous = claimExpiryTimers.get(giveaway.message_id);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    claimExpiryTimers.delete(giveaway.message_id);
    if (deadline > Date.now()) {
      scheduleClaimtimeExpiry(client, giveaway);
      return;
    }
    const current = database.prepare("SELECT * FROM giveaways WHERE message_id = ? AND status = 'ended'").get(giveaway.message_id);
    if (current) void refreshGiveawayPanel(client, current).catch((error) => {
      console.error(`Could not update expired claim time for giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
      if (error.code !== 10008) retryGiveawayPanelRefresh(client);
    });
  }, Math.min(Math.max(0, deadline - Date.now()), 2_147_000_000));
  claimExpiryTimers.set(giveaway.message_id, timer);
}

function checkpoint(guild) {
  if (guild?.channels?.fetch) void saveConfiguration(guild).catch(error=>console.warn('Giveaway backup failed', error.code));
}

export async function recoverOpenGiveaways(guild) {
  const target = recoveredMessageId;
  const client = guild.client;
  if (database.prepare('SELECT 1 FROM giveaways WHERE guild_id=? AND message_id=?').get(guild.id,target)) return;
  const channels = [...(await guild.channels.fetch()).values()].filter(c => c?.messages &&
    [ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(c.type) &&
    c.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory]));
  const priority = c => /give|drop|sponsor|reward|event|prize/i.test(c.name);
  channels.sort((a,b)=>Number(priority(b))-Number(priority(a)));
  let scanned=0, failed=0, recovered=0, found=false;
  async function check(message) {
    if (message.author.id !== client.user.id) return;
    if (message.id === target) {
      found=true;
      const embed = message.embeds[0];
      console.log('Giveaway target', target, message.channelId, JSON.stringify({title:embed?.title, fields:embed?.fields, duration:embed?.description?.split('**Duration:**').at(1)}));
    }
    const row = recoverPost(database,message,client.user.id);
    if (!row) return;
    recovered++;
    scheduleGiveawayEnd(client,row);
    checkpoint(guild);
    console.log('Recovered giveaway', JSON.stringify({...row, description:undefined}));
    if (row.missing_entries) await message.edit({embeds:[giveawayEmbed(row,entryCount(row.message_id))],allowedMentions:{parse:[]}});
  }
  for (const channel of channels) {
    try {
      let before;
      for (let page=0; page<(priority(channel)?10:1); page++) {
        const batch=await channel.messages.fetch({limit:100,before,cache:false});
        for (const message of batch.values()) {
          if (message.id===target || message.components?.some(r=>r.components?.some(b=>b.customId?.startsWith('giveaway:join:'))))
            await check(message);
        }
        if (batch.size<100) break;
        before=batch.last().id;
        if (!found && BigInt(before)>BigInt(target) && page===0) {
          const exact=await channel.messages.fetch({message:target,force:true,cache:false}).catch(()=>null);
          if (exact) await check(exact);
        }
      }
      scanned++;
    } catch (error) { failed++; console.warn('Giveaway scan failed',channel.id,error.code ?? error.message); }
  }
  console.log('Giveaway scan complete', {scanned,failed,recovered,found});
}

export function restoreGiveawayTimers(client) {
  const giveaways = database.prepare('SELECT * FROM giveaways').all();
  for (const giveaway of giveaways) {
    if (giveaway.status === 'active') scheduleGiveawayEnd(client, giveaway);
    else scheduleClaimtimeExpiry(client, giveaway);
  }
  return giveaways.filter((giveaway) => giveaway.status === 'active').length;
}

function zonedDateParts(timeZone, timestamp) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp)).filter((part) => part.type !== 'literal')
    .map(({ type, value }) => [type, Number(value)]));
}

function localDateTimeToTimestamp(year, month, day, hour, minute, timeZone) {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = targetAsUtc;
  for (let attempt = 0; attempt < 5; attempt++) {
    const actual = zonedDateParts(timeZone, guess);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    const correction = targetAsUtc - actualAsUtc;
    if (!correction && actual.year === year && actual.month === month && actual.day === day &&
        actual.hour === hour && actual.minute === minute) return guess;
    guess += correction;
    if (!correction) break;
  }
  // If the configured local time falls in a daylight-saving gap, use the next
  // valid local minute on that calendar day.
  const wantedMinute = hour * 60 + minute;
  for (let timestamp = targetAsUtc - 16 * 60 * 60_000; timestamp <= targetAsUtc + 16 * 60 * 60_000; timestamp += 60_000) {
    const actual = zonedDateParts(timeZone, timestamp);
    if (actual.year === year && actual.month === month && actual.day === day &&
        actual.hour * 60 + actual.minute >= wantedMinute) return timestamp;
  }
  throw new Error(`Could not resolve ${year}-${month}-${day} ${hour}:${minute} in ${timeZone}.`);
}

function nextDailyRun(settings, now = Date.now()) {
  const [hour, minute] = settings.daily_time.split(':').map(Number);
  const today = zonedDateParts(settings.timezone, now);
  for (let offset = 0; offset < 3; offset++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    const timestamp = localDateTimeToTimestamp(date.getUTCFullYear(), date.getUTCMonth() + 1,
      date.getUTCDate(), hour, minute, settings.timezone);
    if (timestamp > now) return timestamp;
  }
  throw new Error('Could not calculate the next daily giveaway time.');
}

async function postDailyGiveaway(client, settings, kind = 'daily', durationOffset = 0, batch = null) {
  const baseDuration = parseDuration(settings.duration_text);
  const duration = baseDuration && baseDuration + durationOffset;
  if (!duration) throw new Error(`${kind} giveaway duration is invalid. Update it in /configuregiveaways.`);
  const channel = await client.channels.fetch(settings.channel_id);
  if (!channel || channel.guildId !== settings.guild_id || !channel.isSendable()) {
    throw new Error(`${kind} giveaway channel is unavailable. Update it in /configuregiveaways.`);
  }
  const endsAt = (batch?.startedAt ?? Date.now()) + duration;
  const giveaway = {
    message_id: '', guild_id: settings.guild_id, channel_id: settings.channel_id,
    host_id: settings.host_id, prize: settings.prize, each_prize: settings.each_prize,
    mode: settings.mode, winner_slots: settings.winner_slots, minimum_entries: 0,
    minimum_type: 'members', ends_at: endsAt, claim_time: settings.claim_time,
    duration_text: durationOffset ? `${duration / 1000}s` : settings.duration_text, status: 'active',
  };
  const nextStreakDay = batch?.streakDay ?? (settings.streak_day || 0) + 1;
  const guild = client.guilds.cache.get(settings.guild_id) ?? await client.guilds.fetch(settings.guild_id).catch(() => null);
  const pingRole = settings.ping_enabled
    ? guild?.roles.cache.get(settings.ping_role_id)
    : null;
  if (settings.ping_enabled && !pingRole) {
    throw new Error('Ping is enabled, but the primary ping role is missing. Update /configuregiveaways and select a role.');
  }
  const content = pingRole ? `<@&${pingRole.id}> Ping day ${nextStreakDay}` : undefined;
  const message = await channel.send({ content, embeds: [giveawayEmbed(giveaway, 0)],
    files: [giftThumbnailAttachment()], allowedMentions: pingRole ? { roles: [pingRole.id] } : { parse: [] } });
  giveaway.message_id = message.id;
  database.prepare(`INSERT INTO giveaways (message_id, guild_id, channel_id, host_id, prize, each_prize, mode, winner_slots,
    minimum_entries, minimum_type, ends_at, claim_time, status, created_at, duration_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'members', ?, ?, 'active', ?, ?)`)
    .run(message.id, giveaway.guild_id, giveaway.channel_id, giveaway.host_id, giveaway.prize,
      giveaway.each_prize, giveaway.mode, giveaway.winner_slots, endsAt, giveaway.claim_time, Date.now(), giveaway.duration_text);
  scheduleGiveawayEnd(client, giveaway);
  checkpoint(guild);
  await message.edit({ components: [giveawayButton(message.id, true)] });
  database.prepare(`UPDATE ${giveawaySettingsTable(kind)} SET streak_day = ? WHERE guild_id = ?`)
    .run(nextStreakDay, settings.guild_id);
  return message;
}

function recurringSettings(kind, guildId, enabledOnly = true) {
  const table = kind === 'quickdrop' ? 'quickdrop_giveaway_settings' : 'daily_giveaway_settings';
  return database.prepare(`SELECT * FROM ${table} WHERE guild_id = ?${enabledOnly ? ' AND enabled = 1' : ''}`).get(guildId);
}

function giveawaySettingsTable(kind) {
  return kind === 'quickdrop' ? 'quickdrop_giveaway_settings' : 'daily_giveaway_settings';
}

function sponsorSettings(guildId) {
  const row = database.prepare('SELECT * FROM giveaway_sponsor_settings WHERE guild_id = ?').get(guildId);
  return { channels: row ? JSON.parse(row.channel_ids) : [], ticketChannel: row?.ticket_channel_id ?? null,
    enabled: row ? Boolean(row.enabled) : true };
}

const sponsorQueues = new Map();
const sponsorTimers = new Map();
const sponsorTitle = '💸 WANT TO SPONSOR A GIVEAWAY?';

async function clearSponsorPanels(client, guildId, channelIds) {
  for (const id of channelIds) {
    clearTimeout(sponsorTimers.get(id));
    sponsorTimers.delete(id);
    const previous = sponsorQueues.get(id) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      if (sponsorSettings(guildId).enabled) return;
      const saved = database.prepare('SELECT message_id FROM giveaway_sponsor_messages WHERE channel_id = ?').get(id);
      if (!saved) return;
      const channel = await client.channels.fetch(id);
      if (!channel || channel.guildId !== guildId || !channel.messages) return;
      try {
        const panel = await channel.messages.fetch(saved.message_id);
        if (panel.author.id === client.user.id && panel.embeds[0]?.title === sponsorTitle) await panel.delete();
      } catch (error) {
        if (error.code !== 10008) throw error;
      }
      database.prepare('DELETE FROM giveaway_sponsor_messages WHERE channel_id = ? AND message_id = ?').run(id, saved.message_id);
    }).catch(error => console.error('Could not remove giveaway sponsor panel.', error.code ?? error.message));
    sponsorQueues.set(id, task);
    void task.finally(() => { if (sponsorQueues.get(id) === task) sponsorQueues.delete(id); });
  }
}

// Keep one bot-owned sponsor panel per configured channel. Coalesce bursts of messages.
export function handleGiveawaySponsorMessage(message) {
  if (!message.guildId || !message.channel?.isSendable()) return;
  const settings = sponsorSettings(message.guildId);
  if (!settings.enabled || !settings.ticketChannel || !settings.channels.includes(message.channelId)) return;
  if (message.author.id === message.client.user?.id && message.embeds?.[0]?.title === sponsorTitle) return;
  const key = message.channelId;
  clearTimeout(sponsorTimers.get(key));
  const timer = setTimeout(() => {
    sponsorTimers.delete(key);
    const previous = sponsorQueues.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const current = sponsorSettings(message.guildId);
      if (!current.enabled || !current.ticketChannel || !current.channels.includes(key)) return;
      const channel = message.channel;
      const saved = database.prepare('SELECT message_id FROM giveaway_sponsor_messages WHERE channel_id = ?').get(key);
      if (saved) {
        try {
          const old = await channel.messages.fetch(saved.message_id);
          if (old.author.id === message.client.user?.id && old.embeds?.[0]?.title === sponsorTitle) await old.delete();
        } catch (error) {
          if (error.code !== 10008) throw error;
        }
        database.prepare('DELETE FROM giveaway_sponsor_messages WHERE channel_id = ?').run(key);
      }
      const panel = await channel.send({
        embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle(sponsorTitle)
          .setDescription(`Support the community by sponsoring a giveaway! Open a **Sponsor Ticket** below and let’s make it happen!\n\n🎟️ <#${current.ticketChannel}>`)],
        allowedMentions: { parse: [] },
      });
      database.prepare('INSERT OR REPLACE INTO giveaway_sponsor_messages (channel_id, message_id) VALUES (?, ?)')
        .run(key, panel.id);
    }).catch(error => console.error('Could not refresh giveaway sponsor panel.', error.code ?? error.message ?? ''));
    sponsorQueues.set(key, task);
    void task.finally(() => { if (sponsorQueues.get(key) === task) sponsorQueues.delete(key); });
  }, 750);
  sponsorTimers.set(key, timer);
}

function ensureGiveawaySettings(guildId, userId) {
  for (const kind of ['daily', 'quickdrop']) {
    database.prepare(`INSERT OR IGNORE INTO ${giveawaySettingsTable(kind)}
      (guild_id, enabled, channel_id, host_id, prize, each_prize, winner_slots, mode, duration_text, claim_time, daily_time, timezone, ping_enabled, streak_day)
      VALUES (?, 0, '', ?, '', NULL, 1, 'standard', '24h', '12h', '18:00', 'Europe/Berlin', 0, 0)`)
      .run(guildId, userId);
  }
}

function giveawayConfigPanel(guild, ownerId, notice = '') {
  ensureGiveawaySettings(guild.id, ownerId);
  const creatorRoleId = database.prepare('SELECT role_id FROM giveaway_creator_roles WHERE guild_id = ?').get(guild.id)?.role_id;
  const creatorRole = creatorRoleId ? guild.roles.cache.get(creatorRoleId) : null;
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Giveaway Configuration\nConfigure who can create giveaways, plus the daily giveaway and QuickDrop schedule. Both schedules use German local time.\n**Giveaway creator role:** ${creatorRole ? `<@&${creatorRole.id}>` : '*Not set — Manage Server required*'}\n${notice ? `\n${notice}` : ''}`,
    ));
  const creatorRolePicker = new RoleSelectMenuBuilder().setCustomId(`giveaway-config:creator-role:all:${ownerId}`)
    .setPlaceholder('Choose the role allowed to create giveaways').setMinValues(1).setMaxValues(1);
  if (creatorRole) creatorRolePicker.setDefaultRoles(creatorRole.id);
  container.addActionRowComponents(new ActionRowBuilder().addComponents(creatorRolePicker));
  for (const [kind, label] of [['daily', 'Daily Giveaway'], ['quickdrop', 'QuickDrop']]) {
    const settings = recurringSettings(kind, guild.id, false);
    const channel = settings.channel_id ? `<#${settings.channel_id}>` : '*Not set*';
    const pingRole = settings.ping_role_id ? guild.roles.cache.get(settings.ping_role_id) : null;
    const mode = settings.mode === 'split_or_steal' ? 'Split or Steal' : 'Standard';
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### ${label} · ${settings.enabled ? '🟢 On' : '⚫ Off'}\n**Channel:** ${channel}\n**Prize:** ${settings.prize || '*Not set*'}${settings.each_prize ? ` (${settings.each_prize} Each)` : ''} · **Winners:** ${settings.winner_slots} · **Mode:** ${mode}\n**Duration:** ${settings.duration_text} · **Claim:** ${settings.claim_time} · **Time:** ${settings.daily_time} German time\n**Ping:** ${settings.ping_enabled ? 'Yes' : 'No'} · **Primary ping role:** ${pingRole ? `<@&${pingRole.id}>` : '*Not set*'} · **Streak:** Day ${settings.streak_day}`,
    ));
    const picker = new ChannelSelectMenuBuilder().setCustomId(`giveaway-config:channel:${kind}:${ownerId}`)
      .setPlaceholder(`Choose ${kind === 'daily' ? 'daily' : 'QuickDrop'} channel`)
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1);
    if (settings.channel_id && guild.channels.cache.has(settings.channel_id)) picker.setDefaultChannels(settings.channel_id);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(picker));
    const rolePicker = new RoleSelectMenuBuilder().setCustomId(`giveaway-config:role:${kind}:${ownerId}`)
      .setPlaceholder(`Choose primary ${kind === 'daily' ? 'daily' : 'QuickDrop'} ping role`)
      .setMinValues(1).setMaxValues(1);
    if (pingRole) rolePicker.setDefaultRoles(pingRole.id);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(rolePicker));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`giveaway-config:details:${kind}:${ownerId}`).setLabel(`Edit ${label} details`).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`giveaway-config:advanced:${kind}:${ownerId}`).setLabel('Time & ping').setStyle(ButtonStyle.Secondary),
    ));
  }
  const sponsor = sponsorSettings(guild.id);
  const validChannels = sponsor.channels.filter(id => guild.channels.cache.has(id));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `### Sponsor panel · ${sponsor.enabled ? '🟢 On' : '⚫ Off'}\n**Trigger channels:** ${validChannels.map(id => `<#${id}>`).join(', ') || '*None*'}\n**Ticket channel:** ${sponsor.ticketChannel ? `<#${sponsor.ticketChannel}>` : '*Not set*'}`
  ));
  const triggers = new ChannelSelectMenuBuilder().setCustomId(`giveaway-config:sponsor-channels:all:${ownerId}`)
    .setPlaceholder('Choose channels that refresh the sponsor panel').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    .setMinValues(0).setMaxValues(25);
  if (validChannels.length) triggers.setDefaultChannels(...validChannels);
  const ticket = new ChannelSelectMenuBuilder().setCustomId(`giveaway-config:sponsor-ticket:all:${ownerId}`)
    .setPlaceholder('Choose the ticket center channel').setChannelTypes(ChannelType.GuildText)
    .setMinValues(1).setMaxValues(1);
  if (sponsor.ticketChannel && guild.channels.cache.has(sponsor.ticketChannel)) ticket.setDefaultChannels(sponsor.ticketChannel);
  container.addActionRowComponents(new ActionRowBuilder().addComponents(triggers));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(ticket));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`giveaway-config:sponsor-toggle:all:${ownerId}`)
    .setLabel(sponsor.enabled ? 'Turn sponsor panel off' : 'Turn sponsor panel on')
    .setStyle(sponsor.enabled ? ButtonStyle.Secondary : ButtonStyle.Success)));
  return { flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    components: [container], allowedMentions: { parse: [] } };
}

function giveawayConfigModal(kind, ownerId, guildId, advanced = false) {
  const title = `${kind === 'quickdrop' ? 'QuickDrop' : 'Daily Giveaway'} ${advanced ? 'Time & Ping' : 'Details'}`;
  const modal = new ModalBuilder().setCustomId(`giveaway-config:save:${kind}:${advanced ? 'advanced' : 'details'}:${ownerId}`).setTitle(title);
  const addInput = (id, label, value, maxLength = 100, required = true) => {
    const input = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short)
      .setValue(String(value ?? '').slice(0, maxLength)).setRequired(required).setMaxLength(maxLength);
    modal.addLabelComponents(new LabelBuilder().setLabel(label).setTextInputComponent(input));
  };
  const addSelect = (id, label, options, selected) => {
    const select = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(label)
      .setMinValues(1).setMaxValues(1)
      .addOptions(options.map(([name, value]) => ({ label: name, value, default: value === selected })));
    modal.addLabelComponents(new LabelBuilder().setLabel(label).setStringSelectMenuComponent(select));
  };
  const settings = recurringSettings(kind, guildId, false);
  if (!advanced) {
    addInput('prize', 'Total prize pool / single-winner prize', settings?.prize || '', 100);
    addInput('winners', 'Winner slots (1–25)', settings?.winner_slots || '1', 2);
    addSelect('mode', 'Giveaway mode', [['Standard', 'standard'], ['Split or Steal', 'split_or_steal']], settings?.mode || 'standard');
    addInput('duration', 'Giveaway duration (e.g. 24h)', settings?.duration_text || '24h', 20);
    addInput('claimtime', 'Winner claim time (e.g. 12h)', settings?.claim_time || '12h', 20);
  } else {
    addInput('time', 'Daily post time (HH:mm, German time)', settings?.daily_time || '18:00', 5);
    addInput('each', 'Amount each winner gets (optional)', settings?.each_prize || '', 100, false);
    addSelect('ping', 'Ping Giveaway Ping role?', [['Yes', 'yes'], ['No', 'no']], settings?.ping_enabled ? 'yes' : 'no');
  }
  return modal;
}

function scheduleRecurringGiveaway(client, guildId, kind = 'daily') {
  const timers = kind === 'quickdrop' ? quickdropGiveawayTimers : dailyGiveawayTimers;
  const previous = timers.get(guildId);
  if (previous) clearTimeout(previous);
  timers.delete(guildId);
  const settings = recurringSettings(kind, guildId);
  if (!settings) return;
  const runAt = nextDailyRun(settings);
  const timer = setTimeout(async () => {
    timers.delete(guildId);
    const current = recurringSettings(kind, guildId);
    if (!current) return;
    if (runAt > Date.now()) {
      scheduleRecurringGiveaway(client, guildId, kind);
      return;
    }
    try {
      await postDailyGiveaway(client, current, kind);
    } catch (error) {
      console.error(`Could not post the ${kind} giveaway for ${guildId}.`, error.code ?? error.message ?? '');
    } finally {
      scheduleRecurringGiveaway(client, guildId, kind);
    }
  }, Math.min(Math.max(0, runAt - Date.now()), 2_147_000_000));
  timer.unref();
  timers.set(guildId, timer);
}

export function restoreDailyGiveawaySchedules(client) {
  const rows = database.prepare('SELECT guild_id FROM daily_giveaway_settings WHERE enabled = 1').all();
  for (const { guild_id: guildId } of rows) scheduleRecurringGiveaway(client, guildId, 'daily');
  return rows.length;
}

export function restoreQuickdropSchedules(client) {
  const rows = database.prepare('SELECT guild_id FROM quickdrop_giveaway_settings WHERE enabled = 1').all();
  for (const { guild_id: guildId } of rows) scheduleRecurringGiveaway(client, guildId, 'quickdrop');
  return rows.length;
}

async function refreshGiveawayPanel(client, giveaway) {
  const winners = giveaway.status === 'active' ? [] : JSON.parse(giveaway.winner_ids || '[]');
  let panelError = null;
  try {
    const channel = await client.channels.fetch(giveaway.channel_id);
    if (!channel?.isTextBased() || !channel.messages) throw new Error('Giveaway channel is unavailable.');
    const message = await channel.messages.fetch(giveaway.message_id);
    // A timer may have completed while Discord was fetching the panel.
    if (giveaway.status === 'active' && database.prepare('SELECT status FROM giveaways WHERE message_id=?').get(giveaway.message_id)?.status !== 'active') return false;
    const updated = await message.edit({ embeds: [giveawayEmbed(giveaway, entryCount(giveaway.message_id), winners)],
      components: [giveawayButton(giveaway.message_id, giveaway.status === 'active', giveaway.status === 'active' || (winners.length > 0 && isClaimTimeOpen(giveaway)))],
      files: [giftThumbnailAttachment()], attachments: [],
      allowedMentions: { parse: [] } });
    if (giveaway.message_id === recoveredMessageId && updated?.id === recoveredMessageId &&
        updated.embeds[0]?.fields?.some(f => f.name === 'Entries') &&
        !updated.embeds[0].fields.some(f => f.name === 'Entry recovery')) {
      console.log('Verified giveaway notice removed', updated.id, 'deadline', giveaway.ends_at, 'missing entries', giveaway.missing_entries);
    }
  } catch (error) {
    panelError = error;
  }
  if (winners.length && giveaway.announcement_id) {
    try {
      await syncGiveawayAnnouncement(client, giveaway, winners, false);
    } catch (error) {
      console.error(`Could not refresh winner announcement for giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
    }
  }
  if (panelError?.code === 10008) return false; // The original message was deleted.
  if (panelError) throw panelError;
  return true;
}

export async function refreshGiveawayPanels(client) {
  const rows = database.prepare('SELECT * FROM giveaways ORDER BY (message_id = ?) DESC').all(recoveredMessageId);
  let updated = 0;
  for (const giveaway of rows) {
    try {
      if (await refreshGiveawayPanel(client, giveaway)) updated++;
    } catch (error) {
      console.error(`Could not refresh giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
    }
  }
  return updated;
}

async function updateGiveawayMessage(interaction, giveaway, winnerIds = []) {
  let panelError = null;
  try {
    const channel = await interaction.client.channels.fetch(giveaway.channel_id);
    if (!channel?.isTextBased() || !channel.messages) throw new Error('Giveaway channel is unavailable.');
    const message = await channel.messages.fetch(giveaway.message_id);
    await message.edit({ embeds: [giveawayEmbed(giveaway, entryCount(giveaway.message_id), winnerIds)],
      components: [giveawayButton(giveaway.message_id, giveaway.status === 'active', giveaway.status === 'active' || (winnerIds.length > 0 && isClaimTimeOpen(giveaway)))],
      allowedMentions: { parse: [] } });
  } catch (error) {
    panelError = error;
  }
  if (giveaway.status === 'ended' && winnerIds.length) {
    try {
      await syncGiveawayAnnouncement(interaction.client, giveaway, winnerIds, true);
    } catch (error) {
      console.error(`Could not sync winner announcement for giveaway ${giveaway.message_id}.`, error.code ?? error.message ?? '');
    }
  }
  if (panelError) {
    if (panelError.code === 10008) return false;
    retryGiveawayPanelRefresh(interaction.client);
    throw panelError;
  }
  return true;
}

function claimAlreadyOpened(messageId, userId) {
  return database.prepare('SELECT * FROM giveaway_claims WHERE message_id = ? AND user_id = ?')
    .get(messageId, userId) ?? null;
}

function claimableGiveaways(guildId, userId) {
  return database.prepare("SELECT * FROM giveaways WHERE guild_id = ? AND status = 'ended' ORDER BY ends_at DESC")
    .all(guildId)
    .filter((giveaway) => {
      const winners = JSON.parse(giveaway.winner_ids || '[]');
      return winners.includes(userId) && isClaimTimeOpen(giveaway) && !claimAlreadyOpened(giveaway.message_id, userId);
    });
}

function claimIgnModal(messageId) {
  const ign = new TextInputBuilder().setCustomId('ign').setStyle(TextInputStyle.Short)
    .setRequired(true).setMaxLength(24).setPlaceholder('Enter your Minecraft username');
  return new ModalBuilder().setCustomId(`giveaway:claim-ign:${messageId}`)
    .setTitle('Claim giveaway prize')
    .addLabelComponents(new LabelBuilder().setLabel('Your Minecraft IGN').setTextInputComponent(ign));
}

async function showClaimIgnModal(interaction, giveaway) {
  if (!isClaimTimeOpen(giveaway)) {
    await interaction.reply({ content: 'The claim time for this giveaway has expired.', flags: MessageFlags.Ephemeral });
    return;
  }
  const previous = claimAlreadyOpened(giveaway.message_id, interaction.user.id);
  if (previous) {
    const ticket = previous.ticket_id ? `<#${previous.ticket_id}>` : 'your existing claim';
    await interaction.reply({ content: `You have already submitted this giveaway claim: ${ticket}.`, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(claimIgnModal(giveaway.message_id));
}

async function handleClaimTicketCategorySelect(interaction) {
  if (!interaction.isStringSelectMenu() || !interaction.customId.startsWith('control-ticket:select:') ||
      interaction.values[0] !== 'claim_giveaway') return false;
  const available = claimableGiveaways(interaction.guildId, interaction.user.id);
  if (!available.length) {
    await interaction.reply({ content: "You don't have any giveaways to claim.", flags: MessageFlags.Ephemeral });
    await resetTicketCenterAfterClaim(interaction.message, interaction.guildId);
    return true;
  }
  const highRoleId = getTicketPrimaryHighStaffRole(interaction.guildId);
  const highRole = highRoleId ? interaction.guild.roles.cache.get(highRoleId) : null;
  if (!highRole || highRole.id === interaction.guild.id) {
    await interaction.reply({ content: 'Giveaway claim tickets are not configured yet. Ask a server manager to set the Primary High Staff Role in `/configurestaffrole`.', flags: MessageFlags.Ephemeral });
    await resetTicketCenterAfterClaim(interaction.message, interaction.guildId);
    return true;
  }
  if (available.length === 1) {
    await showClaimIgnModal(interaction, available[0]);
    await resetTicketCenterAfterClaim(interaction.message, interaction.guildId);
    return true;
  }
  const select = new StringSelectMenuBuilder().setCustomId(`giveaway:ticket-select:${interaction.user.id}`)
    .setPlaceholder('Choose the giveaway prize to claim')
    .addOptions(available.slice(0, 25).map((giveaway) => ({
      label: giveawayPrizeLabel(giveaway).slice(0, 100),
      description: `Giveaway ending ${new Date(giveaway.ends_at).toLocaleDateString()}`.slice(0, 100),
      value: giveaway.message_id,
    })));
  await interaction.reply({ content: 'Choose which giveaway you won:',
    components: [new ActionRowBuilder().addComponents(select)], flags: MessageFlags.Ephemeral });
  await resetTicketCenterAfterClaim(interaction.message, interaction.guildId);
  return true;
}

async function submitGiveawayClaim(interaction) {
  if (!interaction.isModalSubmit() || !interaction.customId.startsWith('giveaway:claim-ign:')) return false;
  const messageId = interaction.customId.slice('giveaway:claim-ign:'.length);
  const giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?')
    .get(messageId, interaction.guildId);
  const winners = giveaway?.winner_ids ? JSON.parse(giveaway.winner_ids) : [];
  if (!giveaway || giveaway.status !== 'ended' || !winners.includes(interaction.user.id)) {
    await interaction.reply({ content: 'Only a selected winner can claim this giveaway prize.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!isClaimTimeOpen(giveaway)) {
    await interaction.reply({ content: 'The claim time for this giveaway has expired.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const ign = interaction.fields.getTextInputValue('ign').trim();
  if (!ign) {
    await interaction.reply({ content: 'Enter your Minecraft IGN to open the claim ticket.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const highRoleId = getTicketPrimaryHighStaffRole(interaction.guildId);
  const highRole = highRoleId ? interaction.guild?.roles.cache.get(highRoleId) : null;
  if (!highRole || highRole.id === interaction.guild.id) {
    await interaction.reply({ content: 'Giveaway claim tickets are not configured yet. Ask a server manager to set the Primary High Staff Role in `/configurestaffrole`.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const reserved = database.prepare('INSERT OR IGNORE INTO giveaway_claims (message_id, user_id, claimed_at) VALUES (?, ?, ?)')
    .run(messageId, interaction.user.id, Date.now()).changes;
  if (!reserved) {
    const previous = claimAlreadyOpened(messageId, interaction.user.id);
    const ticket = previous?.ticket_id ? `<#${previous.ticket_id}>` : 'your existing claim';
    await interaction.reply({ content: `You have already submitted this giveaway claim: ${ticket}.`, flags: MessageFlags.Ephemeral });
    return true;
  }
  try {
    const ticket = await createGiveawayClaimTicket(interaction, { giveaway, ign, supportRoleId: highRole.id });
    if (!ticket) {
      database.prepare('DELETE FROM giveaway_claims WHERE message_id = ? AND user_id = ?').run(messageId, interaction.user.id);
      return true;
    }
    database.prepare('UPDATE giveaway_claims SET ticket_id = ? WHERE message_id = ? AND user_id = ?')
      .run(ticket.id, messageId, interaction.user.id);
  } catch (error) {
    database.prepare('DELETE FROM giveaway_claims WHERE message_id = ? AND user_id = ?').run(messageId, interaction.user.id);
    throw error;
  }
  return true;
}

function parseDailyTime(value) {
  const match = /^(?:([01]\d|2[0-3])):([0-5]\d)$/.exec(String(value ?? '').trim());
  return match ? { value: `${match[1]}:${match[2]}`, hour: Number(match[1]), minute: Number(match[2]) } : null;
}

async function setDailyGiveawayEnabled(client, guildId, enabled, kind = 'daily') {
  const table = kind === 'quickdrop' ? 'quickdrop_giveaway_settings' : 'daily_giveaway_settings';
  const timers = kind === 'quickdrop' ? quickdropGiveawayTimers : dailyGiveawayTimers;
  const noun = kind === 'quickdrop' ? 'QuickDrop' : 'daily';
  const settings = recurringSettings(kind, guildId, false);
  if (!settings) return { ok: false, text: `Run /configuregiveaways first to configure the ${noun} giveaway.` };
  if (enabled) {
    const channel = await client.channels.fetch(settings.channel_id).catch(() => null);
    if (!channel || channel.guildId !== guildId || !channel.isSendable()) {
      return { ok: false, text: `The ${noun} giveaway channel is unavailable. Update it in /configuregiveaways.` };
    }
    if (!parseDuration(settings.duration_text) || !parseDuration(settings.claim_time) ||
        (settings.winner_slots > 1 && !settings.each_prize)) {
      return { ok: false, text: `The ${noun} giveaway settings are incomplete. Update them in /configuregiveaways.` };
    }
    if (settings.ping_enabled) {
      const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId).catch(() => null);
      if (!settings.ping_role_id || !guild?.roles.cache.has(settings.ping_role_id)) {
        return { ok: false, text: 'Ping is set to Yes, but no primary ping role is set. Choose one in `/configuregiveaways` or set Ping to No.' };
      }
    }
  }
  database.prepare(`UPDATE ${table} SET enabled = ? WHERE guild_id = ?`)
    .run(enabled ? 1 : 0, guildId);
  if (enabled) scheduleRecurringGiveaway(client, guildId, kind);
  else {
    const timer = timers.get(guildId);
    if (timer) clearTimeout(timer);
    timers.delete(guildId);
  }
  return { ok: true, text: enabled
    ? `${noun} giveaways are on. The next one will post at ${settings.daily_time} German time.`
    : `${noun} giveaways are off.` };
}

async function handleGiveawayConfigInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === configureGiveawaysCommand.name) {
    if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server permission to configure giveaways.', flags: MessageFlags.Ephemeral });
      return true;
    }
    ensureGiveawaySettings(interaction.guildId, interaction.user.id);
    await interaction.reply(giveawayConfigPanel(interaction.guild, interaction.user.id));
    return true;
  }
  if ((interaction.isButton() || interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu()) &&
      interaction.customId.startsWith('giveaway-config:')) {
    const [, action, kind, ownerId] = interaction.customId.split(':');
    if (!interaction.guild || !['daily', 'quickdrop', 'all'].includes(kind) || interaction.user.id !== ownerId ||
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'Only the server manager who opened this configuration panel can use it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (action === 'sponsor-toggle' && kind === 'all' && interaction.isButton()) {
      database.prepare('INSERT OR IGNORE INTO giveaway_sponsor_settings (guild_id) VALUES (?)').run(interaction.guildId);
      const current = sponsorSettings(interaction.guildId);
      database.prepare('UPDATE giveaway_sponsor_settings SET enabled = ? WHERE guild_id = ?')
        .run(current.enabled ? 0 : 1, interaction.guildId);
      await interaction.update(giveawayConfigPanel(interaction.guild, ownerId,
        `Sponsor panel turned ${current.enabled ? 'off' : 'on'}.`));
      if (current.enabled) void clearSponsorPanels(interaction.client, interaction.guildId, current.channels);
      return true;
    }
    if (['sponsor-channels', 'sponsor-ticket'].includes(action) && kind === 'all' && interaction.isChannelSelectMenu()) {
      const ids = [...new Set(interaction.values)];
      const channels = ids.map(id => interaction.guild.channels.cache.get(id));
      if (channels.some(channel => !channel?.isSendable() || channel.guildId !== interaction.guildId) ||
          (action === 'sponsor-ticket' && ids.length !== 1) || ids.length > 25) {
        await interaction.reply({ content: 'Choose valid text channels from this server.', flags: MessageFlags.Ephemeral });
        return true;
      }
      database.prepare('INSERT OR IGNORE INTO giveaway_sponsor_settings (guild_id) VALUES (?)').run(interaction.guildId);
      if (action === 'sponsor-channels') {
        database.prepare('UPDATE giveaway_sponsor_settings SET channel_ids = ? WHERE guild_id = ?')
          .run(JSON.stringify(ids), interaction.guildId);
      } else {
        database.prepare('UPDATE giveaway_sponsor_settings SET ticket_channel_id = ? WHERE guild_id = ?')
          .run(ids[0], interaction.guildId);
      }
      await interaction.update(giveawayConfigPanel(interaction.guild, ownerId, 'Sponsor panel settings saved.'));
      return true;
    }
    if (action === 'creator-role' && kind === 'all' && interaction.isRoleSelectMenu()) {
      const role = interaction.guild.roles.cache.get(interaction.values[0]);
      if (!role || role.id === interaction.guild.id || role.managed) {
        await interaction.reply({ content: 'Choose a regular server role to authorize giveaway creation.', flags: MessageFlags.Ephemeral });
        return true;
      }
      database.prepare(`INSERT INTO giveaway_creator_roles (guild_id, role_id) VALUES (?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(interaction.guildId, role.id);
      await interaction.update(giveawayConfigPanel(interaction.guild, ownerId, `Members with <@&${role.id}> may now create giveaways.`));
      return true;
    }
    if (action === 'details' || action === 'advanced') {
      await interaction.showModal(giveawayConfigModal(kind, ownerId, interaction.guildId, action === 'advanced'));
      return true;
    }
    if (action === 'channel' && interaction.isChannelSelectMenu()) {
      const channel = interaction.guild.channels.cache.get(interaction.values[0]);
      if (!channel?.isSendable() || channel.guildId !== interaction.guildId) {
        await interaction.reply({ content: 'Choose a sendable text channel from this server.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const table = giveawaySettingsTable(kind);
      database.prepare(`UPDATE ${table} SET channel_id = ?, host_id = ? WHERE guild_id = ?`)
        .run(channel.id, interaction.user.id, interaction.guildId);
      if (recurringSettings(kind, interaction.guildId, false).enabled) scheduleRecurringGiveaway(interaction.client, interaction.guildId, kind);
      await interaction.update(giveawayConfigPanel(interaction.guild, ownerId, `${kind === 'daily' ? 'Daily giveaway' : 'QuickDrop'} channel saved.`));
      return true;
    }
    if (action === 'role' && interaction.isRoleSelectMenu()) {
      const role = interaction.guild.roles.cache.get(interaction.values[0]);
      if (!role || role.id === interaction.guild.id || role.managed) {
        await interaction.reply({ content: 'Choose a regular server role to use as the giveaway ping role.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const table = giveawaySettingsTable(kind);
      database.prepare(`UPDATE ${table} SET ping_role_id = ?, host_id = ? WHERE guild_id = ?`)
        .run(role.id, interaction.user.id, interaction.guildId);
      await interaction.update(giveawayConfigPanel(interaction.guild, ownerId,
        `${kind === 'daily' ? 'Daily giveaway' : 'QuickDrop'} primary ping role saved as <@&${role.id}>.`));
      return true;
    }
  }
  if (interaction.isModalSubmit() && interaction.customId.startsWith('giveaway-config:save:')) {
    const [, , kind, section, ownerId] = interaction.customId.split(':');
    if (!interaction.guild || !['daily', 'quickdrop'].includes(kind) || !['details', 'advanced'].includes(section) ||
        interaction.user.id !== ownerId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'That giveaway configuration is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const table = giveawaySettingsTable(kind);
    const current = recurringSettings(kind, interaction.guildId, false);
    if (section === 'details') {
      const prize = interaction.fields.getTextInputValue('prize').trim();
      const winners = Number(interaction.fields.getTextInputValue('winners').trim());
      const mode = interaction.fields.getStringSelectValues('mode')[0];
      const duration = interaction.fields.getTextInputValue('duration').trim();
      const claimTime = interaction.fields.getTextInputValue('claimtime').trim();
      if (!prize || !Number.isInteger(winners) || winners < 1 || winners > 25) {
        await interaction.reply({ content: 'Winner slots must be a whole number from 1 to 25.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (!parseDuration(duration) || !parseDuration(claimTime)) {
        await interaction.reply({ content: 'Use valid durations, such as `24h`, `30min`, `2d`, or `1w`.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (winners > 1 && !current.each_prize) {
        await interaction.reply({ content: 'Set the Each amount in Time & ping before using more than one winner.', flags: MessageFlags.Ephemeral });
        return true;
      }
      database.prepare(`UPDATE ${table} SET host_id = ?, prize = ?, winner_slots = ?, mode = ?, duration_text = ?, claim_time = ? WHERE guild_id = ?`)
        .run(interaction.user.id, prize, winners, mode, duration, claimTime, interaction.guildId);
    } else {
      const time = parseDailyTime(interaction.fields.getTextInputValue('time'));
      const each = interaction.fields.getTextInputValue('each').trim() || null;
      const ping = interaction.fields.getStringSelectValues('ping')[0] === 'yes' ? 1 : 0;
      if (!time) {
        await interaction.reply({ content: 'Enter the posting time in 24-hour `HH:mm` format, for example `18:30`.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (current.winner_slots > 1 && !each) {
        await interaction.reply({ content: 'Enter an Each amount before saving settings for multiple winners.', flags: MessageFlags.Ephemeral });
        return true;
      }
      database.prepare(`UPDATE ${table} SET host_id = ?, daily_time = ?, each_prize = ?, ping_enabled = ? WHERE guild_id = ?`)
        .run(interaction.user.id, time.value, each, ping, interaction.guildId);
    }
    if (recurringSettings(kind, interaction.guildId, false).enabled) scheduleRecurringGiveaway(interaction.client, interaction.guildId, kind);
    await interaction.reply(giveawayConfigPanel(interaction.guild, ownerId,
      `${kind === 'daily' ? 'Daily giveaway' : 'QuickDrop'} settings saved.`));
    return true;
  }
  return false;
}

export async function handleGiveawayPrefixCommand(message) {
  const content = message.content.trim();
  const match = content.match(/^!(dailytoggle|quickdroptoggle)\s+(on|off)$/i);
  if (!message.guild || message.author.bot || !/^!(?:dailytoggle|quickdroptoggle)(?:\s|$)/i.test(content)) return false;
  if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
    await message.reply({ content: 'You need Manage Server permission to change the daily giveaway.', allowedMentions: { parse: [] } });
    return true;
  }
  if (!match) {
    await message.reply({ content: 'Use `!dailytoggle on/off` or `!quickdroptoggle on/off`.', allowedMentions: { parse: [] } });
    return true;
  }
  const kind = match[1].toLowerCase() === 'quickdroptoggle' ? 'quickdrop' : 'daily';
  const enabled = match[2].toLowerCase() === 'on';
  const result = await setDailyGiveawayEnabled(message.client, message.guildId, enabled, kind);
  await message.reply({ content: result.text, allowedMentions: { parse: [] } });
  return true;
}

export async function handleGiveawayInteraction(interaction) {
  if (await handleGiveawayConfigInteraction(interaction)) return true;
  if (await submitGiveawayClaim(interaction)) return true;
  if (await handleClaimTicketCategorySelect(interaction)) return true;
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('giveaway:ticket-select:')) {
    const ownerId = interaction.customId.slice('giveaway:ticket-select:'.length);
    if (interaction.user.id !== ownerId) {
      await interaction.reply({ content: 'Only the person who opened this giveaway picker can use it.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?')
      .get(interaction.values[0], interaction.guildId);
    if (!giveaway || !claimableGiveaways(interaction.guildId, interaction.user.id).some((item) => item.message_id === giveaway.message_id)) {
      await interaction.reply({ content: "You don't have any giveaways to claim.", flags: MessageFlags.Ephemeral });
      return true;
    }
    await showClaimIgnModal(interaction, giveaway);
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith('giveaway:join:')) {
    const messageId = interaction.customId.slice('giveaway:join:'.length);
    let giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(messageId, interaction.guildId);
    if (!giveaway && interaction.message.id === messageId && interaction.message.guildId === interaction.guildId) {
      giveaway = recoverPost(database, interaction.message, interaction.client.user.id);
      if (giveaway) scheduleGiveawayEnd(interaction.client, giveaway);
    }
    if (!giveaway) {
      await interaction.reply({ content: 'I could not verify this giveaway. Please contact the host.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (giveaway.status !== 'active' || giveaway.ends_at <= Date.now()) {
      await interaction.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const result = database.prepare('INSERT OR IGNORE INTO giveaway_entries (message_id, user_id, joined_at) VALUES (?, ?, ?)')
      .run(messageId, interaction.user.id, Date.now());
    if (!result.changes) {
      await interaction.reply({ content: 'You are already entered. Use this private button if you want to leave:',
        components: [leaveGiveawayButton(messageId, interaction.user.id)], flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await interaction.message.edit({ embeds: [giveawayEmbed(giveaway, entryCount(messageId))], allowedMentions: { parse: [] } });
      await interaction.editReply('You joined the giveaway!');
    } catch (error) {
      console.error(`Could not refresh giveaway ${messageId} after a user joined.`, error.code ?? error.message ?? '');
      await interaction.editReply('You are entered in the giveaway, but I could not refresh its entry count.');
    }
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith('giveaway:leave:')) {
    const [, , messageId, ownerId] = interaction.customId.split(':');
    if (interaction.user.id !== ownerId) {
      await interaction.reply({ content: 'Only the person who opened this private button can leave their entry.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?')
      .get(messageId, interaction.guildId);
    if (!giveaway || giveaway.status !== 'active' || giveaway.ends_at <= Date.now()) {
      await interaction.update({ content: 'This giveaway has ended. Your entry can no longer be changed.', components: [] });
      return true;
    }
    const removed = database.prepare('DELETE FROM giveaway_entries WHERE message_id = ? AND user_id = ?')
      .run(messageId, interaction.user.id).changes;
    if (!removed) {
      await interaction.update({ content: 'You are not entered in this giveaway.', components: [] });
      return true;
    }
    await interaction.deferUpdate();
    try {
      const channel = await interaction.client.channels.fetch(giveaway.channel_id);
      const giveawayMessage = await channel.messages.fetch(messageId);
      await giveawayMessage.edit({ embeds: [giveawayEmbed(giveaway, entryCount(messageId))], allowedMentions: { parse: [] } });
      await interaction.editReply({ content: 'You left the giveaway. Your entry was removed, so you are no longer eligible to win.', components: [] });
    } catch (error) {
      console.error(`Could not refresh giveaway ${messageId} after a user left.`, error.code ?? error.message ?? '');
      await interaction.editReply({ content: 'You left the giveaway. Your entry was removed, so you are no longer eligible to win.', components: [] });
    }
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith('giveaway:claim:')) {
    const messageId = interaction.customId.slice('giveaway:claim:'.length);
    const giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(messageId, interaction.guildId);
    const winners = giveaway?.winner_ids ? JSON.parse(giveaway.winner_ids) : [];
    if (!giveaway || giveaway.status !== 'ended' || !winners.includes(interaction.user.id)) {
      await interaction.reply({ content: 'Only a selected winner can claim this giveaway prize.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!isClaimTimeOpen(giveaway)) {
      await interaction.message.edit({ components: [claimButton(messageId, interaction.message.components?.[0]?.components?.[0]?.label ?? 'Claim', false)] })
        .catch((error) => console.error(`Could not disable expired claim button for giveaway ${messageId}.`, error.code ?? error.message ?? ''));
      await interaction.reply({ content: 'The claim time for this giveaway has expired.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await showClaimIgnModal(interaction, giveaway);
    return true;
  }
  if (!interaction.isChatInputCommand()) return false;
  if (interaction.commandName === dailyGiveawayCommand.name) {
    if (!interaction.guild) {
      await interaction.reply({ content: 'Use this command in a server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const roleId = getGiveawayCreatorRole(interaction.guildId);
    if (!roleId || !interaction.member?.roles?.cache?.has(roleId)) {
      await interaction.reply({ content: roleId
        ? `You need <@&${roleId}> to use /dailygiveaway.`
        : 'No giveaway creator role is configured. Ask an admin to set it in /configuregiveaways.',
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return true;
    }
    const settings = recurringSettings('daily', interaction.guildId, false);
    if (!settings?.channel_id || !settings.prize || !parseDuration(settings.duration_text) ||
        !parseDuration(settings.claim_time) || (settings.winner_slots > 1 && !settings.each_prize)) {
      await interaction.reply({ content: 'Complete the daily settings in /configuregiveaways first.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const count = interaction.options.getInteger('count') ?? 1;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let posted = 0;
    const batch = { startedAt: Date.now(), streakDay: (settings.streak_day || 0) + 1 };
    try {
      for (let index = 0; index < count; index++) {
        await postDailyGiveaway(interaction.client, { ...settings, host_id: interaction.user.id }, 'daily', index * 86_400_000, batch);
        posted++;
      }
      await interaction.editReply(`Posted ${posted} daily giveaway${posted === 1 ? '' : 's'} in <#${settings.channel_id}>.`);
    } catch (error) {
      console.error('Could not post daily giveaways.', error.code ?? error.message ?? '');
      await interaction.editReply(`Posted ${posted} of ${count}. Check the daily settings and the bot’s channel permissions.`);
    }
    return true;
  }
  if (interaction.commandName === dailyToggleCommand.name) {
    if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server permission to change the daily giveaway.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const enabled = interaction.options.getString('state', true) === 'on';
    const result = await setDailyGiveawayEnabled(interaction.client, interaction.guildId, enabled);
    await interaction.editReply(result.text);
    return true;
  }
  if (interaction.commandName === quickdropToggleCommand.name) {
    if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server permission to change the QuickDrop schedule.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const enabled = interaction.options.getString('state', true) === 'on';
    const result = await setDailyGiveawayEnabled(interaction.client, interaction.guildId, enabled, 'quickdrop');
    await interaction.editReply(result.text);
    return true;
  }
  if (interaction.commandName !== giveawayCommand.name) return false;
  if (!interaction.guild) {
    await interaction.reply({ content: 'Use giveaway commands in a server.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const action = interaction.options.getSubcommand();
  const creatorRoleId = database.prepare('SELECT role_id FROM giveaway_creator_roles WHERE guild_id = ?').get(interaction.guildId)?.role_id;
  const memberHasCreatorRole = Boolean(creatorRoleId && interaction.member?.roles?.cache?.has(creatorRoleId));
  if (action === 'create' ? !hasBotAdminRole(interaction.member, interaction.guildId) &&
      (creatorRoleId ? !memberHasCreatorRole : !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild))
    : !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    const role = creatorRoleId ? interaction.guild.roles.cache.get(creatorRoleId) : null;
    await interaction.reply({ content: action === 'create' && role
      ? `You need the ${role.name} role to create giveaways.`
      : 'You need Manage Server permission to manage giveaways.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'create') {
    const durationText = interaction.options.getString('duration', true).trim();
    const duration = parseDuration(durationText);
    if (!duration) {
      await interaction.reply({ content: 'Use a duration such as `30sec`, `10min`, `2h`, `3d`, `1w`, or `1y` (up to 100 years).', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!interaction.channel?.isSendable()) {
      await interaction.reply({ content: 'I cannot post a giveaway in this channel.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const prize = interaction.options.getString('prize', true);
    const winnerSlots = interaction.options.getInteger('winners', true);
    const mode = interaction.options.getString('mode', true);
    const eachPrize = interaction.options.getString('each')?.trim() || null;
    const description = interaction.options.getString('description')?.trim() || null;
    if (winnerSlots > 1 && !eachPrize) {
      await interaction.reply({ content: 'Enter `Each` when the giveaway has more than one winner. It is the prize amount each winner receives.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const claimTime = interaction.options.getString('claimtime', true).trim();
    if (!parseDuration(claimTime)) {
      await interaction.reply({ content: 'Use a claim time such as `12h`, `30min`, or `1d`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const endsAt = Date.now() + duration;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const giveaway = { message_id: '', guild_id: interaction.guildId, channel_id: interaction.channelId,
      host_id: interaction.user.id, prize, each_prize: eachPrize, description, mode, winner_slots: winnerSlots, minimum_entries: 0, minimum_type: 'members',
      ends_at: endsAt, claim_time: claimTime, duration_text: durationText, status: 'active' };
    const message = await interaction.channel.send({ embeds: [giveawayEmbed(giveaway, 0)],
      files: [giftThumbnailAttachment()],
      allowedMentions: { parse: [] } });
    giveaway.message_id = message.id;
    database.prepare(`INSERT INTO giveaways (message_id, guild_id, channel_id, host_id, prize, each_prize, mode, winner_slots,
      minimum_entries, minimum_type, ends_at, claim_time, status, created_at, duration_text, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'members', ?, ?, 'active', ?, ?, ?)`)
      .run(message.id, giveaway.guild_id, giveaway.channel_id, giveaway.host_id, prize, eachPrize, mode, winnerSlots,
        endsAt, claimTime, Date.now(), durationText, description);
    await message.edit({ components: [giveawayButton(message.id, true)] });
    scheduleGiveawayEnd(interaction.client, giveaway);
    await interaction.editReply('Posted the giveaway with a Join button.');
    return true;
  }
  const messageId = interaction.options.getString('message_id', true).trim();
  const giveaway = database.prepare('SELECT * FROM giveaways WHERE message_id = ? AND guild_id = ?').get(messageId, interaction.guildId);
  if (!giveaway) {
    await interaction.reply({ content: 'I could not find that giveaway message in this server.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (action === 'end') {
    if (giveaway.status !== 'active') {
      await interaction.reply({ content: 'That giveaway has already ended.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const winnerIds = drawWinners(messageId, giveaway.winner_slots, giveaway.minimum_entries);
    database.prepare('UPDATE giveaways SET status = ?, winner_ids = ?, ends_at = ? WHERE message_id = ?')
      .run('ended', JSON.stringify(winnerIds), Date.now(), messageId);
    const timer = endTimers.get(messageId);
    if (timer) clearTimeout(timer);
    endTimers.delete(messageId);
    giveaway.status = 'ended';
    giveaway.ends_at = Date.now();
    scheduleClaimtimeExpiry(interaction.client, giveaway);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const updated = await updateGiveawayMessage(interaction, giveaway, winnerIds);
    await interaction.editReply(updated ? 'Giveaway ended and the panel was updated.' : 'Giveaway ended, but I could not find its channel message.');
    return true;
  }
  if (action === 'reroll') {
    if (giveaway.status !== 'ended') {
      await interaction.reply({ content: 'End the giveaway before rerolling its winner.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const previousWinners = JSON.parse(giveaway.winner_ids || '[]');
    const winnerIds = drawWinners(messageId, giveaway.winner_slots, giveaway.minimum_entries, previousWinners);
    if (!winnerIds.length) {
      await interaction.reply({ content: 'There are no eligible entries to reroll.', flags: MessageFlags.Ephemeral });
      return true;
    }
    database.prepare('UPDATE giveaways SET winner_ids = ? WHERE message_id = ?').run(JSON.stringify(winnerIds), messageId);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const updated = await updateGiveawayMessage(interaction, giveaway, winnerIds);
    await interaction.editReply(updated ? `Rerolled. New winner${winnerIds.length === 1 ? '' : 's'}: ${winnerIds.map((id) => `<@${id}>`).join(', ')}` : 'The winner changed, but I could not update the giveaway message.');
    return true;
  }
  return false;
}

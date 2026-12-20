import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, PermissionFlagsBits,
  SectionBuilder, SeparatorBuilder, SlashCommandBuilder, TextDisplayBuilder, ThumbnailBuilder } from 'discord.js';

const db = new DatabaseSync(fileURLToPath(new URL('./applications.sqlite', import.meta.url)));
db.exec(`CREATE TABLE IF NOT EXISTS application_review_entries (
  id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, applicant_id TEXT NOT NULL,
  team TEXT NOT NULL, submitted_at INTEGER NOT NULL, questions TEXT NOT NULL, answers TEXT NOT NULL,
  embed_json TEXT NOT NULL, reviewer_id TEXT, status TEXT NOT NULL DEFAULT 'pending', summary_id TEXT
);
CREATE TABLE IF NOT EXISTS application_review_dashboards (
  guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, message_id TEXT NOT NULL
);`);
if (!db.prepare('PRAGMA table_info(application_review_entries)').all().some(column => column.name === 'direct')) {
  db.exec('ALTER TABLE application_review_entries ADD COLUMN direct INTEGER NOT NULL DEFAULT 0');
}
if (!db.prepare('PRAGMA table_info(application_review_entries)').all().some(column => column.name === 'contact_channel_id')) {
  db.exec('ALTER TABLE application_review_entries ADD COLUMN contact_channel_id TEXT');
}
export function saveApplicationContactChannel(id, channelId) {
  db.prepare('UPDATE application_review_entries SET contact_channel_id = ? WHERE id = ?').run(channelId, id);
}
db.exec(`CREATE TABLE IF NOT EXISTS application_review_settings (
  guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS application_destinations (
  guild_id TEXT PRIMARY KEY, category_id TEXT, log_channel_id TEXT
)`);
if (!db.prepare('PRAGMA table_info(application_destinations)').all().some(column => column.name === 'staff_category_id')) {
  db.exec('ALTER TABLE application_destinations ADD COLUMN staff_category_id TEXT');
}
db.exec(`CREATE TABLE IF NOT EXISTS application_log_disabled (guild_id TEXT PRIMARY KEY)`);
export function isApplicationLogDisabled(guildId) {
  return Boolean(db.prepare('SELECT 1 FROM application_log_disabled WHERE guild_id = ?').get(guildId));
}
export function getApplicationDestinations(guildId) {
  return db.prepare('SELECT category_id, log_channel_id, staff_category_id FROM application_destinations WHERE guild_id = ?')
    .get(guildId) ?? { category_id: null, log_channel_id: null, staff_category_id: null };
}
export function setApplicationDestination(guildId, kind, id) {
  const column = kind === 'category' ? 'category_id' : kind === 'staff-category' ? 'staff_category_id' : kind === 'logs' ? 'log_channel_id' : null;
  if (!column) throw new Error('Unknown application destination');
  db.prepare(`INSERT INTO application_destinations (guild_id, ${column}) VALUES (?,?)
    ON CONFLICT(guild_id) DO UPDATE SET ${column}=excluded.${column}`).run(guildId, id);
  if (kind === 'logs') {
    if (id) db.prepare('DELETE FROM application_log_disabled WHERE guild_id = ?').run(guildId);
    else db.prepare('INSERT OR IGNORE INTO application_log_disabled VALUES (?)').run(guildId);
  }
}
export function getApplicationReviewChannel(guildId) {
  return db.prepare('SELECT channel_id FROM application_review_settings WHERE guild_id = ?').get(guildId)?.channel_id ?? null;
}
export function setApplicationReviewChannel(guildId, channelId) {
  db.prepare('INSERT INTO application_review_settings VALUES (?,?) ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id')
    .run(guildId, channelId);
}
export function canUseApplicationReviewChannel(channel) {
  return channel?.type === 0 && channel.guild &&
    !channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) &&
    channel.permissionsFor(channel.guild.members.me)?.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
    ]);
}
export const applicationReviewCommand = new SlashCommandBuilder().setName('applicationreview')
  .setDescription('Post the application review queue in this private staff channel.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const display = content => new TextDisplayBuilder().setContent(content);
const button = (id, label, style = ButtonStyle.Secondary, emoji = null) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (emoji) b.setEmoji(emoji);
  return b;
};
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
const title = team => team.charAt(0).toUpperCase() + team.slice(1);
const noPings = { parse: [], repliedUser: false };
const emojiMap = JSON.parse(readFileSync(new URL('./review-emojis.json', import.meta.url), 'utf8'));
const applicationEmojiMap = JSON.parse(readFileSync(new URL('./application-emojis.json', import.meta.url), 'utf8'));
const icon = key => `<:${emojiMap[key].name}:${emojiMap[key].id}>`;
const teamIcon = team => icon(team === 'builder' ? 'builder' : 'application');
export const getReviewEntry = id => db.prepare('SELECT * FROM application_review_entries WHERE id = ?').get(id);
export function saveReviewEntry({ id, guildId, channelId, applicantId, team, questions, answers, embed, summaryId, direct = false }) {
  db.prepare(`INSERT OR REPLACE INTO application_review_entries
    (id,guild_id,channel_id,applicant_id,team,submitted_at,questions,answers,embed_json,summary_id,direct)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, guildId, channelId, applicantId, team, Date.now(),
    JSON.stringify(questions), JSON.stringify(answers), JSON.stringify(embed), summaryId, Number(direct));
}
export function finishReviewEntry(id, reviewer, status) {
  db.prepare('UPDATE application_review_entries SET reviewer_id = ?, status = ? WHERE id = ?').run(reviewer, status, id);
}
export function claimReviewEntry(id, reviewer) {
  db.prepare('UPDATE application_review_entries SET reviewer_id = ? WHERE id = ? AND status = ?').run(reviewer, id, 'pending');
}
export function reviewQueue(guildId, filter = 'all', order = 'newest', page = 0) {
  const valid = ['all', 'staff', 'builder', 'loa'];
  if (!valid.includes(filter)) filter = 'all';
  const entries = db.prepare(`SELECT * FROM application_review_entries WHERE guild_id = ? AND status = 'pending'
    ORDER BY submitted_at ${order === 'oldest' ? 'ASC' : 'DESC'}`).all(guildId)
    .filter(e => filter === 'all' || e.team === filter);
  const pages = Math.max(1, Math.ceil(entries.length / 5));
  page = Math.max(0, Math.min(Number(page) || 0, pages - 1));
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('## ' + icon('application') + ' Applications')).addSeparatorComponents(divider());
  panel.addActionRowComponents(row(...valid.map(f => button('app-review-ui:filter:' + f + ':' + order + ':0',
    f === 'loa' ? 'LOA' : title(f), filter === f ? ButtonStyle.Success : ButtonStyle.Secondary)),
    button('app-review-ui:filter:' + filter + ':' + (order === 'oldest' ? 'newest' : 'oldest') + ':0',
      order === 'oldest' ? 'Newest' : 'Oldest', order === 'oldest' ? ButtonStyle.Success : ButtonStyle.Secondary)));
  if (!entries.length) panel.addTextDisplayComponents(display('*Nothing is waiting for review.*'));
  for (const entry of entries.slice(page * 5, page * 5 + 5)) {
    panel.addSectionComponents(new SectionBuilder().addTextDisplayComponents(display(
      '**' + teamIcon(entry.team) + ' ' + title(entry.team) + '**\n<@' + entry.applicant_id +
      '>\nSubmitted <t:' + Math.floor(entry.submitted_at / 1000) + ':R>'))
      .setButtonAccessory(button('app-review-ui:inspectqueue:' + entry.id, 'Review')));
  }
  if (pages > 1) panel.addActionRowComponents(row(
    button('app-review-ui:filter:' + filter + ':' + order + ':' + Math.max(0, page - 1), 'Previous'),
    button('app-review-ui:filter:' + filter + ':' + order + ':' + Math.min(pages - 1, page + 1), 'Next')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
export function applicationSummary(id, team, applicant, submittedAt) {
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('### ' + teamIcon(team) + ' ' + title(team) + ' application\n<@' + applicant + '> applied <t:' +
      Math.floor(submittedAt / 1000) + ':R>')).addSeparatorComponents(divider())
    .addActionRowComponents(row(button('app-review-ui:inspect:' + id, 'Review')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
export function decidedApplicationSummary(entry) {
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('### ' + teamIcon(entry.team) + ' ' + title(entry.team) +
      ' application\n<' + '@' + entry.applicant_id + '> · ' + title(entry.status) +
      (entry.reviewer_id ? ' by <@' + entry.reviewer_id + '>' : '')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
export function reviewDetail(entry, reviewerId, avatarUrl, fromQueue = false) {
  const questions = JSON.parse(entry.questions), answers = JSON.parse(entry.answers);
  const header = new SectionBuilder().addTextDisplayComponents(display('## ' + teamIcon(entry.team) + ' ' + title(entry.team) +
    '\n<@' + entry.applicant_id + '> · Reviewer <@' + reviewerId + '>'))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl));
  const panel = new ContainerBuilder().setAccentColor(0xd4af37).addSectionComponents(header);
  let remaining = 3200;
  for (let n = 0; n < questions.length && remaining > 0; n++) {
    const [label, question] = questions[n];
    const heading = label === 'IGN' ? 'IGN' : question;
    const answer = String(answers[n] ?? '—').replace(/\r?\n/g, '\n> ');
    const text = '**' + heading + ':**\n> ' + answer;
    if (text.length > remaining) {
      panel.addTextDisplayComponents(display(text.slice(0, Math.max(0, remaining - 20)) + '…\n-# Full answer in the application transcript.'));
      break;
    }
    panel.addTextDisplayComponents(display(text));
    remaining -= text.length;
  }
  panel.addSeparatorComponents(divider())
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(display('Open a support ticket with this applicant.'))
      .setButtonAccessory(button('app-review-ui:open:' + entry.id, 'Open Ticket', ButtonStyle.Secondary,
        { id: emojiMap.ticket.id, name: emojiMap.ticket.name })))
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(display('Accept this application.'))
      .setButtonAccessory(button('staff-application:review:accepted:' + entry.team + ':' + entry.id, 'Accept', ButtonStyle.Success,
        { id: applicationEmojiMap.giveaway_claim, name: 'giveaway_claim' })))
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(display('Deny this application.'))
      .setButtonAccessory(button('staff-application:review:denied:' + entry.team + ':' + entry.id, 'Deny', ButtonStyle.Danger,
        { id: emojiMap.deny.id, name: emojiMap.deny.name })));
  panel.addActionRowComponents(row(button('app-review-ui:' + (fromQueue ? 'backqueue:' : 'back:') + entry.id,
    fromQueue ? 'Back to applications' : 'Back to application')));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: noPings };
}
export async function saveReviewDashboard(guildId, channelId, messageId) {
  db.prepare(`INSERT INTO application_review_dashboards VALUES (?,?,?) ON CONFLICT(guild_id)
    DO UPDATE SET channel_id=excluded.channel_id,message_id=excluded.message_id`).run(guildId, channelId, messageId);
}
export async function refreshReviewDashboard(client, guildId) {
  const saved = db.prepare('SELECT * FROM application_review_dashboards WHERE guild_id = ?').get(guildId);
  if (!saved) return;
  try {
    const channel = await client.channels.fetch(saved.channel_id);
    const message = await channel.messages.fetch(saved.message_id);
    await message.edit(reviewQueue(guildId));
  } catch (error) { console.warn('Could not refresh application review queue.', error.code ?? error.message); }
}
export function isApplicationReviewer(i, roleId) {
  return Boolean(i.guildId && (i.member?.roles?.cache?.has(roleId) || i.member?.roles?.includes?.(roleId) ||
    i.memberPermissions?.has(PermissionFlagsBits.ManageChannels)));
}

const isPrivateChannel = channel => channel?.isTextBased?.() && channel.guild &&
  !channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) &&
  channel.permissionsFor(channel.guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);

export async function ensureReviewDashboard(guild, categoryId) {
  const saved = db.prepare('SELECT * FROM application_review_dashboards WHERE guild_id = ?').get(guild.id);
  if (saved) return refreshReviewDashboard(guild.client, guild.id);
  const channel = guild.channels.cache.find(c => c.parentId === categoryId && isPrivateChannel(c));
  if (!channel) return;
  const message = await channel.send(reviewQueue(guild.id));
  await saveReviewDashboard(guild.id, channel.id, message.id);
}

export async function handleApplicationReviewUI(i, roleId) {
  if (i.isChatInputCommand() && i.commandName === 'applicationreview') {
    if (!i.guildId || !i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || !isPrivateChannel(i.channel)) {
      await i.reply({ content: 'Use this in a private staff text channel with Manage Server permission.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const message = await i.channel.send(reviewQueue(i.guildId));
    await saveReviewDashboard(i.guildId, i.channelId, message.id);
    await i.editReply('Application review queue posted.');
    return true;
  }
  if (!i.isButton() || !i.customId.startsWith('app-review-ui:')) return false;
  if (!isApplicationReviewer(i, roleId)) {
    await i.reply({ content: 'Only application reviewers can use this panel.', flags: MessageFlags.Ephemeral }); return true;
  }
  const [, action, value, order, rawPage] = i.customId.split(':');
  if (action === 'filter') {
    const payload = reviewQueue(i.guildId, value, order === 'oldest' ? 'oldest' : 'newest', Number(rawPage));
    await i.update(payload);
    return true;
  }
  const entry = getReviewEntry(value);
  if (!entry || entry.guild_id !== i.guildId || entry.status !== 'pending') {
    await i.reply({ content: 'This application is no longer waiting for review.', flags: MessageFlags.Ephemeral }); return true;
  }
  if (action === 'inspect' || action === 'inspectqueue') {
    const alreadyPrivate = i.message.flags.has(MessageFlags.Ephemeral);
    if (alreadyPrivate) await i.deferUpdate();
    else await i.deferReply({ flags: MessageFlags.Ephemeral });
    const applicant = await i.client.users.fetch(entry.applicant_id);
    claimReviewEntry(entry.id, i.user.id);
    await i.editReply(reviewDetail(entry, i.user.id, applicant.displayAvatarURL(), action === 'inspectqueue'));
  } else if (action === 'back') {
    await i.update(applicationSummary(entry.id, entry.team, entry.applicant_id, entry.submitted_at));
  } else if (action === 'backqueue') {
    await i.update(reviewQueue(i.guildId));
  } else if (action === 'open') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const { openApplicationReviewTicket } = await import('./applications.js');
    const result = await openApplicationReviewTicket(i.guild, entry);
    await i.editReply(result.ticket ? 'Support ticket opened: <#' + result.ticket.id + '>' : result.error);
  } else await i.reply({ content: 'Unknown review action.', flags: MessageFlags.Ephemeral });
  return true;
}

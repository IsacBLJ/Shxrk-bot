import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder,
  ChannelSelectMenuBuilder, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits,
  RoleSelectMenuBuilder, Routes, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, SlashCommandBuilder,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle, ThumbnailBuilder,
} from 'discord.js';
import { getMessageCount } from './message-counts.js';
import { applicationSummary, canUseApplicationReviewChannel, isApplicationReviewer, isApplicationLogDisabled, getApplicationReviewChannel, saveApplicationContactChannel,
  setApplicationReviewChannel, getApplicationDestinations, setApplicationDestination, ensureReviewDashboard, finishReviewEntry, getReviewEntry, refreshReviewDashboard, saveReviewEntry } from './application-review-ui.js';


const staffQuestions = [
  ['Daily activity', 'How active are you, and how many hours can you dedicate to the server daily?'],
  ['Why Staff?', 'Why do you want to become a staff member at Spawner Central?'],
  ['Staff experience', 'Do you have any previous staff experience? If so, explain.'],
  ['Scam reports', 'How would you handle a member reporting a scam or a dishonest deal?'],
  ['Staff misconduct', 'What would you do if you caught another staff member breaking server rules?'],
  ['Member conduct', 'How would you handle a member being disrespectful or causing drama?'],
  ['Spawner market knowledge', "How well do you understand Donut SMP's spawner market, prices, and trading?"],
  ['Your contribution', 'Why should we choose you over other applicants, and what can you bring to Spawner Central?'],
];

const builderQuestions = [
  ['Building experience', 'How long have you been building in Minecraft?'],
  ['Build types', 'What types of builds are you best at?'],
  ['Project activity', 'How active can you be with building projects?'],
  ['Build screenshots', 'Can you provide screenshots of your previous builds?'],
  ['Team experience', 'Have you worked with a building team before?'],
  ['Collaboration', 'How well do you work with other builders?'],
  ['Customer feedback', 'How would you handle a customer who is unhappy with your build?'],
  ['Your contribution', 'Why should we choose you as a Spawner Central builder?'],
];
const forms = {
  staff: { label: 'Staff', questions: staffQuestions },
  builder: { label: 'Builder', questions: builderQuestions },
};
const drafts = new Map();
const activeApplications = new Map();
const prefix = 'staff-application';
const applicationTime = 60 * 60 * 1000;
const defaultReviewCategoryId = '1538851786272677909';
const applicationChannelTopicPrefix = 'staff-application:v1;';
const applicationTeamRole = '1542200461569032314';
const applicationConfigPrefix = 'apply-config';
const applicationPanelIconId = JSON.parse(readFileSync(new URL('./ticket-emojis.json', import.meta.url), 'utf8')).center;
const applicationPanelIconUrl = `https://cdn.discordapp.com/emojis/${applicationPanelIconId}.png`;
const applicationEmojis = JSON.parse(readFileSync(new URL('./application-emojis.json', import.meta.url), 'utf8'));
const decisionChannels = { denied: '1576963656787300442', accepted: '1576963656787300442' };
const pendingDecisions = new Set();
const openingApplicationContacts = new Set();
const closingWindow = 60 * 1000;
const closingChannelName = /^(staff|builder)-(accepted|denied)-(\d{13})-(\d+)$/;
const closingLegacyThreadName = closingChannelName;
let applicationDatabase;

export const applications = new SlashCommandBuilder()
  .setName('applicationpanel')
  .setDescription('Post the staff application panel in this channel.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((option) => option.setName('review_channel')
    .setDescription('Staff channel whose category will hold application channels')
    .addChannelTypes(ChannelType.GuildText));

export const configureApply = new SlashCommandBuilder()
  .setName('configureapply')
  .setDescription('Configure application questions and role access.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

const applicationTeamOption = (option) => option.setName('team')
  .setDescription('Application button to hide or unhide')
  .setRequired(true)
  .addChoices(
    { name: 'Staff', value: 'staff' },
    { name: 'Builder', value: 'builder' },
  );

export const hideApplication = new SlashCommandBuilder()
  .setName('hideapply')
  .setDescription('Hide an application button from the application panel.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption(applicationTeamOption);

export const unhideApplication = new SlashCommandBuilder()
  .setName('unhide')
  .setDescription('Restore a hidden application button.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption(applicationTeamOption);

function applicationDb() {
  if (!applicationDatabase) {
    applicationDatabase = new DatabaseSync(fileURLToPath(new URL('./applications.sqlite', import.meta.url)));
    applicationDatabase.exec(`CREATE TABLE IF NOT EXISTS application_hidden_teams (
      guild_id TEXT NOT NULL,
      team TEXT NOT NULL CHECK (team IN ('staff', 'builder')),
      PRIMARY KEY (guild_id, team)
    );
    CREATE TABLE IF NOT EXISTS application_panels (
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      review_channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS application_questions (
      guild_id TEXT NOT NULL,
      team TEXT NOT NULL CHECK (team IN ('staff', 'builder')),
      position INTEGER NOT NULL,
      label TEXT NOT NULL,
      question TEXT NOT NULL,
      PRIMARY KEY (guild_id, team, position)
    );
    CREATE TABLE IF NOT EXISTS application_blacklist_roles (
      guild_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS application_required_roles (
      guild_id TEXT NOT NULL,
      team TEXT NOT NULL CHECK (team IN ('staff', 'builder')),
      role_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, team)
    );`);
  }
  return applicationDatabase;
}

function getApplicationQuestions(guildId, team) {
  if (!Object.hasOwn(forms, team)) return [];
  const saved = applicationDb().prepare(`SELECT label, question FROM application_questions
    WHERE guild_id = ? AND team = ? ORDER BY position`).all(guildId, team);
  return saved.length ? saved.map(({ label, question }) => [label, question]) : forms[team].questions.map((item) => [...item]);
}

function saveApplicationQuestions(guildId, team, questions) {
  const database = applicationDb();
  database.prepare('DELETE FROM application_questions WHERE guild_id = ? AND team = ?').run(guildId, team);
  const insert = database.prepare(`INSERT INTO application_questions (guild_id, team, position, label, question)
    VALUES (?, ?, ?, ?, ?)`);
  questions.forEach(([label, question], position) => insert.run(guildId, team, position, label, question));
}

export function resetStaffApplicationQuestions(guildId) {
  const database = applicationDb();
  database.exec('BEGIN IMMEDIATE');
  try {
    saveApplicationQuestions(guildId, 'staff', staffQuestions);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return getApplicationQuestions(guildId, 'staff').length;
}

export function resetBuilderApplicationQuestions(guildId) {
  const database = applicationDb();
  database.exec('BEGIN IMMEDIATE');
  try {
    saveApplicationQuestions(guildId, 'builder', builderQuestions);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return getApplicationQuestions(guildId, 'builder').length;
}

function getApplicationBlacklistRoles(guildId) {
  return applicationDb().prepare('SELECT role_id FROM application_blacklist_roles WHERE guild_id = ? ORDER BY role_id')
    .all(guildId).map(({ role_id: roleId }) => roleId);
}

function setApplicationBlacklistRoles(guildId, roleIds) {
  const database = applicationDb();
  database.prepare('DELETE FROM application_blacklist_roles WHERE guild_id = ?').run(guildId);
  const insert = database.prepare('INSERT OR IGNORE INTO application_blacklist_roles (guild_id, role_id) VALUES (?, ?)');
  for (const roleId of [...new Set(roleIds)].slice(0, 25)) insert.run(guildId, roleId);
}

function getApplicationRequiredRole(guildId, team) {
  return applicationDb().prepare('SELECT role_id FROM application_required_roles WHERE guild_id = ? AND team = ?')
    .get(guildId, team)?.role_id ?? null;
}

function setApplicationRequiredRole(guildId, team, roleId) {
  if (roleId) {
    applicationDb().prepare(`INSERT INTO application_required_roles (guild_id, team, role_id) VALUES (?, ?, ?)
      ON CONFLICT(guild_id, team) DO UPDATE SET role_id = excluded.role_id`).run(guildId, team, roleId);
  } else {
    applicationDb().prepare('DELETE FROM application_required_roles WHERE guild_id = ? AND team = ?').run(guildId, team);
  }
}

function applicationEligibilityMessage(guildId, team, roleIds) {
  if (getApplicationBlacklistRoles(guildId).some((roleId) => roleIds.has(roleId))) {
    return 'You cannot apply because you have a role that is blocked from applications.';
  }
  const requiredRole = getApplicationRequiredRole(guildId, team);
  if (requiredRole && !roleIds.has(requiredRole)) {
    return `You need <@&${requiredRole}> to apply for ${forms[team].label}.`;
  }
  return null;
}

async function checkApplicationEligibility(guild, userId, team) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { member: null, message: 'I could not verify your server roles. Please start the application again from the server.' };
  return {
    member,
    message: applicationEligibilityMessage(guild.id, team, new Set(member.roles.cache.keys())),
  };
}

function hiddenApplicationTeams(guildId) {
  if (!guildId) return new Set();
  return new Set(applicationDb().prepare('SELECT team FROM application_hidden_teams WHERE guild_id = ?')
    .all(guildId).map(({ team }) => team));
}

function isApplicationHidden(guildId, team) {
  return hiddenApplicationTeams(guildId).has(team);
}

function setApplicationHidden(guildId, team, hidden) {
  if (!Object.hasOwn(forms, team)) return false;
  if (hidden) {
    applicationDb().prepare('INSERT OR IGNORE INTO application_hidden_teams (guild_id, team) VALUES (?, ?)')
      .run(guildId, team);
  } else {
    applicationDb().prepare('DELETE FROM application_hidden_teams WHERE guild_id = ? AND team = ?')
      .run(guildId, team);
  }
  return true;
}

export function rememberApplicationPanel(message, guildId, reviewChannelId = null) {
  if (!message?.id || !message.channelId || !guildId) return false;
  const startButton = message.components.flatMap((row) => row.components ?? [])
    .find((component) => component.customId?.startsWith(`${prefix}:start:`));
  const parsedReviewId = startButton?.customId.split(':')[2] ?? reviewChannelId ?? 'preview';
  applicationDb().prepare(`INSERT INTO application_panels (guild_id, channel_id, message_id, review_channel_id)
    VALUES (?, ?, ?, ?) ON CONFLICT(guild_id, message_id) DO UPDATE SET
    channel_id = excluded.channel_id, review_channel_id = excluded.review_channel_id`)
    .run(guildId, message.channelId, message.id, parsedReviewId);
  return true;
}

export async function refreshApplicationPanels(client, guildId) {
  const panels = applicationDb().prepare(`SELECT channel_id, message_id, review_channel_id
    FROM application_panels WHERE guild_id = ?`).all(guildId);
  const hidden = hiddenApplicationTeams(guildId);
  let updated = 0;
  let unavailable = 0;
  await Promise.all(panels.map(async (panel) => {
    try {
      const channel = client.channels.cache.get(panel.channel_id) ?? await client.channels.fetch(panel.channel_id);
      const message = await channel.messages.fetch(panel.message_id);
      const payload = applicationPanel(panel.review_channel_id, guildId);
      await client.rest.patch(Routes.channelMessage(message.channelId, message.id), {
        body: {
          components: payload.components.map((component) => component.toJSON()),
          flags: payload.flags,
          allowed_mentions: { parse: [] },
        },
      });
      updated += 1;
    } catch (error) {
      if (error.code === 10003 || error.code === 10008) {
        applicationDb().prepare('DELETE FROM application_panels WHERE guild_id = ? AND message_id = ?')
          .run(guildId, panel.message_id);
      }
      unavailable += 1;
      console.error(`Could not update application panel ${panel.message_id}.`, error.code ?? error.message ?? '');
    }
  }));
  return { updated, unavailable };
}

export async function handleApplicationVisibilityCommand(interaction) {
  const isHide = interaction.commandName === hideApplication.name;
  const isUnhide = interaction.commandName === unhideApplication.name;
  if (!isHide && !isUnhide) return false;
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need Manage Server permission to change application buttons.', flags: MessageFlags.Ephemeral });
    return true;
  }

  const team = interaction.options.getString('team', true);
  if (!Object.hasOwn(forms, team)) {
    await interaction.reply({ content: 'Choose Staff or Builder.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const wasHidden = isApplicationHidden(interaction.guildId, team);
    setApplicationHidden(interaction.guildId, team, isHide);
    const { updated, unavailable } = await refreshApplicationPanels(interaction.client, interaction.guildId);
    const label = forms[team].label;
    const action = isHide ? 'hidden' : 'visible';
    const already = (isHide && wasHidden) || (isUnhide && !wasHidden);
    const status = already ? `${label} applications were already ${action}.` : `${label} applications are now ${action}.`;
    await interaction.editReply(`${status} Updated ${updated} existing panel${updated === 1 ? '' : 's'}; ${unavailable} could not be updated. New panels will use this setting.`);
  } catch (error) {
    console.error('Could not update application panel visibility.', error.code ?? error.message ?? '');
    await interaction.editReply('I could not update the application panels. Check the bot’s channel permissions and try again.');
  }
  return true;
}

function cancelButton(id, draft) {
  return new ButtonBuilder().setCustomId(`${prefix}:cancel:${id}:${draft.team}:${draft.guildId}`)
    .setLabel('Cancel application').setStyle(ButtonStyle.Danger);
}

export function canCreateApplicationChannels(category) {
  return category?.type === ChannelType.GuildCategory &&
    category.permissionsFor(category.client.user)?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageChannels,
    ]);
}

function canUseDecisionChannel(channel) {
  return channel?.type === ChannelType.GuildText &&
    !channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) &&
    channel.permissionsFor(channel.client.user)?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.AttachFiles,
    ]);
}

async function applicationLogChannel(guild) {
  if (isApplicationLogDisabled(guild.id)) return null;
  const id = getApplicationDestinations(guild.id).log_channel_id ?? decisionChannels.accepted;
  const channel = await guild.channels.fetch(id).catch(() => null);
  return canUseDecisionChannel(channel) ? channel : null;
}

async function logApplicationEvent(guild, content) {
  try {
    const channel = await applicationLogChannel(guild);
    if (channel) await channel.send({ content, allowedMentions: { parse: [] } });
  } catch (error) { console.warn('Could not log application event.', error.code ?? error.message); }
}

export async function postApplicationPanel(interaction) {
  const review = interaction.options.getChannel('review_channel');
  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'You need Manage Server permission to post the application panel.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (review && !canUseApplicationReviewChannel(review)) {
    await interaction.reply({
      content: 'Choose a private staff text channel where I can view, send and read messages.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (review) setApplicationReviewChannel(interaction.guildId, review.id);
  const reviewCategoryId = getApplicationReviewChannel(interaction.guildId);
  if (!reviewCategoryId) {
    await interaction.reply({
      content: 'Select a private review channel in `/configureapply` first.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply(applicationPanel(reviewCategoryId, interaction.guildId));
  await interaction.fetchReply().then((message) => {
    rememberApplicationPanel(message, interaction.guildId, reviewCategoryId);
  }).catch((error) => {
    console.error('Could not save the application panel message.', error.code ?? error.message ?? '');
  });
}

export async function postApplicationPanelToChannel(channel, guild) {
  const reviewId = getApplicationReviewChannel(guild.id);
  const review = reviewId && await guild.channels.fetch(reviewId).catch(() => null);
  if (!review || !canUseApplicationReviewChannel(review)) {
    throw new Error('Choose a private review channel in /configureapply first.');
  }
  const message = await channel.send(applicationPanel(reviewId, guild.id));
  rememberApplicationPanel(message, guild.id, reviewId);
}

function applicationPanelComponents(reviewId, hidden = new Set()) {
  const buttons = [];
  if (!hidden.has('staff')) {
    buttons.push(new ButtonBuilder().setLabel('Staff Application').setEmoji('🛡️').setStyle(ButtonStyle.Secondary)
      .setCustomId(`${prefix}:start:${reviewId ?? 'preview'}:staff`));
  }
  if (!hidden.has('builder')) {
    const builderEmoji = applicationEmojis.builder_hammer
      ? { id: applicationEmojis.builder_hammer, name: 'builder_hammer' }
      : '🔨';
    buttons.push(new ButtonBuilder().setLabel('Builder Application').setEmoji(builderEmoji).setStyle(ButtonStyle.Secondary)
      .setCustomId(`${prefix}:start:${reviewId ?? 'preview'}:builder`));
  }
  return buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [];
}

function applicationConfigContainer(guild, ownerId, notice = '') {
  const teams = ['staff', 'builder'];
  const hidden = hiddenApplicationTeams(guild.id);
  const questions = Object.fromEntries(teams.map((team) => [team, getApplicationQuestions(guild.id, team)]));
  const blacklist = getApplicationBlacklistRoles(guild.id);
  const reviewChannelId = getApplicationReviewChannel(guild.id);
  const destinations = getApplicationDestinations(guild.id);
  const displayQuestionList = (team) => questions[team].map(([label, question], index) =>
    `${index + 1}. ${question.slice(0, 100)}${question.length > 100 ? '…' : ''}`,
  ).join('\n');
  const requiredText = (team) => {
    const roleId = getApplicationRequiredRole(guild.id, team);
    return roleId ? `<@&${roleId}>` : '*None*';
  };
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      '## Application Configuration',
      notice ? `**${notice}**` : 'Manage questions, button visibility, and role access for both application types.',
    ].join('\n')))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Review channel:** ' +
      (reviewChannelId ? `<#${reviewChannelId}>` : '*Not set*')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
      .setCustomId(`${applicationConfigPrefix}:review:${ownerId}`)
      .setPlaceholder('Select private application review channel')
      .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)
      .setDefaultChannels(...(reviewChannelId && guild.channels.cache.has(reviewChannelId) ? [reviewChannelId] : []))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**Builder ticket category:** ' + (destinations.category_id ? `<#${destinations.category_id}>` : '*Default*')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
      .setCustomId(`${applicationConfigPrefix}:category:${ownerId}`).setPlaceholder('Select application ticket category')
      .setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1)
      .setDefaultChannels(...(destinations.category_id && guild.channels.cache.has(destinations.category_id) ? [destinations.category_id] : []))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**Staff ticket category:** ' + (destinations.staff_category_id ? `<#${destinations.staff_category_id}>` : '*Uses builder category*')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
      .setCustomId(`${applicationConfigPrefix}:staff-category:${ownerId}`).setPlaceholder('Select staff ticket category')
      .setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1)
      .setDefaultChannels(...(destinations.staff_category_id && guild.channels.cache.has(destinations.staff_category_id) ? [destinations.staff_category_id] : []))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '**Application logs:** ' + (destinations.log_channel_id ? `<#${destinations.log_channel_id}>` : '*Not set*') +
      ' · Change in `/configurelogs`.'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `### Staff questions · ${questions.staff.length}/15`,
      displayQuestionList('staff') || '*No questions set*',
      '',
      `**Staff Apply:** ${hidden.has('staff') ? 'Hidden' : 'Visible'} · **Required role:** ${requiredText('staff')}`,
    ].join('\n'))).setButtonAccessory(new ButtonBuilder()
      .setCustomId(`${applicationConfigPrefix}:toggle:staff:${ownerId}`)
      .setLabel(hidden.has('staff') ? 'Show Staff Apply' : 'Hide Staff Apply')
      .setStyle(hidden.has('staff') ? ButtonStyle.Success : ButtonStyle.Secondary)))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${applicationConfigPrefix}:add:staff:${ownerId}`).setLabel('Staff add question').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${applicationConfigPrefix}:remove:staff:${ownerId}`).setLabel('Staff remove question').setStyle(ButtonStyle.Secondary),
    ))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `### Builder questions · ${questions.builder.length}/15`,
      displayQuestionList('builder') || '*No questions set*',
      '',
      `**Builder Apply:** ${hidden.has('builder') ? 'Hidden' : 'Visible'} · **Required role:** ${requiredText('builder')}`,
    ].join('\n'))).setButtonAccessory(new ButtonBuilder()
      .setCustomId(`${applicationConfigPrefix}:toggle:builder:${ownerId}`)
      .setLabel(hidden.has('builder') ? 'Show Builder Apply' : 'Hide Builder Apply')
      .setStyle(hidden.has('builder') ? ButtonStyle.Success : ButtonStyle.Secondary)))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${applicationConfigPrefix}:add:builder:${ownerId}`).setLabel('Builder add question').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${applicationConfigPrefix}:remove:builder:${ownerId}`).setLabel('Builder remove question').setStyle(ButtonStyle.Secondary),
    ))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Blocked roles:** ${blacklist.length ? blacklist.map((roleId) => `<@&${roleId}>`).join(', ') : '*None*'}`,
  ));

  const rolePicker = (kind, team = null) => {
    const customId = team
      ? `${applicationConfigPrefix}:required:${team}:${ownerId}`
      : `${applicationConfigPrefix}:blacklist:${ownerId}`;
    const picker = new RoleSelectMenuBuilder().setCustomId(customId)
      .setPlaceholder(team ? `Required role for ${forms[team].label} applications` : 'Roles blocked from all applications')
      .setMinValues(0).setMaxValues(team ? 1 : 25);
    if (team) {
      const currentRole = getApplicationRequiredRole(guild.id, team);
      if (currentRole && guild.roles.cache.has(currentRole)) picker.setDefaultRoles(currentRole);
    } else {
      const currentRoles = blacklist.filter((roleId) => guild.roles.cache.has(roleId)).slice(0, 25);
      if (currentRoles.length) picker.setDefaultRoles(currentRoles);
    }
    return picker;
  };
  for (const [kind, team] of [['blacklist', null], ['required', 'staff'], ['required', 'builder']]) {
    if (team) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**${forms[team].label} required role:** ${requiredText(team)}`));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(rolePicker(kind, team)));
  }
  return container;
}

function applicationConfigPanel(guild, ownerId, notice = '') {
  return {
    components: [applicationConfigContainer(guild, ownerId, notice)],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

export async function handleApplicationConfigInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === configureApply.name) {
    if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server permission to configure applications.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply(applicationConfigPanel(interaction.guild, interaction.user.id));
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith(`${applicationConfigPrefix}:`)) {
    const [, action, team, ownerId] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== ownerId || !Object.hasOwn(forms, team)) {
      await interaction.reply({ content: 'This application configuration panel is no longer available to you.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const questions = getApplicationQuestions(interaction.guildId, team);
    let notice;
    if (action === 'add') {
      if (questions.length >= 15) {
        notice = `${forms[team].label} already has the maximum of 15 questions.`;
      } else {
        const question = interaction.fields.getTextInputValue('question').trim();
        if (!question) notice = 'Question text cannot be empty.';
        else {
          const label = question.length > 50 ? `${question.slice(0, 47).trimEnd()}…` : question;
          questions.push([label, question]);
          saveApplicationQuestions(interaction.guildId, team, questions);
          notice = `Added question ${questions.length} to ${forms[team].label}.`;
        }
      }
    } else if (action === 'remove') {
      const questionNumber = Number(interaction.fields.getTextInputValue('question_number').trim());
      if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > questions.length) {
        notice = `Enter a question number from 1 to ${questions.length}.`;
      } else if (questions.length <= 1) {
        notice = 'Keep at least one question for each application.';
      } else {
        const [removed] = questions.splice(questionNumber - 1, 1);
        saveApplicationQuestions(interaction.guildId, team, questions);
        notice = `Removed “${removed[0]}” from ${forms[team].label}.`;
      }
    } else {
      await interaction.reply({ content: 'That application configuration action is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply(applicationConfigPanel(interaction.guild, ownerId, notice));
    return true;
  }

  if (!interaction.customId?.startsWith(`${applicationConfigPrefix}:`)) return false;
  const parts = interaction.customId.split(':');
  const [, action, teamOrOwner, ownerIdOrUndefined] = parts;
  const ownerId = ownerIdOrUndefined ?? teamOrOwner;
  if (!interaction.guild || interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the person who opened this configuration panel can use it.', flags: MessageFlags.Ephemeral });
    return true;
  }

  if (interaction.isChannelSelectMenu() && action === 'review') {
    const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
    if (!canUseApplicationReviewChannel(channel)) {
      await interaction.reply({ content: 'Choose a private staff text channel where I can view, send and read messages.',
        flags: MessageFlags.Ephemeral });
      return true;
    }
    setApplicationReviewChannel(interaction.guildId, channel.id);
    await interaction.update({ components: [applicationConfigContainer(interaction.guild, ownerId)], allowedMentions: { parse: [] } });
    return true;
  }
  if (interaction.isChannelSelectMenu() && ['category', 'staff-category', 'logs'].includes(action)) {
    const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
    if (action !== 'logs' ? !canCreateApplicationChannels(channel) : !canUseDecisionChannel(channel)) {
      await interaction.reply({ content: action !== 'logs'
        ? 'Choose a category where I have View Channel and Manage Channels.'
        : 'Choose a private text channel where I can view, send and attach files.', flags: MessageFlags.Ephemeral });
      return true;
    }
    setApplicationDestination(interaction.guildId, action, channel.id);
    await interaction.update({ components: [applicationConfigContainer(interaction.guild, ownerId)], allowedMentions: { parse: [] } });
    return true;
  }

  if (interaction.isButton()) {
    const team = teamOrOwner;
    if (!Object.hasOwn(forms, team)) {
      await interaction.reply({ content: 'That application setting is out of date. Run `/configureapply` again.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (action === 'add' || action === 'remove') {
      const questions = getApplicationQuestions(interaction.guildId, team);
      if (action === 'add' && questions.length >= 15) {
        await interaction.reply(applicationConfigPanel(interaction.guild, ownerId, `${forms[team].label} already has 15 questions.`));
        return true;
      }
      const input = action === 'add'
        ? new TextInputBuilder().setCustomId('question').setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Write the question applicants will answer').setRequired(true).setMaxLength(400)
        : new TextInputBuilder().setCustomId('question_number').setStyle(TextInputStyle.Short)
          .setPlaceholder('For example: 3').setRequired(true).setMaxLength(2);
      const label = new LabelBuilder().setLabel(action === 'add' ? 'New application question' : `Question number (1–${questions.length})`)
        .setTextInputComponent(input);
      await interaction.showModal(new ModalBuilder()
        .setCustomId(`${applicationConfigPrefix}:${action}:${team}:${ownerId}`)
        .setTitle(`${action === 'add' ? 'Add' : 'Remove'} ${forms[team].label} question`)
        .addLabelComponents(label));
      return true;
    }
    if (action === 'toggle') {
      setApplicationHidden(interaction.guildId, team, !isApplicationHidden(interaction.guildId, team));
      const result = await interaction.update({ components: [applicationConfigContainer(interaction.guild, ownerId)],
        allowedMentions: { parse: [] } });
      await refreshApplicationPanels(interaction.client, interaction.guildId);
      return Boolean(result);
    }
    return true;
  }

  if (interaction.isRoleSelectMenu()) {
    const selectedTeam = action === 'required' ? teamOrOwner : null;
    if (action === 'blacklist') {
      setApplicationBlacklistRoles(interaction.guildId, interaction.values);
    } else if (action === 'required' && Object.hasOwn(forms, selectedTeam)) {
      setApplicationRequiredRole(interaction.guildId, selectedTeam, interaction.values[0] ?? null);
    } else {
      await interaction.reply({ content: 'That application role setting is no longer available.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.update({ components: [applicationConfigContainer(interaction.guild, ownerId)],
      allowedMentions: { parse: [] } });
    return true;
  }
  return false;
}

export function applicationPanel(reviewId, guildId = null) {
  const container = new ContainerBuilder().setAccentColor(0xd4af37)
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('# Spawner Central Applications\nApply for **Staff** here. The application questions will be sent to your DMs.'),
      )
      .setThumbnailAccessory(new ThumbnailBuilder()
        .setURL(applicationPanelIconUrl)
        .setDescription('Application clipboard')))
    .addSeparatorComponents(new SeparatorBuilder()
      .setSpacing(SeparatorSpacingSize.Small)
      .setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      '### Rules Before Applying',
      '• Do not ask staff to check or rush your application (instant denial).',
      '• Give detailed, honest answers—one-sentence responses will be rejected.',
      '• If accepted, you will undergo a trial phase where your activity and judgment are strictly monitored.',
    ].join('\n')))
    .addSeparatorComponents(new SeparatorBuilder()
      .setSpacing(SeparatorSpacingSize.Small)
      .setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      '### Requirements',
      '• Must be 14+ with a working understanding of Discord moderation.',
      '• 2FA (Two-Factor Authentication) must be enabled on your account.',
      '• Consistent weekly activity—this is not a role for status or ego.',
      '• Zero tolerance for bias, drama, or leaking internal staff information.',
    ].join('\n')))
    .addSeparatorComponents(new SeparatorBuilder()
      .setSpacing(SeparatorSpacingSize.Small)
      .setDivider(false))
    .addActionRowComponents(...applicationPanelComponents(reviewId, hiddenApplicationTeams(guildId)));
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function questionPanel(id, draft, index) {
  const { label } = forms[draft.team];
  const questions = draft.questions ?? getApplicationQuestions(draft.guildId, draft.team);
  const embed = new EmbedBuilder().setColor(0xd4af37)
    .setTitle(`${label} Application · Question ${index + 1} of ${questions.length}`)
    .setDescription(questions[index][1])
    .addFields({ name: 'Time left', value: `Application expires <t:${Math.floor(draft.deadline / 1000)}:R>` })
    .setFooter({ text: 'Reply in this DM to answer.' });
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(cancelButton(id, draft))] };
}

function finishApplication(id, draft) {
  drafts.delete(id);
  clearTimeout(draft.timer);
  if (activeApplications.get(draft.userId) === id) activeApplications.delete(draft.userId);
}

function submissionEmbed(interaction, draft, id, questions, label, joinedAt) {
  const applicant = interaction.user;
  const headings = questions.map(([, question], index) => `**${index + 1}\\. ${question}**\n`);
  const separator = '\n\n';
  const note = '\n\n*Long answers are shown in full in the attached transcript.*';
  const fixedLength = headings.reduce((length, heading) => length + heading.length, 0) +
    (headings.length - 1) * separator.length;
  const totalLength = fixedLength + draft.answers.reduce((length, answer) => length + answer.length, 0);
  const needsExcerpt = totalLength > 4096;
  const budget = Math.floor((4096 - fixedLength - note.length) / headings.length);
  const description = headings.map((heading, index) => {
    const answer = draft.answers[index];
    const excerpt = needsExcerpt && answer.length > budget
      ? `${answer.slice(0, budget - 1).trimEnd()}…`
      : answer;
    return heading + excerpt;
  }).join(separator);

  const submitted = Math.floor(Date.now() / 1000);
  const elapsed = Math.floor((Date.now() - (draft.deadline - applicationTime)) / 1000);
  const stats = [
    `User ID: \`${applicant.id}\``,
    `Username: \`${applicant.username}\``,
    `User: <@${applicant.id}>`,
    `Duration: \`${elapsed}s\``,
    `Server messages (tracked): \`${getMessageCount(draft.guildId, applicant.id).toLocaleString('en-US')}\``,
    ...(joinedAt ? [`Joined server: <t:${Math.floor(joinedAt / 1000)}:R>`] : []),
    `Submitted: <t:${submitted}:R>`,
  ];

  return new EmbedBuilder().setColor(0xd4af37)
    .setTitle(`${applicant.displayName}’s ${label} Application Submitted`)
    .setThumbnail(applicant.displayAvatarURL())
    .setDescription(description + (needsExcerpt ? note : ''))
    .addFields({ name: 'Submission stats', value: stats.join('\n') })
    .setFooter({ text: `Submission ID: ${id}` });
}

export async function handleApplication(interaction) {
  const [namespace, step, key, team = 'staff', sourceGuildId] = interaction.customId.split(':');
  if (namespace !== prefix) return;
  if (step === 'review' && interaction.guild) {
    await reviewApplication(interaction, key, team, sourceGuildId);
    return;
  }
  if (!interaction.isButton()) return;
  if (!Object.hasOwn(forms, team)) return;
  const { label } = forms[team];

  if (step === 'start' && interaction.isButton() && interaction.guild) {
    await interaction.reply({ content: 'Starting your application…', flags: MessageFlags.Ephemeral });
    if (isApplicationHidden(interaction.guildId, team)) {
      await interaction.editReply(`${label} applications are currently closed.`);
      return;
    }
    const eligibility = await checkApplicationEligibility(interaction.guild, interaction.user.id, team);
    if (eligibility.message) {
      await interaction.editReply({ content: eligibility.message, allowedMentions: { parse: [] } });
      return;
    }
    const reviewId = key === 'preview' ? defaultReviewCategoryId : key;
    const configuredReview = getApplicationReviewChannel(interaction.guildId);
    if (!configuredReview) {
      await interaction.editReply('Applications are currently closed.');
      return;
    }

    const applicationId = interaction.id;
    const guildId = interaction.guildId;
    const draft = { userId: interaction.user.id, guildId, reviewId, team };
    const controls = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}:open:${applicationId}:${team}:${guildId}`)
        .setLabel('Start application').setStyle(ButtonStyle.Success),
      cancelButton(applicationId, draft),
    );
    let dm;
    try {
      drafts.set(applicationId, draft);
      draft.timer = setTimeout(() => finishApplication(applicationId, draft), 24 * applicationTime).unref();
      dm = await interaction.user.send({
        embeds: [new EmbedBuilder().setTitle(`Apply for ${label}`).setColor(0xd4af37)
          .setDescription('Are you sure you want to apply? Once you start the application I will send you a series of questions. You will have 1 hour to complete the application. If you do not complete the application in time, you will have to restart. If you wish to stop the application feel free to click the cancel button at any time.\n\n**Your answers are private and won’t be posted publicly.**')],
        components: [controls],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      finishApplication(applicationId, draft);
      if (error.code !== 50007) console.error('Could not send the application DM.', error.code ?? '');
      await interaction.editReply('I couldn’t DM you. Allow direct messages from this server, then try again.');
      return;
    }

    const confirmation = new EmbedBuilder().setTitle('Application started').setColor(0xd4af37)
      .setDescription('Application has been started in your direct messages!');
    const jump = new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setLabel('Jump to application').setStyle(ButtonStyle.Link)
      .setURL(`https://discord.com/channels/@me/${dm.channelId}/${dm.id}`));
    await interaction.editReply({ embeds: [confirmation], components: [jump] });
    return;
  }

  if (interaction.guildId || !sourceGuildId) return;
  const guild = interaction.client.guilds.cache.get(sourceGuildId);
  if (!guild) {
    await interaction.reply({ content: 'This application is no longer available.' });
    return;
  }

  const draft = drafts.get(key);
  if (!draft || draft.userId !== interaction.user.id || draft.guildId !== guild.id || draft.team !== team ||
      (draft.deadline && Date.now() >= draft.deadline)) {
    await interaction.reply('This application session expired. Click Apply in the server to start again.');
    return;
  }

  if (step === 'open') {
    if (isApplicationHidden(guild.id, team)) {
      finishApplication(key, draft);
      await interaction.reply(`${forms[team].label} applications are currently closed.`);
      return;
    }
    const eligibility = await checkApplicationEligibility(guild, draft.userId, team);
    if (eligibility.message) {
      finishApplication(key, draft);
      await interaction.reply({ content: eligibility.message, allowedMentions: { parse: [] } });
      return;
    }
  }

  if (step === 'cancel') {
    if (draft.submitting) {
      await interaction.reply('Your application is already being submitted.');
      return;
    }

    finishApplication(key, draft);
    await interaction.update({ components: [] });
    await interaction.followUp('Application canceled.');
    return;
  }

  if (step === 'submit') {
    await submitApplication(interaction, guild, key, draft);
    return;
  }

  if (step !== 'open') return;
  if (activeApplications.has(draft.userId)) {
    await interaction.reply('You already have an application in progress. Reply to its latest question or cancel it first.');
    return;
  }

  draft.deadline = Date.now() + applicationTime;
  draft.answers = [];
  draft.questions = getApplicationQuestions(guild.id, team);
  activeApplications.set(draft.userId, key);
  clearTimeout(draft.timer);
  draft.timer = setTimeout(() => finishApplication(key, draft), applicationTime).unref();

  try {
    await interaction.reply(questionPanel(key, draft, 0));
  } catch (error) {
    finishApplication(key, draft);
    throw error;
  }
}

export async function handleApplicationAnswer(message) {
  if (message.guildId || message.author?.bot) return;

  const id = activeApplications.get(message.author?.id);
  const draft = drafts.get(id);
  const answer = message.content?.trim();
  if (!draft || !answer || draft.processing || Date.now() >= draft.deadline) return;

  const { label } = forms[draft.team];
  const questions = draft.questions ?? getApplicationQuestions(draft.guildId, draft.team);
  const index = draft.answers.length;
  if (index >= questions.length) return;
  draft.processing = true;
  try {
    const [questionLabel, questionText] = questions[index];
    const asksAge = /^age$/i.test(questionLabel) || /how old are you/i.test(questionText);
    if (asksAge && !/^\d{1,3}$/.test(answer)) {
      await message.channel.send('Please enter your age as a whole number.');
      return;
    }
    if (asksAge && Number(answer) < 14) {
      finishApplication(id, draft);
      await message.channel.send('Applicants must be 14 or older. This application has ended.');
      return;
    }

    if (index + 1 < questions.length) {
      await message.channel.send(questionPanel(id, draft, index + 1));
      draft.answers.push(answer);
      return;
    }

    const confirmation = new EmbedBuilder().setColor(0xd4af37)
      .setTitle(`${label} application complete`)
      .setDescription(`You’ve finished your application for the ${label === 'Staff' ? 'staff' : 'builder'} team! Press \`Submit application\` to send your answers privately to our senior staff team for review. Press \`Cancel\` to discard your application without sending it.`);
    const controls = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}:submit:${id}:${draft.team}:${draft.guildId}`)
        .setLabel('Submit application').setStyle(ButtonStyle.Success),
      cancelButton(id, draft).setLabel('Cancel'),
    );
    draft.answers.push(answer);
    try {
      await message.channel.send({ embeds: [confirmation], components: [controls] });
    } catch (error) {
      draft.answers.pop();
      throw error;
    }
  } catch (error) {
    if (drafts.get(id) === draft) await message.channel.send('Something went wrong. Please resend your last answer to retry.').catch(() => {});
    throw error;
  } finally {
    draft.processing = false;
  }
}

async function submitApplication(interaction, guild, id, draft) {
  const { label } = forms[draft.team];
  const questions = draft.questions ?? getApplicationQuestions(draft.guildId, draft.team);
  if (draft.answers?.length !== questions.length || draft.submitting) {
    await interaction.reply('Your application is incomplete or is already being submitted.');
    return;
  }
  draft.submitting = true;
  try {
    await interaction.reply({ content: 'Submitting your application…', flags: MessageFlags.Ephemeral });
    const eligibility = await checkApplicationEligibility(guild, draft.userId, draft.team);
    if (eligibility.message) {
      finishApplication(id, draft);
      await interaction.editReply({ content: eligibility.message, allowedMentions: { parse: [] } });
      return;
    }
    const reviewId = getApplicationReviewChannel(guild.id);
    const reviewChannel = reviewId ? await guild.channels.fetch(reviewId, { force: true }).catch(() => null) : null;
    if (drafts.get(id) !== draft || Date.now() >= draft.deadline) {
      await interaction.editReply('This application session expired. Click Apply in the server to start again.');
      return;
    }
    if (!canUseApplicationReviewChannel(reviewChannel)) {
      await interaction.editReply('Staff review is currently unavailable. You can press Submit application again to retry.');
      return;
    }
    const submission = questions.map(([, question], position) =>
      `${position + 1}. ${question}\n${draft.answers[position]}`,
    ).join('\n\n');
    const applicant = await guild.members.fetch(draft.userId).catch(() => null);
    if (drafts.get(id) !== draft || Date.now() >= draft.deadline) {
      await interaction.editReply('This application session expired. Click Apply in the server to start again.');
      return;
    }
    let summary;
    try {
      const embed = submissionEmbed(interaction, draft, id, questions, label, applicant?.joinedTimestamp);
      summary = await reviewChannel.send({
        ...applicationSummary(id, draft.team, draft.userId, Date.now()),
        files: embed.data.description.endsWith('attached transcript.*') || submission.length > 3000
          ? [{ attachment: Buffer.from(submission), name: `${draft.team}-application-${id}.txt` }] : [],
      });
      saveReviewEntry({ id, guildId: guild.id, channelId: reviewChannel.id, applicantId: draft.userId,
        team: draft.team, questions, answers: draft.answers, embed: embed.toJSON(), summaryId: summary.id, direct: true });
    } catch (error) {
      if (summary) await summary.delete().catch(() => {});
      throw error;
    }
    await logApplicationEvent(guild, `**${label} application submitted**\nApplicant: <@${draft.userId}>\n${summary.url}`);
    await refreshReviewDashboard(guild.client, guild.id);
    finishApplication(id, draft);
    await interaction.message.edit({ components: [] }).catch(() => {});
    await interaction.editReply('Your application was sent to the staff review channel. Keep your DMs open in case staff need to contact you.');
  } catch (error) {
    console.error('Could not submit application.', error.code ?? '');
    if (interaction.replied) {
      await interaction.editReply('Something went wrong. Press Submit application to retry.').catch(() => {});
    }
    throw error;
  } finally {
    draft.submitting = false;
  }
}

export function isCompletedReviewCard(message, botId) {
  if (message.author?.id !== botId || message.components?.length !== 1) return false;
  const [panel] = message.components;
  if (panel.type !== 17 || panel.components?.length !== 1) return false;
  const [text] = panel.components;
  return text.type === 10 && /^### [^\n]+ (Staff|Builder|Loa) application\n<@\d+> · (Accepted|Denied) by <@\d+>$/.test(text.content);
}

async function clearCompletedReviews(guild) {
  const id = getApplicationReviewChannel(guild.id);
  if (!id) return;
  const channel = await guild.channels.fetch(id);
  if (!channel?.isTextBased()) return;
  let before;
  do {
    const messages = await channel.messages.fetch({ limit: 100, before, cache: false });
    before = messages.size === 100 ? messages.last().id : null;
    for (const message of messages.values()) {
      if (isCompletedReviewCard(message, guild.client.user.id)) {
        await message.delete().catch(error => {
          if (error.code !== 10008) console.warn('Review card removal failed', error.code);
        });
      }
    }
  } while (before);
}

export async function recoverApplicationReviewQueue(guild) {
  void clearCompletedReviews(guild).catch(error => console.warn('Review cleanup failed', error.code));
  const channels = await guild.channels.fetch();
  for (const channel of channels.values()) {
    if (channel?.type !== ChannelType.GuildText || !channel.topic?.startsWith(applicationChannelTopicPrefix) ||
        closingChannelName.test(channel.name)) continue;
    const info = Object.fromEntries(channel.topic.slice(applicationChannelTopicPrefix.length).split(';').map(part => part.split('=')));
    if (!Object.hasOwn(forms, info.team) || !info.submission || !info.applicant || getReviewEntry(info.submission)) continue;
    try {
      const messages = await channel.messages.fetch({ limit: 100 });
      const original = messages.find(message => message.author.id === guild.client.user.id &&
        message.embeds.some(embed => embed.fields.some(field => field.name === 'Submission stats')));
      const embed = original?.embeds.find(item => item.fields.some(field => field.name === 'Submission stats'));
      if (!embed) continue;
      const description = embed.description ?? '';
      const headings = [...description.matchAll(/\*\*\d+\\?\.\s+([^\n]*?)\*\*\n/g)];
      const questions = headings.map(match => [match[1], match[1]]);
      const answers = headings.map((match, index) => description.slice(match.index + match[0].length,
        headings[index + 1]?.index ?? description.length).trim());
      const summary = await channel.send(applicationSummary(info.submission, info.team, info.applicant, original.createdTimestamp));
      saveReviewEntry({ id: info.submission, guildId: guild.id, channelId: channel.id, applicantId: info.applicant,
        team: info.team, questions, answers, embed: embed.toJSON(), summaryId: original.id });
      await original.edit({ components: [] }).catch(() => {});
      await ensureReviewDashboard(guild, channel.parentId);
      console.log('Added pending application to review queue.', info.submission);
    } catch (error) { console.warn('Could not recover pending application.', channel.id, error.code ?? error.message); }
  }
}

function reviewControls(team) {
  const control = (label, action, style) => new ButtonBuilder().setLabel(label).setStyle(style)
    .setCustomId(`${prefix}:review:${action}:${team}`);
  return [
    new ActionRowBuilder().addComponents(
      control('Accept', 'accepted', ButtonStyle.Success),
      control('Accept with reason', 'accepted-reason', ButtonStyle.Success),
      control('Deny', 'denied', ButtonStyle.Danger),
      control('Deny with reason', 'denied-reason', ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(
      control('Add applicant', 'add', ButtonStyle.Secondary),
      control('Remove applicant', 'remove', ButtonStyle.Secondary),
    ),
  ];
}

function applicationDecisionEmbed(decision, team, reviewerId, reason = '') {
  const accepted = decision === 'accepted';
  const embed = new EmbedBuilder()
    .setColor(0xd4af37)
    .setTitle(accepted ? 'Application accepted' : 'Application denied')
    .setDescription(`Your application for \`${forms[team].label} Application\` has been ${accepted ? 'accepted' : 'denied'} by <@${reviewerId}>`);

  if (reason) {
    const safeReason = reason.replace(/```/g, 'ˋˋˋ');
    embed.addFields({ name: 'Message from reviewer:', value: `\`\`\`\n${safeReason}\n\`\`\`` });
  }
  return embed;
}

function scheduleClosure(channel, deadline) {
  setTimeout(async () => {
    try {
      if (channel.isThread?.()) {
        await channel.edit({ archived: true, locked: true, reason: 'Application review ended' });
      } else {
        await channel.delete('Application review ended after the decision countdown');
      }
    } catch (error) {
      console.error('Could not close application channel.', error.code ?? '');
      if (error.code !== 10003) scheduleClosure(channel, Date.now() + 60_000);
    }
  }, Math.max(0, deadline - Date.now())).unref();
}

export async function restoreApplicationClosures(client, guildId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return;
  const { threads } = await guild.channels.fetchActiveThreads();
  for (const thread of threads.values()) {
    const match = thread.name.match(closingLegacyThreadName);
    if (match && thread.type === ChannelType.PrivateThread && thread.ownerId === client.user.id) {
      scheduleClosure(thread, Number(match[3]));
    }
  }
  const channels = await guild.channels.fetch();
  for (const channel of channels.values()) {
    if (!channel) continue;
    const match = channel.name.match(closingChannelName);
    if (match && channel.type === ChannelType.GuildText &&
        channel.topic?.startsWith(applicationChannelTopicPrefix)) {
      scheduleClosure(channel, Number(match[3]));
    }
  }
}

export async function openApplicationReviewTicket(guild, entry) {
  if (entry.guild_id !== guild.id || entry.status !== 'pending') return { error: 'This application is no longer pending.' };
  if (openingApplicationContacts.has(entry.id)) return { error: 'This ticket is already being opened.' };
  openingApplicationContacts.add(entry.id);
  try {
    if (entry.contact_channel_id) {
      const existing = await guild.channels.fetch(entry.contact_channel_id).catch(() => null);
      if (existing) return { ticket: existing };
    }
    const destinations = getApplicationDestinations(guild.id);
    const categoryId = (entry.team === 'staff' ? destinations.staff_category_id : null) ?? destinations.category_id ?? defaultReviewCategoryId;
    const category = await guild.channels.fetch(categoryId).catch(() => null);
    const role = await guild.roles.fetch(applicationTeamRole).catch(() => null);
    if (!role || !canCreateApplicationChannels(category)) {
      return { error: 'I need the application team role and Manage Channels in the application category to open a ticket.' };
    }
    const ticket = await guild.channels.create({
      name: `${entry.team}-application-${entry.id}`, type: ChannelType.GuildText, parent: category.id,
      topic: `application-contact:v1;submission=${entry.id};applicant=${entry.applicant_id}`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
        { id: role.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory] },
        { id: entry.applicant_id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory] },
      ],
      reason: 'Application review ticket opened',
    });
    saveApplicationContactChannel(entry.id, ticket.id);
    await ticket.send({ content: `Application discussion for <@${entry.applicant_id}> · ${forms[entry.team].label}\nhttps://discord.com/channels/${guild.id}/${entry.channel_id}/${entry.summary_id}`,
      allowedMentions: { parse: [] } }).catch(() => {});
    await logApplicationEvent(guild, `**Application ticket opened**\nApplicant: <@${entry.applicant_id}>\nTicket: <#${ticket.id}>`);
    return { ticket };
  } finally { openingApplicationContacts.delete(entry.id); }
}

async function reviewDirectApplication(interaction, action, team, entry) {
  if (!isApplicationReviewer(interaction, applicationTeamRole)) {
    await interaction.reply({ content: 'Only application reviewers can use this panel.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!['accepted', 'denied'].includes(action)) return;
  if (interaction.isButton()) {
    const reason = new LabelBuilder().setLabel('Reason (optional)').setTextInputComponent(new TextInputBuilder()
      .setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800));
    await interaction.showModal(new ModalBuilder().setCustomId(`${prefix}:review:${action}:${team}:${entry.id}`)
      .setTitle(action === 'accepted' ? 'Accept application' : 'Deny application').addLabelComponents(reason));
    return;
  }
  if (!interaction.isModalSubmit()) return;
  if (pendingDecisions.has(entry.id)) {
    await interaction.reply({ content: 'This application is already being reviewed.', flags: MessageFlags.Ephemeral });
    return;
  }
  pendingDecisions.add(entry.id);
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const reason = interaction.fields.getTextInputValue('reason').trim();
    const destination = await applicationLogChannel(interaction.guild);
    if (!canUseDecisionChannel(destination)) {
      await interaction.editReply('The decision channel must be private and allow the bot to send messages and attach files.');
      return;
    }
    const source = await interaction.guild.channels.fetch(entry.channel_id);
    const summary = await source.messages.fetch(entry.summary_id);
    const questions = JSON.parse(entry.questions), answers = JSON.parse(entry.answers);
    const transcript = questions.map(([, question], n) => `${n + 1}. ${question}\n${answers[n] ?? ''}`).join('\n\n');
    await destination.send({
      content: `**${forms[team].label} application ${action}**\nApplicant: <@${entry.applicant_id}>\nReviewed by: <@${interaction.user.id}>${reason ? `\nReason: ${reason}` : ''}\nSubmission: ${entry.id}`,
      embeds: [EmbedBuilder.from(JSON.parse(entry.embed_json))],
      files: [{ attachment: Buffer.from(transcript), name: `${team}-application-${entry.id}.txt` }],
      allowedMentions: { parse: [] }, nonce: entry.id, enforceNonce: true,
    });
    finishReviewEntry(entry.id, interaction.user.id, action);
    const removed = summary.author.id === interaction.client.user.id &&
      await summary.delete().then(() => true, error => error.code === 10008);
    await refreshReviewDashboard(interaction.client, interaction.guildId);
    const notified = await interaction.client.users.send(entry.applicant_id, {
      embeds: [applicationDecisionEmbed(action, team, interaction.user.id, reason)], allowedMentions: { parse: [] },
    }).then(() => true, () => false);
    await interaction.editReply(`Application ${action}.${removed ? '' : ' Could not remove the review card.'}${notified ? '' : ' I couldn’t DM the applicant.'}`);
  } catch (error) {
    console.error('Could not complete application decision.', error.code ?? error.message);
    if (interaction.deferred || interaction.replied) await interaction.editReply('Could not finish the decision. Check the decision channel before retrying.').catch(() => {});
  } finally { pendingDecisions.delete(entry.id); }
}

async function reviewApplication(interaction, action, team, entryId = null) {
  const entry = entryId && getReviewEntry(entryId);
  if (entryId && (!entry || entry.guild_id !== interaction.guildId || entry.team !== team || entry.status !== 'pending')) {
    await interaction.reply({ content: 'This application is no longer waiting for review.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (entry?.direct) {
    await reviewDirectApplication(interaction, action, team, entry);
    return;
  }
  const thread = entry ? await interaction.guild.channels.fetch(entry.channel_id).catch(() => null) : interaction.channel;
  const control = entry && thread ? await thread.messages.fetch(entry.summary_id).catch(() => null) : interaction.message;
  const submission = entry ? JSON.parse(entry.embed_json) : control?.embeds[0];
  const stats = submission?.fields?.find((field) => field.name === 'Submission stats');
  const applicantId = entry?.applicant_id ?? stats?.value.match(/^User ID: `(\d+)`/m)?.[1] ??
    control?.content.match(/^\w+ application from <@(\d+)> \(ID \1\)$/)?.[1];
  const roles = interaction.member?.roles;
  const onApplicationTeam = Array.isArray(roles) ? roles.includes(applicationTeamRole) : roles?.cache.has(applicationTeamRole);
  const isApplicationChannel = thread?.type === ChannelType.GuildText &&
    thread.topic?.startsWith(applicationChannelTopicPrefix);
  const isLegacyApplicationThread = thread?.type === ChannelType.PrivateThread &&
    thread.ownerId === interaction.client.user.id &&
    /^(?:staff|builder)-(?:application-\d+|(?:accepted|denied)-\d{13}-\d+)$/i.test(thread.name);
  const hasReviewPermission = onApplicationTeam || interaction.memberPermissions?.has(
    isLegacyApplicationThread ? PermissionFlagsBits.ManageThreads : PermissionFlagsBits.ManageChannels,
  );
  if (!Object.hasOwn(forms, team) || !applicantId || !control || (!isApplicationChannel && !isLegacyApplicationThread) ||
      control.author.id !== interaction.client.user.id || !hasReviewPermission) {
    await interaction.reply({ content: 'You need the application team role or Manage Channels to review this application.', flags: MessageFlags.Ephemeral });
    return;
  }

  const withReason = action.endsWith('-reason');
  const decision = action.replace(/-reason$/, '');
  if (!Object.hasOwn(decisionChannels, decision) && action !== 'add' && action !== 'remove') return;
  if (entry && interaction.isButton() && Object.hasOwn(decisionChannels, decision)) {
    const reason = new LabelBuilder().setLabel('Reason (optional)').setTextInputComponent(new TextInputBuilder()
      .setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800));
    await interaction.showModal(new ModalBuilder().setCustomId(`${prefix}:review:${decision}:${team}:${entry.id}`)
      .setTitle(decision === 'accepted' ? 'Accept application' : 'Deny application').addLabelComponents(reason));
    return;
  }
  if (withReason && interaction.isButton()) {
    const reason = new LabelBuilder().setLabel('Reason').setTextInputComponent(new TextInputBuilder()
      .setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(800));
    await interaction.showModal(new ModalBuilder().setCustomId(`${prefix}:review:${action}:${team}${entryId ? ':' + entryId : ''}`)
      .setTitle(decision === 'accepted' ? 'Accept with reason' : 'Deny with reason').addLabelComponents(reason));
    return;
  }

  if (pendingDecisions.has(thread.id)) {
    await interaction.reply({ content: 'An application action is already in progress.', flags: MessageFlags.Ephemeral });
    return;
  }
  pendingDecisions.add(thread.id);
  try {
    await interaction.reply({ content: 'Updating the application…', flags: MessageFlags.Ephemeral });
    const fresh = await interaction.guild.channels.fetch(thread.id, { force: true });
    if ((fresh.archived || fresh.locked || closingChannelName.test(fresh.name)) && action !== 'remove') {
      await interaction.editReply('This application has already been reviewed.');
      return;
    }

    if (action === 'add') {
      await interaction.guild.members.fetch(applicantId);
      if (isLegacyApplicationThread) {
        if (!fresh.parent?.permissionsFor(applicantId)?.has([
          PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessagesInThreads,
        ])) {
          await interaction.editReply('The applicant needs View Channel and Send Messages in Threads in the parent channel before they can join.');
          return;
        }
        await fresh.members.add(applicantId);
        await interaction.editReply('Applicant added to the private application thread.');
      } else {
        await fresh.permissionOverwrites.edit(applicantId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        });
        await interaction.editReply('Applicant added to the private application channel.');
      }
      return;
    }
    if (action === 'remove') {
      if (isLegacyApplicationThread) {
        await fresh.members.remove(applicantId);
        await interaction.editReply('Applicant removed from the private application thread.');
      } else {
        await fresh.permissionOverwrites.delete(applicantId);
        await interaction.editReply('Applicant removed from the private application channel.');
      }
      return;
    }

    const reason = (withReason || (entry && interaction.isModalSubmit())) ? interaction.fields.getTextInputValue('reason').trim() : '';
    if (withReason && !reason) {
      await interaction.editReply('Enter a reason to record this decision.');
      return;
    }
    const destination = await applicationLogChannel(interaction.guild);
    if (!canUseDecisionChannel(destination)) {
      await interaction.editReply('The decision channel must be private and allow the bot to send messages and attach files.');
      return;
    }

    const answers = control.attachments.first();
    await destination.send({
      content: `**${forms[team].label} application ${decision}**\nApplicant: <@${applicantId}>\nReviewed by: <@${interaction.user.id}>${reason ? `\nReason: ${reason}` : ''}\n${control.url}`,
      embeds: submission ? [EmbedBuilder.from(submission)] : [],
      files: answers ? [{ attachment: answers.url, name: answers.name }] : [],
      allowedMentions: { parse: [] },
      nonce: thread.id,
      enforceNonce: true,
    });
    if (entry) {
      finishReviewEntry(entry.id, interaction.user.id, decision);
      await refreshReviewDashboard(interaction.client, interaction.guildId);
    }
    const deadline = Date.now() + closingWindow;
    await fresh.setName(`${team}-${decision}-${deadline}-${thread.id}`);
    scheduleClosure(fresh, deadline);
    await fresh.send({
      content: `This application ticket will close <t:${Math.floor(deadline / 1000)}:R>.`,
      allowedMentions: { parse: [] },
    }).catch((error) => {
      console.error('Could not post the application closing countdown.', error.code ?? '');
    });
    const notified = await interaction.client.users.send(applicantId, {
      embeds: [applicationDecisionEmbed(decision, team, interaction.user.id, reason)],
      allowedMentions: { parse: [] },
    }).then(() => true, () => false);
    if (!entry) {
      const removeOnly = new ActionRowBuilder().addComponents(reviewControls(team)[1].components[1]);
      await control.edit({ components: [removeOnly] }).catch(() => {});
    }
    await interaction.editReply(`Application ${decision}. This ticket will close <t:${Math.floor(deadline / 1000)}:R>.${notified ? '' : ' I couldn’t DM the applicant.'}`);
  } catch (error) {
    console.error('Could not complete application review action.', error.code ?? '');
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply('Could not finish this action. Check the decision channel before retrying.');
    }
  } finally {
    pendingDecisions.delete(thread.id);
  }
}

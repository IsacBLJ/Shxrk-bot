import { DatabaseSync } from 'node:sqlite';
import {
  ActionRowBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits, RoleSelectMenuBuilder,
  SlashCommandBuilder, StringSelectMenuBuilder,
} from 'discord.js';
import { getTicketLogChannels } from './ticket-points.js';
import { hasBotAdminRole } from './admin-role.js';
import { applySoftban } from './softban.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { recordPunishment } from './member-records.js';

const db = new DatabaseSync('legit.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS legit_settings (guild_id TEXT PRIMARY KEY, action TEXT, role_id TEXT);
  CREATE TABLE IF NOT EXISTS legit_panels (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS legit_votes (message_id TEXT NOT NULL, user_id TEXT NOT NULL, choice TEXT NOT NULL,
    since INTEGER NOT NULL, processed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (message_id, user_id));`);

const delay = 3 * 24 * 60 * 60 * 1000;
const check = '✅';
const cross = '❌';
const settings = (id) => db.prepare('SELECT * FROM legit_settings WHERE guild_id = ?').get(id) ?? {};
export const getLegitBanRole = (guildId) => settings(guildId).role_id ?? null;
const panelFor = (id) => db.prepare('SELECT * FROM legit_panels WHERE message_id = ?').get(id);
const choiceFor = (reaction) => reaction.emoji?.name === check ? 'check' : reaction.emoji?.name === cross ? 'cross' : null;

export const legitCommands = [
  new SlashCommandBuilder().setName('legit').setDescription('Manage the legit poll.')
    .addSubcommand((sub) => sub.setName('panel').setDescription('Post the Are we legit? panel here.')),
  new SlashCommandBuilder().setName('configurelegit').setDescription('Configure legit poll consequences.'),
];

function configPanel(guild, ownerId) {
  const config = settings(guild.id);
  const mode = new StringSelectMenuBuilder().setCustomId(`legit-config:mode:${ownerId}`)
    .setPlaceholder('Choose the consequence after 3 days')
    .addOptions({ label: 'Softban (give ban role)', value: 'role', default: config.action === 'role' },
      { label: 'Ban', value: 'ban', default: config.action === 'ban' });
  const role = new RoleSelectMenuBuilder().setCustomId(`legit-config:role:${ownerId}`)
    .setPlaceholder('Choose the ban role for softban');
  if (config.role_id && guild.roles.cache.has(config.role_id)) role.setDefaultRoles(config.role_id);
  const log = getTicketLogChannels(guild.id).report_channel_id;
  return { embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle('Legit Configuration')
    .setDescription(`**After 3 days with a cross**\n${config.action === 'ban' ? 'Ban' : config.action === 'role' ? 'Give ban role' : 'Not configured'}\n\n**Ban role**\n${config.role_id ? `<@&${config.role_id}>` : 'Not set'}\n\n**High-staff log**\n${log ? `<#${log}>` : 'Set with /configurelogs'}`)],
    components: [new ActionRowBuilder().addComponents(mode), new ActionRowBuilder().addComponents(role)],
    allowedMentions: { parse: [] } };
}

async function highStaffLog(client, guildId, embed) {
  const id = getTicketLogChannels(guildId).report_channel_id;
  if (!id) throw new Error('High-staff log channel is not configured.');
  const channel = await client.channels.fetch(id);
  if (!channel?.isSendable() || channel.guildId !== guildId) throw new Error('High-staff log channel is unavailable.');
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

export async function handleLegitInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'configurelegit') {
    await interaction.reply({ ...configPanel(interaction.guild, interaction.user.id), flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.customId?.startsWith('legit-config:')) {
    const [, action, ownerId] = interaction.customId.split(':');
    if (!interaction.guild || interaction.user.id !== ownerId || !hasBotAdminRole(interaction.member, interaction.guildId)) {
      await interaction.reply({ content: 'U dont have permission to use this please ask a Admin to give u permission.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const config = settings(interaction.guildId);
    if (action === 'mode' && interaction.isStringSelectMenu()) {
      const value = interaction.values[0];
      if (!['role', 'ban'].includes(value) || (value === 'role' && !config.role_id)) {
        await interaction.reply({ content: 'Choose a ban role first for softban.', flags: MessageFlags.Ephemeral });
        return true;
      }
      db.prepare(`INSERT INTO legit_settings (guild_id, action, role_id) VALUES (?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET action = excluded.action`).run(interaction.guildId, value, config.role_id ?? null);
    } else if (action === 'role' && interaction.isRoleSelectMenu()) {
      const role = interaction.guild.roles.cache.get(interaction.values[0]);
      if (!role || role.id === interaction.guildId || role.managed || !role.editable) {
        await interaction.reply({ content: 'Choose a regular role I can assign.', flags: MessageFlags.Ephemeral });
        return true;
      }
      db.prepare(`INSERT INTO legit_settings (guild_id, action, role_id) VALUES (?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(interaction.guildId, config.action ?? null, role.id);
    } else return false;
    await interaction.update(configPanel(interaction.guild, ownerId));
    return true;
  }
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'legit') return false;
  const config = settings(interaction.guildId);
  if (!interaction.guild || !config.action || (config.action === 'role' && !config.role_id) ||
      !getTicketLogChannels(interaction.guildId).report_channel_id) {
    await interaction.reply({ content: 'Set the consequence in `/configurelegit` and the high-staff log in `/ticketlogs reports` first.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const channel = interaction.channel;
    const bot = interaction.guild.members.me;
    if (!channel?.isSendable() || !bot || !channel.permissionsFor(bot)?.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory,
    ])) throw new Error('I need View Channel, Send Messages, Embed Links, Add Reactions and Read Message History here.');
    const embed = new EmbedBuilder().setColor(0xd4af37).setTitle('Are we legit? 🏆')
      .setDescription('✅ = Yes\n❌ = No\n\nSaying no without proof will get you banned.\nIf you leave your vote will get deleted.');
    const message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    db.prepare('INSERT INTO legit_panels (message_id, guild_id, channel_id) VALUES (?, ?, ?)')
      .run(message.id, interaction.guildId, channel.id);
    await message.react(check);
    await message.react(cross);
    await interaction.editReply('Legit panel posted.');
  } catch (error) {
    console.error('Could not post legit panel.', error.code ?? error.message ?? '');
    await interaction.editReply(error.message || 'Could not post the panel.');
  }
  return true;
}

export async function handleLegitReaction(reaction, user, added) {
  const panel = panelFor(reaction.message.id);
  const choice = choiceFor(reaction);
  if (!panel || !choice || user.bot) return;
  if (!added) {
    db.prepare('DELETE FROM legit_votes WHERE message_id = ? AND user_id = ? AND choice = ?')
      .run(panel.message_id, user.id, choice);
    return;
  }
  db.prepare(`INSERT INTO legit_votes (message_id, user_id, choice, since, processed) VALUES (?, ?, ?, ?, 0)
    ON CONFLICT(message_id, user_id) DO UPDATE SET choice = excluded.choice,
      since = CASE WHEN legit_votes.choice = excluded.choice THEN legit_votes.since ELSE excluded.since END,
      processed = CASE WHEN legit_votes.choice = excluded.choice THEN legit_votes.processed ELSE 0 END`)
    .run(panel.message_id, user.id, choice, Date.now());
  try {
    await highStaffLog(reaction.client, panel.guild_id, new EmbedBuilder().setColor(0xd4af37)
      .setTitle('Legit reaction').setDescription(`**By** <@${user.id}>\n**Reacted** ${choice === 'check' ? check : cross}`)
      .setTimestamp());
  } catch (error) { console.error('Could not log legit reaction.', error.code ?? error.message ?? ''); }
  // Keep one vote per member. The due check also verifies both reactions before acting.
  try {
    const message = reaction.message.partial ? await reaction.message.fetch() : reaction.message;
    const opposite = message.reactions.cache.find((item) => item.emoji.name === (choice === 'check' ? cross : check));
    if (opposite && await hasReactionFrom(opposite, user.id)) await opposite.users.remove(user.id);
  } catch (error) { console.error('Could not remove the other legit vote.', error.code ?? error.message ?? ''); }
}

async function hasReactionFrom(reaction, userId) {
  if (!reaction) return false;
  const users = await reaction.users.fetch({ after: (BigInt(userId) - 1n).toString(), limit: 1 });
  return users.has(userId);
}

let processing = false;
export async function processLegitVotes(client) {
  if (processing) return;
  processing = true;
  try {
    const due = db.prepare(`SELECT v.*, p.guild_id, p.channel_id FROM legit_votes v JOIN legit_panels p USING (message_id)
      WHERE v.choice = 'cross' AND v.processed = 0 AND v.since <= ?`).all(Date.now() - delay);
    for (const vote of due) {
      try {
        if (!db.prepare("SELECT 1 FROM legit_votes WHERE message_id = ? AND user_id = ? AND choice = 'cross' AND processed = 0").get(vote.message_id, vote.user_id)) continue;
        const guild = client.guilds.cache.get(vote.guild_id);
        const channel = await guild?.channels.fetch(vote.channel_id);
        const message = await channel?.messages?.fetch({ message: vote.message_id, force: true });
        if (!message) continue;
        const no = message.reactions.cache.find((r) => r.emoji.name === cross);
        const yes = message.reactions.cache.find((r) => r.emoji.name === check);
        if (!await hasReactionFrom(no, vote.user_id) || await hasReactionFrom(yes, vote.user_id)) {
          db.prepare('DELETE FROM legit_votes WHERE message_id = ? AND user_id = ?').run(vote.message_id, vote.user_id);
          continue;
        }
        const member = await guild.members.fetch(vote.user_id).catch(() => null);
        if (!member) continue;
        const config = settings(guild.id);
        let retained = [];
        if (config.action === 'ban' && member.bannable) await member.ban({ reason: 'Legit poll cross left for 3 days' });
        else if (config.action === 'role' && config.role_id)
          retained = await applySoftban(member, config.role_id, 'Legit poll cross left for 3 days');
        else continue;
        recordPunishment(guild.id, vote.user_id, client.user.id, config.action === 'ban' ? 'Banned' : 'Softbanned', 'Legit poll cross left for 3 days');
        db.prepare('UPDATE legit_votes SET processed = 1 WHERE message_id = ? AND user_id = ?')
          .run(vote.message_id, vote.user_id);
        await removeLegitCrossVotesForMember(guild, vote.user_id);
        if (config.action === 'role') {
          await channel.send({
            embeds: [brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37)
              .setDescription(`🔒 <@${vote.user_id}> was softbanned by <@${client.user.id}>.\n-# Reason: Legit poll cross left for 3 days`))],
            allowedMentions: { parse: [] },
          }).catch((error) => console.error('Could not send legit softban panel.', error.code ?? error.message));
        }
        await highStaffLog(client, guild.id, new EmbedBuilder().setColor(0xd4af37).setTitle('Legit consequence applied')
          .setDescription(`**User** <@${vote.user_id}>\n**Action** ${config.action === 'ban' ? 'Ban' : 'Softban'}\n**Reason** Cross left for 3 days${retained.length ? `\n**Roles Discord prevented removing** ${retained.length}` : ''}`)
          .setTimestamp()).catch((error) => console.error('Could not log legit consequence.', error.code ?? error.message ?? ''));
      } catch (error) {
        if (error.code === 10008) {
          db.prepare('DELETE FROM legit_votes WHERE message_id = ?').run(vote.message_id);
          db.prepare('DELETE FROM legit_panels WHERE message_id = ?').run(vote.message_id);
        } else console.error('Could not process legit vote.', error.code ?? error.message ?? '');
      }
    }
  } finally { processing = false; }
}

export async function removeLegitCrossVotesForMember(guild, userId) {
  const votes = db.prepare(`SELECT v.message_id, p.channel_id FROM legit_votes v JOIN legit_panels p USING (message_id)
    WHERE p.guild_id = ? AND v.user_id = ? AND v.choice = 'cross'`).all(guild.id, userId);
  db.prepare(`DELETE FROM legit_votes WHERE user_id = ? AND choice = 'cross' AND message_id IN
    (SELECT message_id FROM legit_panels WHERE guild_id = ?)`).run(userId, guild.id);
  for (const vote of votes) {
    try {
      const channel = await guild.channels.fetch(vote.channel_id);
      const message = await channel?.messages?.fetch({ message: vote.message_id, force: true });
      const reaction = message?.reactions.cache.find((r) => r.emoji.name === cross);
      if (reaction && await hasReactionFrom(reaction, userId)) await reaction.users.remove(userId);
    } catch (error) { console.error('Could not remove legit cross reaction.', error.code ?? error.message); }
  }
}

export function clearLegitReactions(message, emoji = null) {
  if (!panelFor(message.id)) return;
  if (!emoji) db.prepare('DELETE FROM legit_votes WHERE message_id = ?').run(message.id);
  else if (emoji === cross || emoji === check) db.prepare('DELETE FROM legit_votes WHERE message_id = ? AND choice = ?')
    .run(message.id, emoji === cross ? 'cross' : 'check');
}

export async function removeLegitVotesForMember(member) {
  const votes = db.prepare(`SELECT v.*, p.channel_id FROM legit_votes v JOIN legit_panels p USING (message_id)
    WHERE p.guild_id = ? AND v.user_id = ?`).all(member.guild.id, member.id);
  db.prepare(`DELETE FROM legit_votes WHERE user_id = ? AND message_id IN
    (SELECT message_id FROM legit_panels WHERE guild_id = ?)`).run(member.id, member.guild.id);
  for (const vote of votes) {
    try {
      const channel = await member.guild.channels.fetch(vote.channel_id);
      const message = await channel?.messages?.fetch(vote.message_id);
      const reaction = message?.reactions.cache.find((r) => r.emoji.name === (vote.choice === 'check' ? check : cross));
      if (reaction) await reaction.users.remove(member.id);
    } catch (error) { console.error('Could not remove departed member’s legit reaction.', error.code ?? error.message ?? ''); }
  }
}

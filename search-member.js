import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { canUseBotCommand } from './command-access.js';
import { getMemberRecords } from './member-records.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { getMemberTickets, ticketTypeLabel } from './member-ticket-history.js';

export const searchMemberCommand = new SlashCommandBuilder().setName('searchmember')
  .setDescription('Privately inspect a member’s roles and punishment history.')
  .setDefaultMemberPermissions(null)
  .addUserOption((o) => o.setName('member').setDescription('Member to search'))
  .addStringOption((o) => o.setName('user_id').setDescription('Discord user ID instead of a member').setMinLength(17).setMaxLength(20));

const sessions = new Map();
const pageSize = 5;
const noMentions = { parse: [], repliedUser: false };
function panel(session, page, token) {
  const { user, member, records, auditAvailable } = session;
  const pages = Math.max(1, Math.ceil(records.length / pageSize));
  const roles = member ? [...member.roles.cache.values()].filter((r) => r.id !== member.guild.id)
    .sort((a, b) => b.position - a.position).map((r) => escapeMarkdown(r.name)) : [];
  const roleText = roles.join(' · ') || (member ? 'No roles' : 'Not in this server');
  const history = records.slice(page * pageSize, (page + 1) * pageSize).map((r) => {
    const reason = (r.reason || 'No reason provided').replace(/@/g, '@\u200b').slice(0, 250);
    return `**${r.action}** · <t:${Math.floor(r.time / 1000)}:R>\nBy ${r.actor ? `<@${r.actor}>` : (r.source ?? 'Unknown')} · ${reason}`;
  }).join('\n\n') || 'No punishment records found.';
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37).setTitle('Member Search')
    .setThumbnail(user.displayAvatarURL()).setDescription(`**Member** <@${user.id}> · \`${user.id}\``)
    .addFields(
      { name: `Roles (${roles.length})`, value: roleText.length > 1024 ? roleText.slice(0, 1020) + '…' : roleText },
      { name: `Punishment records (${records.length})`, value: history },
    ).setFooter({ text: `Page ${page + 1}/${pages}${auditAvailable ? '' : ' · Audit logs unavailable or incomplete'}` }));
  const row = new ActionRowBuilder();
  if (pages > 1) row.addComponents(
    new ButtonBuilder().setCustomId(`member-search:${token}:main:${page - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`member-search:${token}:main:${page + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
  );
  row.addComponents(new ButtonBuilder().setCustomId(`member-search:${token}:tickets:0`).setLabel('Tickets').setStyle(ButtonStyle.Primary));
  const components = [row];
  return { embeds: [embed], components, allowedMentions: noMentions };
}

function ticketsPanel(session, tickets, page, token) {
  const pages = Math.max(1, Math.ceil(tickets.length / pageSize));
  const details = tickets.slice(page * pageSize, (page + 1) * pageSize).map((ticket) => {
    const time = Math.floor(ticket.opened_at / 1000);
    const name = ticket.active && !ticket.closed_at ? `<#${ticket.ticket_id}>` : escapeMarkdown(ticket.name);
    const status = ticket.closed_at ? 'Closed' : ticket.active ? 'Open' : 'Closed or unavailable';
    return `**${ticketTypeLabel(ticket.type)}** · ${status}\n${name} · Opened <t:${time}:R>`;
  }).join('\n\n') || 'No ticket history found.';
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37).setTitle('Ticket History')
    .setDescription(`**Member** <@${session.user.id}>\n\n${details}`)
    .setFooter({ text: `${tickets.length} tickets · Page ${page + 1}/${pages}` }));
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`member-search:${token}:main:0`).setLabel('Member search').setStyle(ButtonStyle.Secondary),
  );
  if (pages > 1) row.addComponents(
    new ButtonBuilder().setCustomId(`member-search:${token}:tickets:${page - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`member-search:${token}:tickets:${page + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
  );
  return { embeds: [embed], components: [row], allowedMentions: noMentions };
}

async function build(guild, requester, id) {
  const [user, member] = await Promise.all([
    guild.client.users.fetch(id).catch(() => null),
    guild.members.fetch(id).catch(() => null),
  ]);
  if (!user) return null;
  const data = await getMemberRecords(guild, id);
  const token = randomUUID();
  const session = { ...data, user, member, guildId: guild.id, requester, expires: Date.now() + 15 * 60_000 };
  sessions.set(token, session);
  for (const [key, value] of sessions) if (value.expires < Date.now()) sessions.delete(key);
  return panel(session, 0, token);
}

export async function handleMemberSearchInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'searchmember') {
    const member = interaction.options.getUser('member');
    const id = interaction.options.getString('user_id')?.trim();
    if ((!member && !id) || (member && id) || (id && !/^\d{17,20}$/.test(id))) {
      await interaction.reply({ content: 'Choose a member or enter a valid user ID.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await build(interaction.guild, interaction.user.id, member?.id ?? id);
    await interaction.editReply(result ?? 'That Discord user could not be found.');
    return true;
  }
  if (!interaction.isButton() || !interaction.customId.startsWith('member-search:')) return false;
  const [, token, view, rawPage] = interaction.customId.split(':');
  const session = sessions.get(token);
  const guild = session && interaction.client.guilds.cache.get(session.guildId);
  if (!session || session.expires < Date.now() || session.requester !== interaction.user.id) {
    await interaction.reply({ content: 'This search expired or is unavailable to you.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await interaction.deferUpdate();
  const requester = guild && await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!canUseBotCommand(requester, session.guildId, 'searchmember')) {
    await interaction.followUp({ content: 'This search is unavailable to you.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const page = Number(rawPage);
  if (!Number.isInteger(page) || page < 0) return true;
  if (view === 'main' && page < Math.max(1, Math.ceil(session.records.length / pageSize))) {
    await interaction.editReply(panel(session, page, token));
  } else if (view === 'tickets') {
    const includeReports = Boolean(canUseBotCommand(requester, session.guildId, 'lock'));
    if (!session.tickets || session.ticketReports !== includeReports) {
      session.tickets = await getMemberTickets(guild, session.user.id, includeReports);
      session.ticketReports = includeReports;
    }
    if (page < Math.max(1, Math.ceil(session.tickets.length / pageSize))) {
      await interaction.editReply(ticketsPanel(session, session.tickets, page, token));
    }
  }
  return true;
}

export async function handleMemberSearchMessage(message) {
  const match = /^!searchmember(?:\s+(?:<@!?(\d{17,20})>|(\d{17,20})))?\s*$/i.exec(message.content.trim());
  if (!match) return false;
  const id = match[1] ?? match[2];
  if (!id) {
    await message.reply({ content: 'Use `!searchmember @member` or `!searchmember ID`.', allowedMentions: noMentions });
    return true;
  }
  const result = await build(message.guild, message.author.id, id);
  if (!result) {
    await message.reply({ content: 'That Discord user could not be found.', allowedMentions: noMentions });
    return true;
  }
  try { await message.author.send(result); }
  catch { await message.reply({ content: 'I could not DM you. Enable server DMs or use `/searchmember` privately.', allowedMentions: noMentions }); }
  return true;
}

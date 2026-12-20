import { randomUUID } from 'node:crypto';
import { ButtonBuilder, ButtonStyle, ContainerBuilder, ActionRowBuilder, MessageFlags, SlashCommandBuilder,
  TextDisplayBuilder, SeparatorBuilder, escapeMarkdown } from 'discord.js';
import { canUseBotCommand } from './command-access.js';
import { searchTicketHistory, ticketTypeLabel } from './member-ticket-history.js';

const types = ['support', 'claim_giveaway', 'sponsor_giveaway', 'report_member', 'report_staff', 'advertisement', 'spawner'];
export const ticketSearchCommand = new SlashCommandBuilder().setName('ticketsearch')
  .setDescription('Privately search ticket history.')
  .addUserOption(o => o.setName('member').setDescription('Ticket opener').setRequired(false))
  .addStringOption(o => o.setName('id').setDescription('Ticket channel ID').setRequired(false).setMaxLength(20))
  .addStringOption(o => o.setName('category').setDescription('Ticket category').setRequired(false)
    .addChoices(...types.map(value => ({ name: ticketTypeLabel(value), value }))))
  .addStringOption(o => o.setName('status').setDescription('Ticket status').setRequired(false)
    .addChoices({ name: 'Open', value: 'open' }, { name: 'Closed', value: 'closed' }));

const sessions = new Map();
const privateFlag = MessageFlags.Ephemeral;
const canSeeReports = (member, guild) => Boolean(canUseBotCommand(member, guild, 'lock'));
function panel(session, page, token) {
  const pages = Math.max(1, Math.ceil(session.rows.length / 8));
  const current = Math.max(0, Math.min(page, pages - 1));
  const display = text => new TextDisplayBuilder().setContent(text);
  const box = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(display('## 🔎 Ticket Search\n' + session.rows.length + ' matching ticket(s)'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  const entries = session.rows.slice(current * 8, current * 8 + 8);
  box.addTextDisplayComponents(display(entries.length ? entries.map(row =>
    `**${ticketTypeLabel(row.type)}** · ${row.active ? 'Open' : 'Closed'}\n` +
    `${row.active ? `<#${row.ticket_id}>` : escapeMarkdown(row.name)} · <@${row.owner_id}>\n` +
    `-# ID ${row.ticket_id} · Opened <t:${Math.floor(row.opened_at / 1000)}:R>`).join('\n\n') : 'No matching tickets found.'));
  if (pages > 1) {
    const button = (n, label, disabled) => new ButtonBuilder().setCustomId(`ticket-search:${token}:${n}`)
      .setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
    box.addActionRowComponents(new ActionRowBuilder().addComponents(
      button(current - 1, 'Previous', current === 0), button(current + 1, 'Next', current === pages - 1)));
  }
  box.addTextDisplayComponents(display(`-# Page ${current + 1} / ${pages}`));
  return { flags: MessageFlags.IsComponentsV2, components: [box], allowedMentions: { parse: [] } };
}

export async function handleTicketSearch(i) {
  if (i.isChatInputCommand() && i.commandName === 'ticketsearch') {
    if (!i.guildId || !canUseBotCommand(i.member, i.guildId, 'ticketsearch')) {
      await i.reply({ content: 'You do not have permission to use this command.', flags: privateFlag }); return true;
    }
    const ticketId = i.options.getString('id')?.trim();
    const type = i.options.getString('category');
    const includeReports = canSeeReports(i.member, i.guildId);
    if ((ticketId && !/^\d{17,20}$/.test(ticketId)) || (type && !types.includes(type))) {
      await i.reply({ content: 'Enter a valid ticket ID or category.', flags: privateFlag }); return true;
    }
    if (type?.startsWith('report_') && !includeReports) {
      await i.reply({ content: 'Report tickets are restricted to high staff.', flags: privateFlag }); return true;
    }
    await i.deferReply({ flags: privateFlag });
    const rows = await searchTicketHistory(i.guild, { memberId: i.options.getUser('member')?.id, ticketId, type,
      status: i.options.getString('status'), includeReports, viewer: i.member });
    const token = randomUUID();
    const session = { rows, owner: i.user.id, guildId: i.guildId, expires: Date.now() + 15 * 60_000 };
    for (const [key, value] of sessions) if (value.expires < Date.now()) sessions.delete(key);
    sessions.set(token, session);
    await i.editReply(panel(session, 0, token));
    return true;
  }
  if (!i.isButton() || !i.customId.startsWith('ticket-search:')) return false;
  const [, token, rawPage] = i.customId.split(':');
  const session = sessions.get(token);
  if (!session || session.expires < Date.now() || session.owner !== i.user.id || session.guildId !== i.guildId ||
      !canUseBotCommand(i.member, i.guildId, 'ticketsearch')) {
    await i.reply({ content: 'This search is unavailable to you. Run /ticketsearch again.', flags: privateFlag }); return true;
  }
  if (!canSeeReports(i.member, i.guildId) && session.rows.some(row => row.type.startsWith('report_'))) {
    await i.reply({ content: 'Your access changed. Run /ticketsearch again.', flags: privateFlag }); return true;
  }
  if (session.rows.some(row => row.active && !i.guild?.channels.cache.get(row.ticket_id)?.permissionsFor(i.member)?.has('ViewChannel'))) {
    await i.reply({ content: 'Ticket access changed. Run /ticketsearch again.', flags: privateFlag }); return true;
  }
  const page = Number(rawPage);
  if (!Number.isInteger(page) || page < 0) return true;
  await i.update(panel(session, page, token));
  return true;
}

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { brandedPanelEmbed } from './panel-brand.js';
import { canUseBotCommand } from './command-access.js';

export const helpCommand = new SlashCommandBuilder().setName('help').setDescription('List bot commands and what they do.');

const prefixForms = {
  purge: ['!purge amount'],
  help: ['!help'], rank: ['!rank [@member]'], afk: ['!afk [reason]'],
  stickmsg: ['!stickmsg message', '!stickmsg (reply to a message)'], stickremove: ['!stickremove'],
  searchmember: ['!searchmember @member or user_id'],
  ban: ['!ban @member [reason]', '?ban @member [reason]'],
  unban: ['!unban user_id', '?unban user_id'],
  softban: ['!softban @member or user_id [reason]'], unsoftban: ['!unsoftban user_id [reason]'],
  kick: ['!kick @member [reason]', '?kick @member [reason]'],
  timeout: ['!timeout / ?timeout @member duration [reason]', '!to / ?to @member duration [reason]', '!removeto / ?removeto @member', '!rto / ?rto @member'],
  close: ['!close'], closerequest: ['!closerequest timeout reason'],
  moveticket: ['!moveticket category_id'],
  rename: ['!rename name'], add: ['!add @member'], remove: ['!remove @member'],
  slowmode: ['!slowmode set seconds', '!slowmode remove'],
  pingprotect: ['!pingprotect set @member', '!pingprotect remove @member'],
  dailytoggle: ['!dailytoggle on/off'], quickdroptoggle: ['!quickdroptoggle on/off'],
};

const prefixOnly = [
  { forms: ['!role add @member role name', '!role remove @member role name'], description: 'Add or remove a server role.' },
  { forms: ['!oi'], description: 'Send an order renewal or cancellation reminder in a claimed spawner ticket.' },
  { forms: ['?lock'], description: 'Lock the current channel.' },
  { forms: ['?unlock'], description: 'Restore the current channel after a lock.' },
  { forms: ['!promo @member role [reason]'], description: 'Promote a staff member to a role.' },
  { forms: ['!demo @member to role [reason]'], description: 'Move a staff member to a lower role.' },
  { forms: ['!strike add @member reason'], description: 'Add a staff strike.' },
  { forms: ['!clearstaff @member'], description: 'Remove a member’s staff roles.' },
];

let commandCatalog = [];

export function setHelpCommands(commands) {
  const entries = commands.map((command) => {
    const subcommands = (command.options ?? []).filter((option) => option.type === 1 || option.type === 2);
    const descriptions = subcommands.map((option) => `/${command.name} ${option.name} — ${option.description}`);
    return {
      name: command.name,
      forms: [`/${command.name}`, ...(prefixForms[command.name] ?? [])],
      description: descriptions.length ? descriptions.join('\n') : command.description,
    };
  });
  for (const entry of prefixOnly) entries.push({ ...entry, name: entry.forms[0].split(' ')[0].slice(1) });
  commandCatalog = entries.sort((a, b) => a.name.localeCompare(b.name));
}

const pageSize = 6;
const buttonPrefix = 'help-page:';

function helpPage(requestedPage, guildId, ownerId) {
  const pages = Math.max(1, Math.ceil(commandCatalog.length / pageSize));
  const page = Math.max(0, Math.min(requestedPage, pages - 1));
  const entries = commandCatalog.slice(page * pageSize, (page + 1) * pageSize);
  const embed = brandedPanelEmbed(new EmbedBuilder().setColor(0xd4af37).setTitle('Command Help')
    .setDescription(entries.map(({ forms, description }) => `**${forms.map((form) => `\`${form}\``).join(' · ')}**\n${description}`).join('\n\n') || 'No commands loaded yet.'));
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${buttonPrefix}${guildId}:${ownerId}:${page - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`${buttonPrefix}current`).setLabel(`${page + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`${buttonPrefix}${guildId}:${ownerId}:${page + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
  );
  return { embeds: [embed], components: [controls], allowedMentions: { parse: [] } };
}

export async function handleHelpInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'help') {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'Use help in a server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply({ ...helpPage(0, interaction.guildId, interaction.user.id), flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith(buttonPrefix)) {
    const [guildId, ownerId, rawPage] = interaction.customId.slice(buttonPrefix.length).split(':');
    const page = Number(rawPage);
    if (!guildId || ownerId !== interaction.user.id || !Number.isInteger(page)) {
      await interaction.reply({ content: 'Open help again to use these buttons.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferUpdate();
    const guild = interaction.client.guilds.cache.get(guildId);
    const member = guild && await guild.members.fetch(ownerId).catch(() => null);
    if (!canUseBotCommand(member, guildId, 'help')) {
      await interaction.followUp({ content: 'You need the Primary Staff Role or bot admin role to use help.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.editReply(helpPage(page, guildId, ownerId));
    return true;
  }
  return false;
}

export async function handleHelpMessage(message) {
  if (!/^!help\s*$/i.test(message.content.trim())) return false;
  if (!message.guildId) return false;
  try {
    await message.author.send(helpPage(0, message.guildId, message.author.id));
  } catch {
    await message.reply({ content: 'I could not DM you. Use `/help` for a private reply.', allowedMentions: { parse: [], repliedUser: false } });
  }
  return true;
}

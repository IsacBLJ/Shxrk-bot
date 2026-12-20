import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';
import { getProtectedMemberIds } from './channel-controls.js';

export const sayCommand = new SlashCommandBuilder().setName('say')
  .setDescription('Send a message through the bot in this channel.')
  .addStringOption(option => option.setName('message').setDescription('Message to send; unprotected user mentions will ping.')
    .setRequired(true).setMaxLength(2000));

export async function handleSayInteraction(i) {
  if (!i.isChatInputCommand() || i.commandName !== 'say') return false;
  if (!hasBotAdminRole(i.member, i.guildId)) {
    await i.reply({ content: 'U dont have permission to use this please ask a Admin to give u permission.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!i.guildId || !i.channel?.isSendable() || !i.memberPermissions?.has(PermissionFlagsBits.SendMessages)) {
    await i.reply({ content: 'Use /say in a server channel where you can send messages.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const content = i.options.getString('message', true);
  const protectedIds = getProtectedMemberIds(i.guildId);
  const mentioned = [...new Set([...content.matchAll(/<@!?(\d+)>/g)].map(match => match[1]))];
  const allowed = mentioned.filter(id => !protectedIds.has(id));
  if (allowed.length > 100) {
    await i.reply({ content: 'A message can ping up to 100 users.', flags: MessageFlags.Ephemeral });
    return true;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await i.channel.send({ content, allowedMentions: { parse: [], users: allowed, repliedUser: false } });
    await i.editReply(mentioned.some(id => protectedIds.has(id)) ? 'Message sent. Protected users were not pinged.' : 'Message sent.');
  } catch (error) {
    console.error('Could not send /say message.', error.code ?? error.message);
    await i.editReply('I could not send that message. Check my channel permissions.');
  }
  return true;
}

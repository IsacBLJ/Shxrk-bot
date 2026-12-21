import { PermissionFlagsBits } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';

const noPings = { parse: [], repliedUser: false };

export async function handleRolePrefix(message) {
  const content = message.content?.trim() ?? '';
  if (!/^!role(?:\s|$)/i.test(content)) return false;
  const reply = text => message.reply({ content: text, allowedMentions: noPings });
  if (!message.guild || !message.member) return true;
  const admin = hasBotAdminRole(message.member, message.guild.id);
  if (!admin && !message.member.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await reply('You need Manage Roles permission to use this command.'); return true;
  }
  const match = /^!role\s+(add|remove)\s+(?:<@!?(\d+)>|(\d+))\s+(.+)$/i.exec(content);
  if (!match) {
    await reply('Use `!role add @member role name` or `!role remove @member role name`.'); return true;
  }
  const [, action, mentionId, rawId, roleInput] = match;
  const memberId = mentionId ?? rawId;
  const member = await message.guild.members.fetch(memberId).catch(() => null);
  if (!member) { await reply('I could not find that member.'); return true; }
  const roleQuery = roleInput.trim();
  const roleId = /^(?:<@&(\d+)>|(\d+))$/.exec(roleQuery);
  const roles = await message.guild.roles.fetch().catch(() => null);
  if (!roles) { await reply('I could not load the server roles.'); return true; }
  const matches = roleId ? [roles.get(roleId[1] ?? roleId[2])].filter(Boolean)
    : [...roles.values()].filter(role => role.name.toLowerCase() === roleQuery.toLowerCase());
  if (matches.length !== 1) {
    await reply(matches.length ? 'Several roles have that name. Use the role ID.' : 'I could not find that role.'); return true;
  }
  const role = matches[0];
  if (role.id === message.guild.id || role.managed) {
    await reply('That role cannot be assigned or removed.'); return true;
  }
  if (!admin && message.author.id !== message.guild.ownerId &&
      role.position >= message.member.roles.highest.position) {
    await reply('That role is at or above your highest role.'); return true;
  }
  if (!role.editable) {
    await reply('I cannot manage that role. Check my Manage Roles permission and role position.'); return true;
  }
  const adding = action.toLowerCase() === 'add';
  if (member.roles.cache.has(role.id) === adding) {
    await reply(adding ? 'That member already has this role.' : 'That member does not have this role.'); return true;
  }
  try {
    const reason = `!role ${action.toLowerCase()} by ${message.author.id}`;
    if (adding) await member.roles.add(role.id, reason);
    else await member.roles.remove(role.id, reason);
    await reply(`${adding ? 'Added' : 'Removed'} **${role.name}** ${adding ? 'to' : 'from'} <@${member.id}>.`);
  } catch (error) {
    console.error('Could not update member role.', error.code ?? error.message);
    await reply('I could not update that role. Check my permissions and role position.');
  }
  return true;
}

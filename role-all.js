import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits,
  RoleSelectMenuBuilder, SlashCommandBuilder } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';

export const roleAllCommand = new SlashCommandBuilder().setName('roleall')
  .setDescription('Give selected roles to all non-bot members.');
const sessions = new Map();
const privateFlags = MessageFlags.Ephemeral;
const noPings = { parse: [] };
const row = component => new ActionRowBuilder().addComponents(component);
const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const allowed = (member, guild) => hasBotAdminRole(member, guild.id)
  && member.permissions.has(PermissionFlagsBits.ManageRoles);

function roleError(guild, member, bot, roles) {
  for (const role of roles) {
    if (!role || role.id === guild.id || role.managed || !role.editable)
      return 'One of those roles cannot be assigned by the bot. Check its role position.';
    if (member.id !== guild.ownerId && (member.roles.highest.comparePositionTo(role) <= 0 ||
      !member.permissions.has(role.permissions.bitfield)))
      return 'You can only assign roles below your highest role with permissions you already have.';
    if (!bot.permissions.has(PermissionFlagsBits.ManageRoles)) return 'I need Manage Roles permission.';
  }
  return null;
}

export async function handleRoleAll(i) {
  if (i.isChatInputCommand() && i.commandName === 'roleall') {
    if (!i.guild || !allowed(i.member, i.guild)) {
      await i.reply({ content: 'You need the bot admin role and Manage Roles to use this command.', flags: privateFlags }); return true;
    }
    for (const [key, session] of sessions) if (session.expires < Date.now()) sessions.delete(key);
    const key = randomUUID();
    sessions.set(key, { guild: i.guildId, user: i.user.id, expires: Date.now() + 600000 });
    await i.reply({ content: 'Select the roles to give to every human member. You will be asked to confirm.',
      components: [row(new RoleSelectMenuBuilder().setCustomId('roleall:select:' + key)
        .setPlaceholder('Select roles').setMinValues(1).setMaxValues(25))], flags: privateFlags, allowedMentions: noPings });
    return true;
  }
  if (!i.customId?.startsWith('roleall:')) return false;
  const [, action, key] = i.customId.split(':');
  const session = sessions.get(key);
  if (!session || session.expires < Date.now() || session.guild !== i.guildId || session.user !== i.user.id ||
      !i.guild || !allowed(i.member, i.guild)) {
    await i.reply({ content: 'This selection expired or you cannot use it. Run /roleall again.', flags: privateFlags }); return true;
  }
  if (action === 'cancel' && i.isButton()) {
    sessions.delete(key);
    await i.update({ content: 'Role assignment cancelled.', components: [], allowedMentions: noPings }); return true;
  }
  if (action === 'select' && i.isRoleSelectMenu()) {
    await i.deferUpdate();
    const roles = await i.guild.roles.fetch();
    const bot = await i.guild.members.fetchMe();
    const selected = i.values.map(id => roles.get(id));
    const error = roleError(i.guild, i.member, bot, selected);
    if (error) { sessions.delete(key); await i.editReply({ content: error, components: [] }); return true; }
    session.roles = [...new Set(i.values)];
    await i.editReply({ content: 'Give these roles to **all non-bot members**?\n' +
      selected.map(role => '<@&' + role.id + '>').join(' '),
      components: [new ActionRowBuilder().addComponents(
        button('roleall:confirm:' + key, 'Confirm role assignment', ButtonStyle.Success),
        button('roleall:cancel:' + key, 'Cancel', ButtonStyle.Secondary))], allowedMentions: noPings });
    return true;
  }
  if (action === 'confirm' && i.isButton() && session.roles) {
    sessions.delete(key);
    await i.deferUpdate();
    const member = await i.guild.members.fetch(i.user.id);
    const roles = await i.guild.roles.fetch();
    const bot = await i.guild.members.fetchMe();
    const error = !allowed(member, i.guild) ? 'You no longer have permission.' :
      roleError(i.guild, member, bot, session.roles.map(id => roles.get(id)));
    if (error) { await i.editReply({ content: error, components: [] }); return true; }
    let members;
    try { members = [...(await i.guild.members.fetch()).values()].filter(m => !m.user.bot); }
    catch {
      await i.editReply({ content: 'Could not load all members. Enable the Server Members Intent for the bot.', components: [] }); return true;
    }
    await i.editReply({ content: 'Assigning roles to ' + members.length + ' members…', components: [] });
    let added = 0, skipped = 0, failed = 0, cursor = 0;
    const worker = async () => {
      while (cursor < members.length) {
        const m = members[cursor++];
        const missing = session.roles.filter(id => !m.roles.cache.has(id));
        if (!missing.length) { skipped++; continue; }
        try { await m.roles.add(missing, 'Roleall requested by ' + i.user.id); added++; }
        catch { failed++; }
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    const result = 'Role assignment finished. Updated: ' + added + ' · Already had roles: ' + skipped + ' · Failed: ' + failed + '. Bots skipped.';
    try { await i.editReply({ content: result }); }
    catch { await i.user.send(result).catch(() => {}); }
    return true;
  }
  await i.reply({ content: 'Run /roleall again to start a new selection.', flags: privateFlags }); return true;
}

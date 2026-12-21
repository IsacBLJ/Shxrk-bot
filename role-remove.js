import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits,
  RoleSelectMenuBuilder, SlashCommandBuilder } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';

export const roleRemoveCommand = new SlashCommandBuilder().setName('roleremove')
  .setDescription('Remove selected roles from members who have a target role.');
const sessions = new Map();
const privateFlags = MessageFlags.Ephemeral;
const allowed = (member, guild) => hasBotAdminRole(member, guild.id)
  && member.permissions.has(PermissionFlagsBits.ManageRoles);
const row = component => new ActionRowBuilder().addComponents(component);
const select = (action, key, placeholder) => row(new RoleSelectMenuBuilder()
  .setCustomId('roleremove:' + action + ':' + key).setPlaceholder(placeholder).setMinValues(1).setMaxValues(25));
const button = (action, key, label, style) => new ButtonBuilder()
  .setCustomId('roleremove:' + action + ':' + key).setLabel(label).setStyle(style);
const mentions = ids => ids.map(id => '<@&' + id + '>').join(' ');

function roleError(guild, member, bot, roles) {
  if (!bot.permissions.has(PermissionFlagsBits.ManageRoles)) return 'I need Manage Roles permission.';
  for (const role of roles) {
    if (!role || role.id === guild.id || role.managed || !role.editable)
      return 'One of the roles cannot be removed by the bot. Check its role position.';
    if (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(role) <= 0)
      return 'You can only remove roles below your highest role.';
  }
  return null;
}

export async function handleRoleRemove(i) {
  if (i.isChatInputCommand() && i.commandName === 'roleremove') {
    if (!i.guild || !allowed(i.member, i.guild)) {
      await i.reply({ content: 'You need the bot admin role and Manage Roles to use this command.', flags: privateFlags });
      return true;
    }
    for (const [key, s] of sessions) if (s.expires < Date.now()) sessions.delete(key);
    const key = randomUUID();
    sessions.set(key, { guild: i.guildId, user: i.user.id, expires: Date.now() + 600000 });
    await i.reply({ content: 'Select the roles to **remove** (for example QuickDrop Ping).',
      components: [select('remove', key, 'Roles to remove')], flags: privateFlags });
    return true;
  }
  if (!i.customId?.startsWith('roleremove:')) return false;
  const [, action, key] = i.customId.split(':');
  const s = sessions.get(key);
  if (!s || s.expires < Date.now() || s.guild !== i.guildId || s.user !== i.user.id ||
      !i.guild || !allowed(i.member, i.guild)) {
    await i.reply({ content: 'This selection expired or you cannot use it. Run /roleremove again.', flags: privateFlags });
    return true;
  }
  if (action === 'cancel' && i.isButton()) {
    sessions.delete(key);
    await i.update({ content: 'Role removal cancelled.', components: [] });
    return true;
  }
  if (action === 'remove' && i.isRoleSelectMenu()) {
    const combined = [...new Set([...(s.remove || []), ...i.values])];
    if (combined.length > 25) { await i.reply({ content: 'Choose up to 25 roles to remove in total.', flags: privateFlags }); return true; }
    s.remove = combined;
    await i.update({ content: 'Roles to remove: ' + mentions(s.remove) + '\nAdd more roles or continue to target roles.',
      components: [new ActionRowBuilder().addComponents(button('more-remove', key, 'Add more roles', ButtonStyle.Secondary).setDisabled(s.remove.length >= 25),
        button('next', key, 'Continue', ButtonStyle.Primary), button('cancel', key, 'Cancel', ButtonStyle.Secondary))], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'more-remove' && i.isButton() && s.remove) {
    await i.update({ content: 'Roles to remove: ' + mentions(s.remove) + '\nSelect additional roles to remove.',
      components: [select('remove', key, 'Add roles to remove')], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'next' && i.isButton() && s.remove) {
    await i.update({ content: 'Roles to remove: ' + mentions(s.remove) + '\nSelect the roles members must have to be affected.',
      components: [select('target', key, 'Target member roles')], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'target' && i.isRoleSelectMenu() && s.remove) {
    const combined = [...new Set([...(s.targets || []), ...i.values])];
    if (combined.length > 25) { await i.reply({ content: 'Choose up to 25 target roles in total.', flags: privateFlags }); return true; }
    s.targets = combined;
    await i.update({ content: 'Target roles: ' + mentions(s.targets) + '\nAdd more target roles or review the removal.',
      components: [new ActionRowBuilder().addComponents(button('more-target', key, 'Add more target roles', ButtonStyle.Secondary).setDisabled(s.targets.length >= 25),
        button('review', key, 'Review', ButtonStyle.Primary), button('cancel', key, 'Cancel', ButtonStyle.Secondary))], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'more-target' && i.isButton() && s.targets) {
    await i.update({ content: 'Target roles: ' + mentions(s.targets) + '\nSelect additional target roles.',
      components: [select('target', key, 'Add target member roles')], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'review' && i.isButton() && s.remove && s.targets) {
    await i.update({ content: 'Remove ' + mentions(s.remove) + ' from every human member with **any** of ' + mentions(s.targets) + '?',
      components: [new ActionRowBuilder().addComponents(button('confirm', key, 'Confirm removal', ButtonStyle.Danger),
        button('cancel', key, 'Cancel', ButtonStyle.Secondary))], allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'confirm' && i.isButton() && s.remove && s.targets) {
    sessions.delete(key);
    await i.deferUpdate();
    const member = await i.guild.members.fetch(i.user.id);
    const roles = await i.guild.roles.fetch();
    const bot = await i.guild.members.fetchMe();
    const error = !allowed(member, i.guild) ? 'You no longer have permission.' :
      roleError(i.guild, member, bot, s.remove.map(id => roles.get(id)));
    if (error || s.targets.some(id => !roles.has(id))) {
      await i.editReply({ content: error || 'A target role no longer exists.', components: [] }); return true;
    }
    let members;
    try { members = [...(await i.guild.members.fetch()).values()].filter(m => !m.user.bot && s.targets.some(id => m.roles.cache.has(id))); }
    catch { await i.editReply({ content: 'Could not load all members. Enable the Server Members Intent for the bot.', components: [] }); return true; }
    await i.editReply({ content: 'Removing roles from ' + members.length + ' matching members…', components: [] });
    let updated = 0, skipped = 0, failed = 0, cursor = 0;
    const worker = async () => {
      while (cursor < members.length) {
        const m = members[cursor++];
        const present = s.remove.filter(id => m.roles.cache.has(id));
        if (!present.length) { skipped++; continue; }
        try { await m.roles.remove(present, 'Roleremove requested by ' + i.user.id); updated++; }
        catch { failed++; }
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    const result = 'Role removal finished. Updated: ' + updated + ' · Already missing roles: ' + skipped + ' · Failed: ' + failed + '. Bots skipped.';
    try { await i.editReply({ content: result }); } catch { await i.user.send(result).catch(() => {}); }
    return true;
  }
  await i.reply({ content: 'Run /roleremove again to start a new selection.', flags: privateFlags });
  return true;
}

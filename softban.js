import { PermissionFlagsBits } from 'discord.js';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('softban.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS softban_roles (
  guild_id TEXT NOT NULL, user_id TEXT NOT NULL, ban_role_id TEXT NOT NULL,
  roles TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)
)`);

export function getSoftbanSnapshot(guildId, userId) {
  return db.prepare('SELECT * FROM softban_roles WHERE guild_id = ? AND user_id = ?').get(guildId, userId);
}

// Discord only permits the bot to change roles below its highest role.
export async function applySoftban(member, roleId, reason) {
  const guild = member.guild;
  const bot = guild.members.me;
  const role = guild.roles.cache.get(roleId);
  if (!bot?.permissions.has(PermissionFlagsBits.ManageRoles) || !role?.editable || role.managed || role.id === guild.id) {
    throw new Error('Set an assignable ban role in `/configurelegit` and give me Manage Roles.');
  }
  if (member.id === guild.ownerId || member.id === bot.id || !member.manageable) {
    throw new Error('My highest role must be above the member to softban them.');
  }
  const others = [...member.roles.cache.values()].filter((item) => item.id !== guild.id && item.id !== role.id);
  const saved = db.prepare(`INSERT OR IGNORE INTO softban_roles (guild_id, user_id, ban_role_id, roles)
    VALUES (?, ?, ?, ?)`).run(guild.id, member.id, role.id, JSON.stringify(others.filter((item) => !item.managed).map((item) => item.id)));
  try { await member.roles.add(role, reason); }
  catch (error) {
    if (saved.changes) db.prepare('DELETE FROM softban_roles WHERE guild_id = ? AND user_id = ?').run(guild.id, member.id);
    throw error;
  }
  const retained = [];
  for (const item of others) {
    if (item.managed || !item.editable) { retained.push(item.id); continue; }
    try { await member.roles.remove(item, reason); }
    catch (error) {
      retained.push(item.id);
      console.error('Could not remove role during softban.', item.id, error.code ?? error.message);
    }
  }
  return retained;
}

export async function removeSoftban(member, configuredRoleId, reason) {
  const guild = member.guild;
  const snapshot = getSoftbanSnapshot(guild.id, member.id);
  const banRoleId = snapshot?.ban_role_id ?? configuredRoleId;
  const banRole = guild.roles.cache.get(banRoleId);
  const pending = [];
  let restored = 0;
  for (const id of snapshot ? JSON.parse(snapshot.roles) : []) {
    if (member.roles.cache.has(id)) continue;
    const role = guild.roles.cache.get(id);
    if (!role?.editable || role.managed) { pending.push(id); continue; }
    try { await member.roles.add(role, reason); restored++; }
    catch (error) {
      pending.push(id);
      console.error('Could not restore softban role.', id, error.code ?? error.message);
    }
  }
  if (banRole && member.roles.cache.has(banRole.id)) {
    if (!banRole.editable) throw new Error('I cannot remove the ban role.');
    await member.roles.remove(banRole, reason);
  }
  if (snapshot) {
    if (pending.length) db.prepare('UPDATE softban_roles SET roles = ? WHERE guild_id = ? AND user_id = ?')
      .run(JSON.stringify(pending), guild.id, member.id);
    else db.prepare('DELETE FROM softban_roles WHERE guild_id = ? AND user_id = ?').run(guild.id, member.id);
  }
  return { restored, pending: pending.length, hadSnapshot: Boolean(snapshot) };
}

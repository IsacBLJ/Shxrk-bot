import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';
import { getTicketPrimaryHighStaffRole, getTicketPrimaryStaffRole } from './ticket-points.js';
import { canConfigureSpawner, canManageSpawner } from './spawner-market.js';

const access = new Map();
function assign(tier, permission, names) {
  for (const name of names.split(' ')) access.set(name, { tier, permission });
}

assign('everyone', 0n, 'rank afk remind buy sell myorder levelleaderboard messageleaderboard vcleaderboard serverinfo stats tradehistory toptraders spawnerguide spawnercalc pricehistory calc setign taxhistory traderprofile');
assign('staff', 0n, 'help mypoints pointsleaderboard searchmember ticketsearch poll');
assign('staff', PermissionFlagsBits.ModerateMembers, 'timeout to removeto rto');
assign('staff', PermissionFlagsBits.ManageChannels, 'close closerequest rename add remove moveticket');
assign('high', PermissionFlagsBits.ManageChannels, 'lock unlock slowmode stickmsg stickremove');
assign('high', PermissionFlagsBits.ManageMessages, 'pingprotect purge');
assign('high', PermissionFlagsBits.ManageGuild, 'applicationpanel hideapply unhide multileaderboard');
assign('admin', 0n, 'ban unban softban unsoftban kick xp xpfull setlevel removelevel pointpanel ticketpanel ping dailytoggle quickdroptoggle legit say paneladd idcheck editpanel basepost roleall roleremove');
assign('spawner', 0n, 'configurespawner spawnerrules oi');
assign('spawnermanager', 0n, 'spawner spawnerprice spawnerhide market taxboard forcetax taxremind stockboard stockcheck stockforce stockremove');
assign('giveaway', PermissionFlagsBits.ManageGuild, 'giveaway dailygiveaway');
assign('pingmanager', PermissionFlagsBits.ManageRoles, 'pingroles setping editping');

function rolePresent(member, roleId) {
  return Boolean(roleId && (member?.roles?.cache?.has(roleId) || member?.roles?.includes?.(roleId)));
}

export function commandRule(name) { return access.get(name) ?? null; }

export function canUseBotCommand(member, guildId, name, extraRoleId = null) {
  const rule = commandRule(name);
  if (!rule) return null;
  if (!member || !guildId) return false;
  if (rule.tier === 'everyone' || hasBotAdminRole(member, guildId)) return true;
  if (rule.tier === 'spawner') return canConfigureSpawner(member, guildId);
  if (rule.tier === 'spawnermanager') return canManageSpawner(member, guildId);
  if (rule.tier === 'staff') return rolePresent(member, getTicketPrimaryStaffRole(guildId)) ||
    (name === 'ticketsearch' && rolePresent(member, getTicketPrimaryHighStaffRole(guildId)));
  if (rule.tier === 'high') return rolePresent(member, getTicketPrimaryHighStaffRole(guildId));
  if (rule.tier === 'giveaway' || rule.tier === 'pingmanager') return rolePresent(member, extraRoleId);
  return false;
}

// Let existing command handlers recognize the specific permission represented by the bot role.
// This view lasts only for this interaction or message.
export function grantCommandPermissionView(context, permission) {
  const member = context.member;
  if (!member?.permissions || !permission) return;
  const withPermission = (permissions) => new PermissionsBitField(permissions.bitfield | permission);
  const memberProxy = new Proxy(member, {
    get(target, property) {
      if (property === 'permissions') return withPermission(target.permissions);
      return Reflect.get(target, property, target);
    },
  });
  try {
    Object.defineProperty(context, 'member', { configurable: true, value: memberProxy });
    if ('memberPermissions' in context && context.memberPermissions) {
      Object.defineProperty(context, 'memberPermissions', { configurable: true, value: withPermission(context.memberPermissions) });
    }
  } catch (error) {
    console.error('Could not apply the command permission view.', error.message ?? error);
  }
}

export function prefixCommandName(content) {
  const match = /^([!?])([a-z]+)(?:\s|$)/i.exec(content.trim());
  if (!match) return null;
  const name = match[2].toLowerCase();
  if (match[1] === '?' && ['softban', 'unsoftban'].includes(name)) return null;
  if (name === 'moveiticket' || (name === 'moveticket' && match[1] !== '!')) return null;
  return name;
}

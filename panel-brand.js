import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const migrations = new DatabaseSync(fileURLToPath(new URL('./panel-brand.sqlite', import.meta.url)));
migrations.exec('CREATE TABLE IF NOT EXISTS cleaned_guilds (guild_id TEXT PRIMARY KEY)');
migrations.exec('CREATE TABLE IF NOT EXISTS gold_panels_v1 (guild_id TEXT PRIMARY KEY)');
const PANEL_GOLD = 0xd4af37;
migrations.exec('CREATE TABLE IF NOT EXISTS ticket_centers_v2 (guild_id TEXT PRIMARY KEY)');

// Recover the role encoded by our own older ticket centers if no backup exists.
export async function recoverTicketPrimaryRole(guild) {
  const { getTicketPrimaryStaffRole, setTicketPrimaryStaffRole } = await import('./ticket-points.js');
  if (getTicketPrimaryStaffRole(guild.id)) return false;
  await guild.roles.fetch();
  await guild.channels.fetch();
  const candidates = new Set();
  for (const channel of guild.channels.cache.values()) {
    if (!channel?.isTextBased?.() || !channel.messages || !channel.permissionsFor(guild.members.me)?.has(
      [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
    try {
      let before;
      while (true) {
        const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        for (const message of messages.values()) {
          if (message.author.id !== guild.client.user.id) continue;
          const json = JSON.stringify(message.components.map(c => c.toJSON()));
          for (const match of json.matchAll(/control-ticket:select:(\d{17,20})/g)) {
            const role = guild.roles.cache.get(match[1]);
            if (role && role.id !== guild.id && !role.managed) candidates.add(role.id);
          }
        }
        const last = [...messages.values()].at(-1)?.id;
        if (messages.size < 100 || !last || last === before) break;
        before = last;
      }
    } catch (error) {
      console.warn('Could not inspect a channel for a legacy ticket center.', channel.id, error.code ?? error.message);
    }
  }
  if (candidates.size !== 1) return false;
  setTicketPrimaryStaffRole(guild.id, [...candidates][0]);
  console.log('Recovered the primary staff role from an existing ticket center.');
  return true;
}

export async function refreshTicketCenters(guild) {
  const migrationKey = guild.id + ':application-emojis-v1';
  if (migrations.prepare('SELECT guild_id FROM ticket_centers_v2 WHERE guild_id = ?').get(migrationKey)) return 0;
  const { ticketCenterPanel } = await import('./tickets.js');
  const { getTicketPrimaryStaffRole } = await import('./ticket-points.js');
  const role = getTicketPrimaryStaffRole(guild.id);
  if (!role) return 0;
  await guild.channels.fetch();
  let updated = 0, failures = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.isTextBased?.() || !channel.messages || !channel.permissionsFor(guild.members.me)?.has(
      [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
    try {
      let before;
      while (true) {
        const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        for (const message of messages.values()) {
          if (message.author.id !== guild.client.user.id || !message.editable) continue;
          const json = JSON.stringify(message.components.map(c => c.toJSON()));
          if (!json.includes('## Ticket Center') || !json.includes('control-ticket:select:')) continue;
          await message.edit({ components: [ticketCenterPanel(role, guild.id)], allowedMentions: { parse: [] } });
          updated++;
        }
        const last = [...messages.values()].at(-1)?.id;
        if (messages.size < 100 || !last || last === before) break;
        before = last;
      }
    } catch (error) {
      failures++;
      console.warn('Could not refresh a ticket center in channel', channel.id, error.code ?? error.message);
    }
  }
  if (!failures) migrations.prepare('INSERT OR IGNORE INTO ticket_centers_v2 VALUES (?)').run(migrationKey);
  return updated;
}

export async function recolorExistingPanels(guild) {
  if (migrations.prepare('SELECT guild_id FROM gold_panels_v1 WHERE guild_id = ?').get(guild.id)) return 0;
  await guild.channels.fetch();
  let updated = 0, failures = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.isTextBased?.() || !channel.messages || !channel.permissionsFor(guild.members.me)?.has(
      [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
    try {
      let before;
      while (true) {
        const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        for (const message of messages.values()) {
        if (message.author.id !== guild.client.user.id || !message.editable) continue;
        const components = message.components.map(c => c.toJSON());
        const embeds = message.embeds.map(e => e.toJSON());
        const isV2 = message.flags.has(MessageFlags.IsComponentsV2);
        const needsUpdate = isV2
          ? components.some(c => c.type === 17 && c.accent_color !== PANEL_GOLD)
          : embeds.some(e => e.color !== PANEL_GOLD);
        if (!needsUpdate) continue;
        if (isV2) {
          for (const component of components) if (component.type === 17) component.accent_color = PANEL_GOLD;
        } else {
          for (const embed of embeds) embed.color = PANEL_GOLD;
        }
        await message.edit({ ...(isV2 ? { components } : { embeds }), allowedMentions: { parse: [] } });
        updated++;
        }
        const last = [...messages.values()].at(-1)?.id;
        if (messages.size < 100 || !last || last === before) break;
        before = last;
      }
    } catch (error) {
      failures++;
      console.warn('Could not recolor panels in channel', channel.id, error.code ?? error.message);
    }
  }
  if (!failures) migrations.prepare('INSERT OR IGNORE INTO gold_panels_v1 (guild_id) VALUES (?)').run(guild.id);
  return updated;
}

export function brandedPanelEmbed(embed) {
  return embed;
}

// Remove the former signature from existing bot panels without changing their controls.
export async function removeLegacyPanelSignatures(guild) {
  if (migrations.prepare('SELECT guild_id FROM cleaned_guilds WHERE guild_id = ?').get(guild.id)) return 0;
  await guild.channels.fetch();
  const botId = guild.client.user.id;
  const cleanComponents = components => components.flatMap(component => {
    const data = component.toJSON?.() ?? component;
    if (data.type === 10 && typeof data.content === 'string') {
      const content = data.content.replace(/^\s*(?:-#\s*)*<:EtZ_Manager:1581334880338452500>\s+EtZ Manager[ \t]*(?:\n|$)/i, '').trimStart();
      if (!content) return [];
      if (content !== data.content) return [{ ...data, content }];
    }
    if (data.components) return [{ ...data, components: cleanComponents(data.components) }];
    return [data];
  });
  let updated = 0, failures = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.isTextBased?.() || !channel.messages || !channel.permissionsFor(guild.members.me)?.has(
      [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
    try {
      const messages = await channel.messages.fetch({ limit: 100 });
      for (const message of messages.values()) {
        if (message.author.id !== botId || !message.editable) continue;
        if (!/EtZ Manager|EtZ_Manager/.test(JSON.stringify({
          components: message.components.map(c => c.toJSON()), embeds: message.embeds.map(e => e.toJSON()),
        }))) continue;
        const components = cleanComponents(message.components);
        const embeds = message.embeds.map(embed => {
          const data = embed.toJSON();
          if (/^EtZ Manager(?:\s*·\s*|\s*\u200b?\s*$)/i.test(data.footer?.text ?? '')) {
            const remaining = data.footer.text.replace(/^EtZ Manager\s*·?\s*/i, '').trim();
            if (remaining) data.footer = { text: remaining };
            else delete data.footer;
          }
          return data;
        });
        const original = JSON.stringify({ components: message.components.map(c => c.toJSON()), embeds: message.embeds.map(e => e.toJSON()) });
        if (original === JSON.stringify({ components, embeds })) continue;
        if (message.flags.has(MessageFlags.IsComponentsV2) && !components.length) continue;
        await message.edit({ components, ...(message.flags.has(MessageFlags.IsComponentsV2) ? {} : { embeds }),
          allowedMentions: { parse: [] } });
        updated++;
      }
    } catch (error) {
      failures++;
      console.warn('Could not update old panel signatures in channel', channel.id, error.code ?? error.message);
    }
  }
  if (!failures) migrations.prepare('INSERT OR IGNORE INTO cleaned_guilds (guild_id) VALUES (?)').run(guild.id);
  return updated;
}

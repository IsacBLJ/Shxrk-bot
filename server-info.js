import { ContainerBuilder, MessageFlags, SeparatorBuilder, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { existsSync, readFileSync } from 'node:fs';

const emojiFile = new URL('./serverinfo-emojis.json', import.meta.url);
const appEmojis = existsSync(emojiFile) ? JSON.parse(readFileSync(emojiFile, 'utf8')) : {};
const emoji = (key, fallback) => appEmojis[key]?.id ? `<:${appEmojis[key].name}:${appEmojis[key].id}>` : fallback;

export const serverInfoCommand = new SlashCommandBuilder()
  .setName('serverinfo').setDescription('Show information about this server.');

export function serverInfoPanel(guild, owner) {
  const created = Math.floor(guild.createdTimestamp / 1000);
  const roles = guild.roles.cache.filter(role => role.id !== guild.id).size;
  const ownerName = owner?.displayName ?? owner?.user?.username ?? 'Unknown';
  const ownerMention = guild.ownerId ? `<@${guild.ownerId}>` : 'Unknown';
  const text = content => new TextDisplayBuilder().setContent(content);
  const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(text(`## ${guild.name}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`${emoji('members', '🙋')} **${guild.memberCount.toLocaleString('en-US')}** members · ${emoji('created', '🕒')} created <t:${created}:R> (<t:${created}:f>)\n${emoji('owner', 'ℹ️')} Owned by ${ownerName} (${ownerMention})`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`### ${emoji('lightning', '⚡')} Server`))
    .addTextDisplayComponents(text(`${emoji('lightning', '⚡')} **${guild.channels.cache.size.toLocaleString('en-US')}** channels · ${emoji('roles', '🏠')} **${roles.toLocaleString('en-US')}** roles · ${emoji('emojis', '🗂️')} **${guild.emojis.cache.size.toLocaleString('en-US')}** emojis\n${emoji('boost', '✅')} Level ${guild.premiumTier ?? 0} · ${guild.premiumSubscriptionCount ?? 0} boosts`))
    .addTextDisplayComponents(text(`-# ${guild.id}`));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: { parse: [] } };
}

export async function handleServerInfo(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'serverinfo') return false;
  if (!interaction.guild) {
    await interaction.reply({ content: 'Use /serverinfo in a server.', flags: MessageFlags.Ephemeral });
    return true;
  }
  const owner = await interaction.guild.fetchOwner().catch(() => null);
  await interaction.reply(serverInfoPanel(interaction.guild, owner));
  return true;
}

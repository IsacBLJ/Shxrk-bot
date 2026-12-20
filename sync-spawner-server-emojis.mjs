import { writeFile } from 'node:fs/promises';
const token = process.env.DISCORD_TOKEN?.trim();
const guildId = process.env.DISCORD_SERVER_ID?.trim();
if (!token || !/^\d+$/.test(guildId ?? '')) throw new Error('Set DISCORD_TOKEN and DISCORD_SERVER_ID.');
const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/emojis`, {
  headers: { Authorization: `Bot ${token}` },
});
if (!response.ok) throw new Error(`Could not read server emojis (${response.status}).`);
const emojis = await response.json();
const names = {
  skeleton: 'mcskeletonhead', 'iron-golem': 'mcirongolemhead', creeper: 'mccreeperhead',
  'zombified-piglin': 'mczombiepiglin', blaze: 'mcblazehead', cow: 'mccouwhead',
  pig: 'mcpig', zombie: 'mcombiehead', spider: 'spmcspiderhead',
};
const mapping = {};
for (const [key, name] of Object.entries(names)) {
  const emoji = emojis.find(item => item.name === name && !item.roles?.length);
  if (!emoji) throw new Error(`Missing usable server emoji: ${name}`);
  mapping[key] = { name: emoji.name, id: emoji.id, animated: emoji.animated };
}
await writeFile(new URL('./spawner-server-emojis.json', import.meta.url),
  JSON.stringify({ guildId, emojis: mapping }, null, 2) + '\n');
console.log('Saved nine existing server spawner emojis.');

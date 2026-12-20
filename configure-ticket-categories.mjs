import { readFileSync, writeFileSync } from 'node:fs';

const token = process.env.DISCORD_TOKEN?.trim();
const guildId = process.env.DISCORD_SERVER_ID?.trim();
if (!token || !/^\d+$/.test(guildId ?? '')) throw new Error('Discord configuration is missing.');
const emojiConfig = JSON.parse(readFileSync('./ticket-emojis.json', 'utf8'));
if (emojiConfig.guildId !== guildId) throw new Error('Ticket emoji configuration belongs to a different server.');
const supportRoleId = '1538553558985875566';
const desired = [
  { value: 'support', name: '🛟 Support Tickets', id: '1538566100344635422' },
  { value: 'claim_giveaway', name: '🎁 Giveaway Claim', id: '1538565072127922309' },
  { value: 'sponsor_giveaway', name: '💎 Giveaway Sponsor', id: '1538565028314222742' },
  { value: 'report_member', name: '⚠️ Report Member' },
  { value: 'report_staff', name: '🔨 Report Staff' },
  { value: 'advertisement', name: '📣 Advertisement' },
];
const base = 'https://discord.com/api/v10';
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, { headers, ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`Discord request failed (${response.status}, code ${body.code ?? 'unknown'}).`);
  }
  return response.status === 204 ? null : response.json();
}

const [channels, bot] = await Promise.all([
  request(`/guilds/${guildId}/channels`),
  request('/users/@me'),
]);
const supportRole = await request(`/guilds/${guildId}/roles`);
if (!supportRole.some((role) => role.id === supportRoleId)) throw new Error('The configured support role is missing.');
const mapping = {};
for (const item of desired) {
  let category = item.id ? channels.find((channel) => channel.id === item.id && channel.type === 4) : null;
  if (category) {
    if (category.name !== item.name) {
      category = await request(`/channels/${category.id}`, { method: 'PATCH', body: JSON.stringify({ name: item.name }) });
      console.log(`Renamed the existing ${item.value} category.`);
    }
  } else {
    category = channels.find((channel) => channel.type === 4 && channel.name === item.name);
  }
  if (!category) {
    category = await request(`/guilds/${guildId}/channels`, {
      method: 'POST',
      body: JSON.stringify({
        name: item.name,
        type: 4,
        permission_overwrites: [
          { id: guildId, type: 0, deny: '1024' },
          { id: supportRoleId, type: 0, allow: '1024' },
          { id: bot.id, type: 1, allow: '1024' },
        ],
        reason: 'Create a dedicated ticket category.',
      }),
    });
    channels.push(category);
    console.log(`Created the ${item.value} category.`);
  }
  mapping[item.value] = category.id;
}

writeFileSync('./ticket-categories.json', `${JSON.stringify({ guildId, categories: mapping }, null, 2)}\n`, 'utf8');
console.log(`Saved ${Object.keys(mapping).length} ticket category routes.`);

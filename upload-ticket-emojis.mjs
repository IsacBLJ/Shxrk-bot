import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const token = process.env.DISCORD_TOKEN?.trim();
const guildId = process.env.DISCORD_SERVER_ID?.trim();
if (!token || !/^\d+$/.test(guildId ?? '')) {
  console.error('Set DISCORD_TOKEN and DISCORD_SERVER_ID in .env.');
  process.exit(1);
}

const emojiFiles = [
  ['ticket_center', 'magic-book.png'],
  ['ticket_support', 'support.png'],
  ['ticket_claim_giveaway', 'claim-giveaway.png'],
  ['ticket_sponsor_giveaway', 'sponsor-giveaway.png'],
  ['ticket_report_member', 'report-member.png'],
  ['ticket_report_staff', 'report-staff.png'],
  ['ticket_advertisement', 'advertisement.png'],
];
const endpoint = `https://discord.com/api/v10/guilds/${guildId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };

const listResponse = await fetch(endpoint, { headers: { Authorization: headers.Authorization } });
if (!listResponse.ok) {
  console.error(`Discord could not list server emojis (${listResponse.status}).`);
  process.exit(1);
}
const emojis = await listResponse.json();
const previousMapping = JSON.parse(await readFile(join(root, 'ticket-emojis.json'), 'utf8'));
const mapping = {
  guildId,
  center: null,
  ...(previousMapping.donut ? { donut: previousMapping.donut } : {}),
  categories: {},
};

for (const [name, filename] of emojiFiles) {
  const existing = emojis.find((emoji) => emoji.name === name);
  if (existing) {
    if (name === 'ticket_center') mapping.center = existing.id;
    else mapping.categories[name.replace('ticket_', '')] = existing.id;
    console.log(`Using existing :${name}:`);
    continue;
  }

  const image = `data:image/png;base64,${(await readFile(join(root, 'assets', 'ticket-emojis', filename))).toString('base64')}`;
  const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ name, image }) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    console.error(`Could not create :${name}: (${response.status}, Discord code ${body.code ?? 'unknown'}).`);
    if (response.status === 403 || body.code === 50013) console.error('The bot needs Manage Expressions permission in this server.');
    process.exit(1);
  }
  const created = await response.json();
  emojis.push(created);
  if (name === 'ticket_center') mapping.center = created.id;
  else mapping.categories[name.replace('ticket_', '')] = created.id;
  console.log(`Created :${name}:`);
}

await writeFile(join(root, 'ticket-emojis.json'), `${JSON.stringify(mapping, null, 2)}\n`);
console.log('Saved ticket emoji IDs to ticket-emojis.json.');

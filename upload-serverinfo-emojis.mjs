import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = dirname(fileURLToPath(import.meta.url));
const token = process.env.DISCORD_TOKEN?.trim();
const applicationId = token && Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(applicationId ?? '')) throw new Error('Set a valid DISCORD_TOKEN in .env.');
const endpoint = `https://discord.com/api/v10/applications/${applicationId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const list = await fetch(endpoint, { headers });
if (!list.ok) throw new Error(`Could not list application emojis (${list.status}).`);
const { items = [] } = await list.json();
const mapping = {};
for (const key of ['members', 'created', 'owner', 'lightning', 'roles', 'emojis', 'boost']) {
  const name = `serverinfo_${key}`;
  let emoji = items.find(item => item.name === name);
  if (!emoji) {
    const image = await sharp(join(root, 'assets', 'serverinfo-emojis', `${key}.png`))
      .resize(128, 128, { kernel: 'nearest' }).png().toBuffer();
    const response = await fetch(endpoint, { method: 'POST', headers,
      body: JSON.stringify({ name, image: `data:image/png;base64,${image.toString('base64')}` }) });
    if (!response.ok) throw new Error(`Could not create ${name} (${response.status}).`);
    emoji = await response.json();
  }
  mapping[key] = { name, id: emoji.id };
  console.log(`Ready: ${name}`);
}
await writeFile(join(root, 'serverinfo-emojis.json'), `${JSON.stringify(mapping, null, 2)}\n`);

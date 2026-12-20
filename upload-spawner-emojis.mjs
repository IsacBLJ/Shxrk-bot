import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import sharp from 'sharp';

const root = fileURLToPath(new URL('.', import.meta.url));
const token = process.env.DISCORD_TOKEN?.trim();
if (!token) throw new Error('Set DISCORD_TOKEN in .env.');
const appId = Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(appId)) throw new Error('Invalid application ID.');
const endpoint = `https://discord.com/api/v10/applications/${appId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
async function request(url, options = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const response = await fetch(url, { ...options, headers });
    if (response.status === 429) {
      const body = await response.json();
      await new Promise(resolve => setTimeout(resolve, Math.ceil((body.retry_after ?? 2) * 1000) + 100));
      continue;
    }
    if (!response.ok) throw new Error(`Discord application emoji request failed (${response.status}).`);
    return response.json();
  }
  throw new Error('Discord application emoji rate limit persisted.');
}
const source = JSON.parse(await readFile(join(root, 'spawner-server-emojis.json'), 'utf8'));
const { items = [] } = await request(endpoint);
const icons = { panel: source.panelEmoji, ...source.emojis };
const folder = join(root, 'assets', 'spawner-application-emojis');
await mkdir(folder, { recursive: true });
const mapping = {};
for (const [key, original] of Object.entries(icons)) {
  if (!original?.id) throw new Error('Missing source emoji for ' + key);
  const name = 'market_spawner_' + key.replaceAll('-', '_');
  let emoji = items.find(item => item.name === name);
  if (!emoji) {
    const response = await fetch(`https://cdn.discordapp.com/emojis/${original.id}.png?size=128&quality=lossless`);
    if (!response.ok) throw new Error(`Could not fetch ${key} emoji (${response.status}).`);
    const image = await sharp(Buffer.from(await response.arrayBuffer()))
      .resize(128, 128, { kernel: 'nearest' }).png().toBuffer();
    await writeFile(join(folder, key + '.png'), image);
    emoji = await request(endpoint, { method: 'POST', body: JSON.stringify({
      name, image: 'data:image/png;base64,' + image.toString('base64'),
    }) });
    items.push(emoji);
  }
  mapping[key] = { name, id: emoji.id };
  console.log('Ready: ' + name);
}
await writeFile(join(root, 'spawner-emojis.json'), JSON.stringify(mapping, null, 2) + '\n');
console.log('Saved ' + Object.keys(mapping).length + ' application emojis.');

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const token = process.env.DISCORD_TOKEN?.trim();
const applicationId = token && Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(applicationId ?? '')) throw new Error('Set a valid DISCORD_TOKEN in .env.');
const endpoint = `https://discord.com/api/v10/applications/${applicationId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const list = await fetch(endpoint, { headers });
if (!list.ok) throw new Error(`Could not list application emojis (${list.status}).`);
const { items = [] } = await list.json();
const mapping = {};
for (const key of ['history', 'price', 'trade', 'chart', 'star']) {
  const name = `market_${key}`;
  let emoji = items.find(item => item.name === name);
  if (!emoji) {
    const path = fileURLToPath(new URL(`./assets/trade-emojis/${key}.png`, import.meta.url));
    const image = await sharp(path).resize(128, 128, { kernel: 'nearest' }).png().toBuffer();
    const response = await fetch(endpoint, { method: 'POST', headers,
      body: JSON.stringify({ name, image: `data:image/png;base64,${image.toString('base64')}` }) });
    if (!response.ok) throw new Error(`Could not create ${name} (${response.status}).`);
    emoji = await response.json();
  }
  mapping[key] = { name, id: emoji.id };
  console.log(`Ready: ${name}`);
}
await writeFile(new URL('./trade-emojis.json', import.meta.url), `${JSON.stringify(mapping, null, 2)}\n`);

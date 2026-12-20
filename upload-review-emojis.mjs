import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const token = process.env.DISCORD_TOKEN?.trim();
const applicationId = token && Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(applicationId ?? '')) throw new Error('Missing Discord bot token.');
const endpoint = `https://discord.com/api/v10/applications/${applicationId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(endpoint, { headers });
if (!response.ok) throw new Error('Could not list application emojis.');
const { items = [] } = await response.json();
const mapping = {};
for (const [key, number] of Object.entries({ application: 650, builder: 469, ticket: 632, deny: 78 })) {
  const name = 'review_' + key;
  const path = new URL('./assets/application-emojis/review-' + key + '.png', import.meta.url);
  const source = new URL('./.emoji-search32/' + number + '.png', import.meta.url);
  await sharp(fileURLToPath(source)).png().toFile(fileURLToPath(path));
  let emoji = items.find(item => item.name === name);
  if (!emoji) {
    const image = await sharp(await (await import('node:fs/promises')).readFile(path)).resize(128, 128, { kernel: 'nearest' }).png().toBuffer();
    const result = await fetch(endpoint, { method: 'POST', headers,
      body: JSON.stringify({ name, image: 'data:image/png;base64,' + image.toString('base64') }) });
    if (!result.ok) throw new Error('Could not create ' + name + ' (' + result.status + ').');
    emoji = await result.json();
  }
  mapping[key] = { name, id: emoji.id };
}
await writeFile(new URL('./review-emojis.json', import.meta.url), JSON.stringify(mapping, null, 2) + '\n');

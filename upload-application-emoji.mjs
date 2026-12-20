import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = dirname(fileURLToPath(import.meta.url));
const token = process.env.DISCORD_TOKEN?.trim();
if (!token) {
  console.error('Set DISCORD_TOKEN in .env.');
  process.exit(1);
}

const applicationId = Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(applicationId)) {
  console.error('Could not read the Discord application ID from DISCORD_TOKEN.');
  process.exit(1);
}

const endpoint = `https://discord.com/api/v10/applications/${applicationId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const listResponse = await fetch(endpoint, { headers: { Authorization: headers.Authorization } });
if (!listResponse.ok) {
  console.error(`Discord could not list app emojis (${listResponse.status}).`);
  process.exit(1);
}

const { items = [] } = await listResponse.json();
let emoji = items.find((item) => item.name === 'builder_hammer');
if (!emoji) {
  const image = await sharp(join(root, 'assets', 'application-emojis', 'builder-hammer.png'))
    .resize(128, 128, { kernel: 'nearest' })
    .png()
    .toBuffer();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'builder_hammer',
      image: `data:image/png;base64,${image.toString('base64')}`,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    console.error(`Could not create the app emoji (${response.status}, Discord code ${body.code ?? 'unknown'}).`);
    process.exit(1);
  }
  emoji = await response.json();
}

const mapping = JSON.parse(await readFile(join(root, 'application-emojis.json'), 'utf8'));
mapping.builder_hammer = emoji.id;
await writeFile(join(root, 'application-emojis.json'), `${JSON.stringify(mapping, null, 2)}\n`);
console.log(`Saved app-only :builder_hammer: emoji ${emoji.id}.`);

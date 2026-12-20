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

const name = 'giveaway_claim';
const endpoint = `https://discord.com/api/v10/applications/${applicationId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const listResponse = await fetch(endpoint, { headers: { Authorization: headers.Authorization } });
if (!listResponse.ok) {
  console.error(`Discord could not list app emojis (${listResponse.status}).`);
  process.exit(1);
}

const { items = [] } = await listResponse.json();
let emoji = items.find((item) => item.name === name);
if (!emoji) {
  const image = await sharp(join(root, 'assets', 'application-emojis', 'giveaway-check.png'))
    .png().toBuffer();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name, image: `data:image/png;base64,${image.toString('base64')}` }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    console.error(`Could not create the app emoji (${response.status}, Discord code ${body.code ?? 'unknown'}).`);
    process.exit(1);
  }
  emoji = await response.json();
}

const mappingPath = join(root, 'application-emojis.json');
const mapping = JSON.parse(await readFile(mappingPath, 'utf8'));
mapping.giveaway_claim = emoji.id;
await writeFile(mappingPath, `${JSON.stringify(mapping, null, 2)}\n`);
console.log(`Saved app-only :giveaway_claim: emoji ${emoji.id}.`);

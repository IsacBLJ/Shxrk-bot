import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const token = process.env.DISCORD_TOKEN?.trim();
const appId = token && Buffer.from(token.split('.')[0], 'base64').toString('ascii');
if (!/^\d+$/.test(appId ?? '')) throw new Error('Missing Discord bot token.');
const endpoint = `https://discord.com/api/v10/applications/${appId}/emojis`;
const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
async function request(options = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const response = await fetch(endpoint, { ...options, headers });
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
const { items = [] } = await request();
const files = { center: 'magic-book.png', support: 'support.png', claim_giveaway: 'claim-giveaway.png',
  sponsor_giveaway: 'sponsor-giveaway.png', report_member: 'report-member.png',
  report_staff: 'report-staff.png', advertisement: 'advertisement.png' };
const mapping = { applicationOwned: true, center: null, categories: {} };
for (const [key, file] of Object.entries(files)) {
  const name = key === 'center' ? 'ticket_center' : `ticket_${key}`;
  let emoji = items.find(item => item.name === name);
  if (!emoji) {
    const source = await readFile(new URL(`./assets/ticket-emojis/${file}`, import.meta.url));
    const image = await sharp(source).resize(128, 128, { kernel: 'nearest', fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    emoji = await request({ method: 'POST', body: JSON.stringify({ name,
      image: 'data:image/png;base64,' + image.toString('base64') }) });
    items.push(emoji);
  }
  if (key === 'center') mapping.center = emoji.id;
  else mapping.categories[key] = emoji.id;
  console.log('Ready: ' + name);
}
await writeFile(new URL('./ticket-emojis.json', import.meta.url), JSON.stringify(mapping, null, 2) + '\n');

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MessageFlags } from 'discord.js';

test('replying to a bot panel preserves its components and routes its buttons', async () => {
  const root = dirname(fileURLToPath(import.meta.url));
  const dir = mkdtempSync(join(root, '.bot-check-'));
  let sticky;
  try {
    copyFileSync(join(root, 'stickmsg.js'), join(dir, 'stickmsg.js'));
    sticky = await import(pathToFileURL(join(dir, 'stickmsg.js')).href);
    const sent = [], edits = [];
    const components = [{ toJSON: () => ({ type: 17, components: [
      { type: 10, content: 'Panel' }, { type: 1, components: [{ type: 2, style: 1, custom_id: 'test:button', label: 'Click' }] },
    ] }) }];
    const source = { id: 'source', channelId: 'channel', author: { id: 'bot' }, content: '', embeds: [], components,
      attachments: new Map(), flags: { has: flag => flag === MessageFlags.IsComponentsV2 }, edit: async p => edits.push(p) };
    const channel = { id: 'channel', guildId: 'guild', send: async p => { sent.push(p); return { id: 'sticky' }; },
      messages: { fetch: async id => { assert.equal(id, 'source'); return source; } } };
    const message = { content: '!stickmsg', guildId: 'guild', channelId: 'channel', channel,
      client: { user: { id: 'bot' } }, reference: {}, fetchReference: async () => source,
      reply: async p => { throw Error(JSON.stringify(p)); } };
    assert.equal(await sticky.handleStickyPrefix(message), true);
    assert.equal(sent[0].flags, MessageFlags.IsComponentsV2);
    assert.equal(sent[0].components[0].components[1].components[0].custom_id, 'test:button');
    let updated;
    const interaction = sticky.routeStickyPanelInteraction({ guildId: 'guild', channelId: 'channel', channel,
      message: { id: 'sticky' }, update: async p => { updated = p; } });
    assert.equal(interaction.message.id, 'source');
    await interaction.update({ content: 'Updated' });
    assert.equal(updated.content, 'Updated');
    assert.equal(edits[0].content, 'Updated');
  } finally { sticky?.closeStickyStore(); rmSync(dir, { recursive: true, force: true }); }
});

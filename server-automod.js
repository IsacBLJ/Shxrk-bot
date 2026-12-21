import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { ActionRowBuilder, AttachmentBuilder, AutoModerationActionType, AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType, AutoModerationRuleTriggerType, ButtonBuilder, ButtonStyle,
  EmbedBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { hasBotAdminRole } from './admin-role.js';

const categories = {
  Slurs: [],
  Racist: ['racial supremacy', 'white supremacy', 'ethnic cleansing', 'n-word', 'n word', 'nword'],
  Disrespect: ['idiot', 'moron', 'shut up'],
  Profanity: [],
  Spam: ['discord.gg/free-nitro'],
  Scams: ['free nitro generator', 'claim your free nitro'],
  Custom: [],
};
// Discord uses case-insensitive Rust regexes. The marker lets admins remove this filter.
const nWordPattern = String.raw`\bn[\s._*-]*[i1!][\s._*-]*g[\s._*-]*g[\s._*-]*(?:[e3][\s._*-]*r|a)s?\b`;
const automodSettingsVersion = 2;
let database;
function db() {
  if (!database) {
    database = new DatabaseSync('server-automod.sqlite');
    database.exec(`CREATE TABLE IF NOT EXISTS automod_settings (
      guild_id TEXT PRIMARY KEY, settings TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS automod_rules (
      guild_id TEXT NOT NULL, kind TEXT NOT NULL, rule_id TEXT NOT NULL, PRIMARY KEY(guild_id, kind)
    );`);
  }
  return database;
}
function load(guildId) {
  const row = db().prepare('SELECT settings FROM automod_settings WHERE guild_id = ?').get(guildId);
  if (row) {
    const settings = JSON.parse(row.settings);
    if ((settings.version ?? 1) < automodSettingsVersion) {
      const racist = settings.categories.Racist;
      racist.words = [...new Set([...racist.words, 'n-word', 'n word', 'nword'])];
      settings.version = automodSettingsVersion;
      save(guildId, settings);
    }
    return settings;
  }
  return {
    version: automodSettingsVersion,
    categories: Object.fromEntries(Object.entries(categories).map(([name, words]) => [name, { enabled: false, words: [...words] }])),
    images: [],
  };
}
function save(guildId, settings) {
  db().prepare('INSERT OR REPLACE INTO automod_settings VALUES (?, ?)').run(guildId, JSON.stringify(settings));
}
const allowed = (member, guildId) => hasBotAdminRole(member, guildId) || Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));
const locks = new Map();
function serialize(guildId, fn) {
  const task = (locks.get(guildId) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(guildId, task);
  return task.finally(() => { if (locks.get(guildId) === task) locks.delete(guildId); });
}
export const automodCommand = new SlashCommandBuilder().setName('automod')
  .setDescription('Configure protected words and images.');

async function syncRules(guild, settings) {
  const words = [...new Set(Object.values(settings.categories).filter(c => c.enabled).flatMap(c => c.words))];
  const nWordEnabled = settings.categories.Racist.enabled && settings.categories.Racist.words.includes('n-word');
  if (words.length > 1000) throw new Error('Discord allows up to 1,000 keywords per rule.');
  const presets = [];
  if (settings.categories.Slurs.enabled) presets.push(AutoModerationRuleKeywordPresetType.Slurs);
  if (settings.categories.Profanity.enabled) presets.push(AutoModerationRuleKeywordPresetType.Profanity);
  const rules = await guild.autoModerationRules.fetch();
  for (const [kind, type, metadata, enabled] of [
    ['words', AutoModerationRuleTriggerType.Keyword, { keywordFilter: words,
      ...(nWordEnabled ? { regexPatterns: [nWordPattern] } : {}) }, words.length > 0],
    ['presets', AutoModerationRuleTriggerType.KeywordPreset, { presets }, presets.length > 0],
  ]) {
    const saved = db().prepare('SELECT rule_id FROM automod_rules WHERE guild_id = ? AND kind = ?').get(guild.id, kind);
    const existing = saved ? rules.get(saved.rule_id) : null;
    if (!enabled) {
      if (existing?.enabled) await existing.edit({ enabled: false, reason: 'AutoMod category disabled' });
      continue;
    }
    const options = { name: 'Manager AutoMod ' + kind, eventType: AutoModerationRuleEventType.MessageSend,
      triggerMetadata: metadata, actions: [{ type: AutoModerationActionType.BlockMessage,
        metadata: { customMessage: 'This message was blocked by the server AutoMod.' } }],
      enabled: true, reason: 'Update server AutoMod settings' };
    const rule = existing ? await existing.edit(options) : await guild.autoModerationRules.create({ ...options, triggerType: type });
    db().prepare('INSERT OR REPLACE INTO automod_rules VALUES (?, ?, ?)').run(guild.id, kind, rule.id);
  }
}
async function update(guild, change, sync = true) {
  return serialize(guild.id, async () => {
    const previous = load(guild.id), next = structuredClone(previous);
    const result = await change(next);
    if (sync) {
      try { await syncRules(guild, next); }
      catch (error) {
        await syncRules(guild, previous).catch(() => {});
        throw error;
      }
    }
    save(guild.id, next);
    return { settings: next, result };
  });
}
export async function restoreServerAutomod(guild) {
  if (!db().prepare('SELECT guild_id FROM automod_settings WHERE guild_id = ?').get(guild.id)) return;
  await serialize(guild.id, () => syncRules(guild, load(guild.id)));
}

export function parseAutomodWords(text) {
  const words = [...new Set(String(text).split(/[\n,]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];
  if (words.some(w => w.length > 60 || /[\r\n]/.test(w))) throw new Error('Each word or phrase must be at most 60 characters.');
  if (words.length > 100) throw new Error('Add at most 100 words at a time.');
  return words;
}
export async function imageFingerprint(bytes, preview = false) {
  const image = sharp(bytes, { limitInputPixels: 25_000_000, animated: false }).rotate();
  const meta = await image.metadata();
  if (!['png', 'jpeg', 'webp', 'gif', 'avif'].includes(meta.format)) throw new Error('Unsupported image format.');
  const pixels = await image.flatten({ background: '#ffffff' }).resize(16, 16, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const result = { sha: createHash('sha256').update(bytes).digest('hex'), pixels: pixels.toString('base64'),
    aspect: (meta.width ?? 1) / (meta.height ?? 1) };
  if (preview) result.preview = (await sharp(bytes, { limitInputPixels: 25_000_000 }).rotate()
    .resize(160, 160, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()).toString('base64');
  return result;
}
export function sameAutomodImage(a, b) {
  if (a.sha === b.sha) return true;
  const x = Buffer.from(a.pixels, 'base64'), y = Buffer.from(b.pixels, 'base64');
  if (x.length !== 768 || y.length !== x.length) return false;
  if (!a.aspect || !b.aspect || Math.abs(a.aspect / b.aspect - 1) > 0.02) return false;
  let difference = 0, variation = 0;
  for (let i = 0; i < x.length; i++) {
    difference += Math.abs(x[i] - y[i]);
    if (i >= 3) variation += Math.abs(x[i] - x[i - 3]);
  }
  if (variation / x.length < 2) return false;
  return difference / x.length <= 2;
}
function isImage(a) {
  return /^image\//i.test(a.contentType ?? '') || /\.(png|jpe?g|webp|gif|avif)$/i.test(a.name ?? '');
}
async function fingerprintAttachment(attachment, preview = false) {
  const url = new URL(attachment.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname))
    throw new Error('Only Discord image attachments are supported.');
  if (attachment.size > 8 * 1024 * 1024) throw new Error('Images must be at most 8 MB.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) throw new Error('Could not download the Discord image.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error('Images must be at most 8 MB.');
    chunks.push(chunk);
  }
  return imageFingerprint(Buffer.concat(chunks), preview);
}
async function imageEntries(message) {
  const entries = [];
  for (const attachment of message.attachments.values()) {
    if (!isImage(attachment)) continue;
    const fingerprint = await fingerprintAttachment(attachment, true);
    entries.push({ id: randomUUID(), name: attachment.name ?? 'Image', link: message.url, ...fingerprint });
  }
  return entries;
}
function addImages(settings, images) {
  let count = 0;
  for (const image of images) if (!settings.images.some(i => sameAutomodImage(i, image))) {
    settings.images.push(image); count++;
  }
  return count;
}
function addWords(settings, category, words) {
  const entry = settings.categories[category];
  const before = entry.words.length;
  entry.words = [...new Set([...entry.words, ...words])];
  entry.enabled = true;
  return entry.words.length - before;
}
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const itemToken = id => createHash('sha256').update(id).digest('hex').slice(0, 16);
const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
function panel(guildId, owner, category = 'Slurs', view = 'overview', page = 0, selected = '', notice = '') {
  const settings = load(guildId), entry = settings.categories[category] ?? settings.categories.Slurs;
  if (view === 'overview') {
    const prefix = 'am:' + owner + ':' + category + ':overview:0';
    const names = Object.keys(categories);
    const embed = new EmbedBuilder().setColor(0xd4af37).setTitle('AutoMod Settings')
      .setDescription('Toggle each category below. Select a category to see its full word list or edit it. The Racist category’s n-word filter also matches capitalization and common spaced variations.\n\n' +
        names.map(name => {
          const c = settings.categories[name];
          const preview = c.words.slice(0, 6).map(w => w.replace(/[\x60*~_]/g, '\\$&')).join(', ');
          const preset = ['Slurs', 'Profanity'].includes(name) ? ' · Discord preset' : '';
          return `**${name}** · ${c.enabled ? '🟢 On' : '🔴 Off'}${preset}\n${preview || '*No custom words*'}${c.words.length > 6 ? ` … (+${c.words.length - 6} more)` : ''}`;
        }).join('\n\n') + (notice ? '\n\n' + notice : ''));
    const toggles = names.map(name => button('am:' + owner + ':' + name + ':overview:0:toggle',
      name + ' · ' + (settings.categories[name].enabled ? 'On' : 'Off'),
      settings.categories[name].enabled ? ButtonStyle.Success : ButtonStyle.Secondary));
    const select = new StringSelectMenuBuilder().setCustomId(prefix + ':category').setPlaceholder('Manage category words')
      .addOptions(names.map(name => ({ label: name, value: name })));
    return { embeds: [embed], components: [row(...toggles.slice(0, 4)), row(...toggles.slice(4)), row(select),
      row(button(prefix + ':view', 'Manage images'))], allowedMentions: { parse: [] }, attachments: [] };
  }
  const items = view === 'images' ? settings.images : entry.words.map(word => ({ id: word, name: word }));
  const pages = Math.max(1, Math.ceil(items.length / 10));
  page = Math.max(0, Math.min(page, pages - 1));
  const visible = items.slice(page * 10, page * 10 + 10);
  const prefix = 'am:' + owner + ':' + category + ':' + view + ':' + page;
  const embed = new EmbedBuilder().setColor(0xd4af37).setTitle('AutoMod Settings')
    .setDescription('Choose a category to manage its words. Image matches are deleted and receive a 5-day timeout.\n\n' +
      Object.entries(settings.categories).map(([name, c]) => `**${name}** · ${c.enabled ? 'On' : 'Off'} · ${c.words.length} custom words`).join('\n') +
      `\n\n**${view === 'images' ? 'Saved images' : category + ' words'}** · Page ${page + 1}/${pages}\n` +
      (visible.length ? visible.map((item, i) => `${page * 10 + i + 1}. ` + (view === 'images'
        ? `[${item.name.replace(/[\[\]\\]/g, '')}](${item.link})` : item.name.replace(/[\x60*~_]/g, '\\$&'))).join('\n') : '*Nothing saved here yet.*') +
      (view === 'words' && category === 'Racist' && entry.words.includes('n-word')
        ? '\n\nThe n-word entry also filters common variations. Remove it to disable that extra filter.' : '') +
      (notice ? '\n\n' + notice : ''));
  const categorySelect = new StringSelectMenuBuilder().setCustomId(prefix + ':category').setPlaceholder('Choose category')
    .addOptions(Object.keys(categories).map(name => ({ label: name, value: name, default: name === category })));
  const controls = [row(categorySelect), row(
    button(prefix + ':toggle', entry.enabled ? 'Disable category' : 'Enable category', entry.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
    button(prefix + ':words', 'Add words', ButtonStyle.Primary),
    button(prefix + ':image', 'Add image', ButtonStyle.Primary),
    button(prefix + ':view', view === 'images' ? 'View words' : 'View images'),
  )];
  if (visible.length) controls.push(row(new StringSelectMenuBuilder().setCustomId(prefix + ':select')
    .setPlaceholder('Select an item to remove').addOptions(visible.map(item => ({
      label: item.name.slice(0, 100), value: itemToken(item.id), default: itemToken(item.id) === selected,
    })))));
  controls.push(row(button(prefix + ':trash:' + (selected || 'none'), '🗑 Remove', ButtonStyle.Danger, !selected),
    button(prefix + ':prev', 'Previous', ButtonStyle.Secondary, page === 0),
    button(prefix + ':next', 'Next', ButtonStyle.Secondary, page >= pages - 1),
    button(prefix + ':home', 'Categories')));
  const payload = { embeds: [embed], components: controls, allowedMentions: { parse: [] }, attachments: [] };
  const preview = view === 'images' ? (visible.find(item => itemToken(item.id) === selected) ?? visible[0]) : null;
  if (preview?.preview) {
    embed.setThumbnail('attachment://automod-preview.png');
    payload.files = [new AttachmentBuilder(Buffer.from(preview.preview, 'base64'), { name: 'automod-preview.png' })];
  }
  return payload;
}
function modal(id, title, label, placeholder) {
  return new ModalBuilder().setCustomId(id).setTitle(title).addComponents(row(
    new TextInputBuilder().setCustomId('value').setLabel(label).setPlaceholder(placeholder)
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)));
}
function failure(error) {
  console.error('AutoMod update failed.', error.code ?? error.message);
  return error.message?.startsWith('Each ') || error.message?.startsWith('Add at most') || error.message?.startsWith('Discord allows')
    ? error.message : 'Could not update AutoMod. Check the bot’s Manage Server permission, AutoMod rule slots and image access.';
}
async function referencedMessage(guild, link, member) {
  const match = link.trim().match(/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?$/);
  if (!match || match[1] !== guild.id) throw new Error('Invalid message link');
  const channel = await guild.channels.fetch(match[2]);
  if (!channel?.isTextBased() || !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)) throw new Error('Channel unavailable');
  return channel.messages.fetch(match[3]);
}
export async function handleServerAutomodInteraction(i) {
  if (!(i.isChatInputCommand() && i.commandName === 'automod') && !i.customId?.startsWith('am:')) return false;
  if (!i.guild || !allowed(i.member, i.guildId)) {
    await i.reply({ content: 'You need permission to manage AutoMod.', flags: MessageFlags.Ephemeral }); return true;
  }
  if (i.isChatInputCommand()) {
    await i.reply({ ...panel(i.guildId, i.user.id), flags: MessageFlags.Ephemeral }); return true;
  }
  const [, owner, category, view, pageText, action] = i.customId.split(':');
  const page = Number(pageText);
  if (owner !== i.user.id || !Object.hasOwn(categories, category) || !['overview', 'words', 'images'].includes(view) || !Number.isInteger(page)) {
    await i.reply({ content: 'Open your own AutoMod panel.', flags: MessageFlags.Ephemeral }); return true;
  }
  if (i.isButton() && ['words', 'image'].includes(action)) {
    await i.showModal(action === 'words'
      ? modal(i.customId + ':submit', 'Add AutoMod words', 'Words or phrases', 'One per line or separated by commas')
      : modal(i.customId + ':submit', 'Add AutoMod image', 'Discord message link', 'Link to a message containing the image'));
    return true;
  }
  if (i.isModalSubmit()) {
    await i.deferUpdate();
    try {
      const value = i.fields.getTextInputValue('value');
      if (action === 'words') {
        const words = parseAutomodWords(value);
        await update(i.guild, s => addWords(s, category, words));
      } else if (action === 'image') {
        const message = await referencedMessage(i.guild, value, i.member);
        const images = await imageEntries(message);
        if (!images.length) throw new Error('No image attachments');
        await update(i.guild, s => addImages(s, images), false);
      }
      await i.editReply(panel(i.guildId, owner, category, action === 'image' ? 'images' : 'words', 0, '', 'Saved.'));
    } catch (error) { await i.editReply(panel(i.guildId, owner, category, view, page, '', failure(error))); }
    return true;
  }
  if (i.isStringSelectMenu() && action === 'category') {
    const next = i.values[0];
    if (Object.hasOwn(categories, next)) await i.update(panel(i.guildId, owner, next, 'words'));
    else await i.deferUpdate();
    return true;
  }
  if (i.isStringSelectMenu() && action === 'select') {
    await i.update(panel(i.guildId, owner, category, view, page, i.values[0])); return true;
  }
  if (i.isButton() && action === 'home') {
    await i.update(panel(i.guildId, owner)); return true;
  }
  if (i.isButton() && ['view', 'prev', 'next'].includes(action)) {
    await i.update(panel(i.guildId, owner, category, action === 'view' ? (view === 'images' ? 'words' : 'images') : view,
      action === 'view' ? 0 : page + (action === 'next' ? 1 : -1))); return true;
  }
  if (i.isButton() && action === 'toggle') {
    await i.deferUpdate();
    try {
      await update(i.guild, s => { s.categories[category].enabled = !s.categories[category].enabled; });
      await i.editReply(panel(i.guildId, owner, category, view, page));
    } catch (error) { await i.editReply(panel(i.guildId, owner, category, view, page, '', failure(error))); }
    return true;
  }
  if (i.isButton() && action === 'trash') {
    const token = i.customId.split(':')[6];
    if (!token || token === 'none') {
      await i.reply({ content: 'Select an item first.', flags: MessageFlags.Ephemeral }); return true;
    }
    await i.deferUpdate();
    try {
      const { result } = await update(i.guild, s => {
        if (view === 'images') {
          const index = s.images.findIndex(image => itemToken(image.id) === token);
          if (index < 0) return false;
          s.images.splice(index, 1); return true;
        }
        const words = s.categories[category].words;
        const index = words.findIndex(word => itemToken(word) === token);
        if (index < 0) return false;
        words.splice(index, 1); return true;
      }, view !== 'images');
      await i.editReply(panel(i.guildId, owner, category, view, page, '', result ? 'Removed.' : 'That item was already removed.'));
    } catch (error) { await i.editReply(panel(i.guildId, owner, category, view, page, '', failure(error))); }
    return true;
  }
  await i.reply({ content: 'Open a fresh AutoMod panel.', flags: MessageFlags.Ephemeral }); return true;
}

export async function handleAutomodPrefix(message) {
  const match = message.content.trim().match(/^!automod\s+(add|remove)(?:\s+(\w+))?$/i);
  if (!match || !message.guild || message.author.bot) return false;
  const reply = content => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!allowed(message.member, message.guildId)) {
    await reply('You need permission to manage AutoMod.'); return true;
  }
  const action = match[1].toLowerCase();
  const category = match[2] ? Object.keys(categories).find(c => c.toLowerCase() === match[2].toLowerCase()) : null;
  if (match[2] && !category) {
    await reply('Unknown category. Choose ' + Object.keys(categories).join(', ') + '.'); return true;
  }
  if (!message.reference?.messageId) {
    await reply('Reply to a message with `!automod ' + action + '` to ' + action + ' its words and images.'); return true;
  }
  try {
    const source = await message.fetchReference();
    const words = parseAutomodWords(source.content ?? '');
    const images = await imageEntries(source);
    if (!words.length && !images.length) { await reply('That message has no text or supported images.'); return true; }
    const { result } = await update(message.guild, settings => {
      let wordCount = 0, imageCount = 0;
      if (action === 'add') {
        if (words.length) wordCount = addWords(settings, category ?? 'Custom', words);
        imageCount = addImages(settings, images);
      } else {
        const targets = category ? [settings.categories[category]] : Object.values(settings.categories);
        for (const target of targets) {
          const before = target.words.length;
          target.words = target.words.filter(word => !words.includes(word));
          wordCount += before - target.words.length;
        }
        const before = settings.images.length;
        settings.images = settings.images.filter(image => !images.some(other => sameAutomodImage(image, other)));
        imageCount = before - settings.images.length;
      }
      return { wordCount, imageCount };
    }, words.length > 0);
    await reply(`${action === 'add' ? 'Added' : 'Removed'} ${result.wordCount} words and ${result.imageCount} images.`);
  } catch (error) { await reply(failure(error)); }
  return true;
}

export async function enforceAutomodImages(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system || !message.attachments?.size) return false;
  const settings = load(message.guildId);
  if (!settings.images.length) return false;
  for (const attachment of message.attachments.values()) {
    if (!isImage(attachment)) continue;
    let fingerprint;
    try { fingerprint = await fingerprintAttachment(attachment); }
    catch (error) { console.warn('Could not inspect image attachment.', error.code ?? error.message); continue; }
    if (!settings.images.some(image => sameAutomodImage(image, fingerprint))) continue;
    try { await message.delete(); }
    catch (error) { console.error('Could not delete blocked image.', error.code ?? error.message); }
    const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
    let timedOut = false;
    try {
      if (!member?.moderatable) throw new Error('Member cannot be timed out');
      await member.timeout(5 * 24 * 60 * 60 * 1000, 'AutoMod blocked image');
      timedOut = true;
    } catch (error) { console.error('Could not time out blocked image sender.', error.code ?? error.message); }
    await message.channel.send({ content: timedOut
      ? '🚫 A blocked image was removed. The sender has been timed out for 5 days.'
      : '🚫 A blocked image was detected. I could not time out the sender; check my permissions and role position.',
      allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  }
  return false;
}

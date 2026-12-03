// backstories.js — Reads each character's thread in the character channel
// (🧝┆soh-postaci, characterThreads.js) for backstories: Google Doc links,
// Google Drive file links, and .docx / .pdf attachments. Each one is tied to
// the character the thread belongs to (db/backstories.js), and Grimbold keeps
// a copy: the Google Doc's text and formatting (as Chronicles does), the file
// itself, and a .docx turned into formatted text to read in the panel.
//
// Read over the REST API like Chronicles: threads with new messages every few
// minutes, every thread's whole history when a DM presses Import. Discord
// only sends what messages say (attachments too) with the Message Content
// Intent switched on. Nothing is posted to the threads.

'use strict';

const db = require('./db');
const chronicles = require('./chronicles');
const { chooseThread, characterChannelId } = require('./characterThreads');
const { cleanDocHtml } = require('./docHtml');

const POLL_MINUTES = 10;
const FETCH_TIMEOUT_MS = 30000;

let client = null;
let running = false;

// ─── Files ──────────────────────────────────────────────────────────────────

async function download(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GrimboldBot)' } });
  if (!response.ok) throw new Error(`The file's server answered ${response.status}`);
  const length = Number(response.headers.get('content-length')) || 0;
  if (length > db.BACKSTORY_MAX_FILE_BYTES) throw new Error('Too large to keep (over 25 MB).');
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') || '',
    disposition: response.headers.get('content-disposition') || ''
  };
}

// What a file is by its first bytes: 'pdf' | 'docx' (a zip) | null.
function sniff(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) return 'docx';
  return null;
}

// A .docx as safe formatted HTML and plain text (mammoth; pictures left out).
async function readDocx(buffer) {
  const mammoth = require('mammoth');
  const noImages = mammoth.images.imgElement(() => ({ src: '' }));
  const [converted, raw] = await Promise.all([
    mammoth.convertToHtml({ buffer }, { convertImage: noImages }),
    mammoth.extractRawText({ buffer })
  ]);
  const text = String(raw.value || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { html: cleanDocHtml(`<body>${converted.value || ''}</body>`), text };
}

// A downloaded file → what saveBackstoryCopy keeps.
async function copyOfFile(buffer, { fileName, expected }) {
  const format = sniff(buffer) || expected;
  if (format !== 'pdf' && format !== 'docx') throw new Error('Not a .docx or .pdf file.');
  if (format === 'pdf') return { buffer, format, fileName, access: 'public' };
  try {
    const { html, text } = await readDocx(buffer);
    return { buffer, format, fileName, html, text, access: 'public' };
  } catch (error) {
    // Kept to download even when it can't be read in the panel.
    return { buffer, format, fileName, access: 'public', error: `Could not read the .docx: ${error.message}` };
  }
}

function fileNameFrom(disposition) {
  const star = String(disposition).match(/filename\*=UTF-8''([^;]+)/i);
  if (star) { try { return decodeURIComponent(star[1].trim()); } catch { /* fall through */ } }
  const plain = String(disposition).match(/filename="?([^";]+)"?/i);
  return plain ? plain[1].trim() : null;
}

// A Google Drive file (an uploaded .docx or .pdf, or a Word file opened in
// Docs) shared with anyone with the link. Google's sign-in or virus-scan page
// instead of the file: restricted.
async function driveCopy(id) {
  const file = await download(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`);
  if (/text\/html/i.test(file.contentType) || !sniff(file.buffer)) return { access: 'restricted' };
  const fileName = fileNameFrom(file.disposition);
  const copy = await copyOfFile(file.buffer, { fileName });
  return { ...copy, title: fileName ? fileName.replace(/\.(docx|pdf)$/i, '') : null };
}

// The message again, for an attachment whose Discord link has run out.
async function freshAttachmentUrl(backstory) {
  if (!client || !backstory.thread_id || !backstory.message_id) return null;
  const thread = await client.channels.fetch(backstory.thread_id).catch(() => null);
  const message = thread && thread.messages ? await thread.messages.fetch(backstory.message_id).catch(() => null) : null;
  if (!message || !message.attachments) return null;
  const id = backstory.source_key.replace(/^att:/, '');
  const attachment = message.attachments.get ? message.attachments.get(id) : null;
  return attachment ? attachment.url : null;
}

// Fetches the backstory again and keeps the copy. attachmentUrl: the link
// from the message just read (Discord's links run out after a day).
async function refreshBackstory(id, { attachmentUrl } = {}) {
  const backstory = db.getBackstoryForBot(id);
  if (!backstory) throw new Error('Backstory not found.');
  try {
    if (backstory.source === 'gdoc') {
      const copy = await chronicles.fetchDocCopy(backstory.source_key);
      if (copy.access === 'public') return db.saveBackstoryCopy(backstory.id, copy);
      // A Word file opened in Google Docs isn't a Google Doc: Drive hands it out.
      if (!backstory.source_key.startsWith('pub:')) {
        const file = await driveCopy(backstory.source_key).catch(() => ({ access: 'restricted' }));
        if (file.access === 'public') return db.saveBackstoryCopy(backstory.id, file);
      }
      // A doc made private keeps the copy Grimbold already has.
      return db.saveBackstoryCopy(backstory.id, { access: 'restricted' });
    }
    if (backstory.source === 'drive') {
      const copy = await driveCopy(backstory.source_key.replace(/^drive:/, ''));
      return db.saveBackstoryCopy(backstory.id, copy.access === 'public' ? copy : { access: 'restricted' });
    }
    // An attachment: the kept file is read again, else downloaded from Discord.
    const kept = db.backstoryFilePath(backstory);
    let buffer = kept ? require('fs').readFileSync(kept) : null;
    if (!buffer) {
      const url = attachmentUrl || await freshAttachmentUrl(backstory) || backstory.url;
      if (!url) throw new Error('The attachment is gone from Discord.');
      buffer = (await download(url)).buffer;
    }
    const copy = await copyOfFile(buffer, { fileName: backstory.file_name, expected: backstory.source });
    return db.saveBackstoryCopy(backstory.id, kept ? { ...copy, buffer: null } : copy);
  } catch (error) {
    db.saveBackstoryCopy(backstory.id, { error: error.message });
    throw error;
  }
}

// ─── Discord ────────────────────────────────────────────────────────────────

function attachmentsOf(message) {
  const list = message.attachments ? [...(message.attachments.values ? message.attachments.values() : message.attachments)] : [];
  return list.map(attachment => ({ id: attachment.id, name: attachment.name, contentType: attachment.contentType, size: attachment.size, url: attachment.url }));
}

// One message in a character's thread: its backstories recorded.
// Returns [{ backstory, attachmentUrl }] for the new ones.
function recordMessage(message, { thread, characterId }) {
  const author = message.author || {};
  if (author.bot) return [];
  const created = [];
  for (const found of db.backstoriesInMessage({ text: chronicles.messageText(message), attachments: attachmentsOf(message) })) {
    if (found.attachment && found.attachment.size > db.BACKSTORY_MAX_FILE_BYTES) continue;
    const result = db.recordBackstory({
      source: found.source,
      key: found.key,
      url: found.source === 'gdoc' || found.source === 'drive' ? found.url : null,
      fileName: found.fileName,
      title: found.source === 'gdoc' ? chronicles.embedTitle(message, found.key)
        : found.fileName ? found.fileName.replace(/\.(docx|pdf)$/i, '') : null,
      characterId,
      threadId: thread.id,
      guildId: message.guildId || thread.guildId || null,
      messageId: message.id,
      posterDiscordId: author.id || null,
      posterTag: (message.member && message.member.displayName) || author.globalName || author.username || null,
      postedAt: message.createdAt ? new Date(message.createdAt).toISOString() : null,
      messageText: message.content || ''
    });
    if (result.created) created.push({ backstory: result.backstory, attachmentUrl: found.attachment ? found.attachment.url : null });
  }
  return created;
}

// The character channel's threads, each with the character it belongs to.
// A character without a stored thread gets the one Grimbold would pick for his
// notes (characterThreads.js), and keeps it. all: archived threads too.
async function characterThreads(channel, { all }) {
  const threads = new Map();
  const active = await channel.threads.fetchActive().catch(() => null);
  if (active) active.threads.forEach(thread => { if (!thread.parentId || thread.parentId === channel.id) threads.set(thread.id, thread); });
  let before;
  for (let page = 0; page < (all ? 50 : 1); page += 1) {
    const result = await channel.threads.fetchArchived({ limit: 100, before }).catch(() => null);
    if (!result || !result.threads.size) break;
    result.threads.forEach(thread => threads.set(thread.id, thread));
    if (!result.hasMore) break;
    before = [...result.threads.values()].pop().id;
  }
  const characters = db.prepare(`
    SELECT c.id, c.name, c.discord_thread_id, p.discord_id
    FROM characters c JOIN players p ON p.id = c.player_id
  `).all();
  const owner = new Map(characters.filter(character => character.discord_thread_id).map(character => [String(character.discord_thread_id), character.id]));
  const list = [...threads.values()].map(thread => ({ id: thread.id, name: thread.name, ownerId: thread.ownerId, entry: thread }));
  for (const character of characters.filter(entry => !entry.discord_thread_id)) {
    const free = list.filter(thread => !owner.has(String(thread.id)));
    const thread = chooseThread(free, { name: character.name, playerDiscordId: character.discord_id });
    if (!thread) continue;
    db.prepare('UPDATE characters SET discord_thread_id = ? WHERE id = ?').run(thread.id, character.id);
    owner.set(String(thread.id), character.id);
  }
  return list.filter(thread => owner.has(String(thread.id))).map(thread => ({ thread: thread.entry, characterId: owner.get(String(thread.id)) }));
}

// Reads the threads. all: every message of every thread (Import), else the
// latest 50 of the threads with something new. Returns { threads, messages,
// found: [{ backstory, attachmentUrl }], contentMissing }.
async function scanThreads({ all = false } = {}) {
  if (!client || (typeof client.isReady === 'function' && !client.isReady())) throw new Error('The Discord bot is not connected right now.');
  const channel = await client.channels.fetch(characterChannelId()).catch(() => null);
  if (!channel || !channel.threads) throw new Error(`Grimbold cannot see the character channel (${characterChannelId()}): give him View Channel and Read Message History there.`);
  const seen = db.getBackstoryThreadsSeen();
  const stats = { threads: 0, messages: 0, empty: 0, found: [] };
  for (const { thread, characterId } of await characterThreads(channel, { all })) {
    if (!all && thread.lastMessageId && seen[thread.id] === thread.lastMessageId) continue;
    if (!thread.messages) continue;
    stats.threads += 1;
    let before;
    let newest = null;
    for (;;) {
      const batch = await thread.messages.fetch({ limit: all ? 100 : 50, before }).catch(() => null);
      if (!batch || !batch.size) break;
      for (const message of batch.values()) {
        if (!newest) newest = message.id;
        if (message.author && message.author.bot) continue;
        stats.messages += 1;
        const hasAnything = message.content || (message.embeds && message.embeds.length) || (message.attachments && message.attachments.size);
        if (!hasAnything) stats.empty += 1;
        stats.found.push(...recordMessage(message, { thread, characterId }));
      }
      if (!all || batch.size < 100) break;
      before = [...batch.values()].pop().id;
    }
    seen[thread.id] = thread.lastMessageId || newest || seen[thread.id];
  }
  db.setBackstoryThreadsSeen(seen);
  return { threads: stats.threads, messages: stats.messages, found: stats.found, contentMissing: stats.messages > 0 && stats.empty === stats.messages };
}

function remember(field, value) {
  db.setBackstoryScanStatus({ ...(db.getBackstoryScanStatus() || {}), [field]: value });
}

async function runScan({ all = false, by = null } = {}) {
  if (running) return { busy: true };
  running = true;
  const field = all ? 'import' : 'poll';
  if (all) remember('import', { running: true, startedAt: new Date().toISOString(), by });
  try {
    const result = await scanThreads({ all });
    for (const { backstory, attachmentUrl } of result.found) {
      await refreshBackstory(backstory.id, { attachmentUrl }).catch(error => console.warn(`Backstories: no copy of backstory ${backstory.id}: ${error.message}`));
    }
    const status = { at: new Date().toISOString(), by, threads: result.threads, messages: result.messages, found: result.found.length, contentMissing: result.contentMissing, error: null };
    remember(field, status);
    return status;
  } catch (error) {
    const status = { at: new Date().toISOString(), by, error: error.message };
    remember(field, status);
    return status;
  } finally {
    running = false;
  }
}

// Started from Import in the panel: runs in the background.
function startImport(by) {
  if (running) return false;
  void runScan({ all: true, by }).catch(error => console.warn(`Backstories import failed: ${error.message}`));
  return true;
}

let timer = null;
function setBackstoriesClient(discordClient) {
  client = discordClient;
  if (timer || !discordClient || typeof discordClient.once !== 'function') return;
  discordClient.once('clientReady', () => {
    const poll = () => runScan().catch(error => console.warn(`Backstories: ${error.message}`));
    setTimeout(poll, 90 * 1000);
    timer = setInterval(poll, POLL_MINUTES * 60 * 1000);
    if (timer.unref) timer.unref();
  });
}

function setClientForTests(fake) {
  client = fake;
}

module.exports = {
  setBackstoriesClient,
  setClientForTests,
  scanThreads,
  runScan,
  startImport,
  refreshBackstory,
  readDocx,
  sniff,
  isRunning: () => running
};

// db/backstories.js — Character backstories: docs posted in a character's own
// thread in the character channel (🧝┆soh-postaci), as a Google Doc link, a
// Google Drive file link, or a .docx / .pdf attachment. backstories.js reads
// the threads and fetches the files; this module keeps the records.
//
// A backstory belongs to the character whose thread it was posted in. Only
// DMs (the Root DM among them) and the players listed in config
// 'backstory_viewers' see backstories, unless a DM shares one wider
// (visibility 'player': also the character's player; 'everyone'). Kept in a
// table of its own so none of it reaches the public Chronicles lists. A DM
// discards a backstory a newer one replaced; it is kept and can be restored.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, uploadsDir } = require('./connection');
const { extractDocLinks, docEmbedUrl } = require('./characterDocs');

const MAX_SAVED_TEXT = 400000;
const MAX_SAVED_HTML = 3000000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const VISIBILITY = {
  private: 'DMs and the backstory readers',
  player: "Also the character's player",
  everyone: 'Everyone signed in'
};
const FORMATS = { gdoc: 'Google Doc', docx: 'Word (.docx)', pdf: 'PDF' };

const dir = () => path.join(uploadsDir, 'backstories');
const clean = (text, length) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, length);

// ─── Who reads them ─────────────────────────────────────────────────────────

const VIEWERS_KEY = 'backstory_viewers';

function getBackstoryViewers() {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(VIEWERS_KEY);
  try {
    const list = row ? JSON.parse(row.value) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

// ids: Discord IDs, as a list or text (any separators). Returns the list kept.
function setBackstoryViewers(ids) {
  const tokens = [].concat(ids || []).flatMap(value => String(value).split(/[\s,;]+/)).filter(Boolean);
  const bad = tokens.filter(token => !/^\d{15,22}$/.test(token));
  if (bad.length) throw new Error(`Not a Discord ID: ${bad.slice(0, 3).join(', ')}. Copy it with right-click → Copy User ID.`);
  const list = [...new Set(tokens)];
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(VIEWERS_KEY, JSON.stringify(list));
  return list;
}

// [{ discordId, tag }] (tag null: no panel account with that ID yet).
function listBackstoryViewers() {
  return getBackstoryViewers().map(discordId => {
    const player = db.prepare('SELECT discord_tag FROM players WHERE discord_id = ?').get(discordId);
    return { discordId, tag: player ? player.discord_tag : null };
  });
}

const isDm = user => Boolean(user && user.role === 'admin');

// A DM, or a player on the readers' list: sees every backstory.
function readsAllBackstories(user) {
  if (!user) return false;
  if (isDm(user)) return true;
  if (!(Number(user.id) > 0)) return false;
  const player = db.prepare('SELECT discord_id FROM players WHERE id = ?').get(Number(user.id));
  return Boolean(player && player.discord_id && getBackstoryViewers().includes(String(player.discord_id)));
}

// row: a backstory with owner_player_id (its character's player).
function canSeeBackstory(user, row, { all } = {}) {
  if (!user || !row) return false;
  if (all === undefined ? readsAllBackstories(user) : all) return true;
  if (row.visibility === 'everyone') return true;
  return row.visibility === 'player' && Number(user.id) > 0 && Number(row.owner_player_id) === Number(user.id);
}

// ─── Finding them in a message ──────────────────────────────────────────────

const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// An attachment Grimbold keeps as a backstory: 'docx' | 'pdf' | null.
function attachmentFormat({ name, contentType } = {}) {
  const lower = String(name || '').toLowerCase();
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (lower.endsWith('.docx') || type === WORD_TYPE) return 'docx';
  if (lower.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
  return null;
}

// Google Drive file links (an uploaded .docx or .pdf): [{ key: 'drive:<id>', url }].
function extractDriveLinks(text) {
  const found = new Map();
  const patterns = [
    /https?:\/\/drive\.google\.com\/(?:u\/\d+\/)?file\/d\/([a-zA-Z0-9_-]{20,})/g,
    /https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:[^\s]*&)?id=([a-zA-Z0-9_-]{20,})/g
  ];
  for (const pattern of patterns) {
    for (const match of String(text || '').matchAll(pattern)) {
      const key = `drive:${match[1]}`;
      if (!found.has(key)) found.set(key, { key, url: `https://drive.google.com/file/d/${match[1]}/view` });
    }
  }
  return [...found.values()];
}

// Everything in a message that is a backstory:
// [{ source: 'gdoc'|'drive'|'docx'|'pdf', key, url, fileName?, attachment? }].
function backstoriesInMessage({ text, attachments = [] }) {
  const list = [
    ...extractDocLinks(text).map(link => ({ source: 'gdoc', key: link.key, url: link.url })),
    ...extractDriveLinks(text).map(link => ({ source: 'drive', key: link.key, url: link.url }))
  ];
  for (const attachment of attachments) {
    const format = attachmentFormat(attachment);
    if (!format) continue;
    list.push({ source: format, key: `att:${attachment.id}`, url: attachment.url, fileName: attachment.name || null, attachment });
  }
  return list;
}

// ─── Records ────────────────────────────────────────────────────────────────

const COLUMNS = `
  b.id, b.character_id, b.source, b.source_key, b.url, b.file_name, b.file, b.title, b.thread_id, b.guild_id,
  b.message_id, b.posted_by_discord_id, b.posted_by_tag, b.posted_at, b.saved_at, b.access, b.error, b.visibility,
  b.discarded_at, b.discarded_by, b.created_at, LENGTH(b.saved_text) AS saved_length,
  c.name AS character_name, c.status AS character_status, c.player_id AS owner_player_id`;

// The format the reader sees: a Drive file is what it turned out to be.
function formatOf(row) {
  if (row.source === 'gdoc') return 'gdoc';
  if (row.source === 'drive') {
    const name = String(row.file_name || '').toLowerCase();
    return name.endsWith('.pdf') ? 'pdf' : name.endsWith('.docx') ? 'docx' : 'drive';
  }
  return row.source;
}

function present(row) {
  if (!row) return null;
  const format = formatOf(row);
  return {
    ...row,
    discarded: Boolean(row.discarded_at),
    format,
    formatLabel: FORMATS[format] || 'Google Drive file',
    visibilityLabel: VISIBILITY[row.visibility] || VISIBILITY.private,
    embedUrl: row.source === 'gdoc' ? docEmbedUrl(row.source_key) : null,
    fileUrl: row.file ? `/admin/backstories/${row.id}/file` : null,
    messageUrl: row.guild_id && row.thread_id && row.message_id
      ? `https://discord.com/channels/${row.guild_id}/${row.thread_id}/${row.message_id}` : null
  };
}

function getRow(id) {
  return db.prepare(`
    SELECT ${COLUMNS}, b.saved_text, b.saved_html, b.message_text
    FROM character_backstories b LEFT JOIN characters c ON c.id = b.character_id WHERE b.id = ?
  `).get(Number(id));
}

function getBackstoryByKey(key) {
  return present(db.prepare(`
    SELECT ${COLUMNS} FROM character_backstories b LEFT JOIN characters c ON c.id = b.character_id WHERE b.source_key = ?
  `).get(String(key)));
}

// A backstory seen in a character's thread: recorded once (the first post
// wins). Returns { backstory, created }.
function recordBackstory({ source, key, url, fileName, title, characterId, threadId, guildId, messageId, posterDiscordId, posterTag, postedAt, messageText }) {
  const existing = getBackstoryByKey(key);
  if (existing) {
    if (!existing.title && title) db.prepare('UPDATE character_backstories SET title = ? WHERE id = ?').run(clean(title, 300), existing.id);
    return { backstory: getBackstoryByKey(key), created: false };
  }
  const character = characterId ? db.prepare('SELECT id FROM characters WHERE id = ?').get(Number(characterId)) : null;
  db.prepare(`
    INSERT INTO character_backstories (character_id, source, source_key, url, file_name, title, thread_id, guild_id, message_id,
      posted_by_discord_id, posted_by_tag, posted_at, message_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(character ? character.id : null, source, key, url || null, fileName ? clean(fileName, 200) : null,
    title ? clean(title, 300) : null, threadId || null, guildId || null, messageId || null,
    posterDiscordId || null, posterTag || null, postedAt || null, String(messageText || '').slice(0, 2000));
  return { backstory: getBackstoryByKey(key), created: true };
}

// What Grimbold got: { title, text, html, access, error, buffer, fileName, format }.
// buffer: the file itself (.docx / .pdf), kept under uploads/backstories.
function saveBackstoryCopy(id, { title, text, html, access, error, buffer, fileName, format } = {}) {
  const row = getRow(id);
  if (!row) throw new Error('Backstory not found.');
  if (buffer) {
    if (buffer.length > MAX_FILE_BYTES) throw new Error('Too large to keep (over 25 MB).');
    const extension = format === 'pdf' ? 'pdf' : 'docx';
    fs.mkdirSync(dir(), { recursive: true });
    const file = `${row.id}-${crypto.randomBytes(6).toString('hex')}.${extension}`;
    fs.writeFileSync(path.join(dir(), file), buffer);
    if (row.file && row.file !== file) fs.rmSync(path.join(dir(), path.basename(row.file)), { force: true });
    db.prepare('UPDATE character_backstories SET file = ?, saved_at = CURRENT_TIMESTAMP WHERE id = ?').run(file, row.id);
  }
  if (fileName) db.prepare('UPDATE character_backstories SET file_name = ? WHERE id = ?').run(clean(fileName, 200), row.id);
  if (text !== undefined && text !== null) {
    db.prepare('UPDATE character_backstories SET saved_text = ?, saved_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(String(text).slice(0, MAX_SAVED_TEXT), row.id);
  }
  if (html !== undefined && html !== null) {
    const value = String(html);
    db.prepare('UPDATE character_backstories SET saved_html = ? WHERE id = ?').run(value.length <= MAX_SAVED_HTML ? value : '', row.id);
  }
  if (title && !row.title) db.prepare('UPDATE character_backstories SET title = ? WHERE id = ?').run(clean(title, 300), row.id);
  else if (title && row.source === 'gdoc') db.prepare('UPDATE character_backstories SET title = ? WHERE id = ?').run(clean(title, 300), row.id);
  if (access) db.prepare('UPDATE character_backstories SET access = ? WHERE id = ?').run(access, row.id);
  db.prepare('UPDATE character_backstories SET error = ? WHERE id = ?').run(error ? String(error).slice(0, 300) : null, row.id);
  return present(getRow(row.id));
}

// The kept file on disk, or null.
function backstoryFilePath(row) {
  if (!row || !row.file) return null;
  const file = path.join(dir(), path.basename(row.file));
  return fs.existsSync(file) ? file : null;
}

// filter: { characterId, includeDiscarded }. Only what user may see.
function listBackstories(user, { characterId, includeDiscarded } = {}) {
  if (!user) return [];
  const where = [];
  const params = [];
  if (!includeDiscarded) where.push('b.discarded_at IS NULL');
  if (characterId) { where.push('b.character_id = ?'); params.push(Number(characterId)); }
  const all = readsAllBackstories(user);
  return db.prepare(`
    SELECT ${COLUMNS} FROM character_backstories b LEFT JOIN characters c ON c.id = b.character_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY COALESCE(b.posted_at, b.created_at) DESC, b.id DESC
  `).all(...params).filter(row => canSeeBackstory(user, row, { all })).map(present);
}

function getBackstory(id, user) {
  const row = getRow(id);
  return row && canSeeBackstory(user, row) ? present(row) : null;
}

// Every backstory, for Grimbold's own work (copies, refreshes).
function getBackstoryForBot(id) {
  return present(getRow(id));
}

// A DM changes a backstory: { characterId ('' = none), title, visibility,
// discarded (true / false), by: who discarded it }.
function updateBackstory(id, { characterId, title, visibility, discarded, by } = {}) {
  const row = db.prepare('SELECT id, discarded_at FROM character_backstories WHERE id = ?').get(Number(id));
  if (!row) throw new Error('Backstory not found.');
  if (characterId !== undefined) {
    const value = characterId === '' || characterId === null ? null : Number(characterId);
    if (value !== null && !db.prepare('SELECT id FROM characters WHERE id = ?').get(value)) throw new Error('Character not found.');
    db.prepare('UPDATE character_backstories SET character_id = ? WHERE id = ?').run(value, row.id);
  }
  if (title !== undefined && String(title).trim()) db.prepare('UPDATE character_backstories SET title = ? WHERE id = ?').run(clean(title, 300), row.id);
  if (visibility !== undefined) {
    if (!VISIBILITY[visibility]) throw new Error('Unknown visibility.');
    db.prepare('UPDATE character_backstories SET visibility = ? WHERE id = ?').run(visibility, row.id);
  }
  if (discarded === true && !row.discarded_at) {
    db.prepare('UPDATE character_backstories SET discarded_at = CURRENT_TIMESTAMP, discarded_by = ? WHERE id = ?').run(by ? clean(by, 100) : null, row.id);
  } else if (discarded === false) {
    db.prepare('UPDATE character_backstories SET discarded_at = NULL, discarded_by = NULL WHERE id = ?').run(row.id);
  }
  return row.id;
}

// Gone for good (a post that was never a backstory): the record and its file.
function deleteBackstory(id) {
  const row = getRow(id);
  if (!row) throw new Error('Backstory not found.');
  const file = backstoryFilePath(row);
  if (file) fs.rmSync(file, { force: true });
  db.prepare('DELETE FROM character_backstories WHERE id = ?').run(row.id);
}

function countDiscardedBackstories(user, { characterId } = {}) {
  return listBackstories(user, { characterId, includeDiscarded: true }).filter(row => row.discarded).length;
}

// ─── Scans ──────────────────────────────────────────────────────────────────

function configJson(key) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
function setConfigJson(key, value) {
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

// The last scan of the threads, for the tab: { import: {...}, poll: {...} }.
const getBackstoryScanStatus = () => configJson('backstory_scan');
const setBackstoryScanStatus = status => setConfigJson('backstory_scan', status);
// The last message Grimbold read in each thread: { threadId: messageId }.
const getBackstoryThreadsSeen = () => configJson('backstory_threads_seen') || {};
const setBackstoryThreadsSeen = seen => setConfigJson('backstory_threads_seen', seen);

module.exports = {
  BACKSTORY_VISIBILITY: VISIBILITY,
  BACKSTORY_MAX_FILE_BYTES: MAX_FILE_BYTES,
  getBackstoryViewers,
  setBackstoryViewers,
  listBackstoryViewers,
  readsAllBackstories,
  canSeeBackstory,
  backstoryAttachmentFormat: attachmentFormat,
  extractDriveLinks,
  backstoriesInMessage,
  recordBackstory,
  getBackstoryByKey,
  saveBackstoryCopy,
  backstoryFilePath,
  listBackstories,
  getBackstory,
  getBackstoryForBot,
  updateBackstory,
  deleteBackstory,
  countDiscardedBackstories,
  getBackstoryScanStatus,
  setBackstoryScanStatus,
  getBackstoryThreadsSeen,
  setBackstoryThreadsSeen
};

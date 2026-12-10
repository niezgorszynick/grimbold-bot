// postFiles.js — Files attached to what the panel posts in Discord: as a
// character (the sheet, the adventure table) or as an NPC (its voice page).
// The browser sends each file in pieces (the web server in front refuses big
// requests): start { name, size, type } → { fileId, pieceBytes }; each piece
// as the raw body at ?offset=. A post then names its files by id (up to 4),
// and takeFiles turns them into Discord attachments. Each file belongs to
// whoever uploaded it; sent files are deleted, forgotten ones after a day.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { uploadsDir } = require('./db/connection');

const MAX_FILES = 4;
const MAX_BYTES = 10 * 1024 * 1024; // an unboosted server's limit
const PIECE_BYTES = 512 * 1024;
const MAX_AGE_MS = 86400000;

const dir = () => path.join(uploadsDir, 'post-files');

// Images, PDFs, text and audio, by MIME type or, failing that, extension.
const KINDS = [
  { kind: 'image', types: /^image\/(png|jpe?g|gif|webp)$/i, ext: /\.(png|jpe?g|gif|webp)$/i },
  { kind: 'pdf', types: /^application\/pdf$/i, ext: /\.pdf$/i },
  { kind: 'text', types: /^text\/(plain|markdown|csv)$/i, ext: /\.(txt|md|markdown|csv)$/i },
  { kind: 'audio', types: /^audio\/(mpeg|mp3|ogg|wav|x-wav|wave|webm|mp4|x-m4a|aac|flac)$/i, ext: /\.(mp3|ogg|oga|wav|webm|m4a|aac|flac)$/i }
];
function kindOf(name, type) {
  const found = KINDS.find(entry => (type && entry.types.test(type))) || KINDS.find(entry => entry.ext.test(name));
  return found ? found.kind : null;
}

// A name Discord and the disk both take: no folders, no odd characters, an extension kept.
function cleanName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').replace(/^\.+/, '');
  return (base || 'file').slice(-80);
}

const ownerOf = user => Number(user && user.id) || 0;
function paths(user, fileId) {
  if (!/^[a-f0-9]{24}$/.test(String(fileId || ''))) throw new Error('That file is not known; attach it again.');
  const stem = path.join(dir(), `${ownerOf(user)}-${fileId}`);
  return { part: `${stem}.part`, meta: `${stem}.json` };
}

function sweep() {
  if (!fs.existsSync(dir())) return;
  for (const name of fs.readdirSync(dir())) {
    const file = path.join(dir(), name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > MAX_AGE_MS) fs.rmSync(file, { force: true });
    } catch { /* already gone */ }
  }
}

function startPostFile({ user, name, size, type }) {
  if (!user) throw new Error('Unauthorized');
  const bytes = Number(size);
  const fileName = cleanName(name);
  if (!Number.isInteger(bytes) || bytes < 1) throw new Error('That file is empty.');
  if (bytes > MAX_BYTES) throw new Error(`${fileName} is over 10 MB, Discord's limit.`);
  const kind = kindOf(fileName, String(type || ''));
  if (!kind) throw new Error(`${fileName}: only images, PDFs, text and audio files can be attached.`);
  fs.mkdirSync(dir(), { recursive: true });
  sweep();
  const fileId = crypto.randomBytes(12).toString('hex');
  const { part, meta } = paths(user, fileId);
  fs.writeFileSync(part, Buffer.alloc(0));
  fs.writeFileSync(meta, JSON.stringify({ name: fileName, size: bytes, kind }));
  return { fileId, pieceBytes: PIECE_BYTES };
}

// offset: the bytes received so far, so a repeated piece is caught.
function addPostFilePiece({ user, fileId, offset, buffer }) {
  if (!user) throw new Error('Unauthorized');
  const { part, meta } = paths(user, fileId);
  if (!fs.existsSync(part) || !fs.existsSync(meta)) throw new Error('That file is not known; attach it again.');
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > PIECE_BYTES) throw new Error('A piece of the file is the wrong size.');
  const { size } = JSON.parse(fs.readFileSync(meta, 'utf8'));
  const received = fs.statSync(part).size;
  if (Number(offset) !== received) throw new Error('The upload got out of step; attach the file again.');
  if (received + buffer.length > size) throw new Error('The file is bigger than it said.');
  fs.appendFileSync(part, buffer);
  return { received: received + buffer.length };
}

// [fileId] → [{ attachment: Buffer, name, kind }], every file complete and the
// uploader's own. done() deletes them (after a post went out).
function takeFiles(user, fileIds) {
  const ids = [...new Set([].concat(fileIds || []).map(String).filter(Boolean))];
  if (ids.length > MAX_FILES) throw new Error(`Up to ${MAX_FILES} files in one post.`);
  const found = ids.map(fileId => {
    const { part, meta } = paths(user, fileId);
    if (!fs.existsSync(part) || !fs.existsSync(meta)) throw new Error('An attached file is gone (over a day old?); attach it again.');
    const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
    const attachment = fs.readFileSync(part);
    if (attachment.length !== info.size) throw new Error(`${info.name} did not finish uploading; attach it again.`);
    return { attachment, name: info.name, kind: info.kind, part, meta };
  });
  return {
    files: found.map(({ attachment, name, kind }) => ({ attachment, name, kind })),
    done: () => found.forEach(file => { fs.rmSync(file.part, { force: true }); fs.rmSync(file.meta, { force: true }); })
  };
}

// discord.js wants { attachment, name } only.
const forDiscord = files => files.map(({ attachment, name }) => ({ attachment, name }));

// A sent message's attachment links (for the NPC voice log), else the names.
function fileLinks(message, files) {
  const sent = message && message.attachments ? [...(message.attachments.values ? message.attachments.values() : message.attachments)].map(file => file.url).filter(Boolean) : [];
  return sent.length ? sent : files.map(file => `📎 ${file.name}`);
}

module.exports = { startPostFile, addPostFilePiece, takeFiles, forDiscord, fileLinks, MAX_FILES, MAX_BYTES, PIECE_BYTES };

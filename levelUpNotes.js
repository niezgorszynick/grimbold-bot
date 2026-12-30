// levelUpNotes.js — Grimbold's note in the character's thread for each
// level-up (db/levelLog.js): posted at once, then edited as the player picks
// the level's spells, and struck through if the level is taken back. Notes
// wait in the database, so one made while Discord is away follows later.

'use strict';

const db = require('./db');

const CHECK_MS = 10 * 1000;
const MAX_TEXT = 3900; // Discord allows 4096 characters in an embed's description

function levelUpMessage(note) {
  const title = `${note.undone ? '↩️' : '📈'} ${note.characterName} reached level ${note.level}`;
  const lines = note.lines.map(line => `${line.icon} **${line.label}:** ${line.text}`);
  const undone = `Level taken back${note.undone && note.undone.reason ? ` (${note.undone.reason})` : ''}.`;
  let body = lines.join('\n');
  if (body.length > MAX_TEXT) body = `${body.slice(0, MAX_TEXT)}…`;
  if (note.undone) body = `**${undone}**\n~~${body.replace(/\n/g, '~~\n~~')}~~`.slice(0, 4090);
  const quote = `*Grimbold dips his quill and turns to ${note.characterName}'s page.*`;
  const text = `**${title}** · ${note.className} ${note.classLevel}\n${body}`;
  return {
    text: text.length > 1990 ? `${text.slice(0, 1989)}…` : text,
    embeds: [{
      title,
      color: note.undone ? 0x80848e : 0x5865f2,
      description: note.undone ? body : `${quote}\n\n${body}`.slice(0, 4090),
      footer: { text: `${note.className} ${note.classLevel}${note.by ? ` · by ${note.by}` : ''}` },
      timestamp: new Date(`${String(note.at).replace(' ', 'T')}Z`).toISOString()
    }]
  };
}

let running = null;

// Sends what is waiting. One at a time, so a note is never posted twice.
function sendLevelNotes(options) {
  if (running) return running;
  running = (async () => {
    const threads = require('./characterThreads');
    if (!threads.isConnected()) return;
    for (const note of db.pendingLevelNotes(options)) {
      const result = note.messageId
        ? await threads.editInCharacterThread(note.threadId, note.messageId, levelUpMessage(note))
        // Never posted and already taken back: nothing to say.
        : note.undone ? {} : await threads.postToCharacterThread(note.characterId, levelUpMessage(note));
      // No thread, or Discord refused: the next change tries again.
      db.levelNoteDone(note.id, note.version, { threadId: result.threadId, messageId: result.messageId });
    }
  })().catch(error => console.error('Level-up notes:', error)).finally(() => { running = null; });
  return running;
}

function startLevelNotes() {
  sendLevelNotes();
  const timer = setInterval(() => sendLevelNotes(), CHECK_MS);
  timer.unref();
  return timer;
}

module.exports = { levelUpMessage, sendLevelNotes, startLevelNotes };

// db/levelLog.js — The history of a character's level-ups (rules/levelLog.js):
// one row per applied level with what it changed. Spells, invocations and
// Metamagic picked afterwards join the newest level; an undone level (XP taken
// back, a rebuild) stays, marked. note_dirty: Grimbold's note in the
// character's thread has to be posted or brought up to date (levelUpNotes.js).

'use strict';

const { db } = require('./connection');
const rules = require('../rules');

// Rest-changed spells count towards a level for this long at most.
const OPEN_DAYS = 14;

const parse = raw => {
  try { return JSON.parse(raw) || {}; } catch { return {}; }
};

// A problem here must never stop a level-up or a choice of spells.
function safely(what, run) {
  try { return run(); } catch (error) {
    console.error(`Level history (${what}):`, error);
    return null;
  }
}

// before, after: { classes, species, sheetData }; by: who applied it.
function recordLevelUp({ characterId, before, after, entry, by = null }) {
  return safely('level-up', () => Number(db.prepare(`
    INSERT INTO character_level_log (character_id, level, class_name, class_level, changes, changed_by, note_dirty)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(characterId, entry.level, entry.className, entry.classLevel, JSON.stringify(rules.levelChanges(before, after, entry)), by).lastInsertRowid));
}

const newestRow = characterId => db.prepare(`
  SELECT *, created_at < datetime('now', '-${OPEN_DAYS} days') AS old FROM character_level_log
  WHERE character_id = ? AND undone_at IS NULL ORDER BY level DESC, id DESC LIMIT 1
`).get(characterId);

// Spells, invocations or Metamagic chosen: part of the newest level.
function recordLevelPicks({ characterId, before, after }) {
  return safely('picks', () => {
    const row = newestRow(characterId);
    if (!row) return;
    const more = rules.pickChanges(before, after, { settled: Boolean(row.settled || row.old) });
    if (!Object.keys(more).length) return;
    const changes = parse(row.changes);
    changes.picks = rules.mergePicks(changes.picks || {}, more);
    db.prepare("UPDATE character_level_log SET changes = ?, updated_at = datetime('now'), version = version + 1, note_dirty = 1 WHERE id = ?")
      .run(JSON.stringify(changes), row.id);
  });
}

// The Fighting Style replaced after the level was applied: part of that level.
function recordLevelStyleSwap(characterId, entry) {
  return safely('fighting style', () => {
    const row = db.prepare('SELECT * FROM character_level_log WHERE character_id = ? AND level = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1').get(characterId, entry.level);
    if (!row) return; // An older level: the history reads it from the sheet.
    db.prepare("UPDATE character_level_log SET changes = ?, updated_at = datetime('now'), version = version + 1, note_dirty = 1 WHERE id = ?")
      .run(JSON.stringify({ ...parse(row.changes), fightingStyleSwap: entry.fightingStyleSwap }), row.id);
  });
}

// After a Long Rest with every spell place filled, what is prepared next is
// day-to-day, not the level's.
function settleLevelPicks(characterId, state) {
  return safely('rest', () => {
    const row = newestRow(characterId);
    if (row && !row.settled && rules.spellsSettled(state)) db.prepare('UPDATE character_level_log SET settled = 1 WHERE id = ?').run(row.id);
  });
}

// Levels above `level` were taken back. reason: shown in the history.
function undoLevelLog(characterId, level, reason) {
  return safely('undo', () => db.prepare(`
    UPDATE character_level_log SET undone_at = datetime('now'), undone_reason = ?, version = version + 1, note_dirty = note_dirty OR note_message_id IS NOT NULL
    WHERE character_id = ? AND level > ? AND undone_at IS NULL
  `).run(reason, characterId, level));
}

function rowView(row) {
  return {
    id: row.id, level: row.level, className: row.class_name, classLevel: row.class_level, at: row.created_at,
    by: row.changed_by, undone: row.undone_at ? { at: row.undone_at, reason: row.undone_reason } : null,
    lines: rules.levelLogLines(parse(row.changes))
  };
}

// The whole history, newest level first. Levels gained before the log was kept
// come from the sheet's own record (at: null; no spells in it).
function getCharacterLevelLog(characterId) {
  const id = Number(characterId);
  const character = db.prepare('SELECT sheet_data FROM characters WHERE id = ?').get(id);
  if (!character) return [];
  const rows = db.prepare('SELECT * FROM character_level_log WHERE character_id = ?').all(id).map(rowView);
  const logged = new Set(rows.filter(row => !row.undone).map(row => row.level));
  const history = parse(character.sheet_data).levelHistory;
  const older = (Array.isArray(history) ? history : []).filter(entry => entry && !logged.has(entry.level)).map(entry => ({
    id: null, level: entry.level, className: entry.className, classLevel: entry.classLevel, at: null, by: null, undone: null,
    lines: rules.levelLogLines(rules.historyChanges(entry))
  }));
  return [...rows, ...older].sort((a, b) => b.level - a.level || (b.id || 0) - (a.id || 0));
}

// Notes waiting to be posted or edited. quietSeconds: spells are often picked
// in several saves, so an edit waits until they stop.
function pendingLevelNotes({ quietSeconds = 5 } = {}) {
  return db.prepare(`
    SELECT l.*, c.name FROM character_level_log l JOIN characters c ON c.id = l.character_id
    WHERE l.note_dirty = 1 AND (l.version = 1 OR l.updated_at <= datetime('now', ?)) ORDER BY l.id
  `).all(`-${Number(quietSeconds)} seconds`).map(row => ({
    ...rowView(row), characterId: row.character_id, characterName: row.name, version: row.version, threadId: row.note_thread_id, messageId: row.note_message_id
  }));
}

// Done with this version of the note (a change made meanwhile keeps it waiting).
function levelNoteDone(id, version, { threadId = null, messageId = null } = {}) {
  db.prepare(`UPDATE character_level_log SET note_thread_id = COALESCE(?, note_thread_id), note_message_id = COALESCE(?, note_message_id),
    note_dirty = CASE WHEN version = ? THEN 0 ELSE note_dirty END WHERE id = ?`).run(threadId, messageId, version, id);
}

module.exports = {
  recordLevelUp, recordLevelPicks, recordLevelStyleSwap, settleLevelPicks, undoLevelLog, getCharacterLevelLog, pendingLevelNotes, levelNoteDone
};

// db/storyThreads.js — The Story Threads board (DMs only): storylines that run
// through several DMs' adventures ("Drow", "Moander"), and the quests on them.
// Not Discord threads (those are adventureThreads.js, characterThreads.js).
// A quest hangs on one storyline and may touch others, where their strings
// cross. One linked to an adventure follows it: running while the adventure
// is active, played once it is finished; otherwise the DMs place it by hand.

'use strict';

const { db } = require('./connection');

const STORY_STAGES = ['played', 'running', 'planned', 'idea'];
const STORY_COLORS = ['violet', 'moss', 'crimson', 'amber', 'azure', 'rose', 'teal', 'bone'];

function requireDm(user) {
  if (!user || user.role !== 'admin') throw new Error('Only DMs can use the story threads board.');
}
const nameOf = user => user.discord_tag || 'Root DM';

function text(value, max, label, required) {
  const clean = String(value === undefined || value === null ? '' : value).trim();
  if (required && !clean) throw new Error(`${label} is needed.`);
  if (clean.length > max) throw new Error(`${label} can be ${max} characters at most.`);
  return clean;
}

function loadThread(id) {
  const row = db.prepare('SELECT * FROM story_threads WHERE id = ?').get(Number(id) || 0);
  if (!row) throw new Error('That storyline was not found; another DM may have deleted it.');
  return row;
}

const QUEST_SQL = `
  SELECT q.*, a.title AS adventure_title, a.status AS adventure_status, a.dm_player_id AS adventure_dm_id,
    p.discord_tag AS dm_tag, ap.discord_tag AS adventure_dm_tag
  FROM story_quests q
  LEFT JOIN adventures a ON a.id = q.adventure_id
  LEFT JOIN players p ON p.id = q.dm_player_id
  LEFT JOIN players ap ON ap.id = a.dm_player_id`;

function loadQuest(id) {
  const row = db.prepare(`${QUEST_SQL} WHERE q.id = ?`).get(Number(id) || 0);
  if (!row) throw new Error('That quest was not found; another DM may have deleted it.');
  return row;
}

// Two DMs may edit the same text: the later save is refused, not silently kept.
function checkVersion(row, version) {
  if (Number(version) !== row.version) {
    throw new Error(`${row.updated_by || 'Another DM'} changed this while you were editing. Copy your text, close this and open it again.`);
  }
}

// The stage a linked adventure sets, or null when the DMs choose it.
function adventureStage(status) {
  return status === 'active' ? 'running' : status === 'completed' ? 'played' : null;
}
const stageOf = row => adventureStage(row.adventure_status) || row.stage;

function questView(row, touches) {
  const linked = Boolean(row.adventure_id);
  return {
    id: row.id,
    threadId: row.thread_id,
    touches: touches.get(row.id) || [],
    title: row.title,
    note: row.note,
    spoiler: Boolean(row.spoiler),
    stage: stageOf(row),
    stageLocked: Boolean(adventureStage(row.adventure_status)),
    dmId: linked && row.adventure_dm_id ? row.adventure_dm_id : row.dm_player_id,
    dm: (linked && row.adventure_dm_tag) || row.dm_tag || null,
    adventure: linked ? { id: row.adventure_id, title: row.adventure_title, status: row.adventure_status } : null,
    updatedBy: row.updated_by,
    version: row.version
  };
}

function getStoryBoard({ user }) {
  requireDm(user);
  const touches = new Map();
  db.prepare('SELECT quest_id, thread_id FROM story_quest_touches ORDER BY thread_id').all()
    .forEach(row => touches.set(row.quest_id, [...(touches.get(row.quest_id) || []), row.thread_id]));
  return {
    threads: db.prepare('SELECT * FROM story_threads ORDER BY sort_order, id').all().map(row => ({
      id: row.id, name: row.name, color: row.color, summary: row.summary, canon: row.canon,
      resolved: Boolean(row.resolved), updatedBy: row.updated_by, version: row.version
    })),
    quests: db.prepare(`${QUEST_SQL} ORDER BY q.sort_order, q.id`).all().map(row => questView(row, touches)),
    colors: STORY_COLORS,
    dms: db.prepare("SELECT id, discord_tag AS name FROM players ORDER BY role = 'admin' DESC, discord_tag COLLATE NOCASE").all(),
    adventures: db.prepare(`
      SELECT a.id, a.title, a.status, p.discord_tag AS dm FROM adventures a LEFT JOIN players p ON p.id = a.dm_player_id
      WHERE a.status != 'cancelled' ORDER BY a.status = 'active' DESC, a.id DESC`).all()
  };
}

// ─── Storylines ───────────────────────────────────────────────────────────

function saveStoryThread({ user, id, name, color, summary, canon, resolved, version }) {
  requireDm(user);
  const values = [
    text(name, 60, 'The name', true), STORY_COLORS.includes(color) ? color : STORY_COLORS[0],
    text(summary, 500, 'The summary'), text(canon, 2000, 'What stays true'), resolved ? 1 : 0, nameOf(user)
  ];
  if (!id) {
    return Number(db.prepare(`
      INSERT INTO story_threads (name, color, summary, canon, resolved, updated_by, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM story_threads))
    `).run(...values).lastInsertRowid);
  }
  const row = loadThread(id);
  checkVersion(row, version);
  db.prepare(`UPDATE story_threads SET name = ?, color = ?, summary = ?, canon = ?, resolved = ?, updated_by = ?,
    version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...values, row.id);
  return row.id;
}

// Only an empty storyline: its quests would go with it.
function deleteStoryThread({ user, id }) {
  requireDm(user);
  const row = loadThread(id);
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM story_quests WHERE thread_id = ?').get(row.id);
  if (count) throw new Error(`"${row.name}" still has quests on it (${count}). Move or delete them first, or mark it as resolved.`);
  db.prepare('DELETE FROM story_threads WHERE id = ?').run(row.id);
}

// ─── Quests ───────────────────────────────────────────────────────────────

function saveStoryQuest({ user, id, threadId, touches, title, note, spoiler, stage, dmId, adventureId, version }) {
  requireDm(user);
  return db.transaction(() => {
    const existing = id ? loadQuest(id) : null;
    if (existing) checkVersion(existing, version);
    const thread = loadThread(threadId);
    const adventure = adventureId ? db.prepare('SELECT id, title, status FROM adventures WHERE id = ?').get(Number(adventureId)) : null;
    if (adventureId && !adventure) throw new Error('That adventure is not known.');
    if (adventure) {
      const taken = db.prepare('SELECT title FROM story_quests WHERE adventure_id = ? AND id != ?').get(adventure.id, existing ? existing.id : 0);
      if (taken) throw new Error(`That adventure is already on the board, as "${taken.title}".`);
    }
    const dm = dmId ? db.prepare('SELECT id FROM players WHERE id = ?').get(Number(dmId)) : null;
    if (dmId && !dm) throw new Error('That DM is not known.');
    const place = (adventure && adventureStage(adventure.status)) || stage;
    if (!STORY_STAGES.includes(place)) throw new Error('Choose where the quest stands.');
    const values = [
      thread.id, text(title || (adventure && adventure.title), 120, 'The title', true), text(note, 2000, 'The note'),
      spoiler ? 1 : 0, place, dm ? dm.id : null, adventure ? adventure.id : null, nameOf(user)
    ];
    let questId = existing && existing.id;
    if (existing) {
      db.prepare(`UPDATE story_quests SET thread_id = ?, title = ?, note = ?, spoiler = ?, stage = ?, dm_player_id = ?,
        adventure_id = ?, updated_by = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...values, questId);
    } else {
      questId = Number(db.prepare(`
        INSERT INTO story_quests (thread_id, title, note, spoiler, stage, dm_player_id, adventure_id, updated_by, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM story_quests))
      `).run(...values).lastInsertRowid);
    }
    db.prepare('DELETE FROM story_quest_touches WHERE quest_id = ?').run(questId);
    const others = new Set((Array.isArray(touches) ? touches : []).map(Number).filter(other => other !== thread.id));
    others.forEach(other => db.prepare('INSERT INTO story_quest_touches (quest_id, thread_id) VALUES (?, ?)').run(questId, loadThread(other).id));
    return questId;
  })();
}

// Dragged to a storyline and stage, before another quest there (or last).
function moveStoryQuest({ user, id, threadId, stage, beforeId }) {
  requireDm(user);
  db.transaction(() => {
    const quest = loadQuest(id);
    const thread = loadThread(threadId);
    if (!STORY_STAGES.includes(stage)) throw new Error('Choose where the quest stands.');
    const locked = adventureStage(quest.adventure_status);
    if (locked && locked !== stage) throw new Error(`"${quest.title}" follows its adventure, so it moves when the adventure starts or ends.`);
    const order = db.prepare(`${QUEST_SQL} WHERE q.id != ? ORDER BY q.sort_order, q.id`).all(quest.id).map(row => row.id);
    const at = beforeId ? order.indexOf(Number(beforeId)) : -1;
    order.splice(at < 0 ? order.length : at, 0, quest.id);
    const place = db.prepare('UPDATE story_quests SET sort_order = ? WHERE id = ?');
    order.forEach((questId, index) => place.run(index + 1, questId));
    db.prepare(`UPDATE story_quests SET thread_id = ?, stage = ?, updated_by = ?, version = version + 1,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(thread.id, stage, nameOf(user), quest.id);
    db.prepare('DELETE FROM story_quest_touches WHERE quest_id = ? AND thread_id = ?').run(quest.id, thread.id);
  })();
}

function deleteStoryQuest({ user, id }) {
  requireDm(user);
  db.prepare('DELETE FROM story_quests WHERE id = ?').run(loadQuest(id).id);
}

module.exports = {
  STORY_STAGES, STORY_COLORS, getStoryBoard, saveStoryThread, deleteStoryThread,
  saveStoryQuest, moveStoryQuest, deleteStoryQuest
};

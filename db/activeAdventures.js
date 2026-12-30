// db/activeAdventures.js — Adventures that are running: created from a
// Discord thread (or by hand), with a party the DM puts together, a live table
// of the party's numbers, and finishing, which awards XP and the DM reward.

'use strict';

const { db } = require('./connection');
const { updateCharacterProgression } = require('./characters');
const { getCharacterSnapshots } = require('./roster');
const { getRecentRolls } = require('./dice');
const { getAdventureNpcs, canSeeNpc, requireVisibleNpc } = require('./npcs');
const { encountersForTable, getEncounterRolls } = require('./encounters');
const { nextSessionForAdventure, openPollForAdventure, adventureSessions } = require('./schedule');
const { formatSessionTime, warsawInputs } = require('../rules/schedule');

const MAX_TITLE = 200;
const MAX_NOTES = 4000;

function cleanTitle(title) {
  const text = String(title || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  return text || 'Untitled adventure';
}

function threadUrl(adventure) {
  return adventure.discord_thread_id && adventure.discord_guild_id
    ? `https://discord.com/channels/${adventure.discord_guild_id}/${adventure.discord_thread_id}`
    : null;
}

// A new thread in the adventures channel: one active adventure per thread.
// The DM is the player whose Discord account started the thread, unless dmPlayerId names one.
function createAdventureFromThread({ threadId, guildId, title, ownerDiscordId, dmPlayerId }) {
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM adventures WHERE discord_thread_id = ?').get(String(threadId));
    if (existing) return { adventure: existing, created: false };
    const dm = dmPlayerId
      ? db.prepare('SELECT id FROM players WHERE id = ?').get(Number(dmPlayerId))
      : ownerDiscordId
      ? db.prepare('SELECT id FROM players WHERE discord_id = ?').get(String(ownerDiscordId))
      : null;
    const id = Number(db.prepare(`
      INSERT INTO adventures (title, description, xp_awarded, dm_player_id, status, discord_thread_id, discord_guild_id)
      VALUES (?, '', 1, ?, 'active', ?, ?)
    `).run(cleanTitle(title), dm ? dm.id : null, String(threadId), guildId ? String(guildId) : null).lastInsertRowid);
    return { adventure: db.prepare('SELECT * FROM adventures WHERE id = ?').get(id), created: true };
  })();
}

// An adventure made in the panel, tied to a Discord thread afterwards.
function linkAdventureToThread({ adventureId, user, threadId, guildId }) {
  const adventure = loadAdventure(adventureId);
  if (!accessTo(adventure, user).manage) throw new Error('Forbidden.');
  if (adventure.discord_thread_id) throw new Error('This adventure already has a Discord thread.');
  const taken = db.prepare('SELECT id, title FROM adventures WHERE discord_thread_id = ?').get(String(threadId));
  if (taken) throw new Error(`That thread already belongs to "${taken.title}".`);
  db.prepare('UPDATE adventures SET discord_thread_id = ?, discord_guild_id = ? WHERE id = ?')
    .run(String(threadId), guildId ? String(guildId) : null, adventure.id);
  return { linked: true, threadUrl: threadUrl({ discord_thread_id: String(threadId), discord_guild_id: guildId }) };
}

// Renaming the thread renames an adventure that is still running.
function renameAdventureForThread(threadId, title) {
  return db.prepare("UPDATE adventures SET title = ? WHERE discord_thread_id = ? AND status = 'active'")
    .run(cleanTitle(title), String(threadId)).changes > 0;
}

function getActiveAdventures() {
  return db.prepare(`
    SELECT a.*, p.discord_tag AS dm_name,
      (SELECT COUNT(*) FROM adventure_party ap WHERE ap.adventure_id = a.id) AS party_size
    FROM adventures a LEFT JOIN players p ON p.id = a.dm_player_id
    WHERE a.status = 'active'
    ORDER BY a.created_at DESC
  `).all().map(adventure => ({ ...adventure, thread_url: threadUrl(adventure) }));
}

function loadAdventure(adventureId) {
  const adventure = db.prepare(`
    SELECT a.*, p.discord_tag AS dm_name
    FROM adventures a LEFT JOIN players p ON p.id = a.dm_player_id WHERE a.id = ?
  `).get(Number(adventureId));
  if (!adventure) throw new Error('Adventure not found.');
  return adventure;
}

function partyIds(adventureId) {
  return db.prepare('SELECT character_id FROM adventure_party WHERE adventure_id = ? ORDER BY added_at, character_id')
    .all(Number(adventureId)).map(row => row.character_id);
}

// For live updates: who may follow this table, and which characters it shows now.
function getAdventureLiveScope({ adventureId, user }) {
  const adventure = loadAdventure(adventureId);
  if (!accessTo(adventure, user).view) throw new Error('Forbidden.');
  return {
    adventureId: adventure.id,
    characterIds: () => new Set(partyIds(adventure.id)),
    npcIds: () => new Set(db.prepare('SELECT npc_id FROM adventure_npcs WHERE adventure_id = ?').all(adventure.id).map(row => row.npc_id))
  };
}

// Admins and the adventure's own DM run it (party, finishing); players with a
// character in the party may look at the table. Its secrets (NPC stats and HP,
// NPCs not yet revealed, later encounters) are for its DM and the Root DM only,
// since some DMs play in other DMs' adventures. Without a DM, any admin.
function accessTo(adventure, user) {
  const isAdmin = Boolean(user && user.role === 'admin');
  const isDm = adventure.dm_player_id !== null && adventure.dm_player_id === Number(user && user.id);
  const isRoot = isAdmin && Number(user && user.id) === 0;
  const manage = isAdmin || isDm;
  const secret = isDm || isRoot || (isAdmin && adventure.dm_player_id === null);
  if (manage) return { manage: true, view: true, secret };
  const inParty = db.prepare(`
    SELECT 1 FROM adventure_party ap JOIN characters c ON c.id = ap.character_id
    WHERE ap.adventure_id = ? AND c.player_id = ?
  `).get(adventure.id, Number(user && user.id));
  return { manage: false, view: Boolean(inParty), secret: false };
}

function requireSecret(adventure, user) {
  requireManage(adventure, user);
  if (!accessTo(adventure, user).secret) throw new Error("Only this adventure's DM can do that (take the adventure over first).");
}

function readDmChanges(adventure) {
  try {
    const list = JSON.parse(adventure.dm_changes || '[]');
    return Array.isArray(list) ? list : [];
  } catch (error) {
    return [];
  }
}

// An admin becomes the adventure's DM (e.g. its DM can't make the session).
// Recorded on the adventure, so everyone can see who took over and when.
function takeOverAdventure({ adventureId, user }) {
  const adventure = loadAdventure(adventureId);
  requireManage(adventure, user);
  const userId = Number(user && user.id);
  if (userId === 0) throw new Error('The Root DM already sees everything; log in with your own account to run an adventure.');
  if (adventure.dm_player_id === userId) throw new Error('You are already the DM of this adventure.');
  const player = db.prepare('SELECT discord_tag FROM players WHERE id = ?').get(userId);
  const changes = [...readDmChanges(adventure), {
    fromId: adventure.dm_player_id, from: adventure.dm_name || null,
    toId: userId, to: player ? player.discord_tag : String(userId), at: new Date().toISOString()
  }];
  db.prepare('UPDATE adventures SET dm_player_id = ?, dm_changes = ? WHERE id = ?').run(userId, JSON.stringify(changes), adventure.id);
  return getAdventureTable({ adventureId: adventure.id, user });
}

// Show or hide an NPC on the table (hidden ones stay the DM's secret).
function setAdventureNpcHidden({ adventureId, user, npcId, hidden }) {
  const adventure = loadAdventure(adventureId);
  requireSecret(adventure, user);
  try { requireVisibleNpc(npcId, user); } catch { throw new Error('That NPC is not in this adventure.'); }
  const changed = db.prepare('UPDATE adventure_npcs SET hidden = ? WHERE adventure_id = ? AND npc_id = ?')
    .run(hidden ? 1 : 0, adventure.id, Number(npcId)).changes;
  if (!changed) throw new Error('That NPC is not in this adventure.');
  return getAdventureTable({ adventureId: adventure.id, user });
}

function requireManage(adventure, user) {
  if (!accessTo(adventure, user).manage) throw new Error('Forbidden.');
  if (adventure.status !== 'active') throw new Error('This adventure is no longer running.');
}

// Everything the adventure table shows. `candidates` (alive characters not in
// the party, with their player) only for those who can manage it.
// now: the clock for "the next session" (tests pin it).
function getAdventureTable({ adventureId, user, now = new Date() }) {
  const adventure = loadAdventure(adventureId);
  const access = accessTo(adventure, user);
  if (!access.view) throw new Error('Forbidden.');
  const ids = adventure.status === 'active'
    ? partyIds(adventure.id)
    : db.prepare('SELECT character_id FROM adventure_rewards WHERE adventure_id = ? ORDER BY id').all(adventure.id).map(row => row.character_id);
  const candidates = access.manage && adventure.status === 'active'
    ? db.prepare(`
        SELECT c.id, c.name, c.class, c.level, c.player_id, p.discord_tag AS player
        FROM characters c JOIN players p ON p.id = c.player_id
        WHERE c.status = 'alive'
        ORDER BY p.discord_tag COLLATE NOCASE, c.name COLLATE NOCASE
      `).all().filter(row => !ids.includes(row.id))
    : [];
  const dmCharacters = access.manage && adventure.dm_player_id
    ? db.prepare("SELECT id, name, level, xp, gold_cp FROM characters WHERE player_id = ? AND status = 'alive' ORDER BY name").all(adventure.dm_player_id)
      // The DM reward can't go to a character who took part.
      .filter(row => !ids.includes(row.id))
    : [];
  const party = getCharacterSnapshots(ids);
  return {
    adventure: {
      id: adventure.id,
      title: adventure.title,
      status: adventure.status,
      dm: adventure.dm_name || null,
      dmPlayerId: adventure.dm_player_id,
      startedAt: adventure.created_at,
      completedAt: adventure.completed_at,
      threadUrl: threadUrl(adventure),
      xp: adventure.xp_awarded,
      notes: adventure.description || ''
    },
    canManage: access.manage,
    // Scheduling (set in the Discord thread with /schedule): the next session and an open poll.
    schedule: (() => {
      const next = adventure.status === 'active' ? nextSessionForAdventure(adventure.id, now) : null;
      const poll = adventure.status === 'active' ? openPollForAdventure(adventure.id) : null;
      return {
        nextSession: next ? { startsAt: next.startsAt, text: formatSessionTime(next.startsAt) } : null,
        // Every coming session, to move or cancel (those who run the adventure).
        sessions: access.manage && adventure.status === 'active'
          ? adventureSessions(adventure.id).map(session => ({ id: session.id, text: formatSessionTime(session.startsAt), ...warsawInputs(session.startsAt), hours: session.minutes / 60 }))
          : [],
        openPoll: poll ? { options: poll.options.map(option => ({ letter: option.letter, text: formatSessionTime(option.startsAt), yes: option.yes.length, maybe: option.maybe.length })) } : null
      };
    })(),
    // Players roll for their own characters at the table (initiative and the rest).
    viewerId: Number(user && user.id) || 0,
    // The adventure's secrets (NPC stats, hidden NPCs): its DM and the Root DM.
    canSeeSecrets: access.secret,
    canTakeOver: access.manage && !access.secret && adventure.status === 'active' && Number(user && user.id) !== 0,
    // NPCs the DM keeps hidden: only how many, for other admins.
    hiddenNpcs: access.manage && !access.secret
      ? db.prepare('SELECT COUNT(*) AS n FROM adventure_npcs WHERE adventure_id = ? AND hidden = 1').get(adventure.id).n
      : 0,
    dmChanges: readDmChanges(adventure).map(change => ({ from: change.from, to: change.to, at: change.at })),
    party,
    // Planned encounters and their statblocks: the DM's secret until run.
    encounters: encountersForTable({
      adventureId: adventure.id, secret: access.secret, manage: access.manage, partyLevels: party.map(member => member.level)
    }),
    // Skill challenges: the running one for everyone (the DC only for the DM), all for the DM.
    challenges: require('./skillChallenges').challengesForTable({
      adventureId: adventure.id, secret: access.secret, manage: access.manage, viewerId: Number(user && user.id) || 0
    }),
    // Resources the DM tracks for party members and NPCs: the DM and the Root DM only.
    trackers: require('./trackers').trackersForTable({ adventureId: adventure.id, secret: access.secret }),
    // The party's latest rolls; private ones only for the DM (and the roller).
    rolls: getRecentRolls({ characterIds: ids, limit: 25, showPrivate: access.secret, viewerId: Number(user && user.id) || null }),
    // Monster rolls: all for the DM (hidden ones to reveal), the revealed ones for the party.
    encounterRolls: getEncounterRolls({ adventureId: adventure.id, secret: access.secret }),
    candidates,
    dmCharacters,
    // Notable NPCs with the party; stats and HP only for the DM.
    npcs: getAdventureNpcs(adventure.id, { showStats: access.secret, viewer: user }),
    // reservedBy: another DM has long-term plans for this NPC (a warning, not a lock).
    npcCandidates: access.secret && adventure.status === 'active'
      ? db.prepare(`
        SELECT n.id, n.name, n.affiliation, n.plans, n.owner_player_id, n.private, p.discord_tag AS owner_tag FROM npcs n
        LEFT JOIN players p ON p.id = n.owner_player_id
        WHERE n.status != 'dead' AND n.id NOT IN (SELECT npc_id FROM adventure_npcs WHERE adventure_id = ?) ORDER BY n.name COLLATE NOCASE
      `).all(adventure.id).filter(row => canSeeNpc(row, user)).map(row => ({
        id: row.id,
        name: row.name,
        affiliation: row.affiliation,
        reservedBy: row.plans === 'reserved' && row.owner_player_id !== Number(user && user.id)
          ? (row.owner_player_id === 0 ? 'Root DM' : row.owner_tag || 'another DM')
          : null
      }))
      : []
  };
}

// Adds an NPC to the adventure's table, or takes them off it (the DM).
function setAdventureNpc({ adventureId, user, npcId, inAdventure, hidden = false }) {
  const adventure = loadAdventure(adventureId);
  requireSecret(adventure, user);
  const npc = requireVisibleNpc(npcId, user);
  if (inAdventure) db.prepare('INSERT OR IGNORE INTO adventure_npcs (adventure_id, npc_id, hidden) VALUES (?, ?, ?)').run(adventure.id, npc.id, hidden ? 1 : 0);
  else db.prepare('DELETE FROM adventure_npcs WHERE adventure_id = ? AND npc_id = ?').run(adventure.id, npc.id);
  return getAdventureTable({ adventureId: adventure.id, user });
}

// Damage, healing or temporary HP for an NPC on the table (the DM).
// Damage takes temporary HP first; HP never go below 0 or above the maximum.
function changeNpcHp({ adventureId, user, npcId, action, amount }) {
  const adventure = loadAdventure(adventureId);
  requireSecret(adventure, user);
  const npc = db.prepare(`
    SELECT n.* FROM adventure_npcs an JOIN npcs n ON n.id = an.npc_id WHERE an.adventure_id = ? AND n.id = ?
  `).get(adventure.id, Number(npcId));
  if (!npc || !canSeeNpc(npc, user)) throw new Error('That NPC is not in this adventure.');
  if (!Number.isInteger(npc.hp_max)) throw new Error(`${npc.name} has no Hit Points set: add them on the Notable NPCs tab.`);
  const value = Number(amount);
  if (!Number.isInteger(value) || value < 0 || value > 10000) throw new Error('Enter a whole number from 0 to 10000.');
  let current = Number.isInteger(npc.hp_current) ? npc.hp_current : npc.hp_max;
  let temp = npc.hp_temp || 0;
  if (action === 'damage') {
    const absorbed = Math.min(temp, value);
    temp -= absorbed;
    current = Math.max(0, current - (value - absorbed));
  } else if (action === 'heal') {
    current = Math.min(npc.hp_max, current + value);
  } else if (action === 'tempHp') {
    temp = Math.max(temp, value);
  } else {
    throw new Error('Unknown action.');
  }
  db.prepare('UPDATE npcs SET hp_current = ?, hp_temp = ? WHERE id = ?').run(current, temp, npc.id);
  return { npc: { id: npc.id, name: npc.name, hpCurrent: current, hpMax: npc.hp_max, hpTemp: temp } };
}

function setPartyMember({ adventureId, user, characterId, inParty }) {
  return db.transaction(() => {
    const adventure = loadAdventure(adventureId);
    requireManage(adventure, user);
    const character = db.prepare('SELECT id, name, status FROM characters WHERE id = ?').get(Number(characterId));
    if (!character) throw new Error('Character not found.');
    if (inParty) {
      if (character.status !== 'alive') throw new Error(`${character.name} is not among the living.`);
      db.prepare('INSERT OR IGNORE INTO adventure_party (adventure_id, character_id) VALUES (?, ?)').run(adventure.id, character.id);
    } else {
      db.prepare('DELETE FROM adventure_party WHERE adventure_id = ? AND character_id = ?').run(adventure.id, character.id);
    }
    return getAdventureTable({ adventureId, user });
  })();
}

// Awards the adventure XP to the party and the same XP to the DM: to one of the
// DM's own characters, or +1 DM point banked with the DM. loot (optional):
// gold and items for the party and the DM's gold, 200 gp unless given (db/adventureLoot.js).
function finishAdventure({ adventureId, user, xp, dmCharacterId, notes, title, loot }) {
  return db.transaction(() => {
    const adventure = loadAdventure(adventureId);
    requireManage(adventure, user);
    const award = Number(xp);
    if (!Number.isInteger(award) || award < 0 || award > 20) throw new Error('XP must be a whole number from 0 to 20.');
    const party = partyIds(adventure.id);
    if (!party.length) throw new Error('Add the characters who took part before finishing the adventure.');

    let dmCharacter = null;
    if (dmCharacterId) {
      dmCharacter = db.prepare('SELECT id, player_id, xp, status FROM characters WHERE id = ?').get(Number(dmCharacterId));
      if (!dmCharacter || dmCharacter.player_id !== adventure.dm_player_id) throw new Error("The DM reward goes to one of the DM's own characters.");
      if (party.includes(dmCharacter.id)) throw new Error('The DM reward cannot go to a character in the party.');
    }
    const { planLoot, giveLoot } = require('./adventureLoot');
    const lootPlan = planLoot({ loot, party, dmPlayerId: adventure.dm_player_id });

    const getXp = db.prepare('SELECT xp FROM characters WHERE id = ?');
    for (const characterId of party) {
      db.prepare('INSERT INTO adventure_rewards (adventure_id, character_id, xp) VALUES (?, ?, ?)').run(adventure.id, characterId, award);
      updateCharacterProgression(characterId, getXp.get(characterId).xp + award);
    }
    // The DM gets the same XP as the party (at least 1): to one of their characters, or banked as DM points.
    const { giveDmReward, dmRewardFor } = require('./adventures');
    const dmRewardXp = giveDmReward({
      dmCharacterId: dmCharacter ? dmCharacter.id : null, dmPlayerId: adventure.dm_player_id, xp: dmRewardFor(award)
    });

    const finalTitle = title === undefined ? adventure.title : cleanTitle(title);
    db.prepare(`
      UPDATE adventures SET status = 'completed', completed_at = CURRENT_TIMESTAMP, xp_awarded = ?,
        dm_character_id = ?, dm_reward_xp = ?, description = ?, title = ?
      WHERE id = ?
    `).run(award, dmCharacter ? dmCharacter.id : null, dmRewardXp, String(notes || '').slice(0, MAX_NOTES),
      finalTitle, adventure.id);
    const given = giveLoot({ plan: lootPlan, adventure, title: finalTitle, user });
    return {
      adventureId: adventure.id, party: party.length, xp: award, dmRewardXp, dmReward: dmCharacter ? 'character' : (adventure.dm_player_id ? 'point' : 'none'),
      loot: given
    };
  })();
}

// An adventure that didn't happen: nothing is awarded.
function cancelAdventure({ adventureId, user }) {
  const adventure = loadAdventure(adventureId);
  requireManage(adventure, user);
  db.prepare("UPDATE adventures SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE id = ?").run(adventure.id);
}

// An adventure started by hand (no Discord thread), for admins.
function startAdventure({ title, dmPlayerId }) {
  const id = Number(db.prepare("INSERT INTO adventures (title, description, xp_awarded, dm_player_id, status) VALUES (?, '', 1, ?, 'active')")
    .run(cleanTitle(title), dmPlayerId ? Number(dmPlayerId) : null).lastInsertRowid);
  return id;
}

// Active adventures this user can open (as DM or with a character in the party).
function getAdventuresForUser(user) {
  return getActiveAdventures().filter(adventure => accessTo(adventure, user).view);
}

module.exports = {
  createAdventureFromThread,
  renameAdventureForThread,
  getActiveAdventures,
  getAdventuresForUser,
  getAdventureTable,
  getAdventureLiveScope,
  setAdventureNpc,
  changeNpcHp,
  setPartyMember,
  finishAdventure,
  cancelAdventure,
  startAdventure,
  adventureThreadUrl: threadUrl,
  linkAdventureToThread,
  canManageAdventure: (adventure, user) => accessTo(adventure, user).manage,
  canSeeAdventureSecrets: (adventure, user) => accessTo(adventure, user).secret,
  takeOverAdventure,
  setAdventureNpcHidden,
  // For db/encounters.js.
  loadAdventureRow: loadAdventure,
  requireAdventureSecret: requireSecret
};

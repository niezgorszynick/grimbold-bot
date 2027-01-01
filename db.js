// db.js — SQLite access for the bot and the admin panel. The database is
// opened and migrated in db/connection.js; each area lives in its own module
// under db/, and this file re-exports them under one object.

'use strict';

const { db } = require('./db/connection');

module.exports = {
  ...require('./db/players'),
  ...require('./db/characters'),
  ...require('./db/adventures'),
  ...require('./db/shop'),
  ...require('./db/restock'),
  ...require('./db/artisans'),
  ...require('./db/deliveries'),
  ...require('./db/auctions'),
  ...require('./db/analytics'),
  ...require('./db/spells'),
  ...require('./db/magicItems'),
  ...require('./db/inventory'),
  ...require('./db/itemUses'),
  ...require('./db/catalogMechanics'),
  ...require('./db/combat'),
  ...require('./db/roster'),
  ...require('./db/activeAdventures'),
  ...require('./db/adventureLoot'),
  ...require('./db/encounters'),
  ...require('./db/dice'),
  ...require('./db/gold'),
  ...require('./db/npcs'),
  ...require('./db/gifts'),
  ...require('./db/reservations'),
  ...require('./db/monsterImports'),
  ...require('./db/schedule'),
  ...require('./db/worldMap'),
  ...require('./db/skillChallenges'),
  ...require('./db/trackers'),
  ...require('./db/npcFiles'),
  ...require('./db/characterPortraits'),
  ...require('./db/proficiencies'),
  ...require('./db/wildShape'),
  ...require('./db/familiars'),
  ...require('./db/levelLog'),
  ...require('./db/characterPdf'),
  ...require('./db/spellEffects'),
  ...require('./db/lineup'),
  ...require('./db/characterDocs'),
  ...require('./db/backstories'),
  ...require('./db/shopManagers'),
  ...require('./db/art'),
  ...require('./db/legends'),
  ...require('./db/tokens'),
  ...require('./db/battleMaps'),
  ...require('./db/npcVoice'),
  ...require('./db/xmasBanner'),
  ...require('./db/storyThreads'),
  // Direct database access for scripts (seed, restock, maintenance)
  db,
  prepare: (sql) => db.prepare(sql),
  transaction: (fn) => db.transaction(fn)
};

// Finished adventures from before the DM got the adventure's XP: the rest of
// their DM reward, once (db/adventures.js; a no-op afterwards).
module.exports.settleDmRewards();

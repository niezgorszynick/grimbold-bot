// Find Steed on the companion card: rules/steed.js, db/familiars.js.
const path = require('path');
process.env.RULES_CONTENT_DIR = path.join(__dirname, 'fixtures', 'familiars');

const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const abilities = Object.fromEntries(Object.entries({ str: 16, dex: 10, con: 14, int: 8, wis: 12, cha: 16 }).map(([key, score]) => [key, { score }]));
const paladin = (level, sheet = {}) => ({ classes: [{ className: 'Paladin', subclassName: 'Oath of Glory', level }], species: 'Aasimar', sheetData: { abilities, ...sheet } });

function addPaladin(owner, name, level, sheet = {}) {
  const id = Number(db.prepare(`INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, ?, 'Aasimar', 'Paladin', 'Oath of Glory', ?, 0, 'alive', 0, ?)`).run(owner, name, level, JSON.stringify({ abilities, ...sheet })).lastInsertRowid);
  db.prepare("INSERT INTO character_classes (character_id, class_name, subclass_name, class_level, is_primary) VALUES (?, 'Paladin', 'Oath of Glory', ?, 1)").run(id, level);
  return id;
}

test('a Paladin has a steed from level 5, whose numbers follow the spell level and the caster', () => {
  assert.equal(rules.familiarRules(paladin(4)), null);
  const status = rules.familiarRules(paladin(6));
  assert.equal(status.steedOnly, true);
  assert.deepEqual([status.steed.maxLevel, status.steed.attackBonus, status.steed.saveDc, status.steed.faithful], [2, 6, 14, true]);
  assert.deepEqual(rules.familiarForms(status).map(form => form.name), ['Otherworldly Steed']);
  assert.match(rules.familiarFormProblem('Practice Owlet', status), /Find Steed only/);

  const steed = rules.familiarBlock('Otherworldly Steed', status, { creatureType: 'Celestial' });
  assert.deepEqual([steed.armorClass, steed.hpMax, steed.speed, steed.canAttack], [12, 25, '60 ft.', true]);
  assert.deepEqual([steed.actions[0].attack.bonus, steed.actions[0].attack.damage.formula, steed.actions[0].attack.damage.type], [6, '1d8+2', 'Radiant']);
  assert.match(steed.bonusActions[0].name, /Healing Touch/);

  const high = rules.familiarRules(paladin(13));
  assert.equal(high.steed.maxLevel, 4);
  const fiend = rules.familiarBlock('Otherworldly Steed', high, { creatureType: 'Fiend', options: { steedLevel: 4 } });
  assert.deepEqual([fiend.armorClass, fiend.hpMax, fiend.speed], [14, 45, '60 ft., Fly 60 ft.']);
  assert.equal(fiend.actions[0].attack.damage.type, 'Necrotic');
  assert.match(fiend.bonusActions[0].text, new RegExp(`DC ${high.steed.saveDc}\\)`));
  assert.match(rules.familiarBlock('Otherworldly Steed', high, { creatureType: 'Fey' }).bonusActions[0].name, /Fey Step/);
  // Someone without the spell, when the DM allows any statblock.
  const granted = rules.familiarRules({ classes: [{ className: 'Fighter', level: 3 }], sheetData: {} }, { dmGranted: true });
  assert.match(rules.familiarFormProblem('Otherworldly Steed', granted), /needs the Find Steed/);
  assert.equal(rules.familiarFormProblem('Otherworldly Steed', granted, { anyForm: true }), null);
  assert.equal(rules.familiarBlock('Otherworldly Steed', granted, {}).hpMax, 25);
});

test('the steed on the sheet: cast at a level, attack and healing dice, and the rider\'s initiative in a fight', () => {
  const dm = createPlayer();
  const playerId = createPlayer();
  const user = { id: playerId, role: 'player' };
  const id = addPaladin(playerId, 'Aurel', 9);
  const act = change => db.changeCharacterFamiliar({ id, user, change });
  assert.throws(() => act({ action: 'summon', options: { steedLevel: 4 } }), /level 2–3/);
  assert.throws(() => act({ action: 'summon', creatureType: 'Undead' }), /A steed is a/);
  const { familiar } = act({ action: 'summon', name: 'Blask', creatureType: 'Celestial', options: { steedLevel: 3 } });
  assert.deepEqual([familiar.isSteed, familiar.block.armorClass, familiar.hp.max], [true, 13, 35]);

  const roll = request => db.rollForCharacter({ characterId: id, user, request: { roll: request } });
  assert.equal(roll('familiar:actions:0:hit').formula, `1d20+${familiar.rules.steed.attackBonus}`);
  assert.equal(roll('familiar:actions:0:damage:0').formula, '1d8+3');
  assert.equal(roll('familiar:healingTouch').formula, '2d8+3');
  assert.throws(() => roll('familiar:initiative'), /not on this character sheet/);

  db.prepare('UPDATE players SET discord_id = ? WHERE id = ?').run('steed-dm', dm);
  const { adventure } = db.createAdventureFromThread({ threadId: 'steed-thread', title: 'Riders', ownerDiscordId: 'steed-dm' });
  const asDm = { adventureId: adventure.id, user: { id: dm, role: 'player' } };
  db.setPartyMember({ ...asDm, characterId: id, inParty: true });
  assert.equal(db.getAdventureTable(asDm).party[0].familiar.isSteed, true);
  const encounterId = db.createEncounter({ ...asDm, name: 'Road' }).encounters.list[0].id;
  db.addEncounterCharacters({ ...asDm, encounterId });
  db.runEncounter({ ...asDm, encounterId });
  const total = roll('initiative').total;
  const fighters = () => Object.fromEntries(db.getAdventureTable(asDm).encounters.list[0].combatants.map(row => [row.kind, row]));
  assert.deepEqual([fighters().pc.initiative, fighters().familiar.initiative], [total, total]);
  db.removeCombatant({ ...asDm, combatantId: fighters().familiar.id });
  db.addEncounterFamiliar({ ...asDm, encounterId, characterId: id });
  assert.equal(fighters().familiar.initiative, total, 'joining late: the initiative its rider rolled');
});

test('a steed that was given as a familiar with 1 HP gets full HP and its real numbers', () => {
  const playerId = createPlayer();
  const id = addPaladin(playerId, 'Old Rider', 6);
  db.prepare("INSERT INTO companions (character_id, kind, form, creature_type, hp_current, status, dm_granted, any_form) VALUES (?, 'familiar', 'Otherworldly Steed', 'Celestial', 1, 'active', 1, 1)").run(id);
  require('../db/migrations').MIGRATIONS.find(entry => entry.version === 72).up(db.db);
  const view = db.getCharacterFamiliar({ id, user: { id: playerId, role: 'player' } });
  assert.deepEqual([view.hp.current, view.hp.max, view.block.armorClass, view.isSteed], [25, 25, 12, true]);
});

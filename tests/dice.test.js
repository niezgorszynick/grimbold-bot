const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const fixed = values => () => values.shift();

test('dice formulas roll with advantage, disadvantage, crits and kept dice', () => {
  assert.deepEqual(rules.parseFormula('2d6 + 1d8 - 1').map(term => term.sides || term.sign * term.flat), [6, 8, -1]);
  assert.throws(() => rules.parseFormula('1d20+'), /Can't read/);
  assert.throws(() => rules.parseFormula('100d6'), /1–50 dice/);

  let roll = rules.rollFormula('1d20+5', { mode: 'advantage', rng: fixed([4, 17]) });
  assert.equal(roll.total, 22);
  assert.equal(roll.natural, 17);
  assert.equal(rules.describeRoll(roll), '2d20 [~~4~~, 17] + 5');
  roll = rules.rollFormula('1d20+5', { mode: 'disadvantage', rng: fixed([4, 17]) });
  assert.equal(roll.total, 9);
  roll = rules.rollFormula('2d6+4', { critical: true, rng: fixed([1, 2, 3, 4]) });
  assert.equal(roll.formula, '4d6+4');
  assert.equal(roll.total, 14);
  assert.equal(rules.rollFormula('4d6kh3', { rng: fixed([1, 6, 5, 4]) }).total, 15);
  assert.equal(rules.rollFormula('5').total, 5, 'flat damage (unarmed strike)');
  const real = rules.rollFormula('1d20');
  assert.ok(real.total >= 1 && real.total <= 20);
});

function fighter(playerId) {
  const character = rules.buildStartingCharacter({
    name: 'Kael', species: 'Human', size: 'Medium', className: 'Fighter', subclass: 'Champion', fightingStyle: 'Great Weapon Fighting',
    background: 'Soldier', generationMethod: 'Standard Array',
    baseScores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, backgroundBonuses: { str: 2, con: 1 },
    versatileFeat: { name: 'Alert' }, speciesSkills: ['Insight'], classSkills: ['Perception', 'Survival'],
    backgroundTool: 'Dice', languages: ['Dwarvish', 'Orc'], classEquipment: 'A', backgroundEquipment: 'A'
  });
  return db.insertStartingCharacter(playerId, character);
}

test('each character can roll the bonuses on their sheet', () => {
  const id = fighter(createPlayer());
  const options = db.rollOptions(db.getCharacterById(id));
  const formula = key => options.get(key).formula;
  assert.equal(formula('check:str'), '1d20+3');
  assert.equal(formula('save:str'), '1d20+5', 'proficient STR save');
  assert.equal(formula('skill:Athletics'), '1d20+5');
  assert.equal(formula('skill:Arcana'), '1d20-1');
  assert.equal(formula('initiative'), '1d20+3', 'DEX +1 and Alert adds proficiency');
  const greatsword = [...options.values()].find(option => /^Greatsword attack/.test(option.label));
  assert.equal(greatsword.formula, '1d20+5');
  assert.equal(options.get(greatsword.id.replace(':hit', ':damage')).formula, '2d6+3');
});

test('who may roll: owner, admin and the DM of a running adventure', async () => {
  const owner = createPlayer();
  const stranger = createPlayer();
  const dm = createPlayer();
  const id = fighter(owner);
  const asOwner = { characterId: id, user: { id: owner, role: 'player' } };

  const roll = db.rollForCharacter({ ...asOwner, request: { roll: 'skill:Athletics', mode: 'advantage' } });
  assert.equal(roll.label, 'Athletics (STR)');
  assert.equal(roll.formula, '2d20kh1+5');
  assert.equal(roll.mode, 'advantage');
  assert.ok(roll.total >= 6 && roll.total <= 25);
  assert.throws(() => db.rollForCharacter({ characterId: id, user: { id: stranger, role: 'player' }, request: { roll: 'initiative' } }), /Forbidden/);
  assert.ok(db.rollForCharacter({ characterId: id, user: { id: 0, role: 'admin' }, request: { roll: 'initiative' } }).total);
  assert.throws(() => db.rollForCharacter({ ...asOwner, request: { roll: 'skill:Cooking' } }), /not on this character sheet/);

  // Custom formulas, and crits only double damage.
  const custom = db.rollForCharacter({ ...asOwner, request: { formula: '1d4+1d6', label: 'Bless + Hex', critical: true } });
  assert.equal(custom.formula, '2d4+2d6');
  assert.equal(custom.label, 'Bless + Hex — critical');
  const save = db.rollForCharacter({ ...asOwner, request: { roll: 'save:con', critical: true } });
  assert.equal(save.critical, false);

  // The DM of a running adventure rolls for the party.
  db.prepare('UPDATE players SET discord_id = ? WHERE id = ?').run('dm-discord', dm);
  const { adventure } = db.createAdventureFromThread({ threadId: 'dice-thread', title: 'Test', ownerDiscordId: 'dm-discord' });
  assert.throws(() => db.rollForCharacter({ characterId: id, user: { id: dm, role: 'player' }, request: { roll: 'initiative' } }), /Forbidden/);
  db.setPartyMember({ adventureId: adventure.id, user: { id: dm, role: 'player' }, characterId: id, inParty: true });
  const secret = db.rollForCharacter({ characterId: id, user: { id: dm, role: 'player' }, request: { roll: 'save:wis', private: true } });
  assert.equal(secret.private, true);

  // Private rolls: hidden from the party, shown to the DM.
  const forOwner = db.getAdventureTable({ adventureId: adventure.id, user: { id: owner, role: 'player' } }).rolls.find(entry => entry.id === secret.id);
  assert.equal(forOwner.total, null);
  assert.equal(forOwner.text, 'Private roll for the DM');
  const forDm = db.getAdventureTable({ adventureId: adventure.id, user: { id: dm, role: 'player' } }).rolls.find(entry => entry.id === secret.id);
  assert.equal(forDm.total, secret.total);
});

test('the Owlbear key reads only its own player\'s new rolls', () => {
  const player = createPlayer();
  const other = createPlayer();
  const id = fighter(player);
  const otherId = fighter(other);
  const key = db.getVttKey({ playerId: player });
  assert.equal(db.getVttKey({ playerId: player }), key, 'the same key until a new one is made');
  assert.throws(() => db.getVttKey({ playerId: 0 }), /Only player accounts/);

  db.rollForCharacter({ characterId: id, user: { id: player, role: 'player' }, request: { roll: 'initiative' } });
  const first = db.getVttRolls({ key });
  assert.deepEqual(first.rolls, [], 'first contact: no history');
  assert.ok(first.latest > 0);

  const a = db.rollForCharacter({ characterId: id, user: { id: player, role: 'player' }, request: { roll: 'check:dex' } });
  db.rollForCharacter({ characterId: otherId, user: { id: other, role: 'player' }, request: { roll: 'check:dex' } });
  const b = db.rollForCharacter({ characterId: id, user: { id: player, role: 'player' }, request: { roll: 'save:con', private: true } });
  const feed = db.getVttRolls({ key, after: first.latest });
  assert.deepEqual(feed.rolls.map(roll => roll.id), [a.id, b.id]);
  assert.equal(feed.rolls[1].private, true);
  assert.equal(feed.rolls[0].character, 'Kael');

  const fresh = db.getVttKey({ playerId: player, regenerate: true });
  assert.notEqual(fresh, key);
  assert.throws(() => db.getVttRolls({ key }), /Unknown key/);
});

test("free rolls (the dice tray, panel or Owlbear) reach the roller's Owlbear feed", () => {
  const player = createPlayer();
  const key = db.getVttKey({ playerId: player });
  const first = db.getVttRolls({ key });
  assert.deepEqual(first.freeRolls, [], 'first contact: no history');
  const a = db.rollFree({ playerId: player, isDm: true, request: { formula: '1d20+3', mode: 'disadvantage', label: 'Ambush' } });
  assert.equal(a.character, 'DM');
  assert.equal(a.formula, '2d20kl1+3');
  const b = db.rollFree({ playerId: player, request: { formula: '2d6', private: true } });
  assert.notEqual(b.character, 'DM', "not a DM: the account's tag");
  assert.equal(b.label, '2d6');
  const feed = db.getVttRolls({ key, afterFree: first.latestFree });
  assert.deepEqual(feed.freeRolls.map(roll => roll.id), [a.id, b.id]);
  assert.equal(feed.freeRolls[1].private, true);
  assert.equal(feed.latestFree, b.freeId);
  assert.deepEqual(db.getVttRolls({ key, afterFree: b.freeId }).freeRolls, []);
  assert.throws(() => db.rollFree({ playerId: 0, request: { formula: '1d20' } }), /player accounts/);
  assert.throws(() => db.rollFree({ playerId: player, request: { formula: 'lots of dice' } }));
});

test('the extension manifest and feed are public, with CORS', async () => {
  const express = require('express');
  const app = express();
  app.use('/vtt', require('../vtt'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const manifest = await fetch(`${base}/vtt/manifest.json`);
    assert.equal(manifest.headers.get('access-control-allow-origin'), '*');
    const body = await manifest.json();
    assert.equal(body.manifest_version, 1);
    assert.equal(body.background_url, '/vtt/background.html');
    assert.equal(body.action.popover, '/vtt/popover.html');
    assert.ok(body.description.length <= 128, 'Owlbear refuses longer descriptions');
    assert.ok(body.name.length <= 128 && body.action.title.length <= 128);
    for (const file of ['/vtt/background.html', '/vtt/popover.html', '/vtt/background.js', '/vtt/shared.js', '/vtt/icon.svg', '/vtt/challenge.html', '/vtt/challenge.js', '/vtt/rolls.html', '/vtt/rolls.js', '/vtt/frame.js', '/vtt/ui.js', '/vtt/ghost.html', '/vtt/panels.js', '/vtt/tray.html', '/vtt/tray.js', '/vtt/encounter.html', '/vtt/encounter.js']) {
      assert.equal((await fetch(base + file)).status, 200, file);
    }
    const denied = await fetch(`${base}/vtt/rolls?key=not-a-real-key-at-all`);
    assert.equal(denied.status, 401);

    // The dice tray: a free roll with the key, no character sheet behind it.
    const key = db.getVttKey({ playerId: createPlayer() });
    const roll = body => fetch(`${base}/vtt/roll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d20 = await (await roll({ key, formula: '1d20+2', mode: 'advantage', label: 'Perception for the goblins', private: true })).json();
    assert.equal(d20.formula, '2d20kh1+2');
    assert.ok(d20.total >= 3 && d20.total <= 22);
    assert.ok(d20.natural >= 1 && d20.natural <= 20);
    assert.equal(d20.label, 'Perception for the goblins');
    assert.equal(d20.private, true);
    assert.match(d20.id, /^free-/);
    const d100 = await (await roll({ key, formula: '1d100' })).json();
    assert.equal(d100.label, '1d100', 'no label: the formula');
    assert.equal(d100.natural, null);
    assert.equal((await roll({ key, formula: 'fireball' })).status, 400);
    assert.equal((await roll({ key: 'not-a-real-key-at-all', formula: '1d20' })).status, 401);
    const dm = await (await roll({ key, formula: '1d6', roller: 'DM' })).json();
    assert.equal(dm.character, 'DM');
  } finally {
    server.close();
  }
});

test('panel d20 rolls show in the roll history and count towards the d20 stats', () => {
  const owner = createPlayer();
  const id = fighter(owner);
  const before = db.getDiceAnalytics();
  const user = { id: owner, role: 'player' };
  const advantage = db.rollForCharacter({ characterId: id, user, request: { roll: 'skill:Athletics', mode: 'advantage' } });
  db.rollForCharacter({ characterId: id, user, request: { roll: 'attack:0:damage' } });
  const secret = db.rollForCharacter({ characterId: id, user, request: { roll: 'save:wis', private: true } });

  const history = db.getSheetD20Rolls({ limit: 10 });
  const listed = history.find(roll => roll.id === advantage.id);
  assert.equal(listed.faces.length, 2, 'both dice of an advantage roll');
  assert.equal(listed.faces.filter(face => face.kept).length, 1);
  assert.ok(!history.some(roll => /damage/.test(roll.label)), 'rolls without a d20 are left out');
  const hidden = history.find(roll => roll.id === secret.id);
  assert.equal(hidden.total, null);
  assert.deepEqual(hidden.faces, []);
  assert.equal(db.getSheetD20Rolls({ limit: 10, showPrivate: true }).find(roll => roll.id === secret.id).total, secret.total);
  assert.equal(db.getSheetD20Rolls({ limit: 10, viewerId: owner }).find(roll => roll.id === secret.id).total, secret.total, 'the roller sees their own');

  const after = db.getDiceAnalytics();
  assert.equal(after.sheetRolls - before.sheetRolls, 3, '2 dice for advantage + 1 for the save');
  assert.equal(after.totalRolls - before.totalRolls, 3);
  assert.equal(Object.values(after.distribution).reduce((sum, count) => sum + count, 0), after.totalRolls);
});

test('every die rolled in the panel has its own history and distribution', () => {
  const owner = createPlayer();
  const id = fighter(owner);
  const user = { id: owner, role: 'player' };
  const count = sides => db.getOtherDiceAnalytics().find(die => die.sides === sides).totalRolls;
  const before = { d6: count(6), d4: count(4), d100: count(100) };

  const greatsword = [...db.rollOptions(db.getCharacterById(id)).values()].find(option => option.label.startsWith('Greatsword damage'));
  const damage = db.rollForCharacter({ characterId: id, user, request: { roll: greatsword.id, critical: true } });
  assert.equal(damage.formula, '4d6+3');
  const custom = db.rollForCharacter({ characterId: id, user, request: { formula: '1d4+1d100', label: 'Wild magic' } });

  assert.equal(count(6) - before.d6, 4, 'every d6 of the crit counts');
  assert.equal(count(4) - before.d4, 1);
  assert.equal(count(100) - before.d100, 1);
  const d6 = db.getOtherDiceAnalytics().find(die => die.sides === 6);
  assert.equal(d6.expectedAverage, 3.5);
  assert.equal(Object.keys(d6.distribution).length, 6);

  const sixes = db.getSheetRollsByDie({ sides: 6 });
  assert.equal(sixes[0].id, damage.id);
  assert.equal(sixes[0].faces.length, 4);
  assert.ok(!sixes.some(roll => roll.id === custom.id));
  assert.equal(db.getSheetRollsByDie({ sides: 100 })[0].id, custom.id);
  assert.ok(!db.getSheetD20Rolls().some(roll => roll.id === damage.id), 'no d20 in a damage roll');
});

test('initiative is a DEX check: DEX, Alert and items, but not Jack of All Trades', () => {
  const sheet = (extra = {}) => ({ abilities: { dex: { score: 16 }, cha: { score: 14 } }, originFeats: [], ...extra });
  const bard = [{ className: 'Bard', subclassName: 'College of Lore', level: 5 }];
  assert.deepEqual(rules.initiativeOf({ classes: bard, sheetData: sheet() }), { total: 3, parts: [{ label: 'DEX', value: 3 }], advantage: [] });
  const alert = rules.initiativeOf({ classes: bard, sheetData: sheet({ originFeats: [{ name: 'Alert' }] }) });
  assert.equal(alert.total, 6, 'DEX +3 and Alert +3 at level 5');
  const champion = rules.initiativeOf({ classes: [{ className: 'Fighter', subclassName: 'Champion', level: 3 }], sheetData: sheet() });
  assert.deepEqual(champion.advantage, ['Remarkable Athlete']);

  // The roller agrees, and Jack of All Trades only helps skills.
  const owner = createPlayer();
  const id = db.insertStartingCharacter(owner, rules.buildStartingCharacter({
    name: 'Lyra', species: 'Human', size: 'Medium', className: 'Bard', subclass: 'College of Valor', background: 'Entertainer',
    generationMethod: 'Standard Array', baseScores: { str: 8, dex: 14, con: 13, int: 10, wis: 12, cha: 15 }, backgroundBonuses: { cha: 2, dex: 1 },
    versatileFeat: { name: 'Tough' }, speciesSkills: ['Insight'], classSkills: ['Persuasion', 'History', 'Arcana'],
    classTools: ['Lute', 'Flute', 'Drum'], equipmentChoices: { instrument: 'Lute' }, backgroundTool: 'Horn',
    originFeatChoices: { picks: ['Bagpipes', 'Lyre', 'Viol'] }, languages: ['Elvish', 'Giant'], classEquipment: 'A', backgroundEquipment: 'A',
    featureChoices: { 'Bard:2:Expertise': ['Persuasion', 'Performance'] }
  }));
  const options = db.rollOptions(db.getCharacterById(id));
  assert.equal(options.get('initiative').formula, '1d20+2', 'DEX 15 → +2, no Jack of All Trades');
  assert.equal(options.get('check:dex').formula, '1d20+2');
  assert.equal(options.get('skill:Stealth').formula, '1d20+3', 'DEX +2 and Jack of All Trades +1');

  // Debug mode: what adds up to each roll, and the sheet learns about Jack of All Trades.
  assert.equal(db.hasJackOfAllTrades(db.getCharacterById(id)), true);
  assert.equal(db.breakdownText(options.get('skill:Stealth')), '1d20+3 = d20 + DEX +2 + Jack of All Trades (½ proficiency) +1');
  assert.equal(db.breakdownText(options.get('initiative')), '1d20+2 = d20 + DEX +2');
  const admin = { id: 0, role: 'admin' };
  const breakdowns = db.rollBreakdowns({ characterId: id, user: admin });
  for (const roll of breakdowns.filter(entry => /^1d20/.test(entry.formula) && entry.breakdown)) {
    assert.doesNotMatch(roll.breakdown, /add up to/, `${roll.label}: the parts add up to the roll`);
  }
  assert.ok(breakdowns.find(entry => entry.id === 'skill:Persuasion').breakdown.includes('Expertise'));
  assert.throws(() => db.rollBreakdowns({ characterId: id, user: { id: createPlayer(), role: 'player' } }), /Forbidden/);
  const rolled = db.rollForCharacter({ characterId: id, user: admin, request: { roll: 'skill:Stealth' } });
  assert.match(rolled.breakdown, /Jack of All Trades/, 'the roll result says how it was calculated');
});

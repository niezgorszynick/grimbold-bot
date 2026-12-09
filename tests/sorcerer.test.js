const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const abilities = scores => Object.fromEntries(Object.entries({ str: 8, dex: 14, con: 14, int: 10, wis: 10, cha: 16, ...scores })
  .map(([key, score]) => [key, { score }]));
const sorcerer = level => [{ className: 'Sorcerer', subclassName: 'Shadow Sorcery', level }];

function addSorcerer(owner, level, extra = {}) {
  const id = Number(db.prepare(`INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, 'Vesper', 'Human', 'Sorcerer', 'Shadow Sorcery', ?, 0, 'alive', 0, ?)`)
    .run(owner, level, JSON.stringify({ abilities: abilities({}), savingProficiencies: ['con', 'cha'], ...extra })).lastInsertRowid);
  db.prepare('INSERT INTO character_classes (character_id, class_name, subclass_name, class_level) VALUES (?, ?, ?, ?)').run(id, 'Sorcerer', 'Shadow Sorcery', level);
  return id;
}

// Vitals actions as the route applies them.
function vitalsActor(id, level) {
  const sheet = () => JSON.parse(db.getCharacterById(id).sheet_data);
  return (action, params = {}) => {
    const context = rules.deriveVitalsContext({ species: 'Human', sheetData: sheet(), classRows: sorcerer(level) });
    const outcome = rules.applyVitalsAction(rules.normalizeVitals(sheet(), context.hpMax), action, params, context);
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify({ ...sheet(), ...outcome.vitals }), id);
    return { ...outcome, view: rules.buildVitalsView(outcome.vitals, context, outcome.hpMax) };
  };
}

test('Metamagic: known options by level, which fit a spell, and replacing one per Sorcerer level', () => {
  assert.equal(rules.metamagicLimit(sorcerer(1)), 0);
  assert.equal(rules.metamagicLimit(sorcerer(2)), 2);
  assert.equal(rules.metamagicLimit(sorcerer(10)), 4);
  assert.equal(rules.metamagicLimit(sorcerer(17)), 6);

  const all = rules.METAMAGIC_NAMES;
  const fireball = rules.metamagicFor(rules.findSpell('Fireball'), all);
  assert.deepEqual(fireball.cast, ['Careful Spell', 'Distant Spell', 'Heightened Spell', 'Quickened Spell', 'Subtle Spell', 'Transmuted Spell']);
  assert.deepEqual(fireball.after, ['Empowered Spell']);
  const fireBolt = rules.metamagicFor(rules.findSpell('Fire Bolt'), all);
  assert.ok(fireBolt.after.includes('Seeking Spell'));
  assert.ok(!fireBolt.cast.includes('Twinned Spell'), 'cantrips are not twinned');
  const hold = rules.metamagicFor(rules.findSpell('Hold Person'), all).cast;
  assert.ok(hold.includes('Twinned Spell') && hold.includes('Extended Spell'));
  assert.ok(!rules.metamagicFor(rules.findSpell('Shield'), all).cast.includes('Quickened Spell'), 'a Reaction is not quickened');
  assert.ok(!rules.metamagicFor(rules.findSpell('Shield'), all).cast.includes('Distant Spell'), 'Self has no range to double');

  const state = rules.readSpellcasting({});
  const first = rules.chooseMetamagic({ classes: sorcerer(3), sheetData: {}, state, names: ['Careful Spell', 'Quickened Spell'] });
  assert.deepEqual(first.metamagic, ['Careful Spell', 'Quickened Spell']);
  assert.throws(() => rules.chooseMetamagic({ classes: sorcerer(3), sheetData: { metamagic: first.metamagic }, state: first.state, names: ['Careful Spell', 'Subtle Spell'] }),
    /only be replaced when you gain a Sorcerer level/);
  assert.throws(() => rules.chooseMetamagic({ classes: sorcerer(3), sheetData: {}, state, names: ['Careful Spell', 'Quickened Spell', 'Subtle Spell'] }), /know 2/);
  const leveled = rules.onLevelUp(first.state, [], 'Sorcerer');
  const swapped = rules.chooseMetamagic({ classes: sorcerer(4), sheetData: { metamagic: first.metamagic }, state: leveled, names: ['Careful Spell', 'Subtle Spell'] });
  assert.deepEqual(swapped.metamagic, ['Careful Spell', 'Subtle Spell']);
  assert.equal(swapped.state.changes.Metamagic.swaps, 0);
});

test('Innate Sorcery: Start spends a use, raises the Sorcerer DC and gives Advantage on spell attacks; Sorcery Points from level 7', () => {
  const owner = createPlayer();
  const id = addSorcerer(owner, 7);
  const act = vitalsActor(id, 7);
  const sorcSource = () => rules.getSpellSources({ classes: sorcerer(7), species: 'Human', sheetData: JSON.parse(db.getCharacterById(id).sheet_data) })
    .find(source => source.key === 'Sorcerer');
  const attack = () => db.rollOptions(db.getCharacterById(id)).get('spell:Sorcerer');

  assert.equal(sorcSource().saveDc, 14, '8 + PB 3 + CHA 3');
  assert.equal(attack().advantage, undefined);
  let result = act('startEffect', { effect: 'innateSorcery' });
  assert.deepEqual(result.events, ['effectStarted:innateSorcery']);
  assert.equal(sorcSource().saveDc, 15);
  assert.deepEqual(attack().advantage, ['Innate Sorcery']);
  assert.equal(result.view.resources.find(entry => entry.key === 'innateSorcery').used, 1);
  act('endEffect', { effect: 'innateSorcery' });
  assert.equal(sorcSource().saveDc, 14);

  // Both uses gone: Sorcery Incarnate starts it with 2 Sorcery Points.
  act('useResource', { key: 'innateSorcery' });
  assert.throws(() => act('startEffect', { effect: 'innateSorcery' }), /only 0 left/);
  result = act('startEffect', { effect: 'innateSorcery', withPoints: true });
  assert.equal(result.view.resources.find(entry => entry.key === 'sorceryPoints').used, 2);
  assert.deepEqual(result.view.effects.find(entry => entry.key === 'innateSorcery').fallback, { resource: 'sorceryPoints', amount: 2, label: '2 Sorcery Points' });

  // Below level 7 there is no fallback.
  const low = rules.buildVitalsView(rules.normalizeVitals({}, 20), rules.deriveVitalsContext({ species: 'Human', sheetData: { abilities: abilities({}) }, classRows: sorcerer(3) }));
  assert.equal(low.effects.find(entry => entry.key === 'innateSorcery').fallback, null);
});

test('Font of Magic: slots into points, points into extra slots that vanish on a Long Rest', () => {
  const owner = createPlayer();
  const id = addSorcerer(owner, 5);
  const act = vitalsActor(id, 5);
  const points = view => view.resources.find(entry => entry.key === 'sorceryPoints');

  assert.throws(() => act('fontOfMagic', { convert: 'slotToPoints', level: 2 }), /full/);
  let result = act('fontOfMagic', { convert: 'pointsToSlot', level: 1 });
  assert.deepEqual(result.events, ['pointsToSlot:1:2']);
  assert.equal(points(result.view).used, 2);
  assert.deepEqual(result.view.spellSlots[0], { level: 1, total: 5, created: 1, spent: 0 }, '4 slots + 1 created');
  for (let i = 0; i < 5; i++) act('spendSlot', { level: 1 });
  assert.throws(() => act('spendSlot', { level: 1 }), /No level 1 spell slots remaining/);

  result = act('fontOfMagic', { convert: 'slotToPoints', level: 2 });
  assert.equal(points(result.view).used, 0, 'a level 2 slot gives back the 2 points');
  assert.equal(result.view.spellSlots[1].spent, 1);
  assert.throws(() => act('fontOfMagic', { convert: 'pointsToSlot', level: 4 }), /Sorcerer level 7/);
  act('fontOfMagic', { convert: 'pointsToSlot', level: 3 });
  assert.throws(() => act('fontOfMagic', { convert: 'pointsToSlot', level: 1 }), /only 0 left/);

  result = act('longRest');
  assert.deepEqual(result.view.spellSlots.map(slot => slot.total), [4, 3, 2], 'created slots are gone');
  assert.equal(points(result.view).used, 0);
});

test('Strength of the Grave: dropping to 0 HP waits on a CHA save; success sets HP, failure ends what 0 HP ends', () => {
  const owner = createPlayer();
  const id = addSorcerer(owner, 3);
  const act = vitalsActor(id, 3);
  act('startEffect', { effect: 'innateSorcery' });

  // 18 HP; 25 damage drops to 0 without killing outright (a remainder of 7).
  let result = act('damage', { amount: 25 });
  assert.ok(result.events.includes('droppedToZero') && result.events.includes('graveSave'));
  assert.deepEqual(result.view.graveSave, { dc: 30 });
  assert.ok(result.view.effects.find(entry => entry.key === 'innateSorcery').active, 'nothing ends while the save waits');
  result = act('graveSave', { passed: true });
  assert.deepEqual(result.events, ['graveSaved']);
  assert.equal(result.view.hpCurrent, 6, 'CHA +3 + Sorcerer level 3');
  assert.equal(result.view.graveSave, null);

  // Used: the next drop is an ordinary one.
  result = act('damage', { amount: 10 });
  assert.ok(result.events.includes('droppedToZero') && !result.events.includes('graveSave'));
  assert.ok(!result.view.effects.find(entry => entry.key === 'innateSorcery').active);

  // A failed save after a Long Rest leaves the character dying.
  act('heal', { amount: 30 });
  act('longRest');
  act('startEffect', { effect: 'innateSorcery' });
  result = act('damage', { amount: 25 });
  assert.ok(result.events.includes('graveSave'));
  // Massive damage still kills outright: no save.
  assert.equal(rules.applyVitalsAction(rules.normalizeVitals({ hpCurrent: 18 }, 18), 'damage', { amount: 40 },
    rules.deriveVitalsContext({ species: 'Human', sheetData: { abilities: abilities({}) }, classRows: sorcerer(3) })).vitals.graveSave, null);
  result = act('graveSave', { passed: false });
  assert.ok(result.events.includes('graveFailed') && result.events.includes('effectEnded:innateSorcery'));
  assert.equal(result.view.hpCurrent, 0);
  assert.throws(() => act('graveSave', { passed: true }), /No Strength of the Grave save/);
});

test('Casting with Metamagic spends Sorcery Points, names the rolls, and Empowered / Seeking come after', async () => {
  const owner = createPlayer();
  const id = addSorcerer(owner, 7, { abilities: abilities({}) });
  const who = { id, player_id: owner, is_admin: false };
  db.chooseCharacterSpells({ ...who, source: 'Sorcerer', request: {
    cantrips: ['Fire Bolt', 'Light', 'Prestidigitation', 'Mage Hand', 'Minor Illusion'],
    prepared: ['Fireball', 'Charm Person', 'Shield', 'Magic Missile', 'Scorching Ray', 'Haste', 'Counterspell', 'Fly']
  } });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: { id: Number(req.get('x-user')) } }; next(); });
  app.use('/api', require('../webShopApi'));
  const server = app.listen(0);
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/characters/${id}/spells`, {
    method: 'POST', headers: { 'x-user': String(owner), 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }).then(async response => ({ status: response.status, data: await response.json() }));
  const pointsUsed = () => (JSON.parse(db.getCharacterById(id).sheet_data).resourcesUsed || {}).sorceryPoints || 0;
  try {
    let result = await post({ action: 'cast', source: 'Sorcerer', spell: 'Fireball', slotLevel: 3, metamagic: ['Careful Spell'] });
    assert.equal(result.status, 400);
    assert.match(result.data.error, /don't know Careful Spell/);

    result = await post({ action: 'metamagic', metamagic: ['Careful Spell', 'Transmuted Spell', 'Empowered Spell', 'Twinned Spell', 'Seeking Spell'] });
    assert.match(result.data.error, /know 2/);
    result = await post({ action: 'metamagic', metamagic: ['Transmuted Spell', 'Empowered Spell'] });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.spells.metamagic.known, ['Transmuted Spell', 'Empowered Spell']);
    assert.deepEqual(result.data.spells.metamagic.bySpell.Fireball, ['Transmuted Spell']);

    result = await post({ action: 'cast', source: 'Sorcerer', spell: 'Fireball', slotLevel: 3, metamagic: ['Transmuted Spell'] });
    assert.match(result.data.error, /choose the new damage type/);
    result = await post({ action: 'cast', source: 'Sorcerer', spell: 'Fireball', slotLevel: 3, metamagic: ['Transmuted Spell'], transmuteTo: 'Cold' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.metamagic, { names: ['Transmuted Spell'], cost: 1, transmuteTo: 'Cold' });
    assert.equal(pointsUsed(), 1);
    const dice = db.rollForCharacter({ characterId: id, user: { id: owner }, request: { roll: 'spelldice:Sorcerer|Fireball|3|0' } });
    assert.equal(dice.label, 'Fireball (level 3) — Cold (Transmuted Spell)');

    // Empowered after the roll: 1 point, and up to CHA modifier (3) of the d6s again.
    result = await post({ action: 'metamagicAfter', option: 'Empowered Spell' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.roll, { formula: '3d6', label: 'Fireball: Empowered Spell, reroll up to 3 d6 (use the new rolls)' });
    assert.equal(pointsUsed(), 2);
    assert.deepEqual(result.data.spells.metamagic.lastCast.metamagic, ['Transmuted Spell', 'Empowered Spell']);
    result = await post({ action: 'metamagicAfter', option: 'Seeking Spell' });
    assert.match(result.data.error, /don't know Seeking Spell/);

    // One option per spell; two while Innate Sorcery is on from level 7.
    result = await post({ action: 'metamagic', metamagic: ['Transmuted Spell', 'Empowered Spell', 'Quickened Spell'] });
    assert.match(result.data.error, /know 2/);
  } finally {
    server.close();
  }
});

test('Sorcery Incarnate: two options on one spell while Innate Sorcery is on', () => {
  const spell = rules.findSpell('Fireball');
  const request = { metamagic: ['Quickened Spell', 'Transmuted Spell'], transmuteTo: 'Cold' };
  const sheetData = { metamagic: ['Quickened Spell', 'Transmuted Spell'] };
  assert.throws(() => rules.metamagicForCast({ classes: sorcerer(7), sheetData, spell, request, innateSorcery: false }), /One Metamagic option per spell/);
  assert.throws(() => rules.metamagicForCast({ classes: sorcerer(6), sheetData, spell, request, innateSorcery: true }), /One Metamagic option per spell/);
  assert.deepEqual(rules.metamagicForCast({ classes: sorcerer(7), sheetData, spell, request, innateSorcery: true }),
    { names: ['Quickened Spell', 'Transmuted Spell'], cost: 3, transmuteTo: 'Cold', twinned: false });
});

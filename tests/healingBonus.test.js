// Items that add to healing spells ("+1d4 to healing spells"), and bonuses set
// in the Master Catalog's form.
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const ring = value => ({ target: 'spellHealing', kind: 'bonus', value });
const fields = { category: 'Rings', supply: 'adventure', rarity: 'Uncommon', base_price_cp: 40000, description: 'Warm to the touch.' };

test('a healing bonus is dice or a number', () => {
  assert.deepEqual(rules.validateItemBonuses([ring('1D4 + 1'), ring('d6'), ring('2')]), [ring('1d4+1'), ring('1d6'), ring(2)]);
  for (const bad of ['1d7', '99d4', 'lots', '', 0, 11, '1d4-1']) assert.throws(() => rules.validateItemBonuses([ring(bad)]), /healing bonus is dice/);
  assert.throws(() => rules.validateItemBonuses([{ ...ring('1d4'), target: 'ac' }]), /whole number/, 'dice only for healing');
  assert.equal(rules.describeItemBonus(ring('1d4')), '+1d4 to healing spells');
  assert.equal(rules.describeItemBonus(ring(-2)), '-2 to healing spells');
});

test('items in use add up; put away they do not count', () => {
  const inventory = [{ name: 'Ring', bonuses: [ring('1d4')] }, { name: 'Charm', bonuses: [ring('1d4+1'), ring(2)] }, { name: 'Off', bonuses: [ring('1d8')], bonusesActive: false }];
  assert.deepEqual(rules.spellHealingBonus({ inventory }), { formula: '2d4+3', items: ['Ring', 'Charm'] });
  assert.deepEqual(rules.spellHealingBonus({}), { formula: '', items: [] });
});

test('only the dice that heal get it', () => {
  const spell = { level: 1, higherLevels: 'The healing increases by 2d8 for each spell slot level above 1.', cantripUpgrade: '',
    description: 'A creature regains a number of Hit Points equal to 2d8 plus your spellcasting ability modifier.' };
  const formulas = (data, options) => rules.spellDice(data, options).map(dice => dice.formula);
  assert.deepEqual(formulas(spell, { slotLevel: 2, modifier: 3, healingBonus: '1d4' }), ['4d8+3+1d4']);
  assert.deepEqual(formulas(spell, { modifier: 3, healingBonus: '-2' }), ['2d8+3-2']);
  assert.deepEqual(formulas(spell, { modifier: 3 }), ['2d8+3']);
  const harm = { ...spell, description: 'The target takes 3d6 Necrotic damage, and you regain Hit Points. It gains 2d4 Temporary Hit Points.' };
  assert.deepEqual(formulas(harm, { healingBonus: '1d4' }), ['3d6', '2d4']);
});

test('the catalog form saves bonuses with the item, all or nothing', () => {
  const id = db.saveCatalogItemWithBonuses({ fields: { ...fields, name: 'Healer Ring' }, bonuses: [ring('1d4')] });
  assert.deepEqual(db.catalogMechanicsByName('Healer Ring'), { bonuses: [ring('1d4')] });
  db.changeCatalogMechanics({ id, action: 'setProperties', params: { index: 0, name: 'Healer Ring', properties: [{ name: 'Glow', text: 'It glows.' }] } });
  db.saveCatalogItemWithBonuses({ id, fields: { ...fields, name: 'Healer Ring' }, bonuses: [] });
  assert.deepEqual(Object.keys(db.catalogMechanicsByName('Healer Ring')), ['properties'], 'the rest stays');
  db.saveCatalogItemWithBonuses({ id, fields: { ...fields, name: 'Healer Ring' }, bonuses: [ring(1)] });
  db.saveCatalogItemWithBonuses({ id, fields: { ...fields, name: 'Healer Ring' } });
  assert.deepEqual(db.catalogMechanicsByName('Healer Ring').bonuses, [ring(1)], 'left out: unchanged');
  assert.throws(() => db.saveCatalogItemWithBonuses({ fields: { ...fields, name: 'Broken Ring' }, bonuses: [ring('1d7')] }), /healing bonus/);
  assert.equal(db.catalogRowByName('Broken Ring'), null, 'nothing half-saved');
  assert.throws(() => db.saveCatalogItemWithBonuses({ fields: { ...fields, name: 'Cloak of Protection' }, bonuses: [ring(1)] }), /official item/);
});

test('on a sheet the bonus is in the healing roll while the item is worn and attuned', t => {
  if (!rules.findSpell('Cure Wounds')) { t.skip('no spell list'); return; }
  const player = createPlayer();
  const sheet = { abilities: { wis: { score: 16 } }, spellcasting: { classes: {} } };
  const id = Number(db.prepare(`INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, 'Mira', 'Human', 'Cleric', 'Life Domain', 3, 900, 'alive', 0, ?)`).run(player, JSON.stringify(sheet)).lastInsertRowid);
  db.prepare('INSERT INTO character_classes (character_id, class_name, subclass_name, class_level) VALUES (?, ?, ?, 3)').run(id, 'Cleric', 'Life Domain');
  const who = { id, player_id: player, is_admin: true };
  const catalogId = db.saveCatalogItemWithBonuses({ fields: { ...fields, name: 'Mercy Band', attunement: 'any' }, bonuses: [ring('1d4')] });
  db.giveCatalogItem({ id: catalogId, characterId: id, quantity: 1, user: { id: 0, discord_tag: 'Root DM', role: 'admin' } });
  const cure = () => {
    const { spellDice } = db.getCharacterSpells(who);
    const [key, spells] = Object.entries(spellDice).find(([, list]) => list['Cure Wounds']);
    return { key, formula: spells['Cure Wounds'][1][0] };
  };
  assert.doesNotMatch(cure().formula, /1d4/, 'not worn yet');
  const data = JSON.parse(db.getCharacterById(id).sheet_data);
  Object.assign(data.magicItems[0], { equipped: true, attuned: true });
  db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(data), id);
  const { key, formula } = cure();
  assert.match(formula, /^2d8.*\+1d4$/);
  const result = db.rollForCharacter({ characterId: id, user: { id: player, role: 'player' }, request: { roll: `spelldice:${key}|Cure Wounds|1|0` } });
  assert.match(JSON.stringify(result), /with Mercy Band/);
});

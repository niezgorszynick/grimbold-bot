// Magic items edited on the sheet become custom (rules/magicItems.js
// customizeMagicItem, db/magicItems.js): own name, text, rarity, attunement
// and stats, with or without what the original does.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.RULES_CONTENT_DIR = path.join(__dirname, 'fixtures', 'content');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const abilities = Object.fromEntries(['str', 'dex', 'con', 'int', 'wis', 'cha'].map(key => [key, { score: 14 }]));
function createCharacter(player, names, extra = {}) {
  let sheet = { abilities, inventory: [], weaponProficiencies: ['Simple weapons', 'Martial weapons'], ...extra };
  for (const name of names) sheet = { ...sheet, magicItems: rules.grantMagicItem(sheet, { name, quantity: 1, source: 'dm' }) };
  return Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, 'Odo', 'Human', 'Fighter', '', 5, 0, 'alive', 0, ?)
  `).run(player, JSON.stringify(sheet)).lastInsertRowid);
}
const sheetOf = id => JSON.parse(db.getCharacterById(id).sheet_data);
const helpers = player => {
  const on = (id, action, params) => db.changeCharacterMagicItems({ id, player_id: player, is_admin: false, action, params });
  const view = id => db.getCharacterMagicItems({ id, player_id: player, is_admin: false }).items;
  const attacks = id => rules.calculateCombat({ classes: [{ className: 'Fighter', level: 5 }], sheetData: sheetOf(id) }).attacks;
  return { on, view, attacks };
};

test('editing gives a magic item its own name, text, rarity and attunement; it can be put back', () => {
  const player = createPlayer();
  const { on, view } = helpers(player);
  const id = createCharacter(player, ['Ring of Protection']);
  const { uid, description } = view(id)[0];
  on(id, 'attune', { uid });
  // Saved unchanged: the original's text is not copied.
  on(id, 'customize', { uid, name: 'Ring of Protection', description, rarity: 'Rare', attunement: 'original', originalEffects: true });
  assert.deepEqual(sheetOf(id).magicItems[0].custom, { name: 'Ring of Protection', description: null, rarity: null, attunement: 'original', originalEffects: true });
  assert.equal(view(id)[0].attuned, true);

  const saved = on(id, 'customize', { uid, name: 'Band of the Wolf', description: 'It howls.', rarity: 'Very Rare', attunement: 'none' }).magicItems;
  const [item] = saved.items;
  assert.deepEqual([item.name, item.description, item.rarity, item.attunement.required, item.attuned], ['Band of the Wolf', 'It howls.', 'Very Rare', false, false]);
  assert.equal(item.original.name, 'Ring of Protection');
  assert.equal(saved.effects.ac, 1, 'still does what it did, now without attunement');

  assert.equal(on(id, 'customize', { uid, originalEffects: false }).magicItems.effects.ac, 0);
  const back = on(id, 'restoreOriginal', { uid }).magicItems.items[0];
  assert.deepEqual([back.name, back.custom, back.rarity, back.attunement.required], ['Ring of Protection', null, 'Rare', true]);

  assert.throws(() => on(id, 'customize', { uid, name: ' ' }), /Give the item a name/);
  assert.throws(() => on(id, 'customize', { uid, rarity: 'Mythic' }), /Rarity must be/);
  assert.throws(() => helpers(createPlayer()).on(id, 'customize', { uid, name: 'Mine' }), /Forbidden/);
});

test('a magic weapon with stats of its own: they replace its +1, and sleep until it is attuned', () => {
  const player = createPlayer();
  const { on, view, attacks } = helpers(player);
  const id = createCharacter(player, ['+1 Longsword']);
  const { uid } = view(id)[0];
  on(id, 'equip', { uid });
  // Level 5 Fighter, STR 14: +2 +3 and the sword's +1.
  assert.equal(attacks(id)[0].attackBonus, '+6');
  on(id, 'customize', { uid, name: 'Vengeance', description: 'Nothing about bonuses here.' });
  assert.deepEqual([attacks(id)[0].name, attacks(id)[0].attackBonus], ['Vengeance', '+6'], 'a new text keeps the +1');

  on(id, 'setWeapon', { uid, weapon: { base: 'Rapier', attackBonus: 2, damageBonus: 2, extraDamage: [{ dice: '1d4', type: 'Fire' }] } });
  const own = attacks(id)[0];
  assert.deepEqual([own.weapon, own.attackBonus, own.damage], ['Rapier', '+7', '1d8+4 Piercing + 1d4 Fire']);

  on(id, 'customize', { uid, attunement: 'any' });
  const asleep = attacks(id)[0];
  assert.deepEqual([asleep.attackBonus, asleep.damage], ['+5', '1d8+2 Piercing']);
  assert.ok(asleep.notes.some(note => /Attune to Vengeance/.test(note)));
  on(id, 'attune', { uid });
  assert.equal(attacks(id)[0].attackBonus, '+7');

  on(id, 'setWeapon', { uid, weapon: null });
  on(id, 'customize', { uid, originalEffects: false });
  assert.deepEqual([attacks(id)[0].weapon, attacks(id)[0].attackBonus], ['Longsword', '+5'], 'a plain sword');
});

test('bonuses, spells and properties work while the item is worn and attuned; uses are kept and cleaned up', () => {
  const player = createPlayer();
  const { on, view } = helpers(player);
  const id = createCharacter(player, ['Cloak of Protection'], { resourcesUsed: { 'itemProp:gone0000': 1, rage: 1 } });
  const { uid } = view(id)[0];
  // Any stat makes the item custom.
  on(id, 'setBonuses', { uid, bonuses: [{ target: 'skill:Stealth', kind: 'bonus', value: 2 }] });
  assert.equal(view(id)[0].custom.originalEffects, true);
  on(id, 'setProperties', { uid, properties: [{ name: 'Wolf step', text: 'Step.', uses: { max: 2, recovery: 'dawn' }, roll: { healing: '2d4' } }] });
  const spell = 'Fireball';
  on(id, 'setSpells', { uid, charges: { max: 3, recovery: 'dawn' }, spells: [{ name: spell, use: 'charges', cost: 1 }] });
  const sources = () => rules.itemSpellSources(sheetOf(id), { ability: 'wis', saveDc: 12, attackBonus: 4 });
  const stealth = () => rules.itemBonusTotals(sheetOf(id)).skills.Stealth || 0;
  assert.deepEqual([stealth(), sources().length], [0, 0], 'put away');
  on(id, 'equip', { uid });
  assert.deepEqual([stealth(), sources().length], [0, 0], 'worn, not attuned');
  on(id, 'attune', { uid });
  assert.equal(stealth(), 2);
  assert.equal(sources()[0].resourceCosts[spell].key, `itemCharges:${uid}`);

  const property = view(id)[0].stats.properties[0];
  assert.deepEqual(rules.itemPropertyResources(sheetOf(id)).map(entry => entry.key), [`itemProp:${property.id}`]);
  // A change in the equipment list keeps the magic item's uses.
  const spend = { ...sheetOf(id), resourcesUsed: { [`itemProp:${property.id}`]: 1, [`itemCharges:${uid}`]: 2, rage: 1 } };
  db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(spend), id);
  const equipment = (action, params) => db.changeCharacterInventory({ id, player_id: player, is_admin: false, action, params });
  equipment('add', { name: 'Rock' });
  equipment('remove', { index: 0, name: 'Rock' });
  assert.deepEqual(sheetOf(id).resourcesUsed, spend.resourcesUsed);
  assert.deepEqual([view(id)[0].stats.charges.used, view(id)[0].stats.properties[0].used], [2, 1]);

  on(id, 'remove', { uid });
  assert.deepEqual(sheetOf(id).resourcesUsed, { rage: 1 });
});

test('armor stats take off the armor worn before; a ring can become armor', () => {
  const player = createPlayer();
  const { on, view } = helpers(player);
  const id = createCharacter(player, ['Ring of Protection'], { inventory: [{ name: 'Leather Armor', quantity: 1, equipped: true }], armorTraining: ['Light armor', 'Medium armor', 'Heavy armor', 'Shields'] });
  const { uid } = view(id)[0];
  on(id, 'attune', { uid });
  on(id, 'setArmor', { uid, armor: { type: 'heavy', base: 17 } });
  const { armorClass } = rules.calculateCombat({ classes: [{ className: 'Fighter', level: 5 }], sheetData: sheetOf(id) });
  assert.equal(armorClass.value, 18, '17 and the ring\'s own +1');
  assert.equal(sheetOf(id).inventory[0].equipped, false);
});

test('an edited potion stays apart from plain ones, and goes whole with a gift', () => {
  const player = createPlayer();
  const { on, view } = helpers(player);
  const id = createCharacter(player, ['Potion of Healing']);
  const friend = createCharacter(createPlayer(), ['Potion of Healing']);
  const { uid } = view(id)[0];
  on(id, 'customize', { uid, name: 'Bitter Draught', originalEffects: false });
  assert.equal(view(id)[0].healing, null);
  on(id, 'grant', { name: 'Potion of Healing', quantity: 1 });
  assert.deepEqual(view(id).map(item => [item.name, item.quantity]), [['Bitter Draught', 1], ['Potion of Healing', 1]]);
  db.giveItem({ characterId: id, user: { id: player, role: 'player' }, request: { toCharacterId: friend, kind: 'magic', uid } });
  assert.deepEqual(sheetOf(friend).magicItems.map(entry => (entry.custom || {}).name), [undefined, 'Bitter Draught']);
});

test('an edited rarity does not change what NPCs pay at auction', () => {
  const player = createPlayer();
  const { on, view } = helpers(player);
  const id = createCharacter(player, ['Cloak of Protection']);
  const { uid } = view(id)[0];
  on(id, 'customize', { uid, rarity: 'Legendary' });
  db.createAuction({ user: { id: player, role: 'player' }, characterId: id, uid, random: () => 0.99 });
  const row = db.prepare('SELECT rarity, value_cp FROM auctions ORDER BY id DESC').get();
  assert.deepEqual(row, { rarity: 'Legendary', value_cp: 40000 });
});

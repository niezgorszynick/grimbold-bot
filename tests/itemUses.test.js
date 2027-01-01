// Items with limited uses: a jar of pickles whose uses are rolled before the
// first one, each healing, used up for good.
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const ABILITIES = Object.fromEntries(['str', 'dex', 'con', 'int', 'wis', 'cha'].map(key => [key, { score: 10 }]));
function addCharacter(owner, name, sheet = {}) {
  return Number(db.prepare(`INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, ?, 'Human', 'Fighter', 'Champion', 3, 900, 'alive', 0, ?)`).run(owner, name, JSON.stringify({ abilities: ABILITIES, hpCurrent: 1, ...sheet })).lastInsertRowid);
}
const sheetOf = id => JSON.parse(db.getCharacterById(id).sheet_data);
const save = (id, sheet) => db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(sheet), id);
const pickles = (dice = '2d4', extra = {}) => [{ name: 'Eat a pickle', uses: { dice, recovery: 'never' }, roll: { healing: '1d4' }, ...extra }];
const classRows = [{ className: 'Fighter', subclassName: 'Champion', level: 3 }];
const contextOf = sheet => rules.deriveVitalsContext({ species: 'Human', sheetData: sheet, classRows });

test('uses can be dice, rolled before the first use; the sheet cannot send the result', () => {
  const [jar] = rules.validateItemProperties([{ name: 'Eat', uses: { dice: 'D6 + 1', max: 9 } }]);
  assert.deepEqual(jar.uses, { dice: '1d6+1', max: null, recovery: 'never' });
  assert.equal(rules.describeItemPropertyUses(jar.uses), '1d6+1 uses (roll before the first use), then used up');
  assert.equal(rules.describeItemPropertyUses({ max: 3, recovery: 'never' }), '3 uses, then used up');
  const rolled = [{ ...jar, uses: { ...jar.uses, max: 4 } }];
  assert.equal(rules.validateItemProperties([{ ...jar, text: 'Crunchy.' }], rolled)[0].uses.max, 4, 'an edit keeps the roll');
  assert.equal(rules.validateItemProperties([{ ...jar, uses: { dice: '1d4' } }], rolled)[0].uses.max, null, 'other dice: roll again');
  for (const dice of ['lots', '1d7', '0d6', '20d20', '1d4-9']) assert.throws(() => rules.validateItemProperties([{ name: 'x', uses: { dice } }]), /Uses must be|can give from/, dice);
});

test('a jar of pickles: roll, eat, heal, never back on a rest, then empty', () => {
  const ola = createPlayer();
  const id = addCharacter(ola, 'Mira');
  const who = { id, player_id: ola, is_admin: false };
  const { inventory } = db.changeCharacterInventory({ ...who, action: 'add', params: { name: 'Jar of Pickles', quantity: 2, properties: pickles() } });
  const property = inventory.items[0].properties[0];
  assert.equal(property.needsRoll, true);
  assert.deepEqual(inventory.useTargets.map(target => target.name), ['Mira']);
  assert.equal(contextOf(sheetOf(id)).resources.filter(entry => entry.item).length, 0, 'nothing to count yet');

  const act = (action, extra = {}) => db.changeItemUses({ ...who, action, propertyId: property.id, ...extra });
  assert.throws(() => act('use'), /Roll 2d4 first/);
  assert.throws(() => db.changeItemUses({ ...who, player_id: createPlayer(), action: 'roll', propertyId: property.id }), /Forbidden/);
  assert.match(act('roll').message, /^Jar of Pickles: .* = \d uses\.$/);
  assert.throws(() => act('roll'), /already rolled/);
  const max = sheetOf(id).inventory[0].properties[0].uses.max;
  assert.ok(max >= 2 && max <= 8);

  const first = act('use');
  assert.match(first.message, new RegExp(`Mira regains [1-4] HP .*${max - 1} of ${max} left|last one`));
  assert.ok(sheetOf(id).hpCurrent > 1);
  const logged = db.prepare('SELECT label FROM dice_rolls WHERE character_id = ? ORDER BY id').all(id).map(row => row.label);
  assert.deepEqual(logged, ['Jar of Pickles — number of uses', 'Eat a pickle (Jar of Pickles)']);
  assert.throws(() => act('use', { targetId: 999999 }), /running adventure/);
  assert.throws(() => act('next'), /not used up yet/);

  // A Long Rest doesn't refill it.
  const sheet = sheetOf(id);
  const context = contextOf(sheet);
  const rested = rules.applyVitalsAction(rules.normalizeVitals(sheet, context.hpMax), 'longRest', {}, context).vitals;
  assert.equal(rested.resourcesUsed[`itemProp:${property.id}`], 1);

  for (let i = 1; i < max; i += 1) act('use');
  assert.throws(() => act('use'), /only 0 left/);
  assert.equal(db.getCharacterInventory(who).items[0].usedUp, true);

  // The second jar: closed, so its own roll.
  act('next');
  const next = db.getCharacterInventory(who).items[0];
  assert.deepEqual([next.quantity, next.usedUp, next.properties[0].needsRoll, next.properties[0].used], [1, false, true, 0]);
  assert.notEqual(next.properties[0].id, property.id);
  assert.ok(!Object.keys(sheetOf(id).resourcesUsed).some(key => key.startsWith('itemProp:')));
});

test('a party member can get the healing; a started jar given away is not refilled, one from a stack is closed', () => {
  const dm = createPlayer('admin');
  const ola = createPlayer();
  const mira = addCharacter(ola, 'Mira');
  const kael = addCharacter(createPlayer(), 'Kael');
  const who = { id: mira, player_id: ola, is_admin: false };
  const { inventory } = db.changeCharacterInventory({ ...who, action: 'add', params: { name: 'Jar', quantity: 2, properties: pickles('2d4+2') } });
  const propertyId = inventory.items[0].properties[0].id;
  db.changeItemUses({ ...who, action: 'roll', propertyId });
  const adventureId = db.startAdventure({ title: 'Brine', dmPlayerId: dm });
  for (const characterId of [mira, kael]) db.setPartyMember({ adventureId, user: { id: dm, role: 'admin' }, characterId, inParty: true });
  assert.match(db.changeItemUses({ ...who, action: 'use', propertyId, targetId: kael }).message, /Kael regains/);
  assert.ok(sheetOf(kael).hpCurrent > 1);
  assert.equal(sheetOf(mira).hpCurrent, 1, "the giver's HP stay");

  const give = () => db.giveItem({ characterId: mira, user: { id: ola, role: 'player' }, request: { toCharacterId: kael, kind: 'item', index: 0, name: 'Jar', quantity: 1 } });
  give();
  const closed = sheetOf(kael).inventory[0].properties[0];
  assert.equal(closed.uses.max, null);
  assert.notEqual(closed.id, propertyId);
  give();
  assert.equal(sheetOf(kael).inventory[1].properties[0].id, propertyId);
  assert.equal(sheetOf(kael).resourcesUsed[`itemProp:${propertyId}`], 1, 'the one eaten stays eaten');
  assert.ok(!(sheetOf(mira).resourcesUsed || {})[`itemProp:${propertyId}`]);
});

test('from the catalog: saved with the form, each jar has its own roll; attunement is needed where the item asks for it', () => {
  const ola = createPlayer();
  const id = addCharacter(ola, 'Brin');
  const who = { id, player_id: ola, is_admin: false };
  const fields = { name: 'Pickle Jar Deluxe', category: 'Food, Drink & Lodging', base_price_cp: 100, supply: 'always', description: 'Sour.' };
  const itemId = db.saveCatalogItemWithBonuses({ fields, bonuses: [], properties: pickles() });
  db.saveCatalogItemWithBonuses({ id: itemId, fields, bonuses: [] });
  const added = db.changeCharacterInventory({ ...who, action: 'add', params: { catalogId: itemId, quantity: 2 } }).inventory.items;
  assert.deepEqual(added.map(item => [item.quantity, item.properties[0].needsRoll]), [[1, true], [1, true]]);

  const charm = db.saveCatalogItemWithBonuses({ fields: { ...fields, name: 'Brine Charm', rarity: 'Rare', supply: 'adventure', attunement: 'any' }, bonuses: [], properties: pickles() });
  db.changeCharacterInventory({ ...who, is_admin: true, action: 'add', params: { catalogId: charm } });
  const entry = sheetOf(id).magicItems[0];
  const use = action => db.changeItemUses({ ...who, action, propertyId: entry.properties[0].id });
  use('roll');
  assert.throws(() => use('use'), /Attune/);
  const sheet = sheetOf(id);
  sheet.magicItems[0].attuned = true;
  save(id, sheet);
  assert.match(use('use').message, /Brin regains/);
  assert.equal(db.getCharacterMagicItems(who).items[0].stats.properties[0].used, 1);
});

test('a sword whose one blessing is spent is still a sword', () => {
  const properties = [{ id: 'aaaaaaaaaa', uses: { max: 1, recovery: 'never' } }];
  const used = { 'itemProp:aaaaaaaaaa': 1 };
  assert.equal(rules.isItemUsedUp({ properties }, used), true);
  assert.equal(rules.isItemUsedUp({ properties, weapon: { damage: '1d8' } }, used), false);
  assert.equal(rules.isItemUsedUp({ properties: [...properties, { id: 'b', uses: null }] }, used), false);
});

// What a Master Catalog item does on a sheet: set on the Catalog tab, copied
// to whoever buys it, is given it, or adds it from the catalog.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');
const shop = require('../shop');
const renderAdminPage = require('../views/adminPage');
const { shopItemDetails } = require('../views/shopItemDetails');

const root = { id: 0, discord_tag: 'Root DM', role: 'admin' };
const player = createPlayer();
const makeCharacter = (name, inventory = []) => Number(db.prepare(`
  INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
  VALUES (?, ?, 'Human', 'Fighter', '', 5, 0, 'alive', 1000000, ?)
`).run(player, name, JSON.stringify({ inventory })).lastInsertRowid);
const inventoryOf = id => JSON.parse(db.getCharacterById(id).sheet_data).inventory;
const fields = { category: 'Wondrous item', tier: 'common', base_price_cp: 10000, description: 'Homebrew.', min_level: 1, min_stock: 1, max_stock: 1 };
const addItem = (name, extra = {}) => {
  const id = Number(db.addCatalogItem({ ...fields, name, ...extra }).lastInsertRowid);
  db.addItem({ name, category: fields.category, price: fields.base_price_cp, stock: null, description: 'Homebrew.' });
  return id;
};
const change = (id, name, action, params) => db.changeCatalogMechanics({ id, action, params: { index: 0, name, ...params } });
const buy = (characterId, itemName, extra = {}) => shop.purchaseItem({ itemName, characterId, playerId: player, buyerTag: 'p', buyerDiscordId: 'none', ...extra });

const collarBonuses = [{ target: 'beastAttack', kind: 'bonus', value: 1 }, { target: 'beastDamage', kind: 'bonus', value: 1 }];
const collar = addItem('Spiked collar +1');

test('bonuses set in the catalog come with the item: bought, as a gift, or added by hand', () => {
  const result = change(collar, 'Spiked collar +1', 'setBonuses', { bonuses: collarBonuses });
  assert.match(result.message, /saved to the catalog/);
  assert.equal(result.inventory.items[0].bonuses.length, 2);

  const [buyer, friend] = [makeCharacter('Fern'), makeCharacter('Moss')];
  buy(buyer, 'Spiked collar +1');
  buy(buyer, 'Spiked collar +1', { giftToCharacterId: friend });
  db.changeCharacterInventory({ id: makeCharacter('Reed'), player_id: player, is_admin: false, action: 'add', params: { catalogId: collar } });
  for (const id of [buyer, friend, friend + 1]) {
    assert.deepEqual(inventoryOf(id)[0].bonuses, collarBonuses);
    assert.equal(rules.itemBonusTotals({ inventory: inventoryOf(id) }).beastAttack, 1);
  }
  // Another one stacks.
  buy(buyer, 'Spiked collar +1');
  assert.equal(inventoryOf(buyer).length, 1);
  assert.equal(inventoryOf(buyer)[0].quantity, 2);

  // A change in the catalog: those already owned stay, new ones don't stack onto them.
  change(collar, 'Spiked collar +1', 'setBonuses', { bonuses: [{ ...collarBonuses[0], value: 2 }] });
  assert.deepEqual(inventoryOf(buyer)[0].bonuses, collarBonuses);
  buy(buyer, 'Spiked collar +1');
  assert.deepEqual(inventoryOf(buyer).map(row => [row.quantity, row.bonuses[0].value]), [[2, 1], [1, 2]]);
});

test('names the rules know keep their own effects; "… +1" alone is not one of them', () => {
  const known = name => rules.isKnownMagicItem(name);
  assert.deepEqual(['Longsword +1', '+1 Morningstar', 'Weapon +1', 'Shield +1', 'Cloak of Protection'].filter(name => !known(name)), []);
  assert.deepEqual(['Spiked collar +1', 'Bracers +2', 'Moss Ring'].filter(known), []);
  // Without stats of its own it is taken for a +1 weapon, as before.
  assert.equal(rules.goesToMagicItems('Spiked collar +1'), true);
  assert.equal(rules.goesToMagicItems('Spiked collar +1', { bonuses: collarBonuses }), false);
  const id = addItem('Longsword +1');
  assert.throws(() => change(id, 'Longsword +1', 'setBonuses', { bonuses: collarBonuses }), /already know/);
  assert.match(renderAdminPage({ session: { user: root }, query: { tab: 'catalog', edit_catalog: String(id) } }), /The rules already know Longsword \+1/);
});

test('charges, spells and uses: each item counts its own', () => {
  const id = addItem('Wand of Trials');
  const spell = rules.findSpell('Magic Missile');
  change(id, 'Wand of Trials', 'setSpells', { charges: { max: 7, recovery: 'dawn' }, spells: [{ name: spell.name, use: 'charges', cost: 2 }] });
  change(id, 'Wand of Trials', 'setProperties', { properties: [{ name: 'Glow', text: 'Sheds light.', uses: { max: 1, recovery: 'dawn' } }] });
  const character = makeCharacter('Ash');
  buy(character, 'Wand of Trials', { quantity: 2 });
  const rows = inventoryOf(character);
  assert.deepEqual(rows.map(row => [row.quantity, row.charges.max]), [[1, 7], [1, 7]]);
  assert.notEqual(rows[0].uid, rows[1].uid);
  assert.notEqual(rows[0].properties[0].id, rows[1].properties[0].id);
  assert.notEqual(rows[0].properties[0].id, db.catalogMechanicsByName('wand of trials').properties[0].id);
  assert.equal(rules.itemSpellResources({ inventory: rows }).filter(entry => /^itemCharges:/.test(entry.key)).length, 2);
});

test('weapon and armor stats work from the sheet; a plain item is added as before', () => {
  const blade = addItem('Cinder Blade');
  change(blade, 'Cinder Blade', 'setWeapon', { weapon: { base: 'Longsword', attackBonus: 1, damageBonus: 1, extraDamage: [{ dice: '1d4', type: 'Fire' }] } });
  assert.throws(() => change(blade, 'Cinder Blade', 'setArmor', { armor: { type: 'light' } }), /is a weapon/);
  const coat = addItem('Bark Coat');
  change(coat, 'Bark Coat', 'setArmor', { armor: { type: 'light', base: 12 } });
  addItem('Plain Pebble');
  const id = makeCharacter('Oak');
  for (const name of ['Cinder Blade', 'Bark Coat', 'Plain Pebble']) buy(id, name);
  const [weapon, armor, pebble] = inventoryOf(id);
  assert.equal(weapon.equipped, true);
  assert.equal(armor.equipped, false, 'new armor waits until it is put on');
  assert.deepEqual(pebble, { name: 'Plain Pebble', quantity: 1, source: 'shop' });
  // Grimbold buys it back: unlike a custom item, it has a catalog price.
  assert.ok(db.getCharacterInventory({ id, player_id: player, is_admin: false }).items[0].sale.unitCp > 0);
  const combat = db.getCharacterCombat({ id, player_id: player, is_admin: false });
  assert.ok(combat.attacks.some(attack => attack.name === 'Cinder Blade' && /1d4 Fire/.test(attack.damage)));

  // Off again: nothing is kept.
  change(blade, 'Cinder Blade', 'setWeapon', { weapon: null });
  assert.equal(db.getCatalogItemById(blade).mechanics, null);
});

test('the form keeps the stats, also under a new name; bad edits are refused', () => {
  const { category, tier, base_price_cp, description, min_level, min_stock, max_stock } = fields;
  db.updateCatalogItem({ id: collar, name: 'Studded collar', category, tier, base_price_cp, description, min_level, min_stock, max_stock });
  assert.equal(db.catalogMechanicsByName('Studded collar').bonuses[0].value, 2);
  assert.throws(() => change(collar, 'Spiked collar +1', 'setBonuses', { bonuses: [] }), /renamed/);
  assert.throws(() => change(collar, 'Studded collar', 'setBonuses', { bonuses: [{ target: 'nonsense', kind: 'bonus', value: 1 }] }), /applies to/);
  assert.throws(() => change(collar, 'Studded collar', 'sell', {}), /Unknown/);
  assert.throws(() => db.getCatalogMechanics(99999), /not found/);
});

test('the Catalog tab has the editors, and the shop says what the item does', () => {
  const page = query => renderAdminPage({ session: { user: root }, query: { tab: 'catalog', ...query } });
  const html = page({ edit_catalog: String(collar) });
  assert.match(html, new RegExp(`id="catalog_item_stats" data-catalog-id="${collar}"`));
  assert.match(html, /assets\/character-inventory\.js/);
  assert.match(page({}), /name="next" value="mechanics"/);
  assert.match(page({}), /title="\+2 to attack rolls in Wild Shape">⚙️/);
  for (const [, code] of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code));
  const about = shopItemDetails({ name: 'Studded collar', description: 'A collar.' }, db.catalogMechanicsByName('Studded collar'));
  assert.equal(about.text, 'A collar.\n\n**On your sheet**\n\n- +2 to attack rolls in Wild Shape');
  assert.deepEqual(rules.describeMechanics({ properties: [{ name: 'Burst', text: 'Boom.', uses: { max: 1, recovery: 'dawn' }, roll: { attack: null, save: { ability: 'dex', mode: 'own', from: 'spell' }, damage: [{ dice: '2d6', type: 'Fire' }], healing: null } }] }),
    ['Burst. Boom. (DEX save against your DC · 2d6 Fire; 1 use, back at dawn)']);
});

test('only those who run the shop change it; "Add, then set what it does" opens the new item', async () => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: JSON.parse(req.get('x-user')) }; next(); });
  app.use('/admin', require('../server'));
  app.use('/api', require('../webShopApi'));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const manager = createPlayer();
  db.prepare("UPDATE players SET discord_id = '280626176341442570' WHERE id = ?").run(manager);
  const call = (user, method = 'GET', body) => fetch(`${base}/api/catalog/${collar}/mechanics`, {
    method, headers: { 'x-user': JSON.stringify(user), 'content-type': 'application/json' }, body: body && JSON.stringify(body)
  });
  try {
    assert.equal((await call({ id: player, role: 'player' })).status, 403);
    assert.equal((await call({ id: player, role: 'player' }, 'POST', { action: 'setBonuses', index: 0, name: 'Studded collar', bonuses: [] })).status, 403);
    assert.equal((await call({ id: manager, role: 'player' })).status, 200, 'a shop manager');
    assert.equal((await call(root, 'POST', { action: 'setBonuses', index: 0, name: 'Studded collar', bonuses: collarBonuses })).status, 200);
    assert.equal((await call(root, 'POST', { action: 'setWeapon', index: 0, name: 'Studded collar', weapon: { damage: 'lots' } })).status, 400);
    const added = await fetch(`${base}/admin/catalog/add`, {
      method: 'POST', redirect: 'manual', headers: { 'x-user': JSON.stringify(root), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Moss Ring', category: 'Ring', tier: 'common', gp: '10', description: 'Mossy.', min_level: '1', min_stock: '1', max_stock: '1', next: 'mechanics' })
    });
    const { id } = db.prepare("SELECT id FROM catalog WHERE name = 'Moss Ring'").get();
    assert.equal(added.headers.get('location'), `/admin?tab=catalog&edit_catalog=${id}&status=catalog_added#catalog-mechanics`);
  } finally {
    server.close();
  }
});

test('the sheet has one items card with two tabs: Equipment and Magic items', () => {
  const id = makeCharacter('Willow');
  const html = renderAdminPage({ session: { user: root }, query: { tab: 'character-sheet', edit_char: String(id) } });
  const card = html.slice(html.indexOf('data-collapse="equipment"'), html.indexOf('data-collapse="features"'));
  const at = part => { const index = card.indexOf(part); assert.ok(index >= 0, part); return index; };
  // The tabs need both panels, and the lists need the tabs' script first.
  assert.ok(at('id="cs_item_tabs"') < at('id="cs_inventory"') && at('id="cs_inventory"') < at('id="cs_magic_items"'));
  assert.ok(at('character-items.js') < at('character-inventory.js') && at('character-items.js') < at('character-magic-items.js'));
  assert.equal(html.split('id="cs_magic_items"').length, 2, 'no separate card any more');
});

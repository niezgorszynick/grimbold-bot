// The Master Catalog's one form for every item: how players get it (supply),
// categories from a list, attunement and value for homebrew, one-of-a-kind items.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');
const shop = require('../shop');
const { MIGRATIONS } = require('../db/migrations');

const root = { id: 0, discord_tag: 'Root DM', role: 'admin' };
const player = createPlayer();
const makeCharacter = (name, className = 'Fighter') => Number(db.prepare(`
  INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
  VALUES (?, ?, 'Human', ?, '', 5, 0, 'alive', 10000000, '{}')
`).run(player, name, className).lastInsertRowid);
const sheet = id => JSON.parse(db.getCharacterById(id).sheet_data);
const base = { category: 'Wondrous Items', rarity: 'Uncommon', supply: 'unique', base_price_cp: 50000, description: 'It hums.' };
const add = (name, extra = {}) => Number(db.addCatalogItem({ ...base, name, ...extra }).lastInsertRowid);
const magicItems = (id, isAdmin = false) => db.getCharacterMagicItems({ id, player_id: player, is_admin: isAdmin }).items;
const act = (id, action, params) => db.changeCharacterMagicItems({ id, player_id: player, is_admin: false, action, params });

test('migration 75 turns tier, availability and level into one answer, and tidies categories everywhere', () => {
  const old = new Database(':memory:');
  old.exec(`
    CREATE TABLE catalog (id INTEGER PRIMARY KEY, name TEXT, category TEXT, tier TEXT NOT NULL CHECK (tier IN ('staple', 'common', 'rare', 'magic', 'service')),
      base_price_cp INTEGER, description TEXT, min_level INTEGER, min_stock INTEGER, max_stock INTEGER, rarity TEXT NOT NULL DEFAULT '', availability TEXT NOT NULL DEFAULT 'shop');
    CREATE TABLE items (id INTEGER PRIMARY KEY, category TEXT);
    CREATE TABLE artisan_goods (id INTEGER PRIMARY KEY, category TEXT);
    CREATE TABLE shop_events (id INTEGER PRIMARY KEY, params TEXT);
    INSERT INTO items (category) VALUES ('weapon');
    INSERT INTO artisan_goods (category) VALUES ('Artisan Goods');
  `);
  const insert = old.prepare("INSERT INTO catalog (name, category, tier, rarity, availability, min_level, min_stock, max_stock) VALUES (?, ?, ?, ?, ?, 3, 1, 2)");
  [['Acid', 'Adventuring Gear', 'rare', '', 'shop'], ['Torch', 'Gear', 'staple', '', 'shop'], ['Inn', 'Food, Drink, Lodging', 'service', '', 'shop'],
    ['+1 Sling', 'Weapon', 'magic', 'Uncommon', 'shop'], ['Frost Brand', 'Weapons', 'magic', 'Very Rare', 'adventure'], ['Odd Vial', 'Poison', 'common', '', 'shop']].forEach(row => insert.run(...row));
  old.prepare('INSERT INTO shop_events (params) VALUES (?)').run(JSON.stringify({ target: 'category:Weapon' }));
  MIGRATIONS.find(migration => migration.version === 75).up(old);
  assert.deepEqual(old.prepare('SELECT name, category, supply FROM catalog ORDER BY id').all().map(Object.values), [
    ['Acid', 'Adventuring Gear', 'always'], ['Torch', 'Adventuring Gear', 'limited'], ['Inn', 'Food, Drink & Lodging', 'service'],
    ['+1 Sling', 'Weapons', 'random'], ['Frost Brand', 'Weapons', 'adventure'], ['Odd Vial', 'Poison', 'always']
  ], 'an unclear category waits for a DM');
  assert.equal(old.prepare('SELECT category FROM items').get().category, 'Weapons');
  assert.equal(old.prepare('SELECT category FROM artisan_goods').get().category, 'Artisan Goods');
  assert.equal(JSON.parse(old.prepare('SELECT params FROM shop_events').get().params).target, 'category:Weapons');
  assert.equal(old.prepare("SELECT tier FROM catalog_before_supply WHERE name = 'Acid'").get().tier, 'rare', 'the old values are kept');
  old.close();
});

test('every category on the list is recognised as itself', () => {
  for (const category of rules.CATALOG_CATEGORIES) assert.equal(rules.standardCategory(category), category);
  for (const [typed, listed] of [['Wondrous', 'Wondrous Items'], ['Spell Scroll', 'Scrolls'], ['Staff', 'Wands, Staves & Rods'], ['Gemstone', 'Gems & Trade Goods'], ['Transportation', 'Services']]) {
    assert.equal(rules.standardCategory(typed), listed);
  }
  assert.equal(rules.standardCategory('Something else'), null);
});

test('a homebrew item with attunement: on Magic Items, attuned within the limits, its stats and value with it', () => {
  const id = add('Humming Crown', { attunement: ['Wizard', 'Cleric'] });
  assert.equal(db.getCatalogItemById(id).attunement, 'Cleric, Wizard');
  db.changeCatalogMechanics({ id, action: 'setBonuses', params: { index: 0, name: 'Humming Crown', bonuses: [{ target: 'ac', kind: 'bonus', value: 1 }] } });
  db.changeCatalogMechanics({ id, action: 'setSpells', params: { index: 0, name: 'Humming Crown', charges: { max: 3, recovery: 'dawn' }, spells: [] } });
  const [fighter, cleric] = [makeCharacter('Bran'), makeCharacter('Ilse', 'Cleric')];
  const gift = db.giveCatalogItem({ id, characterId: cleric, quantity: 1, user: root });
  assert.deepEqual([gift.item, gift.to.name], ['Humming Crown', 'Ilse']);
  db.giveCatalogItem({ id, characterId: fighter, quantity: 2, user: root });
  assert.throws(() => db.giveCatalogItem({ id, characterId: cleric, quantity: 1, user: { id: player, role: 'player' } }), /Only a DM/);

  assert.equal((sheet(cleric).inventory || []).length, 0);
  const [crown] = magicItems(cleric);
  assert.deepEqual([crown.name, crown.rarity, crown.description, crown.attunement], ['Humming Crown', 'Uncommon', 'It hums.', { required: true, by: 'Cleric or Wizard' }]);
  assert.equal(crown.sale.unitCp, 45000, '90% of the catalog price');
  assert.match(magicItems(fighter)[0].attuneBlocked, /Only a Cleric or Wizard/);
  assert.equal(new Set(magicItems(fighter).map(item => item.uid)).size, 2);

  // Its bonus works once worn and attuned.
  const ac = () => rules.itemBonusTotals(sheet(cleric)).ac;
  assert.ok(!ac());
  act(cleric, 'equip', { uid: crown.uid });
  act(cleric, 'attune', { uid: crown.uid });
  assert.equal(ac(), 1);
  assert.equal(magicItems(cleric)[0].attuned, true);
  // Editing it on the sheet keeps who can attune.
  act(cleric, 'customize', { uid: crown.uid, name: 'Quiet Crown', attunement: 'classes' });
  assert.equal(magicItems(cleric)[0].attunement.by, 'Cleric or Wizard');
  act(cleric, 'sell', { uid: crown.uid, quantity: 1 });
  assert.equal(magicItems(cleric).length, 0);
  assert.equal(db.getCharacterById(cleric).gold_cp, 10045000);
});

test('homebrew without attunement: equipment, sold at 90% when a DM gave it, not when bought', () => {
  const id = add('Moss Lantern', { supply: 'random' });
  db.addItem({ name: 'Moss Lantern', category: base.category, price: 40000, stock: null, description: 'x' });
  const [given, bought] = [makeCharacter('Oda'), makeCharacter('Per')];
  db.giveCatalogItem({ id, characterId: given, quantity: 1, user: root });
  shop.purchaseItem({ itemName: 'Moss Lantern', characterId: bought, playerId: player, buyerTag: 'p', buyerDiscordId: 'none' });
  const offer = character => db.getCharacterInventory({ id: character, player_id: player, is_admin: false }).items[0].sale.unitCp;
  assert.equal(offer(given), 45000);
  assert.equal(offer(bought), 0, 'no buying cheaply to resell');

  // Bought with attunement: on Magic Items too, without a price.
  add('Moss Band', { supply: 'random', attunement: 'any' });
  db.addItem({ name: 'Moss Band', category: 'Rings', price: 40000, stock: 1, description: 'x' });
  shop.purchaseItem({ itemName: 'Moss Band', characterId: bought, playerId: player, buyerTag: 'p', buyerDiscordId: 'none' });
  assert.deepEqual(magicItems(bought).map(item => [item.name, item.source, item.sale]), [['Moss Band', 'shop', null]]);
  // Official items keep going to auction until a DM prices them.
  const cloak = add('Cloak of Protection', { attunement: 'any', supply: 'random' });
  assert.equal(db.getCatalogItemById(cloak).attunement, '', 'the rules have its attunement');
  db.giveCatalogItem({ id: cloak, characterId: given, quantity: 1, user: root });
  assert.equal(magicItems(given)[0].sale, null);
});

test('the form is checked, and mistakes are said in plain words', () => {
  const bad = (fields, pattern) => assert.throws(() => add(fields.name === undefined ? 'Test Thing' : fields.name, fields), pattern);
  bad({ name: ' ' }, /name/);
  bad({ name: 'humming crown' }, /already in the catalog/);
  bad({ category: 'Weapon' }, /category from the list/);
  bad({ base_price_cp: 0 }, /price/);
  bad({ description: '' }, /description/);
  bad({ supply: 'random', rarity: '' }, /needs a rarity/);
  bad({ supply: 'always', rarity: 'Legendary' }, /adventures only/);
  bad({ attunement: [] }, /which classes/);
  bad({ attunement: ['Baker'] }, /Unknown class/);
  bad({ supply: 'limited', min_stock: 5, max_stock: 2 }, /How many a week/);
  const id = add('Bandage', { supply: 'limited', rarity: '', min_stock: '2', max_stock: '6' });
  assert.deepEqual([db.getCatalogItemById(id).min_stock, db.getCatalogItemById(id).max_stock], [2, 6]);
});

test('saving an item without a new price leaves its shelf price of the week', () => {
  const id = add('Fluctuating Orb', { supply: 'random' });
  db.addItem({ name: 'Fluctuating Orb', category: base.category, price: 47000, stock: 1, description: 'x' });
  const price = () => db.prepare("SELECT price, description FROM items WHERE name = 'Fluctuating Orb'").get();
  db.updateCatalogItem({ ...base, id, name: 'Fluctuating Orb', supply: 'random', description: 'Rounder.' });
  assert.deepEqual(price(), { price: 47000, description: 'Rounder.' });
  db.updateCatalogItem({ ...base, id, name: 'Fluctuating Orb', supply: 'random', base_price_cp: 60000 });
  assert.equal(price().price, 60000);
});

test('old categories are matched by a DM, everywhere at once', () => {
  db.prepare("INSERT INTO catalog (name, category, base_price_cp, description) VALUES ('Drow Poison', 'Poison', 100, 'Ow.')").run();
  db.prepare("INSERT INTO items (name, category, price, description) VALUES ('Drow Poison', 'Poison', 100, 'Ow.')").run();
  assert.deepEqual(db.unlistedCategories(), [{ category: 'Poison', names: ['Drow Poison'] }]);
  assert.throws(() => db.matchCategories([['Poison', 'Nope']]), /from the list/);
  assert.equal(db.matchCategories([['Poison', '']]), 0);
  assert.equal(db.matchCategories([['Poison', 'Adventuring Gear']]), 1);
  assert.deepEqual(db.unlistedCategories(), []);
  assert.equal(db.prepare("SELECT category FROM items WHERE name = 'Drow Poison'").get().category, 'Adventuring Gear');
});

test('over HTTP: DMs make, change, give and delete; one-of-a-kind items stay secret', async () => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: JSON.parse(req.get('x-user')) }; next(); });
  app.use('/admin', require('../server'));
  app.use('/api', require('../webShopApi'));
  const server = app.listen(0);
  const manager = createPlayer();
  db.prepare("UPDATE players SET discord_id = '280626176341442570' WHERE id = ?").run(manager);
  const [asManager, asPlayer] = [{ id: manager, role: 'player' }, { id: player, role: 'player' }];
  const call = async (user, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'x-user': JSON.stringify(user), 'content-type': 'application/json' }, body: body && JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, text, json: /^\{/.test(text) ? JSON.parse(text) : null };
  };
  const form = { name: 'Star Shard', category: 'Wondrous Items', rarity: 'Rare', supply: 'unique', gp: '12', sp: '3', cp: '', attunement: 'any', description: 'Cold light.' };
  try {
    assert.equal((await call(asPlayer, '/api/catalog', form)).status, 403);
    assert.equal((await call(asManager, '/api/catalog', form)).status, 400, 'only DMs make one-of-a-kind items');
    const made = await call(root, '/api/catalog', form);
    assert.equal(made.status, 200);
    const { id } = made.json.item;
    assert.equal(made.json.item.base_price_cp, 1230);
    assert.match(made.json.rowHtml, /One of a kind/);

    for (const user of [asPlayer, asManager]) {
      assert.ok(!(await call(user, '/api/catalog/sheet-items')).text.includes('Star Shard'));
      assert.ok(!(await call(user, '/admin?tab=catalog')).text.includes('Star Shard'));
      assert.ok(!(await call(user, '/admin?tab=items')).text.includes('Star Shard'));
    }
    for (const path of [`/api/catalog/${id}`, `/api/catalog/${id}/mechanics`]) assert.equal((await call(asManager, path)).status, 404);
    assert.equal((await call(asManager, '/api/catalog/suggest?name=Star%20Shard')).json.existing, null);
    assert.equal((await call(asManager, `/api/catalog/${id}/delete`, {})).status, 404);
    assert.ok((await call(root, '/api/catalog/sheet-items')).text.includes('Star Shard'), 'a DM can pick it as loot');
    const hero = makeCharacter('Quill');
    assert.throws(() => db.changeCharacterInventory({ id: hero, player_id: player, is_admin: false, action: 'add', params: { catalogId: id } }), /not in the catalog/);

    assert.match((await call(root, `/api/catalog/${id}/give`, { characterId: hero, quantity: 1 })).json.message, /Star Shard is on Quill's sheet/);
    assert.equal(magicItems(hero).length, 1);
    const changed = await call(root, `/api/catalog/${id}`, { ...form, supply: 'adventure', gp: '20', sp: '' });
    assert.deepEqual([changed.json.item.supply, changed.json.item.base_price_cp], ['adventure', 2000]);
    assert.equal((await call(asManager, `/api/catalog/${id}`)).status, 200);

    const official = (await call(root, '/api/catalog/suggest?name=Longsword%20%2B1')).json.official;
    assert.deepEqual([official.category, official.rarity, official.supply, official.priceCp], ['Weapons', 'Uncommon', 'random', 40000]);
    assert.equal((await call(root, '/api/catalog/suggest?name=My%20Own%20Thing')).json.official, null);
    assert.ok((await call(root, '/api/catalog/names')).json.names.length > 0);
    assert.equal((await call(root, `/api/catalog/${id}/delete`, {})).status, 200);
    assert.equal(db.getCatalogItemById(id), undefined);
  } finally {
    server.close();
  }
});

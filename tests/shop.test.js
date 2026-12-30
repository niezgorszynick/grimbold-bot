const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const shop = require('../shop');
const { getWeekKey } = require('../rollTracker');

let itemCount = 0;
function addItem({ price = 500, stock = null } = {}) {
  itemCount += 1;
  const name = `Test Potion ${itemCount}`;
  db.addItem({ name, category: 'Potions', price, stock, description: 'Bubbly.' });
  return name;
}

function addCharacter(playerId, { goldCp = 1000, status = 'alive' } = {}) {
  const id = Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, 'Mira', 'Elf', 'Rogue', 'Thief', 3, 0, ?, ?, '{"equipmentText":"Dagger"}')
  `).run(playerId, status, goldCp).lastInsertRowid);
  return id;
}

const character = id => db.prepare('SELECT gold_cp, gold_gp, sheet_data FROM characters WHERE id = ?').get(id);

test('a purchase takes gold, stock and adds the item to the sheet and ledger', () => {
  const player = createPlayer();
  const id = addCharacter(player, { goldCp: 1237 });
  const itemName = addItem({ price: 500, stock: 3 });

  const result = shop.purchaseItem({ itemName, quantity: 2, characterId: id, playerId: player, buyerTag: 'mira#1', buyerDiscordId: 'disc-1' });
  assert.equal(result.totalCostCp, 1000);
  assert.equal(result.character.gold_cp, 237);
  assert.equal(result.remainingStock, 1);

  const after = character(id);
  assert.equal(after.gold_cp, 237);
  assert.equal(after.gold_gp, 2.37); // mirrored for the previous app version
  const sheet = JSON.parse(after.sheet_data);
  assert.deepEqual(sheet.inventory, [{ name: itemName, quantity: 2, source: 'shop' }]);
  assert.equal(sheet.equipmentText, 'Dagger', 'the notes are left to the player');

  const sale = db.prepare('SELECT * FROM sales WHERE item_name = ?').get(itemName);
  assert.equal(sale.character_id, id);
  assert.equal(sale.total_paid, 1000);
  assert.equal(db.prepare('SELECT stock FROM items WHERE name = ?').get(itemName).stock, 1);
});

test('the weekly roll changes the price', () => {
  const player = createPlayer();
  const id = addCharacter(player);
  const itemName = addItem({ price: 1000 });
  db.saveRoll('disc-roller', 'roller', getWeekKey(), 20); // natural 20: -20%
  const result = shop.purchaseItem({ itemName, characterId: id, playerId: player, buyerDiscordId: 'disc-roller' });
  assert.equal(result.discountPercent, -20);
  assert.equal(result.totalCostCp, 800);
});

test('refused purchases change nothing', () => {
  const player = createPlayer();
  const other = createPlayer();
  const id = addCharacter(player, { goldCp: 400 });
  const itemName = addItem({ price: 500, stock: 1 });
  const buy = overrides => shop.purchaseItem({ itemName, characterId: id, playerId: player, ...overrides });

  assert.throws(() => buy({}), shop.PurchaseError);
  assert.throws(() => buy({}), /Insufficient funds. Mira has 4 gp, but this costs 5 gp/);
  assert.throws(() => buy({ playerId: other }), /doesn't belong to you/);
  assert.throws(() => buy({ quantity: 2 }), /Insufficient stock. Only 1 left/);
  assert.throws(() => buy({ quantity: 0 }), /Invalid quantity/);
  assert.throws(() => buy({ itemName: 'Nothing Here' }), /not available/);
  const dead = addCharacter(player, { goldCp: 9999, status: 'dead' });
  assert.throws(() => buy({ characterId: dead }), /no longer among the living/);

  assert.equal(character(id).gold_cp, 400);
  assert.equal(db.prepare('SELECT stock FROM items WHERE name = ?').get(itemName).stock, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales WHERE item_name = ?').get(itemName).n, 0);
});

test('shopping characters and Discord lookup', () => {
  const player = createPlayer();
  addCharacter(player, { goldCp: 50 });
  addCharacter(player, { status: 'dead' });
  assert.deepEqual(shop.getShoppingCharacters(player).map(c => c.gold_cp), [50]);
  const discordId = db.prepare('SELECT discord_id FROM players WHERE id = ?').get(player).discord_id;
  assert.equal(shop.findPlayerByDiscordId(discordId).id, player);
  assert.equal(shop.findPlayerByDiscordId('nobody'), null);
});

test('DM gold edits are in gp with up to two decimals', () => {
  const player = createPlayer();
  const id = addCharacter(player);
  assert.equal(db.updateCharacterGold(id, '12.37').newGoldCp, 1237);
  assert.equal(character(id).gold_gp, 12.37);
  assert.throws(() => db.updateCharacterGold(id, '1.234'), /two decimal places/);
  assert.throws(() => db.updateCharacterGold(id, '-5'), /non-negative/);
  assert.throws(() => db.updateCharacterGold(9999, '1'), /Character not found/);
});

test('the weekly roll resets at Monday midnight Polish time, summer time included', () => {
  assert.equal(getWeekKey(new Date('2026-11-15T22:59:00Z')), '2026-11-09', 'Sunday 23:59 in Poland (winter)');
  assert.equal(getWeekKey(new Date('2026-11-15T23:00:00Z')), '2026-11-16', 'Monday 00:00 in Poland (winter)');
  assert.equal(getWeekKey(new Date('2026-07-12T21:59:00Z')), '2026-07-06', 'Sunday 23:59 in Poland (summer)');
  assert.equal(getWeekKey(new Date('2026-07-12T22:00:00Z')), '2026-07-13', 'Monday 00:00 in Poland (summer)');
  assert.equal(getWeekKey(new Date('2026-11-22T12:00:00Z')), '2026-11-16', 'Sunday afternoon is still that week');
});

test('putting an item back on the shelf reuses its old row; one already on the shelf is refused clearly', () => {
  db.addItem({ name: 'Star Rose Quartz', category: 'Gem', price: 5000, stock: 1, description: 'Pink.' });
  const first = db.prepare('SELECT id FROM items WHERE name = ?').get('Star Rose Quartz');
  assert.throws(() => db.addItem({ name: 'star rose quartz', category: 'Gem', price: 5000, stock: 1, description: 'Pink.' }), /already on the shelf/);
  db.prepare('UPDATE items SET is_active = 0, source = ?, weeks = 3 WHERE id = ?').run('magic', first.id);
  db.addItem({ name: 'Star Rose Quartz', category: 'Gemstone', price: 6000, stock: 2, description: 'Rosy.' });
  const row = db.prepare('SELECT * FROM items WHERE name = ?').get('Star Rose Quartz');
  assert.equal(row.id, first.id);
  assert.deepEqual([row.is_active, row.category, row.price, row.stock, row.description, row.source, row.weeks], [1, 'Gemstone', 6000, 2, 'Rosy.', 'manual', 0]);
});

test('a sold-out item can be put on the shelf again', () => {
  db.addItem({ name: 'Last Opal', category: 'Gem', price: 100, stock: 1, description: 'Milky.' });
  db.prepare("UPDATE items SET stock = 0 WHERE name = 'Last Opal'").run();
  db.addItem({ name: 'Last Opal', category: 'Gem', price: 200, stock: 3, description: 'Milky.' });
  const rows = db.prepare("SELECT price, stock, is_active FROM items WHERE name = 'Last Opal'").all();
  assert.deepEqual(rows, [{ price: 200, stock: 3, is_active: 1 }]);
});

test('price and stock are changed on the shelf row; blank stock is unlimited, bad numbers change nothing', () => {
  db.addItem({ name: 'Shelf Jade', category: 'Gem', price: 100, stock: 1, description: 'Green.' });
  const row = () => db.prepare("SELECT id, price, stock FROM items WHERE name = 'Shelf Jade'").get();
  const { id } = row();
  db.updateShelfItem({ id, price: '250', stock: '4' });
  assert.deepEqual(row(), { id, price: 250, stock: 4 });
  for (const bad of [{ price: '', stock: '4' }, { price: '-1', stock: '4' }, { price: '250', stock: '-2' }, { price: '250', stock: 'many' }]) {
    assert.throws(() => db.updateShelfItem({ id, ...bad }), /must be/);
  }
  assert.deepEqual(row(), { id, price: 250, stock: 4 });
  db.updateShelfItem({ id, price: '250', stock: '' });
  assert.equal(row().stock, null);
  assert.throws(() => db.updateShelfItem({ id: 999999, price: 1, stock: 1 }), /no longer on the shelf/);
});

test('an item already at the Mundane counter is refused with a pointer to it', () => {
  db.addItem({ name: 'Counter Rope', category: 'Gear', price: 100, stock: null, description: 'Hemp.' });
  db.prepare("UPDATE items SET source = 'mundane' WHERE name = ?").run('Counter Rope');
  assert.throws(() => db.addItem({ name: 'Counter Rope', category: 'Gear', price: 100, stock: 1, description: 'Hemp.' }), /Mundane counter/);
});

require('./helpers/tempDatabase');

const test = require('node:test');
const assert = require('node:assert');
const db = require('../db');
const renderAdminPage = require('../views/adminPage');

const addPlayer = (discordId, tag) => Number(db.prepare("INSERT INTO players (discord_id, discord_tag, role) VALUES (?, ?, 'player')").run(discordId, tag).lastInsertRowid);
const page = (user, tab) => renderAdminPage({ session: { user }, query: { tab } });

test('shop managers run the catalog, the restock and the shelf; other players do not', () => {
  assert.deepStrictEqual(db.getShopManagers(), ['280626176341442570']);
  const manager = { id: addPlayer('280626176341442570', 'keeper'), discord_tag: 'keeper', role: 'player' };
  const player = { id: addPlayer('111111111111111111', 'other'), discord_tag: 'other', role: 'player' };
  const root = { id: 0, discord_tag: 'Root DM', role: 'admin' };

  assert.strictEqual(db.canManageShop(manager), true);
  assert.strictEqual(db.canManageShop(player), false);
  assert.strictEqual(db.canManageShop(root), true);

  assert.ok(page(manager, 'catalog').includes('Add New Item to Master Catalog'));
  assert.ok(page(manager, 'restock').includes('/admin/restock-settings'));
  assert.ok(page(manager, 'items').includes('/admin/items/add'));
  assert.ok(!page(manager, 'items').includes('/admin/message'), 'Discord notices stay with the DMs');
  assert.ok(!page(manager, 'restock').includes('/admin/shop-managers'), 'only Root edits the list');
  assert.ok(!page(player, 'catalog').includes('Add New Item to Master Catalog'));
  assert.ok(page(root, 'restock').includes('280626176341442570 (keeper)'));

  assert.deepStrictEqual(db.setShopManagers('222222222222222222, 222222222222222222'), ['222222222222222222']);
  assert.strictEqual(db.canManageShop(manager), false);
  assert.throws(() => db.setShopManagers('not-an-id'), /Not a Discord ID/);
});

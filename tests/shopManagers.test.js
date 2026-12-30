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
  db.addItem({ name: 'Edit Me', category: 'Gem', price: 100, stock: 1, description: 'Shiny.' });
  assert.ok(/shelf-edit-button" data-id="\d+" data-name="Edit Me" data-price="100" data-stock="1"/.test(page(manager, 'items')));
  assert.ok(!page(player, 'items').includes('data-name="Edit Me"'));
  assert.ok(!page(manager, 'items').includes('/admin/message'), 'Discord notices stay with the DMs');
  assert.ok(!page(manager, 'settings').includes('/admin/settings/lists'), 'only Root sees Settings');
  assert.ok(!page({ id: addPlayer('333333333333333333', 'dm'), discord_tag: 'dm', role: 'admin' }, 'settings').includes('/admin/settings/lists'), 'other DMs do not either');
  assert.ok(!page(player, 'catalog').includes('Add New Item to Master Catalog'));
  const settings = page(root, 'settings');
  assert.ok(settings.includes('<code>280626176341442570</code> keeper'));
  for (const key of ['shop_managers', 'backstory_viewers', 'legends_viewers', 'legends_readers', 'art_editors', 'spell_granters']) assert.ok(settings.includes(`value="${key}"`), key);
  assert.ok(page(root, 'restock').includes('tab=settings#shop_managers'));

  assert.deepStrictEqual(db.setShopManagers('222222222222222222, 222222222222222222'), ['222222222222222222']);
  assert.strictEqual(db.canManageShop(manager), false);
  assert.throws(() => db.setShopManagers('not-an-id'), /Not a Discord ID/);
});

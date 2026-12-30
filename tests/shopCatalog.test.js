const path = require('path');
process.env.RULES_CONTENT_DIR = path.join(__dirname, 'fixtures', 'content');

const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./helpers/tempDatabase');
const rules = require('../rules');

function addCatalog(name, category, supply, gp, extra = {}) {
  db.addCatalogItem({ name, category, supply, base_price_cp: Math.round(gp * 100), description: 'Test entry.', min_stock: 1, max_stock: 1, ...extra });
  return db.prepare('SELECT * FROM catalog WHERE name = ?').get(name);
}

test('catalog items get their rarity from the magic item list, the spell level or the price', () => {
  const classify = (name, category, supply, gp) => rules.classifyCatalogItem({ name, category, supply, base_price_cp: gp * 100 });
  assert.deepEqual(classify('Wand of Magic Missiles', 'Wand', 'random', 8720),
    { rarity: 'Uncommon', priceCp: 40000, supply: 'random', source: 'magic item list' }, 'an old odd price is corrected');
  assert.equal(classify('Potion of Superior Healing', 'Potion', 'random', 502).priceCp, 200000, 'a Rare potion costs half of 4,000 gp');
  assert.equal(classify('Frost Brand', 'Weapon', 'random', 40000).supply, 'adventure');
  assert.equal(classify('Spell Scroll (Level 1: Shield)', 'Spell Scroll', 'always', 50).rarity, 'Common');
  assert.equal(classify('Spell Scroll (Level 1: Shield)', 'Spell Scroll', 'always', 50).priceCp, null, 'scroll prices are kept');
  assert.equal(classify('Ring of Warmth', 'Ring', 'random', 4000).rarity, 'Rare', 'not in the list: rarity from the price table');
  assert.equal(classify('Rope (50 feet)', 'Adventuring Gear', 'limited', 1).rarity, '', 'mundane gear has no rarity');
  assert.equal(classify('Breastplate', 'Armor & Shields', 'always', 400).rarity, '', 'an expensive mundane armor is still mundane');
});

test('the review lists only what changes; applying it updates the ticked rows', () => {
  const wand = addCatalog('Wand of Magic Missiles', 'Wands, Staves & Rods', 'always', 8720);
  addCatalog('Bag of Holding', 'Wondrous Items', 'random', 400, { rarity: 'Uncommon' });
  const brand = addCatalog('Frost Brand', 'Weapons', 'always', 40000);
  addCatalog('Rope (50 feet)', 'Adventuring Gear', 'limited', 1);
  // A homebrew item's own rarity and price are the DM's business.
  addCatalog('Moss Crown', 'Wondrous Items', 'unique', 1234, { rarity: 'Rare' });

  const review = db.reviewCatalogRarity();
  assert.deepEqual(review.map(entry => entry.name).sort(), ['Frost Brand', 'Wand of Magic Missiles']);
  assert.deepEqual(review.find(entry => entry.id === wand.id).changes, { rarity: 'Uncommon', base_price_cp: 40000, supply: 'random' });
  assert.deepEqual(review.find(entry => entry.id === brand.id).changes, { rarity: 'Very Rare', supply: 'adventure' });

  assert.equal(db.applyCatalogRarityReview([wand.id]), 1, 'only the ticked row');
  assert.deepEqual(db.prepare('SELECT rarity, base_price_cp, supply FROM catalog WHERE id = ?').get(wand.id), { rarity: 'Uncommon', base_price_cp: 40000, supply: 'random' });
  assert.equal(db.getCatalogItemById(brand.id).supply, 'always', 'unticked rows stay as they were');
});

test('a DM can open a Rare item to the shop, never a Very Rare one', () => {
  const ring = addCatalog('Ring of Protection', 'Rings', 'adventure', 4000, { rarity: 'Rare' });
  const update = changes => db.updateCatalogItem({ ...db.getCatalogItemById(ring.id), ...changes });
  update({ supply: 'random' });
  assert.equal(db.getCatalogItemById(ring.id).supply, 'random');
  assert.equal(db.reviewCatalogRarity().some(entry => entry.id === ring.id), false, "a DM's own choice isn't suggested back");
  assert.throws(() => update({ rarity: 'Very Rare', supply: 'random' }), /adventures only/);
  assert.throws(() => addCatalog('Vorpal Thing', 'Weapons', 'random', 200000, { rarity: 'Legendary' }), /adventures only/);
  assert.equal(addCatalog('Shiny Blade', 'Weapons', '', 200000, { rarity: 'Legendary' }).supply, 'adventure', 'adventure only by default');
});

test('editing a catalog item on the shelf keeps its shelf price in copper', () => {
  const cloak = addCatalog('Cloak of Protection', 'Wondrous Items', 'random', 400, { rarity: 'Uncommon' });
  db.prepare("INSERT INTO items (name, category, price, stock, description, is_active) VALUES ('Cloak of Protection', 'Wondrous Item', 40000, 1, 'x', 1)").run();
  db.updateCatalogItem({ ...cloak, base_price_cp: 45000 });
  assert.equal(db.prepare("SELECT price FROM items WHERE name = 'Cloak of Protection'").get().price, 45000);
});

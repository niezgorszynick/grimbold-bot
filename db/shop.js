// db/shop.js — Shop data: counter items, master catalog, weekly rolls, sales and restock settings.

'use strict';

const { db } = require('./connection');
const rules = require('../rules');

// Price (cp) and stock of a shelf row, checked. Stock '' or null: unlimited.
function shelfNumbers(price, stock) {
  const whole = value => (/^\d+$/.test(String(value).trim()) ? Number(value) : NaN);
  const values = { price: whole(price), stock: stock === null || stock === undefined || String(stock).trim() === '' ? null : whole(stock) };
  if (!Number.isSafeInteger(values.price)) throw new Error('Price must be a whole number of copper pieces, 0 or more.');
  if (values.stock !== null && !Number.isSafeInteger(values.stock)) throw new Error('Stock must be a whole number, 0 or more, or left blank for unlimited.');
  return values;
}

// A catalog item from the form, checked: { name, category, base_price_cp,
// description, rarity, supply, attunement ('' | 'any' | class names), min_stock,
// max_stock (only asked for limited goods) }. old: the row being changed, or null.
function cleanCatalogItem(fields, old) {
  const text = value => String(value === undefined || value === null ? '' : value).trim();
  const name = text(fields.name).replace(/\s+/g, ' ');
  if (!name) throw new Error('Give the item a name.');
  if (name.length > 100) throw new Error('The name can be 100 characters at most.');
  const taken = db.prepare('SELECT id FROM catalog WHERE name = ? COLLATE NOCASE').get(name);
  if (taken && !(old && taken.id === old.id)) throw new Error(`"${name}" is already in the catalog.`);
  const category = text(fields.category);
  if (!rules.CATALOG_CATEGORIES.includes(category) && !(old && old.category === category)) throw new Error('Choose a category from the list.');
  const price = Number(fields.base_price_cp);
  if (!Number.isSafeInteger(price) || price < 1) throw new Error('Give it a price of at least 1 copper.');
  const description = text(fields.description);
  if (!description) throw new Error('Write a description.');
  const { rarity, supply } = rules.validateShopFields(fields);
  // Items the rules know have their own attunement.
  const attunement = rules.isKnownMagicItem(name) ? '' : rules.validateAttunement(fields.attunement);

  let stock = old ? { min_stock: old.min_stock, max_stock: old.max_stock }
    : { min_stock: 1, max_stock: supply === 'random' && rules.isConsumable(name, category) ? 3 : 1 };
  if (supply === 'limited') {
    stock = { min_stock: Number(fields.min_stock), max_stock: Number(fields.max_stock) };
    if (Object.values(stock).some(value => !Number.isInteger(value) || value < 0 || value > 999) || !stock.max_stock || stock.min_stock > stock.max_stock) {
      throw new Error('How many a week: whole numbers, the first no bigger than the second.');
    }
  }
  return { name, category, base_price_cp: price, description, rarity, supply, attunement, ...stock };
}

const queries = {
  // Rolls
  getRoll: db.prepare(`SELECT * FROM rolls WHERE user_id = ? AND week_start = ?`),
 saveRoll: db.prepare(`
    INSERT INTO rolls (user_id, username, week_start, roll_value)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, week_start) DO UPDATE SET 
      roll_value = excluded.roll_value,
      username = excluded.username
  `),

  // Items
  getAllItems: db.prepare(`SELECT * FROM items WHERE is_active = 1 ORDER BY category, name`),
  getAllItemsAdmin: db.prepare(`SELECT * FROM items ORDER BY category, name`),
  getItemByName: db.prepare(`SELECT * FROM items WHERE name = ? COLLATE NOCASE AND is_active = 1`),
  
  insertItem: db.prepare(`
    INSERT INTO items (name, category, price, stock, description, is_active)
    VALUES (@name, @category, @price, @stock, @description, @is_active)
  `),

  toggleActive: db.prepare(`UPDATE items SET is_active = ? WHERE id = ?`),
  deleteItem: db.prepare(`DELETE FROM items WHERE id = ?`)
};

module.exports = {
// A new catalog item (fields: cleanCatalogItem). Returns the insert's result.
  addCatalogItem: fields => {
    const item = cleanCatalogItem(fields, null);
    return db.prepare(`
      INSERT INTO catalog (name, category, base_price_cp, description, min_stock, max_stock, rarity, supply, attunement)
      VALUES (@name, @category, @base_price_cp, @description, @min_stock, @max_stock, @rarity, @supply, @attunement)
    `).run(item);
  },
  // Party level: what magic items the restock draws (db/restock.js)
  getPartyLevel: () => {
    const row = db.prepare("SELECT value FROM config WHERE key = 'party_level'").get();
    return row ? parseInt(row.value, 10) : 1;
  },
setPartyLevel: (level) => {
    return db.prepare("INSERT INTO config (key, value) VALUES ('party_level', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(level));
  },
  // Rolls
  hasRolledThisWeek: (userId, weekStart) => queries.getRoll.get(userId, weekStart),
saveRoll: (userId, username, weekStart, rollValue) => queries.saveRoll.run(userId, username, weekStart, rollValue),
  // Items
  getAllActiveItems: () => queries.getAllItems.all(),
getAllItemsForAdmin: () => queries.getAllItemsAdmin.all(),
findItemByName: (name) => queries.getItemByName.get(name),
  // Pobranie pojedynczego wpisu z katalogu po ID
  getCatalogItemById: (id) => {
    return db.prepare('SELECT * FROM catalog WHERE id = ?').get(parseInt(id, 10));
  },
  // Update a catalog entry and sync it to the counter (items) immediately
  // Changes a catalog item, and its row on the shelf.
  updateCatalogItem: db.transaction(fields => {
    const old = db.prepare('SELECT * FROM catalog WHERE id = ?').get(Number(fields.id));
    if (!old) throw new Error('Catalog item not found.');
    const item = cleanCatalogItem(fields, old);
    db.prepare(`
      UPDATE catalog SET name = @name, category = @category, base_price_cp = @base_price_cp, description = @description,
        min_stock = @min_stock, max_stock = @max_stock, rarity = @rarity, supply = @supply, attunement = @attunement
      WHERE id = @id
    `).run({ ...item, id: old.id });
    // The shelf keeps its own price (this week's fluctuation or sale) unless the catalog's changed.
    db.prepare(`UPDATE items SET name = ?, category = ?, description = ?${item.base_price_cp === old.base_price_cp ? '' : ', price = @price'} WHERE name = ? COLLATE NOCASE`)
      .run(item.name, item.category, item.description, old.name, ...(item.base_price_cp === old.base_price_cp ? [] : [{ price: item.base_price_cp }]));
  }),
  // Delete from the catalog and remove it from the counter
  deleteCatalogItem: db.transaction((id) => {
    const item = db.prepare('SELECT name FROM catalog WHERE id = ?').get(parseInt(id, 10));
    if (item) {
      db.prepare('DELETE FROM items WHERE name = ? COLLATE NOCASE').run(item.name);
      db.prepare('DELETE FROM catalog WHERE id = ?').run(parseInt(id, 10));
    }
  }),


addItem: ({ name, category, price, stock, description, is_active = 1 }) => {
    const trimmedName = (name || '').trim();
    const trimmedCategory = (category || '').trim();
    const trimmedDesc = (description || '').trim();

    if (!trimmedName) throw new Error('Item name is required.');
    if (!trimmedCategory) throw new Error('Category is required.');
    const { price: parsedPrice, stock: parsedStock } = shelfNumbers(price, stock);
    if (!trimmedDesc) throw new Error('Description is required.');

    // An item once on the shelf keeps its row (sold out, taken off, rotated out by a restock):
    // putting it on again brings that row back with the new values.
    const existing = db.prepare('SELECT id, name, is_active, source, stock FROM items WHERE name = ? COLLATE NOCASE').get(trimmedName);
    if (existing) {
      if (existing.is_active && existing.source === 'mundane') {
        throw new Error(`"${existing.name}" is already for sale at the Mundane counter: change its price or stock there, at the bottom of the shop's inventory.`);
      }
      if (existing.is_active && existing.stock !== 0) {
        throw new Error(`"${existing.name}" is already on the shelf: change its price or stock in its row of the inventory.`);
      }
      return db.prepare(`UPDATE items SET category = @category, price = @price, stock = @stock, description = @description,
          is_active = @is_active, source = 'manual', weeks = 0, artisan_id = NULL WHERE id = @id`)
        .run({ id: existing.id, category: trimmedCategory, price: parsedPrice, stock: parsedStock, description: trimmedDesc, is_active: is_active ? 1 : 0 });
    }

    return queries.insertItem.run({
      name: trimmedName,
      category: trimmedCategory,
      price: parsedPrice,
      stock: parsedStock,
      description: trimmedDesc,
      is_active: is_active ? 1 : 0
    });
  },
// A shelf row's price (cp) and stock ('' or null = unlimited), from the Shop tab.
updateShelfItem: ({ id, price, stock }) => {
  const item = db.prepare('SELECT id, name FROM items WHERE id = ?').get(Number(id));
  if (!item) throw new Error('That item is no longer on the shelf.');
  const values = shelfNumbers(price, stock);
  db.prepare('UPDATE items SET price = ?, stock = ? WHERE id = ?').run(values.price, values.stock, item.id);
  return { ...item, ...values };
},
setActive: (id, isActive) => queries.toggleActive.run(isActive ? 1 : 0, id),
deleteItem: (id) => queries.deleteItem.run(id),
getAllCatalogItems: () => db.prepare('SELECT * FROM catalog ORDER BY name ASC').all(),
  // Categories in the catalog that aren't on the fixed list, for a DM to match:
  // [{ category, names }].
  unlistedCategories: () => {
    const groups = new Map();
    for (const row of db.prepare('SELECT name, category FROM catalog ORDER BY category COLLATE NOCASE, name COLLATE NOCASE').all()) {
      if (rules.CATALOG_CATEGORIES.includes(row.category)) continue;
      if (!groups.has(row.category)) groups.set(row.category, []);
      groups.get(row.category).push(row.name);
    }
    return [...groups].map(([category, names]) => ({ category, names }));
  },
  // choices: [[old, new]]; an empty new one is left as it is. Returns how many were renamed.
  matchCategories: db.transaction(choices => {
    const wanted = choices.filter(([, to]) => to);
    if (wanted.some(([, to]) => !rules.CATALOG_CATEGORIES.includes(to))) throw new Error('Choose a category from the list.');
    wanted.forEach(([from, to]) => require('./catalogCategories').renameCategory(db, from, to));
    return wanted.length;
  }),
  // Rarity, price and supply the rules suggest for catalog rows, for a DM to approve.
  reviewCatalogRarity: () => rules.reviewCatalog(db.prepare('SELECT * FROM catalog ORDER BY name ASC').all()),
  // Applies the suggested changes to the chosen catalog rows (ids). Returns how many changed.
  applyCatalogRarityReview: (ids) => {
    const wanted = new Set([].concat(ids || []).map(Number));
    const review = rules.reviewCatalog(db.prepare('SELECT * FROM catalog').all()).filter(entry => wanted.has(entry.id));
    const columns = ['rarity', 'base_price_cp', 'supply'];
    db.transaction(() => {
      for (const entry of review) {
        const keys = columns.filter(key => Object.hasOwn(entry.changes, key));
        db.prepare(`UPDATE catalog SET ${keys.map(key => `${key} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(key => entry.changes[key]), entry.id);
      }
    })();
    return review.length;
  },
getAllSales: () => db.prepare('SELECT * FROM sales ORDER BY created_at DESC LIMIT 100').all(),
getAllRolls: () => db.prepare(`
    SELECT 
      r.id,
      r.user_id,
      COALESCE(p.discord_tag, r.username, s.buyer_tag, r.user_id) AS display_name,
      r.week_start,
      r.roll_value,
      r.created_at
    FROM rolls r
    LEFT JOIN players p ON p.discord_id = r.user_id
    LEFT JOIN (
      SELECT buyer_id, buyer_tag 
      FROM sales 
      GROUP BY buyer_id
    ) s ON r.user_id = s.buyer_id
    ORDER BY r.week_start DESC, r.created_at DESC 
    LIMIT 100
  `).all()
};

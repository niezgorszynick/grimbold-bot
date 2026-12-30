// db/catalogCategories.js — The shop's categories come from one fixed list
// (rules/shopCatalog.js CATALOG_CATEGORIES). Old ones typed by hand ("Weapon",
// "Weapons") are renamed everywhere they are kept: the Master Catalog, the
// shelf, artisans' goods and weekly events. The database is passed in, since
// migration 75 uses this before the rest of db/ has loaded.

'use strict';

// Renames a category (whatever its capitals) in every place that keeps one.
function renameCategory(db, from, to) {
  for (const table of ['catalog', 'items', 'artisan_goods']) {
    db.prepare(`UPDATE ${table} SET category = ? WHERE category = ? COLLATE NOCASE`).run(to, from);
  }
  const same = value => String(value || '').toLowerCase() === String(from).toLowerCase();
  const save = db.prepare('UPDATE shop_events SET params = ? WHERE id = ?');
  for (const event of db.prepare('SELECT id, params FROM shop_events').all()) {
    let params;
    try {
      params = JSON.parse(event.params || '{}') || {};
    } catch {
      continue;
    }
    let changed = false;
    if (String(params.target || '').startsWith('category:') && same(params.target.slice('category:'.length))) {
      params.target = `category:${to}`;
      changed = true;
    }
    for (const good of Array.isArray(params.goods) ? params.goods : []) {
      if (good && same(good.category) && good.category !== to) {
        good.category = to;
        changed = true;
      }
    }
    if (changed) save.run(JSON.stringify(params), event.id);
  }
}

// Every category that clearly is one of the list's, renamed to it.
function tidyCategories(db) {
  const { standardCategory } = require('../rules/shopCatalog');
  const used = db.prepare('SELECT category FROM catalog UNION SELECT category FROM items UNION SELECT category FROM artisan_goods').all();
  for (const { category } of used) {
    const standard = standardCategory(category);
    if (standard && standard !== category) renameCategory(db, category, standard);
  }
}

module.exports = { renameCategory, tidyCategories };

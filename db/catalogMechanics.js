// db/catalogMechanics.js — What a Master Catalog item does on a sheet
// (catalog.mechanics: weapon or armor stats, bonuses, properties, charges and
// spells; rules/itemMechanics.js). Edited on the Catalog tab with the same
// editors as a custom item on a sheet (public/character-inventory.js): the
// item is shown to them as an equipment list of one.

'use strict';

const { db } = require('./connection');
const rules = require('../rules');
const { buildInventoryView, editItemStats } = require('./inventory');

function loadItem(id) {
  const item = db.prepare('SELECT id, name, mechanics FROM catalog WHERE id = ?').get(Number(id));
  if (!item) throw new Error('Catalog item not found.');
  return item;
}

const rowOf = item => ({ name: item.name, quantity: 1, source: 'custom', ...rules.parseMechanics(item.mechanics) });

function getCatalogMechanics(id) {
  return buildInventoryView({ inventory: [rowOf(loadItem(id))] }, true);
}

// The sheet's own actions: setWeapon, setArmor, setBonuses, setProperties, setSpells.
function changeCatalogMechanics({ id, action, params = {} }) {
  return db.transaction(() => {
    const item = loadItem(id);
    if (item.name !== params.name) throw new Error('The item was renamed. Reload the page and try again.');
    if (rules.isKnownMagicItem(item.name)) throw new Error(`The rules already know ${item.name}; it works by itself. Give a homebrew item a name of its own.`);
    const row = rowOf(item);
    if (action === 'useBonuses' || !editItemStats(row, action, params)) throw new Error('Unknown item action.');
    const bundle = rules.mechanicsOf(row);
    db.prepare('UPDATE catalog SET mechanics = ? WHERE id = ?').run(bundle ? JSON.stringify(bundle) : null, item.id);
    return { message: `${item.name}: saved to the catalog.`, inventory: getCatalogMechanics(item.id) };
  })();
}

// The catalog row of this name (shelf items go by name), its mechanics as a
// bundle or null; null when the catalog doesn't have it.
function catalogRowByName(name) {
  const row = db.prepare('SELECT * FROM catalog WHERE name = ? COLLATE NOCASE').get(String(name || '').trim());
  return row ? { ...row, mechanics: rules.parseMechanics(row.mechanics) } : null;
}

// The bundle an item of this name comes with, or null.
const catalogMechanicsByName = name => (catalogRowByName(name) || { mechanics: null }).mechanics;

module.exports = { getCatalogMechanics, changeCatalogMechanics, catalogRowByName, catalogMechanicsByName };

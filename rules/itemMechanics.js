// rules/itemMechanics.js — What a homebrew item does, as one bundle: weapon or
// armor stats, bonuses, properties, charges and spells (rules/customWeapons.js,
// customArmor.js, itemBonuses.js, itemProperties.js, itemSpells.js).
//
// The Master Catalog keeps such a bundle with an item (catalog.mechanics,
// JSON; db/catalogMechanics.js). Whoever gets the item (bought, a gift from
// the shop, added from the catalog) gets a copy on their equipment row, so a
// later change in the catalog leaves the ones already owned as they are.

'use strict';

const { inventoryGear, describeGear, identifyGear } = require('./combat');
const { describeItemBonus } = require('./itemBonuses');
const { describeItemPropertyUses } = require('./itemProperties');
const { newItemUid, describePropertyRoll } = require('./itemSpells');
const { matchMagicItem, readMagicItems, newMagicItemUid } = require('./magicItems');

const KEYS = ['weapon', 'armor', 'bonuses', 'properties', 'charges', 'spells'];
// Items with uses or charges get a row each; past this many, one stack after all.
const MAX_SEPARATE_ROWS = 20;

const filled = value => (Array.isArray(value) ? value.length > 0 : Boolean(value && typeof value === 'object'));

// Only the bundle's keys, from a row or a parsed bundle; null when it has none.
function mechanicsOf(row) {
  const entries = KEYS.filter(key => filled((row || {})[key])).map(key => [key, row[key]]);
  return entries.length ? Object.fromEntries(entries) : null;
}

// The catalog column's text → the bundle, or null.
function parseMechanics(text) {
  if (!text) return null;
  try {
    return mechanicsOf(JSON.parse(text));
  } catch {
    return null;
  }
}

// Items the rules know already go to the sheet's Magic Items list, with their
// own effects: the catalog's bundle doesn't apply to them. "Spiked collar +1"
// is not one: matchMagicItem takes any "… +1" for a weapon, but no weapon is named.
function isKnownMagicItem(name) {
  const magic = matchMagicItem(name);
  if (!magic || (!magic.variant && magic.item.variants.length)) return false;
  return magic.item.name !== 'Weapon' || /^weapon\b/i.test(String(name).trim()) || (identifyGear(name) || {}).type === 'weapon';
}

// Homebrew that needs attunement: a Magic Items entry of its own, made from the
// catalog row (grantHomebrewItem), not an item the rules know.
const isHomebrewMagicItem = (name, attunement) => Boolean(attunement) && !isKnownMagicItem(name);

// Whether an item of this name, with this bundle (or null) and this attunement
// in the catalog, goes to the Magic Items list; the rest go to the equipment list.
function goesToMagicItems(name, mechanics = null, attunement = '') {
  if (isHomebrewMagicItem(name, attunement)) return true;
  if (mechanicsOf(mechanics)) return isKnownMagicItem(name);
  const magic = matchMagicItem(name);
  return Boolean(magic && (magic.variant || !magic.item.variants.length));
}

const withoutId = ({ id, ...rest }) => rest;
// The same for two rows that do the same, whatever their ids ('' for a plain item).
function signature(row) {
  const bundle = mechanicsOf(row);
  if (!bundle) return '';
  return JSON.stringify(KEYS.map(key => (['properties', 'spells'].includes(key) ? (bundle[key] || []).map(withoutId) : bundle[key] || null)));
}

// Uses or charges to keep count of: each such item needs its own.
const isTracked = bundle => Boolean(bundle && (bundle.charges || (bundle.spells || []).some(spell => spell.uses) ||
  (bundle.properties || []).some(property => property.uses)));

// The bundle copied onto an equipment row, with ids of its own.
function withMechanics(row, mechanics) {
  const bundle = mechanicsOf(mechanics);
  if (!bundle) return row;
  const copy = { ...row, ...structuredClone(bundle), fromCatalog: true };
  for (const key of ['properties', 'spells']) if (copy[key]) copy[key].forEach(entry => { entry.id = newItemUid(); });
  if (copy.charges || copy.spells) copy.uid = newItemUid();
  // New weapons are at hand; new armor waits until it is put on.
  if (copy.weapon || copy.armor) copy.equipped = Boolean(copy.weapon);
  return copy;
}

// Puts a homebrew item that needs attunement on a sheet's Magic Items list, one
// entry each: its own name, text, rarity, attunement and stats, as a magic item
// edited on the sheet has them. row: { name, description, rarity, attunement,
// mechanics }; dmPrice: rules/gearSales.js, or null. Returns the new list.
function grantHomebrewItem(sheetData, row, { quantity = 1, source = 'dm', dmPrice = null } = {}) {
  const count = Number(quantity);
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SEPARATE_ROWS) throw new Error(`${row.name}: from 1 to ${MAX_SEPARATE_ROWS} at a time.`);
  const byClass = row.attunement !== 'any';
  const added = Array.from({ length: count }, () => {
    const entry = {
      uid: newMagicItemUid(), name: row.name, variant: null, label: null, quantity: 1, equipped: false, attuned: false, chargesUsed: 0, source,
      rarity: row.rarity || '',
      custom: {
        name: row.name, description: row.description || '', rarity: row.rarity || null,
        attunement: byClass ? 'classes' : 'any', ...(byClass ? { classes: row.attunement } : {}), originalEffects: false
      }
    };
    if (dmPrice) entry.dmPrice = { ...dmPrice };
    const stats = withMechanics({}, row.mechanics);
    for (const key of KEYS) if (stats[key]) entry[key] = stats[key];
    return entry;
  });
  return [...readMagicItems(sheetData), ...added];
}

// The rows to add for this many: one, or one each when their uses are counted.
function rowsWithMechanics(row, mechanics) {
  const separate = isTracked(mechanicsOf(mechanics)) && row.quantity > 1 && row.quantity <= MAX_SEPARATE_ROWS;
  return Array.from({ length: separate ? row.quantity : 1 }, () => withMechanics(separate ? { ...row, quantity: 1 } : row, mechanics));
}

// What a property rolls, without a character: fixed numbers, or "your DC".
function rollText(roll) {
  if (!roll) return '';
  const fixed = {
    attackBonus: roll.attack && roll.attack.mode === 'fixed' ? roll.attack.bonus : null,
    saveDc: roll.save && roll.save.mode === 'fixed' ? roll.save.dc : null,
    saveAbility: roll.save ? roll.save.ability : null
  };
  return [
    roll.attack && roll.attack.mode === 'own' ? 'Attack with your bonus' : '',
    roll.save && roll.save.mode === 'own' ? `${roll.save.ability.toUpperCase()} save against your DC` : '',
    describePropertyRoll(roll, fixed)
  ].filter(Boolean).join(' · ');
}

// What it does, a line each, for the shop and the catalog.
function describeMechanics(mechanics, name = '') {
  const bundle = mechanicsOf(mechanics);
  if (!bundle) return [];
  const gear = bundle.weapon || bundle.armor ? describeGear(inventoryGear({ name, weapon: bundle.weapon, armor: bundle.armor })) : '';
  const back = { dawn: 'at dawn', long: 'on a Long Rest', short: 'on a Short or Long Rest' };
  return [
    gear,
    ...(bundle.bonuses || []).map(describeItemBonus),
    ...(bundle.properties || []).map(property => {
      const extra = [rollText(property.roll), describeItemPropertyUses(property.uses)].filter(Boolean).join('; ');
      return [`${property.name}.`, property.text.replace(/\s+/g, ' '), extra ? `(${extra})` : ''].filter(Boolean).join(' ');
    }),
    bundle.charges ? `${bundle.charges.max} charge${bundle.charges.max === 1 ? '' : 's'}, back ${back[bundle.charges.recovery] || back.dawn}` : '',
    ...(bundle.spells || []).map(spell => {
      const how = spell.use === 'atWill' ? 'at will' : spell.use === 'charges' ? `${spell.cost} charge${spell.cost === 1 ? '' : 's'}` : describeItemPropertyUses(spell.uses);
      return `Casts ${spell.name}${spell.level ? ` at level ${spell.level}` : ''} (${how}${spell.numbers === 'fixed' ? `; DC ${spell.saveDc}, attack ${spell.attackBonus >= 0 ? '+' : ''}${spell.attackBonus}` : ''})`;
    })
  ].filter(Boolean);
}

module.exports = {
  MECHANICS_KEYS: KEYS,
  mechanicsOf,
  parseMechanics,
  isKnownMagicItem,
  isHomebrewMagicItem,
  goesToMagicItems,
  grantHomebrewItem,
  mechanicsSignature: signature,
  mechanicsAreTracked: isTracked,
  rowsWithMechanics,
  describeMechanics
};

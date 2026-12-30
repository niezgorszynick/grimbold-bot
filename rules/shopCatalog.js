// rules/shopCatalog.js — Rarity, fair price and shop availability of Master
// Catalog items (Grimbold's shop).
//
// Rarity comes from the magic item list (rules/content/magic_items.md) when the
// name matches, from the spell level for spell scrolls, and otherwise from the
// 2024 price-by-rarity table the catalog's magic items already follow
// (100 / 400 / 4,000 / 40,000 / 200,000 gp; consumables cost half). Mundane
// gear has no rarity.
//
// Supply: how players get an item (CATALOG_SUPPLY below), the one thing that
// decides whether and how the restock (db/restock.js) puts it on the shelf.
// Rare and rarer items default to adventures only; a DM can open a Rare item
// to the shop, never a Very Rare or Legendary.

const { matchMagicItem, getMagicItemCatalog, MAGIC_ITEM_PRICE_GP, MAGIC_ITEM_RARITIES } = require('./magicItems');
const { findSpell } = require('./spells');
const { ALL_CLASSES } = require('./classes');

const CLASS_NAMES = Object.keys(ALL_CLASSES);
const RARITIES = MAGIC_ITEM_RARITIES.filter(rarity => rarity !== 'Artifact');
// In the order the form shows them.
const SUPPLY = {
  always: { label: 'Always in stock', hint: 'Unlimited. For everyday gear.' },
  limited: { label: 'Limited each week', hint: 'Always there, but only a few.' },
  random: { label: 'Random magic item', hint: 'May turn up in the weekly draw. Uncommon from party level 3, Rare from 5.' },
  adventure: { label: 'Adventures only', hint: 'Never in the shop.' },
  unique: { label: 'One of a kind', hint: "Never in the shop, and hidden from players' item search." },
  service: { label: 'Service', hint: 'A price to look up, like a night at an inn. Never on the shelf.' }
};
// Supplies that put an item on Grimbold's shelf.
const SHELF_SUPPLIES = ['always', 'limited', 'random'];
// Never on the shelf, whatever the catalog says.
const ADVENTURE_ONLY_RARITIES = ['Very Rare', 'Legendary', 'Artifact'];
// The party level a random magic item needs, by rarity.
const RANDOM_FROM_LEVEL = { Common: 1, Uncommon: 3, Rare: 5 };

const CATEGORIES = ['Weapons', 'Armor & Shields', 'Ammunition', 'Adventuring Gear', 'Tools', 'Potions & Oils', 'Scrolls', 'Rings',
  'Wands, Staves & Rods', 'Wondrous Items', 'Mounts & Vehicles', 'Food, Drink & Lodging', 'Services', 'Gems & Trade Goods'];
// What people typed for them before there was a list.
const CATEGORY_WORDS = [
  [/^((simple|martial|melee|ranged|magic) )*weapons?$|^firearms?$/, 'Weapons'],
  [/^((light|medium|heavy|magic) )*armou?rs?$|^shields?$|^armou?rs? (and|&) shields?$/, 'Armor & Shields'],
  [/^ammunition$|^ammo$/, 'Ammunition'],
  [/^(adventuring )?(gear|equipment)$/, 'Adventuring Gear'],
  [/^(artisan'?s'? )?tools?$|^(musical )?instruments?$|^gaming sets?$/, 'Tools'],
  [/^potions?$|^oils?$|^potions? (and|&) oils?$/, 'Potions & Oils'],
  [/^(spell )?scrolls?$/, 'Scrolls'],
  [/^(magic )?rings?$/, 'Rings'],
  [/^(wands?|staffs?|staves|rods?)([,/ &]+(and )?(wands?|staffs?|staves|rods?))*$/, 'Wands, Staves & Rods'],
  [/^wondrous( items?)?$/, 'Wondrous Items'],
  [/^(mounts?|vehicles?|mounts? (and|&) vehicles?)$/, 'Mounts & Vehicles'],
  [/^(food|drinks?|lodging)([,/ &]+(and )?(food|drinks?|lodging))*$/, 'Food, Drink & Lodging'],
  [/^(spellcasting )?services?$|^transportation$/, 'Services'],
  [/^(gemstones?|gems?|jewel(le)?ry|trade goods?|art objects?)$|^gems? (and|&) trade goods?$/, 'Gems & Trade Goods']
];

// The list's category this one clearly is, or null.
function standardCategory(text) {
  const clean = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const found = CATEGORY_WORDS.find(([pattern]) => pattern.test(clean));
  return found ? found[1] : null;
}
// Spell scrolls (2024): rarity by spell level.
const SCROLL_RARITY = ['Common', 'Common', 'Uncommon', 'Uncommon', 'Rare', 'Rare', 'Very Rare', 'Very Rare', 'Very Rare', 'Legendary'];

// "Spell Scroll (Level 1: Shield)", or "Scroll of Plant Growth" for a known spell.
function scrollLevel(name) {
  const match = String(name || '').match(/^Spell Scroll \((Cantrip|Level (\d))\s*:/i);
  if (match) return match[2] ? Number(match[2]) : 0;
  const named = String(name || '').match(/^Scroll of (.+)$/i);
  const spell = named && findSpell(named[1].trim());
  return spell && Number.isInteger(spell.level) ? spell.level : null;
}

// Potions, scrolls and ammunition are consumables and cost half.
function isConsumable(name, category) {
  return ['Potions & Oils', 'Scrolls'].includes(standardCategory(category)) ||
    /\b(potion|elixir|philter|oil of|scroll|ammunition|arrows?|bolts?|bullets?|needles)\b/i.test(String(name || ''));
}

function rarityFromPrice(priceCp, consumable) {
  const gp = priceCp / 100;
  return RARITIES.find(rarity => MAGIC_ITEM_PRICE_GP[rarity] * (consumable ? 0.5 : 1) === gp) ||
    RARITIES.find(rarity => MAGIC_ITEM_PRICE_GP[rarity] === gp || MAGIC_ITEM_PRICE_GP[rarity] / 2 === gp) || null;
}

// The 2024 price for a rarity, in cp (consumables cost half), or null.
function rarityPriceCp(rarity, consumable) {
  return MAGIC_ITEM_PRICE_GP[rarity] ? Math.round(MAGIC_ITEM_PRICE_GP[rarity] * (consumable ? 0.5 : 1) * 100) : null;
}

// Where an item of this rarity comes from unless a DM says otherwise.
function defaultSupply(rarity) {
  if (!rarity) return 'always';
  return rarity === 'Rare' || ADVENTURE_ONLY_RARITIES.includes(rarity) ? 'adventure' : 'random';
}

// What the catalog row should be: { rarity, priceCp (null = keep), supply,
// source }. row: a catalog row. A homebrew item's own rarity and price are kept.
function classifyCatalogItem(row, magicCatalog = getMagicItemCatalog()) {
  const consumable = isConsumable(row.name, row.category);
  const level = scrollLevel(row.name);
  if (level !== null) {
    // Scroll prices follow the spellcasting-services table; only the rarity is set.
    const rarity = SCROLL_RARITY[level];
    return { rarity, priceCp: null, supply: defaultSupply(rarity), source: 'spell level' };
  }
  const match = matchMagicItem(row.name, magicCatalog);
  let rarity = match ? ((match.variant && match.variant.rarity) || match.item.rarity) : null;
  let source = 'magic item list';
  if (!RARITIES.includes(rarity) && rarity !== 'Artifact') {
    if (row.rarity) return { rarity: row.rarity, priceCp: null, supply: defaultSupply(row.rarity), source: "a DM's choice" };
    rarity = row.supply === 'random' || match ? rarityFromPrice(row.base_price_cp, consumable) : null;
    source = rarity ? 'price' : 'mundane';
  }
  if (!rarity) return { rarity: '', priceCp: null, supply: 'always', source };
  return { rarity, priceCp: rarityPriceCp(rarity, consumable), supply: defaultSupply(rarity), source };
}

// The changes a review would make, row by row (only rows with a change).
// Each: { id, name, source, changes: { rarity?, base_price_cp?, supply? }, current }.
function reviewCatalog(rows, magicCatalog = getMagicItemCatalog()) {
  const result = [];
  for (const row of rows) {
    const proposal = classifyCatalogItem(row, magicCatalog);
    const changes = {};
    if ((row.rarity || '') !== proposal.rarity) changes.rarity = proposal.rarity;
    if (proposal.priceCp !== null && proposal.priceCp !== row.base_price_cp) changes.base_price_cp = proposal.priceCp;
    // Supply is only proposed for magic items never reviewed (no rarity yet) or
    // rarities that must stay out of the shop; a DM's own choice is kept.
    const mustLeaveShop = ADVENTURE_ONLY_RARITIES.includes(proposal.rarity) && SHELF_SUPPLIES.includes(row.supply);
    const neverReviewed = !row.rarity && proposal.rarity && ['always', 'random'].includes(row.supply);
    if ((neverReviewed || mustLeaveShop) && proposal.supply !== row.supply) changes.supply = proposal.supply;
    if (Object.keys(changes).length) {
      result.push({
        id: row.id,
        name: row.name,
        source: proposal.source,
        changes,
        current: { rarity: row.rarity || '', base_price_cp: row.base_price_cp, supply: row.supply }
      });
    }
  }
  return result;
}

// Who may attune, from the form ('' | 'any' | ['Cleric', …] | 'Cleric, Druid')
// → what the catalog keeps: '' | 'any' | 'Cleric, Druid'.
function validateAttunement(value) {
  if (!value || value === 'none') return '';
  if (value === 'any') return 'any';
  const wanted = (Array.isArray(value) ? value : String(value).split(',')).map(name => String(name).trim()).filter(Boolean);
  if (!wanted.length) throw new Error('Choose which classes can attune to it.');
  if (wanted.some(name => !CLASS_NAMES.includes(name))) throw new Error('Unknown class in the attunement.');
  return CLASS_NAMES.filter(name => wanted.includes(name)).join(', ');
}

// "Cleric, Druid, Wizard" → "Requires attunement by a Cleric, Druid or Wizard".
function describeAttunement(attunement) {
  if (!attunement) return '';
  if (attunement === 'any') return 'Requires attunement';
  return `Requires attunement by a ${attunement.replace(/, ([^,]*)$/, ' or $1')}`;
}

// Checks a DM's own rarity and supply for a catalog item.
function validateShopFields({ rarity, supply }) {
  const cleanRarity = rarity === undefined || rarity === null ? '' : String(rarity);
  if (cleanRarity && !RARITIES.includes(cleanRarity)) throw new Error(`Rarity must be one of: ${RARITIES.join(', ')} (or none for mundane gear).`);
  const cleanSupply = supply ? String(supply) : defaultSupply(cleanRarity);
  if (!Object.hasOwn(SUPPLY, cleanSupply)) throw new Error('Choose how players get it.');
  if (SHELF_SUPPLIES.includes(cleanSupply) && ADVENTURE_ONLY_RARITIES.includes(cleanRarity)) {
    throw new Error(`${cleanRarity} items are given out in adventures only: choose "Adventures only" or "One of a kind".`);
  }
  if (cleanSupply === 'random' && !cleanRarity) throw new Error('A random magic item needs a rarity: Common, Uncommon or Rare.');
  return { rarity: cleanRarity, supply: cleanSupply };
}

module.exports = {
  SHOP_RARITIES: RARITIES,
  CATALOG_SUPPLY: SUPPLY,
  SHELF_SUPPLIES,
  RANDOM_FROM_LEVEL,
  CATALOG_CATEGORIES: CATEGORIES,
  standardCategory,
  rarityPriceCp,
  validateAttunement,
  describeAttunement,
  ADVENTURE_ONLY_RARITIES,
  classifyCatalogItem,
  reviewCatalog,
  validateShopFields,
  isConsumable
};

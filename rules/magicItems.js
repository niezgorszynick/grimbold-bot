// rules/magicItems.js — The magic item catalog from rules/content/magic_items.md
// (rarity and its variants, attunement, charges and price), the magic items a
// character owns (sheetData.magicItems), and the effects of the items with
// simple always-on numbers: ability scores, AC, saving throws and spell bonuses.
//
// An item can be edited on the sheet, which makes it custom (entry.custom, see
// customizeMagicItem): its own name, text, rarity and attunement, the same
// stats a custom item in the equipment has (rules/itemMechanics.js), and
// either still doing what the original does or not.

const { loadContent } = require('./content');
const { ALL_CLASSES } = require('./classes');
const { ARMOR } = require('./armor');

const CLASS_NAMES = Object.keys(ALL_CLASSES);
const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const RARITIES = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact'];
// Magic Item Price by rarity (Dungeon Master's Guide 2024), in GP. Potions,
// scrolls and ammunition are consumables and cost half.
const PRICE_GP = { Common: 100, Uncommon: 400, Rare: 4000, 'Very Rare': 40000, Legendary: 200000 };
const ATTUNEMENT_LIMIT = 3;

// Artificers attune to more items: 4 at level 10 (Magic Item Adept), 5 at 14
// (Advanced Artifice), 6 at 18 (Magic Item Master). character.classes: [{ className, level }].
function attunementLimit(character) {
  const artificer = ((character && character.classes) || []).find(row => row.className === 'Artificer');
  const level = artificer ? artificer.level : 0;
  return level >= 18 ? 6 : level >= 14 ? 5 : level >= 10 ? 4 : ATTUNEMENT_LIMIT;
}

// Items whose rarity is "Rarity Varies" (or split oddly in the source):
// [variant label, rarity, effects]. Labels follow the item's own table.
const VARIANT_TABLES = {
  'Belt of Giant Strength': [
    ['Hill', 'Rare', { setScores: { str: 21 } }], ['Frost', 'Very Rare', { setScores: { str: 23 } }],
    ['Stone', 'Very Rare', { setScores: { str: 23 } }], ['Fire', 'Very Rare', { setScores: { str: 25 } }],
    ['Cloud', 'Legendary', { setScores: { str: 27 } }], ['Storm', 'Legendary', { setScores: { str: 29 } }]
  ],
  'Potion of Giant Strength': [
    ['Hill', 'Uncommon'], ['Frost', 'Rare'], ['Stone', 'Rare'], ['Fire', 'Rare'], ['Cloud', 'Very Rare'], ['Storm', 'Legendary']
  ],
  'Potions of Healing': [['Healing', 'Common'], ['Greater', 'Uncommon'], ['Superior', 'Rare'], ['Supreme', 'Very Rare']],
  'Figurine of Wondrous Power': [
    ['Bronze Griffon', 'Rare'], ['Ebony Fly', 'Rare'], ['Golden Lions', 'Rare'], ['Ivory Goats', 'Rare'],
    ['Marble Elephant', 'Rare'], ['Obsidian Steed', 'Very Rare'], ['Onyx Dog', 'Rare'], ['Serpentine Owl', 'Rare'],
    ['Silver Raven', 'Uncommon']
  ],
  'Ioun Stone': [
    ['Absorption', 'Very Rare'], ['Agility', 'Very Rare', { raiseScores: { dex: [2, 20] } }],
    ['Awareness', 'Rare'], ['Fortitude', 'Very Rare', { raiseScores: { con: [2, 20] } }],
    ['Greater Absorption', 'Legendary'], ['Insight', 'Very Rare', { raiseScores: { wis: [2, 20] } }],
    ['Intellect', 'Very Rare', { raiseScores: { int: [2, 20] } }], ['Leadership', 'Very Rare', { raiseScores: { cha: [2, 20] } }],
    ['Mastery', 'Legendary'], ['Protection', 'Rare', { ac: 1 }], ['Regeneration', 'Legendary'], ['Reserve', 'Rare'],
    ['Strength', 'Very Rare', { raiseScores: { str: [2, 20] } }], ['Sustenance', 'Rare']
  ],
  "Quaal's Feather Token": [
    ['Anchor', 'Uncommon'], ['Bird', 'Rare'], ['Fan', 'Uncommon'], ['Swan Boat', 'Rare'], ['Tree', 'Uncommon'], ['Whip', 'Rare']
  ],
  'Instrument of the Bards': [
    ['Anstruth Harp', 'Very Rare'], ['Canaith Mandolin', 'Rare'], ['Cli Lyre', 'Rare'], ['Doss Lute', 'Uncommon'],
    ['Fochlucan Bandore', 'Uncommon'], ['Mac-Fuirmidh Cittern', 'Uncommon'], ['Ollamh Harp', 'Legendary']
  ],
  'Horn of Valhalla': [['Silver', 'Rare'], ['Brass', 'Rare'], ['Bronze', 'Very Rare'], ['Iron', 'Legendary']],
  'Spell Scroll': [
    ['Cantrip', 'Common'], ['Level 1', 'Common'], ['Level 2', 'Uncommon'], ['Level 3', 'Uncommon'], ['Level 4', 'Rare'],
    ['Level 5', 'Rare'], ['Level 6', 'Very Rare'], ['Level 7', 'Very Rare'], ['Level 8', 'Very Rare'], ['Level 9', 'Legendary']
  ]
};

// Always-on numbers, applied while the item is worn or held (and attuned, if
// it needs attunement). setScores: "your Strength is 19"; raiseScores:
// [increase, maximum]; ac / saves / checks / spellAttack / spellDc: bonuses.
// Situational effects (e.g. against ranged attacks) are left to the table.
const ITEM_EFFECTS = {
  'Amulet of Health': { setScores: { con: 19 } },
  'Gauntlets of Ogre Power': { setScores: { str: 19 } },
  'Headband of Intellect': { setScores: { int: 19 } },
  'Thunderous Greatclub': { setScores: { str: 20 } },
  'Belt of Dwarvenkind': { raiseScores: { con: [2, 20] } },
  'Axe of the Dwarvish Lords': { raiseScores: { con: [2, 20] } },
  'Cloak of Protection': { ac: 1, saves: 1 },
  'Ring of Protection': { ac: 1, saves: 1 },
  'Bracers of Defense': { ac: 2, condition: 'only while you wear no armor and use no Shield' },
  'Scarab of Protection': { ac: 1 },
  'Robe of Stars': { saves: 1 },
  'Stone of Good Luck (Luckstone)': { saves: 1, checks: 1 },
  'Luck Blade': { saves: 1 },
  'Elven Chain': { ac: 1 },
  'Dwarven Plate': { ac: 2 },
  'Efreeti Chain': { ac: 3 },
  'Demon Armor': { ac: 1 },
  'Dragon Scale Mail': { ac: 1 },
  'Glamoured Studded Leather': { ac: 1 },
  'Shield of the Cavalier': { ac: 2 },
  'Staff of Power': { ac: 2, saves: 2, spellAttack: 2 },
  'Staff of the Magi': { spellAttack: 2 },
  'Staff of the Woodlands': { spellAttack: 2 },
  'Robe of the Archmagi': { spellAttack: 2, spellDc: 2 },
  'Talisman of Pure Good': { spellAttack: 2 },
  'Talisman of Ultimate Evil': { spellAttack: 2 }
};

// Effects of "+1, +2, or +3" items, by bonus.
const PLUS_EFFECTS = {
  Armor: bonus => ({ ac: bonus }),
  Shield: bonus => ({ ac: bonus }),
  'Rod of the Pact Keeper': bonus => ({ spellAttack: bonus, spellDc: bonus, spellClasses: ['Warlock'] }),
  'Wand of the War Mage': bonus => ({ spellAttack: bonus })
};

function stripMarkdown(text) {
  return String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1');
}

// "Armor (Any Light, Medium, or Heavy), Rare (+1), Very Rare (+2)" plus the
// Rarity field "Or Legendary (+3)" → kind, base item and the rarity pieces.
function parseTypeAndRarity(typeText, rarityText) {
  const pieceStart = /,\s*(?=(?:Common|Uncommon|Rare|Very Rare|Legendary)\s*\()/;
  const [head, ...pieces] = String(typeText || '').split(pieceStart);
  const rarityField = String(rarityText || '').replace(/^Or\s+/i, '').trim();
  const kindMatch = head.match(/^([^(]+?)\s*(?:\((.*)\))?\s*$/);
  const kind = kindMatch ? kindMatch[1].trim() : head.trim();
  const baseItem = kindMatch && kindMatch[2] ? kindMatch[2].trim() : '';
  if (!pieces.length) return { kind, baseItem, rarity: rarityField, splitVariants: [] };
  const splitVariants = [...pieces, rarityField].map(piece => {
    const match = piece.match(/^(Common|Uncommon|Rare|Very Rare|Legendary)\s*\((.+)\)$/);
    return match ? { rarity: match[1], label: match[2] } : null;
  }).filter(Boolean);
  return { kind, baseItem, rarity: 'Varies', splitVariants };
}

// "Requires Attunement by a Cleric, Druid, or Paladin" → who may attune.
function parseAttunement(text) {
  const value = String(text || '').trim();
  if (!/requires attunement/i.test(value)) return { required: false, by: null, classes: [], spellcaster: false, dwarf: false };
  const by = (value.match(/\bby an? (.+)$/i) || [])[1] || null;
  const classes = by ? CLASS_NAMES.filter(name => new RegExp(`\\b${name}\\b`, 'i').test(by)) : [];
  return {
    required: true,
    by,
    classes,
    spellcaster: Boolean(by && /spellcaster/i.test(by)),
    dwarf: Boolean(by && /\bdwarf\b/i.test(by))
  };
}

// "This wand has 7 charges ... regains 1d6 + 1 expended charges daily at dawn."
function parseCharges(description) {
  const text = stripMarkdown(description);
  const max = text.match(/\b(?:has|have|with|starts with)\s+(\d+)\s+charges?\b/i);
  if (!max) return null;
  const regain = text.match(/\bregains?\s+(all|its|\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s+(?:of its\s+)?expended charges?\s+daily at (dawn|dusk)/i);
  const amount = regain ? regain[1].replace(/\s+/g, ' ').toLowerCase() : null;
  return { max: Number(max[1]), regain: amount === 'its' ? 'all' : amount, at: regain ? regain[2].toLowerCase() : null };
}

function isConsumable(kind, baseItem, name) {
  return kind === 'Potion' || kind === 'Scroll' || /ammunition/i.test(baseItem) || /^Spell Scroll$/.test(name);
}

function priceGp(rarity, consumable) {
  const price = PRICE_GP[rarity];
  if (!price) return null;
  return consumable ? price / 2 : price;
}

function variantName(baseName, label) {
  if (/^\+\d$/.test(label)) return `${baseName} ${label}`;
  if (baseName === 'Potions of Healing') return label === 'Healing' ? 'Potion of Healing' : `Potion of Healing (${label})`;
  return `${baseName} (${label})`;
}

function normalizeMagicItem(entry) {
  const fields = entry.fields || {};
  const { kind, baseItem, rarity, splitVariants } = parseTypeAndRarity(fields.type, fields.rarity);
  // "Weapon, +1, +2, or +3" → "Weapon".
  const name = entry.name.replace(/,\s*\+1, \+2, or \+3$/, '');
  const description = String(entry.description || '')
    .split('\n').filter(line => !/^!\[[^\]]*\]\([^)]*\)\s*$/.test(line.trim())).join('\n').trim();
  const consumable = isConsumable(kind, baseItem, name);
  const table = VARIANT_TABLES[name];
  let variants = [];
  if (table) {
    variants = table.map(([label, variantRarity, effects]) => ({ label, rarity: variantRarity, effects: effects || null }));
  } else if (splitVariants.length) {
    variants = splitVariants.map(variant => {
      const bonus = Number((variant.label.match(/^\+(\d)$/) || [])[1]) || 0;
      const plus = bonus && (PLUS_EFFECTS[name] || (name === 'Armor' ? PLUS_EFFECTS.Armor : null));
      return { ...variant, effects: plus ? plus(bonus) : null };
    });
  }
  variants = variants.map(variant => ({
    ...variant,
    name: variantName(name, variant.label),
    priceGp: priceGp(variant.rarity, consumable)
  }));
  // Only some figurines (the Goat of Traveling) have charges of their own.
  const charges = name === 'Figurine of Wondrous Power' ? null : parseCharges(description);
  return {
    name,
    contentName: entry.name,
    kind,
    baseItem,
    rarity: variants.length ? 'Varies' : rarity,
    variants,
    attunement: parseAttunement(fields.attunement),
    consumable,
    charges,
    source: fields.source || '',
    priceGp: variants.length ? null : priceGp(rarity, consumable),
    effects: ITEM_EFFECTS[name] || null,
    description
  };
}

let catalogCache = null;
let catalogSource = null;

// All magic items by name. Empty when magic_items.md has not been provided.
function getMagicItemCatalog() {
  const entries = loadContent('magic_items');
  if (catalogCache && catalogSource === entries) return catalogCache;
  const catalog = {};
  for (const entry of Object.values(entries)) {
    const item = normalizeMagicItem(entry);
    catalog[item.name] = item;
  }
  catalogCache = catalog;
  catalogSource = entries;
  return catalog;
}

const AMMUNITION_WORDS = /^(arrows?|bolts?|bullets?|needles?|sling bullets?|crossbow bolts?)$/i;
// Other names the shop catalog uses for an item (lower case → item name).
const NAME_ALIASES = {
  'helm of comprehend languages': 'Helm of Comprehending Languages'
};
const isArmorName = text => Object.keys(ARMOR).some(armor => armor.toLowerCase() === text.toLowerCase()) ||
  /\b(armor|mail|plate|splint|breastplate|chain shirt|padded|leather|hide)\b/i.test(text);

// Finds the catalog item (and variant) for a name as written in the shop or
// by a DM: "Cloak of Protection", "Weapon +1", "+1 Longsword", "Longsword +2",
// "Potion of Greater Healing", "Belt of Hill Giant Strength", "Mithral Splint",
// "Hide Armor of Resistance (Psychic)", ...
function matchMagicItem(rawName, catalog = getMagicItemCatalog()) {
  const name = String(rawName || '').trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  if (NAME_ALIASES[lower] && catalog[NAME_ALIASES[lower]]) return { item: catalog[NAME_ALIASES[lower]], variant: null };
  for (const item of Object.values(catalog)) {
    if (item.name.toLowerCase() === lower || item.contentName.toLowerCase() === lower) {
      return { item, variant: null };
    }
    const variant = item.variants.find(entry => entry.name.toLowerCase() === lower);
    if (variant) return { item, variant };
  }
  const byLabel = (itemName, label) => {
    const item = catalog[itemName];
    const variant = item && item.variants.find(entry => entry.label.toLowerCase() === String(label).toLowerCase());
    return variant ? { item, variant } : null;
  };
  // "Frost Brand (Longsword)": the item, with its base weapon or armor named.
  const named = name.match(/^(.+?)\s*\(([^)]+)\)$/);
  if (named) {
    const base = matchMagicItem(named[1], catalog);
    if (base) return base;
  }
  const healing = lower.match(/^potion of (greater|superior|supreme) healing$/);
  if (healing) return byLabel('Potions of Healing', healing[1]);
  const giant = lower.match(/^(belt|potion) of (hill|frost|stone|fire|cloud|storm) giant strength$/);
  if (giant) return byLabel(giant[1] === 'belt' ? 'Belt of Giant Strength' : 'Potion of Giant Strength', giant[2]);
  // "Mithral Splint", "Adamantine Chain Mail" → Mithral / Adamantine Armor.
  const metal = name.match(/^(mithral|adamantine)\s+(.+)$/i);
  if (metal && isArmorName(metal[2])) {
    const item = catalog[`${metal[1][0].toUpperCase()}${metal[1].slice(1).toLowerCase()} Armor`];
    if (item) return { item, variant: null };
  }
  // "Hide Armor of Resistance (Psychic)" → Armor of Resistance.
  const kindOf = name.match(/^(.+?) of (resistance|vulnerability|invulnerability|gleaming)\b/i);
  if (kindOf && isArmorName(kindOf[1])) {
    const item = catalog[`Armor of ${kindOf[2][0].toUpperCase()}${kindOf[2].slice(1).toLowerCase()}`];
    if (item) return { item, variant: null };
  }
  const plus = name.match(/^\+([123])\s+(.+)$/) || name.match(/^(.+?),?\s+\+([123])$/);
  if (plus) {
    const [bonus, base] = /^\+/.test(name) ? [plus[1], plus[2]] : [plus[2], plus[1]];
    const direct = byLabel(base, `+${bonus}`);
    if (direct) return direct;
    const baseLower = base.toLowerCase();
    if (baseLower === 'shield') return byLabel('Shield', `+${bonus}`);
    if (Object.keys(ARMOR).some(armor => armor.toLowerCase() === baseLower) || /\barmor\b/.test(baseLower)) {
      return byLabel('Armor', `+${bonus}`);
    }
    if (AMMUNITION_WORDS.test(base)) return byLabel('Ammunition', `+${bonus}`);
    return byLabel('Weapon', `+${bonus}`);
  }
  return null;
}

// ─── A character's magic items ──────────────────────────────────────────────

function readMagicItems(sheetData) {
  const list = (sheetData || {}).magicItems;
  return Array.isArray(list) ? list.filter(entry => entry && typeof entry === 'object' && entry.uid && entry.name) : [];
}

// The item in the rules an entry is, or was before it was edited.
function rulesItemOf(entry, catalog = getMagicItemCatalog()) {
  const item = catalog[entry.name] || null;
  const variant = item && entry.variant ? item.variants.find(v => v.label === entry.variant) || null : null;
  return { item, variant };
}

// The item as this character has it: the rules' one, or with its own name,
// text, rarity and attunement once edited. An edited item that no longer does
// what the original did keeps only its kind.
function itemOf(entry, catalog = getMagicItemCatalog()) {
  const original = rulesItemOf(entry, catalog);
  const custom = entry.custom;
  if (!custom) return original;
  const base = original.item || { kind: '', baseItem: '', consumable: false, charges: null, effects: null, attunement: parseAttunement('') };
  const keeps = Boolean(original.item) && custom.originalEffects !== false;
  return {
    item: {
      ...base,
      name: keeps ? base.name : custom.name,
      description: custom.description ?? variantDescription(base.description, original.variant && original.variant.name),
      rarity: custom.rarity || (original.variant ? original.variant.rarity : base.rarity) || '',
      attunement: custom.attunement === 'original' ? base.attunement
        // By certain classes, as the Master Catalog has it ("Cleric, Druid").
        : parseAttunement(custom.attunement === 'classes' ? `Requires Attunement by a ${String(custom.classes).replace(/, ([^,]*)$/, ' or $1')}`
          : custom.attunement === 'any' ? 'Requires Attunement' : ''),
      // Charges of its own (counted on the Resources card) take the place of the original's.
      charges: keeps && !entry.charges ? base.charges : null,
      effects: keeps ? (original.variant && original.variant.effects) || base.effects : null,
      variants: []
    },
    variant: null
  };
}

// Whether an edited item still does what the original does (always so for the rest).
const keepsOriginal = entry => !entry.custom || entry.custom.originalEffects !== false;

// The rules name: "Weapon +1", "Potion of Healing (Greater)".
function catalogName(entry, catalog) {
  const { item, variant } = rulesItemOf(entry, catalog);
  return variant ? variant.name : (item ? item.name : entry.name);
}

// The item's real name: the shop's own name when it had one ("+1 Morningstar"),
// or the one it was given when it was edited.
function realName(entry, catalog) {
  return (entry.custom && entry.custom.name) || entry.label || catalogName(entry, catalog);
}

// What the sheet shows: the player's nickname ("Ambassador") when it has one.
// Nicknames never change what the item is.
function displayName(entry, catalog) {
  return entry.nickname || realName(entry, catalog);
}

function effectsOf(entry, catalog) {
  const { item, variant } = itemOf(entry, catalog);
  if (!item) return null;
  return (variant && variant.effects) || item.effects || null;
}

// Whether the item's effects apply: worn/held, and attuned when required.
function isActive(entry, catalog) {
  const { item } = itemOf(entry, catalog);
  if (!item || !entry.equipped) return false;
  return !item.attunement.required || Boolean(entry.attuned);
}

// Everything other rules need to know about one owned item.
function magicItemEntryInfo(entry, catalog = getMagicItemCatalog()) {
  const { item, variant } = itemOf(entry, catalog);
  return {
    item, variant, effects: effectsOf(entry, catalog), active: isActive(entry, catalog),
    // What it was before it was edited (the same as item and variant for the rest).
    original: rulesItemOf(entry, catalog), keepsOriginal: keepsOriginal(entry),
    name: displayName(entry, catalog), realName: realName(entry, catalog), nickname: entry.nickname || null
  };
}

// ─── Edited magic items ─────────────────────────────────────────────────────

const STAT_KEYS = ['weapon', 'armor', 'bonuses', 'properties', 'charges', 'spells'];
const hasStats = entry => STAT_KEYS.some(key => (Array.isArray(entry[key]) ? entry[key].length > 0 : Boolean(entry[key])));

// Every item with custom stats, as equipment rows: the equipment itself, and
// the edited magic items, whose bonuses and spells work only while they are
// worn or held (and attuned, if they need it). For itemBonuses, itemProperties
// and itemSpells.
function customItemRows(sheetData, catalog = getMagicItemCatalog()) {
  const inventory = Array.isArray((sheetData || {}).inventory) ? sheetData.inventory : [];
  return [
    ...inventory.filter(row => row && row.name),
    ...readMagicItems(sheetData).filter(entry => entry.custom && hasStats(entry)).map(entry => {
      const active = isActive(entry, catalog);
      return { ...entry, name: realName(entry, catalog), bonusesActive: active, spellsActive: active || itemOf(entry, catalog).item.consumable };
    })
  ];
}

// request: { name, description, rarity, attunement: 'none' | 'any' | 'original',
// originalEffects }, each optional: what isn't given stays as it is. The entry
// becomes custom. The original's text is not copied, only a different one.
function customizeMagicItem(entry, request = {}, catalog = getMagicItemCatalog()) {
  const { item, variant } = rulesItemOf(entry, catalog);
  const old = entry.custom || { name: realName(entry, catalog), description: null, rarity: null, attunement: item ? 'original' : 'none', originalEffects: Boolean(item) };
  const custom = { ...old };
  if (request.name !== undefined) {
    custom.name = String(request.name || '').replace(/\s+/g, ' ').trim();
    if (!custom.name) throw new Error('Give the item a name.');
    if (custom.name.length > 100) throw new Error('Item name must be at most 100 characters.');
  }
  if (request.description !== undefined) {
    const text = String(request.description || '').replace(/\r\n/g, '\n').trim();
    if (text.length > 8000) throw new Error('Description must be at most 8000 characters.');
    const original = item ? variantDescription(item.description, variant && variant.name).trim() : null;
    custom.description = text === original ? null : text;
  }
  if (request.rarity !== undefined) {
    if (request.rarity && !RARITIES.includes(request.rarity)) throw new Error(`Rarity must be one of: ${RARITIES.join(', ')}.`);
    const original = variant ? variant.rarity : item && item.rarity;
    custom.rarity = request.rarity && request.rarity !== original ? request.rarity : null;
  }
  if (request.attunement !== undefined) {
    if (!['none', 'any', 'original'].includes(request.attunement) && !(request.attunement === 'classes' && custom.classes)) throw new Error('Choose whether the item requires attunement.');
    custom.attunement = request.attunement === 'original' && !item ? 'none' : request.attunement;
  }
  if (request.originalEffects !== undefined) custom.originalEffects = Boolean(item) && request.originalEffects !== false && request.originalEffects !== 'false';
  const next = { ...entry, custom };
  // No attunement needed any more: it doesn't take up a place.
  if (!itemOf(next, catalog).item.attunement.required) next.attuned = false;
  return next;
}

// The item as the rules have it again: its edits and custom stats are gone.
function restoreMagicItem(entry, catalog = getMagicItemCatalog()) {
  const { item } = rulesItemOf(entry, catalog);
  if (!item) throw new Error(`${displayName(entry, catalog)} is not in the magic item list, so there is nothing to go back to.`);
  const next = { ...entry };
  for (const key of ['custom', ...STAT_KEYS]) delete next[key];
  if (!item.attunement.required) next.attuned = false;
  return next;
}

function newUid() {
  return `mi_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// request: { name, variant, quantity, source }. Consumables stack.
function grantMagicItem(sheetData, request, catalog = getMagicItemCatalog()) {
  const body = request || {};
  const match = matchMagicItem(body.name, catalog);
  if (!match) throw new Error(`Unknown magic item "${body.name}".`);
  const { item } = match;
  let variant = match.variant;
  if (!variant && body.variant) {
    variant = item.variants.find(entry => entry.label.toLowerCase() === String(body.variant).toLowerCase()) || null;
    if (!variant) throw new Error(`${item.name} has no "${body.variant}" variant.`);
  }
  if (!variant && item.variants.length) {
    throw new Error(`Choose which ${item.name}: ${item.variants.map(entry => entry.label).join(', ')}.`);
  }
  const quantity = body.quantity === undefined ? 1 : Number(body.quantity);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 999) throw new Error('Invalid quantity.');
  // Keep a more specific name than the rules one, e.g. "+1 Morningstar".
  const rulesName = variant ? variant.name : item.name;
  const given = String(body.name).trim();
  const label = given.toLowerCase() === rulesName.toLowerCase() || given.toLowerCase() === item.name.toLowerCase() ? null : given;
  if (!item.consumable && quantity > 1) {
    const list = [...readMagicItems(sheetData)];
    for (let i = 0; i < quantity; i += 1) list.push(newEntry(item, variant, 1, body.source, label));
    return list;
  }
  const list = readMagicItems(sheetData).map(entry => ({ ...entry }));
  const stack = item.consumable && list.find(entry => entry.name === item.name &&
    (entry.variant || null) === (variant ? variant.label : null) && (entry.label || null) === label && !entry.nickname && !entry.custom && !entry.dmPrice);
  if (stack) stack.quantity = (stack.quantity || 1) + quantity;
  else list.push(newEntry(item, variant, quantity, body.source, label));
  return list;
}

function newEntry(item, variant, quantity, source, label = null) {
  return {
    uid: newUid(),
    name: item.name,
    variant: variant ? variant.label : null,
    label,
    quantity,
    equipped: false,
    attuned: false,
    chargesUsed: 0,
    source: ['shop', 'dm', 'loot', 'creation', 'player'].includes(source) ? source : 'dm'
  };
}

function findEntry(list, uid) {
  const entry = list.find(item => item.uid === uid);
  if (!entry) throw new Error('This character does not have that magic item.');
  return entry;
}

// character: { classes, species, sheetData } (+ spellcaster: boolean).
function attunementIneligibility(item, character) {
  const rule = item.attunement;
  if (!rule.required) return `${item.name} does not require attunement.`;
  const classNames = (character.classes || []).map(row => row.className);
  if (rule.classes.length && !rule.classes.some(name => classNames.includes(name))) {
    return `Only a ${rule.classes.join(', ').replace(/, ([^,]*)$/, ' or $1')} can attune to ${item.name}.`;
  }
  if (rule.spellcaster && !character.spellcaster) return `Only a spellcaster can attune to ${item.name}.`;
  if (rule.dwarf) {
    const isDwarf = /dwarf/i.test(String(character.species || ''));
    const hasBelt = readMagicItems(character.sheetData).some(entry => entry.name === 'Belt of Dwarvenkind' && entry.attuned);
    if (!isDwarf && !hasBelt) return `Only a Dwarf or a creature attuned to a Belt of Dwarvenkind can attune to ${item.name}.`;
  }
  return null;
}

// action: equip | unequip | attune | unattune | useCharges | restoreCharges | consume | remove
function changeMagicItem(character, action, params = {}, catalog = getMagicItemCatalog()) {
  const sheetData = character.sheetData || {};
  const list = readMagicItems(sheetData).map(entry => ({ ...entry }));
  const entry = findEntry(list, params.uid);
  const { item } = itemOf(entry, catalog);
  const name = displayName(entry, catalog);
  const events = [];

  if (action === 'equip' || action === 'unequip') {
    entry.equipped = action === 'equip';
  } else if (action === 'attune') {
    if (!item) throw new Error(`${name} is not in the magic item list.`);
    if (entry.attuned) throw new Error(`You are already attuned to ${name}.`);
    const reason = attunementIneligibility(item, character);
    if (reason) throw new Error(reason);
    const attuned = list.filter(other => other.attuned).length;
    const limit = attunementLimit(character);
    if (attuned >= limit) {
      throw new Error(`You can be attuned to no more than ${limit} magic items at a time. End an attunement first.`);
    }
    entry.attuned = true;
    entry.equipped = true;
  } else if (action === 'unattune') {
    entry.attuned = false;
  } else if (action === 'useCharges') {
    if (!item || !item.charges) throw new Error(`${name} has no charges.`);
    const count = params.count === undefined ? 1 : Number(params.count);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Invalid number of charges.');
    if (item.attunement.required && !entry.attuned) throw new Error(`Attune to ${name} before using its charges.`);
    const left = item.charges.max - (entry.chargesUsed || 0);
    if (count > left) throw new Error(`${name} has only ${left} charge${left === 1 ? '' : 's'} left.`);
    entry.chargesUsed = (entry.chargesUsed || 0) + count;
    if (entry.chargesUsed === item.charges.max) events.push('lastCharge');
  } else if (action === 'restoreCharges') {
    if (!item || !item.charges) throw new Error(`${name} has no charges.`);
    const count = params.count === undefined ? item.charges.max : Number(params.count);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Invalid number of charges.');
    entry.chargesUsed = Math.max(0, (entry.chargesUsed || 0) - count);
  } else if (action === 'consume') {
    entry.quantity = (entry.quantity || 1) - 1;
    events.push('consumed');
  } else if (action === 'remove') {
    entry.quantity = 0;
  } else {
    throw new Error('Unknown magic item action.');
  }
  return { magicItems: list.filter(other => (other.quantity ?? 1) > 0), events, name };
}

// Potions of Healing by catalog name: the Hit Points they restore.
const HEALING_POTIONS = {
  'Potion of Healing': '2d4 + 2',
  'Potion of Healing (Greater)': '4d4 + 4',
  'Potion of Healing (Superior)': '8d4 + 8',
  'Potion of Healing (Supreme)': '10d4 + 20'
};
// Campaign rule: taking a whole Action to drink or give the potion heals the
// maximum; a Bonus Action rolls the dice.
const POTION_MODES = { action: 'Action', bonus: 'Bonus Action' };

function potionHealing(entry, catalog = getMagicItemCatalog()) {
  if (!keepsOriginal(entry)) return null;
  return HEALING_POTIONS[catalogName(entry, catalog)] || null;
}

// A table listing every variant ("| Potion of Healing (greater) | 4d4 + 4 |
// Uncommon |") keeps only the header and the row of the variant owned. Tables
// without that variant's row stay whole.
function variantDescription(description, variantName) {
  if (!variantName) return description;
  const wanted = variantName.toLowerCase();
  const firstCell = line => line.trim().replace(/^\|/, '').split('|')[0].trim().toLowerCase();
  const lines = String(description || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim().startsWith('|')) { out.push(lines[i]); i += 1; continue; }
    let end = i;
    while (end < lines.length && lines[end].trim().startsWith('|')) end += 1;
    const table = lines.slice(i, end);
    const [header, divider, ...rows] = table;
    const isDivider = /^\|?\s*:?-{2,}/.test(String(divider || '').trim());
    const matching = isDivider ? rows.filter(row => firstCell(row).split(/\s+or\s+/).includes(wanted)) : [];
    out.push(...(matching.length ? [header, divider, ...matching] : table));
    i = end;
  }
  return out.join('\n');
}

function rollDice(expression, rng = Math.random) {
  const match = String(expression).match(/^(\d+)d(\d+)(?:\s*([+-])\s*(\d+))?$/);
  if (!match) return Number(expression) || 0;
  let total = 0;
  for (let i = 0; i < Number(match[1]); i += 1) total += 1 + Math.floor(rng() * Number(match[2]));
  if (match[3]) total += (match[3] === '+' ? 1 : -1) * Number(match[4]);
  return total;
}

// "Regains ... daily at dawn" happens with the Long Rest.
function regainChargesOnLongRest(sheetData, { rng = Math.random, catalog = getMagicItemCatalog() } = {}) {
  const regained = [];
  const magicItems = readMagicItems(sheetData).map(entry => {
    const { item } = itemOf(entry, catalog);
    if (!item || !item.charges || !item.charges.regain || !entry.chargesUsed) return entry;
    const amount = item.charges.regain === 'all' ? entry.chargesUsed : Math.max(0, rollDice(item.charges.regain, rng));
    const restored = Math.min(entry.chargesUsed, amount);
    regained.push({ uid: entry.uid, name: displayName(entry, catalog), restored, roll: item.charges.regain });
    return { ...entry, chargesUsed: entry.chargesUsed - restored };
  });
  return { magicItems, regained };
}

function baseScore(sheetData, ability) {
  const value = ((sheetData || {}).abilities || {})[ability];
  const score = value && typeof value === 'object' ? (value.score ?? value.total) : value;
  return Number.isInteger(score) ? score : 10;
}

// Ability scores, AC and other bonuses from active magic items.
function magicItemEffects(sheetData, catalog = getMagicItemCatalog()) {
  const scores = Object.fromEntries(ABILITIES.map(ability => [ability, baseScore(sheetData, ability)]));
  const changes = {};
  const totals = { ac: 0, saves: 0, checks: 0, spellAttack: 0, spellDc: 0 };
  const classBonuses = {};
  const notes = [];
  const active = readMagicItems(sheetData).filter(entry => isActive(entry, catalog));
  const effectsList = active.map(entry => ({ entry, effects: effectsOf(entry, catalog), name: displayName(entry, catalog) }))
    .filter(row => row.effects);

  for (const { effects, name } of effectsList) {
    for (const [ability, [increase, max]] of Object.entries(effects.raiseScores || {})) {
      const next = Math.max(scores[ability], Math.min(max, scores[ability] + increase));
      if (next !== scores[ability]) changes[ability] = { from: changes[ability] ? changes[ability].from : scores[ability], to: next, items: [...((changes[ability] || {}).items || []), name] };
      scores[ability] = next;
    }
  }
  for (const { effects, name } of effectsList) {
    for (const [ability, value] of Object.entries(effects.setScores || {})) {
      if (value > scores[ability]) {
        changes[ability] = { from: changes[ability] ? changes[ability].from : scores[ability], to: value, items: [name] };
        scores[ability] = value;
      }
    }
    if (effects.spellClasses) {
      for (const className of effects.spellClasses) {
        const bonus = classBonuses[className] || { spellAttack: 0, spellDc: 0 };
        bonus.spellAttack += effects.spellAttack || 0;
        bonus.spellDc += effects.spellDc || 0;
        classBonuses[className] = bonus;
      }
    } else {
      totals.spellAttack += effects.spellAttack || 0;
      totals.spellDc += effects.spellDc || 0;
    }
    totals.ac += effects.ac || 0;
    totals.saves += effects.saves || 0;
    totals.checks += effects.checks || 0;
    if (effects.condition) notes.push(`${name}: ${effects.condition}.`);
  }
  // Custom items' score bonuses (rules/itemBonuses.js): raised by so much (to
  // 30 at most), or set unless already higher.
  const custom = require('./itemBonuses').itemBonusTotals(sheetData);
  for (const ability of ABILITIES) {
    const raised = Math.min(30, scores[ability] + (custom.scoreBonus[ability] || 0));
    const next = Math.max(raised, custom.scoreSet[ability] || 0);
    if (next !== scores[ability]) {
      changes[ability] = { from: changes[ability] ? changes[ability].from : scores[ability], to: next, items: [...((changes[ability] || {}).items || []), ...custom.scoreItems[ability]] };
      scores[ability] = next;
    }
  }
  return { scores, changes, ...totals, classBonuses, notes };
}

function effectiveAbilityScore(sheetData, ability) {
  return magicItemEffects(sheetData).scores[ability];
}

module.exports = {
  MAGIC_ITEM_RARITIES: RARITIES,
  MAGIC_ITEM_PRICE_GP: PRICE_GP,
  ATTUNEMENT_LIMIT,
  attunementLimit,
  normalizeMagicItem,
  getMagicItemCatalog,
  matchMagicItem,
  readMagicItems,
  newMagicItemUid: newUid,
  magicItemDisplayName: displayName,
  magicItemRealName: realName,
  magicItemCatalogName: catalogName,
  magicItemEntryInfo,
  customItemRows,
  customizeMagicItem,
  restoreMagicItem,
  grantMagicItem,
  attunementIneligibility,
  changeMagicItem,
  regainChargesOnLongRest,
  magicItemEffects,
  effectiveAbilityScore,
  POTION_MODES,
  potionHealing,
  variantDescription,
  rollDice
};

// rules/itemProperties.js — Custom properties on inventory items: what an
// item does that the rules engine doesn't know, written out by hand. A Sylvan
// Talon set in a Rapier: "While this weapon is on your person, you understand
// the nonwritten communication of all Fey" (always on), and "Secret Message:
// cast Message, once per dawn" (a use that comes back).
//
// Stored on the inventory row: properties: [{ id, name, text, uses, roll }]
//   id:   a short random key, so its uses are tracked whatever the item's place
//   uses: null (always on) | { max: 1…20, recovery: 'dawn' | 'long' | 'short' | 'never' }
//         'never': used up for good (a jar of pickles). Or { dice: '1d6', max,
//         recovery }: max is null until the player rolls the dice, before the
//         first use (db/itemUses.js)
// A property with uses is a resource on the Resources card too (key
// 'itemProp:<id>', counted in the vitals' resourcesUsed): a Long Rest counts as
// the dawn, as for magic item charges.
//   roll: what it rolls, if anything (an attack, a save DC, damage or healing
//         dice: rules/itemSpells.js validatePropertyRoll), or null

'use strict';

const crypto = require('crypto');
const { validatePropertyRoll } = require('./itemSpells');

const RECOVERY = { dawn: 'at dawn', long: 'on a Long Rest', short: 'on a Short or Long Rest', never: null };
const USES_DICE = /^\d{1,2}d(4|6|8|10|12|20)([+-]\d{1,2})?$/;
const MAX_ROLLED_USES = 50;
// More than this many uses are counted with a number, not a box each.
const MAX_BOXES = 20;
const MAX_PROPERTIES = 8;
const MAX_NAME = 60;
const MAX_TEXT = 1000;

const clean = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, max);

// "d6", "1D6 + 1" → "1d6", "1d6+1", or throws.
function validateUsesDice(value) {
  const dice = String(value).replace(/\s+/g, '').toLowerCase().replace(/^d/, '1d');
  if (!USES_DICE.test(dice)) throw new Error('Uses must be a number, or dice like 1d6 or 2d4+1.');
  const [, count, sides, bonus] = dice.match(/^(\d+)d(\d+)([+-]\d+)?$/);
  const most = Number(count) * Number(sides) + Number(bonus || 0);
  if (!Number(count) || most < 1 || most > MAX_ROLLED_USES) throw new Error(`Dice for uses can give from 1 to ${MAX_ROLLED_USES}.`);
  return dice;
}

// [{ name, text, uses }] from the sheet → the stored list, or throws.
// previous: the item's properties until now; a number of uses already rolled
// stays, unless the dice change (what the sheet sends for it doesn't count).
function validateItemProperties(list, previous = []) {
  if (!Array.isArray(list)) throw new Error('Properties must be a list.');
  if (list.length > MAX_PROPERTIES) throw new Error(`An item can have ${MAX_PROPERTIES} properties at most.`);
  return list.map(entry => {
    const name = clean(entry && entry.name, MAX_NAME);
    const text = clean(entry && entry.text, MAX_TEXT);
    if (!name && !text && !(entry && entry.roll)) throw new Error('A property needs a name or a description.');
    let uses = null;
    if (entry && entry.uses && entry.uses.dice) {
      const dice = validateUsesDice(entry.uses.dice);
      const old = (previous || []).find(property => property && property.id === entry.id && property.uses && property.uses.dice === dice);
      uses = { dice, max: old ? old.uses.max || null : null, recovery: Object.hasOwn(RECOVERY, entry.uses.recovery) ? entry.uses.recovery : 'never' };
    } else if (entry && entry.uses && Number(entry.uses.max) > 0) {
      const max = Number(entry.uses.max);
      if (!Number.isInteger(max) || max > 20) throw new Error('Uses must be a whole number from 1 to 20.');
      const recovery = Object.hasOwn(RECOVERY, entry.uses.recovery) ? entry.uses.recovery : 'dawn';
      uses = { max, recovery };
    }
    const id = /^[a-f0-9]{8,16}$/.test(String(entry && entry.id || '')) ? entry.id : crypto.randomBytes(5).toString('hex');
    const roll = validatePropertyRoll(entry && entry.roll);
    return { id, name: name || 'Property', text, uses, ...(roll ? { roll } : {}) };
  });
}

// "1 use, back at dawn", "3 uses, then used up", "1d6 uses (roll before the first use), then used up".
function describeUses(uses) {
  if (!uses) return '';
  const count = uses.max ? `${uses.max} use${uses.max === 1 ? '' : 's'}` : `${uses.dice} uses (roll before the first use)`;
  return `${count}, ${uses.recovery === 'never' ? 'then used up' : `back ${RECOVERY[uses.recovery] || RECOVERY.dawn}`}`;
}

// The dice for its uses still have to be rolled.
const needsUsesRoll = property => Boolean(property && property.uses && property.uses.dice && !property.uses.max);

// Nothing left of an item that is only its uses: each property used up for
// good, and no other stats (a sword whose one blessing is spent is still a sword).
function isUsedUp(row, used = {}) {
  const properties = (row && row.properties) || [];
  return properties.length > 0 && !row.weapon && !row.armor && !row.charges && !(row.spells || []).length && !(row.bonuses || []).length &&
    properties.every(property => property.uses && property.uses.recovery === 'never' && !needsUsesRoll(property) &&
      (Number(used[`itemProp:${property.id}`]) || 0) >= property.uses.max);
}

// The next one of a stack, untouched: its uses are not rolled yet, and its
// properties have ids of their own, so they are counted apart.
function withFreshUses(row) {
  if (!Array.isArray(row.properties)) return row;
  return {
    ...row,
    properties: row.properties.map(property => ({
      ...property, id: crypto.randomBytes(5).toString('hex'),
      ...(property.uses && property.uses.dice ? { uses: { ...property.uses, max: null } } : {})
    }))
  };
}

const itemLabel = row => row.nickname || row.name;

// The properties with uses, as resources for the Resources card.
function itemPropertyResources(sheetData) {
  const rows = require('./magicItems').customItemRows(sheetData);
  const resources = [];
  for (const row of rows) {
    if (!row || !Array.isArray(row.properties)) continue;
    for (const property of row.properties) {
      if (!property || !property.id || !property.uses || !(property.uses.max > 0)) continue;
      resources.push({
        key: `itemProp:${property.id}`,
        name: `${property.name} (${itemLabel(row)})`,
        max: property.uses.max,
        // Dawn and a Long Rest both come with the Long Rest; Short: either rest.
        recovery: ['short', 'never'].includes(property.uses.recovery) ? property.uses.recovery : 'long',
        ...(property.uses.max > MAX_BOXES ? { pool: true } : {}),
        // The card's own button (public/character-vitals.js) heals with it.
        ...(property.roll && property.roll.healing ? { itemHealing: { propertyId: property.id, dice: property.roll.healing } } : {}),
        text: [property.text, `${describeUses(property.uses)}.`].filter(Boolean).join(' '),
        item: true
      });
    }
  }
  return resources;
}

module.exports = { ITEM_PROPERTY_RECOVERY: RECOVERY, validateItemProperties, describeItemPropertyUses: describeUses, needsUsesRoll, isItemUsedUp: isUsedUp, withFreshUses, itemPropertyResources };

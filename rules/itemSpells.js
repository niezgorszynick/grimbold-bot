// rules/itemSpells.js — Spells, charges and rolls on equipment items, for
// homebrew items the rules engine doesn't know ("Wand of Embers: 7 charges,
// Burning Hands for 1, Fireball for 3; DC 15").
//
// Stored on the inventory row:
//   uid:     a short random key for the item (its charges and spell sources)
//   charges: { max: 1…50, recovery: 'dawn' | 'long' | 'short' } | absent
//   spells:  [{ id, name, level, use, uses, cost, numbers, saveDc, attackBonus }]
//     name:    a spell from the spell list; level: cast at (its own level or higher)
//     use:     'uses' (its own: uses { max, recovery }) | 'charges' (cost of
//              the item's charges) | 'atWill'
//     numbers: 'own' (the character's spell save DC and attack) | 'fixed'
//              (the item's: saveDc, attackBonus)
// A property (rules/itemProperties.js) may roll: roll { attack, save, damage, healing }
//   attack:  { mode: 'own', from } | { mode: 'fixed', bonus } | null
//   save:    { ability, mode: 'own', from } | { ability, mode: 'fixed', dc } | null
//            from: 'spell' (spellcasting) or an ability ('con': 8 + PB + CON)
//   damage:  [{ dice, type }] (up to 3); healing: dice | null
//
// Uses and charges are resources on the Resources card (keys 'itemSpell:<id>'
// and 'itemCharges:<uid>'): a cast spends them (rules/spellbook.js, item sources).

'use strict';

const crypto = require('crypto');
const { findSpell } = require('./spells');
const { DAMAGE_TYPES } = require('./customWeapons');

const RECOVERY = ['dawn', 'long', 'short'];
const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const DICE = /^(\d{1,2}d(4|6|8|10|12|20)([+-]\d{1,2})?|\d{1,3})$/;
const MAX_SPELLS = 8;
const MAX_CHARGES = 50;

const newId = () => crypto.randomBytes(5).toString('hex');
const keepId = value => (/^[a-f0-9]{8,16}$/.test(String(value || '')) ? String(value) : null);
const recoveryOf = value => (RECOVERY.includes(value) ? value : 'dawn');

function whole(value, min, max, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  return number;
}

// { max, recovery } or null (no charges).
function validateItemCharges(input) {
  if (!input || !Number(input.max)) return null;
  return { max: whole(input.max, 1, MAX_CHARGES, 'Charges'), recovery: recoveryOf(input.recovery) };
}

// The item's spells from the sheet → the stored list, or throws. charges: the
// item's (null: no spell may cost charges).
function validateItemSpells(list, charges) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) throw new Error('Spells must be a list.');
  if (list.length > MAX_SPELLS) throw new Error(`An item can hold ${MAX_SPELLS} spells at most.`);
  const seen = new Set();
  return list.map(raw => {
    const entry = raw || {};
    const spell = findSpell(String(entry.name || '').trim());
    if (!spell) throw new Error(`"${entry.name || ''}" is not in the spell list.`);
    if (seen.has(spell.name)) throw new Error(`${spell.name} is on this item twice.`);
    seen.add(spell.name);
    const level = spell.level === 0 ? 0 : whole(entry.level === undefined || entry.level === '' ? spell.level : entry.level, spell.level, 9, `${spell.name}'s level`);
    const use = ['uses', 'charges', 'atWill'].includes(entry.use) ? entry.use : 'uses';
    const stored = { id: keepId(entry.id) || newId(), name: spell.name, level, use };
    if (use === 'uses') stored.uses = { max: whole((entry.uses || {}).max || 1, 1, 20, 'Uses'), recovery: recoveryOf((entry.uses || {}).recovery) };
    if (use === 'charges') {
      if (!charges) throw new Error(`Give the item charges first, or let ${spell.name} have its own uses.`);
      stored.cost = whole(entry.cost || 1, 1, charges.max, `${spell.name}'s cost in charges`);
    }
    stored.numbers = entry.numbers === 'fixed' ? 'fixed' : 'own';
    if (stored.numbers === 'fixed') {
      stored.saveDc = whole(entry.saveDc, 5, 30, 'Save DC');
      stored.attackBonus = whole(entry.attackBonus === undefined || entry.attackBonus === '' ? 0 : entry.attackBonus, -5, 20, 'Spell attack bonus');
    }
    return stored;
  });
}

// What a property rolls (or null when it rolls nothing).
function validatePropertyRoll(input) {
  if (!input || typeof input !== 'object') return null;
  const from = value => (value === 'spell' || ABILITIES.includes(value) ? value : 'spell');
  let attack = null;
  if (input.attack) {
    attack = input.attack.mode === 'fixed'
      ? { mode: 'fixed', bonus: whole(input.attack.bonus || 0, -5, 20, 'Attack bonus') }
      : { mode: 'own', from: from(input.attack.from) };
  }
  let save = null;
  if (input.save) {
    const ability = ABILITIES.includes(input.save.ability) ? input.save.ability : null;
    if (!ability) throw new Error('Choose which saving throw the targets make.');
    save = input.save.mode === 'fixed'
      ? { ability, mode: 'fixed', dc: whole(input.save.dc, 5, 30, 'Save DC') }
      : { ability, mode: 'own', from: from(input.save.from) };
  }
  const damage = (Array.isArray(input.damage) ? input.damage : [])
    .map(part => ({ dice: String((part && part.dice) || '').replace(/\s+/g, '').toLowerCase(), type: (part && part.type) || '' }))
    .filter(part => part.dice || part.type);
  if (damage.length > 3) throw new Error('A property can roll up to 3 kinds of damage.');
  for (const part of damage) {
    if (!DICE.test(part.dice)) throw new Error('Damage dice must look like 2d6, 1d8+2 or a number.');
    if (!DAMAGE_TYPES.includes(part.type)) throw new Error(`Choose a damage type for ${part.dice}.`);
  }
  const healing = String(input.healing || '').replace(/\s+/g, '').toLowerCase();
  if (healing && !DICE.test(healing)) throw new Error('Healing dice must look like 2d4+2 or a number.');
  if (!attack && !save && !damage.length && !healing) return null;
  return { attack, save, damage, healing: healing || null };
}

// The attack bonus and save DC a property rolls with, for this character.
// ctx: { pb, mod: ability → modifier, spell: { saveDc, attackBonus } | null }.
function propertyRollNumbers(roll, ctx) {
  if (!roll) return null;
  const own = fromKey => (fromKey === 'spell' && ctx.spell
    ? { dc: ctx.spell.saveDc, attack: ctx.spell.attackBonus }
    : { dc: 8 + ctx.pb + ctx.mod(fromKey === 'spell' ? 'int' : fromKey), attack: ctx.pb + ctx.mod(fromKey === 'spell' ? 'int' : fromKey) });
  return {
    attackBonus: roll.attack ? (roll.attack.mode === 'fixed' ? roll.attack.bonus : own(roll.attack.from).attack) : null,
    saveDc: roll.save ? (roll.save.mode === 'fixed' ? roll.save.dc : own(roll.save.from).dc) : null,
    saveAbility: roll.save ? roll.save.ability : null
  };
}

const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const signed = n => (n >= 0 ? `+${n}` : String(n));

// "Attack +7 · DC 15 Dexterity save · 2d6 Fire + 1d4 Cold · heals 2d4+2".
function describePropertyRoll(roll, numbers) {
  if (!roll) return '';
  return [
    numbers && numbers.attackBonus !== null ? `Attack ${signed(numbers.attackBonus)}` : null,
    numbers && numbers.saveDc !== null ? `DC ${numbers.saveDc} ${ABILITY_NAMES[numbers.saveAbility]} save` : null,
    roll.damage.length ? roll.damage.map(part => `${part.dice} ${part.type}`).join(' + ') : null,
    roll.healing ? `heals ${roll.healing}` : null
  ].filter(Boolean).join(' · ');
}

const itemLabel = row => row.nickname || row.name;
// The equipment and the edited magic items.
const inventoryOf = sheetData => require('./magicItems').customItemRows(sheetData);

// Charges and spells with their own uses, as resources for the Resources card.
function itemSpellResources(sheetData) {
  const resources = [];
  for (const row of inventoryOf(sheetData)) {
    if (row.uid && row.charges && row.charges.max > 0) {
      resources.push({
        key: `itemCharges:${row.uid}`, name: `Charges (${itemLabel(row)})`, max: row.charges.max,
        recovery: row.charges.recovery === 'short' ? 'short' : 'long',
        text: `${row.charges.max} charges, back ${{ dawn: 'at dawn', long: 'on a Long Rest', short: 'on a Short or Long Rest' }[row.charges.recovery] || 'at dawn'}. Spells on the Spells tab spend them.`,
        item: true
      });
    }
    for (const spell of Array.isArray(row.spells) ? row.spells : []) {
      if (!spell || spell.use !== 'uses' || !spell.uses) continue;
      resources.push({
        key: `itemSpell:${spell.id}`, name: `${spell.name} (${itemLabel(row)})`, max: spell.uses.max,
        recovery: spell.uses.recovery === 'short' ? 'short' : 'long',
        text: `Cast ${spell.name}${spell.level ? ` at level ${spell.level}` : ''} from ${itemLabel(row)}, without a spell slot (from the Spells tab).`,
        item: true
      });
    }
  }
  return resources;
}

// The spell sources of items with spells (rules/spellbook.js): per item, one
// for spells with the character's own numbers and one for the item's fixed
// ones. own: { ability, saveDc, attackBonus }; used: resourcesUsed.
function itemSpellSources(sheetData, own) {
  const used = (sheetData || {}).resourcesUsed || {};
  const sources = [];
  for (const row of inventoryOf(sheetData)) {
    const spells = (Array.isArray(row.spells) ? row.spells : []).filter(spell => spell && spell.name && findSpell(spell.name));
    // A magic item casts while worn or held (and attuned, if it needs it).
    if (!row.uid || !spells.length || row.spellsActive === false) continue;
    const label = itemLabel(row);
    const groups = new Map();
    for (const spell of spells) {
      const fixed = spell.numbers === 'fixed';
      const key = fixed ? `item:${row.uid}:dc${spell.saveDc}:${spell.attackBonus}` : `item:${row.uid}`;
      if (!groups.has(key)) {
        groups.set(key, {
          kind: 'item', key, itemUid: row.uid,
          label: fixed ? `${label} (DC ${spell.saveDc}, ${signed(spell.attackBonus)})` : label,
          ...(fixed ? { ability: null, saveDc: spell.saveDc, attackBonus: spell.attackBonus, fixedNumbers: true } : { ...own }),
          alwaysPrepared: [], alwaysPreparedLabel: label, slotless: true,
          freeUsesBySpell: {}, resourceCosts: {}, castLevels: {}
        });
      }
      const source = groups.get(key);
      source.alwaysPrepared.push(spell.name);
      source.freeUsesBySpell[spell.name] = 'atWill';
      source.castLevels[spell.name] = spell.level;
      if (spell.use === 'uses' && spell.uses) {
        const left = Math.max(0, spell.uses.max - (Number(used[`itemSpell:${spell.id}`]) || 0));
        source.resourceCosts[spell.name] = { key: `itemSpell:${spell.id}`, amount: 1, left, label: `a use (${left} of ${spell.uses.max} left)` };
      } else if (spell.use === 'charges' && row.charges) {
        const left = Math.max(0, row.charges.max - (Number(used[`itemCharges:${row.uid}`]) || 0));
        source.resourceCosts[spell.name] = { key: `itemCharges:${row.uid}`, amount: spell.cost || 1, left, label: `${spell.cost || 1} charge${spell.cost === 1 ? '' : 's'} (${left} left)` };
      }
    }
    sources.push(...groups.values());
  }
  return sources;
}

module.exports = {
  ITEM_RECOVERY: RECOVERY, validateItemCharges, validateItemSpells, validatePropertyRoll, propertyRollNumbers,
  describePropertyRoll, itemSpellResources, itemSpellSources, newItemUid: newId
};

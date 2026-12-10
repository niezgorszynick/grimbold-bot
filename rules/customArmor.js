// rules/customArmor.js — Custom armor and shields a player adds to their
// equipment ("Wyrmhide Coat"): a type that sets how much Dexterity counts, a
// base AC, and the usual drawbacks. Worn like any armor, it sets the Armor
// Class (rules/combat.js); magic on top is a bonus (+1 AC, rules/itemBonuses.js).
//
// Stored on the equipment row as `armor`:
//   { type: 'light' | 'medium' | 'heavy' | 'shield', base, strength, stealthDisadvantage }
// base: the armor's AC before Dexterity (light 11, chain mail 16), or a
//   shield's bonus (+2 for an ordinary one).

'use strict';

const TYPES = {
  light: { category: 'Light armor', dexCap: null, base: 11 },
  medium: { category: 'Medium armor', dexCap: 2, base: 14 },
  heavy: { category: 'Heavy armor', dexCap: 0, base: 16 },
  shield: { category: 'Shields', base: 2 }
};

// Checks what the player entered. Returns the stored form, or throws.
function validateCustomArmor(input) {
  const body = input && typeof input === 'object' ? input : {};
  const type = Object.hasOwn(TYPES, body.type) ? body.type : null;
  if (!type) throw new Error('Choose light, medium or heavy armor, or a shield.');
  const base = Number(body.base === undefined || body.base === '' ? TYPES[type].base : body.base);
  if (type === 'shield') {
    if (!Number.isInteger(base) || base < 1 || base > 10) throw new Error('A shield adds a whole number from 1 to 10 to AC.');
    return { type, base };
  }
  if (!Number.isInteger(base) || base < 10 || base > 25) throw new Error('Armor AC must be a whole number from 10 to 25.');
  const strength = body.strength === undefined || body.strength === '' || body.strength === null ? 0 : Number(body.strength);
  if (!Number.isInteger(strength) || strength < 0 || strength > 30) throw new Error('The Strength requirement must be a whole number from 0 to 30.');
  return { type, base, strength, stealthDisadvantage: body.stealthDisadvantage === true || body.stealthDisadvantage === 'true' };
}

// The armor or shield the AC works out from, for a custom row (null when it isn't one).
function customArmorGear(row) {
  const armor = row && row.armor;
  if (!armor || typeof armor !== 'object' || !Object.hasOwn(TYPES, armor.type)) return null;
  const name = row.name;
  if (armor.type === 'shield') return { type: 'shield', name, bonus: Number(armor.base) || 2, custom: true };
  const kind = TYPES[armor.type];
  return {
    type: 'armor', name, category: kind.category, base: Number(armor.base) || kind.base, dexCap: kind.dexCap,
    strength: Number(armor.strength) || 0, stealthDisadvantage: Boolean(armor.stealthDisadvantage), custom: true
  };
}

module.exports = { CUSTOM_ARMOR_TYPES: TYPES, validateCustomArmor, customArmorGear };

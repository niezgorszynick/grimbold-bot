// db/itemUses.js — Using an item's properties with limited uses
// (rules/itemProperties.js), on equipment and edited or homebrew magic items:
// rolling how many uses it has before the first one ("1d6 pickles in the
// jar"), spending a use (which heals, if the property heals), and opening the
// next one of a stack. Rolls go to Rolls History and Owlbear.

'use strict';

const { db } = require('./connection');
const rules = require('../rules');
const { getCharacterClasses } = require('./characters');
const { combatWithArmorClass } = require('./combat');
const { buffTargets } = require('./spellEffects');

function readSheet(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new Error('Stored character sheet data is invalid.');
  }
}

function classRowsOf(character) {
  const rows = getCharacterClasses(character.id);
  return rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass || null, level: character.level }];
}

// A roll made with an item, in Rolls History under its owner.
function logItemRoll({ characterId, user, label, roll, text = rules.describeRoll(roll), kind = 'damage' }) {
  db.prepare(`
    INSERT INTO dice_rolls (character_id, player_id, label, formula, mode, total, detail, private)
    VALUES (?, ?, ?, ?, 'normal', ?, ?, 0)
  `).run(characterId, Number(user) > 0 ? Number(user) : null, label.slice(0, 80), roll.formula, roll.total,
    JSON.stringify({ text, natural: null, critical: false, parts: roll.parts, kind, color: require('./dice').diceColorOf(user) }));
}

const vitalsContext = (character, sheetData) =>
  rules.deriveVitalsContext({ species: character.race, sheetData, classRows: classRowsOf(character) });

// Heals one of buffTargets(). The character's own sheet comes back to be saved
// with the used item (ownSheet); someone else's is saved here.
function healTarget({ character, sheetData, target, amount }) {
  const other = target.self ? null : db.prepare('SELECT * FROM characters WHERE id = ?').get(target.id);
  const owner = other || character;
  const before = other ? readSheet(other.sheet_data) : sheetData;
  const context = vitalsContext(owner, before);
  const vitals = rules.normalizeVitals(before, context.hpMax);
  const outcome = rules.applyVitalsAction(vitals, 'heal', { amount }, context);
  const sheet = { ...before, ...outcome.vitals };
  if (other) db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(sheet), other.id);
  return {
    ownSheet: other ? sheetData : sheet,
    result: { healed: outcome.vitals.hpCurrent - vitals.hpCurrent, hp: outcome.vitals.hpCurrent, hpMax: context.hpMax, revived: outcome.events.includes('revived') }
  };
}

// The item with this property, in a copy of the sheet to change.
function findProperty(sheetData, propertyId) {
  const inventory = (Array.isArray(sheetData.inventory) ? sheetData.inventory : []).map(row => ({ ...row }));
  const magicItems = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
  for (const [list, magic] of [[inventory, false], [magicItems, true]]) {
    for (const row of list) {
      const property = (Array.isArray(row.properties) ? row.properties : []).find(entry => entry && entry.id === propertyId && entry.uses);
      // Edited magic items only: the others keep to the rules' own charges.
      if (property && (!magic || row.custom)) {
        const sheet = { ...sheetData, inventory, ...(magicItems.length ? { magicItems } : {}) };
        return { sheet, row, property, magic, label: magic ? rules.magicItemDisplayName(row) : row.nickname || row.name };
      }
    }
  }
  throw new Error('That item is not on this sheet any more. Reload the page and try again.');
}

// action: roll { propertyId } (how many uses, once, before the first)
//       | use { propertyId, targetId } (spends one; heals the target)
//       | next { propertyId } (the item is used up: the next one of the stack)
function changeItemUses({ id, player_id, is_admin, action, propertyId, targetId }) {
  return db.transaction(() => {
    const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(Number(id));
    if (!character) throw new Error('Character not found.');
    if (!is_admin && character.player_id !== Number(player_id)) throw new Error('Forbidden.');
    const sheetData = readSheet(character.sheet_data);
    const found = findProperty(sheetData, String(propertyId || ''));
    const { row, property, label } = found;
    const key = `itemProp:${property.id}`;
    let next = found.sheet;
    let message;

    if (action === 'roll') {
      if (!rules.needsUsesRoll(property)) throw new Error(`The uses of ${label} are already rolled.`);
      const roll = rules.rollFormula(property.uses.dice);
      const max = Math.max(1, roll.total);
      row.properties = row.properties.map(entry => (entry === property ? { ...property, uses: { ...property.uses, max } } : entry));
      next.resourcesUsed = { ...(next.resourcesUsed || {}) };
      delete next.resourcesUsed[key];
      logItemRoll({ characterId: character.id, user: player_id, label: `${label} — number of uses`, roll, kind: 'custom' });
      message = `${label}: ${rules.describeRoll(roll)} = ${max} use${max === 1 ? '' : 's'}.`;
    } else if (action === 'use') {
      if (rules.needsUsesRoll(property)) throw new Error(`Roll ${property.uses.dice} first, to see how many uses ${label} has.`);
      if (found.magic && !row.attuned && rules.magicItemEntryInfo(row).item.attunement.required) throw new Error(`Attune to ${label} to use it.`);
      const target = buffTargets(character.id).find(entry => (targetId ? entry.id === Number(targetId) : entry.self));
      if (!target) throw new Error('It can go to this character or a party member in a running adventure with them.');
      const context = vitalsContext(character, next);
      const spent = rules.applyVitalsAction(rules.normalizeVitals(next, context.hpMax), 'useResource', { key }, context);
      next = { ...next, ...spent.vitals };
      const left = property.uses.max - spent.vitals.resourcesUsed[key];
      const healing = property.roll && property.roll.healing;
      message = `${property.name} (${label})`;
      if (healing) {
        const roll = rules.rollFormula(healing);
        // "1d4-2" can't hurt.
        const amount = Math.max(0, roll.total);
        logItemRoll({ characterId: character.id, user: player_id, label: `${property.name} (${label})${target.self ? '' : ` → ${target.name}`}`, roll });
        if (amount > 0) {
          const { ownSheet, result } = healTarget({ character, sheetData: next, target, amount });
          next = ownSheet;
          message += `: ${rules.describeRoll(roll)} = ${amount}. ${target.name} regains ${result.healed} HP (${result.hp}/${result.hpMax})${result.revived ? ' and is back on their feet' : ''}`;
        } else {
          message += `: ${rules.describeRoll(roll)}, no healing`;
        }
      } else {
        message += ' used';
      }
      message += `. ${left ? `${left} of ${property.uses.max} left` : property.uses.recovery === 'never' ? 'That was the last one' : 'No uses left'}.`;
    } else if (action === 'next') {
      const quantity = Number(row.quantity) || 1;
      if (!rules.isItemUsedUp(row, sheetData.resourcesUsed || {})) throw new Error(`${label} is not used up yet.`);
      if (quantity < 2) throw new Error(`That was the last ${label}.`);
      next.resourcesUsed = { ...(next.resourcesUsed || {}) };
      row.properties.forEach(entry => { delete next.resourcesUsed[`itemProp:${entry.id}`]; });
      Object.assign(row, rules.withFreshUses(row), { quantity: quantity - 1 });
      message = `A new ${label}: ${quantity - 1} left.`;
    } else {
      throw new Error('Unknown item action.');
    }

    next = combatWithArmorClass(character, next);
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(next), character.id);
    return { message };
  })();
}

module.exports = { changeItemUses, classRowsOf, logItemRoll, healTarget };

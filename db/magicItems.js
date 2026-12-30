// db/magicItems.js — A character's magic items (sheetData.magicItems):
// attunement, equipping, charges and DM grants, plus importing the magic item
// list into the shop catalog.

'use strict';

const { db } = require('./connection');
const rules = require('../rules');
const { getCharacterClasses } = require('./characters');
const { combatWithArmorClass } = require('./combat');
const { buffTargets } = require('./spellEffects');
const { itemStatsView, itemRollContext, withoutStaleUses, payForSale, STAT_ACTIONS, editItemStats } = require('./inventory');
const { formatCp } = require('../currency');

const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
// Actions only an admin (DM) may take.

function readSheet(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new Error('Stored character sheet data is invalid.');
  }
}

function loadCharacter(characterId, playerId, isAdmin) {
  const id = Number(characterId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid character ID.');
  const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  if (!character) throw new Error('Character not found.');
  if (!isAdmin && character.player_id !== Number(playerId)) throw new Error('Forbidden.');
  return character;
}

function classRowsOf(character) {
  const rows = getCharacterClasses(character.id);
  return rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass || null, level: character.level }];
}

// The shape the rules engine expects, with spellcasting known for attunement.
function itemCharacter(character, sheetData) {
  const classes = classRowsOf(character);
  const spellChar = { classes, species: character.race, sheetData };
  let spellcaster = false;
  try {
    spellcaster = rules.getSpellSources(spellChar).some(source => source.kind === 'class');
  } catch {
    spellcaster = false;
  }
  return { ...spellChar, spellcaster };
}

function describeEffects(effects) {
  if (!effects) return [];
  const parts = [];
  for (const [ability, value] of Object.entries(effects.setScores || {})) parts.push(`${ABILITY_NAMES[ability]} becomes ${value}`);
  for (const [ability, [increase, max]] of Object.entries(effects.raiseScores || {})) {
    parts.push(`${ABILITY_NAMES[ability]} +${increase} (max ${max})`);
  }
  const forClasses = effects.spellClasses ? ` (${effects.spellClasses.join(', ')} spells)` : '';
  if (effects.ac) parts.push(`+${effects.ac} AC`);
  if (effects.saves) parts.push(`+${effects.saves} saving throws`);
  if (effects.checks) parts.push(`+${effects.checks} ability checks`);
  if (effects.spellAttack) parts.push(`+${effects.spellAttack} spell attacks${forClasses}`);
  if (effects.spellDc) parts.push(`+${effects.spellDc} spell save DC${forClasses}`);
  if (effects.condition) parts.push(effects.condition);
  return parts;
}

// The rules' item behind an entry, and what the sheet works out from it, so an
// edit can keep that or not; null for an item the rules don't have.
function originalView(entry, info, catalog) {
  const { item, variant } = info.original;
  if (!item) return null;
  const plain = { ...entry, custom: undefined, weapon: undefined, armor: undefined };
  const plainInfo = rules.magicItemEntryInfo(plain, catalog);
  const gear = rules.gearOfMagicItem(plain, plainInfo);
  const weaponBonus = gear && gear.type === 'weapon' ? rules.magicWeaponBonus(plainInfo) : 0;
  return {
    name: plainInfo.realName,
    attunement: { required: item.attunement.required, by: item.attunement.by },
    does: [
      weaponBonus ? `+${weaponBonus} to attack and damage rolls` : null,
      ...describeEffects(plainInfo.effects),
      rules.potionHealing(plain, catalog) ? `heals ${rules.potionHealing(plain, catalog)}` : null,
      item.charges ? `${item.charges.max} charges` : null
    ].filter(Boolean),
    // Where its own weapon or armor stats start from.
    gear: gear ? {
      type: gear.type, name: gear.unknown ? null : gear.name, weaponBonus,
      armor: gear.type === 'armor' && !gear.unknown
        ? { type: gear.dexCap === null ? 'light' : gear.dexCap ? 'medium' : 'heavy', base: gear.base, strength: gear.strength || 0, stealthDisadvantage: Boolean(gear.stealthDisadvantage) }
        : gear.type === 'shield' ? { type: 'shield', base: 2 } : null
    } : null
  };
}

// Where a DM's price for a magic item starts: the catalog's price for its
// name, else the price of its rarity.
function suggestedValueCp(entry, info) {
  const row = db.prepare('SELECT base_price_cp FROM catalog WHERE name = ? COLLATE NOCASE').get(info.realName);
  if (row && row.base_price_cp > 0) return row.base_price_cp;
  const rarity = (info.variant && info.variant.rarity) || (info.item && info.item.rarity);
  const gp = rules.MAGIC_ITEM_PRICE_GP[rarity];
  return gp ? Math.round(gp * (info.item.consumable ? 0.5 : 1) * 100) : null;
}

function buildView(character, sheetData, isAdmin) {
  const catalog = rules.getMagicItemCatalog();
  const owner = itemCharacter(character, sheetData);
  const entries = rules.readMagicItems(sheetData);
  const context = itemRollContext(character, sheetData);
  const used = sheetData.resourcesUsed || {};
  const items = entries.map(entry => {
    const info = rules.magicItemEntryInfo(entry, catalog);
    const { item, variant, effects } = info;
    const charges = item && item.charges
      ? { ...item.charges, left: Math.max(0, item.charges.max - (entry.chargesUsed || 0)) }
      : null;
    return {
      uid: entry.uid,
      name: rules.magicItemDisplayName(entry, catalog),
      nickname: entry.nickname || null,
      realName: rules.magicItemRealName(entry, catalog),
      rulesName: rules.magicItemCatalogName(entry, catalog),
      baseName: entry.name,
      variant: entry.variant || null,
      quantity: entry.quantity ?? 1,
      equipped: Boolean(entry.equipped),
      attuned: Boolean(entry.attuned),
      source: entry.source || 'dm',
      // A DM's value and sell price (rules/gearSales.js): Grimbold buys it then.
      dmPrice: entry.dmPrice || null,
      sale: entry.dmPrice ? rules.dmPriceOffer(entry.dmPrice) : null,
      canPrice: Boolean(isAdmin),
      suggestedValueCp: isAdmin ? suggestedValueCp(entry, info) : null,
      known: Boolean(item),
      // Edited on the sheet: its own name, text, rarity and attunement.
      custom: entry.custom ? { attunement: entry.custom.attunement, originalEffects: info.keepsOriginal } : null,
      // What it was made from, for the editor and for putting it back.
      original: originalView(entry, info, catalog),
      // Its own weapon or armor stats, bonuses, properties, charges and spells.
      stats: itemStatsView({ ...entry, name: info.realName, bonusesActive: info.active }, used, context),
      // The same in words.
      statLines: entry.custom ? rules.describeMechanics(entry, info.name) : [],
      kind: item ? item.kind : '',
      baseItem: item ? item.baseItem : '',
      rarity: variant ? variant.rarity : (item ? item.rarity : ''),
      consumable: Boolean(item && item.consumable),
      attunement: item ? { required: item.attunement.required, by: item.attunement.by } : { required: false, by: null },
      attuneBlocked: item && item.attunement.required && !entry.attuned ? rules.attunementIneligibility(item, owner) : null,
      charges,
      effects: describeEffects(effects),
      // Weapons and armor that can be several things: what the DM chose.
      typeChoice: (() => {
        const options = rules.magicItemBaseOptions(entry);
        if (!options.length) return null;
        const gear = rules.gearOfMagicItem(entry, info);
        return { kind: info.original.item.kind === 'Armor' ? 'armor' : 'weapon', options, current: gear && !gear.unknown ? gear.name : null };
      })(),
      // Potions of Healing: the dice they heal, for the Action / Bonus Action buttons.
      healing: rules.potionHealing(entry, catalog),
      // A table of every variant shows only this one's row.
      description: item ? rules.variantDescription(item.description, variant && variant.name) : 'This item is not in the magic item list.'
    };
  });
  const totals = rules.magicItemEffects(sheetData, catalog);
  return {
    items,
    // Who a healing potion can go to: the character and their party in a running adventure.
    potionTargets: items.some(item => item.healing) ? buffTargets(character.id) : [],
    attuned: items.filter(item => item.attuned).length,
    attunementLimit: rules.attunementLimit(owner),
    effects: {
      scores: Object.entries(totals.changes).map(([ability, change]) => ({
        ability, name: ABILITY_NAMES[ability], from: change.from, to: change.to, items: change.items
      })),
      ac: totals.ac,
      saves: totals.saves,
      checks: totals.checks,
      spellAttack: totals.spellAttack,
      spellDc: totals.spellDc,
      classBonuses: totals.classBonuses,
      notes: totals.notes
    },
    // Owners and DMs both add, remove and set up magic items; isDm only changes wording.
    canGrant: true,
    // What the items' custom bonuses add up to, for the skill and save numbers.
    itemBonuses: rules.itemBonusTotals(sheetData),
    rarities: rules.MAGIC_ITEM_RARITIES,
    isDm: Boolean(isAdmin)
  };
}

function getCharacterMagicItems({ id, player_id, is_admin }) {
  const character = loadCharacter(id, player_id, is_admin);
  return buildView(character, readSheet(character.sheet_data), is_admin);
}

// Items that change Constitution change maximum Hit Points.
function withHpMax(character, sheetData) {
  try {
    const context = rules.deriveVitalsContext({ species: character.race, sheetData, classRows: classRowsOf(character) });
    return { ...sheetData, hpMax: context.hpMax };
  } catch {
    return sheetData;
  }
}

// action: grant { name, variant, quantity, source } (DM) | remove { uid } (DM)
//       | setBase { uid, base } (DM: which weapon or armor the item is)
//       | equip | unequip | attune | unattune | consume { uid }
//       | useCharges | restoreCharges { uid, count }
//       | setPrice { uid, value, sell } | setPrice { uid, clear: true } (DMs: in gp)
//       | sell { uid, quantity } (to Grimbold, at the DM's price)
//       | customize { uid, name, description, rarity, attunement, originalEffects }
//       | restoreOriginal { uid } | the stat actions of db/inventory.js
//         (setWeapon, setArmor, setBonuses, setProperties, setSpells) { uid, … }:
//         any of them makes the item custom (rules/magicItems.js)
// A Potion of Healing drunk or given: { uid, mode: 'action' | 'bonus', targetId }.
// An Action heals the maximum, a Bonus Action rolls (campaign rule). The
// target is the character or a living party member in a running adventure;
// the roll goes to Rolls History (and Owlbear) under the potion's owner.
function administerPotion(character, sheetData, params, user) {
  const entry = rules.readMagicItems(sheetData).find(item => item.uid === params.uid);
  if (!entry) throw new Error('This character does not have that magic item.');
  const formula = rules.potionHealing(entry);
  if (!formula) throw new Error(`${rules.magicItemDisplayName(entry)} is not a healing potion.`);
  const mode = Object.hasOwn(rules.POTION_MODES, params.mode) ? params.mode : null;
  if (!mode) throw new Error('Choose an Action or a Bonus Action.');
  const targetId = params.targetId === undefined || params.targetId === null || params.targetId === '' ? character.id : Number(params.targetId);
  const target = buffTargets(character.id).find(entry => entry.id === targetId);
  if (!target) throw new Error('A potion can go to this character or a party member in a running adventure with them.');

  const roll = rules.rollFormula(formula, mode === 'action' ? { rng: sides => sides } : {});
  const name = rules.magicItemDisplayName(entry);
  const label = `${name} (${rules.POTION_MODES[mode]}${target.self ? '' : ` → ${target.name}`})`.slice(0, 80);
  const text = mode === 'action' ? `${rules.describeRoll(roll)} (maximum)` : rules.describeRoll(roll);
  db.prepare(`
    INSERT INTO dice_rolls (character_id, player_id, label, formula, mode, total, detail, private)
    VALUES (?, ?, ?, ?, 'normal', ?, ?, 0)
  `).run(character.id, Number(user) > 0 ? Number(user) : null, label, roll.formula, roll.total,
    JSON.stringify({ text, natural: null, critical: false, parts: roll.parts, kind: 'damage', color: require('./dice').diceColorOf(user) }));

  // Heal the target (the drinker's own sheet is saved with the used-up potion).
  const healSheet = (owner, ownerSheet) => {
    const context = rules.deriveVitalsContext({ species: owner.race, sheetData: ownerSheet, classRows: classRowsOf(owner) });
    const before = rules.normalizeVitals(ownerSheet, context.hpMax);
    const outcome = rules.applyVitalsAction(before, 'heal', { amount: roll.total }, context);
    return { sheet: { ...ownerSheet, ...outcome.vitals }, healed: outcome.vitals.hpCurrent - before.hpCurrent, hp: outcome.vitals.hpCurrent, hpMax: context.hpMax, revived: outcome.events.includes('revived') };
  };
  let ownSheet = sheetData;
  let result;
  if (target.self) {
    result = healSheet(character, sheetData);
    ownSheet = result.sheet;
  } else {
    const other = db.prepare('SELECT * FROM characters WHERE id = ?').get(target.id);
    result = healSheet(other, readSheet(other.sheet_data));
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(result.sheet), other.id);
  }
  const used = rules.changeMagicItem(itemCharacter(character, ownSheet), 'consume', { uid: entry.uid });
  const who = target.self ? character.name : target.name;
  const message = `${name} (${rules.POTION_MODES[mode]}): ${text} = ${roll.total}. ${who} regains ${result.healed} HP (${result.hp}/${result.hpMax})${result.revived ? ' and is back on their feet' : ''}.`;
  return { sheet: ownSheet, magicItems: used.magicItems, message, healing: { total: roll.total, healed: result.healed, target: who } };
}

function changeCharacterMagicItems({ id, player_id, is_admin, action, params = {} }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    let magicItems;
    let message;
    let baseSheet = sheetData;
    let healing = null;
    let sold = null;
    if (action === 'administer') {
      const result = administerPotion(character, sheetData, params, player_id);
      ({ magicItems, message, healing } = result);
      baseSheet = result.sheet;
    } else if (action === 'setBase') {
      magicItems = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
      const entry = magicItems.find(item => item.uid === params.uid);
      if (!entry) throw new Error('This character does not have that magic item.');
      const options = rules.magicItemBaseOptions(entry);
      if (!options.includes(params.base)) {
        throw new Error(options.length
          ? `${rules.magicItemDisplayName(entry)} can be: ${options.join(', ')}.`
          : `${rules.magicItemDisplayName(entry)} is always the same kind of item.`);
      }
      entry.base = params.base;
      message = `${rules.magicItemDisplayName(entry)} is a ${params.base}.`;
    } else if (action === 'setPrice') {
      if (!is_admin) throw new Error('Only a DM can set the price of an item.');
      magicItems = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
      const entry = magicItems.find(item => item.uid === params.uid);
      if (!entry) throw new Error('This character does not have that magic item.');
      const name = rules.magicItemDisplayName(entry);
      if (params.clear) {
        delete entry.dmPrice;
        message = `${name} has no price now.`;
      } else {
        entry.dmPrice = rules.validateDmPrice(params);
        message = `${name}: Grimbold pays ${formatCp(rules.dmPriceOffer(entry.dmPrice).unitCp)}.`;
      }
    } else if (action === 'sell') {
      const list = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
      const entry = list.find(item => item.uid === params.uid);
      if (!entry) throw new Error('This character does not have that magic item.');
      if (character.status !== 'alive') throw new Error(`${character.name} can't sell anything now.`);
      if (!entry.dmPrice) throw new Error('Grimbold has no price for this until a DM sets one. It can go to auction instead.');
      const have = Number(entry.quantity) || 1;
      const quantity = params.quantity === undefined || params.quantity === '' ? 1 : Number(params.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > have) throw new Error(`Sell from 1 to ${have}.`);
      const real = rules.magicItemRealName(entry);
      const label = `${quantity > 1 ? `${quantity} × ` : ''}${entry.nickname ? `${entry.nickname} (${real})` : real}`;
      if (quantity === have) magicItems = list.filter(item => item !== entry);
      else {
        entry.quantity = have - quantity;
        magicItems = list;
      }
      baseSheet = { ...sheetData, resourcesUsed: withoutStaleUses({ ...sheetData, magicItems }) };
      sold = payForSale({ character, userId: player_id, isAdmin: is_admin, label, quantity, offer: rules.dmPriceOffer(entry.dmPrice) });
      message = `Sold ${label} to Grimbold for ${formatCp(sold.totalCp)}.`;
    } else if (action === 'rename') {
      // A nickname ("Ambassador") for the sheet only; the item stays what it is. Empty clears it.
      magicItems = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
      const entry = magicItems.find(item => item.uid === params.uid);
      if (!entry) throw new Error('This character does not have that magic item.');
      const nickname = String(params.nickname || '').trim();
      if (nickname.length > 60) throw new Error('Nickname must be 60 characters or fewer.');
      const real = rules.magicItemRealName(entry);
      if (nickname && nickname.toLowerCase() !== real.toLowerCase()) entry.nickname = nickname;
      else delete entry.nickname;
      message = entry.nickname ? `${real} is now called ${entry.nickname}.` : `${real} has its own name again.`;
    } else if (action === 'customize' || action === 'restoreOriginal' || (STAT_ACTIONS.includes(action) && action !== 'useBonuses')) {
      magicItems = rules.readMagicItems(sheetData).map(entry => ({ ...entry }));
      const index = magicItems.findIndex(item => item.uid === params.uid);
      if (index < 0) throw new Error('This character does not have that magic item.');
      if (action === 'customize') {
        magicItems[index] = rules.customizeMagicItem(magicItems[index], params);
        message = `${rules.magicItemDisplayName(magicItems[index])}: saved.`;
      } else if (action === 'restoreOriginal') {
        magicItems[index] = rules.restoreMagicItem(magicItems[index]);
        message = `${rules.magicItemDisplayName(magicItems[index])} is as the rules have it again.`;
      } else {
        // The same editors as a custom item in the equipment; worn and uid stay the entry's own.
        const entry = rules.customizeMagicItem(magicItems[index]);
        const row = { ...rules.mechanicsOf(entry), name: rules.magicItemRealName(entry), nickname: entry.nickname, source: 'custom', uid: entry.uid, equipped: Boolean(entry.equipped) };
        message = editItemStats(row, action, params);
        for (const key of rules.MECHANICS_KEYS) delete entry[key];
        magicItems[index] = { ...entry, ...rules.mechanicsOf(row) };
      }
      // Uses of a property or spell taken away are forgotten.
      baseSheet = { ...sheetData, resourcesUsed: withoutStaleUses({ ...sheetData, magicItems }) };
    } else if (action === 'grant') {
      // Items a player adds are marked, so the DM can see where they came from.
      magicItems = rules.grantMagicItem(sheetData, { ...params, source: is_admin ? (params.source || 'dm') : 'player' });
      const added = magicItems[magicItems.length - 1];
      message = `${character.name} received ${params.quantity > 1 ? `${params.quantity} × ` : ''}${rules.magicItemDisplayName(added)}.`;
    } else {
      const result = rules.changeMagicItem(itemCharacter(character, sheetData), action, params);
      magicItems = result.magicItems;
      if (action === 'remove') baseSheet = { ...sheetData, resourcesUsed: withoutStaleUses({ ...sheetData, magicItems }) };
      message = {
        equip: `${result.name} is now worn or held.`,
        unequip: `${result.name} is put away.`,
        attune: `${character.name} is now attuned to ${result.name}.`,
        unattune: `Attunement to ${result.name} ended.`,
        useCharges: `Used ${params.count || 1} charge${Number(params.count) > 1 ? 's' : ''} of ${result.name}.`,
        restoreCharges: `Restored charges of ${result.name}.`,
        consume: `${result.name} used up.`,
        remove: `${result.name} removed.`
      }[action];
    }
    let nextSheet = { ...baseSheet, magicItems };
    // Putting on magic armor or a shield (or making a worn item one) takes off the one worn before.
    if (['equip', 'attune', 'setArmor', 'restoreOriginal'].includes(action) && magicItems.some(entry => entry.uid === params.uid && entry.equipped)) {
      nextSheet = rules.setWorn(nextSheet, { from: 'magic', uid: params.uid }, true);
    }
    nextSheet = combatWithArmorClass(character, withHpMax(character, nextSheet));
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { message, healing, magicItems: buildView(character, nextSheet, is_admin), ...(sold ? { sold } : {}) };
  })();
}

// Item side effects of a vitals action: a Long Rest counts as the dawn when
// items regain their charges.
function magicItemEffectsOfVitals(sheetData, action) {
  if (action !== 'longRest') return { magicItems: rules.readMagicItems(sheetData), regained: [] };
  return rules.regainChargesOnLongRest(sheetData);
}

module.exports = {
  getCharacterMagicItems,
  changeCharacterMagicItems,
  magicItemEffectsOfVitals
};

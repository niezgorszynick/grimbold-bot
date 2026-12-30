// db/dice.js — Rolling from the panel: what a character can roll (checks,
// saves, skills, initiative, attacks, damage, spell attacks) worked out from
// the saved sheet, rolled on the server, logged, and handed to the Owlbear
// Rodeo extension of the player who rolled (see vtt.js).

'use strict';

const crypto = require('crypto');
const { db } = require('./connection');
const rules = require('../rules');
const { getCharacterClasses } = require('./characters');
const { buildCharacterCombat } = require('./combat');
const { activeWildShape, starryFormState } = require('./wildShape');
const { activeFamiliar } = require('./familiars');
const { withActiveSpellEffects } = require('./spellEffects');

const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const MODES = ['normal', 'advantage', 'disadvantage'];
const MAX_LABEL = 80;

// Dice colours a player picks (when the dice stop rolling well, change them).
// Each roll keeps the colour it was made with; Owlbear and the panel show it.
const DICE_COLORS = {
  red: { name: 'Red', hex: '#e5484d', emoji: '🟥' },
  orange: { name: 'Orange', hex: '#f76b15', emoji: '🟧' },
  yellow: { name: 'Yellow', hex: '#f5c518', emoji: '🟨' },
  green: { name: 'Green', hex: '#30a46c', emoji: '🟩' },
  blue: { name: 'Blue', hex: '#3e8ef7', emoji: '🟦' },
  purple: { name: 'Purple', hex: '#9d6ef0', emoji: '🟪' },
  brown: { name: 'Brown', hex: '#a07553', emoji: '🟫' },
  white: { name: 'White', hex: '#e8e8e8', emoji: '⬜' },
  black: { name: 'Black', hex: '#4b4b55', emoji: '⬛' }
};
const diceColorView = key => (Object.hasOwn(DICE_COLORS, key) ? { key, ...DICE_COLORS[key] } : null);

function diceColorOf(playerId) {
  const id = Number(playerId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.prepare('SELECT dice_color FROM players WHERE id = ?').get(id);
  return row && Object.hasOwn(DICE_COLORS, row.dice_color) ? row.dice_color : null;
}

// color: a DICE_COLORS key, or '' / null for none. Returns the colour view.
function setDiceColor({ playerId, color }) {
  const id = Number(playerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Only player accounts have dice.');
  const key = color ? String(color) : null;
  if (key && !Object.hasOwn(DICE_COLORS, key)) throw new Error('Unknown dice colour.');
  db.prepare('UPDATE players SET dice_color = ? WHERE id = ?').run(key, id);
  return diceColorView(key);
}

function diceColorChoices() {
  return Object.keys(DICE_COLORS).map(diceColorView);
}

function readSheet(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const signed = n => (n >= 0 ? `+${n}` : `${n}`);
const d20 = modifier => `1d20${modifier ? signed(modifier) : ''}`;

function classesOf(character) {
  const rows = getCharacterClasses(character.id);
  return rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass || null, level: character.level }];
}

// What adds up to a roll's bonus, for debug mode: [{ label, value }] without
// the zeros (the ability modifier is always kept).
const parts = (...list) => list.filter(part => part && (part.keep || part.value)).map(({ label, value }) => ({ label, value }));

// "1d20+5 = d20 + DEX +2 + Proficiency +2 + Jack of All Trades +1". Parts that
// don't add up to the formula's bonus say so (a sign the rules disagree).
function breakdownText(option) {
  if (!option || !Array.isArray(option.parts) || !option.parts.length) return null;
  const formula = String(option.formula || '');
  const d20 = /^1d20/.test(formula);
  const text = option.parts.map(part => (part.dice ? part.label : `${part.label} ${signed(part.value)}`));
  const sum = option.parts.reduce((total, part) => total + (Number(part.value) || 0), 0);
  let note = '';
  if (d20) {
    const match = formula.match(/^1d20([+-]\d+)?/);
    const bonus = match && match[1] ? Number(match[1]) : 0;
    if (bonus !== sum) note = ` (the parts add up to ${signed(sum)}, the roll uses ${signed(bonus)})`;
  }
  return `${formula} = ${d20 ? 'd20 + ' : ''}${text.join(' + ')}${option.extraDice ? ` + ${option.extraDice}` : ''}${note}`;
}

function hasFeature(classes, feature) {
  return classes.some(row => {
    const data = rules.getClass(row.className);
    return data && Object.entries(data.featuresByLevel || {}).some(([level, names]) => Number(level) <= row.level && names.includes(feature));
  });
}

// "1d8+4 Slashing (1d10+4 two-handed)" → { formula: '1d8+4', type: 'Slashing', twoHanded: '1d10+4' }
// "1d6+3 Piercing + 1d4 Fire" (a custom weapon's other damage) → formula
// '1d6+3+1d4', type 'Piercing + Fire': one roll, every die doubled on a crit.
function parseDamage(text) {
  const match = String(text || '').match(/^(\S+)\s+([A-Za-z]+)((?:\s+\+\s+\S+\s+[A-Za-z]+)*)(?:\s+\((\S+) two-handed\))?/);
  if (!match) return null;
  const others = [...match[3].matchAll(/\+\s+(\S+)\s+([A-Za-z]+)/g)];
  return {
    formula: match[1] + others.map(other => '+' + other[1]).join(''),
    type: [match[2], ...others.map(other => other[2])].join(' + '),
    twoHanded: match[4] || null
  };
}

// Everything this character can roll, by id: "check:str", "save:dex",
// "skill:Stealth", "initiative", "attack:0:hit", "attack:0:damage",
// "attack:0:damage2" (two-handed), "spell:Wizard". In Wild Shape also the
// beast's attacks: "beast:0:hit", "beast:0:damage", "beast:0:other:0".
// Circle of the Stars: "starry:archer:hit", "starry:archer:damage",
// "starry:chalice:heal" in Starry Form, and "omen:d6" (Cosmic Omen).
function rollOptions(character) {
  const sheetData = withActiveSpellEffects(readSheet(character.sheet_data));
  // Bless, Warding Bond: on attack rolls and saving throws.
  const buffs = rules.buffTotals(sheetData);
  const attackDice = rules.buffDiceText(buffs.attackDice);
  const saveExtra = rules.buffDiceText(buffs.saveDice);
  const classes = classesOf(character);
  const level = classes.reduce((sum, row) => sum + row.level, 0) || character.level || 1;
  const pb = rules.proficiencyBonus(Math.max(1, level));
  const mod = ability => rules.abilityModifier(rules.effectiveAbilityScore(sheetData, ability));
  const items = rules.magicItemEffects(sheetData);
  const saves = Array.isArray(sheetData.savingProficiencies) ? sheetData.savingProficiencies : [];
  const skills = Array.isArray(sheetData.skillProficiencies) ? sheetData.skillProficiencies : [];
  const expertise = Array.isArray(sheetData.expertise) ? sheetData.expertise : [];
  // Jack of All Trades: half proficiency on checks that don't already add it.
  const jack = hasFeature(classes, 'Jack of All Trades') ? Math.floor(pb / 2) : 0;
  // Thaumaturge, Magician, Otherworldly Glamour: a bonus to some checks.
  const featureBonus = rules.featureCheckBonuses(sheetData, ability => rules.effectiveAbilityScore(sheetData, ability));
  const options = new Map();
  // extra: { advantage: [item names], disadvantage: [...] } from item bonuses.
  const add = (id, label, formula, kind, extra = {}) => options.set(id, { id, label, formula, kind, ...extra });
  // Custom item bonuses (a ring's +2 to History, a book's Advantage on Religion).
  const itemTotals = rules.itemBonusTotals(sheetData);
  const fromItems = roll => rules.itemBonusFor(itemTotals, roll);

  for (const [ability, name] of Object.entries(ABILITY_NAMES)) {
    // Jack of All Trades (2024) is for skill checks only, not plain ability checks.
    const check = fromItems({ type: 'check', ability });
    const save = fromItems({ type: 'save', ability });
    add(`check:${ability}`, `${name} check`, d20(mod(ability) + items.checks + (featureBonus.checks[ability] || 0) + check.value), 'check', {
      ...check,
      parts: parts({ label: ability.toUpperCase(), value: mod(ability), keep: true }, { label: 'Magic items', value: items.checks },
        { label: 'Features', value: featureBonus.checks[ability] || 0 }, { label: 'Item bonuses', value: check.value })
    });
    add(`save:${ability}`, `${name} save`, d20(mod(ability) + (saves.includes(ability) ? pb : 0) + items.saves + save.value + buffs.saves) + saveExtra, 'save', {
      ...save,
      // Gnomish Cunning: Advantage on INT, WIS and CHA saves.
      ...(character.race === 'Gnome' && ['int', 'wis', 'cha'].includes(ability) ? { advantage: [...(save.advantage || []), 'Gnomish Cunning'] } : {}),
      extraDice: saveExtra.replace(/^\+/, '') || null,
      parts: parts({ label: ability.toUpperCase(), value: mod(ability), keep: true }, { label: 'Proficiency', value: saves.includes(ability) ? pb : 0 },
        { label: 'Magic items', value: items.saves }, { label: 'Item bonuses', value: save.value }, { label: 'Spells', value: buffs.saves })
    });
  }
  for (const [skill, ability] of Object.entries(rules.SKILLS)) {
    const proficient = skills.includes(skill);
    const bonus = mod(ability) + (proficient ? pb : jack) + (expertise.includes(skill) ? pb : 0) + items.checks +
      Math.max(featureBonus.skills[skill] || 0, featureBonus.checks[ability] || 0);
    const item = fromItems({ type: 'skill', skill, ability });
    add(`skill:${skill}`, `${skill} (${ability.toUpperCase()})`, d20(bonus + item.value), 'check', {
      ...item,
      parts: parts({ label: ability.toUpperCase(), value: mod(ability), keep: true },
        proficient ? { label: 'Proficiency', value: pb } : { label: 'Jack of All Trades (½ proficiency)', value: jack },
        { label: 'Expertise', value: expertise.includes(skill) ? pb : 0 }, { label: 'Magic items', value: items.checks },
        { label: 'Features', value: Math.max(featureBonus.skills[skill] || 0, featureBonus.checks[ability] || 0) }, { label: 'Item bonuses', value: item.value })
    });
  }
  const initiative = rules.initiativeOf({ classes, sheetData });
  add('initiative', 'Initiative', d20(initiative.total), 'initiative', { ...fromItems({ type: 'initiative' }), parts: parts(...initiative.parts.map((part, index) => ({ ...part, keep: index === 0 }))) });
  // Concentration save: the Constitution save, against the oldest waiting DC.
  // War Caster and Eldritch Mind give Advantage.
  const concentrating = rules.readSpellcasting(sheetData).concentration;
  if (concentrating) {
    const waiting = concentrating.checks || [];
    const con = options.get('save:con');
    const advantage = [
      ...(con.advantage || []),
      rules.collectCharacterFeats(sheetData).some(feat => rules.featName(feat) === 'War Caster') ? 'War Caster' : null,
      Array.isArray(sheetData.invocations) && sheetData.invocations.some(entry => entry && entry.name === 'Eldritch Mind') ? 'Eldritch Mind' : null,
      (concentrating.metamagic || []).includes('Extended Spell') ? 'Extended Spell' : null
    ].filter(Boolean);
    add('concentration', `Concentration save (${concentrating.spell}${waiting.length ? `, DC ${waiting[0]}` : ''})`, con.formula, 'save',
      { ...(advantage.length ? { advantage } : {}), ...(con.disadvantage ? { disadvantage: con.disadvantage } : {}), parts: con.parts, extraDice: con.extraDice });
  }

  const combat = buildCharacterCombat(character, sheetData);
  combat.attacks.forEach((attack, index) => {
    if (attack.needsType) return;
    add(`attack:${index}:hit`, `${attack.name} attack`, d20(Number(attack.attackBonus)) + (attack.hitDice || ''), 'attack', {
      parts: attack.hitParts ? parts(...attack.hitParts.map((part, i) => ({ ...part, keep: i === 0 }))) : undefined,
      extraDice: attack.hitDice ? String(attack.hitDice).replace(/^\+/, '') : null
    });
    const damage = parseDamage(attack.damage);
    if (damage) {
      add(`attack:${index}:damage`, `${attack.name} damage (${damage.type})`, damage.formula, 'damage', {
        parts: attack.damageParts && attack.damageDie
          ? [{ label: `${attack.damageDie} (${attack.weapon || attack.name})`, dice: true }, ...parts(...attack.damageParts),
            ...(attack.otherDamage || []).map(part => ({ label: `${part.dice} ${part.type}`, dice: true }))]
          : undefined
      });
      if (damage.twoHanded) add(`attack:${index}:damage2`, `${attack.name} damage, two-handed (${damage.type})`, damage.twoHanded, 'damage');
      // The extra Light attack (no ability modifier unless negative / Two-Weapon Fighting).
      // Sneak Attack: the weapon's damage plus the Sneak Attack dice, one roll.
      const sneak = attack.sneakAttack && parseDamage(attack.sneakAttack.damage);
      if (sneak) add(`attack:${index}:sneak`, `${attack.name} damage + Sneak Attack (${sneak.type})`, sneak.formula, 'damage');
      const offHand = attack.offHand && parseDamage(attack.offHand.damage);
      if (offHand) add(`attack:${index}:offhand`, `${attack.name} damage, ${attack.offHand.label || 'off-hand'} (${offHand.type})`, offHand.formula, 'damage');
    }
  });
  // Wild Shape: STR, DEX and CON (and what uses them) are the beast's now.
  const form = activeWildShape(character, sheetData);
  if (form && !form.missing) {
    for (const ability of ['str', 'dex', 'con']) {
      add(`check:${ability}`, `${ABILITY_NAMES[ability]} check (${form.name})`, d20(form.mods[ability]), 'check');
      add(`save:${ability}`, `${ABILITY_NAMES[ability]} save (${form.name})`, d20(form.saves[ability] + buffs.saves) + saveExtra, 'save');
    }
    for (const [skill, ability] of Object.entries(rules.SKILLS)) {
      const current = Number(options.get(`skill:${skill}`).formula.replace('1d20', '')) || 0;
      const bonus = ['str', 'dex', 'con'].includes(ability) ? form.skills[skill] : Math.max(current, form.skills[skill]);
      add(`skill:${skill}`, `${skill} (${ability.toUpperCase()}, ${form.name})`, d20(bonus), 'check');
    }
    add('initiative', `Initiative (${form.name})`, d20(form.initiative), 'initiative');
    form.attacks.forEach((attack, index) => {
      add(`beast:${index}:hit`, `${form.name}: ${attack.name} attack`, d20(attack.attackBonus) + attackDice, 'attack');
      add(`beast:${index}:damage`, `${form.name}: ${attack.name} damage (${attack.damage.type})`, attack.damage.formula, 'damage');
      attack.damage.others.forEach((other, otherIndex) => {
        add(`beast:${index}:other:${otherIndex}`, `${form.name}: ${attack.name} ${other.kind === 'or' ? 'other' : 'extra'} damage (${other.type})`, other.formula, 'damage');
      });
    });
  }
  const starry = starryFormState(character, sheetData);
  if (starry) {
    const [archer, chalice] = starry.constellations;
    if (starry.active === 'Archer') {
      add('starry:archer:hit', 'Starry Form: Luminous Arrow attack', d20(archer.attack.attackBonus), 'attack');
      add('starry:archer:damage', 'Starry Form: Luminous Arrow damage (Radiant)', archer.attack.damage.formula, 'damage');
    }
    if (starry.active === 'Chalice') add('starry:chalice:heal', 'Starry Form: Chalice healing', chalice.healing, 'damage');
    if (starry.cosmicOmen) add('omen:d6', `Cosmic Omen (${starry.cosmicOmen === 'weal' ? 'Weal: add' : 'Woe: subtract'})`, '1d6', 'damage');
  }
  // The familiar, while it is here: its own checks, saves and initiative (and
  // attacks only with Pact of the Chain). Its initiative goes to its own row
  // in the fight (option.companionId).
  const familiar = activeFamiliar(character, sheetData);
  if (familiar) {
    const name = familiar.name;
    for (const option of rules.creatureRollOptions(familiar.block).values()) {
      const attackRoll = option.id.startsWith('actions:') || option.id.startsWith('bonusActions:') || option.id.startsWith('reactions:');
      if (attackRoll && !familiar.block.canAttack) continue;
      // A steed shares its rider's initiative (rollForCharacter records it).
      if (option.kind === 'initiative' && familiar.isSteed) continue;
      add(`familiar:${option.id}`, `${name}: ${option.label}`.slice(0, MAX_LABEL), option.formula, option.kind, { companionId: familiar.id });
    }
    for (const entry of [...familiar.block.bonusActions, ...familiar.block.reactions]) {
      if (entry.roll) add(entry.roll.id, `${name}: ${entry.name.replace(/ \(.*\)$/, '')} (${entry.roll.type})`.slice(0, MAX_LABEL), entry.roll.formula, 'damage');
    }
  }
  // Dice of limited-use features (Infernal Wound, Hellfire Orb, Soul Siphon, ...).
  try {
    const context = rules.deriveVitalsContext({ species: character.race, sheetData, classRows: classes });
    for (const resource of context.resources || []) {
      for (const roll of resource.rolls || []) add(`resource:${resource.key}:${roll.key}`, roll.label, roll.formula, 'damage');
    }
  } catch {
    // Characters without valid class levels have no feature dice.
  }
  const sources = rules.getSpellSources({ classes, species: character.race, sheetData });
  // Custom item properties that roll (rules/itemSpells.js): "itemProp:<id>:attack",
  // ":damage", ":heal". Their own attack and DC, or the character's.
  const mainSource = sources.find(source => source.kind === 'class');
  const rollContext = { pb, mod, spell: mainSource ? { saveDc: mainSource.saveDc, attackBonus: mainSource.attackBonus } : null };
  for (const row of rules.customItemRows(sheetData)) {
    for (const property of (row && Array.isArray(row.properties) ? row.properties : [])) {
      if (!property || !property.roll || !property.id) continue;
      const roll = property.roll;
      const numbers = rules.propertyRollNumbers(roll, rollContext);
      const name = `${property.name} (${row.nickname || row.name})`;
      if (numbers.attackBonus !== null) add(`itemProp:${property.id}:attack`, `${name} attack`.slice(0, MAX_LABEL), d20(numbers.attackBonus) + attackDice, 'attack');
      if (roll.damage && roll.damage.length) {
        add(`itemProp:${property.id}:damage`, `${name} — ${roll.damage.map(part => part.type).join(' + ')}`.slice(0, MAX_LABEL), roll.damage.map(part => part.dice).join('+').replace(/\+-/g, '-'), 'damage');
      }
      if (roll.healing) add(`itemProp:${property.id}:heal`, `${name} — healing`.slice(0, MAX_LABEL), roll.healing, 'damage');
    }
  }
  const lastCast = recentCast(sheetData);
  for (const source of sources) {
    if (options.has(`spell:${source.key}`)) continue;
    const spellMod = source.ability ? mod(source.ability) : 0;
    const rest = source.attackBonus - spellMod;
    // The spell just cast with Metamagic, so the table sees it ("— Fire Bolt (Quickened Spell)").
    const cast = lastCast && lastCast.source === source.key && lastCast.metamagic.length && /spell attack/i.test((rules.findSpell(lastCast.spell) || {}).description || '') ? ` — ${lastCast.spell} (${lastCast.metamagic.join(', ')})` : '';
    add(`spell:${source.key}`, `${source.label} spell attack${cast}`.slice(0, MAX_LABEL), d20(source.attackBonus) + attackDice, 'attack', {
      parts: parts(source.ability ? { label: source.ability.toUpperCase(), value: spellMod, keep: true } : null, { label: rest === pb ? 'Proficiency' : 'Proficiency and bonuses', value: rest }),
      extraDice: attackDice.replace(/^\+/, '') || null,
      // Innate Sorcery: Advantage on Sorcerer spell attacks.
      ...(source.innateSorcery ? { advantage: ['Innate Sorcery'] } : {})
    });
  }
  return options;
}

// "spelldice:<source key>|<spell>|<slot level>|<n>": the n-th dice in the
// spell's text, scaled to the slot (cantrips: the character's level) and with
// the source's spellcasting modifier where the text adds it (rules/spellDice.js).
function spellDiceOption(character, spec) {
  const [sourceKey, spellName, level, index] = String(spec).split('|');
  const sheetData = readSheet(character.sheet_data);
  const classes = classesOf(character);
  const source = rules.getSpellSources({ classes, species: character.race, sheetData }).find(entry => entry.key === sourceKey);
  const spell = rules.findSpell(spellName);
  if (!source || !spell) throw new Error('That roll is not on this character sheet.');
  const slotLevel = spell.level === 0 ? 0 : Math.min(9, Math.max(spell.level, Number(level) || spell.level));
  const characterLevel = classes.reduce((sum, row) => sum + row.level, 0) || character.level || 1;
  const modifier = source.ability ? rules.abilityModifier(rules.effectiveAbilityScore(sheetData, source.ability)) : 0;
  const damageBonus = rules.hasAgonizingBlast(sheetData, source.key, spell.name)
    ? rules.abilityModifier(rules.effectiveAbilityScore(sheetData, 'cha')) : 0;
  // Items in use that add to healing spells (rules/itemBonuses.js).
  const healing = rules.spellHealingBonus(sheetData);
  const dice = rules.spellDice(spell, { slotLevel, characterLevel, modifier, damageBonus, healingBonus: healing.formula })[Number(index)];
  if (!dice) throw new Error('That roll is not on this character sheet.');
  // Cast with Metamagic a moment ago: say so; Transmuted Spell changes the type.
  const lastCast = recentCast(sheetData);
  const metamagic = lastCast && lastCast.source === source.key && lastCast.spell === spell.name ? lastCast : null;
  const type = dice.type && metamagic && metamagic.transmuteTo && rules.TRANSMUTED_TYPES.includes(dice.type) ? metamagic.transmuteTo : dice.type;
  const label = `${spell.name}${spell.level ? ` (level ${slotLevel})` : ''}${type ? ` — ${type}` : ''}` +
    (metamagic && metamagic.metamagic.length ? ` (${metamagic.metamagic.join(', ')})` : '') +
    (dice.healing && healing.formula ? ` (with ${healing.items.join(', ')})` : '');
  return { id: 'spelldice', label: label.slice(0, MAX_LABEL), formula: dice.formula, kind: 'damage' };
}

// The last spell cast, if within the last 10 minutes (spellcasting.lastCast,
// db/spells.js): its Metamagic names the rolls that follow it.
const RECENT_CAST_MS = 10 * 60 * 1000;
function recentCast(sheetData) {
  const last = rules.readSpellcasting(sheetData).lastCast;
  if (!last || !last.spell || !(Date.now() - Number(last.at) < RECENT_CAST_MS)) return null;
  return { ...last, metamagic: Array.isArray(last.metamagic) ? last.metamagic : [] };
}

// Debug mode on the sheet: every roll this character has, with its parts.
function rollBreakdowns({ characterId, user }) {
  const character = loadCharacter(characterId);
  if (!canRollFor(character, user)) throw new Error('Forbidden.');
  return [...rollOptions(character).values()].map(option => ({
    id: option.id, label: option.label, formula: option.formula, kind: option.kind,
    parts: option.parts || null, breakdown: breakdownText(option),
    advantage: option.advantage || null, disadvantage: option.disadvantage || null
  }));
}

// Jack of All Trades (Bard 2): the sheet adds half the proficiency bonus to
// skills the character isn't proficient in, as the rolls do.
function hasJackOfAllTrades(character) {
  return hasFeature(classesOf(character), 'Jack of All Trades');
}

function loadCharacter(characterId) {
  const id = Number(characterId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid character ID.');
  const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  if (!character) throw new Error('Character not found.');
  return character;
}

// The owner, admins, and the DM of a running adventure the character is in.
function canRollFor(character, user) {
  if (!user) return false;
  if (user.role === 'admin' || character.player_id === Number(user.id)) return true;
  return Boolean(db.prepare(`
    SELECT 1 FROM adventure_party ap JOIN adventures a ON a.id = ap.adventure_id
    WHERE ap.character_id = ? AND a.status = 'active' AND a.dm_player_id = ?
  `).get(character.id, Number(user.id)));
}

function rollView(row) {
  const detail = JSON.parse(row.detail);
  return {
    id: row.id,
    characterId: row.character_id,
    character: row.character_name,
    player: row.player_tag || null,
    label: row.label,
    formula: row.formula,
    mode: row.mode,
    total: row.total,
    natural: detail.natural,
    text: detail.text,
    // initiative, check, save, attack, damage, custom (Owlbear puts initiative in the tracker).
    kind: detail.kind || null,
    // The dice colour the roller had picked then (DICE_COLORS), or null.
    color: diceColorView(detail.color),
    critical: Boolean(detail.critical),
    // How the bonus adds up ("1d20+5 = d20 + DEX +2 + ..."), for debug mode.
    breakdown: detail.breakdown || null,
    private: Boolean(row.private),
    createdAt: row.created_at
  };
}

const ROLL_QUERY = `
  SELECT r.*, c.name AS character_name, p.discord_tag AS player_tag
  FROM dice_rolls r JOIN characters c ON c.id = r.character_id LEFT JOIN players p ON p.id = r.player_id
`;

// request: { roll: optionId } or { formula, label }; mode; critical; private.
function rollForCharacter({ characterId, user, request = {} }) {
  const character = loadCharacter(characterId);
  if (!canRollFor(character, user)) throw new Error('Forbidden.');
  let mode = MODES.includes(request.mode) ? request.mode : 'normal';
  let option;
  if (request.roll) {
    option = String(request.roll).startsWith('spelldice:')
      ? spellDiceOption(character, String(request.roll).slice('spelldice:'.length))
      : rollOptions(character).get(String(request.roll));
    if (!option) throw new Error('That roll is not on this character sheet.');
    // An item's Advantage / Disadvantage joins the roller's choice; one of
    // each cancels out (2024 rules).
    const itemAdvantage = (option.advantage || []).length > 0;
    const itemDisadvantage = (option.disadvantage || []).length > 0;
    if (itemAdvantage || itemDisadvantage) {
      const advantage = itemAdvantage || mode === 'advantage';
      const disadvantage = itemDisadvantage || mode === 'disadvantage';
      mode = advantage && disadvantage ? 'normal' : advantage ? 'advantage' : 'disadvantage';
      const notes = [
        itemAdvantage ? `Advantage: ${option.advantage.join(', ')}` : null,
        itemDisadvantage ? `Disadvantage: ${option.disadvantage.join(', ')}` : null
      ].filter(Boolean);
      option = { ...option, label: `${option.label} (${notes.join('; ')})`.slice(0, MAX_LABEL) };
    }
  } else {
    const label = String(request.label || '').trim().slice(0, MAX_LABEL) || 'Roll';
    option = { id: 'custom', label, formula: String(request.formula || ''), kind: 'custom' };
  }
  const critical = Boolean(request.critical) && (option.kind === 'damage' || option.kind === 'custom');
  const result = rules.rollFormula(option.formula, { mode: option.kind === 'damage' ? 'normal' : mode, critical });
  const detail = { text: rules.describeRoll(result), natural: result.natural, critical, parts: result.parts, kind: option.kind, color: diceColorOf(user.id), breakdown: breakdownText(option) };
  // context: what the roll is for, e.g. "Skill challenge: Escape the gnolls".
  const context = typeof request.context === 'string' && request.context.trim() ? `${request.context.trim()}: ` : '';
  const label = `${context}${critical ? `${option.label} — critical` : option.label}`.slice(0, MAX_LABEL);
  const id = Number(db.prepare(`
    INSERT INTO dice_rolls (character_id, player_id, label, formula, mode, total, detail, private)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(character.id, Number(user.id) > 0 ? Number(user.id) : null, label, result.formula,
    option.kind === 'damage' ? 'normal' : mode, result.total, JSON.stringify(detail), request.private ? 1 : 0).lastInsertRowid);
  // A Concentration save settles the oldest waiting check: below the DC ends it.
  let concentration = null;
  if (option.id === 'concentration') {
    const sheetData = readSheet(loadCharacter(character.id).sheet_data);
    const state = rules.readSpellcasting(sheetData);
    if (state.concentration && (state.concentration.checks || []).length) {
      const resolved = rules.resolveConcentrationCheck(state, result.total >= state.concentration.checks[0]);
      db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify({ ...sheetData, spellcasting: resolved.state }), character.id);
      // Spells it held on others end with it.
      if (!resolved.kept) require('./spellEffects').pruneSpellEffects();
      concentration = { spell: resolved.spell, dc: resolved.dc, kept: resolved.kept };
    }
  }
  // Initiative during a running encounter: the fight's turn order gets it.
  if (option.kind === 'initiative' && option.companionId) {
    require('./encounters').recordFamiliarInitiative(option.companionId, character.id, result.total);
  } else if (option.kind === 'initiative') {
    require('./encounters').recordInitiativeRoll(character.id, result.total);
    const companion = activeFamiliar(character, readSheet(character.sheet_data));
    if (companion && companion.isSteed) require('./encounters').recordFamiliarInitiative(companion.id, character.id, result.total);
    // A running skill challenge's turn order too.
    require('./skillChallenges').recordChallengeInitiative(character.id, result.total);
  }
  const view = rollView(db.prepare(`${ROLL_QUERY} WHERE r.id = ?`).get(id));
  return concentration ? { ...view, concentration } : view;
}

// The latest rolls of these characters. Private rolls only for those who may
// see them (the roller, admins, the adventure's DM).
function getRecentRolls({ characterIds, limit = 30, showPrivate = false, viewerId = null }) {
  const ids = [...new Set(characterIds.map(Number))].filter(Number.isSafeInteger);
  if (!ids.length) return [];
  return db.prepare(`${ROLL_QUERY} WHERE r.character_id IN (${ids.map(() => '?').join(',')}) ORDER BY r.id DESC LIMIT ?`)
    .all(...ids, Math.min(100, Number(limit) || 30))
    .map(rollView)
    .map(roll => (roll.private && !showPrivate && !(viewerId && isRoller(roll.id, viewerId))
      ? { ...roll, total: null, formula: '', text: 'Private roll for the DM', natural: null, breakdown: null }
      : roll));
}

function isRoller(rollId, playerId) {
  return Boolean(db.prepare('SELECT 1 FROM dice_rolls WHERE id = ? AND player_id = ?').get(rollId, Number(playerId)));
}

function getCharacterRolls({ characterId, user, limit }) {
  const character = loadCharacter(characterId);
  if (!canRollFor(character, user)) throw new Error('Forbidden.');
  return getRecentRolls({ characterIds: [character.id], limit, showPrivate: true });
}

// ─── Roll history and stats per die ────────────────────────────────────────

// The dice the Rolls History and Analytics tabs follow.
const TRACKED_DICE = [20, 4, 6, 8, 10, 12, 100];

// The faces of one die size in a logged roll: [{ value, kept }]
// ("4d6kh3" or advantage: the dropped dice have kept: false).
function dieFaces(detailJson, sides) {
  let detail;
  try {
    detail = JSON.parse(detailJson);
  } catch {
    return [];
  }
  const faces = [];
  for (const part of detail.parts || []) {
    const match = String(part.dice || '').match(/^\d+d(\d+)$/);
    if (!match || Number(match[1]) !== sides) continue;
    (part.rolls || []).forEach((value, index) => faces.push({ value, kept: (part.kept || []).includes(index) }));
  }
  return faces;
}

// Panel rolls that included the die, newest first, for the Rolls History tab.
// Private rolls show their numbers only to admins (showPrivate) and the roller.
function getSheetRollsByDie({ sides = 20, limit = 100, showPrivate = false, viewerId = null } = {}) {
  return db.prepare(`${ROLL_QUERY} ORDER BY r.id DESC LIMIT 2000`).all()
    .map(row => ({ row, faces: dieFaces(row.detail, sides) }))
    .filter(entry => entry.faces.length)
    .slice(0, limit)
    .map(({ row, faces }) => {
      const hidden = row.private && !showPrivate && !(viewerId && row.player_id === Number(viewerId));
      return {
        id: row.id,
        createdAt: row.created_at,
        character: row.character_name,
        player: row.player_tag,
        label: row.label,
        formula: hidden ? '' : row.formula,
        mode: row.mode,
        private: Boolean(row.private),
        faces: hidden ? [] : faces,
        total: hidden ? null : row.total
      };
    });
}

// Every face of the die rolled in the panel (dropped dice too), for stats.
function getSheetDieFaces(sides) {
  return db.prepare('SELECT detail FROM dice_rolls WHERE detail LIKE ?').all(`%d${sides}"%`)
    .flatMap(row => dieFaces(row.detail, sides).map(face => face.value))
    .filter(value => Number.isInteger(value) && value >= 1 && value <= sides);
}

const getSheetD20Rolls = options => getSheetRollsByDie({ ...options, sides: 20 });
const getSheetD20Faces = () => getSheetDieFaces(20);

// ─── Owlbear Rodeo keys ─────────────────────────────────────────────────────

function getVttKey({ playerId, regenerate = false }) {
  const id = Number(playerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Only player accounts can connect to Owlbear Rodeo.');
  const existing = db.prepare('SELECT key FROM vtt_keys WHERE player_id = ?').get(id);
  if (existing && !regenerate) return existing.key;
  const key = crypto.randomBytes(24).toString('base64url');
  db.prepare(`INSERT INTO vtt_keys (player_id, key) VALUES (?, ?)
    ON CONFLICT(player_id) DO UPDATE SET key = excluded.key, created_at = CURRENT_TIMESTAMP, last_used_at = NULL`).run(id, key);
  return key;
}

// The extension asks for the rolls a player made after `after` (a roll id).
// Without `after` it learns the latest id, so old rolls are not replayed.
// The player a key belongs to (and the key is marked as used).
function vttPlayerForKey(key) {
  const row = typeof key === 'string' && key.length >= 16
    ? db.prepare('SELECT v.player_id, p.discord_tag FROM vtt_keys v JOIN players p ON p.id = v.player_id WHERE v.key = ?').get(key)
    : null;
  if (!row) throw new Error('Unknown key. Copy it again from the panel.');
  return row;
}

// The DM's key also gets the monster rolls they revealed (afterReveal: the
// last one seen), so the party sees them in Owlbear too.
// Free rolls after afterFree (a free_rolls id); without it, only the latest id.
function freeRollsFeed(playerId, afterFree) {
  const latestFree = db.prepare('SELECT MAX(id) AS id FROM free_rolls WHERE player_id = ?').get(playerId).id || 0;
  const since = Number(afterFree);
  if (afterFree === undefined || afterFree === null || afterFree === '' || !Number.isSafeInteger(since) || since < 0) return { latestFree, freeRolls: [] };
  const freeRolls = db.prepare(`${FREE_ROLL_QUERY} WHERE r.player_id = ? AND r.id > ? ORDER BY r.id LIMIT 20`).all(playerId, since).map(freeRollView);
  return { latestFree, freeRolls };
}

function getVttRolls({ key, after, afterReveal, afterFree }) {
  const row = vttPlayerForKey(key);
  db.prepare('UPDATE vtt_keys SET last_used_at = CURRENT_TIMESTAMP WHERE player_id = ?').run(row.player_id);
  const latest = db.prepare('SELECT MAX(id) AS id FROM dice_rolls WHERE player_id = ?').get(row.player_id).id || 0;
  const monsters = require('./encounters').getVttMonsterRolls({ playerId: row.player_id, afterReveal });
  const since = Number(after);
  const diceColor = diceColorView(diceColorOf(row.player_id));
  if (!Number.isSafeInteger(since) || since < 0) return { player: row.discord_tag, diceColor, latest, rolls: [], ...monsters, ...freeRollsFeed(row.player_id, afterFree) };
  const rolls = db.prepare(`${ROLL_QUERY} WHERE r.player_id = ? AND r.id > ? ORDER BY r.id LIMIT 20`)
    .all(row.player_id, since).map(rollView);
  return { player: row.discord_tag, diceColor, latest, rolls, ...monsters, ...freeRollsFeed(row.player_id, afterFree) };
}

// ─── Free rolls: dice with no character sheet behind them ──────────────────
// The DM's dice tray in the panel (the adventure table) or in Owlbear's Dice
// window. Kept in free_rolls, so the roller's Owlbear key sends them to the
// room. request: { formula, label, mode, private, roller } — roller: the name
// shown ("DM" by default for a DM, else the account's tag).

function freeRollView(row) {
  const detail = JSON.parse(row.detail);
  return {
    id: `free-${row.id}`,
    freeId: row.id,
    character: row.roller,
    player: row.player_tag || null,
    label: row.label,
    formula: row.formula,
    mode: row.mode,
    total: row.total,
    natural: detail.natural,
    text: detail.text,
    kind: 'custom',
    color: diceColorView(detail.color),
    private: Boolean(row.private),
    free: true,
    createdAt: row.created_at
  };
}

const FREE_ROLL_QUERY = 'SELECT r.*, p.discord_tag AS player_tag FROM free_rolls r LEFT JOIN players p ON p.id = r.player_id';

function rollFree({ playerId, isDm = false, request = {} }) {
  const id = Number(playerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Only player accounts roll free dice (they reach Owlbear with their key).');
  const player = db.prepare('SELECT id, discord_tag FROM players WHERE id = ?').get(id);
  if (!player) throw new Error('Unknown player.');
  const mode = MODES.includes(request.mode) ? request.mode : 'normal';
  const result = rules.rollFormula(String(request.formula || ''), { mode });
  const label = String(request.label || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL) || result.formula;
  const roller = String(request.roller || '').replace(/\s+/g, ' ').trim().slice(0, 40) || (isDm ? 'DM' : player.discord_tag);
  const detail = { text: rules.describeRoll(result), natural: result.natural, parts: result.parts, color: diceColorOf(id) };
  const rowId = Number(db.prepare(`
    INSERT INTO free_rolls (player_id, roller, label, formula, mode, total, detail, private) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, roller, label, result.formula, mode, result.total, JSON.stringify(detail), request.private ? 1 : 0).lastInsertRowid);
  return freeRollView(db.prepare(`${FREE_ROLL_QUERY} WHERE r.id = ?`).get(rowId));
}

// A player who DMs an adventure that is running (their free rolls show as "DM").
function isActiveAdventureDm(user) {
  return Boolean(user && Number(user.id) > 0 && db.prepare("SELECT 1 FROM adventures WHERE dm_player_id = ? AND status = 'active'").get(Number(user.id)));
}

// From Owlbear's Dice window, with the key.
function rollFreeVtt({ key, request = {} }) {
  const player = vttPlayerForKey(key);
  return rollFree({ playerId: player.player_id, request });
}

module.exports = {
  rollFree,
  isActiveAdventureDm,
  rollFreeVtt,
  DICE_COLORS,
  diceColorOf,
  setDiceColor,
  diceColorChoices,
  diceColorView,
  rollOptions,
  rollForCharacter,
  rollBreakdowns,
  hasJackOfAllTrades,
  breakdownText,
  getRecentRolls,
  getCharacterRolls,
  getVttKey,
  getVttRolls,
  vttPlayerForKey,
  TRACKED_DICE,
  getSheetRollsByDie,
  getSheetDieFaces,
  getSheetD20Rolls,
  getSheetD20Faces,
  canRollFor
};

// db/spells.js — Character spells: choosing, preparing and casting, together
// with the spell slot or gold that each change spends, in one transaction.

'use strict';

const { db } = require('./connection');
const rules = require('../rules');
const { formatCp } = require('../currency');
const { getCharacterClasses } = require('./characters');
const { recordLevelPicks, settleLevelPicks } = require('./levelLog');
const { applyBuff, buffTargets } = require('./spellEffects');
const crypto = require('crypto');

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

// The shape the rules engine expects.
function spellCharacter(character, sheetData) {
  const rows = getCharacterClasses(character.id);
  const classes = rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass || null, level: character.level }];
  return { classes, species: character.race, sheetData };
}

function vitalsFor(spellChar) {
  const context = rules.deriveVitalsContext({
    species: spellChar.species, sheetData: spellChar.sheetData, classRows: spellChar.classes
  });
  return { context, vitals: rules.normalizeVitals(spellChar.sheetData, context.hpMax) };
}

// The dice in each spell's text, scaled per slot level (rules/spellDice.js):
// { sourceKey: { spell: { slotLevel: [formula, ...] } } }, for the clickable
// dice in the spell text and the concentration bar.
function spellDiceView(spellChar, sources) {
  const characterLevel = spellChar.classes.reduce((sum, row) => sum + (row.level || 0), 0) || 1;
  const healingBonus = rules.spellHealingBonus(spellChar.sheetData).formula;
  const out = {};
  for (const source of sources) {
    const modifier = source.ability ? rules.abilityModifier(rules.effectiveAbilityScore(spellChar.sheetData, source.ability)) : 0;
    const names = new Set([...(source.cantrips || []), ...(source.prepared || []), ...(source.alwaysPrepared || []),
      ...(source.spellbook || []).map(entry => entry.name)]);
    const cha = rules.abilityModifier(rules.effectiveAbilityScore(spellChar.sheetData, 'cha'));
    const spells = {};
    for (const name of names) {
      const spell = rules.findSpell(name);
      const damageBonus = rules.hasAgonizingBlast(spellChar.sheetData, source.key, name) ? cha : 0;
      if (!spell || !rules.spellDice(spell, { slotLevel: spell.level, characterLevel, modifier, damageBonus }).length) continue;
      spells[name] = Object.fromEntries(rules.spellDiceLevels(spell).map(level => [level,
        rules.spellDice(spell, { slotLevel: level, characterLevel, modifier, damageBonus, healingBonus }).map(entry => entry.formula)]));
    }
    out[source.key] = spells;
  }
  return out;
}

function buildView(character, sheetData) {
  const spellChar = spellCharacter(character, sheetData);
  const view = rules.buildSpellsView(spellChar, rules.readSpellcasting(sheetData));
  let slots = [];
  let pact = null;
  try {
    const { context, vitals } = vitalsFor(spellChar);
    const vitalsView = rules.buildVitalsView(vitals, context);
    slots = vitalsView.spellSlots;
    pact = vitalsView.pact;
  } catch {
    // Characters without valid class levels have no slots to show.
  }
  // Buff spells this character can cast, and on whom (rules/buffs.js).
  const names = new Set(view.sources.flatMap(source => [...(source.cantrips || []), ...(source.prepared || []), ...(source.alwaysPrepared || [])]));
  const buffs = Object.fromEntries([...names].filter(name => rules.isBuff(name)).map(name => {
    const spell = rules.findSpell(name);
    const targeting = rules.buffTargeting(name, spell ? spell.level : 1);
    return [name, { selfOnly: targeting.selfOnly, text: rules.BUFFS[name].text, maxBySlot: Object.fromEntries(
      Array.from({ length: 10 }, (_, slot) => [slot, rules.buffTargeting(name, slot).max]).map(([slot, max]) => [slot, Number.isFinite(max) ? max : 99])
    ) }];
  }));
  return {
    ...view, slots, pact, goldCp: character.gold_cp, buffs, buffTargets: Object.keys(buffs).length ? buffTargets(character.id) : [],
    spellDice: spellDiceView(spellChar, view.sources),
    metamagic: metamagicView(spellChar, names, sheetData)
  };
}

// The Sorcerer's Metamagic for the sheet: the known options, which fit each
// spell, the Sorcery Points left and the spell just cast (for Empowered and
// Seeking). Null below Sorcerer level 2.
function metamagicView(spellChar, names, sheetData) {
  const limit = rules.metamagicLimit(spellChar.classes);
  if (!limit) return null;
  const known = rules.knownMetamagic(spellChar.classes, sheetData);
  const state = rules.readSpellcasting(sheetData);
  let pointsLeft = 0;
  try {
    const { context, vitals } = vitalsFor(spellChar);
    const points = (context.resources || []).find(item => item.key === 'sorceryPoints');
    if (points) pointsLeft = points.max - Math.min(points.max, vitals.resourcesUsed.sorceryPoints || 0);
  } catch {
    // No valid class levels: no points.
  }
  const innate = Array.isArray(sheetData.activeEffects) && sheetData.activeEffects.includes('innateSorcery');
  const bySpell = {};
  const types = {};
  for (const name of names) {
    const spell = rules.findSpell(name);
    if (!spell) continue;
    const fits = rules.metamagicFor(spell, known);
    if (fits.cast.length) bySpell[name] = fits.cast;
    if (fits.cast.includes('Transmuted Spell')) types[name] = rules.metamagicDamageTypes(spell);
  }
  const last = state.lastCast && Date.now() - Number(state.lastCast.at) < 10 * 60 * 1000 ? state.lastCast : null;
  const lastSpell = last && rules.findSpell(last.spell);
  return {
    limit,
    known,
    allowance: (state.changes[rules.METAMAGIC_CHANGE_KEY] || {}).swaps || 0,
    options: rules.metamagicOptions(),
    pointsLeft,
    // Sorcery Incarnate: two options per spell while Innate Sorcery is on.
    perSpell: innate && rules.sorcererLevel(spellChar.classes) >= 7 ? 2 : 1,
    bySpell,
    damageTypes: types,
    transmutedTypes: rules.TRANSMUTED_TYPES,
    lastCast: lastSpell ? {
      source: last.source, spell: last.spell, slotLevel: last.slotLevel, metamagic: last.metamagic || [], transmuteTo: last.transmuteTo || null,
      after: rules.metamagicFor(lastSpell, known).after
    } : null
  };
}

function getCharacterSpells({ id, player_id, is_admin }) {
  const character = loadCharacter(id, player_id, is_admin);
  return buildView(character, readSheet(character.sheet_data));
}

function findSource(spellChar, key) {
  const source = rules.getSpellSources(spellChar).find(item => item.key === key);
  if (!source) throw new Error('This character has no such spellcasting feature.');
  return source;
}

// request: { cantrips, prepared, addToSpellbook, copyAddedSpells }
function chooseCharacterSpells({ id, player_id, is_admin, source: sourceKey, request }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const spellChar = spellCharacter(character, sheetData);
    const source = findSource(spellChar, sourceKey);
    const { state, copyCostGp } = rules.chooseSpells(rules.readSpellcasting(sheetData), source, request);
    const costCp = copyCostGp * 100;
    if (costCp > character.gold_cp) {
      throw new Error(`Copying costs ${copyCostGp} GP, but ${character.name} has only ${formatCp(character.gold_cp)}.`);
    }
    const nextSheet = { ...sheetData, spellcasting: state };
    db.prepare('UPDATE characters SET sheet_data = ?, gold_cp = gold_cp - ? WHERE id = ?')
      .run(JSON.stringify(nextSheet), costCp, character.id);
    recordLevelPicks({ characterId: character.id, before: spellChar, after: { ...spellChar, sheetData: nextSheet } });
    return { copyCostGp, spells: buildView({ ...character, gold_cp: character.gold_cp - costCp }, nextSheet) };
  })();
}

// request: { source, spell, slotLevel | pact | free | ritual, targets: [characterIds],
//   metamagic: [names], transmuteTo }
// A buff spell (Bless, Haste, ...) goes on the targets: yourself and/or party members.
// Metamagic (rules/metamagic.js) spends its Sorcery Points with the slot; Twinned
// Spell casts it one level higher. The casting is kept as spellcasting.lastCast,
// so the rolls that follow name the Metamagic (db/dice.js).
function castCharacterSpell({ id, player_id, is_admin, request }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    if (character.status !== 'alive') throw new Error('Only living characters can cast spells.');
    const sheetData = readSheet(character.sheet_data);
    const spellChar = spellCharacter(character, sheetData);
    const result = rules.castSpell(rules.readSpellcasting(sheetData), rules.getSpellSources(spellChar), request || {});
    const metamagic = rules.metamagicForCast({
      classes: spellChar.classes, sheetData, spell: result.spell, request: request || {},
      innateSorcery: Array.isArray(sheetData.activeEffects) && sheetData.activeEffects.includes('innateSorcery')
    });
    const castLevel = result.slotChange && result.slotChange.level === 'pact'
      ? (rules.getSpellSlots(spellChar.classes).pact || {}).slotLevel || result.spell.level
      : result.slotChange ? result.slotChange.level : (result.castLevel || result.spell.level);
    // Twinned Spell: the spell's effective level rises by 1.
    const slotLevel = metamagic.twinned ? Math.min(9, castLevel + 1) : castLevel;
    const lastCast = {
      source: (request || {}).source, spell: result.spell.name, slotLevel,
      metamagic: metamagic.names, transmuteTo: metamagic.transmuteTo, at: Date.now()
    };
    // Each Concentration casting gets an id, so spells it put on others end with it;
    // its slot level scales the damage it deals later (Moonbeam, Spirit Guardians).
    const state = {
      ...(result.events.includes('concentrating')
        // Extended Spell: Advantage on the saves to keep it (db/dice.js).
        ? { ...result.state, concentration: { ...result.state.concentration, castId: crypto.randomUUID(), slotLevel, metamagic: metamagic.names } }
        : result.state),
      lastCast
    };
    let nextSheet = { ...sheetData, spellcasting: state };
    if (result.slotChange) {
      const { context, vitals } = vitalsFor(spellChar);
      const outcome = rules.applyVitalsAction(vitals, 'spendSlot', { level: result.slotChange.level }, context);
      nextSheet = { ...nextSheet, ...outcome.vitals };
    }
    if (metamagic.cost) {
      const { context } = vitalsFor(spellChar);
      const outcome = rules.applyVitalsAction(rules.normalizeVitals(nextSheet, context.hpMax), 'useResource', { key: 'sorceryPoints', amount: metamagic.cost }, context);
      nextSheet = { ...nextSheet, ...outcome.vitals };
    }
    // A spell paid with a class feature (Darkness: 1 Focus Point).
    if (result.resourceCost) {
      const { context } = vitalsFor(spellChar);
      const outcome = rules.applyVitalsAction(rules.normalizeVitals(nextSheet, context.hpMax), 'useResource', result.resourceCost, context);
      nextSheet = { ...nextSheet, ...outcome.vitals };
    }
    let buffedTargets = [];
    // False Life, Armor of Agathys: Temporary Hit Points on casting. Cast with
    // Fiendish Vigor (an invocation, no slot), False Life's dice roll their highest.
    let tempHp = null;
    const gives = rules.spellTempHp(result.spell.name, slotLevel);
    if (gives) {
      const source = rules.getSpellSources(spellChar).find(entry => entry.key === (request || {}).source);
      const maximized = result.spell.name === 'False Life' && source && source.kind === 'invocation';
      const roll = rules.rollFormula(gives.formula, maximized ? { rng: sides => sides } : {});
      const { context } = vitalsFor(spellChar);
      const before = rules.normalizeVitals(nextSheet, context.hpMax);
      const outcome = rules.applyVitalsAction(before, 'tempHp', { amount: roll.total }, context);
      nextSheet = { ...nextSheet, ...outcome.vitals };
      tempHp = { rolled: roll.total, text: rules.describeRoll(roll), maximized, kept: outcome.vitals.hpTemp, hadMore: before.hpTemp > roll.total };
    }
    if (rules.isBuff(result.spell.name)) {
      const applied = applyBuff({ caster: character, casterSheet: nextSheet, spell: result.spell, slotLevel, targetIds: (request || {}).targets });
      nextSheet = applied.casterSheet;
      buffedTargets = applied.targets;
    }
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return {
      spell: result.spell.name, slotLevel, events: result.events, slotChange: result.slotChange, targets: buffedTargets, tempHp,
      metamagic: metamagic.names.length ? { names: metamagic.names, cost: metamagic.cost, transmuteTo: metamagic.transmuteTo } : null,
      // E.g. a Death Point's extra effect, to show with the cast.
      note: (result.resourceCost && result.resourceCost.note) || null,
      spells: buildView(character, nextSheet)
    };
  })();
}

// Empowered or Seeking Spell on the spell just cast: 1 Sorcery Point, and the
// roll for the page to make (public/dice.js): Seeking rerolls the spell attack,
// Empowered rolls up to CHA modifier (min. 1) of the spell's damage dice again.
function useMetamagicAfter({ id, player_id, is_admin, option }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    if (character.status !== 'alive') throw new Error('Only living characters can cast spells.');
    const sheetData = readSheet(character.sheet_data);
    const spellChar = spellCharacter(character, sheetData);
    const name = String(option || '');
    const rule = rules.METAMAGIC[name];
    if (!rule || !rule.after) throw new Error('Choose Empowered Spell or Seeking Spell.');
    if (!rules.knownMetamagic(spellChar.classes, sheetData).includes(name)) throw new Error(`You don't know ${name}.`);
    const state = rules.readSpellcasting(sheetData);
    const last = state.lastCast;
    const spell = last && rules.findSpell(last.spell);
    if (!spell || !(Date.now() - Number(last.at) < 10 * 60 * 1000)) throw new Error('Cast the spell first: these go with the spell you just cast.');
    if (!rule.applies(spell)) throw new Error(`${name} can't be used on ${spell.name}.`);
    const { context } = vitalsFor(spellChar);
    const outcome = rules.applyVitalsAction(rules.normalizeVitals(sheetData, context.hpMax), 'useResource', { key: 'sorceryPoints', amount: rule.cost }, context);
    const used = [...new Set([...(last.metamagic || []), name])];
    const nextSheet = { ...sheetData, ...outcome.vitals, spellcasting: { ...state, lastCast: { ...last, metamagic: used } } };
    let roll;
    if (name === 'Seeking Spell') {
      roll = { roll: `spell:${last.source}`, context: 'Seeking Spell reroll' };
    } else {
      const source = rules.getSpellSources(spellChar).find(entry => entry.key === last.source);
      const modifier = source && source.ability ? rules.abilityModifier(rules.effectiveAbilityScore(sheetData, source.ability)) : 0;
      const characterLevel = spellChar.classes.reduce((sum, row) => sum + (row.level || 0), 0) || 1;
      const dice = rules.spellDice(spell, { slotLevel: spell.level ? last.slotLevel : 0, characterLevel, modifier })
        .map(entry => /^(\d+)d(\d+)/.exec(entry.formula)).find(Boolean);
      if (!dice) throw new Error(`${spell.name} has no damage dice to reroll.`);
      const cha = Math.max(1, rules.abilityModifier(rules.effectiveAbilityScore(sheetData, 'cha')));
      const count = Math.min(cha, Number(dice[1]));
      roll = { formula: `${count}d${dice[2]}`, label: `${spell.name}: Empowered Spell, reroll up to ${count} d${dice[2]} (use the new rolls)` };
    }
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { option: name, spell: spell.name, roll, spells: buildView(character, nextSheet) };
  })();
}

// names: the full new list of known Metamagic options.
function chooseCharacterMetamagic({ id, player_id, is_admin, names }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const spellChar = spellCharacter(character, sheetData);
    const chosen = rules.chooseMetamagic({ classes: spellChar.classes, sheetData, state: rules.readSpellcasting(sheetData), names });
    const nextSheet = { ...sheetData, metamagic: chosen.metamagic, spellcasting: chosen.state };
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    recordLevelPicks({ characterId: character.id, before: spellChar, after: { ...spellChar, sheetData: nextSheet } });
    return { spells: buildView(character, nextSheet) };
  })();
}

// Circle of the Land: a new land after a Long Rest (or the first one).
function setCharacterLand({ id, player_id, is_admin, land }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const spellChar = spellCharacter(character, sheetData);
    const druid = rules.getSpellSources(spellChar).find(source => source.land);
    if (!druid) throw new Error('Only a Circle of the Land druid chooses a land.');
    const state = rules.readSpellcasting(sheetData);
    const changes = state.changes[druid.key] || {};
    if (druid.land.current && druid.land.current !== land && !changes.rework) {
      throw new Error('You can choose a new land after a Long Rest (until you next cast a leveled spell).');
    }
    const nextSheet = rules.setLand(sheetData, land);
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { spells: buildView(character, nextSheet) };
  })();
}

function endCharacterConcentration({ id, player_id, is_admin }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const nextSheet = { ...sheetData, spellcasting: { ...rules.readSpellcasting(sheetData), concentration: null } };
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { spells: buildView(character, nextSheet) };
  })();
}

// A Concentration save rolled at the table: passed keeps it, failed ends it.
function resolveCharacterConcentration({ id, player_id, is_admin, passed }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const resolved = rules.resolveConcentrationCheck(rules.readSpellcasting(sheetData), Boolean(passed));
    const nextSheet = { ...sheetData, spellcasting: resolved.state };
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { kept: resolved.kept, spell: resolved.spell, dc: resolved.dc, spells: buildView(character, nextSheet) };
  })();
}

// choices: [{ name, cantrip, feat }] — the full new list of Eldritch Invocations.
function chooseCharacterInvocations({ id, player_id, is_admin, choices }) {
  return db.transaction(() => {
    const character = loadCharacter(id, player_id, is_admin);
    const sheetData = readSheet(character.sheet_data);
    const nextSheet = rules.chooseInvocations(spellCharacter(character, sheetData), choices, {
      // Resolve a Lessons of the First Ones feat as if no invocation feats existed yet.
      resolveFeat: (featRequest, sheet) => rules.resolveOriginFeatChoice(featRequest, { ...sheet, invocations: [] })
    });
    // Tough from Lessons of the First Ones changes max HP.
    const vitalsContext = rules.deriveVitalsContext({
      species: character.race, sheetData: nextSheet, classRows: spellCharacter(character, nextSheet).classes
    });
    nextSheet.hpMax = vitalsContext.hpMax;
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    recordLevelPicks({ characterId: character.id, before: spellCharacter(character, sheetData), after: spellCharacter(character, nextSheet) });
    return { spells: buildView(character, nextSheet) };
  })();
}

// Spell side effects of a vitals action: rests open the change windows (and a
// Long Rest resets free casts); damage asks for a concentration save (or ends
// it at 0 HP).
function spellEffectsOfVitals(character, sheetData, action, params, outcome) {
  const spellChar = spellCharacter(character, sheetData);
  let state = rules.readSpellcasting(sheetData);
  let concentration = null;
  if (action === 'longRest') {
    settleLevelPicks(character.id, spellChar);
    state = rules.onLongRest(state, rules.getSpellSources(spellChar));
  }
  if (action === 'shortRest') state = rules.onShortRest(state, rules.getSpellSources(spellChar));
  if (action === 'damage') {
    // Strength of the Grave waiting: not at 0 HP yet, so an ordinary save.
    const droppedToZero = outcome.events.some(event => ['droppedToZero', 'instantDeath', 'dead'].includes(event)) && !outcome.events.includes('graveSave');
    const result = rules.concentrationAfterDamage(state, Number(params.amount) || 0, { droppedToZero });
    state = result.state;
    concentration = result.check;
  }
  // Strength of the Grave failed: down at 0 HP after all, so Concentration ends.
  if (action === 'graveSave' && outcome.events.includes('graveFailed') && state.concentration) {
    concentration = { ended: true, spell: state.concentration.spell };
    state = { ...state, concentration: null };
  }
  return { spellcasting: state, concentration };
}

// A DM moves a Magic Initiate feat to another spell list (and/or ability), as
// the table allows. Its spells from the old list go, to be chosen again from
// the new one; its free cast, change allowance and concentration go with them.
function changeMagicInitiateList({ id, is_admin, from, spellList, spellAbility }) {
  if (!is_admin) throw new Error("Only a DM can change a feat's spell list.");
  return db.transaction(() => {
    const character = loadCharacter(id, null, true);
    const sheetData = readSheet(character.sheet_data);
    const lists = rules.ORIGIN_FEATS['Magic Initiate'].spellLists;
    if (!lists.includes(spellList)) throw new Error(`Choose one of the Magic Initiate lists: ${lists.join(', ')}.`);
    const feats = Array.isArray(sheetData.originFeats) ? sheetData.originFeats : [];
    const isInitiate = (feat, list) => feat && feat.name === 'Magic Initiate' && feat.spellList === list;
    const index = feats.findIndex(feat => isInitiate(feat, from));
    if (index < 0) throw new Error(`${character.name} has no Magic Initiate (${from}).`);
    if (spellList !== from && feats.some(feat => isInitiate(feat, spellList))) {
      throw new Error(`${character.name} already has Magic Initiate (${spellList}); each copy needs a different list.`);
    }
    const ability = spellAbility || feats[index].spellAbility;
    if (!['int', 'wis', 'cha'].includes(ability)) throw new Error('Choose Intelligence, Wisdom or Charisma as its spellcasting ability.');
    const nextFeats = feats.map((feat, i) => (i === index ? { ...feat, spellList, spellAbility: ability } : feat));
    const state = rules.readSpellcasting(sheetData);
    if (spellList !== from) {
      const oldKey = `Magic Initiate (${from})`;
      const { [oldKey]: dropped, ...featsState } = state.feats;
      const { [oldKey]: droppedChanges, ...changes } = state.changes;
      const { [oldKey]: droppedUses, ...freeCastsUsed } = state.freeCastsUsed;
      Object.assign(state, {
        feats: featsState,
        changes,
        freeCastsUsed,
        concentration: state.concentration && state.concentration.source === oldKey ? null : state.concentration
      });
    }
    const nextSheet = { ...sheetData, originFeats: nextFeats, spellcasting: state };
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { spells: buildView(character, nextSheet) };
  })();
}

// Granting any spell by hand (sheet debug mode): the Root DM and the players
// whose Discord IDs are in the config key 'spell_granters'.
function getSpellGranters() {
  const row = db.prepare("SELECT value FROM config WHERE key = 'spell_granters'").get();
  try {
    const list = row ? JSON.parse(row.value) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

// ids: Discord IDs, as a list or text (any separators). Returns the list kept.
function setSpellGranters(ids) {
  const tokens = [].concat(ids || []).flatMap(value => String(value).split(/[\s,;]+/)).filter(Boolean);
  const bad = tokens.filter(token => !/^\d{15,22}$/.test(token));
  if (bad.length) throw new Error(`Not a Discord ID: ${bad.slice(0, 3).join(', ')}. Copy it with right-click → Copy User ID.`);
  const list = [...new Set(tokens)];
  db.prepare("INSERT INTO config (key, value) VALUES ('spell_granters', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(list));
  return list;
}

// [{ discordId, tag }] (tag null: no panel account with that ID yet).
function listSpellGranters() {
  return getSpellGranters().map(discordId => {
    const player = db.prepare('SELECT discord_tag FROM players WHERE discord_id = ?').get(discordId);
    return { discordId, tag: player ? player.discord_tag : null };
  });
}

function canGrantSpells(user) {
  if (!user) return false;
  if (Number(user.id) === 0 && user.role === 'admin') return true;
  if (!(Number(user.id) > 0)) return false;
  const player = db.prepare('SELECT discord_id FROM players WHERE id = ?').get(Number(user.id));
  return Boolean(player && getSpellGranters().includes(String(player.discord_id)));
}

const GRANT_USES = ['slots', 'atWill', 'longRest'];

// { action: 'grant', spell, uses } adds (or changes) a granted spell;
// { action: 'ungrant', spell } takes it away; { action: 'grantAbility', ability }
// sets the ability they are cast with. Any character, by those who may grant.
function grantCharacterSpell({ id, user, action, spell, uses, ability }) {
  if (!canGrantSpells(user)) throw new Error('Forbidden.');
  return db.transaction(() => {
    const character = loadCharacter(id, null, true);
    const sheetData = readSheet(character.sheet_data);
    const list = Array.isArray(sheetData.grantedSpells) ? sheetData.grantedSpells.filter(entry => entry && entry.name) : [];
    let next = list;
    let nextAbility = sheetData.grantedSpellAbility;
    if (action === 'grant') {
      const found = rules.findSpell(String(spell || '').trim());
      if (!found) throw new Error(`There is no spell called "${String(spell || '').trim()}" in the spell list.`);
      const how = GRANT_USES.includes(uses) ? uses : 'slots';
      next = [...list.filter(entry => entry.name !== found.name), { name: found.name, uses: how }];
    } else if (action === 'ungrant') {
      next = list.filter(entry => entry.name !== spell);
      if (next.length === list.length) throw new Error(`${spell} isn't a granted spell.`);
    } else if (action === 'grantAbility') {
      if (!['int', 'wis', 'cha'].includes(ability)) throw new Error('Choose Intelligence, Wisdom or Charisma.');
      nextAbility = ability;
    } else {
      throw new Error('Unknown spell action.');
    }
    const nextSheet = { ...sheetData, grantedSpells: next };
    if (nextAbility) nextSheet.grantedSpellAbility = nextAbility;
    if (!next.length) delete nextSheet.grantedSpells;
    db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), character.id);
    return { spells: buildView(character, nextSheet) };
  })();
}

module.exports = {
  canGrantSpells,
  getSpellGranters,
  setSpellGranters,
  listSpellGranters,
  grantCharacterSpell,
  changeMagicInitiateList,
  getCharacterSpells,
  resolveCharacterConcentration,
  chooseCharacterSpells,
  castCharacterSpell,
  useMetamagicAfter,
  chooseCharacterMetamagic,
  endCharacterConcentration,
  setCharacterLand,
  chooseCharacterInvocations,
  spellEffectsOfVitals
};

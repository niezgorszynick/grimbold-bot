// rules/levelLog.js — What a level-up changed: compared from the sheet before
// and after it, then joined by the spells, invocations and Metamagic picked
// for it afterwards (they are saved one by one). levelLogLines turns it into
// the same lines for the sheet's level history and Grimbold's thread note.
// Stored by db/levelLog.js.

'use strict';

const { ABILITIES, abilityModifier, proficiencyBonus } = require('./util');
const { getSpellSlots } = require('./spellcasting');
const { formatHitDicePool, getHitDicePool } = require('./hitPoints');
const { subclassFeatureTexts } = require('./subclasses');
const { getSpellSources, readSpellcasting, chosenOf } = require('./spellbook');
const { deriveVitalsContext } = require('./vitals');
const { effectiveAbilityScore } = require('./magicItems');

const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
// Sources whose prepared spells change with rests: day-to-day swaps in them
// belong to a level only until the character settles in (db/levelLog.js).
const REST_RULES = new Set(['longRestAll', 'longRestOne', 'restAll']);
const LISTS = [
  ['skills', 'skillProficiencies'], ['expertise', 'expertise'], ['saves', 'savingProficiencies'], ['tools', 'toolProficiencies'],
  ['languages', 'languages'], ['armor', 'armorTraining'], ['weapons', 'weaponProficiencies']
];

const list = value => (Array.isArray(value) ? value : []);
const minus = (a, b) => a.filter(item => !b.includes(item));
const nameOf = entry => (typeof entry === 'string' ? entry : (entry && entry.name) || '');

function attempt(read, fallback) {
  try { return read(); } catch { return fallback; }
}

// state: { classes, species, sheetData }.
const sourcesOf = state => attempt(() => getSpellSources(state), []);
const vitalsOf = state => attempt(() => deriveVitalsContext({ species: state.species, sheetData: state.sheetData, classRows: state.classes }), null);
const totalLevel = classes => classes.reduce((sum, row) => sum + row.level, 0);

// "Magic Initiate (Druid)", "Agonizing Blast (Eldritch Blast)".
const invocationName = entry => (entry && entry.cantrip ? `${entry.name} (${entry.cantrip})` : nameOf(entry));

// The spells always prepared or known without a choice: { name: where from }.
function fixedSpells(state) {
  const result = {};
  for (const source of sourcesOf(state)) {
    for (const name of source.alwaysPrepared || []) {
      if (!result[name]) result[name] = (source.alwaysPreparedFrom || {})[name] || source.alwaysPreparedLabel || source.label;
    }
  }
  return result;
}

// before, after: { classes, species, sheetData }; entry: the levelHistory entry.
function levelChanges(before, after, entry) {
  const oldVitals = vitalsOf(before);
  const newVitals = vitalsOf(after);
  const oldSheet = before.sheetData || {};
  const newSheet = after.sheetData || {};
  const changes = {
    hp: oldVitals && newVitals ? { from: oldVitals.hpMax, to: newVitals.hpMax } : { gain: entry.hpGain },
    hitDice: formatHitDicePool(getHitDicePool(after.classes)),
    pb: { from: proficiencyBonus(Math.max(1, totalLevel(before.classes))), to: proficiencyBonus(totalLevel(after.classes)) }
  };
  Object.assign(changes, entryChanges(entry));

  const row = after.classes.find(item => item.className === entry.className) || {};
  if (row.subclassName) {
    // By name, from subclasses.md (without the file the subclass is all we know).
    const text = attempt(() => subclassFeatureTexts([row]), [])[0];
    const gained = text ? text.features.filter(feature => (entry.subclass ? feature.level <= entry.classLevel : feature.level === entry.classLevel)).map(feature => feature.name) : [];
    changes.features = [...new Set([...minus(changes.features, gained.length ? ['Subclass Feature', 'Subclass feature'] : []), ...gained])];
  }
  changes.abilities = ABILITIES.map(ability => ({ ability, from: effectiveAbilityScore(oldSheet, ability), to: effectiveAbilityScore(newSheet, ability) }))
    .filter(change => change.from !== change.to);
  for (const [key, field] of LISTS) changes[key] = minus(list(newSheet[field]), list(oldSheet[field]));

  // Class choices with a named option (Divine Order: Protector, a land, ...).
  const oldPicks = oldSheet.featureChoices || {};
  changes.choices = Object.entries(newSheet.featureChoices || {})
    .filter(([id, pick]) => !oldPicks[id] && pick && typeof pick.value === 'string')
    .map(([, pick]) => `${pick.name}: ${pick.value}`);

  const slots = attempt(() => getSpellSlots(before.classes), {});
  const nextSlots = attempt(() => getSpellSlots(after.classes), {});
  changes.slots = list(nextSlots.slots).map((count, index) => ({ level: index + 1, from: list(slots.slots)[index] || 0, to: count })).filter(slot => slot.from !== slot.to);
  if (nextSlots.pact && JSON.stringify(nextSlots.pact) !== JSON.stringify(slots.pact)) changes.pact = { from: slots.pact || null, to: nextSlots.pact };

  const oldUses = new Map(((oldVitals && oldVitals.resources) || []).map(resource => [resource.key, resource.max]));
  changes.uses = ((newVitals && newVitals.resources) || []).filter(resource => resource.max > 0 && !resource.item && resource.max !== oldUses.get(resource.key))
    .map(resource => ({ name: resource.name, from: oldUses.get(resource.key) || 0, to: resource.max }));

  const oldFixed = fixedSpells(before);
  changes.fixed = Object.entries(fixedSpells(after)).filter(([name]) => !Object.hasOwn(oldFixed, name)).map(([name, from]) => ({ name, from }));
  changes.picks = pickChanges(before, after);
  return changes;
}

// What a levelHistory entry says by itself: also all there is for the levels
// gained before the log was kept.
function entryChanges(entry) {
  const feat = entry.feat && entry.feat.name !== 'Ability Score Improvement' ? entry.feat : null;
  return {
    subclass: entry.subclass || null,
    // The improvement or feat, and the subclass, have lines of their own.
    features: list(entry.features).filter(name => name !== `${entry.className} Subclass` && name !== 'Ability Score Improvement'),
    feat: feat ? { name: feat.name, ability: feat.ability || null, spellList: feat.spellList || null } : null,
    asi: Boolean(entry.feat && !feat),
    fightingStyle: nameOf(entry.fightingStyle) || null,
    fightingStyleSwap: entry.fightingStyleSwap || null
  };
}

function historyChanges(entry) {
  return {
    ...entryChanges(entry),
    hp: Number.isInteger(entry.hpGain) ? { gain: entry.hpGain } : null,
    abilities: Object.entries(entry.increases || {}).map(([ability, gain]) => ({ ability, gain })),
    skills: list(entry.addedSkills), expertise: list(entry.addedExpertise), saves: list(entry.addedSaves),
    tools: list(entry.addedTools), armor: list(entry.addedArmor), weapons: list(entry.addedWeapons), picks: {}
  };
}

// What changed in the chosen spells, invocations and Metamagic between two
// sheets: { key: { kind, label, added, removed } }. settled: the character has
// rested with everything prepared, so spells swapped with a rest don't count.
// Spells copied into a spellbook for gold are no part of a level.
function pickChanges(before, after, { settled = false } = {}) {
  const result = {};
  const add = (key, kind, label, oldNames, newNames) => {
    const added = minus(newNames, oldNames);
    const removed = minus(oldNames, newNames);
    if (added.length || removed.length) result[key] = { kind, label, added, removed };
  };
  const oldState = readSpellcasting(before.sheetData || {});
  const newState = readSpellcasting(after.sheetData || {});
  for (const source of sourcesOf(after)) {
    const old = chosenOf(oldState, source);
    const now = chosenOf(newState, source);
    const byRest = REST_RULES.has(source.changeRule);
    if (!(settled && source.changeRule === 'restAll')) add(`${source.key}|cantrips`, 'cantrips', source.label, old.cantrips.map(nameOf), now.cantrips.map(nameOf));
    if (!(settled && byRest)) add(`${source.key}|prepared`, 'prepared', source.label, old.prepared.map(nameOf), now.prepared.map(nameOf));
    const free = book => book.filter(entry => entry.source !== 'copied').map(nameOf);
    add(`${source.key}|spellbook`, 'spellbook', source.label, free(old.spellbook), free(now.spellbook));
  }
  add('invocations', 'invocations', '', list((before.sheetData || {}).invocations).map(invocationName), list((after.sheetData || {}).invocations).map(invocationName));
  add('metamagic', 'metamagic', '', list((before.sheetData || {}).metamagic).map(nameOf), list((after.sheetData || {}).metamagic).map(nameOf));
  return result;
}

// Adds later picks to earlier ones; something added and then taken out again
// (or the other way round) leaves no trace.
function mergePicks(picks, more) {
  const result = { ...picks };
  for (const [key, change] of Object.entries(more)) {
    const old = result[key] || { added: [], removed: [] };
    const added = [...new Set([...minus(old.added, change.removed), ...minus(change.added, old.removed)])];
    const removed = [...new Set([...minus(old.removed, change.added), ...minus(change.removed, old.added)])];
    if (added.length || removed.length) result[key] = { kind: change.kind, label: change.label, added, removed };
    else delete result[key];
  }
  return result;
}

// Nothing left to pick: every spell place that changes with rests is full.
function spellsSettled(state) {
  const spellcasting = readSpellcasting(state.sheetData || {});
  return sourcesOf(state).filter(source => REST_RULES.has(source.changeRule))
    .every(source => {
      const chosen = chosenOf(spellcasting, source);
      return chosen.prepared.length >= (source.preparedLimit || 0) && chosen.cantrips.length >= (source.cantripLimit || 0);
    });
}

const PICKS = {
  cantrips: ['New cantrips', 'Swapped-out cantrips'],
  prepared: ['New spells', 'Swapped-out spells'],
  spellbook: ['Added to the spellbook', 'Taken out of the spellbook'],
  invocations: ['New invocations', 'Swapped-out invocations'],
  metamagic: ['New Metamagic', 'Swapped-out Metamagic']
};

// [{ label, text }]: one line per kind of change, nothing for what stayed.
function levelLogLines(changes) {
  const lines = [];
  const line = (label, text) => { if (text) lines.push({ label, text }); };
  const signed = value => (value >= 0 ? `+${value}` : `${value}`);
  const names = values => list(values).join(', ');
  const { hp, pb } = changes;
  const maxHp = !hp ? '' : Number.isInteger(hp.to) ? `${hp.from} → ${hp.to} (${signed(hp.to - hp.from)})` : Number.isInteger(hp.gain) ? signed(hp.gain) : '';
  line('Max HP', maxHp && changes.hitDice ? `${maxHp}, Hit Dice ${changes.hitDice}` : maxHp);
  if (pb && pb.from !== pb.to) line('Proficiency Bonus', `+${pb.from} → +${pb.to}`);
  line('Subclass', changes.subclass);
  line('New features', names(changes.features));
  line('Class choices', names(changes.choices));
  if (changes.feat) {
    const { name, ability, spellList } = changes.feat;
    const notes = [spellList && `${spellList} spells`, ability && `+1 ${ABILITY_NAMES[ability] || ability}`].filter(Boolean).join(', ');
    line('Feat', notes ? `${name} (${notes})` : name);
  }
  line('Fighting Style', changes.fightingStyle);
  const swap = changes.fightingStyleSwap;
  if (swap) line('Fighting Style replaced', swap.from ? `${swap.from} → ${swap.to}` : swap.to);
  line(changes.asi ? 'Ability Score Improvement' : 'Ability scores', list(changes.abilities)
    .map(change => `${ABILITY_NAMES[change.ability]} ${Number.isInteger(change.to) ? `${change.from} → ${change.to}` : signed(change.gain)}`).join(', '));
  line('Skills', names(changes.skills));
  line('Expertise', names(changes.expertise));
  line('Saving throws', list(changes.saves).map(save => ABILITY_NAMES[save] || save).join(', '));
  line('Proficiencies', names([...list(changes.armor), ...list(changes.weapons), ...list(changes.tools)]));
  line('Languages', names(changes.languages));
  line('Uses', list(changes.uses).map(use => (use.from ? `${use.name} ${use.from} → ${use.to}` : `${use.name} ${use.to}`)).join(', '));
  line('Spell slots', [
    ...list(changes.slots).map(slot => `level ${slot.level}: ${slot.from} → ${slot.to}`),
    changes.pact ? `Pact Magic: ${changes.pact.from ? `${changes.pact.from.count} × level ${changes.pact.from.slotLevel} → ` : ''}${changes.pact.to.count} × level ${changes.pact.to.slotLevel}` : null
  ].filter(Boolean).join(', '));
  line('Always prepared or known', list(changes.fixed).map(spell => `${spell.name} (${spell.from})`).join(', '));
  const picks = Object.values(changes.picks || {});
  for (const [kind, [added, removed]] of Object.entries(PICKS)) {
    const ofKind = picks.filter(pick => pick.kind === kind);
    const text = side => ofKind.filter(pick => pick[side].length)
      .map(pick => `${pick[side].join(', ')}${ofKind.length > 1 && pick.label ? ` (${pick.label})` : ''}`).join('; ');
    line(added, text('added'));
    line(removed, text('removed'));
  }
  return lines;
}

module.exports = { levelChanges, historyChanges, pickChanges, mergePicks, spellsSettled, levelLogLines };

// rules/vitals.js — Hit Points, Hit Point Dice, death saves, exhaustion, spell
// slot usage and rests (2024 PHB). Pure functions: each takes the current
// vitals and returns { vitals, events } without mutating its input.
//
// Stored vitals (inside sheet_data):
//   hpCurrent, hpTemp, hpMaxBonus, hitDiceSpent { d8: 1 }, deathSaves
//   { successes, failures }, exhaustion 0–6, spellSlotsSpent [per level],
//   pactSlotsSpent, resourcesUsed { channelDivinityCleric: 1 } (class features),
//   wildShapeForm (the beast a druid is in now, or null), starryForm (the
//   constellation of a Circle of the Stars druid's Starry Form, or null),
//   cosmicOmen ('weal' | 'woe' | null, rolled after a Long Rest),
//   activeEffects (['rage', 'sacredWeapon']: switched-on features, rules/effects.js),
//   createdSlots [per level] (Font of Magic: slots made from Sorcery Points, on top
//   of the class's slots until the next Long Rest), graveSave { dc } (Strength of
//   the Grave: a Charisma save waiting after dropping to 0 Hit Points).
// Derived values (hpMax, hit dice pool, slot totals) are passed in by the
// caller from the character's classes so they always follow the rules.

const crypto = require('crypto');
const { abilityModifier } = require('./util');
const { calculateMaxHp, getHitDicePool } = require('./hitPoints');
const { getSpellSlots } = require('./spellcasting');
const { collectCharacterFeats } = require('./feats');
const { effectiveAbilityScore } = require('./magicItems');
const { classResources, featResources, speciesResources, recoverResources } = require('./classResources');
const { itemPropertyResources } = require('./itemProperties');
const { itemSpellResources } = require('./itemSpells');
const { characterDefenses } = require('./defenses');
const { wildShapeRules, knownForms, starryFormRules, CONSTELLATIONS, titanFormRules, TITAN_FORMS } = require('./wildShape');
const { EFFECTS, EFFECT_KEYS, availableEffects } = require('./effects');

const MAX_EXHAUSTION = 6;

function rollDie(sides, rng = crypto.randomInt) {
  return rng(1, sides + 1);
}

function toCount(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 0;
}

function requireAmount(amount, label) {
  const number = Number(amount);
  if (!Number.isInteger(number) || number < 0 || number > 10000) {
    throw new Error(`${label} must be a whole number from 0 to 10000.`);
  }
  return number;
}

// Fills defaults for characters created before vitals were tracked.
function normalizeVitals(sheetData, hpMax) {
  const data = sheetData || {};
  const current = Number.isInteger(data.hpCurrent) ? data.hpCurrent : hpMax;
  const saves = data.deathSaves || {};
  return {
    hpCurrent: Math.max(0, Math.min(current, hpMax)),
    hpTemp: toCount(data.hpTemp),
    hpMaxBonus: Number.isInteger(data.hpMaxBonus) ? data.hpMaxBonus : 0,
    hitDiceSpent: Object.fromEntries(
      Object.entries(data.hitDiceSpent || {}).map(([die, count]) => [die, toCount(count)])
    ),
    deathSaves: { successes: toCount(saves.successes), failures: toCount(saves.failures) },
    stable: Boolean(data.stable),
    exhaustion: Math.min(MAX_EXHAUSTION, toCount(data.exhaustion)),
    heroicInspiration: Boolean(data.heroicInspiration),
    spellSlotsSpent: Array.isArray(data.spellSlotsSpent) ? data.spellSlotsSpent.map(toCount) : [],
    pactSlotsSpent: toCount(data.pactSlotsSpent),
    resourcesUsed: Object.fromEntries(
      Object.entries(data.resourcesUsed || {}).map(([key, count]) => [key, toCount(count)]).filter(([, count]) => count > 0)
    ),
    wildShapeForm: typeof data.wildShapeForm === 'string' && data.wildShapeForm ? data.wildShapeForm : null,
    starryForm: CONSTELLATIONS.includes(data.starryForm) ? data.starryForm : null,
    cosmicOmen: ['weal', 'woe'].includes(data.cosmicOmen) ? data.cosmicOmen : null,
    activeEffects: Array.isArray(data.activeEffects) ? [...new Set(data.activeEffects.filter(key => EFFECT_KEYS.includes(key)))] : [],
    createdSlots: Array.isArray(data.createdSlots) ? data.createdSlots.map(toCount) : [],
    graveSave: current <= 0 && data.graveSave && Number.isInteger(data.graveSave.dc) ? { dc: data.graveSave.dc } : null
  };
}

function resetDying(vitals) {
  return { ...vitals, deathSaves: { successes: 0, failures: 0 }, stable: false };
}

// Damage hits Temporary HP first. Damage at 0 HP is a failed death save
// (two on a critical hit); damage that leaves a remainder of at least the
// HP maximum after dropping to 0 kills outright.
function applyDamage(vitals, amount, { hpMax, critical = false }) {
  const damage = requireAmount(amount, 'Damage');
  const events = [];
  const absorbed = Math.min(vitals.hpTemp, damage);
  let remaining = damage - absorbed;
  let next = { ...vitals, hpTemp: vitals.hpTemp - absorbed };
  if (remaining === 0) return { vitals: next, events };

  if (next.hpCurrent === 0) {
    if (remaining >= hpMax) {
      events.push('instantDeath');
      return { vitals: next, events };
    }
    const failures = Math.min(3, next.deathSaves.failures + (critical ? 2 : 1));
    next = { ...next, stable: false, deathSaves: { ...next.deathSaves, failures } };
    events.push(failures >= 3 ? 'dead' : 'deathSaveFailed');
    return { vitals: next, events };
  }

  if (remaining >= next.hpCurrent) {
    remaining -= next.hpCurrent;
    next = resetDying({ ...next, hpCurrent: 0 });
    events.push(remaining >= hpMax ? 'instantDeath' : 'droppedToZero');
    return { vitals: next, events };
  }
  return { vitals: { ...next, hpCurrent: next.hpCurrent - remaining }, events };
}

function heal(vitals, amount, { hpMax }) {
  const healing = requireAmount(amount, 'Healing');
  if (healing === 0) return { vitals, events: [] };
  const wasDying = vitals.hpCurrent === 0;
  const next = { ...vitals, hpCurrent: Math.min(hpMax, vitals.hpCurrent + healing) };
  return { vitals: wasDying ? resetDying(next) : next, events: wasDying ? ['revived'] : [] };
}

// Temporary HP don't stack: the higher value is kept.
function setTempHp(vitals, amount) {
  const temp = requireAmount(amount, 'Temporary Hit Points');
  return { vitals: { ...vitals, hpTemp: Math.max(vitals.hpTemp, temp) }, events: [] };
}

function clearTempHp(vitals) {
  return { vitals: { ...vitals, hpTemp: 0 }, events: [] };
}

// roll: the d20 result (1–20). Rolled server-side when omitted.
function deathSave(vitals, { roll, rng } = {}) {
  if (vitals.hpCurrent > 0) throw new Error('Death saves are only rolled at 0 Hit Points.');
  if (vitals.stable) throw new Error('The character is stable and does not roll death saves.');
  if (vitals.deathSaves.failures >= 3) throw new Error('The character has already failed three death saves.');
  const d20 = roll === undefined ? rollDie(20, rng) : Number(roll);
  if (!Number.isInteger(d20) || d20 < 1 || d20 > 20) throw new Error('Death save roll must be from 1 to 20.');

  if (d20 === 20) {
    return { vitals: resetDying({ ...vitals, hpCurrent: 1 }), events: ['revived'], roll: d20 };
  }
  const saves = { ...vitals.deathSaves };
  if (d20 === 1) saves.failures = Math.min(3, saves.failures + 2);
  else if (d20 < 10) saves.failures += 1;
  else saves.successes += 1;

  if (saves.failures >= 3) return { vitals: { ...vitals, deathSaves: saves }, events: ['dead'], roll: d20 };
  if (saves.successes >= 3) {
    return { vitals: { ...vitals, deathSaves: { successes: 0, failures: 0 }, stable: true }, events: ['stabilized'], roll: d20 };
  }
  return { vitals: { ...vitals, deathSaves: saves }, events: [d20 >= 10 ? 'deathSaveSucceeded' : 'deathSaveFailed'], roll: d20 };
}

function stabilize(vitals) {
  if (vitals.hpCurrent > 0) throw new Error('Only a character at 0 Hit Points can be stabilized.');
  return { vitals: { ...vitals, deathSaves: { successes: 0, failures: 0 }, stable: true }, events: ['stabilized'] };
}

// spend: { d10: 2, d6: 1 }. Each die restores roll + CON modifier (minimum 1).
// Pact Magic slots return on every Short Rest.
function shortRest(vitals, spend, { hpMax, hitDicePool, conModifier, rng }) {
  const request = spend && typeof spend === 'object' ? spend : {};
  const rolls = [];
  const spent = { ...vitals.hitDiceSpent };
  for (const [die, rawCount] of Object.entries(request)) {
    const count = Number(rawCount);
    if (!Number.isInteger(count) || count < 0) throw new Error('Hit Point Dice to spend must be whole numbers.');
    if (count === 0) continue;
    const available = (hitDicePool[die] || 0) - (spent[die] || 0);
    if (count > available) throw new Error(`Only ${available} ${die} Hit Point Dice remaining.`);
    const sides = Number(die.slice(1));
    for (let i = 0; i < count; i += 1) {
      const roll = rollDie(sides, rng);
      rolls.push({ die, roll, healed: Math.max(1, roll + conModifier) });
    }
    spent[die] = (spent[die] || 0) + count;
  }
  if (rolls.length > 0 && vitals.hpCurrent === 0) {
    throw new Error('A character at 0 Hit Points must be healed or stabilized before spending Hit Point Dice.');
  }
  const healed = rolls.reduce((sum, item) => sum + item.healed, 0);
  const next = {
    ...vitals,
    hitDiceSpent: spent,
    hpCurrent: Math.min(hpMax, vitals.hpCurrent + healed),
    pactSlotsSpent: 0
  };
  return { vitals: next, events: ['shortRest'], rolls, healed };
}

// Hit Point Dice left, set by hand ({ die: 'd8', remaining: 3 }): spent
// outside a Short Rest, or put back. No healing; the Short Rest heals.
function setHitDice(vitals, { die, remaining }, { hitDicePool }) {
  const total = hitDicePool[die];
  if (!total) throw new Error(`This character has no ${die} Hit Point Dice.`);
  const left = Number(remaining);
  if (!Number.isInteger(left) || left < 0 || left > total) throw new Error(`Hit Point Dice left must be a whole number from 0 to ${total}.`);
  return { vitals: { ...vitals, hitDiceSpent: { ...vitals.hitDiceSpent, [die]: total - left } }, events: [] };
}

// Long Rest: full HP, all Hit Point Dice and spell slots back, Temporary HP
// end, Exhaustion drops by 1. Requires at least 1 Hit Point to start.
function longRest(vitals, { hpMax }) {
  if (vitals.hpCurrent === 0) throw new Error('A character needs at least 1 Hit Point to start a Long Rest.');
  return {
    vitals: resetDying({
      ...vitals,
      hpCurrent: hpMax,
      hpTemp: 0,
      hitDiceSpent: {},
      exhaustion: Math.max(0, vitals.exhaustion - 1),
      spellSlotsSpent: [],
      pactSlotsSpent: 0,
      // Font of Magic: created slots vanish.
      createdSlots: []
    }),
    events: ['longRest']
  };
}

function setExhaustion(vitals, level) {
  const value = Number(level);
  if (!Number.isInteger(value) || value < 0 || value > MAX_EXHAUSTION) {
    throw new Error(`Exhaustion must be from 0 to ${MAX_EXHAUSTION}.`);
  }
  return { vitals: { ...vitals, exhaustion: value }, events: value === MAX_EXHAUSTION ? ['dead'] : [] };
}

// level: spell slot level (1–9), or 'pact'. delta: +1 to spend, -1 to restore.
function changeSlot(vitals, level, delta, { slots, pact }) {
  if (delta !== 1 && delta !== -1) throw new Error('Slot change must be +1 or -1.');
  if (level === 'pact') {
    const total = pact ? pact.count : 0;
    const spent = vitals.pactSlotsSpent + delta;
    if (spent < 0 || spent > total) throw new Error(delta > 0 ? 'No Pact Magic slots remaining.' : 'No spent Pact Magic slots to restore.');
    return { vitals: { ...vitals, pactSlotsSpent: spent }, events: [] };
  }
  const slotLevel = Number(level);
  // Plus slots made with Font of Magic.
  const total = (slots[slotLevel - 1] || 0) + ((vitals.createdSlots || [])[slotLevel - 1] || 0);
  if (!Number.isInteger(slotLevel) || total === 0) throw new Error(`No level ${level} spell slots.`);
  const spentList = [...vitals.spellSlotsSpent];
  while (spentList.length < slotLevel) spentList.push(0);
  const spent = spentList[slotLevel - 1] + delta;
  if (spent < 0 || spent > total) {
    throw new Error(delta > 0 ? `No level ${slotLevel} spell slots remaining.` : `No spent level ${slotLevel} slots to restore.`);
  }
  spentList[slotLevel - 1] = spent;
  return { vitals: { ...vitals, spellSlotsSpent: spentList }, events: [] };
}

// Spends (delta > 0) or gives back (delta < 0) uses of a class feature such as
// Channel Divinity. Pools (Lay On Hands) spend several at a time.
function changeResource(vitals, key, delta, { resources }) {
  const resource = (resources || []).find(item => item.key === key);
  if (!resource) throw new Error('This character has no such feature to use.');
  const amount = Number(delta);
  if (!Number.isInteger(amount) || amount === 0) throw new Error('Enter a whole number.');
  const used = Math.min(resource.max, vitals.resourcesUsed[key] || 0) + amount;
  if (used > resource.max) throw new Error(`${resource.name}: only ${resource.max - (used - amount)} left.`);
  if (used < 0) throw new Error(`${resource.name} is already full.`);
  const resourcesUsed = { ...vitals.resourcesUsed, [key]: used };
  if (!used) delete resourcesUsed[key];
  // Grave Resilience (Necromancer 6): Arcane Recovery also lowers Exhaustion by 1.
  if (resource.exhaustionDown && amount > 0 && vitals.exhaustion > 0) {
    return { vitals: { ...vitals, resourcesUsed, exhaustion: vitals.exhaustion - 1 }, events: ['graveResilience'] };
  }
  return { vitals: { ...vitals, resourcesUsed }, events: [] };
}

// Font of Magic (Sorcerer 2): Creating Spell Slots costs these Sorcery Points,
// from this Sorcerer level. No slot above level 5.
const FONT_OF_MAGIC = [
  { level: 1, cost: 2, minLevel: 2 },
  { level: 2, cost: 3, minLevel: 3 },
  { level: 3, cost: 5, minLevel: 5 },
  { level: 4, cost: 6, minLevel: 7 },
  { level: 5, cost: 7, minLevel: 9 }
];

// convert 'slotToPoints': spend a slot, gain Sorcery Points equal to its level
// (no more than the maximum). 'pointsToSlot': spend points for a new slot,
// added to the class's slots until the next Long Rest.
function fontOfMagic(vitals, { convert, level }, context) {
  const sorcerer = (context.classLevels || {}).Sorcerer || 0;
  if (sorcerer < 2) throw new Error('Font of Magic comes at Sorcerer level 2.');
  const points = (context.resources || []).find(item => item.key === 'sorceryPoints');
  if (!points) throw new Error('This character has no Sorcery Points.');
  const slotLevel = Number(level);
  if (convert === 'slotToPoints') {
    const used = Math.min(points.max, vitals.resourcesUsed.sorceryPoints || 0);
    if (!used) throw new Error('Your Sorcery Points are full: the slot would be wasted.');
    const gained = Math.min(slotLevel, used);
    const spent = changeSlot(vitals, slotLevel, 1, context).vitals;
    const next = changeResource(spent, 'sorceryPoints', -gained, context).vitals;
    return { vitals: next, events: [`slotToPoints:${slotLevel}:${gained}`] };
  }
  if (convert === 'pointsToSlot') {
    const row = FONT_OF_MAGIC.find(entry => entry.level === slotLevel);
    if (!row) throw new Error('Font of Magic creates a spell slot of level 1 to 5.');
    if (sorcerer < row.minLevel) throw new Error(`A level ${slotLevel} slot needs Sorcerer level ${row.minLevel}.`);
    const spent = changeResource(vitals, 'sorceryPoints', row.cost, context).vitals;
    const created = [...(vitals.createdSlots || [])];
    while (created.length < slotLevel) created.push(0);
    created[slotLevel - 1] += 1;
    return { vitals: { ...spent, createdSlots: created }, events: [`pointsToSlot:${slotLevel}:${row.cost}`] };
  }
  throw new Error('Choose to turn a slot into Sorcery Points or Sorcery Points into a slot.');
}

// Strength of the Grave (Shadow Sorcery 3): waiting after dropping to 0 HP.
// A success uses the feature and sets HP to CHA modifier + Sorcerer level; a
// failure leaves the character dying (and ends what 0 HP ends).
function resolveGraveSave(vitals, passed, context) {
  if (!vitals.graveSave) throw new Error('No Strength of the Grave save is waiting.');
  if (!passed) return endAllEffects({ vitals: { ...vitals, graveSave: null }, events: ['graveFailed'] });
  const spent = changeResource(vitals, 'strengthOfTheGrave', 1, context).vitals;
  const hp = Math.max(1, (context.chaModifier || 0) + ((context.classLevels || {}).Sorcerer || 0));
  return { vitals: resetDying({ ...spent, hpCurrent: Math.min(hp, context.hpMax), graveSave: null }), events: ['graveSaved'] };
}

// Second Wind (Bonus Action): spends a use and heals 1d10 + Fighter level.
// A use spent without healing (Tactical Mind, Fighter 2) goes through
// useResource instead, which is why the sheet keeps the tick boxes too.
function useSecondWind(vitals, context) {
  const fighterLevel = context.classLevels && context.classLevels.Fighter;
  if (!fighterLevel) throw new Error('This character has no Second Wind to use.');
  if (vitals.hpCurrent === 0) throw new Error("You can't use Second Wind at 0 Hit Points.");
  const spent = changeResource(vitals, 'secondWind', 1, context).vitals;
  const roll = rollDie(10, context.rng);
  const outcome = heal(spent, roll + fighterLevel, { hpMax: context.hpMax });
  return {
    ...outcome,
    rolls: [{ die: 'd10', roll, bonus: fighterLevel }],
    healed: Math.max(0, outcome.vitals.hpCurrent - vitals.hpCurrent)
  };
}

// Wild Shape (Bonus Action): spends a use, gives Temporary HP (druid level, or
// 3 × for Circle of the Moon) and puts the druid in a learned form. Using it
// again in a form switches to the new one. A Circle of the Titan druid can take
// a Titan Form instead (no learning needed; 2 × druid level Temporary HP).
function takeWildShape(vitals, form, context) {
  const status = context.wildShape;
  if (!status) throw new Error('Only a Druid of level 2 or higher has Wild Shape.');
  const titan = status.titan && TITAN_FORMS.includes(form);
  if (!titan && !status.known.includes(form)) throw new Error('Learn that form first.');
  if (vitals.hpCurrent === 0) throw new Error("You can't Wild Shape at 0 Hit Points.");
  const spent = changeResource(vitals, 'wildShape', 1, context).vitals;
  const withTemp = setTempHp(spent, titan ? status.titan.tempHp : status.tempHp).vitals;
  return { vitals: { ...withTemp, wildShapeForm: form, starryForm: null }, events: ['wildShape'] };
}

function revertWildShape(vitals) {
  if (!vitals.wildShapeForm) throw new Error('You are not in a Wild Shape form.');
  return { vitals: { ...vitals, wildShapeForm: null }, events: ['wildShapeEnded'] };
}

// Starry Form (Circle of the Stars): a Wild Shape use for 10 minutes in one
// constellation. From level 10 (Twinkling Constellations) the constellation can
// change at the start of each turn without a new use (switching: true).
function takeStarryForm(vitals, constellation, switching, context) {
  const status = context.starry;
  if (!status) throw new Error('Only a Circle of the Stars druid of level 3 or higher has Starry Form.');
  if (!CONSTELLATIONS.includes(constellation)) throw new Error('Choose a constellation: ' + CONSTELLATIONS.join(', ') + '.');
  if (vitals.hpCurrent === 0) throw new Error("You can't take your Starry Form at 0 Hit Points.");
  if (switching) {
    if (!vitals.starryForm) throw new Error('You are not in your Starry Form.');
    if (!status.canSwitch) throw new Error('Changing constellations comes at Druid level 10 (Twinkling Constellations).');
    return { vitals: { ...vitals, starryForm: constellation }, events: [] };
  }
  const spent = changeResource(vitals, 'wildShape', 1, context).vitals;
  return { vitals: { ...spent, starryForm: constellation, wildShapeForm: null }, events: ['starryForm'] };
}

// Rage, Sacred Weapon: a use of the feature, then on until ended.
function startEffect(vitals, key, context, withPoints = false) {
  const effect = EFFECTS[key];
  if (!effect || !(context.effects || []).includes(key)) throw new Error('This character has no such feature to start.');
  if ((vitals.activeEffects || []).includes(key)) throw new Error(`${effect.name} is already on.`);
  if (vitals.hpCurrent === 0) throw new Error(`You can't start ${effect.name} at 0 Hit Points.`);
  // Innate Sorcery from Sorcerer 7: Sorcery Points when no uses are left.
  const resource = (context.resources || []).find(item => item.key === effect.resource);
  const usesLeft = resource ? resource.max - Math.min(resource.max, vitals.resourcesUsed[effect.resource] || 0) : 0;
  const fallback = effect.fallback ? effect.fallback(context.classRows || []) : null;
  const spent = !usesLeft && fallback && withPoints
    ? changeResource(vitals, fallback.resource, fallback.amount, context).vitals
    : changeResource(vitals, effect.resource, 1, context).vitals;
  return { vitals: { ...spent, activeEffects: [...(vitals.activeEffects || []), key] }, events: ['effectStarted:' + key] };
}

function endEffect(vitals, key) {
  if (!(vitals.activeEffects || []).includes(key)) throw new Error('That is not on.');
  return { vitals: { ...vitals, activeEffects: vitals.activeEffects.filter(entry => entry !== key) }, events: ['effectEnded:' + key] };
}

// Rests take longer than these last; 0 Hit Points ends them too.
function endAllEffects(result) {
  if (!(result.vitals.activeEffects || []).length) return result;
  return {
    ...result,
    vitals: { ...result.vitals, activeEffects: [] },
    events: [...(result.events || []), ...result.vitals.activeEffects.map(key => 'effectEnded:' + key)]
  };
}

function dismissStarryForm(vitals) {
  if (!vitals.starryForm) throw new Error('You are not in your Starry Form.');
  return { vitals: { ...vitals, starryForm: null }, events: ['starryFormEnded'] };
}

// Manual adjustment to the HP maximum (e.g. the Aid spell or a curse).
function setMaxHpBonus(vitals, bonus) {
  const value = Number(bonus);
  if (!Number.isInteger(value) || value < -1000 || value > 1000) {
    throw new Error('HP maximum adjustment must be a whole number from -1000 to 1000.');
  }
  return { vitals: { ...vitals, hpMaxBonus: value }, events: [] };
}

// Sets current and/or max HP outright (e.g. Aid raises both). The maximum is
// stored as the adjustment from the rules value. Without a new current HP, a
// higher maximum raises current HP by the same amount.
function setHp(vitals, { current, max }, context) {
  let next = { ...vitals };
  const oldMax = Math.max(1, context.baseHpMax + vitals.hpMaxBonus);
  let hpMax = oldMax;
  if (max !== undefined && max !== null && max !== '') {
    const value = Number(max);
    if (!Number.isInteger(value) || value < 1 || value > 5000) throw new Error('Max HP must be a whole number from 1 to 5000.');
    hpMax = value;
    next.hpMaxBonus = value - context.baseHpMax;
    if (current === undefined || current === null || current === '') next.hpCurrent += Math.max(0, value - oldMax);
  }
  if (current !== undefined && current !== null && current !== '') {
    const value = Number(current);
    if (!Number.isInteger(value) || value < 0) throw new Error('Current HP must be a whole number of at least 0.');
    if (value > hpMax) throw new Error(`Current HP can't be above the maximum (${hpMax}).`);
    const wasDown = vitals.hpCurrent === 0;
    next.hpCurrent = value;
    if (wasDown && value > 0) return { vitals: resetDying(next), events: ['revived'] };
  }
  return { vitals: next, events: [] };
}

// Back to the rules maximum: adjustments (Aid, curses) and temporary HP go.
// Current HP never rises; it only drops to the new maximum if it's above it.
function resetHp(vitals) {
  return { vitals: { ...vitals, hpMaxBonus: 0, hpTemp: 0 }, events: [] };
}

// ─── Character-level helpers ────────────────────────────────────────────────

// Includes magic items such as an Amulet of Health.
function abilityScore(sheetData, ability) {
  return effectiveAbilityScore(sheetData, ability);
}

// classRows: [{ className, subclassName, level }], starting class first.
function deriveVitalsContext({ species, sheetData, classRows }) {
  // Humans (Resourceful) gain Heroic Inspiration on every Long Rest.
  const resourceful = species === 'Human';
  const constitution = abilityScore(sheetData, 'con');
  const feats = collectCharacterFeats(sheetData);
  const hp = calculateMaxHp({ classes: classRows, constitution, species, feats });
  const bonus = Number.isInteger((sheetData || {}).hpMaxBonus) ? sheetData.hpMaxBonus : 0;
  const spellSlots = getSpellSlots(classRows);
  const classLevels = classRows.reduce((levels, row) => {
    levels[row.className] = (levels[row.className] || 0) + row.level;
    return levels;
  }, {});
  return {
    baseHpMax: hp.max,
    hpBreakdown: hp.breakdown,
    hpMax: Math.max(1, hp.max + bonus),
    classLevels,
    classRows,
    hitDicePool: getHitDicePool(classRows),
    conModifier: abilityModifier(constitution),
    // Strength of the Grave.
    chaModifier: abilityModifier(abilityScore(sheetData, 'cha')),
    slots: spellSlots.slots,
    pact: spellSlots.pact,
    resourceful,
    // Channel Divinity, Rage, Second Wind, ...
    resources: [
      ...classResources(classRows, ability => abilityScore(sheetData, ability)),
      ...featResources(feats, classRows, ability => abilityScore(sheetData, ability)),
      ...speciesResources(species, (sheetData || {}).speciesOption, classRows, ability => abilityScore(sheetData, ability)),
      // Custom item properties with uses (a Sylvan Talon's Secret Message, once per dawn).
      ...itemPropertyResources(sheetData),
      // An item's charges and its spells' own uses (rules/itemSpells.js).
      ...itemSpellResources(sheetData)
    ],
    // Wild Shape: limits by druid level, and the forms learned.
    wildShape: (() => {
      const status = wildShapeRules(classRows);
      return status ? { ...status, known: knownForms(sheetData), titan: titanFormRules(classRows) } : null;
    })(),
    // Circle of the Stars: Starry Form and Cosmic Omen.
    starry: starryFormRules(classRows),
    // Rage, Sacred Weapon (rules/effects.js).
    effects: availableEffects(classRows),
    // Resistances, senses, creature type (rules/defenses.js).
    defenses: characterDefenses({ classes: classRows, species, sheetData, feats })
  };
}

const ACTIONS = {
  damage: (vitals, params, context) => applyDamage(vitals, params.amount, { hpMax: context.hpMax, critical: Boolean(params.critical) }),
  heal: (vitals, params, context) => heal(vitals, params.amount, context),
  tempHp: (vitals, params) => setTempHp(vitals, params.amount),
  clearTempHp: vitals => clearTempHp(vitals),
  deathSave: (vitals, params, context) => deathSave(vitals, { roll: params.roll, rng: context.rng }),
  stabilize: vitals => stabilize(vitals),
  setHitDice: (vitals, params, context) => setHitDice(vitals, params, context),
  shortRest: (vitals, params, context) => endAllEffects(withRecovery(shortRest(vitals, params.hitDice, context), vitals, context, 'short')),
  longRest: (vitals, params, context) => {
    // A Long Rest outlasts any Wild Shape.
    let rested = endAllEffects(withRecovery(longRest({ ...vitals, wildShapeForm: null, starryForm: null }, context), vitals, context, 'long'));
    // Cosmic Omen: a die after every Long Rest; even is Weal, odd is Woe.
    if (context.starry && context.starry.cosmicOmen) {
      const omen = rollDie(6, context.rng) % 2 === 0 ? 'weal' : 'woe';
      rested = { ...rested, vitals: { ...rested.vitals, cosmicOmen: omen }, events: [...rested.events, omen === 'weal' ? 'cosmicOmenWeal' : 'cosmicOmenWoe'] };
    }
    return context.resourceful ? { ...rested, vitals: { ...rested.vitals, heroicInspiration: true } } : rested;
  },
  // Heroic Inspiration (2024): have it or not; the DM awards it, a reroll spends it.
  inspiration: (vitals, params) => ({ vitals: { ...vitals, heroicInspiration: Boolean(params.on) }, events: [] }),
  useResource: (vitals, params, context) => changeResource(vitals, params.key, params.amount === undefined ? 1 : Number(params.amount), context),
  restoreResource: (vitals, params, context) => changeResource(vitals, params.key, -(params.amount === undefined ? 1 : Number(params.amount)), context),
  secondWind: (vitals, params, context) => useSecondWind(vitals, context),
  exhaustion: (vitals, params) => setExhaustion(vitals, params.level),
  spendSlot: (vitals, params, context) => changeSlot(vitals, params.level, 1, context),
  restoreSlot: (vitals, params, context) => changeSlot(vitals, params.level, -1, context),
  maxHpBonus: (vitals, params) => setMaxHpBonus(vitals, params.bonus),
  setHp: (vitals, params, context) => setHp(vitals, params, context),
  resetHp: vitals => resetHp(vitals),
  wildShape: (vitals, params, context) => takeWildShape(vitals, String(params.form || ''), context),
  revertWildShape: vitals => revertWildShape(vitals),
  starryForm: (vitals, params, context) => takeStarryForm(vitals, String(params.constellation || ''), Boolean(params.switch), context),
  dismissStarryForm: vitals => dismissStarryForm(vitals),
  startEffect: (vitals, params, context) => startEffect(vitals, String(params.effect || ''), context, Boolean(params.withPoints)),
  endEffect: (vitals, params) => endEffect(vitals, String(params.effect || '')),
  fontOfMagic: (vitals, params, context) => fontOfMagic(vitals, params, context),
  graveSave: (vitals, params, context) => resolveGraveSave(vitals, Boolean(params.passed), context)
};
const VITALS_ACTIONS = Object.keys(ACTIONS);

// Rests also bring back class feature uses (Channel Divinity: one on a Short Rest).
function withRecovery(result, before, context, kind) {
  return { ...result, vitals: { ...result.vitals, resourcesUsed: recoverResources(before.resourcesUsed, context.resources || [], kind) } };
}

// Applies one action and returns the updated vitals plus anything to report
// (events, dice rolls). hpMax is re-derived when the bonus changes.
function applyVitalsAction(vitals, action, params, context) {
  const handler = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!handler) throw new Error(`Unknown action "${action}".`);
  let result = handler(vitals, params || {}, context);
  // Strength of the Grave: dropping to 0 HP (not killed outright) waits on a
  // Charisma save, DC 5 + the damage; until then nothing that 0 HP ends ends.
  if (action === 'damage' && (result.events || []).includes('droppedToZero') && graveAvailable(result.vitals, context)) {
    result = { ...result, vitals: { ...result.vitals, graveSave: { dc: 5 + Number(params.amount) } }, events: [...result.events, 'graveSave'] };
  }
  if (result.vitals.hpCurrent > 0 && result.vitals.graveSave) result = { ...result, vitals: { ...result.vitals, graveSave: null } };
  const waiting = Boolean(result.vitals.graveSave);
  // Dropping to 0 HP (Unconscious, so Incapacitated) ends Wild Shape and Starry Form.
  if (result.vitals.wildShapeForm && result.vitals.hpCurrent === 0 && !waiting) {
    result = { ...result, vitals: { ...result.vitals, wildShapeForm: null }, events: [...(result.events || []), 'wildShapeEnded'] };
  }
  if (result.vitals.starryForm && result.vitals.hpCurrent === 0 && !waiting) {
    result = { ...result, vitals: { ...result.vitals, starryForm: null }, events: [...(result.events || []), 'starryFormEnded'] };
  }
  if (result.vitals.hpCurrent === 0 && !waiting) result = endAllEffects(result);
  const hpMax = Math.max(1, context.baseHpMax + result.vitals.hpMaxBonus);
  return {
    ...result,
    vitals: { ...result.vitals, hpCurrent: Math.min(result.vitals.hpCurrent, hpMax) },
    hpMax
  };
}

function graveAvailable(vitals, context) {
  const grave = (context.resources || []).find(item => item.key === 'strengthOfTheGrave');
  return Boolean(grave && (vitals.resourcesUsed.strengthOfTheGrave || 0) < grave.max);
}

// Read-only view for the sheet.
function buildVitalsView(vitals, context, hpMax = context.hpMax) {
  return {
    // A conditional defense is on when its state is (Full of Stars: in Starry Form).
    defenses: (context.defenses || []).map(({ activeWhen, ...item }) => ({ ...item, active: activeWhen ? Boolean(vitals[activeWhen]) : !item.when })),
    hpCurrent: vitals.hpCurrent,
    hpMax,
    hpTemp: vitals.hpTemp,
    hpMaxBonus: vitals.hpMaxBonus,
    hpBreakdown: context.hpBreakdown,
    hitDice: Object.entries(context.hitDicePool)
      .sort((a, b) => Number(b[0].slice(1)) - Number(a[0].slice(1)))
      .map(([die, total]) => ({ die, total, spent: Math.min(total, vitals.hitDiceSpent[die] || 0) })),
    conModifier: context.conModifier,
    deathSaves: vitals.deathSaves,
    stable: vitals.stable,
    exhaustion: vitals.exhaustion,
    heroicInspiration: vitals.heroicInspiration,
    resourceful: Boolean(context.resourceful),
    spellSlots: Array.from({ length: Math.max(context.slots.length, (vitals.createdSlots || []).length) }, (_, index) => {
      const created = (vitals.createdSlots || [])[index] || 0;
      const total = (context.slots[index] || 0) + created;
      return { level: index + 1, total, created, spent: Math.min(total, vitals.spellSlotsSpent[index] || 0) };
    }).filter(slot => slot.total > 0 || slot.level <= context.slots.length),
    // Font of Magic: what each created slot costs, and which this sorcerer can make.
    fontOfMagic: (context.classLevels || {}).Sorcerer >= 2
      ? FONT_OF_MAGIC.map(row => ({ ...row, available: context.classLevels.Sorcerer >= row.minLevel }))
      : null,
    graveSave: vitals.graveSave || null,
    pact: context.pact ? { ...context.pact, spent: Math.min(context.pact.count, vitals.pactSlotsSpent) } : null,
    resources: (context.resources || []).map(resource => ({ ...resource, used: Math.min(resource.max, vitals.resourcesUsed[resource.key] || 0) })),
    wildShapeForm: vitals.wildShapeForm,
    starryForm: vitals.starryForm,
    cosmicOmen: vitals.cosmicOmen,
    // Rage, Sacred Weapon: which can be started, and which are on.
    effects: (context.effects || []).map(key => ({
      key, name: EFFECTS[key].name, resource: EFFECTS[key].resource, text: EFFECTS[key].text,
      started: EFFECTS[key].started || null,
      // Innate Sorcery from Sorcerer 7: started with Sorcery Points when its uses are gone.
      fallback: EFFECTS[key].fallback ? EFFECTS[key].fallback(context.classRows || []) : null,
      active: (vitals.activeEffects || []).includes(key)
    }))
  };
}

module.exports = {
  MAX_EXHAUSTION,
  VITALS_ACTIONS,
  deriveVitalsContext,
  applyVitalsAction,
  buildVitalsView,
  normalizeVitals,
  applyDamage,
  heal,
  setTempHp,
  clearTempHp,
  deathSave,
  stabilize,
  shortRest,
  longRest,
  setExhaustion,
  changeSlot,
  setMaxHpBonus
};

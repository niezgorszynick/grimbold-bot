// rules/itemBonuses.js — Custom bonuses on items, for things the
// rules engine doesn't know: a ring giving +2 to History checks, a holy book
// giving Advantage on Religion checks while held close.
//
// Stored on the inventory row: bonuses: [{ target, kind, value }] and
// bonusesActive (false while the item isn't in use; default true).
//   target: 'skill:History' | 'check:int' | 'save:wis' | 'checks' (every
//           ability check, skills too) | 'saves' (every saving throw) | 'initiative'
//           | 'ac' | 'spellAttack' | 'spellDc' (all bonus only)
//           | 'beastAttack' | 'beastDamage' (bonus only: the beast's own attacks
//             in Wild Shape, rules/wildShape.js; nothing outside it)
//           | 'spellHealing' (bonus only, and the one that may be dice: value
//             '1d4' or '1d4+1'; added to healing a spell of theirs rolls)
//           | 'score:str' (kind 'bonus': raised by value, to 30 at most; 'set':
//             the score becomes value unless it is already higher)
//           | 'damage:Fire' (kind 'resistance' | 'immunity' | 'vulnerability')
//           | 'condition:Charmed' (kind 'immunity')
//   kind:   'bonus' (value -10…10) | 'advantage' | 'disadvantage' (rolls);
//           'set' (scores); 'resistance' | 'immunity' | 'vulnerability' (defenses)
// AC, spell and score bonuses join the magic items' (rules/magicItems.js
// magicItemEffects); resistances and immunities the defenses (rules/defenses.js).

const { SKILLS } = require('./util');

const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const KINDS = ['bonus', 'advantage', 'disadvantage', 'set', 'resistance', 'immunity', 'vulnerability'];
const DAMAGE_TYPES = ['Acid', 'Bludgeoning', 'Cold', 'Fire', 'Force', 'Lightning', 'Necrotic', 'Piercing', 'Poison', 'Psychic', 'Radiant', 'Slashing', 'Thunder'];
const CONDITIONS = ['Blinded', 'Charmed', 'Deafened', 'Exhaustion', 'Frightened', 'Grappled', 'Incapacitated', 'Invisible', 'Paralyzed', 'Petrified', 'Poisoned', 'Prone', 'Restrained', 'Stunned', 'Unconscious'];
const MAX_BONUSES = 12;

function targetLabel(target) {
  const [type, key] = String(target).split(':');
  if (type === 'skill') return `${key} checks`;
  if (type === 'check') return `${ABILITY_NAMES[key]} checks`;
  if (type === 'save') return `${ABILITY_NAMES[key]} saves`;
  if (type === 'score') return ABILITY_NAMES[key];
  if (type === 'damage') return `${key} damage`;
  if (type === 'condition') return key;
  return { checks: 'all ability checks', saves: 'all saving throws', initiative: 'Initiative', ac: 'AC', spellAttack: 'spell attacks', spellDc: 'spell save DC', spellHealing: 'healing spells', beastAttack: 'attack rolls in Wild Shape', beastDamage: 'attack damage in Wild Shape' }[target] || target;
}

function validTarget(target) {
  const [type, key] = String(target || '').split(':');
  if (type === 'skill') return Object.hasOwn(SKILLS, key);
  if (type === 'check' || type === 'save' || type === 'score') return ABILITIES.includes(key);
  if (type === 'damage') return DAMAGE_TYPES.includes(key);
  if (type === 'condition') return CONDITIONS.includes(key);
  return ['checks', 'saves', 'initiative', 'ac', 'spellAttack', 'spellDc', 'spellHealing', 'beastAttack', 'beastDamage'].includes(target);
}

// The kinds each target takes.
function kindsFor(target) {
  const type = String(target || '').split(':')[0];
  if (['ac', 'spellAttack', 'spellDc', 'spellHealing', 'beastAttack', 'beastDamage'].includes(target)) return ['bonus'];
  if (type === 'score') return ['bonus', 'set'];
  if (type === 'damage') return ['resistance', 'immunity', 'vulnerability'];
  if (type === 'condition') return ['immunity'];
  return ['bonus', 'advantage', 'disadvantage'];
}

// "+2 to History checks", "Advantage on Religion checks", "+1 AC",
// "Strength 19", "Resistance to Fire damage", "Immune to Charmed".
function describeBonus(bonus) {
  const what = targetLabel(bonus.target);
  const signed = `${String(bonus.value).startsWith('-') ? '' : '+'}${bonus.value}`;
  if (bonus.kind === 'advantage') return `Advantage on ${what}`;
  if (bonus.kind === 'disadvantage') return `Disadvantage on ${what}`;
  if (bonus.kind === 'set') return `${what} ${bonus.value}`;
  if (bonus.kind === 'resistance') return `Resistance to ${what}`;
  if (bonus.kind === 'vulnerability') return `Vulnerable to ${what}`;
  if (bonus.kind === 'immunity') return `Immune to ${what}`;
  if (bonus.target === 'ac') return `${signed} AC`;
  return `${signed} to ${what}`;
}

// "1d4", "2d6 + 1" → tidy dice, or null when it isn't dice.
function healingDice(value) {
  const text = String(value === undefined || value === null ? '' : value).replace(/\s+/g, '').toLowerCase();
  const match = text.match(/^(\d{0,2})d(4|6|8|10|12|20)(?:\+(\d{1,2}))?$/);
  if (!match) return null;
  const count = match[1] === '' ? 1 : Number(match[1]);
  const flat = Number(match[3] || 0);
  if (count < 1 || count > 10 || flat > 10) return null;
  return `${count}d${match[2]}${flat ? `+${flat}` : ''}`;
}

// What the items' healing bonuses add to a healing spell's roll, added up:
// { formula: '2d4+1' ('' for nothing), items: ['Healer Ring'] }.
function spellHealingBonus(sheetData) {
  const { spellHealing, healingItems } = itemBonusTotals(sheetData);
  const dice = {};
  let flat = 0;
  for (const value of spellHealing) {
    const [, count, sides, extra] = String(value).match(/^(\d+)d(\d+)(?:\+(\d+))?$/) || [];
    if (!sides) { flat += Number(value) || 0; continue; }
    dice[sides] = Math.min(50, (dice[sides] || 0) + Number(count));
    flat += Number(extra) || 0;
  }
  const parts = Object.entries(dice).map(([sides, count]) => `${count}d${sides}`);
  const text = parts.join('+');
  return { formula: flat ? `${text}${flat > 0 && text ? '+' : ''}${flat}` : text, items: healingItems };
}

// Checks a list from the sheet; returns the clean list.
function validateItemBonuses(list) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) throw new Error('Bonuses must be a list.');
  if (list.length > MAX_BONUSES) throw new Error(`At most ${MAX_BONUSES} bonuses per item.`);
  return list.map(raw => {
    const bonus = raw || {};
    if (!validTarget(bonus.target)) throw new Error('Choose what the bonus applies to.');
    if (!kindsFor(bonus.target).includes(bonus.kind)) throw new Error(`${targetLabel(bonus.target)} takes: ${kindsFor(bonus.target).join(', ')}.`);
    if (bonus.kind === 'set') {
      const value = Number(bonus.value);
      if (!Number.isInteger(value) || value < 1 || value > 30) throw new Error('A score must be a whole number from 1 to 30.');
      return { target: bonus.target, kind: 'set', value };
    }
    if (bonus.kind !== 'bonus') return { target: bonus.target, kind: bonus.kind };
    if (bonus.target === 'spellHealing') {
      const dice = healingDice(bonus.value);
      if (dice) return { target: bonus.target, kind: 'bonus', value: dice };
      if (!Number.isInteger(Number(bonus.value)) || Number(bonus.value) === 0 || Math.abs(Number(bonus.value)) > 10) {
        throw new Error('A healing bonus is dice such as 1d4 or 1d4+1, or a whole number up to 10.');
      }
    }
    const value = Number(bonus.value);
    if (!Number.isInteger(value) || value === 0 || value < -10 || value > 10) throw new Error('A bonus must be a whole number from -10 to 10 (not 0).');
    return { target: bonus.target, kind: 'bonus', value };
  });
}

// The bonuses of items in use, added up:
// { skills: { History: 2 }, checks: { int: 0 }, saves: {}, allChecks, allSaves,
//   initiative, advantage: { 'skill:Religion': ['Holy Book'] }, disadvantage: {},
//   ac, spellAttack, spellDc, scoreBonus: { str: 2 }, scoreSet: { str: 19 },
//   beastAttack, beastDamage, beastItems: ['Collar'],
//   spellHealing: ['1d4', 1], healingItems: ['Healer Ring'],
//   acParts: [{ label, value }], scoreItems: { str: ['Belt'] },
//   defenses: [{ kind, text, source, when }] }.
function itemBonusTotals(sheetData) {
  const totals = {
    skills: {}, checks: {}, saves: {}, allChecks: 0, allSaves: 0, initiative: 0, advantage: {}, disadvantage: {},
    ac: 0, spellAttack: 0, spellDc: 0, beastAttack: 0, beastDamage: 0, beastItems: [], spellHealing: [], healingItems: [], scoreBonus: {}, scoreSet: {}, acParts: [], scoreItems: {}, defenses: []
  };
  // Edited magic items too, while worn (required here: magicItems.js loads this one).
  for (const row of require('./magicItems').customItemRows(sheetData)) {
    if (!row || !Array.isArray(row.bonuses) || row.bonusesActive === false) continue;
    const item = row.nickname || row.name;
    for (const bonus of row.bonuses) {
      if (!validTarget(bonus.target)) continue;
      const [type, key] = bonus.target.split(':');
      if (['resistance', 'immunity', 'vulnerability'].includes(bonus.kind)) {
        totals.defenses.push({ kind: type === 'condition' ? 'condition' : bonus.kind, text: key, source: item, when: null });
        continue;
      }
      if (type === 'score') {
        const value = Number(bonus.value) || 0;
        if (bonus.kind === 'set') totals.scoreSet[key] = Math.max(totals.scoreSet[key] || 0, value);
        else totals.scoreBonus[key] = (totals.scoreBonus[key] || 0) + value;
        (totals.scoreItems[key] = totals.scoreItems[key] || []).push(item);
        continue;
      }
      if (bonus.target === 'spellHealing') {
        totals.spellHealing.push(bonus.value);
        if (!totals.healingItems.includes(item)) totals.healingItems.push(item);
        continue;
      }
      if (['ac', 'spellAttack', 'spellDc', 'beastAttack', 'beastDamage'].includes(bonus.target)) {
        const value = Number(bonus.value) || 0;
        totals[bonus.target] += value;
        if (bonus.target === 'ac') totals.acParts.push({ label: item, value });
        if (bonus.target.startsWith('beast') && !totals.beastItems.includes(item)) totals.beastItems.push(item);
        continue;
      }
      if (bonus.kind === 'advantage' || bonus.kind === 'disadvantage') {
        (totals[bonus.kind][bonus.target] = totals[bonus.kind][bonus.target] || []).push(item);
        continue;
      }
      const value = Number(bonus.value) || 0;
      if (type === 'skill') totals.skills[key] = (totals.skills[key] || 0) + value;
      else if (type === 'check') totals.checks[key] = (totals.checks[key] || 0) + value;
      else if (type === 'save') totals.saves[key] = (totals.saves[key] || 0) + value;
      else if (bonus.target === 'checks') totals.allChecks += value;
      else if (bonus.target === 'saves') totals.allSaves += value;
      else if (bonus.target === 'initiative') totals.initiative += value;
    }
  }
  return totals;
}

// What items add to one roll, and who grants Advantage / Disadvantage on it.
// roll: { type: 'skill', skill, ability } | { type: 'check', ability } |
//       { type: 'save', ability } | { type: 'initiative' }.
function itemBonusFor(totals, roll) {
  let value = 0;
  const targets = [];
  if (roll.type === 'skill') {
    value = (totals.skills[roll.skill] || 0) + (totals.checks[roll.ability] || 0) + totals.allChecks;
    targets.push(`skill:${roll.skill}`, `check:${roll.ability}`, 'checks');
  } else if (roll.type === 'check') {
    value = (totals.checks[roll.ability] || 0) + totals.allChecks;
    targets.push(`check:${roll.ability}`, 'checks');
  } else if (roll.type === 'save') {
    value = (totals.saves[roll.ability] || 0) + totals.allSaves;
    targets.push(`save:${roll.ability}`, 'saves');
  } else if (roll.type === 'initiative') {
    value = totals.initiative;
    targets.push('initiative');
  }
  const from = kind => [...new Set(targets.flatMap(target => totals[kind][target] || []))];
  return { value, advantage: from('advantage'), disadvantage: from('disadvantage') };
}

// What a bonus can apply to, for the editors (public/item-bonuses.js).
const itemBonusTargets = () => ({ skills: Object.keys(SKILLS).sort(), abilities: ABILITIES, damageTypes: DAMAGE_TYPES, conditions: CONDITIONS });

module.exports = {
  itemBonusTargets,
  spellHealingBonus,
  ITEM_BONUS_KINDS: KINDS,
  ITEM_BONUS_CONDITIONS: CONDITIONS,
  itemBonusKindsFor: kindsFor,
  describeItemBonus: describeBonus,
  itemBonusTargetLabel: targetLabel,
  validateItemBonuses,
  itemBonusTotals,
  itemBonusFor
};

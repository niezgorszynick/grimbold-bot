// rules/steed.js — Find Steed (2024 PHB): the Otherworldly Steed as a form of
// the companion on the sheet (rules/familiars.js). Unlike a familiar's, its
// numbers come from the level the spell was cast at (options.steedLevel; 2,
// Faithful Steed's free cast, until chosen) and from its caster: AC 10 + level,
// HP 5 + 10 × level, Fly from level 4, the caster's spell attack bonus and save
// DC. It attacks and shares its rider's initiative. Celestial, Fey or Fiend
// decides its damage type and Bonus Action. The stat block is built here, in
// our own words, so it doesn't need rules/content/monsters.md.

'use strict';

const STEED_FORM = 'Otherworldly Steed';
const FIND_STEED = 'Find Steed';
const MIN_STEED_LEVEL = 2;
const DAMAGE_TYPES = { Celestial: 'Radiant', Fey: 'Psychic', Fiend: 'Necrotic' };

const isSteed = form => String(form || '').trim().toLowerCase() === STEED_FORM.toLowerCase();

// The caster's side of the steed, or null without Find Steed. sources: the
// spell sources that have it; slots: getSpellSlots of the character's classes.
function steedRules(sources, slots, { faithful = false, spectral = false } = {}) {
  if (!sources.length) return null;
  const best = [...sources].sort((a, b) => (b.attackBonus || 0) - (a.attackBonus || 0))[0];
  const highest = Math.max(((slots && slots.slots) || []).length, (slots && slots.pact && slots.pact.slotLevel) || 0);
  return {
    label: best.label, saveDc: best.saveDc, attackBonus: best.attackBonus,
    maxLevel: Math.min(9, Math.max(MIN_STEED_LEVEL, highest)),
    faithful, spectral
  };
}

// The spell level the steed was summoned with: a whole number the caster can
// reach (any, when the DM allowed the form to someone without the spell).
function cleanSteedLevel(value, steed) {
  const level = Number(value);
  return Number.isInteger(level) && level >= MIN_STEED_LEVEL && level <= (steed ? steed.maxLevel : 9) ? level : null;
}

function steedBlock(status, familiar = {}) {
  const steed = status && status.steed;
  const caster = steed || (status && status.spellcasting) || {};
  const creatureType = DAMAGE_TYPES[familiar.creatureType] ? familiar.creatureType : 'Celestial';
  const level = cleanSteedLevel(familiar.options && familiar.options.steedLevel, steed) || MIN_STEED_LEVEL;
  const hpMax = 5 + 10 * level;
  const damageType = DAMAGE_TYPES[creatureType];
  const hasAttack = Number.isInteger(caster.attackBonus);
  const signed = value => (value >= 0 ? `+${value}` : `${value}`);
  const average = Math.floor(4.5 + level);
  const bonusAction = {
    Celestial: {
      name: 'Healing Touch (once per Long Rest)', text: `A creature within 5 ft. of the steed regains 2d8 + ${level} HP.`,
      roll: { id: 'familiar:healingTouch', formula: `2d8+${level}`, type: 'Healing' }
    },
    Fey: { name: 'Fey Step (once per Long Rest)', text: 'The steed teleports with its rider to a free space of your choice up to 60 ft. away.' },
    Fiend: {
      name: 'Fell Glare (once per Long Rest)',
      text: `One creature within 60 ft. that the steed can see makes a WIS save (DC ${caster.saveDc || 'your spell save DC'}) or is Frightened until the end of your next turn.` +
        (steed && steed.spectral ? ' Cast with Death Points (Unholy Steed): targets you choose have Disadvantage on the save.' : '')
    }
  }[creatureType];
  return {
    name: familiar.name || STEED_FORM,
    form: STEED_FORM,
    steed: true,
    steedLevel: level,
    creatureType,
    typeLine: `Large ${creatureType} (${STEED_FORM}, level ${level} spell)`,
    size: 'Large',
    crText: '—',
    armorClass: 10 + level,
    armorClassText: `${10 + level} (10 + the spell's level)`,
    hpMax,
    hpBase: hpMax,
    hpBonus: 0,
    speed: level >= 4 ? '60 ft., Fly 60 ft.' : '60 ft.',
    initiative: 1,
    abilities: { str: 18, dex: 12, con: 14, int: 6, wis: 12, cha: 8 },
    saves: { str: 4, dex: 1, con: 2, int: -2, wis: 1, cha: -1 },
    skills: {},
    skillsText: '',
    senses: 'Passive Perception 11',
    languages: 'Telepathy 1 mile (only with you)',
    resistances: '',
    immunities: '',
    vulnerabilities: '',
    traits: [
      { name: 'Life Bond', text: 'When a level 1+ spell restores HP to you, the steed regains as many if you are within 5 ft. of it.' },
      { name: 'Steed', text: 'It shares your initiative and is a controlled mount while you ride it. While you are Incapacitated, it acts on its own right after your turn and protects you. It disappears at 0 HP or if you die.' }
    ],
    actions: [{
      name: 'Otherworldly Slam',
      text: `Melee Attack Roll: ${hasAttack ? signed(caster.attackBonus) : 'your spell attack bonus'}, reach 5 ft. Hit: ${average} (1d8+${level}) ${damageType} damage.`,
      ...(hasAttack ? { attack: { kind: 'melee', bonus: caster.attackBonus, reach: 'reach 5 ft.', damage: { formula: `1d8+${level}`, type: damageType, text: `${average} (1d8+${level}) ${damageType}`, others: [] } } } : {})
    }],
    canAttack: true,
    bonusActions: [bonusAction],
    reactions: [],
    legendaryActions: [],
    notes: [],
    wildCompanion: false
  };
}

module.exports = { STEED_FORM, FIND_STEED, MIN_STEED_LEVEL, isSteed, steedRules, cleanSteedLevel, steedBlock };

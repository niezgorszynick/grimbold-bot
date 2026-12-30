// rules/featActions.js — What feats let a character do: Bonus Actions,
// Reactions, uses per rest and dice, for the Resources card (same entries as
// rules/classResources.js; max 0 = nothing to count, only text and rolls).
// Feats that only change numbers or cast spells aren't here: the sheet works
// those out elsewhere (rules/combat.js, rules/spellbook.js), and the full text
// of every feat is on the features card. Familiar feats are on the familiar.
//
// Short summaries in our own words; the book text stays off Git.

'use strict';

const { abilityModifier, proficiencyBonus } = require('./util');
const { getClass } = require('./classes');

const signed = value => (value ? `${value > 0 ? '+' : ''}${value}` : '');
const roll = (label, formula, key = 'roll') => ({ key, label, formula });
const HELPS = 'after a failed save, it may turn it into a success';

// feat → entries for c: { pb, level, mods, picked (modifier of the ability
// raised with the feat), dc(modifier), has(feat), hitDice }. Each entry:
// [name, max, recovery, text, rolls, { pool }]; max 0 = no uses to count.
const FEAT_ACTIONS = {
  // ─── Origin feats ───
  Healer: c => [['Battle Medic', 0, 'long', `Utilize action, spending a use of a Healer's Kit: a creature within 5 ft. spends one of its Hit Dice and regains the roll + ${c.pb} HP. Reroll 1s.`,
    [6, 8, 10, 12].map(die => roll(`Heal, d${die} Hit Die`, `1d${die}+${c.pb}`, `d${die}`))]],
  Musician: c => [['Encouraging Song', 0, 'short', `As you finish a Short or Long Rest: up to ${c.pb} allies who hear your song gain Heroic Inspiration.`]],
  'Arcane Artist': () => [['Inspiring Magic', 1, 'long', 'When you cast an Illusion spell: an ally within 30 ft. who can see you gains Heroic Inspiration.']],
  'Arcane Infiltrator': c => [['Cunning Diversion', c.pb, 'long', 'Bonus Action: take the Dodge action.']],
  'Arcane Omens': c => [['Helpful Premonition', c.pb, 'long', `Reaction, when you or a creature you can see within 30 ft. fails a save: add 1d4 (${HELPS}).`, [roll('Bonus to the save', '1d4')]]],
  'Arcane Overload': c => [['Power Surge', 1, 'long', `When an Evocation spell of yours deals damage: +${c.pb} to one of its damage rolls.`]],
  'Arcane Safeguard': c => [['Resistance as a Bonus Action', c.pb, 'long', 'Bonus Action: cast the Resistance cantrip.']],
  'Arcane Undertaker': () => [['Understanding of Death', 1, 'long', 'When you use the Help action to stabilize a creature at 0 HP: you gain Heroic Inspiration.']],
  'Portal Jumper': c => [['Portal Step', c.pb, 'long', 'Once per turn, spend 15 ft. of movement: teleport to a free space you can see within 15 ft.']],
  'Transmuted Anatomy': c => [['Resilient Anatomy', c.pb, 'long', `Reaction, when you fail a Constitution save: add 1d4 (${HELPS}).`, [roll('Bonus to the save', '1d4')]]],
  'Sharp Eye': c => [['Sharp Eye', c.pb, 'long', "Search or Study action: Advantage on the ability checks it makes. A failed check doesn't spend the use."]],
  Survivor: c => [['Steel Yourself', 1, 'long', `Reaction, when you fail a save against being Charmed or Frightened: +${c.pb} to it.`]],
  'Gathered Whispers': c => [['Unearthly Scream', c.pb, 'long', `Reaction, when an attack roll hits you: +${c.pb} AC against it, which may make it miss.`]],
  'Living Shadow': c => [['Lengthened Strike', c.pb, 'long', 'On a melee attack roll of your Attack or Magic action: +10 ft. reach for it.']],
  'Mist Walker': c => [['Mist Walk', c.pb, 'long', 'Reaction, when you take damage or fail a save against being Grappled or Restrained: teleport up to 15 ft. to a free space you can see.']],
  'Symbiotic Being': c => [['Sustained Symbiosis', c.pb, 'long', `Reaction, when you fail a save: spend a Hit Die (mark it as spent) and add the roll (${HELPS}).`, c.hitDice.map(die => roll('Hit Die', `1d${die}`, `d${die}`))]],
  'Aberrant Dragonmark': c => {
    const greater = c.has('Greater Aberrant Mark');
    const die = greater ? '1d6' : '1d4';
    return [
      ['Aberrant Fortitude', 1, greater ? 'short' : 'long', `Reaction, when you fail a Constitution save: add ${die} (${HELPS}).`, [roll('Bonus to the save', die)]],
      ['Aberrant Surge', 0, 'long', "When you cast this feat's level 1 spell: spend a Hit Die (mark it as spent) and roll it. Even: that many Temporary HP. Odd: a creature within 30 ft. takes that much Force damage (you, if there is none).", c.hitDice.map(d => roll('Hit Die', `1d${d}`, `d${d}`))]
    ];
  },
  'Mark of Sentinel': c => [['Vigilant Guardian', c.pb, 'long', 'Reaction, when an attack roll hits a creature you can see within 5 ft.: swap places with it and take the hit instead.' +
    (c.has('Greater Mark of Sentinel') ? ' In the same Reaction you can make one attack with a weapon or Unarmed Strike.' : '')]],

  // ─── General feats ───
  Charger: () => [['Charge Attack', 0, 'long', 'Once on each of your turns, after moving 10 ft. straight at the target, a melee hit of your Attack action deals +1d8 damage, or pushes the target 10 ft. (up to one size larger than you).', [roll('Charge damage', '1d8')]]],
  Chef: c => [
    ['Bolstering Treats', c.pb, 'long', `Cooked on a Long Rest (or in 1 hour), good for 8 hours. Bonus Action to eat one: ${c.pb} Temporary HP.`],
    ['Replenishing Meal', 0, 'short', `On a Short Rest you cook for up to ${4 + c.pb} creatures: each that spends Hit Dice regains an extra 1d8 HP.`, [roll('Extra healing', '1d8')]]
  ],
  'Defensive Duelist': c => [['Parry', 0, 'long', `Reaction, holding a Finesse weapon, when a melee attack hits you: +${c.pb} AC against melee attacks until the start of your next turn, which may make it miss.`]],
  'Dual Wielder': () => [['Enhanced Dual Wielding', 0, 'long', "Bonus Action, after attacking with a Light weapon in your Attack action: one attack with a different Melee weapon that isn't Two-Handed (no ability modifier to its damage)."]],
  Durable: c => [['Speedy Recovery', 0, 'long', 'Bonus Action: spend a Hit Die (mark it as spent) and regain HP equal to the roll.', c.hitDice.map(die => roll('Heal', `1d${die}`, `d${die}`))]],
  'Great Weapon Master': c => [['Hew', 0, 'long', `Bonus Action, right after a Critical Hit with a Melee weapon or dropping a creature to 0 HP with one: one attack with that weapon. Heavy Weapon Mastery: hits with a Heavy weapon in your Attack action deal +${c.pb} damage (add it yourself).`]],
  'Inspiring Leader': c => [['Bolstering Performance', 0, 'short', `As you finish a Short or Long Rest: up to six allies within 30 ft. (you too) gain ${Math.max(0, c.level + c.picked)} Temporary HP.`]],
  'Keen Mind': () => [['Quick Study', 0, 'long', 'Bonus Action: take the Study action.']],
  'Mage Slayer': () => [['Guarded Mind', 1, 'short', 'When you fail an Intelligence, Wisdom or Charisma save: succeed instead.']],
  Observant: () => [['Quick Search', 0, 'long', 'Bonus Action: take the Search action.']],
  Poisoner: c => [['Apply Poison', 0, 'long', `Bonus Action: coat a weapon or piece of ammunition with a dose you brewed (1 hour and 50 GP make ${c.pb}). For 1 minute or until it deals damage: CON save (DC ${c.dc(c.picked)}) or 2d8 Poison damage and Poisoned until the end of your next turn.`, [roll('Poison damage', '2d8')]]],
  'Polearm Master': c => [
    ['Pole Strike', 0, 'long', 'Bonus Action, after attacking with a Quarterstaff, a Spear or a Heavy weapon with Reach in your Attack action: a melee attack with its other end, d4 Bludgeoning.', [roll('Pole Strike damage (Strength)', `1d4${signed(c.mods.str)}`)]],
    ['Reactive Strike', 0, 'long', 'Reaction, holding such a weapon, when a creature enters its reach: one melee attack against it.']
  ],
  'Ritual Caster': () => [['Quick Ritual', 1, 'long', 'Cast a prepared Ritual spell with its normal casting time, without a spell slot.']],
  Sentinel: () => [['Guardian', 0, 'long', 'Opportunity Attack (your Reaction) when a creature within 5 ft. Disengages or hits someone other than you. Halt: a creature you hit with an Opportunity Attack has Speed 0 for the rest of the turn.']],
  'Shield Master': c => [
    ['Shield Bash', 0, 'long', `Once on each of your turns, after a melee weapon hit in your Attack action on a creature within 5 ft.: STR save (DC ${c.dc(c.mods.str)}) or it is pushed 5 ft. or falls Prone.`],
    ['Interpose Shield', 0, 'long', 'Reaction, with a Shield, when you succeed on a Dexterity save for half damage: take none.']
  ],
  Telekinetic: c => [['Telekinetic Shove', 0, 'long', `Bonus Action: a creature you can see within 30 ft. makes a STR save (DC ${c.dc(c.picked)}) or moves 5 ft. toward or away from you.`]],
  'War Caster': () => [['Reactive Spell', 0, 'long', 'Reaction, instead of an Opportunity Attack when a creature leaves your reach: cast a spell with a casting time of one action that targets only that creature.']],
  'Undead Grasp': () => [['Undead Grasp', 0, 'long', 'When Chill Touch deals damage, spend a spell slot: +1d10 Necrotic per slot level, and a CON save (your spell save DC) or Paralyzed until the start of your next turn.',
    [1, 2, 3, 4, 5].map(level => roll(`Level ${level} slot (Necrotic)`, `${level}d10`, `slot${level}`))]],
  'Divination Adept': () => [['Prescient Intervention', 1, 'long', 'Reaction, when a creature you can see within 60 ft. makes a D20 Test: give it Advantage or Disadvantage. Casting a Divination spell with a spell slot also brings the use back.']],
  'Evocation Adept': c => [['Fueled Evocation', 0, 'long', "Once per turn, when an Evocation spell of yours deals damage: spend up to two Hit Dice (mark them as spent) and add the total to one of its damage rolls.", hitDiceRolls(c)]],
  'Necromancy Adept': c => [['Life Manipulation', 0, 'long', 'When you cast a Necromancy spell with a spell slot: spend up to two Hit Dice (mark them as spent) and regain the total + the slot\'s level in HP.', hitDiceRolls(c)]],
  'Spell Resistant': c => [['Magic Resistant', c.pb, 'long', `When you would fail a save against a spell or magical effect: add 1d6 (${HELPS}).`, [roll('Bonus to the save', '1d6')]]],
  'Spell Subterfuge': c => [['Shrouding Spells', Math.max(1, c.picked), 'long', 'Bonus Action, after casting a spell of one action with a spell slot: both Dash and Hide.']],
  'Greater Aberrant Mark': c => [['Mark of Inspiration', c.pb, 'long', `When you cast a cantrip: spend one or two Hit Dice (mark them as spent). You gain the total ${c.mods.con < 0 ? '−' : '+'} ${Math.abs(c.mods.con)} in Temporary HP, and a creature within 30 ft. takes the total in Force damage.`, hitDiceRolls(c)]],
  'Greater Mark of Handling': c => [
    ['Subdue Animal', c.pb, 'long', `Magic action: a Beast or Monstrosity you can see within 30 ft. makes a WIS save (DC ${c.dc(c.mods.wis)}) or is Frightened until the start of your next turn.`],
    ['Improved Handling', 0, 'long', "Your mount's Reaction, right after you hit a target within 5 ft. of it with a melee attack: it moves up to its Speed or makes one attack."]
  ],
  'Greater Mark of Healing': c => [['Improved Healing', c.pb - 1, 'long', `Healing Touch casts Cure Wounds without a spell slot ${c.pb} times in all: these come after the free cast on the Spells tab. Its dice that roll 1 or 2 count as 3.`]],
  'Greater Mark of Hospitality': c => [['Improved Hospitality', 1, 'long', `When you cast Purify Food and Drink: instead, creatures you choose within 30 ft. lose 1 Exhaustion level and gain Temporary HP equal to ${c.pb} + your Intelligence, Wisdom or Charisma modifier (as chosen with the feat).`]],
  'Greater Mark of Passage': () => [['Improved Passage', 0, 'long', 'When you cast Misty Step with Magical Passage: up to two willing creatures within 30 ft. can each take a Reaction to teleport up to 30 ft. too.']],
  'Greater Mark of Scribing': () => [['Inspired Scribing', 1, 'long', 'When you cast Comprehend Languages: up to three willing creatures within 30 ft. share it, and you can all speak telepathically within 1 mile of each other.']],
  'Greater Mark of Warding': c => [['Improved Warding', c.pb, 'long', 'Reaction, when a creature attacks you or someone you can see within 30 ft.: Disadvantage on that attack roll.']],
  'Potent Dragonmark': c => [['Dragonmark Spell Slot', 1, 'short', `One extra level ${Math.min(5, Math.ceil(c.level / 2))} spell slot, only for spells you have prepared from your Dragonmark feat or this one.`]],

  // ─── Fighting Styles ───
  Interception: c => [['Interception', 0, 'long', `Reaction, holding a Shield or a weapon, when a creature you can see hits someone within 5 ft. of you: reduce the damage by 1d10 + ${c.pb}.`, [roll('Damage reduced', `1d10+${c.pb}`)]]],
  Protection: () => [['Protection', 0, 'long', 'Reaction, holding a Shield, when a creature you can see attacks someone else within 5 ft. of you: Disadvantage on that attack and all others against them until the start of your next turn, while you stay within 5 ft.']],
  'Unarmed Fighting': () => [['Unarmed Fighting: grapple damage', 0, 'long', 'At the start of each of your turns: 1d4 Bludgeoning to one creature you have Grappled.', [roll('Bludgeoning', '1d4')]]],

  // ─── Epic Boons ───
  'Boon of Combat Prowess': () => [['Peerless Aim', 0, 'long', 'When an attack roll of yours misses: it hits instead. Not again until the start of your next turn.']],
  'Boon of Dimensional Travel': () => [['Blink Steps', 0, 'long', 'Right after your Attack or Magic action: teleport up to 30 ft. to a free space you can see.']],
  'Boon of Energy Resistance': c => [['Energy Redirection', 0, 'long', `Reaction, when you take damage of a type you chose: another creature you can see within 60 ft. makes a DEX save (DC ${c.dc(c.mods.con)}) or takes 2d12${c.mods.con ? ` ${c.mods.con < 0 ? '−' : '+'} ${Math.abs(c.mods.con)}` : ''} of it.`, [roll('Redirected damage', `2d12${signed(c.mods.con)}`)]]],
  'Boon of Fate': () => [['Improve Fate', 1, 'short', 'When you or a creature within 60 ft. makes a D20 Test: add or subtract 2d4. Rolling Initiative also brings the use back.', [roll('Bonus or penalty', '2d4')]]],
  'Boon of Recovery': () => [
    ['Last Stand', 1, 'long', 'When you would drop to 0 HP: drop to 1 HP instead and regain half your maximum HP.'],
    ['Recover Vitality (d10 pool)', 10, 'long', 'Bonus Action: spend dice from the pool and regain that many d10s of HP.', Array.from({ length: 10 }, (_, index) => roll(`Heal, ${index + 1} ${index ? 'dice' : 'die'}`, `${index + 1}d10`, `heal${index + 1}`)), { pool: true }]
  ],
  'Boon of Speed': () => [['Escape Artist', 0, 'long', 'Bonus Action: Disengage, which also ends the Grappled condition on you.']],
  'Boon of Spell Recall': () => [['Free Casting', 0, 'long', "When you cast with a level 1–4 spell slot: roll 1d4. If it equals the slot's level, the slot isn't spent.", [roll('Free Casting', '1d4')]]],
  'Boon of the Night Spirit': () => [['Merge with Shadows', 0, 'long', 'Bonus Action, in Dim Light or Darkness: become Invisible until right after your next action, Bonus Action or Reaction.']],
  'Boon of Erupting Spellpower': () => [['Spell Overload', 1, 'short', 'When you cast a damaging spell with a spell slot: its damage dice that roll 1 or 2 count as 3, and creatures it damages fall Prone. Rolling Initiative also brings the use back.']],
  'Boon of Magic School Mastery': () => [['Signature Arcanum', 1, 'long', 'Cast the spell (level 7 or lower) you chose from your school without a spell slot.']],
  'Boon of Siberys': () => [['Siberys Magic', 1, 'short', 'Cast the spell you chose for this boon without a spell slot or components.']]
};

function hitDiceRolls(c) {
  return c.hitDice.flatMap(die => [1, 2].map(count => roll(count === 1 ? 'One Hit Die' : 'Two Hit Dice', `${count}d${die}`, `${count}d${die}`)));
}

// feats: rules/feats.js collectCharacterFeats; scoreOf(ability): the score now.
function featActions(feats, classRows, scoreOf) {
  const { featName, featData } = require('./feats');
  const rows = classRows || [];
  const level = Math.max(1, rows.reduce((sum, row) => sum + row.level, 0));
  const pb = proficiencyBonus(level);
  const mods = Object.fromEntries(['str', 'dex', 'con', 'int', 'wis', 'cha'].map(ability => [ability, abilityModifier(scoreOf(ability))]));
  const hitDice = [...new Set(rows.map(row => getClass(row.className)).filter(Boolean).map(data => Number(String(data.hitDie).replace(/\D/g, ''))).filter(Boolean))].sort((a, b) => b - a);
  const names = new Set((feats || []).map(featName));
  const done = new Set();
  const result = [];
  for (const feat of feats || []) {
    const name = featName(feat);
    if (!Object.hasOwn(FEAT_ACTIONS, name) || done.has(name)) continue;
    done.add(name);
    // The ability raised with the feat; on old sheets without it, the best it allows.
    const options = (featData(name) || {}).abilityIncrease;
    const abilities = Object.hasOwn(mods, feat.ability || '') ? [feat.ability] : Array.isArray(options) ? options : Object.keys(mods);
    const context = { pb, level, mods, hitDice, picked: Math.max(...abilities.map(ability => mods[ability])), dc: mod => 8 + mod + pb, has: other => names.has(other) };
    for (const [title, max, recovery, text, rolls = [], extra = {}] of FEAT_ACTIONS[name](context)) {
      const key = `feat${title.replace(/[^A-Za-z]+(.)?/g, (_, char) => (char || '').toUpperCase())}`;
      result.push({ key, name: title, source: name, feat: true, max, recovery, pool: Boolean(extra.pool), text, rolls: rolls.map(entry => ({ ...entry, label: `${title}: ${entry.label}` })) });
    }
  }
  return result;
}

module.exports = { FEAT_ACTIONS, featActions };

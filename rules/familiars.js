// rules/familiars.js — Find Familiar (2024 PHB) on the character sheet: who
// has a familiar, which forms they may give it, and its stat block with what
// their feats and invocations add.
//
// A character has a familiar when they can cast Find Familiar: a prepared
// spell (or a Wizard's spellbook, for the ritual), Pact of the Chain,
// Familiar Friend (Arcana Unleashed), or a Druid's Wild Companion (level 2).
// The DM may also grant one to anyone (db/familiars.js keeps that).
//
// Forms: a CR 0 Beast from the monster catalog; Pact of the Chain adds the
// special forms (CHAIN_FORMS). The DM may allow any catalog statblock, or
// write one for this character (CUSTOM_FORM, kept by db/familiars.js): it keeps
// the creature type the DM wrote, and attacks if the DM ticked that.
// The familiar is a Celestial, Fey or Fiend instead of a Beast (a Druid's
// Wild Companion is Fey) and can't attack, except with Pact of the Chain
// (its Reaction, when the warlock gives up an attack).
//
// Necromancer (Arcana Unleashed, Wizard 3): Undead Familiar puts Find
// Familiar in the spellbook (rules/spellbook.js) and adds the Skeleton and
// Zombie forms (always Undead); a normal form can be Undead too, and the
// familiar attacks with its Reaction like a Pact of the Chain familiar. Its
// stat block notes the Necromancer features that touch an Undead you control
// (Undead Vitality; Withering Strike at 6; Harvest Undead at 10; Extinguish
// Undead at 14).
//
// Find Steed (Paladin 5, Unholy Steed, ...) uses the same card and slot: the
// form Otherworldly Steed, with its own numbers (rules/steed.js).
//
// Familiar Friend: +2 × character level HP. Elemental, Otherworldly and
// Soothing Familiar add their effects; Warlike Familiar its Intercept Attack
// (and the Battle Familiar spell, rules/bookFeats.js). Investment of the
// Chain Master: Fly or Swim 40 ft., Quick Attack, the warlock's save DC, and
// Necrotic or Radiant instead of weapon damage.

const { getMonster, listMonsters } = require('./monsters');
const { getSpellSources, listOf, readSpellcasting } = require('./spellbook');
const { getSpellSlots } = require('./spellcasting');
const { STEED_FORM, FIND_STEED, isSteed, steedRules, cleanSteedLevel, steedBlock } = require('./steed');
const { collectCharacterFeats, featName } = require('./feats');
const { proficiencyBonus, abilityModifier } = require('./util');
const { creatureRollOptions } = require('./encounters');

const FAMILIAR_TYPES = ['Celestial', 'Fey', 'Fiend'];
// The forms the spell names; any other CR 0 Beast works too.
const NAMED_FORMS = ['Bat', 'Cat', 'Frog', 'Hawk', 'Lizard', 'Octopus', 'Owl', 'Rat', 'Raven', 'Spider', 'Weasel'];
const CHAIN_FORMS = ['Imp', 'Pseudodragon', 'Quasit', 'Skeleton', 'Slaad Tadpole', 'Sphinx of Wonder', 'Sprite', 'Venomous Snake'];
// Necromancer's Undead Familiar: special forms that stay Undead.
const UNDEAD_FORMS = ['Skeleton', 'Zombie'];
const ELEMENTAL_TYPES = ['Acid', 'Cold', 'Fire', 'Lightning', 'Thunder'];
const OTHERWORLDLY_TYPES = ['Necrotic', 'Poison', 'Psychic', 'Radiant', 'Thunder'];
const CHAIN_MASTER_MOVES = ['fly', 'swim'];
const FIND_FAMILIAR = 'Find Familiar';
// The form of a familiar with the DM's own statblock.
const CUSTOM_FORM = 'custom';

const spellName = entry => (typeof entry === 'string' ? entry : entry && entry.name);

// The spell sources that let this character cast this spell.
function sourcesWith(character, spell) {
  const sheetData = character.sheetData || {};
  const state = readSpellcasting(sheetData);
  let sources = [];
  try {
    sources = getSpellSources(character);
  } catch {
    return [];
  }
  return sources.filter(source => {
    const lists = listOf(state, source);
    // A Wizard casts it as a ritual straight from the spellbook.
    return [...lists.prepared, ...(lists.spellbook || [])].map(spellName).includes(spell);
  });
}

// For Find Familiar, best first: Familiar Friend (its chosen ability), then
// the rest as the sheet lists them.
const findFamiliarSources = character => sourcesWith(character, FIND_FAMILIAR)
  .sort((a, b) => (b.key === 'Familiar Friend') - (a.key === 'Familiar Friend'));

// What the character's familiar can be and gets. character: { classes,
// species, sheetData }; dmGranted: the DM gave them one. null when they have
// no way to have a familiar.
function familiarRules(character, { dmGranted = false } = {}) {
  const classes = character.classes || [];
  const sheetData = character.sheetData || {};
  const totalLevel = Math.max(1, classes.reduce((sum, row) => sum + row.level, 0));
  const pb = proficiencyBonus(totalLevel);
  const feats = new Set(collectCharacterFeats(sheetData).map(featName));
  const invocations = new Set((Array.isArray(sheetData.invocations) ? sheetData.invocations : []).map(entry => entry && entry.name).filter(Boolean));
  const druid = classes.find(row => row.className === 'Druid' && row.level >= 2);
  const warlock = classes.find(row => row.className === 'Warlock');
  const necromancer = classes.find(row => row.className === 'Wizard' && row.subclassName === 'Necromancer' && row.level >= 3);
  const sources = findFamiliarSources(character);
  const chain = invocations.has('Pact of the Chain');
  const ways = [
    ...sources.map(source => source.key === 'Invocation Spells' ? 'Pact of the Chain' : source.label),
    druid ? 'Wild Companion (Druid)' : null,
    dmGranted ? 'granted by the DM' : null
  ].filter(Boolean);
  const steedSources = sourcesWith(character, FIND_STEED);
  const steed = steedRules(steedSources, steedSources.length ? getSpellSlots(classes) : null, {
    faithful: classes.some(row => row.className === 'Paladin' && row.level >= 5), spectral: feats.has('Unholy Steed')
  });
  if (!ways.length && !steed) return null;

  // The spellcasting the familiar's features use (Energy Pulse's DC).
  const druidSource = druid ? (getSpellSourcesSafe(character).find(source => source.key === 'Druid') || null) : null;
  const caster = sources[0] || druidSource || null;
  const chainMaster = chain && invocations.has('Investment of the Chain Master');
  const warlockSource = chainMaster ? getSpellSourcesSafe(character).find(source => source.key === 'Warlock') : null;
  const wizardSource = necromancer ? getSpellSourcesSafe(character).find(source => source.key === 'Wizard') : null;
  return {
    ways: [...new Set([...ways, ...(steed ? [`Find Steed (${steed.label})`] : [])])],
    steed,
    // Only Find Steed: no familiar forms.
    steedOnly: !ways.length,
    totalLevel,
    proficiencyBonus: pb,
    chain,
    chainMaster,
    // Cast only through Wild Companion: the familiar is Fey and leaves at a Long Rest.
    wildCompanionOnly: Boolean(druid) && !sources.length && !dmGranted,
    friend: feats.has('Familiar Friend'),
    elemental: feats.has('Elemental Familiar'),
    otherworldly: feats.has('Otherworldly Familiar'),
    soothing: feats.has('Soothing Familiar'),
    warlike: feats.has('Warlike Familiar'),
    bonusHp: feats.has('Familiar Friend') ? 2 * totalLevel : 0,
    spellcasting: caster ? { label: caster.key === 'Invocation Spells' ? 'Pact of the Chain' : caster.label, ability: caster.ability, saveDc: caster.saveDc, attackBonus: caster.attackBonus } : null,
    warlockSaveDc: warlockSource ? warlockSource.saveDc : null,
    warlockLevel: warlock ? warlock.level : 0,
    // Necromancer: { level, intMod } (Withering Strike adds the INT modifier, minimum 1).
    undeadFamiliar: necromancer ? { level: necromancer.level, intMod: wizardSource ? wizardSource.attackBonus - pb : 0 } : null
  };
}

function getSpellSourcesSafe(character) {
  try {
    return getSpellSources(character);
  } catch {
    return [];
  }
}

// Why this statblock can't be the familiar's form, or null if it can.
// custom: the DM's statblock for this character: { monster, canAttack } or null.
function familiarFormProblem(name, status, { anyForm = false, custom = null } = {}) {
  if (name === CUSTOM_FORM) return custom ? null : 'The DM has not made a custom statblock for this familiar.';
  if (isSteed(name)) return anyForm || status.steed ? null : `${STEED_FORM} needs the Find Steed spell.`;
  const monster = getMonster(name);
  if (!monster) return `There is no "${name}" in the monster list.`;
  if (anyForm) return null;
  if (status.steedOnly) return `${monster.name} is a familiar's form, and this character has Find Steed only.`;
  if (UNDEAD_FORMS.includes(monster.name) && status.undeadFamiliar) return null;
  if (CHAIN_FORMS.includes(monster.name)) {
    return status.chain ? null : `${monster.name} is a special form for Pact of the Chain warlocks${monster.name === 'Skeleton' ? ' and Necromancers' : ''}.`;
  }
  if (UNDEAD_FORMS.includes(monster.name)) return `${monster.name} is a special form for Necromancers.`;
  if (monster.type !== 'Beast' || monster.cr !== 0) return `${monster.name} is not a Beast of Challenge Rating 0.`;
  return null;
}

const customRow = monster => ({ name: CUSTOM_FORM, label: monster.name, crText: monster.crText, type: monster.typeText, size: monster.size });

// A homebrew attack's first damage dice, shown on the card next to "to hit"
// (the roll itself is read from the text: rules/encounters.js).
function withAttackDamage(monster) {
  const rolls = creatureRollOptions(monster);
  const filled = section => monster[section].map((entry, index) => {
    const roll = entry.attack && !entry.attack.damage ? rolls.get(`${section}:${index}:damage:0`) : null;
    return roll ? { ...entry, attack: { ...entry.attack, damage: { formula: roll.formula, type: (roll.label.match(/\((\w+)\)$/) || [])[1] || '', others: [] } } } : entry;
  });
  return { ...monster, actions: filled('actions'), bonusActions: filled('bonusActions'), reactions: filled('reactions') };
}

// The forms to choose from: the named ones first, then other CR 0 Beasts,
// then the Pact of the Chain forms; with anyForm, every catalog statblock.
function familiarForms(status, { anyForm = false, custom = null } = {}) {
  if (custom) return [{ ...customRow(custom.monster), group: 'Made by the DM', custom: true }, ...familiarForms(status, { anyForm })];
  const row = (monster, group) => ({ name: monster.name, crText: monster.crText, type: monster.type, size: monster.size, group });
  const all = listMonsters().filter(monster => !isSteed(monster.name));
  const steed = status.steed || anyForm
    ? [{ name: STEED_FORM, crText: '—', type: 'Celestial, Fey or Fiend', size: 'Large', group: FIND_STEED, steed: true }] : [];
  if (status.steedOnly && !anyForm) return steed;
  const beasts = all.filter(monster => monster.type === 'Beast' && monster.cr === 0 && !CHAIN_FORMS.includes(monster.name));
  const undead = status.undeadFamiliar ? all.filter(monster => UNDEAD_FORMS.includes(monster.name)) : [];
  const forms = [
    ...steed,
    ...beasts.filter(monster => NAMED_FORMS.includes(monster.name)).map(monster => row(monster, 'Find Familiar')),
    ...beasts.filter(monster => !NAMED_FORMS.includes(monster.name)).map(monster => row(monster, 'Other CR 0 Beasts')),
    ...undead.map(monster => row(monster, 'Undead Familiar (Necromancer)')),
    ...(status.chain || anyForm ? all.filter(monster => CHAIN_FORMS.includes(monster.name) && !undead.includes(monster)).map(monster => row(monster, 'Pact of the Chain')) : [])
  ];
  if (anyForm) {
    const taken = new Set(forms.map(form => form.name));
    forms.push(...all.filter(monster => !taken.has(monster.name)).map(monster => row(monster, 'Allowed by the DM')));
  }
  return forms;
}

// The creature types the familiar can be: a Wild Companion is Fey; a
// Necromancer's can also be Undead. A steed is any of the three.
function familiarTypes(status, form) {
  if (isSteed(form)) return FAMILIAR_TYPES;
  if (status && status.wildCompanionOnly) return ['Fey'];
  return status && status.undeadFamiliar ? [...FAMILIAR_TYPES, 'Undead'] : FAMILIAR_TYPES;
}

// The choices the familiar's features need, cleaned: unknown values dropped.
function cleanFamiliarOptions(options, status) {
  const value = options && typeof options === 'object' ? options : {};
  return {
    elementalType: status && status.elemental && ELEMENTAL_TYPES.includes(value.elementalType) ? value.elementalType : null,
    otherworldlyType: status && status.otherworldly && OTHERWORLDLY_TYPES.includes(value.otherworldlyType) ? value.otherworldlyType : null,
    chainMasterMove: status && status.chainMaster && CHAIN_MASTER_MOVES.includes(value.chainMasterMove) ? value.chainMasterMove : null,
    steedLevel: cleanSteedLevel(value.steedLevel, status && status.steed)
  };
}

const feature = (name, text, extra = {}) => ({ name, text, ...extra });

// "20 ft., Fly 30 ft." with a Fly Speed of 40 → "20 ft., Fly 40 ft."; added if missing.
function withSpeed(speed, mode, feet) {
  const pattern = new RegExp(`\\b${mode} (\\d+) ft\\.`, 'i');
  const match = String(speed || '').match(pattern);
  if (!match) return `${speed}, ${mode} ${feet} ft.`;
  return Number(match[1]) >= feet ? speed : speed.replace(pattern, `${mode} ${feet} ft.`);
}
const listText = (...parts) => parts.filter(Boolean).join('; ');

// The familiar's stat block: the form's, as a Celestial, Fey or Fiend, with
// the extra Hit Points, resistances, speed and features from the character.
// familiar: { name, creatureType, options, custom }. null if the form is missing.
function familiarBlock(formName, status, familiar = {}) {
  if (isSteed(formName)) return steedBlock(status, familiar);
  const custom = formName === CUSTOM_FORM ? familiar.custom || null : null;
  const monster = custom ? withAttackDamage(custom.monster) : getMonster(formName);
  if (!monster) return null;
  // Wild Companion's familiar is always Fey.
  // A Necromancer's Skeleton or Zombie stays Undead.
  const creatureType = custom ? monster.typeText : status && status.undeadFamiliar && UNDEAD_FORMS.includes(monster.name) ? 'Undead'
    : familiarTypes(status).includes(familiar.creatureType) ? familiar.creatureType : 'Fey';
  const byReaction = Boolean(status && (status.chain || status.undeadFamiliar));
  const canAttack = byReaction || Boolean(custom && custom.canAttack);
  const options = cleanFamiliarOptions(familiar.options, status);
  const pb = status ? status.proficiencyBonus : 2;
  const baseHp = Number.isInteger(monster.hitPoints) ? monster.hitPoints : 1;
  const hpMax = Math.max(1, baseHp + (status ? status.bonusHp : 0));
  const traits = [...monster.traits];
  const bonusActions = [...monster.bonusActions];
  const reactions = [...monster.reactions];
  const resistances = [monster.resistances, options.elementalType, options.otherworldlyType].filter(Boolean);
  let speed = monster.speed;
  const notes = [];

  if (status && status.chainMaster) {
    if (options.chainMasterMove) speed = withSpeed(speed, options.chainMasterMove === 'fly' ? 'Fly' : 'Swim', 40);
    traits.push(feature('Investment of the Chain Master', listText(
      options.chainMasterMove ? null : 'Choose a Fly or Swim Speed of 40 ft. on the familiar card',
      'Quick Attack: as a Bonus Action you can command it to take the Attack action',
      'its Bludgeoning, Piercing or Slashing damage can be Necrotic or Radiant instead',
      status.warlockSaveDc ? `saving throws it forces use your spell save DC (${status.warlockSaveDc})` : 'saving throws it forces use your spell save DC',
      'when it takes damage, your Reaction can give it Resistance to that damage'
    ) + '.'));
  }
  if (options.elementalType || (status && status.elemental)) {
    const type = options.elementalType || 'the chosen type';
    const dc = status && status.spellcasting ? status.spellcasting.saveDc : null;
    reactions.push(feature('Energy Pulse (Elemental Familiar)',
      `When you command it (your Bonus Action, within 120 ft.), its Reaction: each creature in a 5-ft. Emanation makes a DEX save${dc ? ` (DC ${dc})` : ''} or takes 2d4 ${type} damage and, if Medium or smaller, falls Prone.`,
      { roll: { id: 'familiar:pulse', formula: '2d4', type: options.elementalType || 'Elemental' } }));
    if (!options.elementalType) notes.push('Elemental Familiar: choose its damage type on the familiar card.');
  }
  if (status && status.otherworldly) {
    traits.push(feature('Phase Walk (Otherworldly Familiar)', 'It can move through other creatures and objects as if they were Difficult Terrain. Ending its turn inside an object shunts it to the last unoccupied space it was in.'));
    if (!options.otherworldlyType) notes.push('Otherworldly Familiar: choose its resistance on the familiar card.');
  }
  if (status && status.soothing) {
    traits.push(feature('Healing Beacon (Soothing Familiar)', 'A 5-ft. Emanation from it, while within 120 ft. of you: an ally in it who rolls a die to restore Hit Points can treat a 1 or 2 on the die as a 3.'));
  }
  if (status && status.warlike) {
    reactions.push(feature('Intercept Attack (Warlike Familiar)', `When a creature within 5 ft. of it is hit by an attack roll, it adds +${pb} to that creature's AC against the attack, possibly making it miss.`));
  }
  if (status && status.friend) {
    traits.push(feature('Helpful Friend (Familiar Friend)', `While it is within 5 ft. of you, you have Advantage on ability checks using a skill you are proficient in, ${pb} times per Long Rest.`));
  }
  const necro = status && status.undeadFamiliar;
  if (necro && (custom ? monster.type : creatureType) === 'Undead') {
    const extra = Math.max(1, necro.intMod);
    traits.push(feature('Undead Vitality (Necromancer)', `When you cast a Necromancy spell with a spell slot and can see it within 60 ft., it can regain HP equal to the slot's level + ${necro.level}.`));
    if (necro.level >= 6) traits.push(feature('Withering Strike (Necromancer)', `While you hold your spellbook and it is within 60 ft. of you, its attack hits deal an extra ${extra} Necrotic damage.`));
    if (necro.level >= 10) traits.push(feature('Harvest Undead (Necromancer)', `When you become Bloodied but not 0 HP, your Reaction can drop it to 0 HP for you to regain ${necro.level} HP.`));
    if (necro.level >= 14) traits.push(feature('Extinguish Undead (Necromancer)', 'When it drops to 0 HP you can make it explode: half its unexpended Hit Dice (round up, min 1) in d6 Necrotic damage, DEX save for half, 10-ft. Emanation; a target that fails can\'t take Reactions until the start of its next turn.'));
  }
  traits.push(feature('Familiar', listText(
    'It acts on its own turn with its own Initiative and obeys your commands',
    custom && custom.canAttack ? 'it can attack on its turn (allowed by the DM)' : byReaction ? 'it can\'t attack, except that when you take the Attack action you can give up one of your attacks for it to make one with its Reaction' : 'it can\'t attack, but it can take other actions',
    'telepathy within 100 ft.; a Bonus Action lets you see and hear through it until the start of your next turn',
    'it can deliver your touch spells with its Reaction'
  ) + '.'));

  const sizeType = `${monster.size} ${creatureType}`;
  return {
    name: familiar.name || monster.name,
    form: monster.name,
    creatureType,
    typeLine: `${sizeType} (${monster.name})`,
    size: monster.size,
    crText: monster.crText,
    armorClass: monster.armorClass,
    armorClassText: monster.armorClassText,
    hpMax,
    hpBase: baseHp,
    hpBonus: hpMax - baseHp,
    speed,
    initiative: Number.isInteger(monster.initiative) ? monster.initiative : abilityModifier(monster.abilities.dex || 10),
    abilities: monster.abilities,
    saves: monster.saves,
    skills: monster.skills,
    skillsText: monster.skillsText,
    senses: monster.senses,
    languages: monster.languages,
    resistances: resistances.join(', '),
    immunities: monster.immunities,
    vulnerabilities: monster.vulnerabilities,
    traits,
    // A familiar can't attack (Pact of the Chain, Necromancer: with its Reaction).
    actions: monster.actions,
    canAttack,
    bonusActions,
    reactions,
    legendaryActions: [],
    notes,
    wildCompanion: Boolean(status && status.wildCompanionOnly)
  };
}

module.exports = {
  CUSTOM_FORM,
  FAMILIAR_TYPES,
  NAMED_FORMS,
  CHAIN_FORMS,
  UNDEAD_FORMS,
  ELEMENTAL_TYPES,
  OTHERWORLDLY_TYPES,
  CHAIN_MASTER_MOVES,
  familiarRules,
  familiarFormProblem,
  familiarForms,
  familiarBlock,
  familiarTypes,
  cleanFamiliarOptions
};

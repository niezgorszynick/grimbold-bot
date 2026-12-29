// rules/spellbook.js — Choosing, preparing and casting spells (2024 PHB).
//
// Spell sources a character can have:
//   class     — each class (or Eldritch Knight / Arcane Trickster subclass) with
//               Spellcasting or Pact Magic: cantrips and prepared spells within
//               the class tables; Wizards prepare from their spellbook.
//   feat      — Magic Initiate: two cantrips and one level 1 spell from its list,
//               the level 1 spell castable once per Long Rest without a slot.
//   species   — lineage/legacy spells, always prepared, unlocked by character
//               level, each castable once per Long Rest without a slot.
//
// When spells can change (campaign uses the strict 2024 rules):
//   Cleric, Druid, Wizard, Artificer — any changes after a Long Rest, until a
//     leveled spell is next cast.
//   Paladin, Ranger — one spell after a Long Rest.
//   Bard, Sorcerer, Warlock, Eldritch Knight, Arcane Trickster — one spell when
//     gaining a level in that class.
//   Cantrips — one when gaining a level in that class.
//   Magic Initiate — one spell when gaining any level.
// Filling empty slots (new spells from a level-up) is always allowed.
//
// State lives in sheet_data.spellcasting:
//   { classes: { Wizard: { cantrips, prepared, spellbook: [{ name, source }] } },
//     feats: { 'Magic Initiate (Wizard)': { cantrips, spells } },
//     changes: { Wizard: { rework, swaps, cantripSwaps } },
//     concentration: { spell, source } | null, freeCastsUsed: { key: count } }

const { atLevel, abilityModifier, proficiencyBonus } = require('./util');
const { getClass, SUBCLASS_SPELLCASTING } = require('./classes');
const { getSpellSlots } = require('./spellcasting');
const { getSpellCatalog, findSpell, spellListName } = require('./spells');
const { collectCharacterFeats, featName, featGrants, CLASS_FIGHTING_STYLE_OPTIONS } = require('./feats');
const { effectiveAbilityScore, magicItemEffects } = require('./magicItems');
const { extraCantrips } = require('./featureChoices');
const { subclassSpellsFor, chosenLand, LAND_SPELLS } = require('./subclassSpells');
const {
  INVOCATIONS, INVOCATION_NAMES, invocationLimit, readInvocations, eligibleCantrips,
  invocationIneligibility, validateInvocations
} = require('./invocations');
const { METAMAGIC_CHANGE_KEY } = require('./metamagic');
const { itemBonusTotals } = require('./itemBonuses');
const { itemSpellSources } = require('./itemSpells');

// Key in spellcasting.changes for the Warlock's invocation replacements.
const INVOCATION_CHANGE_KEY = 'Eldritch Invocations';

const CHANGE_RULES = {
  Cleric: 'longRestAll', Druid: 'longRestAll', Wizard: 'longRestAll', Artificer: 'longRestAll',
  Paladin: 'longRestOne', Ranger: 'longRestOne',
  Bard: 'levelUpOne', Sorcerer: 'levelUpOne', Warlock: 'levelUpOne',
  'Eldritch Knight': 'levelUpOne', 'Arcane Trickster': 'levelUpOne', 'Warrior of the Mystic Arts': 'levelUpOne'
};
const WIZARD_STARTING_SPELLBOOK = 6;
const WIZARD_SPELLS_PER_LEVEL = 2;
// Spells a Wizard feature puts in the spellbook for free, outside the picks:
// [{ name, source: 'feature', from }].
function spellbookGrantsFor(row) {
  if (row.subclassName === 'Necromancer' && row.level >= 3) return [{ name: 'Find Familiar', source: 'feature', from: 'Undead Familiar' }];
  return [];
}

// The school subclasses' Savant feature (2024 PHB, Arcana Unleashed): at
// Wizard level 3, two free spells of the school (each level 2 at most), then
// one more whenever the Wizard gains a new level of spell slots (5, 7 … 17).
const SAVANT_SCHOOLS = {
  Abjurer: 'Abjuration', Conjurer: 'Conjuration', Diviner: 'Divination', Enchanter: 'Enchantment',
  Evoker: 'Evocation', Illusionist: 'Illusion', Necromancer: 'Necromancy', Transmuter: 'Transmutation'
};
const SAVANT_FIRST_PICKS = 2;
const SAVANT_FIRST_MAX_LEVEL = 2;

// { school, limit } for a Wizard row with a school subclass, else null. The
// limit equals the highest slot level from level 3 on (2 at levels 3-4, 3 at 5-6 … 9 at 17+).
function savantFor(row, maxSpellLevel) {
  const school = row.className === 'Wizard' && SAVANT_SCHOOLS[row.subclassName];
  if (!school || row.level < 3) return null;
  return { school, limit: Math.max(SAVANT_FIRST_PICKS, maxSpellLevel) };
}

// Which spells in a spellbook are free school picks left: { left, highLeft }
// (highLeft: picks still allowed above level 2; the first two must be level 2 at most).
function savantLeft(savant, spellbook, catalog) {
  if (!savant) return null;
  const picks = spellbook.filter(entry => entry.source === 'school');
  const high = picks.filter(entry => ((findSpell(entry.name, catalog) || {}).level || 0) > SAVANT_FIRST_MAX_LEVEL).length;
  return {
    school: savant.school,
    limit: savant.limit,
    left: Math.max(0, savant.limit - picks.length),
    highLeft: Math.max(0, savant.limit - SAVANT_FIRST_PICKS - high)
  };
}
const COPY_COST_GP_PER_LEVEL = 50;

// Species spells: [character level, spell]; level 1 entries are cantrips.
const SPECIES_SPELLS = {
  Aasimar: { ability: 'cha', spells: [[1, 'Light']] },
  // Otherworldly Presence: with the Fiendish Legacy's spellcasting ability.
  Tiefling: { spells: [[1, 'Thaumaturgy']] },
  'Elf:Drow': { spells: [[1, 'Dancing Lights'], [3, 'Faerie Fire'], [5, 'Darkness']] },
  'Elf:High Elf': { spells: [[1, 'Prestidigitation'], [3, 'Detect Magic'], [5, 'Misty Step']] },
  'Elf:Wood Elf': { spells: [[1, 'Druidcraft'], [3, 'Longstrider'], [5, 'Pass without Trace']] },
  // Lorwyn: First Light
  'Elf:Lorwyn Elf': { spells: [[1, 'Thorn Whip'], [3, 'Command'], [5, 'Silence']] },
  'Elf:Shadowmoor Elf': { spells: [[1, 'Starry Wisp'], [3, 'Heroism'], [5, 'Gentle Repose']] },
  'Gnome:Forest Gnome': { spells: [[1, 'Minor Illusion'], [1, 'Speak with Animals']], freeUses: 'proficiency' },
  'Gnome:Rock Gnome': { spells: [[1, 'Mending'], [1, 'Prestidigitation']] },
  'Tiefling:Abyssal': { spells: [[1, 'Poison Spray'], [3, 'Ray of Sickness'], [5, 'Hold Person']] },
  'Tiefling:Chthonic': { spells: [[1, 'Chill Touch'], [3, 'False Life'], [5, 'Ray of Enfeeblement']] },
  'Tiefling:Infernal': { spells: [[1, 'Fire Bolt'], [3, 'Hellish Rebuke'], [5, 'Darkness']] },
  // Eberron: Forge of the Artificer; Ravenloft: The Horrors Within
  'Khoravar:Friends': { spells: [[1, 'Friends']] },
  'Hexblood:Disguise Self and Hex': { spells: [[1, 'Disguise Self'], [1, 'Hex']] }
};

const emptyState = () => ({ classes: {}, feats: {}, changes: {}, concentration: null, freeCastsUsed: {} });

function readSpellcasting(sheetData) {
  const stored = (sheetData && sheetData.spellcasting) || {};
  return { ...emptyState(), ...stored };
}

// Includes magic items such as a Headband of Intellect.
function scoreOf(sheetData, ability) {
  return effectiveAbilityScore(sheetData, ability);
}

// Highest spell level a class can prepare: its own table at its own level.
function maxSpellLevelFor(spellcasting, classLevel) {
  if (spellcasting.progression === 'pact') {
    const slots = getSpellSlots([{ className: 'Warlock', level: classLevel }]);
    return slots.pact ? slots.pact.slotLevel : 0;
  }
  const casterLevel = spellcasting.progression === 'full' ? classLevel
    : spellcasting.progression === 'half' ? Math.ceil(classLevel / 2)
      : classLevel >= 3 ? Math.ceil(classLevel / 3) : 0;
  return getSpellSlots([{ className: 'Wizard', level: casterLevel }]).slots.length;
}

// Every spell source the character has, with its limits.
// Spells a class itself always has prepared, from a level, and the feature
// that says so: [level, spell, feature, free casts per Long Rest without a slot].
// (Faithful Steed's and Favored Enemy's free casts are counted on the
// Resources card, rules/classResources.js.)
const CLASS_ALWAYS_PREPARED = {
  Paladin: [[2, 'Divine Smite', "Paladin's Smite", 1], [5, 'Find Steed', 'Faithful Steed', 0]],
  Ranger: [[1, "Hunter's Mark", 'Favored Enemy', 0]]
};

// character: { classes: [{ className, subclassName, level }], species, sheetData, totalLevel }
function getSpellSources(character) {
  const { classes, sheetData = {} } = character;
  const totalLevel = character.totalLevel || classes.reduce((sum, row) => sum + row.level, 0);
  const pb = proficiencyBonus(Math.max(1, totalLevel));
  const sources = [];

  for (const row of classes) {
    const classData = getClass(row.className);
    const spellcasting = (classData && classData.spellcasting) || SUBCLASS_SPELLCASTING[row.subclassName];
    if (!spellcasting) continue;
    const ruleKey = classData && classData.spellcasting ? row.className : row.subclassName;
    const classSpells = (CLASS_ALWAYS_PREPARED[row.className] || []).filter(([level]) => row.level >= level);
    const mod = abilityModifier(scoreOf(sheetData, spellcasting.ability));
    sources.push({
      kind: 'class',
      key: row.className,
      label: classData && classData.spellcasting ? row.className : `${row.className} (${row.subclassName})`,
      list: spellListName(row.className, row.subclassName),
      ability: spellcasting.ability,
      saveDc: 8 + pb + mod,
      attackBonus: pb + mod,
      // Plus Thaumaturge / Magician cantrips.
      cantripLimit: atLevel(spellcasting.cantrips, row.level) + extraCantrips(sheetData, row.className),
      preparedLimit: atLevel(spellcasting.prepared, row.level),
      maxSpellLevel: maxSpellLevelFor(spellcasting, row.level),
      changeRule: CHANGE_RULES[ruleKey] || 'longRestAll',
      spellbook: row.className === 'Wizard'
        ? {
          freeLimit: WIZARD_STARTING_SPELLBOOK + WIZARD_SPELLS_PER_LEVEL * (row.level - 1),
          savant: savantFor(row, maxSpellLevelFor(spellcasting, row.level)),
          // Spells a feature writes into the book (Necromancer's Undead Familiar).
          granted: spellbookGrantsFor(row)
        }
        : null,
      classLevel: row.level,
      // Domain, oath, circle, patron and origin spells.
      alwaysPrepared: [...new Set([...classSpells.map(([, spell]) => spell), ...subclassSpellsFor(row, sheetData)])],
      alwaysPreparedLabel: row.subclassName || null,
      // Which feature prepares each class spell (the rest: the subclass).
      alwaysPreparedFrom: Object.fromEntries(classSpells.map(([, spell, feature]) => [spell, feature])),
      // Paladin's Smite: Divine Smite once per Long Rest without a slot.
      ...(classSpells.some(([, , , free]) => free) ? { freeUsesBySpell: Object.fromEntries(classSpells.filter(([, , , free]) => free).map(([, spell, , free]) => [spell, free])) } : {}),
      // Circle of the Land: the land, chosen again after each Long Rest.
      land: row.subclassName === 'Circle of the Land' && row.level >= 3
        ? { current: chosenLand(sheetData), options: Object.keys(LAND_SPELLS) }
        : null
    });
  }

  const castingNumbers = ability => {
    const mod = abilityModifier(scoreOf(sheetData, ability));
    return { ability, saveDc: 8 + pb + mod, attackBonus: pb + mod };
  };
  const itemEffects = magicItemEffects(sheetData);

  for (const feat of collectCharacterFeats(sheetData)) {
    const name = featName(feat);
    if (name === 'Magic Initiate' && feat.spellList) {
      sources.push({
        kind: 'feat',
        key: `Magic Initiate (${feat.spellList})`,
        label: `Magic Initiate (${feat.spellList})`,
        list: feat.spellList,
        ...castingNumbers(feat.spellAbility || 'int'),
        cantripLimit: 2,
        preparedLimit: 1,
        maxSpellLevel: 1,
        minSpellLevel: 1,
        changeRule: 'featLevelUp',
        freeUses: 1
      });
      continue;
    }
    // Fey-Touched, Shadow-Touched, Telepathic, Telekinetic, Ritual Caster, and
    // the Path of Villainy feats (Death Knight spells cost a Death Point instead
    // of a slot; Lich Ascension casts Fear free WIS/INT/CHA-modifier times).
    // Book feats (rules/bookFeats.js): spells from character level 3 (later), by
    // spell slot level (the Adepts), cantrips picked from a class list, and the
    // Dragonmarks' Spells of the Mark (prepared with Potent Dragonmark).
    const spells = featGrants(feat).spells;
    if (!spells || sources.some(source => source.key === name)) continue;
    const choose = spells.choose || null;
    const cantripChoice = spells.cantripChoice || null;
    const maxSlot = Math.max(0, ...sources.filter(source => source.kind === 'class').map(source => source.maxSpellLevel || 0));
    const later = (spells.later || []).filter(([level]) => totalLevel >= level).flatMap(([, names]) => names);
    const bySlot = (spells.bySlotLevel || []).filter(([level]) => maxSlot >= level).map(([, spell]) => spell);
    const ownsPotent = collectCharacterFeats(sheetData).some(other => featName(other) === 'Potent Dragonmark');
    const markPrepared = ownsPotent && spells.markList
      ? spells.markList.filter(spell => ((findSpell(spell) || {}).level || 0) <= maxSlot)
      : [];
    const pickList = (choose && choose.list) || (cantripChoice && cantripChoice.lists.length === 1 ? cantripChoice.lists[0] : 'any');
    const ability = spells.ability || feat.spellAbility || feat.ability || 'int';
    const numbers = castingNumbers(ability);
    const costly = spells.cost ? (spells.fixed || []) : [];
    sources.push({
      kind: 'feat',
      key: name,
      label: name,
      list: pickList,
      filter: choose ? { schools: choose.schools || null, ritual: Boolean(choose.ritual) } : null,
      ...numbers,
      // Undead Grasp: another cantrip when Chill Touch was already known.
      alwaysPrepared: [...new Set([...(feat.cantrip ? [feat.cantrip] : (spells.cantrips || [])), ...(spells.fixed || []), ...later, ...bySlot, ...markPrepared])],
      cantripLimit: cantripChoice ? cantripChoice.count : 0,
      preparedLimit: choose ? (choose.count === 'proficiency' ? pb : choose.count) : 0,
      maxSpellLevel: choose ? choose.level : 0,
      minSpellLevel: choose ? choose.level : 0,
      // Arcane Warrior: one cantrip replaced on each level.
      changeRule: name === 'Arcane Warrior' ? 'featLevelUp' : 'never',
      ...(spells.markList ? { markList: spells.markList } : {}),
      freeEach: spells.freeEach === 'abilityMod' ? Math.max(1, numbers.attackBonus - pb) : (spells.freeEach || 0),
      ...(costly.length ? {
        freeUsesBySpell: Object.fromEntries(costly.map(spell => [spell, 'atWill'])),
        resourceCosts: Object.fromEntries(costly.map(spell => [spell, spells.cost]))
      } : {})
    });
  }

  // Blessed Warrior (Paladin) / Druidic Warrior (Ranger): two cantrips from the
  // Cleric / Druid list; one may be replaced on each level in that class.
  for (const [className, option] of Object.entries(CLASS_FIGHTING_STYLE_OPTIONS)) {
    if (!collectCharacterFeats(sheetData).some(feat => featName(feat) === option.name)) continue;
    sources.push({
      kind: 'feat',
      key: option.name,
      label: `${option.name} (${option.list} cantrips)`,
      list: option.list,
      ...castingNumbers(option.ability),
      cantripLimit: option.cantrips,
      preparedLimit: 0,
      maxSpellLevel: 0,
      changeRule: 'classLevelCantrip',
      swapClass: className
    });
  }

  // Monk subclasses with spells, cast with Wisdom: Warrior of Shadow (Shadow
  // Arts: Minor Illusion, and Darkness for 1 Focus Point) and Warrior of the
  // Elements (Manipulate Elements: Elementalism).
  for (const row of classes) {
    if (row.className !== 'Monk' || row.level < 3) continue;
    if (row.subclassName === 'Warrior of Shadow') {
      sources.push({
        kind: 'subclass', key: 'Shadow Arts', label: 'Shadow Arts (Warrior of Shadow)', ...castingNumbers('wis'),
        alwaysPrepared: ['Minor Illusion', 'Darkness'], slotless: true,
        freeUsesBySpell: { Darkness: 'atWill' }, resourceCosts: { Darkness: { key: 'focusPoints', amount: 1, label: '1 Focus Point' } }
      });
    }
    if (row.subclassName === 'Warrior of the Elements') {
      sources.push({ kind: 'subclass', key: 'Manipulate Elements', label: 'Manipulate Elements (Warrior of the Elements)', ...castingNumbers('wis'), alwaysPrepared: ['Elementalism'] });
    }
  }

  // Arcana Unleashed: Arcana Domain (Student of Arcana: two Wizard cantrips, one
  // swapped on each Cleric level; Magical Mastery at 17: one Wizard spell each of
  // levels 6–9, always prepared, one replaced on a Cleric level) and the Arcane
  // Archer's Druidcraft or Prestidigitation, cast with Intelligence.
  for (const row of classes) {
    if (row.subclassName === 'Arcana Domain' && row.level >= 3) {
      sources.push({
        kind: 'feat', key: 'Student of Arcana', label: 'Student of Arcana (Wizard cantrips)', list: 'Wizard', ...castingNumbers('wis'),
        cantripLimit: 2, preparedLimit: 0, maxSpellLevel: 0, changeRule: 'classLevelCantrip', swapClass: 'Cleric'
      });
      if (row.level >= 17) {
        sources.push({
          kind: 'feat', key: 'Magical Mastery', label: 'Magical Mastery (Wizard spells, one each of levels 6–9)', list: 'Wizard', ...castingNumbers('wis'),
          cantripLimit: 0, preparedLimit: 4, minSpellLevel: 6, maxSpellLevel: 9, changeRule: 'featLevelUp'
        });
      }
    }
    if (row.subclassName === 'Arcane Archer' && row.level >= 3) {
      const cantrip = (((sheetData.featureChoices || {})['Arcane Archer:3:Arcane Archer Lore (Cantrip)']) || {}).value;
      if (cantrip) {
        sources.push({ kind: 'subclass', key: 'Arcane Archer Lore', label: 'Arcane Archer Lore', ...castingNumbers('int'), alwaysPrepared: [cantrip] });
      }
    }
  }

  // College of Lore (6): Magical Discoveries, two spells from the Cleric, Druid or
  // Wizard lists, always prepared and cast with the Bard's slots; one may be
  // replaced on each level. (The book also allows cantrips; here they are level 1+.)
  for (const row of classes) {
    if (row.subclassName !== 'College of Lore' || row.level < 6) continue;
    const bard = sources.find(source => source.kind === 'class' && source.key === 'Bard');
    sources.push({
      kind: 'feat', key: 'Magical Discoveries', label: 'Magical Discoveries (Cleric, Druid or Wizard spells)', list: 'any',
      filter: { classes: ['Cleric', 'Druid', 'Wizard'] }, ...castingNumbers('cha'),
      cantripLimit: 0, preparedLimit: 2, minSpellLevel: 1, maxSpellLevel: bard ? bard.maxSpellLevel : 1, changeRule: 'featLevelUp'
    });
  }

  // Path of the Wild Heart: Beast Sense and Speak with Animals (Commune with
  // Nature at 10), cast only as Rituals, with Wisdom.
  for (const row of classes) {
    if (row.subclassName !== 'Path of the Wild Heart' || row.level < 3) continue;
    sources.push({
      kind: 'subclass', key: 'Animal Speaker', label: 'Animal Speaker (Rituals only)', ...castingNumbers('wis'),
      alwaysPrepared: ['Beast Sense', 'Speak with Animals', ...(row.level >= 10 ? ['Commune with Nature'] : [])], ritualOnly: true
    });
  }

  // Warlock invocations: spells cast without a slot, and the Book of Shadows.
  const invocations = readInvocations(sheetData);
  if (invocations.length) {
    const freeUsesBySpell = {};
    for (const entry of invocations) {
      Object.assign(freeUsesBySpell, (INVOCATIONS[entry.name] || {}).spells || {});
    }
    if (Object.keys(freeUsesBySpell).length) {
      sources.push({
        kind: 'invocation',
        key: 'Invocation Spells',
        label: 'Invocation Spells',
        ...castingNumbers('cha'),
        alwaysPrepared: Object.keys(freeUsesBySpell),
        freeUsesBySpell,
        slotless: true
      });
    }
    const tome = invocations.some(entry => entry.name === 'Pact of the Tome') && INVOCATIONS['Pact of the Tome'].tome;
    if (tome) {
      sources.push({
        kind: 'tome',
        key: 'Pact of the Tome',
        label: 'Pact of the Tome (Book of Shadows)',
        list: 'any',
        filter: { ritual: true },
        ...castingNumbers('cha'),
        cantripLimit: tome.cantrips,
        preparedLimit: tome.rituals,
        maxSpellLevel: 1,
        minSpellLevel: 1,
        changeRule: 'restAll'
      });
    }
  }

  const speciesKey = sheetData.speciesOption ? `${character.species}:${sheetData.speciesOption}` : null;
  for (const key of [character.species, speciesKey]) {
    const data = key && SPECIES_SPELLS[key];
    if (!data) continue;
    const ability = data.ability || sheetData.speciesSpellAbility || 'cha';
    const mod = abilityModifier(scoreOf(sheetData, ability));
    sources.push({
      kind: 'species',
      key,
      label: key.replace(':', ' — '),
      ability,
      saveDc: 8 + pb + mod,
      attackBonus: pb + mod,
      alwaysPrepared: data.spells.filter(([level]) => totalLevel >= level).map(([, spell]) => spell),
      freeUses: data.freeUses === 'proficiency' ? pb : 1
    });
  }
  // Spells a DM granted by hand (sheet debug mode, db/spells.js): any spell,
  // cast with the character's slots, at will, or once per Long Rest.
  // sheetData.grantedSpells: [{ name, uses: 'slots' | 'atWill' | 'longRest' }].
  const granted = (Array.isArray(sheetData.grantedSpells) ? sheetData.grantedSpells : []).filter(entry => entry && entry.name);
  if (granted.length) {
    const classAbility = (sources.find(source => source.kind === 'class') || {}).ability;
    const ability = ['int', 'wis', 'cha'].includes(sheetData.grantedSpellAbility) ? sheetData.grantedSpellAbility
      : classAbility || ['int', 'wis', 'cha'].reduce((best, key) => (scoreOf(sheetData, key) > scoreOf(sheetData, best) ? key : best), 'int');
    const freeUsesBySpell = Object.fromEntries(granted.filter(entry => entry.uses === 'atWill' || entry.uses === 'longRest')
      .map(entry => [entry.name, entry.uses === 'atWill' ? 'atWill' : 1]));
    sources.push({
      kind: 'granted',
      key: 'Granted',
      label: 'Granted by a DM',
      ...castingNumbers(ability),
      alwaysPrepared: granted.map(entry => entry.name),
      alwaysPreparedLabel: 'granted by a DM',
      grantedUses: Object.fromEntries(granted.map(entry => [entry.name, entry.uses || 'slots'])),
      freeUsesBySpell
    });
  }
  // Items with spells (rules/itemSpells.js): cast without a slot, paid with a
  // use or the item's charges. "Own" numbers: the character's main spellcasting
  // ability (or their best mental one).
  {
    const classAbility = (sources.find(source => source.kind === 'class') || {}).ability;
    const ability = classAbility || ['int', 'wis', 'cha'].reduce((best, key) => (scoreOf(sheetData, key) > scoreOf(sheetData, best) ? key : best), 'int');
    sources.push(...itemSpellSources(sheetData, castingNumbers(ability)));
  }
  // Spells of the Mark (Dragonmark feats) join every class spell list.
  const markSpells = [...new Set(sources.flatMap(source => source.markList || []))];
  if (markSpells.length) {
    for (const source of sources) if (source.kind === 'class') source.extraSpells = markSpells;
  }
  // Magic items: e.g. Robe of the Archmagi for every source, Rod of the Pact
  // Keeper for Warlock spells only; custom items' bonuses too. Not for an
  // item's spells with its own fixed DC and attack (rules/itemSpells.js).
  const customBonus = itemBonusTotals(sheetData);
  for (const source of sources) {
    if (source.fixedNumbers) continue;
    const own = (source.kind === 'class' && itemEffects.classBonuses[source.key]) || { spellAttack: 0, spellDc: 0 };
    source.saveDc += itemEffects.spellDc + own.spellDc + customBonus.spellDc;
    source.attackBonus += itemEffects.spellAttack + own.spellAttack + customBonus.spellAttack;
  }
  // Innate Sorcery while it is on: Sorcerer spells get +1 to their save DC
  // and Advantage on their attack rolls (db/dice.js rolls them so).
  if (Array.isArray(sheetData.activeEffects) && sheetData.activeEffects.includes('innateSorcery')) {
    for (const source of sources) {
      if (source.kind !== 'class' || source.key !== 'Sorcerer') continue;
      source.saveDc += 1;
      source.innateSorcery = true;
    }
  }
  // Spells another source already has prepared (e.g. a High Elf's Detect Magic
  // for a Cleric): not worth a pick here, and free to drop.
  for (const source of sources) {
    source.preparedElsewhere = sources
      .filter(other => other !== source)
      .flatMap(other => (other.alwaysPrepared || []).map(name => ({ name, from: (other.alwaysPreparedFrom || {})[name] || other.alwaysPreparedLabel || other.label })))
      .filter((entry, index, list) => !(source.alwaysPrepared || []).includes(entry.name) && list.findIndex(item => item.name === entry.name) === index);
  }
  return sources;
}

// Names a source needn't (and can't) pick: its own fixed spells and those prepared elsewhere.
function alreadyPrepared(source) {
  return [...(source.alwaysPrepared || []), ...(source.preparedElsewhere || []).map(entry => entry.name)];
}

// What the player chose for a source (fixed spells excluded).
function chosenOf(state, source) {
  if (source.kind === 'class') {
    const entry = state.classes[source.key] || {};
    return { cantrips: entry.cantrips || [], prepared: entry.prepared || [], spellbook: entry.spellbook || [] };
  }
  if (source.kind === 'feat' || source.kind === 'tome') {
    const entry = state.feats[source.key] || {};
    return { cantrips: entry.cantrips || [], prepared: entry.spells || [], spellbook: [] };
  }
  return { cantrips: [], prepared: [], spellbook: [] };
}

// Everything a source lets the character cast: fixed spells plus choices.
// The stored spellbook plus the spells features put in it (listed once).
function withGrantedSpells(spellbook, source) {
  const granted = (source.spellbook && source.spellbook.granted) || [];
  const names = new Set(spellbook.map(entry => entry.name));
  return [...spellbook, ...granted.filter(entry => !names.has(entry.name))];
}

function listOf(state, source) {
  const chosen = chosenOf(state, source);
  const catalog = getSpellCatalog();
  const always = source.alwaysPrepared || [];
  const isCantrip = name => (findSpell(name, catalog) || {}).level === 0;
  // A spell chosen before it became always prepared (here or elsewhere) is listed once.
  const fixed = alreadyPrepared(source);
  const notAlways = name => !fixed.includes(name);
  return {
    cantrips: [...always.filter(isCantrip), ...chosen.cantrips.filter(notAlways)],
    prepared: [...always.filter(name => !isCantrip(name)), ...chosen.prepared.filter(notAlways)],
    spellbook: withGrantedSpells(chosen.spellbook, source)
  };
}

// Uses of casting a spell from this source without a slot ('atWill' = unlimited).
function freeUsesFor(source, spellName) {
  if (source.freeUsesBySpell && source.freeUsesBySpell[spellName] !== undefined) return source.freeUsesBySpell[spellName];
  return source.freeEach || source.freeUses || 0;
}

function unique(list, label) {
  if (new Set(list).size !== list.length) throw new Error(`${label} contains the same spell twice.`);
}

// Checks a spell belongs to the source's list and fits its level range.
function requireSpell(name, source, { cantrip }, catalog) {
  const spell = findSpell(name, catalog);
  if (!spell) throw new Error(`Unknown spell "${name}".`);
  // 'any' means any class's spell list (feats, Pact of the Tome).
  if (source.list !== 'any' && !spell.classes.includes(source.list) && !(source.extraSpells || []).includes(spell.name)) {
    throw new Error(`${spell.name} is not on the ${source.list} spell list.`);
  }
  if (cantrip && spell.level !== 0) throw new Error(`${spell.name} is not a cantrip.`);
  const filter = source.filter || {};
  if (filter.classes && !filter.classes.some(name => spell.classes.includes(name))) {
    throw new Error(`${spell.name} must be on the ${filter.classes.join(', ').replace(/, ([^,]*)$/, ' or $1')} spell list.`);
  }
  if (!cantrip && filter.ritual && !spell.ritual) throw new Error(`${spell.name} doesn't have the Ritual tag.`);
  if (!cantrip && filter.schools && !filter.schools.includes(spell.school)) {
    throw new Error(`${spell.name} must be from the ${filter.schools.join(' or ')} school.`);
  }
  if (!cantrip) {
    if (spell.level === 0) throw new Error(`${spell.name} is a cantrip.`);
    if (spell.level > source.maxSpellLevel) {
      throw new Error(`${spell.name} is level ${spell.level}; ${source.label} can prepare up to level ${source.maxSpellLevel}.`);
    }
  }
  return spell.name;
}

// How many existing choices may be replaced right now.
function allowanceFor(state, source) {
  const changes = state.changes[source.key] || {};
  return {
    rework: Boolean(changes.rework),
    swaps: changes.swaps || 0,
    cantripSwaps: changes.cantripSwaps || 0
  };
}

// Applies a new choice of cantrips / prepared spells (and, for Wizards, new
// spellbook spells) for one source. Returns the next spellcasting state and,
// for copied spellbook spells, the gold cost in GP.
function chooseSpells(state, source, request, catalog = getSpellCatalog()) {
  if (source.kind === 'species' || source.kind === 'invocation' || source.kind === 'granted') throw new Error(`${source.label} spells are fixed.`);
  if (!source.cantripLimit && !source.preparedLimit) throw new Error(`${source.label} has no spells to choose.`);
  const current = chosenOf(state, source);
  const body = request || {};
  const cantrips = Array.isArray(body.cantrips) ? body.cantrips.map(name => requireSpell(name, source, { cantrip: true }, catalog)) : current.cantrips;
  let prepared = Array.isArray(body.prepared) ? body.prepared.map(name => requireSpell(name, source, { cantrip: false }, catalog)) : current.prepared;
  unique(cantrips, 'Cantrips');
  unique(prepared, 'Prepared spells');
  const always = alreadyPrepared(source);
  const fixed = [...cantrips, ...prepared].find(name => always.includes(name) &&
    !current.cantrips.includes(name) && !current.prepared.includes(name));
  if (fixed) {
    const elsewhere = (source.preparedElsewhere || []).find(entry => entry.name === fixed);
    throw new Error(`${fixed} is always prepared for you (${elsewhere ? elsewhere.from : (source.alwaysPreparedFrom || {})[fixed] || source.alwaysPreparedLabel || source.label}); choose another spell.`);
  }
  if (source.minSpellLevel) {
    prepared.forEach(name => {
      if (findSpell(name, catalog).level !== source.minSpellLevel) throw new Error(`${name} must be a level ${source.minSpellLevel} spell.`);
    });
  }

  // Wizard spellbook: new spells are free up to the per-level allowance, then copied for gold.
  let spellbook = current.spellbook;
  let copyCostGp = 0;
  if (source.spellbook) {
    const additions = (Array.isArray(body.addToSpellbook) ? body.addToSpellbook : [])
      .map(name => requireSpell(name, source, { cantrip: false }, catalog));
    unique([...withGrantedSpells(spellbook, source).map(entry => entry.name), ...additions], 'Spellbook');
    const freeUsed = spellbook.filter(entry => entry.source === 'level').length;
    let freeLeft = Math.max(0, source.spellbook.freeLimit - freeUsed);
    // A spell of the Savant's school takes a free school pick first, keeping the Wizard's own picks.
    const school = savantLeft(source.spellbook.savant, spellbook, catalog);
    const copy = Boolean(body.copyAddedSpells);
    spellbook = [...spellbook, ...additions.map(name => {
      const spell = findSpell(name, catalog);
      const high = spell.level > SAVANT_FIRST_MAX_LEVEL;
      if (school && school.left > 0 && spell.school === school.school && (!high || school.highLeft > 0)) {
        school.left -= 1;
        if (high) school.highLeft -= 1;
        return { name, source: 'school' };
      }
      if (freeLeft > 0) {
        freeLeft -= 1;
        return { name, source: 'level' };
      }
      if (!copy) throw new Error(`No free spellbook spells left; ${name} must be copied (${COPY_COST_GP_PER_LEVEL} GP per spell level).`);
      copyCostGp += COPY_COST_GP_PER_LEVEL * findSpell(name, catalog).level;
      return { name, source: 'copied' };
    })];
    const inBook = new Set(withGrantedSpells(spellbook, source).map(entry => entry.name));
    const missing = prepared.find(name => !inBook.has(name));
    if (missing) throw new Error(`${missing} is not in your spellbook.`);
  }

  if (cantrips.length > source.cantripLimit) {
    throw new Error(`${source.label} knows at most ${source.cantripLimit} cantrips.`);
  }
  if (prepared.length > source.preparedLimit) {
    throw new Error(`${source.label} can prepare at most ${source.preparedLimit} spells.`);
  }

  // Strict change rules: replacing or dropping existing choices needs an allowance.
  const allowance = allowanceFor(state, source);
  const removedCantrips = current.cantrips.filter(name => !cantrips.includes(name) && !always.includes(name));
  // Dropping a spell that is now always prepared anyway is free.
  const removedPrepared = current.prepared.filter(name => !prepared.includes(name) && !always.includes(name));
  const overLimit = Math.max(0, current.prepared.length - source.preparedLimit);
  const changes = { ...(state.changes[source.key] || {}) };
  if (removedCantrips.length > allowance.cantripSwaps) {
    throw new Error(allowance.cantripSwaps
      ? `You can replace only ${allowance.cantripSwaps} cantrip(s) now.`
      : 'Cantrips can only be replaced when you gain a level in this class.');
  }
  if (removedCantrips.length) changes.cantripSwaps = allowance.cantripSwaps - removedCantrips.length;
  const removedCounted = Math.max(0, removedPrepared.length - overLimit);
  if (removedCounted > 0 && !allowance.rework) {
    if (removedCounted > allowance.swaps) {
      const when = {
        longRestAll: 'after a Long Rest',
        longRestOne: 'one spell after a Long Rest',
        levelUpOne: 'one spell when you gain a level in this class',
        featLevelUp: 'one spell when you gain a level',
        restAll: 'after a Short or Long Rest',
        never: 'never once chosen'
      }[source.changeRule];
      throw new Error(allowance.swaps
        ? `You can replace only ${allowance.swaps} spell(s) now.`
        : `${source.label} can change prepared spells ${when}.`);
    }
    changes.swaps = allowance.swaps - removedCounted;
  }

  const next = { ...state, changes: { ...state.changes, [source.key]: changes } };
  if (source.kind === 'class') {
    next.classes = { ...state.classes, [source.key]: { cantrips, prepared, ...(source.spellbook ? { spellbook } : {}) } };
  } else {
    next.feats = { ...state.feats, [source.key]: { cantrips, spells: prepared } };
  }
  return { state: next, copyCostGp };
}

// After a Long Rest: open the change windows and reset free casts.
function onLongRest(state, sources) {
  const changes = { ...state.changes };
  for (const source of sources) {
    if (source.changeRule === 'longRestAll' || source.changeRule === 'restAll') {
      changes[source.key] = { ...changes[source.key], rework: true };
    }
    if (source.changeRule === 'longRestOne') changes[source.key] = { ...changes[source.key], swaps: 1 };
  }
  return { ...state, changes, freeCastsUsed: {} };
}

// After a Short Rest: a new Book of Shadows (Pact of the Tome) may be conjured.
function onShortRest(state, sources) {
  const changes = { ...state.changes };
  for (const source of sources) {
    if (source.changeRule === 'restAll') changes[source.key] = { ...changes[source.key], rework: true };
  }
  return { ...state, changes };
}

// After gaining a level in className: one replacement where the class allows it,
// one cantrip replacement, one Magic Initiate replacement and, for Warlocks,
// one Eldritch Invocation replacement.
function onLevelUp(state, sources, className) {
  const changes = { ...state.changes };
  if (className === 'Warlock') {
    const entry = changes[INVOCATION_CHANGE_KEY] || {};
    changes[INVOCATION_CHANGE_KEY] = { ...entry, swaps: (entry.swaps || 0) + 1 };
  }
  // Sorcerer: one Metamagic option may be replaced (rules/metamagic.js).
  if (className === 'Sorcerer') {
    const entry = changes[METAMAGIC_CHANGE_KEY] || {};
    changes[METAMAGIC_CHANGE_KEY] = { ...entry, swaps: (entry.swaps || 0) + 1 };
  }
  for (const source of sources) {
    const entry = { ...changes[source.key] };
    if (source.kind === 'class' && source.key === className) {
      if (source.changeRule === 'levelUpOne') entry.swaps = (entry.swaps || 0) + 1;
      if (source.cantripLimit > 0) entry.cantripSwaps = (entry.cantripSwaps || 0) + 1;
    }
    // Blessed / Druidic Warrior: one cantrip on each Paladin / Ranger level.
    if (source.swapClass && source.swapClass === className) entry.cantripSwaps = (entry.cantripSwaps || 0) + 1;
    if (source.changeRule === 'featLevelUp') {
      entry.swaps = (entry.swaps || 0) + 1;
      entry.cantripSwaps = (entry.cantripSwaps || 0) + 1;
    }
    changes[source.key] = entry;
  }
  return { ...state, changes };
}

// Trims choices that no longer fit after levels were removed.
function fitToLimits(state, sources, catalog = getSpellCatalog()) {
  const next = { ...state, classes: { ...state.classes }, feats: { ...state.feats } };
  for (const source of sources) {
    if (source.kind === 'species' || source.kind === 'invocation' || source.kind === 'item') continue;
    const current = chosenOf(next, source);
    const cantrips = current.cantrips.slice(0, source.cantripLimit);
    const prepared = current.prepared
      .filter(name => ((findSpell(name, catalog) || {}).level || 0) <= source.maxSpellLevel)
      .slice(0, source.preparedLimit);
    if (source.kind === 'class') next.classes[source.key] = { ...next.classes[source.key], cantrips, prepared };
    else next.feats[source.key] = { cantrips, spells: prepared };
  }
  for (const key of Object.keys(next.classes)) {
    if (!sources.some(source => source.kind === 'class' && source.key === key)) delete next.classes[key];
  }
  return next;
}

// Casting. how: { slotLevel } | { pact: true } | { free: true } | { ritual: true } (cantrips need none).
// Returns { state, slotChange: { level } | null, events }.
function castSpell(state, sources, { source: sourceKey, spell: spellName, slotLevel, pact, free, ritual }, catalog = getSpellCatalog()) {
  const source = sources.find(item => item.key === sourceKey);
  if (!source) throw new Error('Choose which of your spellcasting features casts this spell.');
  const spell = findSpell(spellName, catalog);
  if (!spell) throw new Error(`Unknown spell "${spellName}".`);
  const lists = listOf(state, source);
  const events = [];
  let slotChange = null;
  let resourceCost = null;
  let nextState = { ...state };

  if (spell.level === 0) {
    if (!lists.cantrips.includes(spell.name)) throw new Error(`${spell.name} is not one of your ${source.label} cantrips.`);
    // An item's cantrip with uses or charges spends them.
    if (source.kind === 'item' && source.resourceCosts && source.resourceCosts[spell.name]) resourceCost = source.resourceCosts[spell.name];
  } else {
    const inBook = lists.spellbook.some(entry => entry.name === spell.name);
    const prepared = lists.prepared.includes(spell.name);
    if (ritual) {
      if (!spell.ritual) throw new Error(`${spell.name} doesn't have the Ritual tag.`);
      // Wizards can cast rituals straight from their spellbook (Ritual Adept).
      if (!prepared && !inBook) throw new Error(`${spell.name} must be prepared to cast it as a Ritual.`);
      events.push('ritual');
    } else {
      if (!prepared) throw new Error(`${spell.name} isn't prepared.`);
      if (source.slotless && !free) throw new Error(`${spell.name} from ${source.label} is cast without a spell slot.`);
      if (free) {
        const uses = freeUsesFor(source, spell.name);
        if (!uses) throw new Error(`${source.label} has no free castings of ${spell.name}.`);
        const key = `${source.key}:${spell.name}`;
        const used = state.freeCastsUsed[key] || 0;
        if (uses !== 'atWill' && used >= uses) throw new Error(`You've used the free casting of ${spell.name}; it returns after a Long Rest.`);
        if (uses !== 'atWill') nextState.freeCastsUsed = { ...state.freeCastsUsed, [key]: used + 1 };
        events.push(uses === 'atWill' ? 'atWill' : 'freeCast');
        // E.g. Shadow Arts' Darkness costs a Focus Point (spent by the caller).
        if (source.resourceCosts && source.resourceCosts[spell.name]) resourceCost = source.resourceCosts[spell.name];
      } else if (pact) {
        slotChange = { level: 'pact' };
      } else {
        const level = Number(slotLevel);
        if (!Number.isInteger(level) || level < spell.level || level > 9) {
          throw new Error(`Cast ${spell.name} with a spell slot of level ${spell.level} or higher.`);
        }
        slotChange = { level };
      }
      // Casting a leveled spell closes a Long Rest change window.
      nextState.changes = Object.fromEntries(Object.entries(state.changes).map(([key, value]) => [key, { ...value, rework: false }]));
    }
  }

  if (spell.concentration) {
    if (state.concentration) events.push('concentrationReplaced');
    nextState.concentration = { spell: spell.name, source: source.key };
    events.push('concentrating');
  }
  // An item's spell is cast at the level the item gives it.
  const castLevel = source.kind === 'item' && source.castLevels ? source.castLevels[spell.name] : undefined;
  return { state: nextState, slotChange, resourceCost, events, spell, ...(castLevel ? { castLevel } : {}) };
}

// Concentration after taking damage: DC max(10, half the damage) up to 30;
// dropping to 0 Hit Points ends it. Each hit is a save of its own: the DCs wait
// in concentration.checks until rolled (resolveConcentrationCheck).
function concentrationAfterDamage(state, damage, { droppedToZero }) {
  if (!state.concentration || damage <= 0) return { state, check: null };
  if (droppedToZero) return { state: { ...state, concentration: null }, check: { ended: true, spell: state.concentration.spell } };
  const dc = Math.min(30, Math.max(10, Math.floor(damage / 2)));
  const checks = [...(state.concentration.checks || []), dc];
  return { state: { ...state, concentration: { ...state.concentration, checks } }, check: { dc, spell: state.concentration.spell } };
}

// The oldest waiting Concentration save: passed keeps it, failed ends it.
function resolveConcentrationCheck(state, passed) {
  const concentration = state.concentration;
  if (!concentration || !(concentration.checks || []).length) throw new Error('No Concentration save is waiting.');
  const [dc, ...rest] = concentration.checks;
  if (!passed) return { state: { ...state, concentration: null }, dc, spell: concentration.spell, kept: false };
  return { state: { ...state, concentration: { ...concentration, checks: rest } }, dc, spell: concentration.spell, kept: true };
}

const CHANGE_RULE_TEXT = {
  longRestAll: 'Change any prepared spells after a Long Rest (until you next cast a leveled spell).',
  longRestOne: 'Replace one prepared spell after a Long Rest.',
  levelUpOne: 'Replace one spell when you gain a level in this class.',
  featLevelUp: 'Replace one spell when you gain a level.',
  classLevelCantrip: 'Replace one of these cantrips when you gain a level in that class.',
  restAll: 'Choose new Book of Shadows spells after a Short or Long Rest.',
  never: 'Chosen once; the choice is permanent.'
};

// Invocation choices for a Warlock: limit, current picks and what qualifies.
function invocationsView(character, state) {
  const { classes, sheetData = {} } = character;
  const limit = invocationLimit(classes);
  if (!limit) return null;
  const chosen = readInvocations(sheetData);
  return {
    limit,
    chosen,
    allowance: allowanceFor(state, { key: INVOCATION_CHANGE_KEY }),
    options: INVOCATION_NAMES.map(name => ({
      name,
      repeatable: Boolean(INVOCATIONS[name].repeatable),
      cantrip: INVOCATIONS[name].cantrip || null,
      originFeat: Boolean(INVOCATIONS[name].originFeat),
      requires: INVOCATIONS[name].requires || [],
      // Prerequisite invocations are checked against the list being edited, client side.
      unavailable: invocationIneligibility(name, { classes, sheetData, chosen: INVOCATION_NAMES })
    })),
    cantripOptions: { damage: eligibleCantrips('damage', sheetData), attack: eligibleCantrips('attack', sheetData) }
  };
}

// What the sheet shows for each spell source.
function buildSpellsView(character, state) {
  const sources = getSpellSources(character);
  return {
    concentration: state.concentration,
    invocations: invocationsView(character, state),
    sources: sources.map(source => {
      const lists = listOf(state, source);
      const chosen = chosenOf(state, source);
      const freeLeft = {};
      for (const name of [...lists.cantrips, ...lists.prepared]) {
        const uses = freeUsesFor(source, name);
        if (!uses) continue;
        freeLeft[name] = uses === 'atWill' ? 'atWill' : Math.max(0, uses - (state.freeCastsUsed[`${source.key}:${name}`] || 0));
      }
      return {
        ...source,
        changeRuleText: CHANGE_RULE_TEXT[source.changeRule] || '',
        cantrips: lists.cantrips,
        prepared: lists.prepared,
        // Without spells that are always prepared anyway, so they free up a pick.
        chosenCantrips: chosen.cantrips.filter(name => !alreadyPrepared(source).includes(name)),
        chosenPrepared: chosen.prepared.filter(name => !alreadyPrepared(source).includes(name)),
        spellbook: source.spellbook ? lists.spellbook : null,
        spellbookFreeLeft: source.spellbook
          ? Math.max(0, source.spellbook.freeLimit - lists.spellbook.filter(entry => entry.source === 'level').length)
          : 0,
        spellbookSchool: source.spellbook ? savantLeft(source.spellbook.savant, lists.spellbook, getSpellCatalog()) : null,
        allowance: allowanceFor(state, source),
        freeLeft
      };
    })
  };
}

// Applies a new invocation list (see rules/invocations.js) to the sheet,
// enforcing the one-replacement-per-Warlock-level rule, and keeps the skills
// and tools granted by Lessons of the First Ones in step.
function chooseInvocations(character, choices, { resolveFeat }) {
  const sheetData = character.sheetData || {};
  const state = readSpellcasting(sheetData);
  const { invocations, removedCount } = validateInvocations(choices, { classes: character.classes, sheetData, resolveFeat });
  const allowance = allowanceFor(state, { key: INVOCATION_CHANGE_KEY });
  if (removedCount > allowance.swaps) {
    throw new Error(allowance.swaps
      ? `You can replace only ${allowance.swaps} invocation(s) now.`
      : 'Invocations can only be replaced when you gain a Warlock level.');
  }
  const without = (list, removed) => (list || []).filter(item => !removed.includes(item));
  const union = (list, added) => [...new Set([...(list || []), ...added])];
  const previous = readInvocations(sheetData);
  const oldSkills = previous.flatMap(entry => entry.addedSkills || []);
  const oldTools = previous.flatMap(entry => entry.addedTools || []);
  const newSkills = invocations.flatMap(entry => entry.addedSkills || []);
  const newTools = invocations.flatMap(entry => entry.addedTools || []);
  const changes = { ...state.changes, [INVOCATION_CHANGE_KEY]: { ...(state.changes[INVOCATION_CHANGE_KEY] || {}), swaps: allowance.swaps - removedCount } };
  return {
    ...sheetData,
    invocations,
    skillProficiencies: union(without(sheetData.skillProficiencies, oldSkills), newSkills),
    toolProficiencies: union(without(sheetData.toolProficiencies, oldTools), newTools),
    spellcasting: { ...state, changes }
  };
}

module.exports = {
  CHANGE_RULES,
  INVOCATION_CHANGE_KEY,
  buildSpellsView,
  chooseInvocations,
  SPECIES_SPELLS,
  COPY_COST_GP_PER_LEVEL,
  readSpellcasting,
  getSpellSources,
  listOf,
  chosenOf,
  freeUsesFor,
  allowanceFor,
  chooseSpells,
  onLongRest,
  onShortRest,
  onLevelUp,
  fitToLimits,
  castSpell,
  concentrationAfterDamage,
  resolveConcentrationCheck
};

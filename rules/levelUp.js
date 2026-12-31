// rules/levelUp.js — Guided level-ups: what a character can choose for their
// next level, applying it to the sheet, and reverting it if XP is reduced.
//
// Character state passed in:
//   { classes: [{ className, subclassName, level }] (starting class first),
//     earnedLevel, species, sheetData }
// Each applied level is recorded in sheetData.levelHistory with everything it
// changed, so it can be undone exactly.

const { ABILITIES, SKILL_NAMES, abilityModifier } = require('./util');
const { getClass, ALL_CLASSES } = require('./classes');
const { DND_CLASSES_AND_SUBCLASSES } = require('./subclasses');
const {
  ORIGIN_FEATS, GENERAL_FEATS, GENERAL_FEAT_LEVEL, EPIC_BOONS, EPIC_BOON_LEVEL_REQUIREMENT, featName, featGrants,
  FIGHTING_STYLE_FEATS, FIGHTING_STYLE_NAMES, fightingStyleChoices, collectCharacterFeats, hasFightingStyleFeature
} = require('./feats');
const { TOOL_CATEGORIES } = require('./equipment');
const { planLevelUp } = require('./progression');
const { calculateMaxHp, formatHitDicePool, getHitDicePool } = require('./hitPoints');
const { getSpellSlots, getSpellsKnown, spellcastingFor } = require('./spellcasting');
const { MULTICLASS_PROFICIENCIES } = require('./multiclass');
const spellbook = require('./spellbook');
const { invocationLimit } = require('./invocations');
const { featuresAtLevel, applyFeatureChoices, removeFeatureChoices } = require('./featureChoices');

const STANDARD_SCORE_CAP = 20;
const EPIC_BOON_SCORE_CAP = 30;

function readScores(sheetData) {
  const abilities = (sheetData && sheetData.abilities) || {};
  return Object.fromEntries(ABILITIES.map(ability => {
    const value = abilities[ability];
    const score = value && typeof value === 'object' ? (value.score ?? value.total) : value;
    return [ability, Number.isInteger(score) ? score : 10];
  }));
}

function writeScores(sheetData, scores) {
  return Object.fromEntries(ABILITIES.map(ability => [
    ability,
    { score: scores[ability], modifier: abilityModifier(scores[ability]) }
  ]));
}

// Every feat the character has: Origin feats plus feats taken at level-ups.
function appliedLevel(classes) {
  return classes.reduce((sum, row) => sum + row.level, 0);
}

function hasSpellcasting(classes) {
  return classes.some(row => spellcastingFor(row.className, row.subclassName));
}

function armorTrainingOf(classes, sheetData) {
  const training = new Set((sheetData && sheetData.armorTraining) || []);
  classes.forEach((row, index) => {
    const classData = getClass(row.className);
    if (!classData) return;
    const list = index === 0 ? classData.armorTraining : ((MULTICLASS_PROFICIENCIES[row.className] || {}).armor || []);
    list.forEach(item => training.add(item));
  });
  collectCharacterFeats(sheetData).forEach(feat => (featGrants(feat).armorTraining || []).forEach(item => training.add(item)));
  return training;
}

// Cantrips the character knows now (any source). species: for lineage spells.
function knownCantrips(classes, sheetData, species = '') {
  const state = spellbook.readSpellcasting(sheetData);
  const known = new Set();
  for (const source of spellbook.getSpellSources({ classes, species, sheetData })) {
    spellbook.listOf(state, source).cantrips.forEach(name => known.add(name));
  }
  return known;
}

// Undead Grasp: every cantrip, when Chill Touch is already known (one of them
// instead); null otherwise.
function undeadGraspCantrips(context) {
  if (!knownCantrips(context.classes, context.sheetData, context.species).has('Chill Touch')) return null;
  const known = knownCantrips(context.classes, context.sheetData, context.species);
  return Object.values(require('./spells').getSpellCatalog()).filter(spell => spell.level === 0 && !known.has(spell.name))
    .map(spell => spell.name).sort();
}

// Returns null when the character qualifies, otherwise the reason they do not.
function featIneligibility(name, { classes, sheetData, scores, totalLevel }) {
  const owned = collectCharacterFeats(sheetData).map(featName);
  const origin = ORIGIN_FEATS[name];
  const general = GENERAL_FEATS[name];
  const boon = EPIC_BOONS[name];
  const style = FIGHTING_STYLE_FEATS[name];
  if (!origin && !general && !boon && !style) return 'Unknown feat.';
  const repeatable = (origin && origin.repeatable) || (general && general.repeatable) || (boon && boon.repeatable);
  if (owned.includes(name) && !repeatable) return 'Already taken.';
  if (style && !hasFightingStyleFeature(classes)) return 'Requires the Fighting Style feature.';
  if (boon && totalLevel < EPIC_BOON_LEVEL_REQUIREMENT) return `Requires level ${EPIC_BOON_LEVEL_REQUIREMENT}.`;
  if (general && totalLevel < GENERAL_FEAT_LEVEL) return `Requires level ${GENERAL_FEAT_LEVEL}.`;
  const prerequisite = (general || boon || {}).prerequisite || {};
  if (prerequisite.scores && !prerequisite.scores.some(ability => scores[ability] >= 13)) {
    return `Requires ${prerequisite.scores.map(a => a.toUpperCase()).join(' or ')} 13+.`;
  }
  if (prerequisite.spellcasting && !hasSpellcasting(classes)) return 'Requires the Spellcasting or Pact Magic feature.';
  if (prerequisite.training && !armorTrainingOf(classes, sheetData).has(prerequisite.training)) {
    return `Requires ${prerequisite.training} training.`;
  }
  // Paths of Villainy.
  if (prerequisite.level && totalLevel < prerequisite.level) return `Requires level ${prerequisite.level}.`;
  if (prerequisite.weaponMastery && !classes.some(row => ((getClass(row.className) || {}).features || {})[1]?.includes('Weapon Mastery'))) {
    return 'Requires the Weapon Mastery feature.';
  }
  // Eberron: one Dragonmark feat per character; Potent Dragonmark needs any of them.
  if (origin && origin.category === 'Dragonmark' && owned.some(feat => (ORIGIN_FEATS[feat] || {}).category === 'Dragonmark')) {
    return 'You already have a Dragonmark feat.';
  }
  if (prerequisite.anyFeat && !prerequisite.anyFeat.some(feat => owned.includes(feat))) return 'Requires a Dragonmark feat.';
  const missing = (prerequisite.feats || []).find(feat => !owned.includes(feat));
  if (missing) return `Requires the ${missing} feat.`;
  if (prerequisite.pathFeats) {
    const path = general.path;
    const taken = owned.filter(feat => (GENERAL_FEATS[feat] || {}).path === path).length;
    if (taken < prerequisite.pathFeats) return `Requires ${prerequisite.pathFeats} Path of the ${path} feats.`;
  }
  return null;
}

function featKind(name) {
  if (EPIC_BOONS[name]) return 'epicBoon';
  if ((GENERAL_FEATS[name] || {}).path) return 'path';
  if (ORIGIN_FEATS[name]) return 'origin';
  if (FIGHTING_STYLE_FEATS[name]) return 'fightingStyle';
  return 'general';
}

function listFeats(context, { allowBoons }) {
  const names = [
    ...Object.keys(GENERAL_FEATS),
    ...Object.keys(ORIGIN_FEATS),
    ...FIGHTING_STYLE_NAMES,
    ...(allowBoons ? Object.keys(EPIC_BOONS) : [])
  ];
  return names.map(name => {
    const data = GENERAL_FEATS[name] || EPIC_BOONS[name];
    const grants = featGrants(name);
    return {
      name,
      kind: featKind(name),
      abilityIncrease: data ? data.abilityIncrease : null,
      skillChoice: grants.skillChoice ? grants.skillChoice.options : null,
      skillExpert: Boolean(grants.expertise),
      // Undead Grasp, Lich Ascension: the spells' ability is chosen with the feat.
      spellAbilityChoice: Boolean(grants.spells && grants.spells.chooseAbility),
      cantripChoice: name === 'Undead Grasp' ? undeadGraspCantrips(context) : null,
      path: (GENERAL_FEATS[name] || {}).path || null,
      unavailable: featIneligibility(name, context)
    };
  });
}

// Everything the player can choose for their next level.
function getLevelUpOptions(state) {
  const { classes, earnedLevel, species, sheetData } = state;
  const total = appliedLevel(classes);
  const pendingLevels = Math.max(0, earnedLevel - total);
  if (pendingLevels === 0) return { pendingLevels: 0, currentLevel: total, options: [], unavailable: [] };

  const scores = readScores(sheetData);
  const feats = collectCharacterFeats(sheetData);
  const options = [];
  const unavailable = [];
  for (const className of Object.keys(ALL_CLASSES)) {
    let plan;
    try {
      plan = planLevelUp({ classes, scores, newClass: className, species, feats });
    } catch (error) {
      unavailable.push({ className, reason: error.message });
      continue;
    }
    const nextContext = { classes: plan.classes, sheetData, scores, totalLevel: plan.totalLevel, species };
    const needsImprovement = plan.choices.includes('abilityScoreImprovementOrFeat') || plan.choices.includes('epicBoon');
    options.push({
      className,
      classLevel: plan.classLevel,
      isNewClass: plan.isNewClass,
      totalLevel: plan.totalLevel,
      proficiencyBonus: plan.proficiencyBonus,
      hpGain: plan.hpGain,
      features: plan.features,
      choices: plan.features.includes('Fighting Style') ? [...plan.choices, 'fightingStyle'] : plan.choices,
      spells: plan.spells,
      spellSlots: plan.spellSlots,
      subclassOptions: plan.choices.includes('subclass') ? DND_CLASSES_AND_SUBCLASSES[className] : null,
      // Divine Order, Expertise, ...; a subclass picked at this level adds its own.
      featureChoices: featuresAtLevel(className, (plan.classes.find(row => row.className === className) || {}).subclassName, plan.classLevel),
      subclassFeatureChoices: plan.choices.includes('subclass')
        ? Object.fromEntries(DND_CLASSES_AND_SUBCLASSES[className].map(subclass => [subclass,
          featuresAtLevel(className, subclass, plan.classLevel).filter(feature => feature.source === subclass)]))
        : null,
      multiclassProficiencies: plan.multiclassProficiencies,
      classSkillOptions: getClass(className).skillChoices.options === 'any' ? SKILL_NAMES : getClass(className).skillChoices.options,
      feats: needsImprovement ? listFeats(nextContext, { allowBoons: plan.choices.includes('epicBoon') }) : null,
      fightingStyles: plan.features.includes('Fighting Style')
        ? fightingStyleChoices(className).map(name => ({
          name,
          unavailable: feats.some(feat => featName(feat) === name) ? 'Already taken.' : null
        }))
        : null,
      // Optional: { current, styles }.
      fightingStyleSwap: className === 'Fighter' && !plan.features.includes('Fighting Style') ? fighterStyleChoices(sheetData) : null
    });
  }
  return { pendingLevels, currentLevel: total, scores, knownSkills: sheetData.skillProficiencies || [], knownExpertise: sheetData.expertise || [], options, unavailable };
}

function pickList(label, picks, count, allowed) {
  const values = Array.isArray(picks) ? picks : [];
  if (values.length !== count) throw new Error(`Choose exactly ${count} ${label}.`);
  if (new Set(values).size !== values.length) throw new Error(`${label} choices must be different.`);
  const invalid = values.find(value => !allowed.includes(value));
  if (invalid !== undefined) throw new Error(`"${invalid}" is not a valid choice for ${label}.`);
  return values;
}

// improvement: { type: 'asi', increases: { str: 2 } | { str: 1, dex: 1 } }
//            | { type: 'feat', name, ability, ...origin feat choices }
// Returns { increases, feat, addedSkills, addedSaves, addedTools }.
function resolveImprovement(improvement, context, { allowBoons }) {
  const request = improvement && typeof improvement === 'object' ? improvement : {};
  const { scores } = context;
  const result = { increases: {}, feat: null, addedSkills: [], addedSaves: [], addedTools: [], addedExpertise: [] };

  if (request.type === 'asi') {
    const increases = request.increases && typeof request.increases === 'object' ? request.increases : {};
    const entries = Object.entries(increases).filter(([, value]) => value);
    const values = entries.map(([, value]) => value).sort().join(',');
    if (entries.some(([ability]) => !ABILITIES.includes(ability)) || !['2', '1,1'].includes(values)) {
      throw new Error('Ability Score Improvement is +2 to one ability or +1 to two abilities.');
    }
    for (const [ability, value] of entries) {
      if (scores[ability] + value > STANDARD_SCORE_CAP) {
        throw new Error(`${ability.toUpperCase()} cannot go above ${STANDARD_SCORE_CAP}.`);
      }
    }
    result.increases = Object.fromEntries(entries);
    result.feat = { name: 'Ability Score Improvement', increases: result.increases };
    return result;
  }

  if (request.type !== 'feat') throw new Error('Choose an Ability Score Improvement or a feat.');
  const name = request.name;
  if (EPIC_BOONS[name] && !allowBoons) throw new Error('Epic Boons can only be taken with the Epic Boon feature.');
  const reason = featIneligibility(name, context);
  if (reason) throw new Error(`${name || 'That feat'}: ${reason}`);

  const isBoon = Boolean(EPIC_BOONS[name]);
  const increaseRule = (GENERAL_FEATS[name] || EPIC_BOONS[name] || {}).abilityIncrease || null;
  const allowedIncrease = increaseRule === 'any' ? ABILITIES : increaseRule;
  const feat = { name };
  if (allowedIncrease) {
    if (!allowedIncrease.includes(request.ability)) {
      throw new Error(`Choose which ability ${name} increases: ${allowedIncrease.map(a => a.toUpperCase()).join(', ')}.`);
    }
    const cap = isBoon ? EPIC_BOON_SCORE_CAP : STANDARD_SCORE_CAP;
    if (scores[request.ability] + 1 > cap) throw new Error(`${request.ability.toUpperCase()} cannot go above ${cap}.`);
    result.increases = { [request.ability]: 1 };
    feat.ability = request.ability;
  }

  const grants = featGrants(name);
  const proficientSkills = new Set(context.sheetData.skillProficiencies || []);
  const proficientTools = new Set(context.sheetData.toolProficiencies || []);
  if (grants.saveFromIncrease) {
    if ((context.sheetData.savingProficiencies || []).includes(request.ability)) {
      throw new Error(`You already have ${request.ability.toUpperCase()} saving throw proficiency; choose another ability for ${name}.`);
    }
    result.addedSaves = [request.ability];
  }
  const expertise = new Set(context.sheetData.expertise || []);
  if (grants.skillChoices) {
    const skills = pickList(`skill for ${name}`, request.skills, grants.skillChoices, SKILL_NAMES.filter(skill => !proficientSkills.has(skill)));
    result.addedSkills = skills;
    feat.skills = skills;
  }
  if (grants.expertise) {
    // Skill Expert: Expertise in a skill you're proficient in (including the one just gained).
    const eligible = [...proficientSkills, ...result.addedSkills].filter(skill => !expertise.has(skill));
    result.addedExpertise = pickList(`Expertise skill for ${name}`, request.expertise, grants.expertise, eligible);
    feat.expertise = result.addedExpertise;
  }
  if (grants.skillChoice) {
    // Keen Mind / Observant: proficiency, or Expertise if already proficient.
    const skill = request.skill;
    if (!grants.skillChoice.options.includes(skill)) {
      throw new Error(`Choose a skill for ${name}: ${grants.skillChoice.options.join(', ')}.`);
    }
    if (!proficientSkills.has(skill)) result.addedSkills = [skill];
    else if (!expertise.has(skill)) result.addedExpertise = [skill];
    else throw new Error(`You already have Expertise in ${skill}; choose another skill for ${name}.`);
    feat.skill = skill;
  }
  if (grants.tools) result.addedTools = grants.tools.filter(tool => !proficientTools.has(tool));
  if (grants.spells && grants.spells.chooseAbility) {
    if (!['int', 'wis', 'cha'].includes(request.spellAbility)) throw new Error(`Choose Intelligence, Wisdom or Charisma as the spellcasting ability for ${name}.`);
    feat.spellAbility = request.spellAbility;
  }
  if (name === 'Undead Grasp') {
    const others = undeadGraspCantrips(context);
    if (others) {
      if (!others.includes(request.cantrip)) throw new Error('You already know Chill Touch: choose another cantrip for Undead Grasp.');
      feat.cantrip = request.cantrip;
    }
  }
  // Origin feats taken at a level-up use the same choices as at creation.
  if (ORIGIN_FEATS[name]) {
    const origin = ORIGIN_FEATS[name];
    // Magic Initiate picks a spell list; the book feats' fixed cantrips (Arcane
    // Eloquence, the Dragonmarks) only need the ability, asked above.
    if (origin.grants.spells && origin.spellLists) {
      if (!origin.spellLists.includes(request.spellList)) throw new Error(`Choose a spell list for ${name}.`);
      const owned = collectCharacterFeats(context.sheetData).filter(item => featName(item) === name);
      if (owned.some(item => item.spellList === request.spellList)) throw new Error(`${name} needs a different spell list each time.`);
      if (!['int', 'wis', 'cha'].includes(request.spellAbility)) throw new Error(`Choose a spellcasting ability for ${name}.`);
      feat.spellList = request.spellList;
      feat.spellAbility = request.spellAbility;
    }
    if (origin.grants.toolChoices) {
      const { count, category } = origin.grants.toolChoices;
      feat.tools = pickList(`tools for ${name}`, request.picks, count, TOOL_CATEGORIES[category].filter(tool => !proficientTools.has(tool)));
      result.addedTools = feat.tools;
    }
    if (origin.grants.skillOrToolChoices) {
      const allowed = [...SKILL_NAMES.filter(s => !proficientSkills.has(s)), ...TOOL_CATEGORIES.any.filter(t => !proficientTools.has(t))];
      const picks = pickList(`skills or tools for ${name}`, request.picks, origin.grants.skillOrToolChoices, allowed);
      result.addedSkills = picks.filter(pick => SKILL_NAMES.includes(pick));
      result.addedTools = picks.filter(pick => !SKILL_NAMES.includes(pick));
      feat.picks = picks;
    }
  }
  result.feat = feat;
  return result;
}

// A Fighting Style feat (or the class's own option, e.g. Blessed Warrior) the
// character doesn't already have.
function resolveFightingStyle(name, sheetData, className) {
  const choices = fightingStyleChoices(className);
  if (!choices.includes(name)) {
    throw new Error(`Choose a Fighting Style: ${choices.join(', ')}.`);
  }
  if (collectCharacterFeats(sheetData).some(feat => featName(feat) === name)) {
    throw new Error(`You already have the ${name} Fighting Style.`);
  }
  return name;
}

// An Origin feat with its choices, for Lessons of the First Ones.
// Returns { feat, addedSkills, addedTools }.
function resolveOriginFeatChoice(featRequest, sheetData) {
  const request = featRequest && typeof featRequest === 'object' ? featRequest : {};
  if (!ORIGIN_FEATS[request.name]) throw new Error('Choose an Origin feat.');
  const resolved = resolveImprovement({ ...request, type: 'feat' }, {
    classes: [], sheetData: sheetData || {}, scores: readScores(sheetData), totalLevel: 1
  }, { allowBoons: false });
  return { feat: resolved.feat, addedSkills: resolved.addedSkills, addedTools: resolved.addedTools };
}

function hpMaxFor(classes, sheetData, species) {
  return calculateMaxHp({
    classes,
    constitution: readScores(sheetData).con,
    species,
    feats: collectCharacterFeats(sheetData)
  }).max;
}

// ─── Replacing the Fighter's Fighting Style ───
// "Whenever you gain a Fighter level, you can replace the feat you chose with a
// different Fighting Style feat." Only the feature's own pick, not a style
// taken as a feat. entry.fightingStyleSwap: { from, to }, or null when it was
// offered and the style kept; without the key the level was never asked.

// Where the Fighter's pick is stored: from creation, or on the level that gave it.
function findFighterStyle(sheetData) {
  const data = sheetData || {};
  const created = (data.fightingStyles || []).findIndex(style => style && style.source === 'Fighter');
  if (created >= 0) return { list: 'fightingStyles', index: created, name: featName(data.fightingStyles[created]) };
  const gained = (data.levelHistory || []).findIndex(entry => entry && entry.className === 'Fighter' && entry.fightingStyle);
  if (gained >= 0) return { list: 'levelHistory', index: gained, name: featName(data.levelHistory[gained].fightingStyle) };
  return null;
}

// name null takes it away (undoing the first pick of a sheet that had none).
function withFighterStyle(sheetData, name) {
  const found = findFighterStyle(sheetData);
  if (!found) return name ? { ...sheetData, fightingStyles: [...(sheetData.fightingStyles || []), { name, source: 'Fighter' }] } : sheetData;
  if (found.list === 'levelHistory') {
    return { ...sheetData, levelHistory: sheetData.levelHistory.map((entry, index) => (index === found.index ? { ...entry, fightingStyle: name ? { name } : null } : entry)) };
  }
  return {
    ...sheetData,
    fightingStyles: name
      ? sheetData.fightingStyles.map((style, index) => (index === found.index ? { name, source: 'Fighter' } : style))
      : sheetData.fightingStyles.filter((style, index) => index !== found.index)
  };
}

function fighterStyleChoices(sheetData) {
  const owned = collectCharacterFeats(sheetData).map(featName);
  const found = findFighterStyle(sheetData);
  return { current: found ? found.name : null, styles: fightingStyleChoices('Fighter').filter(name => !owned.includes(name)) };
}

// The newest Fighter level, if it was gained before level-ups offered the
// replacement: { level, classLevel, current, styles }, or null.
function lateFightingStyleSwap(sheetData) {
  const history = (sheetData && Array.isArray(sheetData.levelHistory)) ? sheetData.levelHistory : [];
  const entry = history.filter(item => item && item.className === 'Fighter').pop();
  if (!entry || entry.fightingStyle || Object.hasOwn(entry, 'fightingStyleSwap')) return null;
  return { level: entry.level, classLevel: entry.classLevel, ...fighterStyleChoices(sheetData) };
}

// Returns { sheetData, entry }.
function applyLateFightingStyleSwap(sheetData, name) {
  const late = lateFightingStyleSwap(sheetData);
  if (!late) throw new Error('A Fighting Style can only be replaced when you gain a Fighter level.');
  const swap = { from: late.current, to: resolveFightingStyle(name, sheetData, 'Fighter') };
  const next = withFighterStyle(sheetData, swap.to);
  const levelHistory = next.levelHistory.map(entry => (entry.level === late.level ? { ...entry, fightingStyleSwap: swap } : entry));
  return { sheetData: { ...next, levelHistory }, entry: levelHistory.find(entry => entry.level === late.level) };
}

// Applies one level. request: { className, subclass, improvement, multiclassSkills, multiclassTools, fightingStyleSwap }.
// Returns { classes, sheetData, entry }.
function applyLevelUp(state, request) {
  const { classes, earnedLevel, species } = state;
  const sheetData = state.sheetData || {};
  const body = request && typeof request === 'object' ? request : {};
  if (appliedLevel(classes) >= earnedLevel) throw new Error('No level-up available yet.');

  const scores = readScores(sheetData);
  const plan = planLevelUp({ classes, scores, newClass: body.className, species, feats: collectCharacterFeats(sheetData) });
  const entry = {
    level: plan.totalLevel,
    className: plan.className,
    classLevel: plan.classLevel,
    features: [...plan.features],
    increases: {},
    addedSkills: [],
    addedSaves: [],
    addedTools: [],
    spells: { cantripsGained: plan.spells.cantripsGained, preparedGained: plan.spells.preparedGained }
  };

  let nextClasses = plan.classes;
  if (plan.choices.includes('subclass')) {
    const options = DND_CLASSES_AND_SUBCLASSES[plan.className] || [];
    if (!options.includes(body.subclass)) throw new Error(`Choose a ${plan.className} subclass.`);
    entry.subclass = body.subclass;
    nextClasses = nextClasses.map(row => (row.className === plan.className ? { ...row, subclassName: body.subclass } : row));
    // Subclasses like Eldritch Knight grant spellcasting, so recount with the subclass.
    const after = getSpellsKnown(plan.className, body.subclass, plan.classLevel);
    const before = getSpellsKnown(plan.className, body.subclass, plan.classLevel - 1);
    entry.spells = {
      cantripsGained: after.cantrips - before.cantrips,
      preparedGained: after.prepared - before.prepared
    };
  }

  if (plan.multiclassProficiencies) {
    const gains = plan.multiclassProficiencies;
    entry.addedArmor = gains.armor || [];
    entry.addedWeapons = gains.weapons || [];
    entry.addedTools.push(...(gains.tools || []));
    if (gains.skillChoices) {
      const known = new Set(sheetData.skillProficiencies || []);
      const pool = gains.skillChoices.options === 'class' ? getClass(plan.className).skillChoices.options : SKILL_NAMES;
      entry.addedSkills.push(...pickList(`${plan.className} skill`, body.multiclassSkills, gains.skillChoices.count, pool.filter(s => !known.has(s))));
    }
    if (gains.toolChoices) {
      const known = new Set(sheetData.toolProficiencies || []);
      entry.addedTools.push(...pickList(`${plan.className} tool`, body.multiclassTools, gains.toolChoices.count,
        TOOL_CATEGORIES[gains.toolChoices.category].filter(t => !known.has(t))));
    }
  }

  const needsImprovement = plan.choices.includes('abilityScoreImprovementOrFeat') || plan.choices.includes('epicBoon');
  if (needsImprovement) {
    const resolved = resolveImprovement(body.improvement, {
      classes: nextClasses, sheetData, scores, totalLevel: plan.totalLevel, species
    }, { allowBoons: plan.choices.includes('epicBoon') });
    entry.increases = resolved.increases;
    entry.feat = resolved.feat;
    entry.addedSkills.push(...resolved.addedSkills);
    entry.addedSaves.push(...resolved.addedSaves);
    entry.addedTools.push(...resolved.addedTools);
    entry.addedExpertise = resolved.addedExpertise;
    entry.addedArmor = [...(entry.addedArmor || []), ...((featGrants(resolved.feat).armorTraining) || [])];
    entry.addedWeapons = [...(entry.addedWeapons || []), ...((featGrants(resolved.feat).weaponProficiencies) || [])];
  }

  // The Fighting Style feature (Fighter 1, Paladin 2, Ranger 2) grants a Fighting Style feat.
  if (plan.features.includes('Fighting Style')) {
    entry.fightingStyle = { name: resolveFightingStyle(body.fightingStyle, sheetData, plan.className) };
  } else if (plan.className === 'Fighter') {
    entry.fightingStyleSwap = null;
    if (body.fightingStyleSwap) {
      const to = resolveFightingStyle(body.fightingStyleSwap, sheetData, 'Fighter');
      if (entry.feat && featName(entry.feat) === to) throw new Error(`You already have the ${to} Fighting Style.`);
      entry.fightingStyleSwap = { from: fighterStyleChoices(sheetData).current, to };
    }
  }

  const nextScores = { ...scores };
  Object.entries(entry.increases).forEach(([ability, value]) => { nextScores[ability] += value; });
  const union = (list, added) => [...new Set([...(list || []), ...(added || [])])];
  const pending = sheetData.pendingChoices || {};
  const nextSheet = {
    ...sheetData,
    abilities: writeScores(sheetData, nextScores),
    skillProficiencies: union(sheetData.skillProficiencies, entry.addedSkills),
    expertise: union(sheetData.expertise, entry.addedExpertise),
    savingProficiencies: union(sheetData.savingProficiencies, entry.addedSaves),
    toolProficiencies: union(sheetData.toolProficiencies, entry.addedTools),
    armorTraining: union(sheetData.armorTraining, entry.addedArmor),
    weaponProficiencies: union(sheetData.weaponProficiencies, entry.addedWeapons),
    classFeatures: [
      ...(sheetData.classFeatures || []),
      ...entry.features
        .filter(feature => feature !== `${plan.className} Subclass`)
        .map(feature => ({ name: feature, level: plan.classLevel, source: plan.className, gainedAt: plan.totalLevel }))
    ],
    pendingChoices: {
      ...pending,
      cantrips: (pending.cantrips || 0) + Math.max(0, entry.spells.cantripsGained),
      preparedSpells: (pending.preparedSpells || 0) + Math.max(0, entry.spells.preparedGained)
    },
    levelHistory: [...(sheetData.levelHistory || []), entry]
  };
  if (entry.fightingStyleSwap) Object.assign(nextSheet, withFighterStyle(nextSheet, entry.fightingStyleSwap.to));

  // Class and subclass features with choices (Expertise, Primal Knowledge, ...).
  const subclassName = (nextClasses.find(row => row.className === plan.className) || {}).subclassName;
  const features = featuresAtLevel(plan.className, subclassName, plan.classLevel);
  if (features.length) {
    const applied = applyFeatureChoices(nextSheet, features, body.featureChoices);
    Object.assign(nextSheet, applied.sheetData);
    entry.featureChoices = applied.added.ids;
  }

  // Current HP rises by however much the maximum rose (CON or Tough can add retroactively).
  const before = hpMaxFor(classes, sheetData, species);
  const after = hpMaxFor(nextClasses, nextSheet, species);
  entry.hpGain = after - before;
  // Stored for display; matches the vitals view, which includes the manual adjustment.
  nextSheet.hpMax = after + (Number.isInteger(sheetData.hpMaxBonus) ? sheetData.hpMaxBonus : 0);
  if (Number.isInteger(nextSheet.hpCurrent)) nextSheet.hpCurrent += Math.max(0, entry.hpGain);
  nextSheet.hitDice = formatHitDicePool(getHitDicePool(nextClasses));
  nextSheet.spellSlots = getSpellSlots(nextClasses);
  // A level grants spell and cantrip replacements under the strict 2024 rules.
  nextSheet.spellcasting = spellbook.onLevelUp(
    spellbook.readSpellcasting(nextSheet),
    spellbook.getSpellSources({ classes: nextClasses, species, sheetData: nextSheet }),
    plan.className
  );

  return { classes: nextClasses, sheetData: nextSheet, entry };
}

// Undoes the most recent recorded level. Returns null when there is no history.
function revertLastLevel(state) {
  const sheetData = state.sheetData || {};
  const history = sheetData.levelHistory || [];
  if (history.length === 0) return null;
  const entry = history[history.length - 1];

  const classes = state.classes
    .map(row => (row.className === entry.className
      ? { ...row, level: row.level - 1, subclassName: entry.subclass ? null : row.subclassName }
      : row))
    .filter(row => row.level > 0);

  const scores = readScores(sheetData);
  Object.entries(entry.increases || {}).forEach(([ability, value]) => { scores[ability] -= value; });
  const without = (list, removed) => (list || []).filter(item => !(removed || []).includes(item));
  const pending = sheetData.pendingChoices || {};
  const spells = entry.spells || {};
  const revertedSheet = {
    ...sheetData,
    abilities: writeScores(sheetData, scores),
    skillProficiencies: without(sheetData.skillProficiencies, entry.addedSkills),
    expertise: without(sheetData.expertise, entry.addedExpertise),
    savingProficiencies: without(sheetData.savingProficiencies, entry.addedSaves),
    toolProficiencies: without(sheetData.toolProficiencies, entry.addedTools),
    armorTraining: without(sheetData.armorTraining, entry.addedArmor),
    weaponProficiencies: without(sheetData.weaponProficiencies, entry.addedWeapons),
    classFeatures: (sheetData.classFeatures || []).filter(feature => feature.gainedAt !== entry.level),
    pendingChoices: {
      ...pending,
      cantrips: Math.max(0, (pending.cantrips || 0) - Math.max(0, spells.cantripsGained || 0)),
      preparedSpells: Math.max(0, (pending.preparedSpells || 0) - Math.max(0, spells.preparedGained || 0))
    },
    hpMax: classes.length ? hpMaxFor(classes, { ...sheetData, abilities: writeScores(sheetData, scores), levelHistory: history.slice(0, -1) }, state.species) + (Number.isInteger(sheetData.hpMaxBonus) ? sheetData.hpMaxBonus : 0) : sheetData.hpMax,
    hitDice: formatHitDicePool(getHitDicePool(classes)),
    spellSlots: getSpellSlots(classes),
    levelHistory: history.slice(0, -1)
  };
  if (entry.fightingStyleSwap) Object.assign(revertedSheet, withFighterStyle(revertedSheet, entry.fightingStyleSwap.from));
  // Choices made for this level's features (Expertise, ...) are undone too.
  if (entry.featureChoices) Object.assign(revertedSheet, removeFeatureChoices(revertedSheet, entry.featureChoices));
  // Fewer Warlock levels can mean fewer invocations: drop the newest ones.
  const invocationCap = invocationLimit(classes);
  const invocations = Array.isArray(sheetData.invocations) ? sheetData.invocations : [];
  if (invocations.length > invocationCap) {
    const dropped = invocations.slice(invocationCap);
    const removedSkills = dropped.flatMap(item => item.addedSkills || []);
    const removedTools = dropped.flatMap(item => item.addedTools || []);
    revertedSheet.invocations = invocations.slice(0, invocationCap);
    revertedSheet.skillProficiencies = without(revertedSheet.skillProficiencies, removedSkills);
    revertedSheet.toolProficiencies = without(revertedSheet.toolProficiencies, removedTools);
  }
  // Drop spell choices the lower level no longer allows.
  revertedSheet.spellcasting = spellbook.fitToLimits(
    spellbook.readSpellcasting(revertedSheet),
    spellbook.getSpellSources({ classes, species: state.species, sheetData: revertedSheet })
  );
  return { classes, entry, sheetData: revertedSheet };
}

module.exports = {
  featIneligibility,
  collectCharacterFeats,
  resolveFightingStyle,
  resolveOriginFeatChoice,
  getLevelUpOptions,
  lateFightingStyleSwap,
  applyLateFightingStyleSwap,
  applyLevelUp,
  revertLastLevel
};

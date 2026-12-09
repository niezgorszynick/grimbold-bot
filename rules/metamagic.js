// rules/metamagic.js — The Sorcerer's Metamagic (2024 PHB): which options a
// sorcerer knows, which fit a spell, and what casting with them costs.
//
// Known options live in sheetData.metamagic: ['Careful Spell', 'Quickened Spell'].
// Two at Sorcerer level 2, two more at 10 and at 17; one may be replaced on
// each Sorcerer level gained (spellcasting.changes['Metamagic'].swaps).
//
// Most options are chosen when the spell is cast (one per spell, two while
// Innate Sorcery is on from Sorcerer level 7, Sorcery Incarnate). Empowered
// and Seeking are used after the dice are rolled and may join another option.

const METAMAGIC_CHANGE_KEY = 'Metamagic';
const TRANSMUTED_TYPES = ['Acid', 'Cold', 'Fire', 'Lightning', 'Poison', 'Thunder'];

const text = spell => String((spell && spell.description) || '');
const hasSave = spell => /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/.test(text(spell));
const hasAttack = spell => /\bspell attack\b/i.test(text(spell));
const damageTypes = spell => TRANSMUTED_TYPES.filter(type => new RegExp(`\\b${type} damage\\b`).test(text(spell)));
// "120 feet", "Touch"; not "Self" or "Self (15-foot Cone)".
const hasRange = spell => /^Touch\b/i.test(spell.range || '') || /^\d+\s*(feet|foot|miles?)\b/i.test(spell.range || '');
// 1 minute or longer: "1 minute", "Concentration, up to 10 minutes", "8 hours", "7 days".
const longEnough = spell => /\b\d+\s*(minutes?|hours?|days?)\b/i.test(spell.duration || '');
const isAction = spell => /^Action\b/.test(spell.castingTime || '');
const moreTargets = spell => spell.level > 0 && /\badditional (\w+ )?(creature|target|humanoid)s?\b/i.test(spell.higherLevels || '');

// name → { cost, after, applies(spell), text }
const METAMAGIC = {
  'Careful Spell': { cost: 1, applies: hasSave, text: 'Up to CHA modifier (min. 1) creatures automatically succeed on the save and take no damage on a half-damage save.' },
  'Distant Spell': { cost: 1, applies: hasRange, text: 'Double the range; a Touch spell gets a range of 30 feet.' },
  'Empowered Spell': { cost: 1, after: true, applies: spell => damageDice(spell), text: 'Reroll up to CHA modifier (min. 1) damage dice; use the new rolls. Can join another option.' },
  'Extended Spell': { cost: 1, applies: longEnough, text: 'Double the duration (max. 24 hours); Advantage on saves to keep Concentration on it.' },
  'Heightened Spell': { cost: 2, applies: hasSave, text: 'One target has Disadvantage on saves against the spell.' },
  'Quickened Spell': { cost: 2, applies: isAction, text: 'Cast as a Bonus Action. Not if you already cast a level 1+ spell this turn, and no other level 1+ spell this turn.' },
  'Seeking Spell': { cost: 1, after: true, applies: hasAttack, text: 'After a missed spell attack: reroll the d20 and use the new roll. Can join another option.' },
  'Subtle Spell': { cost: 1, applies: () => true, text: 'No Verbal, Somatic or Material components (except consumed or costed materials).' },
  'Transmuted Spell': { cost: 1, applies: spell => damageTypes(spell).length > 0, text: 'Change Acid, Cold, Fire, Lightning, Poison or Thunder damage to another of those types.' },
  'Twinned Spell': { cost: 1, applies: moreTargets, text: "The spell's effective level rises by 1 (one more target where higher slots add targets)." }
};
const METAMAGIC_NAMES = Object.keys(METAMAGIC);

// A spell's damage dice in its text ("8d6 Fire damage").
function damageDice(spell) {
  return /\b\d+d\d+\b[^.]*?\b(Acid|Bludgeoning|Cold|Fire|Force|Lightning|Necrotic|Piercing|Poison|Psychic|Radiant|Slashing|Thunder) damage/.test(text(spell));
}

const sorcererLevel = classes => (classes || []).filter(row => row.className === 'Sorcerer').reduce((sum, row) => sum + row.level, 0);

// How many options a sorcerer of this level knows.
function metamagicLimit(classes) {
  const level = sorcererLevel(classes);
  return level >= 17 ? 6 : level >= 10 ? 4 : level >= 2 ? 2 : 0;
}

function readMetamagic(sheetData) {
  const list = Array.isArray(sheetData && sheetData.metamagic) ? sheetData.metamagic : [];
  return [...new Set(list.filter(name => METAMAGIC_NAMES.includes(name)))];
}

// The known options, cut to the limit (after a level-up is undone).
function knownMetamagic(classes, sheetData) {
  return readMetamagic(sheetData).slice(0, metamagicLimit(classes));
}

// Which known options fit this spell: { cast: [...], after: [...] }.
function metamagicFor(spell, known) {
  const fits = (known || []).filter(name => METAMAGIC[name].applies(spell));
  return { cast: fits.filter(name => !METAMAGIC[name].after), after: fits.filter(name => METAMAGIC[name].after) };
}

// A new list of known options. Filling empty places is always allowed;
// replacing one needs a swap from a Sorcerer level-up.
function chooseMetamagic({ classes, sheetData, state, names }) {
  const limit = metamagicLimit(classes);
  if (!limit) throw new Error('Metamagic comes at Sorcerer level 2.');
  const list = Array.isArray(names) ? names.map(String) : [];
  const unknown = list.filter(name => !METAMAGIC_NAMES.includes(name));
  if (unknown.length) throw new Error(`Not a Metamagic option: ${unknown.join(', ')}.`);
  if (new Set(list).size !== list.length) throw new Error('Each Metamagic option can be chosen only once.');
  if (list.length > limit) throw new Error(`You know ${limit} Metamagic options at your Sorcerer level.`);
  const before = knownMetamagic(classes, sheetData);
  const removed = before.filter(name => !list.includes(name)).length;
  const changes = state.changes[METAMAGIC_CHANGE_KEY] || {};
  const swaps = changes.swaps || 0;
  if (removed > swaps) {
    throw new Error(swaps
      ? `You can replace only ${swaps} Metamagic option${swaps === 1 ? '' : 's'} now.`
      : 'Metamagic options can only be replaced when you gain a Sorcerer level.');
  }
  return {
    metamagic: list,
    state: { ...state, changes: { ...state.changes, [METAMAGIC_CHANGE_KEY]: { ...changes, swaps: swaps - removed } } }
  };
}

// The options chosen for one casting, checked: { names, cost, transmuteTo, twinned }.
// request: { metamagic: [names] | name, transmuteTo }.
function metamagicForCast({ classes, sheetData, spell, request, innateSorcery }) {
  const asked = [].concat(request.metamagic || []).map(String).filter(Boolean);
  if (!asked.length) return { names: [], cost: 0, transmuteTo: null, twinned: false };
  const known = knownMetamagic(classes, sheetData);
  for (const name of asked) {
    if (!METAMAGIC_NAMES.includes(name)) throw new Error(`Not a Metamagic option: ${name}.`);
    if (!known.includes(name)) throw new Error(`You don't know ${name}.`);
    if (METAMAGIC[name].after) throw new Error(`${name} is used after the dice are rolled, from the last cast spell.`);
    if (!METAMAGIC[name].applies(spell)) throw new Error(`${name} can't be used on ${spell.name}.`);
  }
  if (new Set(asked).size !== asked.length) throw new Error('Each Metamagic option once per spell.');
  // Sorcery Incarnate (Sorcerer 7): two options per spell while Innate Sorcery is on.
  const most = innateSorcery && sorcererLevel(classes) >= 7 ? 2 : 1;
  if (asked.length > most) {
    throw new Error(most === 1
      ? 'One Metamagic option per spell (two while Innate Sorcery is on, from Sorcerer level 7).'
      : 'At most two Metamagic options per spell.');
  }
  let transmuteTo = null;
  if (asked.includes('Transmuted Spell')) {
    transmuteTo = TRANSMUTED_TYPES.find(type => type.toLowerCase() === String(request.transmuteTo || '').toLowerCase()) || null;
    if (!transmuteTo) throw new Error(`Transmuted Spell: choose the new damage type (${TRANSMUTED_TYPES.join(', ')}).`);
    if (damageTypes(spell).length === 1 && damageTypes(spell)[0] === transmuteTo) throw new Error(`${spell.name} already deals ${transmuteTo} damage.`);
  }
  return {
    names: asked,
    cost: asked.reduce((sum, name) => sum + METAMAGIC[name].cost, 0),
    transmuteTo,
    twinned: asked.includes('Twinned Spell')
  };
}

// For the sheet: what each option costs and does.
function metamagicOptions() {
  return METAMAGIC_NAMES.map(name => ({ name, cost: METAMAGIC[name].cost, after: Boolean(METAMAGIC[name].after), text: METAMAGIC[name].text }));
}

module.exports = {
  METAMAGIC,
  METAMAGIC_NAMES,
  METAMAGIC_CHANGE_KEY,
  TRANSMUTED_TYPES,
  metamagicLimit,
  readMetamagic,
  knownMetamagic,
  metamagicFor,
  chooseMetamagic,
  metamagicForCast,
  metamagicOptions,
  metamagicDamageTypes: damageTypes,
  sorcererLevel
};

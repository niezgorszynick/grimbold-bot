const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/tempDatabase');
const rules = require('../rules');

const at = (className, level) => [{ className, subclassName: null, level }];
const scores = values => ability => (values || {})[ability] ?? 10;
const actions = (feats, classes = at('Fighter', 5), values = {}) =>
  Object.fromEntries(rules.featResources(feats, classes, scores(values)).map(entry => [entry.name, entry]));

test('Telekinetic Shove: a Bonus Action with the DC of the ability raised with the feat', () => {
  const values = { int: 18, wis: 12 };
  const shove = actions([{ name: 'Telekinetic', ability: 'wis' }], at('Wizard', 5), values)['Telekinetic Shove'];
  assert.match(shove.text, /^Bonus Action: .*DC 12\)/);
  assert.deepEqual([shove.max, shove.source, shove.feat], [0, 'Telekinetic', true]);
  assert.match(actions([{ name: 'Telekinetic' }], at('Wizard', 5), values)['Telekinetic Shove'].text, /DC 15\)/, 'an old sheet without the ability: the best allowed');
});

test('uses, dice and pools of other feats follow the level and scores', () => {
  const found = actions([{ name: 'Portal Jumper' }, { name: 'Durable', ability: 'con' }, { name: 'Interception' }, { name: 'Boon of Recovery', ability: 'con' }, { name: 'Inspiring Leader', ability: 'cha' }], at('Fighter', 9), { cha: 14 });
  assert.deepEqual([found['Portal Step'].max, found['Portal Step'].recovery], [4, 'long']);
  assert.deepEqual(found['Speedy Recovery'].rolls.map(roll => roll.formula), ['1d10']);
  assert.equal(found.Interception.rolls[0].formula, '1d10+4');
  assert.deepEqual([found['Recover Vitality (d10 pool)'].max, found['Recover Vitality (d10 pool)'].pool], [10, true]);
  assert.match(found['Bolstering Performance'].text, /gain 11 Temporary HP/);
  assert.equal(actions([{ name: 'Aberrant Dragonmark' }])['Aberrant Fortitude'].recovery, 'long');
  const greater = actions([{ name: 'Aberrant Dragonmark' }, { name: 'Greater Aberrant Mark' }])['Aberrant Fortitude'];
  assert.deepEqual([greater.recovery, greater.rolls[0].formula], ['short', '1d6']);
});

test('every entry is a known feat, with its own key and dice that roll', () => {
  const { FEAT_ACTIONS } = require('../rules/featActions');
  const names = Object.keys(FEAT_ACTIONS);
  assert.deepEqual(names.filter(name => !rules.featData(name)), []);
  for (const values of [{}, { str: 6, dex: 6, con: 6, int: 6, wis: 6, cha: 6 }]) {
    const all = rules.featResources([...names, 'Tough', names[0]], [...at('Fighter', 10), ...at('Wizard', 9)], scores(values));
    assert.equal(new Set(all.map(entry => entry.key)).size, all.length, 'no key twice');
    assert.deepEqual(new Set(all.map(entry => entry.source)), new Set(names));
    for (const entry of all) {
      assert.ok(!/undefined|NaN/.test(JSON.stringify(entry)), entry.name);
      assert.match(entry.key, /^feat[A-Za-z]+$/);
      assert.equal(new Set(entry.rolls.map(roll => roll.key)).size, entry.rolls.length, entry.name);
      entry.rolls.forEach(roll => assert.ok(rules.rollFormula(roll.formula).total !== undefined, roll.formula));
    }
  }
});

test('the feats on a sheet are listed with what was chosen, without score improvements', () => {
  const list = rules.characterFeatTexts({
    originFeats: [{ name: 'Magic Initiate', spellList: 'Druid', spellAbility: 'wis' }], fightingStyles: [{ name: 'Defense' }],
    levelHistory: [{ feat: { name: 'Telekinetic', ability: 'int' } }, { feat: { name: 'Ability Score Improvement', increases: { int: 2 } } }]
  });
  assert.deepEqual(list.map(feat => [feat.name, feat.note]), [['Magic Initiate', 'Druid spell list · cast with Wisdom'], ['Defense', ''], ['Telekinetic', '+1 Intelligence']]);
  assert.ok(rules.characterDefenses({ classes: [], species: 'Human', sheetData: {}, feats: [{ name: 'Skulker' }] }).some(item => item.text === 'Blindsight 10 ft.'));
});

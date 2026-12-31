const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');
const { levelLogHtml } = require('../views/levelLog');

const ASI = { className: 'Fighter', improvement: { type: 'asi', increases: { str: 2 } } };

function addFighter(level) {
  const owner = createPlayer();
  const id = db.insertStartingCharacter(owner, rules.buildStartingCharacter({
    name: 'Brakka', species: 'Human', size: 'Medium', className: 'Fighter', subclass: 'Battle Master', fightingStyle: 'Great Weapon Fighting',
    background: 'Soldier', generationMethod: 'Standard Array',
    baseScores: { str: 15, dex: 13, con: 14, int: 12, wis: 10, cha: 8 }, backgroundBonuses: { str: 2, con: 1 },
    versatileFeat: { name: 'Tough' }, speciesSkills: ['Perception'], classSkills: ['Acrobatics', 'Survival'], backgroundTool: 'Dice',
    featureChoices: { 'Battle Master:3:Student of War (Tool)': ["Smith's Tools"], 'Battle Master:3:Student of War (Skill)': ['History'] },
    languages: ['Dwarvish', 'Orc'], classEquipment: 'A', backgroundEquipment: 'A'
  }));
  db.prepare('UPDATE characters SET xp = ?, level = ? WHERE id = ?').run(db.xpForLevel(level), level, id);
  return { id, player_id: owner, is_admin: false };
}
const sheetOf = id => JSON.parse(db.getCharacterById(id).sheet_data);
const styleOf = id => sheetOf(id).fightingStyles.map(style => style.name);
const acOf = id => db.buildCharacterCombat(db.getCharacterById(id), sheetOf(id)).armorClass.value;
const replaced = id => (db.getCharacterLevelLog(id)[0].lines.find(line => line.label === 'Fighting Style replaced') || {}).text;

test('a Fighter level-up can replace the Fighting Style; undoing the level puts it back', () => {
  const who = addFighter(4);
  const option = db.getCharacterLevelUpOptions(who).options.find(item => item.className === 'Fighter');
  assert.equal(option.fightingStyleSwap.current, 'Great Weapon Fighting');
  assert.ok(option.fightingStyleSwap.styles.includes('Defense'));
  assert.ok(!option.fightingStyleSwap.styles.includes('Great Weapon Fighting'));
  const ac = acOf(who.id);
  assert.throws(() => db.levelUpCharacter({ ...who, request: { ...ASI, fightingStyleSwap: 'Great Weapon Fighting' } }), /already have/);
  assert.throws(() => db.levelUpCharacter({ ...who, request: { ...ASI, fightingStyleSwap: 'Tough' } }), /Choose a Fighting Style/);
  assert.throws(() => db.levelUpCharacter({ ...who, request: { className: 'Fighter', improvement: { type: 'feat', name: 'Defense' }, fightingStyleSwap: 'Defense' } }), /already have/);
  db.levelUpCharacter({ ...who, request: { ...ASI, fightingStyleSwap: 'Defense' } });
  assert.deepEqual(styleOf(who.id), ['Defense']);
  assert.equal(acOf(who.id), ac + 1);
  assert.equal(replaced(who.id), 'Great Weapon Fighting → Defense');
  db.updateCharacterProgression(who.id, db.xpForLevel(3));
  assert.deepEqual(styleOf(who.id), ['Great Weapon Fighting']);
});

test('keeping the style leaves it, with no second chance until the next level', () => {
  const who = addFighter(4);
  db.levelUpCharacter({ ...who, request: { ...ASI, fightingStyleSwap: '' } });
  assert.deepEqual(styleOf(who.id), ['Great Weapon Fighting']);
  assert.equal(db.getLateFightingStyleSwap(who.id), null);
  assert.throws(() => db.replaceFightingStyle({ ...who, style: 'Defense' }), /when you gain a Fighter level/);
});

test('a level gained before the choice existed gets it once, on the level history', () => {
  const who = addFighter(4);
  assert.equal(db.getLateFightingStyleSwap(who.id), null, 'nothing before the first level-up');
  db.levelUpCharacter({ ...who, request: ASI });
  const sheet = sheetOf(who.id);
  delete sheet.levelHistory[0].fightingStyleSwap;
  db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(sheet), who.id);
  assert.match(levelLogHtml(who.id), /id="cs_style_swap"/);
  assert.throws(() => db.replaceFightingStyle({ ...who, player_id: createPlayer(), style: 'Defense' }), /Forbidden/);
  db.replaceFightingStyle({ ...who, style: 'Defense' });
  assert.deepEqual(styleOf(who.id), ['Defense']);
  assert.equal(replaced(who.id), 'Great Weapon Fighting → Defense');
  assert.doesNotMatch(levelLogHtml(who.id), /id="cs_style_swap"/);
  assert.throws(() => db.replaceFightingStyle({ ...who, style: 'Archery' }), /when you gain a Fighter level/);
  db.updateCharacterProgression(who.id, db.xpForLevel(3));
  assert.deepEqual(styleOf(who.id), ['Great Weapon Fighting']);
});

test('a style gained by multiclassing into Fighter is replaced on that level\'s record', () => {
  const base = { classes: [{ className: 'Barbarian', subclassName: 'Path of the Berserker', level: 3 }], species: 'Human',
    sheetData: { abilities: { str: 16, dex: 14, con: 14, int: 8, wis: 10, cha: 8 } } };
  const one = rules.applyLevelUp({ ...base, earnedLevel: 5 }, { className: 'Fighter', fightingStyle: 'Dueling' });
  const two = rules.applyLevelUp({ ...base, classes: one.classes, sheetData: one.sheetData, earnedLevel: 5 }, { className: 'Fighter', fightingStyleSwap: 'Defense' });
  assert.deepEqual(rules.collectCharacterFeats(two.sheetData).map(feat => feat.name), ['Defense']);
  const back = rules.revertLastLevel({ ...base, classes: two.classes, sheetData: two.sheetData });
  assert.deepEqual(rules.collectCharacterFeats(back.sheetData).map(feat => feat.name), ['Dueling']);
});

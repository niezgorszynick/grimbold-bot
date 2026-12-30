const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');
const threads = require('../characterThreads');
const { sendLevelNotes } = require('../levelUpNotes');

const wizard = name => rules.buildStartingCharacter({
  name, species: 'Elf', size: 'Medium', speciesOption: 'High Elf', className: 'Wizard', subclass: 'Evoker',
  background: 'Sage', generationMethod: 'Standard Array',
  baseScores: { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 }, backgroundBonuses: { int: 2, con: 1 },
  speciesSkills: ['Perception'], classSkills: ['Investigation', 'Medicine'], speciesSpellAbility: 'int',
  originFeatChoices: { spellAbility: 'int' }, languages: ['Draconic', 'Dwarvish'], classEquipment: 'A', backgroundEquipment: 'A',
  featureChoices: { 'Wizard:2:Scholar': ['Investigation'] }
});

function addWizard(xpLevel, name = 'Mira') {
  const owner = createPlayer();
  const id = db.insertStartingCharacter(owner, wizard(name));
  db.prepare('UPDATE characters SET xp = ?, level = ? WHERE id = ?').run(db.xpForLevel(xpLevel), xpLevel, id);
  return { id, player_id: owner, is_admin: false };
}
const ASI = { className: 'Wizard', improvement: { type: 'asi', increases: { int: 2 } } };
const choose = (who, request) => db.chooseCharacterSpells({ ...who, source: 'Wizard', request });
// As the vitals route does it.
function longRest(who) {
  const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(who.id);
  const sheet = JSON.parse(character.sheet_data);
  const { spellcasting } = db.spellEffectsOfVitals(character, sheet, 'longRest', {}, { events: [] });
  db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify({ ...sheet, spellcasting }), who.id);
}
const lineOf = (entry, label) => (entry.lines.find(line => line.label === label) || {}).text;
const live = id => db.getCharacterLevelLog(id).filter(entry => !entry.undone);
const START = { cantrips: ['Fire Bolt', 'Light', 'Mage Hand'], addToSpellbook: ['Magic Missile', 'Shield', 'Sleep', 'Detect Magic', 'Burning Hands', 'Thunderwave', 'Mage Armor', 'Misty Step', 'Web', 'Scorching Ray'] };

test('a level-up is written down: HP, ability scores, slots, features', () => {
  const who = addWizard(4);
  db.levelUpCharacter({ ...who, request: ASI });
  const [entry] = db.getCharacterLevelLog(who.id);
  assert.equal(entry.level, 4);
  assert.equal(entry.className, 'Wizard');
  assert.match(lineOf(entry, 'Max HP'), /^\d+ → \d+ \(\+\d+\), Hit Dice 4d6$/);
  assert.equal(lineOf(entry, 'Ability Score Improvement'), 'Intelligence 17 → 19');
  assert.equal(lineOf(entry, 'Spell slots'), 'level 2: 2 → 3');
  assert.equal(lineOf(entry, 'Proficiency Bonus'), undefined);
  assert.equal(lineOf(entry, 'New spells'), undefined);
  assert.equal(lineOf(entry, 'New features'), undefined, 'the improvement has its own line');
});

test('spells picked afterwards join the level; swaps are shown and undone picks leave nothing', () => {
  const who = addWizard(4);
  choose(who, START);
  assert.equal(db.getCharacterLevelLog(who.id).length, 0, 'spells before the first level-up belong to no level');
  choose(who, { prepared: ['Magic Missile', 'Shield', 'Sleep'] });
  db.levelUpCharacter({ ...who, request: ASI });
  choose(who, { cantrips: [...START.cantrips, 'Minor Illusion'], addToSpellbook: ['Invisibility', 'Detect Thoughts'] });
  longRest(who);
  choose(who, { prepared: ['Magic Missile', 'Shield', 'Web'] });
  let [entry] = live(who.id);
  assert.equal(lineOf(entry, 'New cantrips'), 'Minor Illusion');
  assert.equal(lineOf(entry, 'Added to the spellbook'), 'Invisibility, Detect Thoughts');
  assert.equal(lineOf(entry, 'New spells'), 'Web');
  assert.equal(lineOf(entry, 'Swapped-out spells'), 'Sleep');
  choose(who, { prepared: ['Magic Missile', 'Shield', 'Sleep'] });
  [entry] = live(who.id);
  assert.equal(lineOf(entry, 'New spells'), undefined);
  assert.equal(lineOf(entry, 'Swapped-out spells'), undefined);
});

test('after a Long Rest with everything picked, the spells of the day are no part of the level', () => {
  const who = addWizard(4);
  const book = START.addToSpellbook.filter(name => name !== 'Detect Magic' && name !== 'Misty Step'); // always prepared (High Elf)
  choose(who, START);
  choose(who, { prepared: book.slice(0, 6) });
  db.levelUpCharacter({ ...who, request: ASI });
  choose(who, { cantrips: [...START.cantrips, 'Minor Illusion'] });
  longRest(who); // one spell still to prepare: the level stays open
  choose(who, { prepared: book.slice(0, 7) });
  longRest(who); // everything picked: settled
  choose(who, { prepared: book.slice(1, 8) });
  choose(who, { addToSpellbook: ['Invisibility'] });
  const [entry] = live(who.id);
  assert.equal(lineOf(entry, 'New spells'), book[6]);
  assert.equal(lineOf(entry, 'Swapped-out spells'), undefined);
  assert.equal(lineOf(entry, 'Added to the spellbook'), 'Invisibility', 'free spellbook spells always count');
});

test('levels taken back stay in the history, marked; older levels come from the sheet', () => {
  const who = addWizard(5);
  db.levelUpCharacter({ ...who, request: ASI });
  db.levelUpCharacter({ ...who, request: { className: 'Wizard' } });
  assert.equal(lineOf(live(who.id)[0], 'Proficiency Bonus'), '+2 → +3');
  db.prepare('DELETE FROM character_level_log WHERE character_id = ? AND level = 4').run(who.id);
  const old = live(who.id)[1];
  assert.equal(old.at, null);
  assert.equal(lineOf(old, 'Ability Score Improvement'), 'Intelligence +2');
  db.updateCharacterProgression(who.id, db.xpForLevel(4));
  const undone = db.getCharacterLevelLog(who.id).find(entry => entry.undone);
  assert.equal(undone.level, 5);
  assert.equal(undone.undone.reason, 'XP lowered');
  db.deleteCharacter(who.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM character_level_log WHERE character_id = ?').get(who.id).n, 0);
});

test('Grimbold posts one note per level and edits it as spells are picked', async t => {
  db.prepare('UPDATE character_level_log SET note_dirty = 0').run();
  const sent = [];
  const edited = [];
  const thread = {
    id: '900', name: 'Mira', isThread: () => true, guild: null,
    send: async body => { sent.push(body); return { id: '901' }; },
    messages: { edit: async (id, body) => { edited.push([id, body]); } }
  };
  const who = addWizard(4, 'Mira <Quill>');
  db.prepare('UPDATE characters SET discord_thread_id = ? WHERE id = ?').run('900', who.id);
  choose(who, START);
  threads.setCharacterThreadsClient(null);
  db.levelUpCharacter({ ...who, request: ASI });
  await sendLevelNotes();
  assert.equal(db.pendingLevelNotes().length, 1, 'waits while Discord is away');

  threads.setCharacterThreadsClient({ channels: { fetch: async () => thread } });
  t.after(() => threads.setCharacterThreadsClient(null));
  await Promise.all([sendLevelNotes(), sendLevelNotes()]);
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /reached level 4/);
  assert.match(JSON.stringify(sent[0]), /- \*\*Max HP:\*\* /);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });

  choose(who, { cantrips: [...START.cantrips, 'Minor Illusion'] });
  await sendLevelNotes();
  assert.equal(edited.length, 0, 'waits until the picks stop');
  await sendLevelNotes({ quietSeconds: 0 });
  assert.equal(sent.length, 1);
  assert.equal(edited[0][0], '901');
  assert.match(JSON.stringify(edited[0][1]), /Minor Illusion/);

  db.undoLevelLog(who.id, 3, 'XP lowered');
  await sendLevelNotes({ quietSeconds: 0 });
  assert.match(JSON.stringify(edited[1][1]), /Level taken back \(XP lowered\).*- ~~\*\*Max HP:/);
  assert.equal(db.pendingLevelNotes({ quietSeconds: 0 }).length, 0);
});

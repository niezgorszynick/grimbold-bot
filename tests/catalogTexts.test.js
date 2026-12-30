const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./helpers/tempDatabase');
const { CATALOG_TEXT_FIXES, fixCatalogTexts } = require('../db/catalogTextFixes');
const rules = require('../rules');
const { checkDescriptions, completeTexts } = require('../scripts/check-catalog');

const ACID = 'When you take the Attack action, you can replace one of your attacks with throwing this vial at a creature or object within 20 feet. The target must succeed on a Dexterity saving throw or take 2d6 Acid damage.';
const REFUSAL = "I'm still learning and can't help with that. Do you need help with anything else?";

function addCatalog(name, description) {
  db.prepare("INSERT INTO catalog (name, category, tier, base_price_cp, description) VALUES (?, 'Adventuring Gear', 'common', 100, ?)").run(name, description);
}
const textOf = (table, name) => db.prepare(`SELECT description FROM ${table} WHERE name = ?`).get(name).description;

test("wrong catalog texts are corrected on the catalog and the shelf; Acid's own and a DM's edit stay", () => {
  addCatalog('Acid (vial)', ACID);
  addCatalog('Rod', ACID);
  addCatalog('Caltrops', REFUSAL);
  addCatalog('Bell', 'A little brass bell, written by a DM.');
  db.addItem({ name: 'Rod', category: 'Adventuring Gear', price: 1000, stock: 1, description: ACID });

  assert.equal(fixCatalogTexts(db), 3);
  assert.match(textOf('catalog', 'Rod'), /Arcane Focus/);
  assert.match(textOf('items', 'Rod'), /Arcane Focus/);
  assert.match(textOf('catalog', 'Caltrops'), /DC 15/);
  assert.equal(textOf('catalog', 'Acid (vial)'), ACID);
  assert.equal(textOf('catalog', 'Bell'), 'A little brass bell, written by a DM.');
  assert.equal(fixCatalogTexts(db), 0, 'a second run changes nothing');
});

test('the check finds shared texts and chatbot replies, and the corrected texts pass it', () => {
  const found = checkDescriptions([
    { name: 'Acid (vial)', description: ACID },
    { name: 'Rod', description: ACID },
    { name: 'Caltrops', description: REFUSAL },
    { name: 'Tent', description: 'A Tent sleeps two.' }
  ]);
  assert.deepEqual(found.map(item => item.name).sort(), ['Acid (vial)', 'Caltrops', 'Rod']);
  assert.deepEqual(checkDescriptions(CATALOG_TEXT_FIXES), []);
});

const hasItems = Boolean(rules.matchMagicItem('Dagger of Venom'));
test('magic items cut to their first paragraph get the whole rules text; other texts stay', { skip: !hasItems && 'rules/content/magic_items.md is not here' }, () => {
  const full = rules.matchMagicItem('Dagger of Venom').item.description.trim();
  addCatalog('Dagger of Venom', full.split(/\n\s*\n/)[0]);
  addCatalog('Dragon Slayer', "A DM's own words.");
  assert.match(checkDescriptions([{ name: 'Dagger of Venom', description: full.split(/\n\s*\n/)[0] }])[0].reason, /cut short/);
  assert.deepEqual(completeTexts(db), ['Dagger of Venom']);
  assert.equal(textOf('catalog', 'Dagger of Venom'), full);
  assert.equal(textOf('catalog', 'Dragon Slayer'), "A DM's own words.");
  assert.deepEqual(completeTexts(db), []);
});

// scripts/check-catalog.js — Read-only report of Master Catalog and shelf items
// whose description doesn't seem to belong to them.
//
// Finds chatbot replies, one text on several items, and magic items or spell
// scrolls unlike their rules text (needs rules/content/). A wrong text of its
// own on a single mundane item isn't caught.
//
// Usage: node scripts/check-catalog.js path/to/data.sqlite
// Opens the database read-only and changes nothing. Correct what it finds in
// the Master Catalog tab (the shelf and the character sheets follow).

const path = require('path');
const Database = require('better-sqlite3');
const rules = require('../rules');

// Below this share of words in common with the rules text, it is another text.
const MIN_OVERLAP = 0.3;

const words = text => new Set((String(text || '').toLowerCase().match(/[a-z]{4,}|\d+d\d+/g) || []));

// The rules text an item should resemble, or null when the rules don't know it.
function rulesText(name) {
  const scroll = name.match(/^Spell Scroll \([^:]+:\s*(.+)\)$/i) || name.match(/^Scroll of (.+)$/i);
  const spell = scroll && rules.findSpell(scroll[1].trim());
  if (spell) return `${spell.name} ${spell.description} spell scroll level cantrip cast casting anyone class list once from this`;
  const match = rules.matchMagicItem(name);
  return match ? `${match.item.name} ${match.item.description}` : null;
}

// rows: [{ name, description }]. Returns [{ name, reason, description }].
function checkDescriptions(rows) {
  const found = [];
  const byText = new Map();
  for (const row of rows) {
    const text = String(row.description || '').trim();
    const report = reason => found.push({ name: row.name, reason, description: text });
    if (!text) { report('no description'); continue; }
    if (/still learning|can't help with|as an ai\b|language model/i.test(text)) { report("a chatbot's reply, not a description"); continue; }
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    byText.set(key, [...(byText.get(key) || []), row]);
    const expected = rulesText(row.name);
    if (expected) {
      const known = words(expected);
      const own = [...words(text)];
      const share = own.length ? own.filter(word => known.has(word)).length / own.length : 1;
      if (share < MIN_OVERLAP) report(`only ${Math.round(share * 100)}% of its words are in the rules text`);
    }
  }
  for (const group of byText.values()) {
    // Variants of one magic item (+1/+2/+3) may share its text.
    const kinds = new Set(group.map(row => { const match = rules.matchMagicItem(row.name); return match ? match.item.name : row.name; }));
    if (kinds.size > 1) group.forEach(row => found.push({ name: row.name, reason: `same text as ${group.filter(other => other !== row).slice(0, 3).map(other => other.name).join(', ')}`, description: String(row.description) }));
  }
  return found;
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/check-catalog.js path/to/data.sqlite');
    process.exit(1);
  }
  const db = new Database(path.resolve(file), { readonly: true, fileMustExist: true });
  for (const [table, label] of [['catalog', 'Master Catalog'], ['items', 'Shop shelf']]) {
    const rows = db.prepare(`SELECT name, description FROM ${table} ORDER BY name COLLATE NOCASE`).all();
    const found = checkDescriptions(rows);
    console.log(`\n${label}: ${rows.length} items, ${found.length} to look at`);
    for (const item of found) console.log(`- ${item.name}: ${item.reason}\n    ${item.description.replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  db.close();
}

if (require.main === module) main();

module.exports = { checkDescriptions };

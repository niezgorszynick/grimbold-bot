// scripts/check-catalog.js — Report of Master Catalog and shelf items
// whose description doesn't seem to belong to them.
//
// Finds chatbot replies, one text on several items, spell scrolls of another
// school, and magic items unlike their rules text or cut short (needs
// rules/content/). A wrong text of its own on a single mundane item isn't caught.
//
// Usage: node scripts/check-catalog.js path/to/data.sqlite [--fix]
// Changes nothing without --fix. With it, magic items whose text is only the
// beginning of their rules text get all of it, on the catalog and the shelf;
// anything else is corrected by hand in the Master Catalog tab.

const path = require('path');
const Database = require('better-sqlite3');
const rules = require('../rules');

// Below this share of words in common with the rules text, it is another text.
const MIN_OVERLAP = 0.3;

const words = text => new Set((String(text || '').toLowerCase().match(/[a-z]{4,}|\d+d\d+/g) || []));

// Rules entries that cover many items in general words: nothing to compare.
const GENERIC = ['Weapon', 'Armor', 'Shield', 'Potions of Healing'];

// The rules text of a magic item, or null when the rules don't know it.
function rulesText(name) {
  const match = rules.matchMagicItem(name);
  if (!match || GENERIC.includes(match.item.name)) return null;
  return rules.variantDescription(match.item.description, match.variant && match.variant.name).trim();
}

// The spell a scroll holds, or null.
function scrollSpell(name) {
  const scroll = name.match(/^Spell Scroll \([^:]+:\s*(.+)\)$/i);
  return scroll ? rules.findSpell(scroll[1].trim()) || null : null;
}

// The whole rules text when the description is only the beginning of it, else null.
function completeText({ name, description }) {
  const plain = text => String(text || '').replace(/[*_\s]+/g, ' ').trim();
  const full = rulesText(name);
  const own = plain(description);
  return full && own && plain(full).length > own.length && plain(full).startsWith(own) ? full : null;
}

// Fills in the cut texts of both tables. Returns the names changed.
function completeTexts(db) {
  const changed = new Set();
  db.transaction(() => {
    for (const table of ['catalog', 'items']) {
      const update = db.prepare(`UPDATE ${table} SET description = ? WHERE id = ?`);
      for (const row of db.prepare(`SELECT id, name, description FROM ${table}`).all()) {
        const full = completeText(row);
        if (!full) continue;
        update.run(full, row.id);
        changed.add(row.name);
      }
    }
  })();
  return [...changed];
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
    if (completeText(row)) { report('cut short: only the beginning of its rules text (--fix completes it)'); continue; }
    const spell = scrollSpell(row.name);
    if (spell && spell.school && !text.toLowerCase().includes(spell.school.toLowerCase())) report(`${spell.name} is ${spell.school}, which the text doesn't say`);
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
  const fix = process.argv.includes('--fix');
  const file = process.argv.slice(2).find(arg => arg !== '--fix');
  if (!file) {
    console.error('Usage: node scripts/check-catalog.js path/to/data.sqlite [--fix]');
    process.exit(1);
  }
  const db = new Database(path.resolve(file), { readonly: !fix, fileMustExist: true });
  if (fix) {
    const changed = completeTexts(db);
    console.log(`Completed ${changed.length} texts${changed.length ? `: ${changed.join(', ')}` : ''}`);
  }
  for (const [table, label] of [['catalog', 'Master Catalog'], ['items', 'Shop shelf']]) {
    const rows = db.prepare(`SELECT name, description FROM ${table} ORDER BY name COLLATE NOCASE`).all();
    const found = checkDescriptions(rows);
    console.log(`\n${label}: ${rows.length} items, ${found.length} to look at`);
    for (const item of found) console.log(`- ${item.name}: ${item.reason}\n    ${item.description.replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  db.close();
}

if (require.main === module) main();

module.exports = { checkDescriptions, completeText, completeTexts };

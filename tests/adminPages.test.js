// Renders every admin panel page and checks that each inline <script> parses.
// Those scripts sit inside server-side template literals, where a single
// backslash (e.g. '\n') silently turns into something else and breaks the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');
const renderAdminPage = require('../views/adminPage');

function inlineScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]);
}

function assertScriptsParse(html, label) {
  const scripts = inlineScripts(html);
  scripts.forEach((code, index) => {
    assert.doesNotThrow(() => new vm.Script(code), `${label}: inline script ${index + 1} has a syntax error`);
  });
  return scripts.length;
}

const player = createPlayer();
const character = rules.buildStartingCharacter({
  name: 'Kael', species: 'Human', size: 'Medium', className: 'Fighter', subclass: 'Champion', fightingStyle: 'Great Weapon Fighting',
  background: 'Soldier', generationMethod: 'Standard Array',
  baseScores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, backgroundBonuses: { str: 2, con: 1 },
  versatileFeat: { name: 'Alert' }, speciesSkills: ['Insight'], classSkills: ['Perception', 'Survival'],
  backgroundTool: 'Dice', languages: ['Dwarvish', 'Orc'], classEquipment: 'A', backgroundEquipment: 'A'
});
const characterId = db.insertStartingCharacter(player, character);
db.prepare(`INSERT INTO catalog (name, category, base_price_cp, description, min_stock, max_stock)
  VALUES ('Odd </script> Item', 'Gear', 100, 'Has a \\ backslash and a </script> tag.', 1, 1)`).run();

const users = {
  admin: { id: 0, discord_tag: 'admin', role: 'admin' },
  player: { id: player, discord_tag: 'tester', role: 'player' }
};
const tabs = ['items', 'catalog', 'restock', 'sales', 'rolls', 'players', 'adventures', 'sessions', 'npcs', 'monsters', 'analytics', 'auctions', 'character-sheet', 'chronicles', 'changelog'];

for (const [role, user] of Object.entries(users)) {
  test(`every admin tab renders with valid inline scripts (${role})`, () => {
    for (const tab of tabs) {
      const html = renderAdminPage({ session: { user }, query: { tab } });
      assertScriptsParse(html, `${role} ${tab}`);
    }
  });
}

test('the character sheet editor and creator scripts parse', () => {
  for (const user of [users.admin, users.player]) {
    const html = renderAdminPage({ session: { user }, query: { tab: 'character-sheet', edit_char: String(characterId) } });
    assert.match(html, /id="cs_name"/, 'the editor is on the page');
    assert.match(html, /id="open-character-reset"/, 'the owner and admins can reset the character');
    assert.match(html, new RegExp(`data-rebuild-id="${characterId}"`));
    assert.ok(assertScriptsParse(html, `${user.role} sheet editor`) > 0);
  }
  const list = renderAdminPage({ session: { user: users.player }, query: { tab: 'character-sheet' } });
  assert.match(list, /id="open-character-creator"/);
  assertScriptsParse(list, 'character list');
});

test('DM settings on the sheet: the level override box shows whether the level was set by hand', () => {
  const overrideBox = () => {
    // The DM settings card at the foot of the character sheet (admins).
    const html = renderAdminPage({ session: { user: users.admin }, query: { tab: 'character-sheet', edit_char: String(characterId) } });
    assertScriptsParse(html, 'character sheet with DM settings');
    return html.match(/<input type="checkbox" id="overrideLvlCheck"[^>]*>/)[0];
  };
  const { xp } = db.getCharacterById(characterId);
  db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(db.calculateLevelFromXp(xp), characterId);
  assert.doesNotMatch(overrideBox(), /checked/, 'level from XP: unticked');
  db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(db.calculateLevelFromXp(xp) + 1, characterId);
  assert.match(overrideBox(), /checked/, 'level set by hand: ticked, so unticking restores the XP level');
  db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(db.calculateLevelFromXp(xp), characterId);
});

test('browser scripts in public/ parse', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.js'))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(dir, file), 'utf8')), file);
  }
});

test('the shop has one filter bar; every row says its category, rarity and price', () => {
  const shelve = db.prepare("INSERT INTO items (name, category, price, stock, description, is_active, source, rarity) VALUES (?, ?, ?, 1, '', 1, ?, ?)");
  shelve.run('Potion of Testing', 'Potion', 5000, 'magic', 'Common');
  shelve.run('Plain Bucket', 'Adventuring Gear', 5, 'mundane', '');
  const html = renderAdminPage({ session: { user: users.player }, query: { tab: 'items' } });
  assert.equal(html.match(/id="shop-filter"/g).length, 1);
  assert.match(html, /<option value="Potion">Potion \(1\)<\/option>/);
  assert.match(html, /data-search="potion of testing potion [^"]*" data-category="Potion" data-rarity="Common" data-price="5000"/);
  assert.match(html, /data-search="plain bucket adventuring gear [^"]*" data-category="Adventuring Gear" data-rarity="" data-price="5"/);
});

test('every button that opens a window has its window, and every field in one has a label', () => {
  let windows = 0;
  for (const [role, user] of Object.entries(users)) {
    for (const tab of [...tabs, 'tokens', 'battle-maps']) {
      const html = renderAdminPage({ session: { user }, query: { tab } });
      for (const [, id] of html.matchAll(/data-open-dialog="([^"]+)"/g)) assert.ok(html.includes(`<dialog id="${id}"`), `${role} ${tab}: ${id}`);
      for (const [dialog, id] of html.matchAll(/<dialog id="([^"]+)"[\s\S]*?<\/dialog>/g)) {
        windows += 1;
        for (const [, field] of dialog.matchAll(/<label for="([^"]+)"/g)) assert.ok(dialog.includes(`id="${field}"`), `${role} ${tab} ${id}: the label for ${field}`);
      }
    }
  }
  assert.ok(windows > 10);
  const roster = renderAdminPage({ session: { user: users.player }, query: { tab: 'players' } });
  assert.doesNotMatch(roster, /data-open-dialog|\/admin\/players\/delete/, 'players get none of the DM windows');
});

test('the NPC page: everyone can search and sort, only DMs get availability, status and owner', () => {
  db.saveNpc({ name: 'Filter Freya', affiliation: 'Harpers', plans: 'free', status: 'dead' });
  db.saveNpc({ name: 'Filter Rurik', plans: 'reserved' });
  const page = user => renderAdminPage({ session: { user }, query: { tab: 'npcs' } });
  const forDm = page(users.admin);
  assert.match(forDm, /data-npc-filter="plans"/);
  assert.match(forDm, /data-name="Filter Freya"[^>]*data-plans="free" data-status="dead"/);
  const forPlayer = page(users.player);
  assert.match(forPlayer, /data-npc-filter="sort"/);
  assert.match(forPlayer, /data-name="Filter Freya"/);
  assert.doesNotMatch(forPlayer, /data-npc-filter="(plans|status|owner)"|data-(plans|status|owner|owner-id)="|Sort: availability/);
});

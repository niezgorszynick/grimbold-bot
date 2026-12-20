const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { db, createPlayer } = require('./helpers/tempDatabase');
const renderAdminPage = require('../views/adminPage');

const root = { id: 0, discord_tag: 'Root DM', role: 'admin' };
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'xmas-sprites.json'), 'utf8'));

function addCharacter(playerId, name, status = 'alive') {
  return Number(db.prepare("INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status) VALUES (?, ?, 'Elf', 'Rogue', '', 3, 0, ?)").run(playerId, name, status).lastInsertRowid);
}

test('the sprite sheet has one 32 px sprite for each character in the manifest', () => {
  const png = fs.readFileSync(path.join(__dirname, '..', 'public', 'xmas-sprites.png'));
  assert.equal(png.readUInt32BE(16), manifest.size * manifest.sprites.length, 'width');
  assert.equal(png.readUInt32BE(20), manifest.size, 'height');
  assert.deepEqual(manifest.sprites.map(entry => entry.index), manifest.sprites.map((_, index) => index));
  for (const left of ['Santa Claus', 'Tajemnicza Postać', 'Goliath', 'Steph Grast', 'Mavron Rogaty Kruk']) {
    assert.ok(!manifest.sprites.some(entry => entry.name === left), `${left} is not on the banner`);
  }
});

test('the banner matches names loosely and leaves out the dead', () => {
  const player = createPlayer();
  const quor = addCharacter(player, 'Quor');
  const shin = addCharacter(player, 'Shi\'nnitra  Vae\'Lhar');
  addCharacter(player, 'Lor', 'dead');
  const list = db.getXmasBannerCharacters();
  assert.equal(list.find(entry => entry.name === 'Quor').id, quor);
  assert.equal(list.find(entry => entry.id === shin).sprite, manifest.sprites.find(entry => entry.name.startsWith('Shi')).index);
  assert.ok(!list.some(entry => entry.name === 'Lor'), 'a dead character is left out');
  assert.equal(list.find(entry => entry.name === 'Viera Thorn').id, null, 'no such character: shown without a link');
  assert.equal(list.length, manifest.sprites.length - 1);
});

test('the Root DM turns the banner on in Settings; DMs get links, players only names', () => {
  const page = (user, tab, query = {}) => renderAdminPage({ session: { user }, query: { tab, ...query } });
  const player = createPlayer();
  const playerTag = db.prepare('SELECT discord_tag FROM players WHERE id = ?').get(player).discord_tag;
  const playerUser = { id: player, discord_tag: playerTag, role: 'player' };
  addCharacter(player, 'Anya Drossel');

  assert.equal(db.isXmasBannerOn(), false);
  assert.match(page(root, 'settings'), /id="xmas_banner"[\s\S]*name="on" value="1"[\s\S]*Turn on/);
  assert.doesNotMatch(page(root, 'character-sheet'), /xmas-banner\.js/);

  db.setXmasBannerOn(true);
  assert.match(page(root, 'settings'), /name="on" value="0"[\s\S]*Turn off/);
  const dmPage = page(root, 'character-sheet');
  assert.match(dmPage, /class="card xmas-banner"/);
  assert.match(dmPage, /edit_char=\d+/);
  assert.match(dmPage, /&quot;href&quot;:&quot;\/admin\?tab=character-sheet&amp;edit_char=/);

  const playerPage = page(playerUser, 'character-sheet');
  assert.match(playerPage, /class="card xmas-banner"/);
  assert.doesNotMatch(playerPage, /&quot;href&quot;:&quot;\//, 'players do not get links to sheets');

  assert.doesNotMatch(page(root, 'character-sheet', { edit_char: '1' }), /class="card xmas-banner"/, 'not over an open sheet');

  db.setXmasBannerOn(false);
  assert.doesNotMatch(page(root, 'character-sheet'), /class="card xmas-banner"/);
});

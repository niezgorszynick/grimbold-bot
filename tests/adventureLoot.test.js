// Loot when an adventure finishes: gold and items for the party, and the DM's
// share of the gold (one party member's base amount) to their characters or bank.
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');

const userOf = (playerId, role = 'admin') => ({ id: playerId, role });
const root = { id: 0, role: 'admin' };
function addCharacter(playerId, name, { status = 'alive', gold = 0 } = {}) {
  return Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, ?, 'Human', 'Fighter', 'Champion', 3, 0, ?, ?, '{}')
  `).run(playerId, name, status, gold).lastInsertRowid);
}
const goldOf = id => db.getCharacterById(id).gold_cp;
const bankOf = id => db.prepare('SELECT dm_gold_cp FROM players WHERE id = ?').get(id).dm_gold_cp;
const sheetOf = id => JSON.parse(db.getCharacterById(id).sheet_data || '{}');

function setUp() {
  const dm = createPlayer('admin');
  const ola = createPlayer();
  const kael = addCharacter(ola, 'Kael', { gold: 500 });
  const mira = addCharacter(ola, 'Mira');
  const hero = addCharacter(dm, 'DM Hero', { gold: 100 });
  const rogue = addCharacter(dm, 'DM Rogue');
  const adventureId = db.startAdventure({ title: 'Wolves', dmPlayerId: dm });
  const asDm = { adventureId, user: userOf(dm) };
  db.setPartyMember({ ...asDm, characterId: kael, inParty: true });
  db.setPartyMember({ ...asDm, characterId: mira, inParty: true });
  return { dm, kael, mira, hero, rogue, adventureId, asDm };
}

test('gold for the party, the DM share split and the rest banked', () => {
  const { dm, kael, mira, hero, rogue, adventureId, asDm } = setUp();
  const result = db.finishAdventure({
    ...asDm, xp: 2,
    loot: { gold: { each: 5000, characters: { [mira]: 7550 } }, dmGold: [{ characterId: hero, cp: 2000 }, { characterId: rogue, cp: 1000 }] }
  });
  assert.deepEqual([goldOf(kael), goldOf(mira)], [5500, 7550], 'the base amount, or their own');
  assert.deepEqual([goldOf(hero), goldOf(rogue)], [2100, 1000]);
  assert.equal(bankOf(dm), 2000, 'the DM share is the base amount (50 gp): 30 given, 20 banked');
  assert.deepEqual(result.loot.dmGold, { share: 5000, given: 3000, banked: 2000 });
  assert.equal(result.loot.goldChanges.length, 4);
  assert.equal(result.loot.goldChanges[0].reason, 'Adventure: Wolves');
  const adventure = db.getAdventureById(adventureId);
  assert.deepEqual([adventure.loot_gold_cp, adventure.dm_gold_cp], [5000, 5000]);
  assert.deepEqual(db.prepare('SELECT gold_cp FROM adventure_rewards WHERE adventure_id = ? ORDER BY character_id').all(adventureId).map(row => row.gold_cp), [5000, 7550]);

  // Gold is final: editing or deleting the adventure leaves purses and the bank alone.
  db.updateAdventure({ adventure_id: adventureId, title: 'Wolves', description: '', xp_awarded: 1, dm_player_id: dm, dm_character_id: null, character_ids: [kael, mira], user: root });
  db.deleteAdventure({ adventureId, user: root });
  assert.deepEqual([goldOf(kael), goldOf(mira), goldOf(hero), bankOf(dm)], [5500, 7550, 2100, 2000]);
});

test('the DM share has limits: own characters, not the party, not more than one share', () => {
  const { kael, hero, asDm } = setUp();
  const other = addCharacter(createPlayer(), 'Stranger');
  const finish = loot => db.finishAdventure({ ...asDm, xp: 1, loot });
  assert.throws(() => finish({ gold: { each: 1000 }, dmGold: [{ characterId: hero, cp: 1001 }] }), /share is 10 gp/);
  assert.throws(() => finish({ gold: { each: 1000 }, dmGold: [{ characterId: other, cp: 100 }] }), /DM's own characters/);
  assert.throws(() => finish({ gold: { each: -1 } }), /whole amount/);
  assert.throws(() => finish({ gold: { each: 100, characters: { [other]: 5 } } }), /characters in the party/);
  assert.throws(() => finish({ items: [{ characterId: other, kind: 'custom', name: 'Rock' }] }), /characters in the party/);
  // Nothing was given by the failed tries.
  assert.equal(goldOf(kael), 500);
  assert.equal(db.getAdventureById(asDm.adventureId).status, 'active');

  // The DM's own character in the party can't take the DM share.
  db.setPartyMember({ ...asDm, characterId: hero, inParty: true });
  assert.throws(() => finish({ gold: { each: 1000 }, dmGold: [{ characterId: hero, cp: 100 }] }), /character in the party/);
});

test('no loot is fine, and a DM without a panel account gets no share', () => {
  const { dm, kael, asDm } = setUp();
  db.finishAdventure({ ...asDm, xp: 1 });
  assert.equal(goldOf(kael), 500);
  assert.equal(bankOf(dm), 0);

  const ola = createPlayer();
  const lone = addCharacter(ola, 'Lone');
  const adventureId = db.startAdventure({ title: 'Unknown DM', dmPlayerId: null });
  db.setPartyMember({ adventureId, user: root, characterId: lone, inParty: true });
  const result = db.finishAdventure({ adventureId, user: root, xp: 1, loot: { gold: { each: 300 } } });
  assert.equal(goldOf(lone), 300);
  assert.deepEqual(result.loot.dmGold, { share: 0, given: 0, banked: 0 });
});

test('items: catalog, magic and custom, each logged as adventure loot', () => {
  const { kael, mira, asDm } = setUp();
  const catalogId = Number(db.prepare(`INSERT INTO catalog (name, category, tier, base_price_cp, description) VALUES ('Rope', 'Gear', 'common', 100, '')`).run().lastInsertRowid);
  const result = db.finishAdventure({
    ...asDm, xp: 1,
    loot: { items: [
      { characterId: kael, kind: 'catalog', catalogId, quantity: 2 },
      { characterId: mira, kind: 'magic', name: 'Potion of Healing', quantity: 3 },
      { characterId: mira, kind: 'custom', name: 'Wolf pelt', description: 'Grey and thick.' }
    ] }
  });
  const kaelRope = sheetOf(kael).inventory.find(row => row.name === 'Rope');
  assert.equal(kaelRope.quantity, 2);
  assert.equal(kaelRope.addedBy, 'dm', 'loot from the catalog can be sold back');
  const potion = sheetOf(mira).magicItems.find(entry => entry.name === 'Potions of Healing');
  assert.deepEqual([potion.quantity, potion.source], [3, 'loot']);
  assert.ok(sheetOf(mira).inventory.some(row => row.name === 'Wolf pelt' && row.description === 'Grey and thick.'));
  assert.deepEqual(result.loot.gifts.map(gift => [gift.item, gift.kind, gift.from.name, gift.to.name]), [
    ['Rope', 'loot', 'Wolves', 'Kael'], ['Potion of Healing', 'loot', 'Wolves', 'Mira'], ['Wolf pelt', 'loot', 'Wolves', 'Mira']
  ]);
});

test('a bad item stops the whole finish', () => {
  const { kael, asDm } = setUp();
  assert.throws(() => db.finishAdventure({
    ...asDm, xp: 1, loot: { gold: { each: 100 }, items: [{ characterId: kael, kind: 'magic', name: 'Sword of Nothing at All' }] }
  }), /Unknown magic item/);
  assert.equal(goldOf(kael), 500);
  assert.equal(db.getAdventureById(asDm.adventureId).status, 'active');
});

test('the DM gold bank: handed out to the DM own characters, by the DM or the Root DM', () => {
  const { dm, hero, kael, asDm } = setUp();
  db.finishAdventure({ ...asDm, xp: 1, loot: { gold: { each: 4000 } } });
  assert.equal(bankOf(dm), 4000);
  const other = createPlayer('admin');
  assert.throws(() => db.spendDmGold({ playerId: dm, characterId: hero, cp: 100, user: userOf(other) }), /Forbidden/);
  assert.throws(() => db.spendDmGold({ playerId: dm, characterId: kael, cp: 100, user: userOf(dm) }), /DM's own characters/);
  assert.throws(() => db.spendDmGold({ playerId: dm, characterId: hero, cp: 4001, user: userOf(dm) }), /holds only 40 gp/);

  const { change, bank } = db.spendDmGold({ playerId: dm, characterId: hero, cp: 1500, user: userOf(dm) });
  assert.deepEqual([change.old_cp, change.new_cp, change.reason], [100, 1600, 'DM gold from the bank']);
  assert.equal(bank.cp, 2500);
  db.spendDmGold({ playerId: dm, characterId: hero, cp: 2500, user: root });
  assert.equal(bankOf(dm), 0);

  assert.deepEqual(db.listDmGoldBanks(userOf(dm)).map(entry => entry.playerId), [dm], 'a DM sees their own bank');
  assert.ok(!db.listDmGoldBanks(root).some(entry => entry.playerId === dm), 'the Root DM sees only banks with gold in them');
  assert.ok(db.listDmGoldBanks(root).length >= 1, 'the first test left gold in a bank');
  assert.deepEqual(db.listDmGoldBanks(userOf(dm, 'player')), []);
});

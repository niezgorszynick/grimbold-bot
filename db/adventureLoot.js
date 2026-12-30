// db/adventureLoot.js — Loot when an adventure finishes: gold for each party
// member, items handed to them, and gold for the DM. The DM gets 200 gp for
// every finished adventure, or the amount chosen when finishing it, to split
// across their own characters (not ones in the party); the rest goes to their
// DM gold bank, to hand out later.
// Loot is final: editing or deleting the adventure later does not take it back.

'use strict';

const { db } = require('./connection');
const { formatCp } = require('../currency');

// At most a million gold per character per adventure: a typo guard, not a rule.
const MAX_GOLD_CP = 100000000;
const MAX_ITEMS = 50;
// What a DM gets for a finished adventure unless another amount is given.
const DM_GOLD_CP = 20000;
const ITEM_KINDS = ['catalog', 'magic', 'custom'];

function cleanCp(value, label) {
  const cp = value === undefined || value === null || value === '' ? 0 : Number(value);
  if (!Number.isSafeInteger(cp) || cp < 0 || cp > MAX_GOLD_CP) throw new Error(`${label}: give a whole amount from 0 to ${formatCp(MAX_GOLD_CP)}.`);
  return cp;
}

// The DM's gold for an adventure, in cp: as given, else the usual 200 gp.
function dmGoldFor(value) {
  return value === undefined || value === null || value === '' ? DM_GOLD_CP : cleanCp(value, "The DM's gold");
}

// Puts a DM's gold for a finished adventure in their bank (one recorded by hand).
function bankDmGold({ adventureId, playerId, cp }) {
  db.prepare('UPDATE players SET dm_gold_cp = dm_gold_cp + ? WHERE id = ?').run(cp, playerId);
  db.prepare('UPDATE adventures SET dm_gold_cp = ? WHERE id = ?').run(cp, adventureId);
}

// loot: { gold: { each, dm, characters: { [id]: cp } }, dmGold: [{ characterId, cp }],
// items: [{ characterId, kind, catalogId | name, variant, description, quantity }] }.
// Checks everything before anything is given. party: character ids;
// gold.dm: the DM's gold, dmGold: where it goes. dmPlayerId: who gets it (none if the DM has no panel account).
function planLoot({ loot, party, dmPlayerId }) {
  const source = loot && typeof loot === 'object' ? loot : {};
  const gold = source.gold && typeof source.gold === 'object' ? source.gold : {};
  const each = cleanCp(gold.each, 'Gold each');
  const overrides = gold.characters && typeof gold.characters === 'object' ? gold.characters : {};
  const names = new Map(db.prepare(`SELECT id, name FROM characters WHERE id IN (${party.map(() => '?').join(',') || 'NULL'})`)
    .all(...party).map(row => [row.id, row.name]));
  for (const id of Object.keys(overrides)) {
    if (!party.includes(Number(id))) throw new Error('Gold can only go to characters in the party.');
  }
  const partyGold = party.map(id => ({
    characterId: id,
    cp: Object.prototype.hasOwnProperty.call(overrides, String(id)) ? cleanCp(overrides[id], `Gold for ${names.get(id)}`) : each
  }));

  const share = dmPlayerId ? dmGoldFor(gold.dm) : 0;
  const allocations = [];
  for (const entry of Array.isArray(source.dmGold) ? source.dmGold : []) {
    const cp = cleanCp(entry && entry.cp, "The DM's gold");
    if (!cp) continue;
    if (!dmPlayerId) throw new Error('This adventure has no DM with a panel account to get gold.');
    const character = db.prepare('SELECT id, name, player_id, status FROM characters WHERE id = ?').get(Number(entry.characterId));
    if (!character || character.player_id !== Number(dmPlayerId)) throw new Error("The DM's gold goes to the DM's own characters.");
    if (party.includes(character.id)) throw new Error("The DM's gold cannot go to a character in the party.");
    if (character.status !== 'alive') throw new Error(`${character.name} is no longer among the living.`);
    const same = allocations.find(row => row.characterId === character.id);
    if (same) same.cp += cp;
    else allocations.push({ characterId: character.id, cp });
  }
  const allocated = allocations.reduce((sum, row) => sum + row.cp, 0);
  if (allocated > share) throw new Error(`The DM's gold is ${formatCp(share)}; ${formatCp(allocated)} is more than that.`);

  const items = (Array.isArray(source.items) ? source.items : []).map(item => {
    const entry = item && typeof item === 'object' ? item : {};
    const characterId = Number(entry.characterId);
    if (!party.includes(characterId)) throw new Error('Items can only go to characters in the party.');
    if (!ITEM_KINDS.includes(entry.kind)) throw new Error('Unknown kind of item.');
    return { ...entry, characterId };
  });
  if (items.length > MAX_ITEMS) throw new Error(`At most ${MAX_ITEMS} items at once.`);

  return { each, partyGold, share, allocations, banked: share - allocated, items };
}

// Adds cp to a character's purse and logs it (gold_changes); returns the change.
function addToPurse({ characterId, cp, user, reason }) {
  const { recordGoldChange } = require('./gold');
  const character = db.prepare('SELECT id, gold_cp FROM characters WHERE id = ?').get(characterId);
  const newCp = character.gold_cp + cp;
  db.prepare('UPDATE characters SET gold_cp = ? WHERE id = ?').run(newCp, character.id);
  return recordGoldChange({ characterId: character.id, user, oldCp: character.gold_cp, newCp, reason });
}

// Puts one item on a sheet, the same way a DM adds it there; returns its name.
function giveLootItem(item, user) {
  const quantity = item.quantity === undefined || item.quantity === '' ? 1 : Number(item.quantity);
  const asDm = { id: item.characterId, player_id: Number(user && user.id) || 0, is_admin: true };
  if (item.kind === 'magic') {
    const { changeCharacterMagicItems } = require('./magicItems');
    const params = { name: item.name, variant: item.variant || undefined, quantity, source: 'loot' };
    changeCharacterMagicItems({ ...asDm, action: 'grant', params });
    // Its name as the sheet shows it ("Potions of Healing (Healing)").
    const rules = require('../rules');
    return { name: rules.magicItemDisplayName(rules.grantMagicItem({}, params)[0]), quantity, kind: 'magic' };
  }
  const { changeCharacterInventory } = require('./inventory');
  if (item.kind === 'catalog') {
    const row = db.prepare("SELECT name FROM catalog WHERE id = ? AND supply != 'service'").get(Number(item.catalogId));
    if (!row) throw new Error('That item is not in the catalog.');
    changeCharacterInventory({ ...asDm, action: 'add', params: { catalogId: Number(item.catalogId), quantity } });
    return { name: row.name, quantity, kind: 'item' };
  }
  changeCharacterInventory({ ...asDm, action: 'add', params: { name: item.name, description: item.description || '', quantity } });
  return { name: String(item.name).trim(), quantity, kind: 'item' };
}

// A DM hands a catalog item to a living character, from the Catalog tab.
// Returns the gift, for Grimbold's note in the character's thread.
function giveCatalogItem({ id, characterId, quantity, user }) {
  if (!user || user.role !== 'admin') throw new Error('Only a DM can give out items.');
  return db.transaction(() => {
    const character = db.prepare('SELECT id, name, status FROM characters WHERE id = ?').get(Number(characterId));
    if (!character) throw new Error('Choose who gets it.');
    if (character.status !== 'alive') throw new Error(`${character.name} is no longer among the living.`);
    const given = giveLootItem({ kind: 'catalog', catalogId: id, characterId: character.id, quantity }, user);
    const { recordGift } = require('./gifts');
    return recordGift({ fromName: 'the DM', toId: character.id, itemName: given.name, quantity: given.quantity, kind: 'gift', note: '', givenBy: Number(user.id) || 0 });
  })();
}

// Gives what planLoot checked. Runs inside finishAdventure's transaction.
// Returns { goldChanges, gifts, dmGold } for Grimbold's notes and the reply.
function giveLoot({ plan, adventure, title, user }) {
  const reason = `Adventure: ${title}`.slice(0, 200);
  const goldChanges = [];
  for (const row of plan.partyGold) {
    db.prepare('UPDATE adventure_rewards SET gold_cp = ? WHERE adventure_id = ? AND character_id = ?').run(row.cp, adventure.id, row.characterId);
    if (row.cp) goldChanges.push(addToPurse({ characterId: row.characterId, cp: row.cp, user, reason }));
  }
  for (const row of plan.allocations) {
    goldChanges.push(addToPurse({ characterId: row.characterId, cp: row.cp, user, reason: `DM's share, ${reason}`.slice(0, 200) }));
  }
  if (plan.banked) db.prepare('UPDATE players SET dm_gold_cp = dm_gold_cp + ? WHERE id = ?').run(plan.banked, adventure.dm_player_id);
  db.prepare('UPDATE adventures SET loot_gold_cp = ?, dm_gold_cp = ? WHERE id = ?').run(plan.each, plan.share, adventure.id);

  const { recordGift } = require('./gifts');
  const gifts = plan.items.map(item => {
    const given = giveLootItem(item, user);
    return recordGift({
      fromName: title, toId: item.characterId, itemName: given.name, quantity: given.quantity, kind: 'loot', note: '', givenBy: Number(user && user.id) || 0
    });
  });
  return { goldChanges, gifts, dmGold: { share: plan.share, given: plan.share - plan.banked, banked: plan.banked } };
}

// The DM gold bank of a player, and the characters it can go to.
function getDmGoldBank(playerId) {
  const player = db.prepare('SELECT id, discord_tag, dm_gold_cp FROM players WHERE id = ?').get(Number(playerId));
  if (!player) return null;
  return {
    playerId: player.id,
    player: player.discord_tag,
    cp: player.dm_gold_cp || 0,
    characters: db.prepare("SELECT id, name, level, gold_cp FROM characters WHERE player_id = ? AND status = 'alive' ORDER BY name COLLATE NOCASE").all(player.id)
  };
}

// The banks with gold in them: every one for the Root DM, else only the user's own.
function listDmGoldBanks(user) {
  if (!user) return [];
  if (user.role === 'admin' && Number(user.id) === 0) {
    return db.prepare('SELECT id FROM players WHERE dm_gold_cp > 0 ORDER BY discord_tag COLLATE NOCASE').all().map(row => getDmGoldBank(row.id));
  }
  const own = getDmGoldBank(user.id);
  // Players can run adventures too: theirs shows once there is gold in it.
  return own && (user.role === 'admin' || own.cp > 0) ? [own] : [];
}

// Hands banked DM gold to one of the DM's own characters (the DM, or the Root DM).
function spendDmGold({ playerId, characterId, cp, user }) {
  return db.transaction(() => {
    const owner = Number(playerId);
    const isRoot = user && user.role === 'admin' && Number(user.id) === 0;
    if (!user || (!isRoot && Number(user.id) !== owner)) throw new Error('Forbidden.');
    const player = db.prepare('SELECT id, dm_gold_cp FROM players WHERE id = ?').get(owner);
    if (!player) throw new Error('Player not found.');
    const amount = cleanCp(cp, 'Gold');
    if (!amount) throw new Error('Give an amount of gold.');
    if (amount > player.dm_gold_cp) throw new Error(`The bank holds only ${formatCp(player.dm_gold_cp)}.`);
    const character = db.prepare('SELECT id, name, player_id, status FROM characters WHERE id = ?').get(Number(characterId));
    if (!character || character.player_id !== owner) throw new Error("DM gold goes to the DM's own characters.");
    if (character.status !== 'alive') throw new Error(`${character.name} is no longer among the living.`);
    db.prepare('UPDATE players SET dm_gold_cp = dm_gold_cp - ? WHERE id = ?').run(amount, owner);
    const change = addToPurse({ characterId: character.id, cp: amount, user, reason: 'DM gold from the bank' });
    return { change, bank: getDmGoldBank(owner) };
  })();
}

module.exports = { DM_GOLD_CP, dmGoldFor, bankDmGold, planLoot, giveLoot, giveCatalogItem, getDmGoldBank, listDmGoldBanks, spendDmGold, MAX_LOOT_GOLD_CP: MAX_GOLD_CP };

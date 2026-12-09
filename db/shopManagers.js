// db/shopManagers.js — Shop managers: players (by Discord ID, config
// 'shop_managers', kept by the Root DM) who run the shop as a DM does: the
// Master Catalog, the Restock Engine (settings, artisans, events, restock now)
// and the shelf (add, hide, delete items). Everything else stays as their
// player role allows. DMs manage the shop anyway.

'use strict';

const { db } = require('./connection');

const MANAGERS_KEY = 'shop_managers';

function getShopManagers() {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(MANAGERS_KEY);
  try {
    const list = row ? JSON.parse(row.value) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

// ids: Discord IDs, as a list or text (any separators). Returns the list kept.
function setShopManagers(ids) {
  const tokens = [].concat(ids || []).flatMap(value => String(value).split(/[\s,;]+/)).filter(Boolean);
  const bad = tokens.filter(token => !/^\d{15,22}$/.test(token));
  if (bad.length) throw new Error(`Not a Discord ID: ${bad.slice(0, 3).join(', ')}. Copy it with right-click → Copy User ID.`);
  const list = [...new Set(tokens)];
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(MANAGERS_KEY, JSON.stringify(list));
  return list;
}

// [{ discordId, tag }] (tag null: no panel account with that ID yet).
function listShopManagers() {
  return getShopManagers().map(discordId => {
    const player = db.prepare('SELECT discord_tag FROM players WHERE discord_id = ?').get(discordId);
    return { discordId, tag: player ? player.discord_tag : null };
  });
}

// A DM, or a player on the shop managers' list.
function canManageShop(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!(Number(user.id) > 0)) return false;
  const player = db.prepare('SELECT discord_id FROM players WHERE id = ?').get(Number(user.id));
  return Boolean(player && player.discord_id && getShopManagers().includes(String(player.discord_id)));
}

module.exports = { getShopManagers, setShopManagers, listShopManagers, canManageShop };

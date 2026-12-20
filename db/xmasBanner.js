// db/xmasBanner.js — The Christmas banner on the Character sheet tab: a
// pixel scene with the characters as baubles on a garland
// (public/xmas-banner.js). The Root DM turns it on and off in Settings
// (config 'xmas_banner'). The sprites and the characters they show are made by
// scripts/xmas-sprites.py (public/xmas-sprites.png and .json).

'use strict';

const fs = require('fs');
const path = require('path');
const { db } = require('./connection');

const KEY = 'xmas_banner';
const MANIFEST = path.join(__dirname, '..', 'public', 'xmas-sprites.json');

function isXmasBannerOn() {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(KEY);
  return Boolean(row && row.value === '1');
}

function setXmasBannerOn(on) {
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, on ? '1' : '0');
  return Boolean(on);
}

// Names compared without case, accents of quotes or extra spaces:
// "Shi'nnitra" matches "Shi’nnitra".
const nameKey = name => String(name || '')
  .normalize('NFKC')
  .replace(/[\u2018\u2019\u02bc`´]/g, "'")
  .replace(/[\u201c\u201d„]/g, '"')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

function readManifest() {
  try {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    return Array.isArray(manifest.sprites) ? manifest : { size: 32, sprites: [] };
  } catch {
    return { size: 32, sprites: [] };
  }
}

// The baubles, in the sprite sheet's order: [{ name, sprite, id }]. id is the
// character's (null when no character has that name); a character who is no
// longer alive is left out.
function getXmasBannerCharacters() {
  const byName = new Map();
  for (const row of db.prepare('SELECT id, name, status FROM characters ORDER BY id').all()) {
    const key = nameKey(row.name);
    if (!byName.has(key) || row.status === 'alive') byName.set(key, row);
  }
  return readManifest().sprites.flatMap(entry => {
    const character = byName.get(nameKey(entry.name));
    if (character && character.status !== 'alive') return [];
    return [{ name: character ? character.name : entry.name, sprite: Number(entry.index), id: character ? character.id : null }];
  });
}

module.exports = { isXmasBannerOn, setXmasBannerOn, getXmasBannerCharacters };

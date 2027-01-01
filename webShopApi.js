const express = require('express');
const db = require('./db');
const { formatCp, coinsToCp } = require('./currency');
const { DND_DATA } = require('./dndData');
const rules = require('./rules');
const { loadSessionUser, isAdmin } = require('./auth');
const shop = require('./shop');

const router = express.Router();

// Any logged-in user, including the emergency admin (id 0).
function getSessionApiUser(req) {
  return loadSessionUser(req);
}

// A logged-in player account (excludes the emergency admin, who has no characters).
function getSessionPlayer(req) {
  const user = loadSessionUser(req);
  return user && user.id > 0 ? user : null;
}

async function sendGrimboldShopEmbed({
  channelId,
  item,
  character,
  quantity,
  buyerTag,
  discountPercent,
  finalUnitPriceCp,
  totalCostCp,
  giftTo = null,
  giftNote = '',
  npc = null
}) {
  const token = process.env.DISCORD_TOKEN;
  if (!token || !channelId) {
    console.warn('[Grimbold] Missing DISCORD_TOKEN or ANNOUNCEMENT_CHANNEL. Skipping Discord broadcast.');
    return;
  }

  const embed = {
    title: "🪙 Transaction Sealed at Grimbold's Wares!",
    color: 0xd4af37,
    description:
      '*Grimbold gives an appreciative nod, sliding the goods across the heavy oak counter before noting the transaction in his ledger.*\n\n' +
      '"May this serve you well in the perils ahead."',
    fields: [
      { name: 'Item', value: `**${item.name}** \`${item.category}\``, inline: true },
      { name: 'Quantity', value: `${quantity}`, inline: true },
      // An NPC's purchase: the NPC buys, no player or purse is named.
      npc
        ? { name: 'Bought by', value: `🎭 **${npc.name}**`, inline: false }
        : {
          name: 'Recipient (Character)',
          value: `🛡️ **${character.name}** (Lvl ${character.level} ${character.class || 'Adventurer'})`,
          inline: false
        },
      ...(giftTo ? [{ name: '🎁 A gift for', value: `**${giftTo}**`, inline: false }] : []),
      ...(giftTo && giftNote ? [{ name: '✉️ Note', value: `“${giftNote.slice(0, 1000)}”`, inline: false }] : []),
      ...(npc ? [] : [{ name: 'Purchased By', value: buyerTag, inline: true }]),
      {
        name: 'Discount',
        value: discountPercent < 0
          ? `${Math.abs(discountPercent)}% discount`
          : discountPercent > 0
            ? `${discountPercent}% surcharge`
            : 'None (0%)',
        inline: true
      },
      {
        name: 'Total Paid',
        value: `**${formatCp(totalCostCp)}** (${formatCp(finalUnitPriceCp)} each)`,
        inline: true
      },
      ...(npc ? [] : [{ name: 'Remaining Purse', value: formatCp(character.gold_cp), inline: true }])
    ],
    footer: { text: "Grimbold's Emporium • Web Campaign Hub" },
    timestamp: new Date().toISOString()
  };

  await require('./shopAnnouncements').postShopEmbed(embed, channelId);
}

// Gifts: who can receive one (every living character), and giving an item
// from a character's sheet: { toCharacterId, kind: 'item' | 'magic', index +
// name or uid, quantity, note }.
router.get('/gift-recipients', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  return res.json({ recipients: db.listGiftRecipients() });
});

router.post('/characters/:id/gift', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = db.giveItem({ characterId: req.params.id, user, request: req.body || {} });
    const threads = require('./characterThreads');
    const note = await threads.withinTime(threads.announceGift(result.gift));
    return res.json({ ...result, note });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Gift failed:', error);
      return res.status(500).json({ error: 'Could not give the gift.' });
    }
    const status = error.message === 'Forbidden.' ? 403 : error.message === 'Character not found.' ? 404 : 400;
    return res.status(status).json({ error: error.message });
  }
});

// { confirmName } — a player deletes their own character (a DM any).
router.post('/characters/:id/delete', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.removeCharacter({ characterId: req.params.id, user, confirmName: (req.body || {}).confirmName }));
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Character deletion failed:', error);
      return res.status(500).json({ error: 'Could not delete the character.' });
    }
    const status = error.message === 'Forbidden.' ? 403 : error.message === 'Character not found.' ? 404 : 400;
    return res.status(status).json({ error: error.message });
  }
});

router.get('/my-characters', (req, res) => {
  const player = getSessionPlayer(req);
  if (!player) return res.status(401).json({ error: 'Unauthorized' });

  return res.json({ characters: shop.getShoppingCharacters(player.id) });
});

// Chronicles: Grimbold fetches the doc from Google again and keeps the copy.
router.post('/chronicles/:id/refresh', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Not logged in.' });
  if (!db.getCharacterDoc(req.params.id, { isAdmin: isAdmin(user) })) return res.status(404).json({ error: 'Document not found.' });
  try {
    const doc = await require('./chronicles').refreshDoc(req.params.id);
    return res.json({ ok: true, access: doc.access, savedAt: doc.saved_at });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// DM: the character channel's threads no other character holds, to tie this one to.
router.get('/characters/:id/thread-options', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Not logged in.' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Forbidden.' });
  try {
    return res.json({ threads: await require('./characterThreads').untetheredThreadsForCharacter(req.params.id) });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

router.get('/characters/:id', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const characterId = Number(req.params.id);
  if (!Number.isSafeInteger(characterId) || characterId <= 0) {
    return res.status(400).json({ error: 'Invalid character ID.' });
  }
  const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId);
  if (!character) return res.status(404).json({ error: 'Character not found.' });
  if (!isAdmin(user) && character.player_id !== user.id) {
    return res.status(403).json({ error: 'Forbidden.' });
  }

  let sheetData = {};
  if (character.sheet_data) {
    try {
      sheetData = JSON.parse(character.sheet_data);
    } catch (error) {
      console.error(`Failed to parse sheet data for character ${characterId}:`, error);
      return res.status(500).json({ error: 'Could not read character sheet data.' });
    }
  }

  return res.json({
    character,
    sheetData,
    classes: db.getCharacterClasses(characterId),
    vitals: vitalsViewFor(character, sheetData),
    // DEX + Alert + items; the sheet adds a changed DEX live.
    initiative: (() => {
      try {
        const classes = db.getCharacterClasses(characterId)
          .map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }));
        return rules.initiativeOf({ classes, sheetData });
      } catch {
        return null;
      }
    })(),
    // Bard 2: half the proficiency bonus on skills without proficiency.
    jackOfAllTrades: db.hasJackOfAllTrades(character),
    // Thaumaturge, Magician, Otherworldly Glamour: bonuses the skill list adds.
    checkBonuses: rules.featureCheckBonuses(sheetData, ability => rules.effectiveAbilityScore(sheetData, ability)),
    // Custom item bonuses, added on top (skills, checks, saves) and Advantage marks.
    itemBonuses: rules.itemBonusTotals(sheetData),
    // Passive Perception, Investigation and Insight, and senses (Darkvision, ...).
    senses: sensesOf(character, sheetData)
  });
});

// Debug mode on the sheet: every roll with what adds up to it.
router.get('/characters/:id/roll-options', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ rolls: db.rollBreakdowns({ characterId: req.params.id, user }) });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Roll options failed:', error);
      return res.status(500).json({ error: 'Could not list the rolls.' });
    }
    return res.status(error.message === 'Forbidden.' ? 403 : error.message === 'Character not found.' ? 404 : 400).json({ error: error.message });
  }
});

// Ends a buff spell on a character: { effectId }. Its owner, an admin or the caster.
router.post('/characters/:id/spell-effects/end', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.endSpellEffect({ characterId: req.params.id, effectId: String(body.effectId || ''), user, isAdmin: isAdmin(user) }));
  } catch (error) {
    const status = error.message === 'Forbidden.' ? 403 : error.message === 'Character not found.' ? 404 : 400;
    return res.status(status).json({ error: error.message });
  }
});

// The Lineup tab: every living character's height, build, species and class,
// and the running parties (db/lineup.js).
router.get('/lineup', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  return res.json(db.getLineup(user));
});

// The character on the official 2024 sheet, as a fillable PDF (db/characterPdf.js).
router.get('/characters/:id/sheet.pdf', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { name, pdf } = await db.characterSheetPdf({ characterId: req.params.id, user, isAdmin: isAdmin(user) });
    const file = (name.normalize('NFD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-') || 'character') + '.pdf';
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${file}"; filename*=UTF-8''${encodeURIComponent(name + '.pdf')}`,
      'Cache-Control': 'no-store'
    });
    return res.send(pdf);
  } catch (error) {
    const status = error.message === 'Forbidden.' ? 403 : error.message === 'Character not found.' ? 404 : /template is missing/.test(error.message) ? 503 : 400;
    if (status === 400 && !/Invalid character/.test(error.message)) {
      console.error('Character PDF failed:', error);
      return res.status(500).json({ error: 'Could not make the PDF.' });
    }
    return res.status(status).json({ error: error.message });
  }
});

// The Senses card: 10 + the skill's bonus (as rolled), +5 with Advantage and
// -5 with Disadvantage (2024), and the senses from the character's defenses.
function sensesOf(character, sheetData) {
  try {
    const options = db.rollOptions(character);
    const passives = ['Perception', 'Investigation', 'Insight'].map(skill => {
      const option = options.get('skill:' + skill);
      const bonus = option ? Number((String(option.formula).match(/^1d20([+-]\d+)?/) || [])[1] || 0) : 0;
      const advantage = Boolean(option && (option.advantage || []).length);
      const disadvantage = Boolean(option && (option.disadvantage || []).length);
      return { skill, value: 10 + bonus + (advantage && !disadvantage ? 5 : 0) - (disadvantage && !advantage ? 5 : 0), advantage, disadvantage };
    });
    const vitals = vitalsViewFor(character, sheetData);
    const senses = vitals ? vitals.defenses.filter(item => item.kind === 'sense').map(item => item.text) : [];
    return { passives, senses };
  } catch {
    return null;
  }
}

// The class and subclass features a character has, with their text
// (rules/content/classes.md and subclasses.md; empty lists without the files),
// the book text of the species' traits (species.md), and the feats (feats.md).
router.get('/characters/:id/subclass-features', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const character = db.prepare('SELECT id, player_id, class, subclass, level, race, sheet_data FROM characters WHERE id = ?').get(Number(req.params.id));
  if (!character) return res.status(404).json({ error: 'Character not found.' });
  if (!isAdmin(user) && character.player_id !== user.id) return res.status(403).json({ error: 'Forbidden.' });
  const rows = db.getCharacterClasses(character.id);
  const classes = rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass || null, level: character.level }];
  // Species trait text from rules/content/species.md, for the species chips.
  let sheetData = {};
  try { sheetData = JSON.parse(character.sheet_data || '{}') || {}; } catch { /* no feats then */ }
  return res.json({ feats: rules.characterFeatTexts(sheetData), subclasses: rules.subclassFeatureTexts(classes), classes: rules.classFeatureTexts(classes), species: { name: character.race, ...rules.speciesTraitTexts(character.race) } });
});

// Rule-derived values (max HP, hit dice, slots) for a stored character.
// Returns null when the character's classes are not in the rules (legacy data).
function vitalsContextFor(character, sheetData) {
  const rows = db.getCharacterClasses(character.id);
  const classRows = rows.length
    ? rows.map(row => ({ className: row.class_name, subclassName: row.subclass_name, level: row.class_level }))
    : [{ className: character.class, subclassName: character.subclass, level: character.level }];
  try {
    return rules.deriveVitalsContext({ species: character.race, sheetData, classRows });
  } catch {
    return null;
  }
}

function vitalsViewFor(character, sheetData) {
  const context = vitalsContextFor(character, sheetData);
  if (!context) return null;
  // Plus buff spells on the character (Bless from a party member, ...).
  return { ...rules.buildVitalsView(rules.normalizeVitals(sheetData, context.hpMax), context), spellEffects: db.spellEffectsView(sheetData) };
}

function levelUpErrorStatus(message) {
  if (message === 'Forbidden.') return 403;
  if (message === 'Character not found.') return 404;
  return 400;
}

// Choices available for the character's next earned level.
router.get('/characters/:id/level-up', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterLevelUpOptions({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(levelUpErrorStatus(error.message)).json({ error: error.message });
  }
});

// Applies one level: { className, subclass, improvement, multiclassSkills, multiclassTools }.
router.post('/characters/:id/level-up', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const request = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    const result = db.levelUpCharacter({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), request });
    require('./levelUpNotes').sendLevelNotes(); // Grimbold's note in the character's thread
    return res.json({ success: true, ...result });
  } catch (error) {
    const status = levelUpErrorStatus(error.message);
    if (status === 400 && error instanceof TypeError) {
      console.error('Level-up failed:', error);
      return res.status(500).json({ error: 'Could not apply the level-up.' });
    }
    return res.status(status).json({ error: error.message });
  }
});

// A Fighter's Fighting Style, replaced once for a level gained before level-ups
// offered it: { style }.
router.post('/characters/:id/fighting-style', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const swap = db.replaceFightingStyle({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), style: (req.body || {}).style });
    require('./levelUpNotes').sendLevelNotes();
    return res.json({ success: true, swap });
  } catch (error) {
    return res.status(levelUpErrorStatus(error.message)).json({ error: error.message });
  }
});

// What each level-up changed, as the sheet's list (views/levelLog.js): { html }.
router.get('/characters/:id/level-log', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const character = db.getCharacterById(Number(req.params.id));
  if (!character) return res.status(404).json({ error: 'Character not found.' });
  if (!isAdmin(user) && character.player_id !== user.id) return res.status(403).json({ error: 'Forbidden.' });
  return res.json({ html: require('./views/levelLog').levelLogListHtml(character.id) });
});

// Armor, weapons, tools and languages: { armor, weapons, tools, languages, canEdit }.
router.get('/characters/:id/proficiencies', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterProficiencies({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// DMs only: { armor, weapons, tools, languages } as lists of names.
router.post('/characters/:id/proficiencies', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.setCharacterProficiencies({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), lists: body }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// Wild Shape: learned forms, beasts to learn, and each form's stat block.
router.get('/characters/:id/wild-shape', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterWildShape({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// { learn: 'Wolf' } or { forget: 'Wolf' }. Transforming is a vitals action.
router.post('/characters/:id/wild-shape', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.changeCharacterWildShapeForms({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), change: body }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// The familiar: its form, HP, and what the character's rules allow.
router.get('/characters/:id/familiar', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterFamiliar({ id: req.params.id, user }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// Where a DM's custom familiar can start: the monster names, or ?from=<name>, a draft.
router.get('/characters/:id/familiar/draft', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getFamiliarDraft({ id: req.params.id, user, from: req.query.from }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// { action: 'summon' | 'update' | 'dismiss' | 'recall' | 'release' | 'damage' | 'heal' | 'tempHp' | 'setHp' | 'grant' | 'anyForm' | 'setCustom' | 'removeCustom', ... }
router.post('/characters/:id/familiar', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.changeCharacterFamiliar({ id: req.params.id, user, change: body }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// Class choices the character hasn't made yet (Divine Order, Expertise, ...).
router.get('/characters/:id/feature-choices', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const who = { id: req.params.id, player_id: user.id, is_admin: isAdmin(user) };
    // Plus a species lineage never chosen (older characters), e.g. which Elf.
    return res.json({ missing: db.getMissingFeatureChoices(who), species: db.getMissingSpeciesChoice(who) });
  } catch (error) {
    return res.status(levelUpErrorStatus(error.message)).json({ error: error.message });
  }
});

// { picks: { [feature id]: choice }, species: { option, spellAbility } } — either or both.
router.post('/characters/:id/feature-choices', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const who = { id: req.params.id, player_id: user.id, is_admin: isAdmin(user) };
  try {
    if (body.species) db.chooseSpeciesOption({ ...who, choice: body.species });
    const picks = body.picks && typeof body.picks === 'object' ? body.picks : {};
    const pending = db.getMissingFeatureChoices(who);
    if (Object.keys(picks).length || pending.some(feature => feature.kind === 'grant')) db.chooseMissingFeatures({ ...who, picks });
    return res.json({ success: true, missing: db.getMissingFeatureChoices(who), species: db.getMissingSpeciesChoice(who) });
  } catch (error) {
    const status = levelUpErrorStatus(error.message);
    if (status === 400 && error instanceof TypeError) {
      console.error('Feature choices failed:', error);
      return res.status(500).json({ error: 'Could not save the choices.' });
    }
    return res.status(status).json({ error: error.message });
  }
});

// The spell catalog for the spell picker (descriptions included). It only
// changes when rules/content/spells.md does, so browsers may cache it briefly.
router.get('/rules/spells', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.set('Cache-Control', 'private, max-age=3600');
  return res.json({ spells: Object.values(rules.getSpellCatalog()) });
});

// Feat and invocation text for pickers (from rules/content, when present).
function contentEntries(category) {
  return Object.values(rules.loadContent(category)).map(entry => ({
    name: entry.name,
    category: entry.fields.category || '',
    prerequisite: entry.fields.prerequisite || '',
    description: entry.description
  }));
}

router.get('/rules/feats', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.set('Cache-Control', 'private, max-age=3600');
  return res.json({ feats: contentEntries('feats') });
});

router.get('/rules/invocations', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.set('Cache-Control', 'private, max-age=3600');
  return res.json({ invocations: contentEntries('invocations') });
});

function spellErrorStatus(message) {
  if (message === 'Forbidden.' || /^Only a DM/.test(message)) return 403;
  if (message === 'Character not found.') return 404;
  return 400;
}

router.get('/characters/:id/spells', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const canGrant = db.canGrantSpells(user);
    // Those who may grant spells (debug mode) see any character's spells.
    return res.json({ ...db.getCharacterSpells({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) || canGrant }), canGrant });
  } catch (error) {
    return res.status(spellErrorStatus(error.message)).json({ error: error.message });
  }
});

// { action: 'choose', source, cantrips, prepared, addToSpellbook, copyAddedSpells }
// { action: 'cast', source, spell, slotLevel | pact | free | ritual, metamagic: [names], transmuteTo }
// { action: 'metamagic', metamagic: [names] } (the Sorcerer's known options)
// { action: 'metamagicAfter', option: 'Empowered Spell' | 'Seeking Spell' } (on the spell just cast)
// { action: 'endConcentration' }
// { action: 'land', land } (Circle of the Land, after a Long Rest)
// { action: 'invocations', invocations: [{ name, cantrip, feat }] }
// { action: 'featList', from, spellList, spellAbility } (DMs: Magic Initiate's list)
router.post('/characters/:id/spells', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const who = { id: req.params.id, player_id: user.id, is_admin: isAdmin(user) };
  try {
    if (body.action === 'choose') return res.json(db.chooseCharacterSpells({ ...who, source: body.source, request: body }));
    // A new Concentration spell or ending it: buffs it held on others end (db/spellEffects.js).
    if (body.action === 'cast') {
      const result = db.castCharacterSpell({ ...who, request: body });
      db.pruneSpellEffects();
      return res.json(result);
    }
    // { action: 'concentrationSave', passed }: a save rolled with real dice.
    if (body.action === 'concentrationSave') {
      const result = db.resolveCharacterConcentration({ ...who, passed: body.passed });
      db.pruneSpellEffects();
      return res.json(result);
    }
    if (body.action === 'endConcentration') {
      const result = db.endCharacterConcentration(who);
      db.pruneSpellEffects();
      return res.json(result);
    }
    if (body.action === 'land') return res.json(db.setCharacterLand({ ...who, land: body.land }));
    if (body.action === 'invocations') return res.json(db.chooseCharacterInvocations({ ...who, choices: body.invocations }));
    if (body.action === 'metamagic') return res.json(db.chooseCharacterMetamagic({ ...who, names: body.metamagic }));
    if (body.action === 'metamagicAfter') return res.json(db.useMetamagicAfter({ ...who, option: body.option }));
    if (body.action === 'featList') return res.json(db.changeMagicInitiateList({ ...who, from: body.from, spellList: body.spellList, spellAbility: body.spellAbility }));
    // Debug mode: the Root DM and the chosen players grant any spell.
    if (['grant', 'ungrant', 'grantAbility'].includes(body.action)) {
      const result = db.grantCharacterSpell({ id: req.params.id, user, action: body.action, spell: body.spell, uses: body.uses, ability: body.ability });
      return res.json({ ...result, spells: { ...result.spells, canGrant: true } });
    }
    return res.status(400).json({ error: 'Unknown spell action.' });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Spell action failed:', error);
      return res.status(500).json({ error: 'Could not update spells.' });
    }
    return res.status(spellErrorStatus(error.message)).json({ error: error.message });
  }
});

function magicItemErrorStatus(message) {
  if (message === 'Forbidden.' || /^Only a DM/.test(message)) return 403;
  if (message === 'Character not found.') return 404;
  return 400;
}

router.get('/rules/magic-items', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  res.set('Cache-Control', 'private, max-age=3600');
  const items = Object.values(rules.getMagicItemCatalog()).map(item => ({
    name: item.name,
    kind: item.kind,
    baseItem: item.baseItem,
    rarity: item.rarity,
    variants: item.variants.map(variant => ({ label: variant.label, name: variant.name, rarity: variant.rarity, priceGp: variant.priceGp })),
    attunement: { required: item.attunement.required, by: item.attunement.by },
    consumable: item.consumable,
    charges: item.charges,
    priceGp: item.priceGp,
    description: item.description
  }));
  return res.json({ items });
});

router.get('/characters/:id/magic-items', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterMagicItems({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// An item sold to Grimbold: his note in the character's thread.
function announceSold(sold, user) {
  const seller = Number(user.id) > 0 ? db.prepare('SELECT discord_tag FROM players WHERE id = ?').get(user.id) : null;
  void require('./characterThreads').announceSale(sold, { sellerTag: seller ? seller.discord_tag : 'the DM' });
}

// An item's limited uses (db/itemUses.js), for equipment and magic items:
// { action: 'roll' | 'use' | 'next', propertyId, targetId }.
router.post('/characters/:id/item-uses', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.changeItemUses({
      id: req.params.id, player_id: user.id, is_admin: isAdmin(user), action: body.action, propertyId: body.propertyId, targetId: body.targetId
    }));
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Item use failed:', error);
      return res.status(500).json({ error: 'Could not use the item.' });
    }
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// { action: 'setPrice', uid, value, sell | clear } (DM) | { action: 'sell', uid, quantity }
// { action: 'grant', name, variant, quantity } (DM) | { action: 'remove', uid } (DM)
// { action: 'equip' | 'unequip' | 'attune' | 'unattune' | 'consume', uid }
// { action: 'administer', uid, mode: 'action' | 'bonus', targetId } (healing potions)
// { action: 'useCharges' | 'restoreCharges', uid, count }
// { action: 'customize', uid, name, description, rarity, attunement, originalEffects } | { action: 'restoreOriginal', uid }
// { action: 'setWeapon' | 'setArmor' | 'setBonuses' | 'setProperties' | 'setSpells', uid, … } (as for equipment)
router.post('/characters/:id/magic-items', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    const result = db.changeCharacterMagicItems({
      id: req.params.id, player_id: user.id, is_admin: isAdmin(user), action: body.action, params: body
    });
    if (result.sold) announceSold(result.sold, user);
    return res.json(result);
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Magic item action failed:', error);
      return res.status(500).json({ error: 'Could not update magic items.' });
    }
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// Shop catalog items that can be put on a character sheet.
router.get('/catalog/sheet-items', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  // Magic items are flagged: adding one puts it in Magic Items.
  // One-of-a-kind items are for DMs only.
  const items = db.getCatalogForSheets({ forPlayer: !isAdmin(getSessionApiUser(req)) })
    .map(({ mechanics, supply, ...item }) => ({ ...item, magic: rules.goesToMagicItems(item.name, rules.parseMechanics(mechanics), item.attunement) }));
  return res.json({ items });
});

// What a catalog item does on a sheet (db/catalogMechanics.js), for those who
// run the shop: the same view and actions as a sheet's equipment list.
// One-of-a-kind items don't exist for shop managers who aren't DMs.
function catalogRoute(action) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!db.canManageShop(user)) return res.status(403).json({ error: 'Forbidden.' });
    try {
      if (req.params.id !== undefined) {
        const item = db.getCatalogItemById(req.params.id);
        if (!item || (item.supply === 'unique' && !isAdmin(user))) throw new Error('Catalog item not found.');
      }
      return res.json(action(req, user));
    } catch (error) {
      if (error instanceof TypeError) {
        console.error('Catalog item failed:', error);
        return res.status(500).json({ error: 'Could not update the item.' });
      }
      return res.status(error.message === 'Catalog item not found.' ? 404 : 400).json({ error: error.message });
    }
  };
}
// Official magic item names, for the form's suggestions.
router.get('/catalog/names', catalogRoute(() => ({
  names: Object.values(rules.getMagicItemCatalog()).flatMap(item => (item.variants.length ? item.variants.map(variant => variant.name) : [item.name])).sort((a, b) => a.localeCompare(b))
})));

// What's known about a name typed in the form: { existing: catalog id | null,
// official: { category, rarity, priceCp, attunement, description } | null }.
router.get('/catalog/suggest', catalogRoute((req, user) => {
  const name = String(req.query.name || '').trim();
  const row = name ? db.catalogRowByName(name) : null;
  const existing = row && (row.supply !== 'unique' || isAdmin(user)) ? row.id : null;
  if (!name || !rules.isKnownMagicItem(name)) return { existing, official: null };
  const { item, variant } = rules.matchMagicItem(name);
  const category = rules.standardCategory(item.kind) || 'Wondrous Items';
  const found = rules.classifyCatalogItem({ name, category, base_price_cp: 0, rarity: '', supply: 'always' });
  return {
    existing,
    official: {
      category, rarity: rules.SHOP_RARITIES.includes(found.rarity) ? found.rarity : '', supply: found.supply, priceCp: found.priceCp,
      attunement: item.attunement.required ? `Requires attunement${item.attunement.by ? ` by ${item.attunement.by}` : ''}` : 'No attunement needed',
      description: rules.variantDescription(item.description, variant && variant.name)
    }
  };
}));

const catalogItemView = id => {
  const { mechanics, ...item } = db.getCatalogItemById(id);
  const bonuses = (rules.parseMechanics(mechanics) || {}).bonuses || [];
  return { item: { ...item, known: rules.isKnownMagicItem(item.name), bonuses }, rowHtml: require('./views/tabs/catalog').catalogRowHtml({ ...item, mechanics }) };
};
router.get('/catalog/:id', catalogRoute(req => catalogItemView(req.params.id)));

// A new item, or a changed one: { name, category, rarity, supply, min_stock,
// max_stock, gp, sp, cp, attunement: '' | 'any' | [classes], description,
// bonuses: [{ target, kind, value }] (rules/itemBonuses.js) or left out,
// properties: [{ name, text, uses, roll }] (rules/itemProperties.js) or left out }.
const saveCatalogItem = (req, user) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (body.supply === 'unique' && !isAdmin(user)) throw new Error('Only a DM can make a one-of-a-kind item.');
  if (!body.supply) throw new Error('Choose how players get it.');
  const { bonuses, properties, ...fields } = { ...body, base_price_cp: coinsToCp(body) };
  return catalogItemView(db.saveCatalogItemWithBonuses({ id: req.params.id === undefined ? null : req.params.id, fields, bonuses, properties }));
};
router.post('/catalog', catalogRoute(saveCatalogItem));
router.post('/catalog/:id', catalogRoute(saveCatalogItem));
router.post('/catalog/:id/delete', catalogRoute(req => {
  db.deleteCatalogItem(req.params.id);
  return { deleted: true };
}));

// { characterId, quantity }: a DM hands it to a character.
router.post('/catalog/:id/give', catalogRoute((req, user) => {
  const body = req.body || {};
  const gift = db.giveCatalogItem({ id: Number(req.params.id), characterId: body.characterId, quantity: body.quantity, user });
  void require('./characterThreads').announceGift(gift);
  return { message: `${gift.quantity > 1 ? `${gift.quantity} × ` : ''}${gift.item} is on ${gift.to.name}'s sheet.` };
}));

router.get('/catalog/:id/mechanics', catalogRoute(req => db.getCatalogMechanics(req.params.id)));
router.post('/catalog/:id/mechanics', catalogRoute(req => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  return db.changeCatalogMechanics({ id: req.params.id, action: body.action, params: body });
}));

router.get('/characters/:id/inventory', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterInventory({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// What a custom weapon would attack with, while its stats are being edited: { name, weapon }.
router.post('/characters/:id/inventory/preview-weapon', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.previewCustomWeapon({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), name: body.name, weapon: body.weapon }));
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Weapon preview failed:', error);
      return res.status(500).json({ error: 'Could not work out the attack.' });
    }
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// { action: 'add', catalogId | name, quantity, description }
// { action: 'update', index, name, quantity } | { action: 'remove', index, name }
router.post('/characters/:id/inventory', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    const result = db.changeCharacterInventory({
      id: req.params.id, player_id: user.id, is_admin: isAdmin(user), action: body.action, params: body
    });
    // Gear sold to Grimbold: his note in the character's thread.
    if (result.sold) announceSold(result.sold, user);
    return res.json(result);
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Inventory action failed:', error);
      return res.status(500).json({ error: 'Could not update items.' });
    }
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// Armor Class and attacks from worn armor and wielded weapons.
router.get('/characters/:id/combat', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterCombat({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user) }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// { action: 'adjustAc', value } | { action: 'pactWeapon', pactWeapon: { weapon, name, damageType } | null }
router.post('/characters/:id/combat', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (!['adjustAc', 'pactWeapon'].includes(body.action)) return res.status(400).json({ error: 'Unknown combat action.' });
  try {
    if (body.action === 'pactWeapon') return res.json(db.setCharacterPactWeapon({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), pactWeapon: body.pactWeapon }));
    return res.json(db.setCharacterAcAdjustment({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), value: body.value }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// ─── Dice ───────────────────────────────────────────────────────────────────

function diceErrorStatus(message) {
  if (message === 'Forbidden.') return 403;
  if (message === 'Character not found.') return 404;
  return 400;
}

// { roll: 'skill:Stealth' } or { formula: '2d6+3', label }; mode; critical; private
router.post('/characters/:id/roll', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    // challenge: true — the sheet asked, and the player said this skill roll is their skill challenge turn.
    const skill = typeof body.roll === 'string' && body.roll.startsWith('skill:') ? body.roll.slice(6) : null;
    const roll = body.challenge === true && skill
      ? db.sheetChallengeRoll({ characterId: req.params.id, user, skill, mode: body.mode })
      : db.rollForCharacter({ characterId: req.params.id, user, request: body });
    // Natural 1s and 20s also go to the nat-rolls channel, in the background.
    require('./naturalRolls').announcePanelRoll(roll);
    return res.json(roll);
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Roll failed:', error);
      return res.status(500).json({ error: 'Could not roll.' });
    }
    return res.status(diceErrorStatus(error.message)).json({ error: error.message });
  }
});

// The dice tray's free roll (no character sheet: the DM's own dice on the
// adventure table): { formula, label, mode, private }. It reaches Owlbear
// with the roller's key (db/dice.js rollFree).
router.post('/free-roll', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    return res.json(db.rollFree({ playerId: user.id, isDm: isAdmin(user) || db.isActiveAdventureDm(user), request: { formula: body.formula, label: body.label, mode: body.mode, private: body.private } }));
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Free roll failed:', error);
      return res.status(500).json({ error: 'Could not roll.' });
    }
    return res.status(400).json({ error: error.message });
  }
});

// Whether it's this character's turn in a running skill challenge (the sheet asks before a skill roll).
router.get('/characters/:id/challenge-turn', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  res.set('Cache-Control', 'no-store');
  return res.json({ turn: db.challengeTurnForCharacter({ characterId: req.params.id, user }) });
});

router.get('/characters/:id/rolls', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ rolls: db.getCharacterRolls({ characterId: req.params.id, user, limit: req.query.limit }) });
  } catch (error) {
    return res.status(diceErrorStatus(error.message)).json({ error: error.message });
  }
});

// The player's key for the Owlbear Rodeo extension ({ regenerate: true } for a new one).
router.get('/vtt/key', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ key: db.getVttKey({ playerId: user.id }) });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Dice colour: { color: key | null, choices: [{ key, name, hex, emoji }] }.
// POST { color } changes it (empty: none).
router.get('/dice-color', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  return res.json({ color: db.diceColorView(db.diceColorOf(user.id)), choices: db.diceColorChoices() });
});
router.post('/dice-color', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ color: db.setDiceColor({ playerId: user.id, color: (req.body || {}).color }), choices: db.diceColorChoices() });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

router.post('/vtt/key', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ key: db.getVttKey({ playerId: user.id, regenerate: true }) });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// ─── Adventure table (running adventures) ───────────────────────────────────

function adventureErrorStatus(message) {
  if (message === 'Forbidden.') return 403;
  if (message === 'Adventure not found.' || message === 'Character not found.' || message === 'NPC not found.' || message === 'Encounter not found.' || message === 'Skill challenge not found.') return 404;
  return 400;
}

function adventureRoute(handler) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      return res.json(handler({ adventureId: Number(req.params.id), user, body }));
    } catch (error) {
      if (error instanceof TypeError) {
        console.error('Adventure action failed:', error);
        return res.status(500).json({ error: 'Could not update the adventure.' });
      }
      return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
    }
  };
}

router.get('/adventures/:id/table', adventureRoute(({ adventureId, user }) => db.getAdventureTable({ adventureId, user })));

// ─── Auctions (db/auctions.js) ──────────────────────────────────────────────

function auctionError(res, error) {
  const status = /not found/i.test(error.message) ? 404 : /only|own/i.test(error.message) ? 403 : 400;
  return res.status(status).json({ error: error.message });
}

// Running and finished auctions, and the viewer's characters to bid or sell with.
router.get('/auctions', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const { news, open, closed } = db.listAuctions();
  require('./auctionNews').postAuctionNews(news);
  const characters = Number(user.id) > 0
    ? db.prepare("SELECT id, name, gold_cp FROM characters WHERE player_id = ? AND status = 'alive' ORDER BY name").all(Number(user.id))
    : [];
  return res.json({ open, closed, characters, viewerId: Number(user.id), canManage: isAdmin(user), days: db.AUCTION_DAYS, commission: db.AUCTION_COMMISSION });
});

// The magic items one of your characters could sell.
router.get('/auctions/sellable/:characterId', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const character = db.prepare('SELECT player_id FROM characters WHERE id = ?').get(Number(req.params.characterId));
  if (!character) return res.status(404).json({ error: 'Character not found.' });
  if (!isAdmin(user) && character.player_id !== Number(user.id)) return res.status(403).json({ error: 'Forbidden.' });
  return res.json({ items: db.sellableItems(req.params.characterId) });
});

// { characterId, uid }: put one of a character's magic items up for auction.
router.post('/auctions', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const body = req.body || {};
    const auction = db.createAuction({ user, characterId: body.characterId, uid: String(body.uid || '') });
    require('./auctionNews').postAuctionNews([{ kind: 'listed', auctionId: auction.id, seller: auction.seller, item: auction.item, rarity: auction.rarity, openingBidCp: auction.openingBidCp, endsAt: auction.endsAt }]);
    return res.json({ auction });
  } catch (error) {
    return auctionError(res, error);
  }
});

// { characterId, amountGp }
router.post('/auctions/:id/bid', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const body = req.body || {};
    const amountCp = Math.round(Number(String(body.amountGp || '').replace(',', '.')) * 100);
    const auction = db.placeBid({ user, auctionId: req.params.id, characterId: body.characterId, amountCp });
    require('./auctionNews').postAuctionNews([{ kind: 'bid', auctionId: auction.id, item: auction.item, bidder: auction.highestBidder, amountCp: auction.currentBidCp }]);
    return res.json({ auction });
  } catch (error) {
    return auctionError(res, error);
  }
});

// DM test tools: an adventurer bids now, or the auction ends now.
router.post('/auctions/:id/test', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only a DM can do that.' });
  try {
    const action = (req.body || {}).action;
    if (!['npcBid', 'endNow'].includes(action)) return res.status(400).json({ error: 'Unknown test action.' });
    const news = action === 'npcBid' ? db.forceNpcBid({ auctionId: req.params.id }) : db.endAuctionNow({ auctionId: req.params.id });
    require('./auctionNews').postAuctionNews(news);
    return res.json({ news, auction: db.getAuction(req.params.id) });
  } catch (error) {
    return auctionError(res, error);
  }
});

router.post('/auctions/:id/cancel', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ auction: db.cancelAuction({ user, auctionId: req.params.id }) });
  } catch (error) {
    return auctionError(res, error);
  }
});

// Art (the Art tab): everyone logged in sees the gallery; DMs also what is
// still to sort. size=thumb: the gallery's smaller copy.
router.get('/art/:id/image', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!db.getArtImage(req.params.id, { isAdmin: db.canEditArtImage(user, req.params.id) })) return res.status(404).json({ error: 'No such image.' });
  const found = db.getArtFile(req.params.id, { size: req.query.size });
  if (!found) return res.status(404).json({ error: 'No copy of that image.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(found.file);
});

// Legends: images and doc copies, only for those who see the tab (not every DM).
router.get('/legends/images/:id', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!db.canSeeLegends(user)) return res.status(404).json({ error: 'No such image.' });
  const found = db.getLegendImageFile(req.params.id, { size: req.query.size });
  if (!found) return res.status(404).json({ error: 'No copy of that image.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(found.file);
});

// Legends: anyone who edits the tab uploads a picture, in pieces (the web
// server in front refuses big requests): start { size } → { uploadId,
// pieceBytes }; each piece as the raw body at ?offset=; finish { caption,
// characterIds, artist, artistUrl } → { id }.
function legendUploadRoute(action) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!db.canEditLegends(user)) return res.status(403).json({ error: 'Forbidden.' });
    try {
      return res.json(action(user, req));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  };
}
router.post('/legends/uploads', legendUploadRoute((user, req) => db.startLegendUpload({ user, size: req.body && req.body.size })));
router.post('/legends/uploads/:id/pieces', express.raw({ type: () => true, limit: 600 * 1024 }),
  legendUploadRoute((user, req) => db.addLegendUploadPiece({ user, uploadId: req.params.id, offset: req.query.offset, buffer: req.body })));
router.post('/legends/uploads/:id/finish', legendUploadRoute((user, req) => {
  const body = req.body || {};
  return { id: db.finishLegendUpload({
    user,
    uploadId: req.params.id,
    caption: body.caption,
    characterIds: [].concat(body.characterIds || []),
    artist: body.artist,
    artistUrl: body.artistUrl
  }) };
}));

// Token base: a DM uploads a token (the raw body, 5 MB at most). X-Token,
// URI-encoded JSON: { kind, characterId, npcId, monster, name, label, main }.
// Returns { id, url }.
router.post('/tokens/upload', express.raw({ type: () => true, limit: db.TOKEN_MAX_BYTES }), (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only DMs use the token base.' });
  let meta = {};
  try { meta = JSON.parse(decodeURIComponent(req.get('x-token') || '{}')) || {}; } catch { meta = {}; }
  try {
    const id = db.uploadToken({
      user,
      buffer: req.body,
      subject: { kind: meta.kind, characterId: meta.characterId, npcId: meta.npcId, monster: meta.monster, name: meta.name },
      label: meta.label,
      main: Boolean(meta.main),
      group: meta.group,
      monsterExists: name => Boolean(rules.getMonster(name))
    });
    return res.json({ id, url: db.getToken(user, id).url });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Owlbear maps (DMs; a hidden one only its adventure's DM, the Root DM and
// the uploader): the image, and uploads in pieces (the web server in front
// refuses big requests): start { size } → { uploadId, pieceBytes }; each
// piece raw at ?offset=; the browser's preview raw at /thumb; finish
// { adventureId, markerId, name, note, hidden, width, height } → { id }.
router.get('/battle-maps/:id/image', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const found = db.getBattleMapFile(user, req.params.id, { size: req.query.size });
  if (!found) return res.status(404).json({ error: 'No such map.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  if (req.query.download) res.attachment(found.downloadName);
  return res.sendFile(found.file);
});
function battleMapRoute(action) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!isAdmin(user)) return res.status(403).json({ error: 'Only DMs see the Owlbear maps.' });
    try {
      return res.json(action(user, req));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  };
}
router.post('/battle-maps/uploads', battleMapRoute((user, req) => db.startBattleMapUpload({ user, size: req.body && req.body.size })));
router.post('/battle-maps/uploads/:id/pieces', express.raw({ type: () => true, limit: 600 * 1024 }),
  battleMapRoute((user, req) => db.addBattleMapPiece({ user, uploadId: req.params.id, offset: req.query.offset, buffer: req.body })));
router.post('/battle-maps/uploads/:id/thumb', express.raw({ type: () => true, limit: 1024 * 1024 }),
  battleMapRoute((user, req) => db.addBattleMapThumb({ user, uploadId: req.params.id, buffer: req.body })));
router.post('/battle-maps/uploads/:id/finish', battleMapRoute((user, req) => {
  const body = req.body || {};
  return { id: db.finishBattleMapUpload({ user, uploadId: req.params.id, adventureId: body.adventureId, markerId: body.markerId, name: body.name, note: body.note, hidden: Boolean(body.hidden), width: body.width, height: body.height }) };
}));

router.post('/legends/docs/:id/refresh', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Not logged in.' });
  if (!db.canSeeLegends(user) || !db.getLegendDoc(req.params.id)) return res.status(404).json({ error: 'Document not found.' });
  if (!db.canEditLegends(user)) return res.status(403).json({ error: 'You can read Legends, not change it.' });
  try {
    const doc = await require('./legends').refreshLegendDoc(req.params.id);
    return res.json({ ok: true, access: doc.access, savedAt: doc.saved_at });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Reference material: any player uploads an image (the raw body, 25 MB at
// most); X-Caption: its caption, URI-encoded. Returns { id }.
router.post('/art/upload', express.raw({ type: () => true, limit: db.ART_MAX_IMAGE_BYTES }), (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    let caption = '';
    try { caption = decodeURIComponent(req.get('x-caption') || ''); } catch { caption = ''; }
    return res.json({ id: db.uploadArtImage({ user, buffer: req.body, caption }) });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Character portraits: everyone logged in sees them; the owner or a DM uploads.
router.get('/characters/:id/portrait', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  const found = db.getCharacterPortraitFile(req.params.id);
  if (!found) return res.status(404).json({ error: 'No portrait.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(found.file);
});

router.post('/characters/:id/portrait', express.raw({ type: () => true, limit: db.NPC_FILE_MAX_BYTES }), (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.saveCharacterPortrait({ characterId: req.params.id, user, buffer: req.body }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

router.delete('/characters/:id/portrait', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.removeCharacterPortrait({ characterId: req.params.id, user }));
  } catch (error) {
    return res.status(magicItemErrorStatus(error.message)).json({ error: error.message });
  }
});

// NPC portraits as uploaded (everyone logged in).
router.get('/npcs/:id/files/:kind', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const found = db.getNpcFile({ npcId: req.params.id, kind: req.params.kind });
  if (!found) return res.status(404).json({ error: 'No such file.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
  return res.sendFile(found.file);
});

// Admins upload a portrait as the raw request body (5 MB at most).
router.post('/npcs/:id/files/:kind', express.raw({ type: () => true, limit: db.NPC_FILE_MAX_BYTES }), (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only a DM can upload NPC files.' });
  try {
    db.requireVisibleNpc(req.params.id, user);
    return res.json(db.saveNpcFile({ npcId: req.params.id, kind: req.params.kind, buffer: req.body }));
  } catch (error) {
    return res.status(error.message === 'NPC not found.' ? 404 : 400).json({ error: error.message });
  }
});

router.delete('/npcs/:id/files/:kind', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only a DM can remove NPC files.' });
  try {
    db.requireVisibleNpc(req.params.id, user);
    return res.json(db.removeNpcFile({ npcId: req.params.id, kind: req.params.kind }));
  } catch (error) {
    return res.status(error.message === 'NPC not found.' ? 404 : 400).json({ error: error.message });
  }
});

// Notable NPCs on the table: { npcId, inAdventure }, and their HP: { action, amount }.
router.post('/adventures/:id/npcs', adventureRoute(({ adventureId, user, body }) =>
  db.setAdventureNpc({ adventureId, user, npcId: body.npcId, inAdventure: body.inAdventure !== false, hidden: Boolean(body.hidden) })));
router.post('/adventures/:id/npcs/:npcId/hp', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  db.changeNpcHp({ adventureId, user, npcId: req.params.npcId, action: body.action, amount: body.amount }))(req, res));

// Resources the DM tracks on the table (DM and Root DM only):
// { characterId | npcId | combatantId, name, comment, current, max }; changes: any of those or { step: ±1 }.
router.post('/adventures/:id/trackers', adventureRoute(({ adventureId, user, body }) =>
  db.addTracker({ adventureId, user, characterId: body.characterId, npcId: body.npcId, combatantId: body.combatantId, name: body.name, comment: body.comment, current: body.current, max: body.max })));
router.post('/adventures/:id/trackers/:trackerId', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  db.updateTracker({ adventureId, user, trackerId: req.params.trackerId, changes: body }))(req, res));
router.post('/adventures/:id/trackers/:trackerId/delete', (req, res) => adventureRoute(({ adventureId, user }) =>
  db.deleteTracker({ adventureId, user, trackerId: req.params.trackerId }))(req, res));

// Server-Sent Events: a message whenever a party member, the party or the
// adventure changes, so the table reloads at once instead of waiting to poll.
// data: { characters: [ids], adventure: bool, rolls: bool }
router.get('/adventures/:id/live', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  let scope;
  try {
    scope = db.getAdventureLiveScope({ adventureId: Number(req.params.id), user });
  } catch (error) {
    return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
  }
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // nginx: send each message straight away.
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const unsubscribe = require('./liveUpdates').subscribe(changes => {
    const party = scope.characterIds();
    const characters = changes.filter(change => change.kind === 'character' && party.has(change.refId)).map(change => change.refId);
    const rolls = changes.some(change => change.kind === 'roll' && party.has(change.refId));
    const adventure = changes.some(change => change.kind === 'adventure' && change.refId === scope.adventureId);
    const npcIds = scope.npcIds();
    const npcs = changes.some(change => change.kind === 'npc' && npcIds.has(change.refId));
    if (characters.length || rolls || adventure || npcs) {
      res.write('data: ' + JSON.stringify({ characters, adventure, rolls, npcs }) + '\n\n');
    }
  });
  // Keeps proxies from closing a quiet connection.
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
  return undefined;
});

// { characterId, inParty }
router.post('/adventures/:id/party', adventureRoute(({ adventureId, user, body }) =>
  db.setPartyMember({ adventureId, user, characterId: body.characterId, inParty: Boolean(body.inParty) })));

// Grimbrandt tags the Discord thread and has his say (in the background).
function announceAdventureEnd(adventureId) {
  require('./adventureThreads').announceAdventureEnd(adventureId)
    .catch(error => console.error('[ERROR] Announcing the end of an adventure:', error));
}

// Open, unlinked threads to tie a panel-made adventure to; { threadId } links one.
router.get('/adventures/:id/threads', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ threads: await require('./adventureThreads').unlinkedAdventureThreads({ adventureId: req.params.id, user }) });
  } catch (error) {
    return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
  }
});

router.post('/adventures/:id/thread', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(await require('./adventureThreads').linkAdventureThread({ adventureId: req.params.id, user, threadId: (req.body || {}).threadId }));
  } catch (error) {
    return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
  }
});

// An admin becomes this adventure's DM (recorded on the adventure).
router.post('/adventures/:id/takeover', adventureRoute(({ adventureId, user }) => db.takeOverAdventure({ adventureId, user })));

// { npcId, hidden } — show an NPC to the party, or keep it the DM's secret.
router.post('/adventures/:id/npcs/:npcId/hidden', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  db.setAdventureNpcHidden({ adventureId, user, npcId: req.params.npcId, hidden: Boolean(body.hidden) }))(req, res));

// Encounters (the adventure's DM): plan them, run them, track HP and roll
// from the statblocks. The monster list is for the builder.
router.get('/adventures/:id/monsters', adventureRoute(({ adventureId, user }) => {
  const adventure = db.loadAdventureRow(adventureId);
  if (!db.canSeeAdventureSecrets(adventure, user)) throw new Error('Forbidden.');
  return { monsters: require('./rules').listMonsters().filter(monster => !monster.summon) };
}));
// ─── Skill challenges ────────────────────────────────────────────────────
// Settings: { name, situation, successesNeeded, failuresAllowed, dc, skills, showTally }.
const challengeRoute = handler => (req, res) => adventureRoute(args => handler({ ...args, challengeId: req.params.challengeId }))(req, res);
router.post('/adventures/:id/challenges', adventureRoute(({ adventureId, user, body }) => db.createSkillChallenge({ adventureId, user, settings: body })));
router.post('/adventures/:id/challenges/:challengeId', challengeRoute(({ adventureId, user, body, challengeId }) => db.updateSkillChallenge({ adventureId, user, challengeId, settings: body })));
router.post('/adventures/:id/challenges/:challengeId/delete', challengeRoute(({ adventureId, user, challengeId }) => db.deleteSkillChallenge({ adventureId, user, challengeId })));
router.post('/adventures/:id/challenges/:challengeId/run', challengeRoute(({ adventureId, user, challengeId }) => db.runSkillChallenge({ adventureId, user, challengeId })));
router.post('/adventures/:id/challenges/:challengeId/pause', challengeRoute(({ adventureId, user, challengeId }) => db.pauseSkillChallenge({ adventureId, user, challengeId })));
router.post('/adventures/:id/challenges/:challengeId/resume', challengeRoute(({ adventureId, user, challengeId }) => db.resumeSkillChallenge({ adventureId, user, challengeId })));
router.post('/adventures/:id/challenges/:challengeId/skip', challengeRoute(({ adventureId, user, challengeId }) => db.skipChallengeTurn({ adventureId, user, challengeId })));
// { characterId, join }
router.post('/adventures/:id/challenges/:challengeId/participants', challengeRoute(({ adventureId, user, body, challengeId }) =>
  db.setChallengeParticipant({ adventureId, user, challengeId, characterId: body.characterId, join: body.join !== false })));
router.post('/adventures/:id/challenges/:challengeId/initiative', challengeRoute(({ adventureId, user, body, challengeId }) =>
  db.setChallengeInitiative({ adventureId, user, challengeId, characterId: body.characterId, initiative: body.initiative })));
// A turn: { characterId, action: 'check' | 'help' | 'feature', skill, mode, override, what }.
router.post('/adventures/:id/challenges/:challengeId/turn', challengeRoute(({ adventureId, user, body, challengeId }) => challengeTurn({ adventureId, user, challengeId, body })));
// The DM's ruling on a turn: { ruling: 'raise' | 'void' }.
router.post('/adventures/:id/challenges/:challengeId/attempts/:attemptId', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  (body.ruling === 'void' ? db.voidChallengeAttempt : db.raiseChallengeAttemptDc)({ adventureId, user, challengeId: req.params.challengeId, attemptId: req.params.attemptId }))(req, res));
// { outcome, note, post }: post — Grimbrandt writes it up in the adventure's thread.
router.post('/adventures/:id/challenges/:challengeId/end', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const ended = db.endSkillChallenge({ adventureId: Number(req.params.id), user, challengeId: req.params.challengeId, outcome: body.outcome, note: body.note });
    const posted = body.post
      ? await require('./adventureThreads').announceSkillChallenge(Number(req.params.id), ended.challenge.id).catch(() => false)
      : null;
    return res.json({ ...ended.table, posted });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Ending a skill challenge failed:', error);
      return res.status(500).json({ error: 'Could not update the adventure.' });
    }
    return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
  }
});

// The three kinds of turn; a check's result comes back with the table.
function challengeTurn({ adventureId, user, challengeId, body }) {
  const args = { adventureId, user, challengeId, characterId: body.characterId };
  if (body.action === 'help') return db.helpInChallenge({ ...args, skill: body.skill, override: Boolean(body.override) });
  if (body.action === 'feature') return db.featureSuccess({ ...args, what: body.what });
  const result = db.rollChallengeCheck({ ...args, skill: body.skill, mode: body.mode, override: Boolean(body.override) });
  return { ...result.table, lastRoll: { ...result.roll, success: result.success } };
}

router.post('/adventures/:id/encounters', adventureRoute(({ adventureId, user, body }) => db.createEncounter({ adventureId, user, name: body.name })));
const encounterRoute = handler => (req, res) => adventureRoute(args => handler({ ...args, encounterId: req.params.encounterId, combatantId: req.params.combatantId }))(req, res);
router.post('/adventures/:id/encounters/:encounterId', encounterRoute(({ adventureId, user, body, encounterId }) =>
  db.updateEncounter({ adventureId, user, encounterId, name: body.name, notes: body.notes })));
router.post('/adventures/:id/encounters/:encounterId/delete', encounterRoute(({ adventureId, user, encounterId }) => db.deleteEncounter({ adventureId, user, encounterId })));
// { monster, count }, { npcId }, { characterId } or { party: true }
router.post('/adventures/:id/encounters/:encounterId/add', encounterRoute(({ adventureId, user, body, encounterId }) => {
  if (body.npcId) return db.addEncounterNpc({ adventureId, user, encounterId, npcId: body.npcId });
  if (body.familiarOf) return db.addEncounterFamiliar({ adventureId, user, encounterId, characterId: body.familiarOf });
  if (body.characterId || body.party) return db.addEncounterCharacters({ adventureId, user, encounterId, characterId: body.party ? null : body.characterId });
  return db.addEncounterMonster({ adventureId, user, encounterId, monster: body.monster, statblockId: body.statblockId || null, count: body.count });
}));
router.post('/adventures/:id/encounters/:encounterId/run', encounterRoute(({ adventureId, user, encounterId }) => db.runEncounter({ adventureId, user, encounterId })));
router.post('/adventures/:id/encounters/:encounterId/pause', encounterRoute(({ adventureId, user, encounterId }) => db.pauseEncounter({ adventureId, user, encounterId })));
router.post('/adventures/:id/encounters/:encounterId/resume', encounterRoute(({ adventureId, user, encounterId }) => db.resumeEncounter({ adventureId, user, encounterId })));
// { characterId } — a player (or the DM) takes a party member out of the running fight.
router.post('/adventures/:id/fight/leave', adventureRoute(({ adventureId, user, body }) => db.leaveEncounter({ adventureId, user, characterId: body.characterId })));
router.post('/adventures/:id/encounters/:encounterId/end', encounterRoute(({ adventureId, user, encounterId }) => db.endEncounter({ adventureId, user, encounterId })));
router.post('/adventures/:id/encounters/:encounterId/initiative', encounterRoute(({ adventureId, user, encounterId }) => db.rollEncounterInitiative({ adventureId, user, encounterId })));
router.post('/adventures/:id/combatants/:combatantId/remove', encounterRoute(({ adventureId, user, combatantId }) => db.removeCombatant({ adventureId, user, combatantId })));
// { name, armorClass, hpMax, hpCurrent }: the DM's own name and numbers for a creature.
router.post('/adventures/:id/combatants/:combatantId', encounterRoute(({ adventureId, user, body, combatantId }) =>
  db.updateCombatant({ adventureId, user, combatantId, name: body.name, armorClass: body.armorClass, hpMax: body.hpMax, hpCurrent: body.hpCurrent })));
// { initiative } (empty clears it)
router.post('/adventures/:id/combatants/:combatantId/initiative', encounterRoute(({ adventureId, user, body, combatantId }) =>
  db.setCombatantInitiative({ adventureId, user, combatantId, initiative: body.initiative })));
// { action: damage | heal | tempHp, amount }
router.post('/adventures/:id/combatants/:combatantId/hp', encounterRoute(({ adventureId, user, body, combatantId }) =>
  db.changeCombatantHp({ adventureId, user, combatantId, action: body.action, amount: body.amount })));
// The adventure's own statblocks (homebrew, or catalog monsters changed for it).
router.get('/adventures/:id/statblocks/:statblockId', (req, res) => adventureRoute(({ adventureId, user }) =>
  db.getAdventureStatblock({ adventureId, user, statblockId: req.params.statblockId }))(req, res));
// { draft, basedOn } — a new one.
router.post('/adventures/:id/statblocks', adventureRoute(({ adventureId, user, body }) =>
  db.saveAdventureStatblock({ adventureId, user, draft: body.draft, basedOn: body.basedOn || null })));
// { monster } — a catalog monster copied, to change.
router.post('/adventures/:id/statblocks/copy', adventureRoute(({ adventureId, user, body }) =>
  db.copyMonsterToStatblock({ adventureId, user, monster: body.monster })));
router.post('/adventures/:id/statblocks/:statblockId', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  db.saveAdventureStatblock({ adventureId, user, statblockId: req.params.statblockId, draft: body.draft }))(req, res));
router.post('/adventures/:id/statblocks/:statblockId/delete', (req, res) => adventureRoute(({ adventureId, user }) =>
  db.deleteAdventureStatblock({ adventureId, user, statblockId: req.params.statblockId }))(req, res));
// { all } — this creature's statblock becomes the adventure's own (all: every one of its kind in the encounter).
router.post('/adventures/:id/combatants/:combatantId/customize', (req, res) => adventureRoute(({ adventureId, user, body }) =>
  db.customizeCombatant({ adventureId, user, combatantId: req.params.combatantId, all: Boolean(body.all) }))(req, res));

// Sessions (the adventure's DM, or any DM): { date: 2026-11-22, time: 20:00, hours } in
// Polish time. Booked, moved or cancelled here, they are announced in the
// adventure's Discord thread and its server event follows, as from Discord.
async function sessionRoute(req, res, action) {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body || {};
  const by = { user };
  try {
    const minutes = body.hours === undefined || body.hours === '' || body.hours === null ? null : Math.round(Number(body.hours) * 60);
    const startsAt = action === 'cancel' ? null : require('./rules/schedule').parseDateAndTime(body.date, body.time);
    let result;
    if (action === 'book') result = db.bookSession({ adventureId: req.params.id, by, startsAt, minutes: minutes || db.SESSION_DEFAULT_MINUTES });
    else if (action === 'move') result = db.moveSession({ sessionId: req.params.sessionId, adventureId: Number(req.params.id), by, startsAt, minutes });
    else result = { session: db.cancelSession({ sessionId: req.params.sessionId, adventureId: Number(req.params.id), by }) };
    const kind = { book: 'booked', move: 'moved', cancel: 'cancelled' }[action];
    const announced = await require('./scheduleDiscord').announceSessionChange(kind, result.session, { previousStartsAt: result.previousStartsAt || null })
      .catch(() => ({ posted: false, eventProblem: 'Discord is not reachable' }));
    return res.json({
      ...db.getAdventureTable({ adventureId: Number(req.params.id), user }),
      note: {
        posted: announced.posted,
        eventProblem: announced.eventProblem,
        clashes: (result.dmClashes || []).map(session => session.adventure)
      }
    });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Session change failed:', error);
      return res.status(500).json({ error: 'Could not change the session.' });
    }
    return res.status(/Only this adventure/.test(error.message) ? 403 : 400).json({ error: error.message });
  }
}
router.post('/adventures/:id/sessions', (req, res) => sessionRoute(req, res, 'book'));
router.post('/adventures/:id/sessions/:sessionId', (req, res) => sessionRoute(req, res, 'move'));
router.post('/adventures/:id/sessions/:sessionId/cancel', (req, res) => sessionRoute(req, res, 'cancel'));

// Campaigns (their DM, or any DM, Root included): sessions and players, as
// with /campaign in Discord; changes are announced in the campaign's channel.
router.get('/campaigns', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  return res.json(db.campaignsForPanel(user));
});
async function campaignRoute(req, res, action) {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body || {};
  const by = { user };
  const campaignId = Number(req.params.id);
  try {
    if (action === 'member') {
      const discordId = String(body.discordId || '');
      if (!discordId) throw new Error('Pick a player.');
      const player = db.prepare('SELECT discord_tag FROM players WHERE discord_id = ?').get(discordId);
      db.setCampaignMember({ campaignId, by, discordId, name: player ? player.discord_tag : '', member: body.member !== false });
      return res.json(db.campaignsForPanel(user));
    }
    if (req.params.sessionId) {
      const session = db.getSession(Number(req.params.sessionId));
      if (!session || session.campaignId !== campaignId) throw new Error('That session is not in this campaign.');
    }
    const minutes = body.hours === undefined || body.hours === '' || body.hours === null ? null : Math.round(Number(body.hours) * 60);
    const startsAt = action === 'cancel' ? null : require('./rules/schedule').parseDateAndTime(body.date, body.time);
    let result;
    if (action === 'book') result = db.bookCampaignSession({ campaignId, by, startsAt, minutes: minutes || db.SESSION_DEFAULT_MINUTES });
    else if (action === 'move') result = db.moveSession({ sessionId: Number(req.params.sessionId), by, startsAt, minutes });
    else result = { session: db.cancelSession({ sessionId: Number(req.params.sessionId), by }) };
    const kind = { book: 'booked', move: 'moved', cancel: 'cancelled' }[action];
    const announced = await require('./scheduleDiscord').announceSessionChange(kind, result.session, { previousStartsAt: result.previousStartsAt || null })
      .catch(() => ({ posted: false, eventProblem: 'Discord is not reachable' }));
    return res.json({
      ...db.campaignsForPanel(user),
      note: { posted: announced.posted, eventProblem: announced.eventProblem, clashes: (result.dmClashes || []).map(session => session.adventure) }
    });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Campaign change failed:', error);
      return res.status(500).json({ error: 'Could not change the campaign.' });
    }
    return res.status(/^Only the DM/.test(error.message) ? 403 : 400).json({ error: error.message });
  }
}
router.post('/campaigns/:id/members', (req, res) => campaignRoute(req, res, 'member'));
router.post('/campaigns/:id/sessions', (req, res) => campaignRoute(req, res, 'book'));
router.post('/campaigns/:id/sessions/:sessionId', (req, res) => campaignRoute(req, res, 'move'));
router.post('/campaigns/:id/sessions/:sessionId/cancel', (req, res) => campaignRoute(req, res, 'cancel'));

// ─── The world map ───────────────────────────────────────────────────────
// Everyone logged in sees it through their fog; DMs edit it (markers, the
// grid, the image), and an adventure's DM marks its route.
function mapRoute(handler) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const result = handler({ user, body: req.body || {}, params: req.params });
      // After a change: the map as the changer sees it (or through the player they were looking as).
      return res.json(result || db.getWorldMap({ user, asPlayerId: Number(req.query.asPlayer) || null }));
    } catch (error) {
      if (error instanceof TypeError) {
        console.error('Map change failed:', error);
        return res.status(500).json({ error: 'Could not change the map.' });
      }
      return res.status(/^Only /.test(error.message) ? 403 : /not found/.test(error.message) ? 404 : 400).json({ error: error.message });
    }
  };
}
router.get('/map', mapRoute(() => null));
router.get('/map/image', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  const found = db.getMapImageFile();
  if (!found) return res.status(404).json({ error: 'No map yet.' });
  res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(found.file);
});
router.post('/map/image', express.raw({ type: () => true, limit: db.MAP_MAX_BYTES }), mapRoute(({ user, body }) => { db.saveMapImage({ user, buffer: body }); }));
// The same in pieces (the web server in front refuses big requests): start, pieces, finish.
router.post('/map/uploads', mapRoute(({ user, body }) => db.startMapUpload({ user, size: body.size })));
router.post('/map/uploads/:id/pieces', express.raw({ type: () => true, limit: 600 * 1024 }), (req, res, next) =>
  mapRoute(({ user, body, params }) => db.addMapUploadPiece({ user, uploadId: params.id, offset: req.query.offset, buffer: body }))(req, res, next));
router.post('/map/uploads/:id/finish', mapRoute(({ user, params }) => { db.finishMapUpload({ user, uploadId: params.id }); }));
router.post('/map/grid', mapRoute(({ user, body }) => { db.saveMapGrid({ user, ...body }); }));
router.post('/map/markers', mapRoute(({ user, body }) => { db.saveMapMarker({ user, ...body, id: null }); }));
router.post('/map/markers/:id', mapRoute(({ user, body, params }) => { db.saveMapMarker({ user, ...body, id: params.id }); }));
router.post('/map/markers/:id/delete', mapRoute(({ user, params }) => { db.deleteMapMarker({ user, id: params.id }); }));
router.post('/map/adventures/:id/hexes', mapRoute(({ user, body, params }) => { db.setAdventureHex({ user, adventureId: params.id, hex: body.hex, hexes: body.hexes, on: body.on !== false }); }));
router.post('/map/public-hexes', mapRoute(({ user, body }) => { db.setPublicHex({ user, hex: body.hex, hexes: body.hexes, on: body.on !== false }); }));
router.post('/map/characters/:id/hexes', mapRoute(({ user, body, params }) => { db.setCharacterHex({ user, characterId: params.id, hex: body.hex, hexes: body.hexes, on: body.on !== false }); }));

// ─── The Story Threads board (DMs only) ───────────────────────────────────
// Each change answers with the whole board as it is now.
function storyRoute(change) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    try {
      if (change) change({ user, body: req.body || {}, id: req.params.id });
      return res.json(db.getStoryBoard({ user }));
    } catch (error) {
      if (error instanceof TypeError || error.code) {
        console.error('Story board change failed:', error);
        return res.status(500).json({ error: 'Could not change the board.' });
      }
      return res.status(/^Only DMs/.test(error.message) ? 403 : /was not found/.test(error.message) ? 404 : 400).json({ error: error.message });
    }
  };
}
router.get('/story-threads', storyRoute());
router.post('/story-threads', storyRoute(({ user, body }) => db.saveStoryThread({ ...body, user, id: null })));
router.post('/story-threads/:id', storyRoute(({ user, body, id }) => db.saveStoryThread({ ...body, user, id })));
router.post('/story-threads/:id/delete', storyRoute(({ user, id }) => db.deleteStoryThread({ user, id })));
router.post('/story-quests', storyRoute(({ user, body }) => db.saveStoryQuest({ ...body, user, id: null })));
router.post('/story-quests/:id', storyRoute(({ user, body, id }) => db.saveStoryQuest({ ...body, user, id })));
router.post('/story-quests/:id/move', storyRoute(({ user, body, id }) => db.moveStoryQuest({ ...body, user, id })));
router.post('/story-quests/:id/delete', storyRoute(({ user, id }) => db.deleteStoryQuest({ user, id })));

// Your personal calendar link (needs a Discord account on your player).
router.get('/calendar-link', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const player = Number(user.id) > 0 ? db.prepare('SELECT discord_id FROM players WHERE id = ?').get(Number(user.id)) : null;
  if (!player || !player.discord_id) return res.status(400).json({ error: 'Calendar links come with a Discord account; the Root DM has none.' });
  const links = require('./scheduleDiscord').calendarLinks(player.discord_id);
  if (!links) return res.status(400).json({ error: 'Calendar links need the panel address (PANEL_URL) set on the server.' });
  return res.json(links);
});

// The DM shows a monster's roll to the party.
router.post('/adventures/:id/encounter-rolls/:rollId/reveal', (req, res) => adventureRoute(({ adventureId, user }) =>
  db.revealEncounterRoll({ adventureId, user, rollId: req.params.rollId }))(req, res));
// { roll, mode, critical }
router.post('/adventures/:id/combatants/:combatantId/roll', encounterRoute(({ adventureId, user, body, combatantId }) =>
  db.rollForCombatant({ adventureId, user, combatantId, request: body })));

// Monster imports (DMs): a 5etools file sent in batches by the Monsters tab.
function monsterImportRoute(handler) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    try {
      return res.json(handler({ user, body: req.body || {}, params: req.params }));
    } catch (error) {
      if (error instanceof TypeError) {
        console.error('Monster import failed:', error);
        return res.status(500).json({ error: 'Could not import the monsters.' });
      }
      return res.status(/Only a DM/.test(error.message) ? 403 : 400).json({ error: error.message });
    }
  };
}
// { label, fileName, meta } → { importId }; then { monsters } batches; then finish.
router.post('/monster-imports', monsterImportRoute(({ user, body }) => db.startMonsterImport({ user, label: body.label, fileName: body.fileName, meta: body.meta })));
router.post('/monster-imports/:id/monsters', monsterImportRoute(({ user, body, params }) => db.addImportedMonsters({ user, importId: params.id, monsters: body.monsters })));
router.post('/monster-imports/:id/finish', monsterImportRoute(({ user, params }) => db.finishMonsterImport({ user, importId: params.id })));
router.post('/monster-imports/:id/delete', monsterImportRoute(({ user, params }) => db.deleteMonsterImport({ user, importId: params.id })));

// The DM's running adventures and their open encounters (Monsters tab: "Add to encounter").
router.get('/encounter-targets', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  return res.json({ adventures: db.listEncounterTargets(user) });
});

// { npcId | characterId, target: 'thread' | 'channel', text } — the DM speaks
// as an NPC (or Grimbrandt), a player as their character in the party, in the
// adventure's Discord thread or the speak channel.
router.post('/adventures/:id/message', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body || {};
  try {
    return res.json(await require('./adventureThreads').sayInAdventureThread({
      adventureId: req.params.id, user, npcId: body.npcId, characterId: body.characterId, target: body.target, text: body.text, fileIds: body.fileIds
    }));
  } catch (error) {
    return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
  }
});

// { xp, dmCharacterId, notes, title }
// The character sheet speaks in Discord as the character, with or without an
// adventure: where it can (GET) and { text, adventureId } (POST; no
// adventureId: the speak channel).
function characterSpeakRoute(handler) {
  return async (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      return res.json(await handler({ characterId: Number(req.params.id), user, body }));
    } catch (error) {
      return res.status(adventureErrorStatus(error.message)).json({ error: error.message });
    }
  };
}
router.get('/characters/:id/speak', characterSpeakRoute(({ characterId, user }) =>
  require('./adventureThreads').characterSpeakPlaces({ characterId, user })));
router.post('/characters/:id/speak', characterSpeakRoute(({ characterId, user, body }) =>
  require('./adventureThreads').sayAsCharacter({ characterId, user, adventureId: body.adventureId ? Number(body.adventureId) : null, text: body.text, fileIds: body.fileIds })));

// Files for a post in Discord (postFiles.js), in pieces: start { name, size,
// type } → { fileId, pieceBytes }; each piece as the raw body at ?offset=.
// The post then names them in fileIds.
function postFileRoute(action) {
  return (req, res) => {
    const user = getSessionApiUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    try {
      return res.json(action(user, req));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  };
}
router.post('/post-files', postFileRoute((user, req) => require('./postFiles').startPostFile({ user, ...(req.body || {}) })));
router.post('/post-files/:id/pieces', express.raw({ type: () => true, limit: 600 * 1024 }),
  postFileRoute((user, req) => require('./postFiles').addPostFilePiece({ user, fileId: req.params.id, offset: req.query.offset, buffer: req.body })));

// The speak channel's id and name, for the table's "Send to" choice.
router.get('/speak-channel', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  return res.json(await require('./adventureThreads').speakChannelInfo());
});

// { xp, dmCharacterId, notes, title, loot } — loot as in db/adventureLoot.js.
router.post('/adventures/:id/finish', adventureRoute(({ adventureId, user, body }) => {
  const result = db.finishAdventure({
    adventureId, user, xp: body.xp, dmCharacterId: body.dmCharacterId || null, notes: body.notes, title: body.title, loot: body.loot
  });
  announceAdventureEnd(adventureId);
  // Grimbold's notes in the character threads: purses and parcels.
  const threads = require('./characterThreads');
  result.loot.goldChanges.forEach(change => threads.announceGoldChange(change));
  result.loot.gifts.forEach(gift => threads.announceGift(gift));
  return { ...result, loot: { gold: result.loot.goldChanges.length, items: result.loot.gifts.length, dmGold: result.loot.dmGold } };
}));

// The DM gold bank (gold from finished adventures not yet handed out): the
// user's own, or every bank with gold for the Root DM.
router.get('/dm-gold', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Forbidden.' });
  return res.json({ banks: db.listDmGoldBanks(user) });
});

// { playerId, characterId, cp } — banked gold into one of the DM's characters' purses.
router.post('/dm-gold/give', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const result = db.spendDmGold({ playerId: body.playerId, characterId: body.characterId, cp: body.cp, user });
    require('./characterThreads').announceGoldChange(result.change);
    return res.json({ bank: result.bank, message: `${result.change.character_name}'s purse: ${formatCp(result.change.new_cp)}.` });
  } catch (error) {
    return res.status(error.message === 'Forbidden.' ? 403 : 400).json({ error: error.message });
  }
});

router.post('/adventures/:id/cancel', adventureRoute(({ adventureId, user }) => {
  db.cancelAdventure({ adventureId, user });
  announceAdventureEnd(adventureId);
  return { cancelled: true };
}));

// Server-Sent Events for one character's sheet: a message whenever the
// character changes or rolls (e.g. the DM deals damage from the adventure
// table), so the sheet's HP, spells and items refresh at once.
// data: { character: bool, rolls: bool }
router.get('/characters/:id/live', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const character = db.getCharacterById(Number(req.params.id));
  if (!character) return res.status(404).json({ error: 'Character not found.' });
  if (!db.canRollFor(character, user)) return res.status(403).json({ error: 'Forbidden.' });
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // nginx: send each message straight away.
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const unsubscribe = require('./liveUpdates').subscribe(changes => {
    const changed = changes.some(change => change.kind === 'character' && change.refId === character.id);
    const rolls = changes.some(change => change.kind === 'roll' && change.refId === character.id);
    if (changed || rolls) res.write('data: ' + JSON.stringify({ character: changed, rolls }) + '\n\n');
  });
  // Keeps proxies from closing a quiet connection.
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
  return undefined;
});

// What an adventure's DM may do to a party member's Hit Points.
const DM_VITALS_ACTIONS = ['damage', 'heal', 'tempHp', 'clearTempHp', 'setHp', 'resetHp', 'deathSave', 'stabilize', 'inspiration', 'revertWildShape', 'dismissStarryForm', 'endEffect'];

// HP, rests, death saves, exhaustion and spell slot usage.
router.post('/characters/:id/vitals', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const characterId = Number(req.params.id);
  if (!Number.isSafeInteger(characterId) || characterId <= 0) {
    return res.status(400).json({ error: 'Invalid character ID.' });
  }
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (!rules.VITALS_ACTIONS.includes(body.action)) {
    return res.status(400).json({ error: 'Unknown vitals action.' });
  }

  try {
    const result = db.transaction(() => {
      const character = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId);
      if (!character) return { status: 404, error: 'Character not found.' };
      // The owner and admins; the DM of a running adventure with this character
      // in the party can change Hit Points from the adventure table.
      const ownsOrAdmin = isAdmin(user) || character.player_id === user.id;
      if (!ownsOrAdmin && !(DM_VITALS_ACTIONS.includes(body.action) && db.canRollFor(character, user))) {
        return { status: 403, error: 'Forbidden.' };
      }

      let sheetData = {};
      try {
        sheetData = JSON.parse(character.sheet_data || '{}') || {};
      } catch {
        return { status: 500, error: 'Could not read character sheet data.' };
      }
      const context = vitalsContextFor(character, sheetData);
      if (!context) return { status: 400, error: 'This character has no valid class levels to calculate Hit Points from.' };

      const outcome = rules.applyVitalsAction(
        rules.normalizeVitals(sheetData, context.hpMax),
        body.action,
        body,
        context
      );
      const spellEffects = db.spellEffectsOfVitals(character, sheetData, body.action, body, outcome);
      const itemEffects = db.magicItemEffectsOfVitals(sheetData, body.action);
      // Rests end the buff spells on the character (Bless, Mage Armor after a Long Rest).
      const nextSheet = db.spellEffectsAfterRest({
        ...sheetData, ...outcome.vitals, hpMax: outcome.hpMax, spellcasting: spellEffects.spellcasting, magicItems: itemEffects.magicItems
      }, body.action);
      db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?').run(JSON.stringify(nextSheet), characterId);
      // Wild Companion's familiar leaves at a Long Rest.
      if (body.action === 'longRest') db.familiarAfterLongRest(character);
      // Concentration lost (0 HP): the spells it held on others end too.
      db.pruneSpellEffects();
      return {
        vitals: { ...rules.buildVitalsView(outcome.vitals, context, outcome.hpMax), spellEffects: db.spellEffectsView(nextSheet) },
        events: outcome.events,
        rolls: outcome.rolls || (outcome.roll ? [{ die: 'd20', roll: outcome.roll }] : []),
        healed: outcome.healed,
        concentration: spellEffects.concentration,
        magicItemsRegained: itemEffects.regained
      };
    })();
    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.json(result);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Rules data the character creator needs to render its choices.
router.get('/rules/creation', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });

  const classes = Object.fromEntries(Object.entries(rules.ALL_CLASSES).map(([name, data]) => [name, {
    hitDie: data.hitDie,
    primaryAbilities: data.primaryAbilities,
    savingThrows: data.savingThrows,
    skillChoices: data.skillChoices,
    toolProficiencies: data.toolProficiencies,
    armorTraining: data.armorTraining,
    weaponProficiencies: data.weaponProficiencies,
    startingEquipment: data.startingEquipment,
    featuresByLevel: Object.fromEntries(Object.entries(data.featuresByLevel)
      .filter(([level]) => Number(level) <= rules.STARTING_LEVEL))
  }]));
  return res.json({
    startingLevel: rules.STARTING_LEVEL,
    abilities: rules.ABILITIES,
    skills: rules.SKILL_NAMES,
    languages: rules.STANDARD_LANGUAGES.filter(language => language !== 'Common'),
    languageChoices: rules.STARTING_LANGUAGE_CHOICES,
    // Rare languages a lineage may take at creation ({ 'Elf:Drow': ['Undercommon'] }).
    lineageLanguages: rules.LINEAGE_LANGUAGES,
    classes,
    subclasses: rules.DND_CLASSES_AND_SUBCLASSES,
    backgrounds: rules.BACKGROUNDS,
    species: rules.DND_SPECIES_DATA,
    speciesOptions: rules.SPECIES_OPTIONS,
    sizeOptions: Object.fromEntries(rules.DND_SPECIES.map(name => [name, rules.sizeOptions(name)])),
    originFeats: rules.ORIGIN_FEATS,
    toolCategories: rules.TOOL_CATEGORIES,
    generationMethods: rules.GENERATION_METHODS,
    pointBuyCosts: rules.POINT_BUY_COSTS,
    totalPointBuyPoints: rules.TOTAL_POINT_BUY_POINTS,
    standardArray: rules.STANDARD_ARRAY,
    standardArraySuggestions: rules.STANDARD_ARRAY_SUGGESTIONS,
    fightingStyles: rules.FIGHTING_STYLE_NAMES,
    // Blessed Warrior (Paladin), Druidic Warrior (Ranger): instead of a Fighting Style feat.
    classFightingStyles: rules.CLASS_FIGHTING_STYLE_OPTIONS,
    // Choices from class features up to the starting level, and the subclass's at level 3.
    classFeatureChoices: Object.fromEntries(Object.keys(rules.ALL_CLASSES).map(name => [name,
      Array.from({ length: rules.STARTING_LEVEL }, (_, index) => rules.featuresAtLevel(name, null, index + 1)).flat()])),
    subclassFeatureChoices: Object.fromEntries(Object.entries(rules.DND_CLASSES_AND_SUBCLASSES).flatMap(([name, subclasses]) =>
      subclasses.map(subclass => [subclass, rules.featuresAtLevel(name, subclass, rules.STARTING_LEVEL).filter(feature => feature.source === subclass)]))),
    fightingStyleClasses: rules.FIGHTING_STYLE_FEATURE_LEVELS
  });
});

function buildCharacterFromBody(body) {
  const request = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  return rules.buildStartingCharacter({
    ...request,
    className: request.className === undefined ? request.character_class : request.className
  });
}

// Validates a creation request without saving it; the creator uses this for its live summary.
router.post('/characters/preview', (req, res) => {
  if (!getSessionApiUser(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json({ character: buildCharacterFromBody(req.body) });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

router.post('/characters/create', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (user.id <= 0) return res.status(403).json({ error: 'A player account is required to create a character.' });

  let character;
  try {
    character = buildCharacterFromBody(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  try {
    const characterId = db.insertStartingCharacter(user.id, character);
    return res.json({ success: true, characterId });
  } catch (error) {
    console.error('Character creation failed:', error);
    return res.status(500).json({ error: 'Could not create character.' });
  }
});

// Resets an existing character to a new build from the creator (owner or admin).
router.post('/characters/:id/rebuild', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  let character;
  try {
    character = buildCharacterFromBody(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  try {
    const characterId = db.rebuildCharacter({ id: req.params.id, player_id: user.id, is_admin: isAdmin(user), character });
    return res.json({ success: true, characterId });
  } catch (error) {
    if (error.message === 'Forbidden.') return res.status(403).json({ error: error.message });
    if (error.message === 'Character not found.') return res.status(404).json({ error: error.message });
    if (error.message === 'Invalid character ID.') return res.status(400).json({ error: error.message });
    console.error('Character reset failed:', error);
    return res.status(500).json({ error: 'Could not reset the character.' });
  }
});

router.post('/characters/:id/abilities', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const characterId = Number(req.params.id);
  if (!Number.isSafeInteger(characterId) || characterId <= 0) {
    return res.status(400).json({ error: 'Invalid character ID.' });
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body
    : {};
  const abilityScores = body.abilities || body.scores;
  const abilities = DND_DATA.abilityScores;
  if (
    !abilityScores ||
    typeof abilityScores !== 'object' ||
    Array.isArray(abilityScores) ||
    abilities.some(ability => !Number.isInteger(abilityScores[ability]) ||
      abilityScores[ability] < 1 || abilityScores[ability] > 30)
  ) {
    return res.status(400).json({ error: 'Ability scores must be whole numbers from 1 to 30.' });
  }

  try {
    const update = db.transaction(() => {
      const character = db.prepare(
        'SELECT id, player_id, sheet_data FROM characters WHERE id = ?'
      ).get(characterId);
      if (!character) return { error: 'not_found' };
      if (!isAdmin(user) && character.player_id !== user.id) {
        return { error: 'forbidden' };
      }

      let sheetData = {};
      if (character.sheet_data) {
        try {
          sheetData = JSON.parse(character.sheet_data);
        } catch {
          throw new Error('Stored character sheet data is invalid JSON.');
        }
        if (!sheetData || typeof sheetData !== 'object' || Array.isArray(sheetData)) {
          throw new Error('Stored character sheet data must be an object.');
        }
      }
      sheetData.abilities = Object.fromEntries(abilities.map(ability => [
        ability, abilityScores[ability]
      ]));
      sheetData.generationMethod = 'Manual/Rolled';
      delete sheetData.pointBuy;
      db.prepare('UPDATE characters SET sheet_data = ? WHERE id = ?')
        .run(JSON.stringify(sheetData), characterId);
      return { abilities: sheetData.abilities };
    });
    const result = update();
    if (result.error === 'not_found') {
      return res.status(404).json({ error: 'Character not found.' });
    }
    if (result.error === 'forbidden') {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    return res.json({ success: true, abilities: result.abilities });
  } catch (error) {
    if (
      error.message === 'Stored character sheet data is invalid JSON.' ||
      error.message === 'Stored character sheet data must be an object.'
    ) {
      console.error(`Unable to update abilities for character ${characterId}:`, error);
      return res.status(500).json({ error: 'Could not read stored character sheet data.' });
    }
    console.error(`Unable to save abilities for character ${characterId}:`, error);
    return res.status(500).json({ error: 'Could not save character abilities.' });
  }
});

router.post('/characters/:id/sheet', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const characterId = Number(req.params.id);
  if (!Number.isSafeInteger(characterId) || characterId <= 0) {
    return res.status(400).json({ error: 'Invalid character ID.' });
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body
    : {};
  const { name, species, character_class, subclass } = body;
  for (const [field, value] of Object.entries({ name, species, character_class, subclass })) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return res.status(400).json({ error: `${field} must be a string.` });
    }
  }
  const sheetData = body.sheetData === undefined || body.sheetData === null
    ? {}
    : body.sheetData;
  if (typeof sheetData !== 'object' || Array.isArray(sheetData)) {
    return res.status(400).json({ error: 'sheetData must be an object.' });
  }

  try {
    const updated = db.updateCharacterSheet({
      id: characterId,
      player_id: user.id,
      is_admin: isAdmin(user),
      name,
      race: species,
      class_name: character_class,
      subclass,
      sheet_data: JSON.stringify(sheetData)
    });
    if (updated.changes !== 1) {
      return res.status(404).json({ error: 'Character not found.' });
    }
    return res.json({ success: true, message: 'Character sheet saved successfully.' });
  } catch (error) {
    if (error.message === 'Character not found.') {
      return res.status(404).json({ error: error.message });
    }
    if (error.message === 'Forbidden.') {
      return res.status(403).json({ error: error.message });
    }
    if (
      error.message === 'Invalid character ID.' ||
      error.message === 'Character name cannot be empty.' ||
      error.message === 'Character sheet data must be an object.' ||
      error.message === 'Invalid character sheet data.' ||
      error.message === 'Ability scores must be whole numbers from 1 to 30.' ||
      error.message.startsWith('Species, class and subclass') ||
      error.message.startsWith('Invalid species ') ||
      error.message.startsWith('Invalid class ') ||
      error.message.startsWith('Invalid subclass ')
    ) {
      return res.status(400).json({ error: error.message });
    }

    console.error('Character sheet update failed:', error);
    return res.status(500).json({ error: 'Could not save character sheet.' });
  }
});

// ─── Purses ─────────────────────────────────────────────────────────────────
// The owner or an admin edits a purse in gold, silver and copper; each change
// is logged and Grimbold notes it in the character's thread.

function goldErrorStatus(message) {
  if (message === 'Forbidden.') return 403;
  if (message === 'Character not found.') return 404;
  return 400;
}

router.get('/characters/:id/gold', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    return res.json(db.getCharacterPurse({ characterId: req.params.id, user }));
  } catch (error) {
    return res.status(goldErrorStatus(error.message)).json({ error: error.message });
  }
});

// { gp, sp, cp, reason }
router.post('/characters/:id/gold', async (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  try {
    const change = db.setCharacterPurse({ characterId: req.params.id, user, coins: { gp: body.gp, sp: body.sp, cp: body.cp }, reason: body.reason });
    // Wait a moment for Grimbold's note, so the panel can say whether it went out.
    const threads = require('./characterThreads');
    const note = await threads.withinTime(threads.announceGoldChange(change));
    return res.json({ ...db.getCharacterPurse({ characterId: req.params.id, user }), formatted: formatCp(change.new_cp), note });
  } catch (error) {
    if (error instanceof TypeError) {
      console.error('Purse update failed:', error);
      return res.status(500).json({ error: 'Could not update the purse.' });
    }
    return res.status(goldErrorStatus(error.message)).json({ error: error.message });
  }
});

// { itemName, characterId } — reserve a shelf item with a 10% deposit.
router.post('/shop/reserve', (req, res) => {
  const player = getSessionPlayer(req);
  if (!player) return res.status(401).json({ error: 'Unauthorized' });
  const { itemName, characterId } = req.body || {};
  try {
    const result = shop.reserveItem({ itemName, characterId, playerId: player.id, buyerDiscordId: player.discord_id });
    require('./characterThreads').announceReservation('reserved', result.reservation);
    // And for everyone, in the shop channel.
    void require('./shopAnnouncements').announceReservationInShop('reserved', result.reservation, { priceCp: result.priceCp, by: player.discord_tag });
    return res.json({ ...result, depositFormatted: formatCp(result.reservation.depositCp), purseFormatted: formatCp(result.purseCp) });
  } catch (error) {
    if (error instanceof shop.PurchaseError) return res.status(400).json({ error: error.message });
    console.error('Reservation failed:', error);
    return res.status(500).json({ error: 'Could not reserve the item.' });
  }
});

// A player gives up a reservation (deposit kept); a DM cancelling refunds it.
router.post('/shop/reservations/:id/cancel', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const reservation = db.cancelReservation({ reservationId: req.params.id, user });
    require('./characterThreads').announceReservation(reservation.status === 'refunded' ? 'refunded' : 'cancelled', reservation);
    void require('./shopAnnouncements').announceReservationInShop('released', reservation);
    return res.json({ reservation });
  } catch (error) {
    return res.status(error.message === 'Forbidden.' ? 403 : 400).json({ error: error.message });
  }
});

// A DM buys as a Notable NPC, as a gift for a character (shop.js purchaseAsNpc).
router.post('/shop/buy-as-npc', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only a DM buys as an NPC.' });
  const { itemName, npcId, quantity, giftToCharacterId, giftNote } = req.body || {};
  try {
    const result = shop.purchaseAsNpc({
      itemName, npcId, user, giftToCharacterId, giftNote,
      quantity: quantity === undefined ? 1 : Number(quantity)
    });
    require('./characterThreads').announceGift(result.gift);
    if (result.refundedReservation) require('./characterThreads').announceReservation('refunded', result.refundedReservation);
    void sendGrimboldShopEmbed({
      channelId: require('./shopAnnouncements').shopChannelId(),
      item: result.item, character: null, npc: result.npc, quantity: result.quantity, buyerTag: null,
      discountPercent: 0, finalUnitPriceCp: result.finalUnitPriceCp, totalCostCp: result.totalCostCp,
      giftTo: result.gift.to.name,
      giftNote: result.gift.note
    });
    return res.json({ success: true, transaction: { ...result, totalCostFormatted: formatCp(result.totalCostCp) } });
  } catch (error) {
    if (error instanceof shop.PurchaseError) return res.status(400).json({ error: error.message });
    console.error('NPC purchase failed:', error);
    return res.status(500).json({ error: 'Purchase failed.' });
  }
});

// The NPCs a DM can buy as: those they can see.
router.get('/shop/npc-buyers', (req, res) => {
  const user = getSessionApiUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(user)) return res.status(403).json({ error: 'Only a DM buys as an NPC.' });
  return res.json({ npcs: db.listNpcBuyers(user) });
});

router.post('/shop/buy', async (req, res) => {
  const player = getSessionPlayer(req);
  if (!player) return res.status(401).json({ error: 'Unauthorized' });

  const { itemName, characterId, quantity, giftToCharacterId, giftNote } = req.body || {};
  if (typeof itemName !== 'string' || !itemName.trim() ||
      characterId === undefined || characterId === null || characterId === '') {
    return res.status(400).json({ error: 'Missing item name or character.' });
  }

  const parsedCharacterId = Number(characterId);
  if (!Number.isSafeInteger(parsedCharacterId) || parsedCharacterId <= 0) {
    return res.status(400).json({ error: 'Invalid character.' });
  }
  if (quantity !== undefined &&
      (!Number.isSafeInteger(Number(quantity)) || Number(quantity) <= 0)) {
    return res.status(400).json({ error: 'Invalid quantity.' });
  }

  try {
    const result = shop.purchaseItem({
      itemName,
      quantity: quantity === undefined ? 1 : Number(quantity),
      buyerTag: player.discord_tag,
      buyerDiscordId: player.discord_id,
      characterId: parsedCharacterId,
      playerId: player.id,
      giftToCharacterId: giftToCharacterId || null,
      giftNote
    });

    const channelId = require('./shopAnnouncements').shopChannelId();
    // Grimbold's receipt in the character's own thread.
    require('./characterThreads').announcePurchase(result, { buyerTag: player.discord_tag });
    // A gift: Grimbold hands it over in the recipient's thread too.
    if (result.gift) require('./characterThreads').announceGift(result.gift);
    // The last one went to someone else: the reserver gets their deposit back.
    if (result.refundedReservation) require('./characterThreads').announceReservation('refunded', result.refundedReservation);
    void sendGrimboldShopEmbed({
      channelId,
      item: result.item,
      character: result.character,
      quantity: result.quantity,
      buyerTag: player.discord_tag,
      discountPercent: result.discountPercent,
      finalUnitPriceCp: result.finalUnitPriceCp,
      totalCostCp: result.totalCostCp,
      giftTo: result.gift ? result.gift.to.name : null,
      giftNote: result.gift ? result.gift.note : ''
    });

    return res.json({
      success: true,
      transaction: {
        ...result,
        totalCostFormatted: formatCp(result.totalCostCp),
        remainingPurseFormatted: formatCp(result.character.gold_cp)
      }
    });
  } catch (error) {
    if (error instanceof shop.PurchaseError) {
      return res.status(400).json({ error: error.message });
    }

    console.error('Web shop purchase failed:', error);
    return res.status(500).json({ error: 'Purchase failed.' });
  }
});

module.exports = router;

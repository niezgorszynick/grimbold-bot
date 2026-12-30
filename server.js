// server.js — Admin panel routes: authentication, form actions (shop, catalog,
// restock, players, characters, adventures) and the page itself (views/adminPage.js).
const express = require('express');
const path = require('path');
const router = express.Router();
const { REST, Routes, EmbedBuilder } = require('discord.js');
const db = require('./db');
const { coinsToCp } = require('./currency');
const { escapeHtml } = require('./views/helpers');
const renderAdminPage = require('./views/adminPage');
const { loadSessionUser, isAdmin, isRootAdmin } = require('./auth');
const { restockShop } = require('./restock');

// Parse form and JSON bodies
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

function requireAuth(req, res, next) {
  const user = loadSessionUser(req);
  if (!user) {
    req.session = null;
    // A link into the panel (a sheet, a tab) is kept so login can return to it.
    const target = req.method === 'GET' ? req.originalUrl || '' : '';
    return res.redirect(target && target !== '/admin' && target !== '/admin/'
      ? '/login?next=' + encodeURIComponent(target)
      : '/login');
  }
  // Keep the session in step with role or tag changes made by an admin.
  req.session.user = { id: user.id, discord_tag: user.discord_tag, role: user.role };
  return next();
}

function requireAdmin(req, res, next) {
  if (isAdmin(req.session.user)) return next();
  return res.status(403).send('Forbidden: Dungeon Master privileges required.');
}

function requireRootAdmin(req, res, next) {
  if (isRootAdmin(req.session.user)) return next();
  return res.status(403).send('Forbidden: Only the emergency admin can manage account passwords and roles.');
}

// The panel forms a shop manager may send (besides the DMs).
const SHOP_MANAGER_POSTS = [
  /^\/restock(-settings)?$/, /^\/artisans\//, /^\/shop-events\//,
  /^\/items\/(add|update)$/, /^\/catalog\/(add|update|review|delete)$/
];

router.use(requireAuth);
router.use((req, res, next) => {
  // Every panel form POST is a DM action; players change their characters through /api.
  // Art editors (players the DMs chose) tag art as DMs do.
  // Art editors (players the DMs chose) tag art as DMs do; a player their own uploads.
  if (req.method === 'POST' && ['/art/update', '/art/delete'].includes(req.path) && db.canEditArtImage(req.session.user, req.body && req.body.id)) return next();
  // Legends: every route here changes something, so only those who edit the
  // tab, DMs or not (other DMs and the read-only players are refused).
  if (req.path.startsWith('/legends/')) {
    return db.canEditLegends(req.session.user) ? next() : res.status(403).send('Forbidden.');
  }
  // DM gold: players who run adventures hand out their own (db/adventureLoot.js checks).
  if (req.method === 'POST' && req.path === '/adventures/dm-gold') return next();
  // Shop managers (players on the Root DM's list) run the catalog, the restock
  // and the shelf as DMs do.
  if (req.method === 'POST' && SHOP_MANAGER_POSTS.some(pattern => pattern.test(req.path)) && db.canManageShop(req.session.user)) return next();
  return req.method === 'POST' ? requireAdmin(req, res, next) : next();
});

// Client scripts for the admin panel (only files listed here are served).
const ADMIN_ASSETS = {
  'character-creator.js': path.join(__dirname, 'public', 'character-creator.js'),
  'character-vitals.js': path.join(__dirname, 'public', 'character-vitals.js'),
  'admin.css': path.join(__dirname, 'public', 'admin.css'),
  'admin-ui.js': path.join(__dirname, 'public', 'admin-ui.js'),
  'sheet-debug.js': path.join(__dirname, 'public', 'sheet-debug.js'),
  'character-levelup.js': path.join(__dirname, 'public', 'character-levelup.js'),
  'character-spells.js': path.join(__dirname, 'public', 'character-spells.js'),
  'character-magic-items.js': path.join(__dirname, 'public', 'character-magic-items.js'),
  'character-items.js': path.join(__dirname, 'public', 'character-items.js'),
  'character-inventory.js': path.join(__dirname, 'public', 'character-inventory.js'),
  'gift-form.js': path.join(__dirname, 'public', 'gift-form.js'),
  'character-combat.js': path.join(__dirname, 'public', 'character-combat.js'),
  'adventure-table.js': path.join(__dirname, 'public', 'adventure-table.js'),
  'campaigns.js': path.join(__dirname, 'public', 'campaigns.js'),
  'world-map.js': path.join(__dirname, 'public', 'world-map.js'),
  'story-threads.js': path.join(__dirname, 'public', 'story-threads.js'),
  'lineup.js': path.join(__dirname, 'public', 'lineup.js'),
  'dice.js': path.join(__dirname, 'public', 'dice.js'),
  'character-purse.js': path.join(__dirname, 'public', 'character-purse.js'),
  'feature-choices.js': path.join(__dirname, 'public', 'feature-choices.js'),
  'character-features.js': path.join(__dirname, 'public', 'character-features.js'),
  'subclass-features.js': path.join(__dirname, 'public', 'subclass-features.js'),
  'rules-text.js': path.join(__dirname, 'public', 'rules-text.js'),
  'character-live.js': path.join(__dirname, 'public', 'character-live.js'),
  'level-log.js': path.join(__dirname, 'public', 'level-log.js'),
  'sheet-sections.js': path.join(__dirname, 'public', 'sheet-sections.js'),
  'sheet-mode.js': path.join(__dirname, 'public', 'sheet-mode.js'),
  'sheet-help.js': path.join(__dirname, 'public', 'sheet-help.js'),
  'character-proficiencies.js': path.join(__dirname, 'public', 'character-proficiencies.js'),
  'character-wild-shape.js': path.join(__dirname, 'public', 'character-wild-shape.js'),
  'character-familiar.js': path.join(__dirname, 'public', 'character-familiar.js'),
  'auctions.js': path.join(__dirname, 'public', 'auctions.js'),
  'character-speak.js': path.join(__dirname, 'public', 'character-speak.js'),
  'discord-editor.js': path.join(__dirname, 'public', 'discord-editor.js'),
  'discord-preview.js': path.join(__dirname, 'public', 'discord-preview.js'),
  'npc-voice.js': path.join(__dirname, 'public', 'npc-voice.js'),
  'post-files.js': path.join(__dirname, 'public', 'post-files.js'),
  'xmas-banner.js': path.join(__dirname, 'public', 'xmas-banner.js'),
  'xmas-sprites.png': path.join(__dirname, 'public', 'xmas-sprites.png')
};
router.get('/assets/:file', (req, res) => {
  const file = Object.hasOwn(ADMIN_ASSETS, req.params.file) ? ADMIN_ASSETS[req.params.file] : null;
  if (!file) return res.status(404).send('Not found');
  return res.sendFile(file);
});



// ─── POST ENDPOINTS: OPERATIONS & DISCORD ───────────────────────────────────

// Restock Engine settings: party level (or worked out from the characters),
// magic items per rarity, scroll case size and price fluctuation.
router.post('/restock-settings', (req, res) => {
  try {
    db.saveRestockConfig({ ...req.body, party_level_auto: req.body.party_level_auto === '1' });
    res.redirect('/admin?tab=restock&status=settings_updated');
  } catch (err) {
    res.redirect(`/admin?tab=restock&err=${encodeURIComponent(err.message)}`);
  }
});

// Artisans and their goods, and weekly shop events (db/artisans.js).
// The handler returns the artisan to keep open (its card folds otherwise).
const artisanRoute = (handler, anchor) => (req, res) => {
  try {
    const open = anchor === 'artisans' ? Number(handler(req.body)) || '' : (handler(req.body), '');
    res.redirect(`/admin?tab=restock&status=settings_updated${open ? `&artisan=${open}` : ''}#${anchor}`);
  } catch (err) {
    res.redirect(`/admin?tab=restock&err=${encodeURIComponent(err.message)}#${anchor}`);
  }
};
router.post('/artisans/save', artisanRoute(body => db.saveArtisan({ ...body, active: body.active === '1' }), 'artisans'));
router.post('/artisans/delete', artisanRoute(body => { db.deleteArtisan(body.id); return null; }, 'artisans'));
router.post('/artisans/goods/save', artisanRoute(body => { db.saveArtisanGood(body); return body.artisan_id; }, 'artisans'));
router.post('/artisans/goods/delete', artisanRoute(body => { db.deleteArtisanGood(body.id); return body.artisan_id; }, 'artisans'));
router.post('/shop-events/save', artisanRoute(body => db.saveShopEvent({ ...body, active: body.active === '1' }), 'shop-events'));
router.post('/shop-events/delete', artisanRoute(body => db.deleteShopEvent(body.id), 'shop-events'));

// Settings (the Root DM): the lists of players who get more than their role
// gives them (views/tabs/settings.js).
router.post('/settings/lists', requireRootAdmin, (req, res) => {
  const entry = require('./views/tabs/settings').PERMISSION_LISTS.find(list => list.key === req.body.key);
  if (!entry) return res.status(400).send('Unknown setting.');
  try {
    entry.save(req.body.discord_ids || '');
    return res.redirect(`/admin?tab=settings&status=settings_saved#${entry.key}`);
  } catch (err) {
    return res.redirect(`/admin?tab=settings&err=${encodeURIComponent(err.message)}#${entry.key}`);
  }
});

// Settings (the Root DM): the Christmas banner on the Character sheet tab.
router.post('/settings/xmas-banner', requireRootAdmin, (req, res) => {
  db.setXmasBannerOn(req.body.on === '1');
  res.redirect('/admin?tab=settings&status=settings_saved#xmas_banner');
});

// Manual restock from the panel
router.post('/restock', async (req, res) => {
  try {
    await restockShop();
    res.redirect('/admin?tab=items&status=restocked');
  } catch (err) {
    console.error('Manual restock failed:', err);
    res.status(500).send(`Restock failed: ${escapeHtml(err.message)} <br><a href="/admin?tab=items">Back</a>`);
  }
});

// Send a custom message to a Discord channel
router.post('/message', async (req, res) => {
  try {
    const { title, message, as_embed } = req.body;
    const channelId = process.env.ANNOUNCEMENT_CHANNEL_ID;
    const token = process.env.DISCORD_TOKEN;

    if (!token || !channelId) {
      throw new Error('Missing DISCORD_TOKEN or ANNOUNCEMENT_CHANNEL_ID in .env configuration.');
    }

    const trimmedMsg = (message || '').trim();
    if (!trimmedMsg) {
      throw new Error('Message body cannot be empty.');
    }

    const rest = new REST({ version: '10' }).setToken(token);

    let payload = {};
    if (as_embed === '1') {
      const embed = new EmbedBuilder()
        .setTitle(title ? title.trim() : "📜 Grimbold's Notice")
        .setColor(0xD4AF37)
        .setDescription(trimmedMsg)
        .setFooter({ text: "Grimbold the Shopkeeper" })
        .setTimestamp();

      payload = { embeds: [embed.toJSON()] };
    } else {
      payload = { content: trimmedMsg };
    }

    await rest.post(Routes.channelMessages(channelId), { body: payload });
    res.redirect('/admin?status=message_sent');
  } catch (err) {
    console.error('Failed to send Discord message:', err);
    res.status(400).send(`Failed to send message: ${escapeHtml(err.message)} <br><a href="/admin">Back</a>`);
  }
});

// ─── POST ENDPOINTS: PARTY LEVEL & ITEMS ────────────────────────────────────

router.post('/party-level', (req, res) => {
  const level = parseInt(req.body.party_level, 10);
  if (!isNaN(level) && level >= 1 && level <= 20) {
    db.setPartyLevel(level);
  }
  res.redirect('/admin?tab=items&status=level_updated');
});

router.post('/items/add', (req, res) => {
  try {
    const { name, category, price, stock, description } = req.body;
    db.addItem({
      name,
      category,
      price: parseInt(price, 10),
      stock: stock === '' ? null : parseInt(stock, 10),
      description,
      is_active: 1
    });
    res.redirect('/admin?tab=items&status=item_added');
  } catch (err) {
    res.status(400).send(`Error adding item: ${escapeHtml(err.message)} <br><a href="/admin?tab=items">Back</a>`);
  }
});

router.post('/items/update', (req, res) => {
  const { id, action, value } = req.body;
  const itemId = parseInt(id, 10);
  if (action === 'edit') {
    try {
      db.updateShelfItem({ id: itemId, price: req.body.price, stock: req.body.stock });
      return res.redirect('/admin?tab=items&status=item_updated');
    } catch (err) {
      return res.status(400).send(`Error changing item: ${escapeHtml(err.message)} <br><a href="/admin?tab=items">Back</a>`);
    }
  }
  if (action === 'toggle') db.setActive(itemId, parseInt(value, 10));
  if (action === 'delete') db.deleteItem(itemId);
  res.redirect('/admin?tab=items');
});

// ─── POST ENDPOINTS: CATALOG ────────────────────────────────────────────────

// POST /admin/adventures/start — open an adventure by hand (no Discord thread)
router.post('/adventures/start', (req, res) => {
  try {
    const id = db.startAdventure({ title: req.body.title, dmPlayerId: req.body.dm_player_id || null });
    res.redirect(`/admin?tab=adventures&table=${id}`);
  } catch (err) {
    res.redirect(`/admin?tab=adventures&err=${encodeURIComponent(err.message)}`);
  }
});

// POST /admin/adventures/add-thread — open an adventure from a Discord thread
// the bot didn't pick up by itself (a pasted link or ID).
router.post('/adventures/add-thread', async (req, res) => {
  try {
    const adventure = await require('./adventureThreads').addAdventureThread({
      thread: req.body.thread, dmPlayerId: req.body.dm_player_id || null, announce: req.body.announce === '1'
    });
    res.redirect(`/admin?tab=adventures&table=${adventure.id}`);
  } catch (err) {
    res.redirect(`/admin?tab=adventures&err=${encodeURIComponent(err.message)}`);
  }
});

// POST /admin/adventures/dm-gold — banked DM gold (from finished adventures)
// into one of the DM's own characters' purses (db/adventureLoot.js).
router.post('/adventures/dm-gold', (req, res) => {
  try {
    const cp = require('./currency').parseGpToCp(String(req.body.gp || '').replace(',', '.'));
    const result = db.spendDmGold({ playerId: req.body.player_id, characterId: req.body.character_id, cp, user: req.session.user });
    require('./characterThreads').announceGoldChange(result.change);
    res.redirect('/admin?tab=adventures&status=dm_gold_given');
  } catch (err) {
    res.redirect(`/admin?tab=adventures&err=${encodeURIComponent(err.message)}`);
  }
});

// POST /admin/catalog/add — add a catalog item (price in gp/sp/cp)
router.post('/catalog/add', (req, res) => {
  try {
    const { name, category, tier, pp, gp, ep, sp, cp, description, min_level, min_stock, max_stock, rarity, availability } = req.body;

    const valPp = parseInt(pp, 10) || 0;
    const valGp = parseInt(gp, 10) || 0;
    const valEp = parseInt(ep, 10) || 0;
    const valSp = parseInt(sp, 10) || 0;
    const valCp = parseInt(cp, 10) || 0;

    if (valPp < 0 || valGp < 0 || valEp < 0 || valSp < 0 || valCp < 0) {
      throw new Error('Currency values cannot be negative.');
    }

    const totalCp = (valPp * 1000) + (valGp * 100) + (valEp * 50) + (valSp * 10) + valCp;

    if (totalCp < 1) {
      throw new Error('Total base price must be at least 1 copper piece (1 cp).');
    }

    const added = db.addCatalogItem({
      name,
      category,
      tier,
      base_price_cp: totalCp,
      description,
      min_level,
      min_stock,
      max_stock,
      rarity,
      availability
    });

    // "Add, then set what it does": on to the new item's editors.
    res.redirect(req.body.next === 'mechanics'
      ? `/admin?tab=catalog&edit_catalog=${Number(added.lastInsertRowid)}&status=catalog_added#catalog-mechanics`
      : '/admin?tab=catalog&status=catalog_added');
  } catch (err) {
    res.redirect(`/admin?tab=catalog&err=${encodeURIComponent(err.message)}`);
  }
});

// POST /admin/catalog/update — update a catalog item (price in gp/sp/cp)
router.post('/catalog/update', (req, res) => {
  try {
    const { id, name, category, tier, pp, gp, ep, sp, cp, description, min_level, min_stock, max_stock, rarity, availability } = req.body;

    const valPp = parseInt(pp, 10) || 0;
    const valGp = parseInt(gp, 10) || 0;
    const valEp = parseInt(ep, 10) || 0;
    const valSp = parseInt(sp, 10) || 0;
    const valCp = parseInt(cp, 10) || 0;

    if (valPp < 0 || valGp < 0 || valEp < 0 || valSp < 0 || valCp < 0) {
      throw new Error('Currency values cannot be negative.');
    }

    const totalCp = (valPp * 1000) + (valGp * 100) + (valEp * 50) + (valSp * 10) + valCp;

    if (totalCp < 1) {
      throw new Error('Total base price must be at least 1 copper piece (1 cp).');
    }

    db.updateCatalogItem({
      id,
      name,
      category,
      tier,
      base_price_cp: totalCp,
      description,
      min_level,
      min_stock,
      max_stock,
      rarity,
      availability
    });

    res.redirect('/admin?tab=catalog&status=catalog_updated');
  } catch (err) {
    res.redirect(`/admin?tab=catalog&err=${encodeURIComponent(err.message)}`);
  }
});

// POST /admin/catalog/review — apply the suggested rarity, price and
// availability to the ticked catalog rows (ids).
router.post('/catalog/review', (req, res) => {
  try {
    const changed = db.applyCatalogRarityReview(req.body.ids === undefined ? [] : [].concat(req.body.ids));
    res.redirect(`/admin?tab=catalog&status=catalog_reviewed&changed=${changed}`);
  } catch (err) {
    res.redirect(`/admin?tab=catalog&review=1&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/catalog/delete', (req, res) => {
  try {
    const { id } = req.body;
    db.deleteCatalogItem(id);
    res.redirect('/admin?tab=catalog&status=catalog_deleted');
  } catch (err) {
    res.status(400).send(`Error deleting catalog item: ${escapeHtml(err.message)} <br><a href="/admin?tab=catalog">Back to Catalog</a>`);
  }
});

// ─── POST ENDPOINTS: PLAYERS & CHARACTERS ──────────────────────────────────

router.post(['/players/set-access', '/players/credentials'], requireRootAdmin, (req, res) => {
  try {
    const { player_id, password, role = 'player' } = req.body;
    if (typeof password !== 'string' || password.trim().length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }
    if (role !== 'player' && role !== 'admin') throw new Error('Invalid account role.');

    db.setPlayerCredentials(player_id, password.trim(), role);
    res.redirect('/admin?tab=players&status=credentials_updated');
  } catch (err) {
    console.error('Error updating player credentials:', err);
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

// Grimbold DMs every player without a password their login details.
router.post('/players/send-logins', requireRootAdmin, async (req, res) => {
  try {
    const { sent, failed } = await require('./loginInvites').sendLoginInvites();
    const query = new URLSearchParams({ tab: 'players', view: 'accounts', status: 'logins_sent', sent: sent.join(', ') });
    if (failed.length) query.set('failed', failed.map(entry => `${entry.tag} (${entry.reason})`).join('; '));
    res.redirect(`/admin?${query}`);
  } catch (err) {
    console.error('Error sending login details:', err);
    res.redirect(`/admin?tab=players&view=accounts&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/players/add', (req, res) => {
  try {
    const { discord_id, discord_tag } = req.body;
    db.addPlayer({ discord_id, discord_tag });
    res.redirect('/admin?tab=players&status=player_added');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/players/update', (req, res) => {
  try {
    const { id, discord_id, discord_tag } = req.body;
    db.updatePlayer({ id: parseInt(id, 10), discord_id, discord_tag });
    res.redirect('/admin?tab=players&status=player_updated');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/players/delete', (req, res) => {
  try {
    const { id } = req.body;
    db.deletePlayer(parseInt(id, 10));
    res.redirect('/admin?tab=players&status=player_deleted');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/characters/add', (req, res) => {
  try {
    const { player_id, name, race, class_name, subclass, xp, status, gold_gp } = req.body;
    db.addCharacter({ player_id, name, race, class_name, subclass, xp, status, gold_gp });
    res.redirect('/admin?tab=players&status=char_added');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

// Chronicles (admins): read the docs channel's history, and sort a doc.
router.post('/chronicles/import', (req, res) => {
  const started = require('./chronicles').startImport(req.session.user.discord_tag);
  res.redirect(`/admin?tab=chronicles&status=${started ? 'docs_import_started' : 'docs_import_busy'}`);
});

router.post('/chronicles/update', (req, res) => {
  const back = req.body.return_to === 'list' ? '/admin?tab=chronicles&character=unsorted' : `/admin?tab=chronicles&doc=${encodeURIComponent(req.body.id)}`;
  try {
    db.updateCharacterDoc(req.body.id, {
      characterId: req.body.character_id,
      kind: req.body.kind,
      hidden: req.body.hidden === undefined ? undefined : [].concat(req.body.hidden).includes('1'),
      title: req.body.title
    });
    res.redirect(`${back}&status=doc_updated`);
  } catch (err) {
    res.redirect(`${back}&err=${encodeURIComponent(err.message)}`);
  }
});

// Backstories (DMs; the file also for whoever may read the backstory): docs
// posted in the characters' threads, on the Chronicles tab.
const backstoryBack = (body, id) => {
  const character = /^\d+$/.test(String(body.character_filter || '')) ? `&bcharacter=${body.character_filter}` : '';
  const discarded = body.show_discarded === '1' ? '&discarded=1' : '';
  return `/admin?tab=chronicles${character}${discarded}${id ? `&backstory=${encodeURIComponent(id)}` : ''}`;
};
const backstoryAnchor = url => `${url}#backstories`;

router.get('/backstories/:id/file', (req, res) => {
  const backstory = db.getBackstory(req.params.id, req.session.user);
  const file = backstory ? db.backstoryFilePath(backstory) : null;
  if (!file) return res.status(404).send('Not found');
  const pdf = file.endsWith('.pdf');
  const name = String(backstory.file_name || `${backstory.title || 'backstory'}.${pdf ? 'pdf' : 'docx'}`).replace(/["\\\r\n]/g, '');
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.set('Content-Disposition', `${pdf && req.query.download !== '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  return res.sendFile(file);
});

router.post('/backstories/import', (req, res) => {
  const started = require('./backstories').startImport(req.session.user.discord_tag);
  res.redirect(backstoryAnchor(`${backstoryBack(req.body)}&status=${started ? 'backstories_import_started' : 'backstories_import_busy'}`));
});

router.post('/backstories/update', (req, res) => {
  const back = backstoryBack(req.body, req.body.id);
  try {
    const discarded = req.body.discarded === '1' ? true : req.body.discarded === '0' ? false : undefined;
    db.updateBackstory(req.body.id, {
      characterId: req.body.character_id,
      title: req.body.title,
      visibility: req.body.visibility,
      discarded,
      by: req.session.user.discord_tag
    });
    const status = discarded === true ? 'backstory_discarded' : discarded === false ? 'backstory_restored' : 'backstory_updated';
    // A discarded one leaves the list: back to the list unless discarded ones are shown.
    const target = discarded === true && req.body.show_discarded !== '1' ? backstoryBack(req.body) : back;
    res.redirect(backstoryAnchor(`${target}&status=${status}`));
  } catch (err) {
    res.redirect(backstoryAnchor(`${back}&err=${encodeURIComponent(err.message)}`));
  }
});

router.post('/backstories/refresh', async (req, res) => {
  const back = backstoryBack(req.body, req.body.id);
  try {
    const backstory = await require('./backstories').refreshBackstory(req.body.id);
    res.redirect(backstoryAnchor(`${back}&status=${backstory.access === 'restricted' ? 'backstory_restricted' : 'backstory_refreshed'}`));
  } catch (err) {
    res.redirect(backstoryAnchor(`${back}&err=${encodeURIComponent(err.message)}`));
  }
});

router.post('/backstories/delete', (req, res) => {
  try {
    db.deleteBackstory(req.body.id);
    res.redirect(backstoryAnchor(`${backstoryBack(req.body)}&status=backstory_deleted`));
  } catch (err) {
    res.redirect(backstoryAnchor(`${backstoryBack(req.body, req.body.id)}&err=${encodeURIComponent(err.message)}`));
  }
});

// Legends (only those who edit the tab, checked above): import, characters,
// sorting docs and images; the Root DM keeps the list of who sees it.
const legendsBack = (body, fallback) => (typeof body.return_to === 'string' && /^\/admin\?tab=legends(&|$)/.test(body.return_to) ? body.return_to : fallback);
const withStatus = (url, key, value) => {
  const [base, hash] = url.split('#');
  return `${base}&${key}=${encodeURIComponent(value)}${hash ? `#${hash}` : ''}`;
};
function legendsRoute(action, fallback, status) {
  return (req, res) => {
    const back = legendsBack(req.body, fallback(req.body));
    try {
      action(req.body, req);
      res.redirect(withStatus(back, 'status', status));
    } catch (err) {
      res.redirect(withStatus(back, 'err', err.message));
    }
  };
}
const legendIds = value => [].concat(value || []).filter(entry => entry !== '');

router.post('/legends/import', (req, res) => {
  const started = require('./legends').startImport(req.session.user.discord_tag);
  res.redirect(`/admin?tab=legends&status=${started ? 'legends_import_started' : 'legends_import_busy'}`);
});
router.post('/legends/characters/save', (req, res) => {
  try {
    const id = db.saveLegendCharacter({
      id: req.body.id ? Number(req.body.id) : null,
      name: req.body.name,
      aliases: req.body.aliases,
      description: req.body.description,
      portraitImageId: req.body.portrait_image_id
    });
    res.redirect(`/admin?tab=legends&who=${id}&status=legend_saved`);
  } catch (err) {
    res.redirect(`/admin?tab=legends${req.body.id ? `&who=${encodeURIComponent(req.body.id)}` : ''}&err=${encodeURIComponent(err.message)}`);
  }
});
router.post('/legends/characters/delete', legendsRoute(body => db.deleteLegendCharacter(body.id), () => '/admin?tab=legends', 'legend_deleted'));
router.post('/legends/docs/update', legendsRoute(body => db.updateLegendDoc(body.id, {
  characterIds: body.tag_form !== undefined ? legendIds(body.character_ids) : undefined,
  kind: body.kind || undefined,
  hidden: body.hidden === undefined ? undefined : [].concat(body.hidden).includes('1'),
  title: body.title
}), body => `/admin?tab=legends&doc=${encodeURIComponent(body.id)}#legend-viewer`, 'legend_item_saved'));
router.post('/legends/images/update', legendsRoute(body => db.updateLegendImage(body.id, {
  characterIds: body.tag_form !== undefined ? legendIds(body.character_ids) : undefined,
  hidden: body.hidden === undefined ? undefined : [].concat(body.hidden).includes('1'),
  artist: body.artist,
  artistUrl: body.artist_url
}), body => `/admin?tab=legends&image=${encodeURIComponent(body.id)}#legend-viewer`, 'legend_item_saved'));
// To sort: many images at once, tagged with the ticked characters or hidden.
router.post('/legends/images/bulk', (req, res) => {
  const back = legendsBack(req.body, '/admin?tab=legends&view=unsorted');
  try {
    const hidden = req.body.action === 'hide';
    const changed = db.tagLegendImages(legendIds(req.body.image_ids), { characterIds: legendIds(req.body.character_ids), hidden });
    res.redirect(`${withStatus(back, 'status', hidden ? 'legend_bulk_hidden' : 'legend_bulk_tagged')}&n=${changed}`);
  } catch (err) {
    res.redirect(withStatus(back, 'err', err.message));
  }
});
router.post('/legends/images/delete', legendsRoute((body, req) => db.deleteLegendUpload(body.id, req.session.user), () => '/admin?tab=legends', 'legend_upload_deleted'));
// Top 4: put a picture at a place, move it, or take it out.
router.post('/legends/picks', (req, res) => {
  const back = legendsBack(req.body, '/admin?tab=legends&view=picks');
  const user = req.session.user;
  try {
    const { action, image_id: imageId } = req.body;
    if (action === 'note') {
      db.setLegendPickNote(user, imageId, req.body.note);
      return res.redirect(withStatus(back, 'status', 'legend_pick_note_saved'));
    }
    if (action === 'remove') db.removeLegendPick(user, imageId);
    else if (action === 'up' || action === 'down') db.moveLegendPick(user, imageId, action === 'up' ? -1 : 1);
    else {
      const { rank, dropped } = db.setLegendPick(user, imageId, req.body.rank);
      const picked = withStatus(withStatus(back, 'status', 'legend_picked'), 'rank', rank);
      return res.redirect(dropped ? withStatus(picked, 'dropped', dropped) : picked);
    }
    return res.redirect(withStatus(back, 'status', 'legend_picks_saved'));
  } catch (err) {
    return res.redirect(withStatus(back, 'err', err.message));
  }
});

// Token base (DMs): change or delete a token. Uploads go through /api/tokens/upload.
const tokensBack = (body, fallback) => (typeof body.return_to === 'string' && /^\/admin\?tab=(tokens|npcs|monsters|character-sheet)(&|#|$)/.test(body.return_to) ? body.return_to : fallback);
router.post('/tokens/update', (req, res) => {
  const back = tokensBack(req.body, '/admin?tab=tokens');
  try {
    const body = req.body;
    db.updateToken({
      user: req.session.user,
      id: body.id,
      label: body.label,
      main: [].concat(body.main || []).includes('1'),
      group: body.group,
      subject: body.kind ? { kind: body.kind, characterId: body.character_id, npcId: body.npc_id, monster: body.monster, name: body.name } : undefined,
      monsterExists: name => Boolean(require('./rules').getMonster(name))
    });
    res.redirect(withStatus(back, 'status', 'token_saved'));
  } catch (err) {
    res.redirect(withStatus(back, 'err', err.message));
  }
});
router.post('/tokens/delete', (req, res) => {
  const back = tokensBack(req.body, '/admin?tab=tokens');
  try {
    db.deleteToken({ user: req.session.user, id: req.body.id });
    res.redirect(withStatus(back, 'status', 'token_deleted'));
  } catch (err) {
    res.redirect(withStatus(back, 'err', err.message));
  }
});

// Owlbear maps (DMs): change, hide or delete one. Uploads go through /api/battle-maps/uploads.
const battleMapsBack = (body, fallback) => (typeof body.return_to === 'string' && /^\/admin\?tab=(battle-maps|adventures|map)(&|#|$)/.test(body.return_to) ? body.return_to : fallback);
router.post('/battle-maps/update', (req, res) => {
  const back = battleMapsBack(req.body, '/admin?tab=battle-maps');
  try {
    const body = req.body;
    db.updateBattleMap({
      user: req.session.user,
      id: body.id,
      name: body.name,
      note: body.note,
      adventureId: body.adventure_id,
      markerId: body.marker_id,
      hidden: body.hidden === undefined ? undefined : [].concat(body.hidden).includes('1')
    });
    res.redirect(withStatus(back, 'status', 'battle_map_saved'));
  } catch (err) {
    res.redirect(withStatus(back, 'err', err.message));
  }
});
router.post('/battle-maps/delete', (req, res) => {
  const back = battleMapsBack(req.body, '/admin?tab=battle-maps');
  try {
    db.deleteBattleMap({ user: req.session.user, id: req.body.id });
    res.redirect(withStatus(back, 'status', 'battle_map_deleted'));
  } catch (err) {
    res.redirect(withStatus(back, 'err', err.message));
  }
});

// Art (admins): read the art channel's history, and tag an image.
router.post('/art/import', (req, res) => {
  const started = require('./art').startImport(req.session.user.discord_tag);
  res.redirect(`/admin?tab=art&view=unsorted&status=${started ? 'art_import_started' : 'art_import_busy'}`);
});

// Art editors (DMs): the players who tag and sort art as DMs do.
router.post('/art/editors', (req, res) => {
  try {
    db.setArtEditors(req.body.discord_ids || '');
    res.redirect('/admin?tab=art&status=art_editors_saved#art-editors');
  } catch (err) {
    res.redirect(`/admin?tab=art&err=${encodeURIComponent(err.message)}#art-editors`);
  }
});

// An uploaded image, deleted by its uploader, a DM or an art editor.
router.post('/art/delete', (req, res) => {
  try {
    db.deleteArtUpload(req.body.id, req.session.user);
    res.redirect('/admin?tab=art&view=references&status=art_deleted');
  } catch (err) {
    res.redirect(`/admin?tab=art&view=references&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/art/update', (req, res) => {
  const target = typeof req.body.return_to === 'string' && /^\/admin\?tab=art(&|$)/.test(req.body.return_to) ? req.body.return_to : '/admin?tab=art';
  const back = req.body.return_to ? target : `/admin?tab=art&art=${encodeURIComponent(req.body.id)}`;
  try {
    const notArt = req.body.not_art === undefined ? undefined : [].concat(req.body.not_art).includes('1');
    // The forms send no characters when all are unticked; figures_form marks
    // a form with the "anyone else" box (figure_ids kept, others added by name).
    const tagging = req.body.character_ids !== undefined || req.body.adventure !== undefined;
    const figures = req.body.figures_form !== undefined;
    db.updateArtImage(req.body.id, {
      characterIds: tagging ? [].concat(req.body.character_ids || []) : undefined,
      figureIds: figures ? [].concat(req.body.figure_ids || []) : undefined,
      others: figures ? [].concat(req.body.others || []).filter(name => String(name).trim()) : undefined,
      adventure: req.body.adventure,
      notArt,
      category: ['art', 'both', 'meme', 'reference', 'not_art'].includes(req.body.category) ? req.body.category : undefined,
      caption: req.body.caption,
      artist: req.body.artist,
      artistUrl: req.body.artist_url
    });
    res.redirect(`${back}&status=art_updated${back.includes('&art=') ? '#art-viewer' : ''}`);
  } catch (err) {
    res.redirect(`${back}&err=${encodeURIComponent(err.message)}`);
  }
});

// Notable NPCs (admins): create or update, and delete.
router.post('/npcs/save', (req, res) => {
  try {
    // A private NPC is edited only by those who see it (db/npcs.js canSeeNpc).
    if (req.body.id) db.requireVisibleNpc(req.body.id, req.session.user);
    const adventureIds = req.body.adventure_ids === undefined ? [] : [].concat(req.body.adventure_ids);
    // A new NPC belongs to the DM who adds it, unless another owner is chosen.
    const id = db.saveNpc({ ...req.body, adventure_ids: adventureIds, created_by: req.session.user.id });
    res.redirect(`/admin?tab=npcs&status=npc_saved#npc-${id}`);
  } catch (err) {
    const back = req.body.id ? `&edit_npc=${encodeURIComponent(req.body.id)}` : '&new_npc=1';
    res.redirect(`/admin?tab=npcs${back}&err=${encodeURIComponent(err.message)}`);
  }
});

// An NPC's voice (npcVoice.js): its page's data, new messages and replies,
// and speaking (a channel or thread, or players' DMs). DMs only; a private
// NPC only for those who see it.
const npcVoiceRoute = handler => async (req, res) => {
  if (!isAdmin(req.session.user)) return res.status(403).json({ error: 'DMs only.' });
  try {
    return res.json(await handler(req));
  } catch (err) {
    return res.status(err.message === 'NPC not found.' ? 404 : 400).json({ error: err.message });
  }
};
router.get('/npcs/:id/voice', npcVoiceRoute(req => require('./npcVoice').voicePage({ npcId: req.params.id, user: req.session.user })));
router.get('/npcs/:id/voice/messages', npcVoiceRoute(req => {
  db.requireVisibleNpc(req.params.id, req.session.user);
  return { messages: db.getNpcVoiceMessages(req.params.id, { afterId: req.query.after }) };
}));
router.post('/npcs/:id/voice/clear', npcVoiceRoute(req => {
  db.requireVisibleNpc(req.params.id, req.session.user);
  return { cleared: db.clearNpcVoiceMessages(req.params.id, { thread: req.body.thread }) };
}));
router.post('/npcs/:id/voice', npcVoiceRoute(req => require('./npcVoice').sendNpcVoice({
  npcId: req.params.id,
  user: req.session.user,
  target: req.body.target,
  adventureId: req.body.adventureId,
  playerIds: req.body.playerIds,
  text: req.body.text,
  color: req.body.color,
  fileIds: req.body.fileIds
})));

// The voice bot (voiceBot.js) for this NPC: link, unlink, rename, avatar.
router.post('/npcs/:id/voice-bot', npcVoiceRoute(req => require('./npcVoice').manageVoiceBot({
  npcId: req.params.id,
  user: req.session.user,
  action: req.body.action,
  name: req.body.name
})));

router.post('/npcs/delete', (req, res) => {
  try {
    db.requireVisibleNpc(req.body.id, req.session.user);
  } catch (err) {
    return res.redirect(`/admin?tab=npcs&err=${encodeURIComponent(err.message)}`);
  }
  db.deleteNpc(req.body.id);
  res.redirect('/admin?tab=npcs&status=npc_deleted');
});

router.post('/characters/update', (req, res) => {
  try {
    const {
      id,
      player_id,
      name,
      race,
      class_name,
      subclass,
      xp,
      level,
      override_level,
      status,
      adventure_ids,
      class_allocations,
      death_adventure_id,
      death_dm_player_id,
      death_notes
    } = req.body;
    // The purse comes in gold, silver and copper (or, from older forms, gp).
    const gold_gp = req.body.purse_gp !== undefined || req.body.purse_sp !== undefined || req.body.purse_cp !== undefined
      ? (coinsToCp({ gp: req.body.purse_gp, sp: req.body.purse_sp, cp: req.body.purse_cp }) / 100).toFixed(2)
      : req.body.gold_gp;
    if (req.body.discord_thread !== undefined) db.setCharacterThread(id, req.body.discord_thread);
    const selectedAdventureIds = adventure_ids
      ? (Array.isArray(adventure_ids) ? adventure_ids : [adventure_ids]).map(Number)
      : [];
    let selectedClassAllocations;
    if (class_allocations !== undefined) {
      try {
        selectedClassAllocations = JSON.parse(class_allocations);
      } catch {
        throw new Error('Invalid class allocation data.');
      }
    }
    const updated = db.updateCharacterWithAdventures({
      id,
      player_id,
      name,
      race,
      class_name,
      subclass,
      xp,
      level,
      override_level,
      status,
      gold_gp,
      adventure_ids: selectedAdventureIds,
      class_allocations: selectedClassAllocations,
      death_adventure_id,
      death_dm_player_id,
      death_notes
    });
    if (updated && updated.goldChange) require('./characterThreads').announceGoldChange(updated.goldChange);
    res.redirect(req.body.return_to === 'sheet' ? `/admin?tab=character-sheet&edit_char=${Number(id)}&status=char_updated` : '/admin?tab=players&status=char_updated');
  } catch (err) {
    res.redirect(req.body.return_to === 'sheet'
      ? `/admin?tab=character-sheet&edit_char=${Number(req.body.id)}&err=${encodeURIComponent(err.message)}`
      : `/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

router.post('/characters/delete', (req, res) => {
  try {
    const { id } = req.body;
    db.deleteCharacter(parseInt(id, 10));
    res.redirect('/admin?tab=players&status=char_deleted');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

// POST: spend 1 DM point on a character
router.post('/players/assign-dm-point', (req, res) => {
  try {
    const { player_id, character_id } = req.body;
    db.assignDmPointToCharacter(parseInt(player_id, 10), parseInt(character_id, 10));
    res.redirect('/admin?tab=players&status=dm_point_assigned');
  } catch (err) {
    res.redirect(`/admin?tab=players&err=${encodeURIComponent(err.message)}`);
  }
});

// POST: record a finished adventure and award XP / DM point
router.post('/adventures/add', (req, res) => {
  try {
    const { title, description, xp_awarded, dm_player_id, dm_character_id, character_ids, dm_gold_gp } = req.body;
    
    // HTML checkboxes send a string (one checked) or an array (several)
    let assignedCharIds = [];
    if (character_ids) {
      assignedCharIds = Array.isArray(character_ids) ? character_ids.map(Number) : [parseInt(character_ids, 10)];
    }

    db.recordAdventure({
      title: title.trim(),
      description,
      xp_awarded,
      dm_player_id: dm_player_id ? parseInt(dm_player_id, 10) : null,
      dm_character_id: dm_character_id ? parseInt(dm_character_id, 10) : null,
      character_ids: assignedCharIds,
      dm_gold_cp: String(dm_gold_gp ?? '').trim() ? require('./currency').parseGpToCp(String(dm_gold_gp).replace(',', '.')) : undefined
    });

    res.redirect('/admin?tab=adventures&status=adventure_recorded');
  } catch (err) {
    res.redirect(`/admin?tab=adventures&err=${encodeURIComponent(err.message)}`);
  }
});

router.post(['/adventures/update', '/adventures/edit'], (req, res) => {
  try {
    const { adventure_id, title, description, xp_awarded, dm_player_id, dm_character_id, character_ids } = req.body;
    const assignedCharIds = character_ids
      ? (Array.isArray(character_ids) ? character_ids : [character_ids]).map(Number)
      : [];

    db.updateAdventure({
      adventure_id,
      title: (title || '').trim(),
      description: (description || '').trim(),
      xp_awarded: parseInt(xp_awarded, 10),
      dm_player_id: dm_player_id ? parseInt(dm_player_id, 10) : null,
      dm_character_id: dm_character_id ? parseInt(dm_character_id, 10) : null,
      character_ids: assignedCharIds,
      user: req.session.user
    });

    res.redirect('/admin?tab=adventures&status=adventure_updated');
  } catch (err) {
    res.redirect(`/admin?tab=adventures&edit_adv=${encodeURIComponent(req.body.adventure_id)}&err=${encodeURIComponent(err.message)}`);
  }
});

// A test or mistaken adventure (finished or cancelled), deleted; its rewards are taken back.
router.post('/adventures/delete', (req, res) => {
  try {
    db.deleteAdventure({ adventureId: req.body.adventure_id, user: req.session.user });
    res.redirect('/admin?tab=adventures&status=adventure_deleted');
  } catch (err) {
    res.redirect(`/admin?tab=adventures&err=${encodeURIComponent(err.message)}`);
  }
});

// A monster's statblock for the Monsters tab (DMs only).
router.get('/monsters/statblock', requireAdmin, (req, res) => {
  const monster = require('./rules').getMonster(req.query.name);
  if (!monster) return res.status(404).send('No such monster.');
  return res.send(require('./views/tabs/monsters').monsterPanel(monster, req.session.user));
});

// The numbers of a statblock, for the NPC form to show what it will fill in (DMs only).
router.get('/monsters/stats', requireAdmin, (req, res) => {
  const monster = require('./rules').getMonster(req.query.name);
  if (!monster) return res.status(404).json({ error: 'No such monster.' });
  const { name, crText, typeText, armorClass, hitPoints, speed, abilities, sourceName } = monster;
  return res.json({ name, crText, typeText, armorClass, hitPoints, speed, abilities, sourceName });
});

// ─── GET DASHBOARD ROUTE ──────────────────────────────────────────────────────

router.get('/', (req, res) => {
  res.send(renderAdminPage(req));
});

module.exports = router;
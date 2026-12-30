// views/adminPage.js — The admin panel page: who is viewing, which tab, the
// status banner, the tab content (views/tabs) and the surrounding layout.

'use strict';

const db = require('../db');
const { getUserRoll, getDiscount } = require('../rollTracker');
const { escapeHtml } = require('./helpers');

const TAB_RENDERERS = {
  'items': require('./tabs/items'),
  'catalog': require('./tabs/catalog'),
  'adventures': require('./tabs/adventures'),
  'restock': require('./tabs/restock'),
  'analytics': require('./tabs/analytics'),
  'sales': require('./tabs/sales'),
  'auctions': require('./tabs/auctions'),
  'character-sheet': require('./tabs/characterSheet'),
  'rolls': require('./tabs/rolls'),
  'players': require('./tabs/players'),
  'npcs': require('./tabs/npcs'),
  'monsters': require('./tabs/monsters'),
  'tokens': require('./tabs/tokens'),
  'battle-maps': require('./tabs/battleMaps'),
  'sessions': require('./tabs/sessions'),
  'map': require('./tabs/map'),
  'story-threads': require('./tabs/storyThreads'),
  'lineup': require('./tabs/lineup'),
  'chronicles': require('./tabs/chronicles'),
  'art': require('./tabs/art'),
  'legends': require('./tabs/legends'),
  'changelog': require('./tabs/changelog'),
  'settings': require('./tabs/settings')
};

module.exports = function renderAdminPage(req) {
  const currentUser = req.session.user;
  const isAdmin = currentUser.role === 'admin';
  const isRootAdmin = currentUser.id === 0 && isAdmin;
  const playerAllowedTabs = ['items', 'players', 'adventures', 'sessions', 'map', 'npcs', 'rolls', 'analytics', 'auctions', 'character-sheet', 'lineup', 'chronicles', 'art', 'changelog'];
  const tabLabels = {
    items: 'Shop Items',
    catalog: 'Master Catalog',
    restock: 'Restock Engine',
    sales: 'Sales Ledger',
    rolls: 'Rolls History',
    players: 'Players',
    adventures: 'Adventures',
    sessions: 'Sessions',
    map: 'Map',
    'story-threads': 'Story Threads',
    npcs: 'Notable NPCs',
    monsters: 'Monsters',
    tokens: 'Tokens',
    'battle-maps': 'Owlbear Maps',
    analytics: 'Analytics',
    auctions: 'Auctions',
    'character-sheet': 'Character Sheet',
    lineup: 'Lineup',
    chronicles: 'Chronicles',
    art: 'Art',
    legends: 'Legends',
    changelog: 'Changelog',
    settings: 'Settings'
  };
  // Legends: only the players on its list and the Root DM, not every DM.
  const seesLegends = db.canSeeLegends(currentUser);
  if (seesLegends) playerAllowedTabs.push('legends');
  // Shop managers (players on the Root DM's list) also run the catalog and restock.
  const canManageShop = db.canManageShop(currentUser);
  if (canManageShop) playerAllowedTabs.push('catalog', 'restock');
  // Settings: the Root DM only.
  const visibleTabs = (isAdmin ? Object.keys(tabLabels) : playerAllowedTabs).filter(tab => (tab !== 'legends' || seesLegends) && (tab !== 'settings' || isRootAdmin));
  // The tabs in groups: a row of groups, and the current group's tabs under it.
  // Changelog is the "What's new" link by Logout.
  const TAB_GROUPS = [
    { label: 'Shop', tabs: ['items', 'auctions', 'catalog', 'restock', 'sales'] },
    { label: 'Characters', tabs: ['character-sheet', 'lineup', 'chronicles', 'art', 'legends', 'players'] },
    { label: 'Adventures', tabs: ['adventures', 'sessions', 'map', 'story-threads'] },
    { label: 'DM Tools', tabs: ['npcs', 'monsters', 'tokens', 'battle-maps'] },
    { label: 'Records', tabs: ['rolls', 'analytics'] },
    { label: '⚙️ Settings', tabs: ['settings'] }
  ];
  let currentTab = req.query.tab || 'items';
  if ((!isAdmin && !playerAllowedTabs.includes(currentTab)) || (currentTab === 'legends' && !seesLegends) || (currentTab === 'settings' && !isRootAdmin)) {
    currentTab = 'items';
  }
  const status = req.query.status;
  const partyLevel = db.getPartyLevel();
  // Shop managers who aren't DMs don't see the one-of-a-kind items.
  const catalogItems = canManageShop ? db.getAllCatalogItems().filter(item => isAdmin || item.supply !== 'unique') : [];
  const activeItems = db.getAllItemsForAdmin
    ? db.getAllItemsForAdmin().filter(item => canManageShop || item.is_active)
    : [];
  const shopPlayer = currentTab === 'items' && currentUser.id > 0
    ? db.prepare('SELECT discord_id FROM players WHERE id = ?').get(currentUser.id)
    : null;
  const shopRoll = shopPlayer ? getUserRoll(shopPlayer.discord_id) : null;
  const shopModifier = shopRoll === null ? null : getDiscount(shopRoll);
  const sales = db.getAllSales ? db.getAllSales() : [];
  const rolls = db.getAllRolls ? db.getAllRolls() : [];

  let statusBanner = '';
  const errorMsg = req.query.err;
  if (errorMsg) {
    statusBanner = `<div class="alert red">⚠️ ${escapeHtml(errorMsg)}</div>`;
  }
  if (status === 'restocked') {
    statusBanner = '<div class="alert green">✅ Store restocked successfully and announcement sent to Discord!</div>';
  } else if (status === 'message_sent') {
    statusBanner = '<div class="alert green">✅ Custom message from Grimbold has been sent to the Discord channel!</div>';
  } else if (status === 'level_updated') {
    statusBanner = '<div class="alert green">✅ Party level updated successfully!</div>';
  } else if (status === 'item_added') {
    statusBanner = '<div class="alert green">✅ Item added to shop shelves!</div>';
  } else if (status === 'item_updated') {
    statusBanner = '<div class="alert green">✅ Price and stock saved.</div>';
  } else if (status === 'settings_updated') {
    statusBanner = '<div class="alert green">✅ Restock settings saved.</div>';
  } else if (status === 'catalog_reviewed') {
    statusBanner = `<div class="alert green">✅ Rarity and prices updated for ${Number(req.query.changed) || 0} catalog items.</div>`;
  } else if (status === 'categories_matched') {
    statusBanner = `<div class="alert green">✅ ${Number(req.query.changed) || 0} old categories matched to the list.</div>`;
  } else if (status === 'player_added') {
    statusBanner = '<div class="alert green">✅ Player successfully registered!</div>';
  } else if (status === 'player_updated') {
    statusBanner = '<div class="alert green">✅ Player info updated!</div>';
  } else if (status === 'player_deleted') {
    statusBanner = '<div class="alert red">🗑️ Player and associated characters deleted.</div>';
  } else if (status === 'credentials_updated') {
    statusBanner = '<div class="alert green">✅ Player login credentials updated!</div>';
  } else if (status === 'password_changed') {
    statusBanner = '<div class="alert green">🔑 Your password has been changed.</div>';
  } else if (status === 'logins_sent') {
    const sent = String(req.query.sent || '');
    const failed = String(req.query.failed || '');
    statusBanner = `<div class="alert green">✉️ Grimbold sent login details to: ${sent ? escapeHtml(sent) : 'nobody'}.</div>` +
      (failed ? `<div class="alert red">⚠️ Not sent (no password was set for them): ${escapeHtml(failed)}. Set those by hand below.</div>` : '');
  } else if (status === 'char_added') {
    statusBanner = '<div class="alert green">✅ Character created successfully!</div>';
  } else if (status === 'char_updated') {
    statusBanner = '<div class="alert green">✅ Character updated!</div>';
  } else if (status === 'char_deleted') {
    statusBanner = '<div class="alert red">🗑️ Character removed.</div>';
  } else if (status === 'dm_point_assigned') {
    statusBanner = '<div class="alert green">✨ DM point assigned! The character gained 1 XP and their level was recalculated.</div>';
  } else if (status === 'dm_gold_given') {
    statusBanner = '<div class="alert green">💰 DM gold handed out: Grimbold has amended the purse.</div>';
  } else if (status === 'adventure_recorded') {
    statusBanner = '<div class="alert green">⚔️ Adventure recorded! XP awarded to the participants and a DM point to the host.</div>';
  } else if (status === 'adventure_updated') {
    statusBanner = '<div class="alert green">⚔️ Adventure updated and rewards adjusted successfully.</div>';
  } else if (status === 'adventure_deleted') {
    statusBanner = '<div class="alert red">🗑️ Adventure deleted. Any XP and DM reward it gave were taken back.</div>';
  }
  
  

  const ctx = {
    // Lets a tab replace the status banner (e.g. a missing record).
    setStatusBanner: html => { statusBanner = html; },
    req, currentUser, isAdmin, isRootAdmin, canManageShop, currentTab, status, partyLevel, catalogItems, activeItems, shopPlayer, shopRoll, shopModifier, sales, rolls
  };
  const renderTab = TAB_RENDERERS[currentTab];
  const contentHtml = renderTab ? renderTab(ctx) : '';

  // Main HTML layout
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <!-- Without this, phones and tablets lay the page out as a ~980px desktop and shrink it. -->
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${escapeHtml(tabLabels[currentTab] || 'Panel')} · Grimbold</title>
      ${currentTab === 'analytics' ? '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>' : ''}
      <link rel="stylesheet" href="/admin/assets/admin.css">
    </head>
    <body>
      <a class="skip-link" href="#content">Skip to the page</a>
      <div class="container${currentTab === 'character-sheet' && req.query.edit_char ? ' is-wide' : ''}">
        <div class="header">
          <h1>Grimbold's Emporium</h1>
          <div class="header-account">
            <a href="/admin?tab=changelog" class="header-link${currentTab === 'changelog' ? ' active' : ''}">What's new</a>
            <span class="small">${escapeHtml(currentUser.discord_tag)} (${escapeHtml(currentUser.role)}${canManageShop && !isAdmin ? ' · shop manager' : ''})</span>
            ${currentUser.id > 0 ? '<a href="/change-password" class="header-link">Change password</a>' : ''}
            <a href="/logout" class="btn btn-small">Logout</a>
          </div>
        </div>
        ${(() => {
          const groups = TAB_GROUPS.map(group => ({ ...group, tabs: group.tabs.filter(tab => visibleTabs.includes(tab)) })).filter(group => group.tabs.length);
          const current = groups.find(group => group.tabs.includes(currentTab));
          const subrow = Boolean(current && current.tabs.length > 1);
          return `
        <nav class="tabs tab-groups${subrow ? '' : ' alone'}" aria-label="Sections">
          ${groups.map(group => `<a href="/admin?tab=${group.tabs[0]}" class="tab-btn ${group === current ? 'active' : ''}"${group === current ? ' aria-current="true"' : ''}>${group.label}</a>`).join('')}
        </nav>
        ${subrow ? `
        <nav class="tab-subrow" aria-label="${current.label}">
          ${current.tabs.map(tab => `<a href="/admin?tab=${tab}" class="${currentTab === tab ? 'active' : ''}"${currentTab === tab ? ' aria-current="page"' : ''}>${tabLabels[tab]}</a>`).join('')}
        </nav>` : ''}`;
        })()}
        <main id="content" tabindex="-1">
          <h2 class="visually-hidden">${escapeHtml(tabLabels[currentTab] || '')}</h2>
          <div role="status">${statusBanner}</div>
          ${contentHtml}
        </main>
      </div>

      <script src="/admin/assets/admin-ui.js"></script>
    </body>
    </html>
  `;
};

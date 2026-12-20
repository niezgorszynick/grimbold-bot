// views/tabs/settings.js — "Settings" tab, for the Root DM only: the lists of
// players (by Discord ID) who get more than their player account gives them.
// Each list lives in the config table; server.js saves them through
// POST /admin/settings/lists with { key, discord_ids }.

'use strict';

const db = require('../../db');
const { escapeHtml } = require('../helpers');

// key: the config key (also the anchor and the form's key).
const PERMISSION_LISTS = [
  {
    key: 'shop_managers',
    title: '🛒 Shop managers',
    about: 'Run the shop as DMs do: the Master Catalog, the Restock Engine (settings, artisans, events, restock now) and the shelf (add, hide, delete items). Discord notices, all reservations and buying as an NPC stay with the DMs.',
    list: () => db.listShopManagers(),
    save: ids => db.setShopManagers(ids)
  },
  {
    key: 'backstory_viewers',
    title: '📖 Backstory readers',
    about: 'See every backstory on the Chronicles tab, as DMs do. Others see only the ones a DM shared with them.',
    list: () => db.listBackstoryViewers(),
    save: ids => db.setBackstoryViewers(ids)
  },
  {
    key: 'legends_viewers',
    title: '🛡 Legends editors',
    about: 'See the Legends tab and change it: import, sort, upload, add characters, pick a top 4. Other DMs do not see it; only these players, the read-only ones below and you.',
    list: () => db.listLegendsViewers(),
    save: ids => db.setLegendsViewers(ids)
  },
  {
    key: 'legends_readers',
    title: '👁 Legends, read only',
    about: 'See everything on the Legends tab, the top 4 picks and their notes included, but change nothing. Someone on both lists can edit.',
    list: () => db.listLegendsReaders(),
    save: ids => db.setLegendsReaders(ids)
  },
  {
    key: 'art_editors',
    title: '🎨 Art editors',
    about: 'Tag and sort the Art tab as DMs do. Any DM can change this list on the Art tab too.',
    list: () => db.listArtEditors(),
    save: ids => db.setArtEditors(ids)
  },
  {
    key: 'spell_granters',
    title: '✨ Spell granters',
    about: 'Grant any spell by hand on a character sheet (sheet debug mode). DMs cannot unless they are listed; you always can.',
    list: () => db.listSpellGranters(),
    save: ids => db.setSpellGranters(ids)
  }
];

const BANNERS = {
  settings_saved: '<div class="alert green">✅ Settings saved.</div>'
};

function listCard(entry) {
  const people = entry.list();
  return `
    <section class="card" id="${entry.key}">
      <h3>${entry.title} <span class="muted small">${people.length} player${people.length === 1 ? '' : 's'}</span></h3>
      <p class="muted small">${escapeHtml(entry.about)}</p>
      ${people.length
        ? `<ul class="art-editors">${people.map(person => `<li><code>${escapeHtml(person.discordId)}</code> ${person.tag ? escapeHtml(person.tag) : '<span class="muted small">(no panel account with this ID yet)</span>'}</li>`).join('')}</ul>`
        : '<p class="muted small">Nobody yet.</p>'}
      <form method="POST" action="/admin/settings/lists" class="art-tag-form">
        <input type="hidden" name="key" value="${entry.key}">
        <label class="art-form-label">Discord IDs, one per line <span class="muted small">(right-click a member → Copy User ID)</span>
          <textarea name="discord_ids" rows="3">${escapeHtml(people.map(person => person.discordId).join('\n'))}</textarea>
        </label>
        <div class="art-form-actions"><button type="submit" class="btn btn-green">Save</button></div>
      </form>
    </section>`;
}

function renderSettingsTab(ctx) {
  const { req, isRootAdmin } = ctx;
  if (!isRootAdmin) return '';
  if (!req.query.err && BANNERS[req.query.status]) ctx.setStatusBanner(BANNERS[req.query.status]);
  return `
    <div class="card">
      <h3>⚙️ Settings</h3>
      <p class="muted small">Who gets more than their account's role gives them. Only you see this tab. Logins, passwords and DM or player roles are under <a href="/admin?tab=players&amp;view=accounts">Players → Accounts</a>.</p>
      <nav class="muted small"><a href="#xmas_banner">🎄 Christmas banner</a> · ${PERMISSION_LISTS.map(entry => `<a href="#${entry.key}">${entry.title}</a>`).join(' · ')}</nav>
    </div>
    ${xmasBannerCard()}
    ${PERMISSION_LISTS.map(listCard).join('')}`;
}

// The Christmas banner above the characters on the Character sheet tab.
function xmasBannerCard() {
  const on = db.isXmasBannerOn();
  return `
    <section class="card" id="xmas_banner">
      <h3>🎄 Christmas banner <span class="tag ${on ? 'green' : ''}">${on ? 'On' : 'Off'}</span></h3>
      <p class="muted small">A snowy pixel scene above the characters on the Character sheet tab, for DMs and players: everyone's portrait as a bauble in a Santa hat. DMs click a bauble to open the sheet. Anyone can fold it away for themselves.</p>
      <form method="POST" action="/admin/settings/xmas-banner" class="art-tag-form">
        <input type="hidden" name="on" value="${on ? '0' : '1'}">
        <div class="art-form-actions"><button type="submit" class="btn ${on ? 'btn-secondary' : 'btn-green'}">${on ? 'Turn off' : 'Turn on'}</button></div>
      </form>
    </section>`;
}

// The link the other tabs show the Root DM where a list used to be.
function settingsLink(key, label) {
  return `<p class="muted small">👑 ${escapeHtml(label)}: <a href="/admin?tab=settings#${key}">Settings</a></p>`;
}

module.exports = renderSettingsTab;
module.exports.PERMISSION_LISTS = PERMISSION_LISTS;
module.exports.settingsLink = settingsLink;

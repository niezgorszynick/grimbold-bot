// views/tabs/adventures.js — "adventures" tab of the admin panel.

'use strict';

const db = require('../../db');
const { escapeHtml, dialogHtml, openButton } = require('../helpers');
const { formatCp } = require('../../currency');

// The live table of one adventure's party (filled in by adventure-table.js).
function renderAdventureTable(adventureId, isAdmin, currentUser) {
  return `
    <div class="adventure-table-page">
      <a href="/admin?tab=adventures" class="btn btn-small btn-secondary">← All adventures</a>
      <section id="adventure-table" data-roll-page="party" data-adventure-id="${adventureId}" data-is-admin="${isAdmin ? 'true' : 'false'}" aria-live="polite">Loading adventure…</section>
      ${require('./art').artStripHtml({ adventureId, title: '🎨 Art from this adventure' })}
      ${require('./battleMaps').battleMapStripHtml(currentUser, adventureId)}
      <script src="/admin/assets/discord-editor.js" defer></script>
      <script src="/admin/assets/post-files.js" defer></script>
      <script src="/admin/assets/statblock-editor.js" defer></script>
      <script src="/admin/assets/adventure-table.js" defer></script>
      <script src="/admin/assets/dice.js" defer></script>
    </div>`;
}

// Deleting a test or mistaken adventure: asks first, saying what is taken back.
// Finished ones: the Root DM only; cancelled ones: also the DM who'd have run it.
function deleteButton(adventure, user, party = []) {
  if (!db.canDeleteAdventure(adventure, user)) return '';
  const members = (party || []).filter(member => !member.dmReward);
  const question = adventure.status === 'completed'
    ? `Delete "${adventure.title}" for good? ${members.length ? `${members.length} character(s) lose its ${adventure.xp_awarded} XP and the DM reward is taken back.` : 'Its DM reward is taken back.'} This can't be undone.`
    : `Delete the cancelled adventure "${adventure.title}" for good? This can't be undone.`;
  return `<form method="POST" action="/admin/adventures/delete" style="display: inline;" onsubmit="return confirm(this.dataset.question)" data-question="${escapeHtml(question)}">
    <input type="hidden" name="adventure_id" value="${Number(adventure.id)}">
    <button type="submit" class="btn btn-small btn-red">Delete</button>
  </form>`;
}

// Cancelled adventures (they never happened): listed so test ones can be deleted.
function cancelledCard(user) {
  const cancelled = db.getCancelledAdventures();
  if (!cancelled.length) return '';
  return `
    <div class="card">
      <details>
        <summary><h3 style="display: inline;">Cancelled adventures (${cancelled.length})</h3></summary>
        <p class="muted small">Adventures that never happened; nothing was awarded. Delete test ones here.</p>
        <table>
          <tbody>
            ${cancelled.map(adventure => `
              <tr>
                <td>${escapeHtml(adventure.created_at || '')}</td>
                <td><strong>${escapeHtml(adventure.title)}</strong></td>
                <td>${adventure.dm_name ? escapeHtml(adventure.dm_name) : '<em>None</em>'}</td>
                <td style="text-align: right;">${deleteButton(adventure, user)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </details>
    </div>`;
}

// The characters taking part, under the adventure's title: "Kael (Ola) · Brin (Tom)".
function partyLine(party) {
  const members = (party || []).filter(member => !member.dmReward);
  const dmReward = (party || []).find(member => member.dmReward);
  if (!members.length && !dmReward) return '<div class="adventure-party muted small">No one in the party yet.</div>';
  return `<div class="adventure-party small">${members.length ? `<span class="muted">Party:</span> ${members
    .map(member => `${escapeHtml(member.name)}${member.player ? ` <span class="muted">(${escapeHtml(member.player)})</span>` : ''}`).join(' · ')}` : ''}${
    dmReward ? `${members.length ? ' · ' : ''}<span class="muted">DM reward:</span> ${escapeHtml(dmReward.name)}` : ''}</div>`;
}

// Adventures that are running, from Discord threads or started by hand.
function renderActiveAdventures({ isAdmin, currentUser, allPlayers }) {
  const active = isAdmin ? db.getActiveAdventures() : db.getAdventuresForUser(currentUser);
  if (!isAdmin && !active.length) return '';
  const parties = db.getAdventureParties(active.map(adventure => adventure.id));
  const date = text => escapeHtml(String(text || '').slice(0, 16));
  return `
    <div class="card">
      <div class="page-head">
        <h3>Running now (${active.length})</h3>
        ${isAdmin ? `<div class="page-actions">
          ${openButton('adventure-start', '+ Start an adventure')}
          ${openButton('adventure-thread', '+ Add a missing thread', 'btn-secondary')}
          ${openButton('adventure-record', '+ Record a finished one', 'btn-secondary')}
        </div>` : ''}
      </div>
      <p class="muted small">New threads in ❗┆zlecenia on Discord show up here by themselves. Open an adventure's table to put the party together, and to finish it: that gives the XP and marks the thread [ZAMKNIĘTE].</p>
      ${active.length ? `
        <table class="roster-table">
          <thead><tr><th>Adventure</th><th>DM</th><th>Started</th><th>Party</th><th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>
            ${active.map(adventure => `
              <tr>
                <td><a class="roster-name" href="/admin?tab=adventures&table=${adventure.id}">${escapeHtml(adventure.title)}</a>
                  ${adventure.thread_url ? ` <a class="muted small" href="${escapeHtml(adventure.thread_url)}" target="_blank" rel="noopener">Discord thread ↗</a>` : ''}
                  ${partyLine(parties[adventure.id])}</td>
                <td>${adventure.dm_name ? escapeHtml(adventure.dm_name) : '<span class="muted">Unknown — not linked to a player</span>'}</td>
                <td>${date(adventure.created_at)}</td>
                <td>${adventure.party_size}</td>
                <td class="roster-actions"><a class="btn btn-small btn-gold" href="/admin?tab=adventures&table=${adventure.id}">Open table</a></td>
              </tr>`).join('')}
          </tbody>
        </table>` : '<p class="muted">No adventures running right now.</p>'}
      ${isAdmin ? dialogHtml({ id: 'adventure-start', title: 'Start an adventure', body: `
        <form method="POST" action="/admin/adventures/start" class="panel-form">
          <p class="panel-hint">For one without a Discord thread. You can link a thread later, on its table.</p>
          <div class="panel-field"><label for="adventure-start-title">Title</label><input type="text" id="adventure-start-title" name="title" maxlength="200" required></div>
          <div class="panel-field"><label for="adventure-start-dm">Who runs it</label><select id="adventure-start-dm" name="dm_player_id">
            <option value="">Not decided yet</option>
            ${allPlayers.map(player => `<option value="${player.id}">${escapeHtml(player.discord_tag)}</option>`).join('')}
          </select></div>
          <div class="panel-actions"><button type="submit" class="btn btn-green">Start it</button></div>
        </form>` }) + dialogHtml({ id: 'adventure-thread', title: 'Add a missing Discord thread', body: `
        <form method="POST" action="/admin/adventures/add-thread" class="panel-form">
          <div class="panel-field"><label for="adventure-thread-id">The thread's link or ID</label><input type="text" id="adventure-thread-id" name="thread" maxlength="200" required aria-describedby="adventure-thread-hint">
            <p class="panel-hint" id="adventure-thread-hint">In Discord, right-click the thread and choose Copy Link. Old and closed threads work too.</p></div>
          <div class="panel-field"><label for="adventure-thread-dm">Who runs it</label><select id="adventure-thread-dm" name="dm_player_id">
            <option value="">Whoever started the thread</option>
            ${allPlayers.map(player => `<option value="${player.id}">${escapeHtml(player.discord_tag)}</option>`).join('')}
          </select></div>
          <label class="panel-check"><input type="checkbox" name="announce" value="1"> <span>Grimbrandt says hello in the thread</span></label>
          <div class="panel-actions"><button type="submit" class="btn btn-green">Add the thread</button></div>
        </form>` }) : ''}
    </div>`;
}

// The DM gold bank: each DM's gold for finished adventures not yet handed to
// one of their characters. Their own for whoever ran one; every bank with gold for the Root DM.
function renderDmGoldBanks({ currentUser }) {
  const banks = db.listDmGoldBanks(currentUser).filter(bank => bank.cp > 0);
  if (!banks.length) return '';
  return `
    <div class="card">
      <h3>💰 DM gold bank</h3>
      <p class="muted small">Gold for the adventures you ran (${escapeHtml(formatCp(db.DM_GOLD_CP))} each, unless you chose another amount), not yet given to your characters. Hand out as much as you like, whenever you like.</p>
      ${banks.map(bank => `
        <form method="POST" action="/admin/adventures/dm-gold" class="table-filter">
          <input type="hidden" name="player_id" value="${bank.playerId}">
          <strong>${escapeHtml(bank.player)}</strong>: <span>${escapeHtml(formatCp(bank.cp))}</span>
          ${bank.characters.length ? `
            <input type="text" name="gp" inputmode="decimal" required placeholder="gp" value="${(bank.cp / 100).toFixed(bank.cp % 100 ? 2 : 0)}" class="inventory-qty" aria-label="Gold to give (gp)">
            <select name="character_id" required aria-label="Character">
              ${bank.characters.map(character => `<option value="${character.id}">${escapeHtml(character.name)} (purse ${escapeHtml(formatCp(character.gold_cp))})</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-small btn-gold">Give</button>` : '<span class="muted small">No living characters to give it to.</span>'}
        </form>`).join('')}
    </div>`;
}

module.exports = function renderAdventuresTab(ctx) {
  const { req, isAdmin, currentUser } = ctx;
  let contentHtml = '';
  const tableId = Number.parseInt(req.query.table, 10);
  if (Number.isSafeInteger(tableId) && tableId > 0) return renderAdventureTable(tableId, isAdmin, currentUser);
  const allAdventures = db.getAllAdventures ? db.getAllAdventures() : [];
  const finishedParties = db.getAdventureParties(allAdventures.map(adventure => adventure.id));
  const artCount = db.artCounts().byAdventure;
  const allPlayers = db.getAllPlayers ? db.getAllPlayers() : [];
  const editAdvId = isAdmin && req.query.edit_adv ? Number(req.query.edit_adv) : null;
  let editingAdventure = null;
  let editingParticipantIds = [];

  let editRefused = false;
  if (Number.isSafeInteger(editAdvId) && editAdvId > 0) {
    editingAdventure = db.getAdventureById(editAdvId) || null;
    // Only the DM who ran it (or the Root DM) edits a finished adventure.
    if (editingAdventure && !db.canEditAdventure(editingAdventure, currentUser)) {
      editingAdventure = null;
      editRefused = true;
    }
    if (editingAdventure) {
      editingParticipantIds = db.getAdventureParticipantIds(editAdvId);
    }
  }
  if (editRefused) {
    ctx.setStatusBanner('<div class="alert red">Only the DM who ran this adventure (or the Root DM) can edit it.</div>');
  } else if (req.query.edit_adv && !editingAdventure) {
    ctx.setStatusBanner('<div class="alert red">Adventure not found. It may have been deleted.</div>');
  }

  const allCharacters = db.getAllCharacters
    ? db.getAllCharacters()
    : db.prepare('SELECT c.*, p.discord_tag, p.dm_points FROM characters c LEFT JOIN players p ON c.player_id = p.id ORDER BY c.name ASC').all();
  const playerRows = db.getAllPlayersWithCharacters ? db.getAllPlayersWithCharacters() : [];
  const activeCharacters = playerRows.filter(r => r.character_id && r.character_status === 'alive');
  const adventureCharacters = editingAdventure
    ? allCharacters
      .filter(c => c.status === 'alive' || editingParticipantIds.includes(c.id))
      .map(c => ({
        character_id: c.id,
        character_name: c.name,
        character_level: c.level,
        character_class: c.class,
        discord_tag: c.discord_tag,
        player_id: c.player_id
      }))
    : activeCharacters;
  const playersById = new Map(allPlayers.map(player => [player.id, player]));
  const charactersByPlayer = new Map();
  adventureCharacters.forEach(character => {
    if (!charactersByPlayer.has(character.player_id)) {
      charactersByPlayer.set(character.player_id, []);
    }
    charactersByPlayer.get(character.player_id).push(character);
  });
  const characterGroupsHtml = Array.from(charactersByPlayer.entries()).map(([playerId, characters]) => {
    const player = playersById.get(playerId);
    const playerName = player ? player.discord_tag : (characters[0].discord_tag || 'Unknown');
    return `
      <div class="player-group" data-player="${escapeHtml(playerName.toLowerCase())}">
        <div class="player-group-title">
          ${escapeHtml(playerName)} 
        </div>
        <div class="character-grid">
          ${characters.map(c => `
            <div class="char-item" data-name="${escapeHtml(c.character_name.toLowerCase())}" data-player="${escapeHtml(playerName.toLowerCase())}">
              <label>
                <input class="char-checkbox" type="checkbox" name="character_ids" value="${c.character_id}" id="adventure_char_${c.character_id}" ${editingParticipantIds.includes(c.character_id) ? 'checked' : ''}>
                <strong>${escapeHtml(c.character_name)}</strong> <span class="muted">(level ${c.character_level} ${escapeHtml(c.character_class)})</span>
              </label>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');
  const adventureFormAction = editingAdventure ? '/admin/adventures/edit' : '/admin/adventures/add';

  const value = key => (editingAdventure ? escapeHtml(editingAdventure[key] || '') : '');
  // Recording one by hand, or editing a finished one (?edit_adv=, from its row).
  const recordDialog = !isAdmin ? '' : dialogHtml({
    id: 'adventure-record',
    title: editingAdventure ? `Edit ${editingAdventure.title}` : 'Record a finished adventure',
    startOpen: Boolean(editingAdventure),
    closeHref: editingAdventure ? '/admin?tab=adventures' : '',
    body: `
      <form method="POST" action="${adventureFormAction}" class="panel-form">
        ${editingAdventure ? `<input type="hidden" name="adventure_id" value="${editingAdventure.id}">` : ''}
        <p class="panel-hint">${editingAdventure
          ? "Changing the XP, the party or the DM corrects everyone's XP to match."
          : 'For an adventure that never had a table here. Everyone picked below gets the XP, and so does the DM.'}</p>
        <div class="panel-field">
          <label for="record-title">Title</label>
          <input type="text" id="record-title" name="title" value="${value('title')}" required>
        </div>
        <div class="panel-two">
          <div class="panel-field">
            <label for="record-dm">Who ran it</label>
            <select id="record-dm" name="dm_player_id">
              <option value="">Nobody (no DM reward)</option>
              ${allPlayers.map(p => `<option value="${p.id}" ${editingAdventure && Number(p.id) === Number(editingAdventure.dm_player_id) ? 'selected' : ''}>${escapeHtml(p.discord_tag)}</option>`).join('')}
            </select>
          </div>
          <div class="panel-field">
            <label for="record-xp">XP for each character</label>
            <input type="number" id="record-xp" name="xp_awarded" min="0" value="${editingAdventure ? editingAdventure.xp_awarded : 1}" required data-zero-xp-check>
          </div>
        </div>
        <div class="panel-field">
          <label for="record-dm-character">The DM's own XP goes to</label>
          <select id="record-dm-character" name="dm_character_id" aria-describedby="record-dm-hint">
            <option value="">DM points, to use later</option>
            ${allCharacters.map(c => `<option value="${c.id}" ${editingAdventure && Number(c.id) === Number(editingAdventure.dm_character_id) ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.discord_tag || 'Unknown')}, level ${c.level}, ${c.xp} XP)</option>`).join('')}
          </select>
          <p class="panel-hint" id="record-dm-hint">The DM gets as much XP as the party, and at least 1. Pick one of their characters, or keep it as DM points (1 point = 1 XP).</p>
        </div>
        ${editingAdventure ? '' : `<div class="panel-field">
          <label for="record-dm-gold">Gold for the DM (gp)</label>
          <input type="text" id="record-dm-gold" name="dm_gold_gp" inputmode="decimal" value="${db.DM_GOLD_CP / 100}" required aria-describedby="record-gold-hint">
          <p class="panel-hint" id="record-gold-hint">Goes to their DM gold bank, to hand out to their characters.</p>
        </div>`}
        <div class="panel-field">
          <label for="record-notes">What happened</label>
          <textarea id="record-notes" name="description" rows="3">${value('description')}</textarea>
        </div>
        <fieldset class="panel-field">
          <legend>Who took part <span class="panel-hint" id="selected-count" role="status">Selected: 0</span></legend>
          <input type="search" id="character-search" placeholder="Search player or character…" aria-label="Search player or character">
          <div class="record-characters">${characterGroupsHtml || '<p class="panel-hint">No living characters yet.</p>'}</div>
          <div id="selected-badges-container" class="record-party"></div>
        </fieldset>
        <div class="panel-actions"><button type="submit" class="btn btn-green">${editingAdventure ? 'Save' : 'Record it and give the XP'}</button></div>
      </form>
      ${editingAdventure && db.canDeleteAdventure(editingAdventure, currentUser) ? `<div class="panel-danger">${deleteButton(editingAdventure, currentUser, finishedParties[editingAdventure.id])}</div>` : ''}
      <script>
        // Zero XP is allowed; Grimbrandt only checks it was meant.
        document.querySelectorAll('[data-zero-xp-check]').forEach(input => input.form.addEventListener('submit', event => {
          if (Number(input.value) !== 0) return;
          const sure = window.confirm('Grimbrandt pauses, quill in the air. Zero XP for this one?\\n\\nIt is not his place to judge, only to remember.');
          if (!sure) event.preventDefault();
        }));
      </script>`
  });

  contentHtml = `
    ${renderActiveAdventures({ isAdmin, currentUser, allPlayers })}
    ${renderDmGoldBanks({ currentUser })}
    ${recordDialog}

    <!-- Adventures History Table -->
    <div class="card">
      <h3>Finished adventures (${allAdventures.length})</h3>
      <div class="adventure-table-wrap">
      <table id="finished-adventures" data-filter="" data-item-label="adventures" data-search-placeholder="Search title, DM, character or notes…">
        <thead>
          <tr>
            <th class="sortable">Date</th>
            <th class="sortable">Title</th>
            <th class="sortable">DM</th>
            <th class="sortable">XP each</th>
            <th>Notes</th>
            ${isAdmin ? '<th><span class="visually-hidden">Actions</span></th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${allAdventures.length === 0 ? `<tr><td colspan="${isAdmin ? 6 : 5}">No completed adventures recorded yet.</td></tr>` : allAdventures.map(adv => `
            <tr>
              <td data-sort="${adv.created_at}" class="nowrap">${escapeHtml(String(adv.created_at || '').slice(0, 10))}</td>
              <td data-sort="${escapeHtml(adv.title)}"><strong>${escapeHtml(adv.title)}</strong>${artCount.has(adv.id) ? ` <a class="small" href="/admin?tab=art&adventure=${adv.id}" title="Art from this adventure">🎨 ${artCount.get(adv.id)}</a>` : ''}${partyLine(finishedParties[adv.id])}</td>
              <td data-sort="${escapeHtml(adv.dm_name || '')}">${adv.dm_name ? escapeHtml(adv.dm_name) : '<em>None</em>'}</td>
              <td data-sort="${adv.xp_awarded}"><span class="tag green">+${adv.xp_awarded} XP</span></td>
              <td>${escapeHtml(adv.description || '—')}</td>
              ${isAdmin ? `<td style="text-align: right; white-space: nowrap;">${db.canEditAdventure(adv, currentUser) ? `<a class="btn btn-small btn-secondary" href="/admin?tab=adventures&edit_adv=${adv.id}" aria-label="Edit ${escapeHtml(adv.title)}">Edit</a>` : ''}</td>` : ''}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    </div>
    ${isAdmin ? cancelledCard(currentUser) : ''}
    <details class="card">
      <summary><strong>How characters level up</strong></summary>
      <ul>
        <li>Every new character starts at <strong>level 3</strong> with 0 XP. An adventure usually gives 1 XP.</li>
        <li><strong>Level 4</strong> takes 3 XP.</li>
        <li><strong>Level 5</strong> takes 4 more (7 in all), and so does every level after it.</li>
        <li><strong>The DM</strong> earns as much XP as the party, at least 1: for one of their characters, or as DM points to use later (1 point = 1 XP).</li>
      </ul>
    </details>
  `;
  return contentHtml;
};

// views/tabs/players.js — "players" tab of the admin panel.

'use strict';

const db = require('../../db');
const { formatCp } = require('../../currency');
const { DND_SPECIES, DND_DATA, DND_CLASSES_AND_SUBCLASSES } = require('../../dndData');
const { escapeHtml, dialogHtml, openButton, coinFields } = require('../helpers');

module.exports = function renderPlayersTab(ctx) {
  const { req, currentUser, isAdmin, isRootAdmin, status } = ctx;
  let contentHtml = '';
  const allPlayers = (db.getAllPlayers ? db.getAllPlayers() : [])
    .filter(player => isAdmin || player.id === currentUser.id);
  const playerView = isRootAdmin && req.query.view === 'accounts' ? 'accounts' : 'roster';
  const playersSubnavHtml = isRootAdmin ? `
    <div class="player-subtabs" role="tablist" aria-label="Players sections">
      <a href="/admin?tab=players&view=roster" class="${playerView === 'roster' ? 'active' : ''}" role="tab" aria-selected="${playerView === 'roster'}">Character Roster</a>
      <a href="/admin?tab=players&view=accounts" class="${playerView === 'accounts' ? 'active' : ''}" role="tab" aria-selected="${playerView === 'accounts'}">Passwords &amp; Roles</a>
    </div>
  ` : '';
  const playerRows = (db.getAllPlayersWithCharacters ? db.getAllPlayersWithCharacters() : [])
    .filter(row => isAdmin || row.player_id === currentUser.id);

  const classNames = Object.keys(DND_CLASSES_AND_SUBCLASSES);
  const dndClassesJson = JSON.stringify(DND_CLASSES_AND_SUBCLASSES).replace(/</g, '\\u003c');
  const dndSpeciesJson = JSON.stringify(DND_DATA.species).replace(/</g, '\\u003c');
  const option = value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`;

  const addPlayerDialog = dialogHtml({ id: 'player-add', title: 'Add a player', body: `
    <form method="POST" action="/admin/players/add" class="panel-form">
      <div class="panel-field">
        <label for="player-add-tag">Discord name</label>
        <input type="text" id="player-add-tag" name="discord_tag" placeholder="e.g. liam_rpg" required>
      </div>
      <div class="panel-field">
        <label for="player-add-id">Discord ID</label>
        <input type="text" id="player-add-id" name="discord_id" placeholder="e.g. 289123456789012345" inputmode="numeric" required aria-describedby="player-add-hint">
        <p class="panel-hint" id="player-add-hint">The long number from Discord: right-click the user, then Copy User ID. Grimbold uses it to recognise the player.</p>
      </div>
      <div class="panel-actions"><button type="submit" class="btn btn-green">Add the player</button></div>
    </form>` });
  const addCharacterDialog = dialogHtml({ id: 'character-add', title: 'Add a character', body: !allPlayers.length ? '<p>Add a player first.</p>' : `
    <form method="POST" action="/admin/characters/add" class="panel-form">
      <p class="panel-hint">A quick entry, for a character without a sheet yet. Players build a full one themselves on the Character Sheet tab.</p>
      <div class="panel-two">
        <div class="panel-field">
          <label for="character-add-player">Player</label>
          <select id="character-add-player" name="player_id" required>${allPlayers.map(player => `<option value="${player.id}">${escapeHtml(player.discord_tag)}</option>`).join('')}</select>
        </div>
        <div class="panel-field">
          <label for="character-add-name">Character's name</label>
          <input type="text" id="character-add-name" name="name" required>
        </div>
      </div>
      <div class="panel-field">
        <label for="addSpeciesSelect">Species</label>
        <select name="race" id="addSpeciesSelect" required><option value="">Choose…</option>${DND_SPECIES.map(option).join('')}</select>
        <div id="addSpeciesTraits" class="species-traits" aria-live="polite" hidden></div>
      </div>
      <div class="panel-two">
        <div class="panel-field">
          <label for="addClassSelect">Class</label>
          <select name="class_name" id="addClassSelect" required><option value="">Choose…</option>${classNames.map(option).join('')}</select>
        </div>
        <div class="panel-field">
          <label for="addSubclassSelect">Subclass</label>
          <select name="subclass" id="addSubclassSelect"><option value="">None yet</option></select>
        </div>
      </div>
      <div class="panel-two">
        <div class="panel-field">
          <label for="character-add-xp">XP</label>
          <input type="number" id="character-add-xp" name="xp" min="0" value="0" required aria-describedby="character-add-xp-hint">
          <p class="panel-hint" id="character-add-xp-hint">0 XP is level 3. The level follows from the XP.</p>
        </div>
        <div class="panel-field">
          <label for="character-add-gold">Gold</label>
          <input type="number" id="character-add-gold" name="gold_gp" min="0" step="0.01" value="0" required>
        </div>
      </div>
      <div class="panel-field">
        <label for="character-add-status">Alive or dead</label>
        <select id="character-add-status" name="status" required><option value="alive" selected>Alive</option><option value="dead">Dead</option></select>
      </div>
      <div class="panel-actions"><button type="submit" class="btn btn-green">Add the character</button></div>
    </form>` });

  const rosterHtml = `
    
    <div class="card">
      <div class="page-head">
        <h3>${isAdmin ? 'Players and characters' : 'My characters'} (${playerRows.filter(r => r.character_id).length} characters)</h3>
        ${isAdmin ? `<div class="page-actions">${openButton('player-add', '+ Add player')}${openButton('character-add', '+ Add character')}</div>` : ''}
      </div>
      <table id="player-roster" data-filter="" data-page-size="100" data-item-label="rows" data-search-placeholder="Search player, character, species or class…">
        <thead>
          <tr>
            <th class="sortable">Player</th>
            <th class="sortable">Character</th>
            <th class="sortable">Species</th>
            <th class="sortable">Class</th>
            <th class="sortable">Level</th>
            <th class="sortable">XP</th>
            <th class="sortable">Purse</th>
            <th class="sortable">Status</th>
            ${isAdmin ? '<th><span class="visually-hidden">Actions</span></th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${playerRows.length === 0 ? `<tr><td colspan="${8 + (isAdmin ? 1 : 0)}">${isAdmin ? 'No players or characters registered yet.' : 'No characters are linked to your player account yet.'}</td></tr>` : playerRows.map(row => `
            <tr class="${row.player_id === currentUser.id ? 'player-self' : ''}">
              <td data-sort="${escapeHtml(row.discord_tag)}">
                <strong>${escapeHtml(row.discord_tag)}</strong>
              </td>
              <td data-sort="${escapeHtml(row.character_name || '')}">
                <span class="roster-character">
                  ${row.character_portrait_file ? `<img class="roster-portrait" src="/api/characters/${Number(row.character_id)}/portrait?v=${encodeURIComponent(row.character_portrait_file)}" alt="" loading="lazy">` : ''}
                  ${row.character_name
                    ? `<a href="/admin?tab=character-sheet&edit_char=${Number(row.character_id)}" class="roster-character-name" title="Open the character sheet">${escapeHtml(row.character_name)}</a>`
                    : '<em style="color: #b5bac1;">No character</em>'}
                </span>
              </td>
              <td data-sort="${escapeHtml(row.character_race || '')}">${row.character_race ? escapeHtml(row.character_race) : '—'}</td>
              <td data-sort="${escapeHtml(row.character_class || '')}">
                ${row.character_class ? `${escapeHtml(row.character_class)}${row.character_subclass ? ` (${escapeHtml(row.character_subclass)})` : ''}` : '—'}
              </td>
              <td data-sort="${row.character_level || 0}">${row.character_id ? row.character_level || 3 : '—'}</td>
              <td data-sort="${row.character_xp || 0}">${row.character_xp !== null && row.character_xp !== undefined ? row.character_xp : '—'}</td>
              <td data-sort="${row.character_gold_cp || 0}">${row.character_id ? formatCp(row.character_gold_cp || 0) : '—'}</td>
              <td data-sort="${row.character_status || ''}">
                ${row.character_status === 'alive' 
                  ? '<span class="tag green">Alive</span>' 
                  : row.character_status === 'dead' 
                    ? '<span class="tag red">Dead</span>' 
                    : '—'}
              </td>
              ${isAdmin ? `<td class="nowrap">
                ${row.character_id ? `<button type="button" class="btn btn-small btn-secondary edit-character" data-character-id="${row.character_id}" data-character-name="${escapeHtml(row.character_name)}" data-character-gold-cp="${row.character_gold_cp || 0}" aria-label="Edit character ${escapeHtml(row.character_name)}">Edit character</button>` : ''}
                <button type="button" class="btn btn-small btn-secondary edit-player" aria-label="Edit player ${escapeHtml(row.discord_tag)}" data-player-id="${Number(row.player_id)}" data-player-tag="${escapeHtml(row.discord_tag)}" data-player-discord-id="${escapeHtml(row.discord_id)}" data-can-delete="${row.character_id ? '' : '1'}">Edit player</button>
              </td>` : ''}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>

    ${isAdmin ? `
      ${addPlayerDialog}
      ${addCharacterDialog}
      ${dialogHtml({ id: 'player-edit', title: 'Edit player', body: `
        <form method="POST" action="/admin/players/update" class="panel-form">
          <input type="hidden" name="id">
          <div class="panel-field"><label for="player-edit-tag">Discord name</label><input type="text" id="player-edit-tag" name="discord_tag" required></div>
          <div class="panel-field">
            <label for="player-edit-id">Discord ID</label>
            <input type="text" id="player-edit-id" name="discord_id" required inputmode="numeric" pattern="[0-9]{5,25}" title="The numeric Discord user ID" aria-describedby="player-edit-hint">
            <p class="panel-hint" id="player-edit-hint">The long number from Discord: right-click the user, then Copy User ID. Grimbold uses it to recognise the player.</p>
          </div>
          <div class="panel-actions"><button type="submit" class="btn btn-green">Save</button></div>
        </form>
        <div class="panel-danger">
          <form method="POST" action="/admin/players/delete" id="player-delete">
            <input type="hidden" name="id">
            <button type="submit" class="btn btn-red">Delete this player</button>
          </form>
          <p class="panel-hint" id="player-delete-no">A player with characters can't be deleted here: delete the characters first.</p>
        </div>` })}
      ${dialogHtml({ id: 'character-edit', title: 'Edit character', body: `
        <p><a id="character-edit-sheet">Open the character sheet</a> for everything but the purse.</p>
        <form class="panel-form" id="purse-form">
          <fieldset class="panel-field"><legend>Purse</legend>${coinFields()}</fieldset>
          <div class="panel-field">
            <label for="purse-reason">Reason <span class="panel-hint">(optional)</span></label>
            <input type="text" id="purse-reason" name="reason" maxlength="200" placeholder="e.g. Reward from the Mayor of Phandalin" aria-describedby="purse-hint">
            <p class="panel-hint" id="purse-hint">Shown in the character's Discord thread.</p>
          </div>
          <p class="panel-message" id="purse-message" role="status"></p>
          <div class="panel-actions"><button type="submit" class="btn btn-green">Save the purse</button></div>
        </form>
        <div class="panel-danger">
          <form method="POST" action="/admin/characters/delete" id="character-delete">
            <input type="hidden" name="id">
            <button type="submit" class="btn btn-red">Delete this character</button>
          </form>
        </div>` })}
    ` : ''}

    <script>
      const classTree = ${dndClassesJson};
      const speciesData = ${dndSpeciesJson};

      const byId = id => document.getElementById(id);
      // The rows may be sorted or filtered, so one listener for all of them.
      document.getElementById('player-roster').addEventListener('click', event => {
        const player = event.target.closest('.edit-player');
        if (player) {
          const { playerId, playerTag, playerDiscordId, canDelete } = player.dataset;
          const form = byId('player-edit').querySelector('form');
          form.elements.id.value = playerId;
          form.elements.discord_tag.value = playerTag;
          form.elements.discord_id.value = playerDiscordId;
          byId('player-edit-title').textContent = 'Edit player ' + playerTag;
          byId('player-delete').elements.id.value = playerId;
          byId('player-delete').dataset.question = 'Delete player "' + playerTag + '"?';
          byId('player-delete').hidden = !canDelete;
          byId('player-delete-no').hidden = Boolean(canDelete);
          byId('player-edit').showModal();
        }
        const character = event.target.closest('.edit-character');
        if (character) {
          const { characterId, characterName, characterGoldCp } = character.dataset;
          const cp = Number(characterGoldCp) || 0;
          const coins = byId('purse-form').elements;
          coins.gp.value = Math.floor(cp / 100);
          coins.sp.value = Math.floor((cp % 100) / 10);
          coins.cp.value = cp % 10;
          coins.reason.value = '';
          byId('purse-form').dataset.characterId = characterId;
          byId('purse-message').textContent = '';
          byId('character-edit-title').textContent = 'Edit ' + characterName;
          byId('character-edit-sheet').href = '/admin?tab=character-sheet&edit_char=' + encodeURIComponent(characterId);
          byId('character-delete').elements.id.value = characterId;
          byId('character-delete').dataset.question = 'Delete character "' + characterName + '" for good?';
          byId('character-edit').showModal();
        }
      });
      for (const id of ['player-delete', 'character-delete']) {
        if (byId(id)) byId(id).addEventListener('submit', event => { if (!confirm(event.currentTarget.dataset.question)) event.preventDefault(); });
      }
      if (byId('purse-form')) byId('purse-form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button[type=submit]');
        const message = byId('purse-message');
        const say = (text, isError) => { message.textContent = text; message.classList.toggle('is-error', Boolean(isError)); };
        button.disabled = true;
        say('Saving…');
        try {
          const response = await fetch('/api/characters/' + encodeURIComponent(form.dataset.characterId) + '/gold', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gp: form.elements.gp.value, sp: form.elements.sp.value, cp: form.elements.cp.value, reason: form.elements.reason.value })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Could not update the purse.');
          const note = data.note || {};
          say('Purse set to ' + data.formatted + '. ' + (note.ok ? 'Grimbold noted it in the character thread.' : note.ok === null ? note.reason : 'Not posted to Discord: ' + (note.reason || 'unknown reason') + '.'));
          window.setTimeout(() => window.location.reload(), note.ok ? 1500 : 4000);
        } catch (error) {
          say(error.message, true);
          button.disabled = false;
        }
      });

      function updateSpeciesTraits(selectId, displayId) {
        const select = document.getElementById(selectId);
        const display = document.getElementById(displayId);
        if (!select || !display) return;

        const species = speciesData[select.value];
        display.hidden = !species;
        if (!species) {
          display.replaceChildren();
          return;
        }

        const heading = document.createElement('strong');
        heading.textContent = 'Traits';
        const details = document.createElement('p');
        details.className = 'muted small';
        details.textContent = 'Size: ' + species.size + ' · Speed: ' + species.speed + ' ft.';
        const list = document.createElement('ul');
        species.traits.forEach(trait => {
          const item = document.createElement('li');
          const name = document.createElement('strong');
          name.textContent = trait.name;
          item.append(name, document.createTextNode(' — ' + trait.description));
          list.appendChild(item);
        });
        display.replaceChildren(heading, details, list);
      }

      document.getElementById('addSpeciesSelect')?.addEventListener('change', () => {
        updateSpeciesTraits('addSpeciesSelect', 'addSpeciesTraits');
      });

      document.getElementById('addClassSelect')?.addEventListener('change', event => {
        document.getElementById('addSubclassSelect').replaceChildren(new Option('None yet', ''), ...(classTree[event.target.value] || []).map(name => new Option(name, name)));
      });
    </script>
  `;

  // Grimbold DMs the players without a password their login details.
  const loginInvites = require('../../loginInvites');
  const withoutPassword = allPlayers.filter(player => !player.has_password);
  const loginInvitesHtml = withoutPassword.length ? `
      <div class="login-invites">
        <p><strong>${withoutPassword.length} without a password:</strong> ${withoutPassword.map(player => escapeHtml(player.discord_tag)).join(', ')}</p>
        <details>
          <summary class="small">The message each one gets (with their own username and a new password)</summary>
          <pre class="small" style="white-space: pre-wrap">${escapeHtml(loginInvites.inviteMessage({ username: withoutPassword[0].discord_tag, password: 'ember-otter-quill-42' }))}</pre>
        </details>
        <form method="POST" action="/admin/players/send-logins" onsubmit="return confirm('Grimbold will DM ${withoutPassword.length} player(s) a new password and the login link. Send?')">
          <button type="submit" class="btn btn-small btn-gold">✉️ Send login details by Discord DM</button>
        </form>
        <p class="muted small">Each gets a fresh password; it is saved only if the DM goes through (closed DMs are listed afterwards).</p>
      </div>` : '<p class="muted small">Every player has a password.</p>';
  const accountAccessHtml = `
    <section class="card">
      <h3>Passwords &amp; Roles (${allPlayers.length} accounts)</h3>
      <p class="muted">Set a new password for a player, or make them a DM.</p>
      ${loginInvitesHtml}
      <div class="analytics-table-wrap">
        <table>
          <thead>
            <tr>
              <th class="sortable">Player</th>
              <th class="sortable">Discord ID</th>
              <th class="sortable">Role</th>
              <th>New password and role</th>
            </tr>
          </thead>
          <tbody>
            ${allPlayers.length === 0 ? '<tr><td colspan="4" class="analytics-empty">No players registered yet.</td></tr>' : allPlayers.map(player => `
              <tr>
                <td><strong>${escapeHtml(player.discord_tag)}</strong></td>
                <td><small class="muted">${escapeHtml(player.discord_id)}</small></td>
                <td><span class="analytics-badge ${player.role === 'admin' ? 'primary' : ''}">${player.role === 'admin' ? 'DM' : 'Player'}</span></td>
                <td>
                  <form method="POST" action="/admin/players/set-access" class="player-credentials-form">
                    <input type="hidden" name="player_id" value="${player.id}">
                    <input type="password" name="password" placeholder="${player.has_password ? 'New password' : 'First password'}" aria-label="Set password for ${escapeHtml(player.discord_tag)}" autocomplete="new-password" minlength="4" required>
                    <select name="role" aria-label="Role for ${escapeHtml(player.discord_tag)}">
                      <option value="player" ${player.role !== 'admin' ? 'selected' : ''}>Player</option>
                      <option value="admin" ${player.role === 'admin' ? 'selected' : ''}>DM</option>
                    </select>
                    <button type="submit" class="btn btn-small btn-gold">Save</button>
                  </form>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  contentHtml = `${playersSubnavHtml}${playerView === 'accounts' ? accountAccessHtml : rosterHtml}`;
  return contentHtml;
};

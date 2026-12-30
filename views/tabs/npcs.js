// views/tabs/npcs.js — "Notable NPCs" tab: Kevah, Arleta and the rest. Players
// see who they are (name, role, portrait, adventures); DMs also see the lore,
// personality, status, stats, notes, and which DM looks after each
// NPC and whether they have plans for them. DMs add and edit NPCs here.

'use strict';

const db = require('../../db');
const rules = require('../../rules');
const { escapeHtml } = require('../helpers');
const { tokenStripHtml } = require('./tokens');

const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const STATUS_TAGS = { alive: '', dead: '<span class="tag red">Dead</span>', unknown: '<span class="tag">Whereabouts unknown</span>' };
const PLAN_LABELS = { '': 'Not said', reserved: '🔒 Reserved (ask me first)', free: 'Free to use (one-off)' };
const signed = n => (n >= 0 ? `+${n}` : String(n));

function hasStats(stats) {
  return Boolean(stats.baseMonster) || stats.armorClass !== null || stats.hpMax !== null || Boolean(stats.speed) || Object.keys(stats.abilities).length > 0;
}

function statsHtml(stats) {
  const hp = Number.isInteger(stats.hpMax)
    ? `${stats.hpCurrent ?? stats.hpMax} / ${stats.hpMax}${stats.hpTemp ? ` (+${stats.hpTemp} temp)` : ''}`
    : '—';
  const abilities = ABILITIES.filter(ability => stats.abilities[ability]);
  const base = stats.baseMonster;
  return `
    ${base ? `<div class="small">Statblock: ${base.found
      ? `<a href="/admin?tab=monsters&monster=${encodeURIComponent(base.name)}">${escapeHtml(base.name)}</a> <span class="muted">(CR ${escapeHtml(base.crText)})</span>`
      : `${escapeHtml(base.name)} <span class="muted">(not in the monster list on this server)</span>`}</div>` : ''}
    <div class="npc-stats">
      <span><small>AC</small><strong>${stats.armorClass ?? '—'}</strong></span>
      <span><small>HP</small><strong>${hp}</strong></span>
      ${stats.speed ? `<span><small>Speed</small><strong>${escapeHtml(stats.speed)}</strong></span>` : ''}
    </div>
    ${abilities.length ? `<div class="npc-abilities">${abilities.map(ability => `<span><small>${ability.toUpperCase()}</small> ${stats.abilities[ability].score} (${signed(stats.abilities[ability].modifier)})</span>`).join('')}</div>` : ''}`;
}

// Who looks after the NPC, and whether other DMs may use them freely.
function plansHtml(npc) {
  const owner = npc.owner ? `<span class="muted small">DM: ${escapeHtml(npc.owner.tag)}</span>` : '<span class="muted small">No owning DM</span>';
  const tag = npc.plans === 'reserved' ? '<span class="tag gold">🔒 Reserved</span>'
    : npc.plans === 'free' ? '<span class="tag green">Free to use</span>' : '';
  return `<div class="npc-plans">${tag} ${owner}${npc.plansNote ? `<p class="small">${escapeHtml(npc.plansNote)}</p>` : ''}</div>`;
}

// What public/npc-filter.js searches, filters and sorts by. Availability,
// status and the owning DM are for DMs only: they stay out of a player's page.
function cardData(npc, isAdmin) {
  const data = {
    id: npc.id,
    name: npc.name,
    role: npc.affiliation || '',
    search: [npc.name, npc.affiliation, ...npc.adventures.map(adventure => adventure.title), isAdmin && npc.owner ? npc.owner.tag : ''].filter(Boolean).join(' ').toLowerCase(),
    adventures: npc.adventures.map(adventure => adventure.id).join(' '),
    appearances: npc.adventures.length,
    seen: Math.max(0, ...npc.adventures.map(adventure => adventure.id)),
    ...(isAdmin ? { plans: npc.plans || 'unsaid', status: npc.status, owner: npc.owner ? npc.owner.tag : '', 'owner-id': npc.owner ? npc.owner.id : 'none' } : {})
  };
  return Object.entries(data).map(([key, value]) => `data-${key}="${escapeHtml(String(value))}"`).join(' ');
}

function filterBar(npcs, isAdmin) {
  const select = (key, label, options) => `<select data-npc-filter="${key}" aria-label="${label}">${options.map(([value, text]) => `<option value="${escapeHtml(String(value))}">${escapeHtml(text)}</option>`).join('')}</select>`;
  const counted = (value, text, test) => [value, `${text} (${npcs.filter(test).length})`];
  const adventures = [...new Map(npcs.flatMap(npc => npc.adventures).map(adventure => [adventure.id, adventure])).values()].sort((a, b) => b.id - a.id);
  const owners = isAdmin ? [...new Map(npcs.filter(npc => npc.owner).map(npc => [npc.owner.id, npc.owner])).values()].sort((a, b) => a.tag.localeCompare(b.tag)) : [];
  return `
      <div class="table-filter" id="npc-filter" role="search" aria-label="Filter and sort NPCs">
        <input type="search" data-npc-filter="search" placeholder="Search name, role${isAdmin ? ', adventure or DM' : ' or adventure'}…" aria-label="Search NPCs" autocomplete="off">
        ${isAdmin ? select('plans', 'Filter by availability', [['', 'Any availability'],
    counted('free', 'Free to use', npc => npc.plans === 'free'),
    counted('reserved', 'Reserved', npc => npc.plans === 'reserved'),
    counted('unsaid', 'Not said', npc => !npc.plans)]) : ''}
        ${isAdmin ? select('status', 'Filter by status', [['', 'Any status'],
    counted('alive', 'Alive', npc => npc.status === 'alive'),
    counted('dead', 'Dead', npc => npc.status === 'dead'),
    counted('unknown', 'Whereabouts unknown', npc => npc.status === 'unknown')]) : ''}
        ${isAdmin ? select('owner', 'Filter by DM', [['', 'All DMs'],
    ...owners.map(owner => counted(owner.id, owner.tag, npc => npc.owner && npc.owner.id === owner.id)),
    counted('none', 'No owning DM', npc => !npc.owner)]) : ''}
        ${adventures.length ? select('adventure', 'Filter by adventure', [['', 'All adventures'], ...adventures.map(adventure => [adventure.id, adventure.title])]) : ''}
        ${select('sort', 'Sort NPCs', [['name', 'Sort: name A–Z'], ['name-desc', 'Sort: name Z–A'],
    ...(isAdmin ? [['availability', 'Sort: availability']] : []),
    ['role', 'Sort: role'],
    ...(isAdmin ? [['owner', 'Sort: DM']] : []),
    ['seen', 'Sort: latest adventure'], ['appearances', 'Sort: most adventures'], ['newest', 'Sort: newest NPC']])}
        <button type="button" class="btn btn-small btn-secondary" id="npcFilterClear">Clear</button>
        <span id="npcFilterCount" class="muted small table-filter-count" role="status"></span>
      </div>`;
}

function npcCard(npc, isAdmin) {
  return `
    <article class="card npc-card" id="npc-${npc.id}" ${cardData(npc, isAdmin)}>
      <header class="npc-card-header">
        ${npc.portraitUrl ? `<img class="npc-portrait" src="${escapeHtml(npc.portraitUrl)}" alt="" loading="lazy">` : ''}
        <div class="npc-card-title">
          <h3>${escapeHtml(npc.name)} ${isAdmin ? STATUS_TAGS[npc.status] || '' : ''}${isAdmin && npc.private ? ' <span class="tag gold" title="Only its DM and the Root DM see this NPC">🔒 Private</span>' : ''}</h3>
          ${npc.affiliation ? `<div class="muted small">${escapeHtml(npc.affiliation)}</div>` : ''}
        </div>
        ${isAdmin ? `<div class="npc-card-actions"><a class="btn btn-small btn-gold" href="/admin?tab=npcs&voice=${npc.id}" title="Speak as ${escapeHtml(npc.name)} in Discord">🗣 Voice</a><a class="btn btn-small btn-secondary" href="/admin?tab=npcs&edit_npc=${npc.id}" aria-label="Edit ${escapeHtml(npc.name)}">Edit</a></div>` : ''}
      </header>
      ${isAdmin ? plansHtml(npc) : ''}
      ${isAdmin && npc.personality ? `<p class="npc-personality"><strong>Personality:</strong> ${escapeHtml(npc.personality)}</p>` : ''}
      ${isAdmin && npc.description ? `<details class="npc-dm-notes"><summary>Lore</summary><p class="npc-description">${escapeHtml(npc.description)}</p></details>` : ''}
      ${isAdmin && npc.stats && hasStats(npc.stats) ? statsHtml(npc.stats) : ''}
      ${isAdmin && npc.dmNotes ? `<details class="npc-dm-notes"><summary>DM notes</summary><p>${escapeHtml(npc.dmNotes)}</p></details>` : ''}
      <div class="npc-adventures">
        <small class="muted">Appeared in:</small>
        ${npc.adventures.length
          ? npc.adventures.map(adventure => `<a class="tag" href="/admin?tab=adventures&table=${adventure.id}">${escapeHtml(adventure.title)}</a>`).join(' ')
          : '<span class="muted small">no adventures yet</span>'}
      </div>
    </article>`;
}

// Portrait upload (an existing NPC only: it needs its id).
function filesHtml(npc) {
  if (!npc) return '<p class="muted small">Save the NPC first, then add a portrait.</p>';
  const slot = (kind, title, hint, accept, current) => `
    <div class="npc-file" data-kind="${kind}">
      <strong>${title}</strong> <span class="muted small">${hint}</span>
      <div class="npc-file-current">${current}</div>
      <div class="vitals-actions">
        <input type="file" accept="${accept}" aria-label="${title} file">
        <button type="button" class="btn btn-small" data-upload>Upload</button>
        ${current ? '<button type="button" class="btn btn-small btn-secondary" data-remove>Remove</button>' : ''}
      </div>
    </div>`;
  return `
    <div class="npc-files" data-npc-id="${npc.id}">
      ${slot('portrait', 'Portrait / token', '(players see it; PNG, JPG, WebP or GIF, up to 5 MB)', 'image/png,image/jpeg,image/webp,image/gif',
    npc.portraitUrl ? `<img class="npc-portrait" src="${escapeHtml(npc.portraitUrl)}" alt="Current portrait">` : '')}
      <p class="sheet-message" role="status" data-file-message></p>
    </div>
    <script>
      (() => {
        const root = document.querySelector('.npc-files');
        if (!root) return;
        const message = root.querySelector('[data-file-message]');
        const report = (text, isError) => { message.textContent = text; message.classList.toggle('is-error', Boolean(isError)); };
        root.querySelectorAll('.npc-file').forEach(slot => {
          const kind = slot.dataset.kind;
          const url = '/api/npcs/' + root.dataset.npcId + '/files/' + kind;
          const send = async (method, body) => {
            const response = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/octet-stream' } : {}, body });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || (response.status === 413 ? 'The server refused a file this size. Try a smaller image (under 1 MB), or ask the admin to raise the upload limit.' : 'Upload failed (error ' + response.status + ').'));
            window.location.reload();
          };
          slot.querySelector('[data-upload]').addEventListener('click', async () => {
            const file = slot.querySelector('input[type=file]').files[0];
            if (!file) return report('Choose a file first.', true);
            if (file.size > ${db.NPC_FILE_MAX_BYTES}) return report('Files can be 5 MB at most.', true);
            report('Uploading…');
            try { await send('POST', file); } catch (error) { report(error.message, true); }
          });
          const remove = slot.querySelector('[data-remove]');
          if (remove) remove.addEventListener('click', async () => {
            if (!confirm('Remove this file?')) return;
            try { await send('DELETE'); } catch (error) { report(error.message, true); }
          });
        });
      })();
    </script>`;
}

// The adventures an NPC appeared in: chips to remove, a dropdown (newest first,
// type to jump) to add. Each chip carries a hidden adventure_ids input.
function adventurePicker(adventures, appeared) {
  const chip = adventure => `<span class="tag npc-chip" data-id="${adventure.id}">${escapeHtml(adventure.title)}<input type="hidden" name="adventure_ids" value="${adventure.id}"><button type="button" class="npc-chip-remove" aria-label="Remove ${escapeHtml(adventure.title)}">×</button></span>`;
  return `
    <div class="npc-adventure-picker">
      <span class="npc-picker-label">Adventures they appeared in</span>
      <div class="npc-chips">${adventures.filter(adventure => appeared.has(adventure.id)).map(chip).join('') || '<span class="muted small npc-chips-empty">None yet.</span>'}</div>
      ${adventures.length ? `<select class="npc-add-adventure" aria-label="Add an adventure">
        <option value="">+ Add an adventure…</option>
        ${adventures.map(adventure => `<option value="${adventure.id}" ${appeared.has(adventure.id) ? 'hidden disabled' : ''}>${escapeHtml(adventure.title)}</option>`).join('')}
      </select>` : '<span class="muted small">No adventures yet.</span>'}
    </div>
    <script>
      (() => {
        const picker = document.querySelector('.npc-adventure-picker');
        const select = picker && picker.querySelector('.npc-add-adventure');
        if (!select) return;
        const chips = picker.querySelector('.npc-chips');
        const option = id => select.querySelector('option[value="' + id + '"]');
        const removeChip = chipNode => {
          const entry = option(chipNode.dataset.id);
          if (entry) { entry.hidden = false; entry.disabled = false; }
          chipNode.remove();
        };
        chips.addEventListener('click', event => {
          const button = event.target.closest('.npc-chip-remove');
          if (button) removeChip(button.closest('.npc-chip'));
        });
        select.addEventListener('change', () => {
          const entry = option(select.value);
          if (!entry) return;
          const empty = chips.querySelector('.npc-chips-empty');
          if (empty) empty.remove();
          const chipNode = document.createElement('span');
          chipNode.className = 'tag npc-chip';
          chipNode.dataset.id = entry.value;
          const hidden = document.createElement('input');
          Object.assign(hidden, { type: 'hidden', name: 'adventure_ids', value: entry.value });
          const remove = document.createElement('button');
          Object.assign(remove, { type: 'button', className: 'npc-chip-remove', textContent: '×' });
          remove.setAttribute('aria-label', 'Remove ' + entry.textContent);
          chipNode.append(entry.textContent, hidden, remove);
          chips.append(chipNode);
          entry.hidden = true;
          entry.disabled = true;
          select.value = '';
        });
      })();
    </script>`;
}

// A new NPC started from a statblock (Monsters tab): its stats filled in.
function statsFromMonster(monster) {
  return {
    baseMonster: { name: monster.name },
    armorClass: monster.armorClass,
    hpMax: monster.hitPoints,
    hpCurrent: null,
    speed: monster.speed.slice(0, 60),
    abilities: Object.fromEntries(Object.entries(monster.abilities).map(([ability, score]) => [ability, { score }]))
  };
}

function npcForm(npc, adventures, owners, currentUserId, startMonster) {
  const value = (key, fallback = '') => escapeHtml(npc && npc[key] !== undefined && npc[key] !== null ? npc[key] : fallback);
  const stats = (npc && npc.stats) || (startMonster ? statsFromMonster(startMonster) : { abilities: {} });
  const monsters = rules.listMonsters();
  const stat = key => (stats[key] === null || stats[key] === undefined ? '' : stats[key]);
  const appeared = new Set(((npc && npc.adventures) || []).map(adventure => adventure.id));
  // A new NPC belongs to the DM adding it; an older one may have no owner yet.
  const ownerId = npc ? (npc.owner ? npc.owner.id : null) : currentUserId;
  return `
    <section class="card npc-form-card">
      <h3>${npc ? `Edit ${escapeHtml(npc.name)}` : 'New NPC'}</h3>
      <form method="POST" action="/admin/npcs/save" class="npc-form">
        ${npc ? `<input type="hidden" name="id" value="${npc.id}">` : ''}
        <h4>What players see</h4>
        <div class="npc-form-grid">
          <label>Name<input name="name" required maxlength="100" value="${value('name')}"></label>
          <label>Role / affiliation<input name="affiliation" maxlength="100" placeholder="e.g. Captain of the guard, Harpers" value="${value('affiliation')}"></label>
        </div>
        <p class="muted small">Players also see the portrait and the adventures the NPC appeared in.</p>
        <h4>DMs only</h4>
        <div class="npc-form-grid">
          <label>Status<select name="status">
            ${['alive', 'dead', 'unknown'].map(status => `<option value="${status}" ${npc && npc.status === status ? 'selected' : ''}>${{ alive: 'Alive', dead: 'Dead', unknown: 'Unknown' }[status]}</option>`).join('')}
          </select></label>
          <label>Owning DM<select name="owner_player_id">
            <option value="">— nobody —</option>
            ${owners.map(owner => `<option value="${owner.id}" ${owner.id === ownerId ? 'selected' : ''}>${escapeHtml(owner.tag)}</option>`).join('')}
          </select></label>
          <label>Plans<select name="plans">
            ${Object.entries(PLAN_LABELS).map(([plan, label]) => `<option value="${plan}" ${(npc ? npc.plans : '') === plan ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
          </select></label>
        </div>
        <label class="npc-private"><input type="checkbox" name="private" value="1" ${npc && npc.private ? 'checked' : ''}> 🔒 Private: only the owning DM and the Root DM see this NPC (players still see them once revealed on an adventure table). With no owning DM chosen, it becomes yours.</label>
        <label>Plans note<input name="plans_note" maxlength="500" placeholder="e.g. Becomes the villain of the Ashfall arc, keep them alive" value="${value('plansNote')}"></label>
        <label>Personality (short)<textarea name="personality" rows="2" maxlength="1000" placeholder="Gruff, loyal to a fault, hates elves">${value('personality')}</textarea></label>
        <label>Lore<textarea name="description" rows="4" maxlength="5000">${value('description')}</textarea></label>
        <h4>Stats</h4>
        <label>Based on a statblock${monsters.length ? '' : ' <span class="muted small">(no monster list on this server)</span>'}
          <input name="base_monster" list="npc-monster-list" maxlength="100" placeholder="e.g. Mage, Bandit Captain (optional)" value="${escapeHtml(stats.baseMonster ? stats.baseMonster.name : '')}">
        </label>
        ${monsters.length ? `<datalist id="npc-monster-list">${monsters.filter(monster => !monster.summon).map(monster => `<option value="${escapeHtml(monster.name)}">${escapeHtml(monster.name)} · CR ${escapeHtml(monster.crText)} ${escapeHtml(monster.typeText)}${monster.sourceCode && monster.sourceCode !== 'XMM' ? ' · ' + escapeHtml(monster.sourceCode) : ''}</option>`).join('')}</datalist>` : ''}
        <div id="npc-base-preview" class="npc-base-preview" hidden></div>
        <p class="muted small">Stats you leave empty are taken from the statblock when you save (shown greyed in the empty fields). DMs see the full statblock from the NPC's card.</p>
        <div class="npc-form-grid">
          <label>AC<input name="armor_class" type="number" min="0" max="40" value="${stat('armorClass')}"></label>
          <label>Max HP<input name="hp_max" type="number" min="1" max="5000" value="${stat('hpMax')}"></label>
          <label>Current HP<input name="hp_current" type="number" min="0" max="5000" value="${stat('hpCurrent')}" placeholder="= max"></label>
          <label>Speed<input name="speed" maxlength="60" placeholder="30 ft." value="${escapeHtml(stats.speed || '')}"></label>
        </div>
        <div class="npc-form-grid npc-form-abilities">
          ${ABILITIES.map(ability => `<label>${ability.toUpperCase()}<input name="${ability}" type="number" min="1" max="30" value="${stats.abilities[ability] ? stats.abilities[ability].score : ''}"></label>`).join('')}
        </div>
        <label>DM notes<textarea name="dm_notes" rows="3" maxlength="5000">${npc && npc.dmNotes ? escapeHtml(npc.dmNotes) : ''}</textarea></label>
        ${adventurePicker(adventures, appeared)}
        <div class="vitals-actions">
          <button type="submit" class="btn btn-green">${npc ? 'Save NPC' : 'Add NPC'}</button>
          <a class="btn btn-secondary" href="/admin?tab=npcs">Cancel</a>
        </div>
      </form>
      ${filesHtml(npc)}
      ${npc ? tokenStripHtml(db.listTokens({ id: currentUserId, role: 'admin' }, { npcId: npc.id }), { kind: 'npc', npcId: npc.id, name: npc.name }) : ''}
    <script>
      // "Based on a statblock": show what the chosen statblock brings, and its
      // numbers as placeholders in the empty Stats fields (what saving fills in).
      (() => {
        const input = document.querySelector('input[name="base_monster"]');
        const preview = document.getElementById('npc-base-preview');
        if (!input || !preview) return;
        const form = input.form;
        const field = name => form.querySelector('[name="' + name + '"]');
        const defaults = {};
        ['armor_class', 'hp_max', 'speed', 'str', 'dex', 'con', 'int', 'wis', 'cha'].forEach(name => { defaults[name] = field(name) ? field(name).placeholder : ''; });
        const known = name => [...document.querySelectorAll('#npc-monster-list option')].some(option => option.value === name);
        const el = (tag, props, children) => { const node = Object.assign(document.createElement(tag), props || {}); (children || []).forEach(child => node.append(child)); return node; };
        let current = '';
        const reset = () => {
          Object.entries(defaults).forEach(([name, value]) => { if (field(name)) field(name).placeholder = value; });
          preview.hidden = true;
          preview.replaceChildren();
        };
        async function show(name) {
          if (name === current) return;
          current = name;
          if (!name || !known(name)) return reset();
          let stats;
          try {
            const response = await fetch('/admin/monsters/stats?name=' + encodeURIComponent(name));
            if (!response.ok) return reset();
            stats = await response.json();
          } catch { return reset(); }
          if (current !== name) return;
          const set = (fieldName, value) => { if (field(fieldName) && value !== undefined && value !== null && value !== '') field(fieldName).placeholder = String(value); };
          set('armor_class', stats.armorClass);
          set('hp_max', stats.hitPoints);
          set('speed', stats.speed);
          ['str', 'dex', 'con', 'int', 'wis', 'cha'].forEach(ability => set(ability, (stats.abilities || {})[ability]));
          const scores = ['str', 'dex', 'con', 'int', 'wis', 'cha'].map(ability => ability.toUpperCase() + ' ' + ((stats.abilities || {})[ability] ?? '—')).join(' · ');
          const full = el('details', { className: 'npc-base-full' }, [el('summary', { textContent: 'Show the full statblock' })]);
          full.addEventListener('toggle', async () => {
            if (!full.open || full.dataset.loaded) return;
            full.dataset.loaded = '1';
            try {
              const response = await fetch('/admin/monsters/statblock?name=' + encodeURIComponent(name));
              const box = el('div', { className: 'npc-base-statblock' });
              box.innerHTML = response.ok ? await response.text() : '<p class="muted">Statblock not found.</p>';
              box.querySelectorAll('.monster-panel-actions').forEach(node => node.remove());
              full.append(box);
            } catch { full.append(el('p', { className: 'muted', textContent: 'Could not load the statblock.' })); }
          });
          preview.replaceChildren(
            el('p', {}, [el('strong', { textContent: stats.name }), ' · CR ' + stats.crText + ' ' + stats.typeText + (stats.sourceName ? ' · ' + stats.sourceName : '')]),
            el('p', { className: 'small' }, ['AC ' + stats.armorClass + ' · HP ' + stats.hitPoints + ' · Speed ' + (stats.speed || '—')]),
            el('p', { className: 'small muted' }, [scores]),
            full
          );
          preview.hidden = false;
        }
        input.addEventListener('input', () => show(input.value.trim()));
        input.addEventListener('change', () => show(input.value.trim()));
        show(input.value.trim());
      })();
    </script>
      ${npc ? `
        <form method="POST" action="/admin/npcs/delete" data-name="${escapeHtml(npc.name)}" onsubmit="return confirm('Delete ' + this.dataset.name + ' for good? Their adventure history goes too.');" class="npc-delete">
          <input type="hidden" name="id" value="${npc.id}">
          <button type="submit" class="btn btn-small btn-red">Delete NPC</button>
        </form>` : ''}
    </section>`;
}

// An NPC's voice page: public/npc-voice.js builds it from /admin/npcs/:id/voice.
function voiceHtml(npc) {
  if (!npc) return '<section class="card"><p class="muted">No such NPC.</p><a class="btn btn-small btn-secondary" href="/admin?tab=npcs">Back to NPCs</a></section>';
  return `
    <section class="card npc-voice" id="npc-voice" data-npc-id="${npc.id}">
      <div class="sheet-section-heading">
        <h3>🗣 Speak as ${escapeHtml(npc.name)}${npc.private ? ' <span class="tag gold">🔒 Private</span>' : ''}</h3>
        <a class="btn btn-small btn-secondary" href="/admin?tab=npcs#npc-${npc.id}">Back to NPCs</a>
      </div>
      <p class="muted small">In a channel or an adventure thread, ${escapeHtml(npc.name)} posts under their own name and portrait. In players' DMs, Grimbold delivers it as a card under ${escapeHtml(npc.name)}'s name and portrait, in the colour you choose; what they write back shows up below.</p>
      <div id="npc-voice-app"><p class="muted">Loading…</p></div>
    </section>
    <section id="npc-voice-history" aria-label="What ${escapeHtml(npc.name)} said"></section>
    <script src="/admin/assets/discord-editor.js" defer></script>
    <script src="/admin/assets/post-files.js" defer></script>
    <script src="/admin/assets/discord-preview.js" defer></script>
    <script src="/admin/assets/npc-voice.js" defer></script>`;
}

module.exports = function renderNpcsTab(ctx) {
  const { req, isAdmin, status } = ctx;
  const viewer = ctx.currentUser;
  if (isAdmin && req.query.voice) return voiceHtml(db.getNpc(req.query.voice, { showStats: true, viewer }));
  const npcs = db.listNpcs({ showStats: isAdmin, viewer });
  const editing = isAdmin && req.query.edit_npc ? db.getNpc(req.query.edit_npc, { showStats: true, viewer }) : null;
  const creating = isAdmin && req.query.new_npc && !editing;
  const startMonster = creating && req.query.base_monster ? rules.getMonster(req.query.base_monster) : null;
  const adventures = isAdmin && (editing || creating) ? db.prepare("SELECT id, title FROM adventures WHERE status != 'cancelled' ORDER BY id DESC").all() : [];
  const owners = isAdmin && (editing || creating) ? db.listNpcOwners() : [];
  const currentUserId = req.session && req.session.user ? Number(req.session.user.id) : null;
  const banner = status === 'npc_saved' ? '<div class="alert green">✅ NPC saved.</div>'
    : status === 'npc_deleted' ? '<div class="alert green">✅ NPC deleted.</div>' : '';
  return `
    ${banner}
    <section class="card">
      <div class="sheet-section-heading">
        <h3>Notable NPCs</h3>
        ${isAdmin && !editing && !creating ? '<a class="btn btn-green btn-small" href="/admin?tab=npcs&new_npc=1">+ Add NPC</a>' : ''}
      </div>
      <p class="muted small">The people the party keeps running into: who they are and where they turned up.${isAdmin ? ' Players see only the name, role, portrait and adventures; everything else here is for DMs. 🔒 Reserved NPCs have long-term plans: ask their DM before using them. Add an NPC to a running adventure from its table.' : ''}</p>
      ${npcs.length > 1 ? filterBar(npcs, isAdmin) : ''}
    </section>
    ${editing || creating ? npcForm(editing, adventures, owners, currentUserId, startMonster) : ''}
    ${npcs.length
      ? `<section class="npc-grid">${npcs.map(npc => npcCard(npc, isAdmin)).join('')}</section>`
      : '<section class="card"><p class="muted">No NPCs yet.</p></section>'}
    <section class="card" id="npc-none" hidden><p class="muted">No NPC matches. Try fewer filters, or press Clear.</p></section>
    <script src="/admin/assets/npc-filter.js" defer></script>`;
};

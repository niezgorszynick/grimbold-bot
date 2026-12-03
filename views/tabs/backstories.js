// views/tabs/backstories.js — The Backstories section of the Chronicles tab
// and the sheet's Backstory card: docs posted in each character's own thread
// (Google Docs, .docx, .pdf; backstories.js). Only DMs, the backstory
// readers (config 'backstory_viewers') and those a DM shared one with see
// them. DMs import the threads, discard a replaced backstory, restore it,
// move it to another character, or share it wider.

'use strict';

const db = require('../../db');
const { escapeHtml } = require('../helpers');

const date = value => (value ? String(value).slice(0, 10) : '');
const when = value => (value ? `${String(value).replace('T', ' ').slice(0, 16)} UTC` : '');

const BANNERS = {
  backstories_import_started: '<div class="alert green">📖 Grimbold is reading the character threads. Reload in a minute to see what he found.</div>',
  backstories_import_busy: '<div class="alert red">⏳ Grimbold is already reading the threads; try again in a minute.</div>',
  backstory_updated: '<div class="alert green">📖 Backstory saved.</div>',
  backstory_discarded: '<div class="alert green">📖 Backstory discarded. Tick “Show discarded” to see or restore it.</div>',
  backstory_restored: '<div class="alert green">📖 Backstory restored.</div>',
  backstory_refreshed: '<div class="alert green">📖 Grimbold fetched the backstory again.</div>',
  backstory_restricted: '<div class="alert red">🔒 Google still asks for a sign-in: the doc isn\'t shared with anyone with the link. The copy from before is kept.</div>',
  backstory_deleted: '<div class="alert green">🗑️ Backstory deleted.</div>',
  backstory_viewers_saved: '<div class="alert green">📖 Backstory readers saved.</div>'
};

function scanStatusHtml() {
  const status = db.getBackstoryScanStatus() || {};
  const imported = status.import;
  const poll = status.poll;
  const lines = [];
  if (imported && imported.running && require('../../backstories').isRunning()) {
    lines.push(`⏳ Reading every character thread (started ${escapeHtml(when(imported.startedAt))})… reload in a minute.`);
  } else if (imported && imported.at) {
    lines.push(imported.error
      ? `⚠️ Last import (${escapeHtml(when(imported.at))}) failed: ${escapeHtml(imported.error)}`
      : `Last import ${escapeHtml(when(imported.at))}${imported.by ? ` by ${escapeHtml(imported.by)}` : ''}: ${Number(imported.threads) || 0} threads, ${Number(imported.messages) || 0} messages, ${Number(imported.found) || 0} new backstories.`);
  } else lines.push('The character threads haven\'t been imported yet.');
  if (poll && poll.at) {
    lines.push(poll.error
      ? `⚠️ Looking for new posts failed (${escapeHtml(when(poll.at))}): ${escapeHtml(poll.error)}`
      : `Grimbold last looked for new posts ${escapeHtml(when(poll.at))}${poll.found ? ` and found ${Number(poll.found)}` : ''}.`);
  }
  const latest = (poll && poll.at && (!imported || poll.at > (imported.at || '')) ? poll : imported) || {};
  const warning = latest.contentMissing
    ? '<p class="alert red">⚠️ Discord sends Grimbold the messages but not what they say. Switch on <strong>Message Content Intent</strong> in the Discord Developer Portal (your app → Bot → Privileged Gateway Intents), then import again.</p>'
    : '';
  return `${warning}<p class="muted small">${lines.join('<br>')}</p>`;
}

// The newest backstory of each character that isn't discarded.
function currentIds(backstories) {
  const current = new Map();
  for (const backstory of backstories) {
    if (backstory.discarded || !backstory.character_id || current.has(backstory.character_id)) continue;
    current.set(backstory.character_id, backstory.id);
  }
  return new Set(current.values());
}

function tagsHtml(backstory, current) {
  return [
    `<span class="tag">${escapeHtml(backstory.formatLabel)}</span>`,
    backstory.discarded ? '<span class="tag red">Discarded</span>' : '',
    !backstory.discarded && backstory.character_id && !current.has(backstory.id) ? '<span class="tag" title="This character has a newer backstory">Older</span>' : '',
    backstory.visibility !== 'private' ? `<span class="tag" title="${escapeHtml(backstory.visibilityLabel)}">👁 ${backstory.visibility === 'everyone' ? 'Everyone' : 'Player'}</span>` : '',
    backstory.access === 'restricted' ? '<span title="Not shared with anyone with the link">🔒</span>' : '',
    backstory.error ? `<span title="${escapeHtml(backstory.error)}">⚠️</span>` : ''
  ].filter(Boolean).join(' ');
}

const keepFields = state => `
  ${state.characterId ? `<input type="hidden" name="character_filter" value="${Number(state.characterId)}">` : ''}
  ${state.showDiscarded ? '<input type="hidden" name="show_discarded" value="1">' : ''}`;

function linkTo(state, id) {
  return `/admin?tab=chronicles${state.characterId ? `&bcharacter=${Number(state.characterId)}` : ''}${state.showDiscarded ? '&discarded=1' : ''}&backstory=${Number(id)}#backstory-viewer`;
}

function characterOptions(characters, selected) {
  return `<option value="">— No character —</option>${characters.map(character =>
    `<option value="${character.id}"${String(selected) === String(character.id) ? ' selected' : ''}>${escapeHtml(character.name)}${character.status === 'dead' ? ' †' : ''}</option>`).join('')}`;
}

function savedTextHtml(text) {
  return String(text || '').split(/\n\s*\n/).map(block => block.trim()).filter(Boolean)
    .map(block => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`).join('');
}

function copyHtml(backstory) {
  if (backstory.saved_html) return `<div class="chronicle-rich${backstory.format === 'docx' ? ' backstory-docx' : ''}">${backstory.saved_html}</div>`;
  return savedTextHtml(backstory.saved_text);
}

function viewerHtml(backstory, { isAdmin, characters, state, current }) {
  const hasCopy = Boolean(backstory.saved_length);
  const isGdoc = backstory.format === 'gdoc';
  const isPdf = backstory.format === 'pdf';
  const panes = [];
  const buttons = [];
  if (hasCopy) {
    buttons.push(`<button type="button" class="btn btn-small" data-show="copy">${isGdoc ? 'Saved copy' : 'Text'}</button>`);
    panes.push(`<article class="chronicle-text" data-pane="copy">${copyHtml(backstory)}</article>`);
  }
  if (isGdoc && backstory.embedUrl) {
    const first = !panes.length;
    buttons.push(`<button type="button" class="btn btn-small${first ? '' : ' btn-secondary'}" data-show="live">Live doc</button>`);
    panes.push(`<iframe class="chronicle-frame" data-pane="live" ${first ? 'src' : 'data-src'}="${escapeHtml(backstory.embedUrl)}" title="${escapeHtml(backstory.title || 'Backstory')}" loading="lazy" referrerpolicy="no-referrer"${first ? '' : ' hidden'}></iframe>`);
  }
  if (isPdf && backstory.fileUrl) {
    const first = !panes.length;
    buttons.push(`<button type="button" class="btn btn-small${first ? '' : ' btn-secondary'}" data-show="pdf">PDF</button>`);
    panes.push(`<iframe class="chronicle-frame backstory-pdf" data-pane="pdf" ${first ? 'src' : 'data-src'}="${escapeHtml(backstory.fileUrl)}" title="${escapeHtml(backstory.title || 'Backstory')}"${first ? '' : ' hidden'}></iframe>`);
  }
  const notes = [];
  if (backstory.access === 'restricted') notes.push(`🔒 This doc isn't shared with “Anyone with the link”, so Grimbold can't read it.${hasCopy ? ' The copy is from before it was closed.' : ' Ask its author to share it with anyone with the link, then press Refresh.'}`);
  if (backstory.error) notes.push(`⚠️ ${escapeHtml(backstory.error)}`);
  if (!panes.length && !notes.length) notes.push('Grimbold has no copy of this one yet.');
  if (backstory.saved_at) notes.push(`Copy saved ${escapeHtml(when(backstory.saved_at))}.`);
  if (backstory.discarded) notes.push(`Discarded${backstory.discarded_by ? ` by ${escapeHtml(backstory.discarded_by)}` : ''} on ${escapeHtml(date(backstory.discarded_at))}.`);

  return `
    <section class="card chronicle-viewer" id="backstory-viewer">
      <div class="chronicle-viewer-head">
        <div>
          <h3>${escapeHtml(backstory.title || 'Untitled backstory')}</h3>
          <p class="muted small">
            ${tagsHtml(backstory, current)}
            ${backstory.character_id ? escapeHtml(backstory.character_name) : '<span class="tag red">No character</span>'}
            ${backstory.posted_by_tag ? ` · posted by ${escapeHtml(backstory.posted_by_tag)}` : ''}${backstory.posted_at ? ` on ${escapeHtml(date(backstory.posted_at))}` : ''}
          </p>
        </div>
        <div class="chronicle-actions">
          ${buttons.length > 1 ? buttons.join('') : ''}
          ${backstory.fileUrl ? `<a class="btn btn-small btn-secondary" href="${escapeHtml(backstory.fileUrl)}?download=1">⬇ Download ${isPdf ? '.pdf' : '.docx'}</a>` : ''}
          ${backstory.url && (backstory.source === 'gdoc' || backstory.source === 'drive') ? `<a class="btn btn-small btn-secondary" href="${escapeHtml(backstory.url)}" target="_blank" rel="noopener">Open in Google ↗</a>` : ''}
          ${backstory.messageUrl ? `<a class="btn btn-small btn-secondary" href="${escapeHtml(backstory.messageUrl)}" target="_blank" rel="noopener">Discord post ↗</a>` : ''}
        </div>
      </div>
      ${notes.length ? `<p class="muted small" role="status">${notes.join(' ')}</p>` : ''}
      ${panes.join('')}
      ${isAdmin ? `
      <details class="chronicle-dm">
        <summary><strong>🛡 Manage this backstory</strong></summary>
        <form method="POST" action="/admin/backstories/update" class="chronicle-dm-form">
          <input type="hidden" name="id" value="${backstory.id}">${keepFields(state)}
          <label>Title<input type="text" name="title" maxlength="300" value="${escapeHtml(backstory.title || '')}"></label>
          <label>Character<select name="character_id">${characterOptions(characters, backstory.character_id || '')}</select></label>
          <label>Who sees it<select name="visibility">${Object.entries(db.BACKSTORY_VISIBILITY).map(([value, label]) =>
            `<option value="${value}"${backstory.visibility === value ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select></label>
          <button type="submit" class="btn btn-small btn-green">Save</button>
        </form>
        <div class="backstory-dm-actions">
          <form method="POST" action="/admin/backstories/update">
            <input type="hidden" name="id" value="${backstory.id}">${keepFields(state)}
            <input type="hidden" name="discarded" value="${backstory.discarded ? '0' : '1'}">
            <button type="submit" class="btn btn-small${backstory.discarded ? ' btn-green' : ' btn-secondary'}" title="${backstory.discarded ? 'Bring it back to the list' : 'Replaced by a newer backstory: hidden from the list, kept to restore'}">${backstory.discarded ? '↩ Restore' : '🗃 Discard'}</button>
          </form>
          <form method="POST" action="/admin/backstories/refresh">
            <input type="hidden" name="id" value="${backstory.id}">${keepFields(state)}
            <button type="submit" class="btn btn-small btn-secondary" title="Grimbold fetches it again and keeps a new copy">↻ Refresh copy</button>
          </form>
          <form method="POST" action="/admin/backstories/delete" onsubmit="return confirm('Delete this backstory and Grimbold\\'s copy? It comes back only if the post is still in the thread and you import again.');">
            <input type="hidden" name="id" value="${backstory.id}">${keepFields(state)}
            <button type="submit" class="btn btn-small btn-red" title="Not a backstory at all: removed with its copy">🗑 Delete</button>
          </form>
        </div>
      </details>` : ''}
    </section>
    <script>
      (() => {
        const viewer = document.getElementById('backstory-viewer');
        const panes = viewer.querySelectorAll('[data-pane]');
        const buttons = viewer.querySelectorAll('[data-show]');
        buttons.forEach(button => button.addEventListener('click', () => {
          panes.forEach(pane => { pane.hidden = pane.dataset.pane !== button.dataset.show; });
          const frame = viewer.querySelector('[data-pane="' + button.dataset.show + '"][data-src]');
          if (frame) { frame.src = frame.dataset.src; frame.removeAttribute('data-src'); }
          buttons.forEach(other => other.classList.toggle('btn-secondary', other !== button));
        }));
      })();
    </script>`;
}

function viewersHtml(state) {
  const viewers = db.listBackstoryViewers();
  return `
    <details class="chronicle-dm">
      <summary><strong>👑 Backstory readers</strong> <span class="muted small">(players who see every backstory, besides the DMs)</span></summary>
      <form method="POST" action="/admin/backstories/viewers" class="chronicle-dm-form">${keepFields(state)}
        <label>Discord IDs, one per line<textarea name="viewers" rows="3">${escapeHtml(viewers.map(viewer => viewer.discordId).join('\n'))}</textarea></label>
        <button type="submit" class="btn btn-small btn-green">Save</button>
      </form>
      <p class="muted small">${viewers.length ? viewers.map(viewer => `${escapeHtml(viewer.discordId)}${viewer.tag ? ` (${escapeHtml(viewer.tag)})` : ' (no panel account yet)'}`).join(' · ') : 'Nobody besides the DMs.'}</p>
    </details>`;
}

// The section on the Chronicles tab, or '' for someone who sees none.
function backstoriesSectionHtml(ctx) {
  const { req, isAdmin } = ctx;
  const user = req.session.user;
  const query = req.query;
  const readsAll = db.readsAllBackstories(user);
  if (!query.err && BANNERS[query.status]) ctx.setStatusBanner(BANNERS[query.status]);
  const everything = db.listBackstories(user, { includeDiscarded: true });
  if (!readsAll && !everything.length) return '';

  const showDiscarded = query.discarded === '1';
  const characterId = /^\d+$/.test(String(query.bcharacter || '')) ? Number(query.bcharacter) : null;
  const state = { characterId, showDiscarded };
  const shown = everything.filter(backstory => (showDiscarded || !backstory.discarded) && (!characterId || backstory.character_id === characterId));
  const current = currentIds(everything);
  const discardedCount = everything.filter(backstory => backstory.discarded).length;
  const counts = new Map();
  everything.filter(backstory => !backstory.discarded && backstory.character_id).forEach(backstory => counts.set(backstory.character_id, (counts.get(backstory.character_id) || 0) + 1));
  const characters = db.prepare('SELECT id, name, status FROM characters ORDER BY name COLLATE NOCASE').all();
  const withBackstories = characters.filter(character => counts.has(character.id) || character.id === characterId);
  const selected = query.backstory ? db.getBackstory(query.backstory, user) : null;
  if (query.backstory && !selected) ctx.setStatusBanner('<div class="alert red">⚠️ That backstory is not here.</div>');

  return `
    <section class="card chronicles backstories" id="backstories">
      <div class="chronicles-head">
        <div>
          <h3>📖 Backstories <span class="tag" title="Seen by the DMs and the backstory readers, unless a DM shares one">🔒 Private</span></h3>
          <p class="muted small">Backstories posted in the characters' own threads (Google Docs, .docx, .pdf), each on the character whose thread it's in. Grimbold checks the threads every few minutes.</p>
        </div>
        ${isAdmin ? `<form method="POST" action="/admin/backstories/import">${keepFields(state)}<button type="submit" class="btn btn-small" title="Read every message in every character thread for backstories">📥 Import from threads</button></form>` : ''}
      </div>
      ${isAdmin ? scanStatusHtml() : ''}
      <form method="GET" action="/admin" class="chronicle-filters">
        <input type="hidden" name="tab" value="chronicles">
        <select name="bcharacter" aria-label="Character" onchange="this.form.submit()">
          <option value="">All characters (${everything.length - discardedCount})</option>
          ${withBackstories.map(character => `<option value="${character.id}"${characterId === character.id ? ' selected' : ''}>${escapeHtml(character.name)} (${counts.get(character.id) || 0})</option>`).join('')}
        </select>
        ${discardedCount ? `<label class="muted small"><input type="checkbox" name="discarded" value="1"${showDiscarded ? ' checked' : ''} onchange="this.form.submit()"> Show discarded (${discardedCount})</label>` : ''}
        <noscript><button type="submit" class="btn btn-small">Filter</button></noscript>
      </form>
      ${shown.length ? `
      <ul class="chronicle-list">
        ${shown.map(backstory => `
          <li class="${selected && selected.id === backstory.id ? 'is-current' : ''}${backstory.discarded ? ' is-hidden' : ''}">
            <a href="${linkTo(state, backstory.id)}"><strong>${escapeHtml(backstory.title || 'Untitled backstory')}</strong></a>
            <span class="muted small">
              ${characterId ? '' : backstory.character_id ? `${escapeHtml(backstory.character_name)} ·` : '<span class="tag red">No character</span>'}
              ${tagsHtml(backstory, current)}
              ${backstory.posted_by_tag ? ` · ${escapeHtml(backstory.posted_by_tag)}` : ''}${backstory.posted_at ? ` · ${escapeHtml(date(backstory.posted_at))}` : ''}
            </span>
          </li>`).join('')}
      </ul>` : '<p class="muted">No backstories here yet.</p>'}
      ${isAdmin && Number(user.id) === 0 ? viewersHtml(state) : ''}
    </section>
    ${selected ? viewerHtml(selected, { isAdmin, characters, state, current }) : ''}`;
}

// The sheet's card: the character's backstories, for those who may see them.
function backstoryCardHtml(characterId, user) {
  const backstories = db.listBackstories(user, { characterId });
  if (!backstories.length) return '';
  const current = currentIds(backstories);
  return `
          <details class="sheet-card sheet-chronicles">
            <summary><strong>📖 Backstory</strong> <span class="muted small">${backstories.length === 1 ? '1 document' : `${backstories.length} documents`} · 🔒</span></summary>
            <ul class="chronicle-list">
              ${backstories.map(backstory => `<li><a href="${linkTo({ characterId }, backstory.id)}"><strong>${escapeHtml(backstory.title || 'Untitled backstory')}</strong></a> <span class="muted small">${tagsHtml(backstory, current)}${backstory.posted_at ? ` · ${escapeHtml(date(backstory.posted_at))}` : ''}</span></li>`).join('')}
            </ul>
          </details>`;
}

module.exports = { backstoriesSectionHtml, backstoryCardHtml };

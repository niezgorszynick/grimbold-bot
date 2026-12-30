// views/levelLog.js — "What changed at each level" on the character sheet
// (db/levelLog.js), newest first. public/level-log.js refreshes the list.

'use strict';

const db = require('../db');
const { escapeHtml } = require('./helpers');

function levelLogListHtml(characterId) {
  const entries = db.getCharacterLevelLog(characterId);
  if (!entries.length) return '<p class="muted small">No level-ups yet: each one is written down here.</p>';
  return `<ol class="level-log-list">${entries.map(entry => `
    <li class="level-log-entry${entry.undone ? ' is-undone' : ''}">
      <p class="level-log-head"><strong>Level ${entry.level}</strong> · ${escapeHtml(entry.className)} ${Number(entry.classLevel) || ''}
        <span class="muted small">${entry.at ? `${escapeHtml(entry.at.slice(0, 10))}${entry.by ? ` · by ${escapeHtml(entry.by)}` : ''}` : 'before this history was kept: spells not recorded'}</span>
        ${entry.undone ? `<span class="tag red">Taken back ${escapeHtml(entry.undone.at.slice(0, 10))}${entry.undone.reason ? `: ${escapeHtml(entry.undone.reason)}` : ''}</span>` : ''}</p>
      <ul>${entry.lines.map(line => `<li>${line.icon} <strong>${escapeHtml(line.label)}:</strong> ${escapeHtml(line.text)}</li>`).join('')}</ul>
    </li>`).join('')}</ol>`;
}

function levelLogHtml(characterId) {
  return `
    <details class="sheet-card level-log" data-character-id="${Number(characterId)}">
      <summary><strong>Level history</strong> <span class="muted small">— what changed at each level?</span></summary>
      <p class="muted small">Spells picked after a level-up are added to that level. Grimbold keeps the same list in the character's thread.</p>
      <div id="cs_level_log">${levelLogListHtml(characterId)}</div>
    </details>
    <script src="/admin/assets/level-log.js" defer></script>`;
}

module.exports = { levelLogHtml, levelLogListHtml };

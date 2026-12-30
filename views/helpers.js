// views/helpers.js — Small HTML helpers shared by the admin panel views and routes.

'use strict';

// Helper: Escape HTML
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// A form's window (public/admin-ui.js "Windows"), opened by openButton.
// startOpen: the page was loaded for this form; closeHref: where Close goes then.
function dialogHtml({ id, title, body, startOpen = false, closeHref = '' }) {
  return `
    <dialog id="${id}" class="card panel-dialog" data-panel aria-labelledby="${id}-title"${startOpen ? ' data-start-open' : ''}${closeHref ? ` data-close-href="${escapeHtml(closeHref)}"` : ''}>
      <div class="panel-dialog-head">
        <h3 id="${id}-title">${escapeHtml(title)}</h3>
        <button type="button" class="btn btn-small btn-secondary" data-close-dialog>Close</button>
      </div>
      ${body}
    </dialog>`;
}
const openButton = (id, label, color = 'btn-green') => `<button type="button" class="btn ${color}" data-open-dialog="${id}">${label}</button>`;

// Gold, silver and copper fields (names gp, sp, cp; currency.js coinsToCp).
const coinFields = (cp = 0) => `
  <div class="coin-fields">
    ${[['gp', 'gold', Math.floor(cp / 100)], ['sp', 'silver', Math.floor((cp % 100) / 10)], ['cp', 'copper', cp % 10]]
    .map(([name, label, value]) => `<label><input type="number" name="${name}" min="0" step="1" placeholder="0" value="${value || ''}"> ${label}</label>`).join('')}
  </div>`;

module.exports = { escapeHtml, dialogHtml, openButton, coinFields };

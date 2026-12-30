// views/tabs/restock.js — "Restock Engine" tab: how the weekly restock fills
// Grimbold's shelf (rules in db/restock.js), and a button to run it now.

'use strict';

const db = require('../../db');
const { escapeHtml } = require('../helpers');
const { renderArtisansAndEvents } = require('./artisansEvents');

function numberField(name, label, value, hint, { min = 0, max = 20 } = {}) {
  return `
    <label class="restock-field">
      <span>${label}</span>
      <input type="number" name="${name}" min="${min}" max="${max}" value="${escapeHtml(value)}" required>
      <small class="muted">${hint}</small>
    </label>`;
}

module.exports = function renderRestockTab(ctx) {
  const cfg = db.readRestockConfig();
  const level = db.restockPartyLevel(cfg);
  const median = db.medianCharacterLevel();
  const shelf = db.prepare('SELECT source, COUNT(*) AS count FROM items GROUP BY source').all();
  const count = source => (shelf.find(row => row.source === source) || {}).count || 0;
  let lastEvent = null;
  try {
    lastEvent = JSON.parse((db.prepare("SELECT value FROM config WHERE key = 'last_shop_event'").get() || {}).value || 'null');
  } catch {
    lastEvent = null;
  }

  return `
    <div class="restock-layout">
      <div class="card">
        <h3>Weekly Restock</h3>
        <p class="muted small">Every restock fills the shelf in four parts:</p>
        <ul class="restock-rules small">
          <li><strong>Mundane counter</strong> — every item set to <em>Always in stock</em> in the Master Catalog, unlimited, at catalog price.</li>
          <li><strong>Limited goods</strong> — items set to <em>Limited each week</em> (Potion of Healing, rations…): always there, how many is rolled weekly.</li>
          <li><strong>Magic vault</strong> — the counts below, drawn from items set to <em>Random magic item</em>: Common, Uncommon from party level 3, Rare from 5. Each item stays two weeks unless it sells out, so about half changes every week. <em>Adventures only</em> and <em>One of a kind</em> items never appear.</li>
          <li><strong>Artisans and events</strong> — resident artisans' goods pile up to their caps (those with their own delivery days bring them then, with an announcement), and one weekly event may happen (below).</li>
          <li><strong>Scroll case</strong> — new spell scrolls each week from the whole spell list (no cantrips): two level 1, two level 2–3, one level 4+, never above half the party level (rounded up).</li>
        </ul>
        <form method="POST" action="/admin/restock-settings" class="restock-form">
          <h4>Party level</h4>
          <label class="creator-check"><input type="checkbox" name="party_level_auto" value="1" ${cfg.party_level_auto ? 'checked' : ''}> Work it out from the characters (median level of living characters${median ? `: now <strong>${median}</strong>` : ''})</label>
          ${numberField('party_level', 'Party level (when not worked out)', cfg.party_level, 'Decides which magic items and scrolls can turn up.', { min: 1, max: 20 })}
          <h4>Magic vault</h4>
          <div class="restock-grid">
            ${numberField('magic_common_count', 'Common items', cfg.magic_common_count, 'On the shelf at once.')}
            ${numberField('magic_uncommon_count', 'Uncommon items', cfg.magic_uncommon_count, 'On the shelf at once.')}
            ${numberField('magic_rare_count', 'Rare items', cfg.magic_rare_count, 'From party level 5; only Rares a DM opened to the shop.', { max: 10 })}
          </div>
          <h4>Scroll case</h4>
          ${numberField('scroll_count', 'Scrolls per week', cfg.scroll_count, 'Beyond five, the extra scrolls can be of any level up to the cap.')}
          <h4>Weekly events</h4>
          ${numberField('event_chance', 'Chance of an event each week (%)', cfg.event_chance, '0 turns events off.', { min: 0, max: 100 })}
          <h4>Price fluctuation (magic items and scrolls)</h4>
          <div class="restock-grid">
            <label class="restock-field"><span>Min multiplier</span><input type="number" step="0.01" min="0.1" name="fluctuation_min" value="${cfg.fluctuation_min}" required><small class="muted">0.85 = up to 15% cheaper</small></label>
            <label class="restock-field"><span>Max multiplier</span><input type="number" step="0.01" min="0.1" name="fluctuation_max" value="${cfg.fluctuation_max}" required><small class="muted">1.15 = up to 15% dearer</small></label>
          </div>
          <button type="submit" class="btn btn-green">Save Restock Settings</button>
        </form>
      </div>

      <div>
        <div class="card">
          <h3>Restock now</h3>
          <p class="muted small">Party level for the next restock: <strong>${level}</strong>${cfg.party_level_auto ? ' (worked out from the characters)' : ''}.</p>
          <p class="muted small">On the shelf now: ${count('mundane')} mundane, ${count('staple')} limited goods, ${count('magic')} magic, ${count('scroll')} scrolls, ${count('artisan')} artisan goods, ${count('artisan_magic')} random magic at the artisans, ${count('event')} from a visiting merchant, ${count('manual')} added by hand${count('legacy') ? `, ${count('legacy')} from the old restock (cleared next time)` : ''}.</p>
          <p class="muted small">Last event: ${lastEvent ? (lastEvent.title ? `<strong>${escapeHtml(lastEvent.title)}</strong>` : 'none') + ` (${escapeHtml(String(lastEvent.at || '').slice(0, 10))})` : 'no restock yet'}.</p>
          <p class="muted small">Items a DM added by hand stay until they sell out or you delete them.</p>
          <form method="POST" action="/admin/restock" onsubmit="return confirm('Run the weekly restock now and announce it on Discord?');">
            <button type="submit" class="btn btn-gold restock-now">🔄 Run Restock &amp; Announce Now</button>
          </form>
        </div>
      </div>
    </div>
    ${renderArtisansAndEvents(ctx.req, cfg)}
    ${ctx.isRootAdmin ? require('./settings').settingsLink('shop_managers', 'Who else runs the shop') : ''}
  `;
};


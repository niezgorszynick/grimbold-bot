// views/tabs/catalog.js — "catalog" tab of the admin panel: the list of every
// item, and the window to add or edit one (public/catalog.js, saved through
// /api/catalog). Fields: rules/shopCatalog.js.

'use strict';

const db = require('../../db');
const rules = require('../../rules');
const { formatCp } = require('../../currency');
const { escapeHtml } = require('../helpers');

const supplyLabel = supply => (rules.CATALOG_SUPPLY[supply] || { label: supply }).label;

// ⚙️ on items that do something on a sheet, with what.
function statsTag(item) {
  const lines = rules.isKnownMagicItem(item.name) ? [] : rules.describeMechanics(rules.parseMechanics(item.mechanics), item.name);
  return lines.length ? ` <span class="tag" title="${escapeHtml(lines.join('\n'))}">⚙️</span>` : '';
}

// One row of the list; the window puts a changed one back in place.
function catalogRowHtml(item) {
  const label = supplyLabel(item.supply);
  const how = item.supply === 'limited' ? `${escapeHtml(label)} <span class="muted small">(${item.min_stock === item.max_stock ? item.max_stock : `${item.min_stock}–${item.max_stock}`})</span>` : escapeHtml(label);
  return `
            <tr data-id="${Number(item.id)}" data-search="${escapeHtml(`${item.name} ${item.category} ${item.description || ''}`.toLowerCase())}" data-category="${escapeHtml(item.category)}" data-supply="${escapeHtml(label)}" data-rarity="${escapeHtml(item.rarity || 'Not magical')}">
              <td data-sort="${escapeHtml(item.name)}"><strong>${escapeHtml(item.name)}</strong>${statsTag(item)}<div class="muted small">${escapeHtml(item.category)}${item.attunement ? ' · attunement' : ''}</div></td>
              <td data-sort="${escapeHtml(label)}">${how}</td>
              <td data-sort="${rules.SHOP_RARITIES.indexOf(item.rarity)}">${item.rarity ? escapeHtml(item.rarity) : '<span class="muted">Not magical</span>'}</td>
              <td data-sort="${item.base_price_cp}">${formatCp(item.base_price_cp)}</td>
              <td><button type="button" class="btn btn-small btn-secondary catalog-edit" data-id="${Number(item.id)}" aria-label="Edit ${escapeHtml(item.name)}">Edit</button></td>
            </tr>`;
}

// Suggested rarity, price and supply for catalog rows, for a DM to tick and apply.
function reviewHtml(review) {
  if (!review.length) return '<div class="card"><h3>Rarity &amp; price check</h3><p class="muted">Every catalog item matches its rarity and price. Nothing to change.</p><a href="/admin?tab=catalog" class="btn btn-small">Back</a></div>';
  const cell = (entry, key, show) => (Object.hasOwn(entry.changes, key)
    ? `<span class="muted"><del>${escapeHtml(show(entry.current[key]))}</del></span> → <strong>${escapeHtml(show(entry.changes[key]))}</strong>`
    : '<span class="muted">—</span>');
  return `
    <div class="card catalog-review">
      <div class="sheet-section-heading">
        <h3>Rarity &amp; price check (${review.length} items)</h3>
        <a href="/admin?tab=catalog" class="btn btn-small btn-secondary">Cancel</a>
      </div>
      <p class="muted small">Rarity comes from the magic item list (or the spell level for scrolls, or the price). Prices follow the 2024 table: Common 100 gp, Uncommon 400, Rare 4,000, Very Rare 40,000, Legendary 200,000; potions, scrolls and ammunition half. Rare and rarer items become <strong>adventures only</strong>; you can open a Rare item to the shop afterwards. Untick anything you want to keep as it is.</p>
      <form method="POST" action="/admin/catalog/review">
        <div class="vitals-actions">
          <button type="submit" class="btn btn-green">Apply ticked changes</button>
          <button type="button" class="btn btn-small btn-secondary" onclick="this.form.querySelectorAll('input[name=ids]').forEach(box => { box.checked = !box.checked; })">Invert ticks</button>
        </div>
        <table class="catalog-review-table">
          <thead><tr><th></th><th>Item</th><th>Rarity</th><th>Price</th><th>How players get it</th><th>Based on</th></tr></thead>
          <tbody>
            ${review.map(entry => `
              <tr>
                <td><input type="checkbox" name="ids" value="${entry.id}" checked aria-label="Apply to ${escapeHtml(entry.name)}"></td>
                <td><a href="/admin?tab=catalog&edit_catalog=${entry.id}">${escapeHtml(entry.name)}</a></td>
                <td>${cell(entry, 'rarity', value => value || 'Not magical')}</td>
                <td>${cell(entry, 'base_price_cp', formatCp)}</td>
                <td>${cell(entry, 'supply', supplyLabel)}</td>
                <td class="muted small">${escapeHtml(entry.source)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
        <button type="submit" class="btn btn-green">Apply ticked changes</button>
      </form>
    </div>`;
}

const categoryOptions = () => rules.CATALOG_CATEGORIES.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join('');

// Categories typed by hand that aren't on the list and could mean several of its.
function categoriesHtml(unlisted) {
  if (!unlisted.length) return '';
  const examples = names => `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`;
  return `
    <details class="card catalog-categories">
      <summary><strong>🏷️ ${unlisted.length} old ${unlisted.length === 1 ? 'category needs' : 'categories need'} a match</strong></summary>
      <p>Categories now come from one list. These were typed by hand and it isn't clear where they belong. Nothing changes until you choose.</p>
      <form method="POST" action="/admin/catalog/categories">
        ${unlisted.map(({ category, names }) => `
          <label class="catalog-category-row">
            <span><strong>${escapeHtml(category)}</strong> <span class="muted small">${names.length} item${names.length === 1 ? '' : 's'}: ${escapeHtml(examples(names))}</span></span>
            <input type="hidden" name="from" value="${escapeHtml(category)}">
            <select name="to"><option value="">Leave as it is</option>${categoryOptions()}</select>
          </label>`).join('')}
        <button type="submit" class="btn btn-green">Save</button>
      </form>
    </details>`;
}

// The window to add or edit an item. Filled in by public/catalog.js.
function dialogHtml(isAdmin) {
  const supplies = Object.entries(rules.CATALOG_SUPPLY).filter(([value]) => value !== 'unique' || isAdmin);
  return `
    <dialog id="catalog-dialog" class="card panel-dialog" aria-labelledby="catalog-dialog-title">
      <div class="panel-dialog-head">
        <h3 id="catalog-dialog-title">Add an item</h3>
        <button type="button" class="btn btn-small btn-secondary" id="catalog-close">Close</button>
      </div>
      <form class="panel-form" id="catalog-form" novalidate>
        <div class="panel-field">
          <label for="catalog-name">Name</label>
          <input type="text" id="catalog-name" name="name" maxlength="100" list="catalog-names" autocomplete="off" required aria-describedby="catalog-name-hint">
          <datalist id="catalog-names"></datalist>
          <p class="panel-hint" id="catalog-name-hint" aria-live="polite"></p>
        </div>
        <div class="panel-two">
          <div class="panel-field">
            <label for="catalog-category">Category</label>
            <select id="catalog-category" name="category" required><option value="">Choose…</option>${categoryOptions()}</select>
          </div>
          <div class="panel-field">
            <label for="catalog-rarity">Rarity</label>
            <select id="catalog-rarity" name="rarity"><option value="">Not magical</option>${rules.SHOP_RARITIES.map(rarity => `<option>${rarity}</option>`).join('')}</select>
          </div>
        </div>
        <fieldset class="panel-field">
          <legend>How do players get it?</legend>
          <div class="catalog-supplies">
            ${supplies.map(([value, { label, hint }]) => `
              <label class="catalog-supply"><input type="radio" name="supply" value="${value}"><span><strong>${escapeHtml(label)}</strong><span class="panel-hint">${escapeHtml(hint)}</span></span></label>`).join('')}
          </div>
          <div class="coin-fields" id="catalog-stock" hidden>
            <label>From <input type="number" name="min_stock" min="0" max="999" step="1" value="1"></label>
            <label>to <input type="number" name="max_stock" min="1" max="999" step="1" value="3"></label>
            <span>a week, rolled at each restock</span>
          </div>
        </fieldset>
        <fieldset class="panel-field">
          <legend>Price</legend>
          <div class="coin-fields">
            <label><input type="number" name="gp" min="0" step="1" placeholder="0"> gold</label>
            <label><input type="number" name="sp" min="0" step="1" placeholder="0"> silver</label>
            <label><input type="number" name="cp" min="0" step="1" placeholder="0"> copper</label>
            <button type="button" class="btn btn-small btn-secondary" id="catalog-usual-price" hidden></button>
          </div>
        </fieldset>
        <div class="panel-field" id="catalog-attunement-field">
          <label for="catalog-attunement">Attunement</label>
          <select id="catalog-attunement" name="attunement">
            <option value="">Not needed</option><option value="any">Needed, anyone can attune</option><option value="classes">Needed, only some classes</option>
          </select>
          <div class="catalog-classes" id="catalog-classes" role="group" aria-label="Classes that can attune" hidden>
            ${Object.keys(rules.ALL_CLASSES).map(name => `<label><input type="checkbox" name="classes" value="${escapeHtml(name)}"> ${escapeHtml(name)}</label>`).join('')}
          </div>
        </div>
        <fieldset class="panel-field" id="catalog-bonuses" data-targets="${escapeHtml(JSON.stringify(rules.itemBonusTargets()))}">
          <legend>Bonuses</legend>
          <p class="panel-hint" id="catalog-bonuses-hint"></p>
          <div id="catalog-bonus-rows"></div>
          <div><button type="button" class="btn btn-small btn-secondary" id="catalog-bonus-add">+ Add a bonus</button></div>
        </fieldset>
        <fieldset class="panel-field" id="catalog-uses">
          <legend>Limited uses</legend>
          <label class="creator-check"><input type="checkbox" id="catalog-has-uses"> It runs out, like a jar of pickles</label>
          <div id="catalog-use-fields"></div>
        </fieldset>
        <div class="panel-field">
          <label for="catalog-description">Description</label>
          <textarea id="catalog-description" name="description" rows="5" required></textarea>
        </div>
        <p class="panel-message" id="catalog-message" role="status"></p>
        <div class="panel-actions">
          <button type="submit" class="btn btn-green" id="catalog-save" value="close">Save</button>
          <button type="submit" class="btn btn-secondary" id="catalog-save-stay" value="stay">Save, then add weapon stats, spells… ⚙️</button>
          <button type="button" class="btn btn-red" id="catalog-delete" hidden>Delete</button>
        </div>
      </form>
      <section id="catalog-more" hidden>
        <h4>⚙️ Weapon or armor stats, properties and spells</h4>
        <div id="catalog-stats"></div>
        ${isAdmin ? `<div class="panel-field catalog-give">
          <h4>🎁 Give to a character</h4>
          <div class="coin-fields">
            <select id="catalog-give-to" aria-label="Character"><option value="">Choose a character…</option></select>
            <label>How many <input type="number" id="catalog-give-count" min="1" max="999" step="1" value="1"></label>
            <button type="button" class="btn btn-small btn-gold" id="catalog-give">Give</button>
          </div>
          <p class="panel-hint">Goes on their sheet at once, with what's set above. Grimbold notes it in their thread.</p>
          <p class="panel-message" id="catalog-give-message" role="status"></p>
        </div>` : ''}
      </section>
    </dialog>`;
}

module.exports = function renderCatalogTab(ctx) {
  const { req, catalogItems, isAdmin } = ctx;
  const review = db.reviewCatalogRarity();
  if (req.query.review) return reviewHtml(review);
  const editId = Number(req.query.edit_catalog) || '';
  return `
    ${review.length ? `<div class="alert">⚖️ ${review.length} catalog items have a rarity or price to check. <a href="/admin?tab=catalog&review=1" class="btn btn-small">Review</a></div>` : ''}
    ${categoriesHtml(db.unlistedCategories())}
    <div class="card" id="catalog-page" data-edit="${editId}">
      <div class="panel-dialog-head">
        <h3>Master Catalog (${catalogItems.length} items)</h3>
        <button type="button" class="btn btn-green" id="catalog-add">+ Add item</button>
      </div>
      <p>Every item in the game world: what Grimbold sells, what adventures give, and one-of-a-kind items. A new price shows in the shop at once; a new item, or a new answer to how players get it, at the next restock.</p>
      <p class="panel-message" id="catalog-page-message" role="status"></p>
      <table id="master-catalog" data-filter="category,supply,rarity" data-filter-labels="All categories,However players get it,Any rarity" data-page-size="50">
        <thead>
          <tr>
            <th class="sortable">Name</th>
            <th class="sortable">How players get it</th>
            <th class="sortable">Rarity</th>
            <th class="sortable">Price</th>
            <th><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>${catalogItems.map(catalogRowHtml).join('')}
        </tbody>
      </table>
    </div>
    ${dialogHtml(isAdmin)}
    <script src="/admin/assets/item-bonuses.js" defer></script>
    <script src="/admin/assets/catalog.js" defer></script>`;
};
module.exports.catalogRowHtml = catalogRowHtml;

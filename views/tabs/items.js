// views/tabs/items.js — "items" tab of the admin panel.

'use strict';

const { formatCp } = require('../../currency');
const { applyModifier } = require('../../rollTracker');
const { escapeHtml } = require('../helpers');
const db = require('../../db');
const { shopItemDetails } = require('../shopItemDetails');

module.exports = function renderItemsTab(ctx) {
  const { isAdmin, canManageShop, status, catalogItems, activeItems, shopPlayer, shopRoll, shopModifier, currentUser } = ctx;
  // Reservations (db/reservations.js): on the shelf, and the viewer's own.
  const reservations = db.listActiveReservations();
  const reservedItems = new Map(reservations.map(reservation => [reservation.itemId, reservation]));
  const viewerId = currentUser ? Number(currentUser.id) : 0;
  const mine = reservations.filter(reservation => reservation.playerId === viewerId);
  const restocksText = n => `${n} restock${n === 1 ? '' : 's'}`;
  let contentHtml = '';
  const catalogJson = JSON.stringify(catalogItems.map(c => ({
    name: c.name,
    category: c.category,
    tier: c.tier,
    price: c.base_price_cp,
    description: c.description
  }))).replace(/</g, '\\u003c'); // keeps "</script>" in item text from ending the script
  const optionsOf = values => [...new Set(values)].sort((a, b) => a.localeCompare(b))
    .map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');

  // This week's stock (magic, scrolls, staples, DM additions) apart from the
  // everyday mundane counter, which is folded away.
  const weekly = activeItems.filter(item => item.source !== 'mundane');
  const mundane = activeItems.filter(item => item.source === 'mundane');
  // The filter bar over both tables (public/shop-filter.js).
  const RARITIES = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact'];
  // The shelf row's rarity, else the one in its summary ("Potion, uncommon").
  const rarityOf = (item, about) => {
    const named = String(item.rarity || '').trim() || (/, (common|uncommon|rare|very rare|legendary|artifact)\b/i.exec((about && about.summary) || '') || [])[1] || '';
    return RARITIES.find(rarity => rarity.toLowerCase() === named.toLowerCase()) || '';
  };
  const categoryCounts = new Map();
  activeItems.forEach(item => categoryCounts.set(item.category, (categoryCounts.get(item.category) || 0) + 1));
  const filterBar = `
      <div class="table-filter" id="shop-filter" role="search" aria-label="Filter the shop">
        <input type="search" id="shopFilterSearch" placeholder="Search the whole shop: name, category or kind…" aria-label="Search the shop" autocomplete="off">
        <select id="shopFilterCategory" aria-label="Filter by category"><option value="">All categories</option>${[...categoryCounts].sort(([a], [b]) => a.localeCompare(b))
          .map(([category, count]) => `<option value="${escapeHtml(category)}">${escapeHtml(category)} (${count})</option>`).join('')}</select>
        <select id="shopFilterRarity" aria-label="Filter by rarity"><option value="">Any rarity</option><option value="none">Not magical</option>${RARITIES.map(rarity => `<option>${rarity}</option>`).join('')}</select>
        <label class="table-filter-level">Up to <input type="number" id="shopFilterPrice" min="0" step="any" placeholder="Any"> gp</label>
        <button type="button" class="btn btn-small btn-secondary" id="shopFilterClear">Clear</button>
        <span id="shopFilterCount" class="muted small table-filter-count" role="status"></span>
      </div>`;
  // What opens when someone clicks an item's name (views/shopItemDetails.js), by item id.
  const details = {};
  const shelfRow = item => {
            const about = shopItemDetails(item, db.catalogMechanicsByName(item.name));
            if (about) details[item.id] = { name: item.name, ...about };
            const finalPrice = shopModifier ? applyModifier(item.price, shopModifier) : item.price;
            const hasPriceChange = shopModifier && shopModifier.percent !== 0 && finalPrice !== item.price;
            const priceDisplay = hasPriceChange
              ? `<del>${formatCp(item.price)}</del> <strong>${formatCp(finalPrice)}</strong>`
              : formatCp(item.price);
            const modifierLabel = hasPriceChange
              ? `${shopModifier.percent > 0 ? '+' : ''}${shopModifier.percent}%`
              : 'None';
            return `
            <tr data-search="${escapeHtml(`${item.name} ${item.category} ${(about && about.summary) || ''}`.toLowerCase())}" data-category="${escapeHtml(item.category)}" data-rarity="${rarityOf(item, about)}" data-price="${finalPrice}"${item.source === 'artisan_magic' ? ' class="shop-row-pawned" title="Pawned goods: second-hand, from the pawn shop, and gone within a week"' : ''}>
              <td data-sort="${escapeHtml(item.name)}">${about ? `<button type="button" class="shop-item-name" data-item-id="${item.id}" title="Read about it"><strong>${escapeHtml(item.name)}</strong></button>` : `<strong>${escapeHtml(item.name)}</strong>`}${item.source === 'artisan_magic' ? '<span class="visually-hidden"> (pawned)</span>' : ''}${item.is_active ? '' : ' <span class="tag red">Hidden</span>'}${about && about.summary ? `<div class="muted small shop-item-summary">${escapeHtml(about.summary)}</div>` : ''}</td>
              <td data-sort="${escapeHtml(item.category)}">${escapeHtml(item.category)}</td>
              <td data-sort="${finalPrice}">${priceDisplay}</td>
              <td data-sort="${item.stock === null ? 999999 : item.stock}">${item.stock === null ? '∞' : item.stock}</td>
              <td><div class="shop-actions"><button type="button" class="btn btn-small btn-gold shop-buy-button" data-item-name="${escapeHtml(item.name)}" data-item-price="${escapeHtml(formatCp(item.price))}" data-item-final-price="${escapeHtml(formatCp(finalPrice))}" data-item-discount="${modifierLabel}" data-item-stock="${item.stock === null ? '' : item.stock}" ${item.stock === 0 || !item.is_active ? 'disabled' : ''}>Buy</button>${reserveCell(item, finalPrice)}${canManageShop ? `<button type="button" class="btn btn-small btn-secondary shelf-edit-button" data-id="${item.id}" data-name="${escapeHtml(item.name)}" data-price="${item.price}" data-stock="${item.stock === null ? '' : item.stock}" data-active="${item.is_active ? 1 : 0}" aria-label="Edit ${escapeHtml(item.name)}">Edit</button>` : ''}</div></td>
            </tr>
          `;
  };
  // Rotating stock can be reserved (a 10% deposit holds it through 2 restocks).
  function reserveCell(item, finalPrice) {
    const reservation = reservedItems.get(item.id);
    if (reservation) {
      const own = reservation.playerId === viewerId;
      return ` <span class="tag ${own ? 'gold' : ''} shop-reserved" title="Held through the next ${restocksText(reservation.restocksLeft)}. Anyone may still buy it.">🔖 Reserved${own ? ` for ${escapeHtml(reservation.character)}` : ` by ${escapeHtml(reservation.character)}`}</span>`;
    }
    if (!shopPlayer || !db.RESERVABLE_SOURCES.includes(item.source) || item.stock === 0 || !item.is_active) return '';
    return ` <button type="button" class="btn btn-small btn-secondary shop-reserve-button" data-item-name="${escapeHtml(item.name)}" data-item-final-cp="${finalPrice}" title="Pay a ${db.RESERVATION_DEPOSIT_PERCENT}% deposit to keep it on the shelf while you save up">Reserve</button>`;
  }

  const shelfTable = (items, id) => `
      <table class="shop-shelf" id="${id}">
        <thead>
          <tr>
            <th class="sortable">Name</th>
            <th class="sortable">Category</th>
            <th class="sortable">Price</th>
            <th class="sortable">Stock</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${items.map(shelfRow).join('')}
        </tbody>
      </table>`;

  contentHtml = `
    ${isAdmin ? `<div class="card" style="margin-bottom: 20px;">
      <h3>Send Custom Message from Grimbold</h3>
      <form method="POST" action="/admin/message">
        <div style="margin-bottom: 8px;">
          <input type="text" name="title" placeholder="Notice Title (Optional, e.g. Special Deal Today!)" style="width: 100%;">
        </div>
        <div style="margin-bottom: 8px;">
          <textarea name="message" rows="3" placeholder="Speak as Grimbold... e.g. 'Pack your bags, travelers, prices drop at dawn!'" required style="width: 100%;"></textarea>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <label style="font-size: 13px; color: #949ba4;">
            <input type="checkbox" name="as_embed" value="1" checked> Format as Grimbold's Gold Parchment Embed
          </label>
          <button type="submit" class="btn btn-green">📢 Send to Discord</button>
        </div>
      </form>
    </div>` : ''}

    ${canManageShop ? `<div class="card">
      <h3>Add Item to Shop Shelf</h3>
      <div class="catalog-picker">
        <label for="catalogSearch"><strong>Fill from the Master Catalog</strong> <span class="muted small">(or type an item below yourself)</span></label>
        <div class="table-filter">
          <input type="search" id="catalogSearch" placeholder="Search name, category or description…" autocomplete="off">
          <select id="catalogCategory" aria-label="Filter by category"><option value="">All categories</option>${optionsOf(catalogItems.map(c => c.category))}</select>
          <select id="catalogTier" aria-label="Filter by tier"><option value="">All tiers</option>${optionsOf(catalogItems.map(c => c.tier))}</select>
          <span id="catalogCount" class="muted small table-filter-count"></span>
        </div>
        <ul id="catalogResults" class="catalog-results"></ul>
      </div>

      <form method="POST" action="/admin/items/add">
        <div style="display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 10px; margin-bottom: 10px;">
          <div>
            <label>Name:</label><br>
            <input type="text" id="itemName" name="name" required style="width: 100%;">
          </div>
          <div>
            <label>Category:</label><br>
            <input type="text" id="itemCat" name="category" required style="width: 100%;">
          </div>
          <div>
            <label>Price (in Copper Pieces - CP):</label><br>
            <input type="number" id="itemPrice" name="price" min="0" required style="width: 100%;">
          </div>
          <div>
            <label>Stock (blank = ∞):</label><br>
            <input type="number" id="itemStock" name="stock" min="0" style="width: 100%;">
          </div>
        </div>
        <div>
          <label>Description:</label><br>
          <textarea id="itemDesc" name="description" rows="2" required style="width: 100%;"></textarea>
        </div>
        <button type="submit" class="btn btn-green" style="margin-top: 10px;">Put on Shelf</button>
      </form>
    </div>` : ''}

    <div class="card">
      <h3>Current Store Inventory (${activeItems.length})</h3>
      ${shopModifier && shopModifier.percent !== 0
        ? `<p class="muted">Prices include your ${Math.abs(shopModifier.percent)}% weekly ${shopModifier.percent < 0 ? 'discount' : 'surcharge'}.</p>`
        : shopRoll === null && shopPlayer
          ? '<p class="muted">Roll with /roll to get your weekly personal price.</p>'
          : ''}
      ${mine.length ? `<div class="shop-my-reservations">
        <strong>🔖 Your reservations</strong>
        <ul>${mine.map(reservation => `<li><strong>${escapeHtml(reservation.item)}</strong> for ${escapeHtml(reservation.character)} · deposit ${formatCp(reservation.depositCp)} (comes off the price) · held through the next ${restocksText(reservation.restocksLeft)}
          <button type="button" class="link-button small shop-reservation-cancel" data-id="${reservation.id}" data-item="${escapeHtml(reservation.item)}" data-deposit="${escapeHtml(formatCp(reservation.depositCp))}">give it up</button></li>`).join('')}</ul>
      </div>` : ''}
      ${isAdmin && reservations.length ? `<details class="shop-my-reservations"><summary><strong>🔖 All reservations (${reservations.length})</strong></summary>
        <ul>${reservations.map(reservation => `<li><strong>${escapeHtml(reservation.item)}</strong> for ${escapeHtml(reservation.character)} (${escapeHtml(reservation.player || '?')}) · deposit ${formatCp(reservation.depositCp)} · ${restocksText(reservation.restocksLeft)} left
          <button type="button" class="link-button small shop-reservation-cancel" data-id="${reservation.id}" data-item="${escapeHtml(reservation.item)}" data-deposit="${escapeHtml(formatCp(reservation.depositCp))}" data-refund="1">cancel &amp; refund</button></li>`).join('')}</ul>
      </details>` : ''}
      ${filterBar}
      <h4>This week's stock</h4>
      ${shelfTable(weekly, 'shop-weekly')}
      <p class="muted" id="shop-weekly-none" hidden>Nothing in this week's stock matches.</p>
      ${mundane.length ? `<details class="shop-mundane">
        <summary>Mundane counter — <span id="shop-mundane-count">${mundane.length} everyday items</span>, always in stock</summary>
        ${shelfTable(mundane, 'shop-mundane')}
        <div class="table-filter-more" id="shop-mundane-more" hidden><button type="button" class="btn btn-small">Show all</button></div>
      </details>` : ''}
      </div>
    </div>

    ${canManageShop ? `<dialog id="shelfEditDialog" class="card story-dialog" aria-labelledby="shelfEditTitle">
      <h3 id="shelfEditTitle"></h3>
      <form method="POST" action="/admin/items/update">
        <input type="hidden" name="id">
        <input type="hidden" name="price">
        <input type="hidden" name="value">
        <label class="story-field">Price (gp) <input type="number" id="shelfEditGp" min="0" step="0.01" required>
          <span class="muted small">0.1 = 1 sp, 0.01 = 1 cp. Before anyone's weekly discount.</span></label>
        <label class="story-field">Stock <input type="number" name="stock" min="0" step="1" placeholder="∞">
          <span class="muted small">Leave empty for unlimited.</span></label>
        <div class="story-form-actions">
          <button class="btn btn-green" name="action" value="edit">Save</button>
          <button type="button" class="btn btn-secondary" id="shelfEditCancel">Cancel</button>
          <button class="btn btn-secondary shelf-edit-toggle" name="action" value="toggle" formnovalidate></button>
          <button class="btn btn-red" name="action" value="delete" formnovalidate>Delete</button>
        </div>
      </form>
    </dialog>` : ''}

    <div id="shopItemModal" class="shop-modal" role="dialog" aria-modal="true" aria-labelledby="shopItemTitle" hidden>
      <div class="card shop-modal-card shop-item-card">
        <h3 id="shopItemTitle"></h3>
        <p id="shopItemSummary" class="muted small"></p>
        <div id="shopItemText"></div>
        <div style="display: flex; justify-content: flex-end; margin-top: 12px;">
          <button type="button" id="shopItemClose" class="btn">Close</button>
        </div>
      </div>
    </div>

    <div id="shopPurchaseModal" class="shop-modal" role="dialog" aria-modal="true" aria-labelledby="shopPurchaseTitle" hidden>
      <div class="card shop-modal-card">
        <h3 id="shopPurchaseTitle">🪙 Purchase from Grimbold</h3>
        <p>
          Item: <strong id="shopPurchaseItem"></strong><br>
          Base Price: <strong id="shopPurchaseBasePrice"></strong><br>
          Your Price: <strong id="shopPurchasePrice"></strong> each (<span id="shopPurchaseDiscount"></span>)<br>
          Available Stock: <strong id="shopPurchaseStock"></strong>
        </p>
        ${isAdmin ? `<label for="shopPurchaseAs">Buy as</label>
        <select id="shopPurchaseAs" style="width: 100%; margin: 8px 0 12px;">
          <option value="character">One of my characters</option>
          <option value="npc">🎭 A Notable NPC (a gift; NPCs have all the gold they need)</option>
        </select>
        <div id="shopPurchaseNpcRow" hidden>
          <label for="shopPurchaseNpc">Which NPC</label>
          <select id="shopPurchaseNpc" style="width: 100%; margin: 8px 0 12px;"><option value="">Loading NPCs...</option></select>
        </div>` : ''}
        <div id="shopPurchaseCharacterRow">
        <label for="shopPurchaseCharacter">Choose a character</label>
        <select id="shopPurchaseCharacter" style="width: 100%; margin: 8px 0 12px;">
          <option value="">Loading characters...</option>
        </select>
        </div>
        <label for="shopPurchaseGift">🎁 A gift for… <span class="muted small">(optional: your character pays, theirs gets it)</span></label>
        <select id="shopPurchaseGift" style="width: 100%; margin: 8px 0 6px;">
          <option value="">No one: it's for my character</option>
        </select>
        <input id="shopPurchaseGiftNote" type="text" maxlength="300" placeholder="A note with the gift (optional)" style="width: 100%; margin: 0 0 12px;" hidden>
        <label for="shopPurchaseQuantity">Quantity</label>
        <input id="shopPurchaseQuantity" type="number" min="1" step="1" value="1" style="width: 100%; margin: 8px 0 12px;">
        <p id="shopPurchaseFeedback" role="status" aria-live="polite"></p>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" id="shopPurchaseCancel" class="btn">Cancel</button>
          <button type="button" id="shopPurchaseConfirm" class="btn btn-green">Confirm Purchase</button>
        </div>
      </div>
    </div>

    <div id="shopReserveModal" class="shop-modal" role="dialog" aria-modal="true" aria-labelledby="shopReserveTitle" hidden>
      <div class="card shop-modal-card">
        <h3 id="shopReserveTitle">🔖 Reserve with Grimbold</h3>
        <p>Item: <strong id="shopReserveItem"></strong><br>Deposit now: <strong id="shopReserveDeposit"></strong> (${db.RESERVATION_DEPOSIT_PERCENT}% of your price)</p>
        <p class="muted small">Grimbold keeps it on the shelf through the next ${db.RESERVATION_HOLD_RESTOCKS} restocks. The deposit comes off the price when you buy it. It is <strong>not refunded</strong> if the reservation runs out or you give it up, but Grimbold returns it if someone else buys the last one first: anyone may still buy a reserved item. One reservation per character.</p>
        <label for="shopReserveCharacter">Choose a character</label>
        <select id="shopReserveCharacter" style="width: 100%; margin: 8px 0 12px;"><option value="">Loading characters...</option></select>
        <p id="shopReserveFeedback" role="status" aria-live="polite"></p>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" id="shopReserveCancel" class="btn">Cancel</button>
          <button type="button" id="shopReserveConfirm" class="btn btn-gold">Pay deposit &amp; reserve</button>
        </div>
      </div>
    </div>

    <script src="/admin/assets/rules-text.js"></script>
    <script src="/admin/assets/shop-filter.js" defer></script>
    <script>
      // Clicking an item's name: its rules text (views/shopItemDetails.js).
      (function () {
        const details = ${JSON.stringify(details).replace(/</g, '\\u003c')};
        const modal = document.getElementById('shopItemModal');
        const text = document.getElementById('shopItemText');
        let opener = null;
        const close = () => { modal.hidden = true; if (opener) opener.focus(); };
        document.querySelectorAll('.shop-item-name').forEach(button => button.addEventListener('click', () => {
          const about = details[button.dataset.itemId];
          if (!about) return;
          opener = button;
          document.getElementById('shopItemTitle').textContent = about.name;
          const summary = document.getElementById('shopItemSummary');
          summary.textContent = about.summary;
          summary.hidden = !about.summary;
          text.replaceChildren();
          if (about.text) {
            if (window.renderRulesText) text.append(window.renderRulesText(about.text));
            else text.textContent = about.text;
          }
          modal.hidden = false;
          document.getElementById('shopItemClose').focus();
        }));
        document.getElementById('shopItemClose').addEventListener('click', close);
        modal.addEventListener('click', event => { if (event.target === modal) close(); });
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && !modal.hidden) close(); });
      })();

      // Shop managers: a row's Edit button opens its price, stock, Hide and Delete.
      (function () {
        const dialog = document.getElementById('shelfEditDialog');
        if (!dialog) return;
        const form = dialog.querySelector('form');
        const gp = document.getElementById('shelfEditGp');
        const toggle = dialog.querySelector('.shelf-edit-toggle');
        // The table may be sorted, filtered or paged, so one listener for all rows.
        document.addEventListener('click', event => {
          const button = event.target.closest('.shelf-edit-button');
          if (!button) return;
          const { id, name, price, stock, active } = button.dataset;
          document.getElementById('shelfEditTitle').textContent = name;
          form.elements.id.value = id;
          gp.value = Number(price) / 100;
          form.elements.stock.value = stock;
          form.elements.value.value = active === '1' ? 0 : 1;
          toggle.textContent = active === '1' ? 'Hide from shop' : 'Show in shop';
          dialog.showModal();
        });
        form.addEventListener('submit', event => {
          form.elements.price.value = Math.round(Number(gp.value) * 100);
          if (event.submitter && event.submitter.value === 'delete' && !confirm('Delete ' + document.getElementById('shelfEditTitle').textContent + ' from the shop?')) event.preventDefault();
        });
        document.getElementById('shelfEditCancel').addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
      })();

      const catalogData = ${catalogJson};
      function autofillCatalog(idx) {
        const item = catalogData[idx];
        if (!item) return;
        document.getElementById('itemName').value = item.name;
        document.getElementById('itemCat').value = item.category;
        document.getElementById('itemPrice').value = item.price;
        document.getElementById('itemDesc').value = item.description;
        document.getElementById('itemStock').value = 1;
      }

      // Search the catalog instead of scrolling a list of every item.
      (function () {
        const search = document.getElementById('catalogSearch');
        if (!search) return;
        const category = document.getElementById('catalogCategory');
        const tier = document.getElementById('catalogTier');
        const results = document.getElementById('catalogResults');
        const count = document.getElementById('catalogCount');
        const MAX = 15;
        let chosen = null;
        function render() {
          const words = search.value.toLowerCase().split(' ').filter(Boolean);
          const filtered = !words.length && !category.value && !tier.value;
          const matches = catalogData
            .map((item, idx) => ({ item, idx }))
            .filter(({ item }) => (!category.value || item.category === category.value) && (!tier.value || item.tier === tier.value) &&
              words.every(word => (item.name + ' ' + item.category + ' ' + (item.description || '')).toLowerCase().includes(word)))
            // Names that start with the search come first.
            .sort((a, b) => (words.length ? Number(!a.item.name.toLowerCase().startsWith(words[0])) - Number(!b.item.name.toLowerCase().startsWith(words[0])) : 0) ||
              a.item.name.localeCompare(b.item.name));
          results.replaceChildren();
          if (filtered) {
            count.textContent = catalogData.length + ' items: search or pick a category';
            return;
          }
          count.textContent = matches.length + ' match' + (matches.length === 1 ? '' : 'es') + (matches.length > MAX ? ' · showing ' + MAX + ', refine to see the rest' : '');
          matches.slice(0, MAX).forEach(({ item, idx }) => {
            const li = document.createElement('li');
            const pick = document.createElement('button');
            pick.type = 'button';
            pick.className = 'catalog-result' + (chosen === idx ? ' is-chosen' : '');
            pick.title = item.description || '';
            const name = document.createElement('strong');
            name.textContent = item.name;
            const meta = document.createElement('span');
            meta.className = 'muted small';
            meta.textContent = item.category + ' · ' + item.tier + ' · ' + formatShopCopper(item.price);
            pick.append(name, meta);
            pick.addEventListener('click', () => {
              chosen = idx;
              autofillCatalog(idx);
              render();
              document.getElementById('itemStock').focus();
            });
            li.appendChild(pick);
            results.appendChild(li);
          });
        }
        search.addEventListener('input', render);
        category.addEventListener('change', render);
        tier.addEventListener('change', render);
        render();
      })();

      const shopPurchaseModal = document.getElementById('shopPurchaseModal');
      const shopPurchaseCharacter = document.getElementById('shopPurchaseCharacter');
      const shopPurchaseFeedback = document.getElementById('shopPurchaseFeedback');
      const shopPurchaseConfirm = document.getElementById('shopPurchaseConfirm');
      const shopPurchaseGift = document.getElementById('shopPurchaseGift');
      const shopPurchaseGiftNote = document.getElementById('shopPurchaseGiftNote');
      let selectedShopItemName = '';
      let giftRecipients = null;
      // DMs buy as a Notable NPC: no purse, the shop's own price, always a gift.
      const shopPurchaseAs = document.getElementById('shopPurchaseAs');
      const shopPurchaseNpc = document.getElementById('shopPurchaseNpc');
      let npcBuyers = null;
      let shopPrices = { base: '', yours: '', discount: '' };
      const buyingAsNpc = () => Boolean(shopPurchaseAs && shopPurchaseAs.value === 'npc');
      async function fillNpcBuyers() {
        if (!shopPurchaseNpc) return;
        try {
          if (!npcBuyers) {
            const response = await fetch('/api/shop/npc-buyers');
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not load the NPCs.');
            npcBuyers = data.npcs;
          }
          shopPurchaseNpc.replaceChildren(new Option(npcBuyers.length ? 'Choose an NPC' : 'No Notable NPCs yet', ''));
          npcBuyers.forEach(npc => shopPurchaseNpc.add(new Option(npc.name + (npc.private ? ' (private)' : ''), npc.id)));
        } catch (error) {
          shopPurchaseNpc.replaceChildren(new Option('NPCs unavailable right now', ''));
        }
      }
      function showBuyer() {
        const npc = buyingAsNpc();
        document.getElementById('shopPurchaseCharacterRow').hidden = npc;
        const npcRow = document.getElementById('shopPurchaseNpcRow');
        if (npcRow) npcRow.hidden = !npc;
        // An NPC pays the shop's own price: no weekly roll.
        document.getElementById('shopPurchasePrice').textContent = npc ? shopPrices.base : shopPrices.yours;
        document.getElementById('shopPurchaseDiscount').textContent = npc ? 'no weekly roll' : shopPrices.discount;
        const noOne = shopPurchaseGift.querySelector('option[value=""]');
        if (noOne) noOne.textContent = npc ? 'Choose who gets it' : "No one: it's for my character";
        shopPurchaseConfirm.textContent = npc ? 'Buy as a gift from the NPC' : shopPurchaseGift.value ? 'Buy as a gift' : 'Confirm Purchase';
        if (npc) {
          fillNpcBuyers();
          shopPurchaseConfirm.disabled = false;
        } else {
          shopPurchaseConfirm.disabled = shopPurchaseCharacter.options.length < 2;
        }
      }
      if (shopPurchaseAs) shopPurchaseAs.addEventListener('change', showBuyer);

      // Every living character, grouped by player, for "a gift for".
      async function fillGiftRecipients() {
        try {
          if (!giftRecipients) {
            const response = await fetch('/api/gift-recipients');
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not load the characters.');
            giftRecipients = data.recipients;
          }
          shopPurchaseGift.replaceChildren(new Option("No one: it's for my character", ''));
          const byPlayer = new Map();
          giftRecipients.forEach(entry => {
            if (!byPlayer.has(entry.player)) byPlayer.set(entry.player, []);
            byPlayer.get(entry.player).push(entry);
          });
          byPlayer.forEach((characters, player) => {
            const group = document.createElement('optgroup');
            group.label = player;
            characters.forEach(entry => group.append(new Option(entry.name + ' (Lvl ' + entry.level + ')', entry.id)));
            shopPurchaseGift.append(group);
          });
        } catch (error) {
          shopPurchaseGift.replaceChildren(new Option('Gifts unavailable right now', ''));
        }
      }
      shopPurchaseGift.addEventListener('change', () => {
        shopPurchaseGiftNote.hidden = !shopPurchaseGift.value;
        shopPurchaseConfirm.textContent = buyingAsNpc() ? 'Buy as a gift from the NPC' : shopPurchaseGift.value ? 'Buy as a gift' : 'Confirm Purchase';
      });

      async function openShopPurchaseModal(itemName, price, finalPrice, discount, stock) {
        selectedShopItemName = itemName;
        shopPrices = { base: price, yours: finalPrice, discount };
        if (shopPurchaseAs) shopPurchaseAs.value = 'character';
        document.getElementById('shopPurchaseItem').textContent = itemName;
        document.getElementById('shopPurchaseBasePrice').textContent = price;
        document.getElementById('shopPurchasePrice').textContent = finalPrice;
        document.getElementById('shopPurchaseDiscount').textContent = discount;
        document.getElementById('shopPurchaseStock').textContent =
          stock === '' ? 'Unlimited' : stock;
        document.getElementById('shopPurchaseQuantity').value = '1';
        document.getElementById('shopPurchaseQuantity').max = stock;
        shopPurchaseFeedback.textContent = '';
        shopPurchaseGift.value = '';
        shopPurchaseGiftNote.value = '';
        shopPurchaseGiftNote.hidden = true;
        shopPurchaseConfirm.textContent = 'Confirm Purchase';
        fillGiftRecipients();
        shopPurchaseModal.hidden = false;
        shopPurchaseCharacter.replaceChildren(new Option('Loading characters...', ''));
        shopPurchaseConfirm.disabled = true;

        try {
          const response = await fetch('/api/my-characters');
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Could not load your characters.');
          shopPurchaseCharacter.replaceChildren(new Option('Select a character', ''));
          for (const character of data.characters) {
            shopPurchaseCharacter.add(new Option(
              character.name + ' (Lvl ' + character.level + ', ' +
                formatShopCopper(character.gold_cp) + ')',
              character.id
            ));
          }
          if (data.characters.length === 0) {
            shopPurchaseCharacter.replaceChildren(new Option('No living characters available', ''));
            shopPurchaseFeedback.textContent = 'You need a living character to make a purchase.';
          }
        } catch (error) {
          shopPurchaseCharacter.replaceChildren(new Option('Characters unavailable', ''));
          shopPurchaseFeedback.textContent = error.message;
        } finally {
          showBuyer();
        }
      }

      function formatShopCopper(totalCp) {
        const amount = Number(totalCp);
        if (!Number.isSafeInteger(amount) || amount <= 0) return '0 cp';
        const gp = Math.floor(amount / 100);
        const remainder = amount % 100;
        const sp = Math.floor(remainder / 10);
        const cp = remainder % 10;
        return [
          gp ? gp + ' gp' : '',
          sp ? sp + ' sp' : '',
          cp ? cp + ' cp' : ''
        ].filter(Boolean).join(', ') || '0 cp';
      }

      document.querySelectorAll('.shop-buy-button').forEach(button => {
        button.addEventListener('click', () => openShopPurchaseModal(
          button.dataset.itemName,
          button.dataset.itemPrice,
          button.dataset.itemFinalPrice,
          button.dataset.itemDiscount,
          button.dataset.itemStock
        ));
      });
      // Reserving: a deposit of 10% of the viewer's price.
      (function () {
        const modal = document.getElementById('shopReserveModal');
        const select = document.getElementById('shopReserveCharacter');
        const feedback = document.getElementById('shopReserveFeedback');
        const confirmButton = document.getElementById('shopReserveConfirm');
        let itemName = '';
        document.querySelectorAll('.shop-reserve-button').forEach(button => button.addEventListener('click', async () => {
          itemName = button.dataset.itemName;
          const deposit = Math.max(1, Math.round(Number(button.dataset.itemFinalCp) * ${db.RESERVATION_DEPOSIT_PERCENT} / 100));
          document.getElementById('shopReserveItem').textContent = itemName;
          document.getElementById('shopReserveDeposit').textContent = formatShopCopper(deposit);
          feedback.textContent = '';
          modal.hidden = false;
          confirmButton.disabled = true;
          select.replaceChildren(new Option('Loading characters...', ''));
          try {
            const response = await fetch('/api/my-characters');
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not load your characters.');
            select.replaceChildren(new Option('Select a character', ''));
            data.characters.forEach(character => select.add(new Option(character.name + ' (' + formatShopCopper(character.gold_cp) + ')', character.id)));
            if (!data.characters.length) feedback.textContent = 'You need a living character to reserve.';
          } catch (error) {
            feedback.textContent = error.message;
          } finally {
            confirmButton.disabled = select.options.length < 2;
          }
        }));
        document.getElementById('shopReserveCancel').addEventListener('click', () => { modal.hidden = true; });
        confirmButton.addEventListener('click', async () => {
          if (!select.value) { feedback.textContent = 'Choose a character.'; return; }
          confirmButton.disabled = true;
          feedback.textContent = 'Grimbold reaches for a tag...';
          try {
            const response = await fetch('/api/shop/reserve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemName, characterId: Number(select.value) }) });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not reserve.');
            feedback.textContent = 'Reserved! Deposit ' + data.depositFormatted + ' paid; purse left: ' + data.purseFormatted + '.';
            window.setTimeout(() => window.location.reload(), 900);
          } catch (error) {
            feedback.textContent = error.message;
            confirmButton.disabled = false;
          }
        });
        document.querySelectorAll('.shop-reservation-cancel').forEach(button => button.addEventListener('click', async () => {
          const refund = button.dataset.refund === '1';
          const question = refund
            ? 'Cancel the reservation of ' + button.dataset.item + ' and refund the ' + button.dataset.deposit + ' deposit?'
            : 'Give up the reservation of ' + button.dataset.item + '? The ' + button.dataset.deposit + ' deposit is not refunded.';
          if (!window.confirm(question)) return;
          const response = await fetch('/api/shop/reservations/' + button.dataset.id + '/cancel', { method: 'POST' });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) { window.alert(data.error || 'Could not cancel.'); return; }
          window.location.reload();
        }));
      })();

      document.getElementById('shopPurchaseCancel').addEventListener('click', () => {
        shopPurchaseModal.hidden = true;
      });
      shopPurchaseConfirm.addEventListener('click', async () => {
        if (buyingAsNpc()) {
          const quantity = Number(document.getElementById('shopPurchaseQuantity').value);
          if (!shopPurchaseNpc.value || !shopPurchaseGift.value || !Number.isSafeInteger(quantity) || quantity < 1) {
            shopPurchaseFeedback.textContent = 'Choose the NPC, who gets the gift, and a valid quantity.';
            return;
          }
          shopPurchaseConfirm.disabled = true;
          shopPurchaseFeedback.textContent = 'Grimbold wraps it up...';
          try {
            const response = await fetch('/api/shop/buy-as-npc', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ itemName: selectedShopItemName, npcId: Number(shopPurchaseNpc.value), quantity, giftToCharacterId: Number(shopPurchaseGift.value), giftNote: shopPurchaseGiftNote.value })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Purchase failed.');
            shopPurchaseFeedback.textContent = '🎁 ' + data.transaction.npc.name + ' bought it for ' + data.transaction.gift.to.name + ' (' + data.transaction.totalCostFormatted + '). Refreshing...';
            window.setTimeout(() => window.location.reload(), 900);
          } catch (error) {
            shopPurchaseFeedback.textContent = error.message;
            shopPurchaseConfirm.disabled = false;
          }
          return;
        }
        const characterId = shopPurchaseCharacter.value;
        const quantity = Number(document.getElementById('shopPurchaseQuantity').value);
        if (!characterId || !Number.isSafeInteger(quantity) || quantity < 1) {
          shopPurchaseFeedback.textContent = 'Choose a character and enter a valid quantity.';
          return;
        }
        const giftToCharacterId = shopPurchaseGift.value ? Number(shopPurchaseGift.value) : null;
        if (giftToCharacterId && giftToCharacterId === Number(characterId)) {
          shopPurchaseFeedback.textContent = 'That is the same character: choose "No one" to buy it for yourself.';
          return;
        }

        shopPurchaseConfirm.disabled = true;
        shopPurchaseFeedback.textContent = 'Completing your purchase...';
        try {
          const response = await fetch('/api/shop/buy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ itemName: selectedShopItemName, characterId, quantity, giftToCharacterId, giftNote: shopPurchaseGiftNote.value })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Purchase failed.');
          shopPurchaseFeedback.textContent =
            (data.transaction.gift ? '🎁 A gift for ' + data.transaction.gift.to.name + '! ' : 'Purchase complete! ') + data.transaction.totalCostFormatted +
            ' paid. Remaining purse: ' + data.transaction.remainingPurseFormatted +
            '. Refreshing inventory...';
          window.setTimeout(() => window.location.reload(), 900);
        } catch (error) {
          shopPurchaseFeedback.textContent = error.message;
          shopPurchaseConfirm.disabled = false;
        }
      });
    </script>
  `;
  return contentHtml;
};

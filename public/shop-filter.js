// public/shop-filter.js — One filter bar over both shop tables: this week's
// stock and the mundane counter (views/tabs/items.js). A match on the counter
// unfolds it. The filters survive a page reload (after a purchase, say).

'use strict';

(function () {
  const bar = document.getElementById('shop-filter');
  if (!bar) return;
  const STORAGE_KEY = 'shop-filter';
  const PAGE = 40; // counter rows shown while nothing is filtered
  const byId = id => document.getElementById(id);
  const inputs = { search: byId('shopFilterSearch'), category: byId('shopFilterCategory'), rarity: byId('shopFilterRarity'), price: byId('shopFilterPrice') };
  const weekly = byId('shop-weekly');
  const mundane = byId('shop-mundane');
  const counter = mundane && mundane.closest('details');
  const more = byId('shop-mundane-more');
  let showAll = false;
  let openedHere = false; // unfolded by a filter, not by the reader

  const rowsOf = table => (table ? [...table.tBodies[0].rows] : []);
  const isFiltering = () => Object.values(inputs).some(input => input.value.trim() !== '');

  // Hides the rows that don't match, and those past the limit. Returns the number of matches.
  function apply(table, limit) {
    const words = inputs.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const maxCp = inputs.price.value === '' ? Infinity : Math.round(Number(inputs.price.value) * 100);
    let matches = 0;
    rowsOf(table).forEach(row => {
      const { search, category, rarity, price } = row.dataset;
      const ok = words.every(word => search.includes(word))
        && (!inputs.category.value || category === inputs.category.value)
        && (!inputs.rarity.value || (inputs.rarity.value === 'none' ? !rarity : rarity === inputs.rarity.value))
        && Number(price) <= maxCp;
      if (ok) matches += 1;
      row.hidden = !ok || matches > limit;
    });
    return matches;
  }

  function refresh() {
    const filtering = isFiltering();
    const total = rowsOf(weekly).length + rowsOf(mundane).length;
    const inStock = apply(weekly, Infinity);
    weekly.hidden = filtering && !inStock;
    byId('shop-weekly-none').hidden = !weekly.hidden;
    let onCounter = 0;
    if (mundane) {
      const limit = filtering || showAll ? Infinity : PAGE;
      onCounter = apply(mundane, limit);
      const all = rowsOf(mundane).length;
      byId('shop-mundane-count').textContent = filtering ? `${onCounter} of ${all} everyday items match` : `${all} everyday items`;
      more.hidden = onCounter <= limit;
      more.firstElementChild.textContent = `Show all ${all}`;
    }
    byId('shopFilterCount').textContent = filtering ? `${inStock + onCounter} of ${total} match` : `${total} items`;
    return onCounter;
  }

  // A change of filter also folds or unfolds the counter.
  function changed() {
    const onCounter = refresh();
    if (counter && isFiltering() && onCounter && !counter.open) {
      counter.open = true;
      openedHere = true;
    } else if (counter && openedHere && (!isFiltering() || !onCounter)) {
      counter.open = false;
      openedHere = false;
    }
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]))));
    } catch {
      // Storage can be unavailable (private windows); filters then just reset.
    }
  }

  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}') || {};
    Object.entries(inputs).forEach(([key, input]) => {
      input.value = saved[key] || '';
      if (input.selectedIndex === -1) input.value = ''; // a category no longer in the shop
    });
  } catch {
    // Ignore unreadable saved filters.
  }

  Object.values(inputs).forEach(input => input.addEventListener('input', changed));
  byId('shopFilterClear').addEventListener('click', () => {
    Object.values(inputs).forEach(input => { input.value = ''; });
    changed();
    inputs.search.focus();
  });
  if (more) more.firstElementChild.addEventListener('click', () => { showAll = true; refresh(); });
  // Sorting a column (admin-ui.js) moves rows, so the first page changes.
  [weekly, mundane].forEach(table => { if (table) table.refreshFilter = refresh; });
  changed();
})();

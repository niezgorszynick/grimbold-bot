// public/character-items.js — The Equipment & Items card on the sheet: its two
// tabs (Equipment, Magic items) and the bar to search, filter and sort the one
// that is open. The lists themselves are character-inventory.js and
// character-magic-items.js: each gives its items to window.sheetItems.pick()
// when it draws, and gets back those to show, in order. The open tab and the
// order are remembered in this browser; filters are not, so nothing stays
// hidden by surprise.

(function () {
  const root = document.getElementById('cs_item_tabs');
  if (!root) return;

  const RARITIES = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact'];
  const byName = (a, b) => a.name.localeCompare(b.name);
  // Each tab: its panel, how to redraw it, and what its items can be picked by.
  const TABS = {
    inventory: {
      label: '🎒 Equipment', panel: 'cs_inventory', draw: () => window.drawCharacterInventory,
      type: item => (item.gear ? (item.gear.type === 'weapon' ? 'Weapons' : 'Armor & shields') : item.category || 'Other'),
      name: item => item.nickname || item.name,
      text: item => [item.name, item.nickname, item.category, item.description,
        ...item.bonuses.map(bonus => bonus.text), ...item.properties.map(property => property.name + ' ' + property.text), ...item.spells.map(spell => spell.name)],
      states: {
        worn: ['Worn or at hand', item => item.worn],
        stowed: ['Worn gear put away', item => Boolean(item.gear) && !item.worn],
        special: ['Does something special', item => Boolean(item.bonuses.length || item.properties.length || item.spells.length || item.charges)],
        custom: ['Custom items', item => item.source === 'custom'],
        sellable: ['Can be sold', item => Boolean(item.sale && item.sale.unitCp > 0)]
      }
    },
    magic: {
      label: '✨ Magic items', panel: 'cs_magic_items', draw: () => window.drawCharacterMagicItems,
      type: item => item.kind || 'Other',
      name: item => item.name,
      text: item => [item.name, item.realName, item.rulesName, item.kind, item.baseItem, item.rarity, item.description, ...item.statLines],
      states: {
        worn: ['Worn or held', item => item.equipped && !item.consumable],
        stowed: ['Put away', item => !item.equipped && !item.consumable],
        attuned: ['Attuned', item => item.attuned],
        unattuned: ['Needs attunement', item => item.attunement.required && !item.attuned],
        consumable: ['Consumables', item => item.consumable],
        charges: ['Has charges', item => Boolean(item.charges || item.stats.charges)],
        sellable: ['Can be sold', item => Boolean(item.sale && item.sale.unitCp > 0)],
        custom: ['Custom items', item => Boolean(item.custom)]
      }
    }
  };
  const SORTS = {
    added: ['As added', null],
    name: ['Name', byName],
    type: ['Type', (a, b) => a.type.localeCompare(b.type) || byName(a, b)],
    quantity: ['Quantity', (a, b) => (b.item.quantity || 1) - (a.item.quantity || 1) || byName(a, b)],
    rarity: ['Rarity', (a, b) => RARITIES.indexOf(b.item.rarity) - RARITIES.indexOf(a.item.rarity) || byName(a, b)]
  };
  const sortsOf = key => Object.keys(SORTS).filter(sort => sort !== 'rarity' || key === 'magic');

  const remembered = (key, allowed, fallback) => {
    try { const value = localStorage.getItem('grimbold.items.' + key); return allowed.includes(value) ? value : fallback; } catch { return fallback; }
  };
  const remember = (key, value) => { try { localStorage.setItem('grimbold.items.' + key, value); } catch { /* private window */ } };

  let current = remembered('tab', Object.keys(TABS), 'inventory');
  let words = [];
  const filters = {};
  for (const key of Object.keys(TABS)) filters[key] = { type: '', state: '', sort: remembered('sort.' + key, sortsOf(key), 'added') };
  // What each tab last drew: { all, shown, types }.
  const drawn = {};

  function pick(key, items) {
    const tab = TABS[key];
    const filter = filters[key];
    const rows = items.map(item => ({ item, name: tab.name(item), type: tab.type(item) }));
    const types = [...new Set(rows.map(row => row.type))].sort((a, b) => a.localeCompare(b));
    // The last item of a type is gone: its filter goes too.
    if (filter.type && !types.includes(filter.type)) filter.type = '';
    const shown = rows.filter(row => {
      if (filter.type && row.type !== filter.type) return false;
      if (filter.state && !tab.states[filter.state][1](row.item)) return false;
      if (!words.length) return true;
      const text = tab.text(row.item).filter(Boolean).join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    });
    const compare = SORTS[filter.sort][1];
    if (compare) shown.sort(compare);
    drawn[key] = { all: rows.length, shown: shown.length, types };
    refreshBar();
    return shown.map(row => row.item);
  }

  // ─── The tabs and the bar (kept in place, so typing isn't interrupted) ─────
  const make = (tag, props, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const tabButtons = {};
  const tabList = make('div', { className: 'item-tabs' });
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Items');
  for (const key of Object.keys(TABS)) {
    const tabButton = make('button', { type: 'button', className: 'item-tab', id: 'cs_item_tab_' + key, onclick: () => open(key) });
    tabButton.setAttribute('role', 'tab');
    tabButton.setAttribute('aria-controls', TABS[key].panel);
    tabButton.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const other = Object.keys(TABS).find(name => name !== key);
      open(other);
      tabButtons[other].focus();
    });
    const panel = document.getElementById(TABS[key].panel);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tabButton.id);
    tabButtons[key] = tabButton;
    tabList.append(tabButton);
  }

  const labelled = (node, label) => { node.setAttribute('aria-label', label); return node; };
  const search = labelled(make('input', { type: 'search', placeholder: 'Search items…' }), 'Search items');
  const type = labelled(make('select', {}), 'Type');
  const state = labelled(make('select', {}), 'Show');
  const sort = labelled(make('select', {}), 'Sort by');
  const clear = make('button', { type: 'button', className: 'btn btn-small btn-secondary', textContent: 'Clear' });
  const count = make('span', { className: 'muted small' });
  count.setAttribute('role', 'status');
  const bar = make('div', { className: 'item-filters' }, [search, type, state, sort, clear, count]);
  root.append(tabList, bar);

  const redraw = key => { const draw = TABS[key].draw(); if (draw) draw(); };
  search.addEventListener('input', () => {
    words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    Object.keys(TABS).forEach(redraw);
  });
  type.addEventListener('change', () => { filters[current].type = type.value; redraw(current); });
  state.addEventListener('change', () => { filters[current].state = state.value; redraw(current); });
  sort.addEventListener('change', () => { filters[current].sort = sort.value; remember('sort.' + current, sort.value); redraw(current); });
  clear.addEventListener('click', () => {
    search.value = '';
    words = [];
    Object.values(filters).forEach(filter => { filter.type = ''; filter.state = ''; });
    Object.keys(TABS).forEach(redraw);
  });

  function fill(select, pairs, value) {
    // Only when they differ, so an open list isn't closed by a redraw.
    const wanted = pairs.map(pair => pair.join('|')).join('\n');
    if (select.dataset.options !== wanted) {
      select.replaceChildren(...pairs.map(([key, text]) => new Option(text, key)));
      select.dataset.options = wanted;
    }
    select.value = value;
  }

  function refreshBar() {
    for (const [key, tab] of Object.entries(TABS)) {
      const numbers = drawn[key];
      // "2 of 14": a search also says what the other tab has.
      tabButtons[key].textContent = tab.label + (numbers ? ' (' + (numbers.shown === numbers.all ? numbers.all : numbers.shown + ' of ' + numbers.all) + ')' : '');
      tabButtons[key].setAttribute('aria-selected', String(key === current));
      tabButtons[key].tabIndex = key === current ? 0 : -1;
    }
    const numbers = drawn[current] || { all: 0, shown: 0, types: [] };
    const filter = filters[current];
    fill(type, [['', 'All types'], ...numbers.types.map(name => [name, name])], filter.type);
    fill(state, [['', 'All items'], ...Object.entries(TABS[current].states).map(([key, [label]]) => [key, label])], filter.state);
    fill(sort, sortsOf(current).map(key => [key, 'Sort: ' + SORTS[key][0]]), filter.sort);
    const active = Boolean(words.length || filter.type || filter.state);
    clear.hidden = !active;
    count.textContent = active ? 'Showing ' + numbers.shown + ' of ' + numbers.all : '';
    // Nothing to sort through yet (but never take away a search in progress).
    bar.hidden = !search.value && Object.values(drawn).every(entry => entry.all === 0);
  }

  function open(key) {
    current = key;
    remember('tab', key);
    for (const [name, tab] of Object.entries(TABS)) document.getElementById(tab.panel).hidden = name !== key;
    refreshBar();
  }

  window.sheetItems = { pick };
  open(current);
})();

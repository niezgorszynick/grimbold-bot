// public/admin-ui.js — Shared admin panel behaviour (sortable tables and other
// page-wide helpers), loaded at the end of every panel page.

document.addEventListener('DOMContentLoaded', () => {
  const searchInput = document.getElementById('character-search');
  const groups = document.querySelectorAll('.player-group');
  const badgesContainer = document.getElementById('selected-badges-container');
  const countDisplay = document.getElementById('selected-count');
  const characterCheckboxes = document.querySelectorAll('.char-checkbox');

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      const query = searchInput.value.toLowerCase().trim();
      groups.forEach(group => {
        let hasVisibleCharacter = false;
        group.querySelectorAll('.char-item').forEach(item => {
          const matches = item.dataset.name.includes(query) || item.dataset.player.includes(query);
          item.style.display = matches ? '' : 'none';
          if (matches) hasVisibleCharacter = true;
        });
        group.style.display = hasVisibleCharacter ? '' : 'none';
      });
    });
  }

  function updateSelectedBadges() {
    const checked = document.querySelectorAll('.char-checkbox:checked');
    if (countDisplay) countDisplay.textContent = checked.length + ' chosen';
    if (!badgesContainer) return;

    badgesContainer.replaceChildren();
    const partyLabel = document.createElement('span');
    partyLabel.style.cssText = 'color: #b5bac1; font-size: 14px;';
    partyLabel.textContent = 'Party:';
    badgesContainer.appendChild(partyLabel);

    if (checked.length === 0) {
      const noneLabel = document.createElement('span');
      noneLabel.style.cssText = 'color: #b5bac1; font-size: 14px; font-style: italic;';
      noneLabel.textContent = 'None';
      badgesContainer.appendChild(noneLabel);
      return;
    }

    checked.forEach(checkbox => {
      const item = checkbox.closest('.char-item');
      const name = item.querySelector('strong').textContent;
      const badge = document.createElement('span');
      badge.className = 'party-badge';
      badge.appendChild(document.createTextNode(name));

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.setAttribute('aria-label', 'Remove ' + name);
      removeButton.textContent = '×';
      removeButton.addEventListener('click', () => {
        checkbox.checked = false;
        updateSelectedBadges();
      });
      badge.appendChild(removeButton);
      badgesContainer.appendChild(badge);
    });
  }

  characterCheckboxes.forEach(checkbox => {
    checkbox.addEventListener('change', updateSelectedBadges);
  });
  updateSelectedBadges();

  document.querySelectorAll('th.sortable').forEach(header => {
    // A real button inside, so the keyboard can sort too.
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sort-button';
    button.append(...header.childNodes);
    header.append(button);
    header.addEventListener('click', () => {
      const table = header.closest('table');
      const tbody = table.querySelector('tbody');
      const rows = Array.from(tbody.querySelectorAll('tr'));
      const index = Array.from(header.parentNode.children).indexOf(header);
      const isAscending = !header.classList.contains('sort-asc');

      header.parentNode.querySelectorAll('th').forEach(th => {
        th.classList.remove('sort-asc', 'sort-desc');
        th.removeAttribute('aria-sort');
      });
      header.setAttribute('aria-sort', isAscending ? 'ascending' : 'descending');
      header.classList.add(isAscending ? 'sort-asc' : 'sort-desc');

      rows.sort((rowA, rowB) => {
        const cellA = rowA.children[index];
        const cellB = rowB.children[index];
        if (!cellA || !cellB) return 0;

        const rawA = cellA.hasAttribute('data-sort') ? cellA.getAttribute('data-sort') : cellA.innerText.trim();
        const rawB = cellB.hasAttribute('data-sort') ? cellB.getAttribute('data-sort') : cellB.innerText.trim();

        const numA = Number(rawA);
        const numB = Number(rawB);

        if (!isNaN(numA) && !isNaN(numB)) {
          return isAscending ? numA - numB : numB - numA;
        }

        return isAscending 
          ? rawA.localeCompare(rawB, undefined, { numeric: true, sensitivity: 'base' })
          : rawB.localeCompare(rawA, undefined, { numeric: true, sensitivity: 'base' });
      });

      rows.forEach(row => tbody.appendChild(row));
      if (table.refreshFilter) table.refreshFilter();
    });
  });

  document.querySelectorAll('table[data-filter]').forEach(setupTableFilter);
});

// ─── Windows ─────────────────────────────────────────────────────────────────
// Forms open in a <dialog class="panel-dialog"> from a button with
// data-open-dialog="its id"; data-close-dialog closes it. Closing asks first
// if something was typed. data-start-open: the page came for this form.
// data-close-href: where Close goes when the page was loaded for the form.
document.addEventListener('DOMContentLoaded', () => {
  const changed = new WeakSet();
  const mayClose = dialog => !changed.has(dialog) || window.confirm('Close without saving your changes?');
  const close = dialog => {
    if (!mayClose(dialog)) return;
    if (changed.has(dialog)) dialog.querySelectorAll('form').forEach(form => form.reset());
    dialog.close();
    if (dialog.dataset.closeHref) window.location.href = dialog.dataset.closeHref;
  };
  document.addEventListener('click', event => {
    const opener = event.target.closest('[data-open-dialog]');
    if (opener) document.getElementById(opener.dataset.openDialog).showModal();
    const closer = event.target.closest('[data-close-dialog]');
    if (closer) close(closer.closest('dialog'));
  });
  document.querySelectorAll('dialog[data-panel]').forEach(dialog => {
    dialog.addEventListener('input', event => { if (event.target.type !== 'search') changed.add(dialog); });
    dialog.addEventListener('submit', event => { if (!event.defaultPrevented) changed.delete(dialog); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(dialog); });
    dialog.addEventListener('close', () => changed.delete(dialog));
    if (dialog.hasAttribute('data-start-open')) dialog.showModal();
  });

  // The older windows (.shop-modal): Tab stays inside, and closing goes back
  // to the button that opened them.
  document.querySelectorAll('.shop-modal').forEach(modal => {
    let opener = null;
    const inside = () => [...modal.querySelectorAll('a[href], button, input, select, textarea')].filter(node => !node.disabled && node.type !== 'hidden' && node.checkVisibility());
    new MutationObserver(() => {
      if (modal.hidden) {
        if (opener && document.contains(opener)) opener.focus();
        opener = null;
        return;
      }
      if (!modal.contains(document.activeElement)) {
        opener = document.activeElement;
        if (inside()[0]) inside()[0].focus();
      }
    }).observe(modal, { attributes: true, attributeFilter: ['hidden'] });
    modal.addEventListener('keydown', event => {
      if (event.key === 'Escape') { modal.hidden = true; return; }
      if (event.key !== 'Tab') return;
      const nodes = inside();
      const edge = event.shiftKey ? nodes[0] : nodes[nodes.length - 1];
      if (document.activeElement !== edge) return;
      event.preventDefault();
      nodes[event.shiftKey ? nodes.length - 1 : 0].focus();
    });
  });
});

// Filter bar for long tables: <table id="…" data-filter="category,tier"
// data-filter-level data-page-size="50">. Rows carry data-search (lower-case
// text to search), one data-<field> per filter and data-level. Shows the first
// page of matches with "Show more"; the filters survive a page reload.
function setupTableFilter(table) {
  const tbody = table.querySelector('tbody');
  const fields = table.dataset.filter.split(',').map(field => field.trim()).filter(Boolean);
  const pageSize = Number(table.dataset.pageSize) || 50;
  const storageKey = 'table-filter:' + (table.id || location.pathname);
  const rows = () => Array.from(tbody.querySelectorAll('tr'));
  let limit = pageSize;

  const make = (tag, props) => Object.assign(document.createElement(tag), props || {});
  const bar = make('div', { className: 'table-filter' });
  const search = make('input', { type: 'search', placeholder: table.dataset.searchPlaceholder || 'Search name, category or description…' });
  const noun = table.dataset.itemLabel || 'items';
  search.setAttribute('aria-label', 'Search the table');
  bar.appendChild(search);

  const selects = {};
  // data-filter-labels: what each filter says when nothing is chosen, if not "All …s".
  const labels = (table.dataset.filterLabels || '').split(',');
  fields.forEach((field, index) => {
    const values = [...new Set(rows().map(row => row.dataset[field]).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const select = make('select');
    select.setAttribute('aria-label', 'Filter by ' + field);
    const plural = field.endsWith('y') ? field.slice(0, -1) + 'ies' : field.endsWith('s') ? field + 'es' : field + 's';
    select.add(new Option(labels[index] || 'All ' + plural, ''));
    values.forEach(value => select.add(new Option(value, value)));
    selects[field] = select;
    bar.appendChild(select);
  });

  let level = null;
  if (table.hasAttribute('data-filter-level')) {
    level = make('input', { type: 'number', min: '1', max: '20', placeholder: 'Any' });
    level.setAttribute('aria-label', 'Up to level');
    const label = make('label', { className: 'table-filter-level', textContent: 'Up to level ' });
    label.appendChild(level);
    bar.appendChild(label);
  }

  const reset = make('button', { type: 'button', className: 'btn btn-small btn-secondary', textContent: 'Clear' });
  const count = make('span', { className: 'muted small table-filter-count' });
  bar.append(reset, count);
  table.parentNode.insertBefore(bar, table);

  const more = make('div', { className: 'table-filter-more' });
  const showMore = make('button', { type: 'button', className: 'btn btn-small' });
  const showAll = make('button', { type: 'button', className: 'btn btn-small btn-secondary', textContent: 'Show all' });
  more.append(showMore, showAll);
  table.parentNode.insertBefore(more, table.nextSibling);

  function save() {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({
        search: search.value,
        level: level ? level.value : '',
        selects: Object.fromEntries(Object.entries(selects).map(([field, select]) => [field, select.value]))
      }));
    } catch {
      // Storage can be unavailable (private windows); filters then just reset.
    }
  }

  function restore() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (!saved) return;
      search.value = saved.search || '';
      if (level) level.value = saved.level || '';
      Object.entries(saved.selects || {}).forEach(([field, value]) => {
        if (selects[field] && [...selects[field].options].some(option => option.value === value)) selects[field].value = value;
      });
    } catch {
      // Ignore unreadable saved filters.
    }
  }

  function refresh() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const maxLevel = level && level.value !== '' ? Number(level.value) : null;
    let matches = 0;
    rows().forEach(row => {
      const text = row.dataset.search || row.textContent.toLowerCase();
      const ok = words.every(word => text.includes(word)) &&
        Object.entries(selects).every(([field, select]) => !select.value || row.dataset[field] === select.value) &&
        (maxLevel === null || Number(row.dataset.level) <= maxLevel);
      if (ok) matches += 1;
      row.hidden = !ok || matches > limit;
    });
    const total = rows().length;
    const shown = Math.min(matches, limit);
    count.textContent = matches === total
      ? (shown < total ? 'Showing ' + shown + ' of ' + total : total + ' ' + noun)
      : matches + ' of ' + total + ' match' + (shown < matches ? ' · showing ' + shown : '');
    more.hidden = matches <= limit;
    showMore.textContent = 'Show ' + Math.min(pageSize, matches - limit) + ' more';
  }

  const changed = () => { limit = pageSize; save(); refresh(); };
  search.addEventListener('input', changed);
  Object.values(selects).forEach(select => select.addEventListener('change', changed));
  if (level) level.addEventListener('input', changed);
  reset.addEventListener('click', () => {
    search.value = '';
    if (level) level.value = '';
    Object.values(selects).forEach(select => { select.value = ''; });
    changed();
    search.focus();
  });
  showMore.addEventListener('click', () => { limit += pageSize; refresh(); });
  showAll.addEventListener('click', () => { limit = Infinity; refresh(); });

  table.refreshFilter = refresh;
  restore();
  refresh();
}

// ─── Tables on phones ────────────────────────────────────────────────────────
// Below 700px wide, data tables show each row as a card: every cell gets its
// column's heading (data-label), which the CSS puts in front of the value
// (admin.css "Tables on phones"). Small grids that fit keep their table look:
// fewer than 4 columns, or a class in KEEP_TABLE. Tables drawn later by the
// sheet's scripts are labelled when they appear.
(function () {
  const KEEP_TABLE = ['sheet-attacks', 'statblock-abilities', 'beast-abilities', 'rules-table', 'level-table', 'subclass-table', 'keep-table'];

  function headings(table) {
    const row = (table.tHead && table.tHead.rows[table.tHead.rows.length - 1])
      || [...table.rows].find(tr => tr.cells.length && [...tr.cells].every(cell => cell.tagName === 'TH'));
    if (!row) return null;
    const labels = [];
    for (const cell of row.cells) {
      const text = cell.textContent.replace(/[⇅▲▼]/g, '').replace(/\s+/g, ' ').trim();
      for (let i = 0; i < (cell.colSpan || 1); i += 1) labels.push(text);
    }
    return { row, labels };
  }

  function label(table) {
    if (KEEP_TABLE.some(name => table.classList.contains(name))) return;
    const head = headings(table);
    if (!head || head.labels.length < 4) return;
    table.classList.add('rt-cards');
    // The card's title: the name column ("Name", "Character", "Monster", ...), else the first.
    const TITLES = ['name', 'character', 'monster', 'item', 'title', 'adventure', 'npc', 'player'];
    const rank = text => { const word = (text.toLowerCase().match(/^[a-z]+/) || [''])[0]; const at = TITLES.indexOf(word); return at < 0 ? Infinity : at; };
    const best = Math.min(...head.labels.map(rank));
    const titleAt = best === Infinity ? 0 : head.labels.findIndex(text => rank(text) === best);
    for (const tr of table.rows) {
      if (tr === head.row || (table.tHead && table.tHead.contains(tr))) continue;
      let column = 0;
      for (const cell of tr.cells) {
        const text = head.labels[column] || '';
        if (cell.dataset.label !== text) cell.dataset.label = text;
        cell.classList.toggle('rt-title', column === titleAt);
        column += cell.colSpan || 1;
      }
    }
  }

  const labelAll = root => (root.querySelectorAll ? root.querySelectorAll('table') : []).forEach(label);
  const start = () => {
    labelAll(document);
    // Rows and tables added later (filters, the sheet, the adventure table).
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; labelAll(document); });
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

// public/npc-filter.js — Search, filters and sorting for the NPC cards
// (views/tabs/npcs.js). The choices survive a page reload (after saving an
// NPC, say). Only DMs get the availability, status and DM fields.

'use strict';

(function () {
  const bar = document.getElementById('npc-filter');
  const grid = document.querySelector('.npc-grid');
  if (!bar || !grid) return;
  const STORAGE_KEY = 'npc-filter';
  const inputs = Object.fromEntries([...bar.querySelectorAll('[data-npc-filter]')].map(input => [input.dataset.npcFilter, input]));
  const filters = Object.entries(inputs).filter(([key]) => key !== 'sort');
  const count = document.getElementById('npcFilterCount');
  const none = document.getElementById('npc-none');
  const cards = [...grid.querySelectorAll('.npc-card')];

  const byName = (a, b) => a.dataset.name.localeCompare(b.dataset.name, undefined, { sensitivity: 'base' });
  // Texts in alphabetical order, empty ones last.
  const byText = key => (a, b) => (!a.dataset[key] - !b.dataset[key]) || a.dataset[key].localeCompare(b.dataset[key], undefined, { sensitivity: 'base' });
  const highestFirst = key => (a, b) => Number(b.dataset[key]) - Number(a.dataset[key]);
  // Free to use, then not said, then reserved; the dead come last.
  const AVAILABILITY = { free: 0, unsaid: 1, reserved: 2 };
  const availability = card => (card.dataset.status === 'dead' ? 3 : AVAILABILITY[card.dataset.plans]);
  const SORTS = {
    name: byName,
    'name-desc': (a, b) => byName(b, a),
    availability: (a, b) => availability(a) - availability(b),
    role: byText('role'),
    owner: byText('owner'),
    seen: highestFirst('seen'),
    appearances: highestFirst('appearances'),
    newest: highestFirst('id')
  };

  function matches(card, key, value) {
    if (!value) return true;
    if (key === 'search') return value.toLowerCase().split(/\s+/).every(word => card.dataset.search.includes(word));
    if (key === 'adventure') return card.dataset.adventures.split(' ').includes(value);
    if (key === 'owner') return card.dataset.ownerId === value;
    return card.dataset[key] === value;
  }

  function refresh() {
    const active = filters.map(([key, input]) => [key, input.value.trim()]);
    let shown = 0;
    cards.forEach(card => {
      card.hidden = !active.every(([key, value]) => matches(card, key, value));
      if (!card.hidden) shown += 1;
    });
    const compare = SORTS[inputs.sort.value] || byName;
    grid.append(...[...cards].sort((a, b) => compare(a, b) || byName(a, b)));
    none.hidden = shown > 0;
    count.textContent = active.some(([, value]) => value) ? `${shown} of ${cards.length} match` : `${cards.length} NPCs`;
  }

  function changed() {
    refresh();
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]))));
    } catch {
      // Storage can be unavailable (private windows); the choices then just reset.
    }
  }

  function clearFilters() {
    filters.forEach(([, input]) => { input.value = ''; });
    changed();
  }

  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}') || {};
    Object.entries(inputs).forEach(([key, input]) => {
      if (saved[key]) input.value = saved[key];
      if (input.selectedIndex === -1) input.selectedIndex = 0; // an adventure or DM no longer listed
    });
  } catch {
    // Ignore unreadable saved choices.
  }

  Object.values(inputs).forEach(input => input.addEventListener('input', changed));
  document.getElementById('npcFilterClear').addEventListener('click', () => { clearFilters(); inputs.search.focus(); });
  refresh();

  // A link to one NPC (#npc-12) shows them even if a saved filter would not.
  const target = cards.find(card => `#${card.id}` === window.location.hash);
  if (target) {
    if (target.hidden) clearFilters();
    target.scrollIntoView();
  }
})();

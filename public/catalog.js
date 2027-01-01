// public/catalog.js — The Master Catalog's window to add or edit an item
// (views/tabs/catalog.js), saved through /api/catalog, bonuses included. The
// rest of what an item does on a sheet (weapon stats, properties, spells) has
// the sheet's own editors (character-inventory.js), which need the item to exist: they and "Give to a character" show once it is saved.

'use strict';

(function () {
  const page = document.getElementById('catalog-page');
  const dialog = document.getElementById('catalog-dialog');
  if (!page || !dialog) return;
  const byId = id => document.getElementById(id);
  const form = byId('catalog-form');
  const fields = form.elements;
  const table = byId('master-catalog');
  const more = byId('catalog-more');
  const saveStay = byId('catalog-save-stay');
  const RARITY_PRICE_GP = { Common: 100, Uncommon: 400, Rare: 4000, 'Very Rare': 40000, Legendary: 200000 };
  const HALF_PRICE = ['Potions & Oils', 'Scrolls'];
  const NAME_HINT = 'Type an official magic item to fill in the rest, or make up your own.';

  let current = null; // the saved item being edited, or null for a new one
  let dirty = false;
  let priceTyped = false;
  let supplyChosen = false;
  let suggestions = 0; // numbers the lookups, so a late answer is ignored

  async function api(path, body) {
    const response = await fetch('/api/catalog' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Something went wrong. Try again.');
    return result;
  }

  function say(node, text, isError = false) {
    node.textContent = text;
    node.classList.toggle('is-error', isError);
  }
  const message = (text, isError) => say(byId('catalog-message'), text, isError);

  // ─── The form ─────────────────────────────────────────────────────────────

  const coinText = cp => [[Math.floor(cp / 100), 'gp'], [Math.floor((cp % 100) / 10), 'sp'], [cp % 10, 'cp']]
    .filter(([amount]) => amount).map(([amount, coin]) => amount.toLocaleString('en-US') + ' ' + coin).join(' ');
  function setPrice(cp) {
    fields.gp.value = Math.floor(cp / 100) || '';
    fields.sp.value = Math.floor((cp % 100) / 10) || '';
    fields.cp.value = cp % 10 || '';
  }
  const priceCp = () => (Number(fields.gp.value) || 0) * 100 + (Number(fields.sp.value) || 0) * 10 + (Number(fields.cp.value) || 0);
  function usualPriceCp() {
    const gp = RARITY_PRICE_GP[fields.rarity.value];
    return gp ? gp * 100 * (HALF_PRICE.includes(fields.category.value) ? 0.5 : 1) : 0;
  }

  // Sets a select to a value that may not be on its list (an old category).
  function choose(select, value) {
    select.querySelectorAll('[data-old]').forEach(option => option.remove());
    if (value && ![...select.options].some(option => option.value === value)) {
      const option = new Option(value + ' (old category)', value);
      option.dataset.old = '';
      select.add(option);
    }
    select.value = value;
  }

  // Shows what the chosen answers ask for.
  function refresh() {
    byId('catalog-stock').hidden = fields.supply.value !== 'limited';
    byId('catalog-classes').hidden = fields.attunement.value !== 'classes';
    const usual = usualPriceCp();
    const button = byId('catalog-usual-price');
    button.hidden = !usual || usual === priceCp();
    button.textContent = 'Use the usual ' + coinText(usual);
    // Very Rare and Legendary items never go on the shelf.
    const offShelf = ['Very Rare', 'Legendary'].includes(fields.rarity.value);
    fields.supply.forEach(radio => { radio.disabled = offShelf && ['always', 'limited', 'random'].includes(radio.value); });
  }

  // ─── Bonuses: a row each, saved with the form ─────────────────────────────

  const BONUS_HINT = 'What it gives while worn or held: +1 AC, +2 to History checks, +1d4 to healing spells… Ones already on a sheet stay as they are.';
  const bonusTargets = JSON.parse(byId('catalog-bonuses').dataset.targets);
  let bonusRows = [];
  let official = false; // the rules know this item: no bonuses of its own

  function addBonusRow(start) {
    const fields = window.itemBonusFields(bonusTargets, start);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-small btn-secondary';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove this bonus');
    remove.addEventListener('click', () => {
      bonusRows = bonusRows.filter(row => row !== fields);
      fields.element.remove();
      dirty = true;
      byId('catalog-bonus-add').focus();
    });
    fields.element.append(remove);
    bonusRows.push(fields);
    byId('catalog-bonus-rows').append(fields.element);
    return fields;
  }
  function setBonuses(list) {
    bonusRows = [];
    byId('catalog-bonus-rows').replaceChildren();
    list.forEach(addBonusRow);
  }
  function setOfficial(value) {
    official = value;
    byId('catalog-attunement-field').hidden = value;
    byId('catalog-bonus-rows').hidden = value;
    byId('catalog-bonus-add').hidden = value;
    byId('catalog-uses').hidden = value || Boolean(current);
    byId('catalog-bonuses-hint').textContent = value ? 'This is an official item with its own effects. To give it bonuses, use a name of its own, like "Mira\'s Cloak".' : BONUS_HINT;
  }
  byId('catalog-bonus-add').addEventListener('click', () => {
    addBonusRow().element.querySelector('select').focus();
    dirty = true;
  });

  // ─── Limited uses: for a new item; a saved one has the properties editor ───

  const hasUses = byId('catalog-has-uses');
  let useFields = null;
  function resetUses(item) {
    hasUses.checked = false;
    useFields = window.itemUseFields();
    useFields.element.hidden = true;
    byId('catalog-use-fields').replaceChildren(useFields.element);
    byId('catalog-uses').hidden = Boolean(item);
  }
  hasUses.addEventListener('change', () => { useFields.element.hidden = !hasUses.checked; });

  const defaultSupply = rarity => (!rarity ? 'always' : ['Common', 'Uncommon'].includes(rarity) ? 'random' : 'adventure');

  function fill(item) {
    current = item;
    form.reset();
    byId('catalog-dialog-title').textContent = item ? 'Edit ' + item.name : 'Add an item';
    fields.name.value = item ? item.name : '';
    choose(fields.category, item ? item.category : '');
    fields.rarity.value = item ? item.rarity || '' : '';
    fields.supply.value = item ? item.supply : 'always';
    fields.min_stock.value = item ? item.min_stock : 1;
    fields.max_stock.value = item ? item.max_stock : 3;
    setPrice(item ? item.base_price_cp : 0);
    const attunement = item ? item.attunement : '';
    fields.attunement.value = !attunement || attunement === 'any' ? attunement : 'classes';
    form.querySelectorAll('input[name=classes]').forEach(box => { box.checked = attunement.split(', ').includes(box.value); });
    fields.description.value = item ? item.description : '';
    byId('catalog-delete').hidden = !item;
    byId('catalog-save').textContent = item ? 'Save and close' : 'Add to the catalog';
    saveStay.hidden = Boolean(item);
    setBonuses(item ? item.bonuses : []);
    resetUses(item);
    setOfficial(Boolean(item && item.known));
    byId('catalog-name-hint').textContent = item ? '' : NAME_HINT;
    priceTyped = supplyChosen = Boolean(item);
    dirty = false;
    message('');
    refresh();
    showMore();
  }

  // The stats editors and "Give" for a saved item.
  function showMore() {
    more.hidden = !current;
    const stats = byId('catalog-stats');
    stats.replaceChildren();
    if (byId('catalog-give-message')) say(byId('catalog-give-message'), '');
    if (!current) return;
    if (current.known) {
      const text = document.createElement('p');
      text.className = 'panel-hint';
      text.textContent = 'The rules already know ' + current.name + ', so it works on the sheet by itself. A homebrew version needs a name of its own.';
      stats.append(text);
      return;
    }
    const hint = document.createElement('p');
    hint.className = 'panel-hint';
    hint.textContent = 'Each part has its own button and saves at once. Ones already on a sheet stay as they are.';
    const root = document.createElement('div');
    root.id = 'catalog_item_stats';
    root.dataset.catalogId = current.id;
    root.textContent = 'Loading…';
    // The editors attach themselves to that element when their script runs.
    const script = document.createElement('script');
    script.src = '/admin/assets/character-inventory.js';
    stats.append(hint, root, script);
  }

  // An official magic item fills in what the DM hasn't.
  async function suggest() {
    const name = fields.name.value.trim();
    const hint = byId('catalog-name-hint');
    const number = suggestions += 1;
    if (!name || (current && name.toLowerCase() === current.name.toLowerCase())) { hint.textContent = current ? '' : NAME_HINT; setOfficial(Boolean(current && current.known)); return; }
    let found;
    try {
      found = await api('/suggest?name=' + encodeURIComponent(name));
    } catch {
      return;
    }
    if (number !== suggestions) return;
    setOfficial(Boolean(found.official));
    if (found.existing && !(current && current.id === found.existing)) {
      hint.replaceChildren('"' + name + '" is already in the catalog. ');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'link-button';
      open.textContent = 'Edit it instead';
      open.addEventListener('click', () => openItem(found.existing));
      hint.append(open);
      return;
    }
    if (!found.official) { hint.textContent = 'Your own item.'; return; }
    hint.textContent = 'Official magic item. ' + found.official.attunement + '.';
    if (current) return;
    fields.category.value = found.official.category;
    fields.rarity.value = found.official.rarity;
    if (!supplyChosen) fields.supply.value = found.official.supply;
    if (found.official.priceCp && !priceTyped) setPrice(found.official.priceCp);
    if (!fields.description.value.trim()) fields.description.value = found.official.description;
    refresh();
  }

  form.addEventListener('input', event => {
    dirty = true;
    if (['gp', 'sp', 'cp'].includes(event.target.name)) priceTyped = true;
    if (event.target.name === 'supply') supplyChosen = true;
    if (event.target.name === 'rarity' && !supplyChosen) fields.supply.value = defaultSupply(fields.rarity.value);
    if (['rarity', 'category'].includes(event.target.name) && !priceTyped) setPrice(usualPriceCp());
    refresh();
  });
  fields.name.addEventListener('change', suggest);
  byId('catalog-usual-price').addEventListener('click', () => { setPrice(usualPriceCp()); dirty = true; priceTyped = true; refresh(); });

  // ─── The list behind it ───────────────────────────────────────────────────

  // Puts a new or changed row in the list, where its name belongs.
  function placeRow(id, rowHtml) {
    const body = table.tBodies[0];
    const holder = document.createElement('tbody');
    holder.innerHTML = rowHtml;
    const row = holder.rows[0];
    const old = body.querySelector('tr[data-id="' + id + '"]');
    if (old) old.replaceWith(row);
    else body.insertBefore(row, [...body.rows].find(other => other.cells[0].dataset.sort.localeCompare(row.cells[0].dataset.sort, undefined, { sensitivity: 'base' }) > 0) || null);
    if (table.refreshFilter) table.refreshFilter();
    page.querySelector('h3').textContent = 'Master Catalog (' + body.rows.length + ' items)';
  }

  async function openItem(id) {
    try {
      const { item } = await api('/' + id);
      fill(item);
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      loadPeople();
    } catch (error) {
      say(byId('catalog-page-message'), error.message, true);
    }
  }

  let namesLoaded = false;
  async function loadNames() {
    if (namesLoaded) return;
    namesLoaded = true;
    try {
      const { names } = await api('/names');
      byId('catalog-names').replaceChildren(...names.map(name => new Option(name, name)));
    } catch {
      namesLoaded = false; // only suggestions; the form works without them
    }
  }

  async function loadPeople() {
    const select = byId('catalog-give-to');
    if (!select || select.options.length > 1) return;
    try {
      const { recipients } = await (await fetch('/api/gift-recipients')).json();
      recipients.forEach(person => select.add(new Option(person.name + ' (' + person.player + ')', person.id)));
    } catch {
      say(byId('catalog-give-message'), 'Could not load the characters.', true);
    }
  }

  byId('catalog-add').addEventListener('click', () => {
    fill(null);
    dialog.showModal();
    dialog.scrollTop = 0;
    fields.name.focus();
    loadNames();
  });
  table.addEventListener('click', event => {
    const button = event.target.closest('.catalog-edit');
    if (button) openItem(button.dataset.id);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const stay = Boolean(event.submitter && event.submitter.value === 'stay');
    const buttons = [byId('catalog-save'), saveStay];
    const attunement = fields.attunement.value;
    message('Saving…');
    buttons.forEach(button => { button.disabled = true; });
    try {
      const wasNew = !current;
      const { item, rowHtml } = await api(current ? '/' + current.id : '', {
        name: fields.name.value, category: fields.category.value, rarity: fields.rarity.value, supply: fields.supply.value,
        min_stock: fields.min_stock.value, max_stock: fields.max_stock.value,
        gp: fields.gp.value, sp: fields.sp.value, cp: fields.cp.value,
        attunement: attunement === 'classes' ? [...form.querySelectorAll('input[name=classes]:checked')].map(box => box.value) : attunement,
        description: fields.description.value,
        ...(official ? {} : { bonuses: bonusRows.map(row => row.value()), ...(!current && hasUses.checked ? { properties: [useFields.value()] } : {}) })
      });
      placeRow(item.id, rowHtml);
      say(byId('catalog-page-message'), wasNew ? item.name + ' is in the catalog.' : item.name + ': saved.');
      dirty = false;
      if (stay) {
        fill(item);
        message(item.name + ' is in the catalog. Add weapon stats, properties or spells below, or give it to a character.');
        loadPeople();
        more.scrollIntoView({ block: 'start' });
      } else {
        dialog.close();
      }
    } catch (error) {
      message(error.message, true);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  });

  byId('catalog-delete').addEventListener('click', async () => {
    if (!current || !window.confirm('Delete ' + current.name + ' from the catalog and the shop for good? Ones already on a sheet stay.')) return;
    try {
      const { id, name } = current;
      await api('/' + id + '/delete', {});
      table.tBodies[0].querySelector('tr[data-id="' + id + '"]').remove();
      if (table.refreshFilter) table.refreshFilter();
      say(byId('catalog-page-message'), name + ' was deleted.');
      current = null;
      dirty = false;
      dialog.close();
    } catch (error) {
      message(error.message, true);
    }
  });

  if (byId('catalog-give')) {
    byId('catalog-give').addEventListener('click', async event => {
      const button = event.currentTarget;
      const status = byId('catalog-give-message');
      if (!byId('catalog-give-to').value) { say(status, 'Choose a character first.', true); return; }
      if (dirty) { say(status, 'Save your changes first, so the character gets the item as you see it.', true); return; }
      button.disabled = true;
      try {
        const result = await api('/' + current.id + '/give', { characterId: Number(byId('catalog-give-to').value), quantity: Number(byId('catalog-give-count').value) });
        say(status, result.message);
      } catch (error) {
        say(status, error.message, true);
      }
      button.disabled = false;
    });
  }

  // ─── Closing ──────────────────────────────────────────────────────────────

  const mayClose = () => !dirty || window.confirm('Close without saving your changes?');
  byId('catalog-close').addEventListener('click', () => { if (mayClose()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!mayClose()) event.preventDefault(); });
  dialog.addEventListener('close', async () => {
    dirty = false;
    if (!current) return;
    const id = current.id;
    byId('catalog-stats').replaceChildren();
    // The stats may have changed: the row's ⚙️.
    try {
      const { rowHtml } = await api('/' + id);
      placeRow(id, rowHtml);
    } catch {
      // Deleted in the meantime; the next page load shows it.
    }
    const button = table.querySelector('.catalog-edit[data-id="' + id + '"]');
    if (button) button.focus();
  });

  if (page.dataset.edit) openItem(page.dataset.edit);
})();

// public/character-inventory.js — The equipment list on the character sheet:
// items from the shop catalog or custom items, each with its description
// (click the name; hovering shows a preview). The server checks every change.
// On the Catalog tab (#catalog_item_stats) only the editors show, for what a
// catalog item does; the server gives it as a list of one item. The Magic items
// tab uses the same editors for an edited magic item (window.itemStatEditors).

(function () {
  const root = document.getElementById('cs_inventory') || document.getElementById('catalog_item_stats');
  if (!root) return;
  const characterId = Number(root.dataset.characterId);
  const catalogId = Number(root.dataset.catalogId) || null;
  const endpoint = catalogId ? '/api/catalog/' + catalogId + '/mechanics' : '/api/characters/' + characterId + '/inventory';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else if (key === 'onclick') node.addEventListener('click', value);
      else node.setAttribute(key, value === true ? '' : value);
    });
    [].concat(children || []).forEach(child => {
      if (child === null || child === undefined || child === false) return;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return node;
  }
  const button = (text, onclick, className = 'btn btn-small', extra = {}) => el('button', Object.assign({ type: 'button', className, text, onclick }, extra));

  // Paragraphs with **bold** and *italic*.
  // Paragraphs, **bold**, *italic*, bullets and tables (public/rules-text.js).
  function renderText(text) {
    if (window.renderRulesText) return window.renderRulesText(text);
    const wrap = el('div', { className: 'spell-text' });
    wrap.append(el('p', { text: String(text || '') }));
    return wrap;
  }
  const preview = text => {
    const plain = String(text || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    return plain.length > 240 ? plain.slice(0, 237) + '...' : plain;
  };

  let view = null;
  let catalog = null;
  let mode = null; // 'catalog' | 'custom' | null
  let query = '';
  let message = '';
  let isError = false;
  const open = new Set();
  // Custom items whose weapon stats are being added.
  const editingWeapons = new Set();
  const openResults = new Set();
  // The item whose gift form is open (its index|name).
  let giving = null;
  // The item being sold to Grimbold (its index|name).
  let selling = null;

  // 1234 cp → "12 gp 3 sp 4 cp".
  function coins(cp) {
    const total = Math.max(0, Math.round(Number(cp) || 0));
    const parts = [];
    if (total >= 100) parts.push(Math.floor(total / 100) + ' gp');
    if (total % 100 >= 10) parts.push(Math.floor((total % 100) / 10) + ' sp');
    if (total % 10) parts.push((total % 10) + ' cp');
    return parts.join(' ') || '0 cp';
  }

  // Selling some of a row to Grimbold: how many, his offer, then confirm.
  // onSell(quantity) and onCancel() let the Magic items tab use it too.
  function sellForm(item, { onSell, onCancel }) {
    const sale = item.sale;
    const label = item.nickname || item.name;
    const count = el('input', { type: 'number', min: '1', max: String(item.quantity), value: '1', className: 'inventory-qty', 'aria-label': 'How many ' + label + ' to sell' });
    const confirm = button('', null, 'btn btn-small btn-green');
    const update = () => {
      const n = Math.min(item.quantity, Math.max(1, Math.floor(Number(count.value) || 1)));
      confirm.textContent = 'Sell for ' + coins(sale.unitCp * n);
      return n;
    };
    count.addEventListener('input', update);
    confirm.addEventListener('click', () => onSell(update()));
    update();
    const rate = sale.fullValue
      ? 'Treasure keeps its full value.'
      : sale.dmPrice
      ? (sale.share ? 'That is ' + Math.round(sale.share * 100) + '% of its value.' : 'The DM set this price.')
      : 'That is ' + (Math.round(sale.share * 1000) / 10) + '% of the shop price' +
        (view.saleRoll === null || view.saleRoll === undefined
          ? '. No haggling roll this week: /roll in Discord first and a good roll gets up to 60%.'
          : ", from this week's roll of " + view.saleRoll + '.');
    return el('div', { className: 'gift-form sell-form' }, [
      el('p', { className: 'small mb-0', text: 'Grimbold offers ' + coins(sale.unitCp) + (item.quantity > 1 ? ' each' : '') + ' for ' + label + '. ' + rate }),
      el('div', { className: 'vitals-actions' }, [
        item.quantity > 1 ? el('label', { className: 'muted small' }, ['sell ', count, ' of ' + item.quantity]) : null,
        confirm,
        button('Cancel', onCancel, 'btn btn-small btn-secondary')
      ])
    ]);
  }

  // DMs: an item's value and what Grimbold pays for it (90% of the value when
  // left empty). save(body) posts { value, sell } or { clear: true }.
  function priceEditor(item, save) {
    const gp = cp => (cp ? String(cp / 100) : '');
    const price = item.dmPrice;
    const label = item.nickname || item.name;
    const field = (text, input) => el('label', { className: 'weapon-field' }, [el('span', { className: 'muted small', text }), input]);
    const value = el('input', { type: 'number', min: '0.01', step: '0.01', value: gp(price ? price.valueCp : item.suggestedValueCp), 'aria-label': 'Value of ' + label + ' in gp' });
    const sell = el('input', { type: 'number', min: '0.01', step: '0.01', value: gp(price && price.sellCp), 'aria-label': 'Sell price of ' + label + ' in gp' });
    const hint = () => {
      const worth = Math.round((Number(value.value) || 0) * 100);
      sell.placeholder = worth ? '90%: ' + Math.max(1, Math.round(worth * 0.9)) / 100 : '90% of the value';
    };
    value.addEventListener('input', hint);
    hint();
    return el('div', { className: 'item-price-editor' }, [
      el('p', { className: 'small mb-0' }, [el('strong', { text: '🪙 Price (DM)' }),
        price ? ' Grimbold pays ' + coins(price.sellCp || item.sale.unitCp || price.valueCp * 0.9) + ' for one.' : ' Not for sale yet. Save a value and the player can sell it to Grimbold.']),
      el('div', { className: 'weapon-fields' }, [field('Value (gp)', value), field('Grimbold pays (gp, optional)', sell)]),
      el('div', { className: 'vitals-actions' }, [
        button(price ? 'Save price' : 'Set price', () => {
          if (!value.value) { value.focus(); return; }
          save({ value: value.value, sell: sell.value });
        }, 'btn btn-small btn-green'),
        price ? button('Clear price', () => save({ clear: true }), 'btn btn-small btn-secondary') : null
      ])
    ]);
  }

  // Item bonuses can help the beast's attacks; only druids have the card.
  function refreshWildShape() {
    const card = document.getElementById('cs_wild_shape');
    if (card && !card.hidden && window.refreshCharacterWildShape) window.refreshCharacterWildShape();
  }

  function afterGift(result) {
    giving = null;
    if (window.refreshCharacterMagicItems) window.refreshCharacterMagicItems();
    if (window.refreshCharacterCombat) window.refreshCharacterCombat();
    refreshWildShape();
    load().then(() => { message = result.message; isError = false; render(); });
  }
  function giftButton(key, label) {
    if (!window.grimboldGiftForm) return null;
    return button('🎁', () => { giving = giving === key ? null : key; selling = null; render(); }, 'btn btn-small btn-secondary gift-button', { title: 'Give ' + label + ' to another character', 'aria-label': 'Give ' + label + ' as a gift' });
  }

  async function request(method, body) {
    const response = await fetch(endpoint, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update items.');
    return result;
  }

  async function act(body) {
    try {
      const result = await request('POST', body);
      view = result.inventory;
      message = result.message || '';
      isError = false;
      // A DM adding a magic item from the catalog puts it in Magic Items.
      if (body.action === 'add' && window.refreshCharacterMagicItems) window.refreshCharacterMagicItems();
      // Armor and weapons change Armor Class and the attack list.
      if (window.refreshCharacterCombat) window.refreshCharacterCombat();
      refreshWildShape();
      // Item bonuses change skill and save numbers (and initiative).
      if (window.applyItemBonuses) window.applyItemBonuses(view.itemBonuses);
      // Coins from Grimbold go into the purse.
      if (body.action === 'sell' && window.refreshCharacterPurse) window.refreshCharacterPurse();
      // Properties with uses, charges and spells' uses are on the Resources card;
      // a removed item takes its own away. Bonuses can change scores, spell DCs and defenses.
      if (['setProperties', 'setSpells', 'setBonuses', 'useBonuses', 'remove', 'sell', 'rename'].includes(body.action) && window.refreshCharacterVitals) window.refreshCharacterVitals();
      // An item's spells are on the Spells tab; its bonuses change spell DCs and attacks.
      if (['setSpells', 'setBonuses', 'useBonuses', 'remove', 'sell', 'rename'].includes(body.action) && window.refreshCharacterSpells) window.refreshCharacterSpells();
      return true;
    } catch (error) {
      message = error.message;
      isError = true;
      return false;
    } finally {
      render();
    }
  }

  // A nickname ("Ambassador") for the sheet only; the item keeps working as what it is.
  function nicknameField(current, save) {
    const input = el('input', { type: 'text', maxlength: '60', value: current || '', placeholder: 'Nickname, e.g. Ambassador', 'aria-label': 'Nickname' });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') save(input.value.trim()); });
    return el('div', { className: 'vitals-actions item-nickname' }, [
      input,
      button('Save name', () => save(input.value.trim())),
      current ? button('Clear', () => save(''), 'btn btn-small btn-secondary') : null
    ]);
  }

  // Whose list an item in the editors is on: this one, or the magic items'
  // (item.host: { act, render }, public/character-magic-items.js).
  const own = { act, render: () => render() };
  const hostOf = item => item.host || own;

  // Custom properties: what the item does, written out, and how often if it
  // has uses (those are on the Resources card too). Editing one fills the form.
  const editingProperty = new Map();

  // What a property rolls: an attack, a save DC (the character's own, worked
  // out from an ability or their spellcasting, or a fixed one), damage, healing.
  const FROM = [['spell', 'spellcasting'], ['str', 'STR'], ['dex', 'DEX'], ['con', 'CON'], ['int', 'INT'], ['wis', 'WIS'], ['cha', 'CHA']];
  function rollFields(start) {
    const roll = start || {};
    const select = (pairs, value, label) => {
      const node = el('select', { 'aria-label': label });
      pairs.forEach(([key, text]) => node.add(new Option(text, key)));
      node.value = value;
      return node;
    };
    const attackMode = select([['', 'No attack roll'], ['own', 'Attack: 🎲 PB + '], ['fixed', 'Attack: fixed +']], roll.attack ? roll.attack.mode : '', 'Attack roll');
    const attackFrom = select(FROM, roll.attack && roll.attack.from ? roll.attack.from : 'spell', 'Attack ability');
    const attackBonus = el('input', { type: 'number', min: '-5', max: '20', value: String(roll.attack && roll.attack.bonus !== undefined ? roll.attack.bonus : 5), className: 'inventory-qty', 'aria-label': 'Attack bonus' });
    const saveAbility = select([['', 'No saving throw']].concat(Object.entries(ABILITY_NAME).map(([key, name]) => [key, name + ' save'])), roll.save ? roll.save.ability : '', 'Saving throw');
    const saveMode = select([['own', 'DC 8 + PB + '], ['fixed', 'fixed DC']], roll.save ? roll.save.mode : 'own', 'Save DC');
    const saveFrom = select(FROM, roll.save && roll.save.from ? roll.save.from : 'spell', 'DC ability');
    const saveDc = el('input', { type: 'number', min: '5', max: '30', value: String(roll.save && roll.save.dc ? roll.save.dc : 13), className: 'inventory-qty', 'aria-label': 'Save DC' });
    const damageTypes = (view.weaponOptions && view.weaponOptions.damageTypes) || [];
    const damageRow = part => {
      const dice = el('input', { type: 'text', maxlength: '8', placeholder: '2d6', value: (part && part.dice) || '', className: 'inventory-qty', 'aria-label': 'Damage dice' });
      const type = select([['', 'Damage type']].concat(damageTypes.map(type => [type, type])), (part && part.type) || '', 'Damage type');
      const row = el('span', { className: 'vitals-actions' }, [dice, type]);
      row.value = () => ({ dice: dice.value.trim(), type: type.value });
      return row;
    };
    const damage = [0, 1, 2].map(index => damageRow((roll.damage || [])[index]));
    const healing = el('input', { type: 'text', maxlength: '8', placeholder: '2d4+2', value: roll.healing || '', className: 'inventory-qty', 'aria-label': 'Healing dice' });
    const sync = () => {
      attackFrom.hidden = attackMode.value !== 'own';
      attackBonus.hidden = attackMode.value !== 'fixed';
      saveMode.hidden = !saveAbility.value;
      saveFrom.hidden = !saveAbility.value || saveMode.value !== 'own';
      saveDc.hidden = !saveAbility.value || saveMode.value !== 'fixed';
      // Show one more empty damage row than filled ones.
      const filled = damage.filter(row => row.value().dice || row.value().type).length;
      damage.forEach((row, index) => { row.hidden = index > filled; });
    };
    const element = el('div', { className: 'item-roll-fields' }, [
      el('div', { className: 'vitals-actions' }, [attackMode, attackFrom, attackBonus]),
      el('div', { className: 'vitals-actions' }, [saveAbility, saveMode, saveFrom, saveDc]),
      el('div', { className: 'vitals-actions' }, [el('span', { className: 'muted small', text: 'Damage' }), ...damage]),
      el('div', { className: 'vitals-actions' }, [el('label', { className: 'muted small' }, ['Healing ', healing])])
    ]);
    element.addEventListener('change', sync);
    element.addEventListener('input', sync);
    sync();
    return {
      element,
      value: () => {
        const value = {
          attack: attackMode.value === 'own' ? { mode: 'own', from: attackFrom.value } : attackMode.value === 'fixed' ? { mode: 'fixed', bonus: Number(attackBonus.value) || 0 } : null,
          save: saveAbility.value ? (saveMode.value === 'fixed' ? { ability: saveAbility.value, mode: 'fixed', dc: Number(saveDc.value) } : { ability: saveAbility.value, mode: 'own', from: saveFrom.value }) : null,
          damage: damage.map(row => row.value()).filter(part => part.dice || part.type),
          healing: healing.value.trim() || null
        };
        return value.attack || value.save || value.damage.length || value.healing ? value : null;
      }
    };
  }

  // Roll buttons for a property's attack, damage and healing (db/dice.js itemProp:<id>:…).
  function propertyRollLinks(property) {
    if (!property.roll) return null;
    // In the catalog there is no character to roll with: just what it rolls.
    if (catalogId) {
      const { attack, save, damage, healing } = property.roll;
      const from = key => (key === 'spell' ? 'spellcasting' : key.toUpperCase());
      return el('p', { className: 'muted small', text: [
        attack ? 'Attack ' + (attack.mode === 'fixed' ? (attack.bonus >= 0 ? '+' : '') + attack.bonus : 'PB + ' + from(attack.from)) : '',
        save ? ABILITY_NAME[save.ability] + ' save, DC ' + (save.mode === 'fixed' ? save.dc : '8 + PB + ' + from(save.from)) : '',
        damage.map(part => part.dice + ' ' + part.type).join(' + '),
        healing ? 'heals ' + healing : ''
      ].filter(Boolean).join(' · ') });
    }
    const links = [];
    if (property.numbers && property.numbers.attackBonus !== null) {
      links.push(el('button', { type: 'button', className: 'roll-link', 'data-roll': 'itemProp:' + property.id + ':attack', text: '🎯 ' + (property.numbers.attackBonus >= 0 ? '+' : '') + property.numbers.attackBonus }));
    }
    if (property.numbers && property.numbers.saveDc !== null) {
      links.push(el('span', { className: 'spell-quick-save', text: 'DC ' + property.numbers.saveDc + ' ' + (property.numbers.saveAbility || '').toUpperCase() }));
    }
    if (property.roll.damage.length) {
      links.push(el('button', { type: 'button', className: 'roll-link', 'data-roll': 'itemProp:' + property.id + ':damage', text: '🎲 ' + property.roll.damage.map(part => part.dice + ' ' + part.type).join(' + ') }));
    }
    // With limited uses, healing is the Use button's (useLines).
    if (property.roll.healing && !property.uses) links.push(el('button', { type: 'button', className: 'roll-link', 'data-roll': 'itemProp:' + property.id + ':heal', text: '💚 ' + property.roll.healing }));
    return links.length ? el('p', { className: 'small vitals-resource-rolls' }, links.flatMap((link, index) => (index ? [' ', link] : [link]))) : null;
  }

  // ─── Limited uses (db/itemUses.js) ─────────────────────────────────────────
  // action: 'roll' | 'use' | 'next'. Healing changes HP, and the item can be on
  // either tab or the Resources card, so all three refresh.
  async function useItem(action, propertyId, targetId) {
    let result;
    try {
      const response = await fetch('/api/characters/' + characterId + '/item-uses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, propertyId, targetId })
      });
      result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not use the item.');
      result.ok = true;
    } catch (error) {
      result = { ok: false, message: error.message };
    }
    if (window.refreshCharacterVitals) window.refreshCharacterVitals();
    await load();
    if (window.refreshCharacterMagicItems) await window.refreshCharacterMagicItems();
    return result;
  }

  // A line per property that is rolled for, runs out or heals: the roll before
  // the first use, then what is left and the Use button. use(action,
  // propertyId, targetId) and remove() belong to the tab the item is on.
  function useLines(item, { targets, use, remove }) {
    const shown = item.properties.filter(property => property.uses && (property.uses.dice || property.uses.recovery === 'never' || (property.roll && property.roll.healing)));
    if (!shown.length) return null;
    const label = item.nickname || item.name;
    const lines = shown.map(property => {
      const heals = property.roll && property.roll.healing;
      if (property.needsRoll) {
        return el('div', { className: 'item-use-line is-unrolled' }, [
          el('span', { text: 'Before the first use, roll how many uses ' + label + ' has (' + property.name + ').' }),
          button('🎲 Roll ' + property.uses.dice, () => use('roll', property.id), 'btn btn-small btn-gold')
        ]);
      }
      const left = property.uses.max - property.used;
      const target = heals && targets && targets.length > 1
        ? el('select', { 'aria-label': 'Who gets the healing' }, targets.map(entry => el('option', { value: String(entry.id), text: entry.self ? entry.name + ' (yourself)' : entry.name })))
        : null;
      return el('div', { className: 'item-use-line' }, [
        el('strong', { text: property.name }),
        el('span', { className: 'muted small', text: left + ' of ' + property.uses.max + ' left' }),
        left ? target : null,
        left ? button(heals ? '💚 Use (heals ' + heals + ')' : 'Use', () => use('use', property.id, target ? Number(target.value) : undefined), 'btn btn-small btn-green') : null
      ]);
    });
    if (item.usedUp) {
      lines.push(el('div', { className: 'item-use-line' }, [
        el('span', { text: label + ' is used up.' }),
        item.quantity > 1
          ? button('Start the next one (' + (item.quantity - 1) + ' left)', () => use('next', shown[0].id))
          : button('Throw it away', remove, 'btn btn-small btn-secondary')
      ]));
    }
    return el('div', { className: 'item-use-lines' }, lines);
  }

  function propertyEditor(item, key) {
    const current = item.properties.map(({ id, name, text, uses, roll }) => ({ id, name, text, uses, roll }));
    const save = list => hostOf(item).act({ action: 'setProperties', index: item.index, name: item.name, properties: list });
    const editing = editingProperty.get(key);
    const start = editing ? current.find(property => property.id === editing) || {} : {};
    const name = el('input', { type: 'text', maxlength: '60', value: start.name || '', placeholder: 'Name, e.g. Secret Message', 'aria-label': 'Property name' });
    const text = el('textarea', { rows: '3', maxlength: '1000', placeholder: 'What it does, e.g. As a Magic action, you can use the weapon to cast Message.', 'aria-label': 'What the property does' });
    text.value = start.text || '';
    const limited = el('input', { type: 'checkbox' });
    limited.checked = Boolean(start.uses);
    const max = el('input', { type: 'text', maxlength: '8', placeholder: '3 or 1d6', value: String(start.uses ? start.uses.dice || start.uses.max : 1), className: 'inventory-qty', 'aria-label': 'Uses: a number, or dice rolled before the first use', title: 'A number, or dice (1d6) rolled before the first use' });
    const recovery = el('select', { 'aria-label': 'Do uses come back?' });
    window.itemUsesBack.forEach(([value, label]) => recovery.add(new Option(label, value)));
    recovery.value = start.uses ? start.uses.recovery : 'dawn';
    const sync = () => { max.disabled = recovery.disabled = !limited.checked; };
    limited.addEventListener('change', sync);
    sync();
    // "It rolls": an attack, a DC, damage or healing.
    const rolls = el('input', { type: 'checkbox' });
    rolls.checked = Boolean(start.roll);
    const rollForm = rollFields(start.roll);
    rollForm.element.hidden = !rolls.checked;
    rolls.addEventListener('change', () => { rollForm.element.hidden = !rolls.checked; });
    const submit = () => {
      const roll = rolls.checked ? rollForm.value() : null;
      if (!name.value.trim() && !text.value.trim() && !roll) return;
      const property = { id: start.id, name: name.value.trim(), text: text.value.trim(), uses: limited.checked ? window.itemUsesValue(max.value, recovery.value) : null, roll };
      editingProperty.delete(key);
      save(start.id ? current.map(entry => (entry.id === start.id ? property : entry)) : [...current, property]);
    };
    return el('div', { className: 'item-properties' }, [
      el('h5', { text: 'Properties' }),
      item.properties.length ? el('ul', { className: 'item-property-list' }, item.properties.map(property => el('li', {}, [
        el('p', {}, [el('strong', { text: property.name + '. ' }), property.text]),
        propertyRollLinks(property),
        property.uses ? el('p', { className: 'muted small', text: property.usesText + (catalogId || property.needsRoll ? '' : ' · ' + (property.uses.max - property.used) + ' left (tick them off on the Resources card)') }) : null,
        el('span', { className: 'vitals-actions' }, [
          button('Edit', () => { editingProperty.set(key, property.id); hostOf(item).render(); }, 'btn btn-small btn-secondary'),
          button('Remove', () => { if (window.confirm('Remove ' + property.name + ' from ' + (item.nickname || item.name) + '?')) save(current.filter(entry => entry.id !== property.id)); }, 'btn btn-small btn-secondary')
        ])
      ]))) : el('p', { className: 'muted small', text: 'Anything this item does that the sheet doesn\'t know: an attached talon, a blessing, a curse.' }),
      el('div', { className: 'item-property-form' }, [
        name, text,
        el('label', { className: 'creator-check' }, [limited, ' Limited uses: ', max, recovery]),
        el('label', { className: 'creator-check' }, [rolls, ' It rolls (an attack, a saving throw, damage or healing)']),
        rollForm.element,
        el('span', { className: 'vitals-actions' }, [
          button(start.id ? 'Save property' : '+ Add property', submit),
          start.id ? button('Cancel', () => { editingProperty.delete(key); hostOf(item).render(); }, 'btn btn-small btn-secondary') : null
        ])
      ])
    ]);
  }

  function itemRow(item) {
    const key = item.index + '|' + item.name;
    // How many the character has: changing it changes the sheet (a torch used
    // up). Giving some away is the 🎁 form's own number.
    const quantity = el('input', {
      type: 'number', min: '1', max: '9999', value: String(item.quantity),
      className: 'inventory-qty', 'aria-label': 'How many ' + item.name + ' you have',
      title: 'How many you have. Changing it changes your sheet; to give some away, use 🎁; to sell, use 🪙. Raising it by hand means only the DM can sell them to Grimbold.'
    });
    quantity.addEventListener('change', () => {
      const value = Number(quantity.value);
      if (!Number.isInteger(value) || value < 1) {
        quantity.value = String(item.quantity);
        return;
      }
      act({ action: 'update', index: item.index, name: item.name, quantity: value });
    });
    const remove = button('✕', () => {
      if (window.confirm('Remove ' + item.name + ' from the equipment list?')) act({ action: 'remove', index: item.index, name: item.name });
    }, 'btn btn-small btn-secondary inventory-remove', { 'aria-label': 'Remove ' + item.name, title: 'Remove' });
    // Armor and shields are worn; weapons are at hand (listed under attacks).
    let wear = null;
    if (item.gear) {
      const weapon = item.gear.type === 'weapon';
      const label = item.worn ? (weapon ? 'At hand' : 'Worn') : (weapon ? 'Wield' : 'Wear');
      wear = button(label, () => act({ action: 'wear', index: item.index, name: item.name, worn: !item.worn }),
        'btn btn-small inventory-wear' + (item.worn ? ' is-worn' : ''), {
          'aria-pressed': String(item.worn),
          title: item.worn ? (weapon ? 'Stow it (no longer listed as an attack)' : 'Take it off') : (weapon ? 'Have it at hand (listed as an attack)' : 'Put it on')
        });
    }
    const canSell = Boolean(item.sale && item.sale.unitCp > 0);
    // Gear the player can't sell themselves: a greyed coin that says why.
    const sell = canSell
      ? button('🪙', () => { selling = selling === key ? null : key; giving = null; render(); }, 'btn btn-small btn-secondary gift-button', {
        title: 'Sell ' + (item.nickname || item.name) + ' to Grimbold (' + coins(item.sale.unitCp) + (item.quantity > 1 ? ' each' : '') + ')',
        'aria-label': 'Sell ' + (item.nickname || item.name) + ' to Grimbold'
      })
      : item.playerSaleBlocked && !view.isAdmin
        ? el('span', { className: 'btn btn-small btn-secondary gift-button is-blocked', title: (item.sale && item.sale.reason) || 'Only a DM sells this to Grimbold.', 'aria-label': 'Only a DM can sell ' + (item.nickname || item.name), text: '🪙' })
        : null;
    // DMs: let the player sell it themselves.
    const saleSwitch = view.isAdmin && (item.playerSaleBlocked || item.sellableByDm) ? (() => {
      const box = el('input', { type: 'checkbox' });
      box.checked = item.sellableByDm;
      box.addEventListener('change', () => act({ action: 'allowSale', index: item.index, name: item.name, allowed: box.checked }));
      return el('label', { className: 'creator-check' }, [box, ' 🪙 The player may sell it to Grimbold' + (item.sellableByDm ? '' : ' (now only a DM can: it was added by hand or its count raised)')]);
    })() : null;
    const stats = item.gear && item.gear.stats ? el('p', { className: 'small gear-stats', text: item.gear.stats }) : null;
    return el('li', { className: 'inventory-row' }, [
      el('div', { className: 'inventory-row-main' }, [
        el('button', {
          type: 'button', className: 'spell-name', text: item.nickname || item.name, 'aria-expanded': String(open.has(key)),
          title: [item.gear ? item.gear.stats : '', item.description ? preview(item.description) : ''].filter(Boolean).join(' — ') || 'No description',
          onclick: () => { open.has(key) ? open.delete(key) : open.add(key); render(); }
        }),
        item.nickname ? el('span', { className: 'muted small item-real-name', text: '(' + item.name + ')' }) : null,
        item.category ? el('span', { className: 'muted small', text: item.category }) : null,
        item.source === 'custom' ? el('span', { className: 'tag', text: 'Custom' }) : null,
        // Its bonuses at a glance; dimmed while it isn't in use.
        item.bonuses.length ? el('span', {
          className: 'tag item-bonus-tag' + (item.bonusesActive ? '' : ' is-off'),
          title: item.bonuses.map(bonus => bonus.text).join('; ') + (item.bonusesActive ? '' : ' (not in use)'),
          text: item.bonuses[0].text + (item.bonuses.length > 1 ? ' +' + (item.bonuses.length - 1) : '')
        }) : null,
        // Its spells at a glance.
        item.spells.length ? el('span', {
          className: 'tag item-property-tag',
          title: item.spells.map(spell => spell.name).join(', ') + ' (cast from the Spells tab)',
          text: '🪄 ' + item.spells[0].name + (item.spells.length > 1 ? ' +' + (item.spells.length - 1) : '')
        }) : null,
        // Its properties at a glance.
        item.properties.length ? el('span', {
          className: 'tag item-property-tag',
          title: item.properties.map(property => property.name + (property.usesText ? ' (' + property.usesText + ')' : '') + ': ' + property.text).join(' · '),
          text: '✨ ' + item.properties[0].name + (item.properties.length > 1 ? ' +' + (item.properties.length - 1) : '')
        }) : null,
        el('span', { className: 'inventory-controls' }, [wear, el('label', { className: 'inventory-have muted small' }, ['have ', quantity]), sell, giftButton(key, item.nickname || item.name), remove])
      ]),
      useLines(item, {
        targets: view.useTargets,
        use: async (...request) => { const result = await useItem(...request); message = result.message; isError = !result.ok; render(); },
        remove: () => act({ action: 'remove', index: item.index, name: item.name })
      }),
      selling === key && canSell ? sellForm(item, {
        onSell: quantity => act({ action: 'sell', index: item.index, name: item.name, quantity }).then(ok => { if (ok) selling = null; render(); }),
        onCancel: () => { selling = null; render(); }
      }) : null,
      giving === key ? window.grimboldGiftForm({
        characterId, kind: 'item', index: item.index, name: item.name, itemName: item.nickname || item.name, max: item.quantity,
        onDone: afterGift, onCancel: () => { giving = null; render(); }
      }) : null,
      open.has(key)
        ? el('div', { className: 'spell-details' }, [stats, item.description
          ? renderText(item.description)
          : (stats ? null : el('p', { className: 'muted small', text: 'No description. Custom items can have one when you add them.' })),
        item.sale && !canSell && item.sale.reason ? el('p', { className: 'muted small', text: '🪙 ' + item.sale.reason }) : null,
        saleSwitch,
        item.canPrice ? priceEditor(item, body => act(Object.assign({ action: 'setPrice', index: item.index, name: item.name }, body))) : null,
        item.source === 'custom' && !item.armor ? weaponEditor(item) : null,
        item.source === 'custom' && !item.weapon ? armorEditor(item) : null,
        propertyEditor(item, key),
        spellsEditor(item, key),
        bonusEditor(item),
        nicknameField(item.nickname, nickname => act({ action: 'rename', index: item.index, name: item.name, nickname }))])
        : null
    ]);
  }

  function renderCatalogPicker() {
    const search = el('input', { type: 'search', placeholder: 'Search the shop catalog…', 'aria-label': 'Search the shop catalog', value: query });
    const quantity = el('input', { type: 'number', min: '1', max: '9999', value: '1', className: 'inventory-qty', 'aria-label': 'Quantity' });
    const results = el('ul', { className: 'inventory-results' });

    function showResults() {
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      results.replaceChildren();
      if (!catalog) {
        results.append(el('li', { className: 'muted small', text: 'Loading catalog…' }));
        return;
      }
      if (!words.length) {
        results.append(el('li', { className: 'muted small', text: 'Type to search ' + catalog.length + ' catalog items.' }));
        return;
      }
      const matches = catalog.filter(item => words.every(word => (item.name + ' ' + item.category).toLowerCase().includes(word))).slice(0, 12);
      if (!matches.length) {
        results.append(el('li', { className: 'muted small', text: 'No catalog item matches. Add it as a custom item instead.' }));
        return;
      }
      matches.forEach(item => {
        const add = button(item.magic ? 'Add to Magic Items' : 'Add', () => {
          act({ action: 'add', catalogId: item.id, quantity: Number(quantity.value) || 1 });
        }, 'btn btn-small btn-green');
        const key = String(item.id);
        results.append(el('li', { className: 'inventory-row' }, [
          el('div', { className: 'inventory-row-main' }, [
            el('button', {
              type: 'button', className: 'spell-name', text: item.name, 'aria-expanded': String(openResults.has(key)),
              title: item.description ? preview(item.description) : 'No description',
              onclick: () => { openResults.has(key) ? openResults.delete(key) : openResults.add(key); showResults(); }
            }),
            el('span', { className: 'muted small', text: item.category + (item.magic ? ' · magic item' : '') }),
            el('span', { className: 'inventory-controls' }, [add])
          ]),
          openResults.has(key) ? el('div', { className: 'spell-details' }, [renderText(item.description || 'No description.')]) : null
        ]));
      });
    }

    search.addEventListener('input', () => { query = search.value; showResults(); });
    showResults();
    if (!catalog) {
      fetch('/api/catalog/sheet-items')
        .then(response => (response.ok ? response.json() : { items: [] }))
        .then(result => { catalog = result.items || []; showResults(); })
        .catch(() => { catalog = []; showResults(); });
    }
    setTimeout(() => search.focus(), 0);
    return el('div', { className: 'inventory-add' }, [
      el('div', { className: 'inventory-add-fields' }, [search, el('label', { className: 'inventory-qty-label' }, ['Qty ', quantity])]),
      results
    ]);
  }

  // Stats for a custom weapon: based on a real weapon, or homebrew. The sheet
  // adds the ability modifier and Proficiency Bonus itself; these are extras.
  // The sheet's own working-out for these stats: "+2 STR + 3 Proficiency + 4 Weapon = +9".
  const term = (part, first) => (first ? (part.value >= 0 ? '+' : '−') : (part.value >= 0 ? ' + ' : ' − ')) + Math.abs(part.value) + ' ' + part.label;
  function showPreview(target, attack) {
    const [damageRoll, ...typeWords] = attack.damage.split(' ');
    target.replaceChildren(
      el('div', {}, [el('strong', { text: 'To hit: ' }), attack.hitParts.map((part, index) => term(part, index === 0)).join('') + ' = ' + attack.attackBonus]),
      el('div', {}, [el('strong', { text: 'Damage: ' }), attack.damageDie + attack.damageParts.map(part => term(part, false)).join('') + ' = ' + damageRoll + ' ' + typeWords.join(' ')]),
      attack.notes && attack.notes.length ? el('div', { className: 'muted small', text: attack.notes.join(' · ') }) : null
    );
  }

  function weaponFields(initial, nameOf) {
    const options = view.weaponOptions || { bases: [], damageTypes: [], actions: ['Action'] };
    const start = initial || {};
    const field = (label, control) => el('label', { className: 'weapon-field' }, [el('span', { className: 'muted small', text: label }), control]);
    const select = (values, value, labels) => {
      const node = el('select');
      values.forEach(item => node.add(new Option(labels ? labels(item) : item, item)));
      node.value = value;
      return node;
    };
    const base = select(['', ...options.bases], start.base || '', item => item || 'Homebrew (no base weapon)');
    const damage = el('input', { type: 'text', maxlength: '6', placeholder: '1d8', value: start.damage || '' });
    const kind = select(['Melee', 'Ranged'], start.kind || 'Melee');
    const ability = select(['str', 'dex', 'finesse'], start.ability || 'str', item => ({ str: 'Strength', dex: 'Dexterity', finesse: 'Finesse (best of STR/DEX)' })[item]);
    const proficient = el('input', { type: 'checkbox' });
    proficient.checked = start.proficient !== false;
    const damageType = select(['', ...options.damageTypes], start.base && start.damageType === undefined ? '' : (start.damageType || ''), item => item || 'Same as the base weapon');
    const action = select(options.actions, start.action || 'Action');
    const attackBonus = el('input', { type: 'number', min: '-10', max: '20', value: String(start.attackBonus || 0) });
    const damageBonus = el('input', { type: 'number', min: '-10', max: '20', value: String(start.damageBonus || 0) });
    const homebrew = el('div', { className: 'weapon-fields' }, [
      field('Damage dice', damage), field('Melee or ranged', kind), field('Attacks with', ability),
      el('label', { className: 'weapon-field weapon-check' }, [proficient, ' Proficient'])
    ]);
    // Damage of other types on every hit: "+ 1d4 Fire".
    const maxExtra = options.maxExtraDamage || 3;
    const extraRows = el('div', { className: 'weapon-extra-rows' });
    const addExtra = el('button', { type: 'button', className: 'link-button small', text: '+ Add damage of another type' });
    const syncExtra = () => { addExtra.hidden = extraRows.children.length >= maxExtra; };
    const extraRow = part => {
      const dice = el('input', { type: 'text', maxlength: '6', placeholder: '1d4', value: (part && part.dice) || '', 'aria-label': 'Extra damage dice' });
      const type = select(['', ...options.damageTypes], (part && part.type) || '', item => item || 'Damage type');
      type.setAttribute('aria-label', 'Extra damage type');
      const row = el('div', { className: 'weapon-extra-row' }, [
        el('span', { className: 'muted', text: '+' }), dice, type,
        el('button', { type: 'button', className: 'link-button small', text: 'remove', onclick: () => { row.remove(); syncExtra(); refreshPreview(); } })
      ]);
      row.extraValue = () => ({ dice: dice.value.trim(), type: type.value });
      return row;
    };
    (Array.isArray(start.extraDamage) ? start.extraDamage : []).slice(0, maxExtra).forEach(part => extraRows.append(extraRow(part)));
    addExtra.addEventListener('click', () => {
      if (extraRows.children.length >= maxExtra) return;
      const row = extraRow(null);
      extraRows.append(row);
      syncExtra();
      row.querySelector('input').focus();
    });
    syncExtra();
    const preview = el('div', { className: 'weapon-preview', 'aria-live': 'polite' });
    const value = () => ({
      extraDamage: [...extraRows.children].map(row => row.extraValue()).filter(part => part.dice || part.type),
      base: base.value || null,
      damage: damage.value.trim(),
      kind: kind.value,
      ability: ability.value,
      proficient: proficient.checked,
      damageType: damageType.value || null,
      action: action.value,
      attackBonus: Number(attackBonus.value) || 0,
      damageBonus: Number(damageBonus.value) || 0
    });
    // Asks the server, which works it out exactly like the attack list.
    let timer = null;
    let sequence = 0;
    const refreshPreview = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        // Not a weapon (yet), or no character to work it out for.
        if (editor.hidden || catalogId) return;
        const mine = ++sequence;
        try {
          const response = await fetch('/api/characters/' + characterId + '/inventory/preview-weapon', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: nameOf ? nameOf() : '', weapon: value() })
          });
          const result = await response.json();
          if (mine !== sequence) return;
          if (!response.ok || !result.attack) throw new Error(result.error || 'Could not work it out.');
          showPreview(preview, result.attack);
        } catch (error) {
          if (mine === sequence) preview.replaceChildren(el('span', { className: 'muted small', text: error.message }));
        }
      }, 250);
    };
    const sync = () => { homebrew.hidden = Boolean(base.value); };
    base.addEventListener('change', sync);
    sync();
    const editor = el('div', { className: 'weapon-editor' }, [
      el('div', { className: 'weapon-fields' }, [field('Based on', base), field('Damage type', damageType), field('Takes', action)]),
      homebrew,
      el('div', { className: 'weapon-extra' }, [el('span', { className: 'muted small', text: 'Extra damage on every hit' }), extraRows, addExtra]),
      el('div', { className: 'weapon-fields' }, [field('To-hit bonus', attackBonus), field('Damage bonus', damageBonus)]),
      preview,
      el('p', { className: 'muted small', text: 'Bonuses are on top of what the sheet works out (ability modifier and Proficiency Bonus), so they stay right as the character changes.' })
    ]);
    editor.addEventListener('input', refreshPreview);
    editor.addEventListener('change', refreshPreview);
    return { element: editor, value, refreshPreview };
  }

  const ABILITY_NAME = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
  // One custom bonus: what it applies to, and what it does (public/item-bonuses.js).
  const bonusFields = () => window.itemBonusFields(view && view.bonusTargets);

  // Bonuses an item gives (a ring's +2 to History, a book's Advantage on Religion),
  // and whether it's in use so they apply.
  function bonusEditor(item) {
    const current = item.bonuses.map(({ target, kind, value }) => ({ target, kind, value }));
    const save = list => hostOf(item).act({ action: 'setBonuses', index: item.index, name: item.name, bonuses: list });
    const fields = bonusFields();
    const inUse = el('input', { type: 'checkbox' });
    inUse.checked = item.bonusesActive;
    inUse.addEventListener('change', () => hostOf(item).act({ action: 'useBonuses', index: item.index, name: item.name, active: inUse.checked }));
    return el('div', { className: 'item-bonuses' }, [
      el('h5', { text: 'Bonuses' }),
      item.bonuses.length ? el('ul', { className: 'item-bonus-list' }, item.bonuses.map((bonus, index) => el('li', {}, [
        bonus.text, ' ',
        button('✕', () => save(current.filter((_, other) => other !== index)), 'btn btn-small btn-secondary', { 'aria-label': 'Remove ' + bonus.text, title: 'Remove' })
      ]))) : el('p', { className: 'muted small', text: 'For what the sheet doesn\'t know: +2 to History checks, +1 AC, +1 to spell attacks, +1d4 to healing spells, Strength 19, Resistance to Fire damage, +1 to attacks in Wild Shape…' }),
      item.host ? el('p', { className: 'muted small', text: 'They apply while the item is worn or held' + (item.needsAttunement ? ' and attuned.' : '.') }) : null,
      item.bonuses.length && !item.host ? el('label', { className: 'creator-check' }, [inUse, ' In use (worn, held, close at hand): its bonuses apply']) : null,
      el('div', { className: 'vitals-actions' }, [fields.element, button('+ Add bonus', () => save([...current, fields.value()]))])
    ]);
  }

  // Weapon and armor stats typed but not saved yet for a magic item (by kind
  // and index): its name and text above are saved on their own, which redraws these.
  const statDrafts = new Map();
  function keepDraft(item, kind, element, value) {
    if (!item.host) return;
    ['input', 'change'].forEach(type => element.addEventListener(type, () => statDrafts.set(kind + item.index, value())));
  }
  const dropDraft = (item, kind) => statDrafts.delete(kind + item.index);

  // Custom items: turn weapon stats on, change them, or turn them off.
  function weaponEditor(item) {
    if (!item.weapon && !editingWeapons.has(item.index)) {
      return el('div', { className: 'vitals-actions' }, [button('Give it weapon stats', () => { editingWeapons.add(item.index); hostOf(item).render(); })]);
    }
    const fields = weaponFields(statDrafts.get('weapon' + item.index) || item.weapon || item.weaponStart, () => item.nickname || item.name);
    fields.refreshPreview();
    keepDraft(item, 'weapon', fields.element, fields.value);
    const save = button('Save weapon stats', async () => {
      const ok = await hostOf(item).act({ action: 'setWeapon', index: item.index, name: item.name, weapon: fields.value() });
      if (ok) { editingWeapons.delete(item.index); dropDraft(item, 'weapon'); }
    }, 'btn btn-small btn-green');
    const off = item.weapon
      ? button('Not a weapon', () => {
        if (!window.confirm('Remove the weapon stats from ' + item.name + '?')) return;
        dropDraft(item, 'weapon');
        hostOf(item).act({ action: 'setWeapon', index: item.index, name: item.name, weapon: null });
      }, 'btn btn-small btn-secondary')
      : button('Cancel', () => { editingWeapons.delete(item.index); dropDraft(item, 'weapon'); hostOf(item).render(); }, 'btn btn-small btn-secondary');
    return el('div', { className: 'weapon-editor-wrap' }, [el('h5', { text: 'Weapon stats' }), fields.element, el('div', { className: 'vitals-actions' }, [save, off])]);
  }

  // Custom items: armor or a shield of their own (rules/customArmor.js). The
  // type sets how much Dexterity counts; worn, it sets the Armor Class.
  const editingArmor = new Set();
  const ARMOR_TYPES = { light: 'Light armor (+ DEX)', medium: 'Medium armor (+ DEX, max 2)', heavy: 'Heavy armor (no DEX)', shield: 'Shield' };
  function armorEditor(item) {
    if (!item.armor && !editingArmor.has(item.index)) {
      return el('div', { className: 'vitals-actions' }, [button('Give it armor stats', () => { editingArmor.add(item.index); hostOf(item).render(); })]);
    }
    const start = statDrafts.get('armor' + item.index) || item.armor || item.armorStart || { type: 'light' };
    const defaults = view.armorTypes || { light: 11, medium: 14, heavy: 16, shield: 2 };
    const field = (label, control) => el('label', { className: 'weapon-field' }, [el('span', { className: 'muted small', text: label }), control]);
    const type = el('select', { 'aria-label': 'Armor type' });
    Object.entries(ARMOR_TYPES).forEach(([value, label]) => type.add(new Option(label, value)));
    type.value = start.type;
    const base = el('input', { type: 'number', min: '1', max: '25', value: String(start.base || defaults[start.type]) });
    const strength = el('input', { type: 'number', min: '0', max: '30', value: String(start.strength || 0) });
    const stealth = el('input', { type: 'checkbox' });
    stealth.checked = Boolean(start.stealthDisadvantage);
    const baseLabel = el('span', { className: 'muted small' });
    const armorOnly = el('div', { className: 'weapon-fields' }, [
      field('Strength needed (0: none)', strength),
      el('label', { className: 'weapon-field weapon-check' }, [stealth, ' Disadvantage on Stealth'])
    ]);
    const sync = changed => {
      const shield = type.value === 'shield';
      baseLabel.textContent = shield ? 'Adds to AC' : 'AC (before DEX)';
      armorOnly.hidden = shield;
      if (changed) base.value = String(defaults[type.value]);
    };
    type.addEventListener('change', () => sync(true));
    sync(false);
    const value = () => ({ type: type.value, base: Number(base.value), strength: Number(strength.value) || 0, stealthDisadvantage: stealth.checked });
    const save = button('Save armor stats', async () => {
      const ok = await hostOf(item).act({ action: 'setArmor', index: item.index, name: item.name, armor: value() });
      if (ok) { editingArmor.delete(item.index); dropDraft(item, 'armor'); }
    }, 'btn btn-small btn-green');
    const off = item.armor
      ? button('Not armor', () => { if (!window.confirm('Remove the armor stats from ' + item.name + '?')) return; dropDraft(item, 'armor'); hostOf(item).act({ action: 'setArmor', index: item.index, name: item.name, armor: null }); }, 'btn btn-small btn-secondary')
      : button('Cancel', () => { editingArmor.delete(item.index); dropDraft(item, 'armor'); hostOf(item).render(); }, 'btn btn-small btn-secondary');
    const fields = el('div', { className: 'weapon-editor' }, [
      el('div', { className: 'weapon-fields' }, [field('Type', type), el('label', { className: 'weapon-field' }, [baseLabel, base])]),
      armorOnly,
      el('p', { className: 'muted small', text: 'Magic on top (+1 AC) is a bonus below. Put it on with Wear; only one armor and one shield count.' })
    ]);
    keepDraft(item, 'armor', fields, value);
    return el('div', { className: 'weapon-editor-wrap' }, [
      el('h5', { text: 'Armor stats' }),
      fields,
      el('div', { className: 'vitals-actions' }, [save, off])
    ]);
  }

  // The spell list, for picking an item's spells (loaded once).
  let spellList = null;
  function loadSpellList() {
    if (spellList) return Promise.resolve(spellList);
    return fetch('/api/rules/spells').then(response => (response.ok ? response.json() : { spells: [] }))
      .then(result => { spellList = (result.spells || []).map(spell => ({ name: spell.name, level: spell.level })).sort((a, b) => a.name.localeCompare(b.name)); return spellList; })
      .catch(() => { spellList = []; return spellList; });
  }

  // Charges and spells cast from the item: each spell has its own uses, costs
  // charges or is at will, and uses the character's DC or the item's own.
  const editingSpell = new Map();
  const openSpells = new Set();
  const RECOVERY_SHORT = { dawn: 'at dawn', long: 'on a Long Rest', short: 'on a Short Rest' };
  function spellsEditor(item, key) {
    if (!item.spells.length && !item.charges && !openSpells.has(key)) {
      return el('div', { className: 'vitals-actions' }, [button('Give it spells or charges', () => { openSpells.add(key); hostOf(item).render(); })]);
    }
    const current = item.spells.map(({ id, name, level, use, uses, cost, numbers, saveDc, attackBonus }) => ({ id, name, level, use, uses, cost, numbers, saveDc, attackBonus }));
    const charges = item.charges ? { max: item.charges.max, recovery: item.charges.recovery } : null;
    const save = (list, nextCharges) => hostOf(item).act({ action: 'setSpells', index: item.index, name: item.name, charges: nextCharges === undefined ? charges : nextCharges, spells: list });

    // The item's charges.
    const hasCharges = el('input', { type: 'checkbox' });
    hasCharges.checked = Boolean(charges);
    const chargeMax = el('input', { type: 'number', min: '1', max: '50', value: String(charges ? charges.max : 7), className: 'inventory-qty', 'aria-label': 'Charges' });
    const chargeBack = el('select', { 'aria-label': 'Charges come back' });
    Object.entries(RECOVERY_SHORT).forEach(([value, label]) => chargeBack.add(new Option('back ' + label, value)));
    chargeBack.value = charges ? charges.recovery : 'dawn';
    const syncCharges = () => { chargeMax.disabled = chargeBack.disabled = !hasCharges.checked; };
    hasCharges.addEventListener('change', syncCharges);
    syncCharges();
    const saveCharges = button('Save charges', () => {
      const next = hasCharges.checked ? { max: Number(chargeMax.value) || 1, recovery: chargeBack.value } : null;
      const list = next ? current : current.map(spell => (spell.use === 'charges' ? Object.assign({}, spell, { use: 'uses', uses: { max: 1, recovery: 'dawn' } }) : spell));
      save(list, next);
    }, 'btn btn-small btn-secondary');

    // One spell: add or edit.
    const editing = editingSpell.get(key);
    const start = editing ? current.find(spell => spell.id === editing) || {} : {};
    const listId = 'item-spells-' + item.index;
    const datalist = el('datalist', { id: listId });
    loadSpellList().then(list => datalist.replaceChildren(...list.map(spell => new Option(spell.name + (spell.level ? ' (level ' + spell.level + ')' : ' (cantrip)'), spell.name))));
    const spellName = el('input', { type: 'text', list: listId, value: start.name || '', placeholder: 'Spell, e.g. Fireball', 'aria-label': 'Spell' });
    const level = el('input', { type: 'number', min: '0', max: '9', value: String(start.level || ''), className: 'inventory-qty', 'aria-label': 'Cast at level', placeholder: 'lvl' });
    spellName.addEventListener('change', () => {
      const found = (spellList || []).find(spell => spell.name.toLowerCase() === spellName.value.trim().toLowerCase());
      if (found && (!level.value || Number(level.value) < found.level)) level.value = String(found.level);
    });
    const use = el('select', { 'aria-label': 'How often' });
    [['uses', 'Its own uses'], ['charges', 'Costs charges'], ['atWill', 'At will']].forEach(([value, label]) => use.add(new Option(label, value)));
    use.value = start.use || (charges ? 'charges' : 'uses');
    const usesMax = el('input', { type: 'number', min: '1', max: '20', value: String(start.uses ? start.uses.max : 1), className: 'inventory-qty', 'aria-label': 'Uses' });
    const usesBack = el('select', { 'aria-label': 'Uses come back' });
    Object.entries(RECOVERY_SHORT).forEach(([value, label]) => usesBack.add(new Option('back ' + label, value)));
    usesBack.value = start.uses ? start.uses.recovery : 'dawn';
    const cost = el('input', { type: 'number', min: '1', max: '50', value: String(start.cost || 1), className: 'inventory-qty', 'aria-label': 'Charges per cast' });
    const usesPart = el('span', { className: 'vitals-actions' }, [usesMax, ' ', usesBack]);
    const costPart = el('span', { className: 'vitals-actions' }, [cost, ' charge(s) a cast']);
    const numbers = el('select', { 'aria-label': 'Save DC and attack' });
    [['own', "Character's spell DC and attack"], ['fixed', "The item's own DC and attack"]].forEach(([value, label]) => numbers.add(new Option(label, value)));
    numbers.value = start.numbers || 'own';
    const dc = el('input', { type: 'number', min: '5', max: '30', value: String(start.saveDc || 15), className: 'inventory-qty', 'aria-label': 'Save DC' });
    const attack = el('input', { type: 'number', min: '-5', max: '20', value: String(start.attackBonus || 7), className: 'inventory-qty', 'aria-label': 'Spell attack bonus' });
    const fixedPart = el('span', { className: 'vitals-actions' }, ['DC ', dc, ' attack +', attack]);
    const sync = () => {
      usesPart.hidden = use.value !== 'uses';
      costPart.hidden = use.value !== 'charges';
      fixedPart.hidden = numbers.value !== 'fixed';
    };
    [use, numbers].forEach(node => node.addEventListener('change', sync));
    sync();
    const submit = () => {
      if (!spellName.value.trim()) { spellName.focus(); return; }
      const spell = {
        id: start.id, name: spellName.value.trim(), level: level.value === '' ? undefined : Number(level.value), use: use.value,
        uses: { max: Number(usesMax.value) || 1, recovery: usesBack.value }, cost: Number(cost.value) || 1,
        numbers: numbers.value, saveDc: Number(dc.value), attackBonus: Number(attack.value) || 0
      };
      editingSpell.delete(key);
      save(start.id ? current.map(entry => (entry.id === start.id ? spell : entry)) : [...current, spell]);
    };
    const howText = spell => (spell.use === 'atWill' ? 'at will'
      : spell.use === 'charges' ? spell.cost + ' charge' + (spell.cost === 1 ? '' : 's')
        : catalogId ? spell.uses.max + ' use' + (spell.uses.max === 1 ? '' : 's') + ', back ' + RECOVERY_SHORT[spell.uses.recovery]
        : (spell.uses.max - spell.used) + ' of ' + spell.uses.max + ' left, back ' + RECOVERY_SHORT[spell.uses.recovery]);
    return el('div', { className: 'item-properties item-spells' }, [
      el('h5', { text: 'Spells and charges' }),
      el('div', { className: 'vitals-actions' }, [
        el('label', { className: 'creator-check' }, [hasCharges, ' Charges: ', chargeMax, ' ', chargeBack]),
        saveCharges,
        item.charges && !catalogId ? el('span', { className: 'muted small', text: (item.charges.max - item.charges.used) + ' of ' + item.charges.max + ' left (Resources card)' }) : null
      ]),
      item.spells.length ? el('ul', { className: 'item-property-list' }, item.spells.map(spell => el('li', {}, [
        el('p', {}, [
          el('strong', { text: spell.name }),
          spell.level ? ' at level ' + spell.level : ' (cantrip)',
          ' · ' + howText(spell),
          ' · ' + (spell.numbers === 'fixed' ? 'DC ' + spell.saveDc + ', attack ' + (spell.attackBonus >= 0 ? '+' : '') + spell.attackBonus : "character's DC")
        ]),
        el('span', { className: 'vitals-actions' }, [
          button('Edit', () => { editingSpell.set(key, spell.id); hostOf(item).render(); }, 'btn btn-small btn-secondary'),
          button('Remove', () => { if (window.confirm('Remove ' + spell.name + ' from ' + (item.nickname || item.name) + '?')) save(current.filter(entry => entry.id !== spell.id)); }, 'btn btn-small btn-secondary')
        ])
      ]))) : el('p', { className: 'muted small', text: 'Spells cast from the item without a spell slot: a wand of Burning Hands, a ring of Misty Step once per dawn. They show on the Spells tab with their own Cast.' }),
      el('div', { className: 'item-property-form' }, [
        el('div', { className: 'vitals-actions' }, [spellName, datalist, el('label', { className: 'muted small' }, ['at level ', level])]),
        el('div', { className: 'vitals-actions' }, [use, usesPart, costPart]),
        el('div', { className: 'vitals-actions' }, [numbers, fixedPart]),
        el('span', { className: 'vitals-actions' }, [
          button(start.id ? 'Save spell' : '+ Add spell', submit),
          start.id ? button('Cancel', () => { editingSpell.delete(key); hostOf(item).render(); }, 'btn btn-small btn-secondary') : null
        ])
      ])
    ]);
  }

  function renderCustomForm() {
    const name = el('input', { type: 'text', maxlength: '100', placeholder: 'Item name', 'aria-label': 'Item name' });
    const quantity = el('input', { type: 'number', min: '1', max: '9999', value: '1', className: 'inventory-qty', 'aria-label': 'Quantity' });
    const description = el('textarea', { rows: '3', maxlength: '2000', placeholder: 'Description (optional): what it is, what it does…', 'aria-label': 'Description' });
    // "It's a weapon": stats so it attacks and rolls.
    const isWeapon = el('input', { type: 'checkbox' });
    const weapon = weaponFields(null, () => name.value.trim());
    weapon.element.hidden = true;
    isWeapon.addEventListener('change', () => { weapon.element.hidden = !isWeapon.checked; if (isWeapon.checked) weapon.refreshPreview(); });
    // "Add a custom bonus": one bonus now; more from the item's details later.
    const hasBonus = el('input', { type: 'checkbox' });
    const bonus = bonusFields();
    bonus.element.hidden = true;
    hasBonus.addEventListener('change', () => { bonus.element.hidden = !hasBonus.checked; });
    // "Limited uses": a jar of pickles; more properties from the details later.
    const hasUses = el('input', { type: 'checkbox' });
    const uses = window.itemUseFields();
    uses.element.hidden = true;
    hasUses.addEventListener('change', () => { uses.element.hidden = !hasUses.checked; });
    const add = button('Add custom item', async () => {
      if (!name.value.trim()) {
        name.focus();
        return;
      }
      const ok = await act({ action: 'add', name: name.value, quantity: Number(quantity.value) || 1, description: description.value, weapon: isWeapon.checked ? weapon.value() : undefined, bonuses: hasBonus.checked ? [bonus.value()] : undefined, properties: hasUses.checked ? [uses.value()] : undefined });
      if (ok) mode = null;
      render();
    }, 'btn btn-small btn-green');
    setTimeout(() => name.focus(), 0);
    return el('div', { className: 'inventory-add' }, [
      el('div', { className: 'inventory-add-fields' }, [name, el('label', { className: 'inventory-qty-label' }, ['Qty ', quantity])]),
      description,
      el('label', { className: 'creator-check' }, [isWeapon, ' This is a weapon (it attacks and rolls)']),
      weapon.element,
      el('label', { className: 'creator-check' }, [hasBonus, ' Add a custom bonus (e.g. +2 to History checks, Advantage on Religion checks)']),
      bonus.element,
      el('label', { className: 'creator-check' }, [hasUses, ' It has limited uses (e.g. a jar of pickles: 1d6 uses, each heals 1d4)']),
      uses.element,
      el('div', { className: 'vitals-actions' }, [add])
    ]);
  }

  const blockedCount = () => view.items.filter(item => item.playerSaleBlocked).length;

  const messageLine = () => el('p', { className: 'sheet-message' + (isError ? ' is-error' : ''), role: 'status', 'aria-live': 'polite', text: message });

  // The Catalog tab: the one item's editors, without a sheet around them (its
  // bonuses are in the form there, public/catalog.js).
  function renderCatalogItem() {
    const item = view.items[0];
    const key = 'catalog';
    root.replaceChildren(...[
      messageLine(),
      (item.weapon || item.armor) && item.gear ? el('p', { className: 'small gear-stats', text: item.gear.stats }) : null,
      item.armor ? null : weaponEditor(item),
      item.weapon ? null : armorEditor(item),
      propertyEditor(item, key),
      spellsEditor(item, key)
    ].filter(Boolean));
  }

  function render() {
    if (!view) return;
    if (catalogId) { renderCatalogItem(); return; }
    const toggle = (value, text) => button(text, () => { mode = mode === value ? null : value; render(); },
      'btn btn-small' + (mode === value ? ' btn-gold' : ''), { 'aria-pressed': String(mode === value) });
    // The tab's search, filter and order (public/character-items.js).
    const shown = window.sheetItems ? window.sheetItems.pick('inventory', view.items) : view.items;
    root.replaceChildren(...[
      shown.length
        ? el('ul', { className: 'inventory-list' }, shown.map(itemRow))
        : el('p', { className: 'muted small', text: view.items.length ? 'No equipment matches.' : 'No items yet.' }),
      el('div', { className: 'vitals-actions inventory-modes' }, [toggle('catalog', '+ From catalog'), toggle('custom', '+ Custom item'),
        // DMs: every catalog item the player can't sell yet, in one go.
        view.isAdmin && blockedCount() ? button('🪙 Let the player sell all ' + blockedCount() + ' blocked', () => {
          if (window.confirm('Let the player sell these ' + blockedCount() + ' items to Grimbold themselves? (Custom items need a price first.)')) act({ action: 'allowSaleAll' });
        }, 'btn btn-small btn-secondary', { title: 'Catalog items the sheet counts as not paid for (added by hand, starting gear after a rebuild, an old sheet)' }) : null]),
      mode === 'catalog' ? renderCatalogPicker() : null,
      mode === 'custom' ? renderCustomForm() : null,
      messageLine()
    ].filter(Boolean));
  }

  async function load() {
    try {
      view = await request('GET');
      render();
    } catch (error) {
      root.replaceChildren(el('p', { className: 'alert red', text: error.message }));
    }
  }

  // The editors for an item of another list (null until this one has loaded,
  // which brings the choices). item: the server's stats (db/inventory.js
  // itemStatsView) with index (any unique key), name and host.
  window.itemStatEditors = item => (view ? [
    item.armor ? null : weaponEditor(item),
    item.weapon ? null : armorEditor(item),
    propertyEditor(item, String(item.index)),
    spellsEditor(item, String(item.index)),
    bonusEditor(item)
  ].filter(Boolean) : null);
  window.itemPropertyRolls = propertyRollLinks;
  window.itemUseLines = useLines;
  window.useItemProperty = useItem;
  window.itemPriceEditor = priceEditor;
  window.itemSellForm = sellForm;
  window.itemCoins = coins;
  window.refreshWildShapeCard = refreshWildShape;
  window.drawCharacterInventory = render;
  window.refreshCharacterInventory = load;
  load();
})();

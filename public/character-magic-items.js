// public/character-magic-items.js — Magic items on the character sheet:
// wearing, attunement (up to 3 items), charges and consumables, plus giving
// items to a character for the DM. ✏️ edits an item, which makes it custom: its
// own name, text, rarity and attunement here, its stats with the equipment's
// editors (public/character-inventory.js). The server enforces the rules.

(function () {
  const root = document.getElementById('cs_magic_items');
  if (!root) return;
  const characterId = Number(root.dataset.characterId);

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
  const button = (text, onclick, className = 'btn btn-small', title) => el('button', { type: 'button', className, text, onclick, title });
  // The magic item whose gift form is open (its uid).
  let giving = null;
  // The magic item being sold to Grimbold (its uid).
  let selling = null;
  // A healing potion being used: { uid, mode: 'action' | 'bonus' } until it is given.
  let administering = null;
  // Items being edited: uid → what is typed but not saved yet, so a redraw
  // (a bonus added below) doesn't lose it.
  const editing = new Map();
  // "2d4 + 2" → 10: what an Action heals (campaign rule: the maximum).
  function maxOf(formula) {
    return String(formula).replace(/\s+/g, '').split(/(?=[+-])/).reduce((sum, term) => {
      const dice = term.match(/^([+-]?)(\d+)d(\d+)$/);
      if (dice) return sum + (dice[1] === '-' ? -1 : 1) * Number(dice[2]) * Number(dice[3]);
      return sum + (Number(term) || 0);
    }, 0);
  }

  // After Action or Bonus Action: who gets the potion, then "Administer healing".
  function potionForm(item) {
    const targets = view.potionTargets && view.potionTargets.length ? view.potionTargets : [{ id: characterId, name: 'Yourself', self: true }];
    const select = el('select', { 'aria-label': 'Who gets the ' + item.name },
      targets.map(target => el('option', { value: String(target.id), text: target.self ? target.name + ' (yourself)' : target.name })));
    const how = administering.mode === 'action'
      ? 'Action: heals the maximum, ' + maxOf(item.healing) + ' HP.'
      : 'Bonus Action: roll ' + item.healing + ' to heal.';
    return el('div', { className: 'vitals-actions potion-form' }, [
      el('span', { className: 'small', text: how }),
      select,
      button('Administer healing', async () => {
        const mode = administering.mode;
        administering = null;
        await act({ action: 'administer', uid: item.uid, mode, targetId: Number(select.value) });
      }, 'btn btn-small btn-green'),
      button('Cancel', () => { administering = null; render(); }, 'btn btn-small btn-secondary'),
      targets.length > 1 ? null : el('span', { className: 'muted small', text: 'Party members appear here while you are in a running adventure together.' })
    ]);
  }
  function afterGift(result) {
    giving = null;
    if (window.refreshCharacterInventory) window.refreshCharacterInventory();
    if (window.refreshCharacterCombat) window.refreshCharacterCombat();
    load().then(() => { message = result.message; isError = false; render(); });
  }

  // Minimal Markdown for item text: paragraphs, **bold**, *italic*.
  // Paragraphs, **bold**, *italic*, bullets and tables (public/rules-text.js).
  function renderText(text) {
    if (window.renderRulesText) return window.renderRulesText(text);
    const wrap = el('div', { className: 'spell-text' });
    wrap.append(el('p', { text: String(text || '') }));
    return wrap;
  }

  let view = null;
  let itemNames = null; // for the DM's "give item" list
  let message = '';
  let isError = false;
  const open = new Set();

  async function request(method, body) {
    const response = await fetch('/api/characters/' + characterId + '/magic-items', {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update magic items.');
    return result;
  }

  async function act(body) {
    try {
      const result = await request('POST', body);
      view = result.magicItems;
      message = result.message || '';
      isError = false;
      // Items can change Hit Points (Constitution) and spell save DCs.
      if (window.refreshCharacterVitals) window.refreshCharacterVitals();
      if (window.refreshCharacterSpells) window.refreshCharacterSpells();
      // Magic armor, shields and weapons change Armor Class and attacks.
      if (window.refreshCharacterCombat) window.refreshCharacterCombat();
      // Custom bonuses change skills, saves and the beast form's attacks.
      if (window.applyItemBonuses) window.applyItemBonuses(view.itemBonuses);
      if (window.refreshWildShapeCard) window.refreshWildShapeCard();
      // Coins from Grimbold go into the purse.
      if (body.action === 'sell' && window.refreshCharacterPurse) window.refreshCharacterPurse();
      return true;
    } catch (error) {
      message = error.message;
      isError = true;
      return false;
    } finally {
      render();
    }
  }

  function signed(n) {
    return (n >= 0 ? '+' : '') + n;
  }

  function effectsSummary(effects) {
    const parts = effects.scores.map(score => score.name + ' ' + score.from + ' → ' + score.to + ' (' + score.items.join(', ') + ')');
    if (effects.ac) parts.push(signed(effects.ac) + ' AC');
    if (effects.saves) parts.push(signed(effects.saves) + ' saving throws');
    if (effects.checks) parts.push(signed(effects.checks) + ' ability checks');
    if (effects.spellAttack) parts.push(signed(effects.spellAttack) + ' spell attacks');
    if (effects.spellDc) parts.push(signed(effects.spellDc) + ' spell save DC');
    Object.entries(effects.classBonuses || {}).forEach(([className, bonus]) => {
      parts.push(signed(bonus.spellAttack) + ' spell attacks and ' + signed(bonus.spellDc) + ' save DC for ' + className + ' spells');
    });
    return parts;
  }

  // A nickname ("Ambassador") for the sheet only; the item keeps working as what it is.
  function nicknameField(item) {
    const input = el('input', { type: 'text', maxlength: '60', value: item.nickname || '', placeholder: 'Nickname, e.g. Ambassador', 'aria-label': 'Nickname of ' + item.realName });
    const save = () => act({ action: 'rename', uid: item.uid, nickname: input.value.trim() });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') save(); });
    return el('div', { className: 'vitals-actions item-nickname' }, [
      input,
      button('Save name', save),
      item.nickname ? button('Clear', () => act({ action: 'rename', uid: item.uid, nickname: '' }), 'btn btn-small btn-secondary') : null
    ]);
  }

  function closeEdit(item) {
    const typed = editing.get(item.uid) || {};
    if (Object.keys(typed).length && !window.confirm('Close without saving what you typed for ' + item.name + '?')) return;
    editing.delete(item.uid);
    render();
  }

  // Name, text, rarity, attunement, and whether the item still does what the
  // original does; below them the stats, each saved on its own.
  function editForm(item) {
    const start = Object.assign({
      name: item.realName, description: item.description, rarity: item.rarity || '',
      attunement: item.custom ? item.custom.attunement : item.original ? 'original' : 'none',
      originalEffects: item.custom ? item.custom.originalEffects : true
    }, editing.get(item.uid));
    const field = (label, control) => el('label', { className: 'weapon-field' }, [el('span', { className: 'muted small', text: label }), control]);
    const select = (pairs, value) => {
      const node = el('select');
      pairs.forEach(([key, text]) => node.add(new Option(text, key)));
      node.value = value;
      return node;
    };
    const name = el('input', { type: 'text', maxlength: '100', value: start.name });
    const rarity = select([['', 'No rarity']].concat(view.rarities.map(value => [value, value])), view.rarities.includes(start.rarity) ? start.rarity : '');
    const original = item.original;
    const originalRule = original && original.attunement.required && original.attunement.by;
    // "As the original" only says something of its own when it names who may attune.
    const attunement = select([['none', 'No attunement']].concat(
      originalRule ? [['any', 'Requires attunement (anyone)'], ['original', 'Requires attunement by ' + originalRule]] : [['any', 'Requires attunement']]
    // As the Master Catalog has it for homebrew: only some classes.
    ).concat(item.custom && item.custom.attunement === 'classes' ? [['classes', 'Requires attunement by ' + item.attunement.by]] : []), start.attunement === 'original' && !originalRule ? (original && original.attunement.required ? 'any' : 'none') : start.attunement);
    const description = el('textarea', { rows: '8', maxlength: '8000', 'aria-label': 'Description of ' + item.realName });
    description.value = start.description || '';
    const keeps = el('input', { type: 'checkbox' });
    keeps.checked = start.originalEffects;
    const values = () => ({ name: name.value, rarity: rarity.value, attunement: attunement.value, description: description.value, originalEffects: keeps.checked });
    const form = el('div', { className: 'item-property-form' }, [
      el('div', { className: 'weapon-fields' }, [field('Name', name), field('Rarity', rarity), field('Attunement', attunement)]),
      description,
      original ? el('label', { className: 'creator-check' }, [keeps, ' Keep what ' + original.name + ' does by itself' +
        (original.does.length ? ': ' + original.does.join(', ') : ' on the sheet')]) : null,
      el('span', { className: 'vitals-actions' }, [
        button('Save item', async () => {
          const ok = await act(Object.assign({ action: 'customize', uid: item.uid }, values()));
          // What was saved is the item's own now.
          if (ok && editing.has(item.uid)) { editing.set(item.uid, {}); render(); }
        }, 'btn btn-small btn-green'),
        button('Done', () => closeEdit(item), 'btn btn-small btn-secondary'),
        item.custom && original ? button('Back to the original', async () => {
          if (!window.confirm('Undo every edit of ' + item.name + ' and make it ' + original.name + ' again?')) return;
          if (await act({ action: 'restoreOriginal', uid: item.uid })) { editing.delete(item.uid); render(); }
        }, 'btn btn-small btn-secondary') : null
      ])
    ]);
    const typed = () => editing.set(item.uid, values());
    form.addEventListener('input', typed);
    form.addEventListener('change', typed);

    const gear = original && original.gear;
    const editors = window.itemStatEditors ? window.itemStatEditors(Object.assign({}, item.stats, {
      index: item.uid, name: item.realName, nickname: item.nickname, needsAttunement: item.attunement.required,
      // New weapon or armor stats start from what the item is now.
      weaponStart: gear && gear.type === 'weapon' ? { base: gear.name, attackBonus: start.originalEffects ? gear.weaponBonus : 0, damageBonus: start.originalEffects ? gear.weaponBonus : 0 } : null,
      armorStart: gear ? gear.armor : null,
      host: { act: body => act(Object.assign({}, body, { uid: item.uid })), render }
    })) : null;
    return el('div', { className: 'magic-item-edit' }, [
      el('h5', { text: item.custom ? 'Edit this item' : 'Edit this item (it becomes a custom one, only on this sheet)' }),
      form,
      gear && gear.weaponBonus && keeps.checked && !item.stats.weapon ? el('p', { className: 'muted small', text: 'Weapon stats of its own take the place of its +' + gear.weaponBonus + '.' }) : null,
      ...(editors || [el('p', { className: 'muted small', text: 'Loading the item editors…' })])
    ]);
  }

  // What an edited item does, for reading: its stats in words, and the rolls.
  function customStats(item) {
    if (!item.statLines.length) return null;
    return el('div', {}, [
      el('ul', { className: 'item-property-list' }, item.statLines.map(line => el('li', { text: line }))),
      ...item.stats.properties.filter(property => property.roll && window.itemPropertyRolls).map(property =>
        el('div', {}, [el('strong', { className: 'small', text: property.name }), window.itemPropertyRolls(property)]))
    ]);
  }

  function itemRow(item) {
    const tags = [
      // A nicknamed item says what it really is.
      item.nickname ? item.realName : (!item.custom && item.rulesName && item.rulesName !== item.name ? item.rulesName : null),
      item.custom && item.original && item.original.name !== item.realName ? 'was ' + item.original.name : null,
      item.rarity,
      item.kind + (item.baseItem ? ' (' + item.baseItem + ')' : ''),
      item.attunement.required ? 'Requires attunement' + (item.attunement.by ? ' by ' + item.attunement.by : '') : null,
      item.source === 'shop' ? 'bought' : item.source === 'player' ? 'added by the player' : null
    ].filter(Boolean);
    const badges = [];
    if (item.custom) badges.push(el('span', { className: 'tag', text: 'Custom' }));
    if (item.attuned) badges.push(el('span', { className: 'tag gold', text: 'Attuned' }));
    if (item.equipped && !item.consumable) badges.push(el('span', { className: 'tag', text: 'Worn / held' }));
    if (item.quantity > 1) badges.push(el('span', { className: 'tag', text: '×' + item.quantity }));

    const controls = el('span', { className: 'spell-cast' });
    // Weapons and armor that can be several things ("Glaive, Greatsword, ..."):
    // the DM picks which one this is, so it counts in AC and attacks.
    const choice = item.typeChoice;
    if (choice && view.canGrant) {
      const select = el('select', { 'aria-label': (choice.kind === 'armor' ? 'Armor' : 'Weapon') + ' type of ' + item.name });
      select.add(new Option('-- ' + (choice.kind === 'armor' ? 'Armor' : 'Weapon') + ' type --', ''));
      choice.options.forEach(option => select.add(new Option(option, option)));
      select.value = choice.current || '';
      select.addEventListener('change', () => { if (select.value) act({ action: 'setBase', uid: item.uid, base: select.value }); });
      controls.append(select);
    } else if (choice && !choice.current) {
      badges.push(el('span', { className: 'tag red', text: (choice.kind === 'armor' ? 'Armor' : 'Weapon') + ' type not set — your DM chooses it' }));
    }
    if (choice && choice.current && !view.canGrant) badges.push(el('span', { className: 'tag', text: choice.current }));
    if (item.healing) {
      // Campaign rule: an Action heals the maximum, a Bonus Action rolls.
      const pick = mode => () => {
        administering = administering && administering.uid === item.uid && administering.mode === mode ? null : { uid: item.uid, mode };
        render();
      };
      const chosen = mode => administering && administering.uid === item.uid && administering.mode === mode;
      controls.append(
        button('Action (' + maxOf(item.healing) + ' HP)', pick('action'), chosen('action') ? 'btn btn-small btn-green' : 'btn btn-small', 'Drink or give it as an Action: heals the maximum'),
        button('Bonus Action (' + item.healing + ')', pick('bonus'), chosen('bonus') ? 'btn btn-small btn-green' : 'btn btn-small', 'Drink or give it as a Bonus Action: roll the healing')
      );
    } else if (item.consumable) {
      controls.append(button('Use one', () => {
        if (window.confirm('Use up one ' + item.name + '?')) act({ action: 'consume', uid: item.uid });
      }));
    } else {
      controls.append(item.equipped
        ? button('Put away', () => act({ action: 'unequip', uid: item.uid }))
        : button('Wear / hold', () => act({ action: 'equip', uid: item.uid })));
      if (item.attunement.required) {
        if (item.attuned) {
          controls.append(button('End attunement', () => act({ action: 'unattune', uid: item.uid })));
        } else {
          const full = view.attuned >= view.attunementLimit;
          const reason = item.attuneBlocked || (full ? 'You are already attuned to ' + view.attunementLimit + ' items.' : null);
          const attune = button('Attune', () => act({ action: 'attune', uid: item.uid }), 'btn btn-small btn-green', reason || 'Attuning takes a Short Rest spent focused on the item.');
          attune.disabled = Boolean(reason);
          controls.append(attune);
        }
      }
    }
    if (item.charges) {
      const canUse = item.charges.left > 0 && (!item.attunement.required || item.attuned);
      const use = button('Use charge', () => act({ action: 'useCharges', uid: item.uid, count: 1 }), 'btn btn-small',
        item.attunement.required && !item.attuned ? 'Attune to the item to use its charges.' : undefined);
      use.disabled = !canUse;
      controls.append(el('span', { className: 'muted small', text: 'Charges ' + item.charges.left + '/' + item.charges.max }), use);
    }
    // Grimbold buys what a DM put a price on.
    const canSell = Boolean(item.sale && item.sale.unitCp > 0 && window.itemSellForm);
    if (canSell) {
      controls.append(button('🪙', () => { selling = selling === item.uid ? null : item.uid; giving = null; render(); }, 'btn btn-small btn-secondary gift-button',
        'Sell ' + item.name + ' to Grimbold (' + window.itemCoins(item.sale.unitCp) + (item.quantity > 1 ? ' each' : '') + ')'));
    }
    if (window.grimboldGiftForm) {
      controls.append(button('🎁', () => { giving = giving === item.uid ? null : item.uid; selling = null; render(); }, 'btn btn-small btn-secondary gift-button', 'Give ' + item.name + ' to another character'));
    }
    if (view.canGrant) {
      controls.append(button('✏️', () => {
        if (editing.has(item.uid)) { closeEdit(item); return; }
        editing.set(item.uid, {});
        open.add(item.uid);
        render();
      }, 'btn btn-small btn-secondary gift-button', 'Edit ' + item.name + ' (it becomes a custom item)'));
      if (item.charges && item.charges.left < item.charges.max) {
        controls.append(button('Restore charges', () => act({ action: 'restoreCharges', uid: item.uid })));
      }
      controls.append(button('Remove', () => {
        if (window.confirm('Take ' + item.name + ' away from this character?')) act({ action: 'remove', uid: item.uid });
      }, 'btn btn-small btn-red'));
    }

    const key = item.uid;
    const details = open.has(key)
      ? el('div', { className: 'spell-details' }, [
        item.effects.length ? el('p', {}, [el('strong', { text: 'On the sheet: ' }), item.effects.join(', ') + (item.attunement.required ? ' (while attuned)' : ' (while worn or held)')]) : null,
        item.charges ? el('p', { className: 'muted small', text: item.charges.max + ' charges' + (item.charges.regain
          ? '; regains ' + item.charges.regain + ' daily at ' + item.charges.at + ' (applied on a Long Rest).'
          : '; they do not come back on their own.') }) : null,
        editing.has(key) ? editForm(item) : renderText(item.description),
        editing.has(key) ? null : customStats(item),
        item.canPrice && window.itemPriceEditor ? window.itemPriceEditor(item, body => act(Object.assign({ action: 'setPrice', uid: item.uid }, body))) : null,
        nicknameField(item)
      ])
      : null;

    return el('div', { className: 'spell-row' }, [
      el('div', { className: 'spell-row-main' }, [
        el('button', {
          type: 'button', className: 'spell-name', 'aria-expanded': String(open.has(key)), text: item.name,
          onclick: () => { open.has(key) ? open.delete(key) : open.add(key); render(); }
        }),
        el('span', { className: 'muted small', text: tags.join(' · ') }),
        ...badges,
        controls
      ]),
      selling === item.uid && canSell ? window.itemSellForm(item, {
        onSell: quantity => act({ action: 'sell', uid: item.uid, quantity }).then(ok => { if (ok) selling = null; render(); }),
        onCancel: () => { selling = null; render(); }
      }) : null,
      giving === item.uid ? window.grimboldGiftForm({
        characterId, kind: 'magic', uid: item.uid, itemName: item.name, max: item.quantity || 1,
        onDone: afterGift, onCancel: () => { giving = null; render(); }
      }) : null,
      administering && administering.uid === item.uid ? potionForm(item) : null,
      // An edited or homebrew item's limited uses (public/character-inventory.js).
      item.custom && window.itemUseLines ? window.itemUseLines(Object.assign({}, item.stats, { name: item.name, quantity: item.quantity }), {
        targets: view.potionTargets,
        use: async (...request) => { const result = await window.useItemProperty(...request); message = result.message; isError = !result.ok; render(); },
        remove: () => act({ action: 'remove', uid: item.uid })
      }) : null,
      details
    ]);
  }

  function renderGrant() {
    const listId = 'magic-item-names-' + characterId;
    const name = el('input', { type: 'text', list: listId, placeholder: 'Magic item name…', 'aria-label': 'Magic item to give' });
    const quantity = el('input', { type: 'number', min: '1', max: '99', value: '1', 'aria-label': 'Quantity', style: 'width: 5em' });
    const datalist = el('datalist', { id: listId }, (itemNames || []).map(option => el('option', { value: option })));
    const give = button(view.isDm ? 'Give item' : 'Add item', async () => {
      if (!name.value.trim()) return;
      const ok = await act({ action: 'grant', name: name.value.trim(), quantity: Number(quantity.value) || 1 });
      if (ok) name.value = '';
    }, 'btn btn-small btn-green');
    // Folded behind one line until needed; stays open through redraws.
    const details = el('details', { className: 'spell-picker magic-item-grant', open: grantOpen ? true : null }, [
      el('summary', { className: 'small magic-item-grant-toggle', text: view.isDm ? '＋ Give a magic item' : '＋ Add a magic item' }),
      el('p', { className: 'muted small', text: (view.isDm ? 'DM: give this character a magic item (for example adventure loot).' : 'Add a magic item your character has (the DM sees it was added by you).') + ' Items with versions need the full name, e.g. "Weapon +1" or "Belt of Giant Strength (Hill)". Name the base weapon or armor where the item allows several, e.g. "+1 Longsword", "Frost Brand (Longsword)" or "Elven Chain (Chain Shirt)", so it shows in AC and attacks.' }),
      el('div', { className: 'vitals-actions' }, [name, quantity, give]),
      datalist
    ]);
    details.addEventListener('toggle', () => { grantOpen = details.open; });
    return details;
  }

  let grantOpen = false;
  function render() {
    if (!view) return;
    // Raised scores and save/check bonuses for the sheet's numbers (characterSheet.js).
    window.magicItemEffects = view.effects;
    if (window.applyMagicItemEffects) window.applyMagicItemEffects(view.effects);
    // The tab's search, filter and order (public/character-items.js).
    const shown = window.sheetItems ? window.sheetItems.pick('magic', view.items) : view.items;
    const summary = effectsSummary(view.effects);
    root.replaceChildren(...[
      el('div', { className: 'spell-source-header' }, [
        el('span', { className: 'muted', text: 'Attuned ' + view.attuned + '/' + view.attunementLimit })
      ]),
      summary.length ? el('p', { className: 'small' }, [el('strong', { text: 'Active effects: ' }), summary.join(' · ')]) : null,
      view.effects.notes.length ? el('p', { className: 'muted small', text: view.effects.notes.join(' ') }) : null,
      summary.length && view.effects.ac ? el('p', { className: 'muted small', text: 'AC bonuses are not added to the Armor Class field automatically; add them there if they apply.' }) : null,
      shown.length
        ? el('div', {}, shown.map(itemRow))
        : el('p', { className: 'muted small', text: view.items.length ? 'No magic item matches.' : 'No magic items yet.' }),
      view.canGrant ? renderGrant() : null,
      el('p', { className: 'sheet-message' + (isError ? ' is-error' : ''), role: 'status', 'aria-live': 'polite', text: message })
    ].filter(Boolean));
  }

  async function loadNames() {
    try {
      const response = await fetch('/api/rules/magic-items');
      if (!response.ok) return;
      const result = await response.json();
      itemNames = result.items.flatMap(item => (item.variants.length ? item.variants.map(variant => variant.name) : [item.name])).sort();
    } catch {
      itemNames = [];
    }
  }

  async function load() {
    try {
      view = await request('GET');
      if (view.canGrant && !itemNames) await loadNames();
      render();
    } catch (error) {
      root.replaceChildren(el('p', { className: 'alert red', text: error.message }));
    }
  }

  window.drawCharacterMagicItems = render;
  window.refreshCharacterMagicItems = load;
  load();
})();

// public/statblock-editor.js — The window for writing a creature's statblock
// (a draft of plain fields, rules/customMonsters.js): homebrew for an adventure
// (public/adventure-table.js) and a DM's custom familiar
// (public/character-familiar.js). Traits and actions are one per paragraph,
// "Name. What it does." Attack, damage and save lines get dice like the book's.

(function () {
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

  const BLANK_DRAFT = {
    name: '', size: 'Medium', type: 'Monstrosity', alignment: 'Unaligned', armorClass: 12, armorNote: '', hitPoints: 10, hitDice: '3d8',
    speed: '30 ft.', initiative: '', str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, saves: '', skills: '', vulnerabilities: '',
    resistances: '', immunities: '', senses: 'Passive Perception 10', languages: '', cr: '1/4',
    traits: '', actions: '', bonusActions: '', reactions: '', legendaryActions: '', legendaryIntro: '', lore: ''
  };
  const ENTRY_HINT = 'One per paragraph (blank line between):\nRotting Beak. Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage.\nSweet Mist (Recharge 5–6). Wisdom Saving Throw: DC 11, … Failure: …';


  // options: { title, hint, draft, saveText, legendary (false: no legendary
  // actions or lore), canAttack (true / false: shows the tick box),
  // onSave(values) → a promise; a refusal is shown and the window stays open,
  // onSaved(result, values): after it has closed }
  function open(options) {
    const draft = Object.assign({}, BLANK_DRAFT, options.draft || {});
    const legendary = options.legendary !== false;
    const fields = {};
    const input = (key, attrs = {}) => {
      const node = el(attrs.rows ? 'textarea' : 'input', Object.assign({ type: attrs.rows ? null : (attrs.type || 'text'), 'aria-label': attrs.label || key }, attrs, { label: null }));
      node.value = draft[key] ?? '';
      fields[key] = node;
      return node;
    };
    const labelled = (text, node, wide) => el('label', { className: 'statblock-editor-field' + (wide ? ' is-wide' : '') }, [el('span', { text }), node]);
    const status = el('p', { className: 'sheet-message', role: 'status' });
    const canAttack = options.canAttack === undefined ? null : el('input', { type: 'checkbox', checked: options.canAttack });
    const close = () => modal.remove();
    const save = el('button', { type: 'button', className: 'btn btn-green', text: options.saveText || 'Save', onclick: async () => {
      const values = Object.fromEntries(Object.entries(fields).map(([key, node]) => [key, node.value]));
      save.disabled = true;
      status.classList.remove('is-error');
      status.textContent = 'Saving…';
      try {
        const result = await options.onSave(values, { canAttack: Boolean(canAttack && canAttack.checked) });
        close();
        if (options.onSaved) await options.onSaved(result, values);
      } catch (error) {
        status.classList.add('is-error');
        status.textContent = error.message;
        save.disabled = false;
      }
    } });
    const sections = [['traits', 'Traits'], ['actions', 'Actions'], ['bonusActions', 'Bonus Actions'], ['reactions', 'Reactions'], ...(legendary ? [['legendaryActions', 'Legendary Actions']] : [])];
    const card = el('div', { className: 'card shop-modal-card statblock-editor' }, [
      el('h3', { text: options.title }),
      el('p', { className: 'muted small', text: options.hint }),
      canAttack ? el('label', { className: 'small' }, [canAttack, ' Can attack (without it, only a Pact of the Chain or Necromancer familiar attacks)']) : null,
      el('div', { className: 'statblock-editor-grid' }, [
        labelled('Name', input('name', { maxlength: '100', required: true }), true),
        labelled('Size', input('size', { maxlength: '40', list: 'statblock-sizes' })),
        labelled('Type', input('type', { maxlength: '60', placeholder: 'Undead (Moander)' })),
        labelled('Alignment', input('alignment', { maxlength: '60' })),
        labelled('CR', input('cr', { maxlength: '5', placeholder: '1/2' })),
        labelled('AC', input('armorClass', { type: 'number', min: '0', max: '40' })),
        labelled('AC note', input('armorNote', { maxlength: '80', placeholder: 'natural armor' })),
        labelled('HP', input('hitPoints', { type: 'number', min: '1', max: '5000' })),
        labelled('HP dice', input('hitDice', { maxlength: '40', placeholder: '6d8 + 18' })),
        labelled('Speed', input('speed', { maxlength: '80' })),
        labelled('Initiative', input('initiative', { type: 'number', min: '-10', max: '30', placeholder: 'DEX' })),
        ...['str', 'dex', 'con', 'int', 'wis', 'cha'].map(ability => labelled(ability.toUpperCase(), input(ability, { type: 'number', min: '1', max: '30' }))),
        labelled('Saves', input('saves', { maxlength: '200', placeholder: 'Con +5, Wis +2 (others: the modifier)' }), true),
        labelled('Skills', input('skills', { maxlength: '200', placeholder: 'Perception +4, Stealth +6' }), true),
        labelled('Vulnerabilities', input('vulnerabilities', { maxlength: '200' })),
        labelled('Resistances', input('resistances', { maxlength: '200' })),
        labelled('Immunities', input('immunities', { maxlength: '200', placeholder: 'Poison; Poisoned' })),
        labelled('Senses', input('senses', { maxlength: '200' }), true),
        labelled('Languages', input('languages', { maxlength: '200' }), true)
      ]),
      el('datalist', { id: 'statblock-sizes' }, ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'].map(size => el('option', { value: size }))),
      ...sections.map(([key, title]) => labelled(title, input(key, { rows: key === 'actions' ? '7' : '3', maxlength: '8000', placeholder: ENTRY_HINT }), true)),
      legendary ? labelled('Legendary intro', input('legendaryIntro', { maxlength: '600', placeholder: 'Legendary Action Uses: 3. Immediately after another creature’s turn…' }), true) : null,
      legendary ? labelled('Notes / lore', input('lore', { rows: '2', maxlength: '4000' }), true) : null,
      status,
      el('div', { className: 'vitals-actions' }, [save, el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onclick: close })])
    ]);
    const modal = el('div', { className: 'shop-modal statblock-editor-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': options.title }, card);
    modal.addEventListener('click', event => { if (event.target === modal && window.confirm('Close without saving?')) close(); });
    document.body.append(modal);
    fields.name.focus();
  }

  window.StatblockEditor = { open };
})();

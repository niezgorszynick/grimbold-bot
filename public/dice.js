// public/dice.js — Click to roll. Anything marked data-roll="skill:Stealth"
// (inside an element with data-roll-character="<id>") rolls on the server;
// the result shows in the dice bar, goes into the roll log, and reaches
// Owlbear Rodeo through the "Grimbold's Dice" extension.
// Shift-click: advantage. Ctrl/Cmd-click: disadvantage.
// The adventure table's monsters: data-creature-roll="actions:0:hit" inside
// data-roll-combatant="<id>" rolls from the statblock, for the DM only.
// The dice buttons (d4 … d100, with a modifier) and the formula box roll for
// the sheet's character; on the adventure table they are the DM's own free
// rolls (/api/free-roll), which reach Owlbear with the DM's key.

(function () {
  const characters = () => [...document.querySelectorAll('[data-roll-character]')];
  // The adventure table (data-roll-page) draws its cards after loading.
  if (!document.querySelector('[data-roll-character], [data-roll-page]')) return;
  const singleCharacter = !document.querySelector('[data-roll-page]');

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

  let mode = 'normal';
  let critical = false;
  let privateRoll = false;
  let busy = false;
  // The DM's monster rolls: shown to the party as they are rolled, or kept hidden
  // (each can still be revealed). Remembered in this browser.
  let monstersShown = false;
  try { monstersShown = localStorage.getItem('grimbold-monsters-shown') === '1'; } catch (error) { /* hidden */ }

  // ─── The dice bar ──────────────────────────────────────────────────────────
  const result = el('div', { className: 'dice-result', 'aria-live': 'polite' }, [el('span', { className: 'muted small', text: 'Click a bonus, attack or damage to roll.' })]);
  const modeButtons = ['disadvantage', 'normal', 'advantage'].map(value => el('button', {
    type: 'button', className: 'dice-toggle', 'data-mode': value,
    text: { disadvantage: 'Dis', normal: 'Normal', advantage: 'Adv' }[value],
    title: { disadvantage: 'Disadvantage (or Ctrl-click)', normal: 'Normal roll', advantage: 'Advantage (or Shift-click)' }[value],
    onclick: () => { mode = value; sync(); }
  }));
  const critButton = el('button', { type: 'button', className: 'dice-toggle', text: 'Crit', title: 'Next damage roll is a critical hit (double dice)', onclick: () => { critical = !critical; sync(); } });
  const privateButton = el('button', { type: 'button', className: 'dice-toggle', text: '🔒 GM', title: 'Only the GM sees these rolls in Owlbear Rodeo', onclick: () => { privateRoll = !privateRoll; sync(); } });
  const monstersButton = el('button', {
    type: 'button', className: 'dice-toggle dice-monsters', hidden: true,
    onclick: () => {
      monstersShown = !monstersShown;
      try { localStorage.setItem('grimbold-monsters-shown', monstersShown ? '1' : '0'); } catch (error) { /* not remembered */ }
      sync();
    }
  });
  // Its own row under the toggles; the adventure table shows it for the adventure's DM while a fight is on.
  const monstersRow = el('div', { className: 'dice-bar-row dice-monsters-row', hidden: true }, [monstersButton]);
  monstersButton.hidden = false;
  window.grimboldDiceMonsterToggle = visible => { monstersRow.hidden = !visible; };
  const formula = el('input', { type: 'text', placeholder: '2d6+3', maxlength: '60', 'aria-label': 'Dice formula', className: 'dice-formula' });
  const customForm = el('form', { className: 'dice-custom' }, [formula, el('button', { type: 'submit', className: 'btn btn-small', text: 'Roll' })]);
  customForm.addEventListener('submit', event => {
    event.preventDefault();
    if (formula.value.trim()) rollDice(formula.value.trim());
  });
  // A formula by hand: the sheet's character rolls it; on the adventure table, the DM's free roll.
  // rollMode: Shift/Ctrl on a die button (else the bar's Normal / Adv / Dis).
  function rollDice(text, rollMode) {
    if (singleCharacter) {
      const target = characters()[0];
      if (target) roll(target.dataset.rollCharacter, Object.assign({ formula: text, label: text }, rollMode ? { mode: rollMode } : {}));
    } else {
      freeRoll(text, rollMode);
    }
  }
  // d4 … d100: one click rolls one, with the modifier (Shift: advantage, Ctrl: disadvantage on a d20).
  const modifier = el('input', { type: 'number', className: 'dice-formula dice-modifier', placeholder: '±0', 'aria-label': 'Modifier for the dice buttons', title: 'Added to the dice buttons' });
  const dieButtons = [4, 6, 8, 10, 12, 20, 100].map(sides => el('button', {
    type: 'button', className: 'dice-die' + (sides === 20 ? ' is-d20' : ''), text: 'd' + sides,
    onclick: event => {
      const bonus = Number(modifier.value) || 0;
      const text = '1d' + sides + (bonus ? (bonus > 0 ? '+' : '') + bonus : '');
      rollDice(text, event.shiftKey ? 'advantage' : event.ctrlKey || event.metaKey ? 'disadvantage' : null);
    }
  }));
  const diceRow = el('div', { className: 'dice-bar-row dice-dice' }, [...dieButtons, modifier]);
  const keyButton = el('button', { type: 'button', className: 'btn btn-small btn-secondary', text: 'Owlbear key', onclick: showKey });
  // Dice colour: when the dice stop rolling well, change them. Each roll keeps
  // the colour it was made with (Owlbear and the dice bar show it).
  let diceColor = null;
  let diceChoices = [];
  const colorButton = el('button', { type: 'button', className: 'btn btn-small btn-secondary dice-color-button', text: 'Dice colour', onclick: () => { colorRow.hidden = !colorRow.hidden; } });
  const colorRow = el('div', { className: 'dice-bar-row dice-colors', hidden: true });
  function renderColors() {
    colorButton.style.setProperty('--dice', diceColor ? diceColor.hex : 'transparent');
    colorButton.classList.toggle('has-color', Boolean(diceColor));
    colorButton.title = diceColor ? diceColor.name + ' dice. Click to change.' : 'Pick a dice colour';
    colorRow.replaceChildren(...diceChoices.map(choice => el('button', {
      type: 'button', className: 'dice-swatch' + (diceColor && diceColor.key === choice.key ? ' is-on' : ''),
      style: '--dice: ' + choice.hex, 'aria-label': choice.name + ' dice',
      title: choice.name + (diceColor && diceColor.key === choice.key ? ' (yours now; click to go back to none)' : ''),
      onclick: () => saveColor(diceColor && diceColor.key === choice.key ? null : choice.key)
    })));
  }
  async function saveColor(color) {
    try {
      const response = await fetch('/api/dice-color', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ color }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not change the dice colour.');
      diceColor = data.color;
      colorRow.hidden = true;
      result.replaceChildren(el('span', { className: 'muted small', text: diceColor ? 'New dice: ' + diceColor.name + '. May they roll better.' : 'Dice colour cleared.' }));
    } catch (error) {
      result.replaceChildren(el('span', { className: 'sheet-message is-error', text: error.message }));
    }
    renderColors();
  }
  fetch('/api/dice-color', { cache: 'no-store' }).then(response => (response.ok ? response.json() : null)).then(data => {
    if (!data) return;
    diceColor = data.color;
    diceChoices = data.choices || [];
    renderColors();
  }).catch(() => { /* no colour picker */ });
  const collapse = el('button', { type: 'button', className: 'dice-collapse', text: '–', title: 'Hide the dice bar', 'aria-label': 'Show or hide the dice bar', onclick: () => { bar.classList.toggle('is-collapsed'); collapse.textContent = bar.classList.contains('is-collapsed') ? '🎲' : '–'; } });
  const bar = el('aside', { className: 'dice-bar', 'aria-label': 'Dice' }, [
    el('div', { className: 'dice-bar-row' }, [el('strong', { text: '🎲 Dice' }), el('span', { className: 'dice-toggles' }, [...modeButtons, critButton, privateButton]), collapse]),
    monstersRow,
    result,
    diceRow,
    el('div', { className: 'dice-bar-row' }, [customForm, colorButton, keyButton]),
    colorRow
  ]);
  document.body.append(bar);
  // Phones: start as the slim bottom bar (a roll opens it to show the result).
  if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
    bar.classList.add('is-collapsed');
    collapse.textContent = '🎲';
  }

  function sync() {
    modeButtons.forEach(button => button.classList.toggle('is-on', button.dataset.mode === mode));
    critButton.classList.toggle('is-on', critical);
    privateButton.classList.toggle('is-on', privateRoll);
    monstersButton.classList.toggle('is-on', monstersShown);
    monstersButton.textContent = monstersShown ? '👁 Monsters: shown' : '🔒 Monsters: hidden';
    monstersButton.title = monstersShown
      ? 'Monster rolls are shown to the party (roll log and Owlbear) as you roll them'
      : 'Monster rolls stay hidden; reveal any of them afterwards';
  }
  sync();

  function showResult(rollResult) {
    const nat = rollResult.natural === 20 ? ' nat20' : rollResult.natural === 1 ? ' nat1' : '';
    const textNode = el('div', { className: 'muted small' });
    String(rollResult.text || '').split(/(~~\d+~~)/).forEach(part => {
      textNode.append(/^~~\d+~~$/.test(part) ? el('s', { text: part.slice(2, -2) }) : document.createTextNode(part));
    });
    result.style.setProperty('--dice', rollResult.color ? rollResult.color.hex : 'transparent');
    result.classList.toggle('is-colored', Boolean(rollResult.color));
    result.replaceChildren(
      el('div', { className: 'dice-total' + nat, text: String(rollResult.total), title: rollResult.color ? rollResult.color.name + ' dice' : null }),
      el('div', {}, [
        el('strong', { text: rollResult.character }), ' — ' + rollResult.label,
        rollResult.mode !== 'normal' ? el('span', { className: 'muted small', text: ' (' + rollResult.mode + ')' }) : null,
        rollResult.private ? el('span', { className: 'tag gold', text: 'GM only' }) : null,
        textNode,
        // Debug mode on the sheet (public/sheet-debug.js): how the bonus adds up.
        rollResult.breakdown && window.grimboldDebug && window.grimboldDebug()
          ? el('div', { className: 'dice-breakdown', text: '🐞 ' + rollResult.breakdown }) : null
      ])
    );
    bar.classList.remove('is-collapsed');
    collapse.textContent = '–';
  }

  // A skill roll on this character's turn in a running skill challenge: ask
  // whether it's their challenge turn. Returns the request to send, or null (cancelled).
  async function challengeQuestion(characterId, request) {
    const skill = typeof request.roll === 'string' && request.roll.startsWith('skill:') ? request.roll.slice(6) : null;
    if (!skill) return request;
    let turn = null;
    try {
      const response = await fetch('/api/characters/' + characterId + '/challenge-turn', { cache: 'no-store' });
      if (response.ok) turn = (await response.json()).turn;
    } catch { /* roll as usual */ }
    if (!turn || !turn.allowedSkills.includes(skill)) return request;
    const yes = window.confirm('Count this ' + skill + ' roll for the skill challenge "' + turn.name + '"?' +
      (turn.helped ? '\n(Someone helped: it gets Advantage.)' : '') + '\n\nOK: it is your challenge turn. Cancel: a normal roll.');
    return yes ? Object.assign({}, request, { challenge: true }) : request;
  }

  async function roll(characterId, request) {
    if (busy) return;
    busy = true;
    bar.classList.add('is-rolling');
    try {
      request = await challengeQuestion(characterId, request);
      const response = await fetch('/api/characters/' + characterId + '/roll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ mode, critical, private: privateRoll }, request))
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not roll.');
      showResult(data);
      if (data.challenge) {
        result.append(el('div', { className: 'small', text: '🎯 ' + data.challenge.name + (data.challenge.success === true ? ': a success.' : data.challenge.success === false ? ': a failure.' : ': counted.') }));
      }
      if (data.concentration) {
        result.append(el('div', { className: 'small', text: '🧠 Concentration on ' + data.concentration.spell +
          (data.concentration.kept ? ' kept' : ' lost') + ' (DC ' + data.concentration.dc + ').' }));
        if (window.reloadCharacterSpells) window.reloadCharacterSpells();
      }
      if (critical && /damage/i.test(data.label)) { critical = false; sync(); }
      document.dispatchEvent(new CustomEvent('grimbold-roll', { detail: data }));
    } catch (error) {
      result.replaceChildren(el('span', { className: 'sheet-message is-error', text: error.message }));
    } finally {
      busy = false;
      bar.classList.remove('is-rolling');
    }
  }

  // The DM's own free roll on the adventure table (no character sheet).
  async function freeRoll(text, rollMode) {
    if (busy) return;
    busy = true;
    bar.classList.add('is-rolling');
    try {
      const response = await fetch('/api/free-roll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ formula: text, mode: rollMode || mode, private: privateRoll })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not roll.');
      showResult(data);
    } catch (error) {
      result.replaceChildren(el('span', { className: 'sheet-message is-error', text: error.message }));
    } finally {
      busy = false;
      bar.classList.remove('is-rolling');
    }
  }

  // A monster's roll: the DM's eyes only (not logged, not sent to Owlbear).
  async function rollCreature(adventureId, combatantId, request) {
    if (busy) return;
    busy = true;
    bar.classList.add('is-rolling');
    try {
      const response = await fetch('/api/adventures/' + adventureId + '/combatants/' + combatantId + '/roll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ mode, critical, reveal: monstersShown }, request))
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not roll.');
      showResult(Object.assign({}, data.roll, { character: data.roll.combatant, private: !data.roll.revealed }));
      // Kept secret; the DM may show it to the party now (or later from the table's roll log).
      const reveal = el('button', { type: 'button', className: 'btn btn-small btn-secondary dice-reveal', text: data.roll.revealed ? 'Shown to the party' : '👁 Show the party', disabled: data.roll.revealed });
      reveal.addEventListener('click', async () => {
        reveal.disabled = true;
        try {
          const response = await fetch('/api/adventures/' + adventureId + '/encounter-rolls/' + data.roll.id + '/reveal', { method: 'POST' });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error || 'Could not reveal the roll.');
          reveal.textContent = 'Shown to the party';
        } catch (error) {
          reveal.textContent = error.message;
          reveal.disabled = false;
        }
      });
      result.append(reveal);
      document.dispatchEvent(new CustomEvent('grimbold-monster-roll', { detail: data.roll }));
      if (critical && /damage/i.test(data.roll.label)) { critical = false; sync(); }
    } catch (error) {
      result.replaceChildren(el('span', { className: 'sheet-message is-error', text: error.message }));
    } finally {
      busy = false;
      bar.classList.remove('is-rolling');
    }
  }

  // Click anything marked data-roll. Inside a label (saves, skills) the click
  // rolls instead of ticking the checkbox.
  document.addEventListener('click', event => {
    const creature = event.target.closest('[data-creature-roll]');
    const combatant = creature && creature.closest('[data-roll-combatant]');
    const page = creature && creature.closest('[data-adventure-id]');
    if (combatant && page) {
      event.preventDefault();
      const request = { roll: creature.dataset.creatureRoll };
      if (event.shiftKey) request.mode = 'advantage';
      else if (event.ctrlKey || event.metaKey) request.mode = 'disadvantage';
      rollCreature(page.dataset.adventureId, combatant.dataset.rollCombatant, request);
      return;
    }
    const target = event.target.closest('[data-roll]');
    if (!target) return;
    const owner = target.closest('[data-roll-character]');
    if (!owner) return;
    event.preventDefault();
    const request = { roll: target.dataset.roll };
    if (event.shiftKey) request.mode = 'advantage';
    else if (event.ctrlKey || event.metaKey) request.mode = 'disadvantage';
    roll(owner.dataset.rollCharacter, request);
  });

  // For the sheet's own buttons that roll after doing something else
  // (Metamagic: Seeking Spell's reroll, Empowered Spell's dice).
  window.grimboldRoll = (characterId, request) => roll(characterId, request);

  // ─── Owlbear Rodeo key ────────────────────────────────────────────────────
  async function showKey() {
    const existing = document.getElementById('dice-key-dialog');
    if (existing) { existing.remove(); return; }
    const box = el('div', { id: 'dice-key-dialog', className: 'dice-key' }, [el('p', { className: 'muted small', text: 'Loading your key…' })]);
    bar.append(box);
    async function load(regenerate) {
      try {
        const response = await fetch('/api/vtt/key', { method: regenerate ? 'POST' : 'GET' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not get your key.');
        const keyInput = el('input', { type: 'text', readonly: true, value: data.key, 'aria-label': 'Your Owlbear key', className: 'dice-formula' });
        const manifest = window.location.origin + '/vtt/manifest.json';
        box.replaceChildren(
          el('p', { className: 'small' }, [el('strong', { text: 'Rolls in Owlbear Rodeo' })]),
          el('ol', { className: 'small dice-steps' }, [
            el('li', {}, ['In Owlbear Rodeo: your profile → Extensions → Add custom extension → ', el('code', { text: manifest })]),
            el('li', { text: 'In a room, open "Grimbold\'s Dice" and paste this key:' })
          ]),
          el('div', { className: 'dice-bar-row' }, [
            keyInput,
            el('button', { type: 'button', className: 'btn btn-small', text: 'Copy', onclick: () => { keyInput.select(); navigator.clipboard && navigator.clipboard.writeText(data.key); } })
          ]),
          el('p', { className: 'muted small' }, ['The key only shows your own rolls. ',
            el('button', { type: 'button', className: 'link-button small', text: 'Make a new key', onclick: () => { if (window.confirm('Make a new key? The old one stops working in Owlbear.')) load(true); } })])
        );
      } catch (error) {
        box.replaceChildren(el('p', { className: 'sheet-message is-error', text: error.message }));
      }
    }
    load(false);
  }
})();

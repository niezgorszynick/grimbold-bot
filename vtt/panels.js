// vtt/panels.js — The parts of the Dice window that can also sit in a window
// of their own (vtt/tray.js, vtt/encounter.js): the dice tray (free rolls)
// and the GM's running encounter. Each part keeps its own state and asks its
// page to redraw (rerender) when it changes; isGm is a function, as the
// player's role can change while the room is open.

import { CHANNEL, store, matchTokens, putInTracker, tokenName, isToken, linkToken } from './shared.js';
import { el } from './ui.js';

// Replaces a container's children, keeping the cursor in a text box (marked
// data-field) through the redraw: the windows redraw on every poll.
export function redraw(container, parts) {
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement : null;
  const field = focused && container.contains(focused) ? focused.dataset.field : null;
  const caret = field && typeof focused.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
  container.replaceChildren(...parts.filter(Boolean));
  if (!field) return;
  const again = container.querySelector('[data-field="' + field + '"]');
  if (!again) return;
  again.focus();
  if (caret) try { again.setSelectionRange(caret[0], caret[1]); } catch { /* number inputs have no caret */ }
}

// ─── The dice tray: free rolls (no character sheet needed) ────────────────
// One click on a die rolls it (with the modifier and Advantage set below);
// the formula box takes anything else ("2d6+3", "4d6kh3"). The panel rolls it
// and keeps it, and the roll goes to everyone in the room (the GM can keep it
// to themself). The GM's rolls show as "DM".
const DICE = [4, 6, 8, 10, 12, 20, 100];

export function createTray(OBR, { rerender, isGm }) {
  const tray = { mode: 'normal', modifier: '', formula: '', label: '', secret: false, busy: false, error: '' };

  async function freeRoll(formula) {
    if (tray.busy) return;
    tray.busy = true;
    tray.error = '';
    rerender();
    try {
      const gm = isGm();
      const response = await fetch(new URL('/vtt/roll', window.location.origin), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: store.key(), formula, label: tray.label, mode: tray.mode, private: gm && tray.secret, roller: gm ? 'DM' : '' })
      });
      const roll = await response.json();
      if (!response.ok) throw new Error(roll.error || 'The panel did not roll it.');
      // At once; the background page's feed sends it too, and every browser skips a roll it has seen.
      await OBR.broadcast.sendMessage(CHANNEL, roll, { destination: 'ALL' });
    } catch (error) {
      tray.error = error.message;
    } finally {
      tray.busy = false;
      rerender();
    }
  }

  const dieFormula = sides => {
    const modifier = Number(tray.modifier) || 0;
    return '1d' + sides + (modifier ? (modifier > 0 ? '+' : '') + modifier : '');
  };

  function view() {
    if (!store.key()) return el('p', { className: 'muted', text: 'Connect your key in the Dice window first.' });
    const input = (attrs, field) => {
      const node = el('input', attrs);
      node.value = tray[field];
      node.dataset.field = field;
      node.addEventListener('input', () => { tray[field] = node.value; });
      return node;
    };
    const mode = el('select', { 'aria-label': 'Advantage', title: 'For d20 rolls' }, [
      el('option', { value: 'normal', text: 'Normal' }),
      el('option', { value: 'advantage', text: 'Advantage' }),
      el('option', { value: 'disadvantage', text: 'Disadvantage' })
    ]);
    mode.value = tray.mode;
    mode.onchange = () => { tray.mode = mode.value; };
    return el('section', { className: 'tray' }, [
      el('div', { className: 'dice-buttons' }, DICE.map(sides => el('button', {
        type: 'button', className: 'die' + (sides === 20 ? ' d20' : ''), text: 'd' + sides,
        title: 'Roll ' + dieFormula(sides), disabled: tray.busy ? true : null,
        onclick: () => freeRoll(dieFormula(sides))
      }))),
      el('div', { className: 'tray-row' }, [
        input({ type: 'number', className: 'modifier', placeholder: '±0', 'aria-label': 'Modifier for the dice buttons', title: 'Added to the dice buttons' }, 'modifier'),
        mode,
        input({ type: 'text', placeholder: 'What for? (optional)', 'aria-label': 'What the roll is for', maxlength: '80', autocomplete: 'off' }, 'label')
      ]),
      el('form', {
        onsubmit: event => {
          event.preventDefault();
          if (tray.formula.trim()) freeRoll(tray.formula.trim());
        }
      }, [
        input({ type: 'text', placeholder: '2d6+3', 'aria-label': 'Dice formula', autocomplete: 'off' }, 'formula'),
        el('button', { type: 'submit', text: tray.busy ? 'Rolling…' : 'Roll', disabled: tray.busy ? true : null })
      ]),
      isGm() ? el('label', { className: 'muted', title: 'Only you (the GM) see it' }, [
        Object.assign(el('input', { type: 'checkbox' }), { checked: tray.secret, onchange: event => { tray.secret = event.target.checked; rerender(); } }),
        ' 🔒 Secret roll (GM only)'
      ]) : null,
      tray.error ? el('p', { className: 'muted', text: tray.error }) : null
    ]);
  }

  return { view };
}

// ─── The GM's running encounter ───────────────────────────────────────────
// Its creatures go into Owlbear's Initiative Tracker, matched to tokens by
// name or linked to one. The background page keeps store.encounters fresh;
// Refresh asks at once.
export function createEncounter(OBR, { rerender, isGm }) {
  let state = { loading: false, error: '', encounters: store.encounters(), note: '' };
  let sceneItems = [];

  async function load() {
    const key = store.key();
    if (!key || !isGm()) return;
    state = { ...state, loading: true, error: '' };
    rerender();
    try {
      const url = new URL('/vtt/encounter', window.location.origin);
      url.searchParams.set('key', key);
      const response = await fetch(url, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The panel did not accept the key.');
      state = { ...state, loading: false, encounters: data.encounters };
      store.setEncounters(data.encounters);
    } catch (error) {
      state = { ...state, loading: false, error: error.message };
    }
    rerender();
  }

  // The background page brought newer encounters.
  function fromStore() {
    state = { ...state, encounters: store.encounters() };
  }

  // The tokens selected on the map join the encounter (matched by name on the
  // server), each linked to its new combatant.
  async function addSelected(encounter) {
    try {
      const selection = (await OBR.player.getSelection()) || [];
      const picked = sceneItems.filter(item => isToken(item) && selection.includes(item.id));
      if (!picked.length) throw new Error('Select the tokens on the map first (drag a box, or Shift-click).');
      const response = await fetch(new URL('/vtt/encounter/' + encounter.id + '/tokens', window.location.origin), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: store.key(), tokens: picked.map(item => ({ id: item.id, name: tokenName(item) })) })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'That did not work.');
      for (const entry of data.added) await linkToken(OBR, { tokenId: entry.tokenId, combatantId: entry.combatantId, characterId: entry.characterId });
      state = { ...state, note: [
        data.added.length ? 'Added: ' + data.added.map(entry => entry.label).join(', ') + '.' : '',
        data.skipped.length ? 'Not added: ' + data.skipped.map(entry => '"' + entry.name + '" (' + entry.reason + ')').join('; ') + '.' : ''
      ].filter(Boolean).join(' ') };
      await load();
    } catch (error) {
      state = { ...state, note: error.message };
      rerender();
    }
  }

  async function chooseToken(entry, tokenId) {
    try {
      await linkToken(OBR, { tokenId: tokenId || null, combatantId: entry.id, characterId: entry.kind === 'pc' ? entry.characterId : null });
      state = { ...state, note: tokenId ? entry.label + ' is linked to its token.' : entry.label + ' has no token now.' };
    } catch (error) {
      state = { ...state, note: 'Could not link the token: ' + error.message };
    }
    rerender();
  }

  // One combatant's token: a list of the scene's tokens, each usable once.
  function tokenPicker(entry, matches) {
    const takenBy = new Map(matches.filter(other => other.token && other !== entry).map(other => [other.token.id, other.label]));
    const select = el('select', { className: 'token-pick', 'aria-label': 'Token for ' + entry.label, title: entry.token && !entry.linked ? 'Matched by name: pick it to link it for good' : 'The token on the map' }, [
      el('option', { value: '', text: '— no token —' }),
      ...sceneItems.filter(isToken).map(item => el('option', {
        value: item.id,
        text: (tokenName(item) || '(unnamed)') + (takenBy.has(item.id) ? ' · ' + takenBy.get(item.id) : ''),
        disabled: takenBy.has(item.id) ? true : null
      }))
    ]);
    select.value = entry.token ? entry.token.id : '';
    select.onchange = () => chooseToken(entry, select.value);
    return select;
  }

  async function addToTracker(matches) {
    const pairs = matches.filter(entry => entry.token && entry.initiative !== null).map(entry => ({ itemId: entry.token.id, initiative: entry.initiative }));
    try {
      await putInTracker(OBR, pairs);
      state = { ...state, note: pairs.length + ' token' + (pairs.length === 1 ? '' : 's') + ' put into the initiative tracker.' };
    } catch (error) {
      state = { ...state, note: 'Could not update the tokens: ' + error.message };
    }
    rerender();
  }

  // header: extra buttons for the title row (the Dice window's "Pop out").
  function view({ header = [] } = {}) {
    if (!store.key()) return el('p', { className: 'muted', text: 'Connect your key in the Dice window first.' });
    if (!isGm()) return el('p', { className: 'muted', text: 'The running encounter is for the GM.' });
    const top = el('div', { className: 'row' }, [
      el('strong', { text: '⚔ Encounter' }),
      el('span', {}, [
        ...header.flatMap(button => [button, ' ']),
        el('button', { type: 'button', className: 'secondary', text: state.loading ? 'Loading…' : 'Refresh', onclick: load })
      ])
    ]);
    if (state.error) return el('section', { className: 'encounter' }, [top, el('p', { className: 'muted', text: state.error })]);
    if (!state.encounters) return el('section', { className: 'encounter' }, [top]);
    if (!state.encounters.length) {
      return el('section', { className: 'encounter' }, [top, el('p', { className: 'muted', text: 'No encounter running in your adventures. Run one on the adventure table in the panel.' })]);
    }
    return el('section', { className: 'encounter' }, [top, ...state.encounters.map(encounter => {
      const matches = matchTokens(sceneItems, encounter.combatants);
      const ready = matches.filter(entry => entry.token && entry.initiative !== null);
      return el('div', {}, [
        el('p', { className: 'muted', text: encounter.adventure + ' — ' + encounter.name }),
        el('ul', { className: 'combatants' }, matches.map(entry => el('li', { className: entry.down ? 'down' : '' }, [
          el('span', { className: 'init', text: entry.initiative === null ? '—' : String(entry.initiative) }),
          el('span', { className: 'who' }, [entry.label, entry.token ? el('span', { className: 'muted', text: entry.linked ? ' 🔗' : ' (by name)' }) : null]),
          tokenPicker(entry, matches)
        ]))),
        el('p', { className: 'muted', text: (store.settings().tracker ? 'Initiative goes into the tracker by itself. ' : '') + '🔗 linked tokens keep working whatever they are called. Pick a token for each, or select tokens on the map and add them:' }),
        el('div', { className: 'row' }, [
          el('button', { type: 'button', className: 'secondary', text: '+ Add selected tokens', title: 'Party members, NPCs and monsters, recognised by their names; each is linked to its token', onclick: () => addSelected(encounter) }),
          el('button', { type: 'button', className: store.settings().tracker ? 'secondary' : null, text: (store.settings().tracker ? 'Put all ' + ready.length + ' in again' : 'Put ' + ready.length + ' into the initiative tracker'), title: 'Sends every initiative to the tracker now (e.g. after changing numbers in Owlbear)', disabled: ready.length ? null : true, onclick: () => addToTracker(matches) })
        ]),
        matches.some(entry => entry.initiative === null) ? el('p', { className: 'muted', text: 'Some have no initiative yet: roll it on the adventure table.' }) : null
      ]);
    }), state.note ? el('p', { className: 'muted', text: state.note }) : null]);
  }

  // The scene's tokens, kept fresh (call once Owlbear is ready).
  async function watchScene() {
    const refresh = items => { sceneItems = items; rerender(); };
    OBR.scene.onReadyChange(async ready => refresh(ready ? await OBR.scene.items.getItems() : []));
    OBR.scene.items.onChange(refresh);
    if (await OBR.scene.isReady()) refresh(await OBR.scene.items.getItems());
  }

  return { view, load, fromStore, watchScene };
}

// The look of both parts (the Dice window and their own windows).
export const PANELS_CSS = `
  .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
  .tray { margin: 0 0 12px; padding: 8px; border-radius: 6px; background: rgba(88, 101, 242, .08); border-left: 3px solid #5865f2; }
  .tray form { display: flex; gap: 6px; margin: 6px 0 4px; }
  .tray input[type=text] { flex: 1; }
  .dice-buttons { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
  .dice-buttons .die { padding: 6px 0; font-weight: bold; background: #3b3e45; }
  .dice-buttons .die.d20 { background: #5865f2; }
  .tray-row { display: grid; grid-template-columns: 52px 100px minmax(0, 1fr); gap: 4px; margin-top: 6px; }
  .tray input, .tray select { min-width: 0; padding: 5px; border-radius: 4px; border: 1px solid #555; background: #222; color: #eee; font: inherit; }
  .encounter { margin: 4px 0 12px; padding: 8px; border-radius: 6px; background: rgba(242, 63, 67, .08); border-left: 3px solid #f23f43; }
  .combatants { list-style: none; margin: 6px 0; padding: 0; display: grid; gap: 2px; }
  .combatants li { padding: 2px 4px; background: none; display: grid; grid-template-columns: 28px minmax(0, 1fr) minmax(0, 1.1fr); align-items: center; gap: 6px; }
  .combatants .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .token-pick { width: 100%; padding: 2px; border-radius: 4px; border: 1px solid #555; background: #222; color: #eee; font: inherit; font-size: 12px; }
  .combatants li.down { opacity: .55; text-decoration: line-through; }
  .init { display: inline-block; min-width: 26px; font-weight: bold; }
  button[disabled] { opacity: .5; cursor: default; }
  .popped { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 0 0 10px; padding: 6px 8px; border-radius: 6px; background: rgba(255, 255, 255, .05); }
`;

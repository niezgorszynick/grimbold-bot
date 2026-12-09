// vtt/popover.js — The "Grimbold's Dice" window in Owlbear Rodeo: connect
// with the key from the panel, see whether it works, and read the roll log.
// The dice tray rolls by hand (free rolls); the GM also sees the running
// encounter of their adventure and puts its creatures into Owlbear's
// Initiative Tracker (vtt/panels.js). The tray, the encounter and the rolls
// each pop out into a window of their own. A running skill challenge has its
// own window (vtt/challenge.js); here, a line that opens it.

import OBR from 'https://cdn.jsdelivr.net/npm/@owlbear-rodeo/sdk@3.1.0/+esm';
import { store, onStoreChange, openChallengeWindow, openWindow, closeWindow } from './shared.js';
import { el, rollList } from './ui.js';
import { createTray, createEncounter, redraw } from './panels.js';

const app = document.getElementById('app');
let isGm = false;
const tray = createTray(OBR, { rerender: () => render(), isGm: () => isGm });
const encounter = createEncounter(OBR, { rerender: () => render(), isGm: () => isGm });

function keyForm() {
  const input = el('input', { type: 'password', placeholder: 'Paste your key from the panel', autocomplete: 'off', 'aria-label': 'Key' });
  return el('form', {
    onsubmit: event => {
      event.preventDefault();
      if (input.value.trim()) store.setKey(input.value.trim());
      render();
    }
  }, [input, el('button', { type: 'submit', text: 'Connect' })]);
}

// A running skill challenge: one line here, the details in its own window.
function challengeLine() {
  const challenges = store.key() ? store.challenges() : [];
  if (!challenges.length) return null;
  return el('div', { className: 'challenge row' }, [
    el('span', {}, ['🎯 ', el('strong', { text: challenges.map(challenge => challenge.name).join(', ') }), ' is running']),
    el('button', { type: 'button', text: 'Open', onclick: () => openChallengeWindow(OBR) })
  ]);
}

// Dice colour: a click on a swatch changes it for this player's next rolls
// (the same setting as the panel's dice bar).
let diceChoices = [];
let colorError = '';
async function loadDiceChoices() {
  try {
    const response = await fetch(new URL('/vtt/dice-color', window.location.origin), { cache: 'no-store' });
    diceChoices = (await response.json()).choices || [];
  } catch (error) {
    diceChoices = [];
  }
  render();
}
async function pickDiceColor(color) {
  try {
    const response = await fetch(new URL('/vtt/dice-color', window.location.origin), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: store.key(), color })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not change the dice colour.');
    colorError = '';
    store.setStatus({ ...(store.status() || {}), diceColor: data.color });
  } catch (error) {
    colorError = error.message;
  }
  render();
}
function diceColorRow() {
  if (!diceChoices.length) return null;
  const current = (store.status() || {}).diceColor;
  return el('div', { className: 'dice-colors' }, [
    el('span', { className: 'muted', text: 'Dice colour: ' }),
    ...diceChoices.map(choice => el('button', {
      type: 'button', className: 'dice-swatch' + (current && current.key === choice.key ? ' is-on' : ''),
      style: `--dice: ${choice.hex}`, title: choice.name + (current && current.key === choice.key ? ' (yours now; click to go back to none)' : ''),
      'aria-label': choice.name + ' dice',
      onclick: () => pickDiceColor(current && current.key === choice.key ? null : choice.key)
    })),
    colorError ? el('span', { className: 'muted', text: ' ' + colorError }) : null
  ]);
}

function render() {
  const key = store.key();
  const status = store.status();
  const settings = store.settings();
  const parts = [];
  if (!key) {
    parts.push(
      el('p', { text: 'Rolls you make on your character sheet in the Grimbold panel show up here for the whole table.' }),
      el('p', { className: 'muted', text: 'In the panel, open your character sheet → dice bar → "Owlbear key", copy it and paste it here.' }),
      keyForm()
    );
  } else {
    const ok = status && status.ok;
    parts.push(el('div', { className: 'status ' + (ok ? 'ok' : status ? 'bad' : '') }, [
      ok ? `Connected as ${status.player}. Your rolls go to everyone in this room.` : status ? status.error : 'Connecting…'
    ]));
    parts.push(el('div', { className: 'row' }, [
      el('span', {}, [
        el('label', {}, [
          Object.assign(el('input', { type: 'checkbox' }), { checked: settings.notify, onchange: event => store.setSettings({ notify: event.target.checked }) }),
          ' Pop-up for each roll'
        ]),
        isGm ? el('label', { title: "Players' initiative rolls set the initiative of the token with their character's name." }, [
          Object.assign(el('input', { type: 'checkbox' }), { checked: settings.tracker, onchange: event => store.setSettings({ tracker: event.target.checked }) }),
          ' Initiative rolls → tracker'
        ]) : null
      ]),
      el('span', {}, [
        el('button', { type: 'button', className: 'secondary', text: 'Clear log', onclick: () => { store.clearLog(); render(); } }), ' ',
        el('button', { type: 'button', className: 'secondary', text: 'Disconnect', onclick: () => { store.setKey(''); render(); } })
      ])
    ]));
    parts.push(diceColorRow());
    if (status && status.ok) {
      parts.push(store.isOut('tray')
        ? poppedLine('🎲 Dice tray', 'tray')
        : el('div', {}, [el('div', { className: 'row' }, [el('strong', { text: 'Dice tray' }), popOutButton('tray', 'The dice tray in a window of its own: move it, resize it, shrink it')]), tray.view()]));
    }
  }
  parts.push(challengeLine());
  if (key && isGm) {
    parts.push(store.isOut('encounter')
      ? poppedLine('⚔ Encounter', 'encounter')
      : encounter.view({ header: [popOutButton('encounter', 'The encounter in a window of its own: move it, resize it, shrink it')] }));
  }
  if (key) {
    parts.push(el('div', { className: 'row' }, [
      el('strong', { text: 'Rolls' }),
      store.isOut('rolls') ? bringBackButton('rolls') : popOutButton('rolls', 'The rolls in a window of their own: move it, resize it, shrink it')
    ]));
  }
  parts.push(rollList(store.log()));
  redraw(app, parts);
}

// ─── Windows of their own ─────────────────────────────────────────────────
function popOutButton(name, title) {
  return el('button', {
    type: 'button', className: 'secondary', text: '⧉ Pop out', title,
    onclick: async () => { store.setOut(name, true); render(); await openWindow(OBR, name); }
  });
}
function bringBackButton(name) {
  return el('button', {
    type: 'button', className: 'secondary', text: '↩ Bring back', title: 'Close its window and show it here again',
    onclick: async () => { store.setOut(name, false); render(); await closeWindow(OBR, name); }
  });
}
// A part that sits in its own window: a line to find it or bring it back.
function poppedLine(label, name) {
  return el('div', { className: 'popped' }, [
    el('span', { className: 'muted', text: label + ' is in its own window.' }),
    el('span', {}, [
      el('button', { type: 'button', className: 'secondary', text: 'Show', title: 'Open the window again (if it was closed by Owlbear)', onclick: () => openWindow(OBR, name) }), ' ',
      bringBackButton(name)
    ])
  ]);
}

onStoreChange(name => {
  if (name === 'key') encounter.load();
  if (name === 'encounters') encounter.fromStore();
  render();
});
render();
loadDiceChoices();
OBR.onReady(async () => {
  isGm = (await OBR.player.getRole()) === 'GM';
  OBR.player.onChange(player => {
    const wasGm = isGm;
    isGm = player.role === 'GM';
    if (isGm && !wasGm) encounter.load();
    render();
  });
  encounter.watchScene();
  encounter.load();
});

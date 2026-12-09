// vtt/encounter.js — The popped-out encounter of Grimbold's Dice (the GM's):
// the same turn order, tokens and initiative tracker as in the Dice window
// (vtt/panels.js), in a window you can move, resize and shrink.

import OBR, { buildShape } from 'https://cdn.jsdelivr.net/npm/@owlbear-rodeo/sdk@3.1.0/+esm';
import { store, onStoreChange } from './shared.js';
import { createFrame } from './frame.js';
import { createEncounter, redraw } from './panels.js';

let isGm = false;
const frame = createFrame({ OBR, buildShape, name: 'encounter', title: '⚔ Encounter', onClose: () => store.setOut('encounter', false) });
const encounter = createEncounter(OBR, { rerender: () => render(), isGm: () => isGm });

function render() {
  const running = store.encounters() || [];
  frame.setSummary(running.length ? running.map(entry => entry.name).join(', ') : '');
  redraw(frame.body, [encounter.view()]);
}

onStoreChange(name => {
  if (name === 'key') encounter.load();
  if (name === 'encounters') encounter.fromStore();
  if (name === 'key' || name === 'encounters' || name === 'settings') render();
});
render();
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

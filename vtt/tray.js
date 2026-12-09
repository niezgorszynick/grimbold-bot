// vtt/tray.js — The popped-out dice tray of Grimbold's Dice: the same free
// rolls as in the Dice window (vtt/panels.js), in a window you can move,
// resize and shrink.

import OBR, { buildShape } from 'https://cdn.jsdelivr.net/npm/@owlbear-rodeo/sdk@3.1.0/+esm';
import { store, onStoreChange } from './shared.js';
import { createFrame } from './frame.js';
import { createTray, redraw } from './panels.js';

let isGm = false;
const frame = createFrame({ OBR, buildShape, name: 'tray', title: '🎲 Dice tray', onClose: () => store.setOut('tray', false) });
const tray = createTray(OBR, { rerender: () => render(), isGm: () => isGm });

function render() {
  const last = store.log().find(roll => roll.mine);
  frame.setSummary(last ? last.label + ' ' + last.total : '');
  redraw(frame.body, [tray.view()]);
}

onStoreChange(name => { if (name === 'key' || name === 'log') render(); });
render();
OBR.onReady(async () => {
  isGm = (await OBR.player.getRole()) === 'GM';
  OBR.player.onChange(player => { isGm = player.role === 'GM'; render(); });
  render();
});

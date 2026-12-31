// public/level-log.js — Keeps the sheet's "Level history" up to date
// (views/levelLog.js) when spells are picked or the character changes.

(function () {
  const root = document.querySelector('.level-log');
  const list = document.getElementById('cs_level_log');
  if (!root || !list) return;
  let stale = false;

  async function load() {
    stale = false;
    try {
      const response = await fetch('/api/characters/' + root.dataset.characterId + '/level-log');
      if (response.ok) list.innerHTML = (await response.json()).html;
    } catch { /* offline: the list stays as it was */ }
  }
  // Folded away: read again only when it is opened.
  window.refreshCharacterLevelLog = () => { if (root.open) load(); else stale = true; };
  root.addEventListener('toggle', () => { if (root.open && stale) load(); });

  // A Fighter's one late Fighting Style replacement.
  const swap = document.getElementById('cs_style_swap');
  if (swap) swap.addEventListener('submit', async event => {
    event.preventDefault();
    const button = swap.querySelector('button');
    const status = swap.querySelector('[role="status"]');
    button.disabled = true;
    try {
      const response = await fetch('/api/characters/' + root.dataset.characterId + '/fighting-style', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ style: swap.elements.style.value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not replace the Fighting Style.');
      window.location.reload(); // AC, attacks and feats follow the style
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  });
})();

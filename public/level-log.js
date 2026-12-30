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
})();

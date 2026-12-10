// public/character-speak.js — "Speak in Discord" on the character sheet: the
// player says something as their character (name and portrait), in the speak
// channel or the thread of any running adventure (the character's own first),
// with files attached if wanted (post-files.js). The same
// posting as the adventure table's (adventureThreads.js). The last place is
// remembered per character in this browser.

(function () {
  const root = document.getElementById('cs_speak');
  if (!root) return;
  const characterId = Number(root.dataset.characterId);
  const KEY = 'speak-place-character-' + characterId;
  const remember = value => {
    try {
      if (value === undefined) return localStorage.getItem(KEY) || '';
      localStorage.setItem(KEY, value);
    } catch (error) { /* private window */ }
    return '';
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    [].concat(children || []).forEach(child => {
      if (child === null || child === undefined || child === false) return;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  async function request(body) {
    const response = await fetch('/api/characters/' + characterId + '/speak', {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not reach Discord.');
    return result;
  }

  const place = el('select', { 'aria-label': 'Send to' }, [el('option', { value: '', text: 'Loading…' })]);
  const text = window.DiscordEditor.create({ placeholder: 'What does your character say? Format it with the buttons, or type Markdown as in Discord.' });
  const status = el('small', { className: 'muted', role: 'status' });
  const files = window.PostFiles.attach(text);
  const send = el('button', { type: 'button', className: 'btn btn-small btn-gold', text: 'Send' });

  // The places load when the card is first opened (and again on each open, so
  // a newly joined adventure shows up).
  async function loadPlaces() {
    try {
      const result = await request();
      const chosen = place.value || remember();
      place.replaceChildren(
        el('option', { value: '', text: result.channel && result.channel.name ? '#' + result.channel.name : 'The roleplay channel' }),
        ...[
          ['Your adventures', result.adventures.filter(adventure => adventure.inParty)],
          ['Other adventures', result.adventures.filter(adventure => !adventure.inParty)]
        ].filter(([, list]) => list.length).map(([label, list]) =>
          el('optgroup', { label }, list.map(adventure => el('option', { value: String(adventure.id), text: adventure.title }))))
      );
      place.value = [...place.options].some(option => option.value === chosen) ? chosen : '';
    } catch (error) {
      status.textContent = error.message;
    }
  }

  send.addEventListener('click', async () => {
    if (text.isEmpty() && !files.hasFiles()) { status.textContent = 'Write a message first.'; return; }
    send.disabled = true;
    status.textContent = 'Sending…';
    try {
      const fileIds = files.hasFiles() ? await files.upload(percent => { status.textContent = 'Uploading… ' + percent + '%'; }) : [];
      if (fileIds.length) status.textContent = 'Sending…';
      const result = await request({ text: text.markdown(), adventureId: place.value ? Number(place.value) : null, fileIds });
      remember(place.value);
      text.clear();
      files.clear();
      status.textContent = 'Sent as ' + result.as + (result.webhook ? '.' : ' (by the bot: it needs the Manage Webhooks permission to use the name itself).');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  });
  text.onSubmit(() => send.click());

  const box = el('details', { className: 'speak-box' }, [
    el('summary', { text: '💬 Speak in Discord' }),
    el('div', { className: 'table-filter' }, [el('label', { className: 'table-filter-level' }, ['Send to ', place])]),
    text.node,
    files.node,
    el('div', { className: 'vitals-actions' }, [send, status])
  ]);
  box.addEventListener('toggle', () => { if (box.open) loadPlaces(); });
  root.replaceChildren(box);
})();

// public/story-threads.js — The Story Threads tab: every storyline is a lane
// with its quests by stage, and a coloured string through all the quests that
// belong to it or touch it. Quests are dragged between lanes and stages, or
// moved from their form. The board refreshes itself while nobody is editing.

(function () {
  const root = document.getElementById('story-threads');
  if (!root) return;
  const SVG = 'http://www.w3.org/2000/svg';
  const STAGES = [['played', 'Played'], ['running', 'Running now'], ['planned', 'Planned'], ['idea', 'Ideas']];
  const REFRESH_MS = 20000;

  let data = null;
  let message = '';
  let dragging = null;     // the quest being dragged
  let busy = false;
  let dmFilter = '';       // a player's id, or 'none' for quests without a DM
  let showResolved = false;
  const unfolded = new Set(); // quests whose spoilers are shown
  // Quests and storylines' facts start folded; what this DM opened, until they leave the page.
  const openQuests = new Set();
  const openCanon = new Set();
  const flip = (set, id) => { if (set.has(id)) set.delete(id); else set.add(id); render(); };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    });
    [].concat(children || []).forEach(child => { if (child) node.append(child); });
    return node;
  }

  async function api(path, body) {
    const response = await fetch('/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The server answered ' + response.status + '; try again.');
    return result;
  }

  // A change made on the board itself; forms show their own errors.
  async function change(path, body) {
    busy = true;
    try {
      data = await api(path, body);
      message = '';
    } catch (error) {
      message = error.message;
    }
    busy = false;
    render();
  }

  const threadById = id => data.threads.find(thread => thread.id === id);
  const visibleThreads = () => data.threads.filter(thread => showResolved || !thread.resolved);
  const questsOn = thread => data.quests.filter(quest => quest.threadId === thread.id || quest.touches.includes(thread.id));

  // ─── The board ────────────────────────────────────────────────────────
  function render() {
    const board = el('div', { className: 'story-board' }, [
      el('div', { className: 'story-stages', 'aria-hidden': 'true' }, STAGES.map(([, label]) => el('span', { text: label }))),
      ...visibleThreads().map(lane)
    ]);
    const strings = document.createElementNS(SVG, 'svg');
    strings.setAttribute('class', 'story-strings');
    strings.setAttribute('aria-hidden', 'true');
    board.prepend(strings);
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const old = root.querySelector('.story-scroll');
    const scrolled = old ? old.scrollLeft : 0;
    const scroller = el('div', { className: 'story-scroll' }, board);
    root.replaceChildren(...[
      head(),
      message && el('div', { className: 'alert red', role: 'alert', text: message }),
      unplaced(),
      data.threads.length ? scroller : el('p', { className: 'muted', text: 'No storylines yet. Add the first one.' })
    ].filter(Boolean));
    scroller.scrollLeft = scrolled;
    const again = focused && root.querySelector('[data-key="' + focused + '"]');
    if (again) again.focus({ preventScroll: true });
    drawStrings();
    boardSize.disconnect();
    boardSize.observe(board);
  }

  function head() {
    const people = data.dms.filter(dm => data.quests.some(quest => quest.dmId === dm.id));
    const filter = el('select', { id: 'story-dm', onchange: event => { dmFilter = event.target.value; render(); } }, [
      el('option', { value: '', text: 'Everyone' }),
      ...people.map(dm => el('option', { value: dm.id, text: dm.name })),
      el('option', { value: 'none', text: 'Needs a DM' })
    ]);
    filter.value = dmFilter;
    if (filter.selectedIndex < 0) { dmFilter = ''; filter.value = ''; }
    const resolved = data.threads.filter(thread => thread.resolved).length;
    return el('div', { className: 'story-head' }, [
      el('h3', { text: 'Story threads' }),
      el('label', { className: 'small' }, ['Highlight ', filter]),
      resolved > 0 && el('label', { className: 'small' }, [
        el('input', { type: 'checkbox', id: 'story-resolved', checked: showResolved, onchange: event => { showResolved = event.target.checked; render(); } }),
        ' Show resolved (' + resolved + ')'
      ]),
      el('button', { type: 'button', className: 'btn btn-secondary', text: 'New storyline', onclick: () => threadForm(null) }),
      data.threads.length > 0 && el('button', { type: 'button', className: 'btn', text: 'New quest', onclick: () => questForm({}) })
    ]);
  }

  // Running adventures nobody has put on the board.
  function unplaced() {
    if (!data.threads.length) return null;
    const placed = new Set(data.quests.map(quest => quest.adventure && quest.adventure.id));
    const list = data.adventures.filter(adventure => adventure.status === 'active' && !placed.has(adventure.id));
    if (!list.length) return null;
    return el('div', { className: 'story-unplaced' }, [
      el('span', { className: 'muted small', text: 'Running, not on the board:' }),
      ...list.map(adventure => el('button', {
        type: 'button', className: 'btn btn-small btn-secondary', title: 'Put this adventure on the board',
        text: '+ ' + adventure.title + (adventure.dm ? ' (' + adventure.dm + ')' : ''),
        onclick: () => questForm({ adventure, title: adventure.title })
      }))
    ]);
  }

  function lane(thread) {
    const running = questsOn(thread).filter(quest => quest.stage === 'running');
    const own = data.quests.filter(quest => quest.threadId === thread.id);
    const canonOpen = openCanon.has(thread.id);
    const allOpen = own.every(quest => openQuests.has(quest.id)) && (!thread.canon || canonOpen);
    const toggleAll = () => {
      const set = allOpen ? 'delete' : 'add';
      own.forEach(quest => openQuests[set](quest.id));
      openCanon[set](thread.id);
      render();
    };
    const runners = new Set(running.map(quest => quest.dmId || 'quest-' + quest.id));
    return el('section', { className: 'story-lane story-' + thread.color + (thread.resolved ? ' is-resolved' : ''), 'aria-label': thread.name }, [
      el('header', {}, [
        el('div', { className: 'story-lane-title' }, [
          el('h4', { text: thread.name + (thread.resolved ? ' (resolved)' : '') }),
          el('button', { type: 'button', className: 'btn btn-small btn-secondary', text: 'Edit', 'aria-label': 'Edit ' + thread.name, onclick: () => threadForm(thread) }),
          (own.length > 0 || thread.canon) && el('button', {
            type: 'button', className: 'btn btn-small btn-secondary', 'data-key': 'all-' + thread.id, onclick: toggleAll,
            text: allOpen ? 'Collapse all' : 'Expand all', 'aria-label': (allOpen ? 'Collapse' : 'Expand') + ' everything in ' + thread.name
          }),
          thread.summary && el('p', { className: 'muted', text: thread.summary })
        ]),
        el('div', { className: 'story-canon' }, thread.canon
          ? [
            el('button', { type: 'button', className: 'story-fold', 'data-key': 'canon-' + thread.id, 'aria-expanded': String(canonOpen), text: 'Stays true', onclick: () => flip(openCanon, thread.id) }),
            canonOpen && el('p', { text: thread.canon })
          ]
          : el('p', { className: 'muted', text: 'Nothing agreed yet. Use Edit to note what every DM should keep true.' })),
        runners.size > 1 && el('p', { className: 'story-clash', text: 'Running at the same time: ' + running.map(quest => quest.title + ' (' + (quest.dm || 'no DM') + ')').join(', ') + '. Agree on what each may change.' })
      ]),
      el('div', { className: 'story-cells' }, STAGES.map(([stage, label]) => cell(thread, stage, label)))
    ]);
  }

  function cell(thread, stage, label) {
    const quests = data.quests.filter(quest => quest.threadId === thread.id && quest.stage === stage);
    const node = el('div', { className: 'story-cell', role: 'group', 'aria-label': thread.name + ', ' + label }, [
      ...quests.map(questCard),
      el('button', { type: 'button', className: 'story-add', text: '+ Quest', 'aria-label': 'Add a quest to ' + thread.name + ', ' + label, onclick: () => questForm({ threadId: thread.id, stage }) })
    ]);
    node.addEventListener('dragover', event => {
      if (!dragging) return;
      event.preventDefault();
      node.classList.add('is-target');
    });
    node.addEventListener('dragleave', event => { if (!node.contains(event.relatedTarget)) node.classList.remove('is-target'); });
    node.addEventListener('drop', event => {
      if (!dragging) return;
      event.preventDefault();
      const quest = dragging;
      dragging = null;
      const before = [...node.querySelectorAll('.story-quest')].find(card => {
        const box = card.getBoundingClientRect();
        return Number(card.dataset.id) !== quest.id && event.clientY < box.top + box.height / 2;
      });
      change('/story-quests/' + quest.id + '/move', { threadId: thread.id, stage, beforeId: before ? Number(before.dataset.id) : null });
    });
    return node;
  }

  function questCard(quest) {
    const dimmed = dmFilter && (dmFilter === 'none' ? quest.dmId : String(quest.dmId) !== dmFilter);
    const threads = [quest.threadId, ...quest.touches].map(threadById);
    const others = threads.slice(1).map(thread => thread.name);
    const open = openQuests.has(quest.id);
    const folded = quest.spoiler && quest.note && !unfolded.has(quest.id);
    return el('article', {
      className: 'story-quest' + (dimmed ? ' is-dimmed' : '') + (quest.stage === 'idea' ? ' is-idea' : ''), 'data-id': quest.id, draggable: 'true',
      ondragstart: event => { dragging = quest; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', quest.title); },
      ondragend: () => { dragging = null; root.querySelectorAll('.is-target').forEach(node => node.classList.remove('is-target')); }
    }, [
      el('span', { className: 'story-pins', 'aria-hidden': 'true' }, threads.map(thread => el('i', { className: 'story-pin story-' + thread.color, 'data-thread': thread.id }))),
      el('button', { type: 'button', className: 'story-quest-title story-fold', 'data-key': 'quest-' + quest.id, 'aria-expanded': String(open), text: quest.title, onclick: () => flip(openQuests, quest.id) }),
      open && (folded
        ? el('button', { type: 'button', className: 'story-spoiler', text: 'Spoilers. Show', onclick: () => { unfolded.add(quest.id); render(); } })
        : quest.note && el('p', { text: quest.note })),
      open && others.length > 0 && el('p', { className: 'story-touches', text: 'Also touches ' + others.join(', ') }),
      el('footer', {}, [
        el('span', { className: quest.dm ? '' : 'story-no-dm', text: quest.dm || 'Needs a DM' }),
        open && quest.adventure && el('a', {
          href: quest.adventure.status === 'active' ? '/admin?tab=adventures&table=' + quest.adventure.id : '/admin?tab=adventures',
          draggable: 'false', title: quest.adventure.title, text: quest.adventure.status === 'cancelled' ? 'Cancelled adventure' : 'Adventure'
        }),
        open && el('button', { type: 'button', className: 'story-quest-edit', text: 'Edit', 'aria-label': 'Edit ' + quest.title, onclick: () => questForm(quest) })
      ])
    ]);
  }

  // ─── The strings ──────────────────────────────────────────────────────
  // From pin to pin, in the order the story goes: by stage, then down the board.
  function drawStrings() {
    const board = root.querySelector('.story-board');
    if (!board) return;
    const svg = board.querySelector('.story-strings');
    const origin = board.getBoundingClientRect();
    svg.setAttribute('viewBox', '0 0 ' + origin.width + ' ' + origin.height);
    svg.replaceChildren(...visibleThreads().map(thread => {
      const points = [...board.querySelectorAll('.story-pin[data-thread="' + thread.id + '"]')].map(pin => {
        const box = pin.getBoundingClientRect();
        const quest = data.quests.find(entry => entry.id === Number(pin.closest('.story-quest').dataset.id));
        const x = box.left - origin.left + box.width / 2;
        // The control point that brings a curve 13 px left of the card, into the gap between columns.
        const gap = pin.closest('.story-quest').getBoundingClientRect().left - origin.left - 13;
        return { x, bow: x - (x - gap) / 0.75, y: box.top - origin.top + box.height / 2, stage: STAGES.findIndex(([stage]) => stage === quest.stage) };
      }).sort((a, b) => a.stage - b.stage || a.y - b.y);
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('class', 'story-' + thread.color);
      if (!points.length) return path;
      let d = 'M0 ' + points[0].y + ' L' + points[0].x + ' ' + points[0].y;
      points.slice(1).forEach((point, index) => {
        const from = points[index];
        const same = point.stage === from.stage;
        const reach = (point.x - from.x) / 2;
        // Within one stage the string bows out to the left; to the next it swings across.
        d += ' C' + (same ? from.bow : from.x + reach) + ' ' + from.y + ' ' + (same ? point.bow : point.x - reach) + ' ' + point.y + ' ' + point.x + ' ' + point.y;
      });
      path.setAttribute('d', d);
      return path;
    }));
  }
  const boardSize = new ResizeObserver(drawStrings);

  // ─── Forms ────────────────────────────────────────────────────────────
  let fieldId = 0;
  function field(label, control, hint) {
    control.id = 'story-field-' + (fieldId += 1);
    return el('div', { className: 'story-field' }, [el('label', { for: control.id, text: label }), control, hint && el('span', { className: 'muted small', text: hint })]);
  }
  function select(options, value) {
    const node = el('select', {}, options.map(([key, label]) => el('option', { value: key, text: label })));
    node.value = value === undefined || value === null ? '' : String(value);
    return node;
  }
  function textarea(value, rows, max) {
    const node = el('textarea', { rows, maxlength: max });
    node.value = value || '';
    return node;
  }

  // fields: nodes; read(): the body to save; remove: { path, question } to offer Delete.
  function openForm(title, fields, path, read, remove) {
    const error = el('div', { className: 'alert red', role: 'alert', hidden: true });
    const send = async (target, body) => {
      busy = true;
      try {
        data = await api(target, body);
        message = '';
        dialog.close();
        render();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      }
      busy = false;
    };
    const form = el('form', { onsubmit: event => { event.preventDefault(); if (!busy) send(path, read()); } }, [
      el('h3', { text: title }), error, ...fields,
      el('div', { className: 'story-form-actions' }, [
        el('button', { type: 'submit', className: 'btn btn-green', text: 'Save' }),
        el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onclick: () => dialog.close() }),
        remove && el('button', { type: 'button', className: 'btn btn-red', text: 'Delete', onclick: () => { if (!busy && confirm(remove.question)) send(remove.path, {}); } })
      ])
    ]);
    const dialog = el('dialog', { className: 'card story-dialog', 'aria-label': title, onclose: () => dialog.remove() }, form);
    document.body.append(dialog);
    dialog.showModal();
  }

  function threadForm(thread) {
    const value = thread || { color: data.colors.find(color => !data.threads.some(entry => entry.color === color)) };
    const name = el('input', { type: 'text', maxlength: 60, required: true, value: value.name });
    const color = select(data.colors.map(entry => [entry, entry[0].toUpperCase() + entry.slice(1)]), value.color || data.colors[0]);
    const summary = textarea(value.summary, 2, 500);
    const canon = textarea(value.canon, 5, 2000);
    const resolved = el('input', { type: 'checkbox', checked: Boolean(value.resolved) });
    openForm(thread ? 'Edit storyline' : 'New storyline', [
      field('Name', name), field('String colour', color), field('What it is about', summary),
      field('What stays true', canon, 'Facts no DM changes alone: who is alive, what the villain wants, what the players know.'),
      thread && el('label', {}, [resolved, ' Resolved: this storyline has ended'])
    ].filter(Boolean), '/story-threads' + (thread ? '/' + thread.id : ''), () => ({
      name: name.value, color: color.value, summary: summary.value, canon: canon.value, resolved: resolved.checked, version: value.version
    }), thread && { path: '/story-threads/' + thread.id + '/delete', question: 'Delete the storyline "' + thread.name + '"?' });
  }

  function questForm(quest) {
    const placed = new Map(data.quests.filter(entry => entry.adventure && entry.id !== quest.id).map(entry => [entry.adventure.id, entry]));
    const free = data.adventures.filter(adventure => !placed.has(adventure.id));
    // A cancelled adventure is not in the list, but stays linked until a DM changes it.
    if (quest.adventure && !free.some(adventure => adventure.id === quest.adventure.id)) free.unshift(quest.adventure);
    const title = el('input', { type: 'text', maxlength: 120, required: true, value: quest.title });
    const thread = select(data.threads.map(entry => [entry.id, entry.name]), quest.threadId || (visibleThreads()[0] || data.threads[0]).id);
    const boxes = data.threads.map(entry => ({ id: entry.id, box: el('input', { type: 'checkbox', checked: (quest.touches || []).includes(entry.id) }), name: entry.name }));
    const touches = el('fieldset', { className: 'story-touch-boxes' }, [
      el('legend', { text: 'Also touches' }), ...boxes.map(({ box, name }) => el('label', {}, [box, ' ' + name]))
    ]);
    const adventure = select([['', 'None'], ...free.map(entry => [entry.id, entry.title + (entry.status === 'active' ? ' (running)' : entry.status === 'cancelled' ? ' (cancelled)' : '')])], quest.adventure && quest.adventure.id);
    const stage = select(STAGES, quest.stage || 'idea');
    const dm = select([['', 'Needs a DM'], ...data.dms.map(entry => [entry.id, entry.name])], quest.dmId);
    const note = textarea(quest.note, 5, 2000);
    const spoiler = el('input', { type: 'checkbox', checked: Boolean(quest.spoiler) });
    const follow = el('p', { className: 'muted small' });
    // The quest's own storyline is not one it "also" touches; an adventure sets the stage and its DM.
    const sync = () => {
      boxes.forEach(({ id, box }) => { box.parentNode.hidden = String(id) === thread.value; });
      touches.hidden = boxes.length < 2;
      const linked = free.find(entry => String(entry.id) === adventure.value);
      const follows = Boolean(linked) && linked.status !== 'cancelled';
      if (follows) stage.value = linked.status === 'active' ? 'running' : 'played';
      stage.disabled = follows;
      const linkedDm = linked && (linked.dm || (quest.adventure && quest.adventure.id === linked.id && quest.dm));
      dm.disabled = Boolean(linkedDm);
      if (linkedDm) dm.value = (data.dms.find(entry => entry.name === linkedDm) || { id: '' }).id;
      follow.textContent = follows ? 'Follows the adventure: it moves to Played when the adventure ends.' : '';
    };
    thread.addEventListener('change', sync);
    adventure.addEventListener('change', () => {
      const linked = free.find(entry => String(entry.id) === adventure.value);
      if (linked && !title.value.trim()) title.value = linked.title;
      sync();
    });
    openForm(quest.id ? 'Edit quest' : 'New quest', [
      field('Title', title), field('Storyline', thread), touches, field('Adventure in the panel', adventure), follow,
      field('Where it stands', stage), field('DM', dm),
      field('Note for the other DMs', note), el('label', {}, [spoiler, ' Spoilers: fold the note, for DMs who play in this quest']),
      quest.updatedBy && el('p', { className: 'muted small', text: 'Last changed by ' + quest.updatedBy })
    ].filter(Boolean), '/story-quests' + (quest.id ? '/' + quest.id : ''), () => ({
      title: title.value, threadId: Number(thread.value), touches: boxes.filter(({ box }) => box.checked).map(({ id }) => id),
      adventureId: Number(adventure.value) || null, stage: stage.value, dmId: Number(dm.value) || null,
      note: note.value, spoiler: spoiler.checked, version: quest.version
    }), quest.id && { path: '/story-quests/' + quest.id + '/delete', question: 'Delete the quest "' + quest.title + '" from the board? A linked adventure is kept.' });
    sync();
  }

  // ─── Loading ──────────────────────────────────────────────────────────
  // Not while a DM is choosing, typing, dragging or saving.
  const idle = () => !busy && !dragging && !document.hidden && !document.querySelector('.story-dialog') && !(root.contains(document.activeElement) && document.activeElement.matches('select, input'));
  async function refresh() {
    if (!idle()) return;
    try {
      const fresh = await api('/story-threads');
      if (!idle() || JSON.stringify(fresh) === JSON.stringify(data)) return;
      data = fresh;
      render();
    } catch (error) {
      if (!data) root.textContent = error.message;
    }
  }
  refresh();
  setInterval(refresh, REFRESH_MS);
  document.addEventListener('visibilitychange', refresh);
}());

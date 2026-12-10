// public/character-spells.js — Spellcasting on the character sheet: choosing
// cantrips and prepared spells, the Wizard's spellbook, casting (spending a
// slot, a free use or as a ritual) and concentration. The server enforces the
// rules; this page only offers what it allows.

(function () {
  const root = document.getElementById('cs_spells');
  if (!root) return;
  const characterId = Number(root.dataset.characterId);
  const viewerIsDm = root.dataset.isAdmin === 'true';
  const ABILITY = { int: 'INT', wis: 'WIS', cha: 'CHA' };
  const EVENT_TEXT = {
    concentrationReplaced: 'Your previous concentration ended.',
    freeCast: 'Free casting used (returns after a Long Rest).',
    atWill: 'Cast at will (no slot).',
    ritual: 'Cast as a Ritual (takes 10 minutes longer, no slot).'
  };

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
  const button = (text, onclick, className = 'btn btn-small') => el('button', { type: 'button', className, text, onclick });
  const signed = n => (n >= 0 ? '+' : '') + n;
  const levelLabel = level => (level === 0 ? 'Cantrips' : 'Level ' + level);

  // Minimal Markdown for spell text: paragraphs, **bold**, *italic*, bullets.
  // Paragraphs, **bold**, *italic*, bullets and tables (public/rules-text.js).
  function renderText(text, options) {
    if (window.renderRulesText) return window.renderRulesText(text, undefined, options);
    const wrap = el('div', { className: 'spell-text' });
    wrap.append(el('p', { text: String(text || '') }));
    return wrap;
  }

  let view = null;
  let catalog = {};
  let message = '';
  let isError = false;
  let editing = null; // source key being edited
  // A buff spell waiting for its targets: { key, source, spell, how, chosen: Set }.
  let picking = null;
  // Unsaved ability changes on the sheet, as modifier changes: { wis: 1 }.
  let abilityDeltas = {};
  const shift = source => abilityDeltas[source.ability] || 0;
  // Picks from a save the server refused: kept so the player can fix them.
  let draft = null; // { key, cantrips, prepared, book, error }
  let editingInvocations = false;
  let invocationTexts = {};
  let creationRules = null; // origin feats, skills and tools for Lessons of the First Ones
  const openDetails = new Set();
  // The cast option picked in each spell's dropdown (key → index), kept
  // through redraws so its dice stay at that slot level.
  const chosenCast = new Map();
  // Metamagic picked for each spell row before casting (key → { names, type }).
  const chosenMeta = new Map();
  let editingMetamagic = false;

  // The spell's dice as roll links, scaled to slotLevel (view.spellDice from
  // rules/spellDice.js); the server rolls the same n-th dice.
  function diceLinks(source, spell, slotLevel) {
    const levels = (view.spellDice && view.spellDice[source.key] || {})[spell.name];
    const formulas = levels && (levels[spell.level === 0 ? 0 : slotLevel] || levels[spell.level]);
    if (!formulas) return null;
    return (token, index) => {
      const formula = formulas[index];
      if (!formula) return null;
      const scaled = formula !== token.replace(/\s+/g, '');
      return el('button', {
        type: 'button', className: 'roll-link spell-dice',
        'data-roll': 'spelldice:' + source.key + '|' + spell.name + '|' + slotLevel + '|' + index,
        title: 'Roll ' + formula + (spell.level ? ' (level ' + slotLevel + ' slot)' : '') + (scaled ? '; the text says ' + token : ''),
        text: formula
      });
    };
  }

  function field(label, control) {
    return el('label', { className: 'creator-field' }, [el('span', { text: label }), control]);
  }

  function selectOf(values, placeholder, labels) {
    const select = el('select');
    select.add(new Option(placeholder, ''));
    values.forEach(value => select.add(new Option(labels ? labels[value] : value, value)));
    return select;
  }

  // Exactly `count` picks from `options`.
  function checkboxGroup(options, count, label) {
    const grid = el('div', { className: 'creator-choice-grid' });
    const status = el('small', { className: 'muted' });
    const inputs = options.map(option => {
      const input = el('input', { type: 'checkbox', value: option });
      grid.append(el('label', { className: 'creator-check' }, [input, el('span', { text: option })]));
      return input;
    });
    const value = () => inputs.filter(input => input.checked).map(input => input.value);
    const refresh = () => {
      const picked = value().length;
      inputs.forEach(input => { input.disabled = !input.checked && picked >= count; });
      status.textContent = label + ': ' + picked + ' / ' + count;
    };
    grid.addEventListener('change', refresh);
    refresh();
    return { element: el('div', { className: 'creator-choice' }, [status, grid]), value };
  }

  async function request(method, body) {
    const response = await fetch('/api/characters/' + characterId + '/spells', {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update spells.');
    return result;
  }

  // The Root DM and chosen players may grant any spell, in debug mode.
  let canGrant = false;
  const debugToggle = document.getElementById('cs_debug');
  const debugOn = () => Boolean(debugToggle && debugToggle.checked);
  if (debugToggle) debugToggle.addEventListener('change', () => render());

  async function act(body, describe) {
    try {
      const result = await request('POST', body);
      view = result.spells;
      message = describe ? describe(result) : '';
      isError = false;
      if (window.refreshCharacterVitals) window.refreshCharacterVitals();
      return true;
    } catch (error) {
      message = error.message;
      isError = true;
      return false;
    } finally {
      render();
    }
  }

  // Ways to cast a leveled spell from this source right now.
  function castOptions(source, spell) {
    const options = [];
    const free = source.freeLeft[spell.name];
    const cost = source.resourceCosts && source.resourceCosts[spell.name];
    // An item's spell: at the item's level, while its uses or charges last.
    const itemLevel = source.castLevels && source.castLevels[spell.name];
    if (cost && cost.left !== undefined && cost.left < cost.amount) return options;
    if (cost) options.push({ label: (itemLevel && itemLevel > spell.level ? 'Level ' + itemLevel + ', for ' : 'For ') + cost.label, value: { free: true, level: itemLevel || undefined } });
    else if (itemLevel && itemLevel > spell.level && free === 'atWill') options.push({ label: 'Level ' + itemLevel + ', at will', value: { free: true, level: itemLevel } });
    else if (free === 'atWill') options.push({ label: 'At will (no slot)', value: { free: true } });
    else if (free > 0) options.push({ label: 'Free (' + free + ' left until Long Rest)', value: { free: true } });
    // Invocation spells are only ever cast without a slot.
    if (source.slotless) return options;
    if (spell.ritual) options.push({ label: 'As a Ritual (no slot)', value: { ritual: true } });
    for (const slot of view.slots) {
      if (slot.level >= spell.level && slot.total - slot.spent > 0) {
        options.push({ label: 'Level ' + slot.level + ' slot (' + (slot.total - slot.spent) + ' left)', value: { slotLevel: slot.level } });
      }
    }
    if (view.pact && view.pact.slotLevel >= spell.level && view.pact.count - view.pact.spent > 0) {
      options.push({ label: 'Pact slot, level ' + view.pact.slotLevel + ' (' + (view.pact.count - view.pact.spent) + ' left)', value: { pact: true } });
    }
    return options;
  }

  // Bless, Haste, ...: choose who gets it first (yourself and/or party members).
  function startCast(source, spell, how) {
    const buff = view.buffs && view.buffs[spell.name];
    if (!buff || buff.selfOnly) return cast(source, spell, how);
    const self = (view.buffTargets || []).find(target => target.self);
    picking = { key: source.key + '|' + spell.name, source, spell, how, chosen: new Set(self ? [self.id] : []) };
    render();
  }

  function slotLevelOf(spell, how) {
    if (how.level) return how.level;
    if (how.slotLevel) return how.slotLevel;
    if (how.pact && view.pact) return view.pact.slotLevel;
    return spell.level;
  }

  function targetPicker() {
    const { source, spell, how, chosen } = picking;
    const buff = view.buffs[spell.name];
    // Twinned Spell: the spell's effective level rises by 1.
    const twinned = (how.metamagic || []).includes('Twinned Spell');
    const max = buff.maxBySlot[Math.min(9, slotLevelOf(spell, how) + (twinned ? 1 : 0))] || 1;
    const boxes = (view.buffTargets || []).map(target => {
      const box = el('input', { type: 'checkbox' });
      box.checked = chosen.has(target.id);
      box.disabled = !box.checked && chosen.size >= max;
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(target.id); else chosen.delete(target.id);
        render();
      });
      return el('label', { className: 'spell-target' }, [box, ' ' + target.name + (target.self ? ' (you)' : '')]);
    });
    return el('div', { className: 'spell-targets' }, [
      el('p', { className: 'small' }, [
        el('strong', { text: 'Who gets ' + spell.name + '? ' }),
        el('span', { className: 'muted', text: (max >= 99 ? 'Any number' : 'Up to ' + max) + '. ' + buff.text })
      ]),
      (view.buffTargets || []).length > 1 ? null : el('p', { className: 'muted small', text: 'Party members appear here while you are in a running adventure together.' }),
      el('div', { className: 'spell-target-list' }, boxes),
      el('p', {}, [
        button('Cast on ' + chosen.size, () => {
          const targets = [...chosen];
          picking = null;
          cast(source, spell, Object.assign({}, how, { targets }));
        }),
        ' ',
        button('Cancel', () => { picking = null; render(); }, 'btn btn-small btn-secondary')
      ])
    ]);
  }

  function cast(source, spell, how) {
    act(Object.assign({ action: 'cast', source: source.key, spell: spell.name }, how), result => {
      const via = how.pact ? ' with a Pact slot' : how.slotLevel ? ' with a level ' + how.slotLevel + ' slot' : '';
      const meta = result.metamagic
        ? ' (' + result.metamagic.names.join(', ') + (result.metamagic.transmuteTo ? ' → ' + result.metamagic.transmuteTo : '') + '; ' +
          result.metamagic.cost + ' Sorcery Point' + (result.metamagic.cost === 1 ? '' : 's') + ')'
        : '';
      const parts = ['Cast ' + spell.name + via + meta + (result.targets && result.targets.length ? ' on ' + result.targets.join(', ') : '') + '.'];
      if (result.metamagic && result.metamagic.names.includes('Quickened Spell')) parts.push('As a Bonus Action.');
      if (result.metamagic && result.metamagic.names.includes('Twinned Spell')) parts.push('Its effective level is ' + result.slotLevel + '.');
      chosenMeta.delete(source.key + '|' + spell.name);
      result.events.forEach(event => { if (EVENT_TEXT[event]) parts.push(EVENT_TEXT[event]); });
      if (result.events.includes('concentrating')) parts.push('Concentrating on ' + spell.name + '.');
      // False Life, Armor of Agathys.
      if (result.tempHp) {
        parts.push(result.tempHp.hadMore
          ? 'Rolled ' + result.tempHp.rolled + ' Temporary HP (' + result.tempHp.text + '), but you already have ' + result.tempHp.kept + ' (they do not stack).'
          : 'You have ' + result.tempHp.kept + ' Temporary HP (' + result.tempHp.text + (result.tempHp.maximized ? ', the highest roll: Fiendish Vigor' : '') + ').');
        if (window.refreshCharacterVitals) window.refreshCharacterVitals();
      }
      // E.g. a Death Point's extra effect.
      if (result.note) parts.push(result.note);
      return parts.join(' ');
    });
  }

  // What a spell rolls, on its line even when folded: a spell attack (with
  // its bonus) or the save its targets make (with the DC), and its dice
  // (damage or healing), scaled to the slot chosen to cast it.
  const SAVE_ABILITY = { Strength: 'STR', Dexterity: 'DEX', Constitution: 'CON', Intelligence: 'INT', Wisdom: 'WIS', Charisma: 'CHA' };
  function quickRolls(source, spell, slotLevel) {
    const text = String(spell.description || '');
    const parts = [];
    if (/\bspell attack\b/i.test(text)) {
      parts.push(el('button', {
        type: 'button', className: 'roll-link spell-quick-attack', 'data-roll': 'spell:' + source.key,
        title: 'Roll the spell attack for ' + spell.name + (source.innateSorcery ? ' (Advantage: Innate Sorcery)' : ''),
        text: '🎯 ' + signed(source.attackBonus + shift(source)) + (source.innateSorcery ? ' Adv' : '')
      }));
    }
    const save = text.match(/\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/);
    if (save) parts.push(el('span', { className: 'spell-quick-save', title: 'Targets make a ' + save[1] + ' saving throw against your spell save DC', text: 'DC ' + (source.saveDc + shift(source)) + ' ' + SAVE_ABILITY[save[1]] }));
    const link = diceLinks(source, spell, slotLevel);
    if (link) {
      const seen = new Set();
      [...text.matchAll(/\b(\d+)d(\d+)\b(?:\s*\+\s*(\d+)\b)?/g)].forEach((match, index) => {
        const node = link(match[0], index);
        if (!node || seen.has(node.textContent) || seen.size >= 2) return;
        seen.add(node.textContent);
        const type = text.slice(match.index + match[0].length).match(/^\s+(Acid|Bludgeoning|Cold|Fire|Force|Lightning|Necrotic|Piercing|Poison|Psychic|Radiant|Slashing|Thunder) damage/);
        if (type) node.textContent += ' ' + type[1];
        parts.push(node);
      });
    }
    return parts.length ? el('span', { className: 'spell-quick' }, parts) : null;
  }

  function spellRow(source, name, { canCast = true, extraTag } = {}) {
    const spell = catalog[name] || { name, level: 0, description: 'This spell is not in the spell list file.' };
    const key = source.key + '|' + name;
    const tags = [
      spell.ritual ? 'Ritual' : null,
      spell.concentration ? 'Concentration' : null,
      spell.castingTime ? spell.castingTime.split(',')[0] : null,
      // Domain, oath, circle, patron and origin spells.
      source.kind === 'class' && (source.alwaysPrepared || []).includes(name) ? 'Always prepared (' + ((source.alwaysPreparedFrom || {})[name] || source.alwaysPreparedLabel) + ')' : null,
      extraTag
    ].filter(Boolean);
    const controls = el('span', { className: 'spell-cast' });
    // The slot level the dice in the text are shown at: the dropdown's choice.
    let diceLevel = spell.level;
    if (canCast) {
      const meta = metamagicPicker(source, spell);
      const withMeta = how => (meta ? Object.assign({}, how, meta.read()) : how);
      if (meta) controls.append(meta.element);
      if (spell.level === 0) {
        controls.append(button('Cast', () => startCast(source, spell, withMeta({}))));
      } else {
        const options = castOptions(source, spell);
        if (options.length) {
          const select = el('select', { 'aria-label': 'How to cast ' + spell.name });
          options.forEach((option, index) => select.add(new Option(option.label, String(index))));
          const picked = chosenCast.get(key);
          if (picked !== undefined && picked < options.length) select.value = String(picked);
          diceLevel = slotLevelOf(spell, options[Number(select.value)].value);
          // Another slot level changes the dice in the text.
          select.addEventListener('change', () => { chosenCast.set(key, Number(select.value)); render(); });
          controls.append(select, button('Cast', () => startCast(source, spell, withMeta(options[Number(select.value)].value))));
        } else {
          const itemCost = source.kind === 'item' && source.resourceCosts && source.resourceCosts[spell.name];
          controls.append(el('span', { className: 'muted small', text: itemCost ? 'Nothing left: ' + itemCost.label : source.slotless ? 'Used — returns after a Long Rest' : 'No slots left' }));
        }
      }
    }
    const details = openDetails.has(key)
      ? el('div', { className: 'spell-details' }, [
        el('p', { className: 'muted small', text: [spell.school, spell.castingTime, spell.range, spell.components && spell.components.text, spell.duration].filter(Boolean).join(' · ') }),
        renderText(spell.description, { dice: diceLinks(source, spell, diceLevel) }),
        spell.higherLevels ? el('p', {}, [el('strong', { text: 'Using a Higher-Level Spell Slot. ' }), spell.higherLevels]) : null,
        spell.cantripUpgrade ? el('p', {}, [el('strong', { text: 'Cantrip Upgrade. ' }), spell.cantripUpgrade]) : null
      ])
      : null;
    return el('div', { className: 'spell-row' }, [
      el('div', { className: 'spell-row-main' }, [
        el('button', {
          type: 'button', className: 'spell-name', 'aria-expanded': String(openDetails.has(key)), text: spell.name,
          onclick: () => { openDetails.has(key) ? openDetails.delete(key) : openDetails.add(key); render(); }
        }),
        el('span', { className: 'muted small', text: tags.join(' · ') }),
        quickRolls(source, spell, diceLevel),
        controls
      ]),
      picking && picking.key === key ? targetPicker() : null,
      details
    ]);
  }

  function groupByLevel(names) {
    const groups = {};
    names.forEach(name => {
      const level = catalog[name] ? catalog[name].level : 0;
      (groups[level] = groups[level] || []).push(name);
    });
    return Object.keys(groups).map(Number).sort((a, b) => a - b).map(level => [level, groups[level].sort()]);
  }

  // Circle of the Land: which land's spells are prepared; a new one after each Long Rest.
  function landPicker(source) {
    const land = source.land;
    const canChange = !land.current || source.allowance.rework;
    const select = el('select', { 'aria-label': 'Land' });
    if (!land.current) select.add(new Option('-- Choose a land --', ''));
    land.options.forEach(option => select.add(new Option(option, option)));
    select.value = land.current || '';
    select.disabled = !canChange;
    select.addEventListener('change', () => {
      if (select.value) act({ action: 'land', land: select.value }, () => 'Your land is now ' + select.value + '.');
    });
    return el('div', { className: 'spell-land' }, [
      el('label', { className: 'vitals-inline' }, [el('strong', { text: 'Land: ' }), select]),
      el('span', { className: 'muted small', text: canChange
        ? (land.current ? 'You can choose a new land now (after your Long Rest).' : 'Choose your land to prepare its Circle Spells.')
        : 'Choose a new land after your next Long Rest.' })
    ]);
  }

  function renderSource(source) {
    const headerBits = [ABILITY[source.ability] || '', 'Save DC ' + (source.saveDc + shift(source))];
    const choosable = Boolean(source.cantripLimit || source.preparedLimit);
    const counts = [];
    if (source.cantripLimit) counts.push('Cantrips ' + source.chosenCantrips.length + '/' + source.cantripLimit);
    if (source.preparedLimit) counts.push(preparedTitle(source) + ' ' + source.chosenPrepared.length + '/' + source.preparedLimit);
    if (source.kind === 'class') counts.push('up to level ' + source.maxSpellLevel);
    const badges = [];
    if (source.allowance.rework) badges.push('You can change your prepared spells now');
    if (source.allowance.swaps) badges.push(source.allowance.swaps + ' spell replacement' + (source.allowance.swaps > 1 ? 's' : '') + ' available');
    if (source.allowance.cantripSwaps) badges.push(source.allowance.cantripSwaps + ' cantrip replacement available');
    const missing = Math.max(0, (source.cantripLimit || 0) - source.chosenCantrips.length) +
      Math.max(0, (source.preparedLimit || 0) - source.chosenPrepared.length);

    const body = [];
    for (const [level, names] of groupByLevel([...source.cantrips, ...source.prepared])) {
      body.push(el('h5', { text: levelLabel(level) }), ...names.map(name => spellRow(source, name)));
    }
    if (!source.cantrips.length && !source.prepared.length) {
      body.push(el('p', { className: 'muted small', text: 'No spells chosen yet.' }));
    }
    if (source.spellbook) {
      const notPrepared = source.spellbook.map(entry => entry.name).filter(name => !source.prepared.includes(name));
      body.push(el('details', { className: 'spellbook' }, [
        el('summary', { text: 'Spellbook (' + source.spellbook.length + ' spells, ' + source.spellbookFreeLeft + ' free additions left' +
          (source.spellbookSchool ? ', ' + source.spellbookSchool.left + ' free ' + source.spellbookSchool.school + ' spells' : '') + ')' }),
        notPrepared.length
          ? el('div', {}, notPrepared.sort().map(name => spellRow(source, name, {
            canCast: Boolean(catalog[name] && catalog[name].ritual), extraTag: 'not prepared'
          })))
          : el('p', { className: 'muted small', text: 'All spellbook spells are prepared.' })
      ]));
    }

    return el('div', { className: 'spell-source' }, [
      el('div', { className: 'spell-source-header' }, [
        el('div', {}, [el('strong', { text: source.label }), el('span', { className: 'muted', text: ' · ' + headerBits.join(' · ') + ' · ' }),
          el('button', { type: 'button', className: 'roll-link', 'data-roll': 'spell:' + source.key, title: 'Roll a spell attack', text: 'Spell attack ' + signed(source.attackBonus + shift(source)) })]),
        choosable ? button(editing === source.key ? 'Close' : 'Choose spells', () => { editing = editing === source.key ? null : source.key; draft = null; render(); }) : null
      ]),
      counts.length ? el('p', { className: 'muted small', text: counts.join(' · ') + (missing > 0 ? ' — ' + missing + ' still to choose' : '') }) : null,
      source.innateSorcery
        ? el('div', { className: 'spell-badges' }, [el('span', { className: 'tag gold', text: '✨ Innate Sorcery: save DC +1 (included), Advantage on spell attacks' })])
        : null,
      source.changeRuleText ? el('p', { className: 'muted small sheet-help', text: source.changeRuleText }) : null,
      badges.length ? el('div', { className: 'spell-badges' }, badges.map(text => el('span', { className: 'tag gold', text }))) : null,
      source.land ? landPicker(source) : null,
      featListChanger(source),
      editing === source.key ? renderPicker(source) : null,
      ...body
    ]);
  }

  // DMs: move Magic Initiate to another spell list (its spells are chosen again).
  function featListChanger(source) {
    const match = /^Magic Initiate \((\w+)\)$/.exec(source.key);
    if (!viewerIsDm || source.kind !== 'feat' || !match) return null;
    const from = match[1];
    const list = el('select', { 'aria-label': 'Spell list' }, ['Cleric', 'Druid', 'Wizard'].map(name => {
      const option = el('option', { value: name, text: name });
      option.selected = name === from;
      return option;
    }));
    const ability = el('select', { 'aria-label': 'Spellcasting ability' }, Object.entries({ int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }).map(([key, name]) => {
      const option = el('option', { value: key, text: name });
      option.selected = key === source.ability;
      return option;
    }));
    const save = button('Change', async () => {
      if (list.value !== from && !window.confirm('Move Magic Initiate from ' + from + ' to ' + list.value + '? Its ' + from + ' spells are removed; choose ' + list.value + ' spells afterwards.')) return;
      await act({ action: 'featList', from, spellList: list.value, spellAbility: ability.value },
        () => 'Magic Initiate now uses the ' + list.value + ' list' + (list.value !== from ? ': choose its spells again.' : '.'));
    });
    return el('details', { className: 'spell-dm-feat' }, [
      el('summary', { className: 'muted small', text: 'DM: change spell list' }),
      el('div', { className: 'spell-dm-feat-row' }, [list, ability, save]),
      el('p', { className: 'muted small', text: 'For a table ruling (e.g. Sage with Cleric spells). The spells chosen from the old list are removed.' })
    ]);
  }

  // Checkbox lists for choosing cantrips, prepared spells and spellbook additions.
  function preparedTitle(source) {
    if (source.kind === 'tome') return 'Rituals';
    if (source.kind === 'feat') return source.preparedLimit > 1 ? 'Chosen spells' : 'Chosen spell';
    return 'Prepared spells';
  }

  // What a source's leveled spells must be, in words (feats and Pact of the Tome).
  function filterText(source) {
    const filter = source.filter || {};
    return [
      'level ' + source.minSpellLevel,
      filter.schools ? filter.schools.join(' or ') : null,
      filter.ritual ? 'with the Ritual tag' : null
    ].filter(Boolean).join(', ');
  }

  function renderPicker(source) {
    const filter = source.filter || {};
    // Spells that are always prepared (here or from another source, e.g. a
    // High Elf's Detect Magic) aren't picked: they're on the sheet already.
    const elsewhere = source.preparedElsewhere || [];
    const fixedNames = [...(source.alwaysPrepared || []), ...elsewhere.map(entry => entry.name)];
    const all = Object.values(catalog).filter(spell => (source.list === 'any' || spell.classes.includes(source.list) || (source.extraSpells || []).includes(spell.name)) &&
      !fixedNames.includes(spell.name));
    const pending = draft && draft.key === source.key ? draft : null;
    const fitsFilter = spell => (!filter.ritual || spell.ritual) && (!filter.schools || filter.schools.includes(spell.school)) &&
      (!filter.classes || filter.classes.some(name => spell.classes.includes(name)));
    const bookNames = source.spellbook ? source.spellbook.map(entry => entry.name) : null;
    const search = el('input', { type: 'search', placeholder: 'Search spells…', 'aria-label': 'Search spells' });
    const groups = [];

    // Spells of several levels are split into one folding section per level
    // (open where something is chosen), so the page never needs a scroll box.
    function group(title, spells, selected, limit) {
      const chosen = new Set(selected);
      const status = el('small', { className: 'muted' });
      const body = el('div');
      const levels = [...new Set(spells.map(spell => spell.level))].sort((a, b) => a - b);
      const inputs = [];
      levels.forEach(level => {
        const list = el('div', { className: 'spell-pick-list' });
        spells.filter(spell => spell.level === level).forEach(spell => {
          const input = el('input', { type: 'checkbox', value: spell.name });
          input.checked = chosen.has(spell.name);
          list.append(el('label', { className: 'creator-check', 'data-name': spell.name.toLowerCase() }, [
            input, el('span', { text: spell.name }),
            el('small', { className: 'muted', text: (spell.level ? 'L' + spell.level : 'C') + (spell.ritual ? ' · R' : '') + (spell.concentration ? ' · C' : '') })
          ]));
          inputs.push(input);
        });
        if (levels.length === 1) {
          body.append(list);
          return;
        }
        const section = el('details', { className: 'spell-level-group' }, [el('summary', { text: levelLabel(level) }), list]);
        section.open = [...list.querySelectorAll('input')].some(input => input.checked);
        section.dataset.initiallyOpen = section.open ? '1' : '';
        body.append(section);
      });
      const value = () => inputs.filter(input => input.checked).map(input => input.value);
      const refresh = () => {
        const count = value().length;
        inputs.forEach(input => { input.disabled = limit !== null && !input.checked && count >= limit; });
        status.textContent = title + ': ' + count + (limit !== null ? ' / ' + limit : '') + ' selected';
      };
      body.addEventListener('change', refresh);
      refresh();
      groups.push(body);
      return { element: el('div', { className: 'creator-choice' }, [el('h5', { text: title }), status, body]), value };
    }

    const cantrips = source.cantripLimit
      ? group('Cantrips', all.filter(spell => spell.level === 0), pending ? pending.cantrips : source.chosenCantrips, source.cantripLimit)
      : null;
    const preparable = all.filter(spell => spell.level >= (source.minSpellLevel || 1) && spell.level <= source.maxSpellLevel &&
      fitsFilter(spell) && (!bookNames || bookNames.includes(spell.name)));
    const prepared = source.preparedLimit
      ? group(preparedTitle(source), preparable, pending ? pending.prepared : source.chosenPrepared, source.preparedLimit)
      : null;
    const book = source.spellbook
      ? group('Add to spellbook', all.filter(spell => spell.level >= 1 && spell.level <= source.maxSpellLevel && !bookNames.includes(spell.name)), [], null)
      : null;

    // What the ticked spellbook additions cost: as rules/spellbook.js chooseSpells
    // counts them (a Savant's school picks first, then the Wizard's own, then copied).
    const bookPlan = names => {
      const school = source.spellbookSchool ? { ...source.spellbookSchool } : null;
      let freeLeft = source.spellbookFreeLeft;
      const plan = { school: [], free: [], copy: [] };
      names.forEach(name => {
        const spell = catalog[name] || { level: 1 };
        const high = spell.level > 2;
        if (school && school.left > 0 && spell.school === school.school && (!high || school.highLeft > 0)) {
          school.left -= 1;
          if (high) school.highLeft -= 1;
          plan.school.push(name);
        } else if (freeLeft > 0) {
          freeLeft -= 1;
          plan.free.push(name);
        } else plan.copy.push(name);
      });
      return plan;
    };
    const bookStatus = el('p', { className: 'muted small' });
    if (book) {
      const showPlan = () => {
        const plan = bookPlan(book.value());
        const cost = plan.copy.reduce((sum, name) => sum + 50 * catalog[name].level, 0);
        bookStatus.textContent = !book.value().length ? '' : [
          plan.free.length ? plan.free.length + ' free' : null,
          plan.school.length ? plan.school.length + ' free ' + source.spellbookSchool.school : null,
          plan.copy.length ? plan.copy.length + ' to copy (' + cost + ' GP)' : null
        ].filter(Boolean).join(' · ');
      };
      book.element.addEventListener('change', showPlan);
      book.element.append(bookStatus);
    }

    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      groups.forEach(body => {
        body.querySelectorAll('label').forEach(label => {
          label.style.display = !query || label.dataset.name.includes(query) ? '' : 'none';
        });
        // While searching, open the levels with matches and hide the rest.
        body.querySelectorAll('details.spell-level-group').forEach(section => {
          const matches = [...section.querySelectorAll('label')].some(label => label.style.display !== 'none');
          section.style.display = !query || matches ? '' : 'none';
          section.open = query ? matches : Boolean(section.dataset.initiallyOpen);
        });
      });
    });

    const save = button('Save choices', async () => {
      const body = { action: 'choose', source: source.key };
      if (cantrips) body.cantrips = cantrips.value();
      if (prepared) body.prepared = prepared.value();
      if (book) {
        body.addToSpellbook = book.value();
        const toCopy = bookPlan(body.addToSpellbook).copy;
        if (toCopy.length) {
          const cost = toCopy.reduce((sum, name) => sum + 50 * catalog[name].level, 0);
          if (!window.confirm('Copying ' + toCopy.join(', ') + ' into your spellbook costs ' + cost + ' GP. Pay it?')) return;
          body.copyAddedSpells = true;
        }
      }
      // Kept if the server says no (e.g. no change window), so the ticks survive.
      draft = { key: source.key, cantrips: body.cantrips || source.chosenCantrips, prepared: body.prepared || source.chosenPrepared };
      const ok = await act(body, result => (result.copyCostGp ? 'Saved. Paid ' + result.copyCostGp + ' GP for copying.' : 'Spells saved.'));
      if (ok) { draft = null; editing = null; render(); } else { draft.error = message; render(); }
    }, 'btn btn-small btn-green');

    return el('div', { className: 'spell-picker' }, [
      el('p', { className: 'muted small', text: book
        ? 'Prepared spells come from your spellbook. New spellbook spells are free up to your Wizard level allowance; more must be copied for 50 GP per spell level.' +
          (source.spellbookSchool ? ' Your ' + source.spellbookSchool.school + ' Savant adds free ' + source.spellbookSchool.school + ' spells (' +
            source.spellbookSchool.left + ' of ' + source.spellbookSchool.limit + ' left): ' + source.spellbookSchool.school +
            ' spells you add take these first. The first two must be level 2 at most.' : '')
        : source.list === 'any'
          ? 'Spells from any class spell list (' + filterText(source) + '). Replacing existing choices follows the rule above.'
          : 'Spells from the ' + source.list + ' list. Replacing existing choices follows the rule above.' }),
      search,
      cantrips ? cantrips.element : null,
      book ? book.element : null,
      prepared ? prepared.element : null,
      elsewhere.length
        ? el('p', { className: 'muted small', text: 'Already prepared from elsewhere, so not listed: ' + elsewhere.map(entry => entry.name + ' (' + entry.from + ')').join(', ') + '.' })
        : null,
      el('div', { className: 'vitals-actions' }, [save]),
      pending && pending.error ? el('p', { className: 'sheet-message is-error', role: 'alert', text: pending.error }) : null,
      book ? el('p', { className: 'muted small', text: 'Tip: save new spellbook spells first, then prepare them.' }) : null
    ]);
  }

  // ─── Metamagic (Sorcerer) ────────────────────────────────────────────────
  const metaOption = name => ((view.metamagic && view.metamagic.options) || []).find(option => option.name === name) || { cost: 1, text: '' };
  const pointsText = n => n + ' SP';

  // The Metamagic dropdown(s) next to Cast: only options that fit this spell,
  // one (two with Sorcery Incarnate while Innate Sorcery is on), and a damage
  // type for Transmuted Spell. Returns { element, read } or null.
  function metamagicPicker(source, spell) {
    const mm = view.metamagic;
    const fits = mm && mm.bySpell[spell.name];
    if (!fits || !fits.length) return null;
    const key = source.key + '|' + spell.name;
    const picked = chosenMeta.get(key) || { names: [], type: '' };
    const wrap = el('span', { className: 'spell-metamagic' });
    const spentElsewhere = index => picked.names.filter((name, i) => i !== index && name).reduce((sum, name) => sum + metaOption(name).cost, 0);
    for (let index = 0; index < Math.min(mm.perSpell, picked.names.filter(Boolean).length + 1); index++) {
      const select = el('select', { 'aria-label': 'Metamagic for ' + spell.name, title: 'Metamagic: spends Sorcery Points with the cast (' + mm.pointsLeft + ' left)' });
      select.add(new Option(index ? '+ another option' : 'Metamagic…', ''));
      fits.forEach(name => {
        const option = new Option(name.replace(/ Spell$/, '') + ' (' + pointsText(metaOption(name).cost) + ')', name);
        option.title = metaOption(name).text;
        option.disabled = (picked.names.includes(name) && picked.names[index] !== name) || metaOption(name).cost + spentElsewhere(index) > mm.pointsLeft;
        select.add(option);
      });
      select.value = picked.names[index] || '';
      select.addEventListener('change', () => {
        const names = picked.names.slice();
        names[index] = select.value;
        chosenMeta.set(key, { names: names.filter(Boolean), type: picked.type });
        render();
      });
      wrap.append(select);
    }
    if (picked.names.includes('Transmuted Spell')) {
      const types = el('select', { 'aria-label': 'New damage type' });
      types.add(new Option('to type…', ''));
      const from = (mm.damageTypes[spell.name] || []);
      mm.transmutedTypes.filter(type => !(from.length === 1 && from[0] === type)).forEach(type => types.add(new Option(type, type)));
      types.value = picked.type || '';
      types.addEventListener('change', () => { chosenMeta.set(key, { names: picked.names, type: types.value }); });
      wrap.append(types);
    }
    return {
      element: wrap,
      read: () => {
        const now = chosenMeta.get(key) || picked;
        return now.names.length ? { metamagic: now.names.filter(Boolean), transmuteTo: now.type || undefined } : {};
      }
    };
  }

  // The spell just cast: its Metamagic, and Empowered / Seeking Spell, which
  // are used after its dice are rolled (each 1 Sorcery Point, then the roll).
  function lastCastBar() {
    const mm = view.metamagic;
    const last = mm && mm.lastCast;
    if (!last || (!last.after.length && !last.metamagic.length)) return null;
    const after = last.after.map(name => button(
      name.replace(/ Spell$/, '') + ' (' + pointsText(metaOption(name).cost) + ')',
      async () => {
        let roll = null;
        const ok = await act({ action: 'metamagicAfter', option: name }, result => {
          roll = result.roll;
          return name + ' on ' + result.spell + ': 1 Sorcery Point spent.';
        });
        if (!ok) return;
        if (window.grimboldRoll && roll) window.grimboldRoll(characterId, roll);
      },
      'btn btn-small btn-secondary'
    ));
    after.forEach((node, index) => {
      node.title = metaOption(last.after[index]).text;
      node.disabled = mm.pointsLeft < metaOption(last.after[index]).cost;
    });
    return el('div', { className: 'spell-last-cast' }, [
      el('span', {}, [
        el('span', { className: 'muted small', text: 'Last cast: ' }),
        el('strong', { text: last.spell }),
        el('span', { className: 'muted small', text: (last.slotLevel ? ' (level ' + last.slotLevel + ')' : '') +
          (last.metamagic.length ? ' · ' + last.metamagic.join(', ') + (last.transmuteTo ? ' → ' + last.transmuteTo : '') : '') })
      ]),
      after.length ? el('span', { className: 'spell-last-cast-actions' }, [el('span', { className: 'muted small', text: 'After the roll: ' }), ...after]) : null
    ]);
  }

  function renderMetamagic(mm) {
    const rows = mm.known.map(name => {
      const key = 'metamagic|' + name;
      const option = metaOption(name);
      return el('div', { className: 'spell-row' }, [
        el('div', { className: 'spell-row-main' }, [
          el('button', {
            type: 'button', className: 'spell-name', 'aria-expanded': String(openDetails.has(key)), text: name,
            onclick: () => { openDetails.has(key) ? openDetails.delete(key) : openDetails.add(key); render(); }
          }),
          el('span', { className: 'muted small', text: option.cost + ' Sorcery Point' + (option.cost === 1 ? '' : 's') + (option.after ? ' · after the roll' : ' · when casting') })
        ]),
        openDetails.has(key) ? el('div', { className: 'spell-details' }, [el('p', { className: 'small', text: option.text })]) : null
      ]);
    });
    const missing = mm.limit - mm.known.length;
    return el('div', { className: 'spell-source' }, [
      el('div', { className: 'spell-source-header' }, [
        el('div', {}, [el('strong', { text: 'Metamagic' }), el('span', { className: 'muted', text: ' · ' + mm.known.length + '/' + mm.limit + ' known · ' + mm.pointsLeft + ' Sorcery Points left' })]),
        button(editingMetamagic ? 'Close' : 'Choose Metamagic', () => { editingMetamagic = !editingMetamagic; render(); })
      ]),
      missing > 0 ? el('p', { className: 'muted small', text: missing + ' still to choose' }) : null,
      el('p', { className: 'muted small sheet-help', text: 'Pick an option in a spell\'s Metamagic list before Cast; it spends the Sorcery Points with the slot. One option per spell' +
        (mm.perSpell > 1 ? ' (two now: Sorcery Incarnate with Innate Sorcery on)' : '') + '; Empowered and Seeking come after the roll, under “Last cast”. Replace one option when you gain a Sorcerer level.' }),
      mm.allowance
        ? el('div', { className: 'spell-badges' }, [el('span', { className: 'tag gold', text: mm.allowance + ' Metamagic replacement' + (mm.allowance > 1 ? 's' : '') + ' available' })])
        : null,
      editingMetamagic ? renderMetamagicPicker(mm) : null,
      ...(rows.length ? rows : [el('p', { className: 'muted small', text: 'No Metamagic chosen yet.' })])
    ]);
  }

  function renderMetamagicPicker(mm) {
    const status = el('p', { className: 'sheet-message', role: 'status' });
    const inputs = mm.options.map(option => {
      const input = el('input', { type: 'checkbox', value: option.name });
      input.checked = mm.known.includes(option.name);
      return input;
    });
    function check() {
      const names = inputs.filter(input => input.checked).map(input => input.value);
      const removed = mm.known.filter(name => !names.includes(name)).length;
      const issues = [];
      if (names.length > mm.limit) issues.push('Choose up to ' + mm.limit + '.');
      if (removed > mm.allowance) issues.push(mm.allowance ? 'You can replace only ' + mm.allowance + ' now.' : 'Known options can only be replaced when you gain a Sorcerer level.');
      inputs.forEach(input => { input.disabled = !input.checked && names.length >= mm.limit; });
      status.textContent = issues.join(' ') || names.length + '/' + mm.limit + ' chosen.';
      status.classList.toggle('is-error', issues.length > 0);
    }
    inputs.forEach(input => input.addEventListener('change', check));
    check();
    const save = button('Save Metamagic', async () => {
      const metamagic = inputs.filter(input => input.checked).map(input => input.value);
      if (await act({ action: 'metamagic', metamagic }, () => 'Metamagic saved.')) { editingMetamagic = false; render(); }
    }, 'btn btn-small btn-green');
    return el('div', { className: 'spell-picker' }, [
      el('div', { className: 'spell-pick-list' }, mm.options.map((option, index) => el('label', { className: 'creator-check', title: option.text }, [
        inputs[index], el('span', { text: option.name }), el('small', { className: 'muted', text: pointsText(option.cost) + ' · ' + option.text })
      ]))),
      status,
      el('div', { className: 'vitals-actions' }, [save])
    ]);
  }

  // ─── Eldritch Invocations ────────────────────────────────────────────────
  function renderInvocations(inv) {
    const rows = inv.chosen.map((entry, index) => {
      const key = 'invocation|' + index + '|' + entry.name;
      const text = invocationTexts[entry.name];
      return el('div', { className: 'spell-row' }, [
        el('div', { className: 'spell-row-main' }, [
          el('button', {
            type: 'button', className: 'spell-name', 'aria-expanded': String(openDetails.has(key)), text: entry.name,
            onclick: () => { openDetails.has(key) ? openDetails.delete(key) : openDetails.add(key); render(); }
          }),
          el('span', { className: 'muted small', text: [entry.cantrip, entry.feat && entry.feat.name].filter(Boolean).join(' · ') })
        ]),
        openDetails.has(key)
          ? el('div', { className: 'spell-details' }, [
            text && text.prerequisite ? el('p', { className: 'muted small', text: 'Prerequisite: ' + text.prerequisite }) : null,
            text ? renderText(text.description) : el('p', { className: 'muted small', text: 'This invocation is not in the invocations file.' })
          ])
          : null
      ]);
    });
    const missing = inv.limit - inv.chosen.length;
    return el('div', { className: 'spell-source' }, [
      el('div', { className: 'spell-source-header' }, [
        el('div', {}, [el('strong', { text: 'Eldritch Invocations' }), el('span', { className: 'muted', text: ' · ' + inv.chosen.length + '/' + inv.limit + ' known' })]),
        button(editingInvocations ? 'Close' : 'Choose invocations', () => { editingInvocations = !editingInvocations; render(); })
      ]),
      missing > 0 ? el('p', { className: 'muted small', text: missing + ' still to choose' }) : null,
      el('p', { className: 'muted small sheet-help', text: 'Replace one invocation when you gain a Warlock level.' }),
      inv.allowance.swaps
        ? el('div', { className: 'spell-badges' }, [el('span', { className: 'tag gold', text: inv.allowance.swaps + ' invocation replacement available' })])
        : null,
      editingInvocations ? renderInvocationPicker(inv) : null,
      ...(rows.length ? rows : [el('p', { className: 'muted small', text: 'No invocations chosen yet.' })])
    ]);
  }

  // Origin feat for Lessons of the First Ones, with the choices that feat needs.
  function originFeatPicker(existing) {
    const feats = creationRules ? creationRules.originFeats : {};
    const select = selectOf(Object.keys(feats), '-- Origin feat --');
    if (existing && feats[existing.name]) select.value = existing.name;
    const extra = el('div', { className: 'creator-subchoice' });
    let changed = false;
    let readExtra = () => ({});

    function renderChoices() {
      const origin = feats[select.value];
      const parts = [];
      const getters = {};
      if (origin && existing && select.value === existing.name && !changed) {
        parts.push(el('p', { className: 'muted small' }, ['Keeps your earlier choices. ',
          button('Choose again', () => { changed = true; renderChoices(); })]));
      } else if (origin) {
        const grants = origin.grants || {};
        // Magic Initiate picks a list and an ability; fixed-cantrip feats (Arcane
        // Eloquence, the Dragonmarks) only the ability.
        if (grants.spells && origin.spellLists) {
          const list = selectOf(origin.spellLists, '-- Spell list --');
          parts.push(field('Spell list', list));
          getters.spellList = () => list.value;
        }
        if (grants.spells && (origin.spellLists || grants.spells.chooseAbility)) {
          const ability = selectOf(['int', 'wis', 'cha'], '-- Spellcasting ability --', { int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' });
          parts.push(field('Spellcasting ability', ability));
          getters.spellAbility = () => ability.value;
        }
        if (grants.toolChoices) {
          const group = checkboxGroup(creationRules.toolCategories[grants.toolChoices.category] || [], grants.toolChoices.count, 'Tools');
          parts.push(group.element);
          getters.picks = group.value;
        }
        if (grants.skillOrToolChoices) {
          const group = checkboxGroup(creationRules.skills.concat(creationRules.toolCategories.any || []), grants.skillOrToolChoices, 'Skills or tools');
          parts.push(group.element);
          getters.picks = group.value;
        }
      }
      extra.replaceChildren(...parts);
      readExtra = () => Object.fromEntries(Object.entries(getters).map(([key, get]) => [key, get()]));
    }
    select.addEventListener('change', renderChoices);
    renderChoices();
    return {
      element: el('div', {}, [field('Origin feat', select), extra]),
      value: () => (select.value ? Object.assign({ name: select.value, changed: changed || !existing || existing.name !== select.value }, readExtra()) : {})
    };
  }

  function renderInvocationPicker(inv) {
    const byName = Object.fromEntries(inv.options.map(option => [option.name, option]));
    const problems = el('p', { className: 'sheet-message', role: 'status' });

    function makeRow(entry) {
      const select = el('select', { 'aria-label': 'Invocation' });
      select.add(new Option('-- Empty --', ''));
      inv.options.forEach(option => {
        const item = new Option(option.name + (option.unavailable ? ' — ' + option.unavailable : ''), option.name);
        item.disabled = Boolean(option.unavailable);
        select.add(item);
      });
      if (entry) select.value = entry.name;
      const extra = el('div', { className: 'creator-subchoice' });
      const row = { select, read: () => null };
      function renderExtra() {
        const option = byName[select.value];
        const same = entry && option && entry.name === option.name;
        let readExtra = () => ({});
        const parts = [];
        if (option && option.cantrip) {
          const cantrip = selectOf(inv.cantripOptions[option.cantrip] || [], '-- Cantrip to improve --');
          if (same && entry.cantrip) cantrip.value = entry.cantrip;
          parts.push(field('Cantrip', cantrip));
          readExtra = () => ({ cantrip: cantrip.value });
        }
        if (option && option.originFeat) {
          const feat = originFeatPicker(same ? entry.feat : null);
          parts.push(feat.element);
          readExtra = () => ({ feat: feat.value() });
        }
        extra.replaceChildren(...parts);
        row.read = () => (select.value ? Object.assign({ name: select.value }, readExtra()) : null);
      }
      select.addEventListener('change', () => { renderExtra(); check(); });
      renderExtra();
      row.element = el('div', { className: 'invocation-pick' }, [select, extra]);
      return row;
    }

    const rows = [];
    for (let index = 0; index < inv.limit; index++) rows.push(makeRow(inv.chosen[index]));

    // Quick checks before saving; the server enforces the same rules.
    function check() {
      const names = rows.map(row => row.select.value).filter(Boolean);
      const issues = [];
      names.forEach(name => {
        const missing = byName[name].requires.filter(required => !names.includes(required));
        if (missing.length) issues.push(name + ' requires ' + missing.join(' and ') + '.');
      });
      [...new Set(names.filter((name, index) => names.indexOf(name) !== index && !byName[name].repeatable))]
        .forEach(name => issues.push(name + ' can only be taken once.'));
      const remaining = [...names];
      let removed = 0;
      inv.chosen.forEach(old => {
        const index = remaining.indexOf(old.name);
        if (index >= 0) remaining.splice(index, 1);
        else removed += 1;
      });
      if (removed > inv.allowance.swaps) {
        issues.push(inv.allowance.swaps
          ? 'You can replace only ' + inv.allowance.swaps + ' invocation(s) now.'
          : 'Existing invocations can only be replaced when you gain a Warlock level.');
      }
      problems.textContent = issues.join(' ');
      problems.classList.toggle('is-error', issues.length > 0);
    }
    check();

    const save = button('Save invocations', async () => {
      const invocations = rows.map(row => row.read()).filter(Boolean);
      const ok = await act({ action: 'invocations', invocations }, () => 'Invocations saved.');
      if (!ok) return;
      // Lessons of the First Ones can add skills, tools or Hit Points shown elsewhere on the sheet.
      if (invocations.some(choice => byName[choice.name].originFeat)) { window.location.reload(); return; }
      editingInvocations = false;
      render();
    }, 'btn btn-small btn-green');

    return el('div', { className: 'spell-picker' }, [
      el('p', { className: 'muted small', text: 'Choose up to ' + inv.limit + ' invocations. Options you do not qualify for are disabled.' }),
      ...rows.map(row => row.element),
      problems,
      el('div', { className: 'vitals-actions' }, [save])
    ]);
  }

  // Damage taken while concentrating: a Constitution save per hit, oldest first.
  // Roll it here (public/dice.js), or record a roll made with real dice.
  function concentrationSaves(concentration) {
    const checks = concentration.checks || [];
    if (!checks.length) return null;
    const record = passed => act({ action: 'concentrationSave', passed }, result =>
      result.kept ? 'Concentration on ' + result.spell + ' kept (DC ' + result.dc + ').' : 'Concentration on ' + result.spell + ' lost (DC ' + result.dc + ').');
    return el('div', { className: 'spell-concentration-save' }, [
      el('strong', { text: '⚠ Concentration save: DC ' + checks[0] }),
      checks.length > 1 ? el('span', { className: 'muted small', text: ' (then ' + checks.slice(1).map(dc => 'DC ' + dc).join(', ') + ')' }) : null,
      ' ',
      el('button', { type: 'button', className: 'btn btn-small', 'data-roll': 'concentration', title: 'Constitution saving throw (Shift: Advantage)', text: '🎲 Roll' }),
      ' ',
      button('Passed', () => record(true), 'btn btn-small btn-secondary'),
      ' ',
      button('Failed', () => record(false), 'btn btn-small btn-secondary')
    ]);
  }

  // Moonbeam, Spirit Guardians, Hex: damage that comes again while the spell
  // lasts, at the level it was cast with.
  function concentrationDice(concentration) {
    const source = view.sources.find(entry => entry.key === concentration.source);
    const spell = catalog[concentration.spell];
    if (!source || !spell) return null;
    const level = spell.level === 0 ? 0 : (concentration.slotLevel || spell.level);
    const link = diceLinks(source, spell, level);
    if (!link) return null;
    const tokens = [...String(spell.description || '').matchAll(/\b(\d+)d(\d+)\b(?:\s*\+\s*(\d+)\b)?/g)];
    const links = tokens.map((match, index) => link(match[0], index)).filter(Boolean);
    // The same dice twice (Spirit Guardians' Radiant or Necrotic): show it once.
    const seen = new Set();
    const unique = links.filter(node => !seen.has(node.textContent) && seen.add(node.textContent));
    if (!unique.length) return null;
    return el('span', { className: 'spell-concentration-dice' }, [
      spell.level ? el('span', { className: 'muted small', text: 'level ' + level + ':' }) : null,
      ...unique
    ]);
  }

  // Debug mode: add any spell from the spell list to this character, and how
  // it is cast (with slots, at will, or once per Long Rest).
  const GRANT_USES = { slots: 'With spell slots', atWill: 'At will (no slot)', longRest: 'Once per Long Rest (no slot)' };
  function grantCard() {
    if (!canGrant || !debugOn()) return null;
    const granted = view.sources.find(source => source.kind === 'granted');
    const name = el('input', { type: 'text', list: 'cs-grant-spells', placeholder: 'Spell name…', 'aria-label': 'Spell to grant', autocomplete: 'off' });
    const list = el('datalist', { id: 'cs-grant-spells' }, Object.keys(catalog).sort().map(spell => el('option', { value: spell })));
    const uses = el('select', { 'aria-label': 'How it is cast' });
    Object.entries(GRANT_USES).forEach(([value, label]) => uses.add(new Option(label, value)));
    const grant = () => {
      const spell = name.value.trim();
      if (!spell) return;
      act({ action: 'grant', spell, uses: uses.value }, () => spell + ' granted (' + GRANT_USES[uses.value].toLowerCase() + ').');
    };
    name.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); grant(); } });
    const rows = granted ? granted.alwaysPrepared.map(spell => el('li', {}, [
      el('strong', { text: spell }), ' ',
      el('span', { className: 'muted small', text: GRANT_USES[(granted.grantedUses || {})[spell] || 'slots'] }), ' ',
      button('Remove', () => act({ action: 'ungrant', spell }, () => spell + ' removed.'), 'btn btn-small btn-secondary')
    ])) : [];
    let abilityPicker = null;
    if (granted) {
      const ability = el('select', { 'aria-label': 'Ability for granted spells' });
      Object.entries({ int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }).forEach(([value, label]) => ability.add(new Option(label, value)));
      ability.value = granted.ability;
      ability.addEventListener('change', () => act({ action: 'grantAbility', ability: ability.value }, () => 'Granted spells now use ' + ability.options[ability.selectedIndex].text + '.'));
      abilityPicker = el('label', { className: 'vitals-inline' }, [el('span', { className: 'muted small', text: 'Cast with ' }), ability]);
    }
    return el('div', { className: 'spell-source spell-grant' }, [
      el('strong', { text: '🐞 Grant a spell' }),
      el('p', { className: 'muted small', text: 'Any spell from the spell list, for this character: it appears under “Granted by a DM” and is always prepared.' }),
      el('div', { className: 'spell-grant-form' }, [name, list, uses, button('Grant', grant)]),
      rows.length ? el('ul', { className: 'spell-grant-list' }, rows) : null,
      abilityPicker
    ]);
  }

  function render() {
    if (!view) return;
    root.hidden = view.sources.length === 0 && !view.invocations && !(canGrant && debugOn());
    if (root.hidden) return;
    const classSources = view.sources.filter(source => source.kind === 'class');
    const otherSources = view.sources.filter(source => source.kind !== 'class');
    root.replaceChildren(...[
      el('h4', { text: 'Spellcasting' }),
      view.concentration
        ? el('div', { className: 'spell-concentration' }, [
          el('span', {}, ['Concentrating on ', el('strong', { text: view.concentration.spell })]),
          concentrationDice(view.concentration),
          button('End concentration', () => act({ action: 'endConcentration' }, () => 'Concentration ended.')),
          concentrationSaves(view.concentration)
        ])
        : null,
      lastCastBar(),
      ...classSources.map(renderSource),
      view.metamagic ? renderMetamagic(view.metamagic) : null,
      view.invocations ? renderInvocations(view.invocations) : null,
      ...otherSources.map(renderSource),
      grantCard(),
      el('p', { className: 'sheet-message' + (isError ? ' is-error' : ''), role: 'status', 'aria-live': 'polite', text: message })
    ].filter(Boolean));
  }

  // Invocation texts and origin feat data, needed only by Warlocks.
  async function loadInvocationData() {
    const [texts, creation] = await Promise.all([
      fetch('/api/rules/invocations').then(r => (r.ok ? r.json() : { invocations: [] })),
      fetch('/api/rules/creation').then(r => (r.ok ? r.json() : null))
    ]);
    invocationTexts = Object.fromEntries((texts.invocations || []).map(entry => [entry.name, entry]));
    creationRules = creation;
  }

  async function load() {
    try {
      const [spellsView, catalogResult] = await Promise.all([
        request('GET'),
        Object.keys(catalog).length ? Promise.resolve(null) : fetch('/api/rules/spells').then(r => r.json())
      ]);
      if (catalogResult) catalog = Object.fromEntries(catalogResult.spells.map(spell => [spell.name, spell]));
      if (spellsView.invocations && !creationRules) await loadInvocationData();
      view = spellsView;
      canGrant = Boolean(spellsView.canGrant);
      render();
    } catch (error) {
      root.hidden = false;
      root.replaceChildren(el('p', { className: 'alert red', text: error.message }));
    }
  }

  window.refreshCharacterSpells = () => { abilityDeltas = {}; return load(); };
  // Live updates: same data, keeping the preview of unsaved ability scores.
  window.reloadCharacterSpells = load;
  // The sheet shows a typed-in ability score's effect before it's saved.
  window.previewCharacterAbilities = deltas => {
    abilityDeltas = deltas || {};
    render();
  };
  load();
})();
